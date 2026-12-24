import { MIN } from './time.js';

const MAX_ATTEMPTS = 6;
export const BLOCKED = 'blocked'; // человек остановил бота
export const REJECTED = 'rejected'; // повторять бессмысленно

/**
 * notify() кладёт сообщение в базу вместе с событием, deliverDue() отправляет.
 * channels: { telegram, max }, у каждого send(chatId, { text, buttons }); sms: send(phone, text).
 */
export function createNotifier({ pool, clock, jobs, channels, sms, publicUrl, log = console }) {
  // Без единого мессенджера сообщения живут только на сайте, поэтому считаем их доставленными.
  const siteOnly = !Object.keys(channels).length && !sms;
  const hooks = { undelivered: async () => {} };

  /** Есть ли куда написать человеку прямо сейчас. */
  async function canReach(c, userId) {
    if (siteOnly) return true;
    const { rows: [u] } = await c.query(
      `SELECT phone, ARRAY(SELECT messenger FROM messenger_accounts WHERE user_id = users.id AND messages_enabled AND chat_id IS NOT NULL) AS via
       FROM users WHERE id = $1`, [userId]);
    return u.via.some((m) => channels[m]) || Boolean(sms && u.phone);
  }
  /** Дошло ли предложение. Пока не дошло, молчание ничего не значит. */
  const offerSeen = async (c, offerId) => siteOnly
    || (await c.query(`SELECT 1 FROM messages WHERE offer_id = $1 AND (status = 'sent' OR read_at IS NOT NULL)`, [offerId])).rowCount > 0;

  // Telegram и MAX не принимают сообщения длиннее 4000 знаков.
  async function notify(c, userId, kind, text, { buttons = [], urgent = false, expiresAt = null, offerId = null, aboutId = null } = {}) {
    const now = clock();
    await c.query(
      `INSERT INTO messages (user_id, kind, text, buttons, urgent, next_attempt_at, expires_at, offer_id, about_id, created_at)
       SELECT id, $2, $3, $4, $5, $6, $7, $8, $9, $6 FROM users WHERE id = $1 AND deleted_at IS NULL`,
      [userId, kind, text.slice(0, 4000), JSON.stringify(buttons), urgent, now, expiresAt, offerId, aboutId]);
    await jobs.send(c, 'deliver', {}, null);
  }

  async function deliverOne(m) {
    const now = clock();
    const finish = async (status, channel = null, error = null) => {
      await pool.query('UPDATE messages SET status = $2, channel = $3, error = $4 WHERE id = $1', [m.id, status, channel, error]);
      // Предложение не дошло: незачем держать время, пусть спросят следующую.
      if (m.offer_id && !siteOnly && ['failed', 'site_only'].includes(status)) await hooks.undelivered(m.offer_id);
    };
    if (m.expires_at && m.expires_at <= now) return finish('stale');

    const { rows: accounts } = await pool.query(
      `SELECT * FROM messenger_accounts WHERE user_id = $1 AND messages_enabled AND chat_id IS NOT NULL ORDER BY messenger`, [m.user_id]);
    const usable = accounts.filter((a) => channels[a.messenger]);
    const errors = [];
    let temporary = false;
    // Пробуем все подключённые мессенджеры: если один не работает, сообщение уйдёт в другой.
    for (const a of usable) {
      try {
        await channels[a.messenger].send(a.chat_id, { text: m.text, buttons: m.buttons });
        return finish('sent', a.messenger);
      } catch (e) {
        errors.push(`${a.messenger}: ${e.message}`);
        if (e.kind === BLOCKED) await pool.query('UPDATE messenger_accounts SET messages_enabled = false WHERE id = $1', [a.id]);
        else if (e.kind !== REJECTED) temporary = true;
      }
    }
    const error = errors.join('; ').slice(0, 1000) || null;
    if (m.urgent && sms) {
      const { rows: [u] } = await pool.query('SELECT phone FROM users WHERE id = $1', [m.user_id]);
      if (u?.phone) {
        try {
          await sms.send(u.phone, `${m.text}\n${publicUrl}/inbox`);
          return finish('sent', 'sms', error);
        } catch (e) {
          errors.push(`sms: ${e.message}`);
          temporary = true;
        }
      }
    }
    if (!usable.length && !errors.length) return finish('site_only');
    if (!temporary || m.attempts >= MAX_ATTEMPTS) return finish('failed', null, errors.join('; ').slice(0, 1000));
    return pool.query('UPDATE messages SET error = $2 WHERE id = $1', [m.id, errors.join('; ').slice(0, 1000)]);
  }

  /** Сообщение сначала «бронируется» сдвигом next_attempt_at, поэтому параллельные обработчики его не продублируют. */
  async function deliverDue() {
    for (;;) {
      const now = clock();
      const { rows: [m] } = await pool.query(
        `UPDATE messages SET attempts = attempts + 1, next_attempt_at = $1::timestamptz + make_interval(mins => least(power(2, attempts)::int, 30))
         WHERE id = (SELECT id FROM messages WHERE status = 'queued' AND next_attempt_at <= $1 ORDER BY urgent DESC, id LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING *`, [now]);
      if (!m) return;
      try {
        await deliverOne(m);
      } catch (e) {
        log.error(e);
      }
    }
  }

  return { notify, canReach, offerSeen, hooks, deliverDue, retryAfter: MIN };
}
