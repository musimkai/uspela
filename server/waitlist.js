import { tx } from './db.js';
import { fail } from './errors.js';
import { MIN, HOUR, SLOT_STEP, addDays, dateOf, dayBounds, humanTime, isDate, plusMin } from './time.js';
import { SILENCE_LIMIT, WAIT_DAYS, decide, holdUntil, isNight, minutesLeft, pendingUntil, timeFits } from './rules.js';
import { freeRanges, isFreed, openStarts, startsFor } from './slots.js';
import {
  BLOCKED_TEXT, askMaster, clientIsBusy, dayLabel, fullAddress, fullName, isBlocked, lockClient, lockMaster, needsApproval, oneLine, overLimit, pickServices, rub, saveBookingServices, when,
} from './common.js';

const WAIT_AHEAD = 61; // как в календаре записи
export const daysText = (dates) => dates.map((d) => dayLabel(new Date(`${d}T12:00:00Z`), 'utc')).join(', ');

/**
 * Лист ожидания. Освободившийся промежуток (freed_slots) предлагается по одной клиентке.
 * Пока идёт предложение, время занято записью со статусом hold, поэтому его не видит никто другой.
 * Всё состояние лежит в базе: таймер лишь будит обработчик, и повторный вызов безопасен.
 */
export function createWaitlist({ pool, clock, jobs, notifier, holdUntil: until = holdUntil }) {
  const { notify, canReach, offerSeen } = notifier;

  /** Ближайшее к освободившемуся началу время, которое подходит заявке и задевает этот промежуток. */
  function fitStart(entry, minutes, freed, free, now, master) {
    const options = [];
    for (const gap of free) {
      const lastStart = plusMin(gap.end, -minutes);
      if (lastStart < gap.start) continue;
      const starts = [gap.start, lastStart];
      for (let t = freed.starts_at; t <= lastStart; t = plusMin(t, SLOT_STEP)) starts.push(t);
      for (let t = freed.starts_at; t >= gap.start; t = plusMin(t, -SLOT_STEP)) starts.push(t);
      options.push(...starts.filter((s) => s >= gap.start && s <= lastStart));
    }
    return options
      .filter((s) => s < freed.ends_at && plusMin(s, minutes) > freed.starts_at
        && s - now >= HOUR && timeFits(entry, s, master.timezone)
        && (s - now >= master.lead_minutes * MIN || isFreed([{ start: freed.starts_at, end: freed.ends_at }], s, minutes)))
      .sort((a, b) => Math.abs(a - freed.starts_at) - Math.abs(b - freed.starts_at) || a - b)[0];
  }

  /** Кому из очереди подходит освободившееся время, по порядку. pickStart выбирает начало, limit — сколько клиенток найти. */
  async function candidates(c, freed, master, now, { limit = 1, pickStart = fitStart } = {}) {
    const tz = master.timezone;
    const day = dateOf(freed.starts_at, tz);
    const { rows } = await c.query(
      `SELECT w.* FROM waitlist w JOIN waitlist_days d ON d.waitlist_id = w.id
       WHERE w.master_id = $1 AND d.date = $2 AND w.status = 'active' AND w.client_id IS DISTINCT FROM $3
         AND NOT EXISTS (SELECT 1 FROM blocks x WHERE x.master_id = w.master_id AND x.client_id = w.client_id)
         -- выбранное время уже ждёт ответа мастера, второе не предлагаем
         AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.client_id = w.client_id AND b.master_id = w.master_id AND b.status = 'pending' AND b.created_at > d.joined_at)
         AND NOT EXISTS (SELECT 1 FROM offers o JOIN freed_slots f ON f.id = o.freed_slot_id
                         WHERE o.waitlist_id = w.id AND COALESCE(f.root_id, f.id) = $4)
       ORDER BY d.joined_at, w.id`,
      [master.user_id, day, freed.freed_by, freed.root_id ?? freed.id],
    );
    const found = [];
    if (!rows.length) return found;
    const free = await freeRanges(c, master.user_id, ...dayBounds(day, tz), [freed.hold_id]);
    for (const entry of rows) {
      const services = await pickServices(c, master.user_id, entry.service_ids, { strict: false });
      if (!services) continue;
      const start = pickStart(entry, services.minutes, freed, free, now, master);
      if (!start) continue;
      const end = plusMin(start, services.minutes);
      if (await clientIsBusy(c, entry.client_id, start, end)) continue;
      if (await overLimit(c, entry.client_id, master.user_id, now)) continue;
      found.push({ entry, services, start, end });
      if (found.length === limit) break;
    }
    return found;
  }

  /** До визита меньше часа: держать некогда, поэтому пишем сразу всем, кому подходит. */
  async function tellEveryone(c, freed, master, now) {
    const tz = master.timezone;
    if (master.status !== 'published' || freed.starts_at - now >= HOUR || isNight(now, tz)) return;
    const pickStart = (entry, minutes, f, free) => openStarts(free, minutes, now, master.lead_minutes, [{ start: f.starts_at, end: f.ends_at }])
      .find((s) => s < f.ends_at && plusMin(s, minutes) > f.starts_at && timeFits(entry, s, tz));
    for (const { entry, services, start } of await candidates(c, { ...freed, hold_id: null }, master, now, { limit: Infinity, pickStart })) {
      await notify(c, entry.client_id, 'soon',
        `Освободилось время совсем скоро: ${when(start, master)}.\n${fullName(master)}, ${services.names}, ${rub(services.total)}.\n`
        + 'Его видят все, запишется та, кто успеет первой.',
        { urgent: true, expiresAt: start, buttons: [{ text: 'Записаться', path: `/m/${master.user_id}?services=${services.ids.join('-')}&date=${dateOf(start, tz)}&at=${encodeURIComponent(start.toISOString())}` }] });
    }
  }

  /** Написать некуда: время не держим, но на сайте объясняем, почему окошко ушло мимо. */
  const explainSkip = (c, clientId, start, master) => notify(c, clientId, 'skipped',
    `Освобождалось окошко: ${when(start, master)}, ${fullName(master)}. Бот не смог вам написать, поэтому мы предложили его дальше. Место в очереди сохранилось. Чтобы не пропустить следующее, откройте бота и нажмите «Старт».`,
    { buttons: [{ text: 'Подключить бота', path: '/profile' }] });

  async function setHold(c, freed, start, end) {
    if (freed.hold_id) {
      await c.query('UPDATE bookings SET starts_at = $2, ends_at = $3 WHERE id = $1', [freed.hold_id, start, end]);
      return;
    }
    const { rows } = await c.query(
      `INSERT INTO bookings (master_id, starts_at, ends_at, status, source, created_at)
       VALUES ($1, $2, $3, 'hold', 'waitlist', $4) RETURNING id`,
      [freed.master_id, start, end, clock()],
    );
    freed.hold_id = rows[0].id;
  }

  async function advance(c, freed, master) {
    const now = clock();
    const tz = master.timezone;
    let next; let action; let wakeAt;
    for (;;) {
      [next] = master.status === 'published' ? await candidates(c, freed, master, now) : [];
      ({ action, until: wakeAt } = next ? decide(now, freed.starts_at, tz) : { action: 'public' });
      if (action !== 'offer' || await canReach(c, next.entry.client_id)) break;
      await c.query(
        `INSERT INTO offers (freed_slot_id, waitlist_id, starts_at, ends_at, expires_at, status, created_at)
         VALUES ($1, $2, $3, $4, $5, 'unreachable', $5)`, [freed.id, next.entry.id, next.start, next.end, now]);
      await explainSkip(c, next.entry.client_id, next.start, master);
    }

    if (action === 'public') {
      if (freed.hold_id) {
        await c.query(`UPDATE bookings SET status = 'cancelled', cancelled_by = 'system', cancelled_at = $2 WHERE id = $1`, [freed.hold_id, now]);
      }
      await c.query(`UPDATE freed_slots SET state = 'public', closed_at = $2, wake_at = NULL WHERE id = $1`, [freed.id, now]);
      await tellEveryone(c, freed, master, now);
      return;
    }
    if (action === 'sleep') {
      await setHold(c, freed, freed.starts_at, freed.ends_at);
      await c.query(`UPDATE freed_slots SET state = 'sleeping', wake_at = $2, hold_id = $3 WHERE id = $1`, [freed.id, wakeAt, freed.hold_id]);
      await jobs.send(c, 'freed-wake', { id: freed.id }, wakeAt);
      return;
    }

    await setHold(c, freed, new Date(Math.min(freed.starts_at, next.start)), new Date(Math.max(freed.ends_at, next.end)));
    await c.query(`UPDATE freed_slots SET state = 'offering', wake_at = NULL, hold_id = $2 WHERE id = $1`, [freed.id, freed.hold_id]);
    const expiresAt = until(now, next.start);
    const { rows: [offer] } = await c.query(
      `INSERT INTO offers (freed_slot_id, waitlist_id, starts_at, ends_at, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [freed.id, next.entry.id, next.start, next.end, expiresAt, now],
    );
    await jobs.send(c, 'offer-expire', { id: offer.id }, expiresAt);
    await notify(c, next.entry.client_id, 'offer',
      `Освободилось окошко: ${when(next.start, master)}.\n${fullName(master)}, ${next.services.names}, ${rub(next.services.total)}.\n`
      + `Держим для вас ${minutesLeft(now, expiresAt)} мин, до ${humanTime(expiresAt, tz)}.`,
      {
        urgent: true,
        expiresAt,
        offerId: offer.id,
        buttons: [
          { text: 'Беру', action: `offer.accept:${offer.id}` },
          { text: 'Не подходит', action: `offer.decline:${offer.id}` },
        ],
      });
  }

  /** Вызывается внутри транзакции, где мастер уже заблокирован, а время уже свободно. */
  async function release(c, master, start, end, { rootId = null, freedBy = null } = {}) {
    const now = clock();
    if (start <= now || end - start < 5 * MIN) return;
    const { rows: [freed] } = await c.query(
      `INSERT INTO freed_slots (master_id, starts_at, ends_at, state, root_id, freed_by, created_at)
       VALUES ($1, $2, $3, 'offering', $4, $5, $6) RETURNING *`,
      [master.user_id, start, end, rootId, freedBy, now],
    );
    await advance(c, freed, master);
  }

  async function loadOffer(c, offerId) {
    const { rows: [ref] } = await c.query(
      'SELECT f.master_id FROM offers o JOIN freed_slots f ON f.id = o.freed_slot_id WHERE o.id = $1', [offerId]);
    if (!ref) fail('Предложение не найдено', 404);
    const master = await lockMaster(c, ref.master_id);
    const { rows: [offer] } = await c.query(
      `SELECT o.*, w.client_id, w.service_ids, w.client_address, w.minutes
       FROM offers o JOIN waitlist w ON w.id = o.waitlist_id WHERE o.id = $1`, [offerId]);
    const { rows: [freed] } = await c.query('SELECT * FROM freed_slots WHERE id = $1', [offer.freed_slot_id]);
    return { offer, freed, master };
  }

  async function closeOffer(c, { offer, freed, master }, status) {
    await c.query('UPDATE offers SET status = $2 WHERE id = $1', [offer.id, status]);
    offer.status = status;
    await advance(c, freed, master);
  }

  /** Мастер закрыл время или страницу: предложения, которые больше не действуют, отзываем и объясняем почему. */
  async function withdraw(c, master, stillFits = () => false) {
    const { rows } = await c.query(
      `SELECT o.id, o.starts_at, o.ends_at, w.client_id FROM offers o JOIN freed_slots f ON f.id = o.freed_slot_id JOIN waitlist w ON w.id = o.waitlist_id
       WHERE f.master_id = $1 AND o.status = 'pending' ORDER BY o.id`, [master.user_id]);
    for (const o of rows.filter((x) => !stillFits(x))) {
      const { offer, freed } = await loadOffer(c, o.id);
      await notify(c, o.client_id, 'offer_withdrawn',
        `Мастер закрыл время, которое мы вам предлагали: ${when(o.starts_at, master)}, ${fullName(master)}. Ваше место в очереди сохранилось.`, { urgent: true });
      await closeOffer(c, { offer, freed, master }, 'withdrawn');
    }
  }

  async function expire(c, ctx, { answered = false } = {}) {
    const { offer } = ctx;
    if (!answered && !(await offerSeen(c, offer.id))) return closeOffer(c, ctx, 'unreachable');
    const { rows: [u] } = await c.query(
      'UPDATE users SET silent_streak = silent_streak + 1 WHERE id = $1 RETURNING silent_streak', [offer.client_id]);
    if (u.silent_streak >= SILENCE_LIMIT) {
      const { rowCount } = await c.query(
        `UPDATE waitlist SET status = 'asked' WHERE client_id = $1 AND status = 'active'`, [offer.client_id]);
      if (rowCount) {
        await notify(c, offer.client_id, 'still_waiting',
          'Мы несколько раз предлагали вам окошко, но не дождались ответа. Вы ещё ждёте? Место в очереди сохранится.',
          { buttons: [{ text: 'Да, жду', action: 'waitlist.stay' }, { text: 'Уже не нужно', action: 'waitlist.leaveall' }] });
      }
    }
    return closeOffer(c, ctx, 'expired');
  }

  /** Любой ответ означает, что человек на связи. */
  async function heard(c, userId) {
    await c.query('UPDATE users SET silent_streak = 0 WHERE id = $1', [userId]);
    await c.query(`UPDATE waitlist SET status = 'active' WHERE client_id = $1 AND status = 'asked'`, [userId]);
  }

  async function alternatives(c, { offer, master }, now) {
    const tz = master.timezone;
    const services = await pickServices(c, master.user_id, offer.service_ids, { strict: false });
    if (!services) return [];
    const [from] = dayBounds(dateOf(offer.starts_at, tz), tz);
    const [, to] = dayBounds(addDays(dateOf(offer.starts_at, tz), 7), tz);
    return (await startsFor(c, master, [from, to], services.minutes, now)).slice(0, 4);
  }

  async function accept(userId, offerId) {
    return tx(pool, async (c) => {
      const ctx = await loadOffer(c, offerId);
      const { offer, freed, master } = ctx;
      if (offer.client_id !== userId) fail('Предложение не найдено', 404);
      const now = clock();
      if (offer.status === 'accepted') return { ok: true, bookingId: offer.booking_id, repeated: true };
      if (offer.status === 'pending' && offer.expires_at <= now) await expire(c, ctx, { answered: true });
      await lockClient(c, userId);
      await heard(c, userId);

      const services = offer.status === 'pending'
        ? await pickServices(c, master.user_id, offer.service_ids, { strict: false }) : null;
      const busy = services && await clientIsBusy(c, userId, offer.starts_at, offer.ends_at);
      if (busy) fail('На это время у вас уже есть другая запись', 409);
      const limit = services && await overLimit(c, userId, master.user_id, now);
      if (limit) fail(limit, 409);
      if (!services) {
        if (offer.status === 'pending') await closeOffer(c, ctx, 'withdrawn');
        const starts = await alternatives(c, ctx, now);
        return {
          ok: false,
          masterId: master.user_id,
          serviceIds: offer.service_ids,
          alternatives: starts,
          text: `${offer.status === 'withdrawn' ? `Окошко ${when(offer.starts_at, master)} больше недоступно: мастер изменил расписание или прайс.` : offer.status === 'unreachable' ? `Бот не смог вам вовремя написать, и окошко ${when(offer.starts_at, master)} ушло дальше.` : `Время на ответ вышло, и окошко ${when(offer.starts_at, master)} ушло дальше.`} Ваше место в очереди сохранилось.`
            + (starts.length ? `\nСвободно сейчас: ${starts.map((s) => when(s, master)).join('; ')}.` : ''),
        };
      }

      const pending = await needsApproval(c, userId, now);
      // Удержание превращается в запись, поэтому между ними нет момента, когда время свободно.
      await c.query(
        `UPDATE bookings SET status = $8, pending_until = $9, client_id = $2, starts_at = $3, ends_at = $4, total = $5,
           client_address = $6, created_at = $7 WHERE id = $1`,
        [freed.hold_id, userId, offer.starts_at, offer.ends_at, services.total, offer.client_address, now,
          pending ? 'pending' : 'booked', pending ? pendingUntil(now, offer.starts_at) : null],
      );
      await saveBookingServices(c, freed.hold_id, services);
      await c.query(`UPDATE offers SET status = 'accepted', booking_id = $2 WHERE id = $1`, [offer.id, freed.hold_id]);
      await c.query(`UPDATE freed_slots SET state = 'filled', closed_at = $2 WHERE id = $1`, [freed.id, now]);
      // Пока мастер не подтвердил заявку, место в очереди остаётся: откажет — клиентка ждёт дальше.
      if (!pending) {
        await c.query(`UPDATE waitlist SET status = 'closed' WHERE id = $1`, [offer.waitlist_id]);
        await settle(c, userId, master, offer.starts_at);
        // По этой же заявке могло быть предложено и другое окошко: отдаём его следующей сразу, а не через 15 минут.
        const { rows: extra } = await c.query(`SELECT id FROM offers WHERE waitlist_id = $1 AND status = 'pending' ORDER BY id`, [offer.waitlist_id]);
        for (const o of extra) await closeOffer(c, await loadOffer(c, o.id), 'declined');
      }

      const text = pending
        ? `Заявка отправлена: ${when(offer.starts_at, master)}, ${fullName(master)}. Мастер подтвердит запись, и мы сразу напишем.`
        : `Вы записаны: ${when(offer.starts_at, master)}.\n${fullName(master)}, ${services.names}, ${rub(services.total)}.\n${fullAddress(master, offer.client_address)}`;
      await notify(c, userId, pending ? 'pending' : 'booked', text, { buttons: [{ text: 'Мои записи', path: '/bookings' }] });
      const { rows: [client] } = await c.query('SELECT name FROM users WHERE id = $1', [userId]);
      if (pending) await askMaster(notify, c, master, { id: freed.hold_id, starts_at: offer.starts_at, client_id: userId }, client.name, services.names);
      else await notify(c, master.user_id, 'master_booked',
        `Окошко занято из листа ожидания: ${when(offer.starts_at, master)}, ${client.name}, ${services.names}.`,
        { aboutId: userId, buttons: [{ text: 'Открыть записи', path: '/master' }] });

      // Если услуга короче освободившегося времени, остаток тоже идёт по очереди.
      const opts = { rootId: freed.root_id ?? freed.id, freedBy: freed.freed_by };
      if (offer.starts_at > freed.starts_at) await release(c, master, freed.starts_at, offer.starts_at, opts);
      if (offer.ends_at < freed.ends_at) await release(c, master, offer.ends_at, freed.ends_at, opts);
      return { ok: true, pending, bookingId: freed.hold_id, text };
    });
  }

  const decline = (userId, offerId) => tx(pool, async (c) => {
    const ctx = await loadOffer(c, offerId);
    if (ctx.offer.client_id !== userId) fail('Предложение не найдено', 404);
    if (ctx.offer.status === 'accepted') fail('Вы уже согласились. Запись можно отменить в «Моих записях»', 409);
    await heard(c, userId);
    if (ctx.offer.status === 'pending') await closeOffer(c, ctx, 'declined');
    return { text: 'Хорошо, предложим следующей. Ваше место в очереди сохранилось.' };
  });

  const expireOffer = (offerId) => tx(pool, async (c) => {
    const ctx = await loadOffer(c, offerId);
    if (ctx.offer.status === 'pending' && ctx.offer.expires_at <= clock()) await expire(c, ctx);
  });

  const wake = (freedId) => tx(pool, async (c) => {
    const { rows: [ref] } = await c.query('SELECT master_id FROM freed_slots WHERE id = $1', [freedId]);
    if (!ref) return;
    const master = await lockMaster(c, ref.master_id);
    const { rows: [freed] } = await c.query('SELECT * FROM freed_slots WHERE id = $1', [freedId]);
    if (freed.state === 'sleeping' && freed.wake_at <= clock()) await advance(c, freed, master);
  });

  const join = (userId, body) => tx(pool, async (c) => {
    const master = await lockMaster(c, Number(body.masterId));
    if (master.status !== 'published') fail('Мастер сейчас не принимает записи', 409);
    if (master.user_id === userId) fail('Нельзя встать в очередь к самой себе');
    if (await isBlocked(c, master.user_id, userId)) fail(BLOCKED_TEXT, 409);
    await lockClient(c, userId);
    const now = clock();
    const today = dateOf(now, master.timezone);
    const dates = [...new Set(Array.isArray(body.dates) ? body.dates : [])].sort();
    if (!dates.length || dates.length > WAIT_DAYS) fail(`Выберите от 1 до ${WAIT_DAYS} дней`);
    if (dates.some((d) => !isDate(d) || d < today || d > addDays(today, WAIT_AHEAD))) fail('Выберите сегодняшнюю или будущую дату, не дальше двух месяцев');
    const [from, to] = [body.timeFrom ?? 0, body.timeTo ?? 1440];
    if (![from, to].every((n) => Number.isInteger(n) && n >= 0 && n <= 1440)) fail('Выберите время');
    if (from > to) fail('Время «не раньше» должно быть меньше, чем «не позже»');
    if (dates.at(-1) === today && plusMin(dayBounds(today, master.timezone)[0], to) <= now) fail('Это время сегодня уже прошло. Выберите другое');
    const clientAddress = oneLine(body.clientAddress, 300);
    if (master.place_type === 'visit' && !clientAddress) fail('Укажите адрес, куда приехать мастеру');
    const services = await pickServices(c, master.user_id, body.serviceIds);
    // День может стоять только в одной заявке к мастеру. Новая забирает его вместе с прежним местом в очереди.
    const { rows: old } = await c.query(
      `SELECT w.id, d.date, d.joined_at, EXISTS (SELECT 1 FROM offers o WHERE o.waitlist_id = w.id AND o.status = 'pending') AS offered
       FROM waitlist w JOIN waitlist_days d ON d.waitlist_id = w.id
       WHERE w.client_id = $1 AND w.master_id = $2 AND w.status <> 'closed' AND d.date = ANY($3::date[]) ORDER BY w.id`, [userId, master.user_id, dates]);
    if (old.some((d) => d.offered)) fail('Вам сейчас предложено окошко. Сначала ответьте на него в «Моих записях»', 409);
    const { rows: [entry] } = await c.query(
      `INSERT INTO waitlist (client_id, master_id, service_ids, minutes, time_from, time_to, client_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [userId, master.user_id, services.ids, services.minutes, from, to, clientAddress]);
    for (const date of dates) {
      const kept = old.find((d) => d.date === date);
      if (kept) await dropDay(c, kept.id, date);
      await c.query('INSERT INTO waitlist_days VALUES ($1, $2, $3)', [entry.id, date, kept?.joined_at ?? now]);
    }
    return entry;
  });

  /** Убирает день из заявки. Заявка без дней закрывается. */
  async function dropDay(c, entryId, date) {
    await c.query('DELETE FROM waitlist_days WHERE waitlist_id = $1 AND date = $2', [entryId, date]);
    await c.query(`UPDATE waitlist SET status = 'closed' WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM waitlist_days WHERE waitlist_id = $1)`, [entryId]);
  }

  /** Клиентка записалась на один из дней заявки: ждать больше нечего. */
  const settle = (c, clientId, master, start) => c.query(
    `UPDATE waitlist w SET status = 'closed' WHERE client_id = $1 AND master_id = $2 AND status <> 'closed'
       AND EXISTS (SELECT 1 FROM waitlist_days d WHERE d.waitlist_id = w.id AND d.date = $3)
       AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.waitlist_id = w.id AND o.status = 'pending')`,
    [clientId, master.user_id, dateOf(start, master.timezone)]);

  /** Без date закрывает заявку целиком, с date убирает один день. */
  const leave = (userId, entryId, date = null) => tx(pool, async (c) => {
    if (date !== null && !isDate(date)) fail('Проверьте дату');
    const { rows: [e] } = await c.query('SELECT master_id FROM waitlist WHERE id = $1 AND client_id = $2', [entryId, userId]);
    if (!e) fail('Заявка не найдена', 404);
    const master = await lockMaster(c, e.master_id);
    if (date) await dropDay(c, entryId, date);
    else await c.query(`UPDATE waitlist SET status = 'closed' WHERE id = $1`, [entryId]);
    // Предложений может быть два, если почти одновременно освободились два окошка.
    const { rows } = await c.query(`SELECT id, starts_at FROM offers WHERE waitlist_id = $1 AND status = 'pending' ORDER BY id`, [entryId]);
    for (const o of rows) if (!date || dateOf(o.starts_at, master.timezone) === date) await closeOffer(c, await loadOffer(c, o.id), 'declined');
  });

  async function leaveAll(userId) {
    const { rows } = await pool.query(`SELECT id FROM waitlist WHERE client_id = $1 AND status <> 'closed'`, [userId]);
    for (const r of rows) await leave(userId, r.id);
  }

  const stay = (userId) => tx(pool, (c) => heard(c, userId));

  /** Сообщение с предложением некуда доставить. */
  const undelivered = (offerId) => tx(pool, async (c) => {
    const ctx = await loadOffer(c, offerId);
    if (ctx.offer.status !== 'pending') return;
    await explainSkip(c, ctx.offer.client_id, ctx.offer.starts_at, ctx.master);
    await closeOffer(c, ctx, 'unreachable');
  });

  /** Все дни заявки прошли. Пишем об этом утром; давно забытые заявки закрываем молча. */
  const closePast = (entryId) => tx(pool, async (c) => {
    const { rows: [ref] } = await c.query('SELECT master_id FROM waitlist WHERE id = $1', [entryId]);
    const master = await lockMaster(c, ref.master_id);
    const now = clock();
    const today = dateOf(now, master.timezone);
    const { rows: [e] } = await c.query(
      `SELECT w.*, (SELECT array_agg(date::text ORDER BY date) FROM waitlist_days WHERE waitlist_id = w.id) AS dates FROM waitlist w WHERE id = $1`, [entryId]);
    if (e.status === 'closed' || !e.dates || e.dates.at(-1) >= today || isNight(now, master.timezone)) return;
    await c.query(`UPDATE waitlist SET status = 'closed' WHERE id = $1`, [entryId]);
    if (e.dates.at(-1) < addDays(today, -2)) return;
    const one = e.dates.length === 1;
    await notify(c, e.client_id, 'wait_over',
      `${one ? 'День, который вы ждали, прошёл' : 'Дни, которые вы ждали, прошли'}: ${daysText(e.dates)}, ${fullName(master)}. Подходящее время не освободилось, поэтому заявку мы закрыли. Можно выбрать другой день.`,
      { buttons: [{ text: 'Выбрать день', path: `/m/${master.user_id}?services=${e.service_ids.join('-')}` }] });
  });

  /** Мастер открыл новое время: тем, кому раньше ничего не подходило, просто сообщаем, без удержания. */
  async function whoFits(c, master, dates) {
    const { rows } = await c.query(
      `SELECT w.*, d.date FROM waitlist w JOIN waitlist_days d ON d.waitlist_id = w.id
       WHERE w.master_id = $1 AND d.date = ANY($2::date[]) AND w.status = 'active' ORDER BY d.date, d.joined_at`, [master.user_id, dates]);
    const fits = new Map();
    for (const e of rows) {
      const starts = await startsFor(c, master, dayBounds(e.date, master.timezone), e.minutes, clock());
      if (starts.some((s) => timeFits(e, s, master.timezone))) fits.set(`${e.id}:${e.date}`, e);
    }
    return fits;
  }

  /** Сравнивает с тем, что было до изменения расписания. Одна заявка — одно сообщение, даже если открылось несколько дней. */
  async function announce(c, master, dates, before) {
    if (master.status !== 'published') return;
    const news = new Map();
    for (const [key, e] of await whoFits(c, master, dates)) if (!before.has(key)) news.set(e.id, [...(news.get(e.id) || []), e]);
    for (const list of news.values()) {
      const [e] = list;
      await notify(c, e.client_id, 'new_windows',
        `${fullName(master)}: появилось свободное время на ${daysText(list.map((x) => x.date))}. Вы ждали ${list.length > 1 ? 'эти дни' : 'этот день'}. Окошки видны всем, поэтому лучше не откладывать.`,
        { buttons: [{ text: 'Выбрать время', path: `/m/${master.user_id}?services=${e.service_ids.join('-')}&date=${e.date}` }] });
    }
  }

  /** Мастер больше не ждёт: одну клиентку, тех, кому нужна убранная услуга, тех, кто не оставил адрес для выезда, или всех. */
  async function closeFor(c, master, { clientId = null, serviceId = null, noAddress = false, why = 'больше не принимает по ней записи' } = {}) {
    const same = `w.master_id = $1 AND ($2::bigint IS NULL OR w.client_id = $2) AND ($3::bigint IS NULL OR $3 = ANY(w.service_ids)) AND (NOT $4 OR w.client_address = '')`;
    const args = [master.user_id, clientId, serviceId, noAddress];
    const { rows: open } = await c.query(`UPDATE waitlist w SET status = 'closed' WHERE ${same} AND w.status <> 'closed' RETURNING w.id, w.client_id`, args);
    const { rows: pending } = await c.query(`SELECT o.id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id WHERE ${same} AND o.status = 'pending'`, args);
    for (const o of pending) await closeOffer(c, { ...(await loadOffer(c, o.id)), master }, 'withdrawn');
    for (const id of new Set(open.map((w) => w.client_id))) {
      await notify(c, id, 'wait_closed', `Заявку в лист ожидания закрыли: ${fullName(master)} ${why}. Можно выбрать другого мастера.`,
        { buttons: [{ text: 'Выбрать мастера', path: '/?all=1' }] });
    }
  }

  return { release, withdraw, accept, decline, expireOffer, wake, join, leave, leaveAll, stay, settle, undelivered, closePast, whoFits, announce, closeFor };
}
