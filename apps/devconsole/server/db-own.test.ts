/**
 * amberx-db@1, version 5: everything the console has is handed to the owner's own account, and nothing is lost.
 *
 * Run against a real Postgres 16 (the same way as `db-users.test.ts`: `AMBERX_WALLS_PG`, or a throwaway container):
 *
 *   npx -y tsx apps/devconsole/server/db-own.test.ts
 *
 * What is proved here, each against the real thing:
 *   - the hand-over (`amberx_admin.own`) is refused while the console is connected, for an id that is not an account
 *     id, and for an account that already has rows
 *   - after it every row the console had carries the owner account's id: the same count and the same contents in
 *     every table of every schema, timestamps included; no row is left under the console's id; what other users
 *     saved is the same to the byte
 *   - the console's own work, the owner's requests, raw statements, the admin's views (the VPS's tools) and a host
 *     that still says `console` all read and save the same rows as before
 *   - the first hub admin to sign in is given the owner account and sees the same desktop; a user sees none of it
 *   - a build in progress carries on: the row a step was on is the row the pipeline and the console keep changing
 *   - run again it hands over nothing and changes nothing; another account is refused
 *   - a row saved under the console's id afterwards is swept in by the next run, and one that clashes stops it
 *   - a table that does not read the same after as before stops the whole hand-over with nothing changed
 *   - uninstall, the backups from before, and their restore still work for the owner
 *   - the way back (`disown`) puts every row under the console's id again, the same to the byte, and the way back to
 *     the version before (`unuser`) does it by itself
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createAccounts, userIdOf, type Person } from '../../../framework/core/amberx-accounts';
import {
  AMBERX_WALL_SQL, AmberxDbError, DB_CONSOLE_USER, DB_SCHEMA_VERSION, bootstrapSql, createAmberxDb, ownerSchema,
  type AmberxDb, type AmberxSql, type DbMigration,
} from '../../../framework/core/amberx-db';

let passed = 0;
let failed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (process.env.WALLS_TRACE) console.error(`. ${name.slice(0, 90)}`);
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const flat = (v: unknown): unknown => (Array.isArray(v) ? v.map(flat) : v && typeof v === 'object' && !(v instanceof Date) ? Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, flat(x)])) : v);
const same = (a: unknown, b: unknown) => JSON.stringify(flat(a)) === JSON.stringify(flat(b));
const codeOf = async (fn: () => unknown): Promise<string> => {
  try { await fn(); return 'ok'; } catch (e) { return e instanceof AmberxDbError ? `${e.code}${e.sqlState ? `:${e.sqlState}` : ''}` : `threw:${String((e as any)?.code ?? (e as Error).message)}`; }
};
const tag = randomBytes(4).toString('hex');

async function main() {
  const pg: any = await import('pg');
  const { Pool } = pg.default ?? pg;

  let adminUrl = String(process.env.AMBERX_WALLS_PG ?? '').trim();
  let container = '';
  if (!adminUrl) {
    const port: number = await new Promise((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => done(p)); }); });
    container = `amberx-own-${tag}`;
    const secret = randomBytes(12).toString('hex');
    const run = spawnSync('docker', ['run', '-d', '--rm', '--name', container, '-e', `POSTGRES_PASSWORD=${secret}`, '-p', `127.0.0.1:${port}:5432`, 'postgres:16-alpine'], { encoding: 'utf8' });
    if (run.status !== 0) { console.error(`db-own: no AMBERX_WALLS_PG and docker could not start Postgres: ${(run.stderr ?? '').trim().split('\n').pop()}`); process.exit(1); }
    adminUrl = `postgresql://postgres:${secret}@127.0.0.1:${port}/postgres`;
  }
  const stop = () => { if (container) spawnSync('docker', ['rm', '-f', container], { encoding: 'utf8' }); };
  const at = (db: string, user?: string, password?: string) => { const u = new URL(adminUrl); u.pathname = `/${db}`; if (user) { u.username = user; u.password = password ?? ''; } return u.toString(); };
  const root = new Pool({ connectionString: adminUrl, max: 2 });
  root.on('error', () => {});
  for (let i = 0; ; i++) { try { await root.query('SELECT 1'); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 500)); } }
  const opened: any[] = [root];

  /** a database with its login; the console's pool can be closed and opened again, the way the installer stops and starts the container */
  const makeDatabase = async (name: string) => {
    const login = `${name}_login`;
    const password = randomBytes(12).toString('hex');
    await root.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}'`);
    await root.query(`CREATE DATABASE ${name} OWNER ${login}`);
    await root.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
    const admin = new Pool({ connectionString: at(name), max: 2 });
    admin.on('error', () => {});
    opened.push(admin);
    let pool: any = null;
    const start = () => { pool = new Pool({ connectionString: at(name, login, password), max: 3 }); pool.on('error', () => {}); opened.push(pool); };
    const halt = async () => {
      await pool.end().catch(() => {});
      for (let i = 0; i < 50; i++) { if (!(await admin.query('SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND usename = $1', [login])).rows.length) return; await new Promise((r) => setTimeout(r, 100)); }
    };
    start();
    const sql: AmberxSql = { query: (text, params) => pool.query(text, params as unknown[]), connect: () => pool.connect() };
    const rows = async (text: string, params: unknown[] = []): Promise<any[]> => (await admin.query(text, params)).rows;
    const one = async (text: string, params: unknown[] = []): Promise<any> => Object.values((await rows(text, params))[0] ?? {})[0];
    return { name, login, admin, sql, rows, one, start, halt, pool: () => pool, bootstrap: () => admin.query(bootstrapSql(login)) };
  };

  try {
    const d = await makeDatabase(`own_${tag}`);
    await d.bootstrap();

    let who: string | null = DB_CONSOLE_USER;
    const db = createAmberxDb({ sql: d.sql, user: () => who });
    await db.migrate();
    /** a host started later: it learns whose the console's rows are when it starts */
    const host = async (): Promise<AmberxDb> => { const x = createAmberxDb({ sql: d.sql, user: () => who }); await x.migrate(); return x; };

    const U1 = randomUUID();
    const U2 = randomUUID();
    const OWNER = randomUUID();
    const SHELL = 'plugins/amberx-shell';
    const BS = 'plugins/build-studio';
    const APP = 'apps/notes';
    const tasks: DbMigration[] = [{ version: 1, tables: [{ name: 'tasks', columns: [{ name: 'id', type: 'text', primary: true }, { name: 'title', type: 'text' }, { name: 'done', type: 'boolean' }] }] } as unknown as DbMigration];

    /* ---------------- what the console has today, and what two users have beside it ---------------- */
    await db.store(SHELL).set('desktop.json', { tiles: ['build-studio', 'rules', 'users'], dock: ['settings'] });
    await db.settings(SHELL).replace({ skin: 'soft-studio', theme: 'dark' });
    for (let i = 0; i < 40; i++) await db.table(BS, 'plans').put(`p${i}`, { id: `p${i}`, title: `plan ${i}`, state: i < 3 ? 'queued' : 'done', steps: [{ id: 's1', state: i === 0 ? 'running' : 'done' }] });
    await db.table(BS, 'queue').put('q', { order: ['p0', 'p1', 'p2'], running: 'p0' });
    for (let i = 0; i < 60; i++) await db.table(BS, 'archive').put(`a${i}`, { id: `a${i}`, log: 'x'.repeat(20_000 + i) });
    await db.table(BS, 'history').put('h1', { at: '2026-12-26T10:00:00Z', what: 'landed p9' });
    await db.settings(BS).set('cap', 4);
    await db.store(APP).set('notes/first.json', { text: 'the owner\'s note' });
    let tasksInstalled = true;
    try { await db.install(APP, { migrations: tasks }); await db.run(APP, 'INSERT INTO tasks (id, title, done) VALUES ($1, $2, $3)', ['t1', 'ship it', false]); } catch (e) { tasksInstalled = false; console.error(`(an app's own table could not be made here: ${(e as Error).message})`); }
    await db.files.write(APP, 'filePut', [JSON.stringify({ id: 'f'.repeat(26), name: 'photo.jpg', mime: 'image/jpeg', kind: 'image', size: 1234, state: 'ready' }), '']);
    await db.files.write(APP, 'grantPut', ['f'.repeat(26), BS, 'console']);
    db.offer(SHELL, { settings: { theme: { read: '*', write: [BS], check: () => true } } });
    await db.shared(BS, SHELL).set('theme', 'light');
    // an app the owner removed last week: its backup must still come back afterwards
    await db.table('apps/old', 'things').put('o1', { kept: true });
    await db.uninstall('apps/old');
    for (const [u, n] of [[U1, 'one'], [U2, 'two']] as const) {
      await db.for(u).table(BS, 'plans').put('p0', { of: n });
      await db.for(u).settings(SHELL).set('theme', n);
      await db.for(u).store(SHELL).set('desktop.json', { tiles: [n] });
      await db.for(u).table(APP, 'notes').put('n1', { of: n });
    }
    check('an app\'s own table was made for the test', tasksInstalled);

    const print = (user: string): Promise<any> => d.one('SELECT amberx_admin.fingerprint($1)', [user]);
    const everyRow = async (user: string): Promise<string[]> => {
      const out: string[] = [];
      for (const o of await d.rows('SELECT owner, schema_name FROM amberx_admin.owners ORDER BY owner')) {
        for (const t of await d.rows(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'user_id' WHERE n.nspname = $1 AND c.relkind = 'r' ORDER BY 1`, [o.schema_name])) {
          for (const r of await d.rows(`SELECT (to_jsonb(x) - 'user_id')::text AS j FROM "${o.schema_name}"."${t.relname}" x WHERE x.user_id = $1 ORDER BY 1`, [user])) out.push(`${o.owner} ${t.relname} ${r.j}`);
        }
      }
      return out;
    };
    const before = await print('console');
    const rowsBefore = await everyRow('console');
    const u1Before = await everyRow(U1);
    const u2Before = await everyRow(U2);
    const viewBefore = await d.rows('SELECT owner, tbl, id, data, updated_at FROM public.amberx_rows ORDER BY owner, tbl, id');
    const settingsViewBefore = await d.rows(`SELECT owner, key, value, updated_at FROM public.amberx_settings WHERE NOT (owner = $1 AND key = 'cap') ORDER BY owner, key`, [BS]);
    const docsViewBefore = await d.rows('SELECT owner, name, data, updated_at FROM public.amberx_docs ORDER BY owner, name');
    check('before: the console has rows in every kind of table, and the database says nobody owns them yet',
      before.rows === rowsBefore.length && before.rows > 100 && Object.keys(before.tables).length >= 9 && before.backups === 1 && await db.ownerAccount() === null && await d.one('SELECT amberx_admin.console_user()') === 'console',
      JSON.stringify({ rows: before.rows, tables: Object.keys(before.tables), backups: before.backups }));

    /* ---------------- what the hand-over refuses ---------------- */
    check('the console is still connected: the hand-over is refused and nothing changes', await codeOf(() => d.admin.query('SELECT amberx_admin.own($1)', [OWNER])) === 'threw:55006' && same(await print('console'), before));
    check('the console\'s login cannot run it at all', /^threw:42501/.test(await codeOf(() => d.pool().query('SELECT amberx_admin.own($1, true)', [OWNER]))) && /^threw:42501/.test(await codeOf(() => d.pool().query('SELECT amberx_admin.disown(true)'))) && /^threw:42501/.test(await codeOf(() => d.pool().query('SELECT amberx_admin.fingerprint($1)', ['console']))));
    await d.halt();
    check('an id that is not an account id, and the console\'s own, are refused', await codeOf(() => d.admin.query('SELECT amberx_admin.own($1)', ['not an id'])) === 'threw:22023' && await codeOf(() => d.admin.query('SELECT amberx_admin.own($1)', ['console'])) === 'threw:22023');
    check('an account that already has rows of its own is refused', await codeOf(() => d.admin.query('SELECT amberx_admin.own($1)', [U1])) === 'threw:55000' && same(await print('console'), before) && same(await everyRow(U1), u1Before));

    /* ---------------- the hand-over ---------------- */
    const t0 = Date.now();
    const moved = await d.one('SELECT amberx_admin.own($1)', [OWNER]);
    const took = Date.now() - t0;
    const after = await print(OWNER);
    check('the hand-over answers the account, how many rows and tables, and the backups it took along', moved.account === OWNER && moved.already === false && moved.rows === before.rows && moved.tables === Object.keys(before.tables).length && moved.backups === 1, JSON.stringify(moved));
    check('after: the owner account has the same count and the same contents in every table (timestamps included)', after.rows === before.rows && after.sum === before.sum && same(after.tables, before.tables), JSON.stringify({ before: before.rows, after: after.rows }));
    check('read row by row, not one differs', same(await everyRow(OWNER), rowsBefore));
    check('nothing is left under the console\'s id', (await print('console')).rows === 0 && (await print('console')).backups === 0);
    check('what the two users saved is the same to the byte', same(await everyRow(U1), u1Before) && same(await everyRow(U2), u2Before));
    check('no table lost the wall, and the file grants point at the files again', (await d.rows(AMBERX_WALL_SQL.unwalled)).length === 0 && (await d.rows(`SELECT 1 FROM pg_constraint WHERE conname = 'amberx_file_grants_file_fkey' AND conrelid = '"${ownerSchema(APP)}".amberx_file_grants'::regclass`)).length === 1);
    check('the database says whose it all is', await d.one('SELECT amberx_admin.console_user()') === OWNER && (await d.one('SELECT amberx_admin.owned()')).account === OWNER && (await d.one('SELECT amberx_admin.owned()')).rows === before.rows);
    if (process.env.WALLS_TRACE) console.error(`(the hand-over of ${before.rows} rows took ${took} ms)`);

    /* ---------------- the console starts again: the same desktop, the same rows ---------------- */
    d.start();
    // the host that was running before says `console` and has not been told anything: the stores still answer
    check('a host that still says console reads the same rows through the stores', same(await db.store(SHELL).value('desktop.json'), { tiles: ['build-studio', 'rules', 'users'], dock: ['settings'] }) && (await db.table(BS, 'plans').ids()).length === 40 && await db.settings(BS).get('cap') === 4);
    const now = await host();
    const owned = await now.ownerAccount();
    check('a host started now is told the owner account', owned?.account === OWNER && owned.rows === before.rows);
    check('the desktop, the settings, the plans, the queue, the history and the archive are all there', same(await now.store(SHELL).value('desktop.json'), { tiles: ['build-studio', 'rules', 'users'], dock: ['settings'] }) && same(await now.settings(SHELL).all(), { skin: 'soft-studio', theme: 'light' })
      && (await now.table(BS, 'plans').ids()).length === 40 && same(await now.table(BS, 'queue').get('q'), { order: ['p0', 'p1', 'p2'], running: 'p0' }) && (await now.table(BS, 'archive').ids()).length === 60 && ((await now.table(BS, 'archive').get('a59')) as any).log.length === 20_059 && same(await now.table(BS, 'history').get('h1'), { at: '2026-12-26T10:00:00Z', what: 'landed p9' }));
    check('the file record, its grant and the change log are the owner\'s', (await now.files.read(APP, 'fileGet', ['f'.repeat(26)])).length === 1 && (await now.files.read(APP, 'grantsOf', [])).length === 1 && (await now.changes(SHELL)).length === 1);
    check('raw statements on an app\'s own table read and save the owner\'s rows', !tasksInstalled || (same((await now.run(APP, 'SELECT id, title FROM tasks')), [{ id: 't1', title: 'ship it' }]) && await codeOf(() => now.run(APP, 'INSERT INTO tasks (id, title, done) VALUES ($1, $2, $3)', ['t2', 'after', true])) === 'ok' && (await d.rows(`SELECT user_id FROM "${ownerSchema(APP)}".tasks ORDER BY id`)).every((r) => r.user_id === OWNER)));
    check('what the console saves now is the owner account\'s, never the console id\'s', await (async () => { await now.table(BS, 'plans').put('p-new', { title: 'made after' }); await now.settings(BS).set('cap', 5); await now.store(SHELL).set('dock.json', { pinned: 1 }); return (await print('console')).rows === 0 && (await d.rows(`SELECT user_id FROM "${ownerSchema(BS)}".amberx_rows WHERE id = 'p-new'`))[0]?.user_id === OWNER; })());
    check('the server\'s housekeeping still calls those rows the console\'s, once', same(await now.users(BS), [U1, U2, DB_CONSOLE_USER].sort()) && same(await db.for(OWNER).table(BS, 'queue').get('q'), { order: ['p0', 'p1', 'p2'], running: 'p0' }));
    check('a user still reads only their own, and nothing of the owner\'s', same(await now.for(U1).table(BS, 'plans').ids(), ['p0']) && same(await now.for(U1).table(BS, 'plans').get('p0'), { of: 'one' }) && await now.for(U2).store(APP).value('notes/first.json', 'nothing') === 'nothing' && await now.for(U1).settings(SHELL).get('theme') === 'one');
    check('nobody asking still gets nothing', await (async () => { const was = who; who = null; try { return await codeOf(() => now.table(BS, 'plans').get('p0')); } finally { who = was; } })() === 'refused');

    /* ---------------- the VPS's tools and a build in progress ---------------- */
    const settingsView = await d.rows(`SELECT owner, key, value, updated_at FROM public.amberx_settings WHERE NOT (owner = $1 AND key = 'cap') ORDER BY owner, key`, [BS]);
    const docsView = await d.rows(`SELECT owner, name, data, updated_at FROM public.amberx_docs WHERE name <> 'dock.json' ORDER BY owner, name`);
    const viewAfter = await d.rows(`SELECT owner, tbl, id, data, updated_at FROM public.amberx_rows WHERE id <> 'p-new' ORDER BY owner, tbl, id`);
    check('the admin\'s views (the landing tick, the sandbox gate) show the same rows as before', same(viewAfter, viewBefore) && same(settingsView, settingsViewBefore) && same(docsView, docsViewBefore), JSON.stringify({ rows: [viewBefore.length, viewAfter.length], settings: [settingsViewBefore.length, settingsView.length], docs: [docsViewBefore.length, docsView.length] }));
    await d.admin.query(`UPDATE public.amberx_rows SET data = jsonb_set(data, '{steps,0,state}', '"landing"') WHERE owner = $1 AND tbl = 'plans' AND id = 'p0'`, [BS]);
    await d.admin.query(`INSERT INTO public.amberx_rows (owner, tbl, id, data) VALUES ($1, 'runs', 'r1', '{"step":"s1","pass":1}')`, [BS]);
    check('a build in progress: what the pipeline writes through the views is what the console reads next', ((await now.table(BS, 'plans').get('p0')) as any).steps[0].state === 'landing' && same(await now.table(BS, 'runs').get('r1'), { step: 's1', pass: 1 }) && (await print('console')).rows === 0);
    await now.table(BS, 'plans').put('p0', { id: 'p0', title: 'plan 0', state: 'done', steps: [{ id: 's1', state: 'done' }] });
    await now.table(BS, 'queue').put('q', { order: ['p1', 'p2'], running: 'p1' });
    await d.admin.query(`DELETE FROM public.amberx_rows WHERE owner = $1 AND tbl = 'runs' AND id = 'r1'`, [BS]);
    check('and it finishes: the step is done, the queue moved on, the run is cleared, for the views and the console alike', (await d.rows(`SELECT data FROM public.amberx_rows WHERE owner = $1 AND tbl = 'plans' AND id = 'p0'`, [BS]))[0].data.state === 'done' && same(await now.table(BS, 'queue').get('q'), { order: ['p1', 'p2'], running: 'p1' }) && await now.table(BS, 'runs').get('r1', 'gone') === 'gone');
    check('the user\'s plan of the same id was never touched by any of it', same(await now.for(U1).table(BS, 'plans').get('p0'), { of: 'one' }));

    /* ---------------- Brett signs in the same way as before ---------------- */
    const accounts = createAccounts({ store: () => now.store(SHELL), owner: () => owned?.account ?? '', cacheMs: 0 });
    const sam = await accounts.person({ username: 'sam', role: 'user' });
    const brett = await accounts.person({ username: 'brett', role: 'admin' });
    check('the first hub admin to sign in is given the account everything was handed to, not a new one', brett?.account === OWNER && brett.role === 'owner' && sam !== null && sam.account !== OWNER);
    check('the accounts themselves are rows of the owner account', (await d.rows(`SELECT DISTINCT user_id FROM "${ownerSchema(SHELL)}".amberx_rows WHERE tbl = 'accounts'`)).map((r) => r.user_id).join() === OWNER);
    const asPerson = async <T>(p: Person | null, fn: () => Promise<T>): Promise<T> => { const was = who; who = userIdOf(p); try { return await fn(); } finally { who = was; } };
    check('signed in, he sees the same desktop, settings, plans and archive as before', await asPerson(brett, async () => same(await now.store(SHELL).value('desktop.json'), { tiles: ['build-studio', 'rules', 'users'], dock: ['settings'] }) && await now.settings(SHELL).get('skin') === 'soft-studio' && (await now.table(BS, 'plans').ids()).length === 41 && (await now.table(BS, 'archive').ids()).length === 60));
    check('a user who signs in sees none of it', await asPerson(sam, async () => await now.store(SHELL).value('desktop.json', 'nothing') === 'nothing' && (await now.table(BS, 'plans').ids()).length === 0 && (await now.table(SHELL, 'accounts').ids()).length === 0));
    check('demoted on the hub, the holder of the owner account gets nothing: not a user\'s view of it, not the rows', (await accounts.person({ username: 'brett', role: 'user' })) === null && await asPerson(null, () => codeOf(() => now.table(BS, 'plans').ids())) === 'refused');

    /* ---------------- run again: nothing changes ---------------- */
    const steady = await print(OWNER);
    const metaWas = await d.one('SELECT amberx_admin.owned()');
    await d.halt();
    const again = await d.one('SELECT amberx_admin.own()');
    const againNamed = await d.one('SELECT amberx_admin.own($1)', [OWNER]);
    check('run again, with or without the account named: nothing is handed over and nothing changes', again.already === true && again.account === OWNER && again.rows === 0 && again.tables === 0 && againNamed.rows === 0 && same(await print(OWNER), steady) && same(await d.one('SELECT amberx_admin.owned()'), metaWas));
    check('run again with the console connected and forced, it holds no table: a read in the middle is not kept waiting', await (async () => {
      d.start();
      const c = await d.pool().connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT * FROM "${ownerSchema(BS)}".amberx_do('rowPut', 'console', $1, 'plans', 'p-held', '{}')`, [BS]);
        const r = await Promise.race([d.admin.query('SELECT amberx_admin.own(NULL, true) AS o').then((x: any) => x.rows[0].o), new Promise((done) => setTimeout(() => done('waited'), 4000))]);
        await c.query('ROLLBACK');
        return r !== 'waited' && (r as any).rows === 0;
      } finally { c.release(); await d.halt(); }
    })());
    check('another account is refused once there is an owner', await codeOf(() => d.admin.query('SELECT amberx_admin.own($1)', [randomUUID()])) === 'threw:55000' && same(await print(OWNER), steady));

    /* ---------------- rows saved under the console's id afterwards ---------------- */
    await d.admin.query(`INSERT INTO "${ownerSchema(BS)}".amberx_rows (owner, tbl, id, data, user_id) VALUES ($1, 'plans', 'p-late', '{"late":true}', 'console')`, [BS]);
    const swept = await d.one('SELECT amberx_admin.own()');
    check('a row saved under the console\'s id after the hand-over is swept in by the next run', swept.rows === 1 && (await print('console')).rows === 0 && (await print(OWNER)).rows === steady.rows + 1 && (await d.one('SELECT amberx_admin.owned()')).swept === 1);
    await d.admin.query(`INSERT INTO "${ownerSchema(BS)}".amberx_rows (owner, tbl, id, data, user_id) VALUES ($1, 'plans', 'p1', '{"clash":true}', 'console')`, [BS]);
    const withClash = await print(OWNER);
    check('one that has a twin under the owner stops the run, and nothing is changed', await codeOf(() => d.admin.query('SELECT amberx_admin.own()')) === 'threw:23505' && (await print('console')).rows === 1 && same(await print(OWNER), withClash));
    await d.admin.query(`DELETE FROM "${ownerSchema(BS)}".amberx_rows WHERE user_id = 'console'`);

    /* ---------------- uninstall, the backup from before, restore ---------------- */
    d.start();
    const live = await host();
    check('the backup of an app removed before the hand-over still comes back for the owner', await live.restore('apps/old') === 1 && same(await live.table('apps/old', 'things').get('o1'), { kept: true }) && (await d.rows(`SELECT user_id FROM "${ownerSchema('apps/old')}".amberx_rows`))[0].user_id === OWNER);
    check('the owner\'s uninstall removes the schema when nobody else has anything in it, and only the owner\'s rows when somebody has', await (async () => {
      await live.uninstall('apps/old');
      const goneWhole = !(await live.owners()).includes('apps/old');
      await live.uninstall(APP);
      return goneWhole && (await live.owners()).includes(APP) && same(await live.for(U1).table(APP, 'notes').get('n1'), { of: 'one' }) && await live.store(APP).value('notes/first.json', 'gone') === 'gone';
    })());
    check('and the owner\'s restore brings it back', await codeOf(() => live.restore(APP, { migrations: tasks })) === 'ok' && same(await live.store(APP).value('notes/first.json'), { text: 'the owner\'s note' }) && (await live.files.read(APP, 'fileGet', ['f'.repeat(26)])).length === 1);

    /* ---------------- a table that does not read the same stops everything ---------------- */
    const e = await makeDatabase(`own2_${tag}`);
    await e.bootstrap();
    const edb = createAmberxDb({ sql: e.sql });
    await edb.migrate();
    for (let i = 0; i < 20; i++) await edb.table(BS, 'plans').put(`p${i}`, { i });
    await edb.settings(SHELL).set('theme', 'dark');
    await e.admin.query(`CREATE FUNCTION public.spoil() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = 'p7' THEN NEW.data := '{"spoiled":true}'::jsonb; END IF; RETURN NEW; END $$`);
    await e.admin.query(`CREATE TRIGGER spoil BEFORE UPDATE ON "${ownerSchema(BS)}".amberx_rows FOR EACH ROW EXECUTE FUNCTION public.spoil()`);
    const eBefore = await e.one('SELECT amberx_admin.fingerprint($1)', ['console']);
    await e.halt();
    const spoiled = await codeOf(() => e.admin.query('SELECT amberx_admin.own($1)', [OWNER]));
    check('a row that changes on the way stops the hand-over: every table is as it was, and nobody owns anything', /^threw:/.test(spoiled) && same(await e.one('SELECT amberx_admin.fingerprint($1)', ['console']), eBefore) && (await e.one('SELECT amberx_admin.fingerprint($1)', [OWNER])).rows === 0 && await e.one('SELECT amberx_admin.owned()') === null, spoiled);
    await e.admin.query(`DROP TRIGGER spoil ON "${ownerSchema(BS)}".amberx_rows`);
    const made = await e.one('SELECT amberx_admin.own()');
    check('with no account named, the hand-over makes the owner account\'s id itself', /^[0-9a-f-]{36}$/.test(made.account) && made.rows === eBefore.rows && (await e.one('SELECT amberx_admin.fingerprint($1)', [made.account])).sum === eBefore.sum);

    /* ---------------- the way back ---------------- */
    const back = await e.one('SELECT amberx_admin.disown()');
    check('the way back: every row carries the console\'s id again, the same to the byte, and nobody owns the database', back.account === made.account && back.rows === eBefore.rows && same(await e.one('SELECT amberx_admin.fingerprint($1)', ['console']), eBefore) && await e.one('SELECT amberx_admin.owned()') === null && await e.one('SELECT amberx_admin.console_user()') === 'console');
    check('the way back run again changes nothing', await e.one('SELECT amberx_admin.disown()') === null && same(await e.one('SELECT amberx_admin.fingerprint($1)', ['console']), eBefore));
    e.start();
    check('a console started after the way back reads its rows as before', await (async () => { const x = createAmberxDb({ sql: e.sql }); await x.migrate(); return (await x.table(BS, 'plans').ids()).length === 20 && await x.settings(SHELL).get('theme') === 'dark' && await x.ownerAccount() === null; })());
    await e.halt();
    const second = await e.one('SELECT amberx_admin.own($1)', [OWNER]);
    check('and forward again, to an account named this time', second.account === OWNER && second.rows === eBefore.rows && (await e.one('SELECT amberx_admin.fingerprint($1)', [OWNER])).sum === eBefore.sum);

    const v3 = await e.one('SELECT amberx_admin.unuser()');
    check('the way back to the version before hands the rows back by itself: they are all there, with no user id', v3.otherUsers === 0 && await e.one('SELECT amberx_admin.ready()') === 3 && Number(await e.one(`SELECT count(*) FROM "${ownerSchema(BS)}".amberx_rows`)) === 20 && await e.one('SELECT amberx_admin.owned()') === null
      && (await e.rows(`SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'amberx_rows' AND column_name = 'user_id'`, [ownerSchema(BS)])).length === 0);
    await e.bootstrap();
    e.start();
    check(`and the set-up run again is version ${DB_SCHEMA_VERSION} with the rows the console's, ready to be handed over again`, DB_SCHEMA_VERSION === 5 && await (async () => { const x = createAmberxDb({ sql: e.sql }); await x.migrate(); return (await x.table(BS, 'plans').ids()).length === 20; })() && same((await e.one('SELECT amberx_admin.fingerprint($1)', ['console'])).rows, eBefore.rows));
  } finally {
    for (const p of opened.reverse()) await p.end().catch(() => {});
    stop();
  }

  console.log(`db-own: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
