import { tx } from '../db.js';
import { fullName } from '../common.js';
import { UserError } from '../errors.js';

/**
 * Разговор с ботом, общий для Telegram и MAX. Адаптеры только переводят его в кнопки мессенджера.
 * Возвращает { text, buttons }.
 */
export function createDialog({ core, auth, log = console }) {
  const { pool, bookings, waitlist } = core;
  const site = (text, path = '/') => ({ text, path });

  /** Запоминаем чат и узнаём, мастер ли это: мастеру первой нужна дверь в кабинет. */
  const meet = (messenger, from) => tx(pool, async (c) => {
    const id = await auth.userByAccount(c, messenger, from.id, from.name, from.chat, from.username);
    return (await c.query(`SELECT role = 'master' AS master FROM users WHERE id = $1`, [id])).rows[0].master === true;
  });
  const CATALOG = '/?all=1'; // просто «/» мастера ведёт в кабинет

  async function start(messenger, from, payload) {
    if (payload?.startsWith('in_')) {
      const token = payload.slice(3);
      const r = await auth.describeLogin(token);
      if (!r) return { text: 'Ссылка устарела. Запросите вход на сайте ещё раз.' };
      return {
        text: r.link_user_id
          ? `Подключить этот чат к профилю «${r.name}»? Код на сайте должен быть ${r.code}. Если вы ничего не запрашивали, нажмите «Это не я».`
          : `Войти на сайт «Успела»? Код на сайте должен быть ${r.code}. Если вы не входили или код другой, нажмите «Это не я».`,
        buttons: [{ text: `Да, код ${r.code}`, action: `in.yes:${token}` }, { text: 'Это не я', action: `in.no:${token}` }],
      };
    }
    const isMaster = await meet(messenger, from);
    const shared = /^m(\d{1,15})$/.exec(payload || '');
    if (shared) {
      const { rows: [m] } = await pool.query(`SELECT user_id, first_name, last_name FROM masters WHERE user_id = $1 AND status = 'published'`, [shared[1]]);
      return m
        ? { text: `${fullName(m)}: прайс, работы и свободные окошки. Если время занято, встаньте в лист ожидания: я напишу, когда оно освободится.`, buttons: [site('Выбрать время', `/m/${m.user_id}`)] }
        : { text: 'Этот мастер сейчас не принимает записи. Можно выбрать другого.', buttons: [site('Выбрать мастера', CATALOG)] };
    }
    if (isMaster) return { text: 'С возвращением! Ваши записи, окошки и прайс в кабинете.', buttons: [site('Мой кабинет', '/master'), site('Записаться к мастеру', CATALOG)] };
    return {
      text: 'Это «Успела», запись к мастерам красоты. Если время занято, встаньте в лист ожидания: я напишу, когда окошко освободится.',
      buttons: [site('Я клиентка', '/start/client'), site('Я мастер', '/start/master')],
    };
  }

  /** Обычное сообщение: бот не умеет вести переписку, но не должен молчать. */
  async function hello(messenger, from) {
    const isMaster = await meet(messenger, from);
    return {
      text: 'Я отвечаю только кнопками, а сообщения здесь никто не читает. Записаться, перенести или отменить визит можно в приложении. Вопрос или жалобу отправьте через «Написать нам».',
      buttons: [...(isMaster ? [site('Мой кабинет', '/master')] : [site('Выбрать мастера', CATALOG), site('Мои записи', '/bookings')]), site('Написать нам', '/feedback')],
    };
  }

  async function act(userId, name, arg) {
    const id = Number(arg);
    switch (name) {
      case 'offer.accept': {
        const r = await waitlist.accept(userId, id);
        if (r.repeated) return { text: 'Вы уже записаны на это время.' };
        return r.ok
          ? { text: r.pending ? 'Время держим за вами. Ждём ответа мастера.' : 'Окошко ваше. Подробности пришлю следующим сообщением.' }
          : { text: r.text, buttons: [site('Выбрать время', `/m/${r.masterId}?services=${r.serviceIds.join('-')}`)] };
      }
      case 'offer.decline': return waitlist.decline(userId, id);
      case 'waitlist.stay': await waitlist.stay(userId); return { text: 'Хорошо, вы на прежнем месте в очереди.' };
      case 'waitlist.leaveall': await waitlist.leaveAll(userId); return { text: 'Убрали вас из листа ожидания.' };
      case 'booking.confirm': await bookings.confirmVisit(userId, id); return { text: 'Отлично, ждём вас.' };
      case 'booking.askcancel': return {
        text: 'Точно отменить запись?',
        buttons: [{ text: 'Да, отменить', action: `booking.cancel:${id}` }, site('Перенести', `/bookings/${id}/move`)],
      };
      case 'booking.cancel': await bookings.cancelByClient(userId, id); return { text: 'Запись отменена. Время предложим тем, кто ждёт.' };
      case 'booking.was': await bookings.wasThere(userId, id); return { text: 'Спасибо, отметку сняли. Отзыв можно оставить в «Моих записях».' };
      case 'booking.approve': await bookings.approve(userId, id); return { text: 'Запись подтверждена.' };
      case 'booking.reject': await bookings.cancelByMaster(userId, id, { closeTime: false, pendingOnly: true }); return { text: 'Заявка отклонена.' };
      default: return { text: 'Эта кнопка больше не работает.' };
    }
  }

  async function press(messenger, from, action) {
    const i = action.indexOf(':');
    const [name, arg] = i < 0 ? [action, ''] : [action.slice(0, i), action.slice(i + 1)];
    try {
      if (name === 'in.yes' || name === 'in.no') {
        return { text: await auth.confirmLogin(arg, messenger, from.id, from.name, from.chat, name === 'in.yes') };
      }
      const userId = await tx(pool, (c) => auth.userByAccount(c, messenger, from.id, from.name, from.chat, from.username));
      return await act(userId, name, arg);
    } catch (e) {
      if (e instanceof UserError) return { text: `${e.message}.` };
      log.error(e);
      return { text: 'Не получилось. Попробуйте ещё раз через минуту.' };
    }
  }

  return { start, hello, press, act };
}
