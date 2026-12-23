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

/**
 * Начала, на которые клиентка может записаться сама: не позже, чем за срок мастера.
 * Время, освободившееся уже внутри этого срока, отдаём и позже: мастер на него рассчитывал.
 */
export function openStarts(free, minutes, now, lead, freed = []) {
  return startsIn(free, minutes, now).filter((s) => s - now >= lead * MIN || isFreed(freed, s, minutes, lead));
}
export const isFreed = (freed, s, minutes, lead) => freed.some((f) =>
  s >= f.start && plusMin(s, minutes) <= f.end && (!f.closed || f.closed >= s - lead * MIN));

const row = (r) => ({ start: r.starts_at, end: r.ends_at, master: r.master_id });

export async function loadRanges(db, masterIds, from, to, excludeBookingIds = []) {
  // Последовательно: внутри транзакции это один и тот же клиент.
  const w = await db.query(
    'SELECT master_id, starts_at, ends_at FROM windows WHERE master_id = ANY($1) AND ends_at > $2 AND starts_at < $3',
    [masterIds, from, to],
  );
  const b = await db.query(
    // Занято вместе с перерывом до и после визита.
    `SELECT b.master_id, b.starts_at - p.gap AS starts_at, b.ends_at + p.gap AS ends_at
     FROM bookings b JOIN (SELECT user_id, COALESCE(break_minutes, CASE WHEN place_type = 'visit' THEN 60 ELSE 0 END) * interval '1 minute' AS gap FROM masters) p
       ON p.user_id = b.master_id
     WHERE b.master_id = ANY($1) AND b.ends_at + p.gap > $2 AND b.starts_at - p.gap < $3
       AND b.status IN ('hold', 'pending', 'booked') AND NOT b.id = ANY($4)`,
    [masterIds, from, to, excludeBookingIds.filter(Boolean)],
  );
  return { windows: w.rows.map(row), busy: b.rows.map(row) };
}

/** Недавно освободившееся время, которое уже показано всем. */
export async function loadFreed(db, masterIds, now) {
  const { rows } = await db.query(
    `SELECT master_id, starts_at, ends_at, closed_at FROM freed_slots
     WHERE master_id = ANY($1) AND state = 'public' AND ends_at > $2 AND closed_at > $2::timestamptz - interval '7 days'`, [masterIds, now]);
  return rows.map((r) => ({ ...row(r), closed: r.closed_at }));
}

/** Все начала, доступные клиентке у мастера m (строка masters) за период. */
export async function startsFor(db, m, [from, to], minutes, now, excludeBookingIds) {
  const free = await freeRanges(db, m.user_id, from, to, excludeBookingIds);
  return openStarts(free, minutes, now, m.lead_minutes, await loadFreed(db, [m.user_id], now));
}

export async function freeRanges(db, masterId, from, to, excludeBookingIds) {
  const { windows, busy } = await loadRanges(db, [masterId], from, to, excludeBookingIds);
  return subtract(merge(windows), busy);
}

/** Состояние каждого дня: off — выходной, full — всё занято, free — есть время. */
export function dayStates({ windows, busy, freed }, minutes, now, lead, tz) {
  const merged = merge(windows);
  const days = {};
  for (const w of merged) days[dateOf(w.start, tz)] ??= { state: 'full', count: 0 };
  for (const s of openStarts(subtract(merged, busy), minutes, now, lead, freed)) {
    const d = (days[dateOf(s, tz)] ??= { state: 'full', count: 0 });
    d.state = 'free';
    d.count += 1;
  }
  return days;
}

export const minutesBetween = (a, b) => (b - a) / MIN;
