import { tx } from './db.js';
import { fail } from './errors.js';
import { lockMaster } from './common.js';

export const GONE = 'Профиль удалён';

/** Имя человека внутри чужих сообщений. */
const LETTER = '[A-Za-zА-Яа-яЁё0-9_]';
export const renameInMessages = async (c, userId, from, to) => {
  if (!from || from === to) return;
  // Только целое слово: иначе у человека с именем «А» менялась бы каждая буква «А».
  const whole = `(?<!${LETTER})${from.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(?!${LETTER})`;
  await c.query(`UPDATE messages SET text = regexp_replace(text, $2, $3, 'g') WHERE about_id = $1`, [userId, whole, to.replace(/\\/g, '\\\\')]);
};

/**
 * Удаление профиля. Будущие записи отменяются как обычно, с сообщениями второй стороне,
 * затем стираются личные данные. Строка пользователя остаётся пустой: на неё ссылается чужая история.
 */
export function createAccount({ pool, clock, bookings, waitlist, storage }) {
  const active = (c, userId) => c.query(
    `SELECT id FROM bookings WHERE client_id = $1 AND status IN ('booked', 'pending') AND starts_at > $2 ORDER BY id`, [userId, clock()]);

  async function remove(userId) {
    for (const b of (await active(pool, userId)).rows) await bookings.cancelByClient(userId, b.id);
    await waitlist.leaveAll(userId);

    const keys = await tx(pool, async (c) => {
      let photos = [];
      const isMaster = (await c.query('SELECT 1 FROM masters WHERE user_id = $1', [userId])).rowCount;
      if (isMaster) {
        const master = { ...(await lockMaster(c, userId)), status: 'deleted' };
        await c.query(`UPDATE masters SET status = 'deleted' WHERE user_id = $1`, [userId]);
        await waitlist.closeFor(c, master);
        await bookings.dropAll(c, master);
        ({ rows: photos } = await c.query('DELETE FROM photos WHERE master_id = $1 RETURNING key', [userId]));
        await c.query('DELETE FROM windows WHERE master_id = $1', [userId]);
        await c.query('DELETE FROM blocks WHERE master_id = $1', [userId]);
        await c.query('UPDATE services SET active = false WHERE master_id = $1', [userId]);
        await c.query(`UPDATE bookings SET manual_name = '', manual_phone = '', comment = '' WHERE master_id = $1`, [userId]);
        await c.query(
          `UPDATE masters SET first_name = $2, last_name = '', about = '', salon = '', city = '', address = '', address_private = '',
             directions = '', channel = '', status_reason = '' WHERE user_id = $1`, [userId, GONE]);
      }
      const { rows: [u] } = await c.query('SELECT name FROM users WHERE id = $1 FOR UPDATE', [userId]);
      if ((await active(c, userId)).rowCount) fail('Только что появилась новая запись. Нажмите «Удалить» ещё раз', 409);
      await c.query(`DELETE FROM messages WHERE about_id = $1 AND kind = 'feedback_new'`, [userId]);
      await renameInMessages(c, userId, u.name, 'Клиентка');
      await c.query(`UPDATE bookings SET client_address = '', comment = '' WHERE client_id = $1`, [userId]);
      await c.query(`UPDATE waitlist SET status = 'closed', client_address = '' WHERE client_id = $1`, [userId]);
      for (const table of ['messages', 'feedback', 'sessions', 'login_requests', 'messenger_accounts']) {
        await c.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
      }
      await c.query('DELETE FROM login_requests WHERE link_user_id = $1', [userId]);
      await c.query('DELETE FROM blocks WHERE client_id = $1', [userId]);
      await c.query(
        `UPDATE users SET name = $2, role = NULL, phone = NULL, is_admin = false, consent_at = NULL, silent_streak = 0, deleted_at = $3 WHERE id = $1`,
        [userId, GONE, clock()]);
      return photos.map((p) => p.key);
    });
    // Файлы убираем после базы: если хранилище не ответит, профиль всё равно удалён.
    await Promise.allSettled(keys.flatMap((k) => [storage.remove(`${k}-l.webp`), storage.remove(`${k}-s.webp`)]));
    return { ok: true };
  }
  return { remove };
}
