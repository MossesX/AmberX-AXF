/**
 * What each build step used is rows in Postgres on axHub, and nothing else (runpod-usage@1).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/power/usage-store.test.ts
 *
 * The store runs here the way it runs in the Dev Console: inside the shell's plugin loader, on the shell's database
 * (amberx-db@1) behind its walls, with a stand-in Postgres that knows only the database's own statements.
 *
 * Fails when:
 *   - a code file of this folder can write a file, use browser storage or a cookie, reach the file system, or holds
 *     a credential (every file is read)
 *   - anything is written to a disk or kept in a browser while measurements are written and read
 *   - a measurement is not a row of `plugins/runpod` in Postgres, in a table the store names, or a statement is sent
 *     for any other owner
 *   - the plugin's `plugin.json` (once the folder has one) does not name the store's tables
 *   - a measurement written does not come back the same on a store that remembers nothing
 *   - the migration does not run before the first read, runs twice, or leaves a row that is not a measurement
 *   - a write cut off half way loses a measurement, or the same run of a step measured twice is two rows
 *   - a measurement with no build, no step or a number that is not above zero is written
 *   - more than `USAGE_KEEP` measurements are kept
 *   - a history under `ENOUGH_MEASUREMENTS` does not say it is a guess, or one with enough still does
 *   - uninstalling the plugin leaves a row behind
 */
import { AMBERX_SQL, createAmberxDb } from '../../../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../../../framework/core/amberx-db-standin';
import { createAmberxShell } from '../../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginFolder, type PluginManifest } from '../../../../../framework/core/amberx-plugin-loader';
import type { PluginContext } from '../../../../../framework/core/amberx-plugin-contract';
import {
  ENOUGH_MEASUREMENTS, ROW_SCHEMA, ROW_SUMMARY, T_POWER_STATE, T_USAGE, USAGE_KEEP, USAGE_TABLES, USAGE_VERSION,
  createUsageStore, historyOf, measurementId, measurementOf, type MeasurementInput, type UsageContext,
} from './usage-store';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);
const proc: any = (globalThis as any).process;
const ID = 'runpod';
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
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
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
  const bareOf = (f: string) => String(fs.readFileSync(path.join(here, f), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const codeFiles: string[] = fs.readdirSync(here).filter((f: string) => /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(f) && !/\.test\.[a-z]+$/.test(f)).sort();
  check('the store and the model are among the files read', codeFiles.includes('usage-store.ts') && codeFiles.includes('model.ts'), codeFiles.join(', '));
  for (const f of codeFiles) {
    const bare = bareOf(f);
    check(`${f} cannot write a file or use browser storage`, !STORES_RE.test(bare), bare.match(STORES_RE)?.[0]);
    check(`${f} does not reach the file system`, !FILE_SYSTEM_RE.test(bare), bare.match(FILE_SYSTEM_RE)?.[0]);
    check(`${f} holds no credential`, !CREDENTIAL_RE.test(bare), bare.match(CREDENTIAL_RE)?.[0]?.slice(0, 30));
  }
  check('the reading catches a file write, a browser save and a credential', STORES_RE.test(`fs.${'write'}FileSync("usage.json", "{}")`) && STORES_RE.test(`${'local'}Storage.setItem("a", "b")`)
    && FILE_SYSTEM_RE.test(`import x from 'node:fs'`) && CREDENTIAL_RE.test(`const ${'pass'}word = "hunter2"`));
  const others = codeFiles.filter((f) => f !== 'usage-store.ts' && /\.table\s*\(/.test(bareOf(f)));
  check('only the usage store reads and writes the measurement tables', /ctx\.table\(/.test(bareOf('usage-store.ts')) && others.length === 0, others.join(', '));
  check('the model is pure: it reads no clock, no network and no store', !/\bDate\b|\bfetch\s*\(|Math\.random|\bawait\b|\bctx\b/.test(bareOf('model.ts')));

  /* ---------------------------------------------------------------- the manifest names what the store keeps */

  const manifestFile = path.join(here, '..', 'plugin.json');
  const shipped: any = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : null;
  if (shipped) {
    const tables = new Set((shipped.tables ?? []).map((t: any) => t.id));
    check('plugin.json names every table of the usage store', USAGE_TABLES.every((t) => tables.has(t.id)), USAGE_TABLES.filter((t) => !tables.has(t.id)).map((t) => t.id).join(', '));
  }

  /* ---------------------------------------------------------------- Postgres (a stand-in that knows only the database's statements) */

  const names = new Map<string, string>(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const data = standInData();
  const sent: Array<{ name: string; owner: string; a: string; b: string }> = [];
  let failOn: ((name: string, a: string, b: string) => boolean) | null = null;
  const inner = {
    query: async (text: string, params: unknown[] = []) => {
      const s = { name: names.get(text) ?? text, owner: String(params[0]), a: String(params[1] ?? ''), b: String(params[2] ?? '') };
      if (failOn?.(s.name, s.a, s.b)) throw new Error('the connection was lost');
      sent.push(s);
      return data.query(text, params);
    },
  };
  const WRITES = ['rowPut', 'rowDelete', 'settingSet', 'settingDelete', 'settingsReplace', 'settingsClear', 'rowsClear', 'docPut', 'docDelete', 'docsClear'];
  const writesSince = (n: number) => sent.slice(n).filter((s) => WRITES.includes(s.name));
  const rowsNow = async (): Promise<string[]> => ((await data.query(AMBERX_SQL.rowsOf, [OWNER]))?.rows ?? []).map((r: any) => `${r.tbl}/${r.id}`).sort();

  const db = createAmberxDb({ sql: standInWalls(inner) });
  await db.migrate();
  const shell = createAmberxShell({ db });

  // the plugin as the loader takes it: the shipped manifest's tables when the folder has one that names them, else the store's own
  let ctx: PluginContext | null = null;
  const shippedTables: any[] = shipped?.tables ?? [];
  const manifest = {
    $axf: 'amberx-plugin@1', id: ID, label: 'RunPod', version: '0.0.0',
    commands: [{ id: 'probe', label: 'RunPod usage store probe', phrases: ['runpod usage store probe'] }],
    settings: [], tables: [...shippedTables, ...USAGE_TABLES.filter((t) => !shippedTables.some((x) => x.id === t.id))].map((t: any) => ({ ...t })),
  } as unknown as PluginManifest;
  const folder: PluginFolder = { folder: ID, manifest, load: () => ({ commands: { probe: (_args, c) => { ctx = c; return { ok: true }; } } }) };
  const loader = createPluginLoader({ shell, source: () => [folder] });
  const all: any = await loader.loadAll();
  check('the plugin loads through the shell\'s loader', same(all.loaded, [ID]), all);
  await shell.run(`${ID}.probe`);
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

  /* ---------------------------------------------------------------- the migration, and an empty history */

  let tick = 0;
  const now = () => new Date(Date.UTC(2027, 0, 1, 12, 0, tick++)).toISOString();
  const fresh = (c: UsageContext = real) => createUsageStore(c, { now });
  const input = (i: number, extra: Partial<MeasurementInput> = {}): MeasurementInput => ({ build: 'p-02640dac', step: `s-${i}`, cpuCores: 0.8 + (i % 5) / 10, cpuPeak: 2.5, memGb: 1.5 + (i % 4) / 2, seconds: 300 + i, where: 'pod', pod: 'pod-a', ...extra });

  const store = fresh();
  const first = await store.history();
  check('an empty store reads as no measurements, and says it is a guess', first.count === 0 && same(first.measurements, []) && first.guess === true && first.enough === ENOUGH_MEASUREMENTS, first);
  check('the migration ran before the first read: its version and the summary are rows', same(await rowsNow(), [`${T_POWER_STATE}/${ROW_SCHEMA}`, `${T_POWER_STATE}/${ROW_SUMMARY}`])
    && ((await real.table(T_POWER_STATE).get(ROW_SCHEMA)) as any)?.version === USAGE_VERSION, await rowsNow());
  let mark = sent.length;
  const again = await fresh().migrate();
  check('the migration done twice changes nothing', same(again, { from: USAGE_VERSION, to: USAGE_VERSION }) && writesSince(mark).length === 0, writesSince(mark));

  /* ---------------------------------------------------------------- one measurement written, read back */

  mark = sent.length;
  const m1 = await store.record(input(1));
  const w1 = writesSince(mark).map((s) => `${s.name} ${s.a}/${s.b}`);
  check('one measurement is its row, then the summary', same(w1, [`rowPut ${T_USAGE}/${m1.id}`, `rowPut ${T_POWER_STATE}/${ROW_SUMMARY}`]), w1.join(' | '));
  check('the row says what the step used', m1.id === measurementId('p-02640dac', 's-1', 1) && m1.cpuCores === 0.9 && m1.cpuPeak === 2.5 && m1.memGb === 2 && m1.seconds === 301 && m1.where === 'pod' && m1.pod === 'pod-a' && m1.gpu === false && !!m1.at, m1);
  const read1 = await fresh().history();
  check('a store that remembers nothing reads it back the same', read1.count === 1 && same(read1.measurements, [m1]) && same(await real.table(T_USAGE).get(m1.id), m1), read1);

  const twice = await store.record(input(1, { memGb: 2.6, at: m1.at }));
  check('the same run of a step measured twice is one row, the last one', (await fresh().history()).count === 1 && twice.id === m1.id && (await fresh().history()).measurements[0]!.memGb === 2.6);
  const retry = await store.record(input(1, { attempt: 2 }));
  check('another try of the step is a row of its own', retry.id !== m1.id && (await fresh().history()).count === 2);
  const onVps = await store.record({ build: 'b w/ spaces & more', step: 'Step #1', cpuCores: 1, memGb: 1, seconds: 10 });
  check('a measurement with no pod ran on the VPS, and its row id is letters, digits and dashes', onVps.where === 'vps' && !('pod' in onVps) && /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(onVps.id)
    && measurementId('a b', 'c') !== measurementId('a-b', 'c'), onVps);
  check('reading one place\'s history', (await store.history({ where: 'vps' })).count === 1 && (await store.history({ where: 'pod' })).count === 2 && (await store.history({ limit: 1 })).count === 1);

  /* ---------------------------------------------------------------- what is not a measurement is refused */

  const before = await rowsNow();
  const bad: any[] = [{ ...input(9), build: '' }, { ...input(9), step: ' ' }, { ...input(9), cpuCores: 0 }, { ...input(9), memGb: -1 }, { ...input(9), seconds: Number.NaN }, { ...input(9), cpuCores: '2' }, null];
  const codes = await Promise.all(bad.map((b) => codeOf(() => store.record(b))));
  check('a measurement with no build, no step or a number not above zero is refused, and nothing is written', codes.every((c) => c === 'invalid') && same(await rowsNow(), before), codes.join(', '));

  /* ---------------------------------------------------------------- a write cut off half way loses nothing */

  failOn = (name, a, b) => name === 'rowPut' && a === T_POWER_STATE && b === ROW_SUMMARY;
  const cut = await codeOf(() => store.record(input(2)));
  failOn = null;
  const after = await fresh().history();
  check('a write cut off before the summary: the measurement is there on the next read', cut !== 'ok' && after.count === 4 && after.measurements.some((m) => m.step === 's-2'), { cut, count: after.count });
  check('and the summary counts what the table holds again', ((await real.table(T_POWER_STATE).get(ROW_SUMMARY)) as any).rows.length === (await real.table(T_USAGE).rows()).length);

  /* ---------------------------------------------------------------- rows that are not measurements are removed by the migration */

  await real.table(T_USAGE).put('stray', { hello: 'there' });
  await real.table(T_POWER_STATE).delete(ROW_SCHEMA);
  const moved = await fresh().migrate();
  check('the migration removes a row that is not a measurement and keeps the rest', same(moved, { from: 0, to: USAGE_VERSION }) && !(await real.table(T_USAGE).rows()).includes('stray') && (await fresh().history()).count === 4, await rowsNow());
  await real.table(T_POWER_STATE).put(ROW_SCHEMA, { version: USAGE_VERSION + 1 });
  check('rows of a newer version than this code reads are left alone', (await codeOf(() => fresh().history())) === 'failed' && (await real.table(T_USAGE).rows()).length === 4);
  await real.table(T_POWER_STATE).put(ROW_SCHEMA, { version: USAGE_VERSION });

  /* ---------------------------------------------------------------- a guess until there is enough */

  const s2 = fresh();
  for (let i = 10; (await s2.history()).count < ENOUGH_MEASUREMENTS - 1; i++) await s2.record(input(i));
  const nearly = await fresh().history();
  check('one under enough still says it is a guess', nearly.count === ENOUGH_MEASUREMENTS - 1 && nearly.guess === true, nearly.count);
  await s2.record(input(99));
  const enough = await fresh().history();
  check('with enough it is no longer a guess', enough.count === ENOUGH_MEASUREMENTS && enough.guess === false, enough.count);
  check('the history is oldest first', enough.measurements.every((m, i, l) => i === 0 || l[i - 1]!.at <= m.at));
  check('a history from a plain list counts the same way', historyOf(enough.measurements.slice(0, 3)).guess === true && historyOf(enough.measurements).guess === false && measurementOf({ build: 'b' }) === null);

  /* ---------------------------------------------------------------- only the newest are kept */

  // the table filled to its most directly (rows as the store writes them), then one more through the store
  const filler = Array.from({ length: USAGE_KEEP - ENOUGH_MEASUREMENTS }, (_x, i) => measurementOf(input(1000 + i, { at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString() }))!);
  for (const m of filler) await real.table(T_USAGE).put(m.id, m);
  const full = await fresh().history();
  check('the summary is made again when the table holds more than it counts', full.count === USAGE_KEEP, full.count);
  const newest = await fresh().record(input(5000));
  const kept = await fresh().history();
  check('one more than the most kept removes the oldest', kept.count === USAGE_KEEP && (await real.table(T_USAGE).rows()).length === USAGE_KEEP && !kept.measurements.some((m) => m.id === filler[0]!.id)
    && kept.measurements[kept.measurements.length - 1]!.id === newest.id, kept.count);

  /* ---------------------------------------------------------------- nothing anywhere but the plugin's own rows in Postgres */

  check('nothing was written to a disk or kept in a browser', diskWrites.length === 0, diskWrites.join(' | '));
  const foreign = sent.filter((s) => WRITES.includes(s.name) && s.owner !== OWNER);
  check('every write was a row of plugins/runpod', foreign.length === 0 && writesSince(0).length > 50, foreign.slice(0, 3));
  const kinds = [...new Set(writesSince(0).map((s) => s.name))].sort();
  check('every write was a table row: no document, no setting, no file record', same(kinds, ['rowDelete', 'rowPut']), kinds.join(', '));
  const tablesUsed = [...new Set(writesSince(0).map((s) => s.a))].sort();
  check('every row is in a table the store names', same(tablesUsed, USAGE_TABLES.map((t) => t.id).sort()), tablesUsed.join(', '));

  /* ---------------------------------------------------------------- the model, the machine and the end are kept; a run with only its time is kept and never counted */
  {
    const s2 = fresh();
    const before = await s2.history();
    const full = await s2.record({ build: 'p-e17a42ed', step: 's-full', where: 'pod', pod: 'bp1', cpuCores: 1.4, cpuPeak: 3.9, memGb: 2.1, seconds: 812.4, model: 'opus', machine: { cores: 8, memGb: 16 }, ended: 'done' });
    check('a measurement keeps the step\'s model, the machine\'s size and how the run ended', full.model === 'opus' && same(full.machine, { cores: 8, memGb: 16 }) && full.ended === 'done' && !('timeOnly' in full), full);
    const timed = await s2.record({ build: 'p-e17a42ed', step: 's-time', where: 'pod', pod: 'bp1', cpuCores: 0, cpuPeak: 0, memGb: 0, seconds: 95.5, timeOnly: true, model: 'fable', machine: { cores: 8, memGb: 16 }, ended: 'failed' });
    check('a run of which only the time was measured is kept, marked time only, with no cores and no memory', timed.timeOnly === true && timed.cpuCores === 0 && timed.cpuPeak === 0 && timed.memGb === 0 && timed.seconds === 95.5 && timed.model === 'fable' && timed.ended === 'failed', timed);
    const h = await fresh().history();
    check('it is a row like the others, read back as it was written', (h.timeOnly ?? []).some((m) => m.step === 's-time' && m.model === 'fable' && same(m.machine, { cores: 8, memGb: 16 })) && h.measurements.some((m) => m.step === 's-full' && m.model === 'opus' && m.ended === 'done'), h.timeOnly);
    // (the store may be at its most here: the oldest rows made room for these two)
    check('a time-only run is never counted into what a step is expected to use', h.count <= before.count + 1 && h.measurements.every((m) => !m.timeOnly && m.cpuCores > 0 && m.memGb > 0) && h.measurements.length === h.count
      && h.count + (h.timeOnly ?? []).length <= USAGE_KEEP && (h.timeOnly ?? []).length === 1, [h.count, before.count]);
    const bad = await s2.record({ build: 'b', step: 's', cpuCores: 0, memGb: 0, seconds: 5 } as any).then(() => 'kept', (e) => String(e?.code));
    check('a run with no cores and no memory that does not say it is time only is still refused', bad === 'invalid', bad);
    const odd = await s2.record({ build: 'p-e17a42ed', step: 's-odd', cpuCores: 1, memGb: 1, seconds: 5, machine: { cores: 0, memGb: 16 }, ended: 'exploded' } as any);
    check('a machine with no cores, or an end that is not one, is left out rather than kept wrong', !('machine' in odd) && !('ended' in odd), odd);
  }

  const gone: any = await loader.uninstall(ID);
  check('uninstalling the plugin leaves no row', gone.ok !== false && (await rowsNow()).length === 0 && ((await loader.leftovers(ID)) as any).clean === true, { gone, rows: await rowsNow() });

  for (const u of untrap) u();
  mod.syncBuiltinESMExports?.();
  for (const [name, d] of browserWas) { if (d) Object.defineProperty(g, name, d); else delete g[name]; }

  console.log(`runpod usage store: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
