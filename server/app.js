import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { createAccount, renameInMessages } from './account.js';
import { createAuth } from './auth.js';
import { createAdmin, createCabinet } from './cabinet.js';
import { createCatalog } from './catalog.js';
import { oneLine } from './common.js';
import { UserError, fail } from './errors.js';
import { MAX_FEEDBACK_PER_DAY } from './rules.js';
import { tx } from './db.js';
import { createStorage } from './storage.js';
import { dateOf } from './time.js';

const TOPICS = { question: 'Вопрос', complaint: 'Жалоба', bug: 'Сообщение об ошибке', idea: 'Идея' };
// Ошибки базы, которые означают «прислали не то»: не число, слишком большое, нет такой даты, запретный символ.
const BAD_INPUT = ['22P02', '22P05', '22003', '22007', '22008', '22021'];
const DIST = new URL('../web/dist', import.meta.url).pathname;

export async function createApp({ core, config, logger = false }) {
  const { pool, clock, notify, waitlist, bookings } = core;
  const app = Fastify({ logger, trustProxy: config.trustProxy ? 1 : false, bodyLimit: 256 * 1024 });
  const auth = createAuth({ pool, clock, config, notify });
  const storage = createStorage(config, pool);
  const catalog = createCatalog({ pool, clock, storage });
  const cabinet = createCabinet({ pool, clock, notify, waitlist, storage, catalog, config });
  const account = createAccount({ pool, clock, bookings, waitlist, storage });
  const admin = createAdmin({ pool, notify, waitlist });
  app.decorate('auth', auth);

  // Адрес считаем по последнему прокси: начало X-Forwarded-For присылает сам посетитель и может подделать.
  const ipOf = (req) => (config.cloudflare && req.headers['cf-connecting-ip']) || req.ip;
  const photos = config.s3.publicUrl ? ` ${new URL(config.s3.publicUrl).origin}` : '';
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Content-Security-Policy': `default-src 'self'; script-src 'self' https://st.max.ru; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:${photos}; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://max.ru https://*.max.ru`,
    ...(config.publicUrl?.startsWith('https://') && { 'Strict-Transport-Security': 'max-age=15552000' }),
  };
  app.addHook('onRequest', async (req, reply) => { reply.headers(headers); });

  app.setErrorHandler((e, req, reply) => {
    if (e instanceof UserError) return reply.code(e.statusCode).send({ error: e.message, ...e.extra });
    if (e.statusCode === 429) return reply.code(429).send({ error: 'Слишком много запросов. Подождите минуту' });
    if (e.code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(413).send({ error: 'Фото больше 15 МБ. Выберите файл поменьше' });
    if (e.statusCode >= 400 && e.statusCode < 500) return reply.code(e.statusCode).send({ error: 'Проверьте данные и попробуйте ещё раз' });
    if (BAD_INPUT.includes(e.code)) return reply.code(400).send({ error: 'Проверьте данные и попробуйте ещё раз' });
    req.log.error(e);
    if (!logger) console.error(e);
    return reply.code(500).send({ error: 'Что-то сломалось у нас. Попробуйте ещё раз' });
  });

  await app.register(rateLimit, { global: false });
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

  app.get('/healthz', async () => { await pool.query('SELECT 1'); return { ok: true }; });

  await app.register(async (api) => {
    await api.register(rateLimit, { max: 240, timeWindow: '1 minute', keyGenerator: ipOf });
    api.decorateRequest('user', null);
    api.addHook('onRequest', async (req) => {
      req.token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
      req.user = await auth.userByToken(req.token);
    });
    api.addHook('preValidation', async (req) => {
      if (req.method !== 'GET' && !req.isMultipart() && (typeof req.body !== 'object' || Array.isArray(req.body) || !req.body)) req.body = {};
    });
    const slow = { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } };
    // После входа считаем по человеку: за одним адресом мобильной сети сидят сотни людей.
    const perUser = (max) => ({ config: { rateLimit: { max, timeWindow: '1 minute', hook: 'preHandler', keyGenerator: (req) => (req.user ? `u${req.user.id}` : ipOf(req)) } } });
    const mine = perUser(15);
    const ok = async (p) => { await p; return { ok: true }; };
    const id = (req) => { const n = Number(req.params.id); return Number.isSafeInteger(n) && n > 0 ? n : fail('Не найдено', 404); };

    api.get('/config', async () => ({
      telegram: Boolean(config.telegram.token && config.telegram.username),
      max: Boolean(config.max.token && config.max.username),
      devLogin: config.devLogin,
      demo: Boolean(config.demo),
      city: config.city,
      timezone: config.timezone,
      categories: (await pool.query('SELECT * FROM categories ORDER BY id')).rows,
    }));

    api.post('/auth/telegram', slow, async (req) => ({ token: await auth.loginWithInitData('telegram', req.body?.initData) }));
    api.post('/auth/max', slow, async (req) => ({ token: await auth.loginWithInitData('max', req.body?.initData) }));
    api.post('/auth/dev', slow, async (req) => ({ token: await auth.loginDev(req.body?.name) }));
    api.post('/auth/request', slow, async (req) => auth.requestLogin(req.body?.messenger));
    api.post('/auth/poll', async (req) => auth.pollLogin(req.body?.poll));

    // Каталог открыт без входа.
    api.get('/masters', async (req) => catalog.masters(req.query));
    api.get('/masters/:id', async (req) => catalog.master(id(req), req.user));
    api.get('/masters/:id/days', async (req) => catalog.days(id(req), req.query, req.user));
    api.get('/masters/:id/slots', async (req) => catalog.slots(id(req), req.query, req.user));
    api.get('/open-windows', async (req) => catalog.openWindows(req.query));
    api.get('/reviews', async () => catalog.reviewed());
    api.get('/masters/:id/reviews', async (req) => catalog.masterReviews(id(req), req.user));
    api.get('/masters/:id/windows', async (req) => catalog.windowsOf(id(req), req.query, req.user));

    api.register(async (me) => {
      me.addHook('preHandler', async (req) => { if (!req.user) fail('Сначала войдите', 401); });

      me.get('/me', async ({ user: u }) => ({
        id: u.id, name: u.name, role: u.role, phone: u.phone || '', isAdmin: u.is_admin, consent: Boolean(u.consent_at),
        accounts: (await pool.query('SELECT messenger, messages_enabled AND chat_id IS NOT NULL AS enabled FROM messenger_accounts WHERE user_id = $1', [u.id])).rows,
        unread: (await pool.query('SELECT count(*) AS n FROM messages WHERE user_id = $1 AND read_at IS NULL', [u.id])).rows[0].n,
      }));
      me.patch('/me', async ({ user: u, body: b = {} }) => {
        if (b.role !== undefined && !['client', 'master'].includes(b.role)) fail('Выберите роль');
        if (b.role && !u.consent_at && b.consent !== true) fail('Нужно согласие на обработку данных');
        const name = b.name === undefined ? u.name : oneLine(b.name, 80) || fail('Напишите имя');
        let phone = u.phone;
        if (b.phone !== undefined) {
          phone = String(b.phone).replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7');
          if (phone && !/^7\d{10}$/.test(phone)) fail('Проверьте номер: нужен российский, например +7 900 000-00-00');
        }
        await pool.query('UPDATE users SET name = $2, role = $3, phone = $4, consent_at = COALESCE(consent_at, $5) WHERE id = $1',
          [u.id, name, b.role ?? u.role, phone || null, b.consent === true ? clock() : null]);
        await renameInMessages(pool, u.id, u.name, name);
        return { ok: true };
      });
      me.delete('/me', mine, async (req) => account.remove(req.user.id));
      me.post('/logout', async (req) => ok(auth.logout(req.token)));
      me.post('/link', mine, async (req) => auth.requestLogin(req.body?.messenger, req.user.id));

      // Действия с персональными данными доступны только после согласия.
      const consent = { preHandler: async (req) => { if (!req.user.consent_at) fail('Сначала выберите роль и дайте согласие на обработку данных', 403); } };

      me.get('/bookings', async ({ user }) => {
        const { rows } = await pool.query(
          `SELECT b.id, b.starts_at, b.ends_at, b.total, b.status, b.client_address, b.client_confirmed_at, b.cancelled_by, b.replaces_id, b.no_show_disputed_at,
             m.status = 'published' AND NOT EXISTS (SELECT 1 FROM blocks x WHERE x.master_id = m.user_id AND x.client_id = b.client_id) AS can_repeat,
             m.user_id AS master_id, trim(m.first_name || ' ' || m.last_name) AS master, m.timezone, m.place_type, m.salon, m.city, m.address, m.channel,
             CASE WHEN b.status = 'booked' THEN m.address_private ELSE '' END AS address_private,
             CASE WHEN b.status = 'booked' THEN m.directions ELSE '' END AS directions,
             COALESCE((SELECT array_agg(service_id ORDER BY service_id) FROM booking_services WHERE booking_id = b.id), '{}') AS service_ids,
             (SELECT string_agg(name, ', ' ORDER BY service_id) FROM booking_services WHERE booking_id = b.id) AS services,
             (SELECT rating FROM reviews WHERE booking_id = b.id) AS rating
           FROM bookings b JOIN masters m ON m.user_id = b.master_id WHERE b.client_id = $1 ORDER BY b.starts_at DESC LIMIT 100`, [user.id]);
        return rows;
      });
      me.post('/bookings', { ...mine, ...consent }, async (req) => bookings.create(req.user.id, req.body || {}));
      me.post('/bookings/:id/cancel', async (req) => bookings.cancelByClient(req.user.id, id(req)));
      me.post('/bookings/:id/confirm', async (req) => bookings.confirmVisit(req.user.id, id(req)));

      me.post('/bookings/:id/was-there', async (req) => bookings.wasThere(req.user.id, id(req)));

      me.get('/waitlist', async ({ user }) => (await pool.query(
        `SELECT w.id, w.master_id, w.time_from, w.time_to, w.status, m.first_name || ' ' || m.last_name AS master, w.service_ids,
           (SELECT string_agg(name, ', ' ORDER BY id) FROM services WHERE id = ANY(w.service_ids)) AS services,
           json_agg(json_build_object('date', d.date, 'position',
             (SELECT count(*) + 1 FROM waitlist x JOIN waitlist_days y ON y.waitlist_id = x.id
              WHERE x.master_id = w.master_id AND y.date = d.date AND x.status = 'active' AND (y.joined_at, x.id) < (d.joined_at, w.id))) ORDER BY d.date) AS days
         FROM waitlist w JOIN waitlist_days d ON d.waitlist_id = w.id JOIN masters m ON m.user_id = w.master_id
         WHERE w.client_id = $1 AND w.status <> 'closed' AND d.date >= ($2::timestamptz AT TIME ZONE m.timezone)::date
         GROUP BY w.id, m.user_id ORDER BY min(d.date), w.id`, [user.id, clock()])).rows);
      me.post('/waitlist', { ...mine, ...consent }, async (req) => waitlist.join(req.user.id, req.body || {}));
      me.post('/waitlist/stay', async (req) => ok(waitlist.stay(req.user.id)));
      me.delete('/waitlist/:id', async (req) => ok(waitlist.leave(req.user.id, id(req), req.query.date ?? null)));

      me.get('/offers', async ({ user }) => (await pool.query(
        `SELECT o.id, o.starts_at, o.expires_at, m.user_id AS master_id, m.first_name || ' ' || m.last_name AS master, m.timezone,
           (SELECT string_agg(name, ', ' ORDER BY id) FROM services WHERE id = ANY(w.service_ids)) AS services,
           (SELECT sum(price)::int FROM services WHERE id = ANY(w.service_ids)) AS total
         FROM offers o JOIN waitlist w ON w.id = o.waitlist_id JOIN masters m ON m.user_id = w.master_id
         WHERE w.client_id = $1 AND o.status = 'pending' AND o.expires_at > $2 ORDER BY o.expires_at`, [user.id, clock()])).rows);
      me.post('/offers/:id/accept', async (req) => waitlist.accept(req.user.id, id(req)));
      me.post('/offers/:id/decline', async (req) => waitlist.decline(req.user.id, id(req)));

      me.post('/reviews', async ({ user, body: b = {} }) => {
        const rating = Number(b.rating);
        if (!(Number.isInteger(rating) && rating >= 1 && rating <= 5)) fail('Поставьте оценку от 1 до 5');
        const { rows: [v] } = await pool.query(`SELECT id FROM bookings WHERE id = $1 AND client_id = $2 AND status = 'done'`, [Number(b.bookingId) || 0, user.id]);
        if (!v) fail('Отзыв можно оставить только после своего визита', 403);
        const { rowCount } = await pool.query('INSERT INTO reviews (booking_id, rating, text, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
          [v.id, rating, String(b.text || '').trim().slice(0, 1500), clock()]);
        if (!rowCount) fail('Вы уже оставили отзыв об этом визите', 409);
        return { ok: true };
      });

      me.get('/feedback', async ({ user }) => (await pool.query('SELECT id, topic, text, status, reply, created_at FROM feedback WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [user.id])).rows);
      me.post('/feedback', { ...mine, ...consent }, async ({ user, body: b = {} }) => {
        if (!Object.hasOwn(TOPICS, b.topic || '')) fail('Выберите тему');
        const text = String(b.text || '').trim().slice(0, 3000) || fail('Напишите сообщение');
        return ok(tx(pool, async (c) => {
          const { rows: [n] } = await c.query(`SELECT count(*) AS n FROM feedback WHERE user_id = $1 AND created_at > now() - interval '1 day'`, [user.id]);
          if (n.n >= MAX_FEEDBACK_PER_DAY) fail('Сегодня от вас уже много обращений. Мы их прочитаем и ответим', 429);
          await c.query('INSERT INTO feedback (user_id, topic, text) VALUES ($1, $2, $3)', [user.id, b.topic, text]);
          // Администратора узнаём и по списку ADMINS: он мог ещё не заходить после назначения.
          const { rows } = await c.query(
            `SELECT id FROM users u WHERE deleted_at IS NULL AND (is_admin OR EXISTS
               (SELECT 1 FROM messenger_accounts a WHERE a.user_id = u.id AND a.messenger || ':' || a.external_id = ANY($1)))`, [config.admins]);
          for (const a of rows) {
            await notify(c, a.id, 'feedback_new', `${TOPICS[b.topic]}, пишет ${user.name}:\n${text}`,
              { aboutId: user.id, buttons: [{ text: 'Ответить', path: '/admin' }] });
          }
        }));
      });

      me.get('/messages', async ({ user }) => {
        const { rows } = await pool.query('SELECT id, kind, text, buttons, created_at, read_at, expires_at FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT 60', [user.id]);
        await pool.query('UPDATE messages SET read_at = $2 WHERE user_id = $1 AND read_at IS NULL AND id <= $3', [user.id, clock(), rows[0]?.id ?? 0]);
        return rows;
      });
      // Кнопки сообщений на сайте работают так же, как в мессенджере.
      me.post('/messages/act', async ({ user, body: b = {} }) => {
        const [name, arg] = String(b.action || '').split(':');
        return core.dialog.act(user.id, name, arg);
      });

      me.register(async (m) => {
        m.addHook('preHandler', async (req) => { if (req.user.role !== 'master') fail('Раздел доступен мастерам. Смените роль в профиле', 403); });
        m.get('/', async (req) => cabinet.get(req.user.id));
        m.put('/profile', async (req) => cabinet.saveProfile(req.user.id, req.body || {}));
        m.put('/place', async (req) => cabinet.savePlace(req.user.id, req.body || {}));
        m.post('/services', async (req) => cabinet.saveService(req.user.id, req.body || {}));
        m.put('/services/:id', async (req) => cabinet.saveService(req.user.id, req.body || {}, id(req)));
        m.delete('/services/:id', async (req) => cabinet.removeService(req.user.id, id(req)));
        m.post('/photos', perUser(40), async (req) => {
          const file = await req.file();
          return cabinet.addPhoto(req.user.id, await (file || fail('Выберите фото')).toBuffer());
        });
        m.delete('/photos/:id', async (req) => cabinet.removePhoto(req.user.id, id(req)));
        m.post('/publish', async (req) => cabinet.publish(req.user.id));
        m.post('/pause', async (req) => cabinet.pause(req.user.id));
        m.get('/windows', async (req) => cabinet.windows(req.user.id, req.query));
        m.put('/windows', async (req) => bookings.setDays(req.user.id, req.body?.days || {}, req.body?.decisions || {}));
        m.get('/bookings', async (req) => cabinet.bookingsList(req.user.id, req.query));
        m.post('/bookings', async (req) => bookings.createManual(req.user.id, req.body || {}));
        m.post('/bookings/:id/approve', async (req) => bookings.approve(req.user.id, id(req)));
        m.post('/bookings/:id/cancel', async (req) => bookings.cancelByMaster(req.user.id, id(req), { closeTime: Boolean(req.body?.closeTime), pendingOnly: req.body?.pendingOnly === true }));
        m.post('/bookings/:id/no-show', async (req) => bookings.markNoShow(req.user.id, id(req)));
        m.put('/rules', async (req) => { await bookings.setRules(req.user.id, req.body || {}); return cabinet.get(req.user.id); });
        m.get('/clients', async (req) => cabinet.blockedList(req.user.id));
        m.get('/clients/:id', async (req) => cabinet.client(req.user.id, id(req)));
        m.post('/clients/:id/block', async (req) => bookings.setBlocked(req.user.id, id(req), req.body?.blocked === true));
        m.get('/waitlist', async (req) => cabinet.waiting(req.user.id));
      }, { prefix: '/master' });

      me.register(async (a) => {
        a.addHook('preHandler', async (req) => { if (!req.user.is_admin) fail('Не найдено', 404); });
        a.get('/', async () => {
          const [masters, feedback, stats] = await Promise.all([admin.mastersList(), admin.feedback(), admin.stats()]);
          return { masters, feedback, stats, today: dateOf(clock(), config.timezone) };
        });
        a.post('/masters/:id', async (req) => ok(admin.setMaster(id(req), req.body?.status, req.body?.reason)));
        a.post('/feedback/:id', async (req) => ok(admin.answer(id(req), req.body?.reply)));
        a.delete('/reviews/:id', async (req) => ok(admin.hideReview(id(req))));
      }, { prefix: '/admin' });
    });
  }, { prefix: '/api' });

  if (storage.read) {
    app.get('/uploads/:key', async (req, reply) => {
      const body = await storage.read(req.params.key);
      if (!body) return reply.code(404).send({ error: 'Не найдено' });
      return reply.header('Cache-Control', 'public, max-age=31536000, immutable').type('image/webp').send(body);
    });
  } else if (!config.s3.endpoint) {
    await mkdir(config.uploadsDir, { recursive: true });
    await app.register(fastifyStatic, { root: config.uploadsDir, prefix: '/uploads/', index: false, immutable: true, maxAge: '365d' });
  }
  const built = existsSync(`${DIST}/index.html`);
  if (built) {
    await app.register(fastifyStatic, {
      root: DIST, decorateReply: Boolean(storage.read || config.s3.endpoint), wildcard: false, cacheControl: false,
      setHeaders: (res, path) => res.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.method !== 'GET' || /^\/(api|uploads|webhook|assets)\//.test(req.url)) return reply.code(404).send({ error: 'Не найдено' });
    if (!built) return reply.code(503).type('text/plain; charset=utf-8').send('Сайт не собран. Выполните npm run build');
    return reply.header('Cache-Control', 'no-cache').sendFile('index.html', DIST);
  });
  return app;
}
