import { MIN } from './time.js';

const MAX_ATTEMPTS = 6;
export const BLOCKED = 'blocked'; // человек остановил бота
export const REJECTED = 'rejected'; // повторять бессмысленно

/**
 * notify() кладёт сообщение в базу вместе с событием, deliverDue() отправляет.
 * channels: { telegram, max }, у каждого send(chatId, { text, buttons }); sms: send(phone, text).
 */
export function createNotifier({ pool, clock, jobs, channels, sms, publicUrl, log = console }) {
  async function notify(c, userId, kind, text, { buttons = [], urgent = false, expiresAt = null } = {}) {
    const now = clock();
    await c.query(
      `INSERT INTO messages (user_id, kind, text, buttons, urgent, next_attempt_at, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $6)`,
      [userId, kind, text, JSON.stringify(buttons), urgent, now, expiresAt]);
    await jobs.send(c, 'deliver', {}, null);
  }

  async function deliverOne(m) {
    const now = clock();
    const finish = (status, channel = null, error = null) => pool.query(
      'UPDATE messages SET status = $2, channel = $3, error = $4 WHERE id = $1', [m.id, status, channel, error]);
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

  return { notify, deliverDue, retryAfter: MIN };
}
