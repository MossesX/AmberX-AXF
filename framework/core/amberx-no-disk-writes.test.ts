/**
 * Everything AmberX saves is a row in Postgres on axHub; nothing is ever written to a disk or kept in a browser
 * (amberx-db@1).
 *
 *   npx -y tsx framework/core/amberx-no-disk-writes.test.ts
 *
 * Fails when:
 *   - the shell, the plugin loader, the contract, the bus, the desktop or the database file can write a file or use
 *     browser storage at all (their code is read), or reach the file system
 *   - anything is written to a disk or to browser storage while the shell and a plugin save data and settings (every
 *     way to write a file is trapped while they run: one write of any kind, a data or settings file included, fails)
 *   - a saved setting, table row or the desktop arrangement is not a row in the tables of `amberx-db-schema.sql`
 *   - the database is sent a statement that is not one of its own, or a value inside a statement's text
 *   - `amberx-db-schema.sql` and the tables the code makes differ
 *   - one owner can read, change or remove another's rows, or an uninstall leaves a row behind
 *
 * Postgres here is a stand-in that knows exactly the statements of `AMBERX_SQL` and the schema, and refuses any other.
 * The statements themselves were run against a real Postgres 16 when this was written.
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework and has
 * no Node types.
 */
import {
  AMBERX_DB_SCHEMA, AMBERX_SQL, AmberxDbError, DB_FRAME, DB_SCHEMA_FILE, DB_SCHEMA_VERSION, DB_SETTINGS_PATH, DB_TABLES, DB_TABLES_DIR,
  createAmberxDb, placeOf, schemaSql,
} from './amberx-db';
import { standInWalls } from './amberx-db-standin';
import { DESKTOP_DOC } from './amberx-desktop';
import { SHELL_STORE_OWNER, createAmberxShell } from './amberx-shell';
import {
  PLUGIN_FRAME, PLUGIN_SETTINGS_DOC, PLUGIN_TABLES_DIR, createPluginLoader,
  type PluginFolder, type PluginManifest, type PluginModule,
} from './amberx-plugin-loader';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

// one async function: a .ts file with no module package around it may not await at the top
async function main() {
const fsNs = await node('fs');
const fs = fsNs.default ?? fsNs;
const path = await node('path');
const url = await node('url');
const mod = await node('module');
const here = path.dirname(url.fileURLToPath(import.meta.url));

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const codeOf = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return String((e as any)?.code ?? 'threw'); } };

/* ------------------------------------------------------------------ the code cannot write a file (read, not run) */

// Ways of storing outside Postgres, spelled in parts so this file never holds the words it forbids.
const WRITERS = [
  ...['write', 'append'].flatMap((w) => [`${w}FileSync`, `${w}File`]), `create${'WriteStream'}`, ...['mkdir', 'rename', 'copyFile', 'truncate', 'symlink', 'link'].flatMap((w) => [w, `${w}Sync`]),
  `open${'Sync'}`, `write${'Sync'}`, `write${'v'}`, `write${'vSync'}`, `cp${'Sync'}`,
];
const BROWSER = [...['local', 'session'].map((w) => `${w}Storage`), `indexed${'DB'}`, `open${'Database'}`, `show${'SaveFilePicker'}`, `get${'Directory'}`];
const STORES_RE = new RegExp(`\\b(${[...WRITERS.filter((w) => !['link', 'mkdir', 'rename', 'truncate', 'symlink'].includes(w)), ...BROWSER].join('|')})\\b|document\\s*\\.\\s*cookie`);
const FILE_SYSTEM_RE = /['"`](?:node:)?(?:fs|fs\/promises|child_process|worker_threads|sqlite|path|os)['"`]|\brequire\s*\(|\bDeno\s*\.|\bBun\s*\./;

const own: string[] = fs.readdirSync(here).filter((f: string) => /^amberx-.*\.ts$/.test(f) && !/\.test\.ts$/.test(f)).sort();
check('the shell, loader, contract, bus, desktop, engines and database files are all read', ['amberx-db.ts', 'amberx-desktop.ts', 'amberx-engines.ts', 'amberx-plugin-bus.ts', 'amberx-plugin-contract.ts', 'amberx-plugin-loader.ts', 'amberx-shell.ts'].every((f) => own.includes(f)), own.join(', '));
for (const f of own) {
  const text: string = fs.readFileSync(path.join(here, f), 'utf8');
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const hit = bare.match(STORES_RE);
  check(`${f} cannot write a file or use browser storage`, !hit, hit?.[0] ?? '');
  const reach = bare.match(FILE_SYSTEM_RE);
  check(`${f} does not reach the file system`, !reach, reach?.[0] ?? '');
}
check('the reading catches a file write', STORES_RE.test(`fs.${'write'}FileSync("settings.json", "{}")`) && STORES_RE.test(`${'local'}Storage.setItem("a", "b")`) && FILE_SYSTEM_RE.test(`import x from 'node:fs'`));

/* ------------------------------------------------------------------ the schema */

const schemaFile: string = fs.readFileSync(path.join(here, DB_SCHEMA_FILE), 'utf8');
check(`${DB_SCHEMA_FILE} is the schema the code makes`, schemaFile === schemaSql(), 'regenerate it from schemaSql()');
// every owner gets a schema of its own (made by the installer's function); these are the tables each one holds
const tablesMade = [...schemaFile.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?%I\.(\w+) \(/g)].map((m) => m[1]);
check('every owner\'s schema holds its seven tables and no other', same([...tablesMade].sort(), Object.values(DB_TABLES).sort()), tablesMade.join(', '));
check('the set-up is one transaction and may run again', AMBERX_DB_SCHEMA.length === 1 && AMBERX_DB_SCHEMA[0]!.startsWith('BEGIN;') && AMBERX_DB_SCHEMA[0]!.trimEnd().endsWith('COMMIT;') && !/^CREATE (?!OR REPLACE |SCHEMA IF NOT EXISTS |TABLE IF NOT EXISTS |INDEX IF NOT EXISTS )/m.test(schemaFile), /^CREATE (?!OR REPLACE |SCHEMA IF NOT EXISTS |TABLE IF NOT EXISTS |INDEX IF NOT EXISTS ).*$/m.exec(schemaFile)?.[0] ?? '');
for (const t of [DB_TABLES.settings, DB_TABLES.rows, DB_TABLES.docs]) {
  const ddl = schemaFile.split('\n').find((l) => l.includes(`CREATE TABLE %I.${t} (`)) ?? '';
  check(`${t}: every row is under its owner, and only its schema's owner`, /\bowner TEXT NOT NULL CHECK \(owner = %L\)/.test(ddl) && /PRIMARY KEY \(user_id, owner, /.test(ddl), ddl);
}
// every table an owner's schema holds carries whose each row is, first in its key, and the set-up forces row level
// security on every one of them (the migration numbers are the schema's own, not anybody's data)
for (const t of Object.values(DB_TABLES).filter((x) => x !== DB_TABLES.migrations)) {
  const ddl = schemaFile.split('\n').find((l) => l.includes(`%I.${t} (`) && l.includes('CREATE TABLE')) ?? '';
  check(`${t}: every row carries its user id, first in the key`, /user_id TEXT NOT NULL DEFAULT current_setting\(''amberx\.user_id'', true\)/.test(ddl) && /PRIMARY KEY \(user_id, /.test(ddl), ddl);
}
check('the set-up forces row level security on every table of every schema, with the one rule that a row is its user\'s', /ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY/.test(schemaFile) && /CREATE POLICY amberx_user ON %I\.%I USING \(user_id = current_setting\(''amberx\.user_id'', true\)\) WITH CHECK \(user_id = current_setting\(''amberx\.user_id'', true\)\)/.test(schemaFile) && /PERFORM amberx_admin\.make_walls\(s\);/.test(schemaFile) && /PERFORM amberx_admin\.make_walls\(o\.schema_name\);/.test(schemaFile) && !/BYPASSRLS/i.test(schemaFile));
// the change log and the migration numbers have no owner column: the schema they sit in is the owner
// (the file records and their grants too: amberx-files@1 keeps a file's record in its owner's schema, never its bytes)
const OWNERLESS: string[] = [DB_TABLES.changes, DB_TABLES.migrations, DB_TABLES.files, DB_TABLES.grants];
check('a file\'s record has no column for its bytes: they are never in Postgres', !/bytea/i.test(schemaFile) && /amberx_files \(id TEXT NOT NULL CHECK/.test(schemaFile));
for (const [name, text] of Object.entries(AMBERX_SQL)) {
  check(`statement ${name}: its own tables only, by owner, values as parameters`, Object.values(DB_TABLES).some((t) => text.includes(` ${t} `)) && (/\bowner = \$1\b|VALUES \(\$1, /.test(text) || OWNERLESS.some((t) => text.includes(` ${t} `))) && !/'/.test(text) && !/\b\w+\.amberx_/.test(text), text);
}
// six grants name the login: to connect, the installer's schema and its functions, each schema and its own function,
// and public again when the walls are taken down (unwall)
check('the login is given the installer\'s functions and each schema\'s own function, and nothing else', /REVOKE ALL ON SCHEMA public FROM PUBLIC/.test(schemaFile) && /GRANT EXECUTE ON FUNCTION amberx_admin\.ready\(\), amberx_admin\.console_user\(\), amberx_admin\.owned\(\), amberx_admin\.lookup\(text\), amberx_admin\.install\(text\), amberx_admin\.uninstall\(text, text\), amberx_admin\.restore\(text, text\), amberx_admin\.expire\(\), amberx_admin\.statement\(text\), amberx_admin\.installed\(\), amberx_admin\.users\(text\), amberx_admin\.unwalled\(\), amberx_admin\.run\(text, text, boolean, text, text, text, text, text\) TO %I/.test(schemaFile) && (schemaFile.match(/GRANT [^;]* TO %I', [^;]*login\)/g) ?? []).length === 6, String((schemaFile.match(/GRANT [^;]* TO %I', [^;]*login\)/g) ?? []).length));
check('the paths the loader and the shell use are the database\'s', DB_SETTINGS_PATH === PLUGIN_SETTINGS_DOC && DB_TABLES_DIR === PLUGIN_TABLES_DIR
  && same(placeOf(PLUGIN_SETTINGS_DOC), { kind: 'settings' }) && same(placeOf(`${PLUGIN_TABLES_DIR}/timers/t1.json`), { kind: 'row', tbl: 'timers', id: 't1' }) && same(placeOf(DESKTOP_DOC), { kind: 'doc', name: DESKTOP_DOC }));

/* ------------------------------------------------------------------ Postgres (a stand-in that knows only these statements) */

type Row = Record<string, unknown>;
function postgres(o: { ready?: boolean } = {}) {
  const settings = new Map<string, unknown>();
  const rows = new Map<string, unknown>();
  const docs = new Map<string, unknown>();
  const sent: Array<{ name: string; params: unknown[] }> = [];
  const names = new Map<string, string>(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const k = (...parts: unknown[]) => parts.map(String).join('\u0000');
  const cut = (key: string) => key.split('\u0000');
  const of = (m: Map<string, unknown>, owner: unknown) => [...m.keys()].filter((x) => cut(x)[0] === owner).sort();
  const clear = (m: Map<string, unknown>, owner: unknown) => { for (const x of of(m, owner)) m.delete(x); };
  const json = (p: unknown) => { if (typeof p !== 'string') throw new Error('a jsonb parameter is sent as text'); return JSON.parse(p); };
  const inner = {
    async query(text: string, params: unknown[] = []) {
      const name = names.get(text);
      if (!name) throw new Error(`not a statement of ${DB_FRAME}: ${text}`);
      if (params.some((p) => p !== null && typeof p !== 'string')) throw new Error('every parameter is text');
      sent.push({ name, params });
      const [owner, a, b, c] = params;
      let out: Row[] = [];
      switch (name) {
        case 'settingsAll': out = of(settings, owner).map((x) => ({ key: cut(x)[1], value: settings.get(x) })); break;
        case 'settingGet': out = settings.has(k(owner, a)) ? [{ value: settings.get(k(owner, a)) }] : []; break;
        case 'settingSet': settings.set(k(owner, a), json(b)); break;
        case 'settingDelete': settings.delete(k(owner, a)); break;
        case 'settingsReplace': { const next = json(a) as Row; clear(settings, owner); for (const [key, v] of Object.entries(next)) settings.set(k(owner, key), v); break; }
        case 'settingsClear': clear(settings, owner); break;
        case 'rowGet': out = rows.has(k(owner, a, b)) ? [{ data: rows.get(k(owner, a, b)) }] : []; break;
        case 'rowPut': rows.set(k(owner, a, b), json(c)); break;
        case 'rowDelete': rows.delete(k(owner, a, b)); break;
        case 'rowIds': out = of(rows, owner).filter((x) => cut(x)[1] === a).map((x) => ({ id: cut(x)[2] })); break;
        case 'rowsOf': out = of(rows, owner).map((x) => ({ tbl: cut(x)[1], id: cut(x)[2] })); break;
        case 'rowsClear': clear(rows, owner); break;
        case 'docGet': out = docs.has(k(owner, a)) ? [{ data: docs.get(k(owner, a)) }] : []; break;
        case 'docPut': docs.set(k(owner, a), json(b)); break;
        case 'docDelete': docs.delete(k(owner, a)); break;
        case 'docNames': out = of(docs, owner).map((x) => ({ name: cut(x)[1] })); break;
        case 'docsClear': clear(docs, owner); break;
        default: throw new Error(`the stand-in does not know ${name}`);
      }
      return { rows: out };
    },
  };
  // the wall around it: a data statement only gets here on a connection that took its owner's role
  const sql = standInWalls(inner, o);
  const dump = (m: Map<string, unknown>) => [...m.entries()].map(([key, v]) => [...cut(key), v]).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
  return { sql, inner, sent, settings: () => dump(settings), rows: () => dump(rows), docs: () => dump(docs), count: () => settings.size + rows.size + docs.size };
}

check('every statement of the database is one the stand-in knows', await (async () => {
  const pg = postgres();
  // the change log and the real tables an owner declares are tested against a real Postgres (db-walls.test.ts)
  for (const [name, text] of Object.entries(AMBERX_SQL)) if (!['sharedSet', 'changesOf', 'migrationsOf', 'migrationPut'].includes(name) && !/^(?:file|grant)/.test(name)) await pg.inner.query(text, ['plugins/x', '{}', '{}', '{}'].slice(0, (text.match(/\$\d/g) ?? []).reduce((n, p) => Math.max(n, Number(p.slice(1))), 0)));
  return true;
})());

/* ------------------------------------------------------------------ the database by itself */

{
  const pg = postgres();
  const db = createAmberxDb({ sql: pg.sql });
  check('no connection handed in: not available', await codeOf(() => createAmberxDb({} as any)) === 'not_available');
  check('a pool handed in without connect(): the stores work, raw statements are not available (they are a transaction on one connection)', await codeOf(() => createAmberxDb({ sql: { query: pg.sql.query } }).run('plugins/a', 'SELECT 1')) === 'not_available');
  const notSetUp = createAmberxDb({ sql: postgres({ ready: false }).sql });
  check('before the installer set the database up a save fails (and says so)', await codeOf(() => notSetUp.settings('plugins/a').set('x', 1)) === 'failed' && await codeOf(() => notSetUp.migrate()) === 'failed');
  await db.migrate();
  await db.migrate();
  check('migrate checks the set-up, makes nothing itself and may run again', pg.sent.length === 0 && DB_SCHEMA_VERSION === 5);
  check('a statement sent without an owner\'s role is refused', await codeOf(() => pg.sql.query(AMBERX_SQL.settingsAll, ['plugins/a'])) !== 'ok' && await codeOf(() => pg.sql.query(AMBERX_SQL.rowPut, ['plugins/a', 't', 'i', '{}'])) !== 'ok' && pg.sent.length === 0);

  const a = db.settings('plugins/a');
  await a.set('sound', false);
  await a.set('minutes', 5);
  await db.settings('plugins/b').set('sound', true);
  check('a setting is one row under its owner', same(pg.settings(), [['plugins/a', 'minutes', 5], ['plugins/a', 'sound', false], ['plugins/b', 'sound', true]]), JSON.stringify(pg.settings()));
  check('settings read back', same(await a.all(), { minutes: 5, sound: false }) && (await a.get('minutes')) === 5 && (await a.get('nope', 'dflt')) === 'dflt');
  await a.replace({ minutes: 9 });
  check('replace keeps only what is named, and only this owner\'s', same(pg.settings(), [['plugins/a', 'minutes', 9], ['plugins/b', 'sound', true]]));
  await a.delete('minutes');
  check('a deleted setting is gone', same(await a.all(), {}));

  const t = db.table('plugins/a', 'timers');
  await t.put('t2', { m: 2 });
  await t.put('t1', { m: 1 });
  await db.table('plugins/b', 'timers').put('t1', { other: true });
  check('a table row is one row under its owner and table', same(pg.rows(), [['plugins/a', 'timers', 't1', { m: 1 }], ['plugins/a', 'timers', 't2', { m: 2 }], ['plugins/b', 'timers', 't1', { other: true }]]));
  check('rows read back', same(await t.get('t1'), { m: 1 }) && same(await t.ids(), ['t1', 't2']) && (await t.get('nope')) === null);
  await t.delete('t2');

  const s = db.store('plugins/a');
  await s.set('desktop.json', { order: ['x'] });
  await s.set(DB_SETTINGS_PATH, { tone: 'bell' });
  await s.set(`${DB_TABLES_DIR}/laps/l1.json`, { at: 1 });
  check('by path: settings, rows and docs land in their tables', same(pg.docs(), [['plugins/a', 'desktop.json', { order: ['x'] }]]) && same(await a.all(), { tone: 'bell' }) && same(await db.table('plugins/a', 'laps').get('l1'), { at: 1 }));
  check('by path: read back, with a fallback for what is not there', same(await s.value('desktop.json'), { order: ['x'] }) && same(await s.value(DB_SETTINGS_PATH), { tone: 'bell' }) && (await s.value('nope.json', 7)) === 7 && (await db.store('plugins/c').value(DB_SETTINGS_PATH)) === null);
  check('keys: everything an owner saved, and only that owner\'s', same(await db.keys('plugins/a'), ['desktop.json', 'settings.json', 'tables/laps/l1.json', 'tables/timers/t1.json']) && same(await db.keys('plugins/b'), ['settings.json', 'tables/timers/t1.json']));
  check('list: by prefix and after', same((await s.list({ prefix: 'tables/' })).items.map((i) => i.path), ['tables/laps/l1.json', 'tables/timers/t1.json']) && same((await s.list({ after: 'settings.json' })).items.map((i) => i.path), ['tables/laps/l1.json', 'tables/timers/t1.json']));

  check('refused: an owner that is not one', await codeOf(() => db.settings('../b')) === 'invalid' && await codeOf(() => db.store('plugins/a/../b')) === 'invalid' && await codeOf(() => db.keys('')) === 'invalid' && await codeOf(() => db.purge("x' OR 1=1")) === 'invalid');
  check('refused: a path that leaves the owner', await codeOf(() => s.set('../b/x.json', {})) === 'invalid' && await codeOf(() => s.value('a/../../x')) === 'invalid' && await codeOf(() => s.set(`${DB_TABLES_DIR}/a/b/c.json`, {})) === 'invalid');
  check('refused: a key, table or row id that is not one', await codeOf(() => a.set('bad key', 1)) === 'invalid' && await codeOf(() => db.table('plugins/a', 'a b')) === 'invalid' && await codeOf(() => t.put('a/b', {})) === 'invalid');
  const loop: any = {}; loop.self = loop;
  check('refused: what cannot be saved as data', await codeOf(() => t.put('x', loop)) === 'invalid' && await codeOf(() => t.put('x', undefined)) === 'invalid' && await codeOf(() => a.set('x', () => 1)) === 'invalid' && await codeOf(() => s.set(DB_SETTINGS_PATH, [1])) === 'invalid');
  check('a refusal is an AmberxDbError', await (async () => { try { db.settings('Nope'); return false; } catch (e) { return e instanceof AmberxDbError; } })());

  const before = pg.count();
  check('purge removes one owner\'s rows and says how many', (await db.purge('plugins/a')) === 4 && same(await db.keys('plugins/a'), []) && same(await db.keys('plugins/b'), ['settings.json', 'tables/timers/t1.json']) && pg.count() === before - 4);
  check('every statement carried its owner first, and only text', pg.sent.filter((x) => !x.name.startsWith('schema:')).every((x) => /^plugins\/[abc]$/.test(String(x.params[0]))));
  check('each owner got a schema of its own when it first saved, and lost it with the purge', same(pg.sql.installed(), ['plugins/b']) && pg.sql.open() === 0);
}

/* ------------------------------------------------------------------ every way to write is trapped from here on */

const writes: string[] = [];
const untrap: Array<() => void> = [];
const trap = (holder: any, name: string, label: string) => {
  if (!holder || typeof holder[name] !== 'function') return;
  const was = holder[name];
  holder[name] = (...args: unknown[]) => {
    // opening a file is a write only when it is opened for writing
    if (/^open/.test(name) && !/[wa+]/.test(String(args[1] ?? 'r'))) return was.apply(holder, args);
    writes.push(`${label}.${name}(${String(args[0]).slice(0, 80)})`);
    throw new Error(`${label}.${name}: nothing may be written to a disk`);
  };
  untrap.push(() => { holder[name] = was; });
};
for (const w of [...WRITERS, 'open', 'rm', `rm${'Sync'}`, 'unlink', `unlink${'Sync'}`]) { trap(fs, w, 'fs'); trap(fs.promises, w.replace(/Sync$/, ''), 'fs.promises'); }
mod.syncBuiltinESMExports?.();

const g = globalThis as any;
const browserWas = new Map<string, PropertyDescriptor | undefined>();
const forbid = (name: string) => new Proxy({}, { get: (_t, p) => { writes.push(`${name}.${String(p)}`); throw new Error(`${name}: nothing may be kept in the browser`); } });
for (const name of [...BROWSER.slice(0, 3), 'caches']) {
  browserWas.set(name, Object.getOwnPropertyDescriptor(g, name));
  Object.defineProperty(g, name, { configurable: true, get: () => forbid(name) });
}
browserWas.set('document', Object.getOwnPropertyDescriptor(g, 'document'));
Object.defineProperty(g, 'document', { configurable: true, value: { get cookie() { writes.push('document.cookie'); return ''; }, set cookie(_v: string) { writes.push('document.cookie='); } } });

// the trap itself works: a settings file, a data file and a browser save are all caught
const tmp = path.join((await node('os')).tmpdir(), `amberx-no-disk-writes-${Date.now()}`);
const tries: Array<() => unknown> = [
  () => fs[`${'write'}FileSync`](path.join(tmp, 'settings.json'), '{}'),
  () => fs.promises[`${'append'}File`](path.join(tmp, 'data.jsonl'), '{}\n'),
  () => fs[`create${'WriteStream'}`](path.join(tmp, 'rows.db')),
  () => fs[`mkdir${'Sync'}`](tmp),
  () => fsNs[`${'write'}FileSync`](path.join(tmp, 'again.json'), '{}'),
  () => g[BROWSER[0]!].setItem('a', 'b'),
  () => { g.document.cookie = 'a=b'; },
];
for (const t of tries) { try { await t(); } catch { /* trapped */ } }
check('the trap catches a settings file, a data file, a folder and a browser save', writes.length === tries.length && !fs.existsSync(tmp), writes.join(' | '));
writes.length = 0;

/* ------------------------------------------------------------------ the shell and a plugin save everything to Postgres */

const manifest = (m: Partial<PluginManifest> & { id: string }): PluginManifest => ({ $axf: PLUGIN_FRAME, label: m.id, version: '1.0.0', ...m });
const timer: PluginFolder = {
  folder: 'timer',
  manifest: manifest({
    id: 'timer', label: 'Timer', icon: 'clock',
    nav: { label: 'Timers', command: 'show' },
    commands: [{ id: 'show', label: 'Show the timers', phrases: ['show the timers'] }, { id: 'start', label: 'Start a timer', phrases: ['start a timer for *'] }, { id: 'drop', label: 'Drop a timer', phrases: ['drop timer *'] }],
    settings: [{ key: 'sound', label: 'Sound', type: 'boolean', default: true }, { key: 'minutes', label: 'Default minutes', type: 'number', default: 5 }],
    tables: [{ id: 'timers', label: 'Timers' }],
  }),
  files: { 'index.ts': 'export const commands = {};\n' },
  load: (): PluginModule => ({
    commands: {
      show: async (_a, ctx) => ({ timers: await ctx.table('timers').rows(), minutes: await ctx.settings.get('minutes') }),
      start: async (args, ctx) => {
        const id = `t${(await ctx.table('timers').rows()).length + 1}`;
        await ctx.table('timers').put(id, { name: args.words ?? '', minutes: await ctx.settings.get('minutes') });
        return { id };
      },
      drop: async (args, ctx) => { await ctx.table('timers').delete(String(args.words)); return {}; },
    },
  }),
};
const laps: PluginFolder = {
  folder: 'timer-laps',
  manifest: manifest({ id: 'timer-laps', label: 'Laps', app: 'timer', commands: [{ id: 'add', label: 'Add a lap' }], tables: [{ id: 'laps', label: 'Laps' }], settings: [{ key: 'keep', label: 'Laps to keep', type: 'number', default: 10 }] }),
  files: { 'index.ts': 'export const commands = {};\n' },
  load: (): PluginModule => ({ commands: { add: async (_a, ctx) => { await ctx.table('laps').put('lap-1', { at: 1 }); return {}; } } }),
};
// a plugin that would save a file by itself never loads
const hoarder: PluginFolder = {
  folder: 'hoarder', manifest: manifest({ id: 'hoarder' }),
  files: { 'index.ts': `import fs from "node:fs";\nexport const save = () => fs.${'write'}FileSync("settings.json", "{}");\n` },
  load: () => ({}),
};

const pg = postgres();
const db = createAmberxDb({ sql: pg.sql });
await db.migrate();
const shell = createAmberxShell({ db });
check('the shell holds the database it was given', shell.db === db);
// the loader is given no store of its own: it saves through the shell's database
const loader = createPluginLoader({ shell, source: () => [timer, laps, hoarder] });
const all: any = await loader.loadAll();
check('the plugins load; the one that writes a file itself is refused', same(all.loaded, ['timer', 'timer-laps']) && all.refused.length === 1 && all.refused[0].folder === 'hoarder' && /stores data by itself/.test(all.refused[0].message), JSON.stringify(all));

shell.install({ id: 'notes', label: 'Notes', commands: [{ id: 'add', label: 'Add a note', phrases: ['add a note *'], run: async (args, ctx) => { await ctx.store.set('items/n1.json', { text: args.words ?? '' }); return { saved: true }; } }] });
check('nothing is saved until something is', pg.count() === 0);

// the shell's own data: the desktop arrangement, by voice
const hid: any = await shell.voice('hide notes');
check('voice: the desktop arrangement is a row of the shell\'s in amberx_docs', hid.ok === true && same(pg.docs().map((d) => d.slice(0, 2)), [[SHELL_STORE_OWNER, DESKTOP_DOC]]) && same((pg.docs()[0]![2] as any).hidden, ['notes']), JSON.stringify([hid, pg.docs()]));
check('a second shell on the same database shows the same desktop', await (async () => {
  const other = createAmberxShell({ db });
  other.install({ id: 'notes', label: 'Notes' });
  other.install({ id: 'files', label: 'Files' });
  return same((await other.desktop()).tiles.map((t) => t.id), ['files']) && !(await shell.desktop()).tiles.some((t) => t.id === 'notes');
})());

// an app's data
check('voice: an app\'s save is a row of its own', ((await shell.voice('add a note buy milk')) as any).saved === true && same(pg.docs().find((d) => d[0] === 'plugins/notes'), ['plugins/notes', 'items/n1.json', { text: 'buy milk' }]));

// a plugin's settings: one row per setting, only what differs from the default
const set: any = await shell.voice('set timer default minutes to 9');
check('voice: a changed setting is one row in amberx_settings', set.ok === true && same(pg.settings(), [['plugins/timer', 'minutes', 9]]), JSON.stringify([set, pg.settings()]));
await shell.run('timer.settings.set', { key: 'sound', value: false });
check('a second setting is a second row', same(pg.settings(), [['plugins/timer', 'minutes', 9], ['plugins/timer', 'sound', false]]));
await shell.run('timer.settings.set', { key: 'sound', value: true });
check('a setting back on its default has no row', same(pg.settings(), [['plugins/timer', 'minutes', 9]]));
check('the saved setting is what the plugin reads', ((await shell.voice('show the timers')) as any).minutes === 9);

// a plugin's tables
await shell.voice('start a timer for eggs');
await shell.voice('start a timer for tea');
await shell.run('timer-laps.add');
check('voice: a table row is one row in amberx_rows, under the plugin and its table', same(pg.rows(), [
  ['plugins/timer-laps', 'laps', 'lap-1', { at: 1 }], ['plugins/timer', 'timers', 't1', { name: 'eggs', minutes: 9 }], ['plugins/timer', 'timers', 't2', { name: 'tea', minutes: 9 }],
]), JSON.stringify(pg.rows()));
await shell.voice('drop timer t2');
check('voice: a deleted row is gone from the table', same(pg.rows().map((r) => r[2]), ['lap-1', 't1']) && same(((await shell.run('timer.show')) as any).timers, ['t1']));

// turned off: data stays; back on: it is read from Postgres again
await loader.unload('timer');
check('turned off: the rows stay in Postgres', same(pg.settings(), [['plugins/timer', 'minutes', 9]]) && pg.rows().length === 2);
await loader.loadAll();
check('turned back on: the plugin reads its saved rows', same(await shell.run('timer.show').then((r: any) => [r.timers, r.minutes]), [['t1'], 9]));
await shell.run('timer.settings.reset');
check('reset: the settings rows are gone', same(pg.settings(), []));
await shell.run('timer.settings.set', { key: 'minutes', value: 3 });

// uninstall: nothing left behind, in the shell or in Postgres
const gone: any = await loader.uninstall('timer');
const left = await loader.leftovers('timer');
const leftLaps = await loader.leftovers('timer-laps');
check('uninstalled: every row of the plugin and of the plugin that left with it is removed', gone.ok === true && gone.data === 'removed' && left.clean && leftLaps.clean && same(left.data, []) && same(pg.settings(), []) && same(pg.rows(), [])
  && same(await db.keys('plugins/timer'), []) && same(await db.keys('plugins/timer-laps'), []), JSON.stringify([gone, left, pg.rows(), pg.settings()]));
check('uninstalled: the others keep their rows', same(pg.docs().map((d) => d[0]).sort(), ['plugins/amberx-shell', 'plugins/notes']));
await shell.uninstall('notes');
check('an uninstalled app leaves the saved desktop', same((pg.docs().find((d) => d[0] === SHELL_STORE_OWNER)![2] as any).hidden, []));
loader.dispose();

check('Postgres was sent only the database\'s own statements, each under the shell\'s or a plugin\'s own owner', pg.sent.length > 40 && pg.sent.filter((x) => !x.name.startsWith('schema:')).every((x) => x.params[0] === SHELL_STORE_OWNER || /^plugins\/(notes|timer|timer-laps)$/.test(String(x.params[0]))), [...new Set(pg.sent.map((x) => String(x.params[0])))].join(', '));

/* ------------------------------------------------------------------ Postgres down or not there: nothing is kept anywhere else */

{
  let down = false;
  const flaky = postgres();
  const refused = () => Promise.reject(new Error('connection refused'));
  const fdb = createAmberxDb({ sql: { query: (t, p) => (down ? refused() : flaky.sql.query(t, p)), connect: () => (down ? refused() : flaky.sql.connect()) } });
  await fdb.migrate();
  const s = createAmberxShell({ db: fdb });
  s.install({ id: 'notes', label: 'Notes', commands: [{ id: 'save', label: 'Save', run: (_a, ctx) => ctx.store.set('a.json', { n: 1 }) }, { id: 'bad', label: 'Bad', run: (_a, ctx) => ctx.store.set('../x.json', {}) }] });
  down = true;
  const r: any = await s.run('notes.save');
  check('Postgres down: a save fails and says so, and nothing is kept in memory or on disk', r.ok === false && r.code === 'failed' && /connection refused/.test(r.message) && flaky.count() === 0);
  down = false;
  check('Postgres back: the save is a row', ((await s.run('notes.save')) as any).ok === true && flaky.count() === 1);
  check('a path that leaves the owner is refused as invalid', ((await s.run('notes.bad')) as any).code === 'invalid' && flaky.count() === 1);

  const bare = createAmberxShell();
  bare.install({ id: 'notes', label: 'Notes', commands: [{ id: 'save', label: 'Save', run: (_a, ctx) => ctx.store.set('a.json', {}) }] });
  const bareLoader = createPluginLoader({ shell: bare, source: () => [timer] });
  await bareLoader.loadAll();
  check('no database: the shell and the plugin still run', bare.db === null && ((await bare.voice('show the timers')) as any).code === 'not_available' && same((await bare.desktop()).tiles.map((t) => t.id).sort(), ['notes', 'timer']));
  check('no database: every save answers not_available', ((await bare.run('notes.save')) as any).code === 'not_available' && ((await bare.run('timer.settings.set', { key: 'minutes', value: 2 })) as any).code === 'not_available'
    && ((await bare.voice('start a timer for eggs')) as any).code === 'not_available' && ((await bare.voice('hide notes')) as any).code === 'not_available');
  check('no database: uninstall still works and says there was nowhere to save', ((await bareLoader.uninstall('timer')) as any).data === 'no store here');
  bareLoader.dispose();
}

/* ------------------------------------------------------------------ and through all of that, not one write */

check('nothing was written to a disk or kept in a browser: no data file, no settings file, nothing', writes.length === 0, writes.join(' | '));

for (const u of untrap) u();
mod.syncBuiltinESMExports?.();
for (const [name, was] of browserWas) { if (was) Object.defineProperty(g, name, was); else delete g[name]; }

console.log(`amberx-no-disk-writes: ${passed} passed, ${failed} failed (${own.length} files read, ${pg.sent.length} statements sent)`);
if (failed) g.process.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
