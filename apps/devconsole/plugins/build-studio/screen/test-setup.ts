/**
 * The shared setup of Build Studio's screen tests: the fake deps (the shell, the plugin loader, the app registry and
 * the store on axHub in memory), the helpers every test file uses, the one order the checks run in, and the runner.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen.test.ts              every check, once, in order
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/<piece>.test.ts      one piece's checks by themselves
 *
 * The screen's checks are one walk through the screen: a plan made in Plans is the one the orchestrator builds and the
 * archive brings back. Each test file holds the parts of that walk (phases) for one piece of the screen, and SEQUENCE
 * below is the order they run in. screen.test.ts runs the whole walk and counts every check. A piece's file run by
 * itself runs the walk up to its own last phase: the phases of the files before it set the screen up (their checks
 * still run and any failure is reported, but they are not counted as that file's), and only its own checks are counted.
 * Every phase a file exports must be in SEQUENCE exactly once, so no check is skipped or run twice.
 *
 * Not a test itself, and the host reads every file of a plugin folder that is not a *.test.* file as the plugin's code
 * (server/files.ts → the contract's code rule): so this file imports nothing from outside the folder. The framework's
 * and the host's parts are handed in by screen.test.ts (HostParts).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
export const ID = 'build-studio';
export const APP = 'devconsole';
export const OWNER = `plugins/${ID}`;
export const WIDE = { width: 1280, height: 800 };
export const PHONE = { width: 390, height: 700 };

/** What screen.test.ts imports for the setup: the framework's and the host's parts, and the folder it runs in. */
export interface HostParts {
  createAmberxShell: (o: any) => any;
  createPluginLoader: (o: any) => any;
  createAppRegistry: (o: any) => any;
  pageActions: (p: any) => any[];
  pageProblems: (p: any) => string[];
  readPluginFolders: (root: string) => any[];
  pluginSource: (folders: any[]) => any;
  /** framework/core/data-store.mjs */
  dataStore: { createDataStore: (o: any) => any; memoryBackend: () => any; ownerStore: (data: any, owner: string) => any };
  fs: any;
  path: any;
  /** the plugin's folder (apps/devconsole/plugins/build-studio) */
  here: string;
}

/** Everything a phase works with; `s` carries what one phase made for the ones after it (the plans, the test run). */
export type Harness = Record<string, any> & { s: Record<string, any>; lastPage: any };
export type Phase = (h: Harness) => Promise<void>;
export type Phases = Record<string, Phase>;

/** The test files, by their path from the plugin's folder. */
export const FILES = Object.freeze([
  'screen.test.ts',
  'screen/plans.test.ts', 'screen/plan-detail.test.ts', 'screen/steps.test.ts', 'screen/plan-menu.test.ts',
  'screen/orchestrator.test.ts', 'screen/testing.test.ts', 'screen/archive.test.ts', 'screen/settings.test.ts', 'screen/dialogs.test.ts',
] as const);
export type TestFile = (typeof FILES)[number];

/** The one walk through the screen: [file, phase], in the order they run. */
export const SEQUENCE: ReadonlyArray<readonly [TestFile, string]> = Object.freeze([
  ['screen.test.ts', 'host'],
  ['screen/settings.test.ts', 'driver-off'],
  ['screen.test.ts', 'nav'],
  ['screen/plans.test.ts', 'plan-add'],
  ['screen/plan-detail.test.ts', 'editor'],
  ['screen/steps.test.ts', 'steps'],
  ['screen/plans.test.ts', 'list'],
  ['screen/plan-menu.test.ts', 'plan-menu'],
  ['screen/dialogs.test.ts', 'columns'],
  ['screen/dialogs.test.ts', 'queue-full'],
  ['screen/orchestrator.test.ts', 'orchestrator'],
  ['screen/dialogs.test.ts', 'models'],
  ['screen/testing.test.ts', 'testing'],
  ['screen/archive.test.ts', 'archive'],
  ['screen/plans.test.ts', 'apps'],
  ['screen/settings.test.ts', 'driver-pipeline'],
  ['screen.test.ts', 'sections'],
  ['screen.test.ts', 'who-asked'],
  ['screen/steps.test.ts', 'designed'],
  ['screen.test.ts', 'old-screen'],
  ['screen.test.ts', 'leftovers'],
] as const);

/** True when the file at `url` is the one tsx was asked to run. */
export function isMain(url: string): boolean {
  const arg = (globalThis as any).process?.argv?.[1];
  if (typeof arg !== 'string') return false;
  const file = decodeURIComponent(new URL(url).pathname);
  const asked = arg.replace(/\\/g, '/');
  return file === asked || file.replace(/\.ts$/, '') === asked.replace(/\.ts$/, '');
}

/** The shell, the loader and the apps on the store on axHub in memory, and the helpers every test file uses. */
export async function createHarness(parts: HostParts): Promise<Harness> {
  const { createAmberxShell, createPluginLoader, createAppRegistry, pageActions, pageProblems, readPluginFolders, pluginSource, fs, path, here } = parts;
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../app.manifest.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(here, 'plugin.json'), 'utf8'));

  /** Checks are counted as the running file's own (`own`) or as the setup of a file run by itself (`setup`). */
  const counts = { own: { passed: 0, failed: 0 }, setup: { passed: 0, failed: 0 } };
  const h = { s: {}, lastPage: undefined, counting: 'own' as 'own' | 'setup', counts } as Harness;
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    const c = counts[h.counting as 'own' | 'setup'];
    if (ok) { c.passed++; return; }
    c.failed++;
    console.error(`FAIL ${h.counting === 'setup' ? '(setting up) ' : ''}${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}` : ''}`);
  };

  const { createDataStore, memoryBackend, ownerStore } = parts.dataStore;
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const asked = new Set<string>();
  const store = (owner: string) => { asked.add(owner); return ownerStore(data, owner); };
  const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);

  const folders = readPluginFolders(path.resolve(here, '..')).filter((f: any) => f.folder !== 'rules');
  const shell = createAmberxShell({ store });
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
  await apps.restore();

  const run = (command: string, args: Record<string, unknown> = {}) => shell.run(`${ID}.${command}`, args) as Promise<any>;
  const say = (text: string) => shell.voice(text) as Promise<any>;
  const page = async (size = WIDE) => { const p = await run('screen', size); h.lastPage = p; return p; };
  const registered = () => new Set(shell.commands().map((c: any) => c.id));
  /** Every block of a page, the ones inside sections, opened rows and the dialog too. */
  const blocksOf = (p: any): any[] => {
    const out: any[] = [];
    const walk = (bs: any[]) => { for (const b of bs ?? []) { out.push(b); if (b.kind === 'section') walk(b.blocks); if (b.kind === 'grid') for (const r of b.rows) walk(r.detail ?? []); } };
    walk(p.blocks);
    if (p.dialog) walk(p.dialog.blocks);
    return out;
  };
  const block = (p: any, kind: string, id?: string) => blocksOf(p).find((b) => b.kind === kind && (id === undefined || b.id === id));
  /** A tap: the press's command with its arguments, and what a form would send with it. */
  const tap = (a: any, typed: Record<string, unknown> = {}) => shell.run(a.command, { ...(a.args ?? {}), ...typed, ...(a.confirm ? { confirm: true } : {}) }) as Promise<any>;
  const inMenu = (menu: any[], ...ids: string[]): any => ids.reduce((list: any, id) => (Array.isArray(list) ? list : list?.items ?? []).find((x: any) => x.id === id), menu);
  const go = (to: string) => run('go', { to });
  /** A page is one a port can draw, and every press on it is a registered command. */
  const sound = (p: any, where: string) => {
    const problems = p.ok ? pageProblems(p) : [p.message];
    check(`${where}: a page@1 document`, p.ok && problems.length === 0, problems);
    if (!p.ok) return;
    const have = registered();
    const missing = pageActions(p).filter((a: any) => !have.has(a.command)).map((a: any) => a.command);
    // (the Rules link and the settings page are the shell's and another plugin's: left out by the port when they are not there)
    check(`${where}: every press is a registered command`, missing.filter((c: string) => c.startsWith(`${ID}.`)).length === 0, missing);
  };

  return Object.assign(h, { check, run, say, page, block, blocksOf, tap, inMenu, go, sound, registered, keysOf, manifest, shell, apps, asked, fs, path, here, WIDE, PHONE });
}

/**
 * Runs the walk and says the totals: every phase (own = null, screen.test.ts), or the phases up to the last of `own`
 * with only `own`'s checks counted. Exits 1 on any failure, its own or the setup's.
 */
export async function runSequence(o: { parts: HostParts; load: (file: TestFile) => Promise<Phases>; own: TestFile | null }): Promise<void> {
  const proc: any = (globalThis as any).process;
  const loaded = new Map<TestFile, Phases>();
  for (const file of FILES) loaded.set(file, await o.load(file));
  // every phase of every file runs exactly once
  const wrong: string[] = [];
  for (const [file, phases] of loaded) for (const name of Object.keys(phases)) {
    const n = SEQUENCE.filter(([f, p]) => f === file && p === name).length;
    if (n !== 1) wrong.push(`${file} ${name}: in the order ${n} times`);
  }
  for (const [file, name] of SEQUENCE) if (typeof loaded.get(file)?.[name] !== 'function') wrong.push(`${file} ${name}: in the order, but the file has no such phase`);
  if (wrong.length) { console.error(`the screen tests' order does not match their files:\n  ${wrong.join('\n  ')}`); proc.exit(1); return; }

  const last = o.own === null ? SEQUENCE.length - 1 : SEQUENCE.map(([f]) => f).lastIndexOf(o.own);
  const h = await createHarness(o.parts);
  for (const [file, name] of SEQUENCE.slice(0, last + 1)) {
    h.counting = o.own === null || file === o.own ? 'own' : 'setup';
    await loaded.get(file)![name]!(h);
  }
  const { own, setup } = h.counts;
  const label = o.own === null ? 'build-studio screen' : `build-studio ${o.own.replace(/\.test\.ts$/, '')}`;
  console.log(`${label}: ${own.passed} passed, ${own.failed} failed`);
  if (setup.passed + setup.failed) console.log(`  (setting up: the ${setup.passed + setup.failed} checks of the files before it ran first, ${setup.failed} failed)`);
  if (own.failed || setup.failed) proc.exit(1);
}
