import { DateTime } from 'luxon';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
export const SLOT_STEP = 30; // минут между вариантами начала

export const local = (date, tz) => DateTime.fromJSDate(date, { zone: tz, locale: 'ru' });
export const dateOf = (date, tz) => local(date, tz).toISODate();
export const at = (isoDate, hhmm, tz) => DateTime.fromISO(`${isoDate}T${hhmm}`, { zone: tz }).toJSDate();
export const dayBounds = (isoDate, tz) => {
  const d = DateTime.fromISO(isoDate, { zone: tz }).startOf('day');
  return [d.toJSDate(), d.plus({ days: 1 }).toJSDate()];
};
export const addDays = (isoDate, n) => DateTime.fromISO(isoDate, { zone: 'utc' }).plus({ days: n }).toISODate();
export const plusMin = (date, m) => new Date(date.getTime() + m * MIN);
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && DateTime.fromISO(s).isValid;

/** «пт, 25 декабря в 12:30» */
export const human = (date, tz) => local(date, tz).toFormat("ccc, d MMMM 'в' HH:mm");
export const humanTime = (date, tz) => local(date, tz).toFormat('HH:mm');
