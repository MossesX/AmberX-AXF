/**
 * How fast the new console's database is with the walls (a schema and a role per owner) against the first version
 * (three shared tables), on the same Postgres with the same data. Not a test: it prints numbers for the report.
 *
 *   git show <commit before the walls>:framework/core/amberx-db.ts > /tmp/amberx-db-v1.ts
 *   AMBERX_WALLS_PG=<admin address of a throwaway Postgres 16> npx -y tsx apps/devconsole/server/db-walls.bench.ts /tmp/amberx-db-v1.ts
 *
 * Measured, each as the median of several rounds (the two versions take turns, so drift hits both):
 *   read      one row by id (`table.get`), one after another
 *   write     one row saved (`table.put`), one after another
 *   settings  all settings of one owner (`settings.all`)
 *   busy      reads and writes mixed, five at a time over the host's pool of five connections
 *   start     what the host does when it starts: a new database object, `migrate()`, then the shell's desktop, and
 *             the settings and the keys of ten apps and ten plugins
 * first with 22 owners (what a console has), then again with 500 more schemas beside them.
 */
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { bootstrapSql, createAmberxDb, type AmberxDb } from '../../../framework/core/amberx-db';

/* eslint-disable @typescript-eslint/no-explicit-any */
const tag = randomBytes(3).toString('hex');
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
const now = () => Number(process.hrtime.bigint()) / 1e6;

async function main() {
  const adminUrl = String(process.env.AMBERX_WALLS_PG ?? '').trim();
  const oldPath = process.argv[2];
  if (!adminUrl || !oldPath) { console.error('usage: AMBERX_WALLS_PG=<admin address> tsx db-walls.bench.ts <the first version of amberx-db.ts>'); process.exit(2); }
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
  const before = await make(`benchv1_${tag}`);
  const after = await make(`benchv2_${tag}`);
  await after.admin.query(bootstrapSql(after.login));
  const dbs: Record<'before' | 'after', () => AmberxDb> = {
    before: () => old.createAmberxDb({ sql: { query: (t: string, p: unknown[]) => before.pool.query(t, p) } }),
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
    for (let r = 0; r < 5; r++) for (const k of (r % 2 ? ['after', 'before'] : ['before', 'after']) as Array<'before' | 'after'>) got[k].push(await measure(k));
    const line = (m: string, unit: string, digits: number) => {
      const b = median(got.before.map((x) => x[m]!)); const a = median(got.after.map((x) => x[m]!));
      const spread = (xs: number[]) => `${Math.min(...xs).toFixed(digits)}–${Math.max(...xs).toFixed(digits)}`;
      return `| ${m} | ${b.toFixed(digits)} ${unit} (${spread(got.before.map((x) => x[m]!))}) | ${a.toFixed(digits)} ${unit} (${spread(got.after.map((x) => x[m]!))}) | ${a >= b ? '+' : ''}${(((a - b) / b) * 100).toFixed(0)}% |`;
    };
    console.log(`\n${label}\n| what | before: shared tables | after: a schema and role per owner | change |\n|---|---|---|---|`);
    for (const [m, unit, digits] of [['read', 'µs', 0], ['write', 'µs', 0], ['settings', 'µs', 0], ['busy', 'µs', 0], ['start', 'ms', 1]] as Array<[string, string, number]>) console.log(line(m, unit, digits));
  };

  try {
    await rounds('22 owners (a console as it is), 100 rows each');
    const more = Array.from({ length: 500 }, (_, i) => `plugins/extra${i}`);
    const t = now();
    for (const k of ['before', 'after'] as const) await fill(dbs[k](), more, 3);
    for (const d of [before, after]) await d.admin.query('ANALYZE');
    const made = (await after.admin.query("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname LIKE 'ax\\_%'")).rows[0].n;
    console.log(`\n(${made} schemas now; the 500 more were filled in ${((now() - t) / 1000).toFixed(1)} s for both versions together)`);
    await rounds(`${made} schemas`);
    const t2 = now();
    const db = dbs.after();
    for (let i = 0; i < 20; i++) await db.install(`plugins/timed${i}`);
    const inst = (now() - t2) / 20;
    const t3 = now();
    for (let i = 0; i < 20; i++) await db.uninstall(`plugins/timed${i}`);
    console.log(`\nmaking a schema with its role: ${inst.toFixed(1)} ms each; removing one (with its backup): ${((now() - t3) / 20).toFixed(1)} ms each (at ${made} schemas)`);
  } finally {
    for (const p of pools.reverse()) await p.end().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
