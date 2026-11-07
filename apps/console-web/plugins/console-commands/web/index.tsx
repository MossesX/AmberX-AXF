/**
 * Console commands (web part). Every open console tab announces itself to the console server with its catalog (its own
 * search index: screens, settings tabs and sub-tabs, dialogs, actions — plugins' too), keeps a stream open, and runs the
 * console-command@1 messages it gets through its own runtime: screens through `rt.search.focus` (so a screen a host or a
 * placement owns opens where it should), settings through `settings.open:<tab>`, dialogs through `rt.openDialog`,
 * actions through `rt.dispatch` (which checks the action's own `requires` against the signed-in role). Then it acks
 * what it did. Brett's open console goes where a Claude session says, and nothing else on the page changes.
 *
 * Console wake (Nov 3 2026): a command that found no open console waits on the server and arrives when this tab says
 * hello; a tab opened by AmberX carries `?axf-cmd=<id>` and asks for that one first. A command is run once per tab even
 * if it arrives twice (reconnects), and the tab only says goodbye when the page really goes away (not when React
 * re-renders it, which used to make the server drop the console for a moment and lose a command).
 *
 * Staying reachable (console-commands-reliable, Nov 11 2026): the tab beats every 15 s and on every wake (visible,
 * focus, back online, shown again from the back/forward cache); a wake also reopens the stream when it has been quiet
 * (a laptop that slept, a phone that changed networks), and a stream silent for 45 s is dropped and reopened. A beat the
 * server answers with `hello: true` (it restarted) sends the catalog again at once. A command that reaches a tab long
 * after it was sent (the tab was asleep and the server moved on) is skipped, not run twice. A screen command can carry
 * `focus` (a tab or an item); the screen's own `<screen>.focus:<focus>` action brings it forward.
 *
 * Straight to the screen (console-open-no-reload, Nov 23 2026): inside the Android console app the page keeps running
 * while the overlay is folded, but its timers are throttled there, so the 15 s beat stopped, the server took the console
 * for closed and woke the phone, and the wake reloaded the page to its home screen. Now the beat also rides on the
 * stream (every chunk the server sends, its keep-alive included, is a reason to beat, and network events are not
 * throttled); a page the app hides brings itself to the front after it ran a command (no reload); every page load has
 * an id (`page`), so the server tells a reloaded page from the one before it; a wake link the app hands to the running
 * page (`axf-deep-link`) picks its queued command without a reload; and the catalog goes up as soon as it changes (a
 * plugin's screens arrive after the first hello) or the server asks for it.
 *
 * Screenshots (op `screenshot`): the tab captures what it shows (the whole viewport, or the element a console-control@1
 * address or a CSS selector names) with ./capture, uploads the PNG to the server, then acks with the screen state
 * (screen, tabs, dialog, selection, scroll), so a Claude session sees what Brett sees. It tells the server it is working
 * on it first (a capture takes seconds), works in a background tab too, and always answers within CAPTURE_TIMEOUT_MS.
 *
 * Settings → Plugins → Console commands: on / off for this console, a toast per command, waking through the phone, how long
 * a command waits, the browser the phone opens, the open consoles, waiting and last commands.
 */
import { useEffect, useState } from 'react';
import { Button, Container, Note, SelectField, Switch, useRuntime, type AxfWebLibrary } from '@console/axf/react';
import type { AxfRuntime } from '@console/axf/core';
import { followSse, sseJson } from '@console/axf/core/sse';
import { pluginFetch } from '@console/plugins';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { executeControl, describeAnswer, controlState } from '@console/control/executor';
import { controlRegistry } from '@console/axf/react';
import { REFRESH_PARAM, savePlaceNow, stripRefreshParam } from '@console/place/keepPlace';
import { CAPTURE_TIMEOUT_MS, capturePage, painted, within } from './capture';
import { appMenu } from './menu';
import './console-commands.css';
import { CONSOLE_FIELD_TYPES, CONSOLE_HEARTBEAT_MS, consoleCatalogFrom, consoleFieldValue, consoleMessageErrors, consoleMessageLate, consoleShotState, type ConsoleHere, type ConsoleMessage } from '@console/axf/core/engines/console-commands.mjs';

const FOLDER = 'console-commands';
const ID = 'ai.amberx.axf.console.console-commands';
const KEYS = { on: 'console-commands.enabled', toast: 'console-commands.toast' } as const;
const HEARTBEAT_MS = CONSOLE_HEARTBEAT_MS;
/** The server sends a keep-alive every 15 s: nothing for this long = the stream is dead without saying so. */
const STREAM_IDLE_MS = 45_000;
/** On a wake, a stream quiet for longer than this is reopened at once rather than trusted. */
const WAKE_REOPEN_MS = 20_000;
/** While the page settles, how soon after a change its catalog is looked at again (and sent when it differs). */
const CATALOG_RECHECK_MS = 1_000;
/** How long a page counts as settling: its plugins arrive one by one after the first paint. */
const CATALOG_SETTLE_MS = 60_000;
/** The commands after which a console its app hides comes to the front. */
const SURFACING: readonly string[] = ['open', 'home', 'back'];

/** This tab's id (one per browser tab, kept across reloads of the tab). */
function clientId(): string {
  const k = 'axf.console-commands.client';
  try {
    const v = sessionStorage.getItem(k);
    if (v) return v;
    const n = `cc-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
    sessionStorage.setItem(k, n);
    return n;
  } catch { return `cc-${Math.random().toString(36).slice(2, 12)}`; }
}

/** This page load: a reload of the tab keeps the client id and gets a new one of these. */
const PAGE_ID = `pg-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;

/** The Android console app around this page (apps/console-droid), read loosely: the plugin also runs where the console's typing isn't. */
interface ShellHost { overlay?: (verb: string) => string; overlayState?: () => string }
const shellHost = (): ShellHost | undefined => (typeof window !== 'undefined' ? (window as unknown as { axfNativeHost?: ShellHost }).axfNativeHost : undefined);
const SHELL = 'console-droid';

/** What the app last said about its own screen (`app` event: `{ visible }`); null until it has said anything. */
let appVisible: boolean | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('axf-native', (e) => {
    const d = (e as CustomEvent<{ type?: string; data?: { visible?: unknown } }>).detail;
    if (d?.type === 'app' && typeof d.data?.visible === 'boolean') appVisible = d.data.visible;
  });
}

/**
 * Is nothing showing this page? The page says so itself (`visibilityState`); the app's word counts too, in case a
 * WebView outside any window still reports itself visible: its screen is not in front and its overlay is not expanded.
 */
function shellHidden(host: ShellHost): boolean {
  if (document.visibilityState !== 'visible') return true;
  if (appVisible !== false) return false;
  try { return (JSON.parse(host.overlayState?.() ?? '{}') as { overlay?: { state?: string } }).overlay?.state !== 'expanded'; } catch { return false; }
}

/**
 * Inside the console app with nothing showing the page (the overlay is folded, another app is in front): ask the app to
 * show it, so a command that moved the console is seen. The page stays as it is: no reload. → asked.
 */
function surface(): boolean {
  const host = shellHost();
  if (!host?.overlay || !shellHidden(host)) return false;
  try { host.overlay('expand'); return true; } catch { return false; }
}

/** Calls `onChunk` for every chunk of a streamed response (the server's keep-alive comments too). */
function tapped(r: Response, onChunk: () => void): Response {
  if (!r.ok || !r.body || typeof TransformStream !== 'function') return r;
  const body = r.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, c) { onChunk(); c.enqueue(chunk); } }));
  return new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
}

/** The queued command a link names (`?axf-cmd=<id>`; `search` is the palette's deep link, not a command). */
function commandOf(href: string): string {
  try {
    const id = new URL(href).searchParams.get('axf-cmd') ?? '';
    return id !== 'search' && /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : '';
  } catch { return ''; }
}

/** Commands this tab already ran (id → its ack), so one that arrives again after a reconnect isn't run twice. */
const DONE_KEY = 'axf.console-commands.done';
function doneOf(id: string): [boolean, string] | null {
  try { const v = (JSON.parse(sessionStorage.getItem(DONE_KEY) ?? '{}') as Record<string, [boolean, string]>)[id]; return v ?? null; } catch { return null; }
}
function markDone(id: string, res: [boolean, string]) {
  try {
    const all = JSON.parse(sessionStorage.getItem(DONE_KEY) ?? '{}') as Record<string, [boolean, string]>;
    all[id] = res;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete all[k];
    sessionStorage.setItem(DONE_KEY, JSON.stringify(all));
  } catch { /* storage unavailable: the server still delivers each queued command once */ }
}

/** The queued command this page was opened for (AmberX opens `…/?axf-cmd=<id>`); taken off the address once read. */
function pickedCommand(): string {
  try {
    const u = new URL(window.location.href);
    const id = u.searchParams.get('axf-cmd') ?? '';
    if (!id || id === 'search') return ''; // ?axf-cmd=search&q= is the console's search palette deep link, not a queued command
    u.searchParams.delete('axf-cmd');
    window.history.replaceState(window.history.state, '', u.toString());
    return commandOf(`${u.origin}/?axf-cmd=${encodeURIComponent(id)}`);
  } catch { return ''; }
}

/** Who the toast names: the session's name when it gave one, else Amber. */
const who = (by?: string) => (by && !['mcp', 'console', 'unknown', 'cli'].includes(by) ? by : 'Amber');
/** "opened Terminal" → "opening Terminal" for a command that waited for this console. */
const ongoing = (msg: string) => msg.replace(/^opened /, 'opening ').replace(/^ran /, 'running ');

const device = () => (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 'phone' : 'desktop');
const post = (path: string, body: unknown, keepalive = false) => pluginFetch(FOLDER, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive });

/** Where this console is now: screen, dialog, settings tab, the open tab of each tab row and the selection. */
function hereOf(rt: AxfRuntime): ConsoleHere {
  const s = rt.getState();
  const here: ConsoleHere = { screen: s.view };
  try {
    const live = controlState(rt);
    if (Object.keys(live.tabs).length) here.tabs = live.tabs;
    const selection = live.focusedRow ?? live.focused;
    if (selection) here.selection = selection;
  } catch { /* the control registry is not installed yet */ }
  const label = rt.search.entries().find((e) => e.kind === 'view' && (e.focus as { view?: string }).view === s.view)?.label;
  if (label) here.screenLabel = label;
  if (s.dialog) here.dialog = s.dialog.id;
  if (s.view === 'settings') { const t = rt.settings.get('axf.settings.lastTab'); if (typeof t === 'string' && t) here.settings = t; }
  return here;
}

/**
 * Every single setting with a value, as a catalog `field` (key, tab, kind, current value, choices, range); secrets say
 * they are secret and never send their value.
 */
function fieldsOf(rt: AxfRuntime) {
  const out: { kind: 'field'; label: string; detail: string; icon?: string; keywords: string[]; requires?: string; focus: { tab: string; key: string }; field: Record<string, unknown> }[] = [];
  for (const tab of rt.settings.listTabs()) {
    for (const g of rt.settings.groupsIn(tab.id)) {
      for (const spec of g.settings) {
        if (!CONSOLE_FIELD_TYPES.includes(spec.kind)) continue;
        const secret = spec.kind === 'secret';
        out.push({
          kind: 'field', label: spec.label, detail: `Settings › ${tab.label} › ${g.label}`, icon: spec.icon, keywords: [spec.description ?? '', spec.key],
          ...(spec.requires ? { requires: spec.requires } : {}), focus: { tab: tab.id, key: spec.key },
          field: { type: spec.kind, ...(secret ? { secret: true } : { value: rt.settings.get(spec.key) }), ...(spec.options ? { options: spec.options } : {}), ...(spec.min !== undefined ? { min: spec.min } : {}), ...(spec.max !== undefined ? { max: spec.max } : {}) },
        });
      }
    }
  }
  return out;
}

/** What this console has: its search index's screens and dialogs, every settings tab (with its parent) and single setting, every action. */
function catalogOf(rt: AxfRuntime) {
  const tabs = rt.settings.listTabs().map((t) => ({ kind: 'settings-tab', label: t.label, icon: t.icon, keywords: [t.description ?? '', t.parent ? `${t.parent} sub-tab` : ''], parent: t.parent, focus: { kind: 'setting', tab: t.id } }));
  const entries = [...rt.search.entries().filter((e) => e.kind === 'view' || e.kind === 'dialog'), ...tabs, ...fieldsOf(rt)];
  return consoleCatalogFrom(entries, rt.actions.list(), { app: 'console-web', here: hereOf(rt) });
}

/** A short hash of a text (FNV-1a), to tell when field values changed. */
function hashText(t: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

/**
 * Reloads this page: soft is a plain reload; hard clears the page's caches and service workers first, then reloads
 * past the HTTP cache with a one-time query value (taken out of the address again once the page is back). Both save
 * the place (screen, tabs, selection, scroll) first and again right before the page goes, so the console comes back
 * where it was; the place is in sessionStorage, which a hard refresh leaves alone.
 */
async function reloadPage(rt: AxfRuntime, hard: boolean): Promise<void> {
  savePlaceNow(rt);
  if (hard) {
    try { await Promise.all((await caches.keys()).map((k) => caches.delete(k))); } catch { /* no Cache API here */ }
    try { await Promise.all((await navigator.serviceWorker.getRegistrations()).map((r) => r.unregister())); } catch { /* none */ }
    const u = new URL(location.href);
    u.searchParams.set(REFRESH_PARAM, Date.now().toString(36));
    savePlaceNow(rt); // clearing the caches took a moment: Brett may have scrolled
    location.replace(u.href);
    return;
  }
  location.reload();
}

/**
 * Capture what this console shows for a screenshot command and upload it. → [ok, what happened, the ack's result]. The
 * image goes up first, so the server holds it when the ack arrives.
 */
async function runScreenshot(rt: AxfRuntime, m: ConsoleMessage, client: string): Promise<[boolean, string, Record<string, unknown>]> {
  const errors = consoleMessageErrors(m);
  if (errors.length) return [false, errors.join('; '), {}];
  let el: Element | null = null;
  const what = m.address || m.selector || '';
  if (m.address) el = await controlRegistry(rt).elementFor(m.address);
  else if (m.selector) { try { el = document.querySelector(m.selector); } catch { return [false, `"${m.selector}" is not a CSS selector`, {}]; } }
  if (what && !el) return [false, `${what} is not on the screen`, { state: consoleShotState(controlState(rt), hereOf(rt)) }];
  // so a screen or dialog opened just before is painted (a background tab runs no frames: a short timer then)
  await painted();
  const shot = await capturePage(el, what || 'page');
  const up = await pluginFetch(FOLDER, `shot?client=${encodeURIComponent(client)}&id=${encodeURIComponent(m.id)}`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: shot.blob });
  if (!up.ok) return [false, `the screenshot could not be uploaded (${up.status})`, {}];
  const state = consoleShotState(controlState(rt), hereOf(rt), { capture: shot.capture, width: shot.width, height: shot.height, scale: shot.scale });
  return [true, `captured ${what || 'the screen'} (${shot.width}×${shot.height})`, { shot: true, width: shot.width, height: shot.height, scale: shot.scale, capture: shot.capture, state }];
}

/** Run one message; → [ok, what happened]. */
function runMessage(rt: AxfRuntime, m: ConsoleMessage, history: string[]): [boolean, string] {
  const errors = consoleMessageErrors(m);
  if (errors.length) return [false, errors.join('; ')];
  switch (m.op) {
    case 'open':
      if (m.kind === 'screen') {
        // a window that names itself a screen (the Terminal): the action that opens it (meta.screen)
        const win = rt.actions.list().find((a) => a.meta.screen === m.target && !a.meta.personOnly);
        if (win) return [rt.dispatch(win.id), `opened ${m.label ?? m.target}`];
        rt.search.focus({ id: `view:${m.target}`, kind: 'view', label: m.label ?? m.target!, focus: { kind: 'view', view: m.target! } });
        const opened = rt.getState().view === m.target || !!rt.getState().dialog;
        const label = m.label ?? m.target!;
        if (!m.focus) return [opened, `opened ${label}`];
        // the screen brings the tab or item forward itself (opens the tab, scrolls the row into view, expands, highlights)
        const act = `${m.target}.focus`;
        if (!rt.actions.list().some((a) => a.id === act)) return [opened, `opened ${label}; it has no way to focus "${m.focus}"`];
        const ran = rt.dispatch(`${act}:${encodeURIComponent(m.focus)}`);
        return [opened && ran, ran ? `opened ${label} on ${m.focus}` : `opened ${label}; focusing "${m.focus}" didn't run here`];
      }
      if (m.kind === 'dialog') { rt.openDialog(m.target!, m.arg ? { arg: m.arg } : undefined); return [true, `opened ${m.label ?? m.target}`]; }
      rt.search.focus({ id: `settings-tab:${m.target}`, kind: 'setting', label: m.label ?? m.target!, focus: { kind: 'setting', tab: m.target!, ...(m.anchor ? { anchor: m.anchor } : {}) } });
      return [true, `opened ${m.label ?? m.target} settings`];
    case 'run':
      // the catalog already leaves these out; a stale catalog or a crafted message stops here
      if (rt.actions.list().some((a) => a.meta.personOnly === true && a.id === m.spec!.split(':')[0])) return [false, `${m.label ?? m.spec} needs Brett's own tap`];
      if (m.spec!.startsWith('settings.set:')) {
        // say why a value is refused in the answer, not only in a toast on Brett's screen
        const [, key = '', ...rest] = m.spec!.split(':');
        const spec = rt.settings.spec(key);
        if (!spec) return [false, `there is no setting "${key}"`];
        if (spec.requires && !rt.can(spec.requires)) return [false, `changing ${spec.label} needs ${spec.requires}`];
        const v = consoleFieldValue(spec, rest.join(':'), rt.settings.get(key));
        if (v.error !== undefined) return [false, v.error];
        rt.settings.set(key, v.value as never);
        return [true, `set ${spec.label} to ${spec.kind === 'secret' ? '(hidden)' : JSON.stringify(v.value)}`];
      }
      return rt.dispatch(m.spec!) ? [true, `ran ${m.label ?? m.spec}`] : [false, `${m.label ?? m.spec} didn't run here (no handler, or this role can't)`];
    case 'close': {
      const open = rt.getState().dialog;
      if (!open) return [true, 'no dialog was open'];
      // a named dialog closes only when it is the one open (a placed copy's id ends with it)
      if (m.target && open.id !== m.target && !open.id.endsWith(`:${m.target}`)) return [true, `${m.label ?? m.target} wasn't open (${open.id} is), left it`];
      rt.closeDialog();
      return [true, `closed ${m.label ?? open.id}`];
    }
    case 'home': rt.navigate(rt.manifest.startView ?? 'home'); return [true, `went home (${rt.getState().view})`];
    case 'refresh': return [true, m.hard ? 'hard reloading (caches cleared), keeping the place' : 'reloading, keeping the place']; // after the ack: see reloadPage
    case 'back': {
      if (rt.getState().dialog) { rt.closeDialog(); return [true, 'closed the dialog']; }
      history.pop(); // the screen we're on
      const prev = history.pop();
      if (!prev) return [false, 'no screen before this one'];
      rt.navigate(prev);
      return [true, `back to ${prev}`];
    }
    default: return [false, 'unknown op'];
  }
}

/** Mounted once on the page (slot app.frame.cover), draws nothing. */
function ConsoleCommandsClient() {
  const rt = useRuntime();
  useEffect(() => stripRefreshParam(), []); // the page a hard refresh loaded: its one-time query value is done
  const [on, setOn] = useState(() => rt.settings.get(KEYS.on) !== false);
  useEffect(() => rt.settings.subscribe(() => setOn(rt.settings.get(KEYS.on) !== false)), [rt]);
  useEffect(() => {
    if (!on || typeof window === 'undefined') return;
    const id = clientId();
    // Inside a host (Molly) this console says so: app `molly/console-web`, and whether the host shows its frame now
    // (`front`), so a command for "the console Brett is using" comes here only while he can see it.
    const host = rt.embedded?.host ?? '';
    const app = host ? `${host}/console-web` : 'console-web';
    const where = () => ({ front: rt.inFront(), ...(host ? { host } : {}) });
    const history: string[] = [rt.getState().view];
    let catalogKey = '';
    let pick = pickedCommand();
    /** When this console last proved it is alive (a beat or a hello left). */
    let lastBeat = 0;
    /** A beat; the server answers `hello: true` when it holds no catalog for this tab (it restarted): say hello now. */
    const seen = (body: Record<string, unknown>): Promise<unknown> => {
      lastBeat = Date.now();
      return post('seen', { client: id, ...body }).then(async (r) => {
        const j = (await r.json().catch(() => ({}))) as { hello?: boolean };
        if (j.hello) { catalogKey = ''; await announce(document.visibilityState === 'visible' && rt.inFront()); }
      }).catch(() => undefined);
    };
    /** Say hello with the catalog when it changed (or `used`), else beat; `onlyNew`: nothing at all when it is the same. */
    const announce = (used = false, onlyNew = false): Promise<unknown> => {
      const catalog = catalogOf(rt);
      // values count: a changed setting re-sends the catalog so `get` reads what the screen shows
      const key = `${catalog.items.length}:${catalog.items.map((i) => i.id).join(',').length}:${hashText(JSON.stringify(catalog.items.filter((i) => i.kind === 'field').map((i) => i.value)))}`;
      if (key === catalogKey && !used && !pick) return onlyNew ? Promise.resolve() : seen({ here: catalog.here, ...where() });
      catalogKey = key;
      const body = { client: id, page: PAGE_ID, app, title: document.title, device: device(), ...(shellHost() ? { shell: SHELL } : {}), catalog, here: catalog.here, ...where(), used: used || !!pick, ...(pick ? { pick } : {}) };
      pick = '';
      lastBeat = Date.now();
      return post('hello', body).catch(() => undefined);
    };
    void announce(document.hasFocus());
    // The stream is the beat's second clock: a page nothing shows has its timers throttled (the console app's folded
    // overlay), but every chunk the server sends still arrives, so the console stays on the server's list.
    const onChunk = () => { if (Date.now() - lastBeat >= HEARTBEAT_MS - 2_000) void announce(false); };
    // A plugin's screens join the catalog after the first hello: send it as soon as it changes, not with the next beat.
    // Only while the page settles: later changes (a plugin switched on) go with the next beat, or when the server asks.
    let recheck: ReturnType<typeof setTimeout> | undefined;
    const mounted = Date.now();
    const offCatalog = rt.subscribe(() => {
      if (recheck || Date.now() - mounted > CATALOG_SETTLE_MS) return;
      recheck = setTimeout(() => { recheck = undefined; void announce(false, true); }, CATALOG_RECHECK_MS);
    });
    // The app handed a link to this page instead of loading it (a wake while the console is already up): its queued
    // command is asked for now.
    const onLink = (e: Event) => {
      const cmd = commandOf(String((e as CustomEvent<{ url?: string }>).detail?.url ?? ''));
      if (!cmd) return;
      pick = cmd;
      wake();
      void announce(true);
    };
    window.addEventListener('axf-deep-link', onLink);
    let lastView = rt.getState().view;
    const offState = rt.subscribe(() => {
      const v = rt.getState().view;
      if (v !== lastView) { lastView = v; if (history[history.length - 1] !== v) history.push(v); if (history.length > 50) history.shift(); void seen({ here: hereOf(rt) }); }
    });
    // Waking up (visible again, focused, back online, restored from the back/forward cache): beat now, and reopen a
    // stream that has been quiet, so the server can reach this tab before the next command.
    let stream: ReturnType<typeof followSse> | null = null;
    const wake = () => { if (stream && (!stream.open() || stream.idleMs() > WAKE_REOPEN_MS)) stream.reconnect(); };
    const used = () => { wake(); void seen({ here: hereOf(rt), ...where(), used: true }); };
    const onVisible = () => {
      if (document.visibilityState === 'visible') wake();
      if (rt.inFront()) used(); else void seen(where());
    };
    // the host showed or hid this console's frame (Molly switched apps): showing it means Brett is using it now
    const offFront = rt.onFront(onVisible);
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) { catalogKey = ''; wake(); void announce(rt.inFront()); } };
    window.addEventListener('focus', used);
    window.addEventListener('online', onVisible);
    window.addEventListener('pageshow', onShow);
    document.addEventListener('visibilitychange', onVisible);
    const beat = setInterval(() => void announce(false), HEARTBEAT_MS);
    // a setting changed (here or by a remote settings.set): send the catalog again soon, so a remote get reads the new value
    let soon: ReturnType<typeof setTimeout> | undefined;
    const offSettings = rt.settings.onAnyChange(() => { clearTimeout(soon); soon = setTimeout(() => void announce(false), 800); });
    // Only when the page really goes away (not into the back/forward cache, not a React re-render): a bye makes the
    // server stop sending here at once.
    const bye = (e: PageTransitionEvent) => { if (!e.persisted) void post('bye', { client: id, page: PAGE_ID }, true).catch(() => undefined); };
    window.addEventListener('pagehide', bye);
    stream = followSse(
      (signal) => pluginFetch(FOLDER, `stream?client=${encodeURIComponent(id)}&page=${PAGE_ID}`, { signal }).then((r) => tapped(r, onChunk)),
      (f) => {
        const m = sseJson<ConsoleMessage | { $axf: 'console-hello@1' }>(f);
        // the server restarted and lost this console's catalog: say hello again so commands resolve here
        if (m?.$axf === 'console-hello@1') { catalogKey = ''; void announce(document.visibilityState === 'visible'); return; }
        if (!m || !('id' in m) || !m.id) return;
        const again = doneOf(m.id);
        if (again) { void post('ack', { client: id, id: m.id, ok: again[0], message: again[1], here: hereOf(rt), ...(m.op === 'control' ? { repeated: true } : {}) }).catch(() => undefined); return; }
        // this tab was asleep when it was sent: the server has moved on (another console or a wake), so don't run it twice
        if (consoleMessageLate(m)) { markDone(m.id, [false, 'skipped: arrived too late']); void post('ack', { client: id, id: m.id, ok: false, skipped: true, message: 'arrived too late (the tab was asleep)', here: hereOf(rt) }).catch(() => undefined); return; }
        // inside a host, bring this console's frame to the front first, so Brett sees the command happen
        if (host && !rt.inFront()) rt.bringToFront(`${who(m.by)}: ${m.label ?? m.target ?? m.op}`);
        // a console-control@1 command: the executor answers with its result and the live state (screen, tabs, scroll, focus)
        if (m.op === 'control') {
          void executeControl(rt, m.command).then((answer) => {
            const line = describeAnswer(answer);
            markDone(m.id, [answer.ok, line]);
            if (answer.ok && answer.verb !== 'state' && answer.verb !== 'search' && answer.verb !== 'list' && rt.settings.get(KEYS.toast) !== false) rt.toast(`${who(m.by)}: ${line}`, 'info', 'Console control');
            const surfaced = answer.ok && (answer.verb === 'open' || answer.verb === 'focus') && surface();
            void post('ack', { client: id, id: m.id, ok: answer.ok, message: line, result: answer, here: hereOf(rt), ...where(), ...(surfaced ? { surfaced } : {}) }).catch(() => undefined);
          });
          return;
        }
        // a screenshot: capture, upload, then ack with the screen state (no toast: it changes nothing on screen)
        if (m.op === 'screenshot') {
          // say at once that this tab is on it: a capture takes seconds, and the server would try the next console
          void post('seen', { client: id, working: m.id }).catch(() => undefined);
          void within(runScreenshot(rt, m, id), CAPTURE_TIMEOUT_MS, 'the capture').catch((e: unknown) => [false, String((e as Error)?.message ?? e), {}] as [boolean, string, Record<string, unknown>]).then(([ok, line, result]) => {
            markDone(m.id, [ok, line]);
            void post('ack', { client: id, id: m.id, ok, message: line, result, here: hereOf(rt), ...where() }).catch(() => undefined);
          });
          return;
        }
        let res: [boolean, string];
        try { res = runMessage(rt, m, history); } catch (e) { res = [false, String((e as Error)?.message ?? e)]; }
        markDone(m.id, res);
        if (res[0] && rt.settings.get(KEYS.toast) !== false) rt.toast(`${who(m.by)}: ${m.delivery ? ongoing(res[1]) : res[1]}`, 'info', 'Console command');
        // a console the app hides comes to the front on what was opened (no reload)
        const surfaced = res[0] && SURFACING.includes(m.op) && surface();
        const acked = post('ack', { client: id, id: m.id, ok: res[0], message: res[1], here: hereOf(rt), ...where(), ...(surfaced ? { surfaced } : {}) }).catch(() => undefined);
        if (m.op === 'refresh' && res[0]) void acked.then(() => reloadPage(rt, m.hard === true)); // the caller hears first, then the page goes
      },
      // a deploy restarts the server: come back within seconds, not after a minute of back-off
      { maxDelayMs: 10_000, idleTimeoutMs: STREAM_IDLE_MS },
    );
    const stop = stream;
    return () => { stop(); offState(); offCatalog(); clearTimeout(recheck); window.removeEventListener('axf-deep-link', onLink); offFront(); offSettings(); clearTimeout(soon); clearInterval(beat); window.removeEventListener('focus', used); window.removeEventListener('online', onVisible); window.removeEventListener('pageshow', onShow); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('pagehide', bye); };
  }, [rt, on]);
  return null;
}

interface ClientRow { id: string; app?: string; front?: boolean; device: string; user: string; lastUsed: number; live: boolean; here: ConsoleHere; items: number }
interface RecentRow { at: string; by: string; target: string; path: string; action: string; ok: boolean; message: string; how?: string; delivered: { client: string; ok: boolean; message: string }[] }
interface QueueRow { id: string; state: string; at: string; expiresAt: string; path: string; action: string; by: string; wake: { sent: boolean; message: string } | null }
interface WakeSettings { wake: boolean; ttlS: number; browser: 'chrome' | 'default' }

const TTL_CHOICES = [30, 60, 120, 300, 600, 900].map((s) => ({ value: String(s), label: s < 60 ? `${s} seconds` : `${s / 60} minute${s === 60 ? '' : 's'}` }));

/** Settings → Plugins → Console commands: what happens when no console is open (kept on the console server). */
function WakePanel() {
  const [cfg, setCfg] = useState<WakeSettings | null>(null);
  const [owner, setOwner] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    pluginFetch(FOLDER, 'settings').then((r) => r.json()).then((j: { settings: WakeSettings; owner: boolean }) => { setCfg(j.settings); setOwner(j.owner); }, () => setErr('The Console commands server part is not answering.'));
  }, []);
  const save = (change: Partial<WakeSettings>) => post('settings', change).then((r) => r.json()).then((j: { settings?: WakeSettings; detail?: string }) => {
    if (j.settings) { setCfg(j.settings); setErr(''); } else setErr(j.detail ?? 'Not saved.');
  }, () => setErr('Not saved: the server part is not answering.'));
  if (!cfg) return err ? <Note tone="warning">{err}</Note> : <p className="axf-cc__muted">Loading…</p>;
  return (
    <div className="fx-stack">
      {err && <Note tone="warning">{err}</Note>}
      <Switch label="Wake the console through your phone when it's closed" checked={cfg.wake} disabled={!owner} onChange={(on) => void save({ wake: on })}
        hint="A command that finds no open console waits here; after a few seconds your paired phone (Phone Connect) opens the console so it runs." />
      <SelectField label="How long a command waits for a console" value={String(cfg.ttlS)} options={TTL_CHOICES}
        hint="After this it's dropped and never runs late." onChange={(v) => void save({ ttlS: Number(v) })} />
      <SelectField label="Browser the phone opens" value={cfg.browser} options={[{ value: 'chrome', label: 'Chrome (default browser when Chrome is missing)' }, { value: 'default', label: 'The phone\'s default browser' }]}
        onChange={(v) => void save({ browser: v as WakeSettings['browser'] })} />
      {!owner && <Note tone="info">Only the console's owner changes these.</Note>}
    </div>
  );
}

/** Settings → Plugins → Console commands: the open consoles and the last commands. */
function ConsolesPanel() {
  const [clients, setClients] = useState<ClientRow[] | null>(null);
  const [recent, setRecent] = useState<RecentRow[]>([]);
  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [err, setErr] = useState('');
  const load = () => Promise.all([
    pluginFetch(FOLDER, 'queue').then((r) => r.json()).then((j: { items?: QueueRow[] }) => setQueue(j.items ?? [])),
    pluginFetch(FOLDER, 'clients').then((r) => r.json()).then((j: { items?: ClientRow[] }) => setClients(j.items ?? [])),
    pluginFetch(FOLDER, 'recent').then((r) => r.json()).then((j: { items?: RecentRow[] }) => setRecent(j.items ?? [])),
  ]).then(() => setErr(''), () => setErr('The Console commands server part is not answering.'));
  useEffect(() => { void load(); }, []);
  const me = clientId();
  return (
    <div className="fx-stack">
      {err && <Note tone="warning">{err}</Note>}
      <Container title="Open consoles" icon="monitor">
        {clients === null ? <p className="axf-cc__muted">Loading…</p> : !clients.length ? <p className="axf-cc__muted">No console is open right now.</p> : (
          <ul className="axf-cc__list">
            {clients.map((c) => (
              <li key={c.id} className="axf-cc__row">
                <span className="axf-cc__id">{c.id}{c.id === me ? ' (this one)' : ''}</span>
                <span>{c.app && c.app !== 'console-web' ? `${c.app} · ` : ''}{c.device || 'browser'} · {c.here?.screenLabel ?? c.here?.screen ?? '—'}{c.front === false ? ' · hidden' : ''}</span>
                <span className="axf-cc__muted">{c.live ? 'open' : 'gone quiet'} · {c.lastUsed ? new Date(c.lastUsed).toLocaleTimeString() : 'not used yet'} · {c.items} items</span>
              </li>
            ))}
          </ul>
        )}
        <Button icon="refresh" onClick={() => void load()} data-help="cc-refresh">Refresh</Button>
      </Container>
      <Container title="Waiting commands" icon="clock">
        {!queue.length ? <p className="axf-cc__muted">Nothing is waiting. A command that finds no open console waits here until one opens.</p> : (
          <ul className="axf-cc__list">
            {queue.map((q) => (
              <li key={q.id} className="axf-cc__row">
                <span className="axf-cc__id">{q.state} · {q.action} {q.path}</span>
                <span className="axf-cc__muted">{q.by} · {new Date(q.at).toLocaleTimeString()} · {q.state === 'queued' ? `until ${new Date(q.expiresAt).toLocaleTimeString()}` : ''}{q.wake ? ` · ${q.wake.message}` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </Container>
      <Container title="Last commands" icon="list">
        {!recent.length ? <p className="axf-cc__muted">None yet. Ask Amber to open a screen, or run <code>axf console open plan studio</code>.</p> : (
          <ul className="axf-cc__list">
            {recent.map((r, i) => (
              <li key={`${r.at}-${i}`} className="axf-cc__row">
                <span className="axf-cc__id">{r.ok ? '✓' : '✗'} {r.action} {r.path}</span>
                <span className="axf-cc__muted">{r.by} · {new Date(r.at).toLocaleTimeString()}{r.how ? ` · ${r.how}` : ''} · {r.ok ? r.delivered.map((d) => `${d.client}: ${d.message}`).join(' · ') || 'sent' : r.message}</span>
              </li>
            ))}
          </ul>
        )}
      </Container>
      <Note tone="info">
        Claude sessions call <code>console_open</code>, <code>console_settings</code>, <code>console_dialog</code>, <code>console_action</code>, <code>console_back</code>, <code>console_where</code>, <code>console_list</code>, <code>console_clients</code> and <code>console_screenshot</code> (the console's MCP, also through axHub). REST: <code>POST /api/console/open</code> with <code>{'{"screen": "plan studio"}'}</code>. CLI: <code>axf console open plan studio</code>.
      </Note>
    </div>
  );
}

export const plugin: AxfWebLibrary = {
  id: ID,
  label: 'Console commands',
  version: '0.2.0',
  builtWith: { model: 'opus', builtAt: '2026-11-03' },
  appMenu,
  slots: { 'app.frame.cover': [{ id: 'console-commands.client', order: 99, render: () => <ConsoleCommandsClient /> }] },
  settingsTabs: [{ id: FOLDER, label: 'Console commands', icon: 'radio', order: 92, parent: 'plugins', description: 'Let Claude sessions open screens, dialogs and settings in this console' }],
  settings: [{
    id: 'console-commands.prefs', label: 'Console commands', icon: 'radio', tab: FOLDER, order: 10,
    description: 'When Brett tells Amber to load a screen, his open console goes there. Opening only navigates; an action that changes data keeps its own permission.',
    settings: [
      { key: KEYS.on, label: 'Let Claude sessions move this console', kind: 'toggle', default: true, scope: 'device', description: 'Off: this console stops listening; commands go to your other open consoles.' },
      { key: KEYS.toast, label: 'Show a note for each command', kind: 'toggle', default: true, scope: 'device', description: 'A short toast saying who opened what.' },
    ],
  }],
  settingsPanels: [
    { id: 'console-commands.wake', tab: FOLDER, title: 'When no console is open', icon: 'smartphone', order: 15, render: () => <WakePanel /> },
    { id: 'console-commands.consoles', tab: FOLDER, title: 'Open consoles and last commands', icon: 'monitor', order: 20, render: () => <ConsolesPanel /> },
    { id: 'console-commands.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
