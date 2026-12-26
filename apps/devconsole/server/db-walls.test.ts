/**
 * The walls of the new console's database, against a real Postgres: every app, every plugin and the shell in a schema
 * of its own with a role of its own, and Postgres itself refusing whatever crosses (framework/core/amberx-db.ts).
 *
 *   npx -y tsx apps/devconsole/server/db-walls.test.ts
 *
 * Fails when:
 *   - app A, asked for app B's data with raw SQL, is not refused by Postgres (42501); the same plugin to plugin,
 *     plugin to its app and app to its plugin, and for the installer's tables, the backups and public
 *   - a statement sent without a role reaches a schema, or the login can make a schema, a table or take a role it
 *     was not given
 *   - an owner's role is still on a pooled connection after its call, also after an error, or can be swapped for
 *     another owner's from inside a statement
 *   - a setting the owner did not offer can be read or changed, an offered one takes a value the owner's check
 *     refuses, or a change is not logged with who made it
 *   - install, uninstall (a plugin alone; an app with its plugins), the backup and the restore do not do what they say
 *   - the move of the three shared tables loses, adds or changes a row, or a move that fails changes anything
 *   - a second database in the same Postgres (the sandbox's) does not work the same way, or reaches the first
 *   - a file's record (amberx-files@1) is not a row in its owner's own schema, can be read across with raw SQL, is
 *     not in the backup an uninstall makes, or does not come back with its bytes on a restore; or a schema made
 *     before files existed does not get its file tables
 *   - anything is changed in another database of the same Postgres (the old console's)
 *
 * Where Postgres comes from (names only; no value is printed):
 *   AMBERX_WALLS_PG   an admin address of a Postgres 16+ to make throwaway databases in
 *   nothing set       a throwaway `postgres:16-alpine` container is started with docker and removed afterwards
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAmberxFiles } from '../../../framework/core/amberx-files';
import { areaOf, createFilesService } from '../../../framework/core/amberx-files-service';
import { nodeVolume } from '../../../services/amberx-files/volume';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { APP_FRAME, createAppRegistry } from '../../../framework/core/amberx-apps';
import { createPluginLoader } from '../../../framework/core/amberx-plugin-loader';
import { createAmberxShell } from '../../../framework/core/amberx-shell';
import { TEST_PLUGIN_ID, TEST_PLUGIN_OWNER, TEST_PLUGIN_TABLE, testPluginSource } from '../../../framework/core/amberx-test-plugin';
import {
  AMBERX_SQL, AmberxDbError, DB_ADMIN, DB_OWNER_MAX, DB_SCHEMA_VERSION, DB_TABLES, bootstrapSql, createAmberxDb, migrationSql, ownerSchema, wallOpen,
  type AmberxDb, type AmberxSql, type DbMigration,
} from '../../../framework/core/amberx-db';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (process.env.WALLS_TRACE) console.error(`. ${name.slice(0, 90)}`);
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
/** the same data, whatever order the keys come in (Postgres keeps jsonb keys in its own order) */
const flat = (v: unknown): unknown => (Array.isArray(v) ? v.map(flat) : v && typeof v === 'object' && !(v instanceof Date) ? Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, flat(x)])) : v);
const same = (a: unknown, b: unknown) => JSON.stringify(flat(a)) === JSON.stringify(flat(b));
/** 'ok', or the layer's code with Postgres's own (`failed:42501`) */
const codeOf = async (fn: () => unknown): Promise<string> => {
  try { await fn(); return 'ok'; } catch (e) { return e instanceof AmberxDbError ? `${e.code}${e.sqlState ? `:${e.sqlState}` : ''}` : `threw:${String((e as any)?.code ?? (e as Error).message)}`; }
};
const DENIED = 'failed:42501';
const tag = randomBytes(4).toString('hex');

/** The first version's tables, as the login itself made them. */
const V1_TABLES = [
  'CREATE TABLE amberx_schema (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
  'CREATE TABLE amberx_settings (owner TEXT NOT NULL, key TEXT NOT NULL, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner, key))',
  'CREATE TABLE amberx_rows (owner TEXT NOT NULL, tbl TEXT NOT NULL, id TEXT NOT NULL, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner, tbl, id))',
  'CREATE TABLE amberx_docs (owner TEXT NOT NULL, name TEXT NOT NULL, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner, name))',
  'INSERT INTO amberx_schema (version) VALUES (1)',
];

async function main() {
  const pg: any = await import('pg');
  const { Pool, Client } = pg.default ?? pg;

  /* ---------------- a Postgres to work in ---------------- */
  let adminUrl = String(process.env.AMBERX_WALLS_PG ?? '').trim();
  let container = '';
  if (!adminUrl) {
    const port: number = await new Promise((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => done(p)); }); });
    container = `amberx-walls-${tag}`;
    const secret = randomBytes(12).toString('hex');
    const run = spawnSync('docker', ['run', '-d', '--rm', '--name', container, '-e', `POSTGRES_PASSWORD=${secret}`, '-p', `127.0.0.1:${port}:5432`, 'postgres:16-alpine'], { encoding: 'utf8' });
    if (run.status !== 0) { console.error(`db-walls: no AMBERX_WALLS_PG and docker could not start Postgres: ${(run.stderr ?? '').trim().split('\n').pop()}`); process.exit(1); }
    adminUrl = `postgresql://postgres:${secret}@127.0.0.1:${port}/postgres`;
  }
  const stop = () => { if (container) spawnSync('docker', ['rm', '-f', container], { encoding: 'utf8' }); };
  const at = (db: string, user?: string, password?: string) => { const u = new URL(adminUrl); u.pathname = `/${db}`; if (user) { u.username = user; u.password = password ?? ''; } return u.toString(); };

  const root = new Pool({ connectionString: adminUrl, max: 2 });
  root.on('error', () => {});
  for (let i = 0; ; i++) { try { await root.query('SELECT 1'); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 500)); } }
  const opened: any[] = [root];

  /** a database with its login role, the way the installer makes one (the login owns it at first) */
  const makeDatabase = async (name: string) => {
    const login = `${name}_login`;
    const password = randomBytes(12).toString('hex');
    await root.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}'`);
    await root.query(`CREATE DATABASE ${name} OWNER ${login}`);
    await root.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
    const admin = new Pool({ connectionString: at(name), max: 2 });
    const pool = new Pool({ connectionString: at(name, login, password), max: 3 });
    for (const p of [admin, pool]) { p.on('error', () => {}); opened.push(p); }
    const sql: AmberxSql = { query: (text, params) => pool.query(text, params as unknown[]), connect: () => pool.connect() };
    const rows = async (text: string, params: unknown[] = []): Promise<any[]> => (await admin.query(text, params)).rows;
    return { name, login, password, admin, pool, sql, rows, bootstrap: () => admin.query(bootstrapSql(login)) };
  };
  type Database = Awaited<ReturnType<typeof makeDatabase>>;
  const schemas = async (d: Database) => (await d.rows("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'ax\\_%' ORDER BY 1")).map((r) => r.nspname);
  const roleOf = async (d: Database, owner: string): Promise<string> => (await d.rows(`SELECT role_name FROM ${DB_ADMIN.schema}.owners WHERE owner = $1`, [owner]))[0]?.role_name ?? '';
  const roleThere = async (role: string) => (await root.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rows.length === 1;
  /** what a pooled connection is left as: who it is, and whether a transaction is still open on it */
  const idle = async (d: Database) => (await d.pool.query("SELECT current_user::text AS who, current_setting('search_path') AS path, pg_current_xact_id_if_assigned() IS NULL AS clean")).rows[0];

  try {
    const version = Number((await root.query('SHOW server_version_num')).rows[0].server_version_num);
    check('Postgres is 16 or newer (a role is granted to the login without inheriting it)', version >= 160000, String(version));

    /* ---------------- another database in the same Postgres: the old console's, never touched ---------------- */
    const other = `oldconsole_${tag}`;
    await root.query(`CREATE DATABASE ${other}`);
    const otherPool = new Pool({ connectionString: at(other), max: 1 });
    otherPool.on('error', () => {}); opened.push(otherPool);
    await otherPool.query("CREATE TABLE console_data (id TEXT PRIMARY KEY, data JSONB NOT NULL); INSERT INTO console_data VALUES ('a', '{\"n\":1}'), ('b', '{\"n\":2}')");
    await otherPool.query(V1_TABLES.join('; '));
    await otherPool.query("INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ('plugins/x', 't', 'r', '{}')");
    const fingerprint = async () => JSON.stringify((await otherPool.query(`SELECT
      (SELECT md5(string_agg(id || data::text, ',' ORDER BY id)) FROM console_data) AS data,
      (SELECT md5(string_agg(owner || tbl || id || data::text, ',' ORDER BY owner, tbl, id)) FROM amberx_rows) AS rows,
      (SELECT string_agg(nspname, ',' ORDER BY nspname) FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%') AS schemas,
      (SELECT string_agg(c.relname || ':' || c.relkind::text || ':' || pg_get_userbyid(c.relowner), ',' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public') AS tables,
      (SELECT pg_get_userbyid(datdba) || coalesce(datacl::text, '') FROM pg_database WHERE datname = current_database()) AS db,
      (SELECT coalesce(proacl::text, '') FROM pg_proc WHERE proname = 'set_config') AS fn`)).rows[0]);
    const otherBefore = await fingerprint();

    /* ---------------- before the installer ran: nothing can be saved, and it says why ---------------- */
    const live = await makeDatabase(`walls_${tag}`);
    check('a database the installer did not set up is refused, and says what to run', await (async () => { try { await createAmberxDb({ sql: live.sql }).migrate(); return false; } catch (e) { return e instanceof AmberxDbError && e.code === 'failed' && /installer/.test(e.message); } })());

    /* ---------------- the move: the three shared tables into a schema per owner ---------------- */
    const seed: Array<[string, 'settings' | 'rows' | 'docs', string[], unknown]> = [
      ['apps/notes', 'settings', ['theme'], 'dark'],
      ['apps/notes', 'settings', ['override'], true],
      ['apps/notes', 'rows', ['changes', 'c1'], { piece: 'title', to: 'Notes' }],
      ['apps/notes', 'rows', ['landings', 'l1'], { state: 'asked' }],
      ['plugins/notes', 'rows', ['notes', 'n1'], { text: 'same id as the app, a plugin' }],
      ['plugins/notes', 'settings', ['sound'], false],
      ['plugins/timer', 'rows', ['timers', 't1'], { minutes: 5 }],
      ['plugins/timer', 'docs', ['state.json'], { running: true, nested: { deep: [1, 2, { x: null }] } }],
      ['plugins/amberx-shell', 'docs', ['desktop.json'], { order: ['notes'], hidden: [] }],
      ['plugins/sandbox', 'rows', ['requests', 'r000001'], { state: 'asked', branch: 'b' }],
    ];
    const login1 = new Client({ connectionString: at(live.name, live.login, live.password) });
    await login1.connect();
    for (const s of V1_TABLES) await login1.query(s);
    for (const [owner, kind, k, v] of seed) {
      if (kind === 'settings') await login1.query('INSERT INTO amberx_settings (owner, key, value) VALUES ($1, $2, $3::jsonb)', [owner, k[0], JSON.stringify(v)]);
      else if (kind === 'rows') await login1.query('INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ($1, $2, $3, $4::jsonb)', [owner, k[0], k[1], JSON.stringify(v)]);
      else await login1.query('INSERT INTO amberx_docs (owner, name, data) VALUES ($1, $2, $3::jsonb)', [owner, k[0], JSON.stringify(v)]);
    }
    await login1.end();
    const v1 = {
      settings: await live.rows('SELECT owner, key, value, updated_at FROM public.amberx_settings ORDER BY owner, key'),
      rows: await live.rows('SELECT owner, tbl, id, data, updated_at FROM public.amberx_rows ORDER BY owner, tbl, id'),
      docs: await live.rows('SELECT owner, name, data, updated_at FROM public.amberx_docs ORDER BY owner, name'),
    };

    await live.bootstrap();
    const db = createAmberxDb({ sql: live.sql });
    await db.migrate();
    const owners = [...new Set(seed.map((s) => s[0]))].sort();
    check('the move makes one schema per owner, named from the owner', same(await schemas(live), owners.map(ownerSchema).sort()), (await schemas(live)).join(', '));
    check('an app and a plugin with the same id never share a schema', ownerSchema('apps/notes') === 'ax_apps$notes' && ownerSchema('plugins/notes') === 'ax_plugins$notes' && ownerSchema('plugins/amberx-shell') === 'ax_plugins$amberx_shell');
    // the installer's own view over every schema (what the VPS's tooling reads), compared column by column
    const v2 = {
      settings: await live.rows('SELECT owner, key, value, updated_at FROM public.amberx_settings ORDER BY owner, key'),
      rows: await live.rows('SELECT owner, tbl, id, data, updated_at FROM public.amberx_rows ORDER BY owner, tbl, id'),
      docs: await live.rows('SELECT owner, name, data, updated_at FROM public.amberx_docs ORDER BY owner, name'),
    };
    check('after the move every row is there with the same content and time, and no other', same(v2, v1) && v1.settings.length === 3 && v1.rows.length === 5 && v1.docs.length === 2, JSON.stringify([v2.settings.length, v2.rows.length, v2.docs.length]));
    check('each row sits in its own owner\'s schema', (await live.rows('SELECT count(*)::int AS n FROM "ax_apps$notes".amberx_rows'))[0].n === 2 && (await live.rows('SELECT count(*)::int AS n FROM "ax_plugins$notes".amberx_rows'))[0].n === 1);
    check('read back through the stores, owner by owner', same(await db.keys('apps/notes'), ['settings.json', 'tables/changes/c1.json', 'tables/landings/l1.json']) && same(await db.store('plugins/timer').value('state.json'), { running: true, nested: { deep: [1, 2, { x: null }] } }) && same(await db.settings('apps/notes').all(), { override: true, theme: 'dark' }) && same(await db.store('plugins/amberx-shell').value('desktop.json'), { order: ['notes'], hidden: [] }));
    const moved = (await live.rows(`SELECT value FROM ${DB_ADMIN.schema}.meta WHERE key = 'moved_v1'`))[0]?.value;
    const backupCounts = (await live.rows(`SELECT (SELECT count(*)::int FROM ${DB_ADMIN.backup}.amberx_settings) AS s, (SELECT count(*)::int FROM ${DB_ADMIN.backup}.amberx_rows) AS r, (SELECT count(*)::int FROM ${DB_ADMIN.backup}.amberx_docs) AS d`))[0];
    const days = moved ? (Date.parse(moved.dropAfter) - Date.parse(moved.at)) / 86_400_000 : 0;
    check('the old tables are kept as a backup for 14 days, with every row', same(backupCounts, { s: 3, r: 5, d: 2 }) && same(moved?.counts, { amberx_settings: 3, amberx_rows: 5, amberx_docs: 2 }) && Math.round(days) === 14, JSON.stringify({ backupCounts, moved }));
    check('the login cannot read the backup', await codeOf(() => live.pool.query(`SELECT 1 FROM ${DB_ADMIN.backup}.amberx_rows`)) === 'threw:42501');
    await live.bootstrap();
    check('the set-up may run again and changes nothing', same(await schemas(live), owners.map(ownerSchema).sort()) && same({
      settings: await live.rows('SELECT owner, key, value, updated_at FROM public.amberx_settings ORDER BY owner, key'),
      rows: await live.rows('SELECT owner, tbl, id, data, updated_at FROM public.amberx_rows ORDER BY owner, tbl, id'),
      docs: await live.rows('SELECT owner, name, data, updated_at FROM public.amberx_docs ORDER BY owner, name'),
    }, v1) && Number((await live.rows(`SELECT ${DB_ADMIN.schema}.ready() AS v`))[0].v) === DB_SCHEMA_VERSION);

    /* ---------------- a move that fails leaves everything as it was ---------------- */
    {
      const bad = await makeDatabase(`wallsbad_${tag}`);
      const c = new Client({ connectionString: at(bad.name, bad.login, bad.password) });
      await c.connect();
      for (const s of V1_TABLES) await c.query(s);
      await c.query("INSERT INTO amberx_settings (owner, key, value) VALUES ('apps/notes', 'theme', '\"dark\"'), ('plugins/ok', 'a', '1')");
      // an owner no schema can be made for: the move cannot finish
      await c.query("INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ('apps/notes', 't', 'r1', '{}'), ('Not An Owner', 't', 'r1', '{}')");
      const state = async () => JSON.stringify((await bad.rows(`SELECT
        (SELECT string_agg(nspname, ',' ORDER BY nspname) FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%') AS schemas,
        (SELECT string_agg(c.relname || ':' || c.relkind::text || ':' || pg_get_userbyid(c.relowner), ',' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public') AS tables,
        (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) AS owner,
        (SELECT md5(string_agg(owner || key || value::text || updated_at::text, ',' ORDER BY owner, key)) FROM public.amberx_settings) AS settings,
        (SELECT md5(string_agg(owner || tbl || id || data::text || updated_at::text, ',' ORDER BY owner, tbl, id)) FROM public.amberx_rows) AS rows,
        (SELECT count(*)::int FROM pg_roles WHERE rolname LIKE 'axr\\_' || (SELECT oid FROM pg_database WHERE datname = current_database()) || '\\_%') AS roles`))[0]);
      const before = await state();
      let said = '';
      try { await bad.bootstrap(); } catch (e) { said = (e as Error).message; }
      check('a move that cannot finish is refused whole', /not an owner/i.test(said), said);
      check('and leaves everything as it was: the tables, their rows, their owner, no schema, no role', (await state()) === before, `${before}\n     ${await state()}`);
      check('the login still reads and writes its old tables', await (async () => { await c.query("INSERT INTO amberx_settings (owner, key, value) VALUES ('plugins/ok', 'b', '2')"); return (await c.query('SELECT count(*)::int AS n FROM amberx_settings')).rows[0].n === 3; })());
      await c.query("DELETE FROM amberx_rows WHERE owner = 'Not An Owner'");
      await c.end();
      await bad.bootstrap();
      check('once the bad row is gone the same move goes through', same((await schemas(bad)), ['ax_apps$notes', 'ax_plugins$ok']) && same(await createAmberxDb({ sql: bad.sql }).settings('plugins/ok').all(), { a: 1, b: 2 }));

      /* the way back: the walls taken down again, for a host of the first version (a rollback, or an older branch in the sandbox) */
      const walled = createAmberxDb({ sql: bad.sql });
      await walled.table('plugins/new', 'made').put('after', { walls: true });
      await walled.install('plugins/ok', { migrations: [{ version: 1, tables: [{ name: 'extra', columns: [{ name: 'id', type: 'text' }] }] }] });
      const rolesBefore = (await root.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'axr\\_' || (SELECT oid FROM pg_database WHERE datname = $1) || '\\_%'", [bad.name])).rows[0].n;
      const down = (await bad.rows(`SELECT ${DB_ADMIN.schema}.unwall() AS counts`))[0].counts;
      const old = new Client({ connectionString: at(bad.name, bad.login, bad.password) });
      await old.connect();
      // exactly what a host of the first version sends, as the login, with no role
      for (const ddl of V1_TABLES.slice(0, 4)) await old.query(ddl.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'));
      const oldRows = (await old.query('SELECT owner, tbl, id, data FROM amberx_rows ORDER BY owner, tbl, id')).rows;
      await old.query(AMBERX_SQL.settingSet.replace('(user_id, owner, key)', '(owner, key)'), ['plugins/ok', 'c', '3']);
      const oldSettings = (await old.query(AMBERX_SQL.settingsAll, ['plugins/ok'])).rows;
      await old.end();
      check('the walls can be taken down again: every row back in the three shared tables, the first version runs, no schema and no role left', same(down, { amberx_settings: 3, amberx_rows: 2, amberx_docs: 0, otherUsers: 0 }) && same(oldRows, [{ owner: 'apps/notes', tbl: 't', id: 'r1', data: {} }, { owner: 'plugins/new', tbl: 'made', id: 'after', data: { walls: true } }]) && same(oldSettings, [{ key: 'a', value: 1 }, { key: 'b', value: 2 }, { key: 'c', value: 3 }]) && same(await schemas(bad), []) && rolesBefore === 3 && (await root.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'axr\\_' || (SELECT oid FROM pg_database WHERE datname = $1) || '\\_%'", [bad.name])).rows[0].n === 0, JSON.stringify({ down, oldRows, oldSettings, rolesBefore }));
      check('a host of this version refuses a database whose walls are down', await codeOf(() => createAmberxDb({ sql: bad.sql }).migrate()) === 'failed');
      await bad.bootstrap();
      const up = createAmberxDb({ sql: bad.sql });
      await up.migrate();
      check('and the set-up puts them back, with what was saved meanwhile', same(await schemas(bad), ['ax_apps$notes', 'ax_plugins$new', 'ax_plugins$ok']) && same(await up.settings('plugins/ok').all(), { a: 1, b: 2, c: 3 }) && same(await up.table('plugins/new', 'made').get('after'), { walls: true }) && await codeOf(() => up.run('plugins/new', 'SELECT * FROM "ax_plugins$ok".amberx_settings')) === DENIED);
    }

    check('a pool handed in without connect(): the stores work (one call each), raw statements and real tables are not available', await (async () => {
      const plain = createAmberxDb({ sql: { query: live.sql.query } });
      return same(await plain.settings('apps/notes').all(), { override: true, theme: 'dark' }) && (await codeOf(() => plain.run('apps/notes', 'SELECT 1'))) === 'not_available';
    })());

    /* ---------------- the walls: raw SQL across is refused by Postgres ---------------- */
    const A = 'apps/notes'; const B = 'apps/chat'; const PA = 'plugins/notes-export'; const PB = 'plugins/timer';
    await db.table(B, 'messages').put('m1', { text: 'for chat only' });
    await db.table(PA, 'exports').put('e1', { file: 'x' });
    const raw = (from: string, to: string, t: string = DB_TABLES.rows) => codeOf(() => db.run(from, `SELECT * FROM "${ownerSchema(to)}".${t}`));
    check('app A asked for app B\'s data with raw SQL: refused by Postgres', await raw(A, B) === DENIED && await raw(B, A) === DENIED && await raw(A, B, DB_TABLES.settings) === DENIED && await raw(A, B, DB_TABLES.docs) === DENIED, await raw(A, B));
    check('plugin to plugin: refused by Postgres', await raw(PA, PB) === DENIED && await raw(PB, PA) === DENIED);
    check('a plugin asked for its app\'s data: refused by Postgres', await raw(PA, A) === DENIED && await raw(PA, A, DB_TABLES.settings) === DENIED);
    check('an app asked for its plugin\'s data: refused by Postgres', await raw(A, PA) === DENIED);
    check('nobody reaches the shell\'s schema, and the shell reaches nobody\'s', await raw(A, 'plugins/amberx-shell', DB_TABLES.docs) === DENIED && await raw('plugins/amberx-shell', A) === DENIED);
    check('writes across are refused the same way', await codeOf(() => db.run(A, `INSERT INTO "${ownerSchema(B)}".amberx_rows (owner, tbl, id, data) VALUES ($1, 't', 'x', '{}')`, [B])) === DENIED && await codeOf(() => db.run(A, `DELETE FROM "${ownerSchema(B)}".amberx_rows`)) === DENIED && await codeOf(() => db.run(A, `UPDATE "${ownerSchema(B)}".amberx_settings SET value = '1'`)) === DENIED);
    check('the installer\'s list, the backups and public are closed to every owner', await codeOf(() => db.run(A, `SELECT * FROM ${DB_ADMIN.schema}.owners`)) === DENIED && await codeOf(() => db.run(A, `SELECT * FROM ${DB_ADMIN.schema}.backups`)) === DENIED && await codeOf(() => db.run(A, `SELECT * FROM ${DB_ADMIN.backup}.amberx_rows`)) === DENIED && await codeOf(() => db.run(A, 'SELECT * FROM public.amberx_rows')) === DENIED && await codeOf(() => db.run(A, `SELECT ${DB_ADMIN.schema}.uninstall($1, 'console')`, [B])) === DENIED && await codeOf(() => db.run(A, `SELECT * FROM ${DB_ADMIN.schema}.install($1)`, ['apps/mine'])) === DENIED);
    check('each schema\'s own function belongs to its role, runs as it, and is closed to every other owner', await (async () => {
      const fn = (await live.rows("SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.proconfig::text AS config, coalesce(p.proacl::text, '') AS acl FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = 'amberx_do'", [ownerSchema(B)]))[0];
      const args = "('rowsOf', 'console', $1)";
      return fn.owner === await roleOf(live, B) && fn.definer === true && /search_path=pg_catalog/.test(fn.config) && !/(^|[{,])=X/.test(fn.acl)
        && (await codeOf(() => db.run(A, `SELECT * FROM "${ownerSchema(B)}".amberx_do${args}`, [B]))) === DENIED
        && (await codeOf(() => db.run(PA, `SELECT * FROM "${ownerSchema(A)}".amberx_do${args}`, [A]))) === DENIED
        && (await codeOf(() => live.pool.query(`SELECT * FROM "${ownerSchema(B)}".amberx_do('rowPut', 'console', $1, 't', 'x', '{}')`, [A]))) === 'threw:23514'
        && (await codeOf(() => live.pool.query(`SELECT * FROM "${ownerSchema(B)}".amberx_do('dropEverything', 'console')`))) === 'threw:22023';
    })());
    check('an owner reads and writes its own with the same raw SQL', same(await db.run(B, 'SELECT id, data FROM amberx_rows WHERE tbl = $1', ['messages']), [{ id: 'm1', data: { text: 'for chat only' } }]) && same(await db.run(B, `SELECT count(*)::int AS n FROM "${ownerSchema(B)}".amberx_rows`), [{ n: 1 }]));
    check('a row cannot be put under another owner\'s name, even in one\'s own schema', await codeOf(() => db.run(A, 'INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ($1, $2, $3, $4::jsonb)', [B, 't', 'x', '{}'])) === 'failed:23514');
    check('the stores stay apart: the same table and row id under four owners', await (async () => {
      for (const o of [A, B, PA, PB]) await db.table(o, 'same').put('one', { of: o });
      const got = await Promise.all([A, B, PA, PB].map((o) => db.table(o, 'same').get('one')));
      return same(got, [A, B, PA, PB].map((o) => ({ of: o })));
    })());

    /* ---------------- no role, no data ---------------- */
    const bare = async (text: string, params: unknown[] = []) => { try { await live.pool.query(text, params); return 'ok'; } catch (e) { return String((e as any).code); } };
    check('a statement sent without a role is refused by Postgres', await bare(`SELECT * FROM "${ownerSchema(A)}".amberx_rows`) === '42501' && await bare(`INSERT INTO "${ownerSchema(A)}".amberx_settings (owner, key, value) VALUES ('apps/notes', 'k', '1')`) === '42501' && ['42P01', '42501'].includes(await bare(AMBERX_SQL.settingsAll, [A])) && ['42P01', '42501'].includes(await bare(AMBERX_SQL.rowPut, [A, 't', 'i', '{}'])), await bare(AMBERX_SQL.settingsAll, [A]));
    check('the login has nothing in public and cannot make a schema, a table or a role', await bare('CREATE SCHEMA mine') === '42501' && await bare('CREATE TABLE public.mine (a int)') === '42501' && await bare('CREATE TABLE mine (a int)') !== 'ok' && await bare('CREATE ROLE mine') === '42501' && await bare('SELECT * FROM public.amberx_rows') === '42501' && await bare('CREATE TEMP TABLE mine (a int)') === '42501');
    check('the login cannot take the installer\'s role, a role it was not given, or read the installer\'s tables', await bare(`SET ROLE ${DB_ADMIN.role}`) === '42501' && await bare('SET ROLE postgres') === '42501' && await bare(`SELECT * FROM ${DB_ADMIN.schema}.owners`) === '42501' && await bare(`SELECT ${DB_ADMIN.schema}.move_v1()`) === '42501' && await bare(`SELECT * FROM ${DB_ADMIN.schema}.everything('amberx_rows')`) === '42501');
    check('the login does not inherit any owner\'s rights', (await live.rows('SELECT rolinherit FROM pg_roles WHERE rolname = $1', [live.login]))[0].rolinherit === false && (await live.rows("SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = $1 AND m.inherit_option", [live.login]))[0].n === 0);
    check('the database belongs to the installer, not to the login', (await live.rows('SELECT pg_get_userbyid(datdba) AS o FROM pg_database WHERE datname = current_database()'))[0].o === DB_ADMIN.role);
    check('every role has rights in its own schema only', await (async () => {
      const role = await roleOf(live, A);
      const r = (await live.rows(`SELECT
        (SELECT count(*)::int FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema' AND n.nspname <> $2 AND (has_schema_privilege($1, n.oid, 'USAGE') OR has_schema_privilege($1, n.oid, 'CREATE'))) AS elsewhere,
        has_schema_privilege($1, $2, 'USAGE') AS mine, has_schema_privilege($1, 'public', 'USAGE') AS pub,
        (SELECT rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolinherit FROM pg_roles WHERE rolname = $1) AS more`, [role, ownerSchema(A)]))[0];
      return r.elsewhere === 0 && r.mine === true && r.pub === false && r.more === false;
    })());

    /* ---------------- the role never stays on a pooled connection ---------------- */
    const one = new Pool({ connectionString: at(live.name, live.login, live.password), max: 1 });
    one.on('error', () => {}); opened.push(one);
    const oneDb = createAmberxDb({ sql: { query: (t, p) => one.query(t, p as unknown[]), connect: () => one.connect() } });
    const left = async () => (await one.query("SELECT current_user::text AS who, current_setting('search_path') AS path")).rows[0];
    const fresh = await left();
    check('one connection, call after call: each owner is itself during its call', await (async () => {
      const whoA = (await oneDb.run(A, 'SELECT current_user::text AS who, current_schema()::text AS at'))[0];
      const whoB = (await oneDb.run(B, 'SELECT current_user::text AS who, current_schema()::text AS at'))[0];
      return whoA!.who === await roleOf(live, A) && whoA!.at === ownerSchema(A) && whoB!.who === await roleOf(live, B) && whoB!.at === ownerSchema(B);
    })());
    check('and the connection is the plain login again afterwards', same(await left(), fresh) && fresh.who === live.login, JSON.stringify(await left()));
    check('after a statement Postgres refused, the role is gone too', await codeOf(() => oneDb.run(A, `SELECT * FROM "${ownerSchema(B)}".amberx_rows`)) === DENIED && same(await left(), fresh));
    check('after a statement that fails half way (a broken value), the role is gone too', await codeOf(() => oneDb.run(A, 'SELECT 1 / $1::int', [0])) === 'failed:22012' && same(await left(), fresh) && await codeOf(() => oneDb.run(A, 'SELECT * FROM no_such_table')) === 'failed:42P01' && same(await left(), fresh));
    check('the next owner on that connection gets its own data, not the last one\'s', same(await oneDb.table(B, 'messages').get('m1'), { text: 'for chat only' }) && (await oneDb.table(A, 'messages').get('m1')) === null && same(await left(), fresh));
    check('the layer sends one statement at a time: no role or transaction words, no second statement', await codeOf(() => oneDb.run(A, 'SET ROLE "axr_1_1"')) === 'invalid' && await codeOf(() => oneDb.run(A, 'RESET ROLE')) === 'invalid' && await codeOf(() => oneDb.run(A, 'COMMIT')) === 'invalid' && await codeOf(() => oneDb.run(A, 'SELECT 1; SELECT 2')) === 'invalid' && await codeOf(() => oneDb.run(A, 'DO $$ BEGIN END $$')) === 'invalid' && same(await left(), fresh));
    {
      // what an owner could try from inside its own transaction, sent the way the layer opens one
      const c = await live.pool.connect();
      const roleA = await roleOf(live, A); const roleB = await roleOf(live, B);
      const inside = async (text: string) => { await c.query(wallOpen(ownerSchema(A), roleA, 'console')); try { await c.query(text); return 'ok'; } catch (e) { return String((e as any).code); } finally { await c.query('ROLLBACK'); } };
      check('swapping to another owner\'s role from inside a statement is refused by Postgres', await inside(`SELECT set_config('role', '${roleB}', true)`) === '42501' && await inside(`DO $$ BEGIN SET LOCAL ROLE "${roleB}"; END $$`) === '42501' && await inside(`CREATE FUNCTION hop() RETURNS void LANGUAGE sql AS 'SET LOCAL ROLE "${roleB}"'`) === '42501' && await inside(`CREATE FUNCTION hop() RETURNS void LANGUAGE plpgsql AS 'BEGIN END'`) === '42501');
      check('an owner cannot drop or rewrite the tables it was given, or its change log', await inside('DROP TABLE amberx_rows') === '42501' && await inside('ALTER TABLE amberx_settings DROP CONSTRAINT amberx_settings_owner_check') === '42501' && await inside("UPDATE amberx_changes SET by = 'someone-else'") === '42501' && await inside('DELETE FROM amberx_changes') === '42501' && await inside('TRUNCATE amberx_changes') === '42501');
      c.release();
    }
    check('many calls at once over three connections: everybody gets their own, and no connection keeps a role', await (async () => {
      const each = [A, B, PA, PB, 'plugins/amberx-shell', 'plugins/sandbox'];
      const jobs: Array<Promise<boolean>> = [];
      for (let i = 0; i < 120; i++) {
        const o = each[i % each.length]!;
        jobs.push((async () => {
          if (i % 7 === 3) return (await codeOf(() => db.run(o, `SELECT * FROM "${ownerSchema(each[(i + 1) % each.length]!)}".amberx_rows`))) === DENIED;
          await db.table(o, 'burst').put(`r${i}`, { o, i });
          const got = await db.table(o, 'burst').get(`r${i}`);
          const who = (await db.run(o, 'SELECT current_schema()::text AS at'))[0]!.at;
          return same(got, { o, i }) && who === ownerSchema(o);
        })());
      }
      const ok = (await Promise.all(jobs)).every(Boolean);
      const after = await Promise.all([idle(live), idle(live), idle(live), idle(live), idle(live), idle(live)]);
      return ok && after.every((x) => x.who === live.login && x.clean === true && !/ax_/.test(x.path));
    })());

    /* ---------------- sharing: only what the owner offers ---------------- */
    const PC = 'shared/notifications';
    await db.settings(PC).set('quietHours', { from: '22:00', to: '07:00' });
    await db.settings(PC).set('secret', 'not for anyone');
    check('nothing is shared by default', await codeOf(() => db.shared(A, PC).get('quietHours')) === 'refused' && await codeOf(() => db.shared(A, PC).set('quietHours', {})) === 'refused' && same(db.shared(A, PC).offered(), { read: [], write: [] }));
    db.offer(PC, { settings: {
      quietHours: { read: '*', write: [A], check: (v) => !!v && typeof v === 'object' && /^\d\d:\d\d$/.test(String((v as any).from)) && /^\d\d:\d\d$/.test(String((v as any).to)) },
      sound: { read: [A, B] },
    } });
    check('an offered setting is read by those it is offered to', same(await db.shared(B, PC).get('quietHours'), { from: '22:00', to: '07:00' }) && same(await db.shared(A, PC).get('sound', 'none yet'), 'none yet') && same(db.shared(A, PC).offered(), { read: ['quietHours', 'sound'], write: ['quietHours'] }));
    check('a setting the owner did not offer cannot be read or changed', await codeOf(() => db.shared(A, PC).get('secret')) === 'refused' && await codeOf(() => db.shared(A, PC).set('secret', 'x')) === 'refused' && await codeOf(() => db.shared(PA, PC).get('sound')) === 'refused' && (await db.settings(PC).get('secret')) === 'not for anyone');
    check('reading is not changing: offered to read only, or to somebody else, is refused', await codeOf(() => db.shared(B, PC).set('quietHours', { from: '23:00', to: '06:00' })) === 'refused' && await codeOf(() => db.shared(A, PC).set('sound', true)) === 'refused');
    check('every value is checked by the owner before it is saved', await codeOf(() => db.shared(A, PC).set('quietHours', { from: 'late', to: 'early' })) === 'refused' && await codeOf(() => db.shared(A, PC).set('quietHours', 'never')) === 'refused' && same(await db.settings(PC).get('quietHours'), { from: '22:00', to: '07:00' }));
    await db.shared(A, PC).set('quietHours', { from: '23:00', to: '06:00' });
    const log = await db.changes(PC);
    check('a change that passes is saved, and logged with who changed what', same(await db.settings(PC).get('quietHours'), { from: '23:00', to: '06:00' }) && log.length === 1 && log[0]!.by === A && log[0]!.key === 'quietHours' && same(log[0]!.old, { from: '22:00', to: '07:00' }) && same(log[0]!.new, { from: '23:00', to: '06:00' }) && !Number.isNaN(Date.parse(log[0]!.at)), JSON.stringify(log));
    check('an offer to change without a check is not an offer', await codeOf(() => db.offer(PC, { settings: { sound: { write: '*' } } })) === 'invalid' && await codeOf(() => db.offer(PC, { settings: { 'bad key': { read: '*' } } })) === 'invalid');
    check('the offer is the only way across: the same setting by raw SQL is refused by Postgres', await raw(A, PC, DB_TABLES.settings) === DENIED);
    db.offer(PC, null);
    check('an offer taken back shares nothing again', await codeOf(() => db.shared(B, PC).get('quietHours')) === 'refused');

    /* ---------------- real tables an owner declares, with numbered migrations ---------------- */
    const migrations: DbMigration[] = [
      { version: 1, tables: [{ name: 'messages', columns: [{ name: 'id', type: 'text', notNull: true }, { name: 'room', type: 'text', notNull: true }, { name: 'body', type: 'jsonb', notNull: true }, { name: 'sent_at', type: 'timestamptz', notNull: true, default: 'now' }], primaryKey: ['id'] }], indexes: [{ table: 'messages', columns: ['room', 'sent_at'] }] },
      { version: 2, columns: [{ table: 'messages', name: 'pinned', type: 'boolean', notNull: true, default: false }], indexes: [{ table: 'messages', columns: ['pinned'] }] },
    ];
    const made = await db.install(B, { migrations: migrations.slice(0, 1) });
    await db.run(B, 'INSERT INTO messages (id, room, body) VALUES ($1, $2, $3::jsonb)', ['m1', 'general', JSON.stringify({ text: 'hi' })]);
    const again = await db.install(B, { migrations });
    const third = await db.install(B, { migrations });
    const shape = await live.rows("SELECT (SELECT string_agg(column_name || ':' || data_type, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'messages') AS cols, (SELECT count(*)::int FROM pg_indexes WHERE schemaname = $1 AND tablename = 'messages') AS idx, (SELECT pg_get_userbyid(c.relowner) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = 'messages') AS owner", [ownerSchema(B)]);
    check('declared tables, columns and indexes are made in the owner\'s own schema, under its own role, once', same(made.applied, [1]) && made.schema === ownerSchema(B) && same(again.applied, [2]) && same(third.applied, []) && shape[0].cols === 'id:text,room:text,body:jsonb,sent_at:timestamp with time zone,user_id:text,pinned:boolean' && shape[0].idx === 3 && shape[0].owner === await roleOf(live, B), JSON.stringify(shape[0]));
    check('the owner reads and writes them; the row made before the second migration is still there', same(await db.run(B, 'SELECT id, room, body, pinned FROM messages ORDER BY id'), [{ id: 'm1', room: 'general', body: { text: 'hi' }, pinned: false }]));
    check('nobody else does: refused by Postgres', await codeOf(() => db.run(A, `SELECT * FROM "${ownerSchema(B)}".messages`)) === DENIED && await codeOf(() => db.run(PA, `INSERT INTO "${ownerSchema(B)}".messages (id, room, body) VALUES ('x', 'y', '{}')`)) === DENIED);
    check('a migration that fails half way makes nothing and is not counted', await codeOf(() => db.install(PB, { migrations: [{ version: 1, tables: [{ name: 'laps', columns: [{ name: 'id', type: 'text' }] }], indexes: [{ table: 'laps', columns: ['nope'] }] }] })) === 'failed:42703' && (await live.rows("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = $1 AND tablename = 'laps'", [ownerSchema(PB)]))[0].n === 0 && same(await db.run(PB, 'SELECT version FROM amberx_migrations'), []));
    check('names in a migration are checked, never free text', [
      () => migrationSql({ version: 1, tables: [{ name: 'a"; DROP SCHEMA public; --', columns: [{ name: 'id', type: 'text' }] }] }),
      () => migrationSql({ version: 1, tables: [{ name: 'amberx_rows', columns: [{ name: 'id', type: 'text' }] }] }),
      () => migrationSql({ version: 1, tables: [{ name: 't', columns: [{ name: 'id', type: 'text; DROP' as any }] }] }),
      () => migrationSql({ version: 1, tables: [{ name: 't', columns: [{ name: 'id', type: 'integer', default: '1; DROP' as any }] }] }),
      () => migrationSql({ version: 0, tables: [{ name: 't', columns: [{ name: 'id', type: 'text' }] }] }),
    ].every((f) => { try { f(); return false; } catch (e) { return e instanceof AmberxDbError && e.code === 'invalid'; } }) && await codeOf(() => db.install(B, { migrations: [migrations[1]!] })) === 'invalid');

    /* ---------------- install and uninstall ---------------- */
    check('a schema name only ever comes from a checked owner', await codeOf(() => db.install('apps/Notes')) === 'invalid' && await codeOf(() => db.install('apps/a"b')) === 'invalid' && await codeOf(() => db.store("x'; DROP SCHEMA public; --")) === 'invalid' && await codeOf(() => db.install(`apps/${'x'.repeat(DB_OWNER_MAX)}`)) === 'invalid' && await codeOf(() => live.pool.query(`SELECT * FROM ${DB_ADMIN.schema}.install($1)`, ['Apps/Notes"; DROP'])) === 'threw:22023');
    check('reading for an owner that never saved makes nothing', await (async () => { const n = (await schemas(live)).length; const got = [await db.store('plugins/never').value('x.json', 7), await db.keys('plugins/never'), await db.settings('plugins/never').all()]; await db.store('plugins/never').delete('x.json'); return same(got, [7, [], {}]) && (await schemas(live)).length === n; })());
    const fresh2 = await db.install('plugins/fresh');
    check('install makes the schema with its tables and a role, and may be asked again', fresh2.schema === 'ax_plugins$fresh' && same((await live.rows("SELECT tablename FROM pg_tables WHERE schemaname = 'ax_plugins$fresh' ORDER BY 1")).map((r) => r.tablename), Object.values(DB_TABLES).sort()) && await roleThere(await roleOf(live, 'plugins/fresh')) && (await db.install('plugins/fresh')).schema === fresh2.schema);

    // an app with two plugins, and another app's plugin beside them
    const APP = 'apps/board'; const P1 = 'plugins/board-cards'; const P2 = 'plugins/board-labels';
    await db.settings(APP).set('columns', 3);
    await db.table(APP, 'boards').put('b1', { name: 'Work' });
    await db.table(P1, 'cards').put('c1', { title: 'one' });
    await db.table(P1, 'cards').put('c2', { title: 'two' });
    await db.store(P1).set('layout.json', { dense: true });
    await db.settings(P2).set('colours', ['red', 'green']);
    await db.install(P1, { migrations: [{ version: 1, tables: [{ name: 'history', columns: [{ name: 'id', type: 'integer', notNull: true }, { name: 'what', type: 'text' }], primaryKey: ['id'] }] }] });
    await db.run(P1, 'INSERT INTO history (id, what) VALUES (1, $1), (2, $2)', ['made', 'moved']);
    const roles = { app: await roleOf(live, APP), p1: await roleOf(live, P1), p2: await roleOf(live, P2) };
    const beforeOthers = JSON.stringify([await db.keys(A), await db.keys(B), await db.keys(PA), await db.keys(PB), await db.keys(PC)]);

    const p1Keys = await db.keys(P1);
    const goneP1 = await db.uninstall(P1);
    check('uninstalling one plugin removes its schema and its role, and only its own', goneP1 === p1Keys.length && goneP1 === 3 && !(await schemas(live)).includes(ownerSchema(P1)) && !(await roleThere(roles.p1)) && (await schemas(live)).includes(ownerSchema(APP)) && (await schemas(live)).includes(ownerSchema(P2)) && await roleThere(roles.app) && await roleThere(roles.p2) && same(await db.keys(P1), []) && same(await db.table(APP, 'boards').get('b1'), { name: 'Work' }) && same(await db.settings(P2).all(), { colours: ['red', 'green'] }));
    const backup = (await live.rows(`SELECT owner, reason, things, restored_at, keep_until - taken_at AS kept, jsonb_array_length(data -> 'amberx_rows') AS rows, jsonb_array_length(data -> 'tables' -> 'history') AS history FROM ${DB_ADMIN.schema}.backups WHERE owner = $1`, [P1]));
    check('a backup was taken first, kept 14 days', backup.length === 1 && backup[0].things === 3 && backup[0].rows === 2 && backup[0].history === 2 && backup[0].restored_at === null && backup[0].kept.days === 14, JSON.stringify(backup));
    check('a backup of real tables is not restored before those tables are made again', await codeOf(() => db.restore(P1)) === 'failed:55000' && !(await schemas(live)).includes(ownerSchema(P1)));
    const back = await db.restore(P1, { migrations: [{ version: 1, tables: [{ name: 'history', columns: [{ name: 'id', type: 'integer', notNull: true }, { name: 'what', type: 'text' }], primaryKey: ['id'] }] }] });
    check('the backup restores everything: rows, docs and the real table', back === 3 && same(await db.keys(P1), p1Keys) && same(await db.table(P1, 'cards').get('c2'), { title: 'two' }) && same(await db.store(P1).value('layout.json'), { dense: true }) && same(await db.run(P1, 'SELECT id, what FROM history ORDER BY id'), [{ id: 1, what: 'made' }, { id: 2, what: 'moved' }]) && await codeOf(() => db.restore(P1)) === 'failed:02000');
    check('the restored plugin is walled off like any other', await raw(P2, P1) === DENIED && await raw(P1, APP) === DENIED);

    // the app goes, with its plugins (the app registry asks for each of them, then for the app)
    const gone = [await db.uninstall(P1), await db.uninstall(P2), await db.uninstall(APP)];
    const roleLeft = [await roleThere(roles.app), await roleThere(roles.p2), await roleThere(await roleOf(live, P1))];
    check('uninstalling an app removes its schema and role and those of its plugins', same(gone, [3, 1, 2]) &&  !(await schemas(live)).some((s) => s.includes('board')) && same(roleLeft, [false, false, false]) && same(await db.keys(APP), []));
    check('nothing else was touched by any uninstall', JSON.stringify([await db.keys(A), await db.keys(B), await db.keys(PA), await db.keys(PB), await db.keys(PC)]) === beforeOthers);
    check('each of them can be restored from its backup', (await db.restore(APP)) === 2 && (await db.restore(P2)) === 1 && same(await db.settings(APP).all(), { columns: 3 }) && same(await db.table(APP, 'boards').get('b1'), { name: 'Work' }) && same(await db.settings(P2).get('colours'), ['red', 'green']));
    check('uninstalling what is not installed removes nothing and takes no backup', (await db.uninstall('plugins/never')) === 0 && (await db.purge('plugins/never')) === 0 && (await live.rows(`SELECT count(*)::int AS n FROM ${DB_ADMIN.schema}.backups WHERE owner = 'plugins/never'`))[0].n === 0);
    check('a restore never lands on top of new data', await (async () => { await db.uninstall(P2); await db.settings(P2).set('colours', ['new']); return (await codeOf(() => db.restore(P2))) === 'failed:55000' && same(await db.settings(P2).get('colours'), ['new']); })());

    /* ---------------- the same through the shell: an app and its plugin, uninstalled the way a person does it ---------------- */
    {
      const shell = createAmberxShell({ db });
      const loader = createPluginLoader({ shell, source: testPluginSource });
      const APPID = 'wallsdemo';
      const registry = createAppRegistry({ shell, loader, catalog: [{ $axf: APP_FRAME, id: APPID, name: 'Walls demo', plugins: [] }] });
      const put = await shell.run('amberx.app.install', { app: APPID });
      const loaded = await loader.load(TEST_PLUGIN_ID);
      await db.settings(`apps/${APPID}`).set('theme', 'dark');
      await db.table(`apps/${APPID}`, 'changes').put('c1', { piece: 'title' });
      const noted = await shell.run(`${TEST_PLUGIN_ID}.note.add`, { text: 'kept in the plugin\'s own schema' });
      const pluginRows = (await live.rows(`SELECT count(*)::int AS n FROM "${ownerSchema(TEST_PLUGIN_OWNER)}".amberx_rows WHERE tbl = $1`, [TEST_PLUGIN_TABLE]))[0]?.n;
      const appRole = await roleOf(live, `apps/${APPID}`); const pluginRole = await roleOf(live, TEST_PLUGIN_OWNER);
      check('an app and a plugin installed through the shell each save in their own schema', put.ok && loaded.ok && noted.ok && pluginRows === 1 && (await schemas(live)).includes(ownerSchema(`apps/${APPID}`)) && appRole !== '' && pluginRole !== '' && appRole !== pluginRole, JSON.stringify([put.ok, loaded.ok, noted, pluginRows]));
      const asking = await shell.run(`${APPID}.uninstall`, {});
      check('the confirm before an uninstall says the schemas and roles go after a backup that can be restored', asking.ok === true && asking.needsConfirm === true && /schemas and roles/.test(String(asking.message)) && /backup that can be restored for 14 days/.test(String(asking.message)) && (await schemas(live)).includes(ownerSchema(`apps/${APPID}`)), String(asking.message));
      const pluginGone = await loader.uninstall(TEST_PLUGIN_ID);
      check('uninstalling the plugin through the loader removes its schema and role, and not its neighbours\'', pluginGone.ok && !(await schemas(live)).includes(ownerSchema(TEST_PLUGIN_OWNER)) && !(await roleThere(pluginRole)) && (await schemas(live)).includes(ownerSchema(`apps/${APPID}`)) && (await loader.leftovers(TEST_PLUGIN_ID)).clean, JSON.stringify(pluginGone));
      const appGone = await shell.run(`${APPID}.uninstall`, { confirm: true });
      await loader.idle();
      check('uninstalling the app through the shell removes its schema and role, with a backup', appGone.ok && !(await schemas(live)).includes(ownerSchema(`apps/${APPID}`)) && !(await roleThere(appRole)) && (await live.rows(`SELECT count(*)::int AS n FROM ${DB_ADMIN.schema}.backups WHERE owner IN ($1, $2) AND restored_at IS NULL`, [`apps/${APPID}`, TEST_PLUGIN_OWNER]))[0].n === 2 && (await db.restore(`apps/${APPID}`)) === 2 && same(await db.settings(`apps/${APPID}`).all(), { theme: 'dark' }), JSON.stringify(appGone));
      await db.uninstall(`apps/${APPID}`);
      loader.dispose();
    }

    /* ---------------- the VPS's own tooling (a Postgres admin) still sees every owner's rows in one place ---------------- */
    await live.admin.query("UPDATE amberx_rows SET data = data || '{\"state\":\"done\"}'::jsonb, updated_at = now() WHERE owner = 'plugins/sandbox' AND tbl = 'requests' AND id = 'r000001' AND data->>'state' = 'asked'");
    await live.admin.query("INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ('plugins/sandbox', 'reviews', 'v1', '{\"state\":\"asked\"}') ON CONFLICT DO NOTHING");
    await live.admin.query("INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ('plugins/sandbox', 'reviews', 'v1', '{\"state\":\"twice\"}') ON CONFLICT DO NOTHING");
    await live.admin.query("DELETE FROM amberx_rows WHERE owner = 'plugins/sandbox' AND tbl = 'burst'");
    check('an admin reads and changes rows by owner through the old names, and the owner sees it', same(await db.table('plugins/sandbox', 'requests').get('r000001'), { state: 'done', branch: 'b' }) && same(await db.table('plugins/sandbox', 'reviews').get('v1'), { state: 'asked' }) && same(await db.table('plugins/sandbox', 'burst').ids(), []) && (await live.rows("SELECT count(*)::int AS n FROM amberx_rows WHERE owner LIKE 'apps/%' AND tbl = 'landings'"))[0].n === 1);

    await live.admin.query("INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ('plugins/made-by-admin', 'reviews', 'v1', '{\"by\":\"admin\"}')");
    check('an owner an admin made behind this process is found, with its own schema', same(await db.table('plugins/made-by-admin', 'reviews').get('v1'), { by: 'admin' }) && (await schemas(live)).includes('ax_plugins$made_by_admin'));
    await db.table('plugins/dropped-by-admin', 't').put('a', { n: 1 });
    await live.admin.query(`SELECT ${DB_ADMIN.schema}.uninstall('plugins/dropped-by-admin', 'console')`);
    check('a schema an admin removed behind this process simply has nothing, and the next save makes it again', (await db.table('plugins/dropped-by-admin', 't').get('a')) === null && same(await db.keys('plugins/dropped-by-admin'), []) && (await db.table('plugins/dropped-by-admin', 't').put('b', { n: 2 }), same(await db.table('plugins/dropped-by-admin', 't').ids(), ['b'])));

    /* ---------------- backups end after their time ---------------- */
    await live.admin.query(`UPDATE ${DB_ADMIN.schema}.meta SET value = value || jsonb_build_object('dropAfter', now() - interval '1 minute') WHERE key = 'moved_v1'`);
    await live.admin.query(`UPDATE ${DB_ADMIN.schema}.backups SET keep_until = now() - interval '1 minute' WHERE owner = $1`, [P1]);
    await db.migrate();
    check('after 14 days the old tables and the backups whose time is over are dropped', (await live.rows(`SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = '${DB_ADMIN.backup}'`))[0].n === 0 && (await live.rows(`SELECT count(*)::int AS n FROM ${DB_ADMIN.schema}.backups WHERE owner = $1`, [P1]))[0].n === 0 && (await live.rows(`SELECT count(*)::int AS n FROM ${DB_ADMIN.schema}.backups`))[0].n > 0 && same(await db.settings('apps/notes').all(), { override: true, theme: 'dark' }));

    /* ---------------- the sandbox's own database works the same way, beside the live one ---------------- */
    const sandbox = await makeDatabase(`wallssandbox_${tag}`);
    await sandbox.bootstrap();
    const sdb = createAmberxDb({ sql: sandbox.sql });
    await sdb.migrate();
    await sdb.table(A, 'messages').put('m1', { where: 'sandbox' });
    await sdb.table(PA, 'exports').put('e1', { where: 'sandbox' });
    const sRole = await roleOf(sandbox, A);
    check('a second database in the same Postgres has its own schemas and its own roles', same(await schemas(sandbox), [ownerSchema(A), ownerSchema(PA)].sort()) && sRole !== await roleOf(live, A) && await roleThere(sRole) && same(await sdb.table(A, 'messages').get('m1'), { where: 'sandbox' }) && (await db.table(A, 'messages').get('m1')) === null);
    check('its walls are Postgres\'s too', await codeOf(() => sdb.run(A, `SELECT * FROM "${ownerSchema(PA)}".amberx_rows`)) === DENIED && await codeOf(() => sdb.run(PA, `SELECT * FROM "${ownerSchema(A)}".amberx_rows`)) === DENIED && await codeOf(() => sandbox.pool.query(`SELECT * FROM "${ownerSchema(A)}".amberx_rows`)) === 'threw:42501');
    check('the sandbox\'s login cannot get into the live database, nor the live one into the sandbox\'s', await (async () => {
      const tryConnect = async (db2: string, user: string, password: string) => { const c = new Client({ connectionString: at(db2, user, password) }); try { await c.connect(); await c.end(); return 'in'; } catch (e) { return String((e as any).code); } };
      return (await tryConnect(live.name, sandbox.login, sandbox.password)) === '42501' && (await tryConnect(sandbox.name, live.login, live.password)) === '42501';
    })());
    check('the sandbox\'s login cannot take a role of the live database', await (async () => { const r = await roleOf(live, A); return (await codeOf(() => sandbox.pool.query(`SET ROLE "${r}"`))) === 'threw:42501'; })());
    const liveKeys = await db.keys(A);
    check('uninstalling in the sandbox leaves the live database as it is', (await sdb.uninstall(A)) === 1 && !(await roleThere(sRole)) && await roleThere(await roleOf(live, A)) && same(await db.keys(A), liveKeys) && (await sdb.restore(A)) === 1);

    /* ---------------- files (amberx-files@1): the record in the owner's schema, the bytes on a volume ---------------- */
    {
      const FA = 'apps/filesa';
      const FB = 'plugins/filesb';
      const dir = mkdtempSync(join(tmpdir(), 'amberx-walls-files-'));
      try {
        const secret = randomBytes(24).toString('hex');
        const service = createFilesService({ volume: nodeVolume(dir), secret, floorBytes: 0 });
        const files = createAmberxFiles({ db: sdb, service: (req) => service.handle(req), secret });
        const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]), randomBytes(5000)]);
        const fa = files.of(FA);
        const fb = files.of(FB);
        const f = await fa.put({ name: 'photo.jpg', bytes: jpeg, folder: 'Trips', tags: ['beach'], by: 'brett' });
        const row = (await sandbox.rows(`SELECT * FROM "${ownerSchema(FA)}".amberx_files`))[0];
        check('a file\'s record is a row in its owner\'s own schema: name, type, size, checksum, who, when, folder, tags', row?.id === f.id && row.name === 'photo.jpg' && row.mime === 'image/jpeg' && Number(row.size) === jpeg.length && row.sha256 === f.checksum && row.who === 'brett' && row.folder === 'Trips' && same(row.tags, ['beach']) && row.state === 'ready' && row.created_at instanceof Date);
        check('its bytes are not in Postgres: no column of the schema holds bytes', (await sandbox.rows("SELECT 1 FROM information_schema.columns WHERE table_schema LIKE 'ax\\_%' AND data_type = 'bytea'")).length === 0 && readFileSync(join(dir, 'areas', areaOf(FA), f.id, 'orig')).equals(jpeg));
        await fb.put({ name: 'other.jpg', bytes: jpeg });
        check('another owner asked for the file records with raw SQL is refused by Postgres', await codeOf(() => sdb.run(FB, `SELECT * FROM "${ownerSchema(FA)}".amberx_files`)) === DENIED && await codeOf(() => sdb.run(FA, `SELECT * FROM "${ownerSchema(FB)}".amberx_files`)) === DENIED
          && await codeOf(() => sdb.run(FB, `SELECT * FROM "${ownerSchema(FA)}".amberx_file_grants`)) === DENIED && await codeOf(() => sdb.run(FB, `DELETE FROM "${ownerSchema(FA)}".amberx_files`)) === DENIED && await codeOf(() => sandbox.pool.query(`SELECT * FROM "${ownerSchema(FA)}".amberx_files`)) === 'threw:42501');
        check('through the store another owner finds nothing', (await fb.get(f.id)) === null && (await fb.list()).length === 1 && (await fa.list()).length === 1);
        check('an owner reads its own file records under its own role', (await sdb.run(FA, 'SELECT name FROM amberx_files'))[0]?.name === 'photo.jpg');
        const u = await fa.usage();
        check('use is summed by Postgres per state', u.files === 1 && u.bytes === jpeg.length && u.trashBytes === 0 && u.total === jpeg.length);
        check('a bad record is refused by the table itself', await codeOf(() => sdb.files.write(FA, 'filePut', [JSON.stringify({ id: '../x', name: 'x', folder: '', mime: '', kind: 'other', size: 1, sha256: '', who: '', tags: [], state: 'ready', meta: {} }), ''])) === 'failed:23514'
          && await codeOf(() => sdb.files.write(FA, 'filePut', [JSON.stringify({ id: 'a'.repeat(26), name: 'x', folder: '', mime: '', kind: 'other', size: 1, sha256: '', who: '', tags: [], state: 'made-up', meta: {} }), ''])) === 'failed:23514');
        await fa.grant(f.id, FB, 'brett');
        check('a grant is a row in the owner\'s schema, and opens that one file', (await sandbox.rows(`SELECT grantee, who FROM "${ownerSchema(FA)}".amberx_file_grants`))[0]?.grantee === FB && (await fb.shared(FA).get(f.id)).name === 'photo.jpg');
        const t = await fa.put({ name: 'old.jpg', bytes: jpeg });
        await fa.delete(t.id);
        check('the trash is a state of the record, with its time', (await fa.usage()).trashFiles === 1 && (await sandbox.rows(`SELECT trashed_at FROM "${ownerSchema(FA)}".amberx_files WHERE id = $1`, [t.id]))[0]?.trashed_at instanceof Date);

        // uninstall: the records are in the backup, the bytes set aside; a restore brings both back
        const things = await sdb.uninstall(FA);
        const backup = (await sandbox.rows(`SELECT data FROM ${DB_ADMIN.schema}.backups WHERE owner = $1 ORDER BY id DESC LIMIT 1`, [FA]))[0]?.data;
        check('an uninstall backs the file records up with the rest, then the schema goes', things === 2 && backup?.amberx_files?.length === 2 && backup?.amberx_file_grants?.length === 1 && !(await schemas(sandbox)).includes(ownerSchema(FA)));
        check('and the bytes are set aside, not deleted', !existsSync(join(dir, 'areas', areaOf(FA))) && readdirSync(join(dir, 'retired')).length === 1);
        check('the other owner\'s files are as they were', (await fb.list()).length === 1 && await codeOf(() => fb.shared(FA).get(f.id)) !== 'ok');
        check('a restore brings the records, the grant and the bytes back together', (await sdb.restore(FA)) === 2 && (await fa.get(f.id))?.checksum === f.checksum && (await fa.list({ trash: true }))[0]?.id === t.id && (await fb.shared(FA).get(f.id)).id === f.id
          && readFileSync(join(dir, 'areas', areaOf(FA), f.id, 'orig')).equals(jpeg) && same(await files.admin.orphans(), { orphans: [], missing: [] }));

        // a schema made before files existed gets its tables when the set-up runs again
        await sandbox.admin.query(`DROP TABLE "${ownerSchema(PA)}".amberx_file_grants, "${ownerSchema(PA)}".amberx_files`);
        check('without its file tables an owner cannot keep a file', await codeOf(() => sdb.files.read(PA, 'filesAll', [])) !== 'ok');
        await sandbox.bootstrap();
        const late = await files.of(PA).put({ name: 'late.jpg', bytes: jpeg });
        check('the set-up run again gives every schema its file tables, and keeps what the others had', late.state === 'ready' && (await fa.list()).length === 1 && (await sdb.table(PA, 'exports').get('e1')) !== null && Number((await sandbox.rows(`SELECT ${DB_ADMIN.schema}.ready() AS v`))[0].v) === DB_SCHEMA_VERSION);
        files.dispose();
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }

    /* ---------------- the old console's database ---------------- */
    check('nothing in another database of the same Postgres was touched', (await fingerprint()) === otherBefore);
  } finally {
    for (const p of opened.reverse()) await p.end().catch(() => {});
    stop();
  }

  console.log(`db-walls: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
