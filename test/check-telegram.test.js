import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

let api; let url;
before(async () => {
  api = createServer((req, res) => {
    const [, bot, method] = req.url.split('/');
    const ok = bot === 'botGOOD';
    const result = { getMe: { username: 'uspela_bot' }, getWebhookInfo: { url: 'https://uspela.example/webhook/telegram' }, sendMessage: {} }[method];
    res.end(JSON.stringify(ok ? { ok, result } : { ok, description: 'Unauthorized' }));
  });
  await new Promise((r) => { api.listen(0, '127.0.0.1', r); });
  url = `http://127.0.0.1:${api.address().port}`;
});
after(() => { api.close(); api.closeAllConnections(); });
const run = (env, ...args) => new Promise((resolve) => {
  execFile(process.execPath, ['server/check-telegram.js', ...args], { env: { PATH: process.env.PATH, TELEGRAM_API_URL: url, ...env } },
    (e, out, err) => resolve({ code: e?.code ?? 0, out: out + err }));
});

test('Проверка Telegram: верные настройки, чужой токен, нет связи; токен не печатается', async () => {
  const [good, wrong, offline] = await Promise.all([
    run({ TELEGRAM_BOT_TOKEN: 'GOOD', TELEGRAM_BOT_USERNAME: '@uspela_bot', PUBLIC_URL: 'https://uspela.example' }, '9'),
    run({ TELEGRAM_BOT_TOKEN: 'SECRET' }),
    run({ TELEGRAM_BOT_TOKEN: 'SECRET', TELEGRAM_API_URL: 'http://127.0.0.1:1' }),
  ]);
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /Сообщение отправлено/);
  assert.equal(wrong.code, 1);
  assert.match(wrong.out, /не принял токен/);
  assert.match(offline.out, /не отвечает/);
  assert.ok(!(wrong.out + offline.out).includes('SECRET'));
});
