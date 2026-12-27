/**
 * amberx-desktop@1: the AmberX desktop, the one screen the shell has of its own (build "AmberX shell", Dec 2026).
 *
 * The desktop shows a tile for every app installed on the shell. Everything else on screen belongs to an app or a
 * plugin. A plugin of an app that has a screen of its own (it answers `<id>.screen`) may have a tile too, switched on
 * per plugin (Show on desktop; Brett, Dec 25 2026): its tile opens it in its own window, and it stays in its app's nav.
 * An app may have no tile at all (its manifest's `desktop: false`; Brett, Dec 26 2026: the Dev Console): it has no
 * icon, no pin in the dock and no place in the arrangement, on a desktop that had them and on a new one; each of its
 * plugins with a screen has its own tile instead, and the app still opens by its name and by command. This file is the pure half: the arrangement document (the order of the tiles and which are hidden), the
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
  /** apps show on the desktop; plugins belong to their app and do not, unless they have a screen of their own */
  kind?: 'app' | 'plugin';
  /** a plugin of an app with a screen of its own: it may have a tile and opens in a window of its own */
  screen?: boolean;
  /**
   * such a plugin's tile shows until it is taken off (its manifest's `desktop`); without it the tile shows once it is put on.
   * On an app: `false` = it has no tile and no pin (`iconless`); it still opens in its window by name and by command.
   */
  desktop?: boolean;
}

/** The saved arrangement: tile order and hidden tiles, by app id. */
export interface DesktopArrangement {
  $axf: typeof DESKTOP_FRAME;
  order: string[];
  hidden: string[];
  /** plugins of an app put on the desktop by hand (their tile is off until then); none = the key is left out */
  shown?: string[];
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
  const shown = ids(r.shown);
  return { $axf: DESKTOP_FRAME, order: ids(r.order), hidden: ids(r.hidden), ...(shown.length ? { shown } : {}) };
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
  if (r.shown !== undefined && (!Array.isArray(r.shown) || r.shown.some((x) => typeof x !== 'string' || !x))) out.push('shown must be a list of plugin ids');
  return out;
}

/** A plugin of an app with a screen of its own: it may have a tile and a window of its own. */
export const ownScreen = (a: DesktopApp) => (a.kind ?? 'app') === 'plugin' && a.screen === true;
/** An app that has no tile on the desktop and no pin in the dock: its plugins each have their own. It still has its window. */
export const iconless = (a: DesktopApp) => (a.kind ?? 'app') === 'app' && a.desktop === false;
/** What can have a window: every app, and every plugin of an app with a screen of its own. */
const shown = (apps: readonly DesktopApp[]) => apps.filter((a) => (a.kind ?? 'app') === 'app' || ownScreen(a));
/** What can have a tile and a pin: the same, less the apps that have no icon. */
const tiled = (apps: readonly DesktopApp[]) => shown(apps).filter((a) => !iconless(a));
/** Whether a tile shows: an app's until it is hidden; a plugin's while it is put on (or on by default) and not taken off. */
export const tileOn = (a: DesktopApp, arrangement: DesktopArrangement) => !arrangement.hidden.includes(a.id)
  && (!ownScreen(a) || a.desktop === true || (arrangement.shown ?? []).includes(a.id));

/** Every installed app's id in tile order: the saved order first, then apps the arrangement has not seen, by label. */
export function tileOrder(apps: readonly DesktopApp[], arrangement: DesktopArrangement): string[] {
  const have = new Map(tiled(apps).map((a) => [a.id, a]));
  const first = arrangement.order.filter((id) => have.has(id));
  const rest = [...have.values()].filter((a) => !first.includes(a.id)).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  return [...first, ...rest.map((a) => a.id)];
}

/** The address of an app's tile on the desktop. */
export const tileAddress = (appId: string) => `${DESKTOP_ADDRESS}/button:${appId}`;

/** The desktop as a port draws it: one tile per installed app that is not hidden, in order. */
export function desktopModel(apps: readonly DesktopApp[], saved: unknown = null): DesktopModel {
  const arrangement = normalizeArrangement(saved);
  const by = new Map(tiled(apps).map((a) => [a.id, a]));
  const order = tileOrder(apps, arrangement);
  const hiddenIds = order.filter((id) => !tileOn(by.get(id)!, arrangement));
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
  const by = new Map(tiled(apps).map((a) => [a.id, a]));
  const off = (id: string) => !tileOn(by.get(id)!, arrangement);
  const visible = order.filter((id) => !off(id) && id !== appId);
  const at = Math.max(0, Math.min(visible.length, Number.isFinite(to) ? Math.trunc(to) : visible.length));
  visible.splice(at, 0, appId);
  // hidden tiles keep their place after the visible ones, so showing one again never reshuffles the rest
  const tail = order.filter((id) => off(id) && id !== appId);
  // a plugin's tile that is moved is on the desktop from then on
  const plugin = by.get(appId);
  const put = plugin && ownScreen(plugin) && plugin.desktop !== true;
  return withShown({ $axf: DESKTOP_FRAME, order: [...visible, ...tail], hidden: arrangement.hidden.filter((id) => id !== appId) }, [...(arrangement.shown ?? []).filter((id) => id !== appId), ...(put ? [appId] : [])]);
}

const withShown = (a: DesktopArrangement, shown: string[]): DesktopArrangement => {
  const { shown: _was, ...rest } = a;
  return shown.length ? { ...rest, shown } : rest;
};

/** Hide an app's tile (a plugin's: take it off the desktop). The app stays installed, its commands keep working and its place is kept. */
export function hideTile(saved: unknown, appId: string): DesktopArrangement {
  const a = normalizeArrangement(saved);
  const shown = (a.shown ?? []).filter((id) => id !== appId);
  return withShown(a.hidden.includes(appId) ? a : { ...a, hidden: [...a.hidden, appId] }, shown);
}

/** Show a hidden tile again (a plugin's: put it on the desktop), in the place it had. */
export function showTile(saved: unknown, appId: string, plugin = false): DesktopArrangement {
  const a = normalizeArrangement(saved);
  const shown = (a.shown ?? []).filter((id) => id !== appId);
  return withShown({ ...a, hidden: a.hidden.filter((id) => id !== appId) }, plugin ? [...shown, appId] : shown);
}

/** Drop what an uninstalled app left in the arrangement, so nothing of it stays behind. */
export function forgetApp(saved: unknown, appId: string): DesktopArrangement {
  const a = normalizeArrangement(saved);
  return withShown({ $axf: DESKTOP_FRAME, order: a.order.filter((id) => id !== appId), hidden: a.hidden.filter((id) => id !== appId) }, (a.shown ?? []).filter((id) => id !== appId));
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

/* ================================================================== windows and the dock */

/**
 * The desktop is a real one: an app opens in a window and a dock lists the pinned apps and the open ones. The windows
 * are the framework's (`engines/windows.ts`: one `WindowManager`, an app is the one tab of its floating window) and the
 * pins are kept as a dock@1 snapshot (`engines/dock.ts`: one group, a tab per pinned app). The shell runs both engines
 * (this file loads none); what is here is the pure rest: the pin list, and the model a port draws.
 */
export const WORKSPACE_FRAME = 'amberx-workspace@1';
/** Where the shell keeps the pins (a dock@1 snapshot), relative to its part of the store. */
export const DOCK_DOC = 'dock.json';
/** The one group of that snapshot, and the kind of its tabs. */
export const DOCK_GROUP = 'pinned';
export const APP_TAB_KIND = 'app';
/** console-control@1 address of the dock, an app's button on it, an app's window and a button of that window. */
export const DOCK_ADDRESS = `${DESKTOP_ADDRESS}/toolbar:dock`;
export const dockAddress = (appId: string) => `${DOCK_ADDRESS}/button:${appId}`;
export const windowAddress = (appId: string) => `${DESKTOP_ADDRESS}/panel:${appId}`;
export const windowButtonAddress = (appId: string, button: 'close' | 'minimize' | 'maximize' | 'pin') => `${windowAddress(appId)}/button:${button}`;
/** The size a window asks for when it opens (window units, as the windows engine counts them). A screen it does not fit on gets it maximized. */
export const WINDOW_SIZE = Object.freeze({ width: 960, height: 640 });

/** What the desktop needs to know of an open window (the windows engine's WindowSpec has the rest). */
export interface OpenWindow {
  /** the app it shows */
  app: string;
  /** the windows engine's id of it */
  window: string;
  x: number; y: number; width: number; height: number; z: number;
  minimized: boolean;
  maximized: boolean;
}

export interface DesktopWindow extends OpenWindow {
  label: string;
  icon: string;
  /** on top and taking the keys: at most one */
  focused: boolean;
  pinned: boolean;
  address: string;
}

export interface DockItem {
  id: string;
  label: string;
  icon: string;
  pinned: boolean;
  open: boolean;
  focused: boolean;
  minimized: boolean;
  /** the command a press runs (open, or bring its window back), and where the button is addressed */
  command: string;
  address: string;
}

export interface WorkspaceModel {
  $axf: typeof WORKSPACE_FRAME;
  /** open windows, bottom first (draw order) */
  windows: DesktopWindow[];
  /** pinned apps in pin order, then the open ones that are not pinned, in the order they were opened */
  dock: DockItem[];
  /** the app whose window is on top, or null (the bare desktop) */
  focused: string | null;
  /** the screen the windows were last fitted to, or null when no port has said */
  viewport: { width: number; height: number } | null;
}

/** The pinned app ids of a dock@1 group's tabs (or of anything else: an empty list). */
export function pinnedIds(tabs: unknown): string[] {
  return ids((Array.isArray(tabs) ? tabs : []).map((t) => (t && typeof t === 'object' && (t as { kind?: unknown }).kind === APP_TAB_KIND ? (t as { id?: unknown }).id : null)));
}

/** Pin an app (at the end; already pinned = unchanged) or unpin it. Answers a new list. */
export const pinApp = (pins: readonly string[], appId: string): string[] => (pins.includes(appId) ? [...pins] : [...pins, appId]);
export const unpinApp = (pins: readonly string[], appId: string): string[] => pins.filter((id) => id !== appId);

/** The desktop's windows and dock as a port draws them. `open` is in the order the windows were opened. */
export function workspaceModel(apps: readonly DesktopApp[], pins: readonly string[], open: readonly OpenWindow[], focusedWindow: string | null = null, viewport: WorkspaceModel['viewport'] = null): WorkspaceModel {
  const by = new Map(shown(apps).map((a) => [a.id, a]));
  const live = open.filter((w) => by.has(w.app));
  // an app with no icon has no pin either, whatever was saved before its icon went; its open window is still in the dock
  const pinned = pins.filter((id) => by.has(id) && !iconless(by.get(id)!));
  const top = live.find((w) => w.window === focusedWindow && !w.minimized) ?? null;
  const windows = [...live].sort((a, b) => a.z - b.z).map((w): DesktopWindow => {
    const a = by.get(w.app)!;
    return { ...w, label: a.label, icon: a.icon || DESKTOP_DEFAULT_ICON, focused: w === top, pinned: pinned.includes(w.app), address: windowAddress(w.app) };
  });
  const dock = [...pinned, ...live.map((w) => w.app).filter((id) => !pinned.includes(id))].map((id): DockItem => {
    const a = by.get(id)!;
    const w = live.find((x) => x.app === id);
    return { id, label: a.label, icon: a.icon || DESKTOP_DEFAULT_ICON, pinned: pinned.includes(id), open: !!w, focused: !!w && w === top, minimized: !!w?.minimized, command: 'amberx.open', address: dockAddress(id) };
  });
  return { $axf: WORKSPACE_FRAME, windows, dock, focused: top?.app ?? null, viewport };
}

/** A screen size a port reports, checked: whole numbers above zero, or null. */
export function screenSize(raw: unknown): { width: number; height: number } | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 100000 ? Math.round(v) : 0);
  const width = n(r.width); const height = n(r.height);
  return width && height ? { width, height } : null;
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
  { id: 'amberx.tile.show', label: 'Show a hidden tile', address: `${DESKTOP_ADDRESS}/function:tile-show`, phrases: ['show *', 'show the * tile', 'put * back on the desktop', 'put * on the desktop'], arg: 'app', group: 'Tiles' },
  { id: 'amberx.tile.first', label: 'Move a tile to the front', address: `${DESKTOP_ADDRESS}/function:tile-first`, phrases: ['move * to the front', 'put * first', 'move * first'], arg: 'app', group: 'Tiles' },
  { id: 'amberx.tile.last', label: 'Move a tile to the end', address: `${DESKTOP_ADDRESS}/function:tile-last`, phrases: ['move * to the end', 'put * last', 'move * last'], arg: 'app', group: 'Tiles' },
  { id: 'amberx.tiles.reset', label: 'Reset the desktop', address: `${DESKTOP_ADDRESS}/function:tiles-reset`, phrases: ['reset the desktop', 'reset the tiles', 'put the desktop back'], group: 'Tiles' },
  { id: 'amberx.window.close', label: 'Close a window', address: `${DESKTOP_ADDRESS}/function:window-close`, phrases: ['close *', 'close the * window', 'quit *'], arg: 'app', group: 'Windows' },
  { id: 'amberx.window.minimize', label: 'Minimize a window', address: `${DESKTOP_ADDRESS}/function:window-minimize`, phrases: ['minimize *', 'minimize the * window', 'put * away'], arg: 'app', group: 'Windows' },
  { id: 'amberx.window.maximize', label: 'Maximize or restore a window', address: `${DESKTOP_ADDRESS}/function:window-maximize`, phrases: ['maximize *', 'maximize the * window', 'make * full screen'], arg: 'app', group: 'Windows' },
  { id: 'amberx.windows.fit', label: 'Fit the windows to the screen', address: `${DESKTOP_ADDRESS}/function:windows-fit`, phrases: ['fit the windows', 'fit the windows to the screen', 'tidy the windows'], group: 'Windows' },
  { id: 'amberx.pin', label: 'Pin an app to the dock', address: `${DESKTOP_ADDRESS}/function:pin`, phrases: ['pin *', 'pin * to the dock', 'keep * in the dock'], arg: 'app', group: 'Dock' },
  { id: 'amberx.unpin', label: 'Unpin an app from the dock', address: `${DESKTOP_ADDRESS}/function:unpin`, phrases: ['unpin *', 'unpin * from the dock', 'take * out of the dock'], arg: 'app', group: 'Dock' },
]);
