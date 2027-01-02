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
 *   - no key: the app does not open on its tabs, a tab does not draw (or draws an error), or it does not say RunPod
 *     is not connected and what the tab shows once it is; Connect shows anywhere but RunPod's settings, or is in the
 *     tab row; after connecting, settings does not show the connected state or the open tab is lost; removing the key
 *     leaves the tabs; axHub not answering is not said; a press that needs the key opens something by itself or does
 *     not offer the button to RunPod's settings; "connect runpod" by voice does not open them (phone and wide)
 *   - the open tabs are not read back after a restart
 *   - the plugin breaks the contract, a command has no words to say, or uninstalled, anything of it is left
 *   - through the real shell: a Pods, Lessons or Website voice command, a Lessons, Pods, New pod or Power command is
 *     not registered, or plugin.json declares one differently from what commands/index.ts exports; a press on the
 *     Lessons or Power tab runs nothing; the Lessons place or a tab is lost after a reload; the Power tab does not
 *     show the VPS, the running and queued steps (Build Studio, made up here) and the Claude accounts
 *   - plugin.json does not declare the Claude tab's commands, the chat table, the read-aloud and warning settings
 *     exactly as their files export them, or its title bar has no Pods badge (the live wiring of those is live.test.ts)
 */
import { pageActions, pageProblems, type PageDoc } from '../../../../framework/core/engines/page';
import { editPageProblems } from '../../../../framework/core/edit-pages';
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { readPluginFolders } from '../../server/files';
import { pluginSource } from '../../server/plugins';
import { createRunpodApp, memoryTabStore, APP_SHELL_COMMANDS, PLAIN, NOT_CONNECTED_WORDS, OPEN_SETTINGS_COMMAND, OPEN_SETTINGS_LABEL, FULL_SETTINGS_COMMAND } from './app';
import { PAGE_COMMANDS } from '../../../../framework/core/settings-page';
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
/** the made-up Connect screen: the key field while there is none, the connected state once there is */
const connect = { screen: async () => ({ kind: 'page', screen: 'runpod', title: 'RunPod settings', address: 'view:amberx-desktop/panel:runpod/tab:page=connect', asset: 'page:runpod.connect',
  blocks: [keyKept === true ? { kind: 'text', id: 'connected-here', text: 'RunPod is connected' } : { kind: 'text', id: 'connect-here', text: 'Put in the key' }], dialog: null }) };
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
  check('the ten tabs are the page\'s own navigation bar, with Add tab after them and no Connect in it', row && row.items.length === 11 && row.items[10].id === 'add' && !row.items.some((i: any) => i.id === 'connect'));
  const css = await import('node:fs').then((fs: any) => fs.readFileSync(new URL('../../../../framework/ui/axf.css', import.meta.url), 'utf8'));
  check('the tab row scrolls sideways by itself; the page does not', /\.fx-pagenav__bar\s*\{[^}]*overflow-x:\s*auto/.test(css) && /\.fx-pagenav\s*\{[^}]*min-width:\s*0/.test(css));
  check('nothing on the phone page is a wide grid (no sideways page scroll)', !blocksIn(phone).some((b) => b.kind === 'grid' && b.columns.length > 2));
  const known = new Set(Object.values(APP_SHELL_COMMANDS).map((c) => `runpod.${c}`).concat(['runpod.tab.show', FULL_SETTINGS_COMMAND]));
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

  /* ---------------------------------------------------------------- no key: the tabs, Connect only in settings */
  check('the way to RunPod\'s settings is one command, named for other plugins', OPEN_SETTINGS_COMMAND === 'runpod.connect.show' && FULL_SETTINGS_COMMAND === `amberx.${PAGE_COMMANDS.show}`);
  // every built-in ready, one of them failing the way a tab does without a key
  const allIn: BuiltinTab[] = BUILTIN_TABS.map((t) => ({ ...t, ready: true, screen: t.id === 'power'
    ? () => [{ kind: 'state', id: 'power-error', state: 'error', title: 'RunPod did not answer', text: 'no key' }]
    : () => [{ kind: 'text', id: `${t.id}-body`, text: `${t.title} here` }] }));
  const { app: bare } = makeApp({ builtin: allIn });
  await bare.load();
  await bare.add('alpha');
  keyKept = false;
  for (const width of [390, 1400]) {
    const w = width < 720 ? 'phone' : 'wide';
    await bare.show('claude');
    p = await bare.screen({ width });
    check(`no key (${w}): the app opens on its tabs, not on Connect`, p.title === 'RunPod' && !!nav(p) && bare.view() === 'tabs' && !textOf(p).includes('Put in the key') && !pageProblems(p).length, pageProblems(p));
    check(`no key (${w}): Connect is not in the tab row`, !nav(p).items.some((i: any) => i.id === 'connect' || /connect/i.test(i.label)));
    for (const t of bare.tabs()) {
      await bare.show(t.id);
      const d = await bare.screen({ width });
      const note = blocksIn(d).find((b) => b.id === 'not-connected');
      const words = t.builtin ? NOT_CONNECTED_WORDS[t.id] : 'start its pod';
      check(`no key (${w}): the ${t.label} tab draws, says RunPod is not connected and what it shows once it is`, !pageProblems(d).length && note && /not connected|Once RunPod is connected/.test(note.title) && note.text.includes(words!) && note.actions?.[0]?.command === OPEN_SETTINGS_COMMAND && note.actions[0].label === OPEN_SETTINGS_LABEL, { note, problems: pageProblems(d) });
      check(`no key (${w}): the ${t.label} tab shows no error and no Connect`, !blocksIn(d).some((b) => b.kind === 'state' && b.state === 'error') && !textOf(d).includes('Put in the key') && blocksIn(d).length > 2);
    }
    const pw = await bare.show('power').then(() => bare.screen({ width }));
    check(`no key (${w}): a tab that fails without the key shows an empty state saying so, with the button`, blocksIn(pw).some((b) => b.kind === 'state' && b.state === 'empty' && /not connected/.test(b.title) && b.actions?.[0]?.command === OPEN_SETTINGS_COMMAND));
  }
  await bare.show('pods');
  const asked2 = bare.needsKey();
  p = await bare.screen({ width: 390 });
  check('a press that needs the key says so, offers the same button and opens nothing by itself', !asked2.ok && asked2.code === 'no_key' && (asked2.offer as any).command === OPEN_SETTINGS_COMMAND && bare.view() === 'tabs' && bare.current() === 'pods'
    && blocksIn(p).some((b) => b.id === 'needs-key' && b.actions?.[0]?.command === OPEN_SETTINGS_COMMAND && b.actions[0].label === OPEN_SETTINGS_LABEL) && !textOf(p).includes('Put in the key'));
  await bare.show('pods');
  check('showing a tab again clears that line', !blocksIn(await bare.screen({})).some((b) => b.id === 'needs-key'));

  bare.settings();
  p = await bare.screen({ width: 390 });
  check('RunPod settings while not connected: the Connect screen, under the tabs, with Back to the tab', bare.view() === 'settings' && !!nav(p) && textOf(p).includes('Put in the key') && textOf(p).includes(PLAIN.noKey) && !pageProblems(p).length
    && blocksIn(p).find((b) => b.id === 'settings-acts')?.items.some((x: any) => x.command === 'runpod.tab.show' && x.args.tab === 'pods' && x.label === 'Back to Pods'), pageProblems(p));
  check('RunPod settings link to the full settings page', blocksIn(p).find((b) => b.id === 'settings-acts')?.items.some((x: any) => x.command === FULL_SETTINGS_COMMAND && x.args.owner === 'runpod'));
  check('no tab is marked in the tab row while settings are open', !nav(p).items.some((i: any) => i.on));
  keyKept = true;
  p = await bare.screen({ width: 1400 });
  check('after connecting, settings shows the connected state, not the Connect screen', textOf(p).includes('RunPod is connected') && !textOf(p).includes('Put in the key'));
  check('after connecting, the open tab is still there', bare.current() === 'pods' && bare.tabs().length === 6 && bare.tabs().some((t) => t.plugin === 'alpha'));
  await bare.show('pods');
  p = await bare.screen({ width: 1400 });
  check('connected: the tabs draw with no not-connected line', !blocksIn(p).some((b) => b.id === 'not-connected') && textOf(p).includes('Pods here'));
  keyKept = false;
  p = await bare.screen({ width: 390 });
  check('removing the key keeps the app on its tabs', bare.view() === 'tabs' && bare.current() === 'pods' && !!nav(p) && textOf(p).includes('Pods here') && !textOf(p).includes('Put in the key'));
  keyKept = null;
  p = await bare.screen({});
  check('axHub not answering: the tabs stay, a note says so, and no Connect', nav(p) && blocksIn(p).some((b) => b.id === 'key-unread') && !textOf(p).includes('Put in the key') && !blocksIn(p).some((b) => b.id === 'not-connected'));
  bare.settings();
  p = await bare.screen({});
  check('axHub not answering: RunPod settings still draw (Connect says it could not read axHub)', !!nav(p) && !pageProblems(p).length);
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
  check('its settings: the key (kept on axHub), the most per hour, reading Claude\'s answers aloud and the two warnings, each with a plain name and a hint', m.settings.map((s: any) => s.key).join() === 'apiKey,maxPerHour,chatReadAloud,podHoursMax,lowCredits' && m.settings[0].type === 'secret' && m.settings.every((s: any) => s.label && s.hint && s.default !== undefined));
  {
    const { CLAUDE_TAB_MANIFEST, CLAUDE_TAB_SETTINGS } = await import('./tabs/claude');
    const { WATCH_SETTINGS } = await import('./watch');
    const { CHAT_TABLES } = await import('./chat/store');
    const { STRIP_BADGE } = await import('./strip');
    const byId = new Map(m.commands.map((c: any) => [c.id, c]));
    const bySetting = new Map(m.settings.map((s: any) => [s.key, s]));
    check('plugin.json declares every Claude tab command exactly as tabs/claude.ts exports it', CLAUDE_TAB_MANIFEST.every((c) => JSON.stringify(byId.get(c.id)) === JSON.stringify(c)), CLAUDE_TAB_MANIFEST.filter((c) => JSON.stringify(byId.get(c.id)) !== JSON.stringify(c)).map((c) => c.id));
    check('plugin.json declares the read-aloud and warning settings exactly as they are exported', [...CLAUDE_TAB_SETTINGS, ...WATCH_SETTINGS].every((x) => JSON.stringify(bySetting.get(x.key)) === JSON.stringify(x)));
    check('plugin.json names the chat table', CHAT_TABLES.every((t) => m.tables.some((x: any) => x.id === t.id && x.label === t.label)));
    const badge = (m.titleBar?.middle ?? []).find((x: any) => x && x.kind === STRIP_BADGE.kind && x.id === STRIP_BADGE.id);
    check('the title bar carries the strip\'s badge, and a tap on it shows the Pods tab', !!badge && badge.command === 'runpod.tab.show' && badge.args?.tab === 'pods' && badge.label === STRIP_BADGE.label, m.titleBar);
  }
  check('it names no app menu and no nav of its own', m.nav === undefined);
  check('the key never goes through axHub\'s veto notices: the two commands that carry it are the host\'s only', ['connect.save', 'connect.replace'].every((id) => m.commands.find((c: any) => c.id === id)?.effect === 'host'));

  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const storeOf = (o: string): PluginStore => ownerStore(data, o);
  const shell = createAmberxShell({ store: storeOf });
  const loader = createPluginLoader({ shell, source: pluginSource(folders.filter((f) => f.folder === 'runpod'), { claude: noClaude }), store: storeOf });
  const loaded = await loader.load('runpod');
  check('the plugin loads', loaded.ok, loaded);
  check('it is an app of its own on the desktop, with its page', shell.apps().some((x: any) => x.id === 'runpod' && x.kind === 'app') && shell.commands().some((c) => c.id === 'runpod.screen'));
  for (const c of shell.commands('runpod')) check(`${c.id} has an address and words to say`, !!c.address && c.phrases.length > 0);

  const run2 = (command: string, args: Record<string, unknown> = {}) => shell.run(command, args) as Promise<any>;
  const p = await run2('runpod.screen', { width: 390 });
  check('no key kept: its page is its tabs, a valid page@1 document', p.ok && p.title === 'RunPod' && !!nav(p) && !blocksIn(p).some((b) => b.kind === 'form' && b.id === 'connect') && !pageProblems(p).length, pageProblems(p));
  // the framework's settings page (amberx.settings.show) is the desk's; the plain shell here has none
  const knownIds = new Set(shell.commands().map((c) => c.id).concat([`amberx.${PAGE_COMMANDS.show}`]));
  const unknown = presses(p).filter((x: any) => !knownIds.has(x.command));
  check('every press on it is a registered command', !unknown.length, unknown.map((x: any) => x.command));
  for (const width of [390, 1400]) {
    const w = width < 720 ? 'phone' : 'wide';
    for (const t of BUILTIN_TABS.filter((x) => x.ready)) {
      await run2('runpod.tab.show', { tab: t.id });
      const d = await run2('runpod.screen', { width });
      check(`through the shell, no key (${w}): the ${t.title} tab draws with the not-connected line and no Connect`, d.ok && !pageProblems(d).length && blocksIn(d).some((b) => b.id === 'not-connected' && b.actions?.[0]?.command === OPEN_SETTINGS_COMMAND)
        && !blocksIn(d).some((b) => b.kind === 'form' && b.id === 'connect') && !blocksIn(d).some((b) => b.kind === 'state' && b.state === 'error') && !nav(d).items.some((i: any) => i.id === 'connect'), pageProblems(d));
    }
  }
  await run2('runpod.tab.show', { tab: 'pods' });
  const needs = await run2('runpod.pods.new.pick', { words: 'a small pod to try things' });
  const afterNeeds = await run2('runpod.screen', { width: 390 });
  check('through the shell: a press that needs the key says so, offers the button and opens nothing by itself', !needs.ok && /not connected yet/.test(needs.message) && needs.message.includes(OPEN_SETTINGS_LABEL)
    && blocksIn(afterNeeds).some((b) => b.id === 'needs-key' && b.actions?.[0]?.command === OPEN_SETTINGS_COMMAND) && !blocksIn(afterNeeds).some((b) => b.id === 'settings-acts'), needs);
  const byVoiceConnect: any = await shell.voice('connect runpod');
  const inSettings = await run2('runpod.screen', { width: 390 });
  check('by voice: "connect runpod" opens RunPod\'s settings, with the Connect screen while not connected', byVoiceConnect.ok && byVoiceConnect.command === OPEN_SETTINGS_COMMAND
    && blocksIn(inSettings).some((b) => b.kind === 'form' && b.id === 'connect') && !!nav(inSettings) && !pageProblems(inSettings).length, byVoiceConnect);
  await run2('runpod.settings.set', { key: 'apiKey', value: 'rpa_madeupkeyforthetestonly0000000000' });
  const connectedNow = await run2('runpod.screen', { width: 1400 });
  const acts = blocksIn(connectedNow).flatMap((b) => (b.kind === 'actions' ? b.items : [])).map((x: any) => x.id);
  check('through the shell, after connecting: settings shows the connected state with Test, Replace, Remove and the most per hour', blocksIn(connectedNow).some((b) => b.kind === 'head' && b.title === 'RunPod is connected')
    && ['test', 'replace', 'remove'].every((x) => acts.includes(x)) && blocksIn(connectedNow).some((b) => b.id === 'limit-form') && !blocksIn(connectedNow).some((b) => b.kind === 'form' && b.id === 'connect'), acts);
  check('through the shell, after connecting: the open tab is still there', nav(connectedNow).items.some((i: any) => i.id === 't-pods'));
  await run2('runpod.tab.show', { tab: 'pods' });
  await run2('runpod.settings.reset', { key: 'apiKey' });
  const removed = await run2('runpod.screen', { width: 390 });
  check('through the shell: removing the key keeps the app on its tabs', !!nav(removed) && nav(removed).items.find((i: any) => i.id === 't-pods')?.on === true && !blocksIn(removed).some((b) => b.kind === 'form' && b.id === 'connect'));
  const heard: any = await shell.voice('add tab');
  check('by voice from the phone: "add tab" opens Add tab', heard.ok && /No tab plugins are installed yet/.test(heard.said ?? ''), heard);
  const tabs: any = await shell.voice('what tabs are open');
  const ready = BUILTIN_TABS.filter((t) => t.ready).map((t) => t.title);
  check('by voice: "what tabs are open" (the ready built-ins only, none added)', tabs.ok && tabs.said === `${ready.length} tabs: ${ready.join(', ')}.`, tabs);
  const broker = await run2('runpod.pod.list', { key: 'not-a-key' });
  check('a key that opens nothing opens no pods', broker.ok && broker.answer?.ok === false && broker.answer.code === 'refused', broker);
  const conn = await run2('runpod.connect.show');
  check('RunPod\'s settings are reachable by their command', conn.ok);
  await run2('runpod.tab.show', { tab: 'claude' });

  /* ---------------------------------------------------------------- every command the plugin's parts export is registered */
  const { RUNPOD_COMMAND_MANIFEST, COMMAND_GROUPS } = await import('./commands/index');
  const { LESSON_MANIFEST } = await import('./commands/lessons');
  const { PODS_TAB_MANIFEST } = await import('./tabs/pods');
  const { POWER_TAB_MANIFEST } = await import('./tabs/power');
  const { NEWPOD_MANIFEST } = await import('./newpod/screen');
  const { LESSON_TABLES } = await import('./lessons/store');
  const registered = new Set(shell.commands('runpod').map((c) => c.id));
  for (const g of COMMAND_GROUPS) {
    const missing = g.manifest.map((c: any) => c.id).filter((id: string) => !registered.has(`runpod.${id}`));
    check(`every "${g.group}" voice command is registered`, !missing.length, missing);
  }
  const lessonsMissing = LESSON_MANIFEST.filter((c) => !registered.has(`runpod.${c.id}`)).map((c) => c.id);
  check('every Lessons command is registered', !lessonsMissing.length, lessonsMissing);
  for (const [name, list] of [['Pods', PODS_TAB_MANIFEST], ['New pod', NEWPOD_MANIFEST], ['Power', POWER_TAB_MANIFEST]] as const) {
    const miss = (list as readonly any[]).filter((c) => !registered.has(`runpod.${c.id}`)).map((c) => c.id);
    check(`every ${name} tab command is registered`, !miss.length, miss);
  }
  const declared = new Map(m.commands.map((c: any) => [c.id, c]));
  const unlike = RUNPOD_COMMAND_MANIFEST.filter((c: any) => JSON.stringify(declared.get(c.id)) !== JSON.stringify(c)).map((c: any) => c.id);
  check('plugin.json declares each voice command exactly as commands/index.ts exports it', !unlike.length, unlike);
  check('plugin.json names the lessons table', LESSON_TABLES.every((t) => m.tables.some((x: any) => x.id === t.id)));
  const byVoice: any = await shell.voice('next lesson');
  check('by voice from the phone: "next lesson" moves the lessons on', byVoice.ok && /^Step 2 of/.test(byVoice.said ?? ''), byVoice);
  const running: any = await shell.voice('what is running on runpod');
  check('by voice: "what is running on runpod" answers through the app\'s parts (no "still starting")', running.ok && !/still starting/i.test(running.said ?? ''), running);
  const web: any = await shell.voice('where am i on the website');
  check('by voice: a Website command is registered and answers in plain words', !!(web.said || web.message) && web.code !== 'not_found', web);

  /* ---------------------------------------------------------------- every press on the Lessons tab runs something */
  const drawn = async (command: string) => { const r = await run2(command, { width: 390 }); return { blocks: r.blocks ?? [], dialog: r.dialog ?? null, ok: r.ok }; };
  const lessonsPage = await drawn('runpod.lessons.view');
  check('the Lessons tab draws through the shell', lessonsPage.ok && lessonsPage.blocks.some((b: any) => b.id === 'lesson-step'), lessonsPage);
  const lp = presses(lessonsPage);
  check('the Lessons tab has presses, each a registered command', lp.length > 3 && lp.every((x: any) => registered.has(x.command)), lp.filter((x: any) => !registered.has(x.command)).map((x: any) => x.command));
  const dead: string[] = [];
  for (const x of lp) {
    if (x.disabled) continue;
    const r = await run2(x.command, { ...(x.args ?? {}), ...(x.command === 'runpod.lessons.edit' ? { title: 'Make a RunPod account' } : {}) });
    // a press runs something: it answers, or says in plain words why not; never "nothing to run"
    if (!(r.ok || (r.message && r.code !== 'not_available'))) dead.push(`${x.command} ${JSON.stringify(r).slice(0, 160)}`);
  }
  check('every press on the Lessons tab runs something', !dead.length, dead);

  /* ---------------------------------------------------------------- the Power tab reads the VPS, the steps, the accounts */
  shell.install({ id: 'build-studio', label: 'Build Studio (made up)', commands: [
    { id: 'pipeline.slots', label: 'slots', run: () => ({ slots: { total: 4, used: 2, slots: [
      { slot: 1, id: 'b-1', title: 'Build one', step: 's-1', stepTitle: 'One' }, { slot: 2, id: 'b-1', title: 'Build one', step: 's-2', stepTitle: 'Two' },
      { slot: 3, empty: true }, { slot: 4, empty: true }] } }) },
    { id: 'pipeline.running', label: 'running', run: () => ({ builds: [{ id: 'b-1', steps: [{ id: 's-1', status: 'running' }, { id: 's-2', status: 'running' }, { id: 's-3', status: 'todo' }, { id: 's-4', status: 'done' }] }] }) },
    { id: 'queue.show', label: 'queue', run: () => ({ queue: [{ id: 'b-2', steps: 3, done: 0, running: 0 }] }) },
  ] } as any);
  const reportedIt = await run2('runpod.power.report', { accounts: [{ id: 'hulu', name: 'Hulu', atOnce: 3, left: 0.5 }, { id: 'mossesx', name: 'Moses X', atOnce: 2 }] });
  check('the host reports the Claude accounts to the Power tab', reportedIt.ok && reportedIt.kept?.accounts === 2, reportedIt);
  check('a report that is not one is refused in plain words', !(await run2('runpod.power.report', { vps: { cores: 'many' } })).ok);
  await run2('runpod.power.refresh');
  const powerPage = await drawn('runpod.power.view');
  const powerWords = JSON.stringify(powerPage.blocks);
  check('the Power tab shows the VPS (read on the machine the console runs on)', /The VPS/.test(powerWords), powerWords.slice(0, 400));
  const last: any = (await run2('runpod.power.refresh'));
  check('the Power tab counts the running and queued steps from Build Studio (2 running, 4 queued)', /\b2\b[^"]*running|running[^"]*\b2\b/i.test(powerWords) && /\b4\b[^"]*(?:queued|waiting)|(?:queued|waiting)[^"]*\b4\b/i.test(powerWords), powerWords.match(/[^"]*(?:running|queued|waiting)[^"]*/gi)?.slice(0, 8));
  check('the Power tab uses the Claude accounts', /accounts/i.test(powerWords) && !/accounts[^"]*not read/i.test(powerWords), { last: last.said, words: powerWords.match(/[^"]*account[^"]*/gi)?.slice(0, 6) });
  const pp = presses(powerPage);
  check('every press on the Power tab is a registered command', pp.length > 0 && pp.every((x: any) => registered.has(x.command)), pp.filter((x: any) => !registered.has(x.command)).map((x: any) => x.command));
  const deadPower: string[] = [];
  for (const x of pp) {
    if (x.disabled || /\.(?:buy|yes)$/.test(x.command)) continue; // buying only asks; the yes is tested in tabs/power.test.ts
    const r = await run2(x.command, x.args ?? {});
    if (!(r.ok || (r.message && r.code !== 'not_available'))) deadPower.push(`${x.command} ${JSON.stringify(r).slice(0, 160)}`);
  }
  check('every press on the Power tab runs something', !deadPower.length, deadPower);

  /* ---------------------------------------------------------------- each tab works after a reload */
  {
    const before: any = await run2('runpod.lessons.step', { n: 3 });
    check('the Lessons tab goes to a step by its number', before.ok && /^Step 3 of/.test(before.said ?? ''), before);
    const shellB = createAmberxShell({ store: storeOf });
    const loaderB = createPluginLoader({ shell: shellB, source: pluginSource(folders.filter((f) => f.folder === 'runpod'), { claude: noClaude }), store: storeOf });
    check('after a reload the plugin loads again', (await loaderB.load('runpod')).ok);
    const runB = (command: string, args: Record<string, unknown> = {}) => shellB.run(command, args) as Promise<any>;
    const again: any = await runB('runpod.lessons.repeat');
    check('after a reload the Lessons tab is still on the step it was on (kept on axHub)', again.ok && /^Step 3 of/.test(again.said ?? ''), again);
    for (const cmd of ['runpod.lessons.view', 'runpod.pods.view', 'runpod.power.view']) {
      const r = await runB(cmd, { width: 390 });
      check(`after a reload ${cmd} draws`, r.ok && Array.isArray(r.blocks) && r.blocks.length > 0, r);
    }
    const power: any = await runB('runpod.power.view', { width: 390 });
    check('after a reload the Power tab still has the reported accounts', /Hulu|accounts/.test(JSON.stringify(power.blocks)));
    await loaderB.uninstall('runpod');
  }
  await shell.uninstall('build-studio');

  const un = await loader.uninstall('runpod');
  const left = shell.commands().filter((c) => c.id.startsWith('runpod.')).map((c) => c.id);
  check('uninstalled, no command, icon or window of it is left', un.ok && !left.length && !shell.apps().some((x: any) => x.id === 'runpod'), { un, left });
  let rows: unknown[] = [];
  try { rows = (await ownerStore(data, 'plugins/runpod').list()).items; } catch { rows = []; }
  check('and no setting or row of it is left', rows.length === 0, rows);
}

/** Claude is never asked in these tests: the host's door gets one that refuses, so no real Claude is ever reached. */
const noClaude = (async () => { throw Object.assign(new Error('made up: Claude is not asked in the app shell\'s tests'), { code: 'not_available' }); }) as any;

async function main() {
  await pure();
  await host();
  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ RunPod app shell: ${passed} checks`);
  if (failed) proc.exit(1);
}

void main().catch((e) => { console.error(e); proc.exit(1); });
