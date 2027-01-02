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
 *   - a sub-step cannot be added, edited, moved up or down, moved to another step, removed and brought back by undo
 *     where it was; a sub-step can hold sub-steps; moving, copying, archiving or removing a step (and undoing it)
 *     leaves its sub-steps behind; or a plan saved without sub-steps is rewritten, or reads differently, when opened
 *   - a number Brett sets is saved outside its range, or a change of one is not recorded
 *   - the switch (RunPod slots or VPS slots, the fallback, the most per day) does not start out on the VPS with no
 *     row, is kept anywhere but one row of the state table, takes a wrong value, or loses a change; the day's spending
 *     on build pods or "the phone was told" is not a row, or is marked by two callers at once
 *   - the slot limit's setting (automatic, or his own number) is not one row of the state table, automatic leaves a
 *     row behind, or a wrong number is kept; the pool of build pods or the steps sent to run keep a row anywhere but
 *     the plugin's own `build-pods` and `step-runs` tables, or under a row name the shell's tables refuse
 *   - uninstalling the plugin leaves a row or a setting behind
 *   - a row of any table is not an object, uses the field kept for its owner's user id, or a store made for an owner
 *     does not write that id on every row and take it off as it reads
 *   - the copy from the old Build Studio (`importer.ts`, `relay.ts`), through a door that takes no more than the
 *     console's does (`MAX_BODY_BYTES`), in messages the relay keeps under `MESSAGE_MAX`, loses a plan, step, archived row, test run, the undo list or the fix library, brings one
 *     twice, sends what did not change, takes a short list from the data service, or writes anything to the old side
 */
import { AMBERX_SQL, createAmberxDb } from '../../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../../framework/core/amberx-db-standin';
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { createPluginLoader, type PluginFolder, type PluginManifest } from '../../../../framework/core/amberx-plugin-loader';
import type { PluginContext, PluginTable } from '../../../../framework/core/amberx-plugin-contract';
import { MAX_BODY_BYTES, wallVerify } from '../../server/host';
import { CONTRACT } from './contract';
import * as plugin from './index';
import * as M from './model';
import { ARCHIVE_SCHEMA } from './model';
import { fixId } from './importer';
import * as Relay from './relay';
import { KNOBS, OWNER_FIELD, SETTINGS, TABLES, knobRead, knobValue, mark as textMark, partRow, rowKey, sumOf, type Row } from './rows';
import { ROW_SLOTS_DAY, ROW_SLOTS_SWITCH, ROW_SLOT_SETTING, StoreError, createStore, type StoreContext } from './store';
import { createBuildPods } from './build-pods';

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
    // one file runs a step's command on the VPS and ends its processes (`dispatch.ts`): it may start a process and
    // read /proc to find the step's processes, by exactly these two imports, and nothing else of the machine
    const runsSteps = f === 'dispatch.ts';
    const rest = runsSteps ? bare.replace(/import\('node:child_process'\)/g, '').replace(/import\('node:fs\/promises'\)/g, '') : bare;
    const reach = rest.match(FILE_SYSTEM_RE);
    check(`${f} does not reach the file system`, !reach, reach?.[0] ?? '');
    if (runsSteps) {
      const used = [...new Set([...bare.matchAll(/\bfsp\s*\.\s*([A-Za-z]+)/g)].map((m) => m[1]!))].sort();
      check('dispatch.ts, which runs a step\'s processes, only reads of the file system (the process list), and writes nothing', JSON.stringify(used) === JSON.stringify(['readFile', 'readdir']) && !/\bcp\s*\.\s*(?!spawn\b)[A-Za-z]+/.test(bare), used.join(', '));
    }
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

  /* ---------------------------------------------------------------- the switch: RunPod slots or VPS slots, one row on axHub */

  {
    const before = await rowsNow();
    const start = await store.slotsSwitch();
    check('the switch starts out on the VPS, the fallback off, no limit, with no row', start.where === 'vps' && start.fallbackToVps === false && start.mostPerDay === 0 && !before.includes(`state/${ROW_SLOTS_SWITCH}`) && same(await rowsNow(), before), JSON.stringify(start));
    const on = await store.setSlotsSwitch({ where: 'runpod', mostPerDay: '7.50' }, 'brett', 'the VPS is throttled');
    check('a change of it is one row of the plugin\'s state table in Postgres, and no setting, file or other row', same((await rowsNow()).filter((r) => !before.includes(r)), [`state/${ROW_SLOTS_SWITCH}`]) && same(await settingsNow(), { stepSlots: 8 }) && same(on.changes.map((c) => [c.key, c.from, c.to]), [['where', 'vps', 'runpod'], ['mostPerDay', 0, 7.5]]), JSON.stringify(on));
    const read = await fresh().slotsSwitch();
    check('a store that remembers nothing reads the same switch: the one setting, everywhere', same([read.where, read.fallbackToVps, read.mostPerDay, read.by], ['runpod', false, 7.5, 'brett']) && !!read.at, JSON.stringify(read));
    const refused = (await Promise.all([{ where: 'aws' }, { fallbackToVps: 1 }, { mostPerDay: -2 }, { mostPerDay: 99999 }, {}, { where: 'vps', mostPerDay: 'x' }].map((p) => store.setSlotsSwitch(p).then(() => 'taken', (e) => (e instanceof StoreError && e.code === 'invalid' ? 'refused' : 'broke')))));
    check('a value that is not one of its kind is refused, and the row is as it was', refused.every((r) => r === 'refused') && same(await fresh().slotsSwitch(), read), refused.join(', '));
    await store.setSlotsSwitch({ fallbackToVps: true }, 'amber');
    await store.setSlotsSwitch({ fallbackToVps: true }, 'amber');
    const log = await fresh().slotsSwitchLog();
    check('every change is recorded once with who, when, from, to and why; the same value again is no change', same(log.map((c) => [c.key, c.from, c.to, c.by, c.why]), [['where', 'vps', 'runpod', 'brett', 'the VPS is throttled'], ['mostPerDay', 0, 7.5, 'brett', 'the VPS is throttled'], ['fallbackToVps', false, true, 'amber', '']]) && log.every((c) => !!c.at), JSON.stringify(log));

    const day = '2027-01-02';
    check('a day nobody looked at has nothing spent, and no row', same(await store.slotsDay(day), { day, base: 0, spent: 0, noticed: false }) && !(await rowsNow()).includes(`state/${ROW_SLOTS_DAY}`));
    const first = await store.slotsDayUpdate(day, 3);
    const later = await store.slotsDayUpdate(day, 3.004);
    const rowAfter = JSON.stringify(await real.table('state').get(ROW_SLOTS_DAY));
    const more = await store.slotsDayUpdate(day, 4.25);
    check('the day\'s spending on build pods counts from the pool\'s total when the day began, as one row; a look that adds under a cent writes nothing', same(first.day, { day, base: 3, spent: 0, noticed: false }) && later.day.spent === 0.004 && rowAfter === JSON.stringify({ day, base: 3, spent: 0, noticed: false }) && more.day.spent === 1.25 && (await fresh().slotsDay(day)).spent === 1.25, JSON.stringify([first, later, rowAfter, more]));
    const told = [...await Promise.all([store.slotsDayUpdate(day, null, { noticed: true }), store.slotsDayUpdate(day, null, { noticed: true })]), await fresh().slotsDayUpdate(day, 4.25, { noticed: true })];
    check('"the phone was told" is marked by one caller only, however many ask at once, and is kept', told.filter((t) => t.first).length === 1 && (await fresh().slotsDay(day)).noticed === true && (await fresh().slotsDay(day)).spent === 1.25, JSON.stringify(told));
    check('the next day reads as new: nothing spent, not told', same(await store.slotsDay('2027-01-03'), { day: '2027-01-03', base: 0, spent: 0, noticed: false }) && same((await store.slotsDayUpdate('2027-01-03', 5)).day, { day: '2027-01-03', base: 5, spent: 0, noticed: false }));
    await store.setSlotsSwitch({ where: 'vps', fallbackToVps: false, mostPerDay: 0 }, 'brett');
    check('set back to how it starts out it reads as the start again', (await fresh().slotsSwitch()).where === 'vps' && (await fresh().slotsSwitch()).mostPerDay === 0 && (await fresh().slotsSwitchLog()).length === 6);
  }

  /* ---------------------------------------------------------------- the slot limit's setting; the pool's and the runs' tables */

  {
    check('the slot limit starts out automatic: no row is kept of it', (await store.slotSetting()) === null && (await real.table('state').get(ROW_SLOT_SETTING)) === null);
    await store.setSlotSetting({ mode: 'own', slots: 14, by: 'brett', at: now() });
    const kept = await fresh().slotSetting() as Row;
    check('his own number is one row of the state table, with who set it and when', kept?.mode === 'own' && kept.slots === 14 && kept.by === 'brett' && !!kept.at
      && same((await real.table('state').get(ROW_SLOT_SETTING) as Row).slots, 14), JSON.stringify(kept));
    await store.setSlotSetting({ mode: 'own', slots: 0 });
    check('a number under 1 is not kept: it reads as automatic again', (await fresh().slotSetting()) === null);
    await store.setSlotSetting({ mode: 'own', slots: 9, by: 'brett' });
    await store.setSlotSetting({ mode: 'automatic', slots: null, by: 'brett' });
    check('back to automatic leaves no row behind', (await fresh().slotSetting()) === null && (await real.table('state').get(ROW_SLOT_SETTING)) === null);

    // the pool of build pods keeps its rows in the plugin's own table, through the store, under names the shell takes
    const door = {
      listPods: async () => ({ ok: true as const, data: [{ id: 'pod1abc', name: 'axf-build-1', status: 'RUNNING' }] }),
      createPod: async (input: any, y?: { yes?: string }) => (y?.yes ? { ok: true as const, data: { id: 'pod1abc', name: String(input.name), status: 'RUNNING', cost: 0.4 } } : { ok: false as const, code: 'ask', message: 'Make it?', ask: { id: 'ask-1', perHour: 0.4 } }),
      startPod: async () => ({ ok: false as const, code: 'not_found', message: 'no such pod' }),
      stopPod: async () => ({ ok: true as const, data: {} }),
      balance: async () => ({ ok: true as const, data: { balanceAmount: 20 } }),
      priceOf: async () => ({ ok: true as const, data: 0.4 }),
    };
    const pool = createBuildPods({ runpod: door, runner: { hello: async () => ({ ok: true, running: [] }), stop: async () => ({ ok: true }) }, table: store.podsTable(), pod: async () => ({ image: 'ghcr.io/mossesx/axf-build-pod:stable' }), allowed: () => ({ yes: true }) });
    const seat = await pool.take('p-1-s-1');
    const podRows = await real.table('build-pods').rows();
    check('a build pod the pool starts is a row of the build-pods table, under a name the shell\'s tables take', seat.ok && podRows.includes('pod-pod1abc') && podRows.includes('totals') && podRows.every((r) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(r)), podRows.join(', '));
    check('and a pool made again on the same table still has the pod and its step (a console restart)', (await createBuildPods({ runpod: door, runner: { hello: async () => ({ ok: true, running: [] }), stop: async () => ({ ok: true }) }, table: fresh().podsTable(), pod: { image: 'x' } }).seatOf('p-1-s-1'))?.pod === 'pod1abc');
    await store.runsTable().put('run-p-1-s-1', { $axf: 'build-studio-runs@1', id: 'p-1/s-1', state: 'running' });
    await store.checkTable().put('check', { $axf: 'build-studio-runpod-check@1', state: 'passed' });
    check('the RunPod check is one row of the runpod-check table', same(await real.table('runpod-check').rows(), ['check']) && (await fresh().checkTable().get('check') as Row).state === 'passed');
    check('a step sent to run is a row of the step-runs table', same(await real.table('step-runs').rows(), ['run-p-1-s-1']) && (await fresh().runsTable().get('run-p-1-s-1') as Row).state === 'running');
  }

  /* ---------------------------------------------------------------- whose row it is: every row has room for its owner's user id */

  {
    const everyRow = async (): Promise<Array<[string, unknown]>> => {
      const out: Array<[string, unknown]> = [];
      for (const t of TABLES) for (const r of await real.table(t.id).rows()) out.push([`${t.id}/${r}`, await real.table(t.id).get(r)]);
      return out;
    };
    const rowsWritten = await everyRow();
    const notObjects = rowsWritten.filter(([, d]) => !d || typeof d !== 'object' || Array.isArray(d)).map(([k]) => k);
    const taken = rowsWritten.filter(([, d]) => d && typeof d === 'object' && OWNER_FIELD in (d as Row)).map(([k]) => k);
    check('every row of every table is an object, and none uses the field kept for its owner', rowsWritten.length > 15 && TABLES.every((t) => rowsWritten.some(([k]) => k.startsWith(`${t.id}/`))) && notObjects.length === 0 && taken.length === 0, JSON.stringify({ notObjects, taken }));

    // a store made for an owner, on tables of its own (in memory: what it is handed is all it may use)
    const mem = new Map<string, Map<string, unknown>>();
    const puts: string[] = [];
    const memCtx: StoreContext = {
      settings: real.settings,
      table: (id: string): PluginTable => {
        const rows = mem.get(id) ?? mem.set(id, new Map()).get(id)!;
        return {
          get: async (r) => (rows.has(r) ? JSON.parse(JSON.stringify(rows.get(r))) : null), rows: async () => [...rows.keys()],
          put: async (r, d) => { puts.push(`${id}/${r}:${String((d as Row | null)?.[OWNER_FIELD] ?? '')}`); rows.set(r, JSON.parse(JSON.stringify(d))); },
          delete: async (r) => { rows.delete(r); },
        };
      },
    };
    const mine = () => createStore(memCtx, { now, normalize: (d) => d, owner: 'u-brett' });
    await mine().change((doc) => { doc.items.push(plan('p-mine', 'Owned plan'), plan('p-mine-2', 'Owned plan two')); doc.control = { paused: false, why: '', by: 'brett', at: now() }; doc._log = [ev('p-mine-r1', 'sent', { start: true })]; });
    const doc1 = await mine().load();
    const leaving = doc1.items.find((i) => i.id === 'p-mine-2')!;
    doc1.items = doc1.items.filter((i) => i.id !== 'p-mine-2');
    await mine().move(doc1, [archiveRow(leaving)]);
    await mine().podsTable().put('totals', { spent: 0, made: 0 });
    await mine().runsTable().put('run-p-mine-s1', { id: 'p-mine/s1', state: 'running' });
    await mine().checkTable().put('check', { state: 'none' });
    check('an owner\'s pool and run rows come back without the owner field, as they were written', same(await mine().podsTable().get('totals'), { spent: 0, made: 0 }) && same(await mine().runsTable().get('run-p-mine-s1'), { id: 'p-mine/s1', state: 'running' }));
    const ownedRows = [...mem.entries()].flatMap(([t, rows]) => [...rows.entries()].map(([r, d]) => [`${t}/${r}`, d] as [string, Row]));
    check('a store made for an owner writes the owner\'s user id on every row of every table, the head, the lists and the journal too', TABLES.every((t) => ownedRows.some(([k]) => k.startsWith(`${t.id}/`)))
      && ownedRows.every(([, d]) => d[OWNER_FIELD] === 'u-brett') && puts.length > 8 && puts.every((x) => x.endsWith(':u-brett')) && puts.some((x) => x.startsWith('state/journal:')), JSON.stringify(ownedRows.filter(([, d]) => d[OWNER_FIELD] !== 'u-brett').map(([k]) => k)));
    const back1 = await mine().load();
    check('and what it reads is what was saved: the id is taken off again', same(back1.items.map((i) => i.id), ['p-mine']) && !JSON.stringify(back1).includes(`"${OWNER_FIELD}"`) && !(OWNER_FIELD in ((await mine().archiveGet('bs-p-mine-2')) ?? { [OWNER_FIELD]: 1 }))
      && (await mine().archiveList()).total === 1 && (await mine().testLogList()).total === 1 && !(OWNER_FIELD in ((await mine().testLogGet('p-mine-r1')) ?? { [OWNER_FIELD]: 1 })));
    mark = puts.length;
    await mine().change((doc) => { doc.items[0]!.title = 'Owned plan, renamed'; });
    check('an owned store still writes only what changed', same(puts.slice(mark).map((x) => x.split(':')[0]), ['state/journal', 'items/p-mine', 'state/head']), puts.slice(mark).join(' | '));
  }

  /* ---------------------------------------------------------------- sub-steps: inside their step, in the plan's own row */

  {
    const mem = new Map<string, Map<string, unknown>>();
    const puts: string[] = [];
    const ctxSub: StoreContext = {
      settings: real.settings,
      table: (id: string): PluginTable => {
        const rows = mem.get(id) ?? mem.set(id, new Map()).get(id)!;
        return {
          get: async (r) => (rows.has(r) ? JSON.parse(JSON.stringify(rows.get(r))) : null), rows: async () => [...rows.keys()],
          put: async (r, d) => { puts.push(`${id}/${r}`); rows.set(r, JSON.parse(JSON.stringify(d))); },
          delete: async (r) => { rows.delete(r); },
        };
      },
    };
    // the store as the plugin uses it: the model fills a document in as it is read
    const st = () => createStore(ctxSub, { now });
    const rowText = (id: string) => JSON.stringify(mem.get('items')?.get(rowKey(id)) ?? null);
    const subsOf = (step: Row) => ((step.subSteps as Row[] | undefined) ?? []).map((u) => `${String(u.title)}|${String(u.text)}`);
    const codeOfSync = (fn: () => unknown): string => { try { fn(); return 'ok'; } catch (e) { return String((e as any)?.code ?? 'threw'); } };

    // a plan saved before there were sub-steps
    await st().change((doc) => {
      doc.undo ??= [];
      M.addPlan(doc, 'Old plan', { steps: [{ title: 'Old one', text: 'as it was' }, { title: 'Old two' }], by: 'brett' });
    });
    const oldId = (await st().load()).items[0]!.id;
    const oldRow = rowText(oldId);
    check('a plan saved with no sub-steps has no sub-step field in its row', oldRow.includes('"Old one"') && !oldRow.includes('subSteps'), oldRow.slice(0, 300));
    let markP = puts.length;
    const opened = await st().load();
    await st().save(opened);
    check('it opens unchanged and saves unchanged: no forced rewrite of its row (the head only), the row the same to the letter',
      same(puts.slice(markP), ['state/head']) && rowText(oldId) === oldRow && opened.items[0]!.steps.every((x: Row) => !('subSteps' in x)), puts.slice(markP).join(' | '));
    markP = puts.length;
    await st().change((doc) => { M.editStep(doc, oldId, 1, { text: 'as it is now' }); });
    check('its steps work as they did, and still no sub-step field is written', rowText(oldId).includes('as it is now') && !rowText(oldId).includes('subSteps') && puts.slice(markP).includes(`items/${rowKey(oldId)}`));
    check('the store has no version to raise for them: the same schema, the same tables', (mem.get('state')?.get('head') as Row).$axf === 'build-studio-store@1' && same([...mem.keys()].sort(), ['items', 'state']));

    // every action, each one saved and read back by a store that remembers nothing
    const add = await st().change((doc) => {
      const [, , a] = M.addSubStep(doc, oldId, 1, 'Sub A', { text: 'Text A' });
      const [, , c] = M.addSubStep(doc, oldId, 1, '  Sub   C ', { text: 'Text C' });
      const [, , b] = M.addSubStep(doc, oldId, 1, 'Sub B', { before: c.id });
      M.addSubStep(doc, oldId, 1, 'Sub Z', { at: 0 });
      return { a, b, c };
    });
    let got = (await st().load()).items[0]!;
    check('add: a sub-step has a title, its own text and a stable id, and goes at the end, before or after another, or at a place',
      same(subsOf(got.steps[0]), ['Sub Z|', 'Sub A|Text A', 'Sub B|', 'Sub C|Text C']) && /^ss-[0-9a-f]{8}$/.test(add.a.id) && new Set(got.steps[0].subSteps.map((u: Row) => u.id)).size === 4
      && got.steps[0].subSteps[1].id === add.a.id && same(Object.keys(got.steps[0].subSteps[0]), CONTRACT.subSteps.fields) && !('subSteps' in got.steps[1]), JSON.stringify(got.steps[0].subSteps));
    check('they are numbered from their step, and the step can say how many it has', same(M.numberedSubSteps(got.steps[0], 1).map((x) => x.n), ['1.1', '1.2', '1.3', '1.4']) && M.subStepCount(got.steps[0]) === 4 && M.subStepCount(got.steps[1]) === 0);
    check('they are in the plan\'s own row: no row of their own', same([...mem.get('items')!.keys()], [rowKey(oldId)]) && rowText(oldId).includes('Text C'));

    await st().change((doc) => { M.editSubStep(doc, oldId, 1, add.a.id, { title: 'Sub A, renamed' }); M.editSubStep(doc, oldId, 1, '1.4', { text: 'Text C, changed' }); M.editSubStep(doc, oldId, 'old one', 'sub b', { title: 'Sub B2', text: 'Text B' }); });
    got = (await st().load()).items[0]!;
    check('edit: the title, the text, or both; found by id, by number or by its words; its id stays', same(subsOf(got.steps[0]), ['Sub Z|', 'Sub A, renamed|Text A', 'Sub B2|Text B', 'Sub C|Text C, changed']) && got.steps[0].subSteps[1].id === add.a.id);
    const doc0 = await st().load();
    check('an edit of anything else is refused, and so is one nobody knows', codeOfSync(() => M.editSubStep(doc0, oldId, 1, add.a.id, { done: true })) === 'invalid' && codeOfSync(() => M.editSubStep(doc0, oldId, 1, add.a.id, {})) === 'invalid'
      && codeOfSync(() => M.editSubStep(doc0, oldId, 1, add.a.id, { title: ' ' })) === 'invalid' && codeOfSync(() => M.editSubStep(doc0, oldId, 1, 'nobody', { title: 'x' })) === 'not_available'
      && codeOfSync(() => M.addSubStep(doc0, oldId, 1, '')) === 'invalid' && codeOfSync(() => M.addSubStep(doc0, 'no such plan at all', 1, 'x')) === 'not_available');

    await st().change((doc) => { M.moveSubStep(doc, oldId, 1, add.a.id, { delta: -1 }); M.moveSubStep(doc, oldId, 1, add.b.id, { delta: 1 }); });
    got = (await st().load()).items[0]!;
    check('move up and move down, one place', same(subsOf(got.steps[0]).map((x) => x.split('|')[0]), ['Sub A, renamed', 'Sub Z', 'Sub C', 'Sub B2']));
    await st().change((doc) => { M.moveSubStep(doc, oldId, 1, add.a.id, { delta: -1 }); M.moveSubStep(doc, oldId, 1, add.b.id, { delta: 1 }); });
    check('the first cannot go higher, the last cannot go lower', same(subsOf((await st().load()).items[0]!.steps[0]).map((x) => x.split('|')[0]), ['Sub A, renamed', 'Sub Z', 'Sub C', 'Sub B2']));
    const movedTo = await st().change((doc) => { const [, step, u] = M.moveSubStep(doc, oldId, 1, add.c.id, { to: 2 }); M.moveSubStep(doc, oldId, 1, 'sub z', { to: 'old two', index: 0 }); return { step: step.id, id: u.id }; });
    got = (await st().load()).items[0]!;
    check('move to another step: it leaves its step and is under the other, with its id, title and text', same(subsOf(got.steps[0]).map((x) => x.split('|')[0]), ['Sub A, renamed', 'Sub B2'])
      && same(subsOf(got.steps[1]), ['Sub Z|', 'Sub C|Text C, changed']) && movedTo.step === got.steps[1].id && movedTo.id === add.c.id && got.steps[1].subSteps[1].id === add.c.id
      && same(M.numberedSubSteps(got.steps[1], 2).map((x) => x.n), ['2.1', '2.2']), JSON.stringify(got.steps.map(subsOf)));

    // remove, and undo: it comes back at the place it was
    const undoBefore = (await st().load()).undo.length;
    await st().change((doc) => { M.removeSubStep(doc, oldId, 2, 1, 'brett'); });
    got = (await st().load()).items[0]!;
    const afterRemove = await st().load();
    check('remove: it is gone from its step, and kept in the undo list', same(subsOf(got.steps[1]), ['Sub C|Text C, changed']) && afterRemove.undo.length === undoBefore + 1 && afterRemove.undo.at(-1).kind === CONTRACT.subSteps.undoKind && afterRemove.undo.at(-1).item.title === 'Sub Z');
    const undone = await st().change((doc) => { const u = M.undo(doc, 'brett'); return { kind: u.kind, title: u.subStep?.title }; });
    got = (await st().load()).items[0]!;
    check('undo of a remove: it comes back where it was, the same', undone.kind === 'sub-step' && undone.title === 'Sub Z' && same(subsOf(got.steps[1]), ['Sub Z|', 'Sub C|Text C, changed']) && (await st().load()).undo.length === undoBefore);
    await st().change((doc) => { M.removeSubStep(doc, oldId, 1, 1); M.removeSubStep(doc, oldId, 1, 1); });
    got = (await st().load()).items[0]!;
    check('a step whose last sub-step is removed has no sub-step field again', !('subSteps' in got.steps[0]) && M.subStepCount(got.steps[0]) === 0);
    await st().change((doc) => { M.undo(doc); M.undo(doc); });
    got = (await st().load()).items[0]!;
    check('and both come back, in their places', same(subsOf(got.steps[0]).map((x) => x.split('|')[0]), ['Sub A, renamed', 'Sub B2']));
    // its step was removed after it: undo brings the step back first, then the sub-step into it
    await st().change((doc) => { M.removeSubStep(doc, oldId, 2, 'sub c'); M.removeStep(doc, oldId, 2); });
    await st().change((doc) => { M.undo(doc); M.undo(doc); });
    got = (await st().load()).items[0]!;
    check('a sub-step removed before its step was removed comes back into it once the step is back', same(subsOf(got.steps[1]), ['Sub Z|', 'Sub C|Text C, changed']));
    // its step is gone for good: it comes back as a step, so nothing is lost
    const lost = await st().change((doc) => { M.removeSubStep(doc, oldId, 2, 'sub c'); const it = M.find(doc, oldId); it.steps.splice(1, 1); const u = M.undo(doc); return { kind: u.kind, title: u.step?.title, text: u.step?.text, n: it.steps.length }; });
    check('a sub-step whose step is gone comes back as a step of its plan: never lost', lost.kind === 'step' && lost.title === 'Sub C' && lost.text === 'Text C, changed' && lost.n === 2, JSON.stringify(lost));

    // one level only
    const deep = await st().change((doc) => {
      const it = M.find(doc, oldId);
      const sub = it.steps[0].subSteps[0];
      sub.subSteps = [{ id: 'ss-deep', title: 'Second level', text: 'never' }]; // written by hand, past the model
      return { addUnder: codeOfSync(() => M.addSubStep(doc, oldId, sub.id, 'Under a sub-step')), editIn: codeOfSync(() => M.editSubStep(doc, oldId, 1, sub.id, { subSteps: [{ title: 'x' }] })), moveUnder: codeOfSync(() => M.moveSubStep(doc, oldId, 1, 2, { to: sub.id })) };
    });
    got = (await st().load()).items[0]!;
    check('one level only: a sub-step cannot be added, moved or edited under a sub-step', deep.addUnder === 'not_available' && deep.editIn === 'invalid' && deep.moveUnder === 'not_available', JSON.stringify(deep));
    check('and a second level written by hand is never read back: a sub-step is its own five fields', !JSON.stringify(got).includes('Second level') && got.steps[0].subSteps.every((u: Row) => same(Object.keys(u), CONTRACT.subSteps.fields)), JSON.stringify(got.steps[0].subSteps));
    await st().save(await st().load());
    check('nor kept in the row after the next save', !rowText(oldId).includes('Second level') && !rowText(oldId).includes('ss-deep'));
    const full = await st().change((doc) => { const it = M.find(doc, oldId); for (let i = M.subStepCount(it.steps[0]); i < CONTRACT.subSteps.max; i++) M.addSubStep(doc, oldId, 1, `Fill ${i}`); return codeOfSync(() => M.addSubStep(doc, oldId, 1, 'One too many')); });
    check('a step holds the contract\'s most and not one more', full === 'invalid' && M.subStepCount((await st().load()).items[0]!.steps[0]) === CONTRACT.subSteps.max);
    await st().change((doc) => { const it = M.find(doc, oldId); it.steps[0].subSteps = it.steps[0].subSteps.slice(0, 2); });

    // what happens to a step happens to its sub-steps
    await st().change((doc) => { M.addSubStep(doc, oldId, 2, 'Kid of the restored step', { text: 'Kid text' }); M.addPlan(doc, 'Other plan', { steps: [{ title: 'Other step' }], index: 'end' }); });
    const startSubs = subsOf((await st().load()).items[0]!.steps[0]);
    const firstStepId = (await st().load()).items[0]!.steps[0].id;
    await st().change((doc) => { M.moveStep(doc, oldId, firstStepId, { delta: 1 }); });
    got = (await st().load()).items[0]!;
    check('moving a step takes its sub-steps with it, numbered from its new place', got.steps[1].id === firstStepId && same(subsOf(got.steps[1]), startSubs) && same(M.numberedSubSteps(got.steps[1], 2).map((x) => x.n), ['2.1', '2.2']) && same(subsOf(got.steps[0]), ['Kid of the restored step|Kid text']));
    await st().change((doc) => { M.moveStep(doc, oldId, firstStepId, { to: 'Other plan' }); });
    let all = await st().load();
    const other = all.items.find((i) => i.title === 'Other plan')!;
    check('moving a step to another plan takes them too', same(subsOf(other.steps[1]), startSubs) && !all.items[0]!.steps.some((x: Row) => x.id === firstStepId) && rowText(other.id).includes('Sub B2'));
    const copy = await st().change((doc) => M.duplicatePlan(doc, other.id, 'brett').id);
    all = await st().load();
    const copied = all.items.find((i) => i.id === copy)!;
    const idsOf = (it: Row) => (it.steps as Row[]).flatMap((x) => ((x.subSteps as Row[] | undefined) ?? []).map((u) => String(u.id)));
    check('copying a plan copies its steps\' sub-steps, each under an id of its own', same(subsOf(copied.steps[1]), startSubs) && idsOf(copied).length === 2 && idsOf(copied).every((id) => !idsOf(other).includes(id)) && same(subsOf(all.items.find((i) => i.id === other.id)!.steps[1]), startSubs));
    await st().change((doc) => { M.removeStep(doc, other.id, firstStepId, 'brett'); });
    check('removing a step removes its sub-steps with it', !rowText(other.id).includes('Sub B2') && (await st().load()).undo.at(-1).item.subSteps.length === 2);
    await st().change((doc) => { M.undo(doc); });
    check('and undo brings the step back with every one of them', same(subsOf((await st().load()).items.find((i) => i.id === other.id)!.steps[1]), startSubs));
    await st().change((doc) => { M.removePlan(doc, copy, 'brett'); });
    await st().change((doc) => { M.undo(doc); });
    check('a removed plan comes back with its steps\' sub-steps', same(subsOf((await st().load()).items.find((i) => i.id === copy)!.steps[1]), startSubs));

    // archive: a step, then its plan (one write with the move, as the plugin does it)
    const d1 = await st().load();
    const p1 = M.find(d1, other.id);
    const [si, sArch] = M.findStep(p1, firstStepId);
    p1.steps.splice(si, 1);
    const stepRow = M.archiveRow(sArch, { kind: 'step', by: 'brett', reason: 'later', plan: p1, rowId: M.archiveId('bs', p1.id, sArch.id) });
    await st().move(d1, [stepRow]);
    const archivedStep = (await st().archiveGet(String(stepRow.id))) as Row;
    check('archiving a step takes its sub-steps into the archive with it, and out of the live plan', same(subsOf(archivedStep.item as Row), startSubs) && !rowText(other.id).includes('Sub B2'), JSON.stringify(archivedStep).slice(0, 300));
    const d2 = await st().load();
    const backPlan = M.fromArchive(archivedStep, 'brett');
    d2.items.unshift(backPlan);
    await st().move(d2, [], [String(stepRow.id)]);
    check('and it comes back from the archive with them', same(subsOf((await st().load()).items.find((i) => i.id === backPlan.id)!.steps[0]), startSubs) && (await st().archiveGet(String(stepRow.id))) === null);
    const d3 = await st().load();
    const p3 = M.find(d3, copy);
    d3.items.splice(M.indexOf(d3, p3.id), 1);
    const planRow = M.archiveRow(p3, { kind: 'plan', by: 'brett', reason: 'done' });
    await st().move(d3, [planRow]);
    const d4 = await st().load();
    d4.items.push(M.fromArchive((await st().archiveGet(String(planRow.id))) as Row, 'brett'));
    await st().move(d4, [], [String(planRow.id)]);
    check('archiving a plan and bringing it back keeps every sub-step of every step', same(subsOf((await st().load()).items.find((i) => i.id === copy)!.steps[1]), startSubs));

    // through all of that the plan saved before sub-steps and the untouched plan stayed their own rows
    markP = puts.length;
    await st().save(await st().load());
    check('a save of plans with sub-steps that did not change writes the head only', same(puts.slice(markP), ['state/head']), puts.slice(markP).join(' | '));
  }

  /* ---------------------------------------------------------------- the lists carry each row's mark */

  {
    const a = { id: 'x', title: 'T', item: { steps: [{ id: 's', done: false }], notes: 'n' } };
    const b = { item: { notes: 'n', steps: [{ done: false, id: 's' }] }, title: 'T', id: 'x', mirror: true, [OWNER_FIELD]: 'u-1', sum: 'old' };
    check('a row\'s mark is the same whatever the order of its keys, and does not count where it came from or whose it is', sumOf(a) === sumOf(b) && sumOf(a) !== sumOf({ ...a, title: 'T2' }) && sumOf(a) !== sumOf({ ...a, item: { ...a.item, notes: 'N' } }) && /^[0-9a-f]{12}$/.test(sumOf(a)));
    const listNow = await fresh().archiveList();
    const whole = await Promise.all(listNow.rows.map((r) => fresh().archiveGet(String(r.id))));
    check('the archive\'s list carries the mark of each whole row', listNow.total > 3 && listNow.rows.every((r, i) => typeof r.sum === 'string' && r.sum === sumOf(whole[i]!)), JSON.stringify(listNow.rows.map((r) => r.sum)));
    const indexRow: any = await real.table('state').get('archive-index');
    await real.table('state').put('archive-index', { rows: indexRow.rows.map(({ sum: _sum, ...r }: Row) => r) });
    check('a list made before rows had their mark is made again with it', (await fresh().archiveList()).rows.every((r) => typeof r.sum === 'string') && ((await real.table('state').get('archive-index')) as any).rows.every((r: Row) => typeof r.sum === 'string'));
    check('the test log\'s list carries it too', (await fresh().testLogList()).rows.every((r) => typeof r.sum === 'string'));
  }

  /* ---------------------------------------------------------------- the copy from the old Build Studio, through a door as big as the console's */

  {
    // this Build Studio, the real plugin, on a Postgres of its own; its door refuses a message over the console's limit
    const data2 = standInData();
    const db2 = createAmberxDb({ sql: standInWalls({ query: (text: string, params: unknown[] = []) => data2.query(text, params) }) });
    await db2.migrate();
    const shell2 = createAmberxShell({ db: db2 });
    const loader2 = createPluginLoader({ shell: shell2, source: () => [{ folder: ID, manifest: shipped as PluginManifest, load: () => ({ commands: plugin.commands, start: plugin.start, stop: plugin.stop }) }] });
    // the plugin belongs to the Dev Console app, so the app is installed first, as the host does
    const apps2 = createAppRegistry({ shell: shell2, catalog: [{ $axf: 'amberx-app@1', id: String(shipped.app ?? 'devconsole'), name: 'Dev Console', icon: 'layers', version: '0.0.0', description: 'The app Build Studio is a plugin of', plugins: [ID] }] as any, loader: loader2 });
    const loaded2: any = await apps2.restore();
    check('the real plugin loads for the copy', loaded2.ok && (await shell2.run(`${ID}.driver`)).ok === true, JSON.stringify(loaded2));
    const messages: Array<{ command: string; bytes: number; piece: boolean; plans: number; rows: number }> = [];
    let tamper: ((command: string, args: any, answer: any) => any) | null = null;
    const door = async (command: string, args: Record<string, unknown> = {}): Promise<any> => {
      const size = new TextEncoder().encode(JSON.stringify({ command, args })).length;
      const snap: any = (args as any).snapshot ?? {};
      messages.push({ command, bytes: size, piece: !!snap.piece, plans: snap.state?.items?.length ?? 0, rows: snap.archive?.length ?? 0 });
      if (size > MAX_BODY_BYTES) return { ok: false, code: 'invalid', message: `The body must be a JSON object (${Math.round(MAX_BODY_BYTES / 1024)} KB at most).` };
      const answer = await shell2.run(command, JSON.parse(JSON.stringify(args)));
      return tamper ? tamper(command, args, answer) : answer;
    };
    const held2 = async (t: string, r: string): Promise<any> => db2.table(OWNER, t).get(r, null);
    const rows2 = async (): Promise<string[]> => ((await data2.query(AMBERX_SQL.rowsOf, [OWNER]))?.rows ?? []).map((r: any) => `${r.tbl}/${r.id}`).sort();

    // the old Build Studio's rows behind the data service, stood in for: it only answers reads
    const T0 = '2026-12-20T09:00:00.000Z';
    const oStep = (id: string, title: string, status = 'todo') => ({ id, title, text: `Do ${title}`, status, done: status === 'done', files: [`${id}.ts`], model: '', after: [], checks: [], result: '', filesFrom: 'plan', createdAt: T0, updatedAt: T0 });
    const oPlan = (id: string, title: string, status: string, extra: Row = {}) => ({
      id, kind: 'plan', title, notes: `Notes of ${title}`, status, type: 'feature', app: 'dev-console', priority: 'P1', model: '', tags: [], scopes: [], emergency: false, emergencyLane: false, queueRank: 0, lane: '', testRun: '', testRuns: 0, testLand: false,
      createdAt: T0, updatedAt: T0, statusAt: T0, sentAt: '', startedAt: '', finishedAt: '', by: 'Brett', steps: [oStep(`${id}-s1`, 'One'), oStep(`${id}-s2`, 'Two')], history: [{ at: T0, by: 'Brett', from: '', to: 'planned', why: 'new plan' }], build: {}, ...extra,
    });
    const bigLog = Array.from({ length: 9000 }, (_x, i) => `line ${i}: "quoted" \\ back — ünïcödé ✓`).join('\n'); // about 400 KB, with what a message must escape
    const oArch = (id: string, title: string, extra: Row = {}): Row => ({ $axf: ARCHIVE_SCHEMA, id, kind: 'plan', title, status: 'planned', sourceSet: 'build-studio', sourceId: id.replace(/^bs-/, ''), archivedAt: T0, archivedBy: 'Brett', reason: 'done', item: { id: id.replace(/^bs-/, ''), title, steps: [oStep(`${id}-s`, 'Only')] }, ...extra });
    const old = {
      doc: {
        $axf: 'build-studio@1', rev: 77,
        items: [
          oPlan('p-a', 'Tidy the settings', 'planned'),
          oPlan('p-big', 'The landed build with a very long log', 'landed', { finishedAt: T0, build: { pr: { number: 12 }, log: bigLog } }),
          oPlan('p-q', 'Queued one', 'queued', { queueRank: 2, sentAt: T0, steps: [oStep('q1', 'A', 'todo'), oStep('q2', 'B', 'todo'), oStep('q3', 'C', 'todo')] }),
          oPlan('p-b', 'Being built', 'building', { queueRank: 1, sentAt: T0, startedAt: T0, steps: [oStep('b1', 'Model', 'done'), oStep('b2', 'Screen', 'running')] }),
        ] as any[],
        control: { paused: true, why: 'CI is red', by: 'Brett', at: T0, cap: 3 },
        laneControl: { test: { paused: false, why: '', by: '', at: '' } },
        apps: [{ id: 'expenses', name: 'Expenses', description: 'The expense tracker', source: 'user', createdAt: T0, createdBy: 'Brett' }],
        undo: [{ at: T0, by: 'Brett', item: oPlan('p-gone', 'Removed there', 'planned'), index: 2 }] as any[],
        rules: [{ id: 'r-1', title: 'A rule' }], ruleUndo: [],
      },
      archive: [
        ...Array.from({ length: 23 }, (_x, i) => oArch(`bs-p-${String(i).padStart(2, '0')}`, `Archived plan ${i}`, { item: { id: `p-${i}`, title: `Archived plan ${i}`, notes: 'n'.repeat(6000), steps: [] } })),
        oArch('builds-2026-12-11.old.record-with.dots-and-a-very-long-name-that-goes-on-past-a-row-name', 'Old build record', { kind: 'build-record', sourceSet: 'builds-2026-12-11', item: { id: 'b-1', source: { raw: bigLog.slice(0, 150_000) } } }),
      ] as Row[],
      runs: [{ id: 'p-t-r1', build: 'p-t', title: 'A test build', lane: 'test', state: 'built', startedBy: 'Brett', startedAt: T0, finishedAt: T0, updatedAt: T0, steps: 2, events: [{ at: T0, kind: 'sent' }, { at: T0, kind: 'status', to: 'built' }] }] as Row[],
      fixes: [{ id: 'ci-red.json', title: 'CI red on the theme check', fix: 'run the theme check first', hits: 3 }] as Row[],
      /** the list leaves a row out at the edge of a page, as the real service was seen to */
      shortList: false, shortRows: false, reads: 0, tagOf: new Map<string, number>(),
    };
    const dataDoor = async (path: string): Promise<any> => {
      old.reads++;
      const at = new URL(`http://data.test/${path}`);
      const under = (prefix: string): Array<{ path: string; row: Row }> => (prefix === Relay.DATA.archive ? old.archive.map((r) => ({ path: `${prefix}${String(r.id)}.json`, row: r }))
        : prefix === Relay.DATA.testLog ? old.runs.map((r) => ({ path: `${prefix}${String(r.id)}.json`, row: r })) : prefix === Relay.DATA.fixLibrary ? old.fixes.map((r) => ({ path: `${prefix}${String(r.id)}`, row: r })) : []).sort((x, y) => (x.path < y.path ? -1 : 1));
      if (at.pathname === `/${Relay.DATA.ns}`) {
        const prefix = at.searchParams.get('prefix') ?? '';
        const all = under(prefix);
        const after = at.searchParams.get('after') ?? '';
        const limit = Math.min(10, Number(at.searchParams.get('limit')) || 10); // small pages, so there are edges
        let rest = all.filter((x) => x.path > after);
        if (old.shortList && after && rest.length) rest = rest.slice(1);
        const page = rest.slice(0, limit);
        return { $axf: 'data-list@1', items: page.map((x) => ({ path: x.path, etag: `${old.tagOf.get(x.path) ?? 1}-${sumOf(x.row)}`, deleted: false })), next: rest.length > limit ? page[page.length - 1]!.path : '', total: all.length };
      }
      if (at.pathname === `/rows/${Relay.DATA.archiveRows}`) {
        const offset = Number(at.searchParams.get('offset')) || 0;
        const all = under(Relay.DATA.archive);
        return { rows: all.slice(offset, offset + 10).filter((_x, i) => !(old.shortRows && offset === 0 && i === 0)).map((x) => ({ id: x.row.id, _path: x.path })), total: all.length, limit: 10, offset };
      }
      const key = decodeURIComponent(at.pathname.slice(`/${Relay.DATA.ns}/`.length));
      if (key === Relay.DATA.store) return JSON.parse(JSON.stringify(old.doc));
      for (const prefix of [Relay.DATA.archive, Relay.DATA.testLog, Relay.DATA.fixLibrary]) { const hit = under(prefix).find((x) => x.path === key); if (hit) { const { id: _id, ...body } = hit.row; return JSON.parse(JSON.stringify(prefix === Relay.DATA.fixLibrary ? body : hit.row)); } }
      return { $axf: 'data-error@1', code: 'not_found', message: `no ${key}` };
    };
    const lines: string[] = [];
    const io: Relay.RelayIo = { data: dataDoor, run: door, log: (l) => lines.push(l) };
    const oldBefore = JSON.stringify([old.doc, old.archive, old.runs, old.fixes]);

    // the first copy
    const first2 = await Relay.sync(io);
    const over = messages.filter((m) => m.bytes > MAX_BODY_BYTES);
    check('the whole store is sent in messages the console\'s door takes, the big build and the big archived row in pieces', over.length === 0 && messages.some((m) => m.piece) && messages.filter((m) => m.command === 'build-studio.driver.sync').length > 12
      && Math.max(...messages.map((m) => m.bytes)) <= Relay.MESSAGE_MAX + 2048, JSON.stringify({ over: over.length, n: messages.length, max: Math.max(...messages.map((m) => m.bytes)) }));
    check('the first copy says what it brought', same([first2.source, first2.plans, first2.steps, first2.sent, first2.building, first2.queued, first2.archive, first2.archived, first2.testLog, first2.testRuns, first2.undo, first2.fixLibrary], ['data', 4, 9, 4, 1, 1, 24, 24, 1, 1, 1, 1]), JSON.stringify(first2));
    const plans2: any = await shell2.run(`${ID}.plans`, { status: 'all' });
    const bigBack: any = await shell2.run(`${ID}.plan`, { id: 'p-big' });
    check('every plan is here once, and the build too big for one message holds every character', plans2.ok && same((plans2.plans ?? plans2.rows ?? []).map((p: any) => p.id).sort(), ['p-a', 'p-b', 'p-big', 'p-q']) && bigBack.plan?.build?.log === bigLog && bigBack.plan.steps.length === 2, JSON.stringify(plans2).slice(0, 300));
    const oldIdBack: any = await shell2.run(`${ID}.archive.show`, { id: String(old.archive[23]!.id) });
    check('the big archived row with an old id holds everything too', oldIdBack.row?.item?.source?.raw === bigLog.slice(0, 150_000) && oldIdBack.row.mirror === true);
    const undoHere = (await held2('state', partRow('undo')))?.value;
    const fixHere = (await held2('state', partRow('fixes')))?.value;
    const fixRead = (await held2('state', partRow('fixesRead')))?.value;
    const fixShown: any = await shell2.run(`${ID}.fix-library`, {});
    check('the undo list is here as the old one has it, with the removed plan whole', same(undoHere, old.doc.undo) && undoHere[0].item.steps.length === 2, JSON.stringify(undoHere).slice(0, 200));
    check('the old fix library is in the Fix Library here: its entry with its name and what fixes it, and it is written down as read',
      fixHere?.length === 1 && fixHere[0].id === fixId('ci-red.json') && fixHere[0].title === 'CI red on the theme check' && fixHere[0].fix === 'run the theme check first' && same(Object.keys(fixRead ?? {}), ['ci-red.json'])
      && fixShown.ok && (fixShown.fixes ?? []).some((f: any) => f.title === 'CI red on the theme check'), JSON.stringify([fixHere, fixRead]).slice(0, 300));
    // an entry is brought once: removed here, another reading does not bring it back; changed there, it comes again
    await shell2.run(`${ID}.fix.remove`, { id: fixId('ci-red.json') });
    await Relay.sync(io);
    check('a fix removed here is not brought back by the next reading', !((await held2('state', partRow('fixes')))?.value ?? []).length, JSON.stringify((await held2('state', partRow('fixes')))?.value));
    const fixWas = old.fixes[0]!;
    old.fixes[0] = { ...fixWas, fix: 'run the theme check first, then the controls check' };
    await Relay.sync(io);
    check('a fix changed in the old library is read again', ((await held2('state', partRow('fixes')))?.value ?? [])[0]?.fix === 'run the theme check first, then the controls check');
    old.fixes[0] = fixWas;
    await Relay.sync(io);
    check('the order is the old one\'s, the brake and the app list came with it, and no piece is left lying', same(((await held2('state', 'head')) as any).order, ['p-a', 'p-big', 'p-q', 'p-b']) && ((await held2('state', partRow('control')))?.value?.paused === true)
      && ((await held2('state', partRow('apps')))?.value ?? []).some((a: any) => a.id === 'expenses') && !(await rows2()).includes(`state/${partRow('inbox')}`) && !(await rows2()).includes('state/journal'), (await rows2()).filter((r) => r.startsWith('state/')).join(', '));
    check('each archived row is a row once, each test run too', (await rows2()).filter((r) => r.startsWith('archive/')).length === 24 && (await rows2()).filter((r) => r.startsWith('test-log/')).length === 1 && (await rows2()).filter((r) => r.startsWith('items/')).length === 4);

    // compared: every id, count and content, read back whole
    lines.length = 0;
    const cmp = await Relay.compare(io);
    check('the comparison reads every plan, step, archived row and test run back and finds them the same', cmp.ok && cmp.differences.length === 0 && same(cmp.lines.filter((l) => !/rules/.test(l.what)).map((l) => [l.what, l.there, l.same]), [['plans and builds', 4, true], ['steps', 9, true], ['queue places', 1, true], ['archived rows', 24, true], ['test runs', 1, true], ['undo list', 1, true], ['apps', 1, true], ['fix library', 1, true]])
      && cmp.lines.some((l) => /rules/.test(l.what) && l.there === 1) && lines.some((l) => /Nothing lost, nothing twice/.test(l)), JSON.stringify(cmp).slice(0, 900));
    tamper = (command, args, answer) => (command === 'build-studio.archive.show' && args.id === 'bs-p-07' ? { ...answer, row: { ...answer.row, reason: 'something else' } } : command === 'build-studio.plan' && args.id === 'p-q' ? { ...answer, plan: { ...answer.plan, steps: answer.plan.steps.slice(0, 2), queueRank: 9 } } : answer);
    const cmpBad = await Relay.compare(io);
    tamper = null;
    check('a row that holds something else here, a missing step and a moved queue place are each found and named', !cmpBad.ok && cmpBad.differences.some((d) => /archive bs-p-07: reason/.test(d)) && cmpBad.differences.some((d) => /plan p-q: queueRank; steps \(3 there, 2 here\)/.test(d))
      && same(cmpBad.lines.filter((l) => !l.same).map((l) => l.what), ['plans and builds', 'steps', 'archived rows']), JSON.stringify(cmpBad.differences));

    // again with nothing changed there: nothing is sent, nothing is written twice
    const itemsRev = async () => JSON.stringify(await Promise.all(['p-a', 'p-big', 'p-q', 'p-b'].map((id) => held2('items', id))));
    const itemsBefore = await itemsRev();
    messages.length = 0;
    const second2 = await Relay.sync(io);
    check('a reading of a store that did not change sends no plan, no archived row and no test run: a few small messages', second2.sent === 0 && second2.archived === 0 && second2.testRuns === 0 && second2.plans === 4 && messages.every((m) => !m.piece && m.plans === 0 && m.rows === 0 && m.bytes < 4096)
      && messages.filter((m) => m.command === 'build-studio.driver.sync').length === 2 && (await itemsRev()) === itemsBefore, JSON.stringify(messages));

    // the old one moves: a plan changes, one is removed, one is new; an archived row changes, one goes, one comes
    old.doc.items[2] = { ...old.doc.items[2], status: 'building', startedAt: T0, statusAt: '2026-12-21T09:00:00.000Z' };
    old.doc.items = [oPlan('p-new', 'Made there since', 'planned'), ...old.doc.items.filter((it: any) => it.id !== 'p-a')];
    old.doc.undo = [];
    old.archive[3] = { ...old.archive[3], reason: 'changed there' };
    old.tagOf.set(`${Relay.DATA.archive}${String(old.archive[3]!.id)}.json`, 2);
    old.archive = [...old.archive.filter((r) => r.id !== 'bs-p-05'), oArch('bs-p-a', 'Tidy the settings')];
    messages.length = 0;
    const third2 = await Relay.sync(io);
    const plans3: any = await shell2.run(`${ID}.plans`, { status: 'all' });
    check('what moved there is what is sent: the changed and the new plan, the changed and the new archived row; what is gone there is gone here', third2.sent === 2 && third2.archived === 2 && third2.archiveRemoved === 1 && third2.plans === 4
      && same(((await held2('state', 'head')) as any).order, ['p-new', 'p-big', 'p-q', 'p-b']) && (plans3.plans ?? plans3.rows ?? []).length === 4 && !(await rows2()).includes('items/p-a') && (await rows2()).includes('archive/bs-p-a') && !(await rows2()).includes('archive/bs-p-05')
      && ((await held2('archive', 'bs-p-03')) as any).reason === 'changed there' && ((await held2('items', 'p-q')) as any).status === 'building' && !(await rows2()).includes(`state/${partRow('undo')}`) && messages.every((m) => !m.piece), JSON.stringify({ third2, rows: (await rows2()).filter((r) => !r.startsWith('archive/')) }));
    check('a plan is never in the live list and the archive at once, and the comparison agrees', (await Relay.compare(io)).ok);

    // a list from the data service that is short is never taken
    old.shortList = true;
    old.archive = [...old.archive, oArch('bs-p-late', 'Archived after a short list')];
    const viaRows = await Relay.sync(io);
    check('a list that leaves a row out at the edge of a page is seen (it is counted), and the rows are read by the row query instead: none is lost', viaRows.archive === 25 && viaRows.archived === 1 && (await rows2()).includes('archive/bs-p-late') && (await Relay.compare(io)).ok, JSON.stringify(viaRows));
    old.shortRows = true;
    const rowsBefore = JSON.stringify(await rows2());
    const refusedShort = await codeOf(() => Relay.sync(io));
    let whyShort = '';
    try { await Relay.sync(io); } catch (e) { whyShort = String((e as Error).message); }
    check('when it cannot count every row it reads nothing and says so, and nothing here is changed', refusedShort === 'threw' && /lists \d+ of the 25 records .*nothing was read/.test(whyShort) && JSON.stringify(await rows2()) === rowsBefore, whyShort);
    old.shortList = false; old.shortRows = false;

    // pieces: out of turn, twice, not what was sent
    const text = JSON.stringify({ archive: [oArch('bs-p-pieced', 'Sent in three pieces')] });
    const cut = [text.slice(0, 200), text.slice(200, 400), text.slice(400)];
    const piece = (n: number, extra: Row = {}) => door('build-studio.driver.sync', { snapshot: { piece: { id: 'r-test', n, of: 3, text: cut[n - 1], sum: textMark(text), ...extra } }, by: 'test' });
    const outOfTurn = await piece(2);
    const p1 = await piece(1); const p1again = await piece(1); const p2 = await piece(2); const p2again = await piece(2);
    const early = (await rows2()).includes('archive/bs-p-pieced');
    const p3 = await piece(3);
    check('a piece out of turn is refused; one sent twice is kept once; the reading is read when its last piece is in, not before', outOfTurn.ok === false && /out of turn/.test(outOfTurn.message) && p1.ok && p1again.ok && p2.ok && p2again.ok && !early && p3.ok && p3.read.archived === 1
      && ((await held2('archive', 'bs-p-pieced')) as any)?.title === 'Sent in three pieces' && !(await rows2()).includes(`state/${partRow('inbox')}`), JSON.stringify([outOfTurn, p3]).slice(0, 400));
    await piece(1); await piece(2);
    const wrong = await piece(3, { sum: 'not-the-mark' });
    const alone = await door('build-studio.driver.sync', { snapshot: { piece: { id: 'r-x', n: 1, of: 1, text: '{}', sum: textMark('{}') }, archive: [] }, by: 'test' });
    check('pieces that do not make the text that was sent are refused, and a piece never comes with anything else', wrong.ok === false && /mark differs/.test(wrong.message) && alone.ok === false && /comes alone/.test(alone.message), JSON.stringify([wrong, alone]).slice(0, 300));
    const naming = await door('build-studio.driver.sync', { snapshot: { state: { items: [], ids: ['p-new', 'p-big', 'p-q', 'p-b', 'p-never-sent'], sums: {} } }, by: 'test' });
    check('a reading that names a plan this one does not have changes nothing and says which it wants', naming.ok && same(naming.read.want, ['p-never-sent']) && same(((await held2('state', 'head')) as any).order, ['p-new', 'p-big', 'p-q', 'p-b']), JSON.stringify(naming.read));
    old.archive = [...old.archive, oArch('bs-p-pieced', 'Sent in three pieces')];
    await Relay.sync(io);

    // the timer: a reading each round until the switch, then it stops by itself; after the switch only this store is used
    lines.length = 0;
    const rounds = await Relay.watch(io, { rounds: 2, wait: async () => undefined });
    check('watching reads once a round and remembers the rows it read, so an unchanged row is not read again', rounds === 2 && lines.filter((l) => /^read the old Build Studio/.test(l)).length === 2);
    // the timer's quick reading: archived rows that are here already are named, not read again
    const quickBefore = old.reads;
    const quick = await Relay.sync(io, 'relay', undefined, { quick: true });
    const quickReads = old.reads - quickBefore;
    check('a quick reading reads no archived row that is here already, and still counts every one', quickReads < 12 && quick.archive === old.archive.length && quick.archived === 0 && quick.archiveRemoved === 0, JSON.stringify({ quickReads, quick }));
    // a console whose Build Studio is from before readings by name: it would read "every plan by name" as "no plans"
    const sentOld: string[] = [];
    const refusedOld = await Relay.sync({ data: dataDoor, run: async (c) => { sentOld.push(c); return { ok: true, driver: {} }; } }).then(() => '', (e) => String((e as Error).message));
    check('a Build Studio from before readings by name is sent nothing', /older than this relay/.test(refusedOld) && same(sentOld, ['build-studio.driver']), JSON.stringify([refusedOld, sentOld]));
    const readsBefore = old.reads;
    const memory = new Map<string, { tag: string; row: Row }>();
    await Relay.sync({ ...io, memory });
    const firstReads = old.reads - readsBefore;
    await Relay.sync({ ...io, memory });
    check('with the rows remembered, the next reading asks for the lists and the store only', memory.size === 27 && old.reads - readsBefore - firstReads < firstReads - 20, JSON.stringify({ firstReads, next: old.reads - readsBefore - firstReads, kept: memory.size }));
    const ioBoth: Relay.RelayIo = { ...io, get: async (path: string) => (path === 'state' ? { ok: true, items: [], undo: 0, pipeline: { id: 'none', label: 'No pipeline', state: 'off' } } : {}) };
    const took = await Relay.take(ioBoth, { yes: true, why: 'the copy is whole' });
    lines.length = 0;
    const after = await Relay.watch(io, { rounds: 3, wait: async () => undefined });
    const rowsAtSwitch = JSON.stringify(await rows2());
    const late = await codeOf(() => Relay.sync(io));
    check('after the switch the timer stops by itself, a reading is refused, and only this store is in use', took.ok !== false && took.switched === true && after === 0 && lines.some((l) => /drives the builds now: the copy is over/.test(l)) && late === 'threw' && JSON.stringify(await rows2()) === rowsAtSwitch, JSON.stringify([took.said, after, late]));
    check('the old Build Studio was only ever read: it holds what it held but for what was changed there on purpose', old.reads > 100 && JSON.stringify([old.runs, old.fixes]) === JSON.stringify(JSON.parse(oldBefore).slice(2)));

    // the sign-in: what the relay makes with the wall's key is what the host's own check takes
    const wallKey = 'k'.repeat(40);
    const h = await Relay.wallHeaders(wallKey, 'Sandbox.amberxai.com', 'relay', 1_800_000_000_000);
    check('the relay signs in the way axHub\'s wall does: the host\'s own check takes it, for that host, that name and that key only', h['x-auth-via'] === 'session' && h['x-auth-role'] === 'admin'
      && wallVerify(wallKey, h['x-auth-sig'], 'relay', 'admin', '', 'sandbox.amberxai.com', 1_800_000_000) && !wallVerify(wallKey, h['x-auth-sig'], 'brett', 'admin', '', 'sandbox.amberxai.com', 1_800_000_000)
      && !wallVerify(wallKey, h['x-auth-sig'], 'relay', 'admin', '', 'devconsole.amberxai.com', 1_800_000_000) && !wallVerify('z'.repeat(40), h['x-auth-sig'], 'relay', 'admin', '', 'sandbox.amberxai.com', 1_800_000_000), JSON.stringify(h));
    const gone2: any = await loader2.uninstall(ID);
    check('uninstalling after a copy leaves no row of it behind', gone2.ok !== false && (await rows2()).length === 0, JSON.stringify(await rows2()));
  }

  /* ---------------------------------------------------------------- the largest design the splitter may send, kept whole */

  {
    // the real plugin on a Postgres of its own; a design of 40 build steps of 12,000 characters each (the rules' most,
    // about 500 KB) comes in as one pipeline report and is saved by the real store
    const data3 = standInData();
    const db3 = createAmberxDb({ sql: standInWalls({ query: (text: string, params: unknown[] = []) => data3.query(text, params) }) });
    await db3.migrate();
    const shell3 = createAmberxShell({ db: db3 });
    const loader3 = createPluginLoader({ shell: shell3, source: () => [{ folder: ID, manifest: shipped as PluginManifest, load: () => ({ commands: plugin.commands, start: plugin.start, stop: plugin.stop }) }] });
    const apps3 = createAppRegistry({ shell: shell3, catalog: [{ $axf: 'amberx-app@1', id: String(shipped.app ?? 'devconsole'), name: 'Dev Console', icon: 'layers', version: '0.0.0', description: 'The app Build Studio is a plugin of', plugins: [ID] }] as any, loader: loader3 });
    check('the real plugin loads for the largest design', ((await apps3.restore()) as any).ok);
    const run3 = (cmd: string, args: Record<string, unknown> = {}): Promise<any> => shell3.run(`${ID}.${cmd}`, args);
    await run3('driver.take', { snapshot: { state: { items: [], pipeline: { id: 'none', state: 'off' } } }, confirm: true, by: 'test' });
    const STEPS = 40;
    const CHARS = 12_000;
    // every step's text is its own: its number, then varied words, so a cut, a swap or a mix-up shows
    const stepText = (n: number) => { const head = `Step ${n} of ${STEPS}. `; let t = head; for (let i = 0; t.length < CHARS; i++) t += `word${(n * 7919 + i) % 10007} `; return t.slice(0, CHARS - 1) + '.'; };
    const texts = Array.from({ length: STEPS }, (_x, i) => stepText(i + 1));
    const big = await run3('plan.add', { title: 'The largest design', steps: [{ title: 'All of it', text: 'the whole plan' }] });
    const planStep = big.plan?.steps?.[0]?.id;
    const sentIt = await run3('emergency', { id: big.plan?.id });
    const design = { slots: 6, steps: texts.map((text, i) => ({ id: `d${i + 1}`, title: `Build step ${i + 1}`, text, files: [`apps/x/part-${i + 1}.ts`], ...(i ? { after: [`d${i}`] } : {}), covers: [planStep], minutes: 20 })) };
    const report = { id: big.plan?.id, status: 'splitting', design };
    const reportBytes = new TextEncoder().encode(JSON.stringify({ command: `${ID}.pipeline.report`, args: report })).length;
    check('the design is the largest the rules allow: 40 steps of 12,000 characters, about 500 KB, under the 1 MB a report may be',
      big.ok && sentIt.ok !== false && texts.every((t) => t.length === CHARS) && reportBytes > 450 * 1024 && reportBytes < 1000 * 1024, JSON.stringify({ reportBytes, add: big.ok, sent: sentIt.ok, said: sentIt.said ?? sentIt.message }));
    const took = await run3('pipeline.report', report);
    check('the pipeline report with the whole design is taken', took.ok !== false && (took.build?.buildSteps ?? []).length === STEPS, JSON.stringify({ ok: took.ok, message: took.message, n: (took.build?.buildSteps ?? []).length }));
    const answered = (took.build?.buildSteps ?? []) as any[];
    check('the answer that comes back holds every build step with its whole text, in order', answered.length === STEPS && answered.every((st, i) => st.text === texts[i] && st.title === `Build step ${i + 1}`),
      JSON.stringify(answered.map((st) => String(st.text ?? '').length)));
    // read back by a store that remembers nothing, straight from the rows
    const tableOf3 = (t: string) => { const d = db3.table(OWNER, t); return { get: (r: string) => d.get(r, null), put: (r: string, v: unknown) => d.put(r, v), delete: (r: string) => d.delete(r), rows: () => d.ids() }; };
    const ctx3 = { table: tableOf3, settings: db3.settings(OWNER) } as unknown as StoreContext;
    const back = await createStore(ctx3, { now }).load();
    const kept: any = back.items.find((it: Row) => it.id === big.plan?.id);
    check('saved by the real store and read back whole: 40 build steps, every text unchanged, the plan as it was written',
      !!kept && (kept.buildSteps ?? []).length === STEPS && kept.buildSteps.every((st: any, i: number) => st.text === texts[i] && same(st.files, [`apps/x/part-${i + 1}.ts`])) && kept.steps.length === 1 && kept.steps[0].text === 'the whole plan',
      JSON.stringify({ kept: !!kept, n: kept?.buildSteps?.length, lengths: (kept?.buildSteps ?? []).map((st: any) => String(st.text ?? '').length) }));
    const row3: any = await db3.table(OWNER, 'items').get(String(big.plan?.id), null);
    check('the build\'s row holds the whole design (one row, nothing cut)', !!row3 && JSON.stringify(row3).length > STEPS * CHARS, String(JSON.stringify(row3 ?? null).length));
    const shown = await run3('plan', { id: big.plan?.id });
    check('the build read through the shell again holds every step\'s whole text', shown.ok !== false && (shown.plan?.buildSteps ?? []).length === STEPS && shown.plan.buildSteps.every((st: any, i: number) => st.text === texts[i]));
    // one step more than the rules allow is refused with the rule's own number, and nothing changes
    const tooMany = await run3('pipeline.report', { id: report.id, design: { steps: [...design.steps, { ...design.steps[0], id: 'd-extra' }].concat(Array.from({ length: 20 }, (_x, i) => ({ ...design.steps[0]!, id: `d-more-${i}`, text: 'x' }))) } });
    check('a design over the rules\' most steps is refused in words that name the limit, never cut short', tooMany.ok === false && /at most \d+ build steps/.test(String(tooMany.message))
      && ((await createStore(ctx3, { now }).load()).items.find((it: Row) => it.id === big.plan?.id) as any)?.buildSteps?.every((st: any, i: number) => st.text === texts[i]), JSON.stringify(tooMany).slice(0, 300));
    await loader3.uninstall(ID);
  }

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
