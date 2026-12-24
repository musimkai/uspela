import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { createAccount } from '../server/account.js';
import { createApp } from '../server/app.js';
import { createDialog } from '../server/bots/dialog.js';
import { booking, iso, makeClient, makeMaster, messages, reset, setup, waits } from './helpers.js';

const D = '2026-12-24'; const E = '2026-12-25'; // сейчас 24-е, 12:00
const TOKEN = '1:T';
const config = {
  admins: ['telegram:900', 'telegram:@Boss_Name'], timezone: 'Europe/Moscow', city: 'Москва', publicUrl: 'https://u.example', devLogin: true, photosInDb: true, s3: {},
  telegram: { token: TOKEN, username: 'u_bot' }, max: {},
};
let t; let app; let dialog; let account; const removed = [];
before(async () => {
  t = await setup();
  app = await createApp({ core: t.core, config });
  dialog = createDialog({ core: t.core, auth: app.auth });
  t.core.dialog = dialog;
  account = createAccount({ pool: t.pool, clock: t.clock, bookings: t.core.bookings, waitlist: t.core.waitlist, storage: { remove: async (k) => removed.push(k) } });
});
beforeEach(() => reset(t));
after(async () => { await app.close(); await t.pool.end(); });

const book = (client, m, date, time, service = m.short, more = {}) =>
  t.core.bookings.create(client, { masterId: m.id, serviceIds: [service], startsAt: iso(date, time), ...more });
const rules = (m, leadMinutes, breakMinutes) => t.core.bookings.setRules(m.id, { leadMinutes, breakMinutes });
const get = async (url) => (await app.inject(`/api${url}`)).json();
const starts = async (m, date, service = m.short) => (await get(`/masters/${m.id}/slots?services=${service}&date=${date}`)).starts.map((s) =>
  new Date(s).toLocaleTimeString('ru', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' }));
const kinds = async (id) => (await messages(t, id)).map((m) => m.kind);
const token = async (id) => {
  const name = `вход${id}`;
  await t.pool.query(`INSERT INTO messenger_accounts (user_id, messenger, external_id) VALUES ($1, 'dev', $2)`, [id, name]);
  return (await app.auth.loginDev(name));
};
const call = async (tok, method, url, payload) => { const r = await app.inject({ method, url: `/api${url}`, payload, headers: { authorization: `Bearer ${tok}` } }); return { code: r.statusCode, ...(Array.isArray(r.json()) ? { list: r.json() } : r.json()) }; };

test('12. Срок записи: сначала 2 часа, мастер может изменить; каталог и сервер согласны', async () => {
  const m = await makeMaster(t, { windows: { [D]: [['12:30', '16:00']] } });
  const c = await makeClient(t, 'Аня');
  assert.deepEqual(await starts(m, D), ['14:00', '14:30', '15:00']);
  await assert.rejects(book(c, m, D, '13:30'), /уже поздно/);
  assert.equal((await get(`/masters/${m.id}/windows?service=${m.short}`)).days[0].starts.length, 3);
  assert.equal((await get(`/masters/${m.id}/days?services=${m.short}`))[D].count, 3);
  await rules(m, 0, 0);
  assert.equal((await starts(m, D))[0], '12:30');
  assert.equal((await book(c, m, D, '12:30')).status, 'booked');
  await assert.rejects(rules(m, 45, 0), /из списка/);
  await assert.rejects(rules(m, 0, 7), /из списка/);
});

test('12. Свою запись мастер вносит без срока и перерыва', async () => {
  const m = await makeMaster(t, { windows: { [D]: [['10:00', '18:00']] } });
  await rules(m, 1440, 60);
  const add = (time) => t.core.bookings.createManual(m.id, { name: 'Звонок', serviceIds: [m.short], startsAt: iso(D, time) });
  await add('12:15'); await add('13:15');
});

test('12. Отменённое в последний момент время всё равно отдаём, соседнее — нет', async () => {
  const m = await makeMaster(t, { windows: { [D]: [['13:00', '15:00']] } });
  await rules(m, 0, 0);
  const [anya, vika] = [await makeClient(t, 'Аня'), await makeClient(t, 'Вика')];
  const b = await book(anya, m, D, '13:00');
  await rules(m, 360, 0);
  await waits(t, vika, m, D, { services: [m.short] });
  assert.deepEqual(await starts(m, D), []);
  await t.core.bookings.cancelByClient(anya, b.id);
  const { rows: [o] } = await t.pool.query('SELECT * FROM offers');
  assert.equal(+o.starts_at, +new Date(iso(D, '13:00')), 'очереди предложили именно освободившееся');
  await t.core.waitlist.decline(vika, o.id);
  assert.deepEqual(await starts(m, D), ['13:00']);
  assert.equal((await book(vika, m, D, '13:00')).status, 'booked');
});

test('12. Время, освобождённое заранее, подчиняется сроку как обычное', async () => {
  const m = await makeMaster(t, { windows: { [E]: [['12:00', '13:00']] } });
  const c = await makeClient(t, 'Аня');
  const b = await book(c, m, E, '12:00');
  await t.core.bookings.cancelByClient(c, b.id);
  t.set(`${E}T10:30`);
  assert.deepEqual(await starts(m, E), []);
});

test('13. Перерыв с обеих сторон, на выезде сначала 60 минут', async () => {
  const m = await makeMaster(t, { windows: { [E]: [['10:00', '18:00']] } });
  const [a, b] = [await makeClient(t, 'Аня'), await makeClient(t, 'Вика')];
  await rules(m, 120, 30);
  await book(a, m, E, '13:00');
  const list = await starts(m, E);
  assert.ok(list.includes('11:30') && !list.includes('12:00') && !list.includes('14:00') && list.includes('14:30'), list.join());
  await assert.rejects(book(b, m, E, '14:00'), /заняли/);
  assert.equal((await book(b, m, E, '14:30')).status, 'booked');

  const v = await makeMaster(t, { place: 'visit', name: 'Диана', windows: { [E]: [['10:00', '18:00']] } });
  await book(await makeClient(t, 'Соня'), v, E, '13:00', v.short, { clientAddress: 'Мира, 1' });
  const visit = await starts(v, E);
  assert.ok(visit.includes('11:00') && !visit.includes('11:30') && visit.includes('15:00') && !visit.includes('14:30'), visit.join());
  await rules(v, 120, 0);
  assert.ok((await starts(v, E)).includes('14:00'), 'ноль, выбранный мастером, не заменяется на 60');
});

test('13. Очередь учитывает перерыв, перенос не мешает сам себе', async () => {
  const m = await makeMaster(t, { windows: { [E]: [['10:00', '15:00']] } });
  const [a, b, w] = [await makeClient(t, 'Аня'), await makeClient(t, 'Вика'), await makeClient(t, 'Соня')];
  await rules(m, 120, 60);
  const first = await book(a, m, E, '10:00');
  await book(b, m, E, '12:00', m.long);
  await waits(t, w, m, E, { services: [m.long] });
  await t.core.bookings.cancelByClient(a, first.id);
  assert.equal((await t.pool.query('SELECT 1 FROM offers')).rowCount, 0, 'два часа с перерывом не помещаются');
  const again = await book(a, m, E, '10:00');
  assert.equal((await t.core.bookings.create(a, { replacesId: again.id, startsAt: iso(E, '10:00') })).status, 'booked');
});

test('12–13. Стало больше времени — ждущим приходит одно сообщение', async () => {
  const m = await makeMaster(t, { windows: { [D]: [['12:30', '14:00']] } });
  const w = await makeClient(t, 'Соня');
  await waits(t, w, m, D, { services: [m.short] });
  await rules(m, 0, 0); await rules(m, 0, 0);
  assert.deepEqual(await kinds(w), ['new_windows']);
});

test('14. Мастер закрыла запись клиентке: нет записи, очереди и предложений; потом можно вернуть', async () => {
  const m = await makeMaster(t, { windows: { [E]: [['10:00', '11:00']] } });
  const [bad, good, stranger] = [await makeClient(t, 'Аня'), await makeClient(t, 'Вика'), await makeClient(t, 'Чужая')];
  const b = await book(good, m, E, '10:00');
  await waits(t, bad, m, E, { services: [m.short] });
  await t.core.bookings.cancelByClient(good, b.id); // предложение ушло Ане
  await t.core.bookings.setBlocked(m.id, bad, true);
  assert.equal((await t.pool.query('SELECT status FROM offers')).rows[0].status, 'withdrawn');
  assert.ok((await kinds(bad)).includes('wait_closed'));
  await assert.rejects(book(bad, m, E, '10:00'), /не принимает от вас/);
  await assert.rejects(waits(t, bad, m, E), /не принимает от вас/);
  assert.equal((await book(good, m, E, '10:00')).status, 'booked');
  await assert.rejects(t.core.bookings.setBlocked(m.id, stranger, true), /не найдена/);

  const tok = await token(m.id);
  assert.deepEqual((await call(tok, 'GET', '/master/clients')).list, [{ id: bad, name: 'Аня' }]);
  assert.equal((await call(tok, 'GET', `/master/clients/${bad}`)).phone, null, 'телефон ждущей не показываем');
  assert.equal((await call(tok, 'GET', `/master/clients/${stranger}`)).code, 404);
  await t.core.bookings.setBlocked(m.id, bad, false);
  await waits(t, bad, m, E);
});

test('15. Ссылка мастера открывает её в боте и подключает сообщения', async () => {
  const m = await makeMaster(t);
  const cab = await call(await token(m.id), 'GET', '/master');
  assert.equal(cab.share.telegram, `https://t.me/u_bot?start=m${m.id}`);
  const from = { id: 501, name: 'Новая', chat: 501 };
  const r = await dialog.start('telegram', from, `m${m.id}`);
  assert.equal(r.buttons[0].path, `/m/${m.id}`);
  assert.match(r.text, /Вера Соколова/);
  assert.equal((await t.pool.query(`SELECT messages_enabled FROM messenger_accounts WHERE external_id = '501'`)).rows[0].messages_enabled, true);
  await t.pool.query(`UPDATE masters SET status = 'paused'`);
  assert.equal((await dialog.start('telegram', from, `m${m.id}`)).buttons[0].path, '/?all=1');
  assert.match((await dialog.start('telegram', from, 'm999999999999999')).text, /не принимает/);
  assert.equal((await dialog.hello('telegram', from)).buttons.length, 3);
});

test('Вход из Telegram включает сообщения, если человек их разрешил', async () => {
  const init = (user) => {
    const p = { auth_date: String(Math.floor(t.clock() / 1000)), user: JSON.stringify(user) };
    const key = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
    p.hash = createHmac('sha256', key).update(Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join('\n')).digest('hex');
    return new URLSearchParams(p).toString();
  };
  for (const [id, allowed] of [[601, true], [602, undefined]]) {
    await app.auth.loginWithInitData('telegram', init({ id, first_name: 'А', allows_write_to_pm: allowed }));
    const { rows: [a] } = await t.pool.query('SELECT * FROM messenger_accounts WHERE external_id = $1', [String(id)]);
    assert.deepEqual([a.chat_id, a.messages_enabled], allowed ? [String(id), true] : [null, false]);
  }
});

test('16–17. Повтор записи, прошлый адрес и отметка о неподтверждённом визите', async () => {
  const m = await makeMaster(t, { place: 'visit', windows: { [E]: [['10:00', '18:00']] } });
  const c = await makeClient(t, 'Аня');
  t.set(`${D}T09:00`);
  const b = await book(c, m, E, '10:00', m.short, { clientAddress: 'Мира, 1' });
  const [mt, ct] = [await token(m.id), await token(c)];
  const seen = async () => (await call(mt, 'GET', `/master/bookings?from=${D}&to=${E}`)).list[0];
  assert.equal((await seen()).reminded_at, null);
  t.set(`${D}T12:00`); await t.core.sweep.run();
  assert.ok((await seen()).reminded_at && !(await seen()).client_confirmed_at);
  await t.core.bookings.confirmVisit(c, b.id);
  assert.ok((await seen()).client_confirmed_at);
  t.set(`${E}T12:00`); await t.core.sweep.run();
  assert.deepEqual((await messages(t, c)).at(-1).buttons.map((x) => x.path), [`/bookings/${b.id}/review`, `/m/${m.id}?services=${m.short}`]);
  assert.equal((await call(ct, 'GET', `/masters/${m.id}`)).lastAddress, 'Мира, 1');
  assert.equal((await get(`/masters/${m.id}`)).lastAddress, '');
  assert.equal((await call(ct, 'GET', '/bookings')).list[0].can_repeat, true);
  await t.pool.query('DELETE FROM booking_services');
  assert.deepEqual((await call(ct, 'GET', '/bookings')).list[0].service_ids, [], 'старая запись без услуг не ломает список');
  await t.core.bookings.setBlocked(m.id, c, true);
  assert.equal((await call(ct, 'GET', '/bookings')).list[0].can_repeat, false);
});

test('18. Клиентка удаляет профиль: записи отменены, время ушло очереди, данных не осталось', async () => {
  const m = await makeMaster(t, { place: 'visit', windows: { [E]: [['10:00', '18:00']] } });
  const [anya, vika] = [await makeClient(t, 'Аня Петрова'), await makeClient(t, 'Вика')];
  await t.pool.query(`UPDATE users SET phone = '79000000000' WHERE id = $1`, [anya]);
  const b = await book(anya, m, E, '10:00', m.long, { clientAddress: 'Тайная, 7', comment: 'Аллергия' });
  await t.core.waitlist.join(vika, { masterId: m.id, serviceIds: [m.long], dates: [E], clientAddress: 'x' });
  await t.core.waitlist.join(anya, { masterId: m.id, serviceIds: [m.long], dates: ['2026-12-26'], clientAddress: 'Тайная, 7' });
  const tok = await token(anya);
  assert.equal((await call(tok, 'DELETE', '/me')).code, 200);
  assert.equal((await booking(t, b.id)).status, 'cancelled');
  assert.ok((await kinds(vika)).includes('offer'));
  assert.ok((await kinds(m.id)).includes('master_cancelled'));
  assert.equal((await call(tok, 'GET', '/me')).code, 401);
  for (const table of ['users', 'bookings', 'waitlist', 'messages', 'messenger_accounts', 'feedback']) {
    const dump = JSON.stringify((await t.pool.query(`SELECT * FROM ${table}`)).rows);
    assert.ok(!/Петрова|79000000000|Тайная|Аллергия/.test(dump), table);
  }
  await assert.rejects(book(anya, m, E, '15:00', m.short, { clientAddress: 'x' }), /удалён/);
});

test('18. Мастер удаляет профиль: клиенткам написали, страница, фото и адрес исчезли, история осталась', async () => {
  const m = await makeMaster(t, { windows: { [E]: [['10:00', '18:00']], [D]: [['14:00', '16:00']] } });
  const [anya, vika] = [await makeClient(t, 'Аня'), await makeClient(t, 'Вика')];
  const past = await book(anya, m, D, '14:00');
  t.set(`${D}T17:00`); await t.core.sweep.run();
  await t.pool.query(`INSERT INTO photos (master_id, key) VALUES ($1, 'k')`, [m.id]);
  const b = await book(anya, m, E, '10:00');
  await t.core.bookings.createManual(m.id, { name: 'Марина', phone: '79111111111', serviceIds: [m.short], startsAt: iso(E, '16:00') });
  await waits(t, vika, m, E);
  await account.remove(m.id);
  assert.equal((await booking(t, b.id)).status, 'cancelled');
  const last = (await messages(t, anya)).at(-1);
  assert.match(last.text, /Вера Соколова.*Страницы этого мастера больше нет/s);
  assert.equal(last.buttons[0].path, '/?all=1');
  assert.ok((await kinds(vika)).includes('wait_closed'));
  assert.deepEqual(removed, ['k-l.webp', 'k-s.webp']);
  assert.equal((await booking(t, past.id)).status, 'done');
  assert.equal((await call(await token(anya), 'GET', '/bookings')).list.at(-1).master, 'Профиль удалён');
  assert.equal((await app.inject(`/api/masters/${m.id}`)).statusCode, 404);
  for (const table of ['users', 'masters', 'bookings', 'windows', 'photos']) {
    assert.ok(!/Соколова|Лесная|домофон|Марина|79111111111/.test(JSON.stringify((await t.pool.query(`SELECT * FROM ${table}`)).rows)), table);
  }
});

test('Обращение приходит администратору, ответ — автору, после удаления профиля следов нет', async () => {
  const [boss, anya, other] = [await makeClient(t, 'Хозяйка'), await makeClient(t, 'Аня'), await makeClient(t, 'Вика')];
  await t.pool.query(`INSERT INTO messenger_accounts (user_id, messenger, external_id) VALUES ($1, 'telegram', '900')`, [boss]);
  const tok = await token(anya);
  assert.equal((await call(tok, 'POST', '/feedback', { topic: 'toString', text: 'x' })).code, 400);
  assert.equal((await call(tok, 'POST', '/feedback', { topic: 'complaint', text: 'Секретная жалоба' })).code, 200);
  const [m] = await messages(t, boss);
  assert.deepEqual([m.text, m.buttons[0].path], ['Жалоба, пишет Аня:\nСекретная жалоба', '/admin']);
  assert.equal((await messages(t, other)).length + (await messages(t, anya)).length, 0);
  await t.pool.query('UPDATE users SET is_admin = true WHERE id = $1', [boss]);
  const { rows: [f] } = await t.pool.query('SELECT id FROM feedback');
  assert.equal((await call(await token(boss), 'POST', `/admin/feedback/${f.id}`, { reply: 'Разобрались' })).code, 200);
  assert.match((await messages(t, anya))[0].text, /Разобрались/);
  await account.remove(anya);
  assert.equal((await messages(t, boss)).length, 0);
});

test('Администратор по юзернейму: назначается один раз, новый владелец имени прав не получает', async () => {
  const hi = (id, username) => dialog.start('telegram', { id, name: 'Имя', chat: id, username });
  const admins = async () => (await t.pool.query('SELECT a.external_id FROM users u JOIN messenger_accounts a ON a.user_id = u.id WHERE is_admin')).rows.map((r) => r.external_id);
  await hi(701, 'boss_name2'); await hi(702);
  assert.deepEqual(await admins(), []);
  await hi(703, 'boss_NAME'); await hi(703, 'boss_name'); await hi(704, 'boss_name');
  assert.deepEqual(await admins(), ['703']);
  assert.equal((await t.pool.query(`SELECT 1 FROM messages WHERE kind = 'admin'`)).rowCount, 1);
});

test('Бот ведёт мастера в кабинет, а клиентку в каталог', async () => {
  const from = { id: 801, name: 'Имя', chat: 801 };
  assert.deepEqual((await dialog.start('telegram', from)).buttons.map((b) => b.path), ['/start/client', '/start/master']);
  assert.equal((await dialog.hello('telegram', from)).buttons[0].path, '/?all=1');
  await t.pool.query(`UPDATE users SET role = 'master' WHERE id = (SELECT user_id FROM messenger_accounts WHERE external_id = '801')`);
  assert.equal((await dialog.start('telegram', from)).buttons[0].path, '/master');
  assert.equal((await dialog.hello('telegram', from)).buttons[0].path, '/master');
});
