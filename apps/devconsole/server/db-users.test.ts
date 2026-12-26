/**
 * amberx-db@1, version 4: every user's rows walled off from every other user's, by Postgres itself.
 *
 * Run against a real Postgres 16 (the same way as `db-walls.test.ts`: `AMBERX_WALLS_PG`, or a throwaway container):
 *
 *   npx -y tsx apps/devconsole/server/db-users.test.ts
 *
 * What is proved here, each against the real thing:
 *   - every table of every owner's schema carries the user id, has row level security on and forced, and has the
 *     user id in every key and every index
 *   - two users and the console in the same schema, the same table and the same row id: each reads, lists, changes
 *     and deletes its own and never another's, through the stores and with raw SQL that names no user at all
 *   - a statement that names nobody gets nothing: no rows read, no row saved
 *   - a row cannot be written under, or moved to, another user's id, and who is asking cannot be changed from inside
 *     a statement
 *   - the table's owner is held by the same rule (forced), and a pooled connection never carries a user to the next
 *   - uninstalling for one user removes that user's rows only, backs them up and brings them back; nobody else's row
 *     changes by a byte; the schema goes only with the console's own uninstall when nobody else has anything in it
 *   - a database set up as the version before (3) comes through the set-up with every row, as the console's
 *   - the way back to the first version carries the console's rows and keeps the others in the backups
 *   - a host does not start on a database where a table lost the wall
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AMBERX_WALL_SQL, AmberxDbError, DB_ADMIN, DB_CONSOLE_USER, DB_SCHEMA_VERSION, DB_USER_COLUMN, DB_USER_SETTING, bootstrapSql, createAmberxDb, ownerSchema, wallOpen,
  type AmberxSql, type DbMigration,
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
const here = dirname(fileURLToPath(import.meta.url));

async function main() {
  const pg: any = await import('pg');
  const { Pool } = pg.default ?? pg;

  let adminUrl = String(process.env.AMBERX_WALLS_PG ?? '').trim();
  let container = '';
  if (!adminUrl) {
    const port: number = await new Promise((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => done(p)); }); });
    container = `amberx-users-${tag}`;
    const secret = randomBytes(12).toString('hex');
    const run = spawnSync('docker', ['run', '-d', '--rm', '--name', container, '-e', `POSTGRES_PASSWORD=${secret}`, '-p', `127.0.0.1:${port}:5432`, 'postgres:16-alpine'], { encoding: 'utf8' });
    if (run.status !== 0) { console.error(`db-users: no AMBERX_WALLS_PG and docker could not start Postgres: ${(run.stderr ?? '').trim().split('\n').pop()}`); process.exit(1); }
    adminUrl = `postgresql://postgres:${secret}@127.0.0.1:${port}/postgres`;
  }
  const stop = () => { if (container) spawnSync('docker', ['rm', '-f', container], { encoding: 'utf8' }); };
  const at = (db: string, user?: string, password?: string) => { const u = new URL(adminUrl); u.pathname = `/${db}`; if (user) { u.username = user; u.password = password ?? ''; } return u.toString(); };
  const root = new Pool({ connectionString: adminUrl, max: 2 });
  root.on('error', () => {});
  for (let i = 0; ; i++) { try { await root.query('SELECT 1'); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 500)); } }
  const opened: any[] = [root];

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
    return { name, login, admin, pool, sql, rows, bootstrap: () => admin.query(bootstrapSql(login)) };
  };

  try {
    const d = await makeDatabase(`users_${tag}`);
    await d.bootstrap();

    // who is asking is carried the way the host carries it: one variable per "request" here, set by the test
    let who: string | null = DB_CONSOLE_USER;
    const db = createAmberxDb({ sql: d.sql, user: () => who });
    await db.migrate();
    const as = async <T>(user: string | null, fn: () => Promise<T>): Promise<T> => { const was = who; who = user; try { return await fn(); } finally { who = was; } };

    const U1 = randomUUID();
    const U2 = randomUUID();
    const console_ = db.for(DB_CONSOLE_USER);
    const u1 = db.for(U1);
    const u2 = db.for(U2);
    const A = 'apps/notes';
    const P = 'plugins/notes-export';
    const sA = ownerSchema(A);

    check(`the database is set up as version ${DB_SCHEMA_VERSION}, and no table is without the wall between users`, DB_SCHEMA_VERSION === 4 && (await d.rows(AMBERX_WALL_SQL.unwalled)).length === 0);

    /* ---------------- the same schema, table and row id under three users ---------------- */
    for (const [x, name] of [[console_, 'console'], [u1, 'one'], [u2, 'two']] as const) {
      await x.table(A, 'notes').put('n1', { of: name });
      await x.settings(A).set('theme', name);
      await x.store(A).set('desk/layout.json', { of: name });
      await x.table(P, 'exports').put('e1', { of: name });
    }
    await u1.table(A, 'notes').put('only-one', { secret: 'of one' });
    check('the same table and row id under three users: each reads its own', same(await console_.table(A, 'notes').get('n1'), { of: 'console' }) && same(await u1.table(A, 'notes').get('n1'), { of: 'one' }) && same(await u2.table(A, 'notes').get('n1'), { of: 'two' }));
    check('settings and saved documents are apart the same way', await u1.settings(A).get('theme') === 'one' && await u2.settings(A).get('theme') === 'two' && await console_.settings(A).get('theme') === 'console' && same(await u2.store(A).value('desk/layout.json'), { of: 'two' }) && same(await console_.store(A).value('desk/layout.json'), { of: 'console' }));
    check('a list shows a user only its own rows', same(await u1.table(A, 'notes').ids(), ['n1', 'only-one']) && same(await u2.table(A, 'notes').ids(), ['n1']) && same(await console_.table(A, 'notes').ids(), ['n1']) && !(await u2.keys(A)).some((k) => k.includes('only-one')));
    check('a row another user has is simply not there', await u2.table(A, 'notes').get('only-one', 'nothing') === 'nothing' && await console_.table(A, 'notes').get('only-one', 'nothing') === 'nothing');
    await u2.table(A, 'notes').delete('only-one');
    await u2.settings(A).clear();
    check('deleting and clearing reach only one\'s own', same(await u1.table(A, 'notes').get('only-one'), { secret: 'of one' }) && await u1.settings(A).get('theme') === 'one' && await u2.settings(A).get('theme', 'gone') === 'gone');
    await u2.settings(A).replace({ theme: 'two', size: 2 });
    check('replacing all settings replaces one\'s own', same(await u2.settings(A).all(), { theme: 'two', size: 2 }) && same(await u1.settings(A).all(), { theme: 'one' }) && same(await console_.settings(A).all(), { theme: 'console' }));
    check('the user the host names is the one every call is for', await as(U1, () => db.table(A, 'notes').get('n1')).then((v) => same(v, { of: 'one' })) && await as(U2, () => db.table(A, 'notes').get('n1')).then((v) => same(v, { of: 'two' })) && db.user() === DB_CONSOLE_USER);
    check('every user that has rows under an owner is listed for the server\'s housekeeping', same(await db.users(A), [U1, U2, DB_CONSOLE_USER].sort()) && same(await db.users('apps/nobody'), []));

    /* ---------------- a statement that names nobody ---------------- */
    check('nobody asking: the layer sends nothing and says so', await as(null, () => codeOf(() => db.table(A, 'notes').get('n1'))) === 'refused' && await as(null, () => codeOf(() => db.table(A, 'notes').put('x', {}))) === 'refused' && await as(null, () => codeOf(() => db.run(A, 'SELECT * FROM amberx_rows'))) === 'refused' && await as('', () => codeOf(() => db.settings(A).all())) === 'refused' && await as('no such; user', () => codeOf(() => db.settings(A).all())) === 'refused' && await codeOf(() => db.for('')) === 'refused');
    check('the schema\'s own function refuses a call that names nobody', await codeOf(() => d.pool.query(`SELECT * FROM "${sA}".amberx_do('rowsOf', NULL, $1)`, [A])) === 'threw:42501' && await codeOf(() => d.pool.query(`SELECT * FROM "${sA}".amberx_do('rowsOf', '', $1)`, [A])) === 'threw:42501' && await codeOf(() => d.pool.query(AMBERX_WALL_SQL.run, [A, 'rowsOf', false, null, A, null, null, null])) === 'threw:42501');
    const roleA = (await d.rows(`SELECT role_name FROM ${DB_ADMIN.schema}.owners WHERE owner = $1`, [A]))[0].role_name as string;
    {
      // the owner's role taken by hand, the way the layer takes it, but without saying who is asking
      const c = await d.pool.connect();
      const bare = async (text: string, params: unknown[] = []): Promise<{ rows: any[]; code: string }> => {
        await c.query(`BEGIN; SET LOCAL ROLE "${roleA}"; SET LOCAL search_path = "${sA}"`);
        try { const r = await c.query(text, params); return { rows: r.rows, code: 'ok' }; } catch (e) { return { rows: [], code: String((e as any).code) }; } finally { await c.query('ROLLBACK'); }
      };
      const all = await bare('SELECT * FROM amberx_rows');
      const count = await bare('SELECT count(*)::int AS n FROM amberx_settings');
      const put = await bare("INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ($1, 'notes', 'stray', '{}')", [A]);
      const upd = await bare("UPDATE amberx_rows SET data = '{\"hit\":true}' RETURNING id");
      const del = await bare('DELETE FROM amberx_rows RETURNING id');
      check('a query that forgets the user returns nothing instead of everybody\'s rows', all.code === 'ok' && all.rows.length === 0 && count.rows[0].n === 0);
      check('and saves, changes and deletes nothing', put.code !== 'ok' && upd.rows.length === 0 && del.rows.length === 0 && (await d.rows(`SELECT count(*)::int AS n FROM "${sA}".amberx_rows`))[0].n === 4);
      // a connection that carried a user once holds an empty setting afterwards, not a missing one: still nobody
      await c.query(wallOpen(sA, roleA, U1)); await c.query('COMMIT');
      const after = await bare('SELECT * FROM amberx_rows');
      const left = (await c.query(`SELECT current_setting('${DB_USER_SETTING}', true) AS u`)).rows[0].u;
      check('a connection that served one user shows the next statement nothing of that user', after.rows.length === 0 && (left === '' || left === null), JSON.stringify(left));
      c.release();
    }

    /* ---------------- raw SQL that never names the user ---------------- */
    check('raw SQL with no user in it sees only the asking user\'s rows', same(await u1.run(A, 'SELECT id FROM amberx_rows ORDER BY id'), [{ id: 'n1' }, { id: 'only-one' }]) && same(await u2.run(A, 'SELECT id, data FROM amberx_rows'), [{ id: 'n1', data: { of: 'two' } }]) && same(await u2.run(A, `SELECT count(*)::int AS n FROM "${sA}".amberx_rows`), [{ n: 1 }]));
    await u2.run(A, "UPDATE amberx_rows SET data = data || '{\"touched\":true}'");
    check('an UPDATE with no WHERE changes only the asking user\'s rows', same(await u2.table(A, 'notes').get('n1'), { of: 'two', touched: true }) && same(await u1.table(A, 'notes').get('n1'), { of: 'one' }) && same(await console_.table(A, 'notes').get('n1'), { of: 'console' }));
    await u2.run(A, 'INSERT INTO amberx_rows (owner, tbl, id, data) VALUES ($1, $2, $3, $4::jsonb)', [A, 'notes', 'raw', '{}']);
    check('a row saved without naming a user is the asking user\'s', same(await d.rows(`SELECT ${DB_USER_COLUMN} FROM "${sA}".amberx_rows WHERE id = 'raw'`), [{ user_id: U2 }]));
    await u2.run(A, 'DELETE FROM amberx_rows WHERE id <> $1', ['n1']);
    check('a DELETE that matches everybody\'s rows removes only the asking user\'s', same(await u2.table(A, 'notes').ids(), ['n1']) && same(await u1.table(A, 'notes').ids(), ['n1', 'only-one']));
    check('a row cannot be saved under another user\'s id, or moved to one', await codeOf(() => u2.run(A, `INSERT INTO amberx_rows (owner, tbl, id, data, ${DB_USER_COLUMN}) VALUES ($1, 'notes', 'planted', '{}', $2)`, [A, U1])) === 'failed:42501' && await codeOf(() => u2.run(A, `UPDATE amberx_rows SET ${DB_USER_COLUMN} = $1`, [U1])) === 'failed:42501' && await codeOf(() => u2.run(A, `INSERT INTO amberx_rows (owner, tbl, id, data, ${DB_USER_COLUMN}) VALUES ($1, 'notes', 'planted', '{}', 'not a user id')`, [A])) !== 'ok' && (await u1.table(A, 'notes').get('planted', null)) === null);
    check('who is asking cannot be changed from inside a statement', await codeOf(() => u2.run(A, `SELECT set_config('${DB_USER_SETTING}', $1, true)`, [U1])) === 'failed:42501' && await codeOf(() => u2.run(A, `SET LOCAL ${DB_USER_SETTING} = '${U1}'`)) === 'invalid' && await codeOf(() => u2.run(A, `SELECT 1; SET LOCAL ${DB_USER_SETTING} = '${U1}'`)) === 'invalid' && await codeOf(() => u2.run(A, `WITH x AS (SELECT set_config('${DB_USER_SETTING}', '${U1}', true) AS was) SELECT r.id FROM x, amberx_rows r`)) === 'failed:42501');
    check('one user\'s raw SQL still cannot reach another app\'s schema', await codeOf(() => u1.run(A, `SELECT * FROM "${ownerSchema(P)}".amberx_rows`)) === 'failed:42501');

    /* ---------------- real tables an owner declares ---------------- */
    const migrations: DbMigration[] = [
      { version: 1, tables: [{ name: 'messages', columns: [{ name: 'id', type: 'text', notNull: true }, { name: 'room', type: 'text', notNull: true }], primaryKey: ['id'] }, { name: 'log', columns: [{ name: 'line', type: 'text' }] }], indexes: [{ table: 'messages', columns: ['room'] }, { table: 'messages', columns: ['room', 'id'], unique: true }] },
    ];
    await console_.install(A, { migrations });
    for (const [x, room] of [[console_, 'c'], [u1, 'r1'], [u2, 'r2']] as const) { await x.run(A, 'INSERT INTO messages (id, room) VALUES ($1, $2)', ['m1', room]); await x.run(A, 'INSERT INTO log (line) VALUES ($1)', [room]); }
    check('an owner\'s own tables hold the same row id once per user, and each sees its own', same(await u1.run(A, 'SELECT id, room FROM messages'), [{ id: 'm1', room: 'r1' }]) && same(await u2.run(A, 'SELECT line FROM log'), [{ line: 'r2' }]) && same(await console_.run(A, 'SELECT count(*)::int AS n FROM messages'), [{ n: 1 }]) && (await d.rows(`SELECT count(*)::int AS n FROM "${sA}".messages`))[0].n === 3);
    check('the same id twice for one user is still refused', await codeOf(() => u1.run(A, 'INSERT INTO messages (id, room) VALUES ($1, $2)', ['m1', 'again'])) === 'failed:23505');
    check('a migration cannot name the user id column itself', await codeOf(() => console_.install('plugins/bad', { migrations: [{ version: 1, tables: [{ name: 't', columns: [{ name: DB_USER_COLUMN, type: 'text' }] }] }] })) === 'invalid');
    {
      // the table's owner (the schema's own role owns the tables it declared) is held by the same rule: forced
      const c = await d.pool.connect();
      await c.query(`BEGIN; SET LOCAL ROLE "${roleA}"; SET LOCAL search_path = "${sA}"`);
      const n = (await c.query('SELECT count(*)::int AS n FROM messages')).rows[0].n;
      const owner = (await c.query("SELECT pg_get_userbyid(relowner) = current_user AS mine FROM pg_class WHERE oid = 'messages'::regclass")).rows[0].mine;
      await c.query('ROLLBACK');
      c.release();
      check('row level security is forced: the table\'s own owner gets nothing without a user', owner === true && n === 0);
    }

    /* ---------------- what Postgres holds, read from its own catalogs ---------------- */
    const catalog = await d.rows(`
      SELECT n.nspname || '.' || c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
        EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = '${DB_USER_COLUMN}' AND a.attnotnull) AS col,
        (SELECT count(*)::int FROM pg_index x WHERE x.indrelid = c.oid) AS indexes,
        (SELECT count(*)::int FROM pg_index x WHERE x.indrelid = c.oid AND x.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = '${DB_USER_COLUMN}')) AS led,
        (SELECT count(*)::int FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype IN ('p', 'u', 'f') AND NOT (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = '${DB_USER_COLUMN}') = ANY (k.conkey)) AS keys_without,
        (SELECT string_agg(p.polname || ':' || p.polcmd::text || ':' || pg_get_expr(p.polqual, p.polrelid), ' | ' ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname LIKE 'ax\\_%' AND c.relkind = 'r' AND c.relname <> 'amberx_migrations' ORDER BY 1`);
    check('every table of every schema has the user id, with row level security on and forced', catalog.length >= 2 * 6 + 2 && catalog.every((t) => t.rls === true && t.forced === true && t.col === true), JSON.stringify(catalog.filter((t) => !(t.rls && t.forced && t.col)).map((t) => t.t)));
    check('every key, unique rule and index starts with the user id', catalog.every((t) => t.indexes >= 1 && t.indexes === t.led && t.keys_without === 0), JSON.stringify(catalog.filter((t) => t.indexes !== t.led || t.keys_without !== 0)));
    check('the one rule on every table is: a row is its user\'s (and the installer\'s own, for backups)', catalog.every((t) => t.policies === `amberx_installer:*:true | amberx_user:*:(${DB_USER_COLUMN} = current_setting('${DB_USER_SETTING}'::text, true))`), String(catalog[0]?.policies));
    check('the console\'s login cannot go round it: no superuser, no bypass, and it owns no table', same(await d.rows('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1', [d.login]), [{ rolsuper: false, rolbypassrls: false }]) && (await d.rows("SELECT count(*)::int AS n FROM pg_roles WHERE rolbypassrls AND rolname LIKE 'axr\\_%' OR rolbypassrls AND rolname = 'amberx_installer'"))[0].n === 0 && (await d.rows("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname LIKE 'ax\\_%' AND pg_get_userbyid(c.relowner) = $1", [d.login]))[0].n === 0);

    /* ---------------- many users at once over three connections ---------------- */
    check('many calls at once for different users over three connections: each gets its own, none carries a user on', await (async () => {
      const users = [U1, U2, DB_CONSOLE_USER, randomUUID(), randomUUID()];
      const jobs: Array<Promise<boolean>> = [];
      for (let i = 0; i < 150; i++) {
        const u = users[i % users.length]!;
        const x = db.for(u);
        jobs.push((async () => {
          await x.table(P, 'burst').put(`r${i}`, { u, i });
          const got = await x.table(P, 'burst').get(`r${i}`);
          const mine = await x.run(P, `SELECT DISTINCT ${DB_USER_COLUMN} AS u FROM amberx_rows`);
          const others = await db.for(users[(i + 1) % users.length]!).table(P, 'burst').get(`r${i}`, null);
          return same(got, { u, i }) && same(mine, [{ u }]) && others === null;
        })());
      }
      const ok = (await Promise.all(jobs)).every(Boolean);
      const left = await Promise.all([0, 1, 2, 3, 4, 5].map(() => d.pool.query(`SELECT current_setting('${DB_USER_SETTING}', true) AS u, current_user::text AS r`)));
      return ok && left.every((r) => (r.rows[0].u === '' || r.rows[0].u === null) && r.rows[0].r === d.login);
    })());

    /* ---------------- uninstalling for one user ---------------- */
    const print = async (user: string) => JSON.stringify(await d.rows(`
      SELECT (SELECT md5(coalesce(string_agg(tbl || id || data::text || updated_at::text, ',' ORDER BY tbl, id), '')) FROM "${sA}".amberx_rows WHERE ${DB_USER_COLUMN} = $1) AS rows,
        (SELECT md5(coalesce(string_agg(key || value::text || updated_at::text, ',' ORDER BY key), '')) FROM "${sA}".amberx_settings WHERE ${DB_USER_COLUMN} = $1) AS settings,
        (SELECT md5(coalesce(string_agg(name || data::text || updated_at::text, ',' ORDER BY name), '')) FROM "${sA}".amberx_docs WHERE ${DB_USER_COLUMN} = $1) AS docs,
        (SELECT md5(coalesce(string_agg(id || room, ',' ORDER BY id), '')) FROM "${sA}".messages WHERE ${DB_USER_COLUMN} = $1) AS messages,
        (SELECT md5(coalesce(string_agg(id || state || meta::text, ',' ORDER BY id), '')) FROM "${sA}".amberx_files WHERE ${DB_USER_COLUMN} = $1) AS files`, [user]));
    const fileRow = (id: string, name: string) => JSON.stringify({ id, name, folder: '', mime: 'image/jpeg', kind: 'photo', size: 10, sha256: '', who: '', tags: [], state: 'ready', meta: {} });
    const F1 = 'a'.repeat(26);
    await u1.files.write(A, 'filePut', [fileRow(F1, 'one.jpg'), '']);
    await u2.files.write(A, 'filePut', [fileRow(F1, 'two.jpg'), '']);
    await u1.files.write(A, 'grantPut', [F1, P, 'one']);
    check('the room files take is counted by user: each user\'s count is of their own records', same((await u1.files.read(A, 'fileUsage', [])).map((r) => [r.state, Number(r.files)]), [['ready', 1]]) && same((await u2.files.read(A, 'fileUsage', [])).map((r) => [r.state, Number(r.files)]), [['ready', 1]]) && (await console_.files.read(A, 'fileUsage', [])).length === 0);
    check('file records are apart too: the same file id under two users, each lists its own, a grant is its user\'s', same((await u1.files.read(A, 'filesAll', [])).map((r) => r.name), ['one.jpg']) && same((await u2.files.read(A, 'filesAll', [])).map((r) => r.name), ['two.jpg']) && (await console_.files.read(A, 'filesAll', [])).length === 0 && (await u2.files.read(A, 'grantsOf', [])).length === 0 && (await u1.files.read(A, 'grantsOf', [])).length === 1);

    const before2 = await print(U2);
    const beforeC = await print(DB_CONSOLE_USER);
    const told: Array<{ owner: string; user: string; whole: boolean; what: string }> = [];
    const offU = db.after('uninstall', (owner, info) => { told.push({ owner, ...info, what: 'uninstall' }); });
    const offR = db.after('restore', (owner, info) => { told.push({ owner, ...info, what: 'restore' }); });
    const gone = await u1.uninstall(A);
    check('uninstalling for one user removes that user\'s rows, settings, documents and its own tables\' rows', gone >= 4 && same(await u1.keys(A), []) && same(await u1.run(A, 'SELECT * FROM messages'), []) && same(await u1.run(A, 'SELECT * FROM log'), []) && (await d.rows(`SELECT count(*)::int AS n FROM "${sA}".amberx_rows WHERE ${DB_USER_COLUMN} = $1`, [U1]))[0].n === 0);
    check('and never touches another user\'s data: not a byte, not a timestamp', await print(U2) === before2 && await print(DB_CONSOLE_USER) === beforeC, `${await print(U2)} / ${before2}`);
    check('the schema, its role and everybody else\'s way in stay', (await db.owners()).includes(A) && same(await u2.table(A, 'notes').get('n1'), { of: 'two', touched: true }) && same(await console_.run(A, 'SELECT room FROM messages'), [{ room: 'c' }]) && same(told[0], { owner: A, user: U1, whole: false, what: 'uninstall' }));
    check('that user\'s files go to its trash (the bytes are removed with the trash, or come back with a restore)', same((await u1.files.read(A, 'filesAll', [])).map((r) => [r.state, (r.meta as any).uninstalled]), [['trashed', 'ready']]) && same((await u2.files.read(A, 'filesAll', [])).map((r) => r.state), ['ready']));
    check('the backup is the user\'s own: nobody else can restore it', await codeOf(() => u2.restore(A)) === 'failed:02000' && await codeOf(() => console_.restore(A)) === 'failed:02000' && same(await d.rows(`SELECT ${DB_USER_COLUMN}, whole FROM ${DB_ADMIN.schema}.backups WHERE owner = $1`, [A]), [{ user_id: U1, whole: false }]));
    const back = await u1.restore(A);
    check('a restore brings back exactly what that user had, and nothing of anybody else\'s moved', back === gone && same(await u1.table(A, 'notes').get('only-one'), { secret: 'of one' }) && await u1.settings(A).get('theme') === 'one' && same(await u1.run(A, 'SELECT id, room FROM messages'), [{ id: 'm1', room: 'r1' }]) && same((await u1.files.read(A, 'filesAll', [])).map((r) => [r.state, r.meta]), [['ready', {}]]) && (await u1.files.read(A, 'grantsOf', [])).length === 1 && await print(U2) === before2 && await print(DB_CONSOLE_USER) === beforeC && same(told[1], { owner: A, user: U1, whole: false, what: 'restore' }));

    const before1 = await print(U1);
    const goneC = await console_.uninstall(A);
    check('the console\'s own uninstall, while users still have rows: only the console\'s go, the schema stays', goneC >= 3 && (await db.owners()).includes(A) && same(await console_.keys(A), []) && await print(U1) === before1 && await print(U2) === before2 && told[2]?.whole === false);
    await u1.uninstall(A);
    await u2.uninstall(A);
    check('the last user\'s uninstall does not take the schema: that is the console\'s to remove', (await db.owners()).includes(A) && same(await db.users(A), [U1, U2].sort()) /* their trashed file records */);
    await d.rows(`DELETE FROM "${sA}".amberx_files`);
    const last = await console_.uninstall(A);
    check('the console\'s uninstall with nothing of anybody left removes the schema and its role', last === 0 && !(await db.owners()).includes(A) && (await d.rows('SELECT 1 FROM pg_namespace WHERE nspname = $1', [sA])).length === 0 && (await root.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [roleA])).rows.length === 0 && told[told.length - 1]?.whole === true);
    offU(); offR();

    /* ---------------- the admin's views (the VPS's own tools) ---------------- */
    await d.rows("INSERT INTO public.amberx_rows (owner, tbl, id, data) VALUES ('plugins/landing', 'state', 'tick', '{\"n\":1}')");
    await u1.table('plugins/landing', 'state').put('tick', { n: 'a user wrote this' });
    const viewed = await d.rows("SELECT owner, id, data FROM public.amberx_rows WHERE owner = 'plugins/landing' OR (owner = $1 AND tbl = 'burst') ORDER BY owner, id", [P]);
    check('the admin\'s views (what the VPS\'s own tools read) show the console\'s rows only: a row a user saved is never acted on as the owner\'s', viewed.length === 31 && same(viewed[0], { owner: 'plugins/landing', id: 'tick', data: { n: 1 } }) && (await d.rows('SELECT count(*)::int AS n FROM public.amberx_settings'))[0].n === (await d.rows(`SELECT count(*)::int AS n FROM "${ownerSchema(P)}".amberx_settings WHERE ${DB_USER_COLUMN} = 'console'`))[0].n);
    check('a row put through them is the console\'s', same(await console_.table('plugins/landing', 'state').get('tick'), { n: 1 }));
    await d.rows("UPDATE public.amberx_rows SET data = '{\"n\":2}' WHERE owner = 'plugins/landing' AND id = 'tick'");
    await d.rows('DELETE FROM public.amberx_rows WHERE owner = $1 AND tbl = $2', [P, 'burst']);
    check('a change or a delete through them reaches the console\'s row and no user\'s', same(await console_.table('plugins/landing', 'state').get('tick'), { n: 2 }) && same(await u1.table('plugins/landing', 'state').get('tick'), { n: 'a user wrote this' }) && same(await console_.table(P, 'burst').ids(), []) && (await u1.table(P, 'burst').ids()).length === 30 && (await u2.table(P, 'burst').ids()).length === 30);
    for (let i = 0; i < 30; i++) await console_.table(P, 'burst').put(`r${i}`, { i });
    await u2.run(P, "DELETE FROM amberx_rows WHERE tbl = 'burst'");
    await u1.table('plugins/landing', 'state').delete('tick');

    /* ---------------- a host does not start on a table that lost the wall ---------------- */
    const sP = ownerSchema(P);
    await d.rows(`ALTER TABLE "${sP}".amberx_docs NO FORCE ROW LEVEL SECURITY`);
    const noForce = await codeOf(() => db.migrate());
    await d.rows(`ALTER TABLE "${sP}".amberx_docs FORCE ROW LEVEL SECURITY; ALTER TABLE "${sP}".amberx_rows DISABLE ROW LEVEL SECURITY`);
    const off = await codeOf(() => db.migrate());
    await d.rows(`ALTER TABLE "${sP}".amberx_rows ENABLE ROW LEVEL SECURITY; CREATE POLICY everybody ON "${sP}".amberx_rows USING (true)`);
    const extra = await codeOf(() => db.migrate());
    await d.rows(`DROP POLICY everybody ON "${sP}".amberx_rows; CREATE INDEX stray ON "${sP}".amberx_rows (id)`);
    const index = await codeOf(() => db.migrate());
    // and left for the set-up to find: a second rule that lets everybody in, and the one rule rewritten to "anybody"
    await u1.store(P).set('note.json', { of: 'one' });
    await u2.store(P).set('note.json', { of: 'two' });
    await u2.settings(P).set('theme', 'two');
    await d.rows(`CREATE POLICY everybody ON "${sP}".amberx_settings USING (true); ALTER POLICY amberx_user ON "${sP}".amberx_docs USING (true)`);
    const seen = async () => (await u1.run(P, `SELECT (SELECT count(DISTINCT ${DB_USER_COLUMN})::int FROM amberx_docs) AS docs, (SELECT count(DISTINCT ${DB_USER_COLUMN})::int FROM amberx_settings WHERE ${DB_USER_COLUMN} <> $1) AS settings`, [U1]))[0];
    const open = await seen();
    await d.bootstrap();
    const policiesOf = async (t: string) => (await d.rows(`SELECT p.polname || ':' || pg_get_expr(p.polqual, p.polrelid) AS p FROM pg_policy p WHERE p.polrelid = '"${sP}".${t}'::regclass ORDER BY 1`)).map((r) => r.p);
    const one = ['amberx_installer:true', `amberx_user:(${DB_USER_COLUMN} = current_setting('${DB_USER_SETTING}'::text, true))`];
    check('the set-up finds a second rule and a rewritten rule (through which a user did see others) and puts the one rule back exactly', Number(open!.docs) > 1 && Number(open!.settings) > 0 && same(await policiesOf('amberx_settings'), one) && same(await policiesOf('amberx_docs'), one) && same(await seen(), { docs: 1, settings: 0 }), JSON.stringify(open));
    {
      // a normal install on a database that is already walled must not stop the running console: somebody is in the
      // middle of reading every table of a schema while the set-up runs
      const reader = await d.admin.connect();
      await reader.query('BEGIN');
      for (const t of ['amberx_settings', 'amberx_rows', 'amberx_docs', 'amberx_changes', 'amberx_files', 'amberx_file_grants']) await reader.query(`SELECT count(*) FROM "${sP}".${t}`);
      const ran = await codeOf(() => d.admin.query(bootstrapSql(d.login).replace('BEGIN;', "BEGIN; SET LOCAL lock_timeout = '5s';")));
      await reader.query('ROLLBACK');
      reader.release();
      check('on a database that is already walled the set-up takes no table away from a reader (a normal install does not stop the running console)', ran === 'ok', ran);
    }
    check('the set-up run again puts the wall back, and keeps every row', await codeOf(() => db.migrate()) === 'ok' && (await u1.table(P, 'burst').ids()).length === 30 && (await d.rows(`SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = 'stray'`, [sP]))[0].indexdef.includes(`(${DB_USER_COLUMN}, id)`));

    /* ---------------- the way back to the first version ---------------- */
    await console_.settings(P).set('kept', true);
    const down = (await d.rows(`SELECT ${DB_ADMIN.schema}.unwall() AS counts`))[0].counts;
    const publicRows = await d.rows("SELECT owner, tbl, id FROM public.amberx_rows ORDER BY owner, tbl, id");
    check('the way back to the first version carries the console\'s rows, and says how many rows of other users stay in the backups', down.otherUsers === 90 + 5 && down.amberx_rows === 32 && publicRows.length === 30 + 2 && (await d.rows(`SELECT count(DISTINCT ${DB_USER_COLUMN})::int AS n FROM ${DB_ADMIN.schema}.backups WHERE owner = $1 AND restored_at IS NULL AND whole`, [P]))[0].n === 5, JSON.stringify({ down, n: publicRows.length }));
    await d.bootstrap();
    const db2 = createAmberxDb({ sql: d.sql });
    await db2.migrate();
    check('the walls go up again over those rows, as the console\'s', (await db2.table(P, 'burst').ids()).length === 30 && await db2.settings(P).get('kept') === true && same(await db2.users(P), [DB_CONSOLE_USER]));
    const backU1 = await db2.for(U1).restore(P);
    check('and a user\'s rows come back out of the backup into the same schema, beside the console\'s', backU1 === 32 && (await db2.for(U1).table(P, 'burst').ids()).length === 30 && same(await db2.for(U1).table(P, 'exports').get('e1'), { of: 'one' }) && (await db2.table(P, 'burst').ids()).length === 30);

    /* ---------------- a database set up as the version before ---------------- */
    const old = await makeDatabase(`upgrade_${tag}`);
    const v3 = readFileSync(join(here, 'db-walls.v3.sql'), 'utf8').replace(":'login'", `'${old.login}'`);
    await old.admin.query(v3);
    const call3 = (owner: string, name: string, ...p: unknown[]) => old.pool.query(`SELECT j FROM ${DB_ADMIN.schema}.run($1, $2, true, $3, $4, $5, $6) AS j`, [owner, name, p[0] ?? null, p[1] ?? null, p[2] ?? null, p[3] ?? null]);
    for (const o of ['apps/notes', 'plugins/build-studio', 'plugins/amberx-shell']) {
      for (let i = 0; i < 25; i++) await call3(o, 'rowPut', o, 'plans', `p${i}`, JSON.stringify({ o, i }));
      await call3(o, 'settingSet', o, 'theme', '"dark"');
      await call3(o, 'docPut', o, 'desk/layout.json', '{"tiles":3}');
    }
    await call3('apps/notes', 'filePut', fileRow(F1, 'old.jpg'), '');
    await call3('apps/notes', 'grantPut', F1, 'plugins/build-studio', 'brett');
    await call3('apps/notes', 'sharedSet', 'apps/notes', 'theme', '"light"', 'plugins/build-studio');
    const sN = ownerSchema('apps/notes');
    const roleN = (await old.rows(`SELECT role_name FROM ${DB_ADMIN.schema}.owners WHERE owner = 'apps/notes'`))[0].role_name;
    await old.admin.query(`SET ROLE "${roleN}"; CREATE TABLE "${sN}".messages (id TEXT NOT NULL, room TEXT, PRIMARY KEY (id)); CREATE INDEX messages_room_idx ON "${sN}".messages (room); CREATE UNIQUE INDEX messages_room_id_idx ON "${sN}".messages (room, id); INSERT INTO "${sN}".messages VALUES ('m1', 'general'), ('m2', 'general'); RESET ROLE`);
    const stamp = async () => JSON.stringify(await old.rows(`SELECT
      (SELECT md5(string_agg(owner || tbl || id || data::text || updated_at::text, ',' ORDER BY owner, tbl, id)) FROM public.amberx_rows) AS rows,
      (SELECT md5(string_agg(owner || key || value::text || updated_at::text, ',' ORDER BY owner, key)) FROM public.amberx_settings) AS settings,
      (SELECT md5(string_agg(owner || name || data::text || updated_at::text, ',' ORDER BY owner, name)) FROM public.amberx_docs) AS docs,
      (SELECT md5(string_agg(id || name || state || created_at::text, ',' ORDER BY id)) FROM "${sN}".amberx_files) AS files,
      (SELECT md5(string_agg(file || grantee || who || at::text, ',' ORDER BY file)) FROM "${sN}".amberx_file_grants) AS grants,
      (SELECT md5(string_agg(id::text || by || key || old::text || new::text || at::text, ',' ORDER BY id)) FROM "${sN}".amberx_changes) AS changes,
      (SELECT md5(string_agg(id || room, ',' ORDER BY id)) FROM "${sN}".messages) AS messages`));
    const was = await stamp();
    check('a host of this version refuses a database still set up as the version before', await codeOf(() => createAmberxDb({ sql: old.sql }).migrate()) === 'failed');
    await old.bootstrap();
    const up = createAmberxDb({ sql: old.sql });
    check('the set-up takes a database of the version before through: every row, document, setting, file record, grant and log line as it was', await codeOf(() => up.migrate()) === 'ok' && await stamp() === was, `${await stamp()}\n     ${was}`);
    check('and all of it is the console\'s: the owner reads what was there, a user starts empty', (await up.table('plugins/build-studio', 'plans').ids()).length === 25 && same(await up.table('apps/notes', 'plans').get('p7'), { o: 'apps/notes', i: 7 }) && await up.settings('apps/notes').get('theme') === 'light' && same((await up.files.read('apps/notes', 'filesAll', [])).map((r) => r.name), ['old.jpg']) && (await up.files.read('apps/notes', 'grantsOf', [])).length === 1 && same(await up.run('apps/notes', 'SELECT id FROM messages ORDER BY id'), [{ id: 'm1' }, { id: 'm2' }]) && same(await up.for(U1).keys('apps/notes'), []) && same(await up.for(U1).run('apps/notes', 'SELECT id FROM messages'), []) && same(await up.users('apps/notes'), [DB_CONSOLE_USER]));
    check('its tables came through walled: the user id in every key and index, forced, nothing left open', (await old.rows(AMBERX_WALL_SQL.unwalled)).length === 0 && same((await old.rows(`SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'messages' ORDER BY indexname`, [sN])).map((r) => /\(([^)]*)\)/.exec(r.indexdef)![1]), ['user_id, id', 'user_id, room, id', 'user_id, room']) && (await old.rows("SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proname = 'amberx_do' AND p.pronargs = 5"))[0].n === 0);
    await up.for(U1).run('apps/notes', 'INSERT INTO messages (id, room) VALUES ($1, $2)', ['m1', 'mine']);
    await up.for(U1).files.write('apps/notes', 'filePut', [fileRow(F1, 'mine.jpg'), '']);
    check('after it a user keeps the same ids beside the console\'s', same(await up.for(U1).run('apps/notes', 'SELECT room FROM messages'), [{ room: 'mine' }]) && same(await up.run('apps/notes', 'SELECT count(*)::int AS n FROM messages'), [{ n: 2 }]) && same((await up.files.read('apps/notes', 'filesAll', [])).map((r) => r.name), ['old.jpg']));
    await old.bootstrap();
    check('the set-up is safe to run again', await codeOf(() => up.migrate()) === 'ok' && await stamp() !== was /* one more message and file now */ && (await up.table('apps/notes', 'plans').ids()).length === 25 && (await old.rows(AMBERX_WALL_SQL.unwalled)).length === 0);

    /* ---------------- the way back to the version before (a checkout whose set-up predates the users' wall) ---------------- */
    const consoleWas = await stamp();
    const backDown = (await old.rows(`SELECT ${DB_ADMIN.schema}.unuser() AS r`))[0].r;
    check('the way back to the version before: no user id left on any table, the version says 3, the user\'s rows are counted', backDown.otherUsers === 1 && backDown.tables === 19 && (await old.rows(`SELECT ${DB_ADMIN.schema}.ready() AS v`))[0].v === 3 && (await old.rows("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema LIKE 'ax\\_%' AND column_name = 'user_id'"))[0].n === 0 && (await old.rows("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname LIKE 'ax\\_%' AND c.relkind = 'r' AND (c.relrowsecurity OR c.relforcerowsecurity)"))[0].n === 0, JSON.stringify(backDown));
    await old.admin.query(v3);
    check('the set-up of the version before runs on it, and its own calls read and save the console\'s rows as they were', same((await call3('apps/notes', 'rowGet', 'apps/notes', 'plans', 'p7')).rows.map((r: any) => r.j.data), [{ o: 'apps/notes', i: 7 }]) && (await call3('apps/notes', 'rowPut', 'apps/notes', 'plans', 'p7', JSON.stringify({ o: 'apps/notes', i: 7 }))).rows.length === 0 && same((await old.rows(`SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'messages' ORDER BY indexname`, [sN])).map((r) => /\(([^)]*)\)/.exec(r.indexdef)![1]), ['id', 'room, id', 'room']) && same(await old.rows(`SELECT id FROM "${sN}".messages ORDER BY id`), [{ id: 'm1' }, { id: 'm2' }]));
    check('the version before cannot restore a user\'s backup as if it were the console\'s', await codeOf(() => old.pool.query(`SELECT ${DB_ADMIN.schema}.restore('apps/notes')`)) === 'threw:02000' && (await old.rows(`SELECT owner FROM ${DB_ADMIN.schema}.backups WHERE user_id = $1`, [U1]))[0].owner === `apps/notes user ${U1}`);
    await old.bootstrap();
    const again = createAmberxDb({ sql: old.sql });
    const sameAgain = await (async () => { await again.table('apps/notes', 'plans').put('p7', { o: 'apps/notes', i: 7 }); return (await again.table('apps/notes', 'plans').ids()).length === 25 && same((await again.files.read('apps/notes', 'filesAll', [])).map((r) => r.name), ['old.jpg']) && same(await again.run('apps/notes', 'SELECT id FROM messages ORDER BY id'), [{ id: 'm1' }, { id: 'm2' }]); })();
    check('and forward again: the console\'s rows are all there, walled, and the user gets its own back out of the backup', await codeOf(() => again.migrate()) === 'ok' && sameAgain && consoleWas.length > 0 && same(await again.for(U1).keys('apps/notes'), []) && await again.for(U1).restore('apps/notes') === 1 && same(await again.for(U1).run('apps/notes', 'SELECT room FROM messages'), [{ room: 'mine' }]) && same((await again.for(U1).files.read('apps/notes', 'filesAll', [])).map((r) => r.name), ['mine.jpg']) && same(await again.run('apps/notes', 'SELECT count(*)::int AS n FROM messages'), [{ n: 2 }]));
  } finally {
    for (const p of opened.reverse()) await p.end().catch(() => {});
    stop();
  }

  console.log(`db-users: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
