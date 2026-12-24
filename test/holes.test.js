// Попытки сломать сервис: мусор в запросах, чужие данные, обход ограничений, гонки.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.js';
import { renameInMessages } from '../server/account.js';
import { createDialog } from '../server/bots/dialog.js';
import { booking, iso, makeClient, makeMaster, messages, reset, setup, waits } from './helpers.js';

const config = {
  city: 'Москва', timezone: 'Europe/Moscow', devLogin: true, admins: ['dev:админ'], trustProxy: false,
  telegram: { token: 'T0KEN', username: 'uspela_bot' }, max: { token: '', username: '' }, s3: {}, photosInDb: true, uploadsDir: mkdtempSync(join(tmpdir(), 'uspela-')),
};
let t; let app; let dialog; let ip = 1;
before(async () => { t = await setup(); app = await createApp({ core: t.core, config }); dialog = createDialog({ core: t.core, auth: app.auth }); t.core.dialog = dialog; });
beforeEach(async () => { ip += 1; await reset(t); await t.pool.query(`ALTER SEQUENCE users_id_seq RESTART WITH ${ip * 1000}`); }); // частоту считаем по номеру человека
after(async () => { await app.close(); await t.pool.end(); });

const call = async (method, url, { token, body, headers, from = `10.1.0.${ip}` } = {}) => {
  const r = await app.inject({ method, url: `/api${url}`, payload: body, remoteAddress: from, headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers } });
  return { status: r.statusCode, body: r.json(), headers: r.headers };
};
async function login(name, role) {
  const { body: { token } } = await call('POST', '/auth/dev', { body: { name } });
  if (role) await call('PATCH', '/me', { token, body: { role, consent: true } });
  return { token, id: (await call('GET', '/me', { token })).body.id };
}
const DAY = '2026-12-25';
const open = { [DAY]: [['10:00', '18:00']] };
const book = (client, m, time, services = [m.short]) => t.core.bookings.create(client, { masterId: m.id, serviceIds: services, startsAt: iso(DAY, time) });

test('Мусор в запросе даёт понятный отказ, а не поломку', async () => {
  const m = await makeMaster(t, { windows: open });
  const quiet = console.error; const broken = [];
  const BAD = [null, [], {}, 'абв', '', -1, 0, 1.5, 1e30, true, '\u0000', '9'.repeat(40), [null], [[null]], { a: 1 }, '9999-12-31', '+275760-09-13T00:00:00Z'];
  const ROUTES = {
    'POST /auth/telegram': ['initData'], 'POST /auth/request': ['messenger'], 'POST /auth/poll': ['poll'], 'PATCH /me': ['name', 'role', 'phone', 'consent'], 'POST /link': ['messenger'],
    'POST /bookings': ['masterId', 'serviceIds', 'startsAt', 'replacesId', 'clientAddress', 'comment'], 'POST /waitlist': ['masterId', 'serviceIds', 'dates', 'timeFrom', 'timeTo', 'clientAddress'],
    'POST /reviews': ['bookingId', 'rating', 'text'], 'POST /feedback': ['topic', 'text'], 'POST /messages/act': ['action'],
    'PUT /master/profile': ['firstName', 'lastName', 'about'], 'PUT /master/place': ['placeType', 'city', 'salon', 'address', 'channel', 'timezone', 'directions'],
    'POST /master/services': ['name', 'price', 'minutes', 'categoryId'], 'PUT /master/windows': ['days', 'decisions'], 'POST /master/bookings': ['name', 'phone', 'startsAt', 'serviceIds'],
    'PUT /master/rules': ['leadMinutes', 'breakMinutes'], [`POST /master/clients/${m.id}/block`]: ['blocked'], [`POST /admin/masters/${m.id}`]: ['status', 'reason'], 'POST /admin/feedback/1': ['reply'],
  };
  const GOOD = { masterId: m.id, serviceIds: [m.short], startsAt: iso(DAY, '12:00'), dates: [DAY], name: 'Имя', firstName: 'Имя', lastName: 'Фамилия', placeType: 'salon', city: 'Москва', salon: 'Дом', address: 'Лесная', price: 1, minutes: 60, categoryId: 1,
    messenger: 'telegram', rating: 5, bookingId: 1, topic: 'bug', text: 'текст', status: 'hidden', reason: 'причина', days: { [DAY]: [['10:00', '11:00']] }, action: 'booking.confirm:1' };
  const u = await login('Админ', 'master');
  const QUERIES = ['/masters?q=%00', '/masters?category=99999999999', '/masters?category=x&place=y', '/masters?q=a&q=b', `/masters/${m.id}/days?services=1e99&from=9999-12-31`, `/masters/${m.id}/days?services=${m.short}&from=9999-12-31&to=9999-12-31`, `/masters/${m.id}/days?services=${m.short}&booking=%00`,
    `/masters/${m.id}/slots?services=${m.short}&date=9999-12-31`, `/masters/${m.id}/slots?services=${m.short}&date=0000-01-01`, `/masters/${m.id}/slots?services=99999999999999999999&date=${DAY}`, `/masters/${m.id}/windows?service=x`, '/masters/99999999999999999999', '/open-windows?category=99999999999', '/open-windows?category=-1',
    '/master/windows?from=9999-12-31&to=9999-12-31', '/master/bookings?from=9999-12-31&to=1', '/master/bookings?from=0000-01-01', '/master/clients/999999999999'];
  console.error = () => {};
  const go = async (method, url, body, label) => {
    const r = await call(method, url, { token: u.token, body, from: `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
    if (r.status >= 500) broken.push(label);
  };
  for (const q of QUERIES) await go('GET', q, undefined, q);
  for (const [route, fields] of Object.entries(ROUTES)) {
    const [method, url] = route.split(' ');
    for (const whole of ['null', '[]', '1', '"x"', '{']) {
      const r = await app.inject({ method, url: `/api${url}`, payload: whole, headers: { 'content-type': 'application/json', authorization: `Bearer ${u.token}` }, remoteAddress: `10.3.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
      if (r.statusCode >= 500) broken.push(`${route} тело ${whole}`);
    }
    for (const f of fields) for (const v of BAD) await go(method, url, { ...GOOD, [f]: v }, `${route} ${f}=${JSON.stringify(v)?.slice(0, 40)}`);
  }
  for (const v of [{ [DAY]: 'x' }, { [DAY]: [1] }, { [DAY]: [['10:00']] }, { [DAY]: { a: 1 } }, { [DAY]: [[{}, {}]] }]) await go('PUT', '/master/windows', { days: v }, `days ${JSON.stringify(v)}`);
  console.error = quiet;
  assert.deepEqual(broken, []);
});

test('Часовой пояс только из списка: чужой мастер не может остановить общую проверку', async () => {
  const v = await login('Вера', 'master');
  for (const timezone of ['system', 'local', 'utc+3', 'UTC', 'Mars/Phobos']) {
    assert.equal((await call('PUT', '/master/place', { token: v.token, body: { placeType: 'home', city: 'Москва', address: 'Лесная, 5', timezone } })).status, 400, timezone);
  }
  assert.equal((await call('PUT', '/master/place', { token: v.token, body: { placeType: 'home', city: 'Омск', address: 'Лесная, 5', timezone: 'Asia/Omsk' } })).status, 200);
});

test('Сбой в одной части ежеминутной проверки не останавливает остальные', async () => {
  const m = await makeMaster(t, { windows: open });
  const anya = await makeClient(t, 'Аня');
  await book(anya, m, '12:00');
  const bad = await makeMaster(t, { name: 'Сбой' });
  await waits(t, anya, bad, DAY);
  await t.pool.query(`UPDATE masters SET timezone = 'system' WHERE user_id = $1`, [bad.id]);
  t.set(`${DAY}T13:30`);
  const quiet = console.error; console.error = () => {};
  await t.core.sweep.run();
  console.error = quiet;
  assert.equal((await t.pool.query(`SELECT count(*) AS n FROM bookings WHERE status = 'done'`)).rows[0].n, 1);
});

test('Чужие записи, предложения, фото и клиентки недоступны', async () => {
  const m = await makeMaster(t, { windows: open });
  const anya = await makeClient(t, 'Аня');
  const { id } = await book(anya, m, '12:00');
  const bob = await login('Боб', 'master');
  for (const [method, url, body] of [
    ['POST', `/bookings/${id}/cancel`], ['POST', `/bookings/${id}/confirm`], ['POST', `/bookings/${id}/was-there`], ['POST', '/bookings', { replacesId: id, startsAt: iso(DAY, '15:00') }], ['POST', '/reviews', { bookingId: id, rating: 1 }],
    ['POST', `/master/bookings/${id}/cancel`], ['POST', `/master/bookings/${id}/approve`], ['POST', `/master/bookings/${id}/no-show`], ['GET', `/master/clients/${anya}`], ['POST', `/master/clients/${anya}/block`, { blocked: true }],
    ['PUT', `/master/services/${m.short}`, { name: 'Взлом', price: 1, minutes: 60, categoryId: 1 }], ['GET', '/admin'], ['POST', `/admin/masters/${m.id}`, { status: 'hidden', reason: 'x' }], ['DELETE', `/admin/reviews/${id}`],
    ['POST', '/messages/act', { action: `booking.cancel:${id}` }], ['POST', '/messages/act', { action: `booking.reject:${id}` }],
  ]) assert.ok((await call(method, url, { token: bob.token, body })).status >= 400, `${method} ${url}`);
  await call('DELETE', `/master/services/${m.short}`, { token: bob.token });
  assert.equal((await booking(t, id)).status, 'booked');
  assert.equal((await t.pool.query('SELECT active FROM services WHERE id = $1', [m.short])).rows[0].active, true);
});

test('Кнопка «Отказать» из старого сообщения не отменяет подтверждённую запись', async () => {
  const m = await makeMaster(t, { windows: open });
  const anya = await makeClient(t, 'Аня');
  const { id } = await book(anya, m, '12:00');
  await assert.rejects(dialog.act(m.id, 'booking.reject', String(id)), /подтверждена/);
  assert.equal((await booking(t, id)).status, 'booked');
});

test('Удаление профиля «А» не портит буквы в чужих сообщениях', async () => {
  const m = await makeMaster(t);
  const a = await makeClient(t, 'А');
  await t.core.notify(t.pool, m.id, 'x', 'Новая запись: А, Адель, Анна. А', { aboutId: a });
  await renameInMessages(t.pool, a, 'А', 'Клиентка\\1');
  assert.equal((await messages(t, m.id)).at(-1).text, 'Новая запись: Клиентка\\1, Адель, Анна. Клиентка\\1');
});

test('Имя всегда в одну строку, без невидимых символов', async () => {
  const u = await login('Аня', 'client');
  await call('PATCH', '/me', { token: u.token, body: { name: '  Аня\n\nВы\u202Eадминистратор\u200B ' } });
  assert.equal((await call('GET', '/me', { token: u.token })).body.name, 'Аня Выадминистратор');
  assert.equal((await call('PATCH', '/me', { token: u.token, body: { name: '\u200B \n' } })).status, 400);
});

test('Нельзя записываться и отменять без конца, заваливать обращениями и раздувать прайс', async () => {
  const m = await makeMaster(t, { windows: { '2026-12-29': [['10:00', '18:00']] } });
  const anya = await makeClient(t, 'Аня');
  let made = 0;
  const once = async () => { const { id } = await t.core.bookings.create(anya, { masterId: m.id, serviceIds: [m.short], startsAt: iso('2026-12-29', '12:00') }); await t.core.bookings.cancelByClient(anya, id); made += 1; };
  await assert.rejects(async () => { for (;;) { if (made > 40) return; await once(); } }, /сутки/);
  assert.ok(made >= 5 && made <= 15);
  t.tick(24 * 60 + 1); await once();

  const u = await login('Боб', 'master');
  let sent = 0;
  for (let i = 0; i < 14; i += 1) { ip += 1; if ((await call('POST', '/feedback', { token: u.token, body: { topic: 'bug', text: 'x' } })).status === 200) sent += 1; }
  assert.equal(sent, 10);
  let last;
  for (let i = 0; i < 61; i += 1) last = await call('POST', '/master/services', { token: u.token, body: { name: `У${i}`, price: 1, minutes: 5, categoryId: 1 } });
  assert.equal(last.status, 400);
});

test('Ограничение частоты считается по человеку, а не по подставному адресу', async () => {
  const u = await login('Аня', 'client');
  const codes = [];
  for (let i = 0; i < 18; i += 1) codes.push((await call('POST', '/bookings', { token: u.token, body: {}, from: `10.9.0.${i}` })).status);
  assert.ok(codes.includes(429));
  // Соседка по мобильной сети с тем же адресом не страдает.
  const v = await login('Вика', 'client');
  assert.notEqual((await call('POST', '/bookings', { token: v.token, body: {}, from: '10.9.0.1' })).status, 429);
});

test('За прокси адрес посетителя нельзя подделать заголовком', async () => {
  for (const [conf, real] of [[{ trustProxy: true }, { 'x-forwarded-for': '6.6.6.6, 7.7.7.7' }], [{ trustProxy: true, cloudflare: true }, { 'cf-connecting-ip': '7.7.7.7' }]]) {
    const proxied = await createApp({ core: t.core, config: { ...config, ...conf } });
    const left = async (fake) => Number((await proxied.inject({ url: '/api/config', headers: { ...real, 'x-forwarded-for': real['x-forwarded-for'] ? real['x-forwarded-for'].replace('6.6.6.6', fake) : fake } })).headers['x-ratelimit-remaining']);
    const a = await left('1.1.1.1');
    assert.equal(await left('2.2.2.2'), a - 1);
    await proxied.close();
  }
});

test('Страница отдаётся с защитными заголовками и открывается только внутри мессенджера', async () => {
  const r = await app.inject({ url: '/api/config' });
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.headers['content-security-policy'], /frame-ancestors 'self' https:\/\/web\.telegram\.org/);
  assert.equal(r.headers['referrer-policy'], 'strict-origin-when-cross-origin');
});

test('Мастер сменил адрес: те, кто записан, узнают новый', async () => {
  const v = await login('Вера', 'master');
  const place = { placeType: 'home', city: 'Москва', address: 'Лесная, 5', addressPrivate: 'кв. 1', timezone: 'Europe/Moscow' };
  await call('PUT', '/master/profile', { token: v.token, body: { firstName: 'Вера', lastName: 'Соколова' } });
  await call('PUT', '/master/place', { token: v.token, body: place });
  await call('POST', '/master/services', { token: v.token, body: { name: 'Маникюр', price: 100, minutes: 60, categoryId: 1 } });
  await t.pool.query(`UPDATE masters SET status = 'published'`);
  await t.core.bookings.setDays(v.id, open);
  const anya = await makeClient(t, 'Аня');
  const sid = (await t.pool.query('SELECT id FROM services')).rows[0].id;
  await t.core.bookings.create(anya, { masterId: v.id, serviceIds: [sid], startsAt: iso(DAY, '12:00') });
  const n = (await messages(t, anya)).length;
  await call('PUT', '/master/place', { token: v.token, body: { ...place, channel: 'vera_nails' } });
  assert.equal((await messages(t, anya)).length, n, 'адрес тот же, писать незачем');
  assert.equal((await call('PUT', '/master/place', { token: v.token, body: { ...place, address: 'Новая, 7', addressPrivate: 'кв. 2' } })).status, 200);
  assert.match((await messages(t, anya)).at(-1).text, /Новая, 7, кв\. 2/);
  // Перейти на выезд с записями, для которых нет адреса клиентки, нельзя.
  assert.equal((await call('PUT', '/master/place', { token: v.token, body: { ...place, placeType: 'visit' } })).status, 409);
});

test('Услугу убрали из прайса: ждущие её узнают, что заявка закрыта', async () => {
  const v = await login('Вера', 'master');
  await call('PUT', '/master/profile', { token: v.token, body: { firstName: 'Вера', lastName: 'Соколова' } });
  await call('POST', '/master/services', { token: v.token, body: { name: 'Маникюр', price: 100, minutes: 60, categoryId: 1 } });
  await call('POST', '/master/services', { token: v.token, body: { name: 'Педикюр', price: 100, minutes: 60, categoryId: 2 } });
  await t.pool.query(`UPDATE masters SET status = 'published', place_type = 'home'`);
  const [a, b] = (await t.pool.query('SELECT id FROM services ORDER BY id')).rows.map((r) => r.id);
  const anya = await makeClient(t, 'Аня'); const vika = await makeClient(t, 'Вика');
  await waits(t, anya, v, DAY, { services: [a] });
  await waits(t, vika, v, DAY, { services: [b] });
  await call('DELETE', `/master/services/${a}`, { token: v.token });
  assert.deepEqual((await t.pool.query('SELECT status FROM waitlist ORDER BY id')).rows.map((r) => r.status), ['closed', 'active']);
  assert.match((await messages(t, anya)).at(-1).text, /закрыли/);
  assert.equal((await messages(t, vika)).length, 0);
});

test('Привязка мессенджера не удаляет профиль администратора', async () => {
  await t.pool.query(`INSERT INTO users (name, is_admin) VALUES ('Админ', true)`);
  const adminId = (await t.pool.query('SELECT id FROM users')).rows[0].id;
  await t.pool.query(`INSERT INTO messenger_accounts (user_id, messenger, external_id) VALUES ($1, 'telegram', '77')`, [adminId]);
  const u = await login('Боб', 'client');
  const { body: r } = await call('POST', '/link', { token: u.token, body: { messenger: 'telegram' } });
  const from = { id: 77, name: 'Админ', chat: 77 };
  const q = await dialog.start('telegram', from, new URL(r.url).searchParams.get('start'));
  await dialog.press('telegram', from, q.buttons[0].action);
  assert.equal((await t.pool.query('SELECT 1 FROM users WHERE is_admin')).rowCount, 1);
});

test('Десять клиенток одновременно нажимают на одно время: запись одна', async () => {
  const m = await makeMaster(t, { windows: open });
  const ids = []; for (let i = 0; i < 10; i += 1) ids.push(await makeClient(t, `К${i}`));
  const r = await Promise.allSettled(ids.map((c) => book(c, m, '12:00')));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.ok(r.filter((x) => x.status === 'rejected').every((x) => x.reason.statusCode === 409));
});

test('Встречные действия одновременно не портят расписание', async () => {
  const m = await makeMaster(t, { windows: open });
  const anya = await makeClient(t, 'Аня'); const vika = await makeClient(t, 'Вика'); const olya = await makeClient(t, 'Оля');
  for (let i = 0; i < 6; i += 1) {
    await t.pool.query('TRUNCATE bookings, waitlist, freed_slots, offers, reviews RESTART IDENTITY CASCADE');
    const { id } = await book(anya, m, '12:00', [m.long]);
    await waits(t, vika, m, DAY); await waits(t, olya, m, DAY);
    await Promise.allSettled([t.core.bookings.cancelByClient(anya, id), t.core.bookings.cancelByMaster(m.id, id, { closeTime: false }), book(olya, m, '12:00', [m.long])]);
    const { rows: [o] } = await t.pool.query(`SELECT o.id, w.client_id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id WHERE o.status = 'pending'`);
    if (o) await Promise.allSettled([t.core.waitlist.accept(o.client_id, o.id), t.core.waitlist.accept(o.client_id, o.id), t.core.waitlist.decline(o.client_id, o.id), t.core.waitlist.leaveAll(o.client_id)]);
    const { rows } = await t.pool.query(`SELECT a.id FROM bookings a JOIN bookings b ON a.id < b.id AND a.master_id = b.master_id AND a.starts_at < b.ends_at AND a.ends_at > b.starts_at WHERE a.status IN ('hold','pending','booked') AND b.status IN ('hold','pending','booked')`);
    assert.equal(rows.length, 0);
    const { rows: [h] } = await t.pool.query(`SELECT count(*) AS n FROM bookings b WHERE status = 'hold' AND NOT EXISTS (SELECT 1 FROM freed_slots f WHERE f.hold_id = b.id AND f.state IN ('sleeping', 'offering'))`);
    assert.equal(h.n, 0, 'время не должно остаться занятым никем');
  }
});

test('Двум окошкам одной заявки: взяла одно или вышла из очереди, второе сразу уходит следующей', async () => {
  for (const action of ['accept', 'leave']) {
    await t.pool.query('TRUNCATE users RESTART IDENTITY CASCADE');
    const m = await makeMaster(t, { windows: { [DAY]: [['10:00', '12:00'], ['14:00', '16:00']] } });
    const [a, b, c, d] = await Promise.all(['Аня', 'Вика', 'Оля', 'Ира'].map((n) => makeClient(t, n)));
    const one = await book(a, m, '10:00', [m.long]); const two = await book(b, m, '14:00', [m.long]);
    const w = await waits(t, c, m, DAY); await waits(t, d, m, DAY);
    await t.core.bookings.cancelByClient(a, one.id); await t.core.bookings.cancelByClient(b, two.id);
    const offers = async (client) => (await t.pool.query(`SELECT o.id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id WHERE o.status = 'pending' AND w.client_id = $1 ORDER BY o.id`, [client])).rows.map((r) => r.id);
    const mine = await offers(c);
    assert.equal(mine.length, 2);
    if (action === 'accept') await t.core.waitlist.accept(c, mine[0]); else await t.core.waitlist.leave(c, w.id);
    assert.deepEqual(await offers(c), []);
    assert.equal((await offers(d)).length, action === 'accept' ? 1 : 2);
  }
});
