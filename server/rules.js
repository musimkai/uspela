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
export const NIGHT_FROM = 22;
export const MORNING = 9;
export const NOON = 14; // граница между «первой половиной дня» и «второй»

/**
 * Что делать с окошком прямо сейчас:
 * public — показать всем, sleep — подождать до 9:00, offer — предлагать очереди.
 */
export function decide(now, startsAt, tz) {
  if (startsAt - now < HOUR) return { action: 'public' };
  const t = local(now, tz);
  if (t.hour >= NIGHT_FROM || t.hour < MORNING) {
    const nine = t.plus({ days: t.hour >= NIGHT_FROM ? 1 : 0 }).set({ hour: MORNING, minute: 0, second: 0, millisecond: 0 });
    if (startsAt < nine.set({ hour: 12 }).toJSDate()) return { action: 'public' };
    return { action: 'sleep', until: nine.toJSDate() };
  }
  return { action: 'offer' };
}

export const holdUntil = (now, startsAt) =>
  plusMin(now, startsAt - now < 3 * HOUR ? HOLD_MINUTES_SOON : HOLD_MINUTES);

export const partFits = (part, startsAt, tz) =>
  part === 'any' || (local(startsAt, tz).hour < NOON) === (part === 'morning');

export const isLateCancel = (now, startsAt) => startsAt - now < LATE_CANCEL_HOURS * HOUR;

/** До какого времени мастер может ответить на заявку. */
export const pendingUntil = (now, startsAt) =>
  new Date(Math.min(+now + 24 * HOUR, Math.max(startsAt - HOUR, +now + 10 * MIN), startsAt));

export const minutesLeft = (now, until) => Math.max(1, Math.round((until - now) / MIN));
