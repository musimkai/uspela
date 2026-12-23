import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createCore } from '../server/core.js';
import { BLOCKED } from '../server/notify.js';
import { booking, iso, makeClient, makeMaster, messages, reset, setup, waits } from './helpers.js';

const D = '2026-12-25'; const E = '2026-12-26';
let t; let tg; let down;
before(async () => { t = await setup(); });
beforeEach(async () => {
  await reset(t);
  down = {};
  tg = [];
  const send = async (chat, m) => { if (down[chat]) throw Object.assign(new Error('нет'), { kind: down[chat] === 'blocked' ? BLOCKED : undefined }); tg.push([chat, m.text]); };
  t.core = createCore({ pool: t.pool, clock: t.clock, jobs: { send: async () => {} }, channels: { telegram: { send } } });
});
after(() => t.pool.end());

const connect = (id, chat = id) => t.pool.query(
  `INSERT INTO messenger_accounts (user_id, messenger, external_id, chat_id, messages_enabled) VALUES ($1, 'telegram', $2, $2, true)`, [id, String(chat)]);
const client = async (name, bot = true) => { const id = await makeClient(t, name); if (bot) await connect(id); return id; };
const offers = async () => (await t.pool.query('SELECT o.*, w.client_id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id ORDER BY o.id')).rows;
const streak = async (id) => (await t.pool.query('SELECT silent_streak FROM users WHERE id = $1', [id])).rows[0].silent_streak;
const entries = async (id) => (await t.pool.query(
  `SELECT w.id, w.status, (SELECT array_agg(date::text ORDER BY date) FROM waitlist_days WHERE waitlist_id = w.id) AS dates FROM waitlist w WHERE client_id = $1 ORDER BY id`, [id])).rows;
/** Аня занимает весь день, остальные ждут. */
async function scene(names, { from = '15:00', to = '17:00' } = {}) {
  const master = await makeMaster(t, { windows: { [D]: [[from, to]] } });
  const anya = await client('Аня');
  const b = await t.core.bookings.create(anya, { masterId: master.id, serviceIds: [master.long], startsAt: iso(D, from) });
  const people = [];
  for (const [name, bot] of names) { const id = await client(name, bot); await waits(t, id, master, D); t.tick(1); people.push(id); }
  return { master, anya, b, people };
}

test('8. Бот не подключён: время не держим, предлагаем следующей, место и молчания прежние', async () => {
  const { anya, b, people: [vika, sonya] } = await scene([['Вика', false], ['Соня', true]]);
  await t.core.bookings.cancelByClient(anya, b.id);
  assert.deepEqual((await offers()).map((o) => [o.client_id, o.status]), [[vika, 'unreachable'], [sonya, 'pending']]);
  assert.equal(await streak(vika), 0);
  assert.equal((await entries(vika))[0].status, 'active');
  assert.equal((await messages(t, vika)).at(-1).kind, 'skipped');
  const r = await t.core.waitlist.accept(sonya, (await offers())[1].id);
  assert.equal(r.ok, true);
});

test('8. Бота заблокировали: узнаём при отправке и сразу идём дальше', async () => {
  const { anya, b, people: [vika, sonya] } = await scene([['Вика', true], ['Соня', true]]);
  down[vika] = 'blocked';
  await t.core.bookings.cancelByClient(anya, b.id);
  await t.core.notifier.deliverDue();
  assert.deepEqual((await offers()).map((o) => [o.client_id, o.status]), [[vika, 'unreachable'], [sonya, 'pending']]);
  assert.equal(await streak(vika), 0);
  assert.ok(tg.some(([chat, text]) => chat === String(sonya) && /Освободилось окошко/.test(text)));
});

test('8. Телеграм временно не отвечает: молчание не считаем; дошедшее предложение считаем', async () => {
  const { anya, b, people: [vika, sonya] } = await scene([['Вика', true], ['Соня', true]]);
  down[vika] = 'timeout';
  await t.core.bookings.cancelByClient(anya, b.id);
  await t.core.notifier.deliverDue();
  t.tick(15); await t.core.sweep.run();
  assert.equal(await streak(vika), 0);
  t.tick(15); await t.core.sweep.run();
  assert.equal(await streak(sonya), 1);
  assert.deepEqual((await offers()).map((o) => o.status), ['unreachable', 'expired']);
});

test('8. Писать некому: окошко видно всем, обработка не зацикливается', async () => {
  const { anya, b } = await scene([['Вика', false], ['Соня', false]]);
  await t.core.bookings.cancelByClient(anya, b.id);
  assert.deepEqual((await offers()).map((o) => o.status), ['unreachable', 'unreachable']);
  assert.equal((await t.pool.query('SELECT state FROM freed_slots')).rows[0].state, 'public');
});

test('9. Прошедшую заявку закрываем утром одним сообщением, старую — молча', async () => {
  const master = await makeMaster(t);
  const [vika, old] = [await client('Вика'), await client('Давно')];
  await waits(t, vika, master, [D, E]); await waits(t, old, master, D);
  t.set(`${E}T12:00`); await t.core.sweep.run();
  assert.equal((await entries(vika))[0].status, 'active', 'второй день ещё впереди');
  assert.equal((await entries(old))[0].status, 'closed');
  t.set('2026-12-27T00:05'); await t.core.sweep.run();
  assert.equal((await messages(t, vika)).filter((m) => m.kind === 'wait_over').length, 0, 'ночью не пишем');
  t.set('2026-12-27T09:00'); await t.core.sweep.run(); await t.core.sweep.run();
  const over = (await messages(t, vika)).filter((m) => m.kind === 'wait_over');
  assert.equal(over.length, 1);
  assert.match(over[0].text, /25 декабря, 26 декабря/);
  await waits(t, vika, master, '2026-12-28');
  t.set('2027-01-10T12:00'); await t.core.sweep.run();
  assert.equal((await entries(vika))[1].status, 'closed');
  assert.equal((await messages(t, vika)).filter((m) => m.kind === 'wait_over').length, 1);
});

test('10. Одна заявка на несколько дней: запись на любой закрывает её целиком', async () => {
  const master = await makeMaster(t, { windows: { [D]: [['15:00', '17:00']], [E]: [['15:00', '17:00']] } });
  const [anya, vika] = [await client('Аня'), await client('Вика')];
  const b = await t.core.bookings.create(anya, { masterId: master.id, serviceIds: [master.long], startsAt: iso(E, '15:00') });
  await waits(t, vika, master, [D, E]);
  await t.core.bookings.cancelByClient(anya, b.id);
  const [o] = await offers();
  assert.equal(+o.starts_at, +new Date(iso(E, '15:00')));
  await t.core.waitlist.accept(vika, o.id);
  assert.deepEqual((await entries(vika)).map((e) => e.status), ['closed']);
});

test('10. Время «с … до …» считается по началу визита, границы включены', async () => {
  const { master, anya, b } = await scene([], { from: '15:00', to: '17:00' });
  const [early, late, exact] = [await client('Рано'), await client('Поздно'), await client('Точно')];
  await waits(t, early, master, D, { from: 600, to: 899 }); t.tick(1);
  await waits(t, late, master, D, { from: 901 }); t.tick(1);
  await waits(t, exact, master, D, { from: 900, to: 900 });
  await t.core.bookings.cancelByClient(anya, b.id);
  assert.deepEqual((await offers()).map((o) => o.client_id), [exact]);
});

test('10. Новый день не обгоняет очередь, а прежний сохраняет место', async () => {
  const master = await makeMaster(t);
  const [vika, sonya] = [await client('Вика'), await client('Соня')];
  await waits(t, vika, master, D); t.tick(1);
  await waits(t, sonya, master, [D, E]); t.tick(1);
  await waits(t, vika, master, [D, E], { from: 600 });
  const order = async (d) => (await t.pool.query(
    `SELECT w.client_id FROM waitlist w JOIN waitlist_days d ON d.waitlist_id = w.id WHERE d.date = $1 AND w.status = 'active' ORDER BY d.joined_at`, [d])).rows.map((r) => r.client_id);
  assert.deepEqual(await order(D), [vika, sonya]);
  assert.deepEqual(await order(E), [sonya, vika]);
  assert.deepEqual((await entries(vika)).map((e) => e.status), ['closed', 'active'], 'день не стоит в двух заявках сразу');

  const id = (await entries(vika))[1].id;
  await t.core.waitlist.leave(vika, id, D);
  assert.deepEqual((await entries(vika))[1].dates, [E]);
  await t.core.waitlist.leave(vika, id, E);
  assert.equal((await entries(vika))[1].status, 'closed');
  await assert.rejects(t.core.waitlist.leave(sonya, id), /не найдена/);
});

test('10. Неверные заявки не принимаем', async () => {
  const master = await makeMaster(t);
  const vika = await client('Вика');
  const no = (dates, o, re) => assert.rejects(waits(t, vika, master, dates, o), re);
  await no([], {}, /от 1 до 5/);
  await no([25, 26, 27, 28, 29, 30].map((d) => `2026-12-${d}`), {}, /от 1 до 5/);
  await no('2026-12-23', {}, /будущую/);
  await no('2027-06-01', {}, /двух месяцев/);
  await no(D, { from: 900, to: 600 }, /меньше/);
  await no(D, { from: '9:00' }, /Выберите время/);
  await no('2026-12-24', { to: 600 }, /уже прошло/);
  assert.equal((await entries(vika)).length, 0);
});

test('Услугу нельзя подменить, пока висит предложение', async () => {
  const master = await makeMaster(t, { windows: { [D]: [['15:00', '16:00']] } });
  const [anya, vika] = [await client('Аня'), await client('Вика')];
  const b = await t.core.bookings.create(anya, { masterId: master.id, serviceIds: [master.short], startsAt: iso(D, '15:00') });
  await waits(t, vika, master, D, { services: [master.short] });
  await t.core.bookings.cancelByClient(anya, b.id);
  await assert.rejects(waits(t, vika, master, D, { services: [master.long] }), /Сначала ответьте/);
});

test('Мастер отказал в заявке: место в очереди осталось', async () => {
  const { master, anya, b, people: [vika] } = await scene([['Вика', true]]);
  await t.pool.query(`INSERT INTO bookings (master_id, client_id, starts_at, ends_at, status, created_at) VALUES ($1, $2, $3, $4, 'no_show', $3)`,
    [master.id, vika, iso('2026-12-20', '10:00'), iso('2026-12-20', '11:00')]);
  await t.core.bookings.cancelByClient(anya, b.id);
  const r = await t.core.waitlist.accept(vika, (await offers())[0].id);
  assert.equal(r.pending, true);
  await t.core.bookings.cancelByMaster(master.id, r.bookingId, { closeTime: false });
  assert.equal((await booking(t, r.bookingId)).status, 'cancelled');
  assert.equal((await entries(vika))[0].status, 'active');
});

test('11. Меньше часа до визита: пишем всем подходящим, время не держим', async () => {
  const { master, anya, b, people: [vika, sonya] } = await scene([['Вика', true], ['Соня', true]]);
  const other = await client('Утро'); await waits(t, other, master, D, { to: 600 });
  t.set(`${D}T14:10`);
  await t.core.bookings.cancelByClient(anya, b.id);
  assert.equal((await offers()).length, 0);
  for (const id of [vika, sonya]) {
    const m = (await messages(t, id)).at(-1);
    assert.equal(m.kind, 'soon');
    assert.equal(+m.expires_at, +new Date(iso(D, '15:00')));
  }
  for (const id of [other, anya]) assert.ok(!(await messages(t, id)).some((m) => m.kind === 'soon'));
  const q = new URL((await messages(t, sonya)).at(-1).buttons[0].path, 'https://x').searchParams;
  await t.core.bookings.create(sonya, { masterId: master.id, serviceIds: q.get('services').split('-'), startsAt: q.get('at') });
  assert.equal((await entries(sonya))[0].status, 'closed');
});

test('11. Ночью и на паузе никого не будим', async () => {
  const { anya, b, people: [vika] } = await scene([['Вика', true]], { from: '09:00', to: '11:00' });
  t.set(`${D}T08:20`);
  await t.core.bookings.cancelByClient(anya, b.id);
  assert.ok(!(await messages(t, vika)).some((m) => m.kind === 'soon'));
});

test('Открылось несколько дней сразу: одно сообщение на заявку', async () => {
  const master = await makeMaster(t);
  const vika = await client('Вика');
  await waits(t, vika, master, [D, E]);
  await t.core.bookings.setDays(master.id, { [D]: [['10:00', '18:00']], [E]: [['10:00', '18:00']] });
  const list = (await messages(t, vika)).filter((m) => m.kind === 'new_windows');
  assert.equal(list.length, 1);
  assert.match(list[0].text, /25 декабря, 26 декабря/);
});
