/**
 * The RunPod app: as many tabs as Brett wants, each one a plugin with its own pod, all open and running at once.
 *
 * Brett, Dec 31 2026 (voice): "I want to be able to open as many tabs as I want. Each tab will have a RunPod that runs
 * a different program, a different function." "The tabs will be plugins."
 *
 *   const app = createRunpodApp({ run: ctx.run, registry, pods, door, connect, hasKey, store });
 *   await app.load()                    // the tabs that were open, opened again; the plugins found for Add tab
 *   await app.screen({ width })         // the page (page@1): the tab row, the tab in view, the strip, the chat box
 *   await app.add('llm-chat')           // a new tab of a plugin: its pods are known, none is started
 *   await app.show('llm-chat-1')        // another tab in view: nothing stops, nothing is reset
 *   await app.close('llm-chat-1')       // asks first whether its pod should stop too
 *
 * The tabs:
 *   - built-in tabs first (tabs/builtin.ts: Claude, Pods, Website, Lessons, Power), only the ready ones; they are
 *     part of the app and cannot be closed. The app opens on the first ready built-in, else on the first open tab.
 *   - then the tabs Brett added: each is a tab of a plugin (runpod-tab@1). No limit on how many, several of one
 *     plugin too. Add tab lists what the registry finds, so a new plugin shows there with no change here.
 *   - the tab row is the page's own navigation bar: on a phone it scrolls sideways by itself, the page never does.
 *
 * Open and running at once: a tab stays open until it is closed. Changing tabs only changes which one is in view:
 * nothing is sent to a plugin or to the pods, so no pod stops and no tab's screen is reset (the plugin keeps what
 * is on it, and the app keeps the last page each tab drew, shown again if the plugin cannot answer at once).
 *
 * Closing a tab asks whether its pod should stop too. A pod still running is stopped only on that yes; a tab with
 * a stopped pod is closed with its disk kept on RunPod (the pod manager keeps it in the app's own list).
 *
 * No key: the app still opens on its tabs, every time. Each tab draws, with a line saying RunPod is not connected
 * yet and what the tab shows once it is, and a button to RunPod's settings. The Connect screen (connect.ts) shows in
 * one place only: RunPod's settings (`settings()`, the command `runpod.connect.show`, "connect runpod" by voice),
 * where it puts the key in while there is none; once connected the same place shows that it is connected, with Test,
 * Replace, Remove and the most per hour. It is never put in front of the app by itself and is not in the tab row. A
 * press that needs the key while there is none says so on the page with the same button (`needsKey()`); it opens
 * nothing by itself.
 *
 * The open tabs (which plugin, its name, its place) are rows of the app's table `tabs` on axHub (`TabStore`); which
 * one is in view is the running screen's, like any open window's. Pure otherwise: no DOM, no file system.
 */
import { APP_ID, TAB_COMMANDS, POD_STATE_WORDS, type AppPodView, type BusRun, type TabManifest, type TabPods, type BrokerDoor } from './tabs/contract';
import type { TabRegistry, AddTabEntry } from './tabs/registry';
import { BUILTIN_TABS, readyTabs, type Block, type BuiltinTab } from './tabs/builtin';
import { stripBlocks, stripTitleBar } from './strip';
import { chatboxBlocks, hasChatbox } from './chatbox';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

/*
 * What page@1 says a page is (framework/core/engines/page.ts). A plugin may not import the engines (it is given them
 * through its context), and this file is pure, so the four it needs are written here; the test holds them to the
 * engine's own.
 */
export const PAGE_CONTRACT = 'page@1';
export const PAGE_KIND = 'page';
/** narrower than this many CSS pixels is drawn as a phone draws it */
export const PAGE_NARROW = 720;
export const pageNarrow = (width: unknown): boolean => typeof width === 'number' && Number.isFinite(width) && width > 0 && width < PAGE_NARROW;
export const pageAddress = (base: string, kind: 'button' | 'tab', id: string): string =>
  `${base}/${kind}:${String(id).replace(/[^A-Za-z0-9._=-]+/g, '-').replace(/^-+|-+$/g, '') || 'x'}`;

export const APP_TITLE = 'RunPod';
export const APP_ASSET = `page:${APP_ID}`;
export const APP_ADDRESS = `view:amberx-desktop/panel:${APP_ID}`;
export const OPEN_TAB_FRAME = 'runpod-open-tab@1';

/** The app's own commands (local ids, run as `runpod.<id>`). */
export const APP_SHELL_COMMANDS = Object.freeze({
  show: 'tab.show', adding: 'tab.adding', add: 'tab.add', close: 'tab.close', keep: 'tab.keep', find: 'tab.find',
  list: 'tabs', hello: 'tab.hello', connect: 'connect.show', screen: 'screen', back: 'tab.show',
} as const);
/**
 * The one way to open RunPod's settings (the Connect screen while not connected, the connected state after): the
 * strip, every tab's not-connected line, a press that needs the key, voice ("connect runpod") and other plugins
 * (Build Studio's RunPod switch) all run this command. It opens the RunPod app on its settings.
 */
export const OPEN_SETTINGS_COMMAND = `${APP_ID}.${APP_SHELL_COMMANDS.connect}`;
/** The label of the button that runs it, the same everywhere. */
export const OPEN_SETTINGS_LABEL = 'Open RunPod settings';
/** The framework's settings page of the plugin (the warnings, reading aloud): a shell command. */
export const FULL_SETTINGS_COMMAND = 'amberx.settings.show';

/** The plain line under every technical word the app shows. */
export const PLAIN = Object.freeze({
  tab: 'Each tab runs one program on its own rented computer. Tabs keep running while you look at another one.',
  plugin: 'A plugin is a part added to the app. Each kind of tab is one plugin.',
  pod: 'A pod is one rented RunPod computer. It costs money for every hour it runs.',
  disk: 'Its disk keeps its files while it is stopped, and still costs a little until it is deleted.',
  noKey: 'RunPod is a company that rents out computers with strong graphics cards, by the hour. To use it, put in your RunPod key.',
  needsKey: 'That needs RunPod to be connected, and it is not connected yet. Put in your RunPod key in RunPod settings, then try again.',
});

/** What each built-in tab shows once RunPod is connected: said on the tab while it is not. */
export const NOT_CONNECTED_WORDS: Readonly<Record<string, string>> = Object.freeze({
  claude: 'Claude can pick a pod for what you ask, start it after your yes, and stop it. You can already talk to Claude now.',
  pods: 'Every pod shows here: what it is for, where it stands and what it costs an hour, with Start, Stop and Delete.',
  website: 'RunPod\'s own site shows here, live: sign in, pay, and do what the app cannot do for you. The pods you make there also show in the Pods tab.',
  lessons: 'The lessons can start real pods. They work now; one of them shows where to get your RunPod key.',
  power: 'The pods you can rent and their prices show here, beside the VPS and your Claude accounts.',
});
/** The same for a tab of a plugin. */
export const NOT_CONNECTED_TAB = 'This tab can start its pod, after your yes.';

/** One open tab that Brett added (a tab of a plugin), as the app keeps it. */
export interface OpenTab {
  id: string;
  plugin: string;
  label: string;
  /** when it was opened (ISO) */
  openedAt: string;
}

/** Where the open tabs are kept: rows of the app's table on axHub. */
export interface TabStore {
  list(): Promise<OpenTab[]>;
  put(tab: OpenTab, order: number): Promise<void>;
  drop(id: string): Promise<void>;
}

/** The store over the app's `tabs` table: one row per open tab (`tab-<id>`). */
export function tableTabStore(table: { get(r: string): Promise<unknown>; put(r: string, d: unknown): Promise<void>; delete(r: string): Promise<void>; rows(): Promise<string[]> }): TabStore {
  const row = (id: string) => `tab-${id}`;
  return {
    async list() {
      const out: Array<OpenTab & { order: number }> = [];
      for (const r of await table.rows()) {
        if (!r.startsWith('tab-')) continue;
        const d = (await table.get(r)) as Rec | null;
        if (d && d.$axf === OPEN_TAB_FRAME && typeof d.id === 'string' && typeof d.plugin === 'string' && typeof d.label === 'string') {
          out.push({ id: d.id, plugin: d.plugin, label: d.label, openedAt: typeof d.openedAt === 'string' ? d.openedAt : '', order: Number(d.order) || 0 });
        }
      }
      return out.sort((a, b) => a.order - b.order).map(({ order: _o, ...t }) => t);
    },
    put: (t, order) => table.put(row(t.id), { $axf: OPEN_TAB_FRAME, ...t, order }),
    drop: (id) => table.delete(row(id)),
  };
}

/** A store that keeps nothing (tests, and a host with no table). */
export const memoryTabStore = (): TabStore & { rows: Map<string, OpenTab> } => {
  const rows = new Map<string, OpenTab>();
  return { rows, list: async () => [...rows.values()], put: async (t) => { rows.set(t.id, { ...t }); }, drop: async (id) => { rows.delete(id); } };
};

export interface RunpodAppOptions {
  /** the app's id (its commands are `<id>.<command>`) */
  id?: string;
  /** run a registered command through the shell */
  run: BusRun;
  registry: Pick<TabRegistry, 'find' | 'addTab' | 'manifest' | 'refused' | 'hello'>;
  /** the shared pod part (pods/manager.ts) */
  pods: Pick<TabPods, 'open' | 'close' | 'all'>;
  /** the key each plugin is handed in `tab.open` */
  door: Pick<BrokerDoor, 'keyFor'>;
  /** the Connect screen (connect.ts) */
  connect: { screen(args?: { width?: number }): Promise<Rec> };
  /** whether a RunPod key is kept: true, false, or null when axHub could not be read */
  hasKey(): Promise<boolean | null>;
  store?: TabStore;
  /** the built-in tabs (tabs/builtin.ts) */
  builtin?: readonly BuiltinTab[];
  now?: () => number;
  log?: (line: string) => void;
}

export interface AppAnswer { ok: boolean; said: string; code?: string; [k: string]: unknown }

export interface RunpodApp {
  load(): Promise<AppAnswer>;
  screen(args?: { width?: number }): Promise<Rec>;
  /** every tab that is shown, in order: the ready built-ins, then the added ones */
  tabs(): Array<{ id: string; label: string; builtin: boolean; plugin?: string; inView: boolean }>;
  /** the tab in view ('' = none) */
  current(): string;
  /** put a tab in view, by id or by its name */
  show(tab: string): Promise<AppAnswer>;
  /** open Add tab: what the registry finds, listed */
  adding(): Promise<AppAnswer>;
  /** a new tab of a plugin, put in view */
  add(plugin: string): Promise<AppAnswer>;
  /** close a tab: asks first; `confirm` closes it, `stop` stops its pod too */
  close(tab: string, o?: { stop?: boolean; confirm?: boolean }): Promise<AppAnswer>;
  /** close the open question or Add tab */
  keep(): AppAnswer;
  /** find the tab plugins again */
  find(): Promise<AppAnswer>;
  /** open RunPod's settings: the Connect screen while not connected, the connected state after */
  settings(): AppAnswer;
  /** the same (the command is `connect.show`) */
  connect(): AppAnswer;
  /** a press needed the key and there is none: the page says so, with the button to RunPod's settings */
  needsKey(): AppAnswer;
  /** which part is in front: the tabs, or RunPod's settings */
  view(): 'tabs' | 'settings';
}

const words = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const money = (n: number) => `$${(Number(n) || 0).toFixed(2)}`;
const live = (p: AppPodView) => p.state !== 'stopped' && p.state !== 'failed';
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

type Dialog = null | { kind: 'add' } | { kind: 'close'; tab: string };

export function createRunpodApp(o: RunpodAppOptions): RunpodApp {
  const id = o.id ?? APP_ID;
  const cmd = (local: string) => `${id}.${local}`;
  const now = o.now ?? (() => Date.now());
  const log = (line: string) => { try { o.log?.(line); } catch { /* a log never stops a press */ } };
  const builtins = () => readyTabs(o.builtin ?? BUILTIN_TABS);
  const store = o.store ?? memoryTabStore();

  const open: OpenTab[] = [];
  /** the last page each added tab drew: shown again while the plugin cannot answer, so a tab never comes back blank */
  const lastPage = new Map<string, Rec>();
  let inView = '';
  let view: 'tabs' | 'settings' = 'tabs';
  /** a press needed the key and there was none: said on the page until a tab or the settings is opened */
  let keyNeeded = false;
  let dialog: Dialog = null;
  let loaded = false;
  let counter = 0;

  const a = (pid: string, label: string, local: string, args: Rec = {}, more: Rec = {}): Rec =>
    ({ id: pid, label, command: cmd(local), ...(Object.keys(args).length ? { args } : {}), address: pageAddress(APP_ADDRESS, 'button', pid), ...more });

  const shownIds = () => [...builtins().map((t) => t.id), ...open.map((t) => t.id)];
  const firstTab = () => shownIds()[0] ?? '';
  const keepInView = () => { if (!shownIds().includes(inView)) inView = firstTab(); };
  const labelOf = (tab: string) => builtins().find((t) => t.id === tab)?.title ?? open.find((t) => t.id === tab)?.label ?? tab;
  const podsOf = (tab: string) => o.pods.all().filter((p) => p.tab === tab);

  /** a tab by id or by its name, said or typed */
  const find = (what: string): string => {
    const w = words(what);
    if (!w) return '';
    if (shownIds().includes(w)) return w;
    const n = norm(w).replace(/ tab$/, '');
    const all = [...builtins().map((t) => ({ id: t.id, label: t.title })), ...open.map((t) => ({ id: t.id, label: t.label }))];
    return (all.find((t) => norm(t.label) === n) ?? all.find((t) => norm(t.label).startsWith(n)))?.id ?? '';
  };

  /** a name for a new tab of a plugin: its name, then "2", "3"… when one is open already */
  const nameFor = (label: string) => {
    const taken = new Set(open.map((t) => t.label));
    if (!taken.has(label)) return label;
    for (let n = 2; ; n++) if (!taken.has(`${label} ${n}`)) return `${label} ${n}`;
  };
  const idFor = (plugin: string) => {
    let tid = '';
    do tid = `${plugin}-${++counter}`; while (shownIds().includes(tid));
    return tid;
  };

  /** the plugin is told its tab is open, with its key to its pods */
  async function tellOpen(t: OpenTab): Promise<AppAnswer> {
    const r = await o.run(`${t.plugin}.${TAB_COMMANDS.open}`, { tab: t.id, key: o.door.keyFor(t.plugin) }).catch((e) => ({ ok: false, message: String(e?.message ?? e) }));
    if (!r.ok) return { ok: false, code: 'not_available', said: words(r.message) || `${t.label} did not answer.` };
    return { ok: true, said: `${t.label} is open.` };
  }

  async function saveOrder() {
    for (let i = 0; i < open.length; i++) await store.put(open[i]!, i).catch(() => log(`the tab ${open[i]!.id} could not be kept on axHub`));
  }

  async function load(): Promise<AppAnswer> {
    const problems: string[] = [];
    await o.registry.find().catch(() => problems.push('The tab plugins could not be asked.'));
    let kept: OpenTab[] = [];
    try { kept = await store.list(); } catch { problems.push('The open tabs could not be read from axHub.'); }
    open.length = 0;
    for (const t of kept) {
      const m = o.registry.manifest(t.plugin);
      if (!m) { problems.push(`${t.label}: its plugin is not there any more, so the tab is not shown.`); continue; }
      const p = o.pods.open(t.plugin, t.id, m);
      if (!p.ok && !/already open/i.test(p.message)) { problems.push(`${t.label}: ${p.message}`); continue; }
      open.push(t);
      const told = await tellOpen(t);
      if (!told.ok) problems.push(`${t.label}: ${told.said}`);
      const n = Number(/-(\d+)$/.exec(t.id)?.[1]);
      if (Number.isInteger(n) && n > counter) counter = n;
    }
    loaded = true;
    keepInView();
    return { ok: true, said: problems.length ? problems.join(' ') : `${plural(shownIds().length, 'tab')} open.`, problems };
  }
  const ready = async () => { if (!loaded) await load(); };

  async function show(what: string): Promise<AppAnswer> {
    await ready();
    const tab = find(what);
    if (!tab) return { ok: false, code: 'not_found', said: `There is no tab called "${words(what)}".` };
    inView = tab;
    view = 'tabs';
    dialog = null;
    keyNeeded = false;
    return { ok: true, tab, said: `${labelOf(tab)} is in view.` };
  }

  async function adding(): Promise<AppAnswer> {
    await ready();
    await o.registry.find().catch(() => undefined);
    dialog = { kind: 'add' };
    const list = o.registry.addTab();
    return { ok: true, tabs: list, said: list.length ? `You can add: ${list.map((t) => t.label).join(', ')}.` : 'No tab plugins are installed yet.' };
  }

  async function add(plugin: string): Promise<AppAnswer> {
    await ready();
    const pid = words(plugin);
    let m: TabManifest | null = o.registry.manifest(pid);
    if (!m) { await o.registry.find().catch(() => undefined); m = o.registry.manifest(pid); }
    if (!m) {
      const why = o.registry.refused().find((r) => r.plugin === pid);
      return { ok: false, code: why ? 'refused' : 'not_found', said: why ? `${pid} cannot be a tab: ${why.reasons.join(' ')}` : `There is no tab plugin called "${pid}".` };
    }
    const t: OpenTab = { id: idFor(m.plugin), plugin: m.plugin, label: nameFor(m.label), openedAt: new Date(now()).toISOString() };
    const p = o.pods.open(t.plugin, t.id, m);
    if (!p.ok) return { ok: false, code: p.code, said: p.message };
    const told = await tellOpen(t);
    if (!told.ok) {
      await o.pods.close(t.id).catch(() => undefined);
      return { ok: false, code: told.code, said: `The tab did not open: ${told.said}` };
    }
    open.push(t);
    await saveOrder();
    inView = t.id;
    view = 'tabs';
    dialog = null;
    log(`tab ${t.id} (${t.plugin}) opened`);
    const n = m.pods.length;
    return { ok: true, tab: t.id, said: `${t.label} is open${n ? `. ${n === 1 ? 'Its pod is' : `Its ${n} pods are`} not started yet` : ''}.` };
  }

  async function close(what: string, co: { stop?: boolean; confirm?: boolean } = {}): Promise<AppAnswer> {
    await ready();
    const tab = find(what);
    if (!tab) return { ok: false, code: 'not_found', said: `There is no tab called "${words(what)}".` };
    const t = open.find((x) => x.id === tab);
    if (!t) return { ok: false, code: 'refused', said: `${labelOf(tab)} is part of the app and stays open.` };
    const mine = podsOf(tab);
    const running = mine.filter(live);
    if (!co.confirm) {
      dialog = { kind: 'close', tab };
      inView = tab;
      view = 'tabs';
      return {
        ok: true, asked: true, pods: mine.map((p) => ({ pod: p.pod, label: p.label, state: p.stateLabel })),
        said: running.length ? `Close ${t.label}? ${running.map((p) => p.label).join(' and ')} ${running.length === 1 ? 'is' : 'are'} still running. Stop ${running.length === 1 ? 'it' : 'them'} too?` : `Close ${t.label}?`,
      };
    }
    if (running.length && !co.stop) {
      dialog = { kind: 'close', tab };
      return { ok: false, code: 'needs_stop', said: `${t.label} stays open: ${running.map((p) => p.label).join(' and ')} ${running.length === 1 ? 'is' : 'are'} still running. Say to stop ${running.length === 1 ? 'it' : 'them'}, or keep the tab open.` };
    }
    const r = await o.pods.close(tab, { stop: !!co.stop });
    if (!r.ok) return { ok: false, code: r.code, said: r.message };
    await o.run(`${t.plugin}.${TAB_COMMANDS.close}`, { tab }).catch(() => undefined);
    const at = open.indexOf(t);
    open.splice(at, 1);
    lastPage.delete(tab);
    await store.drop(tab).catch(() => log(`the tab ${tab} could not be taken off axHub`));
    await saveOrder();
    dialog = null;
    if (inView === tab) inView = open[Math.min(at, open.length - 1)]?.id ?? firstTab();
    log(`tab ${tab} closed${r.stopped.length ? `, ${plural(r.stopped.length, 'pod')} stopped` : ''}`);
    const kept = mine.length ? ` ${PLAIN.disk}` : '';
    return { ok: true, closed: tab, stopped: r.stopped.map((p) => p.pod), said: `${t.label} is closed${r.stopped.length ? ` and ${r.stopped.length === 1 ? 'its pod is' : 'its pods are'} stopped` : ''}.${mine.length ? kept : ''}` };
  }

  /* ---------------------------------------------------------------- the page */

  function navBlock(): Block {
    const items: Rec[] = [];
    for (const t of builtins()) items.push({ id: `t-${t.id}`, label: t.title, on: view === 'tabs' && inView === t.id, action: a(`t-${t.id}`, t.title, APP_SHELL_COMMANDS.show, { tab: t.id }, { hint: `Show the ${t.title} tab` }) });
    for (const t of open) {
      const running = podsOf(t.id).filter((p) => p.state === 'running').length;
      items.push({
        id: `t-${t.id}`, label: t.label, on: view === 'tabs' && inView === t.id, ...(running ? { badge: running } : {}),
        action: a(`t-${t.id}`, t.label, APP_SHELL_COMMANDS.show, { tab: t.id }, { hint: running ? `Show ${t.label}. ${plural(running, 'pod')} running.` : `Show ${t.label}` }),
      });
    }
    items.push({ id: 'add', label: 'Add tab', icon: 'plus', action: a('add', 'Add tab', APP_SHELL_COMMANDS.adding, {}, { hint: 'Open a new tab: pick what it runs' }) });
    return { kind: 'nav', id: 'tabs', label: 'Tabs', items };
  }

  function addDialog(): Rec {
    const list: AddTabEntry[] = o.registry.addTab();
    const refused = o.registry.refused();
    const blocks: Block[] = [{ kind: 'text', id: 'what', label: 'What a tab plugin is', tone: 'muted', text: `${PLAIN.plugin} ${PLAIN.pod}` }];
    if (list.length) {
      blocks.push({
        kind: 'grid', id: 'plugins', label: 'Tab plugins you can add',
        columns: [{ id: 'name', label: 'Tab', size: 'main' }, { id: 'add', label: 'Add', size: 'narrow', align: 'end' }],
        rows: list.map((e) => ({
          id: `p-${e.plugin}`,
          cells: [{ text: e.label, sub: [e.description, e.needs].filter(Boolean).join(' · ') }, { text: 'Add' }],
          action: a(`add-${e.plugin}`, `Add ${e.label}`, APP_SHELL_COMMANDS.add, { plugin: e.plugin }, { hint: `Open a new ${e.label} tab. ${e.needs}. Nothing starts until you say yes.` }),
        })),
      });
    } else {
      blocks.push({ kind: 'state', id: 'none', state: 'empty', title: 'No tab plugins yet', text: 'A tab plugin is added as its own build. Once it is installed it shows here by itself.', actions: [a('find', 'Look again', APP_SHELL_COMMANDS.find, {}, { hint: 'Ask every installed plugin again' })] });
    }
    if (refused.length) {
      blocks.push({ kind: 'section', id: 'refused', title: `Not listed (${refused.length})`, text: 'These plugins say they are tabs, but what they asked for is not right.', blocks: refused.map((r, i) => ({ kind: 'text', id: `r-${i}`, label: r.plugin, text: `${r.plugin}: ${r.reasons.join(' ')}` })) });
    }
    return { id: 'add-tab', title: 'Add tab', text: 'Pick what the new tab runs. Tabs you already have keep running.', size: 'wide', blocks, close: a('add-close', 'Close', APP_SHELL_COMMANDS.keep) };
  }

  function closeDialog(tab: string): Rec | null {
    const t = open.find((x) => x.id === tab);
    if (!t) return null;
    const mine = podsOf(tab);
    const running = mine.filter(live);
    const blocks: Block[] = [];
    if (mine.length) {
      blocks.push({ kind: 'facts', id: 'pods', label: 'Its pods', items: mine.map((p) => ({ label: p.label, value: live(p) ? `${money(p.pricePerHour)} an hour` : 'Costs nothing an hour', chip: { label: POD_STATE_WORDS[p.state], tone: p.state === 'running' ? 'success' : p.state === 'failed' ? 'danger' : live(p) ? 'accent' : 'muted' } })) });
      blocks.push({ kind: 'text', id: 'pod-plain', label: 'What a pod is', tone: 'muted', text: `${PLAIN.pod} ${PLAIN.disk}` });
    } else {
      blocks.push({ kind: 'text', id: 'no-pod', label: 'No pod', text: 'This tab has no pod, so nothing stops.' });
    }
    const actions: Rec[] = running.length
      ? [
        a('close-stop', running.length === 1 ? 'Stop the pod and close' : 'Stop the pods and close', APP_SHELL_COMMANDS.close, { tab, stop: true, confirm: true }, { tone: 'danger', hint: 'Stops what runs on this tab, so it stops costing, then closes it' }),
        a('close-keep', 'Keep the tab open', APP_SHELL_COMMANDS.keep, {}, { tone: 'primary', hint: 'Nothing changes; the pod keeps running' }),
      ]
      : [
        a('close-yes', 'Close the tab', APP_SHELL_COMMANDS.close, { tab, confirm: true }, { tone: 'primary', hint: mine.length ? 'Closes the tab; its pod is already stopped' : 'Closes the tab' }),
        a('close-keep', 'Keep it open', APP_SHELL_COMMANDS.keep),
      ];
    return {
      id: 'close-tab', title: `Close ${t.label}?`, size: 'small',
      text: running.length ? `${running.map((p) => p.label).join(' and ')} ${running.length === 1 ? 'is' : 'are'} still running. Should ${running.length === 1 ? 'it' : 'they'} stop too?` : mine.length ? 'Its pod is already stopped.' : undefined,
      blocks, actions, close: a('close-x', 'Keep it open', APP_SHELL_COMMANDS.keep),
    };
  }

  async function tabBlocks(tab: string, width: number | undefined, narrow: boolean): Promise<{ blocks: Block[]; dialog?: Rec | null; titleBar?: Rec }> {
    const b = builtins().find((t) => t.id === tab);
    if (b) {
      let page: Awaited<ReturnType<BuiltinTab['screen']>> = [];
      try { page = await b.screen({ tab, width, narrow, run: o.run }); } catch (e) {
        page = [{ kind: 'state', id: `${tab}-error`, state: 'error', title: `${b.title} could not be drawn`, text: 'Nothing was lost. Show the tab again in a moment.', detail: String((e as Error)?.message ?? e).slice(0, 300) }];
      }
      // a built-in answers its blocks, or its blocks and the one dialog it has up
      if (Array.isArray(page)) return { blocks: page };
      return { blocks: Array.isArray(page?.blocks) ? page.blocks : [], dialog: page?.dialog ?? null };
    }
    const t = open.find((x) => x.id === tab)!;
    const closeBtn = a(`close-${t.id}`, 'Close this tab', APP_SHELL_COMMANDS.close, { tab: t.id }, { icon: 'x', tone: 'quiet', hint: `Close ${t.label}. You are asked about its pod first.` });
    const r = await o.run(`${t.plugin}.${TAB_COMMANDS.screen}`, { tab: t.id, ...(width ? { width } : {}) }).catch((e) => ({ ok: false, message: String(e?.message ?? e) }) as Rec);
    let page: Rec | undefined = r.ok && Array.isArray(r.blocks) ? r : undefined;
    if (page) lastPage.set(t.id, page);
    const stale = !page && lastPage.has(t.id);
    page = page ?? lastPage.get(t.id);
    const blocks: Block[] = [{ kind: 'head', id: `head-${t.id}`, title: t.label, text: PLAIN.tab, actions: [closeBtn] }];
    if (!page) {
      blocks.push({ kind: 'state', id: `${t.id}-away`, state: 'error', title: `${t.label} did not answer`, text: `${words(r.message) || 'Its plugin did not draw its tab.'} Its pod is not touched. Show the tab again in a moment.`, actions: [a(`again-${t.id}`, 'Try again', APP_SHELL_COMMANDS.show, { tab: t.id }, { tone: 'primary' })] });
      return { blocks };
    }
    if (stale) blocks.push({ kind: 'note', id: `${t.id}-stale`, tone: 'warning', title: 'Showing the last look', text: `${t.label} did not answer just now, so this is what it showed last. Nothing was reset.` });
    blocks.push({ kind: 'section', id: `tab-${t.id}`, title: t.label, blocks: page.blocks });
    return { blocks, dialog: page.dialog ?? null, titleBar: page.titleBar };
  }

  /** the button to RunPod's settings, the same everywhere on the page */
  const openSettings = (pid: string, more: Rec = {}): Rec => a(pid, OPEN_SETTINGS_LABEL, APP_SHELL_COMMANDS.connect, {}, { hint: 'Put in your RunPod key, test it, or set the most per hour', ...more });

  /** The tab in view while RunPod is not connected: it still draws, under a line saying so and what it shows once it is. */
  function notConnected(tab: string, stripSaysSo: boolean): Block {
    const b = builtins().find((t) => t.id === tab);
    return {
      // the strip already says it is not connected: the tab says what it shows once it is
      kind: 'note', id: 'not-connected', tone: 'muted', title: stripSaysSo ? 'Once RunPod is connected' : 'RunPod is not connected yet. Once it is:',
      text: b ? NOT_CONNECTED_WORDS[b.id] ?? NOT_CONNECTED_TAB : NOT_CONNECTED_TAB,
      actions: [openSettings('not-connected-settings')],
    };
  }

  /**
   * A tab that answered an error while there is no key: the error is what the missing key does, so it is drawn as an
   * empty state that says so, never as an error.
   */
  function calmed(blocks: Block[], tab: string): Block[] {
    return blocks.map((b) => (b && b.kind === 'state' && b.state === 'error'
      ? { kind: 'state', id: b.id, state: 'empty', title: `${labelOf(tab)}: not connected yet`, text: NOT_CONNECTED_WORDS[tab] ?? NOT_CONNECTED_TAB, actions: [openSettings(`${b.id}-settings`, { tone: 'primary' })] }
      : b));
  }

  /** RunPod's settings: the Connect screen while not connected, the connected state after. */
  async function settingsBlocks(width: number | undefined, key: boolean | null): Promise<{ blocks: Block[]; dialog: Rec | null }> {
    const back = inView ? a('settings-back', `Back to ${labelOf(inView)}`, APP_SHELL_COMMANDS.back, { tab: inView }, { icon: 'arrow-left', hint: 'Back to the tab you were on; nothing on it changed' }) : null;
    const all = { id: 'settings-all', label: 'All RunPod settings', command: FULL_SETTINGS_COMMAND, args: { owner: id }, address: pageAddress(APP_ADDRESS, 'button', 'settings-all'), hint: 'The warnings, reading Claude\'s answers aloud and the rest of RunPod\'s settings' };
    const c = await o.connect.screen({ width }).catch(() => null);
    const inner: Block[] = c && Array.isArray(c.blocks) ? c.blocks : [{ kind: 'state', id: 'settings-away', state: 'error', title: 'RunPod settings could not be drawn', text: 'Nothing was changed. Try again in a moment.', actions: [openSettings('settings-again', { tone: 'primary' })] }];
    const blocks: Block[] = [
      { kind: 'actions', id: 'settings-acts', label: 'RunPod settings', items: [...(back ? [back] : []), all] },
      ...(key === false ? [{ kind: 'text', id: 'why-connect', label: 'What RunPod is', tone: 'muted', text: PLAIN.noKey }] : []),
      ...inner,
    ];
    return { blocks, dialog: c?.dialog ?? null };
  }

  async function screen(args: { width?: number } = {}): Promise<Rec> {
    await ready();
    const width = typeof args.width === 'number' && args.width > 0 ? args.width : undefined;
    const narrow = pageNarrow(width);
    const stripArgs = { pods: o.pods.all(), narrow };
    const base: Rec = { $axf: PAGE_CONTRACT, kind: PAGE_KIND, screen: id, title: APP_TITLE, address: APP_ADDRESS, asset: APP_ASSET, ...(narrow ? { narrow: true } : {}) };
    const titleBar = stripTitleBar(stripArgs);

    // key or no key, the app is its tabs; RunPod's settings shows only when it was opened
    const key = await o.hasKey().catch(() => null);
    if (key === true) keyNeeded = false;
    keepInView();
    const blocks: Block[] = [...stripBlocks(stripArgs), navBlock()];
    if (key === null) blocks.push({ kind: 'note', id: 'key-unread', tone: 'warning', title: 'axHub is not answering', text: 'Whether a RunPod key is kept could not be read. Your tabs keep running; pods cannot be started until axHub answers.' });
    if (keyNeeded && key !== true) blocks.push({ kind: 'note', id: 'needs-key', tone: 'warning', title: 'RunPod is not connected yet', text: PLAIN.needsKey, actions: [openSettings('needs-key-settings', { tone: 'primary' })] });
    let pageDialog: Rec | null = null;
    let tabBar: Rec | undefined;
    if (view === 'settings') {
      const st = await settingsBlocks(width, key);
      blocks.push(...st.blocks);
      pageDialog = st.dialog;
    } else if (!inView) {
      blocks.push({ kind: 'state', id: 'no-tabs', state: 'empty', title: 'No tabs open yet', text: `${PLAIN.tab} Add one to start.`, actions: [a('first-add', 'Add tab', APP_SHELL_COMMANDS.adding, {}, { tone: 'primary' })] });
    } else {
      if (key === false && !keyNeeded) blocks.push(notConnected(inView, blocks.some((b) => b.id === 'strip-connect')));
      const t = await tabBlocks(inView, width, narrow);
      blocks.push(...(key === false ? calmed(t.blocks, inView) : t.blocks));
      pageDialog = t.dialog ?? null;
      tabBar = t.titleBar;
      const b = builtins().find((x) => x.id === inView);
      const p = open.find((x) => x.id === inView);
      if (hasChatbox({ builtin: b?.id })) blocks.push(...chatboxBlocks({ tab: inView, ...(b ? { builtin: b.id } : {}), ...(p ? { plugin: p.plugin } : {}), narrow }));
    }
    const d = dialog?.kind === 'add' ? addDialog() : dialog?.kind === 'close' ? closeDialog(dialog.tab) : pageDialog;
    const mergedBar = { ...(tabBar ?? {}), ...titleBar };
    const label = view === 'settings' ? 'RunPod settings' : inView ? labelOf(inView) : 'No tabs';
    const running = o.pods.all().filter((p) => p.state === 'running').length;
    return {
      ...base, blocks, dialog: d ?? null, ...(Object.keys(mergedBar).length ? { titleBar: mergedBar } : {}),
      said: `${label}. ${plural(shownIds().length, 'tab')} open${running ? `, ${plural(running, 'pod')} running` : ''}${key === false ? '. RunPod is not connected yet' : ''}.`,
    };
  }

  function settings(): AppAnswer {
    view = 'settings';
    dialog = null;
    keyNeeded = false;
    return { ok: true, said: 'RunPod settings are open.' };
  }

  return {
    load, screen, show, adding, add, close,
    tabs: () => [
      ...builtins().map((t) => ({ id: t.id, label: t.title, builtin: true, inView: t.id === inView })),
      ...open.map((t) => ({ id: t.id, label: t.label, builtin: false, plugin: t.plugin, inView: t.id === inView })),
    ],
    current: () => inView,
    keep: () => { dialog = null; keyNeeded = false; return { ok: true, said: 'Nothing changed.' }; },
    find: async () => {
      const r = await o.registry.find().catch(() => null);
      if (!r) return { ok: false, code: 'not_available', said: 'The tab plugins could not be asked.' };
      return { ok: true, tabs: r.tabs, refused: r.refused, said: r.tabs.length ? `${plural(r.tabs.length, 'tab plugin')} found.` : 'No tab plugins are installed yet.' };
    },
    settings, connect: settings,
    needsKey: () => { keyNeeded = true; return { ok: false, code: 'no_key', said: PLAIN.needsKey, offer: { label: OPEN_SETTINGS_LABEL, command: OPEN_SETTINGS_COMMAND } }; },
    view: () => view,
  };
}
