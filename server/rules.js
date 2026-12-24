import { HOUR, MIN, local, plusMin } from './time.js';

export const HOLD_MINUTES = 15;
export const HOLD_MINUTES_SOON = 5; // до визита меньше 3 часов
export const SILENCE_LIMIT = 3;
export const LATE_CANCEL_HOURS = 24;
export const LATE_CANCEL_LIMIT = 2;
export const TRUST_DAYS = 90; // столько помним поздние отмены и неявки
export const NO_SHOW_MARK_HOURS = 24; // столько после визита можно отметить неявку
export const MAX_BOOKINGS_PER_MASTER = 2;
export const MAX_BOOKINGS = 5;
export const MAX_NEW_PER_DAY = 10; // новых записей и переносов одной клиентки за сутки
export const MAX_SERVICES_PER_VISIT = 10;
export const MAX_SERVICES = 60;
export const MAX_FEEDBACK_PER_DAY = 10;
export const NIGHT_FROM = 22;
export const MORNING = 9;
export const WAIT_DAYS = 5; // столько дней помещается в одну заявку в очередь

export const LEADS = [0, 30, 60, 120, 180, 360, 720, 1440]; // за сколько минут закрывается запись
export const BREAKS = [0, 10, 15, 20, 30, 45, 60, 90, 120];
/** Те же пояса, что в анкете. Чужое значение ломало бы запросы к базе у всех мастеров сразу. */
export const TIMEZONES = ['Europe/Kaliningrad', 'Europe/Moscow', 'Europe/Samara', 'Asia/Yekaterinburg', 'Asia/Omsk', 'Asia/Novosibirsk', 'Asia/Irkutsk', 'Asia/Yakutsk', 'Asia/Vladivostok', 'Asia/Magadan', 'Asia/Kamchatka'];
export const breakOf = (m) => m.break_minutes ?? (m.place_type === 'visit' ? 60 : 0);

export const isNight = (now, tz) => { const { hour } = local(now, tz); return hour >= NIGHT_FROM || hour < MORNING; };

/**
 * Что делать с окошком прямо сейчас:
 * public — показать всем, sleep — подождать до 9:00, offer — предлагать очереди.
 */
export function decide(now, startsAt, tz) {
  if (startsAt - now < HOUR) return { action: 'public' };
  const t = local(now, tz);
  if (isNight(now, tz)) {
    const nine = t.plus({ days: t.hour >= NIGHT_FROM ? 1 : 0 }).set({ hour: MORNING, minute: 0, second: 0, millisecond: 0 });
    if (startsAt < nine.set({ hour: 12 }).toJSDate()) return { action: 'public' };
    return { action: 'sleep', until: nine.toJSDate() };
  }
  return { action: 'offer' };
}

export const holdUntil = (now, startsAt) =>
  plusMin(now, startsAt - now < 3 * HOUR ? HOLD_MINUTES_SOON : HOLD_MINUTES);

/** Подходит ли начало визита под «с … до …» из заявки. */
export const timeFits = (entry, startsAt, tz) => {
  const t = local(startsAt, tz);
  const minute = t.hour * 60 + t.minute;
  return minute >= entry.time_from && minute <= entry.time_to;
};

export const isLateCancel = (now, startsAt) => startsAt - now < LATE_CANCEL_HOURS * HOUR;

/** До какого времени мастер может ответить на заявку. */
export const pendingUntil = (now, startsAt) =>
  new Date(Math.min(+now + 24 * HOUR, Math.max(startsAt - HOUR, +now + 10 * MIN), startsAt));

export const minutesLeft = (now, until) => Math.max(1, Math.round((until - now) / MIN));
