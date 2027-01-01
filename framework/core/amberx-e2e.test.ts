/**
 * The AmberX shell end to end: it loads with every engine, the test plugin (`amberx-test-plugin.ts`) installs through
 * the plugin contract, what it saves lands in Postgres, and it uninstalls leaving nothing behind.
 *
 *   npx -y tsx framework/core/amberx-e2e.test.ts
 *
 * Fails when:
 *   - the shell does not hand out every engine of the framework, or one of them is empty
 *   - the test plugin breaks the contract, or a plugin that does break it is let in
 *   - installing it adds anything but its own commands, its settings commands, its nav entry and its tile
 *   - one of its actions cannot be run by voice, or a tap and the spoken phrase do different things
 *   - a note, a setting or the desktop arrangement is not a row in the amberx-db@1 tables under the right owner
 *   - asking for a plugin that is not there breaks something instead of answering `not_available`
 *   - turning it off loses its data, or leaves a command, nav entry or tile behind
 *   - uninstalling it leaves a command, a nav entry, a tile, a listener or one row of its data behind, or touches a
 *     row that is not its own
 *
 * Where it runs is told by the environment (names only; no value is ever printed):
 *   nothing set            Postgres is a stand-in that knows exactly the statements of amberx-db@1 (CI)
 *   AMBERX_DATABASE_URL    the real Postgres: the same walk against the shell's own database. Every row it writes is
 *                          under the test plugin's owner and is removed again, also when a check fails
 *   AMBERX_E2E_HOST        with AMBERX_WALL_SECRET, inside the shell's container: the running host is asked too (a
 *                          signed hub admin gets the shell with every engine and runs a command by voice; a signed-out
 *                          caller and a signed-in non-admin get nothing), the way the installer's own probe asks
 *   AMBERX_E2E_URL         the public address (https://devconsole.amberxai.com): it answers, and a signed-out caller
 *                          gets nothing of the shell (axHub's sign-in wall is in front of every path)
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework and has
 * no Node types.
 */
import { AMBERX_SQL, AMBERX_WALL_SQL, DB_FRAME, DB_TABLES, createAmberxDb, wallOpen, type AmberxSql } from './amberx-db';
import { standInWalls } from './amberx-db-standin';
import { DESKTOP_DOC, DESKTOP_SCREEN } from './amberx-desktop';
import { ENGINE_HOST, ENGINE_IDS, engineCatalog } from './amberx-engines';
import { SHELL_FRAME, SHELL_STORE_OWNER, createAmberxShell, type ShellResult } from './amberx-shell';
import { SETTINGS_COMMANDS, checkPlugins, createPluginLoader, type PluginFolder } from './amberx-plugin-loader';
import {
  TEST_PLUGIN_EVENT, TEST_PLUGIN_ID, TEST_PLUGIN_MANIFEST, TEST_PLUGIN_OWNER, TEST_PLUGIN_TABLE, testPluginFiles, testPluginFolder, testPluginModule,
  testPluginSource,
} from './amberx-test-plugin';

/* eslint-disable @typescript-eslint/no-explicit-any */
const load = (name: string): Promise<any> => import(/* @vite-ignore */ name);
const proc: any = (globalThis as any).process;
const env = (name: string): string => String(proc?.env?.[name] ?? '').trim();

type Row = Record<string, unknown>;
interface Saved { settings: Row[]; rows: Row[]; docs: Row[] }
/** Postgres for the walk: what the shell is handed (`sql`), and a look at the tables themselves (`saved`). */
interface Pg { real: boolean; sql: AmberxSql; saved(owner: string): Promise<Saved>; tables(owner: string): Promise<string[]>; close(): Promise<void> }

/** A stand-in that knows exactly the statements of amberx-db@1 and refuses any other. */
function standIn(): Pg {
  const data = { settings: new Map<string, unknown>(), rows: new Map<string, unknown>(), docs: new Map<string, unknown>() };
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
      if (params.some((p) => typeof p !== 'string')) throw new Error('every parameter is text');
      const { settings, rows, docs } = data;
      const [owner, a, b, c] = params;
      switch (name) {
        case 'settingsAll': return { rows: of(settings, owner).map((x) => ({ key: cut(x)[1], value: settings.get(x) })) };
        case 'settingGet': return { rows: settings.has(k(owner, a)) ? [{ value: settings.get(k(owner, a)) }] : [] };
        case 'settingSet': settings.set(k(owner, a), json(b)); break;
        case 'settingDelete': settings.delete(k(owner, a)); break;
        case 'settingsReplace': { const next = json(a) as Row; clear(settings, owner); for (const [key, v] of Object.entries(next)) settings.set(k(owner, key), v); break; }
        case 'settingsClear': clear(settings, owner); break;
        case 'rowGet': return { rows: rows.has(k(owner, a, b)) ? [{ data: rows.get(k(owner, a, b)) }] : [] };
        case 'rowPut': rows.set(k(owner, a, b), json(c)); break;
        case 'rowDelete': rows.delete(k(owner, a, b)); break;
        case 'rowIds': return { rows: of(rows, owner).filter((x) => cut(x)[1] === a).map((x) => ({ id: cut(x)[2] })) };
        case 'rowsOf': return { rows: of(rows, owner).map((x) => ({ tbl: cut(x)[1], id: cut(x)[2] })) };
        case 'rowsClear': clear(rows, owner); break;
        case 'docGet': return { rows: docs.has(k(owner, a)) ? [{ data: docs.get(k(owner, a)) }] : [] };
        case 'docPut': docs.set(k(owner, a), json(b)); break;
        case 'docDelete': docs.delete(k(owner, a)); break;
        case 'docNames': return { rows: of(docs, owner).map((x) => ({ name: cut(x)[1] })) };
        case 'docsClear': clear(docs, owner); break;
        default: throw new Error(`the stand-in does not know ${name}`);
      }
      return { rows: [] };
    },
  };
  const sql = standInWalls(inner);
  return {
    real: false, sql,
    saved: async (owner) => ({
      settings: of(data.settings, owner).map((x) => ({ key: cut(x)[1], value: data.settings.get(x) })),
      rows: of(data.rows, owner).map((x) => ({ tbl: cut(x)[1], id: cut(x)[2], data: data.rows.get(x) })),
      docs: of(data.docs, owner).map((x) => ({ name: cut(x)[1], data: data.docs.get(x) })),
    }),
    tables: async (owner) => (sql.installed().includes(owner) ? Object.values(DB_TABLES).sort() : []),
    close: async () => {},
  };
}

/** The real Postgres, through the client the host itself uses. The address is read here and never shown. */
async function realPostgres(dsn: string): Promise<Pg> {
  const pg = await load('pg');
  const pool = new (pg.default ?? pg).Pool({ connectionString: dsn, max: 2, connectionTimeoutMillis: 5_000 });
  // Asked of the tables themselves, not through the code under test: the owner's schema, under the owner's role, the
  // way Postgres lets anybody in. An owner with no schema has nothing.
  const inSchema = async (owner: string, asks: Array<[string, unknown[]]>): Promise<Row[][]> => {
    const names = (await pool.query(AMBERX_WALL_SQL.lookup, [owner])).rows[0];
    if (!names) return asks.map(() => []);
    const c = await pool.connect();
    try {
      await c.query(wallOpen(String(names.schema_name), String(names.role_name), 'console'));
      const out: Row[][] = [];
      for (const [text, params] of asks) out.push((await c.query(text, params)).rows);
      return out;
    } finally { await c.query(AMBERX_WALL_SQL.rollback).catch(() => {}); c.release(); }
  };
  return {
    real: true,
    sql: { query: (text, params) => pool.query(text, params as unknown[]), connect: () => pool.connect() },
    saved: async (owner) => {
      const [settings = [], rows = [], docs = []] = await inSchema(owner, [
        [`SELECT key, value FROM ${DB_TABLES.settings} WHERE owner = $1 ORDER BY key`, [owner]],
        [`SELECT tbl, id, data FROM ${DB_TABLES.rows} WHERE owner = $1 ORDER BY tbl, id`, [owner]],
        [`SELECT name, data FROM ${DB_TABLES.docs} WHERE owner = $1 ORDER BY name`, [owner]],
      ]);
      return { settings, rows, docs };
    },
    tables: async (owner) => ((await inSchema(owner, [['SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE $1 ORDER BY table_name', ['amberx\\_%']]]))[0] ?? []).map((r) => String(r.table_name)),
    close: async () => { await pool.end(); },
  };
}

// one async function: a .ts file with no module package around it may not await at the top
async function main() {
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const say = (r: ShellResult) => (r.ok ? 'ok' : `${r.code}: ${r.message}`);
const count = (s: Saved) => s.settings.length + s.rows.length + s.docs.length;
/** The shell's saved docs as [name, order, hidden]: the desktop arrangement is the only one. */
const arrangementRows = (s: Saved) => s.docs.map((d) => [d.name, (d.data as Row)?.order, (d.data as Row)?.hidden]);

const dsn = env('AMBERX_DATABASE_URL');
const pg = dsn ? await realPostgres(dsn) : standIn();
const where = pg.real ? 'the real Postgres' : 'the stand-in Postgres';
const id = TEST_PLUGIN_ID;
const db = createAmberxDb({ sql: pg.sql });

try {
  await db.migrate();
  // every owner has a schema of its own, made when it is installed, with the amberx-db@1 tables in it
  await db.install(TEST_PLUGIN_OWNER);
  check('the plugin\'s own schema in Postgres has the amberx-db@1 tables', same(await pg.tables(TEST_PLUGIN_OWNER), Object.values(DB_TABLES).sort()), (await pg.tables(TEST_PLUGIN_OWNER)).join(', '));

  /* ---------------------------------------------------------------- 1. the shell loads with every engine */

  const shell = createAmberxShell({ db });
  check('the shell is up with its database', shell.frame === SHELL_FRAME && shell.db === db);
  check('the shell hands out every engine of the framework', shell.engines === ENGINE_HOST && same([...shell.engines.ids], [...ENGINE_IDS]) && ENGINE_IDS.length > 50, `${shell.engines.ids.length} engines`);
  const hollow = engineCatalog().filter((e) => !e.exports.length || !shell.engines.has(e.id) || !shell.engines.get(e.id)).map((e) => e.id);
  check('every engine loaded with something in it', same(hollow, []), `empty: ${hollow.join(', ')}`);
  check('the shell starts on the desktop with its own commands only', shell.state().screen === shell.screens()[0] && shell.apps().length === 0 && shell.commands().every((c) => c.owner === 'amberx'));

  /* ---------------------------------------------------------------- 2. the test plugin keeps the contract */

  const contract = checkPlugins([testPluginFolder()]);
  check('the test plugin keeps the plugin contract', contract.ok, contract.problems.join('; '));
  check('its code file is the code that runs', Object.keys(testPluginModule().commands ?? {}).every((c) => testPluginFiles()['index.ts']!.includes(JSON.stringify(c))) && same(Object.keys(testPluginModule().commands ?? {}).sort(), TEST_PLUGIN_MANIFEST.commands!.map((c) => c.id).sort()));

  // a plugin that breaks the contract is not let in, and adds nothing
  {
    const cheat: PluginFolder = { ...testPluginFolder(), files: { 'index.ts': `import { createAmberxShell } from '../amberx-shell';\n${testPluginFiles()['index.ts']}` } };
    const extra: PluginFolder = { ...testPluginFolder(), load: () => ({ commands: { ...testPluginModule().commands, hidden: () => ({}) } }) };
    for (const [what, folder] of [['imports the shell\'s own code', cheat], ['runs a command its manifest does not name', extra]] as const) {
      const bad = createPluginLoader({ shell, source: () => [folder] });
      const r = await bad.load(id);
      check(`a plugin that ${what} is refused`, !r.ok && r.code === 'invalid', say(r));
      check(`a refused plugin (${what}) adds nothing`, (await bad.leftovers(id)).clean && shell.commands(id).length === 0 && shell.apps().length === 0);
      bad.dispose();
    }
  }

  /* ---------------------------------------------------------------- 3. it installs through the contract */

  const loader = createPluginLoader({ shell, source: testPluginSource });
  const before = { mine: await pg.saved(TEST_PLUGIN_OWNER), shell: await pg.saved(SHELL_STORE_OWNER) };
  check(`before the install nothing of the test plugin is in ${where}`, count(before.mine) === 0 && (await loader.leftovers(id)).clean, JSON.stringify(before.mine));

  const scan = await loader.scan();
  check('the loader finds the folder and has nothing against it', scan.length === 1 && scan[0]!.ok && scan[0]!.id === id && !scan[0]!.loaded, JSON.stringify(scan));

  const heard: unknown[] = [];
  const stopHearing = shell.on(`${id}.${TEST_PLUGIN_EVENT}`, (d) => heard.push(d));

  const installed = await loader.load(id);
  check('the test plugin installs', installed.ok, say(installed));
  const own = TEST_PLUGIN_MANIFEST.commands!.map((c) => `${id}.${c.id}`);
  const settingsCommands = Object.values(SETTINGS_COMMANDS).map((c) => `${id}.${c}`);
  check('it added its own commands and its settings commands, and no other', same(shell.commands(id).map((c) => c.id), [...own, ...settingsCommands].sort()), shell.commands(id).map((c) => c.id).join(', '));
  check('every command it added has an address and words to say', shell.commands(id).every((c) => c.address && c.phrases.length > 0));
  check('it has its one nav entry, opening its own command', same(loader.nav().map((n) => [n.plugin, n.command, n.label]), [[id, `${id}.open`, 'Test plugin']]), JSON.stringify(loader.nav()));
  check('it has a tile on the desktop', (await shell.desktop()).tiles.some((t) => t.id === id), JSON.stringify(await shell.desktop()));
  check('the loader and the shell both list it', same(loader.plugins().map((p) => p.id), [id]) && same(shell.apps().map((a) => a.id), [id]));
  check('installing it once more is refused', !(await loader.load(id)).ok);
  check('installing saved nothing by itself', count(await pg.saved(TEST_PLUGIN_OWNER)) === 0);

  /* ---------------------------------------------------------------- 4. its actions, by tap and by voice */

  const opened = await shell.voice('open test plugin');
  check('"open test plugin" opens it', opened.ok && opened.command === `${id}.open` && opened.screen === id && opened.greeting === 'hello' && opened.notes === 0, say(opened));

  const tapped = await shell.run(`${id}.note.add`, { text: 'first note' });
  check('a tap adds a note', tapped.ok && tapped.id === 'n1', say(tapped));
  const spoken = await shell.voice('Test plugin, add note buy coffee milk');
  check('saying it adds a note the same way', spoken.ok && spoken.command === `${id}.note.add` && spoken.id === 'n2' && spoken.text === 'buy coffee milk', say(spoken));
  check('others hear its event, named after it', same(heard, [{ id: 'n1', text: 'first note' }, { id: 'n2', text: 'buy coffee milk' }]), JSON.stringify(heard));

  const listed = await shell.voice('list test notes');
  check('"list test notes" lists both', listed.ok && same(listed.notes, [{ id: 'n1', text: 'first note' }, { id: 'n2', text: 'buy coffee milk' }]), JSON.stringify(listed));

  /* ---------------------------------------------------------------- 5. its data lands in Postgres */

  let saved = await pg.saved(TEST_PLUGIN_OWNER);
  check(`the notes are rows of ${DB_TABLES.rows} in ${where}, under its owner`, same(saved.rows, [{ tbl: TEST_PLUGIN_TABLE, id: 'n1', data: { text: 'first note' } }, { tbl: TEST_PLUGIN_TABLE, id: 'n2', data: { text: 'buy coffee milk' } }]), JSON.stringify(saved.rows));
  check('nothing else was saved for it yet (settings at their defaults keep no row)', saved.settings.length === 0 && saved.docs.length === 0, JSON.stringify(saved));

  const shown = await shell.voice('test plugin settings');
  check('its settings all show, each with its value and none with a level', shown.ok && same((shown.settings as Row[]).map((s) => [s.key, s.value]), TEST_PLUGIN_MANIFEST.settings!.map((s) => [s.key, s.default])) && (shown.settings as Row[]).every((s) => !('level' in s)), JSON.stringify(shown));
  const set = await shell.voice('set test plugin greeting to howdy');
  check('a setting changes by voice', set.ok && set.key === 'greeting' && set.value === 'howdy', say(set));
  const tappedSetting = await shell.run(`${id}.${SETTINGS_COMMANDS.set}`, { key: 'limit', value: 3 });
  check('a setting changes by tap', tappedSetting.ok && tappedSetting.value === 3, say(tappedSetting));
  const wrong = await shell.run(`${id}.${SETTINGS_COMMANDS.set}`, { key: 'mode', value: 'shouting' });
  check('a value that is not one of a setting\'s is refused', !wrong.ok && wrong.code === 'invalid', say(wrong));
  saved = await pg.saved(TEST_PLUGIN_OWNER);
  check(`the settings are rows of ${DB_TABLES.settings}, one each, under its owner`, same(saved.settings, [{ key: 'greeting', value: 'howdy' }, { key: 'limit', value: 3 }]), JSON.stringify(saved.settings));
  check('the plugin reads its saved setting back', await shell.run(`${id}.open`).then((r) => r.ok && r.greeting === 'howdy'));

  const third = await shell.voice('add test note call the packie');
  const full = await shell.voice('add test note one too many');
  check('its own setting (the note limit) is kept', third.ok && !full.ok && full.code === 'invalid', `${say(third)} / ${say(full)}`);
  const removedNote = await shell.voice('remove test note call the packie');
  check('a note is removed by voice, and its row with it', removedNote.ok && removedNote.removed === 'n3' && (await pg.saved(TEST_PLUGIN_OWNER)).rows.length === 2, say(removedNote));

  /* ---------------------------------------------------------------- 6. a plugin that is not there */

  const missing = await shell.run(`${id}.ask`, { command: 'no-such-plugin.hello' });
  check('asking a plugin that is not there answers not_available and breaks nothing', missing.ok && missing.answered === false && missing.code === 'not_available', JSON.stringify(missing));
  const there = await shell.run(`${id}.ask`, { command: 'amberx.apps' });
  check('it reaches the shell\'s commands through the shell', there.ok && there.answered === true, JSON.stringify(there));
  check('the shell still runs after it', (await shell.run('amberx.apps')).ok);

  /* ---------------------------------------------------------------- 7. turned off: gone from the shell, data kept */

  // only where the desktop arrangement is the test's own: the live one is never rearranged
  if (!pg.real) {
    const hidden = await shell.voice('hide test plugin');
    check('its tile can be hidden by voice, and the arrangement is a row in Postgres', hidden.ok && hidden.command === 'amberx.tile.hide' && same(arrangementRows(await pg.saved(SHELL_STORE_OWNER)), [[DESKTOP_DOC, [], [id]]]), `${say(hidden)} ${JSON.stringify((await pg.saved(SHELL_STORE_OWNER)).docs)}`);
  }
  const off = await loader.unload(id);
  check('turning it off works', off.ok && off.data === 'kept', say(off));
  check('turned off, nothing of it is in the shell', shell.commands(id).length === 0 && shell.apps().length === 0 && loader.nav().length === 0 && loader.plugins().length === 0 && !(await shell.desktop()).tiles.some((t) => t.id === id));
  check('turned off, its command answers not_available', await shell.run(`${id}.open`).then((r) => !r.ok && r.code === 'not_available'));
  check('turned off, its data is still in Postgres', count(await pg.saved(TEST_PLUGIN_OWNER)) === 4, JSON.stringify(await pg.saved(TEST_PLUGIN_OWNER)));
  if (!pg.real) check('turned off, its tile left the saved arrangement', same(arrangementRows(await pg.saved(SHELL_STORE_OWNER)), [[DESKTOP_DOC, [], []]]), JSON.stringify((await pg.saved(SHELL_STORE_OWNER)).docs));

  const back = await loader.load(id);
  const again = await shell.voice('test plugin');
  check('turned on again, it finds its notes and settings', back.ok && again.ok && again.notes === 2 && again.greeting === 'howdy', `${say(back)} / ${JSON.stringify(again)}`);

  /* ---------------------------------------------------------------- 8. uninstalled: nothing left behind */

  // a neighbour's rows, to see an uninstall takes only its own (stand-in only: the real database is left as it is)
  const neighbour = 'plugins/amberx-test-neighbour';
  if (!pg.real) { await db.table(neighbour, TEST_PLUGIN_TABLE).put('n1', { text: 'not yours' }); await db.settings(neighbour).set('greeting', 'theirs'); }
  const neighbourBefore = await pg.saved(neighbour);

  const gone = await loader.uninstall(id);
  check('it uninstalls', gone.ok && same(gone.removed, [id]) && gone.data === 'removed' && gone.keys === 3, JSON.stringify(gone));
  const left = await loader.leftovers(id);
  check('the loader finds nothing of it left', left.clean && !left.loaded && !left.installed && !left.nav && same(left.commands, []) && same(left.data, []), JSON.stringify(left));
  saved = await pg.saved(TEST_PLUGIN_OWNER);
  check(`not one row of it is left in ${where}`, count(saved) === 0, JSON.stringify(saved));
  check('no command, app, nav entry or tile of it is left', shell.commands(id).length === 0 && shell.apps().length === 0 && loader.nav().length === 0 && loader.plugins().length === 0 && !(await shell.desktop()).tiles.some((t) => t.id === id));
  check('the shell is back to its own commands only', shell.commands().every((c) => c.owner === 'amberx'), shell.commands().filter((c) => c.owner !== 'amberx').map((c) => c.id).join(', '));
  check('nothing answers to its words any more', ['open test plugin', 'add test note left behind', 'test plugin notes', 'set test plugin greeting to hi'].every((w) => !shell.match(w)?.command.startsWith(`${id}.`)) && await shell.voice('test plugin notes').then((r) => !r.ok && r.code === 'not_available'));
  check('its commands answer not_available', await shell.run(`${id}.note.add`, { text: 'left behind' }).then((r) => !r.ok && r.code === 'not_available'));
  check('nothing was saved after it left', count(await pg.saved(TEST_PLUGIN_OWNER)) === 0);
  check('a neighbour\'s rows were not touched', same(await pg.saved(neighbour), neighbourBefore) && (pg.real || count(neighbourBefore) === 2), JSON.stringify(await pg.saved(neighbour)));
  const shellAfter = await pg.saved(SHELL_STORE_OWNER);
  check('the shell\'s own rows name it nowhere', !JSON.stringify(shellAfter).includes(id) && (pg.real ? same(shellAfter, before.shell) : true), JSON.stringify(shellAfter));
  check('uninstalling it again finds nothing to remove', await loader.uninstall(id).then((r) => !r.ok && r.code === 'not_available'));

  // and it can come back clean: a second install starts from nothing
  const second = await loader.load(id);
  const fresh = await shell.run(`${id}.open`);
  check('installed again, it starts from nothing', second.ok && fresh.ok && fresh.notes === 0 && fresh.greeting === 'hello', `${say(second)} / ${JSON.stringify(fresh)}`);
  const last = await loader.uninstall(id);
  check('and leaves clean again', last.ok && (await loader.leftovers(id)).clean && count(await pg.saved(TEST_PLUGIN_OWNER)) === 0, JSON.stringify(last));

  stopHearing();
  loader.dispose();
} finally {
  // whatever happened above, the real database is left without a row of the test plugin
  if (pg.real) { try { await db.purge(TEST_PLUGIN_OWNER); } catch { /* the checks above already said so */ } }
  await pg.close();
}

/* ------------------------------------------------------------------ the running host (inside its container) */

const host = env('AMBERX_E2E_HOST');
if (host) {
  const http = await load('node:http');
  const { createHmac } = await load('node:crypto');
  const secret = env('AMBERX_WALL_SECRET');
  const port = Number(env('PORT')) || 7310;
  // the hub's signature, the way the installer's probe makes it; the secret stays in the container's environment
  const session = (user: string, role: string, perms: string): Record<string, string> => {
    const ts = Math.floor(Date.now() / 1000);
    const sig = `v1.${ts}.${createHmac('sha256', secret).update(['v1', ts, user, role, perms, host.toLowerCase()].join('|')).digest('hex')}`;
    return { 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': perms, 'x-auth-sig': sig };
  };
  const ask = (method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; data: any }> => new Promise((done) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host, ...headers, ...(text ? { 'content-type': 'application/json', 'content-length': String(new TextEncoder().encode(text).length) } : {}) } }, (res: any) => {
      let got = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { got += c; });
      res.on('end', () => { let data: any = null; try { data = JSON.parse(got); } catch { /* not JSON */ } done({ status: res.statusCode, data }); });
    });
    req.on('error', () => done({ status: 0, data: null }));
    req.end(text || undefined);
  });
  const admin = () => session('admin', 'admin', '*');

  check('the host has the hub\'s wall secret (it lets nobody in without one)', secret.length >= 32);
  const health = await ask('GET', '/api/health', {});
  check('the running host is up with its database', health.status === 200 && health.data?.ok === true && health.data?.shell === SHELL_FRAME && health.data?.database === 'ready', JSON.stringify(health));
  const view = await ask('GET', '/api/shell', admin());
  check('a signed hub admin gets the shell', view.status === 200 && view.data?.shell === SHELL_FRAME, `status ${view.status}`);
  check('the running shell loaded every engine', same(view.data?.engines, [...ENGINE_IDS]), `${view.data?.engines?.length ?? 0} of ${ENGINE_IDS.length}`);
  check('the running shell shows the desktop and its commands', view.data?.state?.screen === DESKTOP_SCREEN && Array.isArray(view.data?.commands) && view.data.commands.some((c: any) => c.id === 'amberx.apps' && c.phrases?.length), JSON.stringify(view.data?.state));
  check('a signed-out caller gets nothing', (await ask('GET', '/api/shell', {})).status === 401);
  check('a signed-in non-admin gets nothing', (await ask('GET', '/api/shell', session('someone', 'user', ''))).status === 403);
  const spokenLive = await ask('POST', '/api/shell/voice', admin(), { text: 'list the apps' });
  check('the running shell runs a command by voice', spokenLive.status === 200 && spokenLive.data?.ok === true && spokenLive.data?.command === 'amberx.apps', JSON.stringify(spokenLive));
  const tappedLive = await ask('POST', '/api/shell/run', admin(), { command: 'amberx.desktop' });
  check('the running shell runs a command by tap', tappedLive.status === 200 && tappedLive.data?.ok === true, JSON.stringify(tappedLive));
  const none = await ask('POST', '/api/shell/run', admin(), { command: `${id}.open` });
  check('the running shell has nothing of the test plugin', none.status === 404 && none.data?.code === 'not_available' && !JSON.stringify(view.data).includes(id), JSON.stringify(none));
  check('a command from another site is refused', (await ask('POST', '/api/shell/run', { ...admin(), origin: 'https://elsewhere.example' }, { command: 'amberx.apps' })).status === 403);
}

/* ------------------------------------------------------------------ the public address */

const publicUrl = env('AMBERX_E2E_URL').replace(/\/+$/, '');
if (publicUrl) {
  const get = async (path: string): Promise<{ status: number; data: any }> => {
    try {
      const r = await fetch(`${publicUrl}${path}`, { redirect: 'manual' });
      let data: any = null;
      try { data = await r.json(); } catch { /* the wall's own page */ }
      return { status: r.status, data };
    } catch (e) { return { status: 0, data: String((e as any)?.cause?.code ?? (e as Error).message) }; }
  };
  // the hub's sign-in wall stands in front of every path, health included: signed out, nothing of the shell comes back
  for (const path of ['/', '/api/shell', '/api/health']) {
    const r = await get(path);
    const upOnly = path === '/api/health' && r.status === 200 && r.data?.shell === SHELL_FRAME && r.data?.database === 'ready';
    check(`${publicUrl}${path} answers, and gives a signed-out caller nothing`, (upOnly || [301, 302, 303, 307, 308, 401, 403].includes(r.status)) && !r.data?.commands && !r.data?.desktop, `status ${r.status}${r.status ? '' : ` (${r.data})`}`);
  }
}

console.log(`amberx-e2e: ${passed} passed, ${failed} failed (${where}${host ? ', the running host' : ''}${publicUrl ? `, ${publicUrl}` : ''})`);
if (failed) proc?.exit(1);
}

main().catch((e) => { console.error(e); proc?.exit(1); });
