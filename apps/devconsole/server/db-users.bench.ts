/**
 * How fast the new console's database is with every user walled off (a user id on every row, row level security
 * forced on, the user id first in every key) against the version before (a schema and a role per owner, no users),
 * on the same Postgres with the same data. Not a test: it prints numbers for the report.
 *
 *   git show 4c2dfb4bb:framework/core/amberx-db.ts > /tmp/amberx-db-v3.ts      (the layer before the users' wall)
 *   AMBERX_WALLS_PG=<admin address of a throwaway Postgres 16> npx -y tsx apps/devconsole/server/db-users.bench.ts /tmp/amberx-db-v3.ts
 *
 * Measured, each as the median of several rounds (the two versions take turns, so drift hits both):
 *   read      one row by id (`table.get`), one after another
 *   write     one row saved (`table.put`), one after another
 *   settings  all settings of one owner (`settings.all`)
 *   list      the ids of a table of 100 rows (`table.ids`)
 *   busy      reads and writes mixed, five at a time over the host's pool of five connections
 *   raw       one raw statement on an owner's own table (`db.run`: a transaction on one connection)
 *   start     what the host does when it starts: a new database object, `migrate()` (which now also asks Postgres
 *             whether any table lost the wall), the shell's desktop, the settings and the keys of twenty owners
 * first with 22 owners and only the console's rows (a console as it is today), then with 200 more users beside it
 * in every one of those schemas, each with the same 100 rows under the same ids (the before side has no users and
 * stays as it was: it is the line the after side must hold).
 */
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { bootstrapSql, createAmberxDb, type AmberxDb } from '../../../framework/core/amberx-db';

/* eslint-disable @typescript-eslint/no-explicit-any */
const tag = randomBytes(3).toString('hex');
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
const now = () => Number(process.hrtime.bigint()) / 1e6;
const ROUNDS = Number(process.env.BENCH_ROUNDS) || 5;

async function main() {
  const adminUrl = String(process.env.AMBERX_WALLS_PG ?? '').trim();
  const oldPath = process.argv[2];
  if (!adminUrl || !oldPath) { console.error('usage: AMBERX_WALLS_PG=<admin address> tsx db-users.bench.ts <amberx-db.ts as it was before the wall between users>'); process.exit(2); }
  const old: any = await import(pathToFileURL(oldPath).href);
  const pg: any = await import('pg');
  const { Pool } = pg.default ?? pg;
  const at = (db: string, user?: string, password?: string) => { const u = new URL(adminUrl); u.pathname = `/${db}`; if (user) { u.username = user; u.password = password ?? ''; } return u.toString(); };
  const root = new Pool({ connectionString: adminUrl, max: 1 });
  const pools: any[] = [root];

  const make = async (name: string) => {
    const login = `${name}_login`; const password = randomBytes(12).toString('hex');
    await root.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}'`);
    await root.query(`CREATE DATABASE ${name} OWNER ${login}`);
    // the host's pool: five connections
    const pool = new Pool({ connectionString: at(name, login, password), max: 5 });
    const admin = new Pool({ connectionString: at(name), max: 1 });
    pools.push(pool, admin);
    return { name, login, pool, admin };
  };
  const before = await make(`benchv3_${tag}`);
  const after = await make(`benchv4_${tag}`);
  await before.admin.query(old.bootstrapSql(before.login));
  await after.admin.query(bootstrapSql(after.login));
  const dbs: Record<'before' | 'after', () => AmberxDb> = {
    before: () => old.createAmberxDb({ sql: { query: (t: string, p: unknown[]) => before.pool.query(t, p), connect: () => before.pool.connect() } }),
    after: () => createAmberxDb({ sql: { query: (t, p) => after.pool.query(t, p as unknown[]), connect: () => after.pool.connect() } }),
  };
  for (const k of ['before', 'after'] as const) await dbs[k]().migrate();

  const apps = Array.from({ length: 10 }, (_, i) => `apps/app${i}`);
  const plugins = Array.from({ length: 10 }, (_, i) => `plugins/plugin${i}`);
  const console22 = ['plugins/amberx-shell', 'plugins/sandbox', ...apps, ...plugins];
  const fill = async (db: AmberxDb, owners: string[], rows: number) => {
    for (const o of owners) {
      await db.settings(o).replace({ theme: 'dark', override: true, density: 'compact', size: 14, list: [1, 2, 3] });
      await db.store(o).set('desktop.json', { order: owners.slice(0, 5), hidden: [] });
      for (let i = 0; i < rows; i++) await db.table(o, 'items').put(`r${i}`, { text: `row ${i} of ${o}`, n: i, tags: ['a', 'b'], nested: { at: i } });
    }
  };
  for (const k of ['before', 'after'] as const) await fill(dbs[k](), console22, 100);
  for (const d of [before, after]) await d.admin.query('ANALYZE');

  const measure = async (k: 'before' | 'after') => {
    const db = dbs[k]();
    await db.table(apps[0]!, 'items').get('r0');
    const out: Record<string, number> = {};
    const N = 1500;
    let t = now();
    for (let i = 0; i < N; i++) await db.table(console22[i % 22]!, 'items').get(`r${i % 100}`);
    out.read = ((now() - t) / N) * 1000;
    t = now();
    for (let i = 0; i < N; i++) await db.table(console22[i % 22]!, 'items').put(`r${i % 100}`, { text: `row ${i}`, n: i, tags: ['a', 'b'], nested: { at: i } });
    out.write = ((now() - t) / N) * 1000;
    t = now();
    for (let i = 0; i < N; i++) await db.settings(console22[i % 22]!).all();
    out.settings = ((now() - t) / N) * 1000;
    t = now();
    for (let i = 0; i < N; i++) await db.table(console22[i % 22]!, 'items').ids();
    out.list = ((now() - t) / N) * 1000;
    t = now();
    for (let i = 0; i < N / 3; i++) await db.run(console22[i % 22]!, 'SELECT id, data FROM amberx_rows WHERE tbl = $1 AND id = $2', ['items', `r${i % 100}`]);
    out.raw = ((now() - t) / (N / 3)) * 1000;
    t = now();
    let next = 0;
    await Promise.all(Array.from({ length: 5 }, async () => {
      for (;;) {
        const i = next++;
        if (i >= N * 2) return;
        const o = console22[i % 22]!;
        if (i % 4 === 0) await db.table(o, 'items').put(`r${i % 100}`, { text: `row ${i}`, n: i }); else await db.table(o, 'items').get(`r${i % 100}`);
      }
    }));
    out.busy = ((now() - t) / (N * 2)) * 1000;
    const starts: number[] = [];
    for (let r = 0; r < 15; r++) {
      t = now();
      const fresh = dbs[k]();
      await fresh.migrate();
      await fresh.store('plugins/amberx-shell').value('desktop.json');
      for (const o of [...apps, ...plugins]) { await fresh.settings(o).all(); await fresh.keys(o); }
      starts.push(now() - t);
    }
    out.start = median(starts);
    return out;
  };

  const rounds = async (label: string) => {
    const got: Record<'before' | 'after', Array<Record<string, number>>> = { before: [], after: [] };
    for (let r = 0; r < ROUNDS; r++) for (const k of (r % 2 ? ['after', 'before'] : ['before', 'after']) as Array<'before' | 'after'>) got[k].push(await measure(k));
    const line = (m: string, unit: string, digits: number) => {
      const b = median(got.before.map((x) => x[m]!)); const a = median(got.after.map((x) => x[m]!));
      const spread = (xs: number[]) => `${Math.min(...xs).toFixed(digits)}–${Math.max(...xs).toFixed(digits)}`;
      // the quietest round of each is the one other work on the machine disturbed least
      const bb = Math.min(...got.before.map((x) => x[m]!)); const ab = Math.min(...got.after.map((x) => x[m]!));
      const pct = (x: number, y: number) => `${y >= x ? '+' : ''}${(((y - x) / x) * 100).toFixed(0)}%`;
      return `| ${m} | ${b.toFixed(digits)} ${unit} (${spread(got.before.map((x) => x[m]!))}) | ${a.toFixed(digits)} ${unit} (${spread(got.after.map((x) => x[m]!))}) | ${pct(b, a)} | ${pct(bb, ab)} |`;
    };
    console.log(`\n${label}\n| what | before: a schema and role per owner | after: and every user walled off | change (medians) | change (quietest rounds) |\n|---|---|---|---|---|`);
    for (const [m, unit, digits] of [['read', 'µs', 0], ['write', 'µs', 0], ['settings', 'µs', 0], ['list', 'µs', 0], ['busy', 'µs', 0], ['raw', 'µs', 0], ['start', 'ms', 1]] as Array<[string, string, number]>) console.log(line(m, unit, digits));
  };

  try {
    await rounds('22 owners, 100 rows each, only the console\'s rows (a console as it is today)');
    // 200 more users in every schema, each with the same 100 rows under the same ids and the same settings
    const t = now();
    const schemas = (await after.admin.query("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'ax\\_%' ORDER BY 1")).rows.map((r: any) => r.nspname as string);
    for (const s of schemas) {
      await after.admin.query(`INSERT INTO "${s}".amberx_rows (owner, tbl, id, data, user_id) SELECT r.owner, r.tbl, r.id, r.data, 'user-' || u FROM "${s}".amberx_rows r, generate_series(1, 200) u WHERE r.user_id = 'console'`);
      await after.admin.query(`INSERT INTO "${s}".amberx_settings (owner, key, value, user_id) SELECT r.owner, r.key, r.value, 'user-' || u FROM "${s}".amberx_settings r, generate_series(1, 200) u WHERE r.user_id = 'console'`);
      await after.admin.query(`INSERT INTO "${s}".amberx_docs (owner, name, data, user_id) SELECT r.owner, r.name, r.data, 'user-' || u FROM "${s}".amberx_docs r, generate_series(1, 200) u WHERE r.user_id = 'console'`);
    }
    for (const d of [before, after]) await d.admin.query('ANALYZE');
    const total = (await after.admin.query(`SELECT sum(n)::int AS n FROM (${schemas.map((s: string) => `SELECT count(*) AS n FROM "${s}".amberx_rows`).join(' UNION ALL ')}) x`)).rows[0].n;
    console.log(`\n(201 users in each of the ${schemas.length} schemas now: ${total} rows on the after side, filled in ${((now() - t) / 1000).toFixed(1)} s; the before side is unchanged)`);
    await rounds(`the same, with 200 more users beside the console in every schema (${total} rows)`);
    // one of those users, measured the same way against the same before side
    const one = createAmberxDb({ sql: { query: (t2, p) => after.pool.query(t2, p as unknown[]), connect: () => after.pool.connect() } }).for('user-77');
    dbs.after = () => one;
    await rounds('the same, asked as one of the 200 users instead of the console');
    const fresh = createAmberxDb({ sql: { query: (t2, p) => after.pool.query(t2, p as unknown[]), connect: () => after.pool.connect() } });
    const t2 = now();
    for (let i = 0; i < 20; i++) await fresh.install(`plugins/timed${i}`);
    const inst = (now() - t2) / 20;
    for (let i = 0; i < 20; i++) for (const u of ['user-1', 'user-2']) await fresh.for(u).table(`plugins/timed${i}`, 'items').put('r', { u });
    const t3 = now();
    for (let i = 0; i < 20; i++) await fresh.for('user-1').uninstall(`plugins/timed${i}`);
    const forOne = (now() - t3) / 20;
    for (let i = 0; i < 20; i++) await fresh.for('user-2').uninstall(`plugins/timed${i}`);
    const t4 = now();
    for (let i = 0; i < 20; i++) await fresh.uninstall(`plugins/timed${i}`);
    console.log(`\nmaking a schema with its role and its walls: ${inst.toFixed(1)} ms each; uninstalling for one user (with the backup): ${forOne.toFixed(1)} ms each; removing the schema: ${((now() - t4) / 20).toFixed(1)} ms each`);
  } finally {
    for (const p of pools.reverse()) await p.end().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
