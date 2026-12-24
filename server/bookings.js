import { tx } from './db.js';
import { fail } from './errors.js';
import { HOUR, MIN, addDays, at, dateOf, dayBounds, isDate, plusMin } from './time.js';
import { NO_SHOW_MARK_HOURS, MAX_NEW_PER_DAY, TRUST_DAYS, BREAKS, LEADS, isLateCancel, pendingUntil } from './rules.js';
import { loadRanges, startsFor, subtract } from './slots.js';
import {
  BLOCKED_TEXT, askMaster, clientIsBusy, covered, dayLabel, fullAddress, fullName, isBlocked, knows, lockClient, lockMaster, needsApproval, oneLine, overLimit, pickServices, rub, saveBookingServices, when,
} from './common.js';

const clean = (s, max) => String(s ?? '').trim().slice(0, max);
const parseStart = (s) => {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? fail('Выберите время') : d;
};

export function createBookings({ pool, clock, notify, waitlist }) {
  /** Ошибка ограничения EXCLUDE означает, что кто-то успел раньше. */
  const guarded = async (fn, taken = 'Это время только что заняли. Выберите другое') => {
    try {
      return await tx(pool, fn);
    } catch (e) {
      if (e.code === '23P01' && e.constraint === 'bookings_no_overlap') fail(taken, 409);
      throw e;
    }
  };

  async function load(c, id) {
    const { rows: [ref] } = await c.query('SELECT master_id FROM bookings WHERE id = $1', [id]);
    if (!ref) fail('Запись не найдена', 404);
    const master = await lockMaster(c, ref.master_id);
    const { rows: [booking] } = await c.query(
      `SELECT b.*, COALESCE(u.name, b.manual_name) AS client_name,
         (SELECT string_agg(name, ', ' ORDER BY service_id) FROM booking_services WHERE booking_id = b.id) AS services
       FROM bookings b LEFT JOIN users u ON u.id = b.client_id WHERE b.id = $1`, [id]);
    return { booking, master };
  }

  async function markCancelled(c, id, by, late = false) {
    await c.query(
      `UPDATE bookings SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3, late_cancel = $4 WHERE id = $1`,
      [id, by, clock(), late]);
  }

  /** Старое время уходит в очередь, кроме части, которую заняла новая запись. */
  async function releaseOld(c, master, old, start, end) {
    for (const r of subtract([{ start: old.starts_at, end: old.ends_at }], [{ start, end }])) {
      await waitlist.release(c, master, r.start, r.end, { freedBy: old.client_id });
    }
  }

  const confirmedText = (b, master, services) =>
    `Вы записаны: ${when(b.starts_at, master)}.\n${fullName(master)}, ${services}, ${rub(b.total)}.\n${fullAddress(master, b.client_address)}`;

  const create = (userId, body) => guarded(async (c) => {
    const now = clock();
    const start = parseStart(body.startsAt);
    let old = null;
    let masterId = Number(body.masterId);
    let serviceIds = body.serviceIds;
    let clientAddress = oneLine(body.clientAddress, 300);
    if (body.replacesId) {
      const { rows: [ref] } = await c.query('SELECT master_id FROM bookings WHERE id = $1 AND client_id = $2', [Number(body.replacesId), userId]);
      if (!ref) fail('Запись не найдена', 404);
      masterId = ref.master_id;
    }
    const master = await lockMaster(c, masterId);
    if (body.replacesId) {
      old = (await load(c, Number(body.replacesId))).booking;
      if (old.status !== 'booked' || old.starts_at <= now) fail('Эту запись уже нельзя перенести', 409);
      const waiting = await c.query(`SELECT 1 FROM bookings WHERE replaces_id = $1 AND status = 'pending'`, [old.id]);
      if (waiting.rowCount) fail('Перенос уже ждёт ответа мастера', 409);
      serviceIds = (await c.query('SELECT service_id FROM booking_services WHERE booking_id = $1', [old.id])).rows.map((r) => r.service_id);
      clientAddress ||= old.client_address;
    }
    if (master.status !== 'published') fail('Мастер сейчас не принимает записи', 409);
    if (master.user_id === userId) fail('Нельзя записаться к самой себе. Время можно закрыть в кабинете');
    if (master.place_type === 'visit' && !clientAddress) fail('Укажите адрес, куда приехать мастеру');
    if (start <= now) fail('Это время уже прошло', 409);
    if (await isBlocked(c, masterId, userId)) fail(BLOCKED_TEXT, 409);

    const services = await pickServices(c, masterId, serviceIds);
    const end = plusMin(start, services.minutes);
    await lockClient(c, userId);
    const limit = await overLimit(c, userId, masterId, now, old?.id);
    if (limit) fail(limit, 409);
    // Иначе можно записываться и отменять без конца, и мастеру каждый раз приходят сообщения.
    const { rows: [day] } = await c.query(`SELECT count(*) AS n FROM bookings WHERE client_id = $1 AND created_at > $2::timestamptz - interval '1 day'`, [userId, now]);
    if (day.n >= MAX_NEW_PER_DAY) fail('Слишком много записей за сутки. Попробуйте завтра', 429);
    const pending = await needsApproval(c, userId, now);
    const starts = await startsFor(c, master, dayBounds(dateOf(start, master.timezone), master.timezone), services.minutes, now, [!pending && old?.id]);
    if (!starts.some((s) => +s === +start)) {
      fail(start - now < master.lead_minutes * MIN ? 'На это время записаться уже поздно. Выберите другое' : 'Это время только что заняли. Выберите другое', 409);
    }
    if (await clientIsBusy(c, userId, start, end, old?.id)) fail('На это время у вас уже есть другая запись', 409);

    if (old && !pending) await markCancelled(c, old.id, 'client', isLateCancel(now, old.starts_at));
    const { rows: [b] } = await c.query(
      `INSERT INTO bookings (master_id, client_id, starts_at, ends_at, total, status, client_address, comment, replaces_id, pending_until, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [masterId, userId, start, end, services.total, pending ? 'pending' : 'booked', clientAddress, clean(body.comment, 500),
        old?.id ?? null, pending ? pendingUntil(now, start) : null, now]);
    await saveBookingServices(c, b.id, services);
    if (!pending) await waitlist.settle(c, userId, master, start);

    const { rows: [client] } = await c.query('SELECT name FROM users WHERE id = $1', [userId]);
    if (pending) {
      await notify(c, userId, 'pending', `Заявка отправлена: ${when(start, master)}, ${fullName(master)}. Мастер подтвердит запись, и мы сразу напишем.${old ? ' Прежняя запись пока действует.' : ''}`);
      await askMaster(notify, c, master, b, client.name, services.names);
    } else {
      await notify(c, userId, 'booked', confirmedText(b, master, services.names), { buttons: [{ text: 'Мои записи', path: '/bookings' }] });
      await notify(c, masterId, 'master_booked',
        old ? `Перенос: ${client.name}, ${services.names}. Было ${when(old.starts_at, master)}, стало ${when(start, master)}.`
          : `Новая запись: ${when(start, master)}, ${client.name}, ${services.names}.`,
        { aboutId: userId, buttons: [{ text: 'Открыть записи', path: '/master' }] });
      if (old) await releaseOld(c, master, old, start, end);
    }
    return { id: b.id, status: b.status };
  });

  const cancelByClient = (userId, id) => guarded(async (c) => {
    const { booking: b, master } = await load(c, id);
    if (b.client_id !== userId) fail('Запись не найдена', 404);
    if (b.status === 'cancelled') return { ok: true };
    if (!['booked', 'pending'].includes(b.status) || b.starts_at <= clock()) fail('Эту запись уже нельзя отменить', 409);
    const late = b.status === 'booked' && isLateCancel(clock(), b.starts_at);
    await markCancelled(c, b.id, 'client', late);
    await notify(c, master.user_id, 'master_cancelled',
      `${b.client_name} отменила запись: ${when(b.starts_at, master)}, ${b.services}. Если кто-то ждёт это время, предложим его по очереди.`,
      { aboutId: userId, buttons: [{ text: 'Открыть записи', path: '/master' }] });
    await waitlist.release(c, master, b.starts_at, b.ends_at, { freedBy: userId });
    return { ok: true, late };
  });

  /** Отмена мастером: помечаем и сразу пишем клиентке. Что делать со временем, решает вызывающий. */
  async function dropByMaster(c, master, b) {
    await markCancelled(c, b.id, 'master');
    if (b.client_id) {
      const gone = master.status === 'deleted';
      const text = b.status === 'pending'
        ? `Мастер не подтвердил запись: ${when(b.starts_at, master)}, ${fullName(master)}.${b.replaces_id && !gone ? ' Прежняя запись действует.' : ''}`
        : `Мастер отменил запись: ${when(b.starts_at, master)}, ${fullName(master)}, ${b.services}. ${gone ? 'Страницы этого мастера больше нет.' : 'Можно выбрать другое время.'}`;
      await notify(c, b.client_id, 'cancelled', text,
        { urgent: true, buttons: [gone ? { text: 'Выбрать мастера', path: '/?all=1' } : { text: 'Выбрать время', path: `/m/${master.user_id}` }] });
    }
  }

  /** Мастер удаляет страницу: все будущие записи отменяются. */
  async function dropAll(c, master) {
    const { rows } = await c.query(
      `SELECT id FROM bookings WHERE master_id = $1 AND status IN ('booked', 'pending') AND starts_at > $2 ORDER BY starts_at`, [master.user_id, clock()]);
    for (const { id } of rows) await dropByMaster(c, master, (await load(c, id)).booking);
  }

  /** closeTime: время закрывается (мастер занята), иначе оно уходит очереди. */
  const cancelByMaster = (masterId, id, { closeTime, pendingOnly = false }) => guarded(async (c) => {
    const { booking: b, master } = await load(c, id);
    if (b.master_id !== masterId) fail('Запись не найдена', 404);
    if (b.status === 'cancelled') return { ok: true };
    if (!['booked', 'pending'].includes(b.status) || b.starts_at <= clock()) fail('Эту запись уже нельзя отменить', 409);
    if (pendingOnly && b.status !== 'pending') fail('Эта запись уже подтверждена. Отменить её можно в кабинете', 409);
    await dropByMaster(c, master, b);
    if (closeTime) await cutWindows(c, masterId, b.starts_at, b.ends_at);
    else await waitlist.release(c, master, b.starts_at, b.ends_at, { freedBy: b.client_id });
    return { ok: true };
  });

  const approve = (masterId, id) => guarded(async (c) => {
    const { booking: b, master } = await load(c, id);
    if (b.master_id !== masterId) fail('Запись не найдена', 404);
    if (b.status === 'booked') return { ok: true };
    if (b.status !== 'pending' || b.starts_at <= clock()) fail('Заявка уже закрыта', 409);
    await c.query(`UPDATE bookings SET status = 'booked', pending_until = NULL WHERE id = $1`, [id]);
    await waitlist.settle(c, b.client_id, master, b.starts_at);
    await notify(c, b.client_id, 'booked', confirmedText(b, master, b.services), { buttons: [{ text: 'Мои записи', path: '/bookings' }] });
    if (b.replaces_id) {
      const { booking: old } = await load(c, b.replaces_id);
      if (old.status === 'booked' && old.starts_at > clock()) {
        await markCancelled(c, old.id, 'client', isLateCancel(b.created_at, old.starts_at));
        await releaseOld(c, master, old, b.starts_at, b.ends_at);
      }
    }
    return { ok: true };
  });

  const expirePending = (id) => guarded(async (c) => {
    const { booking: b, master } = await load(c, id);
    if (b.status !== 'pending' || b.pending_until > clock()) return;
    await markCancelled(c, id, 'system');
    await notify(c, b.client_id, 'cancelled',
      `Мастер не ответил на заявку: ${when(b.starts_at, master)}, ${fullName(master)}. Попробуйте другое время.${b.replaces_id ? ' Прежняя запись действует.' : ''}`,
      { buttons: [{ text: 'Выбрать время', path: `/m/${master.user_id}` }] });
    await waitlist.release(c, master, b.starts_at, b.ends_at, { freedBy: b.client_id });
  });

  async function confirmVisit(userId, id) {
    const { rowCount } = await pool.query(
      `UPDATE bookings SET client_confirmed_at = $3 WHERE id = $1 AND client_id = $2 AND status = 'booked' AND starts_at > $3`,
      [id, userId, clock()]);
    if (!rowCount) fail('Эта запись уже не активна', 409);
    return { ok: true };
  }

  const createManual = (masterId, body) => guarded(async (c) => {
    const master = await lockMaster(c, masterId);
    const start = parseStart(body.startsAt);
    if (start <= clock()) fail('Выберите время в будущем');
    const name = oneLine(body.name, 80) || fail('Напишите имя клиентки');
    const services = await pickServices(c, masterId, body.serviceIds);
    const { rows: [b] } = await c.query(
      `INSERT INTO bookings (master_id, manual_name, manual_phone, comment, starts_at, ends_at, total, status, source, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'booked', 'manual', $8) RETURNING id`,
      [masterId, name, oneLine(body.phone, 30), clean(body.comment, 500), start, plusMin(start, services.minutes), services.total, clock()]);
    await saveBookingServices(c, b.id, services);
    return { id: b.id, label: `${dayLabel(start, master.timezone)}` };
  }, 'На это время уже есть запись, или бот сейчас предлагает его листу ожидания. Выберите другое');

  const markNoShow = (masterId, id) => guarded(async (c) => {
    const { booking: b, master } = await load(c, id);
    if (b.master_id !== masterId) fail('Запись не найдена', 404);
    if (b.status === 'no_show') return { ok: true };
    const now = clock();
    if (!['booked', 'done'].includes(b.status) || b.starts_at > now) fail('Неявку можно отметить только после начала визита', 409);
    if (b.no_show_disputed_at) fail('Клиентка ответила, что была на визите', 409);
    if (now - b.ends_at > NO_SHOW_MARK_HOURS * HOUR) fail('Неявку можно отметить только в течение суток после визита', 409);
    const { rowCount } = await c.query('SELECT 1 FROM reviews WHERE booking_id = $1', [id]);
    if (rowCount) fail('Клиентка уже оставила отзыв об этом визите', 409);
    await c.query(`UPDATE bookings SET status = 'no_show' WHERE id = $1`, [id]);
    if (b.client_id) {
      await notify(c, b.client_id, 'no_show',
        `Мастер отметил, что вы не пришли: ${when(b.starts_at, master)}, ${fullName(master)}. Поэтому ${TRUST_DAYS} дней новые записи будет подтверждать мастер. Если вы были на визите, нажмите кнопку, и отметка снимется.`,
        { buttons: [{ text: 'Я была', action: `booking.was:${b.id}` }] });
    }
    return { ok: true };
  });

  /** Спорная неявка не наказывает и не закрывает отзыв. */
  const wasThere = (userId, id) => guarded(async (c) => {
    const { booking: b, master } = await load(c, id);
    if (b.client_id !== userId) fail('Запись не найдена', 404);
    if (b.status === 'done') return { ok: true };
    if (b.status !== 'no_show') fail('У этой записи нет отметки о неявке', 409);
    await c.query(`UPDATE bookings SET status = 'done', no_show_disputed_at = $2 WHERE id = $1`, [id, clock()]);
    await notify(c, master.user_id, 'no_show_disputed', `${b.client_name} пишет, что была на визите: ${when(b.starts_at, master)}, ${b.services}. Отметку о неявке сняли.`, { aboutId: userId });
    return { ok: true };
  });

  async function cutWindows(c, masterId, start, end) {
    const { rows } = await c.query(
      'DELETE FROM windows WHERE master_id = $1 AND starts_at < $3 AND ends_at > $2 RETURNING starts_at, ends_at', [masterId, start, end]);
    const rest = subtract(rows.map((r) => ({ start: r.starts_at, end: r.ends_at })), [{ start, end }]);
    for (const r of rest) await c.query('INSERT INTO windows (master_id, starts_at, ends_at) VALUES ($1, $2, $3)', [masterId, r.start, r.end]);
  }

  /**
   * days: { 'ГГГГ-ММ-ДД': [['10:00', '18:00'], ...] }; пустой список — выходной.
   * Если записи выпадают из рабочего времени, ничего не меняем и возвращаем их в conflicts.
   * decisions: { [id записи]: 'keep' | 'cancel' } — ответ мастера по каждой.
   */
  const setDays = (masterId, days, decisions = {}) => guarded(async (c) => {
    const master = await lockMaster(c, masterId);
    const tz = master.timezone;
    const today = dateOf(clock(), tz);
    const dates = Object.keys(days);
    if (!dates.length || dates.length > 62) fail('Выберите от 1 до 62 дней');
    for (const d of dates) if (!isDate(d) || d < today || d > addDays(today, 120)) fail('Проверьте даты: можно от сегодня и на 4 месяца вперёд');

    const before = await waitlist.whoFits(c, master, dates);
    const plan = [];
    for (const d of dates) {
      const given = days[d] ?? [];
      if (!Array.isArray(given) || given.length > 10 || given.some((x) => !Array.isArray(x) || x.length !== 2)) fail('Проверьте время: в одном дне может быть до 10 окошек');
      const list = given.map(([a, b]) => {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(a) || !/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(b) || a >= b) fail('Конец окошка должен быть позже начала');
        return [a, b];
      }).sort((x, y) => (x[0] < y[0] ? -1 : 1));
      if (list.some((x, i) => i && x[0] < list[i - 1][1])) fail('Окошки одного дня пересекаются');
      for (const [a, b] of list) plan.push({ start: at(d, a, tz), end: b === '24:00' ? dayBounds(d, tz)[1] : at(d, b, tz) });
    }

    // Соседний день нужен для визитов, которые заканчиваются после полуночи.
    const sorted = [...dates].sort();
    const from = dayBounds(sorted[0], tz)[0];
    const to = dayBounds(addDays(sorted.at(-1), 1), tz)[1];
    const { windows: old } = await loadRanges(c, [masterId], from, to);
    const next = [...old.filter((w) => !dates.includes(dateOf(w.start, tz))), ...plan];
    const { rows: visits } = await c.query(
      `SELECT b.*, COALESCE(u.name, b.manual_name) AS client_name,
         (SELECT string_agg(name, ', ' ORDER BY service_id) FROM booking_services WHERE booking_id = b.id) AS services
       FROM bookings b LEFT JOIN users u ON u.id = b.client_id
       WHERE b.master_id = $1 AND b.status IN ('booked', 'pending') AND b.starts_at > $2 AND b.starts_at < $3 ORDER BY b.starts_at`,
      [masterId, new Date(Math.max(from, clock())), to]);
    // Запись, которая и раньше стояла вне окошек, мастер уже видел: второй раз не спрашиваем.
    const outside = visits.filter((b) => covered(old, b.starts_at, b.ends_at) && !covered(next, b.starts_at, b.ends_at));
    if (outside.some((b) => !['keep', 'cancel'].includes(decisions[b.id]))) {
      return { ok: false, conflicts: outside.map((b) => ({ id: b.id, startsAt: b.starts_at, client: b.client_name, services: b.services, manual: !b.client_id })) };
    }

    for (const d of dates) await c.query('DELETE FROM windows WHERE master_id = $1 AND starts_at >= $2 AND starts_at < $3', [masterId, ...dayBounds(d, tz)]);
    for (const w of plan) await c.query('INSERT INTO windows (master_id, starts_at, ends_at) VALUES ($1, $2, $3)', [masterId, w.start, w.end]);
    await waitlist.withdraw(c, master, (o) => o.starts_at < from || o.starts_at >= to || covered(next, o.starts_at, o.ends_at));
    for (const b of outside.filter((x) => decisions[x.id] === 'cancel')) {
      await dropByMaster(c, master, b);
      await waitlist.release(c, master, b.starts_at, b.ends_at, { freedBy: b.client_id });
    }
    await waitlist.announce(c, master, dates, before);
    return { ok: true };
  });

  /** Срок записи и перерыв. Если времени стало больше, ждущие узнают об этом так же, как о новых окошках. */
  const setRules = (masterId, body) => guarded(async (c) => {
    const lead = Number(body.leadMinutes);
    const pause = Number(body.breakMinutes);
    if (!LEADS.includes(lead) || !BREAKS.includes(pause)) fail('Выберите вариант из списка');
    const master = await lockMaster(c, masterId);
    const { rows } = await c.query(
      `SELECT DISTINCT d.date FROM waitlist w JOIN waitlist_days d ON d.waitlist_id = w.id WHERE w.master_id = $1 AND w.status = 'active' AND d.date >= $2`,
      [masterId, dateOf(clock(), master.timezone)]);
    const dates = rows.map((x) => x.date);
    const before = await waitlist.whoFits(c, master, dates);
    const { rows: [next] } = await c.query('UPDATE masters SET lead_minutes = $2, break_minutes = $3 WHERE user_id = $1 RETURNING *', [masterId, lead, pause]);
    await waitlist.announce(c, next, dates, before);
    return { ok: true };
  });

  /** Мастер не принимает записи от этой клиентки. Сделанные записи остаются, их можно отменить отдельно. */
  const setBlocked = (masterId, clientId, blocked) => guarded(async (c) => {
    const master = await lockMaster(c, masterId);
    if (!(await knows(c, masterId, clientId))) fail('Клиентка не найдена', 404);
    if (!blocked) await c.query('DELETE FROM blocks WHERE master_id = $1 AND client_id = $2', [masterId, clientId]);
    else {
      await c.query('INSERT INTO blocks VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [masterId, clientId, clock()]);
      await waitlist.closeFor(c, master, { clientId });
    }
    return { ok: true };
  });

  return { setRules, setBlocked, dropAll, create, cancelByClient, cancelByMaster, approve, expirePending, confirmVisit, createManual, markNoShow, wasThere, setDays };
}
