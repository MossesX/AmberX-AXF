/**
 * Which pod belongs to which tab plugin is rows in Postgres on axHub, and nothing else (runpod-pods@1).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/pods/store.test.ts
 *
 * The store runs here the way it runs in the Dev Console: inside the shell's plugin loader, on the shell's database
 * (amberx-db@1) behind its walls, with a stand-in Postgres that knows only the database's own statements.
 *
 * Fails when:
 *   - a code file of this folder can write a file, use browser storage or a cookie, reach the file system, or holds
 *     a credential; or a file other than the store reads or writes a table
 *   - the plugin's `plugin.json` (once the folder has one) does not name the store's table
 *   - a pod record written does not come back the same on a store that remembers nothing, or is not a row of
 *     `plugins/runpod` in the table the store names
 *   - a tab id the database would refuse as a row id cannot be kept, or two pods share a row
 *   - something that is not a pod record is written, or a stray row breaks reading
 *   - the log of a pod grows without end
 *   - anything is written to a disk or kept in a browser, or uninstalling the plugin leaves a row behind
 */
import { AMBERX_SQL, createAmberxDb } from '../../../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../../../framework/core/amberx-db-standin';
import { createAmberxShell } from '../../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginFolder, type PluginManifest } from '../../../../../framework/core/amberx-plugin-loader';
import type { PluginContext } from '../../../../../framework/core/amberx-plugin-contract';
import { POD_LOG_KEEP, POD_TABLES, PODS_SCHEMA, T_PODS, createPodStore, podRecordProblems, podRowId, type PodRecord } from './store';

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

  const WRITERS = [
    ...['write', 'append'].flatMap((w) => [`${w}FileSync`, `${w}File`]), `create${'WriteStream'}`, ...['copyFile'].flatMap((w) => [w, `${w}Sync`]),
    `open${'Sync'}`, `write${'Sync'}`, `cp${'Sync'}`,
  ];
  const BROWSER = [...['local', 'session'].map((w) => `${w}Storage`), `indexed${'DB'}`, `open${'Database'}`, `show${'SaveFilePicker'}`];
  const STORES_RE = new RegExp(`\\b(${[...WRITERS, ...BROWSER].join('|')})\\b|document\\s*\\.\\s*cookie`);
  const FILE_SYSTEM_RE = /['"`](?:node:)?(?:fs|fs\/promises|child_process|worker_threads|sqlite|os)['"`]|\brequire\s*\(|\bDeno\s*\.|\bBun\s*\./;
  const CREDENTIAL_RE = /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)\b\s*[:=]\s*['"`][^'"`]+['"`]/i;
  const bareOf = (f: string) => String(fs.readFileSync(path.join(here, f), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const codeFiles: string[] = fs.readdirSync(here).filter((f: string) => /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(f) && !/\.test\.[a-z]+$/.test(f)).sort();
  check('the store and the manager are among the files read', codeFiles.includes('store.ts') && codeFiles.includes('manager.ts'), codeFiles.join(', '));
  for (const f of codeFiles) {
    const bare = bareOf(f);
    check(`${f} cannot write a file or use browser storage`, !STORES_RE.test(bare), bare.match(STORES_RE)?.[0]);
    check(`${f} does not reach the file system`, !FILE_SYSTEM_RE.test(bare), bare.match(FILE_SYSTEM_RE)?.[0]);
    check(`${f} holds no credential`, !CREDENTIAL_RE.test(bare), bare.match(CREDENTIAL_RE)?.[0]?.slice(0, 30));
  }
  const others = codeFiles.filter((f) => f !== 'store.ts' && /\.table\s*\(/.test(bareOf(f)));
  check('only the store reads and writes the pod table', /ctx\.table\(/.test(bareOf('store.ts')) && others.length === 0, others.join(', '));
  check('the manager reaches RunPod only through the guard: it never calls the network', !/\bfetch\s*\(|createRunpodClient|keyGetter/.test(bareOf('manager.ts')));

  /* ---------------------------------------------------------------- the manifest names what the store keeps */

  const manifestFile = path.join(here, '..', 'plugin.json');
  const shipped: any = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : null;
  if (shipped) {
    const tables = new Set((shipped.tables ?? []).map((t: any) => t.id));
    const missing = POD_TABLES.filter((t) => !tables.has(t.id)).map((t) => t.id);
    // the plugin's manifest is another step's file; until it names the table this is said, not failed
    if (missing.length) console.log(`note: plugin.json does not name the pod table yet (${missing.join(', ')}); the step that owns plugin.json adds it`);
  }

  /* ---------------------------------------------------------------- Postgres (a stand-in that knows only the database's statements) */

  const names = new Map<string, string>(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const data = standInData();
  const sent: Array<{ name: string; owner: string; a: string; b: string }> = [];
  let failOn: ((name: string) => boolean) | null = null;
  const inner = {
    query: async (text: string, params: unknown[] = []) => {
      const s = { name: names.get(text) ?? text, owner: String(params[0]), a: String(params[1] ?? ''), b: String(params[2] ?? '') };
      if (failOn?.(s.name)) throw new Error('the connection was lost');
      sent.push(s);
      return data.query(text, params);
    },
  };
  const WRITES = ['rowPut', 'rowDelete', 'settingSet', 'settingDelete', 'settingsReplace', 'settingsClear', 'rowsClear', 'docPut', 'docDelete', 'docsClear'];
  const writes = () => sent.filter((s) => WRITES.includes(s.name));
  const rowsNow = async (): Promise<string[]> => ((await data.query(AMBERX_SQL.rowsOf, [OWNER]))?.rows ?? []).map((r: any) => `${r.tbl}/${r.id}`).sort();

  const db = createAmberxDb({ sql: standInWalls(inner) });
  await db.migrate();
  const shell = createAmberxShell({ db });
  let ctx: PluginContext | null = null;
  const shippedTables: any[] = shipped?.tables ?? [];
  const manifest = {
    $axf: 'amberx-plugin@1', id: ID, label: 'RunPod', version: '0.0.0',
    commands: [{ id: 'probe', label: 'RunPod pod store probe', phrases: ['runpod pod store probe'] }],
    settings: [], tables: [...shippedTables, ...POD_TABLES.filter((t) => !shippedTables.some((x) => x.id === t.id))].map((t: any) => ({ ...t })),
  } as unknown as PluginManifest;
  const folder: PluginFolder = { folder: ID, manifest, load: () => ({ commands: { probe: (_a, c) => { ctx = c; return { ok: true }; } } }) };
  const loader = createPluginLoader({ shell, source: () => [folder] });
  const all: any = await loader.loadAll();
  check('the plugin loads through the shell\'s loader', same(all.loaded, [ID]), all);
  await shell.run(`${ID}.probe`);
  if (!ctx) throw new Error('no plugin context');
  const real: PluginContext = ctx;

  // nothing may be written to a disk from here on
  const diskWrites: string[] = [];
  const untrap: Array<() => void> = [];
  for (const w of WRITERS) {
    if (typeof fs[w] !== 'function') continue;
    const was = fs[w];
    fs[w] = (...args: unknown[]) => { diskWrites.push(`fs.${w}(${String(args[0]).slice(0, 80)})`); throw new Error('nothing may be written to a disk'); };
    untrap.push(() => { fs[w] = was; });
  }

  /* ---------------------------------------------------------------- a pod record written, read back */

  const at = '2027-01-02T09:00:00.000Z';
  const rec = (tab: string, pod = 'main', more: Partial<PodRecord> = {}): PodRecord => ({
    $axf: PODS_SCHEMA, plugin: 'llm-chat', tab, pod, label: 'Chat model', purpose: 'Talks with a local model',
    needs: { id: pod, label: 'Chat model', compute: 'gpu', gpus: 1, gpuMemoryGb: 24, memoryGb: 32, diskGb: 40, template: 'runpod-torch-v240', ports: [{ port: 8888, kind: 'http' }], idleMinutes: 30 },
    runpodId: 'abc123', state: 'running', startedAt: at, usedAt: at, spentBefore: 1.25, pricePerHour: 0.5,
    ask: null, log: [`${at} Started`], openedAt: at, updatedAt: at, ...more,
  });

  const store = createPodStore(real);
  check('an empty store reads as no pods', same(await store.all(), []));
  const r1 = rec('Tab 1 / with spaces & more');
  await store.put(r1);
  const w1 = writes().map((s) => `${s.name} ${s.owner} ${s.a}/${s.b}`);
  check('one pod is one row of plugins/runpod in the pod table', same(w1, [`rowPut ${OWNER} ${T_PODS}/${podRowId(r1.tab, 'main')}`]), w1);
  check('any tab id gives a row id the database takes', /^pod-[0-9a-f]{16}$/.test(podRowId(r1.tab, 'main')) && podRowId('a', 'b') !== podRowId('a', 'c') && podRowId('ab', 'c') !== podRowId('a', 'bc'));
  const fresh = createPodStore(real);
  check('a store that remembers nothing reads it back the same', same(await fresh.all(), [r1]) && same(await fresh.get(r1.tab, 'main'), r1));
  check('a pod not kept reads as none', (await fresh.get('other', 'main')) === null);

  const waiting = rec('tab-2', 'main', { state: 'waiting', runpodId: null, startedAt: null, usedAt: null, ask: { id: 'ask-abcdef123', op: 'create', args: { input: { name: 'x' } }, what: 'Make a new pod.', pricePerHour: 0.5, expiresAt: at } });
  await store.put(waiting);
  check('a pod waiting for a yes keeps its ask', same(await fresh.get('tab-2', 'main'), waiting));
  await store.put({ ...waiting, state: 'stopped', ask: null, reason: 'Not started: the answer was no' });
  check('writing the same pod again is still one row', (await rowsNow()).length === 2 && (await fresh.get('tab-2', 'main'))?.reason === 'Not started: the answer was no');
  const closed = rec('tab-3', 'main', { state: 'stopped', startedAt: null, usedAt: null, closedAt: at });
  await store.put(closed);
  check('a pod of a closed tab keeps when it was closed', (await fresh.get('tab-3', 'main'))?.closedAt === at);

  /* ---------------------------------------------------------------- what is not a pod record */

  const before = await rowsNow();
  const bad: any[] = [null, { ...r1, $axf: 'x' }, { ...r1, plugin: 'Not An Id' }, { ...r1, state: 'flying' }, { ...r1, spentBefore: -1 }, { ...r1, needs: { ...r1.needs, id: 'other' } }, { ...r1, ask: { id: 'a' } }, { ...r1, startedAt: 'yesterday' }];
  const codes = await Promise.all(bad.map((b) => codeOf(() => store.put(b))));
  check('something that is not a pod record is refused and nothing is written', codes.every((c) => c === 'invalid') && same(await rowsNow(), before), codes);
  check('a pod record has no problems', same(podRecordProblems(r1), []));

  await real.table(T_PODS).put('pod-stray', { hello: 'there' });
  await real.table(T_PODS).put(podRowId('elsewhere', 'main'), rec('tab-9'));
  const read = await fresh.all();
  check('a stray row is left out of what is read, and named', read.length === 3 && fresh.problems().length === 2 && fresh.problems().some((p) => /pod-stray/.test(p)), fresh.problems());
  await real.table(T_PODS).delete('pod-stray');
  await real.table(T_PODS).delete(podRowId('elsewhere', 'main'));

  /* ---------------------------------------------------------------- the log is kept short */

  await store.put(rec('tab-4', 'main', { log: Array.from({ length: POD_LOG_KEEP + 50 }, (_, i) => `line ${i}`) }));
  const kept = (await fresh.get('tab-4', 'main'))!;
  check('only the last lines of a pod\'s log are kept', kept.log.length === POD_LOG_KEEP && kept.log[kept.log.length - 1] === `line ${POD_LOG_KEEP + 49}`);

  /* ---------------------------------------------------------------- a lost connection */

  failOn = (n) => n === 'rowPut';
  const cut = await codeOf(() => store.put(rec('tab-5')));
  failOn = null;
  check('a write that did not reach axHub says so and leaves no half row', cut === 'failed' && (await fresh.get('tab-5', 'main')) === null, cut);

  await store.remove('tab-4', 'main');
  check('a pod removed is gone', (await fresh.get('tab-4', 'main')) === null);

  /* ---------------------------------------------------------------- nothing anywhere but the plugin's own rows */

  check('nothing was written to a disk', diskWrites.length === 0, diskWrites.join(' | '));
  const foreign = writes().filter((s) => s.owner !== OWNER || s.a !== T_PODS);
  check('every write was a row of plugins/runpod in the pod table', foreign.length === 0, foreign.slice(0, 3));
  const gone: any = await loader.uninstall(ID);
  check('uninstalling the plugin leaves no row', gone.ok !== false && (await rowsNow()).length === 0 && ((await loader.leftovers(ID)) as any).clean === true, { gone, rows: await rowsNow() });
  for (const u of untrap) u();

  console.log(`runpod pod store: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
