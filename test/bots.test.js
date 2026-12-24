import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import { createDialog } from '../server/bots/dialog.js';
import { createMax } from '../server/bots/max.js';
import { createTelegram } from '../server/bots/telegram.js';
import { createAuth } from '../server/auth.js';
import { BLOCKED } from '../server/notify.js';
import { inspect } from 'node:util';
import { reset, setup } from './helpers.js';

let t; let api; let apiUrl; let dialog; const calls = []; let status = 200;
before(async () => {
  t = await setup(); await reset(t);
  api = createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    calls.push({ url: req.url, auth: req.headers.authorization, body: raw && JSON.parse(raw) });
    const tg = req.url.startsWith('/bot');
    res.writeHead(status, { 'Content-Type': 'application/json' });
    if (status !== 200) return res.end(JSON.stringify(tg ? { ok: false, error_code: status, description: 'x' } : { code: 'x', message: 'y' }));
    const result = req.url.endsWith('getMe') ? { id: 1, is_bot: true, first_name: 'b', username: 'uspela_bot' } : true;
    return res.end(JSON.stringify(tg ? { ok: true, result } : { success: true }));
  });
  await new Promise((r) => { api.listen(0, r); });
  apiUrl = `http://127.0.0.1:${api.address().port}`;
  const auth = createAuth({ pool: t.pool, clock: t.clock, config: { admins: [], timezone: 'Europe/Moscow', telegram: {}, max: {} } });
  dialog = createDialog({ core: t.core, auth });
});
after(async () => { api.close(); api.closeAllConnections(); await t.pool.end(); });
const common = { publicUrl: 'https://uspela.example', secret: 's'.repeat(20) };
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => { setTimeout(r, 20); }); return fn(); };

test('MAX: вебхук с верным секретом отвечает приветствием и кнопками', async () => {
  calls.length = 0;
  const max = createMax({ ...common, token: 'MT', username: 'uspela_bot', apiUrl, pool: t.pool });
  const app = Fastify();
  await max.start(dialog, app, console);
  assert.deepEqual([calls[0].url, calls[0].auth, calls[0].body.url], ['/subscriptions', 'MT', 'https://uspela.example/webhook/max']);
  const update = { update_type: 'bot_started', chat_id: 77, user: { user_id: 5, first_name: 'Аня' } };
  const post = (secret) => app.inject({ method: 'POST', url: '/webhook/max', payload: update, headers: { 'x-max-bot-api-secret': secret } });
  assert.equal((await post('wrong')).statusCode, 401);
  assert.equal((await post(common.secret)).statusCode, 200);
  const sent = await until(() => calls.find((c) => c.url === '/messages?chat_id=77'));
  const { buttons } = sent.body.attachments[0].payload;
  assert.deepEqual([buttons[0][0].type, buttons[0][0].text], ['open_app', 'Я клиентка']);
  assert.equal(Buffer.from(buttons[0][0].payload.slice(2), 'base64url').toString(), '/start/client');
  const { rows } = await t.pool.query(`SELECT chat_id, messages_enabled FROM messenger_accounts WHERE messenger = 'max'`);
  assert.deepEqual(rows, [{ chat_id: '77', messages_enabled: true }]);
  status = 403;
  await assert.rejects(max.send('77', { text: 'x' }), { kind: BLOCKED });
  status = 200;
  await max.stop();
});

test('Telegram: вебхук, кнопки мини-приложения, повторное подключение не дублирует ответы', async () => {
  calls.length = 0;
  const tg = createTelegram({ ...common, secret: 'как+у/Render==', token: '1:T', apiUrl });
  const routes = [];
  const app = { post: (_, h) => routes.push(h) };
  assert.equal(await tg.start(dialog, app, console), 'uspela_bot');
  await tg.start(dialog, app, console);
  const server = Fastify();
  server.post('/w', (req, reply) => routes.at(-1)(req, reply));
  const chat = { id: 9, type: 'private' }; const from = { id: 9, is_bot: false, first_name: 'Аня' };
  const { secret_token: hook } = calls.find((c) => c.url.endsWith('/setWebhook')).body;
  assert.match(hook, /^[A-Za-z0-9_-]{1,256}$/);
  const post = (secret) => server.inject({ method: 'POST', url: '/w', headers: { 'x-telegram-bot-api-secret-token': secret },
    payload: { update_id: 1, message: { message_id: 1, date: 1, chat, from, text: '/start', entities: [{ type: 'bot_command', offset: 0, length: 6 }] } } });
  assert.equal((await post('wrong')).statusCode, 401);
  assert.equal((await post(hook)).statusCode, 200);
  const sent = calls.filter((c) => c.url.endsWith('/sendMessage'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.link_preview_options.is_disabled, true);
  assert.equal(sent[0].body.reply_markup.inline_keyboard[1][0].web_app.url, 'https://uspela.example/start/master');
  status = 400;
  const failed = await tg.start(dialog, app, console).catch((e) => e);
  assert.ok(!inspect(failed, { depth: 9 }).includes(hook), 'секрет не попадает в журнал');
  status = 403;
  const refused = await tg.send('9', { text: 'личное сообщение' }).catch((e) => e);
  assert.equal(refused.kind, BLOCKED);
  assert.ok(!inspect(refused, { depth: 9 }).includes('личное'), 'текст сообщения не попадает в журнал');
  status = 200;
});

test('Telegram: при обрыве связи токен не попадает в ошибку', async () => {
  const tg = createTelegram({ ...common, token: '1:SECRETTOKEN', apiUrl: 'http://127.0.0.1:1' });
  const e = await tg.send('9', { text: 'x' }).catch((err) => err);
  assert.ok(e instanceof Error);
  assert.ok(!inspect(e, { depth: 9, showHidden: true }).includes('SECRETTOKEN'));
});
