/**
 * The console's console-control@1 executor (framework/spec/CONSOLE-CONTROL.md): runs one command (open, state, press,
 * set, scroll, focus, search, list, plugin.enable, plugin.disable) through the target registry and answers with the
 * result plus a live state snapshot: the screen, its active tabs, the scroll of the main pane, the focused target and
 * any open dialog.
 *
 * Commands reach it over the console-command@1 relay (the console-commands plugin's stream: op `control`), so REST,
 * MCP, the CLI and voice all land here the same way. In the page it is `executeControl(rt, cmd)` and
 * `window.axfConsoleControl(cmd)` (the e2e tests and the devtools console).
 *
 * What the registry does not know yet (a tab of a screen that is not open, a row of a grid on another screen) is
 * reached by opening the screen the static inventory names for the address, then asking again.
 */
import type { AxfRuntime } from '../axf/core';
import {
  CONSOLE_CONTROL_FRAME, CONSOLE_CONTROL_WIRE, consoleControlFailure, normalizeConsoleControl, parseAddress,
  type ConsoleControlResult, type ScrollState,
} from '../axf/core/engines/console-control';
import { controlRegistry, readUiElements, runUiDriver, type UiDriveOutcome } from '../axf/react';
import { UI_DRIVER_FRAME } from '../axf/core/engines/ui-driver';
import { reportedDialog } from './dialogBacking';
import { inventoryViewLabel, inventoryViewOf } from './inventory';
import { loadedItemFor } from './search';
import { fixPrAddressOf } from '@console/axf/core/fix-pr.mjs';

/** The live state that comes back with every answer. */
export interface ControlStateSnapshot {
  screen: string;
  screenLabel: string;
  /** active tab of each tab row rendered on the screen: row address → tab value */
  tabs: Record<string, string>;
  scroll?: ScrollState;
  /** the address the last open / focus brought forward (null after the screen changed) */
  focused: string | null;
  /** the focused row or step, when the focused target is one */
  focusedRow: string | null;
  /** the open dialog; a dialog with a backing (dialogBacking.ts) is listed only while live data backs it */
  dialog?: string;
  /** read-only detail of the open dialog's backing (e.g. the pending approval id it shows) */
  dialogDetail?: Record<string, unknown>;
  targets: number;
  at: string;
}

export type ControlAnswer = ConsoleControlResult & { state: ControlStateSnapshot };

let focused: { address: string; view: string } | null = null;

const nextFrame = () => new Promise<void>((r) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 16)));
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** A frame, or 60 ms when no frame comes (a hidden tab gets none). */
const settle = () => Promise.race([nextFrame(), wait(60)]);

/** The screen, its tabs, its scroll and what is focused, read now. */
export function controlState(rt: AxfRuntime): ControlStateSnapshot {
  const snap = controlRegistry(rt).snapshot();
  const s = rt.getState();
  const tabs: Record<string, string> = {};
  for (const t of snap.targets) {
    if ((t.kind !== 'tab' && t.kind !== 'subtab') || t.virtual || t.value === undefined || typeof t.value !== 'string') continue;
    const leaf = t.address.slice(t.address.lastIndexOf('/') + 1);
    if (leaf.includes('=')) continue; // a single tab, not its row
    if (t.address.startsWith('view:') && !t.address.startsWith(`view:${s.view}/`)) continue;
    tabs[t.address] = t.value;
  }
  const f = focused && focused.view === s.view ? focused.address : null;
  let focusedRow: string | null = null;
  if (f) { try { const p = parseAddress(f); const leaf = p[p.length - 1]!; if (leaf.kind === 'row' || leaf.kind === 'step') focusedRow = f; } catch { /* keep null */ } }
  const dialog = reportedDialog(s.dialog?.id);
  return {
    screen: s.view, screenLabel: inventoryViewLabel(s.view), tabs, ...(snap.scroll ? { scroll: snap.scroll } : {}),
    focused: f, focusedRow, ...(dialog ? { dialog: dialog.id, ...(dialog.detail ? { dialogDetail: dialog.detail } : {}) } : {}), targets: snap.targets.length, at: new Date().toISOString(),
  };
}

/** The verbs that can open the address's screen first when it is not rendered. */
const OPENS_SCREEN = new Set(['open', 'focus', 'press', 'set', 'state', 'scroll', 'plugin.enable', 'plugin.disable']);

/**
 * Run one console-control@1 command. Never throws: a failure is an envelope (with `state` too, so the caller sees where
 * the console is).
 */
export async function executeControl(rt: AxfRuntime, raw: unknown): Promise<ControlAnswer> {
  if (isUiDriverCommand(raw)) return executeUiDriver(rt, raw);
  const reg = controlRegistry(rt);
  // fix-pr@1: `row:<build>/fix-pr:<n>` is the deep link of a build's fix PR; its address is row:<build>/step:fix-pr-<n>
  if (raw && typeof raw === 'object' && typeof (raw as { address?: unknown }).address === 'string') raw = { ...(raw as object), address: fixPrAddressOf((raw as { address: string }).address) };
  let cmd: ReturnType<typeof normalizeConsoleControl>;
  try { cmd = normalizeConsoleControl(raw); } catch {
    const r = await reg.run(raw); // the registry's own envelope for an invalid command
    return { ...r, state: controlState(rt) } as ControlAnswer;
  }
  let res = await reg.run(cmd);
  // loaded but not rendered (a build on another tab, a folded group): the item opens itself, then ask again
  if (!res.ok && res.code === CONSOLE_CONTROL_WIRE.NOT_FOUND && cmd.address && OPENS_SCREEN.has(cmd.verb)) {
    const item = loadedItemFor(cmd.address);
    if (item?.open) {
      try { await item.open(); } catch { /* the retry answers */ }
      for (const ms of [150, 400, 900]) { await nextFrame(); await wait(ms); res = await reg.run(cmd); if (res.ok || res.code !== CONSOLE_CONTROL_WIRE.NOT_FOUND) break; }
    }
  }
  // not rendered yet: open the screen the inventory names, let it render, ask again (once)
  if (!res.ok && res.code === CONSOLE_CONTROL_WIRE.NOT_FOUND && cmd.address && OPENS_SCREEN.has(cmd.verb)) {
    const view = inventoryViewOf(cmd.address);
    if (view && view !== rt.getState().view) {
      rt.navigate(view);
      await nextFrame(); await nextFrame(); await wait(150);
      res = await reg.run(cmd);
      if (!res.ok && res.code === CONSOLE_CONTROL_WIRE.NOT_FOUND) { await wait(400); res = await reg.run(cmd); }
    }
  }
  // a screen, tab or panel has no focus of its own: bringing it into focus is opening it (with the highlight)
  if (!res.ok && res.code === CONSOLE_CONTROL_WIRE.NOT_IMPLEMENTED && cmd.verb === 'focus' && cmd.address) {
    const { options: _o, ...rest } = cmd; const opened = await executeControl(rt, { ...rest, verb: 'open' });
    if (opened.ok) { const o = opened as unknown as Record<string, unknown>; return { ...opened, verb: 'focus', focused: o.opened } as unknown as ControlAnswer; }
  }
  if (res.ok && (cmd.verb === 'focus' || cmd.verb === 'open') && typeof res.address === 'string') {
    focused = { address: String((res as { focused?: string; opened?: string }).focused ?? (res as { opened?: string }).opened ?? res.address), view: rt.getState().view };
  }
  // A command that changed something: let the change render before the snapshot, or the answer reports the tab (or
  // value) from before it (found by the console suite). A frame or 60 ms, whichever comes first: a hidden tab gets no
  // animation frames and must still answer.
  if (res.ok && cmd.verb !== 'state' && cmd.verb !== 'search' && cmd.verb !== 'list') { await settle(); await settle(); }
  return withState(rt, res);
}

/* ------------------------------------------------------------------ the UI driver (ui-driver@1) on the same relay */

/** The verbs of the UI driver, plus `elements` (the ui-elements@1 snapshot alone). */
export const UI_DRIVER_RELAY_VERBS = ['find', 'click', 'type', 'toggle', 'pick', 'scroll', 'open-menu', 'elements'] as const;

/** A relay command for the UI driver: it carries the ui-driver@1 frame (console-control commands carry their own). */
export function isUiDriverCommand(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === 'object' && (raw as { $axf?: unknown }).$axf === UI_DRIVER_FRAME;
}

/**
 * Run a ui-driver@1 command in this console: `elements` answers the snapshot (optionally narrowed by `in` / `role`),
 * every other verb goes to the driver (collect, plan, act like a person). The answer carries the live state like
 * every console-control answer. Never throws.
 */
export async function executeUiDriver(rt: AxfRuntime, raw: Record<string, unknown>): Promise<ControlAnswer> {
  const { $axf: _frame, ...cmd } = raw;
  if (cmd.verb === 'elements') {
    const snap = readUiElements(rt);
    const scope = typeof cmd.in === 'string' ? cmd.in.toLowerCase() : '';
    const role = typeof cmd.role === 'string' ? cmd.role.toLowerCase() : '';
    const elements = snap.elements.filter((e) => (!scope || e.scope === scope || (e.scopeLabel ?? '').toLowerCase().includes(scope)) && (!role || e.role === role));
    return { $axf: UI_DRIVER_FRAME, ok: true, verb: 'elements', elements: { ...snap, elements }, count: elements.length, state: controlState(rt) } as unknown as ControlAnswer;
  }
  let out: UiDriveOutcome;
  try { out = await runUiDriver(rt, cmd); } catch (e) { out = { ...consoleControlFailure(CONSOLE_CONTROL_WIRE.UNEXPECTED, String((e as Error)?.message ?? e)), $axf: UI_DRIVER_FRAME } as unknown as UiDriveOutcome; }
  if (out.ok && cmd.verb !== 'find') { await settle(); await settle(); }
  return { ...out, state: controlState(rt) } as unknown as ControlAnswer;
}

/**
 * Attach the live snapshot. A `state <address>` answer carries the target's own state (value, disabled, can…): it is
 * kept, merged over the snapshot and also under `target`, so the caller gets both the target and where the console is.
 */
function withState(rt: AxfRuntime, res: ConsoleControlResult): ControlAnswer {
  const live = controlState(rt);
  const own = (res as { state?: unknown }).state;
  if (res.ok && own && typeof own === 'object' && typeof (own as { address?: unknown }).address === 'string') {
    return { ...res, state: { ...live, ...(own as Record<string, unknown>), target: own } } as unknown as ControlAnswer;
  }
  return { ...res, state: live } as ControlAnswer;
}

/** A short line for a toast or a spoken answer. */
export function describeAnswer(a: ControlAnswer): string {
  if (!a.ok) return a.message;
  const r = a as unknown as Record<string, unknown>;
  if (r.$axf === UI_DRIVER_FRAME) {
    const name = (r.element as { name?: string } | undefined)?.name ?? '';
    const ch = r.changes as { screenChanged?: boolean; screen?: string; dialogOpened?: string } | undefined;
    const after = ch?.dialogOpened ? ` (${ch.dialogOpened} opened)` : ch?.screenChanged ? ` (now on ${ch.screen})` : '';
    switch (String(r.verb)) {
      case 'find': return `${String(r.count ?? 0)} found`;
      case 'elements': return `${String(r.count ?? 0)} elements on screen`;
      case 'click': return `clicked ${name}${after}`;
      case 'type': return `typed into ${name}`;
      case 'toggle': return r.changed === false ? `${name} was already so` : `turned ${name} ${(ch as { state?: { checked?: boolean } } | undefined)?.state?.checked === false ? 'off' : 'on'}`;
      case 'pick': return r.changed === false ? `${name} was already set` : `picked ${String((r.action as { option?: string } | undefined)?.option ?? '')} in ${name}`;
      case 'scroll': return `scrolled ${name}`.trim();
      case 'open-menu': return `opened the menu of ${name}${(r.menu as { items?: string[] } | undefined)?.items?.length ? `: ${(r.menu as { items: string[] }).items.join(', ')}` : ''}`;
      default: return String(r.verb);
    }
  }
  switch (a.verb) {
    case 'open': return `opened ${String(r.opened ?? a.address ?? '')}`;
    case 'focus': return `focused ${String(r.focused ?? a.address ?? '')}`;
    case 'press': return `pressed ${String(r.pressed ?? a.address ?? '')}`;
    case 'set': return `set ${a.address ?? ''} to ${JSON.stringify(r.value)}`;
    case 'scroll': { const s = r.scroll as ScrollState | undefined; return s ? `scrolled to ${Math.round(s.fraction * 100)}%` : 'scrolled'; }
    case 'search': return `${(r.hits as unknown[] | undefined)?.length ?? 0} hits`;
    case 'plugin.enable': case 'plugin.disable': return `${String(r.plugin ?? a.address)} ${r.enabled ? 'on' : 'off'}`;
    default: return `${a.verb} ${a.address ?? ''}`.trim();
  }
}

/** Expose the executor on the page (tests, devtools). Returns a remover. */
export function installControlExecutor(rt: AxfRuntime): () => void {
  if (typeof window === 'undefined') return () => {};
  const w = window as unknown as { axfConsoleControl?: (cmd: unknown) => Promise<ControlAnswer>; axfConsoleControlState?: () => ControlStateSnapshot };
  w.axfConsoleControl = (cmd) => executeControl(rt, cmd);
  (w as { axfUiDriver?: (cmd: Record<string, unknown>) => Promise<ControlAnswer> }).axfUiDriver = (cmd) => executeUiDriver(rt, { ...cmd, $axf: UI_DRIVER_FRAME });
  w.axfConsoleControlState = () => controlState(rt);
  const off = rt.subscribe(() => { if (focused && focused.view !== rt.getState().view) focused = null; });
  return () => { off(); delete w.axfConsoleControl; delete w.axfConsoleControlState; delete (w as { axfUiDriver?: unknown }).axfUiDriver; };
}

/** A failure envelope with state, for a relay message that could not be run at all. */
export function controlFailureWithState(rt: AxfRuntime, code: string, message: string): ControlAnswer {
  return { ...consoleControlFailure(code, message), $axf: CONSOLE_CONTROL_FRAME, state: controlState(rt) } as ControlAnswer;
}
