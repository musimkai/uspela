// Случайные действия клиенток и мастеров. После каждого проверяем правила, которые не должны нарушаться никогда.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createAccount } from '../server/account.js';
import { createCabinet } from '../server/cabinet.js';
import { UserError } from '../server/errors.js';
import { addDays, dateOf } from '../server/time.js';
import { makeClient, makeMaster, reset, setup } from './helpers.js';

const SEEDS = (process.env.CHAOS_SEEDS || '1,2,3').split(',').map(Number);
const STEPS = Number(process.env.CHAOS_STEPS || 250);
const TZ = 'Europe/Moscow';
let t;
before(async () => { t = await setup(); });
after(() => t.pool.end());

const RULES = {
  'две записи на одно время': `SELECT a.id FROM bookings a JOIN bookings b ON a.id < b.id AND a.master_id = b.master_id AND tstzrange(a.starts_at, a.ends_at) && tstzrange(b.starts_at, b.ends_at) WHERE a.status IN ('hold','pending','booked') AND b.status IN ('hold','pending','booked')`,
  'клиентка в двух местах сразу': `SELECT a.id FROM bookings a JOIN bookings b ON a.id < b.id AND a.client_id = b.client_id AND tstzrange(a.starts_at, a.ends_at) && tstzrange(b.starts_at, b.ends_at) WHERE a.status IN ('pending','booked') AND b.status IN ('pending','booked') AND b.replaces_id IS DISTINCT FROM a.id`,
  'время держится ни для кого': `SELECT b.id FROM bookings b WHERE status = 'hold' AND NOT EXISTS (SELECT 1 FROM freed_slots f WHERE f.hold_id = b.id AND f.state IN ('sleeping','offering'))`,
  'предложение без удержания': `SELECT o.id FROM offers o JOIN freed_slots f ON f.id = o.freed_slot_id LEFT JOIN bookings b ON b.id = f.hold_id WHERE o.status = 'pending' AND (f.state <> 'offering' OR b.status IS DISTINCT FROM 'hold' OR b.starts_at > o.starts_at OR b.ends_at < o.ends_at)`,
  'окошко застряло без предложения': `SELECT f.id FROM freed_slots f WHERE f.state = 'offering' AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.freed_slot_id = f.id AND o.status = 'pending')`,
  'предложение по закрытой заявке': `SELECT o.id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id WHERE o.status = 'pending' AND w.status = 'closed'`,
  'предложение от закрытого мастера': `SELECT o.id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id JOIN masters m ON m.user_id = w.master_id WHERE o.status = 'pending' AND m.status <> 'published'`,
  'предложение той, кому закрыта запись': `SELECT o.id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id JOIN blocks x ON x.master_id = w.master_id AND x.client_id = w.client_id WHERE o.status = 'pending'`,
  'пустая заявка не закрыта': `SELECT w.id FROM waitlist w WHERE status <> 'closed' AND NOT EXISTS (SELECT 1 FROM waitlist_days d WHERE d.waitlist_id = w.id)`,
  'день ждут дважды': `SELECT w.client_id FROM waitlist w JOIN waitlist_days d ON d.waitlist_id = w.id WHERE w.status <> 'closed' GROUP BY w.client_id, w.master_id, d.date HAVING count(*) > 1`,
  'запись без услуг': `SELECT b.id FROM bookings b WHERE status IN ('pending','booked') AND NOT EXISTS (SELECT 1 FROM booking_services s WHERE s.booking_id = b.id)`,
  'слишком много записей': `SELECT client_id FROM bookings WHERE status IN ('pending','booked') AND client_id IS NOT NULL AND starts_at > $1 AND replaces_id IS NULL GROUP BY client_id, master_id HAVING count(*) > 2`,
  'удалённая клиентка записана': `SELECT b.id FROM bookings b JOIN users u ON u.id = b.client_id WHERE u.deleted_at IS NOT NULL AND b.status IN ('pending','booked') AND b.starts_at > $1`,
};

for (const seed of SEEDS) {
  test(`Случайная жизнь сервиса, вариант ${seed}`, async () => {
    await reset(t);
    let x = seed * 7919;
    const rnd = (n) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
    const pick = (list) => list[rnd(list.length)];
    const { bookings: B, waitlist: W, sweep } = t.core;
    const storage = { url: (k) => k, remove: async () => {} };
    const cabinet = createCabinet({ pool: t.pool, clock: t.clock, notify: t.core.notify, waitlist: W, storage, catalog: { photo: (p) => p }, config: { city: 'Москва', timezone: TZ, telegram: {}, max: {}, publicUrl: '' } });
    const account = createAccount({ pool: t.pool, clock: t.clock, bookings: B, waitlist: W, storage });
    const today = () => dateOf(t.now, TZ);
    const days = () => Object.fromEntries([0, 1, 2, 3].map((n) => [addDays(today(), n), [['10:00', '14:00'], ['15:00', '19:00']]]));
    const masters = [await makeMaster(t, { windows: days() }), await makeMaster(t, { windows: days(), name: 'Алина', place: 'visit' })];
    const clients = []; for (let i = 0; i < 6; i += 1) clients.push(await makeClient(t, `К${i}`));
    const id = async (sql, args = []) => pick((await t.pool.query(sql, args)).rows)?.id;
    const start = () => new Date(Math.ceil(+t.now / 18e5) * 18e5 + rnd(140) * 18e5).toISOString();
    const visit = { clientAddress: 'Мира, 1' };
    const quiet = { log: console.error }; const surprises = [];
    console.error = (e) => surprises.push(e);
    const ACTIONS = {
      book: async () => { const m = pick(masters); for (let i = 0; i < 6; i += 1) { try { return await B.create(pick(clients), { masterId: m.id, serviceIds: [pick([m.long, m.short])], startsAt: start(), ...visit }); } catch (e) { if (!(e instanceof UserError)) throw e; } } return null; },
      move: async () => { const b = await id(`SELECT id FROM bookings WHERE status = 'booked' AND client_id IS NOT NULL`); if (b) { const { rows: [r] } = await t.pool.query('SELECT client_id FROM bookings WHERE id = $1', [b]); await B.create(r.client_id, { replacesId: b, startsAt: start() }); } },
      cancel: async () => { const { rows } = await t.pool.query(`SELECT id, client_id FROM bookings WHERE status IN ('booked','pending') AND client_id IS NOT NULL`); const b = pick(rows); if (b) await B.cancelByClient(b.client_id, b.id); },
      drop: async () => { const { rows } = await t.pool.query(`SELECT id, master_id FROM bookings WHERE status IN ('booked','pending')`); const b = pick(rows); if (b) await B.cancelByMaster(b.master_id, b.id, { closeTime: rnd(2) === 1, pendingOnly: rnd(4) === 1 }); },
      approve: async () => { const { rows } = await t.pool.query(`SELECT id, master_id FROM bookings WHERE status = 'pending'`); const b = pick(rows); if (b) await B.approve(b.master_id, b.id); },
      manual: async () => { const m = pick(masters); await B.createManual(m.id, { name: 'Гостья', serviceIds: [m.short], startsAt: start() }); },
      noShow: async () => { const { rows } = await t.pool.query(`SELECT id, master_id FROM bookings WHERE status IN ('booked','done')`); const b = pick(rows); if (b) await B.markNoShow(b.master_id, b.id); },
      wait: async () => { const m = pick(masters); await W.join(pick(clients), { masterId: m.id, serviceIds: [pick([m.long, m.short])], dates: [addDays(today(), rnd(3)), addDays(today(), 3)], ...visit }); },
      answer: async () => { const { rows } = await t.pool.query(`SELECT o.id, w.client_id FROM offers o JOIN waitlist w ON w.id = o.waitlist_id WHERE o.status IN ('pending','expired')`); const o = pick(rows); if (o) await (rnd(3) ? W.accept(o.client_id, o.id) : W.decline(o.client_id, o.id)); },
      leave: async () => { const { rows } = await t.pool.query(`SELECT id, client_id FROM waitlist WHERE status <> 'closed'`); const w = pick(rows); if (w) await W.leave(w.client_id, w.id, rnd(2) ? addDays(today(), 3) : null); },
      hours: async () => { const m = pick(masters); const d = { [addDays(today(), rnd(4))]: pick([[], [['10:07', '17:43']], [['12:00', '24:00']]]) }; const r = await B.setDays(m.id, d); if (!r.ok) await B.setDays(m.id, d, Object.fromEntries(r.conflicts.map((c) => [c.id, pick(['keep', 'cancel'])]))); },
      rules: async () => { await B.setRules(pick(masters).id, { leadMinutes: pick([0, 120, 1440]), breakMinutes: pick([0, 15, 60]) }); },
      block: async () => { await B.setBlocked(pick(masters).id, pick(clients), rnd(3) === 0); },
      pause: async () => { const m = pick(masters); await cabinet.pause(m.id); await t.pool.query(`UPDATE masters SET status = 'published' WHERE user_id = $1 AND $2`, [m.id, rnd(3) > 0]); },
      back: async () => { await t.pool.query(`UPDATE masters SET status = 'published'`); for (const m of masters) await B.setDays(m.id, { [addDays(today(), 3)]: [['10:00', '19:00']] }); },
      forget: async () => { if (rnd(8)) return; const i = rnd(clients.length); await account.remove(clients[i]); clients[i] = await makeClient(t, `Н${x}`); },
      time: async () => { t.tick(pick([3, 10, 16, 60, 240])); await sweep.run(); },
    };
    const weights = Object.keys(ACTIONS).flatMap((k) => Array({ book: 5, cancel: 4, wait: 4, answer: 4, time: 4, move: 2 }[k] || 1).fill(k));
    const done = {}; const trail = [];
    try {
      for (let i = 0; i < STEPS; i += 1) {
        // Иногда два действия идут одновременно.
        const names = rnd(4) ? [pick(weights)] : [pick(weights), pick(weights)];
        trail.push(names.join('+'));
        for (const r of await Promise.allSettled(names.map((n) => ACTIONS[n]().then(() => { done[n] = (done[n] || 0) + 1; })))) {
          if (r.status === 'rejected' && !(r.reason instanceof UserError)) throw new Error(`${trail.slice(-6)}: ${r.reason.stack}`);
        }
        for (const [name, sql] of Object.entries(RULES)) {
          const { rowCount } = await t.pool.query(sql, sql.includes('$1') ? [t.now] : []);
          assert.equal(rowCount, 0, `${name}. Шаг ${i}, последние действия: ${trail.slice(-6)}`);
        }
      }
    } finally { console.error = quiet.log; }
    assert.deepEqual(surprises.map(String), []);
    assert.ok(done.book > 5 && done.answer > 2, JSON.stringify(done));
  });
}
