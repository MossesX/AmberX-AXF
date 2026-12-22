/**
 * amberx-desktop@1: the AmberX desktop, the one screen the shell has of its own (build "AmberX shell", Dec 2026).
 *
 * The desktop shows a tile for every app installed on the shell. Everything else on screen belongs to an app or a
 * plugin. This file is the pure half: the arrangement document (the order of the tiles and which are hidden), the
 * model a port draws from it, and the commands the desktop has. It draws nothing and stores nothing: the shell keeps
 * the arrangement on axHub through its store (`amberx-shell.ts`), and a port renders the model with the framework's
 * controls and the skin.
 *
 * Every action of the desktop is a command (`DESKTOP_COMMANDS`) with an address and spoken phrases, so it runs by
 * voice, REST and MCP the same way it runs by a tap.
 *
 * Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

export const DESKTOP_FRAME = 'amberx-desktop@1';
/** The shell's own screen. It has no other. */
export const DESKTOP_SCREEN = 'amberx-desktop';
/** console-control@1 address of the desktop. */
export const DESKTOP_ADDRESS = `view:${DESKTOP_SCREEN}`;
/** Where the shell keeps the arrangement, relative to its part of the store. */
export const DESKTOP_DOC = 'desktop.json';

/** What the desktop needs to know of an installed app. */
export interface DesktopApp {
  id: string;
  label: string;
  /** an icon name of the icon set in use */
  icon?: string;
  /** apps show on the desktop; plugins belong to their app and do not */
  kind?: 'app' | 'plugin';
}

/** The saved arrangement: tile order and hidden tiles, by app id. */
export interface DesktopArrangement {
  $axf: typeof DESKTOP_FRAME;
  order: string[];
  hidden: string[];
}

export interface DesktopTile {
  id: string;
  label: string;
  icon: string;
  /** position among the visible tiles, from 0 */
  index: number;
  /** the command that opens it, and where it is addressed */
  command: string;
  address: string;
}

export interface DesktopModel {
  $axf: typeof DESKTOP_FRAME;
  screen: typeof DESKTOP_SCREEN;
  address: typeof DESKTOP_ADDRESS;
  tiles: DesktopTile[];
  /** installed apps whose tile is hidden, in arrangement order */
  hidden: Array<{ id: string; label: string }>;
  empty: boolean;
}

/** The icon of an app that names none. */
export const DESKTOP_DEFAULT_ICON = 'grid';

export const emptyArrangement = (): DesktopArrangement => ({ $axf: DESKTOP_FRAME, order: [], hidden: [] });

const ids = (v: unknown): string[] => {
  const out: string[] = [];
  for (const x of Array.isArray(v) ? v : []) if (typeof x === 'string' && x && !out.includes(x)) out.push(x);
  return out;
};

/** Any saved value as an arrangement: unknown shapes become an empty one, duplicates and non-ids are dropped. */
export function normalizeArrangement(raw: unknown): DesktopArrangement {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { $axf: DESKTOP_FRAME, order: ids(r.order), hidden: ids(r.hidden) };
}

/** What is wrong with a saved arrangement (empty = sound). */
export function arrangementProblems(raw: unknown): string[] {
  const out: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['an arrangement is an object'];
  const r = raw as Record<string, unknown>;
  if (r.$axf !== DESKTOP_FRAME) out.push(`$axf must be "${DESKTOP_FRAME}"`);
  for (const k of ['order', 'hidden'] as const) {
    const v = r[k];
    if (!Array.isArray(v)) { out.push(`${k} must be a list of app ids`); continue; }
    if (v.some((x) => typeof x !== 'string' || !x)) out.push(`${k} holds something that is not an app id`);
    if (new Set(v).size !== v.length) out.push(`${k} names an app twice`);
  }
  return out;
}

const shown = (apps: readonly DesktopApp[]) => apps.filter((a) => (a.kind ?? 'app') === 'app');

/** Every installed app's id in tile order: the saved order first, then apps the arrangement has not seen, by label. */
export function tileOrder(apps: readonly DesktopApp[], arrangement: DesktopArrangement): string[] {
  const have = new Map(shown(apps).map((a) => [a.id, a]));
  const first = arrangement.order.filter((id) => have.has(id));
  const rest = [...have.values()].filter((a) => !first.includes(a.id)).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  return [...first, ...rest.map((a) => a.id)];
}

/** The address of an app's tile on the desktop. */
export const tileAddress = (appId: string) => `${DESKTOP_ADDRESS}/button:${appId}`;

/** The desktop as a port draws it: one tile per installed app that is not hidden, in order. */
export function desktopModel(apps: readonly DesktopApp[], saved: unknown = null): DesktopModel {
  const arrangement = normalizeArrangement(saved);
  const by = new Map(shown(apps).map((a) => [a.id, a]));
  const order = tileOrder(apps, arrangement);
  const hiddenIds = order.filter((id) => arrangement.hidden.includes(id));
  const tiles = order.filter((id) => !hiddenIds.includes(id)).map((id, index): DesktopTile => {
    const a = by.get(id)!;
    return { id, label: a.label, icon: a.icon || DESKTOP_DEFAULT_ICON, index, command: 'amberx.open', address: tileAddress(id) };
  });
  return {
    $axf: DESKTOP_FRAME, screen: DESKTOP_SCREEN, address: DESKTOP_ADDRESS, tiles,
    hidden: hiddenIds.map((id) => ({ id, label: by.get(id)!.label })),
    empty: tiles.length === 0,
  };
}

/** Move a tile to a position among the visible tiles (clamped). Answers a new arrangement holding the full order. */
export function moveTile(apps: readonly DesktopApp[], saved: unknown, appId: string, to: number): DesktopArrangement {
  const arrangement = normalizeArrangement(saved);
  const order = tileOrder(apps, arrangement);
  if (!order.includes(appId)) return { ...arrangement, order };
  const visible = order.filter((id) => !arrangement.hidden.includes(id) && id !== appId);
  const at = Math.max(0, Math.min(visible.length, Number.isFinite(to) ? Math.trunc(to) : visible.length));
  visible.splice(at, 0, appId);
  // hidden tiles keep their place after the visible ones, so showing one again never reshuffles the rest
  const tail = order.filter((id) => arrangement.hidden.includes(id) && id !== appId);
  return { $axf: DESKTOP_FRAME, order: [...visible, ...tail], hidden: arrangement.hidden.filter((id) => id !== appId) };
}

/** Hide an app's tile. The app stays installed and its commands keep working. */
export function hideTile(saved: unknown, appId: string): DesktopArrangement {
  const a = normalizeArrangement(saved);
  return a.hidden.includes(appId) ? a : { ...a, hidden: [...a.hidden, appId] };
}

/** Show a hidden tile again. */
export function showTile(saved: unknown, appId: string): DesktopArrangement {
  const a = normalizeArrangement(saved);
  return { ...a, hidden: a.hidden.filter((id) => id !== appId) };
}

/** Drop what an uninstalled app left in the arrangement, so nothing of it stays behind. */
export function forgetApp(saved: unknown, appId: string): DesktopArrangement {
  const a = normalizeArrangement(saved);
  return { $axf: DESKTOP_FRAME, order: a.order.filter((id) => id !== appId), hidden: a.hidden.filter((id) => id !== appId) };
}

/** Find an installed app by what was said or typed: its id, its label, or the start of its label. */
export function findApp<A extends DesktopApp>(apps: readonly A[], words: unknown): A | null {
  const q = String(words ?? '').trim().toLowerCase().replace(/^the\s+/, '').replace(/\s+app$/, '');
  if (!q) return null;
  const list = shown(apps) as A[];
  return list.find((a) => a.id.toLowerCase() === q)
    ?? list.find((a) => a.label.toLowerCase() === q)
    ?? list.find((a) => a.label.toLowerCase().startsWith(q))
    ?? null;
}

/** A desktop command, as the shell registers it. A phrase ending in ` *` takes the rest of what was said as its argument. */
export interface DesktopCommandSpec {
  id: string;
  label: string;
  /** console-control@1 address */
  address: string;
  /** spoken phrases, lower case */
  phrases: string[];
  /** the argument the command takes, if any */
  arg?: 'app';
  /** a submenu the command sits in, where a menu lists it */
  group?: string;
}

/** Every action of the desktop. The shell registers them all; a port's buttons and menus only run these. */
export const DESKTOP_COMMANDS: readonly DesktopCommandSpec[] = Object.freeze([
  { id: 'amberx.desktop', label: 'Show the desktop', address: DESKTOP_ADDRESS, phrases: ['show the desktop', 'go to the desktop', 'desktop', 'go home', 'close the app'] },
  { id: 'amberx.open', label: 'Open an app', address: `${DESKTOP_ADDRESS}/function:open`, phrases: ['open *', 'launch *', 'start *', 'go to *'], arg: 'app' },
  { id: 'amberx.apps', label: 'List the apps', address: `${DESKTOP_ADDRESS}/function:apps`, phrases: ['list the apps', 'what apps are there', 'what apps do i have', 'what is on the desktop'] },
  { id: 'amberx.tile.hide', label: 'Hide a tile', address: `${DESKTOP_ADDRESS}/function:tile-hide`, phrases: ['hide *', 'hide the * tile', 'take * off the desktop'], arg: 'app', group: 'Tiles' },
  { id: 'amberx.tile.show', label: 'Show a hidden tile', address: `${DESKTOP_ADDRESS}/function:tile-show`, phrases: ['show *', 'show the * tile', 'put * back on the desktop'], arg: 'app', group: 'Tiles' },
  { id: 'amberx.tile.first', label: 'Move a tile to the front', address: `${DESKTOP_ADDRESS}/function:tile-first`, phrases: ['move * to the front', 'put * first', 'move * first'], arg: 'app', group: 'Tiles' },
  { id: 'amberx.tile.last', label: 'Move a tile to the end', address: `${DESKTOP_ADDRESS}/function:tile-last`, phrases: ['move * to the end', 'put * last', 'move * last'], arg: 'app', group: 'Tiles' },
  { id: 'amberx.tiles.reset', label: 'Reset the desktop', address: `${DESKTOP_ADDRESS}/function:tiles-reset`, phrases: ['reset the desktop', 'reset the tiles', 'put the desktop back'], group: 'Tiles' },
]);
