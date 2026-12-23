import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { BLOCKED } from '../server/notify.js';
import { createCore } from '../server/core.js';
import { booking, iso, makeClient, makeMaster, messages, reset, setup, waits } from './helpers.js';

let t;
before(async () => { t = await setup(); });
beforeEach(() => reset(t));
after(() => t.pool.end());
const DAY = '2026-12-28';
const day = (hours = [['10:00', '18:00']]) => makeMaster(t, { windows: { [DAY]: hours } });
const book = (client, m, time, extra = {}) =>
  t.core.bookings.create(client, { masterId: m.id, serviceIds: [m.long], startsAt: iso(DAY, time), ...extra });

test('Одновременные нажатия дают одну запись', async () => {
  const m = await day();
  const clients = await Promise.all([...Array(8)].map((_, i) => makeClient(t, `К${i}`)));
  const r = await Promise.allSettled(clients.map((c) => book(c, m, '12:00')));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  for (const x of r.filter((y) => y.status === 'rejected')) assert.equal(x.reason.statusCode, 409);
});

test('База сама запрещает пересечение записей, даже в обход кода', async () => {
  const m = await day();
  const add = (a, b) => t.pool.query(
    `INSERT INTO bookings (master_id, starts_at, ends_at, status, created_at) VALUES ($1, $2, $3, 'booked', now())`, [m.id, iso(DAY, a), iso(DAY, b)]);
  await add('10:00', '12:00');
  await add('12:00', '13:00');
  await assert.rejects(add('11:30', '12:30'), { code: '23P01' });
});

test('Услуга на два часа не встаёт в часовое окошко', async () => {
  const m = await day([['10:00', '11:00']]);
  const c = await makeClient(t, 'Аня');
  await assert.rejects(book(c, m, '10:00'), /заняли/);
  await book(c, m, '10:00', { serviceIds: [m.short] });
});

test('Несколько услуг считаются вместе', async () => {
  const m = await day();
  const { id } = await book(await makeClient(t, 'Аня'), m, '10:00', { serviceIds: [m.long, m.short] });
  const b = await booking(t, id);
  assert.equal(b.total, 5000);
  assert.equal(+b.ends_at, +new Date(iso(DAY, '13:00')));
});

test('Перенос: старая запись держится, если новое время занято; иначе заменяется', async () => {
  const m = await day();
  const [anya, vika] = await Promise.all([makeClient(t, 'Аня'), makeClient(t, 'Вика')]);
  const { id } = await book(anya, m, '10:00');
  await book(vika, m, '14:00');
  await assert.rejects(book(anya, m, '14:00', { replacesId: id }), /заняли/);
  assert.equal((await booking(t, id)).status, 'booked');
  const moved = await book(anya, m, '11:00', { replacesId: id }); // пересекается со своей же старой записью
  assert.equal((await booking(t, id)).status, 'cancelled');
  assert.equal((await booking(t, id)).late_cancel, false);
  assert.equal((await booking(t, moved.id)).status, 'booked');
});

test('Перенос отдаёт прежнее время очереди', async () => {
  const m = await day();
  const [anya, vika] = await Promise.all([makeClient(t, 'Аня'), makeClient(t, 'Вика')]);
  const { id } = await book(anya, m, '10:00');
  await waits(t, vika, m, DAY);
  await book(anya, m, '14:00', { replacesId: id });
  const { rows } = await t.pool.query('SELECT starts_at FROM offers');
  assert.equal(+rows[0].starts_at, +new Date(iso(DAY, '10:00')));
});

test('После двух поздних отмен запись подтверждает мастер', async () => {
  const m = await day();
  const c = await makeClient(t, 'Аня');
  t.set(`${DAY}T08:00`);
  for (const h of ['12:00', '14:00']) await t.core.bookings.cancelByClient(c, (await book(c, m, h)).id);
  const r = await book(c, m, '16:00');
  assert.equal(r.status, 'pending');
  await t.core.bookings.approve(m.id, r.id);
  assert.equal((await booking(t, r.id)).status, 'booked');
});

test('Мастер отменил и закрыл время: клиентка узнала, время не продаётся', async () => {
  const m = await day([['10:00', '12:00']]);
  const c = await makeClient(t, 'Аня');
  const { id } = await book(c, m, '10:00');
  await t.core.bookings.cancelByMaster(m.id, id, { closeTime: true });
  assert.equal((await messages(t, c)).at(-1).kind, 'cancelled');
  await assert.rejects(book(c, m, '10:00'), /заняли/);
});

test('Напоминания приходят по одному разу за сутки и за 2 часа, после визита просим отзыв', async () => {
  const m = await day();
  const c = await makeClient(t, 'Аня');
  await book(c, m, '15:00');
  const kinds = async () => (await messages(t, c)).map((x) => x.kind);
  t.set('2026-12-27T14:59'); await t.core.sweep.run();
  assert.deepEqual(await kinds(), ['booked']);
  t.set('2026-12-27T15:00'); await t.core.sweep.run(); await t.core.sweep.run();
  assert.deepEqual(await kinds(), ['booked', 'reminder']);
  t.set(`${DAY}T13:00`); await t.core.sweep.run(); await t.core.sweep.run();
  assert.deepEqual(await kinds(), ['booked', 'reminder', 'reminder']);
  t.set(`${DAY}T17:00`); await t.core.sweep.run();
  assert.equal((await kinds()).at(-1), 'review');
});

test('Если один мессенджер не работает, сообщение уходит в другой, затем в СМС', async () => {
  const log = [];
  const broken = { send: async () => { throw new Error('нет связи'); } };
  const good = { send: async (chat) => { log.push(`telegram:${chat}`); } };
  const sms = { send: async (phone) => { log.push(`sms:${phone}`); } };
  const c = await makeClient(t, 'Аня');
  await t.pool.query(`UPDATE users SET phone = '79000000000' WHERE id = $1`, [c]);
  for (const [n, chat] of [['telegram', '1'], ['max', '2']]) {
    await t.pool.query('INSERT INTO messenger_accounts (user_id, messenger, external_id, chat_id, messages_enabled) VALUES ($1, $2, $3, $3, true)', [c, n, chat]);
  }
  const run = async (channels) => {
    const core = createCore({ pool: t.pool, clock: t.clock, jobs: { send: async () => {} }, channels, sms });
    await core.notify(t.pool, c, 'offer', 'Окошко', { urgent: true });
    await core.notifier.deliverDue();
    return (await messages(t, c)).at(-1);
  };
  assert.equal((await run({ max: broken, telegram: good })).channel, 'telegram');
  assert.equal((await run({ telegram: broken, max: broken })).channel, 'sms');
  const blocked = { send: async () => { throw Object.assign(new Error('403'), { kind: BLOCKED }); } };
  await run({ max: blocked, telegram: good });
  const { rows } = await t.pool.query(`SELECT messages_enabled FROM messenger_accounts WHERE messenger = 'max'`);
  assert.equal(rows[0].messages_enabled, false);
  assert.deepEqual(log, ['telegram:1', 'sms:79000000000', 'telegram:1']);
});

test('Новые окошки мастера: ждущим приходит сообщение один раз', async () => {
  const m = await day([]);
  const c = await makeClient(t, 'Аня');
  await waits(t, c, m, DAY);
  await t.core.bookings.setDays(m.id, { [DAY]: [['10:00', '18:00']] });
  await t.core.bookings.setDays(m.id, { [DAY]: [['10:00', '19:00']] });
  assert.deepEqual((await messages(t, c)).map((x) => x.kind), ['new_windows']);
});
