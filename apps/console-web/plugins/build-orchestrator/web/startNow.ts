/*
 * Start now (start-now@1; Brett, Nov 28 2026: "have the dispatcher off and be able to send them through manually.
 * Context menu or something"). The console side of pipeline.mjs startNow(): one client for POST start and GET
 * start/status (the same routes as the MCP plugin commands pipeline-start / pipeline-start-status, `pipeline.mjs
 * start` and `axf builds start`), the rows marked for one tap (multi-select), the menu item, the console actions and
 * their control@1 targets.
 *
 *   build.start:<id | words>[,<id | words>…]   start builds by hand: an id, a number, or a spoken name ("the icon
 *                                              build"), resolved by matchBuild against the builds the table shows.
 *                                              The voice phrase "start the X build" lands here
 *   build.start-rows:<id>                      the menu item: the row tapped, or every marked row when it is one of them
 *   build.start-status[:<id | words>]          the state read: a build's last start by hand, or the line that waits
 *   build.start-mark:<id>[,<id>…] | clear      mark rows for one Start now (what Ctrl / Cmd-click does)
 */
import { useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core/runtime';
import type { MenuEntry } from '@console/axf/core/engines/windows';
import { controlRegistry } from '@console/axf/react/controlTargets';
import * as consoleApi from '@console/api';
import { canStartRow, matchBuild, normPlace, parseStartArg, startLabel, startLine, startTone, tapTargets, MENU_PLACES, type MenuPlace, type StartAnswer, type StartLine, type StartRowLike, type StartStatus } from './start-now-core.mjs';

export { matchBuild };
export const START_ACTION = 'build.start';
const T = 'Start now';
type Api = { call: <R>(path: string) => Promise<R>; post: <R>(path: string, body: unknown) => Promise<R> };

export function startApi(api: Api) {
  return {
    start: (ids: string[]) => api.post<StartAnswer>('start', { ids }),
    status: (id = '') => api.call<StartStatus | StartLine>(`start/status${id ? `?id=${encodeURIComponent(id)}` : ''}`),
  };
}

/* ---------------------------------------------------------------- the rows marked for one tap */

let marked: readonly string[] = [];
const subs = new Set<() => void>();
const setMarked = (next: string[]) => { marked = Object.freeze([...new Set(next)]); subs.forEach((f) => f()); };
/** Ctrl / Cmd-click on a build row: in or out of the set one Start now takes. */
export const toggleMarked = (id: string) => setMarked(marked.includes(id) ? marked.filter((x) => x !== id) : [...marked, id]);
export const clearMarked = () => { if (marked.length) setMarked([]); };
export const markedIds = () => marked;
/** The marked rows, live (the table outlines them). */
export function useMarked(): readonly string[] {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, markedIds, markedIds);
}

/* ---------------------------------------------------------------- the menu item */

/** One console-wide preference (local to the browser): every screen with build rows reads the same key. */
export const PLACE_KEY = 'start-now-menu';
/**
 * Where the item sits in a build row's menu (the three looks offered in UI Review):
 *   first   it leads the whole menu, above a separator (context-lead@1); the default
 *   group   inside a Build submenu, with the row's other build actions
 *   last    the last of the row's build actions, below a separator
 */
export const menuPlace = (): MenuPlace => normPlace(consoleApi.readLocal<string>(PLACE_KEY, 'first'));
export const setMenuPlace = (p: unknown): MenuPlace => { const v = normPlace(p); consoleApi.writeLocal(PLACE_KEY, v); return v; };
/** The context targets that carry a build id as their payload. */
export const BUILD_TARGETS: readonly string[] = ['axf-orchestrator-build', 'axf-build-item', 'axf-plan-feature'];

/** The Start now entries for a build row (multi-select aware: the words count the marked rows the tap takes). */
export function startNowItems(id: string): MenuEntry[] {
  const n = tapTargets(id, marked).length;
  const on = marked.includes(id);
  return [
    { id: 'build-start-now', label: startLabel(n), icon: 'play', action: `build.start-rows:${encodeURIComponent(id)}` },
    { id: 'build-start-mark', label: on ? 'Unmark' : marked.length ? `Mark to start together (${marked.length} marked)` : 'Mark to start together', icon: on ? 'x' : 'check', action: `build.start-mark-toggle:${encodeURIComponent(id)}` },
  ];
}
export const startNowItem = (id: string): MenuEntry => startNowItems(id)[0]!;

/** A build row's own entries with Start now placed (`first` is not placed here: it leads the menu, see leadStartNow). */
export function withStartNow(id: string, rest: MenuEntry[], place: MenuPlace = menuPlace()): MenuEntry[] {
  if (place === 'last') return [...rest, { id: 'build-start-now-sep', separator: true }, ...startNowItems(id)];
  if (place === 'group') { const [open, ...more] = rest; return [...(open ? [open] : []), { id: 'build-start-now-group', label: 'Build', icon: 'layers', items: [...startNowItems(id), { id: 'build-start-now-sep', separator: true }, ...more] }]; }
  return rest;
}
/** The entries that lead a build row's menu when the place is `first`. */
export const leadStartNow = (id: string, place: MenuPlace = menuPlace()): MenuEntry[] => (place === 'first' ? startNowItems(id) : []);

/* ---------------------------------------------------------------- actions and control@1 targets */

export interface StartNowDeps<R extends StartRowLike> {
  api: Api;
  /** The builds the table shows (GET /table), fresh when `force`. */
  loadRows: (force?: boolean) => Promise<R[]>;
  /** Bring a build forward on the orchestrator page. */
  open: (id: string) => void;
}

/** Registered last in the plugin's register(): the actions, then the control@1 targets. */
export function registerStartNow<R extends StartRowLike>(rt: AxfRuntime, { api, loadRows, open }: StartNowDeps<R>): void {
  const client = startApi(api);
  const fail = (e: unknown) => rt.toast((e as Error).message, 'danger', T);
  let last: StartAnswer | null = null;

  /** Start these builds (ids), say what happened, show the first one. */
  const run = async (ids: string[]): Promise<StartAnswer | null> => {
    if (!ids.length) { rt.toast('Say which build: build.start:<build id or name>.', 'warning', T); return null; }
    const res = await client.start(ids);
    last = res;
    rt.toast(startLine(res), startTone(res), T);
    clearMarked();
    void loadRows(true).catch(() => undefined);
    const shown = res.results.find((r) => r.state === 'started' || r.state === 'queued' || r.state === 'requested') ?? res.results[0];
    if (shown?.id) open(shown.id);
    return res;
  };
  /** Asks (ids or spoken names) → build ids; an ask that matches nothing or several builds is said, never guessed. */
  const resolve = async (asks: string[]): Promise<string[]> => {
    const rows = await loadRows();
    const ids: string[] = [];
    for (const ask of asks) {
      let m = matchBuild(ask, rows);
      if (!m.build && !m.ambiguous.length) m = matchBuild(ask, await loadRows(true)); // filed a moment ago
      if (m.build) ids.push(m.build.id); else rt.toast(m.why, 'warning', T);
    }
    return [...new Set(ids)];
  };

  rt.actions.register(START_ACTION, (args) => {
    const asks = parseStartArg(args.join(':'));
    if (!asks.length) { void run([...marked]).catch(fail); return; }
    void resolve(asks).then((ids) => (ids.length ? run(ids) : null)).catch(fail);
  }, { label: 'Start a build now by hand, whatever the dispatcher is set to ("start the icon build"; an id, a number or a name, several comma separated)', params: true });
  rt.actions.register('build.start-rows', (args) => {
    let id = args.join(':'); try { id = decodeURIComponent(id); } catch { /* as given */ }
    void run(tapTargets(id.trim(), marked)).catch(fail);
  }, { label: 'Start now: the build row tapped, or every marked row when it is one of them', params: true, searchable: false });
  rt.actions.register('build.start-status', (args) => {
    const asks = parseStartArg(args.join(':'));
    void (async () => {
      const ids = asks.length ? await resolve(asks.slice(0, 1)) : [];
      if (asks.length && !ids.length) return;
      const s = await client.status(ids[0] ?? '');
      if ('items' in s) { rt.toast(s.line.length ? `Waiting for their start by hand: ${s.line.join(', ')}.` : s.items.length ? `Nothing waits. Last: ${s.items.slice(0, 3).map((x) => `${x.id} ${x.start?.state ?? ''}`).join(', ')}.` : 'No build was started by hand lately.', 'info', T); return; }
      rt.toast(`${s.id}: ${s.label}. ${s.start ? `Last start by hand: ${s.start.state}${s.start.why ? ` (${s.start.why})` : ''}, asked by ${s.start.by || 'someone'}.` : 'Never started by hand.'} ${s.canStart ? 'It can be started now.' : `It cannot be started: ${s.why}.`}`, 'info', T);
      open(s.id);
    })().catch(fail);
  }, { label: 'Start now: did a build start (its last start by hand), or which builds still wait', params: true });
  rt.actions.register('build.start-mark', (args) => {
    const asks = parseStartArg(args.join(':'));
    if (!asks.length || asks[0] === 'clear') { clearMarked(); return; }
    void resolve(asks).then((ids) => { setMarked([...marked, ...ids]); rt.toast(`${marked.length} build${marked.length === 1 ? '' : 's'} marked: Start now takes ${marked.length === 1 ? 'it' : 'them all'}.`, 'info', T); }).catch(fail);
  }, { label: 'Start now: mark build rows for one start (ids or names, comma separated; "clear" unmarks)', params: true, searchable: false });

  rt.actions.register('build.start-mark-toggle', (args) => { let id = args.join(':'); try { id = decodeURIComponent(id); } catch { /* as given */ } if (id.trim()) toggleMarked(id.trim()); }, { label: 'Start now: mark or unmark one build row', params: true, searchable: false });

  // control@1 (registered last): the Start now button of the builds table and where its menu item sits
  const reg = controlRegistry(rt);
  reg.register({
    address: 'view:build-orchestrator/button:start-now', kind: 'button', label: 'Start now', icon: 'play',
    detail: 'Start the marked build rows by hand (press with a value = build ids or names, comma separated)',
    keywords: ['start', 'start now', 'launch', 'by hand', 'manual', 'dispatcher off', 'build'],
    open: () => { rt.navigate('build-orchestrator'); },
    get: () => ({ marked: [...marked], last: last ? { at: Date.now(), started: last.started, queued: last.queued, refused: last.refused } : null }),
    invoke: async (value?: unknown) => {
      const asks = typeof value === 'string' ? parseStartArg(value) : Array.isArray(value) ? value.map(String) : [];
      const ids = asks.length ? await resolve(asks) : [...marked];
      if (!ids.length) throw new Error('Name a build (value = its id or name), or mark rows first.');
      const res = await run(ids);
      return res ? { started: res.started, queued: res.queued, refused: res.refused, say: res.say } : null;
    },
  });
  reg.register({
    address: 'setting:build-orchestrator.start-now.menu', kind: 'setting', label: 'Start now: place in the build menu', keywords: ['start now', 'context menu', 'menu', ...MENU_PLACES],
    detail: 'first (top of the menu), group (inside Build) or last',
    get: () => menuPlace(), set: (v: unknown) => setMenuPlace(v),
  });
}

/** Can this row be started by hand (anything not landed or archived)? The menu shows the item only then. */
export const rowCanStart = canStartRow;
