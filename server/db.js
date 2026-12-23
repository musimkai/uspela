import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

pg.types.setTypeParser(20, Number); // bigint
pg.types.setTypeParser(1016, (v) => v.slice(1, -1).split(',').filter(Boolean).map(Number)); // bigint[]
pg.types.setTypeParser(1082, (v) => v); // date остаётся строкой ГГГГ-ММ-ДД

export const createPool = (connectionString) => new pg.Pool({ connectionString, max: 15 });

export async function tx(pool, fn) {
  const c = await pool.connect();
  let broken;
  try {
    await c.query('BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK').catch((err) => { broken = err; });
    throw e;
  } finally {
    c.release(broken);
  }
}

export async function migrate(pool) {
  const dir = new URL('./migrations/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  await tx(pool, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(727274)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())');
    const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      await c.query(await readFile(new URL(f, dir), 'utf8'));
      await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
    }
  });
}
