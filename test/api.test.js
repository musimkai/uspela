import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { createApp } from '../server/app.js';
import { verifyInitData } from '../server/auth.js';
import { createDialog } from '../server/bots/dialog.js';
import { iso, makeMaster, messages, reset, setup } from './helpers.js';

const config = {
  city: 'Москва', timezone: 'Europe/Moscow', devLogin: true, admins: ['dev:админ'], trustProxy: false,
  telegram: { token: 'T0KEN', username: 'uspela_bot' }, max: { token: '', username: '' }, s3: {}, photosInDb: process.env.PHOTOS_IN_DB === '1', uploadsDir: mkdtempSync(join(tmpdir(), 'uspela-')),
};
let t; let app; let dialog; let ip = 1;
before(async () => {
  t = await setup();
  app = await createApp({ core: t.core, config });
  dialog = createDialog({ core: t.core, auth: app.auth });
});
beforeEach(() => { ip += 1; return reset(t); });
after(async () => { await app.close(); await t.pool.end(); });

const call = async (method, url, { token, body, headers, payload } = {}) => {
  const r = await app.inject({
    method, url: `/api${url}`, payload: payload ?? body, remoteAddress: `10.0.0.${ip}`,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
  });
  return { status: r.statusCode, body: r.json() };
};
async function login(name, role) {
  const { body: { token } } = await call('POST', '/auth/dev', { body: { name } });
  if (role) assert.equal((await call('PATCH', '/me', { token, body: { role, consent: true } })).status, 200);
  return token;
}
const sign = (fields, token) => {
  const check = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
};

test('Подпись мессенджера: верная проходит, поддельная и старая нет', () => {
  const now = new Date('2026-12-24T09:00:00Z');
  const fields = { auth_date: String(now / 1000 - 60), user: JSON.stringify({ id: 7, first_name: 'Аня' }), start_param: 'x' };
  assert.deepEqual(verifyInitData(sign(fields, 'A'), 'A', now), { id: '7', name: 'Аня', username: undefined, canWrite: false });
  assert.equal(verifyInitData(sign(fields, 'B'), 'A', now), null);
  assert.equal(verifyInitData(sign(fields, 'A').replace('x', 'y'), 'A', now), null);
  assert.equal(verifyInitData(sign({ ...fields, auth_date: '1700000000' }, 'A'), 'A', now), null);
  assert.equal(verifyInitData('', '', now), null);
});

test('Роль сохраняется, без согласия её не выбрать', async () => {
  const token = await login('Аня');
  assert.equal((await call('PATCH', '/me', { token, body: { role: 'client' } })).status, 400);
  await call('PATCH', '/me', { token, body: { role: 'client', consent: true } });
  assert.equal((await call('GET', '/me', { token })).body.role, 'client');
});

test('Вход на сайт через бота: код подтверждается, сессия выдаётся один раз', async () => {
  const { body: r } = await call('POST', '/auth/request', { body: { messenger: 'telegram' } });
  const payload = new URL(r.url).searchParams.get('start');
  const from = { id: 55, name: 'Аня', chat: 55 };
  assert.equal((await call('POST', '/auth/poll', { body: { poll: r.poll } })).body.state, 'waiting');
  const q = await dialog.start('telegram', from, payload);
  assert.match(q.text, new RegExp(r.code));
  await dialog.press('telegram', from, q.buttons[0].action);
  const { body: done } = await call('POST', '/auth/poll', { body: { poll: r.poll } });
  assert.equal((await call('GET', '/me', { token: done.token })).body.name, 'Аня');
  assert.equal((await call('POST', '/auth/poll', { body: { poll: r.poll } })).body.token, undefined);
});

test('Мастер проходит анкету, публикуется сразу, клиентка записывается и видит скрытый адрес только после записи', async () => {
  const master = await login('Вера', 'master');
  const admin = await login('Админ', 'client');
  const put = (url, body, method = 'PUT') => call(method, `/master${url}`, { token: master, body });
  await put('/profile', { firstName: 'Вера', lastName: 'Соколова', about: '' });
  await put('/place', { placeType: 'home', city: 'Москва', address: 'Лесная, 5', addressPrivate: 'кв. 17', channel: 'https://t.me/vera_nails' });
  await put('/services', { categoryId: 1, name: 'Маникюр', price: 2000, minutes: 60 }, 'POST');
  assert.equal((await put('/publish', {}, 'POST')).status, 400, 'без фото и окошек опубликовать нельзя');

  const png = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#a33' } }).png().toBuffer();
  const upload = (data) => call('POST', '/master/photos', {
    token: master, headers: { 'content-type': 'multipart/form-data; boundary=X' },
    payload: Buffer.concat([Buffer.from('--X\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n'), data, Buffer.from('\r\n--X--\r\n')]),
  });
  assert.equal((await upload(Buffer.from('не картинка'))).status, 400);
  const { body: cab } = await upload(png);
  assert.equal(cab.photos.length, 1);
  assert.equal((await app.inject(cab.photos[0].small)).statusCode, 200);
  await put('/windows', { days: { '2026-12-25': [['10:00', '14:00']] } });
  const id = cab.id;
  assert.equal((await call('GET', `/masters/${id}`)).status, 404, 'черновик не виден');
  assert.equal((await put('/publish', {}, 'POST')).body.status, 'published');

  await put('/pause', {}, 'POST');
  assert.equal((await call('GET', '/masters')).body.length, 0, 'на паузе в каталоге нет');
  assert.equal((await put('/publish', {}, 'POST')).body.status, 'published');

  const hide = (token) => call('POST', `/admin/masters/${id}`, { token, body: { status: 'hidden', reason: 'Чужие фото' } });
  assert.equal((await hide(master)).status, 404);
  assert.equal((await hide(admin)).status, 200);
  assert.equal((await put('/publish', {}, 'POST')).status, 403, 'скрытую страницу мастер сама не вернёт');
  await call('POST', `/admin/masters/${id}`, { token: admin, body: { status: 'published' } });

  const pub = (await call('GET', `/masters/${id}`)).body;
  assert.equal(pub.address, 'Лесная, 5');
  assert.equal(pub.channel, 'vera_nails');
  assert.ok(!JSON.stringify([pub, (await call('GET', '/masters?q=вера маник')).body, (await call('GET', '/open-windows')).body]).includes('кв. 17'));
  assert.equal((await call('GET', '/masters?q=вера маник')).body.length, 1);
  assert.equal((await call('GET', '/masters?q=стрижка')).body.length, 0);
  const [open] = (await call('GET', '/open-windows?category=1')).body;
  assert.deepEqual([open.id, open.crafts, open.starts], [id, ['Маникюр'], undefined], 'в списке только мастер, время отдельно');
  assert.equal((await call('GET', `/masters/${id}/windows?service=${open.services[0].id}`)).body.days[0].starts.length, 7);
  assert.equal((await call('GET', '/open-windows?category=5')).body.length, 0);
  assert.equal((await call('GET', '/reviews')).body.length, 0, 'без отзывов мастера в списке нет');

  const svc = pub.services[0].id;
  assert.equal((await call('GET', `/masters/${id}/days?services=${svc}`)).body['2026-12-25'].state, 'free');
  const { starts } = (await call('GET', `/masters/${id}/slots?services=${svc}&date=2026-12-25`)).body;
  const token = await login('Аня', 'client');
  const made = await call('POST', '/bookings', { token, body: { masterId: id, serviceIds: [svc], startsAt: starts[0] } });
  assert.equal(made.body.status, 'booked');
  const mine = (await call('GET', '/bookings', { token })).body[0];
  assert.equal(mine.address_private, 'кв. 17');
  await call('POST', `/bookings/${made.body.id}/cancel`, { token });
  assert.equal((await call('GET', '/bookings', { token })).body[0].address_private, '');
});

test('Чужой человек не может оставить отзыв или отменить запись', async () => {
  const m = await makeMaster(t, { windows: { '2026-12-25': [['10:00', '14:00']] } });
  const [anya, eve] = [await login('Аня', 'client'), await login('Ева', 'client')];
  const { body: b } = await call('POST', '/bookings', { token: anya, body: { masterId: m.id, serviceIds: [m.short], startsAt: iso('2026-12-25', '10:00') } });
  assert.equal((await call('POST', `/bookings/${b.id}/cancel`, { token: eve })).status, 404);
  const review = (token) => call('POST', '/reviews', { token, body: { bookingId: b.id, rating: 5, text: 'Хорошо' } });
  assert.equal((await review(anya)).status, 403, 'до визита нельзя');
  t.set('2026-12-25T12:00');
  await t.core.sweep.run();
  assert.equal((await review(eve)).status, 403);
  assert.equal((await review(anya)).status, 200);
  assert.equal((await review(anya)).status, 409, 'один отзыв на визит');
  assert.equal((await call('GET', `/masters/${m.id}`)).body.rating, 5);
  const list = (await call('GET', '/reviews')).body.filter((x) => x.id === m.id);
  assert.deepEqual([list.length, list[0].rating, list[0].reviewsCount], [1, 5, 1]);
  assert.deepEqual((await call('GET', `/masters/${m.id}/reviews`)).body.map((x) => [x.author, x.text]), [['Аня', 'Хорошо']]);
});

test('Без входа личные разделы закрыты, клиентка не попадает в кабинет мастера', async () => {
  for (const u of ['/me', '/bookings', '/messages', '/master', '/admin']) assert.equal((await call('GET', u)).status, 401, u);
  assert.equal((await call('GET', '/master', { token: await login('Аня', 'client') })).status, 403);
});

test('Кнопки сообщений работают из бота и только для хозяйки', async () => {
  const m = await makeMaster(t, { windows: { '2026-12-25': [['10:00', '14:00']] } });
  const from = { id: 9, name: 'Аня', chat: 9 };
  await dialog.start('telegram', from);
  const { rows: [{ user_id: uid }] } = await t.pool.query(`SELECT user_id FROM messenger_accounts WHERE external_id = '9'`);
  const { id } = await t.core.bookings.create(uid, { masterId: m.id, serviceIds: [m.short], startsAt: iso('2026-12-25', '10:00') });
  assert.match((await dialog.press('telegram', { id: 10, name: 'Ева', chat: 10 }, `booking.cancel:${id}`)).text, /не найдена/);
  assert.match((await dialog.press('telegram', from, `booking.confirm:${id}`)).text, /ждём/);
  assert.match((await dialog.press('telegram', from, `booking.cancel:${id}`)).text, /отменена/);
  assert.equal((await messages(t, m.id)).at(-1).kind, 'master_cancelled');
});
