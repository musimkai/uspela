import { DateTime } from 'luxon';
import { createCore } from '../server/core.js';
import { createPool, migrate } from '../server/db.js';

export const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://uspela:uspela@localhost:5432/uspela_test';
const TZ = 'Europe/Moscow';
export const iso = (date, time) => DateTime.fromISO(`${date}T${time}`, { zone: TZ }).toUTC().toISO();

export async function setup(options = {}) {
  if (!/test/.test(new URL(TEST_DB).pathname)) throw new Error('Тесты очищают базу. В имени тестовой базы должно быть слово test');
  const pool = createPool(TEST_DB);
  await migrate(pool);
  const t = { pool, now: new Date(iso('2026-12-24', '12:00')) };
  t.clock = () => new Date(t.now);
  t.set = (s) => { t.now = new Date(iso(...s.split('T'))); };
  t.tick = (min) => { t.now = new Date(+t.now + min * 60_000); };
  t.core = createCore({ pool, clock: t.clock, jobs: { send: async () => {} }, ...options });
  return t;
}
export async function reset(t) {
  await t.pool.query('TRUNCATE users, messages, login_requests RESTART IDENTITY CASCADE');
  t.set('2026-12-24T12:00');
}
export async function makeClient(t, name) {
  return (await t.pool.query('INSERT INTO users (name, role, consent_at) VALUES ($1, $2, now()) RETURNING id', [name, 'client'])).rows[0].id;
}
export async function makeMaster(t, { windows = {}, place = 'home', name = 'Вера' } = {}) {
  const { rows: [u] } = await t.pool.query(`INSERT INTO users (name, role, consent_at) VALUES ($1, 'master', now()) RETURNING id`, [name]);
  await t.pool.query(
    `INSERT INTO masters (user_id, first_name, last_name, place_type, city, address, address_private, status)
     VALUES ($1, $2, 'Соколова', $3, 'Москва', 'Лесная, 5', 'кв. 17, домофон 17', 'published')`, [u.id, name, place]);
  const add = async (n, price, min) => (await t.pool.query(
    'INSERT INTO services (master_id, category_id, name, price, minutes) VALUES ($1, 1, $2, $3, $4) RETURNING id', [u.id, n, price, min])).rows[0].id;
  const master = { id: u.id, long: await add('Педикюр', 3000, 120), short: await add('Маникюр', 2000, 60) };
  if (Object.keys(windows).length) await t.core.bookings.setDays(u.id, windows);
  return master;
}
export const waits = (t, client, master, date, { services = [master.long], from, to } = {}) =>
  t.core.waitlist.join(client, { masterId: master.id, serviceIds: services, dates: [].concat(date), timeFrom: from, timeTo: to });
export const booking = async (t, id) => (await t.pool.query('SELECT * FROM bookings WHERE id = $1', [id])).rows[0];
export const messages = async (t, userId) => (await t.pool.query('SELECT * FROM messages WHERE user_id = $1 ORDER BY id', [userId])).rows;
