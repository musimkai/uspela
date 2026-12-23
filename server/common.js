import { fail } from './errors.js';
import { local, human } from './time.js';

export const fullName = (m) => `${m.first_name} ${m.last_name}`.trim();
export const rub = (n) => `${n.toLocaleString('ru-RU').replace(/\s/g, ' ')} ₽`;
export const when = (date, master) => human(date, master.timezone);

/** Все изменения расписания мастера идут по одному: блокируем его строку. */
export async function lockMaster(c, masterId) {
  const { rows } = await c.query('SELECT * FROM masters WHERE user_id = $1 FOR UPDATE', [masterId]);
  return rows[0] || fail('Мастер не найден', 404);
}

export async function pickServices(db, masterId, ids, { strict = true } = {}) {
  const unique = [...new Set((ids || []).map(Number))];
  if (!unique.length || unique.some((n) => !Number.isSafeInteger(n))) fail('Выберите хотя бы одну услугу');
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
