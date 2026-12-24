import { tx } from './db.js';
import { DAY, HOUR, addDays, dateOf } from './time.js';
import { fullName, when } from './common.js';

/** Раз в минуту: напоминания, завершённые визиты и страховка для таймеров. */
export function createSweep({ pool, clock, notify, waitlist, bookings, notifier, log = console }) {
  const each = async (sql, params, fn) => {
    // Ошибка в одной проверке не должна останавливать остальные: за ними напоминания всем людям.
    const { rows } = await pool.query(sql, params).catch((e) => { log.error(e); return { rows: [] }; });
    for (const r of rows) {
      try { await fn(r); } catch (e) { log.error(e); }
    }
  };

  const reminder = (column, title, buttons) => (b) => tx(pool, async (c) => {
    const { rowCount } = await c.query(
      `UPDATE bookings SET ${column} = $2 WHERE id = $1 AND ${column} IS NULL AND status = 'booked'`, [b.id, clock()]);
    if (!rowCount) return;
    await notify(c, b.client_id, 'reminder', `${title}: ${when(b.starts_at, b)}, ${fullName(b)}.`,
      { urgent: true, expiresAt: b.starts_at, buttons: buttons(b) });
  });
  const visitButtons = (b) => [
    { text: 'Приду', action: `booking.confirm:${b.id}` },
    { text: 'Перенести', path: `/bookings/${b.id}/move` },
    { text: 'Отменить', action: `booking.askcancel:${b.id}` },
  ];
  const upcoming = (column) => `SELECT b.id, b.client_id, b.starts_at, m.first_name, m.last_name, m.timezone
    FROM bookings b JOIN masters m ON m.user_id = b.master_id
    WHERE b.status = 'booked' AND b.client_id IS NOT NULL AND b.${column} IS NULL
      AND b.starts_at > $1 AND b.starts_at <= $2 AND b.starts_at - b.created_at > $3 * interval '1 hour'`;

  async function run() {
    const now = clock();
    const plus = (ms) => new Date(+now + ms);

    await each(`SELECT id FROM offers WHERE status = 'pending' AND expires_at <= $1`, [now], (o) => waitlist.expireOffer(o.id));
    await each(`SELECT id FROM freed_slots WHERE state = 'sleeping' AND wake_at <= $1 ORDER BY id`, [now], (f) => waitlist.wake(f.id));
    await each(`SELECT id FROM bookings WHERE status = 'pending' AND pending_until <= $1`, [now], (b) => bookings.expirePending(b.id));

    await each(
      `SELECT w.id FROM waitlist w JOIN masters m ON m.user_id = w.master_id
       WHERE w.status <> 'closed' AND (SELECT max(date) FROM waitlist_days WHERE waitlist_id = w.id) < ($1::timestamptz AT TIME ZONE m.timezone)::date`,
      [now], (w) => waitlist.closePast(w.id));

    await each(upcoming('reminded_24h_at'), [plus(3 * HOUR), plus(DAY), 24], reminder('reminded_24h_at', 'Напоминание', visitButtons));
    await each(upcoming('reminded_2h_at'), [now, plus(2 * HOUR), 2.5], reminder('reminded_2h_at', 'Скоро визит', visitButtons));

    await each(
      `SELECT b.id, b.client_id, b.master_id, m.first_name, m.last_name, m.status AS master_status,
         (SELECT string_agg(service_id::text, '-' ORDER BY service_id) FROM booking_services WHERE booking_id = b.id) AS service_ids
       FROM bookings b JOIN masters m ON m.user_id = b.master_id
       WHERE b.status = 'booked' AND b.ends_at <= $1`, [now], (b) => tx(pool, async (c) => {
        const { rowCount } = await c.query(`UPDATE bookings SET status = 'done' WHERE id = $1 AND status = 'booked'`, [b.id]);
        if (rowCount && b.client_id) {
          await notify(c, b.client_id, 'review', `Как прошёл визит? Мастер: ${fullName(b)}. Отзыв поможет другим выбрать.`,
            { buttons: [{ text: 'Оставить отзыв', path: `/bookings/${b.id}/review` },
              ...(b.master_status === 'published' ? [{ text: 'Записаться ещё раз', path: `/m/${b.master_id}?services=${b.service_ids || ''}` }] : [])] });
        }
      }));

    await each(
      `SELECT m.*, max(w.ends_at) AS last FROM masters m JOIN windows w ON w.master_id = m.user_id
       WHERE m.status = 'published' GROUP BY m.user_id`, [], (m) => tx(pool, async (c) => {
        const last = dateOf(m.last, m.timezone);
        const today = dateOf(now, m.timezone);
        if (last < today || last > addDays(today, 7) || m.windows_reminded_for === last) return;
        await c.query('UPDATE masters SET windows_reminded_for = $2 WHERE user_id = $1', [m.user_id, last]);
        await notify(c, m.user_id, 'windows_end', 'Выложенные окошки скоро закончатся. Откройте следующий месяц, чтобы клиентки могли записаться.',
          { buttons: [{ text: 'Выложить окошки', path: '/master/windows' }] });
      }));

    await pool.query('DELETE FROM sessions WHERE expires_at < $1', [now]);
    await pool.query('DELETE FROM login_requests WHERE expires_at < $1', [plus(-DAY)]);
    await notifier.deliverDue();
  }
  return { run };
}
