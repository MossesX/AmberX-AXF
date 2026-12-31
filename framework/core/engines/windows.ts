/*
 * Window / tab-group / docking engine — web port of the Android kernel's contract/Windows.kt (API level 1).
 * Pure state + rules; framework/react/windows renders it. Every window is built from a WindowSpec (the
 * "window schema"); floating windows force toolbars on (ELEMENT windows default off); tab groups split
 * into nested layouts; tabs move between groups and windows; floating windows minimize to a corner
 * (stacked or lined-up title bars) or to a floating toolbar at the cursor. Dock@1 (engines/dock.ts, Nov 3 2026) adds
 * drop zones, the pane limit, splitter resize, snapshots and layout presets on the same tree.
 */
import { DEFAULT_DOCK_RULES, applyDockDrop, applyPreset as applyDockPreset, dockDropAt, dockDropRect, dropIsLimited, normalizeDockRules, removePane, resizeSplit as resizeSplitTree, restoreDock, serializeDock, splitPane, splitRoot, type DockDrop, type DockDropPreview, type DockLayoutData, type DockRules, type DockSnapshot, type DockState, type GroupBox, type PanePath } from './dock';

export type WindowType = 'main' | 'dock' | 'tool' | 'dialog' | 'panel' | 'floating' | 'element';
export type MinimizeMode = 'stacked' | 'lined';
export type Corner = 'top-left' | 'top-right' | 'bottom-right' | 'bottom-left';
export type MinimizeTarget = 'corner-titlebar' | 'floating-toolbar';
export type SplitMode = 'vertical' | 'horizontal' | 'four' | 'grid';
export const CORNERS: Corner[] = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
export const nextCorner = (c: Corner): Corner => CORNERS[(CORNERS.indexOf(c) + 1) % CORNERS.length] ?? 'bottom-right';

/**
 * `opacity` fades the whole window, content included. `surface` is this window's own background transparency
 * (0..1): it overrides the theme's opacitySettings token for this one window; absent / null = follow the theme.
 */
export interface WindowSettings { corner: Corner; mode: MinimizeMode; toolbarAsset?: string | null; alwaysOnTop: boolean; opacity: number; surface?: number | null }
export const defaultSettings = (): WindowSettings => ({ corner: 'bottom-right', mode: 'stacked', toolbarAsset: null, alwaysOnTop: false, opacity: 1 });

/** The window schema. `toolbarsAllowed` = whether a toolbar may attach; floating windows force `toolbarEnabled`. */
export interface WindowSpec {
  id: string; type: WindowType; title: string;
  toolbarsAllowed: boolean; toolbarEnabled: boolean;
  /** where it came from: the tab-group id it was undocked from, a route, a dialog… */
  origin?: string | null;
  settings: WindowSettings;
  x: number; y: number; width: number; height: number;
  minimized: MinimizeTarget | null; minimizedAtX: number; minimizedAtY: number;
  closable: boolean; z: number;
  /** content view mode the window's toolbar can toggle (`tree` | `grid` | app-defined) */
  mode: string;
  /** the interface scope it was opened from ('' / absent = the app itself); each scope's host draws only its own */
  scope?: string;
  /** who draws the title bar (absent = `standard`); see WindowFrame */
  frame?: WindowFrame;
  /** filling the viewport; `restore` is the rect it goes back to (null = never maximized) */
  maximized?: boolean;
  restore?: Rect | null;
  /** covering the whole screen, the app's fixed chrome and dock included (window-float@1); `restore` is the rect it goes back to */
  fullScreen?: boolean;
  /** per-window size floor (absent = WINDOW_MIN); the engine never lets a resize go below it */
  minWidth?: number; minHeight?: number;
  /** the mapped asset it shows (asset-map@1 ref, `page:amberx.window`); absent = the frame's default for its type (WINDOW_ASSET_MAP) */
  asset?: string;
}

/* ---------- mapped assets: a window and a tab name the asset they draw (asset-map@1) ---------- */

/** An asset ref: `<map>:<id>` (asset-map@1 ids: lower-case words joined by `.` or `-`). */
export const ASSET_REF = /^[a-z][a-z0-9-]*:[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
export const isAssetRef = (v: unknown): v is string => typeof v === 'string' && v.length <= 200 && ASSET_REF.test(v);
/** The map a window of each type is drawn from: a dialog is a dialog asset, an element window a pop-up, the rest pages. */
export const WINDOW_ASSET_MAP: Readonly<Record<WindowType, string>> = Object.freeze({
  main: 'page', dock: 'page', tool: 'page', panel: 'page', floating: 'page', dialog: 'dialog', element: 'popup',
});
/** The asset a window is drawn from (null = none named), and the map an asset of its type belongs in. */
export const windowAsset = (w: Pick<WindowSpec, 'asset'>): string | null => (isAssetRef(w.asset) ? w.asset : null);
export const windowAssetMap = (type: WindowType): string => WINDOW_ASSET_MAP[type] ?? 'page';

/* ---------- geometry: rects, resize handles, maximize (windows-terminal s17) ---------- */

export interface Rect { x: number; y: number; width: number; height: number }
export interface SizeLimits { minWidth: number; minHeight: number; maxWidth?: number; maxHeight?: number }
/** The eight resize handles, named by compass side (`n` = top edge, `se` = bottom-right corner). */
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const RESIZE_EDGES: ResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
/** Default size floor for every window (px, root units). */
export const WINDOW_MIN: SizeLimits = { minWidth: 200, minHeight: 160 };
/** Width of the band along each edge that counts as a resize handle (mouse) and the wider band for touch. Corners take a square of twice the band. */
export const RESIZE_HANDLE = 8;
export const RESIZE_HANDLE_TOUCH = 16;

export const rectOf = (w: Rect): Rect => ({ x: w.x, y: w.y, width: w.width, height: w.height });
export const limitsOf = (w: Pick<WindowSpec, 'minWidth' | 'minHeight'>): SizeLimits => ({ minWidth: Math.max(1, w.minWidth ?? WINDOW_MIN.minWidth), minHeight: Math.max(1, w.minHeight ?? WINDOW_MIN.minHeight) });

/**
 * Which resize handle a point is on. The band straddles the edge (`handle` px inside and outside the rect, so a finger
 * can grab a thin border); a point within `2 * handle` of two edges is the corner. Null = not on a handle (inside the
 * window body, or clearly outside). Points outside by more than `handle` never hit.
 */
export function hitResizeEdge(r: Rect, px: number, py: number, handle = RESIZE_HANDLE): ResizeEdge | null {
  const h = Math.max(1, handle), corner = h * 2;
  const left = px - r.x, right = r.x + r.width - px, top = py - r.y, bottom = r.y + r.height - py;
  if (left < -h || right < -h || top < -h || bottom < -h) return null;
  const nearW = left <= corner, nearE = right <= corner, nearN = top <= corner, nearS = bottom <= corner;
  if (nearN && nearW) return 'nw'; if (nearN && nearE) return 'ne'; if (nearS && nearW) return 'sw'; if (nearS && nearE) return 'se';
  if (top <= h) return 'n'; if (bottom <= h) return 's'; if (left <= h) return 'w'; if (right <= h) return 'e';
  return null;
}

/** The cursor a handle wants (CSS names; ports map them). */
export const resizeCursor = (e: ResizeEdge): string => ({ n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' })[e];

/**
 * Resize `start` by dragging `edge` through (dx, dy). Opposite edges stay put: a west drag moves x and shrinks width,
 * and when the size would go under its floor (or over its ceiling) the moving edge stops, so the fixed edge never
 * drifts. Rounded to whole px. No viewport clamp: windows may leave the screen (Brett, Oct 28 2026: no keep-on-screen).
 */
export function resizeRect(start: Rect, edge: ResizeEdge, dx: number, dy: number, limits: SizeLimits = WINDOW_MIN): Rect {
  const minW = Math.max(1, limits.minWidth), minH = Math.max(1, limits.minHeight);
  const maxW = limits.maxWidth && limits.maxWidth >= minW ? limits.maxWidth : Infinity, maxH = limits.maxHeight && limits.maxHeight >= minH ? limits.maxHeight : Infinity;
  let { x, y, width, height } = start;
  const right = start.x + start.width, bottom = start.y + start.height;
  if (edge.includes('e')) width = Math.min(maxW, Math.max(minW, start.width + dx));
  if (edge.includes('w')) { width = Math.min(maxW, Math.max(minW, start.width - dx)); x = right - width; }
  if (edge.includes('s')) height = Math.min(maxH, Math.max(minH, start.height + dy));
  if (edge.includes('n')) { height = Math.min(maxH, Math.max(minH, start.height - dy)); y = bottom - height; }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** The rect a maximized window fills: the whole viewport (or `work`, the area left after fixed chrome). */
export const maximizedRect = (viewport: { width: number; height: number }, work?: Rect | null): Rect => work ?? { x: 0, y: 0, width: Math.max(1, Math.round(viewport.width)), height: Math.max(1, Math.round(viewport.height)) };

/** Maximize: remember the current rect and fill the viewport. Already maximized = unchanged (the restore rect is kept). */
export function maximizeWindow(w: WindowSpec, viewport: { width: number; height: number }, work?: Rect | null): WindowSpec {
  if (isMaximized(w)) return w;
  return { ...w, ...maximizedRect(viewport, work), maximized: true, restore: rectOf(w) };
}
/** Restore from maximized to the remembered rect (a window never maximized is unchanged). */
export function restoreWindow(w: WindowSpec): WindowSpec {
  if (!isMaximized(w)) return w;
  const r = w.restore ?? rectOf(w);
  return { ...w, ...r, maximized: false, restore: null };
}
export const toggleMaximized = (w: WindowSpec, viewport: { width: number; height: number }, work?: Rect | null): WindowSpec => (isMaximized(w) ? restoreWindow(w) : maximizeWindow(w, viewport, work));

/**
 * Dragging a maximized title bar restores the window under the pointer, like Windows: the restored window keeps the
 * pointer at the same fraction of its width, and its top edge at the pointer's y minus the grab offset within the bar.
 */
export function dragRestore(w: WindowSpec, pointerX: number, pointerY: number, grabOffsetY = 0): WindowSpec {
  if (!isMaximized(w)) return w;
  const r = restoreWindow(w);
  const frac = w.width > 0 ? Math.min(1, Math.max(0, (pointerX - w.x) / w.width)) : 0.5;
  return { ...r, x: Math.round(pointerX - r.width * frac), y: Math.round(pointerY - Math.max(0, grabOffsetY)) };
}
/* ---------- floating app windows: opening size, cascade, full screen, kept in view, remembered places (window-float@1) ---------- */

/**
 * window-float@1 (Brett, Dec 31 2026: "right now they just fill up the whole screen … I want them to be resizable and
 * floating." "Just go full screen with a window."). A window opens floating at a size that fits the screen it is on,
 * with the desktop showing around it, on a phone too, and is never maximized by itself. A new one opens a little to
 * the side of the last. Full screen covers the whole screen and leaving it gives the window back the size and place
 * it had. Size, place and full screen are kept per app, per person and per screen size (`windowPlaceKey`,
 * `savePlace`, `restorePlace`: the engine gives the key and the state, the host stores it). A window opened, restored
 * or caught by a screen change is always brought back into view (`keepInView`, `refitWindow`); a plain drag may still
 * leave the screen, as before, unless the host asks for `keepReachable`. All pure; `WindowManager` has the same moves
 * as methods. Kotlin twin and fixture cases deferred (Android on hold, spec/PORTING.md).
 */
export const WINDOW_FLOAT_CONTRACT = 'window-float@1';
/** The share of the screen's shorter side left free on each side of a window that opens, and the least and most that is (px). */
export const FLOAT_GAP_SHARE = 0.06;
export const FLOAT_GAP_MIN = 12;
export const FLOAT_GAP_MAX = 48;
/** The least a new window steps aside from the last (px); the most is CASCADE_STEP. */
export const FLOAT_STEP_MIN = 8;
/** How much "bigger" and "smaller" change a window (share of its size), and how far "move it left" moves it (share of the screen). */
export const FLOAT_GROW = 0.2;
export const FLOAT_NUDGE = 0.25;
/** What `keepReachable` leaves on screen at least: this much of the window's width, and its top this far inside (px). */
export const FLOAT_REACH = 48;

type Size = { width: number; height: number };
const whole = (r: Rect): Rect => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
const areaOf = (a: Rect | Size): Rect => ('x' in a ? { x: a.x, y: a.y, width: Math.max(1, a.width), height: Math.max(1, a.height) } : { x: 0, y: 0, width: Math.max(1, a.width), height: Math.max(1, a.height) });
const within = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** The room left free around a window that opens in `area` (px): a share of its shorter side, between the two bounds. */
export const floatGap = (area: Size): number => Math.round(within(Math.min(area.width, area.height) * FLOAT_GAP_SHARE, FLOAT_GAP_MIN, FLOAT_GAP_MAX));

/** A size floor as it holds on one screen: a floor bigger than the screen comes down to the screen, so a window always fits. */
export function limitsOn(limits: SizeLimits, area: Size): SizeLimits {
  return { minWidth: Math.max(1, Math.min(limits.minWidth, Math.round(area.width))), minHeight: Math.max(1, Math.min(limits.minHeight, Math.round(area.height))) };
}

/**
 * The size a window opens at in `area` (the screen less its fixed chrome): the size it would like, brought down so
 * the desktop shows on every side (`floatGap`), never under its floor and never bigger than the area. It always
 * floats: no size makes a window maximized.
 */
export function openingSize(area: Size, preferred: Size, limits: SizeLimits = WINDOW_MIN): Size {
  const gap = floatGap(area), l = limitsOn(limits, area);
  return { width: Math.round(within(preferred.width, l.minWidth, area.width - gap * 2)), height: Math.round(within(preferred.height, l.minHeight, area.height - gap * 2)) };
}

/**
 * Bring a rect wholly into `area`: brought down to the area where it is bigger (never under its floor as it holds
 * there), then moved the least it takes to be inside. A rect already inside comes back as it was.
 */
export function keepInView(r: Rect, area: Rect | Size, limits: SizeLimits = WINDOW_MIN): Rect {
  const a = areaOf(area), l = limitsOn(limits, a);
  const width = within(r.width, l.minWidth, a.width), height = within(r.height, l.minHeight, a.height);
  return whole({ x: within(r.x, a.x, a.x + a.width - width), y: within(r.y, a.y, a.y + a.height - height), width, height });
}

/**
 * The lighter rule for a drag that ends: the window keeps its size and may hang over an edge, but its top stays
 * inside the area (the title bar is what brings it back) and at least `reach` px of its width stays on screen.
 */
export function keepReachable(r: Rect, area: Rect | Size, reach = FLOAT_REACH): Rect {
  const a = areaOf(area), m = Math.max(1, Math.min(reach, r.width, a.width));
  return whole({ ...r, x: within(r.x, a.x + m - r.width, a.x + a.width - m), y: within(r.y, a.y, a.y + a.height - Math.min(reach, a.height)) });
}

/** How far a new window steps aside from the last in `area`: a third of the room left around it, between the two bounds. */
export function cascadeStep(area: Size, size: Size): number {
  return Math.round(within(Math.min(area.width - size.width, area.height - size.height) / 3, FLOAT_STEP_MIN, CASCADE_STEP));
}

/**
 * Where a new floating window of `size` opens in `area`. The first is in the middle, the desktop showing around it.
 * The next is a step down and to the side of `others`' last (the window opened before it; pass the rect a
 * full-screen or maximized one goes back to); when that would leave the area it starts again near the area's top
 * corner. It never lands exactly on a window that is already there, and is always wholly in view.
 */
export function cascadePlace(area: Rect | Size, size: Size, others: readonly Rect[] = []): { x: number; y: number } {
  const a = areaOf(area), step = cascadeStep(a, size);
  const fits = (x: number, y: number) => x >= a.x && y >= a.y && x + size.width <= a.x + a.width && y + size.height <= a.y + a.height;
  const taken = (x: number, y: number) => others.some((o) => Math.round(o.x) === x && Math.round(o.y) === y);
  const last = others[others.length - 1];
  const inset = Math.max(0, Math.min(step, a.width - size.width, a.height - size.height));
  let x = Math.round(a.x + (a.width - size.width) / 2), y = Math.round(a.y + (a.height - size.height) / 2);
  if (last) { x = Math.round(last.x) + step; y = Math.round(last.y) + step; }
  for (let tries = 0; tries <= others.length + 1 && (!fits(x, y) || taken(x, y)); tries++) {
    if (!fits(x, y)) { x = a.x + inset; y = a.y + inset; } else { x += step; y += step; }
  }
  const at = keepInView({ x, y, ...size }, a, { minWidth: 1, minHeight: 1 });
  return { x: at.x, y: at.y };
}

export const isFullScreen = (w: Pick<WindowSpec, 'fullScreen'>) => w.fullScreen === true;
/** The rect a window is at when it floats: its own, or the one it goes back to from full screen or maximized. */
export const floatRect = (w: Pick<WindowSpec, 'fullScreen' | 'maximized' | 'restore'> & Rect): Rect => ((isFullScreen(w) || isMaximized(w)) && w.restore ? rectOf(w.restore) : rectOf(w));

/**
 * Full screen: the window covers the whole screen (`screen`, not the work area: the dock goes under it) and remembers
 * the rect it floated at. From maximized it keeps the rect that was remembered then. Already full screen = unchanged.
 */
export function enterFullScreen(w: WindowSpec, screen: Size): WindowSpec {
  if (isFullScreen(w)) return w;
  return { ...w, ...maximizedRect(screen), fullScreen: true, maximized: false, restore: floatRect(w) };
}
/** Leave full screen: back to the size and place it had (a window not in full screen is unchanged). */
export function leaveFullScreen(w: WindowSpec): WindowSpec {
  if (!isFullScreen(w)) return w;
  return { ...w, ...(w.restore ?? rectOf(w)), fullScreen: false, maximized: false, restore: null };
}
export const toggleFullScreen = (w: WindowSpec, screen: Size): WindowSpec => (isFullScreen(w) ? leaveFullScreen(w) : enterFullScreen(w, screen));
/** "Put it back": out of full screen or maximized, to the size and place it had. A floating window is unchanged. */
export const putBack = (w: WindowSpec): WindowSpec => (isFullScreen(w) ? leaveFullScreen(w) : restoreWindow(w));

/**
 * The screen changed (the phone was turned, the browser got smaller): a floating window is brought back into view; a
 * full-screen one covers the new screen and a maximized one fills the new work area, and the rect either goes back
 * to is brought into view as well. `area` = the screen less its fixed chrome. A minimized window is fitted too.
 */
export function refitWindow(w: WindowSpec, area: Rect | Size, screen: Size = areaOf(area)): WindowSpec {
  const a = areaOf(area), l = limitsOf(w);
  if (isFullScreen(w)) return { ...w, ...maximizedRect(screen), restore: keepInView(w.restore ?? rectOf(w), a, l) };
  if (isMaximized(w)) return { ...w, ...a, restore: keepInView(w.restore ?? rectOf(w), a, l) };
  const r = keepInView(rectOf(w), a, l);
  return r.x === w.x && r.y === w.y && r.width === w.width && r.height === w.height ? w : { ...w, ...r };
}

/** "Make it bigger" (`by` > 0) or "smaller" (`by` < 0): about its middle, never under its floor, never out of the area. */
export function growRect(r: Rect, area: Rect | Size, by: number = FLOAT_GROW, limits: SizeLimits = WINDOW_MIN): Rect {
  const a = areaOf(area), l = limitsOn(limits, a);
  const width = within(r.width * (1 + by), l.minWidth, a.width), height = within(r.height * (1 + by), l.minHeight, a.height);
  return keepInView({ x: r.x - (width - r.width) / 2, y: r.y - (height - r.height) / 2, width, height }, a, limits);
}
export type NudgeSide = 'left' | 'right' | 'up' | 'down';
export const NUDGE_SIDES: readonly NudgeSide[] = Object.freeze(['left', 'right', 'up', 'down']);
/** "Move it left": a share of the area that way, stopping at the area's edge. */
export function nudgeRect(r: Rect, area: Rect | Size, side: NudgeSide, share: number = FLOAT_NUDGE): Rect {
  const a = areaOf(area), dx = Math.round(a.width * share), dy = Math.round(a.height * share);
  const moved = side === 'left' ? { ...r, x: r.x - dx } : side === 'right' ? { ...r, x: r.x + dx } : side === 'up' ? { ...r, y: r.y - dy } : { ...r, y: r.y + dy };
  return keepInView(moved, a, { minWidth: 1, minHeight: 1 });
}

/**
 * The screen-size class a place is kept under. A place is per kind of screen, not per pixel: a phone's height moves
 * with its address bar and a browser is never twice the same size, so the key is the width class and which way up
 * (`phone-tall`, `phone-wide`, `tablet-tall`, `laptop-wide`, `wide-wide`), and `restorePlace` fits what was kept to
 * the screen as it is now.
 */
export const SCREEN_CLASSES: ReadonlyArray<{ id: string; under: number }> = Object.freeze([{ id: 'phone', under: 600 }, { id: 'tablet', under: 1024 }, { id: 'laptop', under: 1600 }, { id: 'wide', under: Infinity }]);
export function screenClass(screen: Size): string {
  const tall = screen.height > screen.width;
  // a phone on its side is still a phone: the class goes by the shorter side
  const side = Math.min(screen.width, screen.height) < SCREEN_CLASSES[0]!.under ? Math.min(screen.width, screen.height) : screen.width;
  const c = SCREEN_CLASSES.find((k) => side < k.under) ?? SCREEN_CLASSES[SCREEN_CLASSES.length - 1]!;
  return `${c.id}-${tall ? 'tall' : 'wide'}`;
}
const keyPart = (v: string) => String(v ?? '').trim().toLowerCase().replace(/[^a-z0-9._@-]+/g, '-') || '-';
/** The key a window's place is kept under: per person, per app (its window key: the app's id for its first window) and per screen size. */
export const windowPlaceKey = (p: { person: string; app: string; screen: Size }): string => `${keyPart(p.person)}/${keyPart(p.app)}/${screenClass(p.screen)}`;

/** What is kept of a window: where it floats, whether it was in full screen, and the screen it was on. */
export interface WindowPlace { $axf: typeof WINDOW_FLOAT_CONTRACT; x: number; y: number; width: number; height: number; fullScreen: boolean; screen: Size }
/** The state to save for a window on `screen`: the rect it floats at (the one it goes back to when it is full screen or maximized) and full screen. */
export function savePlace(w: WindowSpec, screen: Size): WindowPlace {
  return { $axf: WINDOW_FLOAT_CONTRACT, ...whole(floatRect(w)), fullScreen: isFullScreen(w), screen: { width: Math.round(screen.width), height: Math.round(screen.height) } };
}
/** A saved place, checked: whole finite numbers and a real size, or null (anything else is as good as nothing saved). */
export function readPlace(raw: unknown): WindowPlace | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 100000 ? Math.round(v) : null);
  const s = (r.screen && typeof r.screen === 'object' ? r.screen : {}) as Record<string, unknown>;
  const x = n(r.x), y = n(r.y), width = n(r.width), height = n(r.height), sw = n(s.width), sh = n(s.height);
  if (r.$axf !== WINDOW_FLOAT_CONTRACT || x === null || y === null || !width || !height || width < 1 || height < 1 || !sw || !sh || sw < 1 || sh < 1) return null;
  return { $axf: WINDOW_FLOAT_CONTRACT, x, y, width, height, fullScreen: r.fullScreen === true, screen: { width: sw, height: sh } };
}

/** How a window opens: where it floats, and whether it goes to full screen (then `rect` is what it comes back to). */
export interface OpenPlan { rect: Rect; fullScreen: boolean; restored: boolean }
/**
 * How a window opens in `area`. With a saved place (`place`, already read for this person, app and screen size) it
 * comes back at that size and place, brought into view, in full screen if it was. With none it opens at
 * `openingSize`, a step to the side of the last (`cascadePlace`). Never maximized.
 */
export function planOpen(o: { area: Rect | Size; preferred: Size; limits?: SizeLimits; others?: readonly Rect[]; place?: unknown }): OpenPlan {
  const a = areaOf(o.area), limits = o.limits ?? WINDOW_MIN;
  const place = readPlace(o.place);
  if (place) return { rect: keepInView(place, a, limits), fullScreen: place.fullScreen, restored: true };
  const size = openingSize(a, o.preferred, limits);
  return { rect: { ...cascadePlace(a, size, o.others ?? []), ...size }, fullScreen: false, restored: false };
}
/** `planOpen` for a place kept on another screen of the same class: the same, named for what it does when a window is restored. */
export const restorePlace = (place: unknown, area: Rect | Size, limits: SizeLimits = WINDOW_MIN): OpenPlan | null => (readPlace(place) ? planOpen({ area, preferred: { width: 1, height: 1 }, limits, place }) : null);

/**
 * Window frame (Oct 28 2026, windows-terminal s17): `standard` = the host draws the title bar (name, badge, buttons);
 * `frameless` = the content draws its own title bar (the Terminal's tab strip) and drives the window through the
 * frame hooks (move, resize, minimize, maximize, close). Absent = `standard`, so every existing WindowSpec still reads.
 */
export type WindowFrame = 'standard' | 'frameless';
export const windowFrame = (w: Pick<WindowSpec, 'frame'>): WindowFrame => (w.frame === 'frameless' ? 'frameless' : 'standard');
export const isMaximized = (w: Pick<WindowSpec, 'maximized'>) => w.maximized === true;

/**
 * Tab press on a frameless window's tab strip (terminal-drag-chain-tree, Nov 3 2026, Brett: "There's nowhere to click
 * to drag the terminal window around … It's all tabbed."). A strip full of tabs leaves no empty title bar, so a tab
 * press decides what it is: a quick tap switches tabs; a horizontal drag (started before the hold) reorders; press and
 * hold (long-press on a phone) then move drags the window, and so does a vertical pull; a hold released without moving
 * is a `hold` (the caller's long-press menu on touch, a tap with a mouse). Pure, so every port agrees.
 */
export const TAB_HOLD_MS = 450;
export const TAB_SLOP_PX = 6;
export type TabPressIntent = 'pending' | 'armed' | 'tap' | 'hold' | 'reorder' | 'window';
export function tabPressIntent(p: { dx: number; dy: number; heldMs: number; released?: boolean }): TabPressIntent {
  const moved = Math.hypot(p.dx, p.dy) >= TAB_SLOP_PX;
  const held = p.heldMs >= TAB_HOLD_MS;
  if (!moved) return p.released ? (held ? 'hold' : 'tap') : held ? 'armed' : 'pending';
  if (held) return 'window';
  return Math.abs(p.dx) >= Math.abs(p.dy) ? 'reorder' : 'window';
}
/** Where a tab dragged to `x` lands among tabs whose [left, right] edges are `rects` (index in the final order). Pure. */
export function reorderIndex(rects: readonly { left: number; right: number }[], from: number, x: number): number {
  return rects.reduce((n, r, i) => (i !== from && x > (r.left + r.right) / 2 ? n + 1 : n), 0);
}

export const isFloating = (w: WindowSpec) => w.type === 'floating' || w.type === 'dock' || w.type === 'element';
export const forcesToolbar = (w: WindowSpec) => isFloating(w) && w.type !== 'element';
export const effectiveToolbar = (w: WindowSpec) => w.toolbarsAllowed && (w.toolbarEnabled || forcesToolbar(w));

/** A tab: what it shows is up to the app (`kind` + `payload`), the engine only moves it around. */
export interface TabSpec { id: string; title: string; kind: string; payload?: string; icon?: string | null; closable?: boolean; /** the mapped asset the tab shows (asset-map@1 ref) */ asset?: string }

/** Nested layout of a window's content: a leaf group, a split with weights, or a grid of groups. */
export type Pane =
  | { kind: 'leaf'; groupId: string }
  | { kind: 'split'; vertical: boolean; children: Pane[]; weights: number[] }
  | { kind: 'grid'; rows: number; cols: number; cells: Pane[] };

/* ---------- snapping: screen edges, window edges, half / quarter zones, no overlap, drop to split (s18) ---------- */

/** What snaps while a window is dragged. `threshold` = px within which an edge pulls; `zoneMargin` = px band at the viewport edge that arms a half / quarter zone. */
export interface SnapRules { edges: boolean; windows: boolean; zones: boolean; split: boolean; noOverlap: boolean; threshold: number; zoneMargin: number; splitDwellMs: number }
export const DEFAULT_SNAP_RULES: SnapRules = { edges: true, windows: true, zones: true, split: true, noOverlap: false, threshold: 12, zoneMargin: 24, splitDwellMs: 450 };

export type SnapSide = 'left' | 'right' | 'top' | 'bottom';
/** One edge pull: the moving rect's `side` lands on `at`, the edge of the viewport or of window `#to` (index into `others`). */
export interface SnapHit { kind: 'viewport' | 'window'; side: SnapSide; at: number; to?: number }
export interface SnapResult { rect: Rect; x: SnapHit | null; y: SnapHit | null }

const nearest = (cands: (SnapHit & { delta: number })[], threshold: number) => cands.filter((c) => Math.abs(c.delta) <= threshold).sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta) || (a.kind === 'viewport' ? -1 : 1))[0] ?? null;

/**
 * Pull a dragged rect onto the viewport edges and onto other windows' edges (abutting: my left to their right, or
 * aligning: my left to their left), one pull per axis, the nearest wins (the viewport wins a tie). Nothing within
 * `threshold` = the rect is returned as is. Never clamps: a window may still leave the screen.
 */
export function snapRect(r: Rect, viewport: { width: number; height: number } | null, others: Rect[], rules: Pick<SnapRules, 'edges' | 'windows' | 'threshold'> = DEFAULT_SNAP_RULES): SnapResult {
  const t = Math.max(0, rules.threshold);
  const xs: (SnapHit & { delta: number })[] = [], ys: (SnapHit & { delta: number })[] = [];
  const right = r.x + r.width, bottom = r.y + r.height;
  if (rules.edges && viewport) {
    xs.push({ kind: 'viewport', side: 'left', at: 0, delta: 0 - r.x }, { kind: 'viewport', side: 'right', at: viewport.width, delta: viewport.width - right });
    ys.push({ kind: 'viewport', side: 'top', at: 0, delta: 0 - r.y }, { kind: 'viewport', side: 'bottom', at: viewport.height, delta: viewport.height - bottom });
  }
  if (rules.windows) others.forEach((o, i) => {
    const oR = o.x + o.width, oB = o.y + o.height;
    // only windows that overlap on the other axis pull (an edge far above never attracts)
    if (o.y - t < bottom && oB + t > r.y) xs.push({ kind: 'window', side: 'left', at: oR, to: i, delta: oR - r.x }, { kind: 'window', side: 'right', at: o.x, to: i, delta: o.x - right }, { kind: 'window', side: 'left', at: o.x, to: i, delta: o.x - r.x }, { kind: 'window', side: 'right', at: oR, to: i, delta: oR - right });
    if (o.x - t < right && oR + t > r.x) ys.push({ kind: 'window', side: 'top', at: oB, to: i, delta: oB - r.y }, { kind: 'window', side: 'bottom', at: o.y, to: i, delta: o.y - bottom }, { kind: 'window', side: 'top', at: o.y, to: i, delta: o.y - r.y }, { kind: 'window', side: 'bottom', at: oB, to: i, delta: oB - bottom });
  });
  const hx = nearest(xs, t), hy = nearest(ys, t);
  const out: Rect = { ...r, x: Math.round(hx ? r.x + hx.delta : r.x), y: Math.round(hy ? r.y + hy.delta : r.y) };
  const strip = (h: (SnapHit & { delta: number }) | null): SnapHit | null => (h ? (h.to === undefined ? { kind: h.kind, side: h.side, at: h.at } : { kind: h.kind, side: h.side, at: h.at, to: h.to }) : null);
  return { rect: out, x: strip(hx), y: strip(hy) };
}

/** Half / quarter zones at the viewport edges (Windows: left / right halves, corners = quarters, top = maximize). */
export type SnapZone = 'left' | 'right' | 'top' | 'bottom' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export const SNAP_ZONES: SnapZone[] = ['left', 'right', 'top', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];

/** The zone a pointer at (px, py) arms: within `margin` of two edges = that corner, of one edge = that side, else null. */
export function snapZoneAt(px: number, py: number, viewport: { width: number; height: number }, margin = DEFAULT_SNAP_RULES.zoneMargin): SnapZone | null {
  const m = Math.max(1, margin);
  const l = px <= m, r = px >= viewport.width - m, t = py <= m, b = py >= viewport.height - m;
  if (!l && !r && !t && !b) return null;
  if (px < -m || py < -m || px > viewport.width + m || py > viewport.height + m) return null;
  if (t && l) return 'top-left'; if (t && r) return 'top-right'; if (b && l) return 'bottom-left'; if (b && r) return 'bottom-right';
  if (l) return 'left'; if (r) return 'right'; if (t) return 'top'; return 'bottom';
}

/** The rect a zone fills inside `area` (the viewport or the work area). `top` is the whole area (maximize). */
export function snapZoneRect(zone: SnapZone, area: Rect): Rect {
  const hw = Math.round(area.width / 2), hh = Math.round(area.height / 2);
  const mx = area.x + hw, my = area.y + hh, rw = area.width - hw, bh = area.height - hh;
  switch (zone) {
    case 'left': return { x: area.x, y: area.y, width: hw, height: area.height };
    case 'right': return { x: mx, y: area.y, width: rw, height: area.height };
    case 'top': return { ...area };
    case 'bottom': return { x: area.x, y: my, width: area.width, height: bh };
    case 'top-left': return { x: area.x, y: area.y, width: hw, height: hh };
    case 'top-right': return { x: mx, y: area.y, width: rw, height: hh };
    case 'bottom-left': return { x: area.x, y: my, width: hw, height: bh };
    default: return { x: mx, y: my, width: rw, height: bh };
  }
}

export const rectsOverlap = (a: Rect, b: Rect) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
export const rectContains = (r: Rect, px: number, py: number) => px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;

/**
 * No-overlap: push `r` out of every rect in `others` along the axis with the smaller overlap (the pointer's side wins
 * when `prefer` is given), up to `passes` rounds, so windows tile instead of stacking. The pushed rect may leave the
 * screen (no keep-on-screen). Returns the rect unchanged when nothing overlaps.
 */
export function resolveOverlap(r: Rect, others: Rect[], passes = 8): Rect {
  let cur = { ...r };
  for (let p = 0; p < passes; p++) {
    let moved = false;
    for (const o of others) {
      if (!rectsOverlap(cur, o)) continue;
      const pushLeft = cur.x + cur.width - o.x, pushRight = o.x + o.width - cur.x, pushUp = cur.y + cur.height - o.y, pushDown = o.y + o.height - cur.y;
      const best = Math.min(pushLeft, pushRight, pushUp, pushDown);
      if (best === pushLeft) cur.x -= pushLeft; else if (best === pushRight) cur.x += pushRight; else if (best === pushUp) cur.y -= pushUp; else cur.y += pushDown;
      moved = true;
    }
    if (!moved) break;
  }
  return { ...cur, x: Math.round(cur.x), y: Math.round(cur.y) };
}

/** Drop a window onto another to split: the dropped one takes the half the pointer is nearest, the target keeps the rest. */
export interface SplitDrop { side: SnapSide; dropped: Rect; target: Rect }
export function splitDrop(target: Rect, px: number, py: number): SplitDrop {
  const nx = target.width > 0 ? (px - target.x) / target.width - 0.5 : 0, ny = target.height > 0 ? (py - target.y) / target.height - 0.5 : 0;
  const side: SnapSide = Math.abs(nx) >= Math.abs(ny) ? (nx < 0 ? 'left' : 'right') : (ny < 0 ? 'top' : 'bottom');
  const hw = Math.round(target.width / 2), hh = Math.round(target.height / 2);
  switch (side) {
    case 'left': return { side, dropped: { x: target.x, y: target.y, width: hw, height: target.height }, target: { x: target.x + hw, y: target.y, width: target.width - hw, height: target.height } };
    case 'right': return { side, dropped: { x: target.x + hw, y: target.y, width: target.width - hw, height: target.height }, target: { x: target.x, y: target.y, width: hw, height: target.height } };
    case 'top': return { side, dropped: { x: target.x, y: target.y, width: target.width, height: hh }, target: { x: target.x, y: target.y + hh, width: target.width, height: target.height - hh } };
    default: return { side, dropped: { x: target.x, y: target.y + hh, width: target.width, height: target.height - hh }, target: { x: target.x, y: target.y, width: target.width, height: hh } };
  }
}

/** The topmost rect (highest `z`) under the pointer, or -1. */
export function topmostAt(rects: (Rect & { z: number })[], px: number, py: number): number {
  let best = -1;
  rects.forEach((r, i) => { if (rectContains(r, px, py) && (best < 0 || r.z > rects[best]!.z)) best = i; });
  return best;
}

/** Split arms only after the pointer has rested over the same target for `dwellMs` (a drag passing over a window never splits it). */
export interface SplitArm { target: string | null; since: number; armed: boolean }
export function armSplit(prev: SplitArm | null, target: string | null, now: number, dwellMs = DEFAULT_SNAP_RULES.splitDwellMs): SplitArm {
  if (!target) return { target: null, since: now, armed: false };
  if (!prev || prev.target !== target) return { target, since: now, armed: dwellMs <= 0 };
  return { target, since: prev.since, armed: now - prev.since >= dwellMs };
}

/** What the host previews while a window is dragged: a zone, a split, or nothing (plain snapping moves the window itself). */
export interface DragPreview { kind: 'zone' | 'split'; rect: Rect; zone?: SnapZone; target?: string; side?: SnapSide; targetRect?: Rect }

/* ---------- placement rules (behaviour theme → windows) ---------- */

/** The `windows` group of the behaviour theme the window manager honours: how new windows stack, whether they snap, how they minimize. */
export interface WindowPlacementRules { stack: 'cascade' | 'center' | 'remember' | string; snap: boolean; snapGrid: number; minimize: 'cursor' | 'dock' | 'none' | string }
export const DEFAULT_WINDOW_PLACEMENT: WindowPlacementRules = { stack: 'cascade', snap: false, snapGrid: 8, minimize: 'cursor' };
export const CASCADE_ORIGIN = { x: 24, y: 72 } as const;
export const CASCADE_STEP = 28;

/** A coordinate snapped to the grid when snapping is on (grid ≤ 1 = no snapping). */
export function snapCoord(v: number, rules: WindowPlacementRules): number {
  const g = rules.snap ? Math.max(0, Math.floor(rules.snapGrid)) : 0;
  return g > 1 ? Math.round(v / g) * g : Math.round(v);
}

/**
 * Where the n-th floating window opens. `cascade` steps down-right from the origin (wrapping inside the viewport),
 * `center` centres it, `remember` reuses the last position a window with the same key had (else cascades). Snapping applies after.
 */
export function placeNewWindow(rules: WindowPlacementRules, index: number, size: { width: number; height: number }, viewport?: { width: number; height: number } | null, remembered?: { x: number; y: number } | null): { x: number; y: number } {
  let x: number; let y: number;
  if (rules.stack === 'center' && viewport) { x = Math.max(0, (viewport.width - size.width) / 2); y = Math.max(0, (viewport.height - size.height) / 2); }
  else if (rules.stack === 'remember' && remembered) { x = remembered.x; y = remembered.y; }
  else {
    const steps = viewport ? Math.max(1, Math.floor(Math.max(0, Math.min(viewport.width - size.width, viewport.height - size.height) - CASCADE_ORIGIN.y) / CASCADE_STEP) + 1) : Number.MAX_SAFE_INTEGER;
    const i = steps === Number.MAX_SAFE_INTEGER ? index : index % steps;
    x = CASCADE_ORIGIN.x + CASCADE_STEP * i; y = CASCADE_ORIGIN.y + CASCADE_STEP * i;
  }
  if (viewport) { x = Math.max(0, Math.min(x, Math.max(0, viewport.width - size.width))); y = Math.max(0, Math.min(y, Math.max(0, viewport.height - size.height))); }
  return { x: snapCoord(x, rules), y: snapCoord(y, rules) };
}

/** What a minimize request becomes under the rules: `cursor` = as asked, `dock` = always a corner title bar, `none` = refused (null). */
export function minimizeTargetFor(rules: WindowPlacementRules, requested: MinimizeTarget): MinimizeTarget | null {
  if (rules.minimize === 'none') return null;
  if (rules.minimize === 'dock') return 'corner-titlebar';
  return requested;
}

export const paneGroups = (p: Pane): string[] => p.kind === 'leaf' ? [p.groupId] : p.kind === 'split' ? p.children.flatMap(paneGroups) : p.cells.flatMap(paneGroups);
export function paneReplace(p: Pane, groupId: string, w: Pane): Pane {
  if (p.kind === 'leaf') return p.groupId === groupId ? w : p;
  if (p.kind === 'split') return { ...p, children: p.children.map((c) => paneReplace(c, groupId, w)) };
  return { ...p, cells: p.cells.map((c) => paneReplace(c, groupId, w)) };
}
export function paneRemove(p: Pane, groupId: string): Pane | null {
  if (p.kind === 'leaf') return p.groupId === groupId ? null : p;
  if (p.kind === 'split') {
    const kept: [Pane, number][] = [];
    p.children.forEach((c, i) => { const r = paneRemove(c, groupId); if (r) kept.push([r, p.weights[i] ?? 1]); });
    const first = kept[0];
    return !first ? null : kept.length === 1 ? first[0] : { ...p, children: kept.map((k) => k[0]), weights: kept.map((k) => k[1]) };
  }
  const kept = p.cells.map((c) => paneRemove(c, groupId)).filter((c): c is Pane => !!c);
  const only = kept[0];
  return !only ? null : kept.length === 1 ? only : kept.length === p.cells.length ? { ...p, cells: kept } : { kind: 'split', vertical: false, children: kept, weights: kept.map(() => 1) };
}

export interface TabGroup { id: string; tabs: TabSpec[]; active: number; windowId: string }
export const activeTab = (g: TabGroup) => g.tabs[g.active];
export interface TabDrag { tabId: string; fromGroup: string; x: number; y: number }
export interface WindowState { windows: WindowSpec[]; groups: Record<string, TabGroup>; layouts: Record<string, Pane>; focused: string | null; drag: TabDrag | null; /** the snap / split preview of a window drag in progress (s18) */ preview?: DragPreview | null; /** where the dragged tab would land (dock@1 drop zones: header, centre, pane edge, host edge) */ dockPreview?: DockDropPreview | null }

/** `checked` = check-mark binding, same forms as MenuItem.checked (`setting:<key>` | `counter:<name>` | `slot:<type>` | `hidden:<type>`). */
export interface MenuEntry { id: string; label?: string; icon?: string; action?: string; separator?: boolean; checked?: string; items?: MenuEntry[] }

/**
 * context-lead@1: `runtime.contextExtras` keys starting with this prefix give entries that lead every context menu
 * (any target, any screen or plugin, even a target whose asset turns contributions off), e.g. the console's
 * "Console settings".
 */
export const CONTEXT_LEAD_PREFIX = '^:';
export const CONTEXT_LEAD_SEPARATOR_ID = 'ctx-lead-sep';

/**
 * A context menu with its lead entries on top: the lead, one separator, then the rest. Separators at the edges of
 * either part and an entry of the rest whose id (or action) a lead entry already has are dropped, so a lead entry
 * never shows twice and the menu never starts, ends or doubles up on a separator. No lead: the rest, unchanged.
 */
export function withContextLead<T extends MenuEntry>(lead: readonly T[], rest: readonly T[]): T[] {
  const trim = (xs: readonly T[]) => {
    let a = 0, b = xs.length;
    while (a < b && xs[a]!.separator) a++;
    while (b > a && xs[b - 1]!.separator) b--;
    return xs.slice(a, b).filter((x, i, all) => !(x.separator && all[i - 1]?.separator));
  };
  const top = trim(lead);
  if (!top.length) return [...rest];
  const ids = new Set(top.map((x) => x.id));
  const actions = new Set(top.map((x) => x.action).filter((a): a is string => !!a));
  const body = trim(rest.filter((x) => !ids.has(x.id) && !(x.action && actions.has(x.action))));
  return body.length ? [...top, { id: CONTEXT_LEAD_SEPARATOR_ID, separator: true } as T, ...body] : top;
}

/**
 * context-bar@1 (Nov 20 2026): a context menu's items split into the icon strip on top (top-level `place: "toolbar"`
 * items) and the list (the rest, with no separator left at an edge or doubled where a strip item came out).
 */
export function splitContextBar<T extends MenuEntry & { place?: string }>(items: readonly T[]): { bar: T[]; list: T[] } {
  const bar = items.filter((i) => !i.separator && i.place === 'toolbar');
  const kept = items.filter((i) => i.separator || i.place !== 'toolbar');
  const list = kept.filter((x, i) => !(x.separator && (i === 0 || i === kept.length - 1 || kept[i - 1]?.separator)));
  return { bar, list };
}

/** Even distribution: the first `size % n` groups get one extra tab (5 → 3 + 2, 7 in four → 2,2,2,1). Empty parts are kept so the grid has every cell. */
export function distribute<T>(items: T[], n: number): T[][] {
  const base = Math.floor(items.length / n), extra = items.length % n; let i = 0;
  return Array.from({ length: n }, (_, k) => { const take = base + (k < extra ? 1 : 0); const part = items.slice(i, i + take); i += take; return part; });
}

type Listener = (s: WindowState) => void;

/**
 * The windowing store. One per app. All mutations are pure updates on `state`; the React host renders
 * windows/groups and reports pointer events (drag positions, group bounds) back.
 */
export class WindowManager {
  private _state: WindowState;
  private listeners = new Set<Listener>();
  private seq = 0;
  /** Group bounds in root coordinates, reported by the UI for drop targeting: groupId → [left, top, right, bottom]. */
  readonly groupBounds = new Map<string, [number, number, number, number]>();
  windowDefaults: (type: WindowType) => WindowSettings = () => defaultSettings();
  /** From the active behaviour theme (`windows` group); the runtime sets it on every swap. */
  placement: WindowPlacementRules = { ...DEFAULT_WINDOW_PLACEMENT };
  /** The viewport the UI reports (for `center` stacking and keeping windows on screen); null = unknown. */
  viewport: { width: number; height: number } | null = null;
  /**
   * Where the app's fixed chrome along the top ends (banner, menu bar, banner strip), read when a window opens; the UI
   * sets it. New floating windows open below it so they never cover what is tapped there (0 = no chrome / unknown).
   */
  chromeTop: () => number = () => 0;
  /** Last position per remember-key (title or origin) for `stack: remember`. */
  private readonly remembered = new Map<string, { x: number; y: number }>();
  setPlacement(rules: Partial<WindowPlacementRules>) { this.placement = { ...DEFAULT_WINDOW_PLACEMENT, ...rules }; }
  private rememberKey(w: WindowSpec) { return w.origin ?? w.title; }

  constructor(readonly mainWindowId = 'main') {
    this._state = { windows: [this.spec(mainWindowId, 'main', 'Main', { toolbarEnabled: false, closable: false })], groups: {}, layouts: {}, focused: mainWindowId, drag: null };
  }
  get state() { return this._state; }
  subscribe(fn: Listener) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private set(f: (s: WindowState) => WindowState) { const n = f(this._state); if (n !== this._state) { this._state = n; this.listeners.forEach((l) => l(n)); } }
  private nextId(prefix: string) { return `${prefix}-${++this.seq}-${(Date.now() & 0xffff).toString(36)}`; }
  /** the interface scope new windows are stamped with (the runtime sets it on `enterScope`) */
  scopeHint = '';
  private spec(id: string, type: WindowType, title: string, o: Partial<WindowSpec> = {}): WindowSpec {
    return { id, type, title, scope: this.scopeHint, toolbarsAllowed: true, toolbarEnabled: type !== 'main', origin: null, settings: this.windowDefaults(type), x: 40, y: 80, width: 360, height: 420, minimized: null, minimizedAtX: 0, minimizedAtY: 0, closable: true, z: 0, mode: 'tree', ...o };
  }
  private topZ(s: WindowState) { return Math.max(0, ...s.windows.map((w) => w.z)) + 1; }

  /* ---------- groups & tabs ---------- */

  /** Opens tabs in a new group inside `windowId` (main by default). If the window has a layout, the new group is added as a horizontal split. */
  openGroup(tabs: TabSpec[], windowId = this.mainWindowId): string {
    const gid = this.nextId('group');
    this.set((s) => {
      const cur = s.layouts[windowId];
      const layout: Pane = cur ? { kind: 'split', vertical: false, children: [cur, { kind: 'leaf', groupId: gid }], weights: [1, 1] } : { kind: 'leaf', groupId: gid };
      return { ...s, groups: { ...s.groups, [gid]: { id: gid, tabs, active: 0, windowId } }, layouts: { ...s.layouts, [windowId]: layout } };
    });
    return gid;
  }

  /** Opens the tabs in a brand-new floating window (what Compare does). */
  openFloating(tabs: TabSpec[], title: string, type: WindowType = 'floating', width = 380, height = 460, x?: number, y?: number, opts: Partial<Pick<WindowSpec, 'frame' | 'minWidth' | 'minHeight' | 'toolbarsAllowed'>> = {}): string {
    const wid = this.nextId('win');
    const count = this._state.windows.filter(isFloating).length;
    const at = placeNewWindow(this.placement, count, { width, height }, this.viewport, this.remembered.get(title) ?? null);
    // below the top chrome, shrunk to fit under it when the viewport is known (never under the minimum height)
    const top = Math.max(0, Math.round(this.chromeTop()));
    const wy = Math.max(y ?? at.y, top);
    const h = this.viewport ? Math.max(Math.min(height, this.viewport.height - wy), Math.min(height, opts.minHeight ?? 160)) : height;
    this.set((s) => ({ ...s, windows: [...s.windows, this.spec(wid, type, title, { toolbarEnabled: type !== 'element', ...opts, x: x ?? at.x, y: wy, width, height: h, z: this.topZ(s) })], focused: wid }));
    this.openGroup(tabs, wid);
    return wid;
  }

  activate(groupId: string, index: number) { this.set((s) => { const g = s.groups[groupId]; if (!g) return s; return { ...s, groups: { ...s.groups, [groupId]: { ...g, active: Math.max(0, Math.min(index, g.tabs.length - 1)) } } }; }); }

  closeTab(tabId: string) {
    this.set((s) => {
      const g = Object.values(s.groups).find((gr) => gr.tabs.some((t) => t.id === tabId)); if (!g) return s;
      const tabs = g.tabs.filter((t) => t.id !== tabId);
      return tabs.length === 0 ? this.removeGroup(s, g.id) : { ...s, groups: { ...s.groups, [g.id]: { ...g, tabs, active: Math.min(g.active, tabs.length - 1) } } };
    });
  }

  private removeGroup(s: WindowState, groupId: string, keepGroup = false): WindowState {
    const g = s.groups[groupId]; if (!g) return s;
    const cur = s.layouts[g.windowId];
    const layout = cur ? paneRemove(cur, groupId) : null;
    const groups = { ...s.groups }; if (!keepGroup) delete groups[groupId];
    const layouts = { ...s.layouts }; if (layout) layouts[g.windowId] = layout; else delete layouts[g.windowId];
    let out: WindowState = { ...s, groups, layouts };
    const w = out.windows.find((x) => x.id === g.windowId);
    if (!layout && w && isFloating(w)) out = { ...out, windows: out.windows.filter((x) => x.id !== w.id), focused: this.mainWindowId };
    return out;
  }

  /** Add a tab to an existing group at `index` (-1 = end) and make it active (a terminal's "+" button). */
  addTab(groupId: string, tab: TabSpec, index = -1) {
    this.set((s) => {
      const g = s.groups[groupId]; if (!g || g.tabs.some((t) => t.id === tab.id)) return s;
      const tabs = [...g.tabs]; tabs.splice(index < 0 ? tabs.length : Math.max(0, Math.min(index, tabs.length)), 0, tab);
      return { ...s, groups: { ...s.groups, [groupId]: { ...g, tabs, active: tabs.indexOf(tab) } } };
    });
  }

  /** Rename a tab wherever it is. */
  renameTab(tabId: string, title: string) {
    this.set((s) => {
      const g = Object.values(s.groups).find((gr) => gr.tabs.some((t) => t.id === tabId)); if (!g) return s;
      return { ...s, groups: { ...s.groups, [g.id]: { ...g, tabs: g.tabs.map((t) => (t.id === tabId ? { ...t, title } : t)) } } };
    });
  }

  /** The group a tab is in (null when it's gone). */
  groupOf(tabId: string): string | null {
    return Object.values(this._state.groups).find((g) => g.tabs.some((t) => t.id === tabId))?.id ?? null;
  }

  /** Move a tab to another group (any window) at `index` (-1 = end). Empty source groups disappear; an emptied floating window closes. */
  moveTab(tabId: string, toGroup: string, index = -1) {
    this.set((s) => {
      const from = Object.values(s.groups).find((gr) => gr.tabs.some((t) => t.id === tabId)); if (!from) return s;
      const tab = from.tabs.find((t) => t.id === tabId)!;
      if (from.id === toGroup) {
        const list = from.tabs.filter((t) => t !== tab); list.splice(index < 0 ? list.length : Math.max(0, Math.min(index, list.length)), 0, tab);
        return { ...s, groups: { ...s.groups, [from.id]: { ...from, tabs: list, active: list.indexOf(tab) } } };
      }
      const target = s.groups[toGroup]; if (!target) return s;
      const remaining = from.tabs.filter((t) => t !== tab);
      const tList = [...target.tabs]; tList.splice(index < 0 ? tList.length : Math.max(0, Math.min(index, tList.length)), 0, tab);
      let out: WindowState = { ...s, groups: { ...s.groups, [toGroup]: { ...target, tabs: tList, active: tList.indexOf(tab) }, [from.id]: { ...from, tabs: remaining, active: Math.min(from.active, Math.max(0, remaining.length - 1)) } } };
      if (remaining.length === 0) out = this.removeGroup(out, from.id);
      return out;
    });
  }

  /** Drop at root coordinates: the group whose reported bounds contain the point receives the tab. */
  dropAt(tabId: string, x: number, y: number): boolean {
    for (const [gid, b] of this.groupBounds) if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) { this.moveTab(tabId, gid); return true; }
    return false;
  }
  dragStart(tabId: string, fromGroup: string, x: number, y: number) { this.set((s) => ({ ...s, drag: { tabId, fromGroup, x, y }, dockPreview: null })); }
  /** One step of a tab drag: the ghost follows, and the dock preview says where the tab would land (null = nowhere). */
  dragMove(x: number, y: number) { this.set((s) => (s.drag ? { ...s, drag: { ...s.drag, x, y }, dockPreview: this.dockPreviewAt(s, s.drag.tabId, x, y) } : s)); }
  /** The drag ends: a dock drop zone wins, else the group under the point takes the tab (older hosts). */
  dragEnd(): boolean {
    const d = this._state.drag, p = this._state.dockPreview ?? null; if (!d) return false;
    this.set((s) => ({ ...s, drag: null, dockPreview: null }));
    if (p) return this.dropTab(d.tabId, p.windowId, p.drop);
    return this.dropAt(d.tabId, d.x, d.y);
  }

  /* ---------- dock@1: drop zones, pane limit, splitters, snapshots, presets (dock-engine s1) ---------- */

  /** The dock rules in force (pane limit, weight floor, zone bands); the runtime may set them from an asset. */
  dockRules: DockRules = { ...DEFAULT_DOCK_RULES };
  setDockRules(rules: Partial<DockRules>) { this.dockRules = normalizeDockRules({ ...this.dockRules, ...rules }); }
  /** Dock host rects in root coordinates, reported by the UI (windowId → rect); a tab dragged outside every host lands nowhere. */
  readonly hostBounds = new Map<string, Rect>();
  /** Header heights the UI reports per group (px); absent = `dockRules.headerBand`. */
  readonly groupHeaders = new Map<string, number>();
  /** Right edges (root x) of each group's tabs, in order, for header drops at a position. */
  readonly tabEdges = new Map<string, number[]>();

  private boxesOf(s: WindowState, windowId: string): GroupBox[] {
    const out: GroupBox[] = [];
    for (const [gid, b] of this.groupBounds) {
      const g = s.groups[gid]; if (!g || g.windowId !== windowId) continue;
      const box: GroupBox = { groupId: gid, rect: { x: b[0], y: b[1], width: b[2] - b[0], height: b[3] - b[1] } };
      const h = this.groupHeaders.get(gid); if (h !== undefined) box.header = h;
      out.push(box);
    }
    return out;
  }
  /** The dock state of one window: its tree and every group (the dragged tab may come from another window). */
  dockState(windowId: string, s: WindowState = this._state): DockState { return { tree: s.layouts[windowId] ?? null, groups: s.groups }; }
  /** Hosts under a point, topmost first (floating windows above the main window). */
  private hostsAt(s: WindowState, x: number, y: number): string[] {
    const z = (wid: string) => (wid === this.mainWindowId ? -1 : s.windows.find((w) => w.id === wid)?.z ?? 0);
    return [...this.hostBounds.entries()].filter(([, r]) => rectContains(r, x, y)).map(([wid]) => wid).sort((a, b) => z(b) - z(a));
  }
  private dockPreviewAt(s: WindowState, tabId: string, x: number, y: number): DockDropPreview | null {
    for (const wid of this.hostsAt(s, x, y)) {
      const host = this.hostBounds.get(wid)!; const boxes = this.boxesOf(s, wid);
      const drop = dockDropAt(host, boxes, x, y, this.dockRules, (gid) => this.tabEdges.get(gid));
      if (!drop) continue;
      const box = drop.target === 'group' ? boxes.find((b) => b.groupId === drop.groupId) ?? null : null;
      return { windowId: wid, drop, rect: dockDropRect(drop, host, box, this.dockRules), limited: dropIsLimited(this.dockState(wid, s), tabId, drop, this.dockRules) };
    }
    return null;
  }
  /** Where a tab would land now (for hosts that draw their own overlay); null = nowhere. */
  previewDrop(tabId: string, x: number, y: number): DockDropPreview | null { return this.dockPreviewAt(this._state, tabId, x, y); }

  /**
   * Drop a tab into `windowId` at a zone (dock@1). The tab leaves its group wherever it was (an emptied floating window
   * closes); over the pane limit a side drop joins the target pane as a tab. False when nothing changed.
   */
  dropTab(tabId: string, windowId: string, drop: DockDrop): boolean {
    const from = Object.values(this._state.groups).find((g) => g.tabs.some((t) => t.id === tabId)); if (!from) return false;
    if (!this._state.windows.some((w) => w.id === windowId)) return false;
    const gid = this.nextId('group');
    let changed = false;
    this.set((s) => {
      const before = this.dockState(windowId, s);
      const after = applyDockDrop(before, tabId, drop, gid, windowId, this.dockRules);
      if (after === before) return s;
      changed = true;
      const layouts = { ...s.layouts }; if (after.tree) layouts[windowId] = after.tree; else delete layouts[windowId];
      let out: WindowState = { ...s, groups: after.groups, layouts };
      // the source pane emptied in another window: take its leaf out there, and close that window when it was floating
      if (!after.groups[from.id] && from.windowId !== windowId) {
        const t = removePane(out.layouts[from.windowId] ?? null, from.id, this.dockRules.minWeight);
        const l = { ...out.layouts }; if (t) l[from.windowId] = t; else delete l[from.windowId];
        out = { ...out, layouts: l };
        const w = out.windows.find((x) => x.id === from.windowId);
        if (!t && w && isFloating(w)) out = { ...out, windows: out.windows.filter((x) => x.id !== w.id), focused: windowId };
      }
      return out;
    });
    return changed;
  }

  /** Open `tabs` in a new pane on `side` of a group (or join the group when the pane limit is reached). Returns the pane's group id. */
  splitGroup(groupId: string, side: 'left' | 'right' | 'top' | 'bottom', tabs: TabSpec[]): string | null {
    const g = this._state.groups[groupId]; if (!g || !tabs.length) return null;
    const limited = (this._state.layouts[g.windowId] ? paneGroups(this._state.layouts[g.windowId]!).length : 0) + 1 > this.dockRules.paneLimit;
    if (limited) { tabs.forEach((t) => this.addTab(groupId, t)); return groupId; }
    const gid = this.nextId('group');
    this.set((s) => {
      const cur = s.layouts[g.windowId] ?? { kind: 'leaf' as const, groupId };
      return { ...s, groups: { ...s.groups, [gid]: { id: gid, tabs, active: 0, windowId: g.windowId } }, layouts: { ...s.layouts, [g.windowId]: splitPane(cur, groupId, side, gid, this.dockRules.splitRatio, this.dockRules.minWeight) } };
    });
    return gid;
  }
  /** Open `tabs` in a new pane along a whole side of a window's dock (`root` drop). */
  splitWindow(windowId: string, side: 'left' | 'right' | 'top' | 'bottom', tabs: TabSpec[]): string | null {
    if (!tabs.length || !this._state.windows.some((w) => w.id === windowId)) return null;
    const cur = this._state.layouts[windowId] ?? null;
    if (cur && paneGroups(cur).length + 1 > this.dockRules.paneLimit) { const first = paneGroups(cur)[0]!; tabs.forEach((t) => this.addTab(first, t)); return first; }
    const gid = this.nextId('group');
    this.set((s) => ({ ...s, groups: { ...s.groups, [gid]: { id: gid, tabs, active: 0, windowId } }, layouts: { ...s.layouts, [windowId]: splitRoot(s.layouts[windowId] ?? null, side, gid, this.dockRules.rootRatio, this.dockRules.minWeight) } }));
    return gid;
  }
  /** Drag the divider after child `index` of the split at `path` in a window's tree by `delta` (share of the split, + = towards the end). */
  resizeSplit(windowId: string, path: PanePath, index: number, delta: number) {
    this.set((s) => { const cur = s.layouts[windowId]; if (!cur) return s; const next = resizeSplitTree(cur, path, index, delta, this.dockRules.minWeight); return next === cur ? s : { ...s, layouts: { ...s.layouts, [windowId]: next } }; });
  }
  /** Re-dock a floating window into a zone of another window (default main): its tabs land in one new pane there. */
  redockInto(windowId: string, drop: DockDrop, into = this.mainWindowId): boolean {
    const w = this._state.windows.find((x) => x.id === windowId); if (!w || !isFloating(w) || windowId === into) return false;
    const tabs = (this._state.layouts[windowId] ? paneGroups(this._state.layouts[windowId]!) : []).flatMap((gid) => this._state.groups[gid]?.tabs ?? []);
    const first = tabs[0]; if (!first) return false;
    if (!this.dropTab(first.id, into, drop)) return false;
    const gid = this.groupOf(first.id);
    for (const t of tabs.slice(1)) if (gid) this.dropTab(t.id, into, { target: 'group', groupId: gid, zone: 'centre' });
    if (this._state.windows.some((x) => x.id === windowId)) this.close(windowId);
    return true;
  }
  /** How many panes a window's dock has. */
  paneCount(windowId = this.mainWindowId): number { const t = this._state.layouts[windowId]; return t ? paneGroups(t).length : 0; }
  paneLimitReached(windowId = this.mainWindowId): boolean { return this.paneCount(windowId) >= this.dockRules.paneLimit; }
  /** A JSON-safe snapshot of a window's dock (dock@1), or null when it has none. */
  snapshot(windowId = this.mainWindowId): DockSnapshot | null { const t = this._state.layouts[windowId]; return t ? serializeDock(this.dockState(windowId), t) : null; }
  /** Restore a snapshot into a window (its current groups go). False when the snapshot holds nothing usable. */
  restoreLayout(raw: unknown, windowId = this.mainWindowId): boolean {
    const r = restoreDock(raw, windowId, this.dockRules); if (!r?.tree) return false;
    this.set((s) => {
      const groups: Record<string, TabGroup> = {};
      for (const g of Object.values(s.groups)) if (g.windowId !== windowId) groups[g.id] = g;
      for (const g of Object.values(r.groups)) groups[g.id] = g;
      return { ...s, groups, layouts: { ...s.layouts, [windowId]: r.tree! } };
    });
    return true;
  }
  /** Lay a window's open tabs out on a preset (dock-layout@1): spread evenly over its panes, ids reused first. */
  applyPreset(data: DockLayoutData, windowId = this.mainWindowId): boolean {
    if (!this._state.windows.some((w) => w.id === windowId)) return false;
    let changed = false;
    this.set((s) => {
      // only this window's groups take part; the other windows keep theirs
      const own: Record<string, TabGroup> = {}; const others: Record<string, TabGroup> = {};
      for (const g of Object.values(s.groups)) (g.windowId === windowId ? own : others)[g.id] = g;
      const before: DockState = { tree: s.layouts[windowId] ?? null, groups: own };
      const after = applyDockPreset(before, data, windowId, () => this.nextId('group'), this.dockRules);
      if (after === before || !after.tree) return s;
      changed = true;
      return { ...s, groups: { ...others, ...after.groups }, layouts: { ...s.layouts, [windowId]: after.tree } };
    });
    return changed;
  }

  /* ---------- split ---------- */

  /** Split a group: its tabs are divided evenly across the new groups (5 tabs split in two → 3 + 2); GRID uses rows × cols. */
  split(groupId: string, mode: SplitMode, rows = 2, cols = 2) {
    this.set((s) => {
      const g = s.groups[groupId]; if (!g) return s;
      const n = mode === 'four' ? 4 : mode === 'grid' ? Math.max(1, rows * cols) : 2;
      const parts = distribute(g.tabs, n);
      const ids = parts.map((_, i) => (i === 0 ? groupId : this.nextId('group')));
      const groups = { ...s.groups };
      parts.forEach((tabs, i) => { const id = ids[i] ?? groupId; groups[id] = { id, tabs, active: 0, windowId: g.windowId }; });
      const leaves: Pane[] = ids.map((id) => ({ kind: 'leaf', groupId: id }));
      const pane: Pane = mode === 'vertical' ? { kind: 'split', vertical: true, children: leaves, weights: ids.map(() => 1) }
        : mode === 'horizontal' ? { kind: 'split', vertical: false, children: leaves, weights: ids.map(() => 1) }
        : mode === 'four' ? { kind: 'grid', rows: 2, cols: 2, cells: leaves } : { kind: 'grid', rows, cols, cells: leaves };
      const cur = s.layouts[g.windowId];
      return { ...s, groups, layouts: { ...s.layouts, [g.windowId]: cur ? paneReplace(cur, groupId, pane) : pane } };
    });
  }

  /* ---------- undock / dock ---------- */

  /** Undock a tab group into a new floating window of type DOCK (toolbar forced on). */
  undock(groupId: string, title?: string): string | null {
    const g = this._state.groups[groupId]; if (!g) return null;
    const wid = this.nextId('win');
    this.set((s) => {
      let out = this.removeGroup(s, groupId, true);
      const at = placeNewWindow(this.placement, s.windows.filter(isFloating).length, { width: 360, height: 420 }, this.viewport, this.remembered.get(groupId) ?? null);
      const w = this.spec(wid, 'dock', title ?? activeTab(g)?.title ?? 'Tabs', { toolbarEnabled: true, origin: groupId, x: at.x + 8, y: at.y + 24, z: this.topZ(s) });
      out = { ...out, windows: [...out.windows, w], groups: { ...out.groups, [groupId]: { ...g, windowId: wid } }, layouts: { ...out.layouts, [wid]: { kind: 'leaf', groupId } }, focused: wid };
      return out;
    });
    return wid;
  }

  /** Dock every group of a floating window back into the main window (as horizontal splits). */
  redock(windowId: string) {
    this.set((s) => {
      const w = s.windows.find((x) => x.id === windowId); if (!w || !isFloating(w)) return s;
      const gids = s.layouts[windowId] ? paneGroups(s.layouts[windowId]) : [];
      const groups = { ...s.groups }; let layout: Pane | undefined = s.layouts[this.mainWindowId];
      for (const gid of gids) { const g = groups[gid]; if (!g) continue; groups[gid] = { ...g, windowId: this.mainWindowId }; layout = layout ? { kind: 'split', vertical: false, children: [layout, { kind: 'leaf', groupId: gid }], weights: [1, 1] } : { kind: 'leaf', groupId: gid }; }
      const layouts = { ...s.layouts }; delete layouts[windowId]; if (layout) layouts[this.mainWindowId] = layout;
      return { ...s, windows: s.windows.filter((x) => x.id !== windowId), groups, layouts, focused: this.mainWindowId };
    });
  }

  close(windowId: string) {
    this.set((s) => { const gids = new Set(s.layouts[windowId] ? paneGroups(s.layouts[windowId]) : []); const groups = { ...s.groups }; gids.forEach((g) => delete groups[g]); const layouts = { ...s.layouts }; delete layouts[windowId]; return { ...s, windows: s.windows.filter((x) => x.id !== windowId), groups, layouts, focused: this.mainWindowId }; });
  }
  focus(windowId: string) { this.set((s) => { const top = this.topZ(s); return { ...s, windows: s.windows.map((w) => (w.id === windowId ? { ...w, z: top } : w)), focused: windowId }; }); }
  move(windowId: string, dx: number, dy: number) { this.update(windowId, (w) => this.remember({ ...w, x: w.x + dx, y: w.y + dy })); }
  moveTo(windowId: string, x: number, y: number) { this.update(windowId, (w) => this.remember({ ...w, x, y })); }
  /** Called when a drag ends: applies the preview (zone / split), the no-overlap rule and the grid, then remembers where it is. */
  settle(windowId: string) {
    const prev = this._state.preview ?? null; this.splitArm = null;
    this.set((s) => {
      let windows = s.windows;
      const w = windows.find((x) => x.id === windowId); if (!w) return { ...s, preview: null };
      if (prev?.kind === 'zone') windows = windows.map((x) => (x.id === windowId ? { ...x, ...prev.rect, maximized: prev.zone === 'top' ? true : false, restore: prev.zone === 'top' ? rectOf(w) : null } : x));
      else if (prev?.kind === 'split' && prev.target && prev.targetRect) windows = windows.map((x) => (x.id === windowId ? { ...x, ...prev.rect, maximized: false, restore: null } : x.id === prev.target ? { ...x, ...prev.targetRect, maximized: false, restore: null } : x));
      else if (this.snapRules.noOverlap) {
        const others = windows.filter((x) => x.id !== windowId && isFloating(x) && !x.minimized).map(rectOf);
        windows = windows.map((x) => (x.id === windowId ? { ...x, ...resolveOverlap(rectOf(x), others) } : x));
      }
      windows = windows.map((x) => (x.id === windowId && !isMaximized(x) ? this.remember({ ...x, x: snapCoord(x.x, this.placement), y: snapCoord(x.y, this.placement) }) : x));
      return { ...s, windows, preview: null };
    });
  }

  /* ---------- snapping while dragging (s18) ---------- */

  snapRules: SnapRules = { ...DEFAULT_SNAP_RULES };
  setSnapRules(rules: Partial<SnapRules>) { this.snapRules = { ...DEFAULT_SNAP_RULES, ...rules }; }
  private splitArm: SplitArm | null = null;
  /** The other floating windows a drag can snap to or drop on (visible, not the one moving), with ids. */
  private dragTargets(windowId: string) { return this._state.windows.filter((x) => x.id !== windowId && isFloating(x) && !x.minimized).map((x) => ({ ...rectOf(x), z: x.z, id: x.id })); }
  /**
   * One step of a title-bar drag: `x`, `y` = where the window would be unsnapped (pointer minus grab offset), (px, py)
   * = the pointer, `now` = the clock for the split dwell. Pulls the rect onto screen and window edges, and previews a
   * half / quarter zone when the pointer is at a viewport edge, or a split when it has rested over another window.
   * Returns the preview (null = none). The window itself follows the snapped rect.
   */
  dragTo(windowId: string, x: number, y: number, px: number, py: number, now = Date.now()): DragPreview | null {
    const w = this._state.windows.find((v) => v.id === windowId); if (!w) return null;
    const rules = this.snapRules; const others = this.dragTargets(windowId);
    const snapped = snapRect({ x, y, width: w.width, height: w.height }, this.viewport, others, rules).rect;
    let preview: DragPreview | null = null;
    const zone = rules.zones && this.viewport ? snapZoneAt(px, py, this.viewport, rules.zoneMargin) : null;
    if (zone) { preview = { kind: 'zone', zone, rect: snapZoneRect(zone, this.workArea ?? maximizedRect(this.viewport!)) }; this.splitArm = null; }
    else if (rules.split) {
      const i = topmostAt(others, px, py); const target = i >= 0 ? others[i]! : null;
      this.splitArm = armSplit(this.splitArm, target?.id ?? null, now, rules.splitDwellMs);
      if (target && this.splitArm.armed) { const d = splitDrop(target, px, py); preview = { kind: 'split', rect: d.dropped, target: target.id, side: d.side, targetRect: d.target }; }
    }
    this.set((s) => ({ ...s, windows: s.windows.map((v) => (v.id === windowId ? { ...v, x: snapped.x, y: snapped.y } : v)), preview }));
    return preview;
  }
  /** Drop the dragged window straight into a zone (keyboard / menu: Win+Left, etc.). */
  snapTo(windowId: string, zone: SnapZone) {
    const area = this.workArea ?? maximizedRect(this.vp());
    this.update(windowId, (w) => (zone === 'top' ? maximizeWindow(w, this.vp(), this.workArea) : this.remember({ ...w, ...snapZoneRect(zone, area), maximized: false, restore: null })));
  }
  /** Split `targetId` with `windowId` dropped on it at (px, py): the dropped window takes the nearer half. */
  splitOnto(windowId: string, targetId: string, px: number, py: number): SplitDrop | null {
    const t = this._state.windows.find((v) => v.id === targetId); if (!t || windowId === targetId) return null;
    const d = splitDrop(rectOf(t), px, py);
    this.set((s) => ({ ...s, windows: s.windows.map((v) => (v.id === windowId ? this.remember({ ...v, ...d.dropped, maximized: false, restore: null }) : v.id === targetId ? { ...v, ...d.target, maximized: false, restore: null } : v)) }));
    return d;
  }
  resize(windowId: string, width: number, height: number) { this.update(windowId, (w) => { const l = limitsOf(w); return { ...w, width: Math.max(l.minWidth, snapCoord(width, this.placement)), height: Math.max(l.minHeight, snapCoord(height, this.placement)), maximized: false, restore: null, ...(w.fullScreen ? { fullScreen: false } : {}) }; }); }
  /** Resize from any of the 8 handles: `start` is the rect when the drag began, (dx, dy) the pointer travel since. Leaves maximized. */
  resizeFrom(windowId: string, edge: ResizeEdge, start: Rect, dx: number, dy: number) { this.update(windowId, (w) => ({ ...w, ...resizeRect(start, edge, dx, dy, limitsOf(w)), maximized: false, restore: null, ...(w.fullScreen ? { fullScreen: false } : {}) })); }
  /** Set a window's own size floor (null = back to WINDOW_MIN); the current size grows to meet it. */
  setMinSize(windowId: string, minWidth: number | null, minHeight: number | null) {
    this.update(windowId, (w) => { const n = { ...w, minWidth: minWidth ?? undefined, minHeight: minHeight ?? undefined }; const l = limitsOf(n); return { ...n, width: Math.max(l.minWidth, w.width), height: Math.max(l.minHeight, w.height) }; });
  }
  /** Who draws the title bar (frameless content gets the frame hooks). */
  setFrame(windowId: string, frame: WindowFrame) { this.update(windowId, (w) => ({ ...w, frame })); }

  /* ---------- maximize / restore ---------- */

  /** The area a maximized window fills; null = the whole viewport. The UI sets it when fixed chrome (a banner) should stay visible. */
  workArea: Rect | null = null;
  private vp() { return this.viewport ?? { width: 1280, height: 800 }; }
  maximize(windowId: string) { this.update(windowId, (w) => maximizeWindow(leaveFullScreen(w), this.vp(), this.workArea)); this.focus(windowId); }
  /** Back from maximized to the remembered rect. */
  unmaximize(windowId: string) { this.update(windowId, (w) => this.remember(restoreWindow(w))); }
  toggleMaximize(windowId: string) { const w = this._state.windows.find((x) => x.id === windowId); if (!w) return; if (isMaximized(w)) this.unmaximize(windowId); else this.maximize(windowId); }
  /** A title-bar drag that starts on a maximized window: restore it under the pointer first (Windows behaviour). Returns the restored rect. */
  dragRestore(windowId: string, pointerX: number, pointerY: number, grabOffsetY = 0): Rect | null {
    const w = this._state.windows.find((x) => x.id === windowId); if (!w || !isMaximized(w)) return null;
    const r = dragRestore(w, pointerX, pointerY, grabOffsetY);
    this.update(windowId, () => r);
    return rectOf(r);
  }
  /* ---------- floating app windows (window-float@1) ---------- */

  /** The whole screen, for full screen; null = the viewport (hosts whose viewport is the work area's far corner set it). */
  screen: { width: number; height: number } | null = null;
  private screenSize() { return this.screen ?? this.vp(); }
  /** The room windows float in: the work area, else the viewport. */
  floatArea(): Rect { return this.workArea ?? maximizedRect(this.vp()); }
  private floaters(except?: string) { return this._state.windows.filter((w) => isFloating(w) && w.id !== except); }
  /**
   * Open an app window the window-float@1 way: floating, at a size that fits the screen with the desktop showing
   * around it, a step to the side of the last one opened; or, with a saved `place`, at the size and place it had (in
   * full screen if it was), brought into view. Never maximized. `minWidth` / `minHeight` are the app's smallest size.
   */
  openFloat(tabs: TabSpec[], title: string, o: { preferred: { width: number; height: number }; minWidth?: number; minHeight?: number; place?: unknown; type?: WindowType; frame?: WindowFrame; toolbarsAllowed?: boolean }): string {
    const limits = limitsOf(o), area = this.floatArea();
    const plan = planOpen({ area, preferred: o.preferred, limits, others: this.floaters().map(floatRect), place: o.place });
    const wid = this.nextId('win');
    const extra: Partial<WindowSpec> = { ...(o.minWidth !== undefined ? { minWidth: o.minWidth } : {}), ...(o.minHeight !== undefined ? { minHeight: o.minHeight } : {}), ...(o.frame ? { frame: o.frame } : {}), ...(o.toolbarsAllowed !== undefined ? { toolbarsAllowed: o.toolbarsAllowed } : {}) };
    const type = o.type ?? 'floating';
    this.set((s) => {
      const w = this.spec(wid, type, title, { toolbarEnabled: type !== 'element', ...extra, ...plan.rect, z: this.topZ(s) });
      return { ...s, windows: [...s.windows, plan.fullScreen ? enterFullScreen(w, this.screenSize()) : w], focused: wid };
    });
    this.openGroup(tabs, wid);
    return wid;
  }
  /** Full screen: over the whole screen, the dock included; and back to the size and place it had. */
  enterFullScreen(windowId: string) { this.update(windowId, (w) => enterFullScreen(w, this.screenSize())); this.focus(windowId); }
  leaveFullScreen(windowId: string) { this.update(windowId, (w) => this.remember(leaveFullScreen(w))); }
  toggleFullScreen(windowId: string) { const w = this._state.windows.find((x) => x.id === windowId); if (!w) return; if (isFullScreen(w)) this.leaveFullScreen(windowId); else this.enterFullScreen(windowId); }
  /** "Put it back": out of full screen or maximized. */
  putBack(windowId: string) { this.update(windowId, (w) => this.remember(putBack(w))); }
  /** "Make it bigger" / "smaller" (`by` < 0), and "move it left / right / up / down". A full-screen or maximized window is put back first. */
  grow(windowId: string, by: number = FLOAT_GROW) { this.update(windowId, (w) => { const f = putBack(w); return this.remember({ ...f, ...growRect(rectOf(f), this.floatArea(), by, limitsOf(f)) }); }); }
  nudge(windowId: string, side: NudgeSide) { this.update(windowId, (w) => { const f = putBack(w); return this.remember({ ...f, ...nudgeRect(rectOf(f), this.floatArea(), side) }); }); }
  /** The screen changed: set `viewport`, `workArea` (and `screen`) first, then every floating window is brought back into view. */
  refit() { const area = this.floatArea(), screen = this.screenSize(); this.set((s) => { let changed = false; const windows = s.windows.map((w) => { if (!isFloating(w)) return w; const n = refitWindow(w, area, screen); if (n !== w) changed = true; return n; }); return changed ? { ...s, windows } : s; }); }
  /** A drag ended: keep the window where its title bar can still be reached (hosts that never want a window lost call it after `settle`). */
  keepReachable(windowId: string) { this.update(windowId, (w) => (isFullScreen(w) || isMaximized(w) ? w : this.remember({ ...w, ...keepReachable(rectOf(w), this.floatArea()) }))); }
  /** The state to save for a window (`savePlace`), or null when it is gone. */
  placeOf(windowId: string): WindowPlace | null { const w = this._state.windows.find((x) => x.id === windowId); return w ? savePlace(w, this.screenSize()) : null; }

  private remember(w: WindowSpec): WindowSpec { this.remembered.set(this.rememberKey(w), { x: w.x, y: w.y }); return w; }
  setSettings(windowId: string, settings: WindowSettings) { this.update(windowId, (w) => ({ ...w, settings })); }
  setMode(windowId: string, mode: string) { this.update(windowId, (w) => ({ ...w, mode })); }
  setToolbar(windowId: string, enabled: boolean) { this.update(windowId, (w) => (!w.toolbarsAllowed ? w : { ...w, toolbarEnabled: enabled || forcesToolbar(w) })); }

  /* ---------- minimize ---------- */

  /** Can windows minimize at all under the current rules? (`minimize: none` hides the buttons.) */
  get canMinimize() { return this.placement.minimize !== 'none'; }
  minimize(windowId: string, target: MinimizeTarget, atX = 0, atY = 0) { const t = minimizeTargetFor(this.placement, target); if (!t) return; this.update(windowId, (w) => ({ ...w, minimized: t, minimizedAtX: atX, minimizedAtY: atY })); }
  restore(windowId: string) { this.update(windowId, (w) => ({ ...w, minimized: null })); this.focus(windowId); }
  /** "Minimize to title bar at screen location which cycles through all corners": each call moves the window's corner on. */
  minimizeToNextCorner(windowId: string) { if (!this.canMinimize) return; this.update(windowId, (w) => ({ ...w, minimized: 'corner-titlebar', settings: { ...w.settings, corner: w.minimized === 'corner-titlebar' ? nextCorner(w.settings.corner) : w.settings.corner } })); }
  minimizedAt(corner: Corner) { return this._state.windows.filter((w) => w.minimized === 'corner-titlebar' && w.settings.corner === corner); }

  private update(windowId: string, f: (w: WindowSpec) => WindowSpec) { this.set((s) => ({ ...s, windows: s.windows.map((w) => (w.id === windowId ? f(w) : w)) })); }

  /* ---------- menus ---------- */

  /** Context-menu items for the `tab-group` target (payload = group id) with the Split submenu. */
  groupMenu(): MenuEntry[] {
    return [
      { id: 'undock', label: 'Undock to floating window', icon: 'external', action: 'windows.undock:{payload}' },
      { id: 'split', label: 'Split', icon: 'grid', items: [
        { id: 'split-v', label: 'Vertical', icon: 'layout', action: 'windows.split:{payload}:vertical' },
        { id: 'split-h', label: 'Horizontal', icon: 'layout', action: 'windows.split:{payload}:horizontal' },
        { id: 'split-4', label: 'Four-way', icon: 'grid', action: 'windows.split:{payload}:four' },
        { id: 'split-grid', label: 'Custom grid…', icon: 'grid', action: 'dialog:split-grid:{payload}' },
      ] },
      { id: 'layout', label: 'Pane layout…', icon: 'layout', action: 'dialog:dock-layout:{payload}' },
      { id: 's1', separator: true },
      { id: 'close-group', label: 'Close group', icon: 'x', action: 'windows.closeGroup:{payload}' },
    ];
  }
  /** Context-menu items for the `window-title` target (payload = window id). */
  windowMenu(): MenuEntry[] {
    return [
      { id: 'settings', label: 'Window settings…', icon: 'settings', action: 'dialog:window-settings:{payload}' },
      { id: 'redock', label: 'Redock', icon: 'download', action: 'windows.redock:{payload}' },
      { id: 'redock-into', label: 'Redock into…', icon: 'download', items: [
        { id: 'redock-left', label: 'Left of the dock', icon: 'layout', action: 'windows.redockInto:{payload}:left' },
        { id: 'redock-right', label: 'Right of the dock', icon: 'layout', action: 'windows.redockInto:{payload}:right' },
        { id: 'redock-top', label: 'Top of the dock', icon: 'layout', action: 'windows.redockInto:{payload}:top' },
        { id: 'redock-bottom', label: 'Bottom of the dock', icon: 'layout', action: 'windows.redockInto:{payload}:bottom' },
      ] },
      { id: 'maximize', label: 'Maximize / restore', icon: 'maximize', action: 'windows.maximize:{payload}' },
      { id: 'snap', label: 'Snap', icon: 'layout', items: [
        { id: 'snap-left', label: 'Left half', icon: 'layout', action: 'windows.snap:{payload}:left' },
        { id: 'snap-right', label: 'Right half', icon: 'layout', action: 'windows.snap:{payload}:right' },
        { id: 'snap-tl', label: 'Top-left quarter', icon: 'grid', action: 'windows.snap:{payload}:top-left' },
        { id: 'snap-tr', label: 'Top-right quarter', icon: 'grid', action: 'windows.snap:{payload}:top-right' },
        { id: 'snap-bl', label: 'Bottom-left quarter', icon: 'grid', action: 'windows.snap:{payload}:bottom-left' },
        { id: 'snap-br', label: 'Bottom-right quarter', icon: 'grid', action: 'windows.snap:{payload}:bottom-right' },
      ] },
      { id: 'min-corner', label: 'Minimize to title bar (cycle corners)', icon: 'minus', action: 'windows.minimizeCorner:{payload}' },
      { id: 'min-toolbar', label: 'Minimize to floating toolbar at cursor', icon: 'minus', action: 'windows.minimizeToolbar:{payload}' },
      { id: 's1', separator: true },
      { id: 'close', label: 'Close', icon: 'x', action: 'windows.close:{payload}' },
    ];
  }
  closeGroup(groupId: string) { this.set((s) => this.removeGroup(s, groupId)); }
}
