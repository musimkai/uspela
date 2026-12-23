// Примеры для разработки: мастера, прайс, окошки, отзывы. Все люди и адреса придуманы.
import sharp from 'sharp';
import { config } from './config.js';
import { createCore } from './core.js';
import { createPool, migrate } from './db.js';
import { createStorage } from './storage.js';
import { addDays, at, dateOf, local } from './time.js';

if (process.env.NODE_ENV === 'production') throw new Error('Примеры нельзя загружать в рабочую базу');
const pool = createPool(config.databaseUrl);
await migrate(pool);
if ((await pool.query('SELECT 1 FROM masters LIMIT 1')).rowCount) {
  console.log('В базе уже есть мастера, примеры не добавлены');
  process.exit(0);
}
const core = createCore({ pool, jobs: { send: async () => {} } });
const storage = createStorage(config);
const tz = config.timezone;
const today = dateOf(new Date(), tz);

const user = async (name, role) => {
  const { rows: [u] } = await pool.query(`INSERT INTO users (name, role, consent_at, timezone) VALUES ($1, $2, now(), $3) RETURNING id`, [name, role, tz]);
  await pool.query(`INSERT INTO messenger_accounts (user_id, messenger, external_id) VALUES ($1, 'dev', $2)`, [u.id, name.toLowerCase()]);
  return u.id;
};
const swatch = (a, b, c) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><rect width="900" height="900" fill="${a}"/>${[0, 1, 2, 3].map((i) => `<rect x="${95 + i * 185}" y="${270 - [0, 70, 50, -40][i]}" width="150" height="430" rx="75" fill="${i % 2 ? b : c}"/>`).join('')}</svg>`);

const MASTERS = [
  { name: ['Вера', 'Соколова'], place: ['home', '', 'Лесная, 5', 'кв. 17, домофон 17'], about: 'Маникюр и педикюр. Работаю спокойно и без спешки, инструменты стерилизую.', hours: ['10:00', '19:00'], off: [6, 7], colors: ['#e9d6cf', '#a51e3b', '#d8707f'], services: [[1, 'Маникюр с покрытием', 2200, 90], [1, 'Снятие и уход', 900, 30], [2, 'Педикюр', 2800, 120]] },
  { name: ['Алина', 'Мороз'], place: ['salon', 'Тихий двор', 'Пятницкая, 18', '2 этаж'], about: 'Стригу и окрашиваю. Перед первой стрижкой обязательно поговорим о том, как вы укладываете волосы.', hours: ['11:00', '20:00'], off: [1, 2], colors: ['#cfdcd9', '#6b3f2a', '#b98352'], services: [[5, 'Стрижка', 2500, 60], [5, 'Окрашивание корней', 4200, 120], [5, 'Укладка', 1800, 60]] },
  { name: ['Диана', 'Левина'], place: ['visit', '', '', ''], about: 'Приезжаю со своим светом и кушеткой.', hours: ['09:00', '18:00'], off: [7], colors: ['#dad4e6', '#2c2a3a', '#7c6f9c'], services: [[3, 'Наращивание ресниц', 3200, 120], [4, 'Коррекция бровей', 1300, 45], [4, 'Ламинирование бровей', 2100, 60]] },
];
const [anya, vika] = [await user('Аня', 'client'), await user('Вика', 'client')];
for (const [i, m] of MASTERS.entries()) {
  const id = await user(m.name.join(' '), 'master');
  const [type, salon, address, secret] = m.place;
  await pool.query(
    `INSERT INTO masters (user_id, first_name, last_name, about, place_type, salon, city, address, address_private, timezone, status, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'published', now())`, [id, ...m.name, m.about, type, salon, config.city, address, secret, tz]);
  const services = [];
  for (const s of m.services) services.push((await pool.query('INSERT INTO services (master_id, category_id, name, price, minutes) VALUES ($1, $2, $3, $4, $5) RETURNING *', [id, ...s])).rows[0]);
  const [a, b, c] = m.colors;
  for (const [j, colors] of [[a, b, c], [c, a, b]].entries()) {
    const key = `seed-${i}-${j}`;
    for (const [suffix, size] of [['l', 900], ['s', 480]]) await storage.put(`${key}-${suffix}.webp`, await sharp(swatch(...colors)).resize(size).webp().toBuffer());
    await pool.query('INSERT INTO photos (master_id, key, position) VALUES ($1, $2, $3)', [id, key, j]);
  }
  const days = {};
  for (let d = today, n = 0; n < 30; n++, d = addDays(d, 1)) days[d] = m.off.includes(local(at(d, '12:00', tz), tz).weekday) ? [] : [m.hours];
  await core.bookings.setDays(id, days);

  // Прошлый визит с отзывом.
  const start = at(addDays(today, -7 - i), '12:00', tz);
  const s = services[0];
  const { rows: [v] } = await pool.query(
    `INSERT INTO bookings (master_id, client_id, starts_at, ends_at, total, status, created_at) VALUES ($1, $2, $3, $4, $5, 'done', $3) RETURNING id`,
    [id, i % 2 ? vika : anya, start, new Date(+start + s.minutes * 60_000), s.price]);
  await pool.query('INSERT INTO booking_services VALUES ($1, $2, $3, $4, $5)', [v.id, s.id, s.name, s.price, s.minutes]);
  await pool.query('INSERT INTO reviews (booking_id, rating, text, created_at) VALUES ($1, $2, $3, now())', [v.id, 5 - (i === 1), ['Аккуратно и вовремя. Покрытие держится третью неделю.', 'Стрижка хорошая, но начали на десять минут позже.', 'Приехала со всем своим, дома чисто. Ресницы лёгкие.'][i]]);
}
await pool.end();
console.log('Примеры добавлены. Войти можно под именами: Аня, Вика, Вера Соколова, Алина Мороз, Диана Левина');
