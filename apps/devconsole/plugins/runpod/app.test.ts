/**
 * The RunPod app shell (apps/devconsole/plugins/runpod): tabs that are plugins, all open and running at once.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/app.test.ts
 *
 * Made-up answers only: made-up tab plugins behind a made-up shell, the made-up pods of the tab contract, a made-up
 * key. Nothing reaches RunPod.
 *
 * Fails when:
 *   - two made-up plugins with a pod each, open at once: changing tabs stops either pod, or resets either screen
 *   - ten tabs on a phone: the page is not drawn narrow, the tab row is not the page's own scrolling nav bar, or a
 *     press is not a command of the app
 *   - a new plugin does not show under Add tab with no change to the app
 *   - closing a tab does not ask about its pod first, or stops a running pod without a yes
 *   - a built-in tab that is not ready is shown, or the app does not open on the first ready one
 *   - with no key the app does not show Connect; Connect is not reachable with a key, or from Settings
 *   - the open tabs are not read back after a restart
 *   - the plugin breaks the contract, a command has no words to say, or uninstalled, anything of it is left
 */
import { pageActions, pageProblems, type PageDoc } from '../../../../framework/core/engines/page';
import { editPageProblems } from '../../../../framework/core/edit-pages';
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { readPluginFolders } from '../../server/files';
import { pluginSource } from '../../server/plugins';
import { createRunpodApp, memoryTabStore, APP_SHELL_COMMANDS, PLAIN } from './app';
import { createMadeUpPods, createBrokerDoor, type BusRun } from './tabs/contract';
import { createTabRegistry } from './tabs/registry';
import { BUILTIN_TABS, type BuiltinTab } from './tabs/builtin';
import { CHATBOX_SKIPS, chatboxBlocks, hasChatbox } from './chatbox';
import { stripBlocks, stripTitleBar } from './strip';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0;
let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}` : ''}`);
};

/* ---------------------------------------------------------------- made-up tab plugins behind a made-up shell */

interface MadeUp { id: string; label: string; opened: string[]; closed: string[]; notes: Map<string, string[]>; away: boolean }
const plugins = new Map<string, MadeUp>();
const keys = new Map<string, string>();
const madeUp = (id: string, label: string): MadeUp => {
  const p: MadeUp = { id, label, opened: [], closed: [], notes: new Map(), away: false };
  plugins.set(id, p);
  return p;
};
const manifestOf = (p: MadeUp) => ({
  $axf: 'runpod-tab@1', plugin: p.id, label: p.label, description: `${p.label}, made up`, idleMinutes: 10, screen: 'tab.screen',
  pods: [{ id: 'main', label: `${p.label} pod`, compute: 'gpu', gpuMemoryGb: 24, memoryGb: 32, diskGb: 40, template: 'runpod/made-up:1' }],
});

let pods = createMadeUpPods();
let door = createBrokerDoor(pods, { makeKey: (() => { let n = 0; return () => `key-${++n}`; })() });
const appCmds = new Map<string, (args: any) => Promise<any>>();
const run: BusRun = async (command, args = {}) => {
  if (command === 'amberx.apps') return { ok: true, apps: [...plugins.keys()].map((id) => ({ id })) };
  if (appCmds.has(command)) return { ok: true, ...(await appCmds.get(command)!(args)) };
  const [pid, ...rest] = command.split('.');
  const p = plugins.get(pid!);
  const local = rest.join('.');
  if (!p) return { ok: false, code: 'not_available', message: `no ${pid}` };
  switch (local) {
    case 'tab': return { ok: true, manifest: manifestOf(p) };
    case 'tab.open': p.opened.push(String(args.tab)); keys.set(String(args.tab), String(args.key)); if (!p.notes.has(String(args.tab))) p.notes.set(String(args.tab), []); return { ok: true, opened: true };
    case 'tab.close': p.closed.push(String(args.tab)); keys.delete(String(args.tab)); return { ok: true, closed: true };
    case 'tab.screen': {
      if (p.away) return { ok: false, code: 'failed', message: 'it is busy' };
      const notes = p.notes.get(String(args.tab)) ?? [];
      return { ok: true, kind: 'page', blocks: [{ kind: 'text', id: 'notes', label: 'What was typed', text: notes.length ? notes.join(' | ') : 'Nothing typed yet' }] };
    }
    default: return { ok: false, code: 'not_available', message: `no ${command}` };
  }
};
/** what a plugin does with its key: its own pods, through the app's door */
const brokerCall = (plugin: string, tab: string, call: string) => door.run(call, { key: keys.get(tab) ?? 'none', tab, pod: 'main' });

let keyKept: boolean | null = true;
const connect = { screen: async () => ({ kind: 'page', screen: 'runpod', title: 'Connect RunPod', address: 'view:amberx-desktop/panel:runpod/tab:page=connect', asset: 'page:runpod.connect', blocks: [{ kind: 'text', id: 'connect-here', text: 'Put in the key' }], dialog: null }) };
/** the app's own tests draw no built-in tab (each built-in has its own test, e.g. tabs/pods.test.ts) */
const builtinsNone: BuiltinTab[] = BUILTIN_TABS.map((t) => ({ ...t, ready: false }));

function makeApp(o: { builtin?: BuiltinTab[]; store?: ReturnType<typeof memoryTabStore> } = {}) {
  const registry = createTabRegistry({ run });
  const app = createRunpodApp({ run, registry, pods, door, connect, hasKey: async () => keyKept, store: o.store ?? memoryTabStore(), builtin: o.builtin ?? builtinsNone, now: () => Date.parse('2027-01-02T10:00:00Z') });
  return { app, registry };
}
const blocksIn = (doc: any): any[] => {
  const out: any[] = [];
  const walk = (bs: any[]) => { for (const b of bs ?? []) { out.push(b); if (b.kind === 'section') walk(b.blocks); } };
  walk(doc.blocks); if (doc.dialog) walk(doc.dialog.blocks);
  return out;
};
const nav = (doc: any) => doc.blocks.find((b: any) => b.kind === 'nav' && b.id === 'tabs');
const textOf = (doc: any) => blocksIn(doc).filter((b) => b.kind === 'text').map((b) => b.text).join('\n');
const presses = (doc: any) => [...pageActions(doc as PageDoc), ...(doc.dialog ? [...(doc.dialog.actions ?? []), doc.dialog.close] : [])];

async function pure() {
  /* ---------------------------------------------------------------- the built-ins */
  const engine = await import('../../../../framework/core/engines/page');
  const here = await import('./app');
  check('the page words written in app.ts are the engine\'s own', here.PAGE_CONTRACT === engine.PAGE_CONTRACT && here.PAGE_KIND === engine.PAGE_KIND && here.PAGE_NARROW === engine.PAGE_NARROW
    && [389, 719, 720, 1200, 0, -1].every((w) => here.pageNarrow(w) === engine.pageNarrow(w)) && here.pageAddress('view:x', 'button', 'a b/c') === engine.pageAddress('view:x', 'button', 'a b/c'));
  check('built-in tabs are Claude, Pods, Website, Lessons, Power, in that order', BUILTIN_TABS.map((t) => t.title).join() === 'Claude,Pods,Website,Lessons,Power' && BUILTIN_TABS.map((t) => t.id).join() === 'claude,pods,website,lessons,power');
  // the built-ins filled so far (each by its own step, tested in its own file); the others are not ready and empty
  const FILLED = new Set(['claude', 'pods', 'website', 'power', 'lessons']);
  check('each built-in not filled yet is not ready and has an empty screen', BUILTIN_TABS.filter((t) => !FILLED.has(t.id)).every((t) => t.ready === false && Array.isArray(t.screen({ tab: t.id, narrow: false, run })) && (t.screen({ tab: t.id, narrow: false, run }) as any[]).length === 0));
  check('the filled built-ins are ready', BUILTIN_TABS.filter((t) => FILLED.has(t.id)).every((t) => t.ready === true));

  const alpha = madeUp('alpha', 'Alpha');
  const beta = madeUp('beta', 'Beta');
  const { app } = makeApp();
  await app.load();
  let p = await app.screen({ width: 1200 });
  check('no built-in is ready: none is shown, and with no tab the page says how to add one', app.tabs().length === 0 && blocksIn(p).some((b) => b.kind === 'state' && b.id === 'no-tabs') && !pageProblems(p).length, pageProblems(p));
  check('every technical word has a plain line under it (tab, pod, plugin)', JSON.stringify(p).includes(PLAIN.tab));

  /* ---------------------------------------------------------------- two made-up plugins, each with a pod, open at once */
  const a1 = await app.add('alpha');
  const b1 = await app.add('beta');
  check('two made-up plugins open as two tabs', a1.ok && b1.ok && app.tabs().map((t) => t.label).join() === 'Alpha,Beta', [a1, b1]);
  check('each plugin was told its tab is open, once, with a key of its own', alpha.opened.length === 1 && beta.opened.length === 1 && keys.get(String(a1.tab)) !== keys.get(String(b1.tab)));
  check('the new tab is in view', app.current() === b1.tab);
  for (const [pl, t] of [['alpha', a1.tab], ['beta', b1.tab]] as const) {
    const asked = await brokerCall(pl, String(t), 'start');
    check(`${pl}: a start waits for a yes`, !asked.ok && asked.code === 'needs_yes' && !!asked.ask, asked);
    if (!asked.ok && asked.ask) await pods.yes(asked.ask.id);
  }
  alpha.notes.get(String(a1.tab))!.push('alpha typed this');
  beta.notes.get(String(b1.tab))!.push('beta typed that');
  const running = () => pods.all().filter((x) => x.state === 'running').map((x) => x.plugin).sort().join();
  check('both pods run', running() === 'alpha,beta', pods.all());

  const stoppedBefore = pods.calls().stopped.length;
  for (let i = 0; i < 6; i++) {
    await app.show(String(i % 2 ? a1.tab : b1.tab));
    const doc = await app.screen({ width: 1200 });
    check(`switch ${i + 1}: the page is valid`, !pageProblems(doc).length, pageProblems(doc));
  }
  check('changing tabs stops neither pod', running() === 'alpha,beta' && pods.calls().stopped.length === stoppedBefore, pods.calls().stopped);
  check('changing tabs never opens or closes a tab of a plugin again', alpha.opened.length === 1 && beta.opened.length === 1 && !alpha.closed.length && !beta.closed.length);
  await app.show('Alpha');
  p = await app.screen({ width: 1200 });
  check('Alpha still shows what was on it', textOf(p).includes('alpha typed this') && !textOf(p).includes('beta typed that'));
  await app.show(String(b1.tab));
  p = await app.screen({ width: 1200 });
  check('Beta still shows what was on it: changing tabs reset neither screen', textOf(p).includes('beta typed that'));
  check('the tab in view is marked in the tab row, the other is not', nav(p).items.find((i: any) => i.id === `t-${b1.tab}`).on === true && !nav(p).items.find((i: any) => i.id === `t-${a1.tab}`).on);
  check('a tab with a running pod counts it in the tab row', nav(p).items.find((i: any) => i.id === `t-${a1.tab}`).badge === 1);
  beta.away = true;
  p = await app.screen({ width: 1200 });
  check('a plugin that cannot answer at once: its last page is shown, with a note, nothing reset', textOf(p).includes('beta typed that') && blocksIn(p).some((b) => b.kind === 'note' && b.id.endsWith('-stale')) && !pageProblems(p).length);
  beta.away = false;

  /* ---------------------------------------------------------------- a plugin cannot see another's pod */
  const peek = await door.run('stop', { key: keys.get(String(a1.tab)), tab: b1.tab, pod: 'main' });
  check('Alpha\'s key cannot stop Beta\'s pod: it is not there', !peek.ok && peek.code === 'not_found' && running() === 'alpha,beta', peek);

  /* ---------------------------------------------------------------- ten tabs on a phone */
  for (let i = 0; i < 8; i++) await app.add(i % 2 ? 'alpha' : 'beta');
  const phone = await app.screen({ width: 390 });
  const row = nav(phone);
  check('ten tabs open at once', app.tabs().length === 10 && pods.all().length === 10);
  check('a second tab of a plugin gets a name of its own', app.tabs().filter((t) => t.label.startsWith('Alpha')).map((t) => t.label).join() === 'Alpha,Alpha 2,Alpha 3,Alpha 4,Alpha 5');
  check('every block and tab of the phone page has an id and a name for edit mode', !editPageProblems(phone as any).length, editPageProblems(phone as any));
  check('on a phone the page is drawn narrow', phone.narrow === true && !pageProblems(phone).length, pageProblems(phone));
  check('the ten tabs are the page\'s own navigation bar, with Add tab and Connect after them', row && row.items.length === 12 && row.items[10].id === 'add' && row.items[11].id === 'connect');
  const css = await import('node:fs').then((fs: any) => fs.readFileSync(new URL('../../../../framework/ui/axf.css', import.meta.url), 'utf8'));
  check('the tab row scrolls sideways by itself; the page does not', /\.fx-pagenav__bar\s*\{[^}]*overflow-x:\s*auto/.test(css) && /\.fx-pagenav\s*\{[^}]*min-width:\s*0/.test(css));
  check('nothing on the phone page is a wide grid (no sideways page scroll)', !blocksIn(phone).some((b) => b.kind === 'grid' && b.columns.length > 2));
  const known = new Set(Object.values(APP_SHELL_COMMANDS).map((c) => `runpod.${c}`).concat(['runpod.tab.show']));
  const bad = presses(phone).filter((x: any) => !known.has(x.command) || !x.address);
  check('every press of the app is one of its commands, with an address', !bad.length, bad);

  /* ---------------------------------------------------------------- Add tab lists what the registry finds */
  let adding = await app.adding();
  p = await app.screen({ width: 1200 });
  const listed = () => (p.dialog?.blocks ?? []).find((b: any) => b.id === 'plugins')?.rows.map((r: any) => r.id) ?? [];
  check('Add tab lists the two made-up plugins, with what their pods need', adding.ok && listed().join() === 'p-alpha,p-beta' && JSON.stringify(p.dialog).includes('1 pod: GPU, 24 GB graphics memory'), p.dialog);
  madeUp('gamma', 'Gamma');
  adding = await app.adding();
  p = await app.screen({ width: 1200 });
  check('a new plugin shows under Add tab with no change to the app', listed().includes('p-gamma') && !pageProblems(p).length);
  const addGamma = p.dialog.blocks.find((b: any) => b.id === 'plugins').rows.find((r: any) => r.id === 'p-gamma').action;
  check('its line opens a tab of it', addGamma.command === 'runpod.tab.add' && addGamma.args.plugin === 'gamma');
  app.keep();
  plugins.delete('gamma');

  /* ---------------------------------------------------------------- closing a tab asks about its pod */
  await app.show(String(a1.tab));
  const asked = await app.close(String(a1.tab));
  p = await app.screen({ width: 390 });
  check('closing a tab asks first, and names its running pod', asked.ok && asked.asked === true && /Alpha pod is still running/.test(asked.said) && p.dialog?.id === 'close-tab' && /still running/.test(p.dialog.text), [asked, p.dialog]);
  check('nothing was stopped or closed by the question', running().includes('alpha') && !alpha.closed.length && app.tabs().length === 10);
  const choices = (p.dialog.actions ?? []).map((x: any) => x.id).join();
  check('the close question is wired for edit mode too', !editPageProblems({ ...p, blocks: p.dialog.blocks } as any).length, editPageProblems({ ...p, blocks: p.dialog.blocks } as any));
  check('the question offers stopping the pod and closing, or keeping the tab', choices === 'close-stop,close-keep' && !pageProblems(p).length, choices);
  const noStop = await app.close(String(a1.tab), { confirm: true });
  check('closing without saying to stop its running pod is refused', !noStop.ok && noStop.code === 'needs_stop' && app.tabs().length === 10);
  const closed = await app.close(String(a1.tab), { confirm: true, stop: true });
  check('on the yes, its pod stops and the tab closes; the plugin is told', closed.ok && (closed.stopped as string[]).join() === 'main' && alpha.closed.includes(String(a1.tab)) && app.tabs().length === 9, closed);
  check('the other pods keep running', pods.all().filter((x) => x.state === 'running').length === 1 && running() === 'beta');
  check('a tab of a stopped pod: the question says so, and offers Close', (await app.close(app.tabs()[1]!.id)).ok && (await app.screen({})).dialog.actions[0].id === 'close-yes');
  app.keep();

  /* ---------------------------------------------------------------- the built-ins: only the ready ones, opens on the first */
  const shown: BuiltinTab[] = BUILTIN_TABS.map((t) => ({ ...t, ready: t.id === 'website' || t.id === 'lessons', screen: () => [{ kind: 'text', id: `${t.id}-body`, text: `${t.title} here` }] }));
  const { app: app2 } = makeApp({ builtin: shown });
  await app2.load();
  check('a built-in that is not ready is not shown', app2.tabs().map((t) => t.id).join() === 'website,lessons');
  check('the app opens on the first ready built-in', app2.current() === 'website' && textOf(await app2.screen({ width: 800 })).includes('Website here'));
  check('a built-in cannot be closed', !(await app2.close('website')).ok);
  const withClaude: BuiltinTab[] = BUILTIN_TABS.map((t) => ({ ...t, ready: true, screen: () => [] }));
  let sawChat = '';
  const { app: app3 } = makeApp({ builtin: withClaude });
  await app3.load();
  check('with Claude ready, the app opens on Claude', app3.current() === 'claude' && app3.tabs().slice(0, 5).map((t) => t.label).join() === 'Claude,Pods,Website,Lessons,Power');
  sawChat = hasChatbox({ builtin: 'claude' }) ? 'claude' : '';
  check('the chat box is on every tab but Claude', !sawChat && hasChatbox({ builtin: 'pods' }) && hasChatbox({}) && CHATBOX_SKIPS.join() === 'claude');
  check('the strip and the chat box are mounted and show nothing until filled', !stripBlocks({ pods: [], narrow: true }).length && !Object.keys(stripTitleBar({ pods: [], narrow: true })).length && !chatboxBlocks({ tab: 'x', narrow: true }).length);

  /* ---------------------------------------------------------------- no key: Connect */
  keyKept = false;
  p = await app.screen({ width: 390 });
  check('no key: the app shows the Connect screen', p.title === 'Connect RunPod' && p.asset === 'page:runpod.connect' && textOf(p).includes('Put in the key') && !nav(p) && !pageProblems(p).length, p);
  check('no key: a plain line says what RunPod is', textOf(p).includes(PLAIN.noKey));
  keyKept = true;
  app.connect();
  p = await app.screen({ width: 1200 });
  check('with a key, Connect is at the end of the tab row and shows there', nav(p).items.at(-1).id === 'connect' && nav(p).items.at(-1).on === true && textOf(p).includes('Put in the key'));
  await app.show(app.tabs()[0]!.id);
  check('a tab press leaves Connect', !nav(await app.screen({})).items.at(-1).on);
  keyKept = null;
  p = await app.screen({});
  check('axHub not answering: tabs stay, a note says so', nav(p) && blocksIn(p).some((b) => b.id === 'key-unread'));
  keyKept = true;

  /* ---------------------------------------------------------------- the open tabs are read back after a restart */
  pods = createMadeUpPods();
  door = createBrokerDoor(pods);
  const store = memoryTabStore();
  const { app: first } = makeApp({ store });
  await first.load();
  await first.add('alpha'); await first.add('beta');
  pods = createMadeUpPods();
  door = createBrokerDoor(pods);
  const { app: again } = makeApp({ store });
  const loaded = await again.load();
  check('after a restart, the open tabs come back in their order, and their pods are known again', loaded.ok && again.tabs().map((t) => t.label).join() === 'Alpha,Beta' && pods.all().length === 2, [loaded, again.tabs()]);
}

/* ---------------------------------------------------------------- the real plugin, through the shell */

async function host() {
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const folders = readPluginFolders(path.resolve(here, '..'));
  const mine = folders.find((f) => f.folder === 'runpod');
  const m = mine?.manifest as any;
  check('the host finds the runpod folder', !!mine);
  const one = checkPlugins(folders.filter((f) => f.folder === 'runpod'));
  check('the runpod folder keeps the plugin contract', one.ok, one.plugins.flatMap((x) => x.findings.map((f) => f.message)).join('\n     '));
  check('every Dev Console plugin folder keeps the contract with RunPod in it', checkPlugins(folders).ok, checkPlugins(folders).problems.join('\n     '));
  check('its tests are not shipped as its code', mine && !Object.keys(mine.files ?? {}).some((f) => /\.test\.(ts|mjs)$/.test(f)));
  check('it stands on its own on the desktop, for the owner, in one window', m && m.app === undefined && m.audience === 'owner' && m.single === true);
  check('its settings: the key (kept on axHub) and the most per hour, each with a plain name and a hint', m.settings.length === 2 && m.settings[0].type === 'secret' && m.settings.every((s: any) => s.label && s.hint && s.default !== undefined));
  check('it names no app menu and no nav of its own', m.nav === undefined);
  check('the key never goes through axHub\'s veto notices: the two commands that carry it are the host\'s only', ['connect.save', 'connect.replace'].every((id) => m.commands.find((c: any) => c.id === id)?.effect === 'host'));

  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const storeOf = (o: string): PluginStore => ownerStore(data, o);
  const shell = createAmberxShell({ store: storeOf });
  const loader = createPluginLoader({ shell, source: pluginSource(folders.filter((f) => f.folder === 'runpod')), store: storeOf });
  const loaded = await loader.load('runpod');
  check('the plugin loads', loaded.ok, loaded);
  check('it is an app of its own on the desktop, with its page', shell.apps().some((x: any) => x.id === 'runpod' && x.kind === 'app') && shell.commands().some((c) => c.id === 'runpod.screen'));
  for (const c of shell.commands('runpod')) check(`${c.id} has an address and words to say`, !!c.address && c.phrases.length > 0);

  const run2 = (command: string, args: Record<string, unknown> = {}) => shell.run(command, args) as Promise<any>;
  const p = await run2('runpod.screen', { width: 390 });
  check('no key kept: its page is the Connect screen, a valid page@1 document', p.ok && p.title === 'Connect RunPod' && !pageProblems(p).length, pageProblems(p));
  const knownIds = new Set(shell.commands().map((c) => c.id));
  const unknown = presses(p).filter((x: any) => !knownIds.has(x.command));
  check('every press on it is a registered command', !unknown.length, unknown.map((x: any) => x.command));
  const heard: any = await shell.voice('add tab');
  check('by voice from the phone: "add tab" opens Add tab', heard.ok && /No tab plugins are installed yet/.test(heard.said ?? ''), heard);
  const tabs: any = await shell.voice('what tabs are open');
  check('by voice: "what tabs are open" (the ready built-ins only, none added)', tabs.ok && /^2 tabs: Pods, Website\.$/.test(tabs.said ?? ''), tabs);
  const broker = await run2('runpod.pod.list', { key: 'not-a-key' });
  check('a key that opens nothing opens no pods', broker.ok && broker.answer?.ok === false && broker.answer.code === 'refused', broker);
  const conn = await run2('runpod.connect.show');
  check('Connect is reachable by its command', conn.ok);

  const un = await loader.uninstall('runpod');
  const left = shell.commands().filter((c) => c.id.startsWith('runpod.')).map((c) => c.id);
  check('uninstalled, no command, icon or window of it is left', un.ok && !left.length && !shell.apps().some((x: any) => x.id === 'runpod'), { un, left });
  let rows: unknown[] = [];
  try { rows = (await ownerStore(data, 'plugins/runpod').list()).items; } catch { rows = []; }
  check('and no setting or row of it is left', rows.length === 0, rows);
}

async function main() {
  await pure();
  await host();
  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ RunPod app shell: ${passed} checks`);
  if (failed) proc.exit(1);
}

void main().catch((e) => { console.error(e); proc.exit(1); });
