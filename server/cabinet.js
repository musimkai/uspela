import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { tx } from './db.js';
import { fail } from './errors.js';
import { MAX_SERVICES, TIMEZONES, breakOf } from './rules.js';
import { addDays, dateOf, dayBounds, humanTime, isDate } from './time.js';
import { fullAddress, fullName, knows, lockMaster, oneLine, when } from './common.js';

const MAX_PHOTOS = 20;
const text = (v, max) => String(v ?? '').trim().slice(0, max);

const PHOTO_FORMATS = ['jpeg', 'png', 'webp', 'heif'];

export function createCabinet({ pool, clock, notify, waitlist, storage, catalog, config }) {
  let photoQueue = Promise.resolve(); // большие фото обрабатываем по одному, иначе не хватит памяти
  /** Ссылка через бота: клиентка попадает к мастеру внутри мессенджера, и бот сразу может ей писать. */
  const share = (id) => ({
    ...(config.telegram.token && config.telegram.username && { telegram: `https://t.me/${config.telegram.username}?start=m${id}` }),
    ...(config.max.token && config.max.username && { max: `https://max.ru/${config.max.username}?start=m${id}` }),
    site: `${config.publicUrl}/m/${id}`,
  });

  async function get(userId) {
    await pool.query('INSERT INTO masters (user_id, city, timezone) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [userId, config.city, config.timezone]);
    const { rows: [m] } = await pool.query('SELECT * FROM masters WHERE user_id = $1', [userId]);
    const { rows: services } = await pool.query(
      'SELECT id, category_id AS "categoryId", name, price, minutes FROM services WHERE master_id = $1 AND active ORDER BY category_id, id', [userId]);
    const { rows: photos } = await pool.query('SELECT * FROM photos WHERE master_id = $1 ORDER BY position, id', [userId]);
    const { rows: [w] } = await pool.query('SELECT max(ends_at) AS last FROM windows WHERE master_id = $1 AND ends_at > $2', [userId, clock()]);
    const missing = {
      profile: !m.first_name || !m.last_name,
      place: !m.place_type || !m.city || (m.place_type !== 'visit' && !m.address) || (m.place_type === 'salon' && !m.salon),
      services: !services.length || !photos.length,
      windows: !w.last,
    };
    return {
      id: m.user_id, firstName: m.first_name, lastName: m.last_name, about: m.about, placeType: m.place_type, salon: m.salon, city: m.city,
      address: m.address, addressPrivate: m.address_private, directions: m.directions, channel: m.channel, timezone: m.timezone,
      leadMinutes: m.lead_minutes, breakMinutes: breakOf(m), share: share(m.user_id),
      status: m.status, statusReason: m.status_reason, services, photos: photos.map(catalog.photo), missing,
      windowsUntil: w.last && dateOf(w.last, m.timezone), today: dateOf(clock(), m.timezone),
    };
  }

  async function saveProfile(userId, b) {
    const first = oneLine(b.firstName, 40) || fail('Напишите имя');
    const last = oneLine(b.lastName, 40) || fail('Напишите фамилию');
    await get(userId);
    await pool.query('UPDATE masters SET first_name = $2, last_name = $3, about = $4 WHERE user_id = $1', [userId, first, last, text(b.about, 600)]);
    return get(userId);
  }

  async function savePlace(userId, b) {
    if (!['salon', 'home', 'visit'].includes(b.placeType)) fail('Выберите, где вы принимаете');
    const city = oneLine(b.city, 60) || fail('Напишите город');
    const salon = b.placeType === 'salon' ? oneLine(b.salon, 80) || fail('Напишите название салона') : '';
    const visit = b.placeType === 'visit';
    const address = visit ? '' : oneLine(b.address, 200) || fail('Напишите улицу и дом');
    let channel = text(b.channel, 100).replace(/^(https?:\/\/)?(t\.me|telegram\.me)\//i, '').replace(/^@/, '');
    if (channel && !/^[a-z0-9_]{4,32}$/i.test(channel)) fail('Проверьте имя телеграм-канала: латинские буквы, цифры и подчёркивание');
    const tz = text(b.timezone, 60) || config.timezone;
    if (!TIMEZONES.includes(tz) && tz !== config.timezone) fail('Выберите часовой пояс');
    await get(userId);
    await tx(pool, async (c) => {
    const old = await lockMaster(c, userId);
    if (old.timezone !== tz) {
      const { rowCount } = await c.query('SELECT 1 FROM windows WHERE master_id = $1 AND ends_at > $2 LIMIT 1', [userId, clock()]);
      if (rowCount) fail('Чтобы сменить часовой пояс, сначала закройте все будущие окошки', 409);
    }
    const { rows: [next] } = await c.query(
      `UPDATE masters SET place_type = $2, salon = $3, city = $4, address = $5, address_private = $6, directions = $7, channel = $8, timezone = $9 WHERE user_id = $1 RETURNING *`,
      [userId, b.placeType, salon, city, address, visit ? '' : oneLine(b.addressPrivate, 200), visit ? '' : text(b.directions, 400), channel, tz]);
    // Записанные едут по адресу из прошлого сообщения, поэтому о перемене места пишем каждой.
    const { rows: visits } = await c.query(
      `SELECT * FROM bookings WHERE master_id = $1 AND client_id IS NOT NULL AND status IN ('booked', 'pending') AND starts_at > $2 ORDER BY starts_at`, [userId, clock()]);
    if (visit) {
      if (visits.some((v) => !v.client_address)) fail('Клиентки уже записаны по прежнему адресу. Перейти на выезд можно после этих визитов или их отмены', 409);
      await waitlist.closeFor(c, next, { noAddress: true, why: 'теперь выезжает к клиенткам, и для записи нужен ваш адрес' });
    } else if (old.place_type && fullAddress(old) !== fullAddress(next)) {
      for (const v of visits.filter((x) => x.status === 'booked')) {
        await notify(c, v.client_id, 'moved', `Мастер изменил адрес. Ваш визит ${when(v.starts_at, next)}, ${fullName(next)}, теперь здесь:\n${fullAddress(next)}`,
          { urgent: true, buttons: [{ text: 'Мои записи', path: '/bookings' }] });
      }
    }
    });
    return get(userId);
  }

  function serviceFields(b) {
    const name = oneLine(b.name, 80) || fail('Напишите название услуги');
    const price = Number(b.price);
    const minutes = Number(b.minutes);
    if (!Number.isInteger(price) || price < 0 || price > 1_000_000) fail('Укажите цену в рублях');
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 720) fail('Укажите длительность от 5 минут до 12 часов');
    if (!Number.isInteger(Number(b.categoryId))) fail('Выберите вид услуги');
    return [Number(b.categoryId), name, price, minutes];
  }
  async function saveService(userId, b, id) {
    const f = serviceFields(b);
    await get(userId);
    try {
      if (id) {
        const { rowCount } = await pool.query(
          'UPDATE services SET category_id = $3, name = $4, price = $5, minutes = $6 WHERE id = $1 AND master_id = $2 AND active', [id, userId, ...f]);
        if (!rowCount) fail('Услуга не найдена', 404);
      } else {
        const { rows: [n] } = await pool.query('SELECT count(*) AS n FROM services WHERE master_id = $1 AND active', [userId]);
        if (n.n >= MAX_SERVICES) fail(`В прайсе может быть до ${MAX_SERVICES} услуг`);
        await pool.query('INSERT INTO services (master_id, category_id, name, price, minutes) VALUES ($1, $2, $3, $4, $5)', [userId, ...f]);
      }
    } catch (e) {
      if (e.code === '23503') fail('Выберите вид услуги');
      throw e;
    }
    return get(userId);
  }
  async function removeService(userId, id) {
    // Услуга остаётся в прошлых записях, поэтому не удаляем, а скрываем.
    await get(userId);
    await tx(pool, async (c) => {
      const master = await lockMaster(c, userId);
      const { rowCount } = await c.query('UPDATE services SET active = false WHERE id = $1 AND master_id = $2 AND active', [id, userId]);
      if (rowCount) await waitlist.closeFor(c, master, { serviceId: id, why: 'больше не делает эту услугу' });
    });
    return get(userId);
  }

  async function addPhoto(userId, buffer) {
    await get(userId);
    const { rows: [n] } = await pool.query('SELECT count(*) AS n FROM photos WHERE master_id = $1', [userId]);
    if (n.n >= MAX_PHOTOS) fail(`Можно загрузить до ${MAX_PHOTOS} фото`);
    let large; let small;
    try {
      const work = photoQueue.then(async () => {
        const img = sharp(buffer, { limitInputPixels: 60_000_000 });
        if (!PHOTO_FORMATS.includes((await img.metadata()).format)) throw new Error('не фото');
        const big = await img.rotate().resize(1400, 1400, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
        return [big, await sharp(big).resize(480, 480, { fit: 'cover' }).webp({ quality: 75 }).toBuffer()];
      });
      photoQueue = work.catch(() => {});
      [large, small] = await work;
    } catch {
      fail('Не получилось открыть фото. Подойдут JPG, PNG или WebP');
    }
    const key = randomUUID();
    await storage.put(`${key}-l.webp`, large);
    await storage.put(`${key}-s.webp`, small);
    await pool.query('INSERT INTO photos (master_id, key, position) VALUES ($1, $2, $3)', [userId, key, n.n]);
    return get(userId);
  }
  async function removePhoto(userId, id) {
    const { rows: [p] } = await pool.query('DELETE FROM photos WHERE id = $1 AND master_id = $2 RETURNING key', [id, userId]);
    if (p) await Promise.all([storage.remove(`${p.key}-l.webp`), storage.remove(`${p.key}-s.webp`)]);
    return get(userId);
  }

  /** Проверки нет: заполненная анкета сразу видна в каталоге. */
  async function publish(userId) {
    const m = await get(userId);
    if (Object.values(m.missing).some(Boolean)) fail('Сначала заполните все шаги анкеты');
    if (m.status === 'hidden') fail('Страница скрыта после жалобы. Напишите нам в обратную связь', 403);
    await pool.query(
      `UPDATE masters SET status = 'published', published_at = COALESCE(published_at, $2) WHERE user_id = $1 AND status IN ('draft', 'paused')`, [userId, clock()]);
    return get(userId);
  }

  /** Новых записей нет, сделанные остаются, предложения очереди отзываются. */
  async function pause(userId) {
    await tx(pool, async (c) => {
      const master = await lockMaster(c, userId);
      if (master.status !== 'published') return;
      await c.query(`UPDATE masters SET status = 'paused' WHERE user_id = $1`, [userId]);
      await waitlist.withdraw(c, { ...master, status: 'paused' });
    });
    return get(userId);
  }

  async function windows(userId, { from, to }) {
    const m = await get(userId);
    if (!isDate(from) || !isDate(to) || to > addDays(from, 62)) fail('Проверьте период');
    const { rows } = await pool.query('SELECT starts_at, ends_at FROM windows WHERE master_id = $1 AND starts_at >= $2 AND starts_at < $3 ORDER BY starts_at',
      [userId, dayBounds(from, m.timezone)[0], dayBounds(to, m.timezone)[1]]);
    const days = {};
    for (const w of rows) {
      const d = dateOf(w.starts_at, m.timezone);
      const endsMidnight = dateOf(w.ends_at, m.timezone) !== d;
      (days[d] ??= []).push([humanTime(w.starts_at, m.timezone), endsMidnight ? '24:00' : humanTime(w.ends_at, m.timezone)]);
    }
    return days;
  }

  async function bookingsList(userId, { from, to }) {
    const m = await get(userId);
    const a = isDate(from) ? from : m.today;
    const b = isDate(to) ? to : addDays(a, 31);
    const { rows } = await pool.query(
      `SELECT b.id, b.starts_at, b.ends_at, b.total, b.status, b.source, b.comment, b.client_address, b.client_confirmed_at, b.no_show_disputed_at, b.client_id,
         COALESCE(b.reminded_24h_at, b.reminded_2h_at) AS reminded_at,
         EXISTS (SELECT 1 FROM blocks x WHERE x.master_id = b.master_id AND x.client_id = b.client_id) AS blocked,
         COALESCE(u.name, b.manual_name) AS client, COALESCE(u.phone, b.manual_phone) AS phone,
         (SELECT string_agg(name, ', ' ORDER BY service_id) FROM booking_services WHERE booking_id = b.id) AS services
       FROM bookings b LEFT JOIN users u ON u.id = b.client_id
       WHERE b.master_id = $1 AND b.status IN ('pending', 'booked', 'done', 'no_show') AND b.starts_at >= $2 AND b.starts_at < $3 ORDER BY b.starts_at`,
      [userId, dayBounds(a, m.timezone)[0], dayBounds(b, m.timezone)[1]]);
    return rows;
  }

  const waiting = async (userId) => {
    const m = await get(userId);
    return (await pool.query(
      `SELECT w.id, d.date, w.time_from, w.time_to, w.minutes, d.joined_at, u.name AS client, w.client_id,
         (SELECT string_agg(name, ', ' ORDER BY id) FROM services WHERE id = ANY(w.service_ids)) AS services,
         EXISTS (SELECT 1 FROM offers o WHERE o.waitlist_id = w.id AND o.status = 'pending' AND (o.starts_at AT TIME ZONE $3)::date = d.date) AS offered
       FROM waitlist w JOIN waitlist_days d ON d.waitlist_id = w.id JOIN users u ON u.id = w.client_id
       WHERE w.master_id = $1 AND w.status = 'active' AND d.date >= $2 ORDER BY d.date, d.joined_at, w.id`, [userId, m.today, m.timezone])).rows;
  };

  /** Карточка клиентки. Телефон виден, только если она записывалась. */
  async function client(userId, clientId) {
    if (!(await knows(pool, userId, clientId))) fail('Клиентка не найдена', 404);
    const { rows: [c] } = await pool.query(
      `SELECT u.id, u.name, u.deleted_at IS NOT NULL AS deleted, CASE WHEN count(b.id) > 0 THEN u.phone END AS phone,
         count(b.id) FILTER (WHERE b.status = 'done') AS visits, count(b.id) FILTER (WHERE b.status = 'no_show') AS no_shows,
         count(b.id) FILTER (WHERE b.status IN ('booked', 'pending') AND b.starts_at > $3) AS upcoming,
         EXISTS (SELECT 1 FROM blocks WHERE master_id = $1 AND client_id = u.id) AS blocked
       FROM users u LEFT JOIN bookings b ON b.client_id = u.id AND b.master_id = $1 WHERE u.id = $2 GROUP BY u.id`, [userId, clientId, clock()]);
    return c;
  }
  const blockedList = async (userId) => (await pool.query(
    'SELECT u.id, u.name FROM blocks x JOIN users u ON u.id = x.client_id WHERE x.master_id = $1 ORDER BY x.created_at DESC', [userId])).rows;

  return { client, blockedList, get, saveProfile, savePlace, saveService, removeService, addPhoto, removePhoto, publish, pause, windows, bookingsList, waiting };
}

export function createAdmin({ pool, notify, waitlist }) {
  const mastersList = async () => (await pool.query(
    `SELECT user_id AS id, first_name AS "firstName", last_name AS "lastName", status, status_reason AS reason, published_at FROM masters
     WHERE status NOT IN ('draft', 'deleted') ORDER BY status = 'hidden' DESC, last_name LIMIT 300`)).rows;

  /** Скрыть страницу после жалобы или вернуть её. На публикацию новых мастеров не влияет. */
  const setMaster = (id, status, reason) => tx(pool, async (c) => {
    if (!['published', 'hidden'].includes(status)) fail('Неизвестный статус');
    const why = text(reason, 300);
    if (status === 'hidden' && !why) fail('Напишите мастеру причину');
    const m = await lockMaster(c, id);
    if (status === 'hidden' ? ['draft', 'deleted'].includes(m.status) : m.status !== 'hidden') fail('Со страницей этого мастера так сделать нельзя', 409);
    await c.query('UPDATE masters SET status = $2, status_reason = $3 WHERE user_id = $1', [id, status, why]);
    if (status === 'hidden') await waitlist.withdraw(c, { ...m, status });
    await notify(c, m.user_id, 'moderation',
      status === 'published' ? `${fullName(m)}, ваша страница снова в каталоге.` : `Вашу страницу скрыли из каталога. Причина: ${why}. Сделанные записи остались. Ответить можно в обратной связи.`,
      { buttons: [{ text: 'Открыть кабинет', path: '/master' }] });
  });

  const feedback = async () => (await pool.query(
    `SELECT f.*, u.name FROM feedback f JOIN users u ON u.id = f.user_id ORDER BY f.status = 'closed', f.id DESC LIMIT 200`)).rows;

  const answer = (id, reply) => tx(pool, async (c) => {
    const r = text(reply, 1000) || fail('Напишите ответ');
    const { rows: [f] } = await c.query(`UPDATE feedback SET status = 'closed', reply = $2 WHERE id = $1 RETURNING user_id`, [id, r]);
    if (!f) fail('Обращение не найдено', 404);
    await notify(c, f.user_id, 'feedback', `Ответ на ваше обращение: ${r}`);
  });

  const hideReview = (id) => pool.query('UPDATE reviews SET hidden = true WHERE booking_id = $1', [id]);

  /** Четыре показателя из плана. Остатки одного окошка (root_id) отдельно не считаем. */
  const stats = async () => (await pool.query(
    `SELECT
       (SELECT count(*) FROM freed_slots WHERE root_id IS NULL AND closed_at IS NOT NULL) AS freed,
       (SELECT count(*) FROM freed_slots WHERE root_id IS NULL AND state = 'filled') AS filled,
       (SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM closed_at - created_at) / 60)::numeric)::int
          FROM freed_slots WHERE root_id IS NULL AND state = 'filled') AS median_minutes,
       (SELECT count(*) FROM bookings WHERE status IN ('done', 'no_show')) AS visits,
       (SELECT count(*) FROM bookings WHERE status = 'no_show') AS no_shows,
       (SELECT count(*) FROM masters WHERE status = 'published') AS masters,
       (SELECT count(*) FROM masters m WHERE m.status = 'published' AND EXISTS
          (SELECT 1 FROM windows w WHERE w.master_id = m.user_id AND w.starts_at > m.published_at + interval '31 days')) AS masters_second_month`)).rows[0];

  return { mastersList, setMaster, feedback, answer, hideReview, stats };
}
