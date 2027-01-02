/**
 * RunPod (amberx-plugin@1): a desktop app of its own, with as many tabs as Brett wants, each one a plugin with its
 * own pod, all open and running at once. Made for a phone first.
 *
 * This file is the commands and nothing else: what the app is (the tabs, the page) is `app.ts`; the tab plugins'
 * contract and the Add tab list are `tabs/`; the pods are `pods/manager.ts` (kept in the `pods` table); RunPod
 * itself is reached only through `service/` (the key on axHub, every cost asked first); Connect is `connect.ts`.
 *
 * RunPod always opens on its tabs, key or no key; RunPod's settings (the Connect screen while not connected) open
 * only through `connect.show` (app.ts OPEN_SETTINGS_COMMAND), and a press that needs the missing key says so with the
 * button there (`keyless`).
 *
 * Every press on its page is one of these commands, so it works the same by a tap, by voice from the phone, by REST
 * and by MCP. Its settings page is made by the framework from plugin.json (the key, the most per hour).
 *
 * It stores nothing by itself: the open tabs, the pods and the questions waiting for a yes are rows of its own
 * tables on axHub, the key and the limit are its settings on axHub. It imports nothing from outside its folder but
 * the framework's contract types and page engine.
 *
 * What it wires together: the Lessons engine on its `lessons` table (handed to the Lessons tab), every voice command
 * of the Pods, Lessons and Website groups (`commands/index.ts`, with the pod manager and the stop-all door handed to
 * them), a pod made from New pod kept in the pod manager so the Pods tab lists it, and the Power tab's readings of the
 * VPS, the running and queued build steps (Build Studio, through the shell) and the Claude accounts.
 *
 * And the Claude tab: the chat engine (chat/engine.ts) on the plugin's own `chat` table, asking Claude through the
 * shell's `amberx.claude.ask` (his subscription, never an API key), its seven `chat.*` commands and the read-aloud
 * setting; the same tab answers the Ask Claude box under every other tab (chatbox.ts). A pod the chat makes is kept in
 * the pod manager like one from New pod, and "stop it when I'm done" sets its idle stop there. The watcher (watch.ts)
 * looks at RunPod when the app is first drawn and then every minute: the strip and the title bar badge show what it
 * read, a pod running too long and low credits each send one warning to his phone (Phone Connect), and Stop all pods
 * is its one door.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import { OPEN_SETTINGS_LABEL, createRunpodApp, tableTabStore, type RunpodApp } from './app';
import { createConnect, type Connect } from './connect';
import { createPodManager, type PodManager } from './pods/manager';
import { createPodStore } from './pods/store';
import { createRunpodService } from './service';
import { BROKER_CALLS, createBrokerDoor, type BrokerCall, type BrokerDoor } from './tabs/contract';
import { createTabRegistry, type TabRegistry } from './tabs/registry';
import { PODS_TAB_MANIFEST, createPodsTab, type PodsTab } from './tabs/pods';
import { claudeThroughShell, createPodPicker } from './newpod/picker';
import { createNewPodScreen } from './newpod/screen';
import { T_SETUPS, createSetups } from './newpod/setups';
import { POWER_TAB_MANIFEST, createPowerTab, powerBuyer, powerSlotStore, powerSources, type PowerSources, type PowerTab } from './tabs/power';
import { createUsageStore, type UsageStore } from './power/usage-store';
import { powerModel, type AccountInput, type PowerInput, type StepInput, type VpsInput } from './power/model';
import type { RunpodGuard } from './service';
import { PODS_SCHEMA, type PodRecord } from './pods/store';
import { TAB_LIMITS } from './tabs/contract';
import { lessonsOf, resetPodVoice, resetWebsiteVoice, runpodCommandRuns, usePodParts } from './commands/index';
import { createWatch, phoneTell, WATCH_EVERY_MS, type Watch, type WatchOptions } from './watch';
import { setStripMoney } from './strip';
import { CLAUDE_TAB, CLAUDE_TAB_MANIFEST, READ_ALOUD_SETTING, createClaudeTab, useClaudeTab, type ClaudeTab } from './tabs/claude';
import { createChatEngine } from './chat/engine';
import { T_CHAT, createChatStore } from './chat/store';
import type { PodPicker } from './newpod/picker';
import { STREAM_BOUNDARY, RECONNECT_MS, WEBSITE_COMMAND_IDS, WEBSITE_TAB, createWebsite, httpBrowserClient, useWebsite, websiteCommands, type Website } from './website/viewer';
import { PANEL_COMMAND_IDS, PANEL_SHARE, createWebsitePanel, panelCommands, usePanel, type WebsitePanel } from './website/panel';
import { WINDOW_LOCK_TABLE, createWindowControl, useWindowControl, type WindowControl } from './website/control';
import { createHighlighter, useHighlighter, type Highlighter } from './website/highlight';
import { httpPageClient, useWebsiteParts } from './commands/index';
import { pageNarrow } from './app';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Args = Record<string, unknown>;
type Rec = Record<string, any>;

const PLUGIN = 'runpod';

interface Parts {
  app: RunpodApp; connect: Connect; pods: PodManager; door: BrokerDoor; registry: TabRegistry; podsTab: PodsTab; powerTab: PowerTab; watch: Watch; claude: ClaudeTab;
  loaded: Promise<unknown>;
  /** whether a RunPod key is kept: true, false, or null when axHub could not be read */
  hasKey(): Promise<boolean | null>;
  /** the latest look at RunPod (strip, badge, warnings), and when it was started */
  looked: Promise<unknown>; lookedAt: number;
  /** look again now: after the key changed, after a pod was made */
  relook(): Promise<unknown>;
  /** for the pipeline (Build Studio, through the shell): the guarded door, what the Power tab reads, the measurements */
  guard: RunpodGuard; sources: PowerSources; usage: UsageStore;
  /** the Website tab: RunPod's real site through the host's browser service, who has the window, the ring, the panel */
  web: WebParts;
}
const parts = new WeakMap<PluginContext, Parts>();
const clocks = new Set<() => void>();
/** the contexts the voice commands were handed parts for: cleared on stop */
const voiced = new Set<PluginContext>();

/** The tab the pods made from New pod are kept under in the pod manager (no tab plugin owns them). */
export const NEW_PODS_TAB = 'new-pods';
/** Who the chat belongs to: the app is the owner's (audience: owner). */
export const CHAT_PERSON = 'owner';
/** The longest the page waits for the first look at RunPod before it is drawn without it (the strip fills in next draw). */
export const FIRST_LOOK_WAIT_MS = 1500;
/** A reading the host reports (power.report) counts this long; older, it is not used. */
const REPORT_FRESH_MS = 15 * 60_000;
const ROW_VPS = 'reported-vps';
const ROW_ACCOUNTS = 'reported-accounts';

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const str = (v: unknown, cap = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

function partsOf(ctx: PluginContext): Parts {
  let p = parts.get(ctx);
  if (p) return p;
  const service = createRunpodService({ settings: ctx.settings as any, asks: ctx.table('asks') });
  const store = createPodStore(ctx);
  const pods = createPodManager({ guard: service.guard, store });
  // the Lessons tab reads the engine on the plugin's own `lessons` table (the place is kept per person on axHub)
  lessonsOf(ctx);
  const door = createBrokerDoor(pods);
  const registry = createTabRegistry({ run: ctx.run as any, self: ctx.id });
  const connect = createConnect({ service, id: ctx.id });
  const hasKey = async (): Promise<boolean | null> => { try { const r = await service.key.has(); return r.ok ? r.data.has : null; } catch { return null; } };
  const app = createRunpodApp({
    id: ctx.id, run: ctx.run as any, registry, pods, door, connect, store: tableTabStore(ctx.table('tabs')), hasKey,
  });
  // the built-in Pods tab: every pod of every tab, on the same manager (tabs/pods.ts)
  // New pod from plain words (newpod/): Claude's pick on Brett's subscription, checked against RunPod's list
  const picker = createPodPicker({ guard: service.guard, claude: claudeThroughShell(ctx.run as any) });
  // a pod made from New pod belongs to no tab: it is kept in the pod manager under the app's own New pods tab, so the
  // Pods tab lists it with its price and cost, and Stop, Restart, Change and Delete work on it like on any other
  // (every pod made is looked at again at once, so the strip and the badge count it without waiting a minute)
  const made = (id: string) => keepNewPod({ id, guard: service.guard, pods, store }).finally(() => { void p?.relook(); });
  const setups = createSetups({ table: () => ctx.table(T_SETUPS) });
  const newPod = createNewPodScreen({ id: ctx.id, picker, setups, made });
  const podsTab = createPodsTab({ id: ctx.id, pods, addTab: () => app.adding(), newPod });
  // the built-in Power tab: everything he has, the slot limit worked out from it, what buying more would give
  const usage = createUsageStore(ctx);
  const state = ctx.table('power-state');
  const sources: PowerSources = {
    ...powerSources({ guard: service.guard, usage, run: ctx.run as any }),
    vps: async () => (await reported<VpsInput>(state, ROW_VPS, vpsOf)) ?? thisMachine(),
    steps: () => stepsFromShell(ctx.run as any),
    accounts: async () => {
      const r = await reported<AccountInput[]>(state, ROW_ACCOUNTS, accountsOf);
      if (!r) throw new Error('the Claude accounts were not reported yet');
      return r;
    },
  };
  const powerTab = createPowerTab({ id: ctx.id, sources, slots: powerSlotStore(state), buyer: powerBuyer(service.guard) });
  // stop all pods: the one door the voice command and the strip's button use (watch.ts); its looks are started by the strip
  const watch = createWatch({ key: service.key, guard: service.guard as unknown as WatchOptions['guard'], pods, settings: ctx.settings as any, tell: phoneTell(ctx.run as any) });
  // the voice commands of the Pods group read the pods, the questions and the logs from here
  usePodParts(ctx, {
    overview: () => pods.overview(),
    asks: () => pods.asks(),
    logs: async (tab, pod, lines) => {
      const row = pods.overview().pods.find((x) => x.tab === tab && x.pod === pod);
      if (!row) return { ok: false, message: 'There is no such pod.' };
      const r = await pods.for(row.plugin).logs(tab, pod, { lines });
      return r.ok ? { ok: true, lines: r.lines } : { ok: false, message: r.message };
    },
    stopAll: (args) => watch.stopAll(args),
    keep: () => watch.keep(),
    money: () => watch.money(),
  });
  voiced.add(ctx);
  // the Claude tab: the chat on the plugin's `chat` table, Claude through the shell's amberx.claude.ask (his
  // subscription). A pod the chat makes is kept in the pod manager as one from New pod is, so the Pods tab, the strip
  // and Stop all know it; "stop it when I'm done" sets its idle stop there.
  const chatPicker: PodPicker = {
    ...picker,
    start: async (choice, so) => {
      const r = await picker.start(choice, so);
      if (r.ok) {
        await keepNewPod({ id: r.pod.id, guard: service.guard, pods, store, purpose: 'Made from the Claude chat' }).catch(() => undefined);
        await p?.relook();
      }
      return r;
    },
  };
  const engine = createChatEngine({
    picker: chatPicker, setups, store: createChatStore({ table: () => ctx.table(T_CHAT) }), person: CHAT_PERSON,
    run: ctx.run as any, claude: claudeThroughShell(ctx.run as any), app: ctx.id,
    autoStop: (a) => setIdleStop({ pods, store, runpodId: a.podId, minutes: a.minutes, name: a.name }),
  });
  const claude = createClaudeTab({
    engine, id: ctx.id,
    readAloud: async () => (await ctx.settings.get(READ_ALOUD_SETTING)) === true,
    setReadAloud: (on) => ctx.settings.set(READ_ALOUD_SETTING, on),
    showTab: () => app.show(CLAUDE_TAB),
  });
  useClaudeTab(claude);
  const web = websiteParts(ctx);
  // the pods first (what the store keeps), then the tabs that were open
  const loaded = pods.load().then(() => app.load()).catch(() => undefined);
  // then the first look at RunPod, for the strip and the badge (every minute after that, from start())
  const looked = loaded.then(() => watch.look()).catch(() => undefined);
  const q: Parts = {
    app, connect, pods, door, registry, podsTab, powerTab, watch, claude, loaded, hasKey, looked, lookedAt: Date.now(),
    relook: () => { q.lookedAt = Date.now(); q.looked = loaded.then(() => watch.look()).catch(() => undefined); return q.looked; },
    guard: service.guard, sources, usage, web,
  };
  p = q;
  parts.set(ctx, p);
  return p;
}

/* ---------------------------------------------------------------- the Website tab
 * RunPod's real site, through the host's browser service (runpod-browser-host@1). The Website (website/viewer.ts),
 * who has the window (website/control.ts, a row of the plugin's `website-lock` table), the ring before Claude presses
 * (website/highlight.ts) and the panel beside another tab (website/panel.ts) live here, in the host, as every other
 * part of the app does; they reach the service through the shell's `amberx.browser` (host.ts `browserCommand`), the
 * relay's in-process door, as the owner asking. The page draws what they say (desk/page.mjs: the `live` section and
 * the section `beside` the tab) and reads the live picture from the relay itself (`/api/runpod/browser/session/stream`),
 * the one thing a command cannot carry. */

/** The host's route to the browser service: the page reads the live picture here. */
export const BROWSER_BASE = '/api/runpod/browser';
/** The shell command the Website and the page reader reach the service through (apps/devconsole/server/host.ts). */
export const BROWSER_SHELL_COMMAND = 'amberx.browser';
/** How often the page asks who has the window and where the ring is, while the picture is in sight (ms). */
export const WEBSITE_WATCH_MS = 400;
/** The session is read again at most this often by that ask (a check that came up, a page that refused this browser). */
const WEBSITE_LOOK_MS = 2000;
/** What the page asks while the picture is in sight. */
export const WEBSITE_NOW_COMMAND = 'website.now';
/** The size of the site's page in the browser service (services/runpod-browser: its viewport), what taps are in. */
export const WEBSITE_VIEW = Object.freeze({ width: 1280, height: 800 });
/** The id of the panel drawn beside a tab (a section with `beside`). */
export const WEBSITE_BESIDE = 'website-beside';

type ShellRun = (command: string, args?: Rec) => Promise<any>;
type FetchLike = (url: string, init?: Rec) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

/**
 * A fetch whose every call is one `amberx.browser` call: the Website's client (`httpBrowserClient`) and the page
 * reader's (`httpPageClient`) take it as they are. Never throws. No such command here (an old host), or a console with
 * no browser service set up, is "cannot be reached" in plain words.
 */
export function shellBrowserFetch(run: ShellRun): FetchLike {
  const no = (status: number, code: string, message: string) => ({ ok: false, status, json: async () => ({ error: { code, message } }) });
  return async (url, init = {}) => {
    const route = url.startsWith(BROWSER_BASE) ? url.slice(BROWSER_BASE.length) : url;
    let body: unknown;
    try { body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined; } catch { body = undefined; }
    const actor = String((init.headers as Rec | undefined)?.['x-axf-actor'] ?? '').toLowerCase() === 'agent' ? 'agent' : 'owner';
    let r: Rec | null;
    try { r = (await run(BROWSER_SHELL_COMMAND, { method: String(init.method ?? 'GET').toUpperCase(), route, ...(body !== undefined ? { body } : {}), actor })) as Rec | null; } catch (e) { r = { ok: false, code: 'unreachable', message: str((e as Error)?.message, 200) }; }
    if (!r || r.ok === false) {
      if (r?.code === 'not_owner') return no(403, 'not_owner', str(r.message, 200) || 'Only the console\'s owner can use this browser.');
      if (r?.code === 'not_found' || r?.code === 'invalid' || r?.code === 'too_long') return no(400, 'bad_input', str(r.message, 200) || 'The browser does not take that.');
      return no(503, 'unreachable', 'The browser service is not connected to this console.');
    }
    const status = Number(r.status) || 502;
    const answer = r.answer as Rec | null;
    // the relay's own "not set up here": the website cannot be reached, in the relay's own words
    if (answer?.error?.code === 'not_available') return no(503, 'unreachable', str(answer.error.message, 300));
    return { ok: status < 400, status, json: async () => answer };
  };
}

interface WebParts {
  website: Website; control: WindowControl; highlighter: Highlighter; panel: WebsitePanel;
  /** whether a RunPod key is kept, as the last draw read it (null = not known): with none the tab keeps its empty state */
  key: boolean | null;
  /** the page that refused this browser and was already sent to the phone's own browser */
  told: string;
  lookedAt: number;
}

/** What the tab says with no RunPod key (app.ts draws it as the tab's empty state, with the way to RunPod's settings). */
const WEBSITE_NO_KEY = 'RunPod is not connected yet, so the website is not opened here.';

function websiteParts(ctx: PluginContext): WebParts {
  const run = ctx.run as unknown as ShellRun;
  const fetch = shellBrowserFetch(run);
  const control = createWindowControl({ table: ctx.table(WINDOW_LOCK_TABLE.id) as any, person: CHAT_PERSON });
  const highlighter = createHighlighter();
  const real = createWebsite({ client: httpBrowserClient({ base: BROWSER_BASE, fetch: fetch as any }), control, highlighter });
  const w = { key: null, told: '', lookedAt: 0 } as unknown as WebParts;
  // with no RunPod key the tab keeps its empty state: the browser is not started, nothing is drawn of the site
  const website: Website = {
    ...real,
    refresh: (o) => (w.key === false ? Promise.resolve({ ok: true, said: WEBSITE_NO_KEY }) : real.refresh(o)),
    blocks: (o) => (w.key === false
      ? [{ kind: 'state', id: 'website-no-key', state: 'error', title: 'RunPod is not connected', text: WEBSITE_NO_KEY }]
      : withLive(real.blocks(o), real, highlighter)),
  };
  const panel = createWebsitePanel({ run: run as any });
  Object.assign(w, { website, control, highlighter, panel });
  useWebsite(website);
  useWindowControl(control);
  useHighlighter(highlighter);
  usePanel(panel);
  // the Website voice commands: the page reader as Claude, through the same door
  useWebsiteParts(ctx, { page: httpPageClient({ base: BROWSER_BASE, fetch: fetch as any }), website, control, highlighter });
  return w;
}

/** What the page compares to know the Website changed under it (who drives, the site asking, the session). */
const webMark = (s: ReturnType<Website['state']>): string => [s.state, s.takenOver ? 'brett' : 'claude', s.why ?? '', s.needsBrett?.kind ?? '', s.address].join('|');
const ringOf = (h: Highlighter): Rec | null => { const n = h.current(); return n ? { x: n.spot.x, y: n.spot.y, ...(n.spot.width ? { width: n.spot.width, height: n.spot.height } : {}), says: n.says, phase: n.phase } : null; };

/**
 * The live section as the page draws it: where the picture comes from, which command each touch, key and scroll is,
 * what the page asks while it is in sight, and where the ring is now. Pure but for the state it reads.
 */
function withLive(blocks: Rec[], web: Website, h: Highlighter): Rec[] {
  const I = WEBSITE_COMMAND_IDS;
  const c = (local: string) => `${PLUGIN}.${local}`;
  return blocks.map((b) => (b.kind === 'section' && b.live ? {
    ...b,
    live: {
      ...b.live,
      stream: `${BROWSER_BASE}/session/stream`, boundary: STREAM_BOUNDARY, again: [...RECONNECT_MS], site: { ...WEBSITE_VIEW },
      input: { tap: c(I.tap), scroll: c(I.scroll), type: c(I.type), key: c(I.key) },
      watch: c(WEBSITE_NOW_COMMAND), every: WEBSITE_WATCH_MS, mark: webMark(web.state()), ring: ringOf(h),
      takenOver: web.state().takenOver,
    },
  } : b));
}

/**
 * The app's page with the Website beside the tab in view (a side panel wide, a drawer on a phone), when it was put
 * there; the panel's Pop out is left off the bar (a window of its own is not drawn from the host). Pure but for what it reads.
 */
async function withPanel(doc: Rec, p: Parts, narrow: boolean): Promise<Rec> {
  const w = p.web;
  const lay = w.panel.layout(narrow);
  if (!doc || !Array.isArray(doc.blocks) || (lay !== 'side' && lay !== 'drawer') || w.key === false) return doc;
  if (p.app.current() === WEBSITE_TAB || doc.blocks.some((b: Rec) => b?.id === 'settings-acts')) return doc;
  if (w.website.state().state === 'off') await w.website.refresh().catch(() => undefined);
  const bar = w.panel.blocks({ narrow }).map((b) => (b.kind === 'toolbar' ? { ...b, groups: b.groups.map((g: Rec) => ({ ...g, items: g.items.filter((it: Rec) => it.id !== 'popout') })) } : b));
  const site = w.website.blocks({ narrow }).filter((b) => b.kind !== 'head');
  const size = w.panel.state().size;
  return {
    ...doc,
    blocks: [...doc.blocks, { kind: 'section', id: WEBSITE_BESIDE, title: 'RunPod\'s site', beside: { layout: lay, size, share: lay === 'side' ? PANEL_SHARE[size].side : PANEL_SHARE[size].drawer }, blocks: [...bar, ...site] }],
  };
}

/** A press of the Website (the tab, the live picture, the panel): a "no" is the shell's failure, in its plain words. */
const websiteRun = (local: string, run: (p: Parts, args: Args, ctx: PluginContext) => Promise<Rec>): PluginRun => async (args, ctx) => {
  const p = await ready(ctx);
  // with no RunPod key the site is not opened (the phone's own browser, the panel's place and the ask still answer)
  if (local !== WEBSITE_COMMAND_IDS.outside && local !== WEBSITE_NOW_COMMAND && !local.startsWith('website.panel') && !Object.values(PANEL_COMMAND_IDS).includes(local as never)) {
    if ((p.web.key = await p.hasKey()) === false) throw (await keyless(p)) ?? fail('failed', WEBSITE_NO_KEY);
  }
  const r = await run(p, args, ctx);
  if (r.ok === false) throw fail(str(r.code, 40) || 'failed', str(r.said, 400) || 'That did not work on the website.');
  const { ok: _ok, ...rest } = r;
  return { screen: PLUGIN, ...rest };
};

/** Who has the window and where the ring is: what the page asks while the live picture is in sight. */
async function websiteNow(p: Parts): Promise<Rec> {
  const w = p.web;
  await w.control.refresh().catch(() => undefined);
  // the session itself, now and then: a human check that came up, a page that refuses this browser, a browser that slept
  if (w.key !== false && Date.now() - w.lookedAt > WEBSITE_LOOK_MS && w.website.state().state !== 'forgotten') {
    w.lookedAt = Date.now();
    await w.website.refresh().catch(() => undefined);
  }
  const s = w.website.state();
  const refused = s.state === 'needs_brett' && s.needsBrett?.kind === 'browser_refused';
  let open: Rec = {};
  if (refused && w.told !== s.address) {
    // the site refuses this browser: it opens in the phone's own browser, once for that page
    w.told = s.address;
    const o = w.website.outside();
    open = { openUrl: o.openUrl, said: `RunPod's site refuses this browser, so it opens in the phone's own browser. ${o.said}` };
  } else if (!refused) w.told = '';
  const who = w.control.now();
  return { ok: true, mark: webMark(s), state: s.state, holder: who.holder, holds: who.says, ring: ringOf(w.highlighter), said: who.says, ...open };
}

const websiteOwn: Record<string, PluginRun> = {
  ...Object.fromEntries(Object.values(WEBSITE_COMMAND_IDS).map((local) => [local, websiteRun(local, async (p, args) => {
    return (await websiteCommands(p.web.website)[local]!(args)) as Rec;
  })])),
  ...Object.fromEntries(Object.values(PANEL_COMMAND_IDS).map((local) => [local, websiteRun(local, async (p, args) => (await panelCommands(p.web.panel)[local]!(args)) as Rec)])),
  [WEBSITE_NOW_COMMAND]: websiteRun(WEBSITE_NOW_COMMAND, (p) => websiteNow(p)),
};

/* ---------------------------------------------------------------- a pod made from New pod, in the Pods tab */

const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'pod';
const gb = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0; };

/**
 * Keep a pod New pod just made in the pod manager: one row of the `pods` table under the New pods tab, running, with
 * its RunPod id and price, then read back so the Pods tab lists it at once. Its idle stop is the longest a pod may have
 * (a day): nothing uses it through a tab, and a pod is never left running for good.
 */
export async function keepNewPod(o: { id: string; guard: { getPod(id: string): Promise<{ ok: boolean; data?: any }> }; pods: PodManager; store: { put(rec: PodRecord): Promise<void> }; purpose?: string }): Promise<void> {
  const got = await o.guard.getPod(o.id).catch(() => ({ ok: false } as { ok: boolean; data?: any }));
  const pod: Rec = got.ok && got.data ? got.data : { id: o.id, name: o.id };
  const at = new Date().toISOString();
  const key = `np-${slugOf(o.id)}`;
  const label = str(pod.name, 120) || o.id;
  const gpus = Number(pod.gpu?.count ?? (pod.gpu ? 1 : 0)) || 0;
  const rec: PodRecord = {
    $axf: PODS_SCHEMA, plugin: PLUGIN, tab: NEW_PODS_TAB, pod: key, label, purpose: str(o.purpose, 120) || 'Made from New pod',
    needs: {
      id: key, label, compute: gpus ? 'gpu' : 'cpu', ...(gpus ? { gpus } : {}), ...(pod.cpu?.vcpuCount ? { cores: Number(pod.cpu.vcpuCount) } : {}),
      memoryGb: gb(pod.memoryInGb ?? pod.memoryGb) || 1, diskGb: gb(pod.volumeInGb ?? pod.disk) || 1,
      template: str(pod.template ?? pod.templateId ?? pod.image, 200) || 'runpod', idleMinutes: TAB_LIMITS.idleMinutes.max,
    },
    runpodId: o.id, state: 'running', startedAt: typeof pod.startedAt === 'string' && pod.startedAt ? pod.startedAt : at, usedAt: at,
    spentBefore: 0, pricePerHour: typeof pod.cost === 'number' && pod.cost > 0 ? pod.cost : 0, ask: null,
    log: [`${at} Made from New pod`], openedAt: at, updatedAt: at,
  };
  // every change the manager still has to write goes first, so reading the rows back loses nothing
  await o.pods.flush();
  await o.store.put(rec);
  await o.pods.load();
  await o.pods.refresh();
}

/**
 * "Stop it when I'm done" from the chat: the pod's idle stop in the pod manager is set to `minutes` (within what a tab
 * may ask), so the manager's sweep stops it that long after nothing ran on it. The pod is found by its RunPod id.
 */
export async function setIdleStop(o: { pods: PodManager; store: { get(tab: string, pod: string): Promise<PodRecord | null>; put(rec: PodRecord): Promise<void> }; runpodId: string; minutes: number; name?: string }): Promise<{ ok: boolean; said: string }> {
  await o.pods.flush();
  const row = o.pods.overview().pods.find((x) => x.runpodId === o.runpodId);
  const rec = row ? await o.store.get(row.tab, row.pod).catch(() => null) : null;
  if (!row || !rec) return { ok: false, said: 'that pod is not in the app\'s list' };
  const minutes = Math.min(TAB_LIMITS.idleMinutes.max, Math.max(TAB_LIMITS.idleMinutes.min, Math.round(Number(o.minutes) || 0)));
  await o.store.put({ ...rec, needs: { ...rec.needs, idleMinutes: minutes }, updatedAt: new Date().toISOString() });
  await o.pods.load();
  return { ok: true, said: `${str(o.name, 120) || row.label} stops itself after ${minutes} minutes with nothing running.` };
}

/* ---------------------------------------------------------------- the Power tab's readings */

/** A reading the host reported (power.report), when it is fresh and valid; else null. */
async function reported<T>(table: { get(id: string): Promise<unknown> }, row: string, check: (v: unknown) => T | null): Promise<T | null> {
  const r = (await table.get(row).catch(() => null)) as Rec | null;
  if (!r || typeof r.at !== 'string' || !(Date.now() - Date.parse(r.at) <= REPORT_FRESH_MS)) return null;
  return check(r.data);
}
const pos = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const pair = (v: unknown): { cores: number; memGb: number } | undefined => {
  const x = v as Rec | null;
  const c = pos(x?.cores); const m = pos(x?.memGb);
  return c !== null && m !== null ? { cores: c, memGb: m } : undefined;
};
/** The VPS as reported: its cores and memory at least. Pure. */
export function vpsOf(v: unknown): VpsInput | null {
  const x = v as Rec | null;
  const cores = pos(x?.cores); const memGb = pos(x?.memGb);
  if (!x || !cores || !memGb) return null;
  const used = pair(x.used); const liveApps = pair(x.liveApps); const diskGb = pos(x.diskGb);
  return { name: str(x.name, 80) || 'The VPS', ...(str(x.cpu, 120) ? { cpu: str(x.cpu, 120) } : {}), cores, memGb, ...(diskGb ? { diskGb } : {}), ...(used ? { used } : {}), ...(liveApps ? { liveApps } : {}) };
}
/** The Claude accounts as reported: each with an id and how many steps it carries at once. Pure. */
export function accountsOf(v: unknown): AccountInput[] | null {
  if (!Array.isArray(v)) return null;
  const out: AccountInput[] = [];
  for (const a of v.slice(0, 50)) {
    const id = str((a as Rec)?.id, 80); const atOnce = pos((a as Rec)?.atOnce);
    if (!id || atOnce === null) continue;
    const left = pos((a as Rec)?.left);
    out.push({ id, ...(str((a as Rec).name, 80) ? { name: str((a as Rec).name, 80) } : {}), atOnce: Math.floor(atOnce), ...(left !== null ? { left: Math.min(1, left) } : {}) });
  }
  return out;
}

/** The machine the console runs on (the VPS): its cores, its memory and what it is using now. */
async function thisMachine(): Promise<VpsInput> {
  const os: any = await import('node:os');
  const cores = Array.isArray(os.cpus()) ? os.cpus().length : 0;
  const total = Number(os.totalmem()) / 2 ** 30; const free = Number(os.freemem()) / 2 ** 30;
  if (!cores || !(total > 0)) throw new Error('the VPS could not be read');
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const load = Array.isArray(os.loadavg()) ? Number(os.loadavg()[0]) || 0 : 0;
  return { name: 'The VPS', ...(str(os.cpus()[0]?.model, 120) ? { cpu: str(os.cpus()[0].model, 120) } : {}), cores, memGb: r1(total), used: { cores: r1(Math.min(cores, load)), memGb: r1(Math.max(0, total - free)) } };
}

/**
 * The build steps running and waiting, from Build Studio through the shell: the running ones from its step slots,
 * the waiting ones from the builds in the pipeline (their steps not started yet) and the queue. Build Studio not
 * there = not read (the Power tab says so).
 */
export async function stepsFromShell(run: (command: string, args?: Rec) => Promise<unknown>): Promise<StepInput[]> {
  const ask = async (command: string, args: Rec = {}): Promise<Rec | null> => {
    const r = (await run(command, args).catch(() => null)) as Rec | null;
    return r && r.ok !== false ? r : null;
  };
  const slots = await ask('build-studio.pipeline.slots');
  if (!slots) throw new Error('Build Studio did not answer');
  const out = new Map<string, StepInput>();
  const rows: Rec[] = Array.isArray(slots.slots?.slots) ? slots.slots.slots : [];
  for (const r of rows) {
    if (r.empty || !str(r.id, 120) || !str(r.step, 120)) continue;
    const id = `${str(r.id, 120)}/${str(r.step, 120)}`;
    const on = str(r.pod ?? r.on, 120);
    out.set(id, { id, build: str(r.id, 120), state: 'running', on: on && on !== 'vps' ? on : 'vps' });
  }
  const live = await ask('build-studio.pipeline.running');
  for (const b of Array.isArray(live?.builds) ? (live!.builds as Rec[]) : []) {
    for (const st of Array.isArray(b.steps) ? (b.steps as Rec[]) : []) {
      const id = `${str(b.id, 120)}/${str(st.id, 120)}`;
      if (out.has(id) || !str(st.id, 120)) continue;
      const status = str(st.status, 20) || 'todo';
      if (status === 'todo') out.set(id, { id, build: str(b.id, 120), state: 'queued' });
    }
  }
  const queue = await ask('build-studio.queue.show');
  for (const q of Array.isArray(queue?.queue) ? (queue!.queue as Rec[]) : []) {
    const n = Math.max(0, (Number(q.steps) || 0) - (Number(q.done) || 0) - (Number(q.running) || 0));
    for (let i = 1; i <= Math.min(n, 200); i++) { const id = `${str(q.id, 120)}/queued-${i}`; if (!out.has(id)) out.set(id, { id, build: str(q.id, 120), state: 'queued' }); }
  }
  return [...out.values()];
}
const ready = async (ctx: PluginContext): Promise<Parts> => { const p = partsOf(ctx); await p.loaded; return p; };

/* ---------------------------------------------------------------- for the pipeline: Build Studio, through the shell
 * Build Studio's pool of build pods, its slot limit and its measuring reach RunPod, the power model and the
 * measurements only through these four commands: nothing of this plugin is imported there, and nothing here knows a
 * build. Every call to RunPod still goes through the guard: what costs money is asked first and runs on the yes. */

/** What the door takes: the calls of the guard a pool of build pods needs, and no other. */
export const BUILD_DOOR_CALLS = Object.freeze(['listPods', 'createPod', 'startPod', 'stopPod', 'balance', 'priceOf'] as const);
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const no = (code: string, message: string): Rec => ({ ok: false, code, message });
/** A pod as the door answers it: what it is and what it costs, never its environment. */
const podOut = (p: Rec): Rec => ({ id: str(p.id, 120), name: str(p.name, 200), status: str(p.status, 40), ...(typeof p.cost === 'number' ? { cost: p.cost } : {}), ...(isRec(p.cpu) ? { cpu: { id: str(p.cpu.id, 80), vcpuCount: Number(p.cpu.vcpuCount) || 0 } } : {}), ...(typeof p.memoryInGb === 'number' ? { memoryInGb: p.memoryInGb } : {}) });
const cpuIn = (v: unknown): { id: string; vcpuCount: number } | null => (isRec(v) && str(v.id, 80) && Number(v.vcpuCount) > 0 ? { id: str(v.id, 80), vcpuCount: Number(v.vcpuCount) } : null);

/** A short mark of a text, the same every time (a name for a registry sign-in; it says nothing of what it is made from). */
async function markOf(text: string): Promise<string> {
  const sum = new Uint8Array(await (globalThis as any).crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...sum].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The registry sign-in a private image is pulled with, kept on RunPod: the one already there under this name, else
 * made now. Answers its id (what a new pod names as `registry`); the user name and the token go to RunPod and nowhere
 * else, and are in no answer.
 */
async function registryFor(guard: RunpodGuard, auth: Rec): Promise<Rec> {
  const username = typeof auth.username === 'string' ? auth.username.trim() : '';
  const password = typeof auth.password === 'string' ? auth.password.trim() : '';
  if (!username || !password) return no('invalid', 'A registry sign-in needs a user name and a token.');
  // a new token is a new sign-in: the name carries a mark of what it was made from
  const name = `axf-build-pod-${await markOf(`${username}\n${password}`)}`;
  const have = await guard.registries();
  if (!have.ok) return have as Rec;
  const old = have.data.find((r) => r.name === name);
  if (old) return { ok: true, data: old.id };
  const made = await guard.createRegistry({ name, username, password });
  return made.ok ? { ok: true, data: made.data.id } : (made as Rec);
}

/** One call through the guarded door, answered as the guard answers it (`{ ok, data }` or `{ ok: false, code, message, ask? }`). */
export async function buildDoor(guard: RunpodGuard, args: Args): Promise<Rec> {
  const call = str(args.call, 20);
  const id = str(args.id, 120);
  const yes = str(args.yes, 80) ? { yes: str(args.yes, 80) } : {};
  const pod = (r: Rec): Rec => (r.ok && isRec(r.data) ? { ok: true, data: podOut(r.data) } : r);
  try {
    if (call === 'listPods') { const r = await guard.listPods() as Rec; return r.ok ? { ok: true, data: (r.data as Rec[]).map(podOut) } : r; }
    if (call === 'balance') return await guard.balance() as Rec;
    if (call === 'priceOf') return await guard.priceOf({ cpu: cpuIn(args.cpu) }) as Rec;
    if (call === 'stopPod') return id ? pod(await guard.stopPod(id) as Rec) : no('invalid', 'Say which pod.');
    if (call === 'startPod') return id ? pod(await guard.startPod(id, yes) as Rec) : no('invalid', 'Say which pod.');
    if (call === 'createPod') {
      if (!isRec(args.input) || !cpuIn(args.input.cpu)) return no('invalid', 'A build pod is a CPU pod: { input: { name, image, cpu: { id, vcpuCount } } }.');
      const { registryAuth, ...input } = args.input;
      if (isRec(registryAuth)) {
        const reg = await registryFor(guard, registryAuth);
        if (!reg.ok) return reg;
        input.registry = reg.data;
      }
      return pod(await guard.createPod(input as any, yes) as Rec);
    }
    return no('invalid', `The door takes one of: ${BUILD_DOOR_CALLS.join(', ')}.`);
  } catch {
    return no('failed', 'RunPod could not be asked.');   // never the error's own text: it may name the call
  }
}

/** What the Power tab reads, for the pipeline's slot limit: each reading, or its name in `unknown` when it could not be read. */
async function powerReadings(sources: PowerSources): Promise<Rec> {
  const out: Rec = {};
  const unknown: string[] = [];
  for (const name of ['pods', 'vps', 'spending', 'accounts', 'history'] as const) {
    const f = sources[name] as (() => unknown) | undefined;
    if (!f) continue;
    try { out[name] = await f(); } catch { unknown.push(name); }
  }
  return { ...out, unknown };
}

/** An answer of the app: a "no" goes back as the shell's failure, with its plain words. */
const answered = (r: { ok: boolean; said: string; code?: string; [k: string]: unknown }): Rec => {
  if (!r.ok) throw fail(r.code ?? 'failed', r.said);
  const { ok: _ok, ...rest } = r;
  return { screen: PLUGIN, ...rest };
};

/** The plugin a spoken name means ("a chat tab" → the plugin whose Add tab name is Chat). */
function pluginOf(p: Parts, args: Args): string {
  const given = str(args.plugin, 80);
  if (given) return given;
  const w = norm(str(args.words, 80)).replace(/^(?:a|an|the)\s+/, '').replace(/\s+tab$/, '');
  if (!w) return '';
  const list = p.registry.addTab();
  return (list.find((e) => norm(e.label) === w) ?? list.find((e) => norm(e.label).startsWith(w)) ?? list.find((e) => e.plugin === w.replace(/ /g, '-')))?.plugin ?? w.replace(/ /g, '-');
}
const tabOf = (args: Args) => str(args.tab ?? args.words, 120);

/**
 * A press that did not go through while no RunPod key is kept: the missing key is why. It is still a "no" (the
 * shell's failure), in plain words saying so, and the page shows the same line with the button to RunPod's settings
 * (app.ts `needsKey`); nothing is opened by itself. null = a key is kept (or axHub could not say): the press failed
 * for its own reason.
 */
/** the failures that are the press's own (no such pod, nothing typed, refused): said as they are, key or no key */
const OWN_NO = new Set(['not_found', 'invalid', 'refused', 'needs_yes', 'needs_stop']);
async function keyless(p: Parts, code?: unknown): Promise<Error | null> {
  if (typeof code === 'string' && OWN_NO.has(code)) return null;
  if ((await p.hasKey()) !== false) return null;
  const r = p.app.needsKey();
  return fail('failed', `${r.said} Say "connect runpod", or press ${OPEN_SETTINGS_LABEL}.`);
}

const connectRun = (name: string): PluginRun => async (args, ctx) => {
  const p = await ready(ctx);
  if (name === 'connect.show') {
    // the one way to RunPod's settings (OPEN_SETTINGS_COMMAND): the app opens (or comes to the front) on them
    p.app.settings();
    await Promise.resolve(ctx.run('amberx.open', { app: ctx.id })).catch(() => undefined);
  }
  const r = await p.connect.run(name, args);
  // a key put in, replaced, tested or removed: the strip and the badge look at RunPod again with it
  if (r.ok && name !== 'connect.show' && name !== 'connect.close' && name !== 'connect.limit') await p.relook();
  if (!r.ok && r.code !== 'wrong_key' && r.code !== 'not_answering' && r.code !== 'rate_limited' && r.code !== 'invalid' && r.code !== 'no_key') throw fail(r.code ?? 'failed', r.said);
  // a key that was refused is an answer on the screen (the note says why), not a broken command
  const { ok, ...rest } = r;
  return { screen: PLUGIN, ...rest, done: ok };
};

const broker = (call: BrokerCall): PluginRun => async (args, ctx) => {
  const p = await ready(ctx);
  return { answer: await p.door.run(call, args) };
};

/** A command of the Pods tab: a "no" goes back as the shell's failure, with its plain words. */
const podsRun = (name: string): PluginRun => async (args, ctx) => {
  const p = await ready(ctx);
  const r = await p.podsTab.run(name, args);
  if (!r.ok) throw (await keyless(p, r.code)) ?? fail(r.code ?? 'failed', r.said);
  const { ok: _ok, ...rest } = r;
  return { screen: PLUGIN, ...rest };
};

/** A command of the Power tab: a "no" goes back as the shell's failure, with its plain words. */
const powerRun = (name: string): PluginRun => async (args, ctx) => {
  const p = await ready(ctx);
  const r = await p.powerTab.run(name, args);
  if (!r.ok) throw (await keyless(p, r.code)) ?? fail(r.code ?? 'failed', r.said);
  const { ok: _ok, ...rest } = r;
  return { screen: PLUGIN, ...rest };
};

/**
 * A command of the Claude tab (and of the Ask Claude box under the other tabs). What Claude said is kept in the chat
 * either way, so an answer that is not a normal one (a usage limit, RunPod not answering, a refused card) comes back
 * as the answer with `done: false`, carrying its words and its `speak` / `listen` for the desk; only a press the tab
 * cannot take at all (nothing typed, no such command) is the shell's failure.
 */
const chatRun = (name: string): PluginRun => async (args, ctx) => {
  const r = await (await ready(ctx)).claude.run(name, args);
  if (!r.ok && (r.code === 'invalid' || r.code === 'not_available')) throw fail(r.code, r.said);
  const { ok, ...rest } = r;
  return { screen: PLUGIN, ...rest, done: ok };
};

const own: Record<string, PluginRun> = {
  screen: async (args, ctx) => {
    const p = await ready(ctx);
    // the look at RunPod fills the strip and the badge (again when the last one is over a minute old); a slow RunPod
    // does not hold the page back
    if (Date.now() - p.lookedAt > WATCH_EVERY_MS) void p.relook();
    await Promise.race([p.looked, new Promise((r) => { const t = setTimeout(r, FIRST_LOOK_WAIT_MS); (t as { unref?: () => void }).unref?.(); })]);
    const width = Number(args.width) || undefined;
    // the Website keeps its empty state with no RunPod key (read once per draw, as the app reads it)
    p.web.key = await p.hasKey();
    return withPanel(await p.app.screen({ width }), p, pageNarrow(width));
  },

  open: async (_args, ctx) => {
    const p = await ready(ctx);
    const r = (await ctx.run('amberx.open', { app: ctx.id })) as Rec;
    if (r && r.ok === false) throw fail(String(r.code ?? 'failed'), String(r.message ?? 'RunPod could not be opened.'));
    const tabs = p.app.tabs();
    return { screen: PLUGIN, tabs: tabs.length, said: tabs.length ? `RunPod is open, on ${tabs.find((t) => t.inView)?.label ?? tabs[0]!.label}.` : 'RunPod is open. No tabs yet: say "add tab".' };
  },

  tabs: async (_args, ctx) => {
    const p = await ready(ctx);
    const tabs = p.app.tabs();
    return { screen: PLUGIN, tabs, said: tabs.length ? `${tabs.length} tab${tabs.length === 1 ? '' : 's'}: ${tabs.map((t) => t.label).join(', ')}.` : 'No tabs are open.' };
  },

  'tab.show': async (args, ctx) => answered(await (await ready(ctx)).app.show(tabOf(args))),
  'tab.adding': async (_args, ctx) => answered(await (await ready(ctx)).app.adding()),
  'tab.add': async (args, ctx) => {
    const p = await ready(ctx);
    const r = answered(await p.app.add(pluginOf(p, args)));
    ctx.emit('tab.opened', { tab: r.tab });
    return r;
  },
  'tab.close': async (args, ctx) => {
    const p = await ready(ctx);
    const r = answered(await p.app.close(tabOf(args), { confirm: args.confirm === true || args.yes === true, stop: args.stop === true }));
    if (r.closed) ctx.emit('tab.closed', { tab: r.closed, stopped: r.stopped });
    return r;
  },
  'tab.close.stop': async (args, ctx) => {
    const p = await ready(ctx);
    const r = answered(await p.app.close(tabOf(args) || p.app.current(), { confirm: true, stop: true }));
    if (r.closed) ctx.emit('tab.closed', { tab: r.closed, stopped: r.stopped });
    return r;
  },
  'tab.keep': async (_args, ctx) => answered((await ready(ctx)).app.keep()),
  'tab.find': async (_args, ctx) => answered(await (await ready(ctx)).app.find()),
  'tab.hello': async (args, ctx) => {
    const p = partsOf(ctx);
    const ok = p.registry.hello(str(args.plugin, 80));
    if (!ok) throw fail('invalid', 'A tab plugin says hello with its own id.');
    return { heard: true, said: 'RunPod will ask it on the next look.' };
  },

  ...Object.fromEntries(BROKER_CALLS.map((c) => [`pod.${c}`, broker(c)])),
  ...Object.fromEntries(PODS_TAB_MANIFEST.map((c) => [c.id, podsRun(c.id)])),
  ...Object.fromEntries(POWER_TAB_MANIFEST.map((c) => [c.id, powerRun(c.id)])),
  ...Object.fromEntries(CLAUDE_TAB_MANIFEST.map((c) => [c.id, chatRun(c.id)])),
  // the Website tab: its presses, the live picture's touches and keys, the panel beside a tab, and the page's ask
  ...websiteOwn,
  // the host reports what the console cannot read itself: the VPS as the host sees it, the Claude accounts
  'power.report': async (args, ctx) => {
    const state = ctx.table('power-state');
    const at = new Date().toISOString();
    const vps = args.vps === undefined ? undefined : vpsOf(args.vps);
    const accounts = args.accounts === undefined ? undefined : accountsOf(args.accounts);
    if (vps === null) throw fail('invalid', 'The VPS is reported with its cores and its memory in GB: { vps: { cores, memGb } }.');
    if (accounts === null) throw fail('invalid', 'The Claude accounts are a list: { accounts: [{ id, atOnce, left? }] }.');
    if (!vps && !accounts) throw fail('invalid', 'Report the VPS, the Claude accounts, or both.');
    if (vps) await state.put(ROW_VPS, { at, data: vps });
    if (accounts) await state.put(ROW_ACCOUNTS, { at, data: accounts });
    return { kept: { vps: !!vps, accounts: accounts ? accounts.length : 0 }, said: 'The Power tab will use it.' };
  },
  // for the pipeline (Build Studio's pool of build pods, slot limit and measuring), through the shell
  'build.door': async (args, ctx) => ({ answer: await buildDoor((await ready(ctx)).guard, args) }),
  'power.sources': async (_args, ctx) => ({ ...(await powerReadings((await ready(ctx)).sources)), said: 'What the Power tab reads.' }),
  'power.model': async (args, ctx) => {
    if (!isRec(args.input)) throw fail('invalid', 'The power model is asked with its input: { input: { slotsOn, pods?, vps?, steps?, spending?, accounts?, history?, setting? } }.');
    const model = powerModel(args.input as unknown as PowerInput);
    return { model, said: model.slots.why };
  },
  'power.usage.record': async (args, ctx) => {
    const use = isRec(args.use) ? args.use : args;
    try {
      const kept = await (await ready(ctx)).usage.record(use as any);
      return { kept, said: kept.timeOnly ? 'Kept: the time of the step (its CPU and memory were not measured).' : 'Kept: what the step used.' };
    } catch (e) {
      throw fail((e as { code?: string })?.code === 'invalid' ? 'invalid' : 'failed', e instanceof Error ? e.message : 'The measurement was not kept.');
    }
  },
  // every voice command of the Pods, Lessons and Website groups (commands/index.ts), once the app's parts are made
  ...Object.fromEntries(Object.entries(runpodCommandRuns()).map(([id, run]) => [id, (async (args, ctx) => {
    const p = await ready(ctx);
    let r: unknown;
    try { r = await run(args, ctx); } catch (e) { throw (await keyless(p, (e as { code?: unknown } | null)?.code)) ?? e; }
    if (r && typeof r === 'object' && (r as Rec).ok === false) { const k = await keyless(p, (r as Rec).code); if (k) throw k; }
    return r;
  }) as PluginRun])),
  ...Object.fromEntries(['connect.show', 'connect.save', 'connect.test', 'connect.replace', 'connect.remove', 'connect.limit', 'connect.close'].map((n) => [n, connectRun(n)])),
};

export const commands: PluginModule['commands'] = own;

/**
 * The idle stop: every minute, pods that sat idle longer than their tab allows are stopped. And the watcher: every
 * minute it looks at RunPod again (the strip, the badge, the warnings to his phone).
 */
export function start(ctx: PluginContext): void {
  const p = partsOf(ctx);
  void p.loaded.then(() => { clocks.add(p.pods.every()); clocks.add(p.watch.every(WATCH_EVERY_MS)); });
}

export function stop(): void {
  for (const off of clocks) { try { off(); } catch { /* already stopped */ } }
  clocks.clear();
  // whatever voice command is still running ends; nothing is handed to the voice commands any more
  for (const ctx of voiced) { try { resetPodVoice(ctx); resetWebsiteVoice(ctx); usePodParts(ctx, null); } catch { /* already gone */ } }
  voiced.clear();
  // the chat and the strip are not the app's any more: nothing of them is drawn from memory
  useClaudeTab(null);
  setStripMoney(null);
  // the Website's parts are the app's only while it runs
  useWebsite(null); useWindowControl(null); useHighlighter(null); usePanel(null);
}
