import { setTimeout as sleep } from 'node:timers/promises';
import { safeEqual } from '../auth.js';
import { BLOCKED, REJECTED } from '../notify.js';

const TYPES = ['bot_started', 'message_created', 'message_callback', 'bot_stopped'];

/** Клиент Bot API MAX: https://dev.max.ru/docs-api */
export function createMax({ token, username, apiUrl, publicUrl, secret, pool }) {
  const https = publicUrl.startsWith('https://');
  const stopping = new AbortController();

  async function call(method, path, { query = {}, body, timeout = 15_000 } = {}) {
    const url = new URL(path, `${apiUrl}/`);
    for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, v);
    const res = await fetch(url, {
      method,
      headers: { Authorization: token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.any([AbortSignal.timeout(timeout), stopping.signal]),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(`MAX ${res.status}: ${data.code || ''} ${data.message || ''}`.trim());
      if (res.status === 403 || res.status === 404) e.kind = BLOCKED;
      else if (res.status === 400) e.kind = REJECTED;
      throw e;
    }
    return data;
  }

  const attachments = (buttons = []) => {
    const rows = buttons.map((b) => {
      if (b.action) return [{ type: 'callback', text: b.text, payload: b.action }];
      // Страница передаётся как start_param: мини-приложение открывается по адресу из настроек бота.
      return https ? [{ type: 'open_app', text: b.text, web_app: username, payload: encodePath(b.path) }] : null;
    }).filter(Boolean);
    return rows.length ? [{ type: 'inline_keyboard', payload: { buttons: rows } }] : [];
  };
  const send = (chatId, { text, buttons }) =>
    call('POST', 'messages', { query: { chat_id: chatId }, body: { text, attachments: attachments(buttons) } });

  const person = (u, chat) => ({ id: u.user_id, name: [u.first_name || u.name, u.last_name].filter(Boolean).join(' '), chat });

  async function handle(dialog, u) {
    if (u.update_type === 'bot_started') {
      return send(u.chat_id, await dialog.start('max', person(u.user, u.chat_id), u.payload));
    }
    if (u.update_type === 'message_created') {
      const { sender, recipient, body } = u.message;
      if (recipient.chat_type !== 'dialog' || sender?.is_bot) return;
      const m = /^\/start(?:\s+(\S+))?/.exec(body?.text || '');
      if (m) return send(recipient.chat_id, await dialog.start('max', person(sender, recipient.chat_id), m[1]));
      return send(recipient.chat_id, await dialog.hello('max', person(sender, recipient.chat_id)));
    }
    if (u.update_type === 'message_callback') {
      const chat = u.message?.recipient?.chat_id;
      if (!chat) return;
      const r = await dialog.press('max', person(u.callback.user, chat), u.callback.payload || '');
      // Ответ заменяет сообщение с кнопками: повторно нажать их нельзя.
      const old = u.message.body?.text;
      await call('POST', 'answers', {
        query: { callback_id: u.callback.callback_id }, body: old ? { message: { text: old, attachments: [] } } : { notification: 'Готово' },
      }).catch(() => {});
      return send(chat, r);
    }
    if (u.update_type === 'bot_stopped') {
      await pool.query(`UPDATE messenger_accounts SET messages_enabled = false WHERE messenger = 'max' AND external_id = $1`, [String(u.user.user_id)]);
    }
  }

  return {
    send,
    handle,
    async start(dialog, app, log) {
      const safe = (u) => handle(dialog, u).catch((e) => log.error(e));
      if (https) {
        app.post('/webhook/max', async (req, reply) => {
          if (!safeEqual(req.headers['x-max-bot-api-secret'] || '', secret)) return reply.code(401).send();
          safe(req.body); // отвечаем сразу, иначе MAX повторит событие
          return {};
        });
        await call('POST', 'subscriptions', { body: { url: `${publicUrl}/webhook/max`, update_types: TYPES, secret } });
        return;
      }
      (async () => {
        let marker;
        while (!stopping.signal.aborted) {
          try {
            const r = await call('GET', 'updates', { query: { timeout: 30, marker, types: TYPES.join(',') }, timeout: 45_000 });
            marker = r.marker ?? marker;
            for (const u of r.updates || []) await safe(u);
          } catch (e) {
            if (stopping.signal.aborted) return;
            log.error(e);
            await sleep(5000);
          }
        }
      })();
    },
    stop: async () => stopping.abort(),
  };
}

export const encodePath = (path) => `p_${Buffer.from(path).toString('base64url')}`;
