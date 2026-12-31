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
  /**
   * it runs in one window only (its manifest's `single`): it is never offered New window, whatever the dock's
   * "Same window more than once" says (Brett, Dec 26 2026: "if you can have multiple the same window open").
   */
  single?: boolean;
  /**
   * how its window behaves (its manifest's `window`): `minSize` is the smallest its window may be made, so what is in
   * it stays usable (px; left out = `WINDOW_MIN_SIZE`). See `windowMinSize`.
   */
  window?: { minSize?: { w?: number; h?: number } };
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
/**
 * The address of a window: by its key. An app's first window has the app's id as its key, so everything addressed
 * inside it before there could be more than one window is where it was; a second one is `<app>--2`, a third `<app>--3`
 * (an app id never holds two dashes in a row, so a key is never another app's id).
 */
export const windowAddress = (key: string) => `${DESKTOP_ADDRESS}/panel:${key}`;
export const windowButtonAddress = (key: string, button: 'close' | 'minimize' | 'maximize' | 'pin' | 'new') => `${windowAddress(key)}/button:${button}`;
/** The key of an app's n-th window (1 = the app's id), and the app and number a key stands for. Pure. */
export const windowKey = (appId: string, n = 1): string => (n > 1 ? `${appId}--${Math.trunc(n)}` : appId);
export function keyParts(key: string): { app: string; n: number } {
  const m = /^(.+?)--([0-9]+)$/.exec(String(key ?? ''));
  return m && Number(m[2]) > 1 ? { app: m[1]!, n: Number(m[2]) } : { app: String(key ?? ''), n: 1 };
}
/** How many windows of one app may be open at once, at most, when more than one may. */
export const MAX_WINDOWS_PER_APP = 9;
/**
 * The size a window would like on a screen with room for it (window units, as the windows engine counts them). It is
 * a wish, not an ask: a window opens floating at the size that fits the screen it is on, with the desktop showing
 * around it (`openingSize` / `planOpen` in engines/windows.ts take this as `preferred`), and is never maximized by
 * itself (Brett, Dec 31 2026: "I want them to be resizable and floating").
 */
export const WINDOW_SIZE = Object.freeze({ width: 960, height: 640 });

/**
 * The smallest a window may be made when its app names none (px): wide enough for a title bar with its buttons and a
 * line of words, and it still fits the narrowest phone with the desktop showing around it.
 */
export const WINDOW_MIN_SIZE = Object.freeze({ w: 280, h: 200 });
/** The most a manifest may ask for as its smallest size: past this a window could not float on a laptop. */
export const WINDOW_MIN_SIZE_MOST = Object.freeze({ w: 1200, h: 900 });
/**
 * An app's smallest window size, from its manifest's `"window": { "minSize": { "w": n, "h": n } }`, as the windows
 * engine takes it (`minWidth` / `minHeight`). A side left out, not a number, or under the framework's own floor is
 * the framework's default; one over `WINDOW_MIN_SIZE_MOST` is brought down to it. On a screen smaller than the floor
 * the engine brings the floor down to the screen (`limitsOn`), so a window always fits.
 */
export function windowMinSize(app?: Pick<DesktopApp, 'window'> | null): { minWidth: number; minHeight: number } {
  const m = app?.window?.minSize;
  const side = (v: unknown, least: number, most: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(Math.max(v, least), most)) : least);
  return { minWidth: side(m?.w, WINDOW_MIN_SIZE.w, WINDOW_MIN_SIZE_MOST.w), minHeight: side(m?.h, WINDOW_MIN_SIZE.h, WINDOW_MIN_SIZE_MOST.h) };
}
/** What is wrong with a manifest's `window` field, in plain words (none = it is fine, or left out). */
export function windowFieldProblems(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['window is an object: { "minSize": { "w": 320, "h": 240 } }'];
  const out: string[] = [];
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (k !== 'minSize') out.push(`window.${k} is not a field of window (it has minSize)`);
  if (r.minSize === undefined) return out;
  if (!r.minSize || typeof r.minSize !== 'object' || Array.isArray(r.minSize)) return [...out, 'window.minSize is an object: { "w": 320, "h": 240 }'];
  const m = r.minSize as Record<string, unknown>;
  for (const k of Object.keys(m)) if (k !== 'w' && k !== 'h') out.push(`window.minSize.${k} is not a field of minSize (it has w and h)`);
  for (const k of ['w', 'h'] as const) {
    const v = m[k]; if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isInteger(v)) out.push(`window.minSize.${k} is a whole number of pixels`);
    else if (v < WINDOW_MIN_SIZE[k] || v > WINDOW_MIN_SIZE_MOST[k]) out.push(`window.minSize.${k} is between ${WINDOW_MIN_SIZE[k]} and ${WINDOW_MIN_SIZE_MOST[k]}`);
  }
  return out;
}

/**
 * Where the shell keeps each window's size, place and full screen (window-float@1 places, one per key), relative to
 * the signed-in person's part of its store on axHub. The key inside it is the engine's `windowPlaceKey` (person, the
 * window's key, the screen-size class), so a phone and a computer each keep their own and so does each person.
 */
export const WINDOW_PLACES_DOC = 'window-places.json';

/** What the desktop needs to know of an open window (the windows engine's WindowSpec has the rest). */
export interface OpenWindow {
  /** the app it shows */
  app: string;
  /** which of its windows this is: the app's id for its first, `<app>--<n>` for the n-th (`windowKey`) */
  key?: string;
  /** its number among the app's windows, from 1 */
  n?: number;
  /** the windows engine's id of it */
  window: string;
  x: number; y: number; width: number; height: number; z: number;
  minimized: boolean;
  maximized: boolean;
  /** covering the whole screen, the dock included (left out = no) */
  fullScreen?: boolean;
}

export interface DesktopWindow extends OpenWindow {
  key: string;
  n: number;
  /** the app's name, and "<name> 2" for its second window (the first keeps the bare name) */
  label: string;
  /** the app's name alone */
  name: string;
  /** how many windows of its app are open */
  of: number;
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
  /** its open windows, in the order they were opened: more than one = the dock shows the count and a press lists them */
  windows: DockWindow[];
  /** it runs in one window only (its manifest says so): never offered New window */
  single: boolean;
  /** it has no icon of its own (no pin): its window is in the dock only while open */
  iconless: boolean;
}

/** One open window of a dock item, as the list a press shows has it. */
export interface DockWindow { key: string; n: number; label: string; focused: boolean; minimized: boolean; address: string }

export interface WorkspaceModel {
  $axf: typeof WORKSPACE_FRAME;
  /** open windows, bottom first (draw order) */
  windows: DesktopWindow[];
  /** pinned apps in pin order, then the open ones that are not pinned, in the order they were opened */
  dock: DockItem[];
  /** the app whose window is on top, or null (the bare desktop) */
  focused: string | null;
  /** the key of the window on top, where one is */
  focusedWindow?: string;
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
  const live = open.filter((w) => by.has(w.app)).map((w) => ({ ...w, key: w.key ?? w.app, n: w.n ?? keyParts(w.key ?? w.app).n }));
  // an app with no icon has no pin either, whatever was saved before its icon went; its open window is still in the dock
  const pinned = pins.filter((id) => by.has(id) && !iconless(by.get(id)!));
  const top = live.find((w) => w.window === focusedWindow && !w.minimized) ?? null;
  const count = (app: string) => live.filter((w) => w.app === app).length;
  const labelOf = (w: { app: string; n: number }) => { const a = by.get(w.app)!; return w.n > 1 ? `${a.label} ${w.n}` : a.label; };
  const windows = [...live].sort((a, b) => a.z - b.z).map((w): DesktopWindow => {
    const a = by.get(w.app)!;
    return { ...w, label: labelOf(w), name: a.label, of: count(w.app), icon: a.icon || DESKTOP_DEFAULT_ICON, focused: w === top, pinned: pinned.includes(w.app), address: windowAddress(w.key) };
  });
  const apps2 = [...pinned, ...live.map((w) => w.app).filter((id, i, all) => !pinned.includes(id) && all.indexOf(id) === i)];
  const dock = apps2.map((id): DockItem => {
    const a = by.get(id)!;
    const mine = live.filter((x) => x.app === id);
    const shownNow = mine.filter((x) => !x.minimized);
    return {
      id, label: a.label, icon: a.icon || DESKTOP_DEFAULT_ICON, pinned: pinned.includes(id), open: mine.length > 0,
      focused: !!top && top.app === id, minimized: mine.length > 0 && !shownNow.length, command: 'amberx.open', address: dockAddress(id),
      windows: mine.map((x) => ({ key: x.key, n: x.n, label: labelOf(x), focused: x === top, minimized: x.minimized, address: windowAddress(x.key) })),
      single: a.single === true, iconless: iconless(a),
    };
  });
  return { $axf: WORKSPACE_FRAME, windows, dock, focused: top?.app ?? null, ...(top ? { focusedWindow: top.key } : {}), viewport };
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
  { id: 'amberx.window.new', label: 'Open a new window of an app', address: `${DESKTOP_ADDRESS}/function:window-new`, phrases: ['new * window', 'open a new * window', 'open another *', 'another * window', 'open * again'], arg: 'app', group: 'Windows' },
  { id: 'amberx.window.show', label: 'Bring one window of an app to the top', address: `${DESKTOP_ADDRESS}/function:window-show`, phrases: ['next * window', 'switch * windows', 'the other * window'], arg: 'app', group: 'Windows' },
  { id: 'amberx.windows.fit', label: 'Fit the windows to the screen', address: `${DESKTOP_ADDRESS}/function:windows-fit`, phrases: ['fit the windows', 'fit the windows to the screen', 'tidy the windows'], group: 'Windows' },
  { id: 'amberx.pin', label: 'Pin an app to the dock', address: `${DESKTOP_ADDRESS}/function:pin`, phrases: ['pin *', 'pin * to the dock', 'keep * in the dock'], arg: 'app', group: 'Dock' },
  { id: 'amberx.pin.move', label: 'Move a pinned app on the dock', address: `${DESKTOP_ADDRESS}/function:pin-move`, phrases: ['move pinned * to the front', 'move the pinned * to the front'], arg: 'app', group: 'Dock' },
  { id: 'amberx.unpin', label: 'Unpin an app from the dock', address: `${DESKTOP_ADDRESS}/function:unpin`, phrases: ['unpin *', 'unpin * from the dock', 'take * out of the dock'], arg: 'app', group: 'Dock' },
]);

/**
 * The moves of a floating window (Brett, Dec 31 2026: "resizable and floating", "just go full screen with a window"):
 * bigger, smaller, left, right, up, down, full screen, put it back. Each runs one function of the windows engine
 * (`run` names the `WindowManager` method and what it is given). They are listed apart from `DESKTOP_COMMANDS`
 * because the window library registers them with the windows it draws; a tap, a menu, voice, REST and MCP all run
 * these. `make * full screen` is said for `amberx.window.fullscreen` from then on (it was a phrase of maximize).
 */
export interface WindowMoveSpec extends DesktopCommandSpec { run: { method: 'grow' | 'nudge' | 'enterFullScreen' | 'leaveFullScreen' | 'putBack'; arg?: number | 'left' | 'right' | 'up' | 'down' } }
export const WINDOW_MOVES: readonly WindowMoveSpec[] = Object.freeze([
  { id: 'amberx.window.bigger', label: 'Make a window bigger', address: `${DESKTOP_ADDRESS}/function:window-bigger`, phrases: ['make * bigger', 'make the * window bigger', 'bigger *', 'grow *'], arg: 'app', group: 'Windows', run: { method: 'grow', arg: 0.2 } },
  { id: 'amberx.window.smaller', label: 'Make a window smaller', address: `${DESKTOP_ADDRESS}/function:window-smaller`, phrases: ['make * smaller', 'make the * window smaller', 'smaller *', 'shrink *'], arg: 'app', group: 'Windows', run: { method: 'grow', arg: -0.2 } },
  { id: 'amberx.window.left', label: 'Move a window left', address: `${DESKTOP_ADDRESS}/function:window-left`, phrases: ['move * left', 'move the * window left', 'move * to the left'], arg: 'app', group: 'Windows', run: { method: 'nudge', arg: 'left' } },
  { id: 'amberx.window.right', label: 'Move a window right', address: `${DESKTOP_ADDRESS}/function:window-right`, phrases: ['move * right', 'move the * window right', 'move * to the right'], arg: 'app', group: 'Windows', run: { method: 'nudge', arg: 'right' } },
  { id: 'amberx.window.up', label: 'Move a window up', address: `${DESKTOP_ADDRESS}/function:window-up`, phrases: ['move * up', 'move the * window up'], arg: 'app', group: 'Windows', run: { method: 'nudge', arg: 'up' } },
  { id: 'amberx.window.down', label: 'Move a window down', address: `${DESKTOP_ADDRESS}/function:window-down`, phrases: ['move * down', 'move the * window down'], arg: 'app', group: 'Windows', run: { method: 'nudge', arg: 'down' } },
  { id: 'amberx.window.fullscreen', label: 'Make a window full screen', address: `${DESKTOP_ADDRESS}/function:window-fullscreen`, phrases: ['full screen *', 'make * full screen', 'make the * window full screen'], arg: 'app', group: 'Windows', run: { method: 'enterFullScreen' } },
  { id: 'amberx.window.back', label: 'Put a window back', address: `${DESKTOP_ADDRESS}/function:window-back`, phrases: ['put * back', 'put the * window back', 'take * out of full screen', 'exit full screen *'], arg: 'app', group: 'Windows', run: { method: 'putBack' } },
]);

/* ================================================================== how the dock looks and behaves (dock-prefs@1) */

/**
 * Brett, Dec 26 2026 (voice): "I want to be able to hold down on the navigation menu at the bottom and configure that,
 * like the icons, the behavior, animations. Like if you can have multiple the same window open … I want to be able to
 * change the size of the icons in the nav menus." Each user's dock has its own: how big its icons are, which of the
 * desktop's own buttons show and in what order, which end of the dock they sit at, the room between icons, whether
 * it is always there or hides by itself, how much it moves, and whether an app may be open in more than one window.
 * Kept on axHub in the shell's own part of the store (the signed-in person's), one row (`DOCK_PREFS_DOC`). Pure here:
 * the running half (its commands, its settings, its menus) is `desktop-dock.ts`.
 */
export const DOCK_PREFS_FRAME = 'dock-prefs@1';
export const DOCK_PREFS_DOC = 'dock-prefs.json';
/** The desktop's own buttons on the dock, in the order they come at first. */
export const DOCK_BUTTONS: ReadonlyArray<{ id: DockButton; label: string; hint: string }> = Object.freeze([
  { id: 'desktop', label: 'Desktop', hint: 'Puts every window away and shows the desktop' },
  { id: 'edit', label: 'Edit', hint: 'Edit mode: tap any piece of an open app to change it' },
  { id: 'skins', label: 'Skins', hint: 'Try the skins on the desktop' },
  { id: 'settings', label: 'Settings', hint: 'Every settings page, the desktop\'s first' },
]);
export type DockButton = 'desktop' | 'edit' | 'skins' | 'settings';
/** Of these at least one stays on the dock: they are its way back (the desktop, and the settings that bring a button back). */
export const DOCK_WAY_BACK: readonly DockButton[] = Object.freeze(['desktop', 'settings']);
export const DOCK_SIZES = Object.freeze(['small', 'medium', 'large'] as const);
export const DOCK_SPACINGS = Object.freeze(['tight', 'normal', 'roomy'] as const);
export const DOCK_SHOWS = Object.freeze(['always', 'auto'] as const);
export const DOCK_MOTIONS = Object.freeze(['off', 'light', 'full'] as const);
export const DOCK_SIDES = Object.freeze(['start', 'end'] as const);
export type DockSize = (typeof DOCK_SIZES)[number];
export type DockSpacing = (typeof DOCK_SPACINGS)[number];
export type DockShow = (typeof DOCK_SHOWS)[number];
export type DockMotion = (typeof DOCK_MOTIONS)[number];
export type DockSide = (typeof DOCK_SIDES)[number];

export interface DockPrefs {
  $axf: typeof DOCK_PREFS_FRAME;
  size: DockSize;
  /** the desktop's own buttons, in their order, each on or off */
  buttons: Array<{ id: DockButton; on: boolean }>;
  /** which end of the dock the desktop's buttons sit at; the apps take the other */
  side: DockSide;
  spacing: DockSpacing;
  /** always there, or hides by itself until the pointer or a finger comes to the bottom edge */
  show: DockShow;
  /** how much it moves; a device that asks for less motion gets none, whatever is picked */
  motion: DockMotion;
  /** an app may be open in more than one window (New window); off at first */
  multi: boolean;
}

export const DOCK_DEFAULTS: Readonly<DockPrefs> = Object.freeze({
  $axf: DOCK_PREFS_FRAME, size: 'medium', buttons: DOCK_BUTTONS.map((b) => ({ id: b.id, on: true })), side: 'start',
  spacing: 'normal', show: 'always', motion: 'full', multi: false,
}) as Readonly<DockPrefs>;

/** The words a person sees for each choice, and what it does. */
export const DOCK_WORDS = Object.freeze({
  size: { small: ['Small', 'Small icons: more fit on the dock'], medium: ['Medium', 'The size the dock starts at'], large: ['Large', 'Large icons: easy to hit'] },
  spacing: { tight: ['Tight', 'Icons close together'], normal: ['Normal', 'The room the dock starts with'], roomy: ['Roomy', 'More room between icons'] },
  show: { always: ['Always there', 'The dock stays at the bottom'], auto: ['Hides by itself', 'Out of the way until the pointer or a finger comes to the bottom edge'] },
  motion: { off: ['Off', 'Nothing moves'], light: ['Light', 'Short fades, no bounce'], full: ['Full', 'Icons lift and press in'] },
  side: { start: ['At the start', 'The desktop\'s buttons first, then the apps'], end: ['At the end', 'The apps first, then the desktop\'s buttons'] },
} as const);

const pick = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : fallback);

/** Any saved value as dock preferences: what is unknown is its default, every button is there once, and a way back stays. Pure. */
export function normalizeDockPrefs(raw: unknown): DockPrefs {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const known = new Set(DOCK_BUTTONS.map((b) => b.id as string));
  const seen = new Set<string>();
  const buttons: DockPrefs['buttons'] = [];
  for (const b of Array.isArray(r.buttons) ? r.buttons : []) {
    const id = b && typeof b === 'object' ? (b as { id?: unknown }).id : b;
    if (typeof id !== 'string' || !known.has(id) || seen.has(id)) continue;
    seen.add(id);
    buttons.push({ id: id as DockButton, on: !(b && typeof b === 'object' && (b as { on?: unknown }).on === false) });
  }
  // a button a later version adds comes on, at the end
  for (const b of DOCK_BUTTONS) if (!seen.has(b.id)) buttons.push({ id: b.id, on: true });
  // the way back is never gone, whatever was saved: Settings comes back
  if (!buttons.some((b) => b.on && DOCK_WAY_BACK.includes(b.id))) buttons.find((b) => b.id === 'settings')!.on = true;
  return {
    $axf: DOCK_PREFS_FRAME,
    size: pick(r.size, DOCK_SIZES, DOCK_DEFAULTS.size), buttons, side: pick(r.side, DOCK_SIDES, DOCK_DEFAULTS.side),
    spacing: pick(r.spacing, DOCK_SPACINGS, DOCK_DEFAULTS.spacing), show: pick(r.show, DOCK_SHOWS, DOCK_DEFAULTS.show),
    motion: pick(r.motion, DOCK_MOTIONS, DOCK_DEFAULTS.motion), multi: r.multi === true,
  };
}

/** What differs from the defaults, by name: the row that is saved (nothing = no row). Pure. */
export function dockPrefsDiff(p: DockPrefs): Partial<Omit<DockPrefs, '$axf'>> {
  const out: Partial<Omit<DockPrefs, '$axf'>> = {};
  for (const k of ['size', 'side', 'spacing', 'show', 'motion'] as const) if (p[k] !== DOCK_DEFAULTS[k]) (out as Record<string, unknown>)[k] = p[k];
  if (p.multi) out.multi = true;
  if (JSON.stringify(p.buttons) !== JSON.stringify(DOCK_DEFAULTS.buttons)) out.buttons = p.buttons.map((b) => ({ ...b }));
  return out;
}

/** Whether a button can be taken off: not the last way back (Desktop or Settings). Pure. */
export function dockButtonLocked(p: DockPrefs, id: DockButton): string | null {
  if (!DOCK_WAY_BACK.includes(id)) return null;
  const other = DOCK_WAY_BACK.find((x) => x !== id)!;
  const on = p.buttons.find((b) => b.id === other)?.on;
  return on ? null : `Keep Desktop or Settings on the dock: one of them is the way back. Show ${DOCK_BUTTONS.find((b) => b.id === other)!.label} first.`;
}

/** A button on or off. Taking off the last way back answers why not instead (`refused`). Pure. */
export function withDockButton(p: DockPrefs, id: DockButton, on: boolean): { prefs: DockPrefs; refused?: string } {
  if (!on) { const why = dockButtonLocked(p, id); if (why) return { prefs: p, refused: why }; }
  return { prefs: { ...p, buttons: p.buttons.map((b) => (b.id === id ? { ...b, on } : { ...b })) } };
}

/** Move one of the desktop's buttons: to the front, to the end, one earlier or one later. Pure. */
export function moveDockButton(p: DockPrefs, id: DockButton, to: 'first' | 'last' | 'earlier' | 'later'): DockPrefs {
  const list = p.buttons.map((b) => ({ ...b }));
  const i = list.findIndex((b) => b.id === id);
  if (i < 0) return p;
  const [b] = list.splice(i, 1);
  const at = to === 'first' ? 0 : to === 'last' ? list.length : to === 'earlier' ? Math.max(0, i - 1) : Math.min(list.length, i + 1);
  list.splice(at, 0, b!);
  return { ...p, buttons: list };
}

/** Move a pinned app in the pin list the same four ways. Pure. */
export function movePin(pins: readonly string[], id: string, to: 'first' | 'last' | 'earlier' | 'later'): string[] {
  const list = [...pins];
  const i = list.indexOf(id);
  if (i < 0) return list;
  list.splice(i, 1);
  const at = to === 'first' ? 0 : to === 'last' ? list.length : to === 'earlier' ? Math.max(0, i - 1) : Math.min(list.length, i + 1);
  list.splice(at, 0, id);
  return list;
}
