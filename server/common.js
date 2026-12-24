import { fail } from './errors.js';
import { DAY, local, human } from './time.js';
import { LATE_CANCEL_LIMIT, MAX_BOOKINGS, MAX_BOOKINGS_PER_MASTER, MAX_SERVICES_PER_VISIT, TRUST_DAYS } from './rules.js';
import { merge, subtract } from './slots.js';

/** Имя, адрес и прочее в одну строку: переносы и невидимые знаки позволяли бы подделать вид сообщения бота. */
export const oneLine = (s, max) => String(s ?? '').replace(/[\p{Cc}\s]+/gu, ' ').replace(/\p{Cf}/gu, '').trim().slice(0, max).trim();
export const fullName = (m) => `${m.first_name} ${m.last_name}`.trim();
export const rub = (n) => `${n.toLocaleString('ru-RU').replace(/\s/g, ' ')} ₽`;
export const when = (date, master) => human(date, master.timezone);

/** Все изменения расписания мастера идут по одному: блокируем его строку. */
export async function lockMaster(c, masterId) {
  const { rows } = await c.query('SELECT * FROM masters WHERE user_id = $1 FOR UPDATE', [masterId]);
  return rows[0] || fail('Мастер не найден', 404);
}

/** Записи одной клиентки к разным мастерам тоже идут по одной. Порядок всегда такой: сначала мастер, потом клиентка. */
export async function lockClient(c, clientId) {
  const { rows: [u] } = await c.query('SELECT deleted_at FROM users WHERE id = $1 FOR NO KEY UPDATE', [clientId]);
  if (!u || u.deleted_at) fail('Профиль удалён. Войдите заново', 401);
}

export const isBlocked = async (db, masterId, clientId) =>
  (await db.query('SELECT 1 FROM blocks WHERE master_id = $1 AND client_id = $2', [masterId, clientId])).rowCount > 0;
/** Мастер видит только тех, кто записывался к ней или ждал в очереди. */
export const knows = async (db, masterId, clientId) => (await db.query(
  `SELECT 1 WHERE EXISTS (SELECT 1 FROM bookings WHERE master_id = $1 AND client_id = $2)
     OR EXISTS (SELECT 1 FROM waitlist WHERE master_id = $1 AND client_id = $2)`, [masterId, clientId])).rowCount > 0;
export const BLOCKED_TEXT = 'Этот мастер не принимает от вас записи. Выберите другого';

/** Текст отказа, если будущих записей уже слишком много, иначе null. */
export async function overLimit(db, clientId, masterId, now, exceptId = null) {
  const { rows: [r] } = await db.query(
    `SELECT count(*) AS total, count(*) FILTER (WHERE master_id = $2) AS here FROM bookings
     WHERE client_id = $1 AND status IN ('pending', 'booked') AND starts_at > $3 AND id IS DISTINCT FROM $4`,
    [clientId, masterId, now, exceptId]);
  if (r.here >= MAX_BOOKINGS_PER_MASTER) return `К одному мастеру можно держать ${MAX_BOOKINGS_PER_MASTER} будущие записи. Новую можно сделать после визита или отмены`;
  if (r.total >= MAX_BOOKINGS) return `Можно держать ${MAX_BOOKINGS} будущих записей. Новую можно сделать после визита или отмены`;
  return null;
}

/** После двух поздних отмен или одной неявки за 90 дней запись подтверждает мастер. */
export async function needsApproval(db, clientId, now) {
  const { rows: [r] } = await db.query(
    `SELECT count(*) FILTER (WHERE late_cancel AND cancelled_at > $2) AS late,
       count(*) FILTER (WHERE status = 'no_show' AND starts_at > $2) AS missed
     FROM bookings WHERE client_id = $1`, [clientId, new Date(now - TRUST_DAYS * DAY)]);
  return r.late >= LATE_CANCEL_LIMIT || r.missed > 0;
}

/** Промежуток целиком лежит в рабочих окнах. */
export const covered = (windows, start, end) => !subtract([{ start, end }], merge(windows)).length;

export const askMaster = (notify, c, master, booking, clientName, services) => notify(c, master.user_id, 'master_pending',
  `${clientName} хочет записаться: ${when(booking.starts_at, master)}, ${services}. У клиентки были поздние отмены или неявка, поэтому нужно ваше решение.`,
  { urgent: true, aboutId: booking.client_id, buttons: [{ text: 'Подтвердить', action: `booking.approve:${booking.id}` }, { text: 'Отказать', action: `booking.reject:${booking.id}` }] });

export async function pickServices(db, masterId, ids, { strict = true } = {}) {
  const unique = [...new Set((Array.isArray(ids) ? ids : []).map(Number))];
  if (!unique.length || unique.some((n) => !Number.isSafeInteger(n))) fail('Выберите хотя бы одну услугу');
  if (unique.length > MAX_SERVICES_PER_VISIT) fail(`За один визит можно выбрать до ${MAX_SERVICES_PER_VISIT} услуг`);
  const { rows } = await db.query(
    'SELECT * FROM services WHERE master_id = $1 AND id = ANY($2) AND active ORDER BY id',
    [masterId, unique],
  );
  if (rows.length !== unique.length) {
    if (!strict) return null;
    fail('Мастер изменил прайс. Выберите услуги заново', 409);
  }
  return {
    list: rows,
    ids: rows.map((s) => s.id),
    minutes: rows.reduce((a, s) => a + s.minutes, 0),
    total: rows.reduce((a, s) => a + s.price, 0),
    names: rows.map((s) => s.name).join(', '),
  };
}

export async function saveBookingServices(c, bookingId, services) {
  for (const s of services.list) {
    await c.query(
      'INSERT INTO booking_services (booking_id, service_id, name, price, minutes) VALUES ($1, $2, $3, $4, $5)',
      [bookingId, s.id, s.name, s.price, s.minutes],
    );
  }
}

export async function clientIsBusy(db, clientId, start, end, exceptId = null) {
  const { rows } = await db.query(
    `SELECT 1 FROM bookings WHERE client_id = $1 AND status IN ('pending', 'booked')
       AND starts_at < $3 AND ends_at > $2 AND id IS DISTINCT FROM $4 LIMIT 1`,
    [clientId, start, end, exceptId],
  );
  return rows.length > 0;
}

/** Адрес для клиентки с подтверждённой записью: вместе со скрытой частью. */
export function fullAddress(m, clientAddress = '') {
  if (m.place_type === 'visit') return `Мастер приедет к вам: ${clientAddress}`;
  return [m.salon && `«${m.salon}»`, m.city, m.address, m.address_private, m.directions && `Как найти: ${m.directions}`]
    .filter(Boolean).join(', ');
}

export const dayLabel = (date, tz) => local(date, tz).toFormat('d MMMM');
