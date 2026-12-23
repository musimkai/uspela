// Проверка Telegram: npm run check:telegram [-- номер_чата]
import { config } from './config.js';

const { token, username, apiUrl } = config.telegram;
const chat = process.argv[2];
let bad = false;
const good = (s) => console.log(`✓ ${s}`);
const problem = (s) => { bad = true; console.log(`✗ ${s}`); };

async function call(method, body = {}) {
  const started = Date.now();
  let res;
  try {
    res = await fetch(`${apiUrl}/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // Адрес запроса содержит токен, поэтому подробности ошибки не печатаем.
    return { ok: false, network: true };
  }
  return { ms: Date.now() - started, ...(await res.json().catch(() => ({ ok: false, description: `ответ ${res.status}` }))) };
}

async function check() {
  if (!token) return problem('В .env нет TELEGRAM_BOT_TOKEN. Его выдаёт @BotFather');
  const me = await call('getMe');
  if (me.network) return problem('Telegram не отвечает с этого компьютера или сервера. Проверьте интернет; если сайты открываются, Telegram здесь заблокирован');
  if (!me.ok) return problem(`Telegram не принял токен (${me.description}). Скопируйте его из @BotFather целиком`);
  good(`Токен верный, бот @${me.result.username}, ответ за ${me.ms} мс`);
  if (me.result.username !== username) problem(`В .env должно быть TELEGRAM_BOT_USERNAME=${me.result.username}`);

  if (config.publicUrl.startsWith('https://')) {
    const hook = await call('getWebhookInfo');
    const expected = `${config.publicUrl}/webhook/telegram`;
    if (hook.result?.url !== expected) problem(`Бот ещё не связан с ${config.publicUrl}. Запустите приложение: оно свяжет их само`);
    else good('Бот связан с сайтом');
    // Старая ошибка не мешает, если после неё сообщения дошли, поэтому показываем только за последний час.
    if (hook.result?.last_error_message && Date.now() / 1000 - hook.result.last_error_date < 3600) {
      problem(`Telegram не смог достучаться до сайта: ${hook.result.last_error_message}`);
    }
  } else {
    console.log('• Адрес сайта без https: бот отвечает, но кнопки открытия сайта появятся только на сервере с доменом');
  }

  if (!chat) return console.log('• Чтобы проверить доставку, напишите боту /start и добавьте номер своего чата: npm run check:telegram -- 123456');
  const sent = await call('sendMessage', { chat_id: chat, text: 'Проверка: сообщения от «Успела» доходят.' });
  if (sent.ok) good(`Сообщение отправлено за ${sent.ms} мс. Проверьте телефон`);
  else problem(sent.network ? 'Сообщение не ушло: нет связи' : `Сообщение не ушло: ${sent.description}. Сначала напишите боту /start`);
}
await check();
process.exitCode = bad ? 1 : 0;
