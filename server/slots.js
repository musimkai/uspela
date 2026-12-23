import { MIN, SLOT_STEP, dateOf, plusMin } from './time.js';

/** Вычитает занятые промежутки из рабочих окон. Всё как { start, end } с объектами Date. */
export function subtract(windows, busy) {
  const out = [];
  const sorted = [...busy].sort((a, b) => a.start - b.start);
  for (const w of windows) {
    let cursor = w.start;
    for (const b of sorted) {
      if (b.end <= cursor || b.start >= w.end) continue;
      if (b.start > cursor) out.push({ start: cursor, end: b.start });
      if (b.end > cursor) cursor = b.end;
    }
    if (cursor < w.end) out.push({ start: cursor, end: w.end });
  }
  return out;
}

/** Соседние окна (10:00–13:00 и 13:00–18:00) считаем одним промежутком. */
export function merge(ranges) {
  const out = [];
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && r.start <= last.end) last.end = new Date(Math.max(last.end, r.end));
    else out.push({ ...r });
  }
  return out;
}

/** Варианты начала внутри свободных промежутков с шагом 30 минут от начала промежутка. */
export function startsIn(free, minutes, notBefore) {
  const out = [];
  for (const f of free) {
    for (let t = f.start; plusMin(t, minutes) <= f.end; t = plusMin(t, SLOT_STEP)) {
      if (t > notBefore) out.push(t);
    }
  }
  return out;
}

const row = (r) => ({ start: r.starts_at, end: r.ends_at, master: r.master_id });

export async function loadRanges(db, masterIds, from, to, excludeBookingIds = []) {
  // Последовательно: внутри транзакции это один и тот же клиент.
  const w = await db.query(
    'SELECT master_id, starts_at, ends_at FROM windows WHERE master_id = ANY($1) AND ends_at > $2 AND starts_at < $3',
    [masterIds, from, to],
  );
  const b = await db.query(
    `SELECT master_id, starts_at, ends_at FROM bookings
     WHERE master_id = ANY($1) AND ends_at > $2 AND starts_at < $3
       AND status IN ('hold', 'pending', 'booked') AND NOT id = ANY($4)`,
    [masterIds, from, to, excludeBookingIds.filter(Boolean)],
  );
  return { windows: w.rows.map(row), busy: b.rows.map(row) };
}

export async function freeRanges(db, masterId, from, to, excludeBookingIds) {
  const { windows, busy } = await loadRanges(db, [masterId], from, to, excludeBookingIds);
  return subtract(merge(windows), busy);
}

/** Состояние каждого дня: off — выходной, full — всё занято, free — есть время. */
export function dayStates({ windows, busy }, minutes, notBefore, tz) {
  const merged = merge(windows);
  const days = {};
  for (const w of merged) days[dateOf(w.start, tz)] ??= { state: 'full', count: 0 };
  for (const s of startsIn(subtract(merged, busy), minutes, notBefore)) {
    const d = (days[dateOf(s, tz)] ??= { state: 'full', count: 0 });
    d.state = 'free';
    d.count += 1;
  }
  return days;
}

export const minutesBetween = (a, b) => (b - a) / MIN;
