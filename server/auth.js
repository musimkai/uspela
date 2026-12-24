import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { tx } from './db.js';
import { fail } from './errors.js';
import { oneLine } from './common.js';
import { DAY, MIN } from './time.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(24).toString('base64url');
export const safeEqual = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());

/**
 * Проверка подписи initData. Схема Telegram Mini Apps; MAX использует такую же
 * (HMAC-SHA256 с ключом WebAppData), это нужно подтвердить на реальном боте.
 */
export function verifyInitData(initData, botToken, now = new Date(), maxAge = DAY) {
  if (!botToken || typeof initData !== 'string') return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  if (!safeEqual(createHmac('sha256', secret).update(check).digest('hex'), hash)) return null;
  // MAX может присылать время в миллисекундах.
  let ts = Number(params.get('auth_date'));
  if (ts < 1e11) ts *= 1000;
  if (!(now - ts < maxAge)) return null;
  try {
    const user = JSON.parse(params.get('user'));
    return user?.id ? { id: String(user.id), name: [user.first_name, user.last_name].filter(Boolean).join(' '), username: user.username, canWrite: user.allows_write_to_pm === true } : null;
  } catch {
    return null;
  }
}

export function createAuth({ pool, clock, config, notify = async () => {} }) {
  /** Находит человека по аккаунту мессенджера или создаёт нового. */
  async function userByAccount(c, messenger, externalId, name, chat, username) {
    const id = String(externalId);
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${messenger}:${id}`]);
    let { rows: [acc] } = await c.query('SELECT * FROM messenger_accounts WHERE messenger = $1 AND external_id = $2', [messenger, id]);
    if (!acc) {
      const { rows: [u] } = await c.query(
        'INSERT INTO users (name, timezone) VALUES ($1, $2) RETURNING id', [oneLine(name, 80) || 'Без имени', config.timezone]);
      ({ rows: [acc] } = await c.query(
        'INSERT INTO messenger_accounts (user_id, messenger, external_id) VALUES ($1, $2, $3) RETURNING *', [u.id, messenger, id]));
    }
    if (chat) {
      await c.query('UPDATE messenger_accounts SET chat_id = $2, messages_enabled = true WHERE id = $1', [acc.id, String(chat)]);
    }
    // Юзернейм может перейти к другому человеку, поэтому он действует один раз: пока администратора нет. Дальше права держатся за аккаунтом.
    const byName = messenger === 'telegram' && username && config.admins.some((a) => a.toLowerCase() === `telegram:@${username.toLowerCase()}`);
    if (byName || config.admins.includes(`${messenger}:${id}`)) {
      const { rowCount } = await c.query(
        'UPDATE users SET is_admin = true WHERE id = $1 AND NOT is_admin AND ($2 OR NOT EXISTS (SELECT 1 FROM users WHERE is_admin))',
        [acc.user_id, config.admins.includes(`${messenger}:${id}`)]);
      if (rowCount) {
        await notify(c, acc.user_id, 'admin', 'Вы администратор «Успела». Сюда будут приходить обращения из раздела «Связь». Ответить на них можно в «Управлении».',
          { buttons: [{ text: 'Открыть управление', path: '/admin' }] });
      }
    }
    return acc.user_id;
  }

  async function openSession(c, userId) {
    const t = token();
    await c.query('INSERT INTO sessions VALUES ($1, $2, $3)', [sha(t), userId, new Date(+clock() + 90 * DAY)]);
    return t;
  }

  const loginWithInitData = async (messenger, initData) => {
    const who = verifyInitData(initData, config[messenger].token, clock());
    if (!who) fail('Не удалось подтвердить вход. Закройте страницу и откройте её из бота ещё раз', 401);
    return tx(pool, async (c) => openSession(c, await userByAccount(c, messenger, who.id, who.name,
      // В Telegram номер личного чата равен номеру человека, поэтому можно писать и без «Старт», если он разрешил.
      messenger === 'telegram' && who.canWrite ? who.id : null, who.username)));
  };

  const loginDev = (name) => tx(pool, async (c) => {
    if (!config.devLogin) fail('Не найдено', 404);
    const n = oneLine(name, 80) || fail('Напишите имя');
    return openSession(c, await userByAccount(c, 'dev', n.toLowerCase(), n));
  });

  const botLink = (messenger, payload) => (messenger === 'telegram'
    ? `https://t.me/${config.telegram.username}?start=${payload}`
    : `https://max.ru/${config.max.username}?start=${payload}`);

  /** Шаг 1 входа на сайте: код и ссылка на бота. */
  async function requestLogin(messenger, linkUserId = null) {
    if (!['telegram', 'max'].includes(messenger) || !config[messenger].username) fail('Этот мессенджер пока не подключён');
    const start = token();
    const poll = token();
    const code = String(randomInt(1000, 10000));
    await pool.query('INSERT INTO login_requests (start_hash, poll_hash, code, link_user_id, expires_at) VALUES ($1, $2, $3, $4, $5)',
      [sha(start), sha(poll), code, linkUserId, new Date(+clock() + 10 * MIN)]);
    return { code, poll, url: botLink(messenger, `in_${start}`) };
  }

  /** Шаг 2, в боте: что именно подтверждает человек. */
  async function describeLogin(start) {
    const { rows: [r] } = await pool.query(
      `SELECT l.code, l.link_user_id, u.name FROM login_requests l LEFT JOIN users u ON u.id = l.link_user_id
       WHERE start_hash = $1 AND state = 'waiting' AND expires_at > $2`, [sha(start), clock()]);
    return r || null;
  }

  const confirmLogin = (start, messenger, externalId, name, chat, yes) => tx(pool, async (c) => {
    const { rows: [r] } = await c.query(
      `SELECT * FROM login_requests WHERE start_hash = $1 AND state = 'waiting' AND expires_at > $2 FOR UPDATE`, [sha(start), clock()]);
    if (!r) return 'Ссылка устарела. Запросите вход на сайте ещё раз.';
    const set = (state, userId = null) => c.query('UPDATE login_requests SET state = $2, user_id = $3 WHERE start_hash = $1', [r.start_hash, state, userId]);
    if (!yes) {
      await set('rejected');
      return 'Вход отклонён.';
    }
    if (r.link_user_id) {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${messenger}:${externalId}`]);
      const { rows: [acc] } = await c.query(
        `SELECT a.*, u.role, u.is_admin, (SELECT count(*) FROM bookings b WHERE b.client_id = u.id OR b.master_id = u.id)
           + (SELECT count(*) FROM masters m WHERE m.user_id = u.id) AS used
         FROM messenger_accounts a JOIN users u ON u.id = a.user_id WHERE messenger = $1 AND external_id = $2`, [messenger, String(externalId)]);
      if (acc && acc.user_id !== r.link_user_id) {
        if (acc.role || acc.used || acc.is_admin) {
          await set('rejected');
          return 'Этот мессенджер уже привязан к другому профилю «Успела».';
        }
        await c.query('DELETE FROM users WHERE id = $1', [acc.user_id]); // пустой профиль, созданный при запуске бота
      }
      await c.query(
        `INSERT INTO messenger_accounts (user_id, messenger, external_id, chat_id, messages_enabled) VALUES ($1, $2, $3, $4, true)
         ON CONFLICT (messenger, external_id) DO UPDATE SET chat_id = excluded.chat_id, messages_enabled = true`,
        [r.link_user_id, messenger, String(externalId), String(chat)]);
      await set('confirmed', r.link_user_id);
      return 'Готово, сообщения теперь будут приходить сюда.';
    }
    await set('confirmed', await userByAccount(c, messenger, externalId, name, chat));
    return 'Готово. Вернитесь на сайт, вы уже вошли.';
  });

  /** Шаг 3: сайт спрашивает, подтверждён ли вход. Сессия выдаётся один раз. */
  const pollLogin = (poll) => tx(pool, async (c) => {
    const { rows: [r] } = await c.query('SELECT * FROM login_requests WHERE poll_hash = $1 FOR UPDATE', [sha(String(poll))]);
    if (!r || (r.state === 'waiting' && r.expires_at <= clock())) return { state: 'expired' };
    if (r.state !== 'confirmed') return { state: r.state };
    await c.query(`UPDATE login_requests SET state = 'used' WHERE start_hash = $1`, [r.start_hash]);
    return { state: 'confirmed', token: r.link_user_id ? null : await openSession(c, r.user_id) };
  });

  async function userByToken(t) {
    if (!t) return null;
    const { rows: [u] } = await pool.query(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > $2', [sha(t), clock()]);
    return u || null;
  }
  const logout = (t) => pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha(t)]);

  return { loginWithInitData, loginDev, requestLogin, describeLogin, confirmLogin, pollLogin, userByToken, logout, userByAccount };
}
