// Примеры: мастера, прайс, окошки, отзывы. Все люди и адреса придуманы.
import sharp from 'sharp';
import { ART } from './demo-art.js';
import { createCore } from './core.js';
import { createStorage } from './storage.js';
import { addDays, at, dateOf, local } from './time.js';

// Фото кешируются навсегда, поэтому у новых рисунков новый ключ.
const KEY = 'demo4';
async function putPhotos({ pool, storage, id, i }) {
  for (const [j, art] of ART[i].entries()) {
    const key = `${KEY}-${i}-${j}`;
    for (const [suffix, size] of [['l', 900], ['s', 480]]) await storage.put(`${key}-${suffix}.webp`, await sharp(art).resize(size).webp().toBuffer());
    await pool.query('INSERT INTO photos (master_id, key, position) VALUES ($1, $2, $3)', [id, key, j]);
  }
}

/** Меняет рисунки прежних версий на новые. Фото, загруженные людьми, не трогает. */
export async function refreshDemoArt({ pool, config }) {
  const { rows } = await pool.query("SELECT id, master_id, key FROM photos WHERE key ~ '^(seed|demo[0-9]+)-[0-9]-[0-9]$' AND NOT starts_with(key, $1) ORDER BY key", [`${KEY}-`]);
  const storage = createStorage(config, pool);
  for (const [i] of ART.entries()) {
    const old = rows.filter((r) => r.key.split('-')[1] === String(i));
    if (!old.length) continue;
    await putPhotos({ pool, storage, id: old[0].master_id, i });
    await pool.query('DELETE FROM photos WHERE id = ANY($1)', [old.map((r) => r.id)]);
    for (const r of old) for (const suffix of ['l', 's']) await storage.remove(`${r.key}-${suffix}.webp`);
  }
}

/** Добавляет примеры в пустую базу. Возвращает false, если мастера уже есть. */
export async function seedDemo({ pool, config }) {
  if ((await pool.query('SELECT 1 FROM masters LIMIT 1')).rowCount) return false;
  const core = createCore({ pool, jobs: { send: async () => {} } });
  const storage = createStorage(config, pool);
  const tz = config.timezone;
  const today = dateOf(new Date(), tz);

  const user = async (name, role) => {
    const { rows: [u] } = await pool.query(`INSERT INTO users (name, role, consent_at, timezone) VALUES ($1, $2, now(), $3) RETURNING id`, [name, role, tz]);
    await pool.query(`INSERT INTO messenger_accounts (user_id, messenger, external_id) VALUES ($1, 'dev', $2)`, [u.id, name.toLowerCase()]);
    return u.id;
  };

  const MASTERS = [
    { name: ['Вера', 'Соколова'], place: ['home', '', 'Лесная, 5', 'кв. 17, домофон 17'], about: 'Маникюр и педикюр. Работаю спокойно и без спешки, инструменты стерилизую.', hours: ['10:00', '19:00'], off: [6, 7], services: [[1, 'Маникюр с покрытием', 2200, 90], [1, 'Снятие и уход', 900, 30], [2, 'Педикюр', 2800, 120]] },
    { name: ['Алина', 'Мороз'], place: ['salon', 'Тихий двор', 'Пятницкая, 18', '2 этаж'], about: 'Стригу и окрашиваю. Перед первой стрижкой обязательно поговорим о том, как вы укладываете волосы.', hours: ['11:00', '20:00'], off: [1, 2], services: [[5, 'Стрижка', 2500, 60], [5, 'Окрашивание корней', 4200, 120], [5, 'Укладка', 1800, 60]] },
    { name: ['Диана', 'Левина'], place: ['visit', '', '', ''], about: 'Приезжаю со своим светом и кушеткой.', hours: ['09:00', '18:00'], off: [7], services: [[3, 'Наращивание ресниц', 3200, 120], [4, 'Коррекция бровей', 1300, 45], [4, 'Ламинирование бровей', 2100, 60]] },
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
    await putPhotos({ pool, storage, id, i });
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
  return true;
}
