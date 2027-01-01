/**
 * lib-windows (ai.amberx.axf.windows): windows and dialogs, one framework library (window-frame@1). Brett, Dec 31
 * 2026 (voice): the desktop's windows and dialogs are a library, so every app has the same title bar banner; it stays
 * an asset, it is not static, and "I can put whatever information in it I want per app." And: "right now they just
 * fill up the whole screen. I want them to be resizable and floating." "Just go full screen with a window."
 *
 * The library gives the frame. What is inside a window or a dialog belongs to the app. No app draws a frame of its
 * own (framework/spec/check-window-frame.mjs fails one that does).
 *
 * WHAT IT EXPORTS
 *
 *   createWindows(options)      the one thing a page makes: the layer its windows and dialogs are drawn in. It answers
 *                               `Windows`:
 *       open(spec)              a window: floating, at a size that fits the screen it is on, a little to the side of
 *                               the last; or where it was left (size, place, full screen). Never maximized by itself.
 *                               Answers a `WindowHandle`: `body` (where the app draws), `values(v)` (live values of
 *                               its title bar), `update(...)`, `focus()`, `minimize()`, `restore()`, `fullScreen()`,
 *                               `putBack()`, `grow(by)`, `nudge(side)`, `moveTo(x, y)`, `resizeTo(w, h)`, `close()`.
 *       dialog(spec)            a dialog: title, what the app shows, the buttons row. Escape, Back and a press beside
 *                               it close it, and the keyboard goes back to where it was. Answers a `DialogHandle`:
 *                               `body`, `update({ title, text, buttons })` (in place: what was typed stays), `close()`.
 *       run(command, args)      a window command by its id: what a tap, a menu, voice, REST and MCP all run.
 *       back()                  Back was pressed: closes the dialog on top, else takes the window on top out of full
 *                               screen. Answers whether it did anything (the page leaves the desktop when it did not).
 *       refit()                 the screen changed (the phone was turned, the browser got smaller): every window is
 *                               brought back into view. The library calls it itself on the view's `resize`.
 *       get(id), list(), dialogs(), destroy()
 *   WINDOW_COMMANDS             close, minimize, maximize (full screen and back), bring to the top, and the moves:
 *                               bigger, smaller, left, right, up, down, full screen, put it back. Each has a
 *                               console-control@1 address and spoken phrases.
 *   registerWindowCommands(register, windows)   hands every command to the page's command registry with what runs it.
 *   the assets                  WINDOW_FRAME_TYPE (`window-frame`, framework/assets/window-frame/default.json),
 *                               WINDOW_FRAME_DEFAULT, windowFrameOf, windowFrameErrors; DIALOG_DEFAULT
 *                               (framework/assets/dialog/default.json); the title bar's are re-exported from
 *                               core/desktop-titlebar.ts. `frameAssetNames(manifest)`: the title bar, window frame and
 *                               dialog asset an app uses (the default, or the one its manifest names).
 *   the engines, as they are    every window-float@1 function of core/engines/windows.ts (planOpen, keepInView,
 *                               savePlace, windowPlaceKey, screenClass, ...) and the banner title bar of
 *                               core/desktop-titlebar.ts (titleBarModel, drawTitleBar, updateTitleBar, ...). This
 *                               file has no window engine and no title bar of its own.
 *   windowsLibrary              the library@1 entry (`installLibraries(rt, [windowsLibrary])` in a React app).
 *
 * HOW A PAGE USES IT
 *
 *   import { createWindows, registerWindowCommands } from '<framework>/libs/windows';
 *   // and the stylesheet: framework/ui/axf.css (the fx-window, fx-dialog classes), then libs/windows/windows.css
 *
 *   const windows = createWindows({
 *     doc: document, view: window, host: document.getElementById('windows'),
 *     area: () => roomAboveTheDock(),                 // where windows float; full screen covers the whole screen
 *     person: signedIn.id,
 *     places: { get: (key) => saved[key], set: (key, place) => saveOnAxHub(key, place) },   // per app, person, screen size
 *     assets: { windowFrame: (id) => ..., titleBar: (id) => ..., dialog: (id) => ... },   // asset data by name
 *     skin: () => skinInForce, buttons: () => 'left',
 *     run: (command, args) => shell.run(command, args),                                  // everything not a window command
 *     handlers: { menu: openFrameworkMenu, icon: drawIcon, logo: drawLogo },
 *   });
 *   registerWindowCommands((spec, run) => commands.add(spec, run), windows);            // voice, REST, MCP
 *
 *   const w = windows.open({ id: 'timer', app: { id: 'timer', name: 'Timer', icon: 'clock', titleBar: manifest.titleBar, window: manifest.window } });
 *   w.body.append(theAppsOwnScreen);
 *   w.values({ running: 3, title: 'Tea' });           // live: written into the nodes that show them, nothing redrawn
 *
 *   const d = windows.dialog({ id: 'rename', title: 'Rename', owner: 'timer', buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'save', label: 'Save', kind: 'primary', command: 'timer.rename' }] });
 *   d.body.append(theAppsOwnForm);
 *
 * What an app shows in its title bar is its manifest's `titleBar` (slots of pieces) and the values it sends; the
 * window's own buttons are never pushed off or covered: on a narrow window or a phone the pieces shrink, then go into
 * the More menu, by priority. Inside, an app follows the width of its window, not of the screen: the window's body
 * is a container (`container-type: inline-size`, named `axf-window`), and its width is stamped on it
 * (`data-axf-window-width`: phone, tablet, laptop or wide).
 *
 * HOW IT MOVES AND SITS IN DEPTH (lib-polish, framework/libs/polish/windows-polish.ts; nothing of its own here)
 *
 *   A window and a dialog grow and fade in from what was tapped (the icon, tile or button: the page's last tap, or
 *   `from` on what is opened) and shrink back to it when closed; when it is gone or off screen, from and to their own
 *   center. Minimize slides to the dock (`options.dock`) and comes back from it; full screen and back stretches. They
 *   wear the window layer, the focused window the glow. `window-open` and `window-close` are signalled, with
 *   `userCaused` true only when he did it. The window is usable the moment it is opened; closing, minimizing or
 *   tapping again cuts a move short; `values`, `update` and `dialog(...)` on one that is open never replay an entrance
 *   and never close anything; dragging and resizing are not animated. A window or a dialog that was closed stays on
 *   the page for the length of its way out, marked `data-axf-polish-leaving` and `inert`: it is closed for
 *   everything else at once.
 *
 * The library keeps nothing in the browser: places are read from and written to the `places` the page hands in (the
 * shell keeps them on axHub). It sets no colour, size or font: the frame wears the skin through the tokens. The one
 * thing it writes on an element is where a window is (the rectangle and stacking order the windows engine gave it).
 * Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import type { AxfWebLibrary } from '../../react/library';
import library from './library.json';
import {
  RESIZE_EDGES, SCREEN_CLASSES, WindowManager, floatRect, isFullScreen, readPlace, resizeCursor, restorePlace, screenClass, windowPlaceKey,
  type NudgeSide, type Rect, type ResizeEdge, type WindowPlace, type WindowSpec,
} from '../../core/engines/windows';
import {
  TITLE_BAR_DEFAULT_ASSET, drawTitleBar, titleBarModel, titleBarTitleText, updateTitleBar,
  type TitleBarAssetData, type TitleBarEdit, type TitleBarHandlers, type TitleBarInput, type TitleBarMetrics, type TitleBarModel, type TitleBarNode, type TitleBarValues,
} from '../../core/desktop-titlebar';
import { DESKTOP_ADDRESS, DESKTOP_COMMANDS, WINDOW_MIN_SIZE, WINDOW_MIN_SIZE_MOST, WINDOW_MOVES, WINDOW_SIZE, type DesktopCommandSpec } from '../../core/amberx-desktop';
import { dialogStyle } from '../../core/engines/components';
import type { ClockParts } from '../../core/engines/banner';
// how a window, a dialog and a menu move and sit in depth: the polish library's pieces (lib-polish), nothing of its own here
import {
  LAYER_ATTR, WINDOW_LAYER, fadeAway, focusGlow, installPolishCss, originOf, originRect, userDid, watchTaps, windowClosing, windowMinimizing, windowOpened, windowRestored, windowStretching,
  type Origin, type PolishDoc, type PolishNode,
} from '../polish/windows-polish';
import type { RectLike as PolishRect } from '../polish/motion';

export * from '../../core/desktop-titlebar';
// the one layout engine (desktop-layout@1): where a window's toolbar, nav, inspector, status and menu bar go, by its width
export { DESKTOP_LAYOUT_DEFAULT, DESKTOP_LAYOUT_SETTING, decideLayout, layoutKeeps, type LayoutDecision, type LayoutRule } from '../../core/desktop-layout';
export {
  WINDOW_FLOAT_CONTRACT, FLOAT_GAP_SHARE, FLOAT_GAP_MIN, FLOAT_GAP_MAX, FLOAT_STEP_MIN, FLOAT_GROW, FLOAT_NUDGE, FLOAT_REACH, NUDGE_SIDES, RESIZE_EDGES, RESIZE_HANDLE, RESIZE_HANDLE_TOUCH, SCREEN_CLASSES, WINDOW_MIN,
  WindowManager, cascadePlace, cascadeStep, enterFullScreen, floatGap, floatRect, growRect, hitResizeEdge, isFullScreen, keepInView, keepReachable, leaveFullScreen, limitsOf, limitsOn, nudgeRect, openingSize,
  planOpen, putBack, readPlace, rectOf, refitWindow, resizeCursor, resizeRect, restorePlace, savePlace, screenClass, toggleFullScreen, windowPlaceKey,
  type NudgeSide, type OpenPlan, type Rect, type ResizeEdge, type SizeLimits, type WindowPlace, type WindowSpec,
} from '../../core/engines/windows';
export { WINDOW_MIN_SIZE, WINDOW_MIN_SIZE_MOST, WINDOW_MOVES, WINDOW_SIZE, windowFieldProblems, windowMinSize } from '../../core/amberx-desktop';
// what a page that draws its own menus and the framework's drop-down are handed (lib-polish, windows-polish.ts)
export { createRedrawn, dropdownDress, installPolishCss, menuClosing, menuOpened, type Redrawn } from '../polish/windows-polish';
// the person's level and switches (calm to loud, motion, glow, sounds): what a page's settings call
export { getPolish, setPolish } from '../polish/index';

/* ------------------------------------------------------------------ the assets: window frame, dialog */

export const WINDOW_FRAME_CONTRACT = 'window-frame@1';
export const WINDOW_FRAME_TYPE = 'window-frame';
export const WINDOW_FRAME_DEFAULT_ASSET = 'default';
export const DIALOG_TYPE = 'dialog';
export const DIALOG_DEFAULT_ASSET = 'default';
/** The window frame's map in the map of maps (core/engines/console-assets.mjs names the same one). */
export const WINDOW_FRAME_MAP = Object.freeze({ id: WINDOW_FRAME_TYPE, label: 'Window frame', plural: 'Window frames', assetTypes: Object.freeze([WINDOW_FRAME_TYPE]) });
export const WINDOW_FRAME_BUTTONS = ['close', 'minimize', 'maximize'] as const;
export type WindowFrameButton = typeof WINDOW_FRAME_BUTTONS[number];

/** The data of a `window-frame` asset: how a window behaves. Its look is the skin's (the window edge part). */
export interface WindowFrameData {
  /** the title bar asset it wears (an app's manifest may name another: `titleBar.asset`) */
  titleBar: string;
  /** which of the window's own buttons it has; Close is always there */
  buttons: WindowFrameButton[];
  /** resized from every edge and corner, or not at all */
  resize: 'all' | 'none';
  /** dragged by its title bar */
  move?: boolean;
  /** a double tap or a double click on the title bar */
  doubleTap?: 'full-screen' | 'none';
  /** what stays on screen when a drag ends: the title bar and a strip of the window, or the whole window */
  keep?: 'reachable' | 'in-view';
  /** a dragged window pulls onto the screen's edges and other windows' edges */
  snap?: boolean;
  /** the size a window would like, and the smallest it may be made when its app names none */
  preferred?: { w: number; h: number };
  minSize?: { w: number; h: number };
  /** size, place and full screen are kept per app, per person and per screen size */
  remember?: boolean;
}
/** What the framework's own default asset says (framework/assets/window-frame/default.json is checked against it). */
export const WINDOW_FRAME_DEFAULT: Readonly<Required<WindowFrameData>> = Object.freeze({
  titleBar: TITLE_BAR_DEFAULT_ASSET,
  buttons: Object.freeze([...WINDOW_FRAME_BUTTONS]) as unknown as WindowFrameButton[],
  resize: 'all', move: true, doubleTap: 'full-screen', keep: 'reachable', snap: true,
  preferred: Object.freeze({ w: WINDOW_SIZE.width, h: WINDOW_SIZE.height }),
  minSize: Object.freeze({ w: WINDOW_MIN_SIZE.w, h: WINDOW_MIN_SIZE.h }),
  remember: true,
});

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const NAME = /^[a-z0-9][a-z0-9-]{1,47}$/;
const wholeIn = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** What is wrong with a window-frame asset's data, in plain words (none = it is fine). */
export function windowFrameErrors(data: unknown): string[] {
  if (!isObj(data)) return ['data is an object'];
  const out: string[] = [];
  if (typeof data.titleBar !== 'string' || !NAME.test(data.titleBar)) out.push('data.titleBar is the name of a title bar asset');
  if (!Array.isArray(data.buttons) || data.buttons.some((b) => !(WINDOW_FRAME_BUTTONS as readonly unknown[]).includes(b))) out.push(`data.buttons is a list of: ${WINDOW_FRAME_BUTTONS.join(', ')}`);
  else {
    if (!data.buttons.includes('close')) out.push('data.buttons has close: a window can always be closed');
    // Brett, Dec 31 2026: full screen is the maximize button, always there
    if (!data.buttons.includes('maximize')) out.push('data.buttons has maximize: the way to full screen is always there');
    if (new Set(data.buttons).size !== data.buttons.length) out.push('data.buttons names each button once');
  }
  if (data.resize !== 'all' && data.resize !== 'none') out.push('data.resize is all or none');
  for (const k of ['move', 'snap', 'remember'] as const) if (data[k] !== undefined && typeof data[k] !== 'boolean') out.push(`data.${k} is true or false`);
  if (data.doubleTap !== undefined && data.doubleTap !== 'full-screen' && data.doubleTap !== 'none') out.push('data.doubleTap is full-screen or none');
  if (data.keep !== undefined && data.keep !== 'reachable' && data.keep !== 'in-view') out.push('data.keep is reachable or in-view');
  for (const k of ['preferred', 'minSize'] as const) {
    const v = data[k];
    if (v === undefined) continue;
    if (!isObj(v) || !wholeIn(v.w, WINDOW_MIN_SIZE.w, 10000) || !wholeIn(v.h, WINDOW_MIN_SIZE.h, 10000)) out.push(`data.${k} is { "w": n, "h": n }, whole numbers, ${WINDOW_MIN_SIZE.w} by ${WINDOW_MIN_SIZE.h} at least`);
    else if (k === 'minSize' && ((v.w as number) > WINDOW_MIN_SIZE_MOST.w || (v.h as number) > WINDOW_MIN_SIZE_MOST.h)) out.push(`data.minSize is ${WINDOW_MIN_SIZE_MOST.w} by ${WINDOW_MIN_SIZE_MOST.h} at most`);
  }
  for (const k of Object.keys(data)) if (!(k in WINDOW_FRAME_DEFAULT)) out.push(`data.${k} is not a field of a window frame`);
  return out;
}
/** A window frame with every field settled: the asset's data where it is right, the framework's default for the rest. */
export function windowFrameOf(data: unknown): Required<WindowFrameData> {
  if (!isObj(data) || windowFrameErrors(data).length) return { ...WINDOW_FRAME_DEFAULT };
  return { ...WINDOW_FRAME_DEFAULT, ...(data as unknown as WindowFrameData) };
}

/** The data of a `dialog` asset (the shared asset type; core/engines/components.ts `dialogStyle` turns it into the look's attributes). */
export interface DialogFrameData { variant: 'modal' | 'drawer' | 'sheet'; width: number; backdrop: 'dim' | 'blur' | 'none'; animation: 'scale' | 'slide' | 'fade'; header: 'plain' | 'accent-bar' | 'filled'; closeOnBackdrop: boolean }
/** What the framework's own default dialog asset says (framework/assets/dialog/default.json is checked against it). */
export const DIALOG_DEFAULT: Readonly<DialogFrameData> = Object.freeze({ variant: 'modal', width: 520, backdrop: 'dim', animation: 'fade', header: 'plain', closeOnBackdrop: true });

/**
 * The frame assets an app or a plugin uses: the default of each, or the one its manifest names (`titleBar.asset`,
 * `window.frame`, `dialog`). A name that is not an asset name is as good as none.
 */
export function frameAssetNames(manifest: unknown): { titleBar: string; windowFrame: string; dialog: string } {
  const m = isObj(manifest) ? manifest : {};
  const name = (v: unknown, fallback: string) => (typeof v === 'string' && NAME.test(v) ? v : fallback);
  return {
    titleBar: name(isObj(m.titleBar) ? m.titleBar.asset : undefined, TITLE_BAR_DEFAULT_ASSET),
    windowFrame: name(isObj(m.window) ? m.window.frame : undefined, WINDOW_FRAME_DEFAULT_ASSET),
    dialog: name(m.dialog, DIALOG_DEFAULT_ASSET),
  };
}

/* ------------------------------------------------------------------ the commands: a tap, a menu, voice, REST and MCP run these */

export interface WindowCommandSpec extends DesktopCommandSpec { does: 'close' | 'minimize' | 'maximize' | 'show' | 'grow' | 'nudge' | 'full-screen' | 'back'; by?: number; side?: NudgeSide }
const desktopCommand = (id: string): DesktopCommandSpec => {
  const c = DESKTOP_COMMANDS.find((x) => x.id === id);
  if (!c) throw new Error(`lib-windows: the desktop has no command ${id}`);
  return c;
};
/**
 * Every command of a window. The ids, addresses and phrases are the desktop's own (core/amberx-desktop.ts
 * DESKTOP_COMMANDS and WINDOW_MOVES): the library runs them on the windows it draws, it does not name them again.
 * Maximize is full screen and back (Brett: "Just go full screen with a window").
 */
export const WINDOW_COMMANDS: readonly WindowCommandSpec[] = Object.freeze([
  { ...desktopCommand('amberx.window.close'), does: 'close' as const },
  { ...desktopCommand('amberx.window.minimize'), does: 'minimize' as const },
  { ...desktopCommand('amberx.window.maximize'), does: 'maximize' as const },
  { ...desktopCommand('amberx.window.show'), does: 'show' as const },
  ...WINDOW_MOVES.map((m): WindowCommandSpec => {
    const { run, ...spec } = m;
    if (run.method === 'grow') return { ...spec, does: 'grow', by: Number(run.arg) };
    if (run.method === 'nudge') return { ...spec, does: 'nudge', side: run.arg as NudgeSide };
    return { ...spec, does: run.method === 'enterFullScreen' ? 'full-screen' : 'back' };
  }),
]);
const COMMAND = Object.freeze({ close: 'amberx.window.close', minimize: 'amberx.window.minimize', maximize: 'amberx.window.maximize' });

/* ------------------------------------------------------------------ the little of a page this file touches */

/** A node: a page's own elements have all of it, and so does a stand-in in a test. */
export interface WinNode extends TitleBarNode {
  tagName?: string;
  hidden?: boolean;
  disabled?: boolean;
  isConnected?: boolean;
  parentNode?: unknown;
  children?: ArrayLike<unknown>;
  remove?(): void;
  focus?(options?: { preventScroll?: boolean }): void;
  contains?(other: unknown): boolean;
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
}
/** The events it listens to, as far as it reads them. */
export interface WinEvent {
  type?: string; target?: unknown; key?: string; shiftKey?: boolean; button?: number; pointerId?: number; pointerType?: string;
  clientX?: number; clientY?: number; defaultPrevented?: boolean; isPrimary?: boolean;
  preventDefault?(): void; stopPropagation?(): void;
}
type Listener = (e: WinEvent) => void;
type ListenOptions = boolean | { capture?: boolean; passive?: boolean };
interface Listens { addEventListener(type: string, fn: Listener, options?: ListenOptions): void; removeEventListener?(type: string, fn: Listener, options?: ListenOptions): void }
export interface WinDoc { createElement(tag: string): TitleBarNode; activeElement?: unknown; documentElement?: unknown; addEventListener?: Listens['addEventListener']; removeEventListener?: Listens['removeEventListener'] }
/** The browser window (or a stand-in): the screen's size and when it changes. */
export interface WinView { innerWidth: number; innerHeight: number; addEventListener?: Listens['addEventListener']; removeEventListener?: Listens['removeEventListener'] }

const listen = (on: unknown, type: string, fn: Listener, options?: ListenOptions): (() => void) => {
  const t = on as Listens | null | undefined;
  if (!t?.addEventListener) return () => {};
  t.addEventListener(type, fn, options);
  return () => t.removeEventListener?.(type, fn, options);
};
const make = (doc: WinDoc, tag: string, cls: string, attrs: Record<string, string | undefined> = {}, ...kids: Array<WinNode | null | undefined>): WinNode => {
  const n = doc.createElement(tag) as WinNode;
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) n.setAttribute(k, v);
  for (const k of kids) if (k) n.append(k);
  return n;
};
const setAttr = (n: WinNode, name: string, value: string | undefined) => {
  if (value === undefined) { if (n.getAttribute(name) !== null) n.removeAttribute(name); } else if (n.getAttribute(name) !== value) n.setAttribute(name, value);
};
const kidsOf = (n: WinNode): WinNode[] => Array.from((n.children ?? []) as ArrayLike<WinNode>);
const under = (n: WinNode): WinNode[] => kidsOf(n).flatMap((k) => [k, ...under(k)]);
const takeOut = (n: WinNode) => { if (n.remove) n.remove(); else (n.parentNode as WinNode | null)?.removeChild?.(n); };
const FIELD_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
const PRESS_TAGS = new Set(['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA', 'LABEL']);
const tagOf = (n: WinNode) => String(n.tagName ?? '').toUpperCase();

/* ------------------------------------------------------------------ what a page hands in */

/** Where places are kept: the page's own, on axHub. The key is the engine's `windowPlaceKey` (person, window, screen size). */
export interface WindowPlaces { get(key: string): unknown; set(key: string, place: WindowPlace): void }
/** The library's own settings (library.json lists them; the Library Manager's panel sets them). */
export interface WindowsSettings {
  /** a double tap or a double click on a title bar goes to full screen and back */
  doubleTapFullScreen: boolean;
  /** how long two taps count as a double tap, ms */
  doubleTapMs: number;
  /** a window opens where it was left */
  rememberPlaces: boolean;
}
export const WINDOWS_SETTINGS: Readonly<WindowsSettings> = Object.freeze({ doubleTapFullScreen: true, doubleTapMs: 350, rememberPlaces: true });
export const WINDOWS_SETTING_KEYS = Object.freeze({ doubleTapFullScreen: 'axf.windows.doubleTapFullScreen', doubleTapMs: 'axf.windows.doubleTapMs', rememberPlaces: 'axf.windows.rememberPlaces' });

export type WindowsEvent =
  | { kind: 'opened' | 'closed' | 'focused' | 'minimized' | 'restored'; window: string }
  | { kind: 'moved' | 'resized' | 'full-screen' | 'put-back' | 'refit'; window: string; rect: Rect; fullScreen: boolean }
  | { kind: 'dialog-opened'; dialog: string }
  | { kind: 'dialog-closed'; dialog: string; how: DialogCloseHow; button?: string };

export interface WindowsOptions {
  doc: WinDoc;
  /** the layer the windows and dialogs are drawn in */
  host: WinNode;
  /** the browser window: the screen's size and when it changes (left out = `screen` must be given, and the page calls `refit`) */
  view?: WinView;
  /** the whole screen: what full screen covers (default: the view's inner size) */
  screen?: () => { width: number; height: number };
  /** the room windows float in: the screen less its fixed chrome (the dock). Default: the whole screen */
  area?: () => Rect;
  /** who is signed in: places are kept per person */
  person?: string;
  places?: WindowPlaces | null;
  /** asset data by name; a name nobody answers is the framework's default */
  assets?: {
    windowFrame?(id: string): unknown;
    titleBar?(id: string): TitleBarAssetData | null | undefined;
    dialog?(id: string): DialogFrameData | null | undefined;
  };
  /** the skin being worn (asset@1 skin, or null: the framework's own) */
  skin?: () => unknown;
  /** the side the person picked for the window's own buttons (desktop-look@1) */
  buttons?: () => 'left' | 'right';
  /** the page is a phone's (the page knows); left out = a narrow window is taken for one */
  phone?: () => boolean | undefined;
  /** the person's own edits of an app's bar */
  edits?: (app: string) => readonly TitleBarEdit[] | null | undefined;
  settings?: () => Partial<WindowsSettings> | null | undefined;
  /** everything pressed that is not a window command: an app's button, the gear, the account icon, a dialog's button */
  run?(command: string, args: Record<string, unknown>, from: { id: string; window?: string; dialog?: string }): void;
  /** the page's own menu, icons, logos and banner widgets (core/desktop-titlebar.ts TitleBarHandlers) */
  handlers?: Pick<TitleBarHandlers, 'menu' | 'search' | 'icon' | 'logo' | 'widget'>;
  metrics?: Partial<TitleBarMetrics> | null;
  /** the time a clock shows (the page's own clock) */
  now?: () => ClockParts | null | undefined;
  /** the clock, for double taps (tests hand in their own) */
  clock?: () => number;
  /**
   * Where a window goes when it is minimized and comes back from: its icon in the dock (an element or a rectangle).
   * Left out, or nothing answered: the middle of the bottom edge of the room windows float in.
   */
  dock?: (window: string, app: string) => PolishRect | null | undefined;
  onChange?(event: WindowsEvent): void;
}

export type WindowApp = TitleBarInput['app'] & { window?: { minSize?: { w?: number; h?: number }; frame?: string } | null; dialog?: string };
export interface WindowOpen {
  /** which window this is: the app's id for its first, `<app>--<n>` for another one */
  id: string;
  /** the app or the plugin it shows: id, name, icon or logo, and its manifest's `titleBar`, `window` and `dialog` */
  app: WindowApp;
  /** console-control@1 address (default `desktop/panel:<id>`) */
  address?: string;
  /** live values of its title bar, by piece id */
  values?: TitleBarValues | null;
  /** what the gear and the account icon run, and the extra buttons a title bar has (pin) */
  host?: Pick<NonNullable<TitleBarInput['host']>, 'gear' | 'account' | 'extras'> | null;
  /** what the app shows: a node, or a function that draws into the window's body */
  content?: WinNode | ((body: WinNode, win: WindowHandle) => void) | null;
  /** the size it would like (default: the window frame asset's) */
  preferred?: { width: number; height: number };
  /** where it was left, when the page already read it (default: `places.get(key)`) */
  place?: unknown;
  /** asked before it closes: answer false to keep it open (something is not saved) */
  onClose?(): boolean | void;
  /**
   * What it opens from and closes back to: the icon, tile or button that was tapped (an element or a rectangle).
   * Left out: what was tapped on the page a moment ago; when nothing was, or it is gone, the window's own center.
   */
  from?: PolishRect | null;
  /** he opened it himself (a tap, a key, a word said). Left out: whether a tap a moment ago did */
  userCaused?: boolean;
  /** it was open already and is only drawn again (the page was loaded again): it is just there, no move and no sound */
  still?: boolean;
}
export interface WindowState { id: string; app: string; rect: Rect; fullScreen: boolean; minimized: boolean; focused: boolean; z: number; title: string }
export interface WindowHandle {
  readonly id: string;
  /** the window (`<section class="fx-window">`), its title bar, and where the app draws */
  readonly node: WinNode;
  readonly bar: WinNode;
  readonly body: WinNode;
  /** live values of the title bar, by piece id: merged into what it shows, in place */
  values(values: TitleBarValues): void;
  /** the app changed (its name, its manifest's title bar, what the gear runs): the bar is brought up to it, in place */
  update(patch: { app?: Partial<WindowApp>; host?: WindowOpen['host']; values?: TitleBarValues }): void;
  state(): WindowState;
  focus(): void;
  minimize(): void;
  restore(): void;
  fullScreen(on?: boolean): void;
  putBack(): void;
  grow(by?: number): void;
  nudge(side: NudgeSide): void;
  moveTo(x: number, y: number): void;
  resizeTo(width: number, height: number): void;
  close(): boolean;
}

export type DialogCloseHow = 'escape' | 'back' | 'beside' | 'close' | 'button' | 'command';
export interface DialogButton {
  id: string; label: string;
  kind?: 'primary' | 'danger' | 'quiet';
  /** the command a press runs (through `options.run`) */
  command?: string; args?: Record<string, unknown>;
  /** a press closes the dialog (default true) */
  closes?: boolean;
  disabled?: boolean;
}
export interface DialogOpen {
  id: string;
  title: string;
  /** a line under the title */
  text?: string;
  /** the dialog asset it is drawn with (default: its owner's manifest `dialog`, else the default) */
  asset?: string;
  size?: 'wide';
  /** the window it belongs to: the keyboard goes back there when nothing else had it */
  owner?: string;
  address?: string;
  content?: WinNode | ((body: WinNode, dialog: DialogHandle) => void) | null;
  buttons?: DialogButton[];
  closeLabel?: string;
  /** asked before it closes: answer false to keep it open */
  onClose?(how: DialogCloseHow, button?: string): boolean | void;
  /** what it opens from and closes back to (as a window's `from`) */
  from?: PolishRect | null;
  /** he opened it himself. Left out: whether a tap a moment ago did */
  userCaused?: boolean;
  /** it was open already and is only drawn again: no move and no sound */
  still?: boolean;
}
export interface DialogHandle {
  readonly id: string;
  /** the layer over the screen, the dialog (`<div class="fx-dialog" role="dialog">`), and where the app draws */
  readonly node: WinNode;
  readonly box: WinNode;
  readonly body: WinNode;
  readonly open: boolean;
  /** in place: the title, the line under it and the buttons are brought up to date; what the app drew and what was typed stay */
  update(patch: { title?: string; text?: string; buttons?: DialogButton[] }): void;
  close(how?: DialogCloseHow, button?: string): boolean;
}

export interface Windows {
  open(spec: WindowOpen): WindowHandle;
  dialog(spec: DialogOpen): DialogHandle;
  get(id: string): WindowHandle | null;
  /** the open windows, the one on top last */
  list(): WindowState[];
  dialogs(): string[];
  /** run a window command: `args.window` (or `args.app`) names the window; none = the one on top */
  run(command: string, args?: Record<string, unknown>): { ok: boolean; window?: string; message?: string };
  commands(): readonly WindowCommandSpec[];
  back(): boolean;
  refit(): void;
  destroy(): void;
}

/* ------------------------------------------------------------------ the layer */

const SLOP = { mouse: 3, touch: 8 } as const;
const TAP_REACH = 24;
/** How wide a window is, in the engine's own words for a screen (phone, tablet, laptop, wide): what is inside may go by it. */
const WIDTH_CLASS = (w: number) => (SCREEN_CLASSES.find((k) => w < k.under) ?? SCREEN_CLASSES[SCREEN_CLASSES.length - 1]!).id;
const APP_TAB = 'app';

interface Win {
  id: string; wid: string; spec: WindowOpen; frame: Required<WindowFrameData>; node: WinNode; bar: WinNode; body: WinNode; grips: WinNode;
  values: TitleBarValues; minimized: boolean; handle: WindowHandle; barWidth: number; lastTap: { at: number; x: number; y: number } | null; swallow: boolean;
  /** ends the press that is going on (a drag or a resize), if any */
  stop: (() => void) | null;
  /** what it opened from: where it closes back to */
  origin: Origin | null;
  /** put away, and still on its way to the dock: hidden when it gets there */
  sliding: boolean;
}
interface Dlg { id: string; spec: DialogOpen; node: WinNode; box: WinNode; body: WinNode; heading: WinNode; text: WinNode | null; foot: WinNode; closeButton: WinNode; buttons: Map<string, { node: WinNode; spec: DialogButton }>; before: WinNode | null; open: boolean; handle: DialogHandle; origin: Origin | null }

/**
 * The layer a page's windows and dialogs are drawn in. One per page. It owns a `WindowManager` (the framework's
 * windows engine, as it is) for the geometry, draws each window's frame once and then only patches it, and hands out
 * what changed (`onChange`) so the page can tell the shell.
 */
export function createWindows(options: WindowsOptions): Windows {
  const { doc, host } = options;
  const wm = new WindowManager('axf-windows-main');
  const wins = new Map<string, Win>();
  const dlgs: Dlg[] = [];
  const offs: Array<() => void> = [];
  let lastClass = '';

  const settings = (): WindowsSettings => ({ ...WINDOWS_SETTINGS, ...(options.settings?.() ?? {}) });
  /* -- polish: what was tapped is remembered (a window grows from it and shrinks back to it), and the pieces' stylesheet is on the page -- */
  const pdoc = doc as unknown as PolishDoc;
  const asNode = (n: WinNode) => n as unknown as PolishNode;
  offs.push(watchTaps(pdoc));
  installPolishCss(pdoc);
  const moveKey = (id: string) => `window:${id}`;
  /** Where a window is put away to: its icon in the dock; else the middle of the bottom edge of the room. */
  const dockOf = (w: Win): PolishRect => {
    let named: PolishRect | null | undefined = null;
    try { named = options.dock?.(w.id, w.spec.app.id); } catch { named = null; }
    if (named) return named;
    const a = area();
    return { x: a.x + a.width / 2, y: a.y + a.height, width: 0, height: 0 };
  };
  const clock = () => (options.clock ? options.clock() : Date.now());
  const screen = () => {
    const s = options.screen?.() ?? { width: options.view?.innerWidth ?? 0, height: options.view?.innerHeight ?? 0 };
    return { width: Math.max(1, Math.round(s.width)), height: Math.max(1, Math.round(s.height)) };
  };
  const area = (): Rect => {
    const s = screen();
    const a = options.area?.() ?? { x: 0, y: 0, ...s };
    return { x: Math.round(a.x), y: Math.round(a.y), width: Math.max(1, Math.round(a.width)), height: Math.max(1, Math.round(a.height)) };
  };
  /** Tell the engine the screen as it is now. */
  const measure = () => {
    const s = screen(), a = area();
    // the engine's viewport is the far corner of the room windows float in: a dragged window pulls onto the edge of
    // that room (the top of the dock), never onto an edge under the dock; full screen takes the whole screen
    wm.viewport = { width: a.x + a.width, height: a.y + a.height }; wm.screen = s; wm.workArea = a;
    return s;
  };
  const spec = (w: Win): WindowSpec | undefined => wm.state.windows.find((x) => x.id === w.wid);
  const emit = (e: WindowsEvent) => { try { options.onChange?.(e); } catch { /* the page's own trouble never stops a window */ } };
  const placeKey = (w: Win) => windowPlaceKey({ person: options.person ?? '-', app: w.id, screen: screen() });
  const remember = (w: Win) => {
    if (!options.places || !w.frame.remember || !settings().rememberPlaces) return;
    const place = wm.placeOf(w.wid);
    if (place) options.places.set(placeKey(w), place);
  };
  const ordered = () => [...wins.values()].sort((a, b) => (spec(a)?.z ?? 0) - (spec(b)?.z ?? 0));
  const top = (): Win | null => ordered().filter((w) => !w.minimized).pop() ?? null;
  const focusedWin = (): Win | null => { const w = [...wins.values()].find((x) => x.wid === wm.state.focused && !x.minimized); return w ?? top(); };

  /* -- drawing: a window's rectangle, its marks, its title bar -- */

  /** Where a window is: the rectangle and the stacking order the windows engine gave it, and nothing else. */
  const put = (node: WinNode, r: Rect, z: number) => {
    for (const [side, value] of [['left', r.x], ['top', r.y], ['width', r.width], ['height', r.height]] as const) node.style?.setProperty(side, `${Math.round(value)}px`);
    node.style?.setProperty('z-index', String(Math.round(z)));
  };
  const barModel = (w: Win, s: WindowSpec): TitleBarModel => {
    const full = isFullScreen(s);
    const names = frameAssetNames(w.spec.app);
    const self = { window: w.id };
    const has = (b: WindowFrameButton) => w.frame.buttons.includes(b);
    return titleBarModel({
      app: w.spec.app,
      asset: options.assets?.titleBar?.(names.titleBar === TITLE_BAR_DEFAULT_ASSET ? w.frame.titleBar : names.titleBar) ?? null,
      edits: options.edits?.(w.spec.app.id) ?? null,
      skin: options.skin?.() ?? null,
      window: { width: s.width, address: w.spec.address ?? `${DESKTOP_ADDRESS}/panel:${w.id}`, placement: 'window', maximized: full, fullScreen: full, phone: options.phone?.(), focused: wm.state.focused === w.wid },
      buttons: options.buttons?.() ?? 'left',
      values: w.values,
      now: options.now?.() ?? null,
      host: {
        close: { command: COMMAND.close, args: self },
        ...(has('minimize') ? { minimize: { command: COMMAND.minimize, args: self } } : {}),
        ...(has('maximize') ? { maximize: { command: COMMAND.maximize, args: self, pressed: full } } : {}),
        ...(w.spec.host?.gear ? { gear: w.spec.host.gear } : {}),
        ...(w.spec.host?.account ? { account: w.spec.host.account } : {}),
        ...(w.spec.host?.extras ? { extras: w.spec.host.extras } : {}),
      },
      metrics: options.metrics ?? null,
    });
  };
  /** A window button its frame asset leaves out is not on the bar (the title bar piece draws all three). */
  const lights = (w: Win) => {
    if (w.frame.buttons.length === WINDOW_FRAME_BUTTONS.length) return;
    for (const n of under(w.bar)) { const b = n.getAttribute('data-axf-window-button'); if (b !== null) setAttr(n, 'hidden', w.frame.buttons.includes(b as WindowFrameButton) ? undefined : ''); }
  };
  /** Bring one window's node up to what the engine says: its place, its marks, its bar (in place). */
  const paint = (w: Win) => {
    const s = spec(w);
    if (!s) return;
    const full = isFullScreen(s);
    const focused = wm.state.focused === w.wid && !w.minimized;
    put(w.node, s, s.z);
    put(w.grips, s, s.z);
    const cls = `fx-window axf-windows-frame${focused ? ' is-focused' : ''}${full ? ' is-maximized is-fullscreen' : ''}`;
    if (w.node.className !== cls) w.node.className = cls;
    setAttr(w.node, 'data-axf-window-full-screen', full ? '' : undefined);
    // (one that is put away stays in sight while it slides to the dock)
    setAttr(w.node, 'hidden', w.minimized && !w.sliding ? '' : undefined);
    // (put away: it takes no tap and no key, on its way to the dock too)
    setAttr(w.node, 'inert', w.minimized ? '' : undefined);
    // the soft glow of the window that has the focus (the skin's tokens say how strong)
    focusGlow(asNode(w.node), focused);
    // a full-screen window has no edges to pull; one that is put away has none either
    setAttr(w.grips, 'hidden', full || w.minimized || w.frame.resize === 'none' ? '' : undefined);
    setAttr(w.body, 'data-axf-window-width', WIDTH_CLASS(s.width));
    const model = barModel(w, s);
    updateTitleBar(w.bar, model);
    lights(w);
    w.barWidth = s.width;
    setAttr(w.node, 'aria-label', model.title);
  };
  const paintAll = () => { for (const w of wins.values()) paint(w); setAttr(host, 'data-axf-windows-full-screen', [...wins.values()].some((w) => !w.minimized && isFullScreen(spec(w) ?? {})) ? '' : undefined); };
  /** While a window follows the pointer only its rectangle is written; its bar is brought up when its width changed. */
  const follow = (w: Win) => {
    const s = spec(w);
    if (!s) return;
    put(w.node, s, s.z);
    put(w.grips, s, s.z);
    if (s.width !== w.barWidth) { updateTitleBar(w.bar, barModel(w, s)); lights(w); w.barWidth = s.width; setAttr(w.body, 'data-axf-window-width', WIDTH_CLASS(s.width)); }
  };

  /* -- what a window does -- */

  const focus = (w: Win, say = true) => {
    const was = wm.state.focused;
    const back = w.minimized;
    if (w.minimized) { w.minimized = false; emit({ kind: 'restored', window: w.id }); }
    wm.focus(w.wid);
    paintAll();
    // brought back: it grows out of the dock again (it is there and usable already)
    if (back) windowRestored(asNode(w.node), dockOf(w), { key: moveKey(w.id) });
    if (say && was !== w.wid) emit({ kind: 'focused', window: w.id });
  };
  const changed = (w: Win, kind: 'moved' | 'resized' | 'full-screen' | 'put-back') => {
    const s = spec(w);
    if (!s) return;
    remember(w);
    emit({ kind, window: w.id, rect: floatRect(s), fullScreen: isFullScreen(s) });
  };
  const settle = (w: Win, whole = false) => {
    // a window can never be lost off the screen: what the frame asks for stays in reach when a drag ends; a size or
    // a place that was said (a command, voice) leaves the window wholly in view
    const s = spec(w);
    if (!s || isFullScreen(s)) return;
    if (whole || w.frame.keep === 'in-view') { measure(); wm.refit(); } else wm.keepReachable(w.wid);
  };
  const fullScreen = (w: Win, on?: boolean) => {
    const s = spec(w);
    if (!s) return;
    const want = on ?? !isFullScreen(s);
    if (want === isFullScreen(s)) return;
    const change = () => {
      measure();
      if (want) wm.enterFullScreen(w.wid); else { wm.putBack(w.wid); wm.refit(); }
      if (w.minimized) w.minimized = false;
      wm.focus(w.wid);
      paintAll();
    };
    // it is in its new place at once, and stretches there from where it was (one that was put away just appears)
    if (w.minimized) change(); else windowStretching(asNode(w.node), change);
    changed(w, want ? 'full-screen' : 'put-back');
  };
  const minimize = (w: Win) => {
    if (w.minimized) return;
    w.minimized = true;
    w.sliding = true;
    const next = top();
    if (next) wm.focus(next.wid);
    paintAll();
    // it slides to the dock and is hidden when it gets there; brought back or closed on the way, it is not
    windowMinimizing(asNode(w.node), dockOf(w), { key: moveKey(w.id), then: () => { w.sliding = false; if (w.minimized && wins.get(w.id) === w) setAttr(w.node, 'hidden', ''); } });
    emit({ kind: 'minimized', window: w.id });
    // the keyboard goes to the window that is on top now
    next?.node.focus?.({ preventScroll: true });
  };
  const close = (w: Win): boolean => {
    if (w.spec.onClose?.() === false) return false;
    for (const d of [...dlgs]) if (d.spec.owner === w.id) closeDialog(d, 'command');
    wm.close(w.wid);
    takeOut(w.grips);
    wins.delete(w.id);
    // closed for everything from here on; what is left of it shrinks back to what it was opened from and is taken away
    // (one that was put away is not in sight: it is just gone, without a sound of its own way out)
    if (w.minimized && !w.sliding) { takeOut(w.node); windowClosing(asNode(w.node), { key: moveKey(w.id), userCaused: userDid(pdoc) }); }
    else windowClosing(asNode(w.node), { key: moveKey(w.id), to: originRect(pdoc, w.origin), userCaused: userDid(pdoc), then: () => takeOut(w.node) });
    const next = top();
    if (next) wm.focus(next.wid);
    paintAll();
    emit({ kind: 'closed', window: w.id });
    next?.node.focus?.({ preventScroll: true });
    return true;
  };
  const move = (w: Win, how: () => void, kind: 'moved' | 'resized', whole = false) => { measure(); how(); settle(w, whole); paintAll(); changed(w, kind); };

  /* -- the pointer: drag by the title bar, resize from every edge and corner; mouse, touch and pen alike -- */

  /** A press that starts on something of its own (a button, a field, a menu) is that thing's, never a drag. */
  const isOwnPress = (target: unknown, bar: WinNode): boolean => {
    for (let n = target as WinNode | null; n && n !== bar; n = (n.parentNode as WinNode | null) ?? null) {
      if (typeof n.getAttribute !== 'function') break;
      if (n.getAttribute('data-axf-nodrag') !== null || PRESS_TAGS.has(tagOf(n))) return true;
    }
    return false;
  };
  const marks = (on: boolean) => {
    // while something moves nothing on the page is selected, and the page says so for its stylesheet
    setAttr(host, 'data-axf-windows-moving', on ? '' : undefined);
    const root = doc.documentElement as WinNode | undefined;
    if (root && typeof root.setAttribute === 'function') setAttr(root, 'data-axf-windows-moving', on ? '' : undefined);
  };
  /**
   * One press on `grip` (a title bar, or an edge): it takes the pointer, so the page behind is neither scrolled nor
   * pressed, and nothing is selected; `step` gets how far it went. A press that never went further than a tap's
   * slop is a tap (`tap`), and the click a drag would end in is swallowed.
   */
  const track = (w: Win, grip: WinNode, e: WinEvent, on: { start(): void; step(dx: number, dy: number, px: number, py: number): void; end(moved: boolean): void; tap?(px: number, py: number): void }) => {
    const id = e.pointerId ?? 0;
    const x0 = e.clientX ?? 0, y0 = e.clientY ?? 0;
    const slop = e.pointerType === 'mouse' ? SLOP.mouse : SLOP.touch;
    let moving = false, done = false;
    // one press at a time: a press whose end never came (its pointer was taken away) ends here
    w.stop?.();
    e.preventDefault?.();
    try { grip.setPointerCapture?.(id); } catch { /* a pointer that is already gone */ }
    const onMove: Listener = (m) => {
      if (done || (m.pointerId ?? 0) !== id) return;
      const dx = (m.clientX ?? 0) - x0, dy = (m.clientY ?? 0) - y0;
      if (!moving) {
        if (Math.abs(dx) < slop && Math.abs(dy) < slop) return;
        moving = true; marks(true); measure(); on.start();
      }
      m.preventDefault?.();
      on.step(dx, dy, m.clientX ?? 0, m.clientY ?? 0);
      follow(w);
    };
    const finish = (u: WinEvent, cancelled: boolean) => {
      if (done || (u.pointerId ?? 0) !== id) return;
      done = true;
      w.stop = null;
      for (const off of stops) off();
      try { grip.releasePointerCapture?.(id); } catch { /* already let go */ }
      if (moving) {
        marks(false);
        // the click the browser sends after a drag is not a press on what is under the finger
        w.swallow = true;
        on.end(true);
      } else if (!cancelled) on.tap?.(u.clientX ?? x0, u.clientY ?? y0);
    };
    const onUp: Listener = (u) => finish(u, false);
    const onCancel: Listener = (u) => finish(u, true);
    const stops = [listen(grip, 'pointermove', onMove), listen(grip, 'pointerup', onUp), listen(grip, 'pointercancel', onCancel), listen(grip, 'lostpointercapture', onCancel)];
    w.stop = () => finish({ pointerId: id }, true);
  };
  /**
   * A tap on an edge that did not pull it is a tap on what is under the edge: a window behind comes to the top, a
   * button or an icon there is pressed. The edges lie outside their window, so they never keep a tap from anything.
   */
  const through = (px: number, py: number) => {
    const d = doc as WinDoc & { elementsFromPoint?(x: number, y: number): ArrayLike<WinNode> };
    const at = d.elementsFromPoint ? Array.from(d.elementsFromPoint(px, py)) : [];
    const isGrip = (n: WinNode) => { for (let x: WinNode | null = n; x; x = (x.parentNode as WinNode | null) ?? null) { if (typeof x.getAttribute !== 'function') return false; if (x.getAttribute('data-axf-window-grips') !== null) return true; } return false; };
    const hit = at.find((n) => !isGrip(n)) ?? null;
    const owner = hit ? [...wins.values()].find((x) => x.node === hit || x.node.contains?.(hit)) ?? null
      : ordered().reverse().find((x) => { const s = spec(x); return !!s && !x.minimized && px >= s.x && px <= s.x + s.width && py >= s.y && py <= s.y + s.height; }) ?? null;
    if (owner && wm.state.focused !== owner.wid) focus(owner);
    (hit as (WinNode & { click?(): void }) | null)?.click?.();
  };
  const startDrag = (w: Win, e: WinEvent) => {
    if ((e.pointerType === 'mouse' && (e.button ?? 0) !== 0) || e.isPrimary === false) return;
    if (isOwnPress(e.target, w.bar)) return;
    focus(w);
    // the press is taken (nothing is selected), so the bar is given the keyboard by hand: the arrows move the window
    w.bar.focus?.({ preventScroll: true });
    let startX = 0, startY = 0;
    track(w, w.bar, e, {
      start: () => { const s = spec(w)!; startX = s.x; startY = s.y; },
      step: (dx, dy, px, py) => {
        const s = spec(w);
        // a window in full screen stays there: the button, a double tap, Back or Escape brings it back
        if (!s || isFullScreen(s) || !w.frame.move) return;
        wm.dragTo(w.wid, startX + dx, startY + dy, px, py, clock());
      },
      end: () => {
        const s = spec(w);
        if (!s || isFullScreen(s) || !w.frame.move) return;
        wm.settle(w.wid); settle(w); paintAll(); changed(w, 'moved');
      },
      tap: (px, py) => {
        const now = clock(), last = w.lastTap, set = settings();
        w.lastTap = { at: now, x: px, y: py };
        if (!last || w.frame.doubleTap !== 'full-screen' || !set.doubleTapFullScreen) return;
        if (now - last.at <= set.doubleTapMs && Math.abs(px - last.x) <= TAP_REACH && Math.abs(py - last.y) <= TAP_REACH) { w.lastTap = null; fullScreen(w); }
      },
    });
  };
  const startResize = (w: Win, edge: ResizeEdge, grip: WinNode, e: WinEvent) => {
    if ((e.pointerType === 'mouse' && (e.button ?? 0) !== 0) || e.isPrimary === false) return;
    e.stopPropagation?.();
    focus(w);
    let start: Rect = { x: 0, y: 0, width: 0, height: 0 };
    track(w, grip, e, {
      start: () => { const s = spec(w)!; start = { x: s.x, y: s.y, width: s.width, height: s.height }; },
      step: (dx, dy) => {
        // the top edge stops at the top of the room: a title bar never goes where it cannot be reached
        const a = area();
        const up = edge.includes('n') ? Math.max(dy, a.y - start.y) : dy;
        wm.resizeFrom(w.wid, edge, start, dx, up);
      },
      end: () => { settle(w); paintAll(); changed(w, 'resized'); },
      tap: (px, py) => through(px, py),
    });
  };

  /* -- the keyboard, on a title bar that has it: arrows move, Shift and arrows size, Enter fills the screen -- */

  const ARROWS: Readonly<Record<string, NudgeSide>> = Object.freeze({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' });
  const barKey = (w: Win, e: WinEvent) => {
    if (e.target !== w.bar || e.defaultPrevented) return;
    const side = ARROWS[e.key ?? ''];
    if (side) {
      e.preventDefault?.();
      if (e.shiftKey) w.handle.grow(side === 'right' || side === 'down' ? undefined : -0.2); else w.handle.nudge(side);
    } else if (e.key === 'Enter') { e.preventDefault?.(); fullScreen(w); }
  };

  /* -- a window -- */

  function open(o: WindowOpen): WindowHandle {
    const there = wins.get(o.id);
    if (there) { focus(there); return there.handle; }
    const names = frameAssetNames(o.app);
    const frame = windowFrameOf(options.assets?.windowFrame?.(names.windowFrame));
    const s = measure();
    const key = windowPlaceKey({ person: options.person ?? '-', app: o.id, screen: s });
    const kept = frame.remember && settings().rememberPlaces ? o.place ?? options.places?.get(key) : undefined;
    // the app's smallest size (its manifest's window.minSize), else the frame's; a side out of bounds is brought in
    const side = (v: unknown, least: number, most: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(Math.max(v, least), most)) : least);
    const min = o.app.window?.minSize;
    const minWidth = side(min?.w, frame.minSize.w, WINDOW_MIN_SIZE_MOST.w), minHeight = side(min?.h, frame.minSize.h, WINDOW_MIN_SIZE_MOST.h);
    wm.setSnapRules({ edges: frame.snap, windows: frame.snap, zones: false, split: false });
    const wid = wm.openFloat([{ id: o.id, title: o.app.name, kind: APP_TAB, closable: false }], o.app.name, {
      preferred: o.preferred ?? { width: frame.preferred.w, height: frame.preferred.h }, minWidth, minHeight, place: readPlace(kept) ?? undefined,
    });
    const body = make(doc, 'div', 'fx-window__body axf-windows-body', { 'data-axf-window-body': o.id });
    const node = make(doc, 'section', 'fx-window axf-windows-frame', {
      role: 'dialog', tabindex: '-1', 'data-axf-window': o.app.id, 'data-axf-window-key': o.id, 'data-axf-window-frame': names.windowFrame,
      'data-axf-asset': `${WINDOW_FRAME_TYPE}:${names.windowFrame}`, 'data-axf-target': o.address ?? `${DESKTOP_ADDRESS}/panel:${o.id}`,
      // the window layer (lib-polish depth): its own shadow, edge light and background
      [LAYER_ATTR]: WINDOW_LAYER,
    });
    const grips = make(doc, 'div', 'fx-window__grips axf-windows-grips', { 'data-axf-window-grips': o.id, 'aria-hidden': 'true' });
    const w: Win = { id: o.id, wid, spec: o, frame, node, bar: node, body, grips, values: { ...(o.values ?? {}) }, minimized: false, handle: null as unknown as WindowHandle, barWidth: -1, lastTap: null, swallow: false, stop: null, origin: null, sliding: false };
    const spc = spec(w)!;
    // the banner title bar: made once, by the framework's one shared piece (core/desktop-titlebar.ts)
    const bar = drawTitleBar(doc, barModel(w, spc), {
      ...(options.handlers ?? {}),
      // a window command is the library's own, whatever it answers (a Close that was refused is not sent on); the rest is the page's
      run: (command, args, from) => { if (WINDOW_COMMANDS.some((c) => c.id === command)) runCommand(command, { window: w.id, ...args }); else options.run?.(command, args, { id: from.id, window: w.id }); },
    }) as WinNode;
    w.bar = bar;
    bar.setAttribute('tabindex', '0');
    bar.style?.setProperty('touch-action', 'none');
    node.append(bar, body);
    for (const edge of RESIZE_EDGES) {
      const grip = make(doc, 'div', `fx-window__edge fx-window__edge--${edge}`, { 'data-axf-window-edge': edge });
      grip.style?.setProperty('cursor', resizeCursor(edge));
      grip.style?.setProperty('touch-action', 'none');
      listen(grip, 'pointerdown', (e) => startResize(w, edge, grip, e));
      grips.append(grip);
    }
    listen(bar, 'pointerdown', (e) => startDrag(w, e));
    listen(bar, 'keydown', (e) => barKey(w, e));
    // the click a drag ends in never reaches what is under the finger
    listen(node, 'click', (e) => { if (w.swallow) { w.swallow = false; e.stopPropagation?.(); e.preventDefault?.(); } }, true);
    listen(grips, 'click', (e) => { if (w.swallow) { w.swallow = false; e.stopPropagation?.(); e.preventDefault?.(); } }, true);
    // a press anywhere on a window behind brings it to the top
    listen(node, 'pointerdown', () => { w.swallow = false; if (wm.state.focused !== w.wid) focus(w); }, true);

    const handle: WindowHandle = {
      id: o.id, node, bar, body,
      values: (v) => { w.values = { ...w.values, ...v }; const now = spec(w); if (now) { const m = barModel(w, now); updateTitleBar(w.bar, m); lights(w); setAttr(node, 'aria-label', m.title); } },
      update: (p) => {
        w.spec = { ...w.spec, ...(p.app ? { app: { ...w.spec.app, ...p.app } as WindowApp } : {}), ...(p.host !== undefined ? { host: p.host } : {}) };
        if (p.values) w.values = { ...w.values, ...p.values };
        paint(w);
      },
      state: () => {
        const now = spec(w)!;
        return { id: w.id, app: w.spec.app.id, rect: { x: now.x, y: now.y, width: now.width, height: now.height }, fullScreen: isFullScreen(now), minimized: w.minimized, focused: wm.state.focused === w.wid && !w.minimized, z: now.z, title: titleBarTitleText(w.spec.app, w.values) };
      },
      focus: () => focus(w),
      minimize: () => minimize(w),
      restore: () => focus(w),
      fullScreen: (on) => fullScreen(w, on),
      putBack: () => fullScreen(w, false),
      grow: (by) => move(w, () => wm.grow(w.wid, by), 'resized'),
      nudge: (to) => move(w, () => wm.nudge(w.wid, to), 'moved'),
      moveTo: (x, y) => move(w, () => { wm.putBack(w.wid); wm.moveTo(w.wid, Math.round(x), Math.round(y)); }, 'moved'),
      resizeTo: (width, height) => move(w, () => wm.resize(w.wid, Math.round(width), Math.round(height)), 'resized', true),
      close: () => close(w),
    };
    w.handle = handle;
    wins.set(o.id, w);
    // the edges are drawn under their own window: they reach outside it, and cover nothing of it (never a window button)
    host.append(grips, node);
    if (typeof o.content === 'function') o.content(body, handle); else if (o.content) body.append(o.content);
    lastClass = screenClass(s);
    paintAll();
    // it grows and fades in from what was tapped; it is there and usable already, the move is only how it looks
    if (!o.still) { w.origin = originOf(pdoc, o.from, o.userCaused); windowOpened(asNode(node), { key: moveKey(o.id), origin: w.origin }); }
    emit({ kind: 'opened', window: o.id });
    return handle;
  }

  /* -- a dialog -- */

  const topDialog = (): Dlg | null => dlgs[dlgs.length - 1] ?? null;
  const BUTTON_CLASS: Readonly<Record<NonNullable<DialogButton['kind']> | 'plain', string>> = Object.freeze({ plain: 'fx-btn', primary: 'fx-btn fx-btn--primary', danger: 'fx-btn fx-btn--danger', quiet: 'fx-btn fx-btn--quiet' });
  const drawButtons = (d: Dlg, list: DialogButton[]) => {
    const wanted = new Set(list.map((b) => b.id));
    for (const [id, b] of d.buttons) if (!wanted.has(id)) { d.foot.removeChild(b.node); d.buttons.delete(id); }
    list.forEach((b, i) => {
      let have = d.buttons.get(b.id);
      if (!have) {
        const node = make(doc, 'button', '', { type: 'button', 'data-axf-dialog-button': b.id, 'data-axf-target': `${d.spec.address ?? `${DESKTOP_ADDRESS}/dialog:${d.id}`}/button:${b.id}` });
        const made = { node, spec: b };
        listen(node, 'click', (e) => {
          e.stopPropagation?.();
          const now = made.spec;
          if (now.disabled) return;
          if (now.closes !== false && !closeDialog(d, 'button', now.id)) return;
          if (now.command) options.run?.(now.command, now.args ?? {}, { id: now.id, dialog: d.id, ...(d.spec.owner ? { window: d.spec.owner } : {}) });
        });
        d.buttons.set(b.id, made);
        have = made;
      }
      have.spec = b;
      const cls = BUTTON_CLASS[b.kind ?? 'plain'];
      if (have.node.className !== cls) have.node.className = cls;
      if (have.node.textContent !== b.label) have.node.textContent = b.label;
      setAttr(have.node, 'data-axf-command', b.command);
      setAttr(have.node, 'aria-disabled', b.disabled ? 'true' : undefined);
      // a button already in its place is left alone (moving one would take the keyboard from it)
      if (kidsOf(d.foot)[i] !== have.node) d.foot.insertBefore(have.node, kidsOf(d.foot)[i] ?? null);
    });
    setAttr(d.foot, 'hidden', list.length ? undefined : '');
  };
  const focusables = (d: Dlg) => under(d.box).filter((n) => PRESS_TAGS.has(tagOf(n)) && tagOf(n) !== 'LABEL' && !n.disabled && n.getAttribute('aria-disabled') !== 'true' && n.getAttribute('hidden') === null);
  function closeDialog(d: Dlg, how: DialogCloseHow, button?: string): boolean {
    if (!d.open) return true;
    if (d.spec.onClose?.(how, button) === false) return false;
    d.open = false;
    dlgs.splice(dlgs.indexOf(d), 1);
    // closed for everything from here on; the box shrinks back to what it was opened from, the dimmed screen goes with it
    windowClosing(asNode(d.box), { key: `dialog:${d.id}`, to: originRect(pdoc, d.origin), userCaused: how !== 'command' || userDid(pdoc) });
    fadeAway(asNode(d.node), () => takeOut(d.node));
    emit({ kind: 'dialog-closed', dialog: d.id, how, ...(button ? { button } : {}) });
    // back to where he was: the thing that had the keyboard, else the window the dialog belongs to
    const owner = d.spec.owner ? wins.get(d.spec.owner) : null;
    const back = d.before && d.before.isConnected !== false && typeof d.before.focus === 'function' ? d.before : owner?.node ?? null;
    back?.focus?.({ preventScroll: true });
    return true;
  }
  function dialog(o: DialogOpen): DialogHandle {
    const there = dlgs.find((d) => d.id === o.id);
    if (there) { there.handle.update({ title: o.title, ...(o.text !== undefined ? { text: o.text } : {}), ...(o.buttons ? { buttons: o.buttons } : {}) }); return there.handle; }
    const owner = o.owner ? wins.get(o.owner) : null;
    const assetName = o.asset && NAME.test(o.asset) ? o.asset : frameAssetNames(owner?.spec.app).dialog;
    const data = options.assets?.dialog?.(assetName) ?? (assetName === DIALOG_DEFAULT_ASSET ? DIALOG_DEFAULT : null);
    const address = o.address ?? `${DESKTOP_ADDRESS}/dialog:${o.id}`;
    const heading = make(doc, 'h2', 'fx-heading', {});
    const closeButton = make(doc, 'button', 'fx-iconbtn', { type: 'button', 'data-axf-dialog-close': '', 'data-axf-target': `${address}/button:close`, 'aria-label': o.closeLabel ?? 'Close', title: o.closeLabel ?? 'Close' }, (options.handlers?.icon?.('x') as WinNode | null | undefined) ?? null);
    const text = make(doc, 'p', 'fx-text fx-muted', { 'data-axf-dialog-text': '' });
    const body = make(doc, 'div', 'axf-windows-dialog-content', { 'data-axf-dialog-body': o.id });
    const foot = make(doc, 'div', 'fx-row fx-row--wrap fx-row--end axf-windows-dialog-buttons', { 'data-axf-dialog-buttons': '', role: 'group', 'aria-label': 'Buttons' });
    const box = make(doc, 'div', 'fx-dialog axf-windows-dialog', {
      role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'data-axf-dialog': o.id, 'data-axf-target': address, 'data-axf-asset': `${DIALOG_TYPE}:${assetName}`,
      'data-fx-dialog-size': o.size === 'wide' ? 'wide' : undefined,
    }, make(doc, 'div', 'fx-dialog__head', {}, heading, closeButton), make(doc, 'div', 'fx-dialog__body fx-stack', {}, text, body, foot));
    const backdrop = make(doc, 'div', 'fx-backdrop', { 'data-axf-dialog-of': o.owner ?? '' }, box);
    const node = make(doc, 'div', 'axf-windows-dialog-layer', { 'data-axf-windows-dialog-layer': o.id }, backdrop);
    // its asset's look: the attributes and the width the dialog engine gives for it, on this dialog alone
    if (data) {
      const style = dialogStyle(data as never);
      for (const [k, v] of Object.entries(style.attrs)) node.setAttribute(k, String(v));
      for (const [k, v] of Object.entries(style.vars)) node.style?.setProperty(k, String(v));
    }
    const before = (doc.activeElement as WinNode | null | undefined) ?? null;
    const d: Dlg = { id: o.id, spec: o, node, box, body, heading, text, foot, closeButton, buttons: new Map(), before: before && typeof before.focus === 'function' ? before : null, open: true, handle: null as unknown as DialogHandle, origin: null };
    const handle: DialogHandle = {
      id: o.id, node, box, body,
      get open() { return d.open; },
      update: (p) => {
        if (p.title !== undefined) { d.spec = { ...d.spec, title: p.title }; if (heading.textContent !== p.title) heading.textContent = p.title; setAttr(box, 'aria-label', p.title); }
        if (p.text !== undefined) { d.spec = { ...d.spec, text: p.text }; if (text.textContent !== p.text) text.textContent = p.text; setAttr(text, 'hidden', p.text ? undefined : ''); }
        if (p.buttons) { d.spec = { ...d.spec, buttons: p.buttons }; drawButtons(d, p.buttons); }
      },
      close: (how = 'command', button) => closeDialog(d, how, button),
    };
    d.handle = handle;
    handle.update({ title: o.title, text: o.text ?? '', buttons: o.buttons ?? [] });
    listen(closeButton, 'click', (e) => { e.stopPropagation?.(); closeDialog(d, 'close'); });
    // a press beside it closes it, where its asset says so; a press in it is its own
    listen(backdrop, 'click', (e) => { if (e.target === backdrop) { e.stopPropagation?.(); if (!data || data.closeOnBackdrop !== false) closeDialog(d, 'beside'); } });
    listen(box, 'click', (e) => e.stopPropagation?.());
    listen(box, 'keydown', (e) => {
      if (e.key !== 'Tab') return;
      // the keyboard stays inside the dialog while it is open
      const all = focusables(d);
      if (!all.length) return;
      const first = all[0]!, last = all[all.length - 1]!;
      if (e.shiftKey && (doc.activeElement === first || doc.activeElement === box)) { e.preventDefault?.(); last.focus?.(); } else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault?.(); first.focus?.(); }
    });
    dlgs.push(d);
    host.append(node);
    if (typeof o.content === 'function') o.content(body, handle); else if (o.content) body.append(o.content);
    // a dialog that just opened takes the keyboard, once: its first field, else its main button, else Close
    const fields = under(body).filter((n) => FIELD_TAGS.has(tagOf(n)) && !n.disabled);
    const main = [...d.buttons.values()].find((b) => b.spec.kind === 'primary' && !b.spec.disabled)?.node;
    (fields[0] ?? main ?? closeButton).focus?.({ preventScroll: true });
    // the window layer, and it grows from what was tapped (a sheet or a drawer keeps the way in its asset gives it)
    if (o.still) box.setAttribute(LAYER_ATTR, WINDOW_LAYER);
    else { d.origin = originOf(pdoc, o.from, o.userCaused); windowOpened(asNode(box), { key: `dialog:${o.id}`, origin: d.origin, plain: !!data && data.variant !== 'modal' }); }
    emit({ kind: 'dialog-opened', dialog: o.id });
    return handle;
  }

  /* -- commands, Back, Escape, the screen -- */

  const windowOf = (args: Record<string, unknown>): Win | null => {
    const named = typeof args.window === 'string' ? args.window : typeof args.app === 'string' ? args.app : '';
    if (!named) return focusedWin();
    return wins.get(named) ?? ordered().reverse().find((w) => w.spec.app.id === named || w.spec.app.name.toLowerCase() === named.toLowerCase()) ?? null;
  };
  function runCommand(command: string, args: Record<string, unknown> = {}): { ok: boolean; window?: string; message?: string } {
    const c = WINDOW_COMMANDS.find((x) => x.id === command);
    if (!c) return { ok: false, message: `${command} is not a window command` };
    const w = windowOf(args);
    if (!w) return { ok: false, message: 'No window is open to do that with' };
    switch (c.does) {
      case 'close': if (!close(w)) return { ok: false, window: w.id, message: `${w.spec.app.name} has something that is not saved` }; break;
      case 'minimize': minimize(w); break;
      case 'maximize': fullScreen(w); break;
      case 'show': focus(w); break;
      case 'grow': w.handle.grow(c.by); break;
      case 'nudge': w.handle.nudge(c.side ?? 'left'); break;
      case 'full-screen': fullScreen(w, true); break;
      case 'back': fullScreen(w, false); break;
    }
    return { ok: true, window: w.id };
  }
  function back(how: 'back' | 'escape' = 'back'): boolean {
    const d = topDialog();
    if (d) { closeDialog(d, how); return true; }
    const w = focusedWin();
    const s = w ? spec(w) : null;
    if (w && s && isFullScreen(s)) { fullScreen(w, false); return true; }
    return false;
  }
  function refit() {
    const s = measure();
    const cls = screenClass(s);
    for (const w of wins.values()) {
      const now = spec(w);
      if (!now) continue;
      // a screen of another kind (the phone was turned): the place kept for that kind of screen, when there is one
      const kept = cls !== lastClass && w.frame.remember && settings().rememberPlaces ? restorePlace(options.places?.get(placeKey(w)), area(), { minWidth: now.minWidth ?? WINDOW_MIN_SIZE.w, minHeight: now.minHeight ?? WINDOW_MIN_SIZE.h }) : null;
      if (kept && !isFullScreen(now) && !kept.fullScreen) { wm.moveTo(w.wid, kept.rect.x, kept.rect.y); wm.resize(w.wid, kept.rect.width, kept.rect.height); }
    }
    lastClass = cls;
    wm.refit();
    paintAll();
    for (const w of wins.values()) { const now = spec(w); if (now) emit({ kind: 'refit', window: w.id, rect: floatRect(now), fullScreen: isFullScreen(now) }); }
  }
  offs.push(listen(doc, 'keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // Escape: the dialog on top closes; else the window on top comes out of full screen. An open menu took the key first
    if (back('escape')) { e.preventDefault?.(); e.stopPropagation?.(); }
  }));
  offs.push(listen(options.view, 'resize', () => refit()));
  offs.push(listen(options.view, 'orientationchange', () => refit()));
  host.setAttribute('data-axf-windows', WINDOW_FRAME_CONTRACT);

  return {
    open, dialog,
    get: (id) => wins.get(id)?.handle ?? null,
    list: () => ordered().map((w) => w.handle.state()),
    dialogs: () => dlgs.map((d) => d.id),
    run: runCommand,
    commands: () => WINDOW_COMMANDS,
    back: () => back('back'), refit,
    destroy: () => {
      for (const off of offs.splice(0)) off();
      for (const d of [...dlgs]) { d.open = false; takeOut(d.node); }
      dlgs.length = 0;
      for (const w of wins.values()) { takeOut(w.node); takeOut(w.grips); }
      wins.clear();
      host.removeAttribute('data-axf-windows');
    },
  };
}

/**
 * Hand every window command to a page's command registry, with what runs it: voice ("make timer bigger", "move timer
 * left", "full screen timer", "put timer back"), REST and MCP then run the same thing a tap does.
 */
export function registerWindowCommands(register: (spec: WindowCommandSpec, run: (args?: Record<string, unknown>) => { ok: boolean; window?: string; message?: string }) => void, windows: Pick<Windows, 'run'>): void {
  for (const c of WINDOW_COMMANDS) register(c, (args) => windows.run(c.id, args ?? {}));
}

/** The place a window was left at, for a page that reads its places itself (the engine's key and check). */
export const savedPlace = (places: WindowPlaces | null | undefined, p: { person: string; app: string; screen: { width: number; height: number } }): WindowPlace | null => readPlace(places?.get(windowPlaceKey(p)));

export const WINDOWS_LIBRARY_ID = library.id;
export const windowsLibrary: AxfWebLibrary = {
  id: library.id,
  label: 'Windows and dialogs',
  version: library.version,
  settings: [{
    id: 'axf.windows', tab: 'plugins', label: 'Windows and dialogs',
    settings: [
      { key: WINDOWS_SETTING_KEYS.doubleTapFullScreen, label: 'Double tap on a title bar fills the screen', kind: 'toggle', default: WINDOWS_SETTINGS.doubleTapFullScreen },
      { key: WINDOWS_SETTING_KEYS.doubleTapMs, label: 'How quick a double tap is (ms)', kind: 'number', default: WINDOWS_SETTINGS.doubleTapMs, min: 150, max: 800, step: 50 },
      { key: WINDOWS_SETTING_KEYS.rememberPlaces, label: 'Windows open where they were left', kind: 'toggle', default: WINDOWS_SETTINGS.rememberPlaces },
    ],
  }],
};

export default windowsLibrary;
