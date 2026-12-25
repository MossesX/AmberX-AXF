/**
 * Build Studio's data and settings are rows in Postgres on axHub, and nothing else (build-studio-store@1).
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/store.test.ts
 *
 * The store runs here the way it runs in the Dev Console: inside the shell's plugin loader, on the shell's database
 * (amberx-db@1) behind its walls, with a stand-in Postgres that knows only the database's own statements.
 *
 * Fails when:
 *   - any code file of the plugin's folder can write a file, use browser storage or a cookie, or reach the file
 *     system (every file is read, whoever wrote it)
 *   - anything is written to a disk or kept in a browser while plans, the archive, the test log and the settings are
 *     saved (every way to write a file is trapped while they run)
 *   - a saved plan, part, archived row, test run or setting is not a row of `plugins/build-studio` in Postgres, or a
 *     statement is sent for any other owner
 *   - the plugin's `plugin.json` (once the folder has one) does not name every table and setting of the store
 *   - what was saved does not come back the same, in order, on a store that remembers nothing
 *   - a save writes rows that did not change, or writes over a newer revision
 *   - a write cut off half way leaves a plan in the live list and the archive at once, or loses one
 *   - a number Brett sets is saved outside its range, or a change of one is not recorded
 *   - uninstalling the plugin leaves a row or a setting behind
 */
import { AMBERX_SQL, createAmberxDb } from '../../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../../framework/core/amberx-db-standin';
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginFolder, type PluginManifest } from '../../../../framework/core/amberx-plugin-loader';
import type { PluginContext, PluginTable } from '../../../../framework/core/amberx-plugin-contract';
import { CONTRACT } from './contract';
import { ARCHIVE_SCHEMA } from './model';
import { KNOBS, SETTINGS, TABLES, knobRead, knobValue, partRow, rowKey, type Row } from './rows';
import { StoreError, createStore, type StoreContext } from './store';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);
const proc: any = (globalThis as any).process;
const ID = 'build-studio';
const OWNER = `plugins/${ID}`;

async function main() {
  const fsNs = await node('fs');
  const fs = fsNs.default ?? fsNs;
  const path = await node('path');
  const url = await node('url');
  const mod = await node('module');
  const here = path.dirname(url.fileURLToPath(import.meta.url));

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const codeOf = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return String((e as any)?.code ?? 'threw'); } };

  /* ---------------------------------------------------------------- the code cannot store anything by itself (read, not run) */

  // Ways of storing outside Postgres, spelled in parts so this file never holds the words it forbids.
  const WRITERS = [
    ...['write', 'append'].flatMap((w) => [`${w}FileSync`, `${w}File`]), `create${'WriteStream'}`, ...['mkdir', 'rename', 'copyFile', 'truncate', 'symlink'].flatMap((w) => [w, `${w}Sync`]),
    `open${'Sync'}`, `write${'Sync'}`, `cp${'Sync'}`,
  ];
  const BROWSER = [...['local', 'session'].map((w) => `${w}Storage`), `indexed${'DB'}`, `open${'Database'}`, `show${'SaveFilePicker'}`];
  const STORES_RE = new RegExp(`\\b(${[...WRITERS.filter((w) => !['mkdir', 'rename', 'truncate', 'symlink'].includes(w)), ...BROWSER].join('|')})\\b|document\\s*\\.\\s*cookie`);
  const FILE_SYSTEM_RE = /['"`](?:node:)?(?:fs|fs\/promises|child_process|worker_threads|sqlite|os)['"`]|\brequire\s*\(|\bDeno\s*\.|\bBun\s*\./;
  const CREDENTIAL_RE = /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)\b\s*[:=]\s*['"`][^'"`]+['"`]/i;

  const codeFiles: string[] = [];
  const walk = (dir: string, rel = '') => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), at);
      else if (/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(e.name) && !/\.test\.[a-z]+$/.test(e.name)) codeFiles.push(at);
    }
  };
  walk(here);
  check('the store and the model are among the files read', codeFiles.includes('store.ts') && codeFiles.includes('rows.ts') && codeFiles.includes('model.ts'), codeFiles.join(', '));
  for (const f of codeFiles.sort()) {
    const bare = String(fs.readFileSync(path.join(here, f), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const hit = bare.match(STORES_RE);
    check(`${f} cannot write a file or use browser storage`, !hit, hit?.[0] ?? '');
    const reach = bare.match(FILE_SYSTEM_RE);
    check(`${f} does not reach the file system`, !reach, reach?.[0] ?? '');
    const cred = bare.match(CREDENTIAL_RE);
    check(`${f} holds no credential`, !cred, cred?.[0]?.slice(0, 30) ?? '');
  }
  check('the reading catches a file write, a browser save and a credential', STORES_RE.test(`fs.${'write'}FileSync("store.json", "{}")`) && STORES_RE.test(`${'local'}Storage.setItem("a", "b")`)
    && FILE_SYSTEM_RE.test(`import x from 'node:fs'`) && CREDENTIAL_RE.test(`const ${'pass'}word = "hunter2"`));
  const storeText: string = fs.readFileSync(path.join(here, 'store.ts'), 'utf8');
  const others = codeFiles.filter((f) => f !== 'store.ts' && /\bctx\s*\.\s*table\s*\(|\.table\s*\(\s*['"`]/.test(String(fs.readFileSync(path.join(here, f), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')));
  check('only the store reads and writes the plugin\'s tables', /ctx\.table\(/.test(storeText) && others.length === 0, others.join(', '));

  /* ---------------------------------------------------------------- the manifest names what the store keeps */

  const manifestFile = path.join(here, 'plugin.json');
  const shipped: any = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : null;
  if (shipped) {
    const tables = new Set((shipped.tables ?? []).map((t: any) => t.id));
    const settings = new Map<string, any>((shipped.settings ?? []).map((s: any) => [s.key, s]));
    check('plugin.json names every table of the store', TABLES.every((t) => tables.has(t.id)), TABLES.filter((t) => !tables.has(t.id)).map((t) => t.id).join(', '));
    check('plugin.json names every number Brett sets, a number on the contract\'s default', SETTINGS.every((s) => settings.get(s.key)?.type === 'number' && settings.get(s.key)?.default === s.default),
      SETTINGS.filter((s) => settings.get(s.key)?.type !== 'number' || settings.get(s.key)?.default !== s.default).map((s) => s.key).join(', '));
  }
  const pc = CONTRACT.pipelineControl;
  const knob = (key: string) => KNOBS.find((k) => k.key === key)!;
  check('the settings\' defaults and ranges are the contract\'s, not a second list', same([knob('buildsAtOnce'), knob('stepSlots'), knob('queueLimit'), knob('stepMinutes'), knob('loop.repeats')].map((k) => [k.default, k.min, k.max]),
    [pc.cap, pc.stepSlots, pc.queueLimit, pc.stepCap, pc.loopCheck.repeats!].map((r) => [r.default, r.min, r.max])) && KNOBS.length === 7);

  /* ---------------------------------------------------------------- Postgres (a stand-in that knows only the database's statements) */

  const names = new Map<string, string>(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const data = standInData();
  const sent: Array<{ name: string; owner: string; a: string; b: string }> = [];
  const inner = {
    query: async (text: string, params: unknown[] = []) => {
      sent.push({ name: names.get(text) ?? text, owner: String(params[0]), a: String(params[1] ?? ''), b: String(params[2] ?? '') });
      return data.query(text, params);
    },
  };
  const WRITES = ['rowPut', 'rowDelete', 'settingSet', 'settingDelete', 'settingsReplace', 'settingsClear', 'rowsClear', 'docPut', 'docDelete', 'docsClear'];
  const writesSince = (n: number) => sent.slice(n).filter((s) => WRITES.includes(s.name));
  const rowsNow = async (): Promise<string[]> => ((await data.query(AMBERX_SQL.rowsOf, [OWNER]))?.rows ?? []).map((r: any) => `${r.tbl}/${r.id}`).sort();
  const settingsNow = async (): Promise<Record<string, unknown>> => Object.fromEntries(((await data.query(AMBERX_SQL.settingsAll, [OWNER]))?.rows ?? []).map((r: any) => [r.key, r.value]));

  const db = createAmberxDb({ sql: standInWalls(inner) });
  await db.migrate();
  const shell = createAmberxShell({ db });

  // the plugin as the loader takes it: the shipped manifest when the folder has one, else the store's own tables and settings
  let ctx: PluginContext | null = null;
  const manifest = {
    $axf: 'amberx-plugin@1', id: ID, label: 'Build Studio', version: '0.0.0',
    commands: [{ id: 'probe', label: 'Build Studio store probe', phrases: ['build studio store probe'] }],
    settings: (shipped?.settings ?? SETTINGS).map((s: any) => ({ ...s })), tables: (shipped?.tables ?? TABLES).map((t: any) => ({ ...t })),
  } as unknown as PluginManifest;
  const folder: PluginFolder = { folder: ID, manifest, load: () => ({ commands: { probe: (_args, c) => { ctx = c; return { ok: true }; } } }) };
  const loader = createPluginLoader({ shell, source: () => [folder] });
  const all: any = await loader.loadAll();
  check('the plugin loads through the shell\'s loader', same(all.loaded, [ID]), JSON.stringify(all));
  await shell.run(`${ID}.probe`);
  check('the plugin is handed its tables and settings', !!ctx);
  if (!ctx) throw new Error('no plugin context');
  const real: PluginContext = ctx;

  /* ---------------------------------------------------------------- every way to write is trapped from here on */

  const diskWrites: string[] = [];
  const untrap: Array<() => void> = [];
  const trap = (holder: any, name: string, label: string) => {
    if (!holder || typeof holder[name] !== 'function') return;
    const was = holder[name];
    holder[name] = (...args: unknown[]) => {
      if (/^open/.test(name) && !/[wa+]/.test(String(args[1] ?? 'r'))) return was.apply(holder, args);
      diskWrites.push(`${label}.${name}(${String(args[0]).slice(0, 80)})`);
      throw new Error(`${label}.${name}: nothing may be written to a disk`);
    };
    untrap.push(() => { holder[name] = was; });
  };
  for (const w of [...WRITERS, 'open', 'rm', `rm${'Sync'}`, 'unlink', `unlink${'Sync'}`]) { trap(fs, w, 'fs'); trap(fs.promises, w.replace(/Sync$/, ''), 'fs.promises'); }
  mod.syncBuiltinESMExports?.();
  const g = globalThis as any;
  const browserWas = new Map<string, PropertyDescriptor | undefined>();
  for (const name of BROWSER.slice(0, 3)) {
    browserWas.set(name, Object.getOwnPropertyDescriptor(g, name));
    Object.defineProperty(g, name, { configurable: true, get: () => new Proxy({}, { get: (_t, p) => { diskWrites.push(`${name}.${String(p)}`); throw new Error(`${name}: nothing may be kept in the browser`); } }) });
  }
  try { fs[`${'write'}FileSync`](path.join(here, 'trap-probe.json'), '{}'); } catch { /* trapped */ }
  check('the trap catches a data file', diskWrites.length === 1 && !fs.existsSync(path.join(here, 'trap-probe.json')), diskWrites.join(' | '));
  diskWrites.length = 0;

  /* ---------------------------------------------------------------- plans: saved, read back, only what changed is written */

  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 25, 12, 0, tick++)).toISOString();
  // the rows as they are kept: the model's fill-ins are the model's (one check below reads through them)
  const fresh = (c: StoreContext = real) => createStore(c, { now, normalize: (d) => d });
  const plan = (id: string, title: string, extra: Row = {}) => ({ id, kind: 'plan', title, status: 'planned', notes: '', createdAt: now(), steps: [{ id: `${id}-s1`, title: 'First step', text: '', done: false }], ...extra });

  const store = fresh();
  const first = await store.load();
  check('an empty store reads as an empty document', first.rev === 0 && same(first.items, []) && (await rowsNow()).length === 0, JSON.stringify(first));

  const longText = 'Very long notes. '.repeat(6000);
  await store.change((doc) => {
    doc.items.push(plan('p-one', 'Port Build Studio'), plan('p-two', 'Nav menu instead of tabs', { notes: longText }), plan('p-three', 'Testing section'));
    doc.control = { paused: true, why: 'CI is red', by: 'brett', at: now() };
    doc.undo = [{ op: 'add', id: 'p-three' }];
  });
  check('each plan is its own row, each other part its own state row, and the head', same(await rowsNow(), ['items/p-one', 'items/p-three', 'items/p-two', 'state/head', `state/${partRow('control')}`, `state/${partRow('undo')}`]), (await rowsNow()).join(', '));
  const again = await fresh().load();
  check('a store that remembers nothing reads the same document back, in order', again.rev === 1 && same(again.items.map((i) => i.id), ['p-one', 'p-two', 'p-three']) && again.items[1]!.notes === longText
    && same(again.control, { paused: true, why: 'CI is red', by: 'brett', at: (again.control as any).at }) && same(again.undo, [{ op: 'add', id: 'p-three' }]), JSON.stringify({ rev: again.rev, ids: again.items.map((i) => i.id) }));

  let mark = sent.length;
  await store.change((doc) => { doc.items[0]!.title = 'Port Build Studio into Dev Console 2.0'; });
  const w1 = writesSince(mark).map((s) => `${s.name} ${s.a}/${s.b}`);
  check('a change to one plan writes that plan and the head (and the journal of the write), nothing else', same(w1, ['rowPut state/journal', 'rowPut items/p-one', 'rowPut state/head', 'rowDelete state/journal']), w1.join(' | '));

  mark = sent.length;
  await store.change((doc) => { doc.items.reverse(); });
  const w2 = writesSince(mark).map((s) => `${s.name} ${s.a}/${s.b}`);
  check('a new order writes the head only', same(w2, ['rowPut state/head']), w2.join(' | '));
  check('the new order is what is read back', same((await fresh().load()).items.map((i) => i.id), ['p-three', 'p-two', 'p-one']));

  mark = sent.length;
  const read1 = await store.load();
  check('a read of an unchanged store asks for the head and no plan', !sent.slice(mark).some((s) => s.a === 'items') && read1.rev === 3, sent.slice(mark).map((s) => `${s.name} ${s.a}/${s.b}`).join(' | '));
  read1.items.length = 0;
  check('what a read hands out is a copy: changing it changes nothing kept', (await store.load()).items.length === 3);

  await store.change((doc) => { doc.items = doc.items.filter((i) => i.id !== 'p-two'); delete doc.undo; });
  check('a removed plan and a removed part are removed rows', same(await rowsNow(), ['items/p-one', 'items/p-three', 'state/head', `state/${partRow('control')}`]), (await rowsNow()).join(', '));

  const stale = await fresh().load();
  await store.change((doc) => { doc.items.push(plan('p-four', 'Step slots as badges')); });
  check('a document read before another save is refused, never written over', (await codeOf(() => fresh().save(stale))) === 'conflict' && (await fresh().load()).items.some((i) => i.id === 'p-four'));
  check('a change that throws writes nothing', (await codeOf(() => store.change((doc) => { doc.items.length = 0; throw new StoreError('invalid', 'no'); }))) === 'invalid' && (await fresh().load()).items.length === 3);
  check('two plans with one id are refused', (await codeOf(() => store.change((doc) => { doc.items.push(plan('p-one', 'Twice')); }))) === 'invalid' && (await store.load()).items.length === 3);
  const many = await Promise.all(Array.from({ length: 8 }, (_x, i) => store.change((doc) => { doc.items.push(plan(`p-many-${i}`, `Plan ${i}`)); return doc.rev; })));
  check('changes asked at once run one after the other, none lost', new Set(many).size === 8 && (await fresh().load()).items.filter((i) => i.id.startsWith('p-many-')).length === 8, many.join(','));
  check('a normalizer fills a document in as it is read', (await createStore(real, { now, normalize: (d) => ({ ...d, items: d.items.map((i: Row) => ({ ...i, priority: i.priority ?? '' })) }) }).load()).items.every((i: Row) => i.priority === ''));
  const modelled = await createStore(real, { now }).load();
  check('with none given, the model fills the document in (every plan a status, the brake in place)', modelled.rev === (await fresh().load()).rev && modelled.items.length === 11 && modelled.items.every((i: Row) => typeof i.status === 'string' && Array.isArray(i.steps)) && typeof modelled.control?.paused === 'boolean', JSON.stringify({ rev: modelled.rev, n: modelled.items.length }));

  /* ---------------------------------------------------------------- the archive: its own table, one write with the move */

  const archiveRow = (item: Row, id = `bs-${String(item.id)}`, extra: Row = {}): Row => ({ $axf: ARCHIVE_SCHEMA, id, kind: 'plan', title: item.title, status: item.status, sourceSet: 'build-studio', sourceId: item.id, archivedAt: now(), archivedBy: 'brett', reason: 'done with it', item, ...extra });
  const before = await store.load();
  const going = before.items.find((i) => i.id === 'p-three')!;
  before.items = before.items.filter((i) => i.id !== 'p-three');
  await store.move(before, [archiveRow(going)]);
  const oldId = 'plan-studio-2.0.item.with.dots-and-a-very-long-name-that-goes-on-past-what-a-row-name-holds';
  await store.move(null, [archiveRow({ id: 'old-1', title: 'Old build record', status: 'landed' }, oldId, { kind: 'build', sourceSet: 'orchestrator' })]);
  check('an archived plan is a row of the archive table and no longer a live row', (await rowsNow()).includes('archive/bs-p-three') && !(await rowsNow()).includes('items/p-three') && !(await fresh().load()).items.some((i) => i.id === 'p-three'));
  check('an id that is not a row name (the old archive\'s) is kept under a row of its own and read back by its id', rowKey(oldId) !== oldId && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(rowKey(oldId)) && rowKey(oldId) !== rowKey(`${oldId}x`)
    && ((await fresh().archiveGet(oldId)) as any)?.item?.id === 'old-1' && (await store.archiveGet('nobody')) === null);
  const list = await fresh().archiveList();
  check('the archive lists its rows without their items, newest first, counted by set and kind', list.total === 2 && same(list.rows.map((r) => r.id), [oldId, 'bs-p-three']) && list.rows.every((r) => !('item' in r))
    && same(list.counts, { sourceSet: { orchestrator: 1, 'build-studio': 1 }, kind: { build: 1, plan: 1 } }), JSON.stringify(list));
  check('the archive is searched and filtered', (await store.archiveList({ q: 'testing' })).total === 1 && (await store.archiveList({ kind: 'build' })).rows[0]?.id === oldId && (await store.archiveList({ source: 'nowhere' })).total === 0
    && same((await store.archiveList({ order: 'title' })).rows.map((r) => r.title), ['Old build record', 'Testing section']) && (await store.archiveList({ limit: 1, offset: 1 })).rows[0]?.id === 'bs-p-three');
  mark = sent.length;
  await store.load();
  check('reading the live plans never reads the archive', !sent.slice(mark).some((s) => s.a === 'archive'));

  // a write cut off half way: the plan is never in both places, and never in neither
  const failing = (after: number): StoreContext => {
    let left = after;
    const wrap = (t: PluginTable): PluginTable => ({
      get: (r) => t.get(r), rows: () => t.rows(),
      put: async (r, d) => { if (r !== 'journal' && left-- <= 0) throw new Error('the connection was lost'); await t.put(r, d); },
      delete: async (r) => { if (r !== 'journal' && left-- <= 0) throw new Error('the connection was lost'); await t.delete(r); },
    });
    return { settings: real.settings, table: (id: string) => wrap(real.table(id)) };
  };
  for (const cut of [0, 1, 2, 3]) {
    const id = `p-cut-${cut}`;
    await fresh().change((doc) => { doc.items.push(plan(id, `Cut off after ${cut}`)); });
    const broken = fresh(failing(cut));
    const doc = await broken.load();
    const item = doc.items.find((i) => i.id === id)!;
    doc.items = doc.items.filter((i) => i.id !== id);
    const code = await codeOf(() => broken.move(doc, [archiveRow(item)]));
    const next = fresh();
    const live = (await next.load()).items.some((i) => i.id === id);
    const archived = !!(await next.archiveGet(`bs-${id}`));
    const listed = (await next.archiveList()).rows.some((r) => r.id === `bs-${id}`);
    check(`a move cut off after ${cut} row${cut === 1 ? '' : 's'} is finished from its journal: archived, listed, not live, no journal left`, code === 'threw' && !live && archived && listed && !(await rowsNow()).includes('state/journal'), JSON.stringify({ code, live, archived, listed }));
  }
  {
    // the journal itself never arrived: nothing happened at all
    const none: StoreContext = { settings: real.settings, table: (id: string) => ({ ...real.table(id), put: async () => { throw new Error('the connection was lost'); } }) };
    const broken = fresh(none);
    const doc = await broken.load();
    const item = doc.items.find((i) => i.id === 'p-one')!;
    doc.items = doc.items.filter((i) => i.id !== 'p-one');
    const code = await codeOf(() => broken.move(doc, [archiveRow(item)]));
    check('a move that never reached Postgres changed nothing', code === 'threw' && (await fresh().load()).items.some((i) => i.id === 'p-one') && !(await fresh().archiveGet('bs-p-one')));
  }

  // back out of the archive: one write again
  const back = await store.load();
  const row = (await store.archiveGet('bs-p-three'))!;
  back.items.unshift({ ...(row.item as Row), id: 'p-three', status: 'planned' });
  await store.move(back, [], ['bs-p-three']);
  check('a plan sent back from the archive is live again and gone from the archive', (await fresh().load()).items[0]?.id === 'p-three' && !(await fresh().archiveGet('bs-p-three')) && !(await fresh().archiveList()).rows.some((r) => r.id === 'bs-p-three'));

  /* ---------------------------------------------------------------- the test log: written with the change it belongs to */

  const ev = (run: string, kind: string, extra: Row = {}) => ({ run, build: 'p-one', title: 'Port Build Studio', at: now(), by: 'brett', steps: 1, event: { at: now(), by: 'brett', kind, text: kind }, ...extra });
  await store.change((doc) => { doc._log = [ev('p-one-r1', 'sent', { start: true }), ev('p-one-r1', 'status')]; });
  await store.change((doc) => { doc._log = [ev('p-one-r1', 'status', { state: 'built' })]; });
  await store.change((doc) => { doc._log = [ev('p-one-r2', 'sent', { start: true })]; });
  const run1: any = await fresh().testLogGet('p-one-r1');
  const runs = await fresh().testLogList();
  check('a test run is one row with its events, ended when the change says so', run1?.state === 'built' && run1.events.length === 3 && run1.finishedAt && run1.startedBy === 'brett', JSON.stringify(run1));
  check('the test log lists runs without their events, newest first, by build and state', runs.total === 2 && same(runs.rows.map((r) => [r.id, r.events]), [['p-one-r2', 1], ['p-one-r1', 3]])
    && (await store.testLogList({ state: 'running' })).rows[0]?.id === 'p-one-r2' && (await store.testLogList({ build: 'nobody' })).total === 0, JSON.stringify(runs));
  check('the events of a write are not kept on the document', !('_log' in (await fresh().load())) && !(await rowsNow()).some((r) => r.includes('_log')));
  await real.table('state').delete('test-log-index');
  check('a list whose index row is gone is made again from the rows', (await fresh().testLogList()).total === 2 && (await rowsNow()).includes('state/test-log-index'));

  /* ---------------------------------------------------------------- the numbers Brett sets: settings of the plugin, stored by the shell */

  check('every number starts on the contract\'s default, with no row', same(await store.knobs(), Object.fromEntries(KNOBS.map((k) => [k.key, k.default]))) && same(await settingsNow(), {}), JSON.stringify(await settingsNow()));
  const change = await store.setKnob('buildsAtOnce', '3', 'brett', 'more room today');
  check('a changed number is one row in the plugin\'s settings', same(await settingsNow(), { buildsAtOnce: 3 }) && (await fresh().knobs()).buildsAtOnce === 3 && same([change.from, change.to, change.by], [2, 3, 'brett']), JSON.stringify(await settingsNow()));
  check('a number outside its range, a fraction, a word and an unknown setting are refused', (await Promise.all([() => store.setKnob('buildsAtOnce', 6), () => store.setKnob('buildsAtOnce', 0), () => store.setKnob('stepSlots', 2.5), () => store.setKnob('queueLimit', 'lots'), () => store.setKnob('nope', 1), () => store.setKnob('stepSlots', true)].map(codeOf))).every((c) => c === 'invalid')
    && (await store.knobs()).buildsAtOnce === 3);
  const said: any = await shell.voice('build studio settings');
  check('the same numbers answer to the shell\'s own settings command, so they work by voice', said.ok === true && said.settings?.find((s: any) => s.key === 'buildsAtOnce')?.value === 3, JSON.stringify(said).slice(0, 300));
  await real.settings.set('stepSlots', 99);
  check('a number saved past its range by another way in is read as the nearest end', (await store.knobs()).stepSlots === knob('stepSlots').max && knobRead(knob('stepSlots'), 'x') === knob('stepSlots').default && knobValue(knob('stepSlots'), ' 7 ') === 7);
  await store.setKnob('stepSlots', 8, 'brett');
  await store.setKnob('buildsAtOnce', 2, 'amber', 'back to normal');
  const log = await fresh().knobLog();
  check('back on its default a number has no row; every change is recorded (who, when, from, to, why)', same(await settingsNow(), { stepSlots: 8 }) && same(log.map((c) => [c.key, c.from, c.to, c.by, c.why]), [['buildsAtOnce', 2, 3, 'brett', 'more room today'], ['stepSlots', 12, 8, 'brett', ''], ['buildsAtOnce', 3, 2, 'amber', 'back to normal']]) && log.every((c) => !!c.at), JSON.stringify(log));

  /* ---------------------------------------------------------------- nothing anywhere but the plugin's own rows in Postgres */

  check('nothing was written to a disk or kept in a browser', diskWrites.length === 0, diskWrites.join(' | '));
  const foreign = sent.filter((s) => WRITES.includes(s.name) && s.owner !== OWNER);
  check('every write was a row or a setting of plugins/build-studio', foreign.length === 0 && writesSince(0).length > 50, JSON.stringify(foreign.slice(0, 3)));
  const kinds = [...new Set(writesSince(0).map((s) => s.name))].sort();
  check('every write was a table row or a setting: no document, no file record', kinds.every((k) => ['rowPut', 'rowDelete', 'settingSet', 'settingDelete', 'settingsReplace'].includes(k)), kinds.join(', '));
  const tablesUsed = [...new Set(writesSince(0).filter((s) => s.name.startsWith('row')).map((s) => s.a))].sort();
  check('every row is in a table the store names', same(tablesUsed, TABLES.map((t) => t.id).sort()), tablesUsed.join(', '));

  const gone: any = await loader.uninstall(ID);
  check('uninstalling the plugin leaves no row and no setting', gone.ok !== false && (await rowsNow()).length === 0 && same(await settingsNow(), {}) && ((await loader.leftovers(ID)) as any).clean === true, JSON.stringify({ gone, rows: await rowsNow(), left: await loader.leftovers(ID) }));

  for (const u of untrap) u();
  mod.syncBuiltinESMExports?.();
  for (const [name, d] of browserWas) { if (d) Object.defineProperty(g, name, d); else delete g[name]; }

  console.log(`build-studio store: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
