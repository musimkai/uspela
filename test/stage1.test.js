// Дыры 1–7 из docs/PLAN.md.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createDialog } from '../server/bots/dialog.js';
import { booking, iso, makeClient, makeMaster, messages, reset, setup, waits } from './helpers.js';

let t;
before(async () => { t = await setup(); });
beforeEach(() => reset(t));
after(() => t.pool.end());
const D = '2026-12-28';
const E = '2026-12-29';
const day = (hours = [['10:00', '18:00']]) => makeMaster(t, { windows: { [D]: hours, [E]: hours } });
const book = (c, m, time, { date = D, ...extra } = {}) =>
  t.core.bookings.create(c, { masterId: m.id, serviceIds: [m.short], startsAt: iso(date, time), ...extra });
const lastOffer = async () => (await t.pool.query('SELECT o.*, w.client_id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id ORDER BY o.id DESC LIMIT 1')).rows[0];
const last = async (id) => (await messages(t, id)).at(-1);
const windows = async (m) => (await t.pool.query('SELECT * FROM windows WHERE master_id = $1', [m.id])).rowCount;

/** Аня отменила 15:00–17:00, время предложено Вике. */
async function offered() {
  const m = await makeMaster(t, { windows: { [D]: [['15:00', '17:00']] } });
  const [anya, vika] = [await makeClient(t, 'Аня'), await makeClient(t, 'Вика')];
  const b = await book(anya, m, '15:00', { serviceIds: [m.long] });
  await waits(t, vika, m, D);
  await t.core.bookings.cancelByClient(anya, b.id);
  return { m, vika, offer: await lastOffer() };
}

test('1. Мастер закрыл день: предложение отозвано, «Беру» не записывает', async () => {
  const { m, vika, offer } = await offered();
  assert.deepEqual(await t.core.bookings.setDays(m.id, { [D]: [] }), { ok: true });
  assert.equal((await last(vika)).kind, 'offer_withdrawn');
  const r = await t.core.waitlist.accept(vika, offer.id);
  assert.equal(r.ok, false);
  assert.match(r.text, /изменил расписание/);
  const { rows } = await t.pool.query(`SELECT 1 FROM bookings WHERE status IN ('hold', 'booked')`);
  assert.equal(rows.length, 0);
});

test('1. Мастер поменял другой день: предложение остаётся', async () => {
  const { m, vika, offer } = await offered();
  await t.core.bookings.setDays(m.id, { [E]: [['10:00', '12:00']] });
  await t.core.bookings.setDays(m.id, { [D]: [['12:00', '18:00']] });
  assert.equal((await t.core.waitlist.accept(vika, offer.id)).ok, true);
});

test('2. Записи вне нового расписания: сначала спрашиваем, потом выполняем решение', async () => {
  const m = await day();
  const [anya, vika] = [await makeClient(t, 'Аня'), await makeClient(t, 'Вика')];
  const a = await book(anya, m, '10:00');
  const v = await book(vika, m, '16:00');
  const before = await windows(m);
  const r = await t.core.bookings.setDays(m.id, { [D]: [] });
  assert.equal(r.ok, false);
  assert.deepEqual(r.conflicts.map((x) => x.client), ['Аня', 'Вика']);
  assert.equal(await windows(m), before, 'до решения ничего не изменилось');
  assert.equal((await t.core.bookings.setDays(m.id, { [D]: [] }, { [a.id]: 'keep' })).ok, false, 'нужен ответ по каждой');

  assert.equal((await t.core.bookings.setDays(m.id, { [D]: [] }, { [a.id]: 'keep', [v.id]: 'cancel' })).ok, true);
  assert.equal((await booking(t, a.id)).status, 'booked');
  assert.equal((await booking(t, v.id)).status, 'cancelled');
  assert.equal((await last(vika)).kind, 'cancelled');
  assert.equal((await last(anya)).kind, 'booked');
  assert.equal((await t.core.bookings.setDays(m.id, { [D]: [] })).ok, true, 'второй раз о той же записи не спрашиваем');
});

test('3. Не больше двух записей к одному мастеру и пяти всего; перенос не мешает', async () => {
  const c = await makeClient(t, 'Аня');
  const [a, b, d] = [await day(), await day(), await day()];
  const first = await book(c, a, '10:00');
  await book(c, a, '11:00');
  await assert.rejects(book(c, a, '12:00'), /одному мастеру/);
  await book(c, a, '14:00', { replacesId: first.id });
  await book(c, b, '12:00');
  await book(c, b, '15:00');
  await book(c, d, '16:00');
  await assert.rejects(book(c, d, '17:00'), /Можно держать 5/);
  t.set(`${D}T13:00`);
  await book(c, a, '15:00', { date: E });
});

test('3. Очередь пропускает ту, у кого уже две записи к мастеру', async () => {
  const m = await day();
  const [anya, vika, sonya] = await Promise.all(['Аня', 'Вика', 'Соня'].map((n) => makeClient(t, n)));
  const b = await book(anya, m, '10:00');
  await waits(t, vika, m, D, { services: [m.short] });
  t.tick(1);
  await waits(t, sonya, m, D, { services: [m.short] });
  await book(vika, m, '10:00', { date: E });
  await book(vika, m, '11:00', { date: E });
  await t.core.bookings.cancelByClient(anya, b.id);
  assert.equal((await lastOffer()).client_id, sonya);
});

test('4. Одновременная запись к двум мастерам на одно время: проходит одна', async () => {
  const [a, b] = [await day(), await day()];
  for (let i = 0; i < 12; i++) {
    const c = await makeClient(t, `К${i}`);
    const r = await Promise.allSettled([book(c, a, '10:00'), book(c, b, '10:00')]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(r.find((x) => x.status === 'rejected').reason.statusCode, 409);
    await t.pool.query(`UPDATE bookings SET status = 'cancelled'`);
  }
});

test('5. После неявки запись подтверждает мастер, и из очереди тоже; через 90 дней снова как обычно', async () => {
  const m = await day();
  const [anya, vika] = [await makeClient(t, 'Аня'), await makeClient(t, 'Вика')];
  const missed = await book(anya, m, '10:00');
  t.set(`${D}T12:00`);
  await t.core.bookings.markNoShow(m.id, missed.id);
  assert.equal((await book(anya, m, '10:00', { date: E })).status, 'pending');

  const v = await book(vika, m, '15:00', { date: E });
  await waits(t, anya, m, E, { services: [m.short] });
  await t.core.bookings.cancelByClient(vika, v.id);
  const r = await t.core.waitlist.accept(anya, (await lastOffer()).id);
  assert.equal(r.pending, true);
  const b = await booking(t, r.bookingId);
  assert.equal(b.status, 'pending');
  assert.ok(b.pending_until > t.clock());
  assert.equal((await last(m.id)).kind, 'master_pending');
  await t.core.bookings.approve(m.id, b.id);
  assert.equal((await booking(t, b.id)).status, 'booked');

  t.set('2027-04-01T12:00');
  await t.core.bookings.setDays(m.id, { '2027-04-05': [['10:00', '18:00']] });
  assert.equal((await book(anya, m, '10:00', { date: '2027-04-05' })).status, 'booked');
});

test('6. Перенос меньше чем за сутки считается поздним', async () => {
  const m = await day();
  const c = await makeClient(t, 'Аня');
  const a = await book(c, m, '10:00');
  t.set(`${D}T09:00`);
  const b = await book(c, m, '15:00', { date: E, replacesId: a.id });
  assert.equal((await booking(t, a.id)).late_cancel, true);
  await book(c, m, '16:00', { date: E, replacesId: b.id });
  assert.equal((await booking(t, b.id)).late_cancel, false, 'за 30 часов это обычный перенос');
});

test('7. Неявку можно отметить только сутки, клиентка узнаёт и может возразить', async () => {
  const m = await day();
  const c = await makeClient(t, 'Аня');
  const [a, b] = [await book(c, m, '10:00'), await book(c, m, '10:00', { date: E })];
  await assert.rejects(t.core.bookings.markNoShow(m.id, a.id), /после начала/);
  t.set(`${E}T10:59`);
  await t.core.sweep.run();
  await t.core.bookings.markNoShow(m.id, a.id);
  const msg = await last(c);
  assert.equal(msg.kind, 'no_show');

  const dialog = createDialog({ core: t.core, auth: {} });
  const other = await makeClient(t, 'Ева');
  await assert.rejects(dialog.act(other, 'booking.was', a.id), /не найдена/);
  const [name, id] = msg.buttons[0].action.split(':');
  await dialog.act(c, name, id);
  assert.equal((await booking(t, a.id)).status, 'done', 'отзыв снова доступен');
  assert.equal((await last(m.id)).kind, 'no_show_disputed');
  await assert.rejects(t.core.bookings.markNoShow(m.id, a.id), /была на визите/);
  assert.equal((await book(c, m, '15:00', { date: E })).status, 'booked', 'спорная неявка не наказывает');

  t.set('2026-12-30T11:01');
  await t.core.sweep.run();
  await assert.rejects(t.core.bookings.markNoShow(m.id, b.id), /в течение суток/);
});

test('Пауза: предложение отозвано, новое время очереди не предлагаем, записи остаются', async () => {
  const { createCabinet } = await import('../server/cabinet.js');
  const cabinet = createCabinet({ pool: t.pool, clock: t.clock, waitlist: t.core.waitlist, catalog: { photo: (p) => p }, config: { city: 'Москва', timezone: 'Europe/Moscow', telegram: {}, max: {} } });
  const { m, vika, offer } = await offered();
  assert.equal((await cabinet.pause(m.id)).status, 'paused');
  assert.equal((await t.core.waitlist.accept(vika, offer.id)).ok, false);
  await assert.rejects(book(vika, m, '15:00'), /не принимает/);
});
