import { fail } from './errors.js';
import { DAY, addDays, dateOf, dayBounds, isDate } from './time.js';
import { dayStates, loadFreed, loadRanges, merge, openStarts, startsFor, subtract } from './slots.js';
import { isBlocked, pickServices } from './common.js';

const PLACES = ['salon', 'home', 'visit'];
const group = (rows, key) => rows.reduce((m, r) => m.set(r[key], [...(m.get(r[key]) || []), r]), new Map());

export function createCatalog({ pool, clock, storage }) {
  const photo = (p) => ({ id: p.id, small: storage.url(`${p.key}-s.webp`), large: storage.url(`${p.key}-l.webp`) });

  const card = (m) => ({
    id: m.user_id, firstName: m.first_name, lastName: m.last_name, about: m.about, placeType: m.place_type, salon: m.salon,
    city: m.city, address: m.address, channel: m.channel, timezone: m.timezone, leadMinutes: m.lead_minutes,
    rating: m.rating && Number(m.rating), reviewsCount: m.reviews_count,
  });

  const SELECT = `SELECT m.*, r.rating, COALESCE(r.reviews_count, 0) AS reviews_count FROM masters m
    LEFT JOIN (SELECT b.master_id, round(avg(rating), 1) AS rating, count(*) AS reviews_count
               FROM reviews r JOIN bookings b ON b.id = r.booking_id WHERE NOT r.hidden GROUP BY 1) r ON r.master_id = m.user_id`;

  async function withDetails(rows) {
    const ids = rows.map((m) => m.user_id);
    const [s, p] = await Promise.all([
      pool.query('SELECT * FROM services WHERE master_id = ANY($1) AND active ORDER BY category_id, id', [ids]),
      pool.query('SELECT * FROM photos WHERE master_id = ANY($1) ORDER BY position, id', [ids]),
    ]);
    const services = group(s.rows, 'master_id');
    const photos = group(p.rows, 'master_id');
    return rows.map((m) => ({
      ...card(m),
      services: (services.get(m.user_id) || []).map((x) => ({ id: x.id, categoryId: x.category_id, name: x.name, price: x.price, minutes: x.minutes })),
      photos: (photos.get(m.user_id) || []).map(photo),
    }));
  }

  async function masters({ q, category, place }) {
    // Каждое слово запроса должно найтись в имени, салоне или услуге.
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5)
      .map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`);
    const { rows } = await pool.query(
      `${SELECT} WHERE m.status = 'published' AND EXISTS (SELECT 1 FROM services s WHERE s.master_id = m.user_id AND s.active)
         AND ($1::text IS NULL OR m.place_type = $1)
         AND ($2::int IS NULL OR EXISTS (SELECT 1 FROM services s WHERE s.master_id = m.user_id AND s.active AND s.category_id = $2))
         AND (SELECT bool_and(lower(m.first_name || ' ' || m.last_name || ' ' || m.salon || ' ' || COALESCE(
                (SELECT string_agg(s.name || ' ' || c.name, ' ') FROM services s JOIN categories c ON c.id = s.category_id
                 WHERE s.master_id = m.user_id AND s.active), '')) LIKE w) FROM unnest($3::text[]) w) IS NOT FALSE
       ORDER BY r.rating DESC NULLS LAST, m.last_name LIMIT 200`,
      [PLACES.includes(place) ? place : null, Number(category) || null, words]);
    return withDetails(rows);
  }

  async function findMaster(id, viewer) {
    const { rows } = await pool.query(`${SELECT} WHERE m.user_id = $1`, [Number(id) || 0]);
    const m = rows[0];
    if (!m || (m.status !== 'published' && m.user_id !== viewer?.id && !viewer?.is_admin)) fail('Мастер не найден или пока не принимает записи', 404);
    return m;
  }

  const reviewsOf = async (masterId, limit = 50) => (await pool.query(
    `SELECT b.id, r.rating, r.text, r.created_at, CASE WHEN u.deleted_at IS NULL THEN split_part(u.name, ' ', 1) ELSE u.name END AS author, b.master_id,
       m.first_name || ' ' || m.last_name AS master,
       (SELECT string_agg(name, ', ' ORDER BY service_id) FROM booking_services WHERE booking_id = b.id) AS services
     FROM reviews r JOIN bookings b ON b.id = r.booking_id JOIN users u ON u.id = b.client_id JOIN masters m ON m.user_id = b.master_id
     WHERE NOT r.hidden AND m.status = 'published' AND ($1::bigint IS NULL OR b.master_id = $1) ORDER BY r.created_at DESC LIMIT $2`,
    [masterId, limit])).rows;

  async function master(id, viewer) {
    const m = await findMaster(id, viewer);
    const [full] = await withDetails([m]);
    const mine = viewer && viewer.id !== m.user_id;
    // Адрес прошлого выезда подставляем, чтобы не вводить его снова.
    const { rows: [last] } = mine && m.place_type === 'visit' ? await pool.query(
      `SELECT client_address FROM bookings WHERE client_id = $1 AND master_id = $2 AND client_address <> '' ORDER BY id DESC LIMIT 1`, [viewer.id, m.user_id]) : { rows: [] };
    return { ...full, blocked: Boolean(mine) && await isBlocked(pool, m.user_id, viewer.id), lastAddress: last?.client_address || '', status: m.status, today: dateOf(clock(), m.timezone), reviews: await reviewsOf(m.user_id) };
  }

  /** При переносе собственная запись не мешает выбрать соседнее время. */
  async function ownBooking(userId, bookingId) {
    if (!bookingId) return null;
    const { rows } = await pool.query('SELECT id FROM bookings WHERE id = $1 AND client_id = $2', [Number(bookingId) || 0, userId || 0]);
    return rows[0]?.id;
  }
  const parseIds = (s) => String(s || '').split(/[-,]/).filter(Boolean).map(Number);

  async function days(id, query, viewer) {
    const m = await findMaster(id, viewer);
    const services = await pickServices(pool, m.user_id, parseIds(query.services));
    const today = dateOf(clock(), m.timezone);
    const from = isDate(query.from) && query.from > today ? query.from : today;
    const to = isDate(query.to) && query.to < addDays(from, 62) ? query.to : addDays(from, 31);
    const ranges = await loadRanges(pool, [m.user_id], dayBounds(from, m.timezone)[0], dayBounds(to, m.timezone)[1],
      [await ownBooking(viewer?.id, query.booking)]);
    ranges.freed = await loadFreed(pool, [m.user_id], clock());
    return dayStates(ranges, services.minutes, clock(), m.lead_minutes, m.timezone);
  }

  async function slots(id, query, viewer) {
    const m = await findMaster(id, viewer);
    if (!isDate(query.date)) fail('Выберите дату');
    const services = await pickServices(pool, m.user_id, parseIds(query.services));
    const starts = await startsFor(pool, m, dayBounds(query.date, m.timezone), services.minutes, clock(), [await ownBooking(viewer?.id, query.booking)]);
    return { minutes: services.minutes, total: services.total, starts };
  }

  /** Свободные окошки всех мастеров на две недели, сгруппированные по дням. */
  async function openWindows({ category }) {
    const list = await masters({ category });
    const now = clock();
    const { windows, busy } = await loadRanges(pool, list.map((m) => m.id), now, new Date(+now + 14 * DAY));
    const w = group(windows, 'master');
    const b = group(busy, 'master');
    const freed = group(await loadFreed(pool, list.map((m) => m.id), now), 'master');
    const result = {};
    for (const m of list) {
      const services = m.services.filter((s) => !Number(category) || s.categoryId === Number(category));
      if (!services.length) continue;
      const shortest = services.reduce((a, s) => (s.minutes < a.minutes ? s : a));
      const starts = openStarts(subtract(merge(w.get(m.id) || []), b.get(m.id) || []), shortest.minutes, now, m.leadMinutes, freed.get(m.id));
      for (const [date, times] of group(starts.map((s) => ({ date: dateOf(s, m.timezone), s })), 'date')) {
        const { photos, about, services: _, ...brief } = m;
        (result[date] ??= []).push({ master: { ...brief, photo: photos[0]?.small }, service: shortest, starts: times.map((t) => t.s) });
      }
    }
    return Object.keys(result).sort().map((date) => ({ date, items: result[date] }));
  }

  return { masters, master, days, slots, openWindows, reviewsOf, photo };
}
