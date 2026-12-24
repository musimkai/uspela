import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCore } from '../server/core.js';
import { createJobs } from '../server/jobs.js';
import { MIN } from '../server/time.js';
import { booking, iso, makeClient, makeMaster, messages, reset, setup, TEST_DB, waits } from './helpers.js';

let t;
before(async () => { t = await setup(); });
beforeEach(() => reset(t));
after(() => t.pool.end());

/** Мастер занят целиком: Аня записана на 15:00–17:00, Вика и Соня ждут этот день. */
async function scene({ bookedAt = '15:00', now = '2026-12-24T12:00' } = {}) {
  t.set(now);
  const master = await makeMaster(t, { windows: { '2026-12-25': [[bookedAt, `${Number(bookedAt.slice(0, 2)) + 2}:00`]] } });
  const [anya, vika, sonya] = await Promise.all(['Аня', 'Вика', 'Соня'].map((n) => makeClient(t, n)));
  const b = await t.core.bookings.create(anya, { masterId: master.id, serviceIds: [master.long], startsAt: iso('2026-12-25', bookedAt) });
  await waits(t, vika, master, '2026-12-25');
  t.tick(1);
  await waits(t, sonya, master, '2026-12-25');
  return { master, anya, vika, sonya, b };
}
const offers = async () => (await t.pool.query(
  'SELECT o.*, w.client_id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id ORDER BY o.id')).rows;
const freeStarts = async (master) => {
  const { freeRanges, startsIn } = await import('../server/slots.js');
  const free = await freeRanges(t.pool, master.id, new Date(iso('2026-12-25', '00:00')), new Date(iso('2026-12-26', '00:00')));
  return startsIn(free, 120, t.clock()).length;
};

test('1. Первая согласилась: запись создана, остальным ничего не пришло', async () => {
  const { master, anya, vika, sonya, b } = await scene();
  await t.core.bookings.cancelByClient(anya, b.id);
  assert.equal(await freeStarts(master), 0, 'пока окошко предложено, другие его не видят');
  const [o] = await offers();
  assert.equal(o.client_id, vika);
  assert.equal(o.expires_at - t.clock(), 15 * MIN);
  const r = await t.core.waitlist.accept(vika, o.id);
  assert.equal(r.ok, true);
  const made = await booking(t, r.bookingId);
  assert.equal(made.status, 'booked');
  assert.equal(made.client_id, vika);
  assert.equal(made.total, 3000);
  assert.deepEqual(await messages(t, sonya), []);
  assert.equal((await offers()).length, 1);
  // Повторное нажатие не создаёт вторую запись.
  assert.equal((await t.core.waitlist.accept(vika, o.id)).bookingId, r.bookingId);
});

test('2. Первая отказалась: предложение сразу ушло второй', async () => {
  const { anya, vika, sonya, b } = await scene();
  await t.core.bookings.cancelByClient(anya, b.id);
  await t.core.waitlist.decline(vika, (await offers())[0].id);
  const list = await offers();
  assert.deepEqual(list.map((o) => [o.client_id, o.status]), [[vika, 'declined'], [sonya, 'pending']]);
});

test('3. Первая молчит 15 минут: предложение ушло второй', async () => {
  const { anya, sonya, b } = await scene();
  await t.core.bookings.cancelByClient(anya, b.id);
  t.tick(14);
  await t.core.sweep.run();
  assert.equal((await offers()).length, 1);
  t.tick(1);
  await t.core.sweep.run();
  const list = await offers();
  assert.equal(list[0].status, 'expired');
  assert.equal(list[1].client_id, sonya);
});

test('4. «Беру» на 16-й минуте: время ушло, место в очереди сохранилось', async () => {
  const { anya, vika, sonya, b } = await scene();
  await t.core.bookings.cancelByClient(anya, b.id);
  const [o] = await offers();
  t.tick(16); // таймер ещё не сработал, но ответ всё равно поздний
  const r = await t.core.waitlist.accept(vika, o.id);
  assert.equal(r.ok, false);
  assert.match(r.text, /Время на ответ вышло/);
  assert.equal((await offers())[1].client_id, sonya);
  const { rows } = await t.pool.query('SELECT status FROM waitlist WHERE client_id = $1', [vika]);
  assert.equal(rows[0].status, 'active');
});

test('5. Сервер перезапустился во время ожидания: таймер продолжил работу', async () => {
  // pg-boss живёт по настоящим часам, а ядру даём полдень: ночью очередь спит.
  const day = (n) => new Date(Date.now() + n * 24 * 60 * MIN).toLocaleDateString('sv', { timeZone: 'Europe/Moscow' });
  const boot = async (noonOf, options) => {
    t.set(`${noonOf}T12:00`);
    const jobs = createJobs(TEST_DB);
    const core = createCore({ pool: t.pool, jobs, clock: t.clock, ...options });
    await jobs.start({ ...core.handlers, sweep: async () => {} }); // проверяем именно таймер, без страховки
    return { jobs, core };
  };
  await t.pool.query('DROP SCHEMA IF EXISTS pgboss CASCADE'); // задачи прошлых запусков встали бы в очередь первыми
  let s = await boot(day(0), { holdUntil: () => new Date(Date.now() + 2000) });
  const master = await makeMaster(t, { windows: { [day(5)]: [['15:00', '17:00']] } });
  const [anya, vika, sonya] = await Promise.all(['Аня', 'Вика', 'Соня'].map((n) => makeClient(t, n)));
  const b = await s.core.bookings.create(anya, { masterId: master.id, serviceIds: [master.long], startsAt: iso(day(5), '15:00') });
  await waits(t, vika, master, day(5));
  t.tick(1);
  await waits(t, sonya, master, day(5));
  await s.core.bookings.cancelByClient(anya, b.id);
  await s.jobs.stop();
  assert.deepEqual((await offers()).map((o) => o.status), ['pending']);

  await sleep(2200); // срок вышел, пока сервер был выключен
  assert.equal((await offers()).length, 1);
  s = await boot(day(1));
  for (let i = 0; i < 60 && (await offers()).length < 2; i++) await sleep(200);
  await s.jobs.stop();
  const list = await offers();
  assert.equal(list[0].status, 'expired');
  assert.equal(list[1]?.client_id, sonya);
});

test('6. Очередь закончилась: окошко снова видно всем', async () => {
  const { master, anya, vika, sonya, b } = await scene();
  await t.core.bookings.cancelByClient(anya, b.id);
  await t.core.waitlist.decline(vika, (await offers())[0].id);
  await t.core.waitlist.decline(sonya, (await offers())[1].id);
  assert.equal(await freeStarts(master), 1);
});

test('До визита меньше 3 часов держим 5 минут, меньше часа — сразу всем', async () => {
  let s = await scene();
  t.set('2026-12-25T12:30');
  await t.core.bookings.cancelByClient(s.anya, s.b.id);
  const [o] = await offers();
  assert.equal(o.expires_at - t.clock(), 5 * MIN);

  await reset(t);
  s = await scene();
  t.set('2026-12-25T14:10');
  await t.core.bookings.cancelByClient(s.anya, s.b.id);
  assert.equal((await offers()).length, 0);
});

test('Ночью очередь не будим: предложение уходит в 9:00, а раннее окошко видно всем', async () => {
  let s = await scene();
  t.set('2026-12-24T23:30');
  await t.core.bookings.cancelByClient(s.anya, s.b.id);
  assert.equal((await offers()).length, 0);
  assert.equal(await freeStarts(s.master), 0, 'до утра держим для очереди');
  t.set('2026-12-25T08:59');
  await t.core.sweep.run();
  assert.equal((await offers()).length, 0);
  t.set('2026-12-25T09:00');
  await t.core.sweep.run();
  assert.equal((await offers())[0].client_id, s.vika);

  await reset(t);
  s = await scene({ bookedAt: '10:00' });
  t.set('2026-12-24T23:30');
  await t.core.bookings.cancelByClient(s.anya, s.b.id);
  assert.equal((await offers()).length, 0);
  assert.equal(await freeStarts(s.master), 1);
});

test('После трёх молчаний спрашиваем, ждёт ли клиентка, и сохраняем её место', async () => {
  const { anya, vika, sonya, b } = await scene();
  await t.pool.query('UPDATE users SET silent_streak = 2 WHERE id = $1', [vika]);
  await t.core.bookings.cancelByClient(anya, b.id);
  t.tick(15);
  await t.core.sweep.run();
  assert.equal((await messages(t, vika)).at(-1).kind, 'still_waiting');
  assert.equal((await offers())[1].client_id, sonya);
  await t.core.waitlist.stay(vika);
  const { rows } = await t.pool.query('SELECT client_id FROM waitlist WHERE status = $1 ORDER BY id', ['active']);
  assert.deepEqual(rows.map((r) => r.client_id), [vika, sonya]);
});

test('Очередь учитывает дату, время суток и длительность; остаток окошка идёт дальше', async () => {
  t.set('2026-12-24T12:00');
  const master = await makeMaster(t, { windows: { '2026-12-25': [['15:00', '17:00']] } });
  const [anya, morning, otherDay, short, long, short2] = await Promise.all(
    ['Аня', 'Утро', 'Другой день', 'Коротко', 'Долго', 'Коротко2'].map((n) => makeClient(t, n)));
  const b = await t.core.bookings.create(anya, { masterId: master.id, serviceIds: [master.long], startsAt: iso('2026-12-25', '15:00') });
  await waits(t, morning, master, '2026-12-25', { to: 839 }); t.tick(1);
  await waits(t, otherDay, master, '2026-12-26'); t.tick(1);
  await waits(t, long, master, '2026-12-25', { services: [master.long, master.short] }); t.tick(1);
  await waits(t, short, master, '2026-12-25', { services: [master.short] }); t.tick(1);
  await waits(t, short2, master, '2026-12-25', { services: [master.short] });
  await t.core.bookings.cancelByClient(anya, b.id);
  let list = await offers();
  assert.deepEqual(list.map((o) => o.client_id), [short]);
  await t.core.waitlist.accept(short, list[0].id);
  list = await offers();
  assert.equal(list[1].client_id, short2, 'оставшийся час предложен следующей');
  assert.equal(+list[1].starts_at, +new Date(iso('2026-12-25', '16:00')));
});

test('Чужое предложение принять нельзя', async () => {
  const { anya, sonya, b } = await scene();
  await t.core.bookings.cancelByClient(anya, b.id);
  await assert.rejects(t.core.waitlist.accept(sonya, (await offers())[0].id), /не найдено/);
});
