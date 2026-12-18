/**
 * Status animations, the client other plugins import (capability `axf.status-animations@1`). It has no imports, so a
 * plugin can copy or import it without pulling this plugin's code in, and every function answers "nothing" while the
 * plugin is uninstalled or off: no attributes (nothing animates), no menu items (no stale or dead entries), no jumps.
 *
 *   import { animAttrs, animItems, animPageItems, onAnimations, ensureAnimations, statusKey } from '<this file>';
 *   <span {...animAttrs(statusKey('build', item.status), 'badge')}>…</span>       // a badge animates per its settings
 *   [...ownItems, ...animItems(statusKey('step', s.status))]                     // "Animation settings" on a row's menu
 *   [...pageMenu, ...animPageItems()]                                             // "Animations…" on the page's menu
 *   useEffect(() => onAnimations(rerender), [])                                   // re-read when it loads, changes or goes
 *
 * Status keys are `<group>:<status>`: `build:building`, `step:running`. A surface is `badge`, `dialog` (slots dialog
 * rows) or `grid` (grid rows). `registerJump` tells the plugin where a status shows, so its "Show where it plays" menu
 * can take Brett there; `declareStatuses` names statuses its defaults don't know yet (each gets its own animation).
 */
export const SERVICE = 'axf.status-animations@1';
export const CHANGE_EVENT = 'axf:status-animations';
export type AnimSurface = 'badge' | 'dialog' | 'grid';
export interface AnimMenuItem { id: string; label?: string; icon?: string; action?: string; items?: AnimMenuItem[]; separator?: boolean }
export interface AnimJump { id: string; label: string; jump: (status: string) => void }
export interface AnimStatusInfo { id: string; label: string; group: string; on: boolean; summary: string }
export interface StatusAnimationsService {
  version: 1;
  /** every status the plugin animates, with whether it is on and a one-line summary */
  statuses(): AnimStatusInfo[];
  /** the attributes that make an element animate as `status` on `surface` */
  attrs(status: string, surface: AnimSurface): Record<string, string>;
  /** this plugin's items for a menu opened on one status (a badge, a slots-dialog row, a grid row) */
  items(status: string): AnimMenuItem[];
  /** this plugin's items for a page's own menu (its app / nav / page menu) */
  pageItems(): AnimMenuItem[];
  /** open the settings, at one status (expanded and in focus) when given */
  open(status?: string): void;
  registerJump(j: AnimJump): () => void;
  declareStatuses(list: { id: string; label?: string; group?: string; tone?: string }[]): void;
}

type Rt = { actions: { get(id: string): unknown }; dispatch(spec: string): boolean };
const services = () => (globalThis as { __axfWebServices?: Record<string, unknown> }).__axfWebServices;

/** The live service, or null while the plugin is not loaded, off or uninstalled. */
export function animService(): StatusAnimationsService | null {
  const s = services()?.[SERVICE] as StatusAnimationsService | undefined;
  return s && s.version === 1 ? s : null;
}

export const statusKey = (group: 'build' | 'step' | string, status: string) => `${group}:${status}`;
export const animAttrs = (status: string, surface: AnimSurface): Record<string, string> => animService()?.attrs(status, surface) ?? {};
export const animItems = (status: string): AnimMenuItem[] => animService()?.items(status) ?? [];
export const animPageItems = (): AnimMenuItem[] => animService()?.pageItems() ?? [];

/** Runs `fn` whenever the animations load, change or go away. Returns the unsubscribe. */
export function onAnimations(fn: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(CHANGE_EVENT, fn);
  return () => window.removeEventListener(CHANGE_EVENT, fn);
}

/**
 * Loads the plugin when it is installed and on but not loaded yet (the console loads plugins lazily): its load action
 * is there from the plugin's cached shape. Not installed or off = nothing happens and nothing is shown.
 */
export function ensureAnimations(rt: Rt): void {
  if (animService() || !rt.actions.get('status-animations.load')) return;
  rt.dispatch('status-animations.load');
}
