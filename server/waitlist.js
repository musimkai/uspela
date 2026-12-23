import { tx } from './db.js';
import { fail } from './errors.js';
import { MIN, HOUR, SLOT_STEP, addDays, dateOf, dayBounds, humanTime, isDate, plusMin } from './time.js';
import { SILENCE_LIMIT, decide, holdUntil, minutesLeft, partFits, pendingUntil } from './rules.js';
import { freeRanges, startsIn } from './slots.js';
import {
  askMaster, clientIsBusy, fullAddress, fullName, lockClient, lockMaster, needsApproval, overLimit, pickServices, rub, saveBookingServices, when,
} from './common.js';

const PARTS = ['any', 'morning', 'evening'];

/**
 * Лист ожидания. Освободившийся промежуток (freed_slots) предлагается по одной клиентке.
 * Пока идёт предложение, время занято записью со статусом hold, поэтому его не видит никто другой.
 * Всё состояние лежит в базе: таймер лишь будит обработчик, и повторный вызов безопасен.
 */
export function createWaitlist({ pool, clock, jobs, notify, holdUntil: until = holdUntil }) {
  /** Ближайшее к освободившемуся началу время, которое подходит заявке и задевает этот промежуток. */
  function fitStart(entry, minutes, freed, free, now, tz) {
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
        && s - now >= HOUR && partFits(entry.part, s, tz))
      .sort((a, b) => Math.abs(a - freed.starts_at) - Math.abs(b - freed.starts_at) || a - b)[0];
  }

  async function nextCandidate(c, freed, master, now) {
    const tz = master.timezone;
    const day = dateOf(freed.starts_at, tz);
    const { rows } = await c.query(
      `SELECT w.* FROM waitlist w
       WHERE w.master_id = $1 AND w.date = $2 AND w.status = 'active' AND w.client_id IS DISTINCT FROM $3
         AND NOT EXISTS (SELECT 1 FROM offers o JOIN freed_slots f ON f.id = o.freed_slot_id
                         WHERE o.waitlist_id = w.id AND COALESCE(f.root_id, f.id) = $4)
       ORDER BY w.joined_at, w.id`,
      [master.user_id, day, freed.freed_by, freed.root_id ?? freed.id],
    );
    if (!rows.length) return null;
    const free = await freeRanges(c, master.user_id, ...dayBounds(day, tz), [freed.hold_id]);
    for (const entry of rows) {
      const services = await pickServices(c, master.user_id, entry.service_ids, { strict: false });
      if (!services) continue;
      const start = fitStart(entry, services.minutes, freed, free, now, tz);
      if (!start) continue;
      const end = plusMin(start, services.minutes);
      if (await clientIsBusy(c, entry.client_id, start, end)) continue;
      if (await overLimit(c, entry.client_id, master.user_id, now)) continue;
      return { entry, services, start, end };
    }
    return null;
  }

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
    const next = master.status === 'published' ? await nextCandidate(c, freed, master, now) : null;
    const { action, until: wakeAt } = next ? decide(now, freed.starts_at, tz) : { action: 'public' };

    if (action === 'public') {
      if (freed.hold_id) {
        await c.query(`UPDATE bookings SET status = 'cancelled', cancelled_by = 'system', cancelled_at = $2 WHERE id = $1`, [freed.hold_id, now]);
      }
      await c.query(`UPDATE freed_slots SET state = 'public', closed_at = $2, wake_at = NULL WHERE id = $1`, [freed.id, now]);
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

  async function expire(c, ctx) {
    const { offer } = ctx;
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
    await closeOffer(c, ctx, 'expired');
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
    const free = await freeRanges(c, master.user_id, from, to);
    return startsIn(free, services.minutes, now).slice(0, 4);
  }

  async function accept(userId, offerId) {
    return tx(pool, async (c) => {
      const ctx = await loadOffer(c, offerId);
      const { offer, freed, master } = ctx;
      if (offer.client_id !== userId) fail('Предложение не найдено', 404);
      const now = clock();
      if (offer.status === 'accepted') return { ok: true, bookingId: offer.booking_id, repeated: true };
      if (offer.status === 'pending' && offer.expires_at <= now) await expire(c, ctx);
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
          text: `${offer.status === 'withdrawn' ? `Окошко ${when(offer.starts_at, master)} больше недоступно: мастер изменил расписание или прайс.` : `Время на ответ вышло, и окошко ${when(offer.starts_at, master)} ушло дальше.`} Ваше место в очереди сохранилось.`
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
      await c.query(`UPDATE waitlist SET status = 'closed' WHERE id = $1`, [offer.waitlist_id]);

      const text = pending
        ? `Заявка отправлена: ${when(offer.starts_at, master)}, ${fullName(master)}. Мастер подтвердит запись, и мы сразу напишем.`
        : `Вы записаны: ${when(offer.starts_at, master)}.\n${fullName(master)}, ${services.names}, ${rub(services.total)}.\n${fullAddress(master, offer.client_address)}`;
      await notify(c, userId, pending ? 'pending' : 'booked', text, { buttons: [{ text: 'Мои записи', path: '/bookings' }] });
      const { rows: [client] } = await c.query('SELECT name FROM users WHERE id = $1', [userId]);
      if (pending) await askMaster(notify, c, master, { id: freed.hold_id, starts_at: offer.starts_at }, client.name, services.names);
      else await notify(c, master.user_id, 'master_booked',
        `Окошко занято из листа ожидания: ${when(offer.starts_at, master)}, ${client.name}, ${services.names}.`,
        { buttons: [{ text: 'Открыть записи', path: '/master' }] });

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
    if (!isDate(body.date) || body.date < dateOf(clock(), master.timezone)) fail('Выберите сегодняшнюю или будущую дату');
    if (!PARTS.includes(body.part)) fail('Выберите время суток');
    const clientAddress = String(body.clientAddress || '').trim().slice(0, 300);
    if (master.place_type === 'visit' && !clientAddress) fail('Укажите адрес, куда приехать мастеру');
    const services = await pickServices(c, master.user_id, body.serviceIds);
    const { rows: [entry] } = await c.query(
      `INSERT INTO waitlist (client_id, master_id, service_ids, minutes, date, part, client_address, joined_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (client_id, master_id, date) WHERE status <> 'closed'
       DO UPDATE SET service_ids = excluded.service_ids, minutes = excluded.minutes, part = excluded.part,
                     client_address = excluded.client_address, status = 'active'
       RETURNING id`,
      [userId, master.user_id, services.ids, services.minutes, body.date, body.part, clientAddress, clock()],
    );
    return entry;
  });

  const leave = (userId, entryId) => tx(pool, async (c) => {
    const { rows: [e] } = await c.query('SELECT master_id FROM waitlist WHERE id = $1 AND client_id = $2', [entryId, userId]);
    if (!e) fail('Заявка не найдена', 404);
    await lockMaster(c, e.master_id);
    await c.query(`UPDATE waitlist SET status = 'closed' WHERE id = $1`, [entryId]);
    const { rows: [o] } = await c.query(`SELECT id FROM offers WHERE waitlist_id = $1 AND status = 'pending'`, [entryId]);
    if (o) await closeOffer(c, await loadOffer(c, o.id), 'declined');
  });

  async function leaveAll(userId) {
    const { rows } = await pool.query(`SELECT id FROM waitlist WHERE client_id = $1 AND status <> 'closed'`, [userId]);
    for (const r of rows) await leave(userId, r.id);
  }

  const stay = (userId) => tx(pool, (c) => heard(c, userId));

  /** Мастер открыл новое время: тем, кому раньше ничего не подходило, просто сообщаем, без удержания. */
  async function whoFits(c, master, dates) {
    const { rows } = await c.query(
      `SELECT * FROM waitlist WHERE master_id = $1 AND date = ANY($2::date[]) AND status = 'active'`, [master.user_id, dates]);
    const fits = new Map();
    for (const e of rows) {
      const free = await freeRanges(c, master.user_id, ...dayBounds(e.date, master.timezone));
      if (startsIn(free, e.minutes, clock()).some((s) => partFits(e.part, s, master.timezone))) fits.set(e.id, e);
    }
    return fits;
  }

  return { release, withdraw, accept, decline, expireOffer, wake, join, leave, leaveAll, stay, whoFits };
}
