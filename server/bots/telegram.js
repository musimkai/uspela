import { createHash } from 'node:crypto';
import { Bot, GrammyError, HttpError, webhookCallback } from 'grammy';
import { safeEqual } from '../auth.js';
import { BLOCKED, REJECTED } from '../notify.js';

export function createTelegram({ token, apiUrl, publicUrl, secret: rawSecret }) {
  // Telegram принимает в секрете только буквы, цифры, _ и -, а в настройках может быть любая строка.
  const secret = createHash('sha256').update(rawSecret).digest('hex');
  const bot = new Bot(token, { client: { apiRoot: apiUrl } });
  // Внутри сетевой ошибки лежит адрес запроса вместе с токеном. В журнал он попасть не должен.
  bot.api.config.use(async (prev, method, payload, signal) => {
    try {
      // Ссылка в чужом имени или комментарии не должна разворачиваться в большую картинку.
      return await prev(method, method === 'sendMessage' ? { link_preview_options: { is_disabled: true }, ...payload } : payload, signal);
    } catch (e) {
      if (e instanceof HttpError) e.error = new Error(e.error?.code || 'нет связи с Telegram');
      throw e;
    }
  });
  let ready = false;
  // Telegram открывает мини-приложения только по https; локально показываем обычный текст без кнопки.
  const https = publicUrl.startsWith('https://');
  const markup = (buttons = []) => {
    const rows = buttons.map((b) => {
      if (b.action) return [{ text: b.text, callback_data: b.action }];
      return https ? [{ text: b.text, web_app: { url: publicUrl + b.path } }] : null;
    }).filter(Boolean);
    return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
  };
  const from = (ctx) => ({
    id: ctx.from.id, username: ctx.from.username, name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '), chat: ctx.chat.id,
  });

  function listen(dialog, log) {
    const priv = bot.chatType('private');
    priv.command('start', async (ctx) => {
      const r = await dialog.start('telegram', from(ctx), ctx.match);
      await ctx.reply(r.text, markup(r.buttons));
    });
    // Номер нужен для ADMINS: так назначают администратора.
    priv.command('id', (ctx) => ctx.reply(`Ваш номер: telegram:${ctx.from.id}`));
    priv.on('callback_query:data', async (ctx) => {
      const r = await dialog.press('telegram', from(ctx), ctx.callbackQuery.data);
      await ctx.answerCallbackQuery().catch(() => {});
      await ctx.editMessageReplyMarkup().catch(() => {}); // убираем нажатые кнопки
      await ctx.reply(r.text, markup(r.buttons));
    });
    priv.on('message', async (ctx) => {
      const r = await dialog.hello('telegram', from(ctx));
      await ctx.reply(r.text, markup(r.buttons));
    });
    bot.catch(({ error }) => { delete error.payload; log.error(error); }); // в payload текст сообщения
  }

  return {
    async send(chatId, { text, buttons }) {
      try {
        await bot.api.sendMessage(chatId, text, markup(buttons), AbortSignal.timeout(15_000));
      } catch (e) {
        if (e instanceof GrammyError) {
          delete e.payload; // там текст сообщения и адресат, в журнале им не место
          if (e.error_code === 403) e.kind = BLOCKED;
          else if (e.error_code === 400) e.kind = REJECTED;
        }
        throw e;
      }
    },
    /** Возвращает имя бота: его не нужно вписывать в настройки. */
    async start(dialog, app, log) {
      if (!ready) listen(dialog, log); // при повторном подключении обработчики уже есть
      ready = true;
      if (https) {
        const handle = webhookCallback(bot, 'fastify', { secretToken: secret });
        app.post('/webhook/telegram', (req, reply) => {
          // Проверяем сами: grammY до проверки обращается к Telegram и зависает, если тот недоступен.
          if (!safeEqual(req.headers['x-telegram-bot-api-secret-token'] || '', secret)) return reply.code(401).send();
          return handle(req, reply);
        });
        await bot.api.setWebhook(`${publicUrl}/webhook/telegram`, { secret_token: secret, allowed_updates: ['message', 'callback_query'] })
          .catch((e) => { delete e.payload; throw e; }); // в payload лежит секрет, в журнал его не пишем
        await bot.api.setChatMenuButton({ menu_button: { type: 'web_app', text: 'Открыть', web_app: { url: publicUrl } } });
        await bot.init();
      } else {
        await bot.api.deleteWebhook(); // если Telegram недоступен, подключение повторит index.js
        await bot.init();
        bot.start().catch((e) => log.error(e));
      }
      return bot.botInfo.username;
    },
    stop: () => bot.stop().catch(() => {}),
  };
}
