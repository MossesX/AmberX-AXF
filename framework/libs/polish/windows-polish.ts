/**
 * lib-polish: windows, dialogs, menus and drop-downs move and have depth (build p-61bbc6a4, Brett, Dec 31 2026: "Why
 * did they look so bland ... Everything looks very bland."). This file is what the shared drawing code calls: the
 * window and dialog library (framework/libs/windows), the framework's drop-down (framework/core/dropdown.mjs, through
 * `dropdownDress`) and a page that draws its own menus (`createRedrawn`). It has no move, time, keyframe or sound of
 * its own: every move is a piece of motion.ts, every layer and glow a piece of depth.ts, every sound a signal.
 *
 *   windowOpened(el, { key, origin })            a window or a dialog grows and fades in from what was tapped (the
 *                                                center of itself when nothing was, or it is gone); it wears the
 *                                                window layer; `window-open` is signalled
 *   windowClosing(el, { key, origin, then })     it shrinks back to what was tapped and is taken away in `then`;
 *                                                `window-close` is signalled
 *   windowMinimizing(el, dock, { key, then })    it slides to the dock; `then` hides it
 *   windowRestored(el, dock, { key })            it grows back out of the dock
 *   windowStretching(el, change)                 full screen and back: `change()` puts it in its new place, and it
 *                                                stretches there
 *   menuOpened(el, button, { key })              a menu or a drop-down unfolds from its button; it wears the menu layer
 *   menuClosing(el, button, { key, then })       and folds back to it
 *   focusGlow(el, on)                            the soft glow on the window that has the focus
 *   fadeAway(el, then)                           what is behind a dialog going away with it
 *
 *   watchTaps(doc)                               remembers what was tapped last (its rectangle, its address): an icon,
 *                                                a tile, a button. Pointer, key and click alike
 *   originOf(doc, from?, userCaused?)            what a window that opens now opens from, and whether he did it
 *   originRect(doc, origin)                      where that is now (for the way back); null when it is gone or off
 *                                                screen: the move then goes to the center
 *   installPolishCss(doc)                        the pieces' stylesheet on the page, once (a constructed stylesheet:
 *                                                a page that allows no inline style still takes it)
 *   dropdownDress                                what framework/core/dropdown.mjs is handed (`setDropdownDress`)
 *   createRedrawn(doc)                           for a page that draws its menus and dialogs again with every update:
 *                                                each enters once and leaves once, however often it is drawn
 *
 * The rules are motion.ts's and hold for everything here: nothing waits for a move (the window is there and usable
 * the moment it is opened; `then` runs when the way out is over, and at once where nothing moves), a tap on the thing
 * or another move on it cuts the running one short, an entrance runs once per thing (`key`), nothing is longer than
 * about a third of a second, and only place, scale and see-through are animated. Dragging and resizing are never
 * moves of this library.
 *
 * What leaves is marked `data-axf-polish-leaving` and `inert` until it is gone: it takes no tap, no key and no place
 * in what a screen reader reads, and whatever finds things by their address no longer finds it.
 *
 * Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import './depth';
import { onPieces, polishCss } from './index';
import { fold, forget, growFrom, rectOf, settle, shrinkTo, slideTo, stretch, unfold, type Move, type MotionEl, type Rect, type RectLike } from './motion';
import { signal, type SignalKind } from './signals';

/* ================================================================== what a page hands in */

/** As much of an element as this file touches (a page's element has all of it; a test's stand-in may have less). */
export interface PolishNode {
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  getBoundingClientRect?(): { left: number; top: number; width: number; height: number };
  animate?: unknown;
  addEventListener?: unknown;
  removeEventListener?: unknown;
  isConnected?: boolean;
  parentNode?: unknown;
  closest?(selector: string): unknown;
  querySelectorAll?(selector: string): ArrayLike<unknown>;
  remove?(): void;
}
type Listener = (e: { type?: string; target?: unknown; key?: string; clientX?: number; clientY?: number }) => void;
/** As much of a document as this file touches. */
export interface PolishDoc {
  addEventListener?(type: string, fn: Listener, options?: boolean | { capture?: boolean; passive?: boolean }): void;
  removeEventListener?(type: string, fn: Listener, options?: boolean | { capture?: boolean }): void;
  querySelector?(selector: string): unknown;
  documentElement?: unknown;
  defaultView?: unknown;
  adoptedStyleSheets?: unknown[];
}

/** The attributes of the depth and glow pieces this file puts on (depth.ts: `[data-fx-depth]`, `[data-fx-glow]`). */
export const LAYER_ATTR = 'data-fx-depth';
export const GLOW_ATTR = 'data-fx-glow';
export const WINDOW_LAYER = 'window';
export const MENU_LAYER = 'menu';
/** On what is on its way out. */
export const LEAVING_ATTR = 'data-axf-polish-leaving';
/** The stylesheet's own mark for "this has come in already": an opening animation written there does not play as well. */
export const SHOWN_ATTR = 'data-fx-shown';
/** What finds a thing by its address or its kind; a thing on its way out no longer answers to them. */
const IDENTITY = ['data-axf-target', 'data-axf-command', 'data-axf-window', 'data-axf-window-key', 'data-axf-dialog', 'data-axf-ctxmenu', 'data-axf-rowmenu', 'data-axf-windows-dialog-layer', 'data-axf-dropdown-panel', 'data-axf-settings-dialog', 'data-axf-settings-dialog-of', 'data-axf-dialog-of'];

const canMove = (el: unknown): el is MotionEl & PolishNode => !!el && typeof (el as PolishNode).getBoundingClientRect === 'function' && typeof (el as PolishNode).animate === 'function' && typeof (el as PolishNode).addEventListener === 'function';
const over: Move = Object.freeze({ piece: '', mode: 'none' as const, ms: 0, running: false, finished: Promise.resolve(), finish() { /* over */ } });
const ended = (piece: string): Move => ({ ...over, piece });

/** Put a thing on its layer: `window` for windows and dialogs, `menu` for menus and drop-downs. */
export function layer(el: PolishNode, which: typeof WINDOW_LAYER | typeof MENU_LAYER): void {
  if (el.getAttribute(LAYER_ATTR) !== which) el.setAttribute(LAYER_ATTR, which);
}
/** The soft glow on what has the focus (the window on top): on or off. The skin's tokens say how strong, in which colour. */
export function focusGlow(el: PolishNode, on: boolean): void {
  const has = el.getAttribute(GLOW_ATTR);
  if (on) { if (has !== 'focus') el.setAttribute(GLOW_ATTR, 'focus'); } else if (has !== null) el.removeAttribute(GLOW_ATTR);
}

/** Mark what is on its way out: no tap, no key, not read out, not found by its address. */
function leaving(el: PolishNode): void {
  el.setAttribute(LEAVING_ATTR, '');
  el.setAttribute('inert', '');
  el.setAttribute('aria-hidden', 'true');
  const all = [el, ...Array.from((el.querySelectorAll?.(IDENTITY.map((a) => `[${a}]`).join(', ')) ?? []) as ArrayLike<PolishNode>)];
  for (const n of all) for (const a of IDENTITY) if (n.getAttribute?.(a) !== null) n.removeAttribute(a);
}

/* ================================================================== a press during a move goes to what was pressed */

/** How long after a press that cut a move short the click it ends in is still that press's. */
const PRESS_MS = 700;
interface PressDoc { addEventListener(type: string, fn: (e: PressEvent) => void, o?: { capture?: boolean }): void; removeEventListener(type: string, fn: (e: PressEvent) => void, o?: { capture?: boolean }): void }
interface PressEvent { target?: unknown; timeStamp?: number; isTrusted?: boolean; preventDefault?(): void; stopPropagation?(): void; stopImmediatePropagation?(): void }
interface PressTarget { click?(): void; isConnected?: boolean; contains?(other: unknown): boolean }
/**
 * A tap works right away. A tap on something inside a thing that is still moving cuts the move short, so the thing
 * is in its place at once, and what was under the finger is somewhere else by the time the finger lifts: the click
 * would land on whatever is there now, or on nothing. While a move runs on `el` the page is listened to; a press on
 * something inside it is remembered, and the click that press ends in is given to what was pressed. When the move
 * is over and no press came, nothing listens any more.
 */
function keepPress(el: PolishNode, move: Move): void {
  const doc = (el as { ownerDocument?: PressDoc | null }).ownerDocument;
  if (!move.running || !doc || typeof doc.addEventListener !== 'function') return;
  const capture = { capture: true };
  let pressed: PressTarget | null = null;
  let at = 0;
  const stop = () => { doc.removeEventListener('pointerdown', down, capture); doc.removeEventListener('click', click, capture); };
  const down = (e: PressEvent) => {
    // (the page hears it before the thing does, so the move is still running here; the thing's own listener cuts it)
    if (!move.running) { if (!pressed) stop(); return; }
    const t = e.target as PressTarget | null;
    if (!t || !(el as PressTarget).contains?.(t)) return;
    at = Number(e.timeStamp) || 0;
    // what could be aimed at is pressed; a thing still too small to see what is on it (a window just coming out of
    // its icon) is only brought to its place: the click that follows presses nothing
    pressed = t !== (el as unknown) && drawnShare(el) >= AIM_SHARE ? t : NOTHING;
  };
  const click = (e: PressEvent) => {
    if (!pressed) { if (!move.running) stop(); return; }
    const was = pressed;
    pressed = null;
    stop();
    if (e.isTrusted === false || e.target === was || (Number(e.timeStamp) || 0) - at > PRESS_MS) return;
    // the click fell on what is under the finger now: it is what was pressed that is pressed, or nothing
    e.preventDefault?.(); e.stopImmediatePropagation?.(); e.stopPropagation?.();
    if (was !== NOTHING && was.isConnected !== false && typeof was.click === 'function') was.click();
  };
  doc.addEventListener('pointerdown', down, capture);
  doc.addEventListener('click', click, capture);
  void move.finished.then(() => { if (!pressed) stop(); else setTimeout(stop, PRESS_MS); });
}
/** A press on a thing drawn at least this much of its size is aimed at what is on it. */
const AIM_SHARE = 0.5;
const NOTHING: PressTarget = Object.freeze({});
/** How much of its own size a thing is drawn at right now (1 = whole; a thing that is growing in is less). */
function drawnShare(el: PolishNode): number {
  const own = Number((el as { offsetWidth?: number }).offsetWidth);
  const drawn = el.getBoundingClientRect?.().width ?? 0;
  return own > 0 ? drawn / own : 1;
}
/** A move on a thing, with a press during it kept for what was pressed. */
const moved = (el: PolishNode, move: Move): Move => { keepPress(el, move); return move; };

/**
 * An entrance starts when whoever opened the thing is done with it, in the same turn and before anything is shown:
 * a page fills a window right after it opens it, and measures what it drew; it sees the window whole, as it is laid
 * out, not as the move draws it. Nothing is shown in between, so the first thing he sees is the start of the move.
 * Whatever else happens to the thing first (it is closed, put away, stretched) takes the entrance's place.
 */
const waiting = new WeakMap<object, object>();
const soon: (fn: () => void) => void = typeof queueMicrotask === 'function' ? queueMicrotask : (fn) => { void Promise.resolve().then(fn); };
function later(el: PolishNode, start: () => Move): void {
  const mine = {};
  waiting.set(el, mine);
  soon(() => {
    if (waiting.get(el) !== mine) return;
    waiting.delete(el);
    if (el.isConnected === false || el.getAttribute(LEAVING_ATTR) !== null) return;
    moved(el, start());
  });
}
/** Something else happens to the thing now: an entrance that had not started yet does not. */
const instead = (el: PolishNode): void => { waiting.delete(el); };

/**
 * Where a menu unfolds from, for the move: a menu that hangs wholly under or over its button comes from above or
 * below, however wide it is; one wholly beside it comes from that side; else the button itself says.
 */
function hangsFrom(el: RectLike, button: RectLike): RectLike {
  try {
    const m = rectOf(el), b = rectOf(button);
    const slack = 1;
    if (b.y + b.height <= m.y + slack || b.y >= m.y + m.height - slack) return { x: m.x + m.width / 2, y: b.y + b.height / 2, width: 0, height: 0 };
    if (b.x + b.width <= m.x + slack || b.x >= m.x + m.width - slack) return { x: b.x + b.width / 2, y: m.y + m.height / 2, width: 0, height: 0 };
  } catch { /* the button as it is */ }
  return button;
}

/* ================================================================== what was tapped */

export interface TapOrigin {
  /** what was tapped, while it is there */
  el: PolishNode | null;
  /** its console-control address (`data-axf-target`): the page may have drawn it again since, as another element */
  address: string;
  /** where it was when it was tapped */
  rect: Rect;
  at: number;
}
/** What a window or a dialog opened from. */
export interface Origin {
  el: PolishNode | null;
  address: string;
  /** where to grow from; null = the center */
  rect: Rect | null;
  /** he did it himself (a tap, a key); false = it happened by itself */
  userCaused: boolean;
}

/** How long after a tap something that opens counts as opened by it (the shell is asked in between). */
export const TAP_FRESH_MS = 2000;
const TAPPABLE = 'button, a, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="tab"], [role="option"], [data-fx-row], [data-axf-command], [data-axf-target]';
interface Watch { tap: TapOrigin | null; count: number; off(): void }
const watches = new WeakMap<object, Watch>();
let clock: () => number = () => Date.now();
/** A test's clock. Returns what puts the real one back. */
export function setTapClock(now: () => number): () => void { const was = clock; clock = now; return () => { clock = was; }; }

/**
 * Remember what is tapped on this page: its rectangle, then and there, and its address. A pointer going down, Enter
 * or Space, and a click (whatever presses for him: a switch device, a screen reader). Watching twice is watching
 * once; what is returned stops it when the last one who asked has.
 */
export function watchTaps(doc: PolishDoc): () => void {
  if (typeof doc?.addEventListener !== 'function') return () => {};
  let w = watches.get(doc);
  if (!w) {
    const on: Listener = (e) => {
      if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
      const target = e.target as PolishNode | null;
      if (!target || typeof target.getAttribute !== 'function') return;
      const el = ((typeof target.closest === 'function' ? target.closest(TAPPABLE) : null) as PolishNode | null) ?? target;
      let rect: Rect = { x: Number(e.clientX) || 0, y: Number(e.clientY) || 0, width: 0, height: 0 };
      try { const r = rectOf(el as MotionEl); if (r.width > 0 || r.height > 0) rect = r; } catch { /* no rectangle: where the pointer was */ }
      watch.tap = { el, address: el.getAttribute('data-axf-target') ?? '', rect, at: clock() };
    };
    const capture = { capture: true, passive: true };
    const watch: Watch = { tap: null, count: 0, off: () => { for (const t of ['pointerdown', 'keydown', 'click']) doc.removeEventListener?.(t, on, capture); } };
    for (const t of ['pointerdown', 'keydown', 'click']) doc.addEventListener(t, on, capture);
    watches.set(doc, watch);
    w = watch;
  }
  w.count++;
  const mine = w;
  let stopped = false;
  return () => { if (stopped) return; stopped = true; if (--mine.count <= 0) { mine.off(); if (watches.get(doc) === mine) watches.delete(doc); } };
}
/** What was tapped a moment ago, if anything. `take`: it opens one thing, so it is not there for the next. */
export function lastTap(doc: PolishDoc, o: { take?: boolean; within?: number } = {}): TapOrigin | null {
  const w = watches.get(doc);
  const tap = w?.tap ?? null;
  if (!w || !tap || clock() - tap.at > (o.within ?? TAP_FRESH_MS)) return null;
  if (o.take) w.tap = null;
  return tap;
}
/** Whether he did something on this page a moment ago (a close or a move that follows is his). */
export const userDid = (doc: PolishDoc): boolean => lastTap(doc) !== null;

/**
 * What a thing that opens now opens from. `from` given (an element or a rectangle): that. Else what was tapped a
 * moment ago. Else nothing: it grows from its own center, and nobody caused it unless `userCaused` says so.
 */
export function originOf(doc: PolishDoc, from?: RectLike | null, userCaused?: boolean): Origin {
  const tap = lastTap(doc, { take: true });
  if (from) {
    const isEl = typeof (from as PolishNode).getBoundingClientRect === 'function';
    const el = isEl ? (from as unknown as PolishNode) : null;
    return { el, address: el?.getAttribute?.('data-axf-target') ?? '', rect: rectOf(from), userCaused: userCaused ?? tap !== null };
  }
  if (tap) return { el: tap.el, address: tap.address, rect: tap.rect, userCaused: userCaused ?? true };
  return { el: null, address: '', rect: null, userCaused: userCaused ?? false };
}

const screenOf = (doc: PolishDoc): { width: number; height: number } => {
  const view = doc.defaultView as { innerWidth?: number; innerHeight?: number } | null | undefined;
  const root = doc.documentElement as { clientWidth?: number; clientHeight?: number } | null | undefined;
  return { width: Number(view?.innerWidth ?? root?.clientWidth) || Infinity, height: Number(view?.innerHeight ?? root?.clientHeight) || Infinity };
};
const inSight = (r: Rect, doc: PolishDoc): boolean => {
  const s = screenOf(doc);
  return (r.width > 0 || r.height > 0) && r.x < s.width && r.x + r.width > 0 && r.y < s.height && r.y + r.height > 0;
};
const escaped = (address: string) => address.replace(/["\\]/g, '\\$&');
/**
 * Where what was tapped is now, for the way back: the element itself while it is on the page, else whatever has its
 * address now (a page that draws again makes it anew). Null when it is gone or off screen: the center then.
 */
export function originRect(doc: PolishDoc, origin: Origin | null | undefined): Rect | null {
  if (!origin) return null;
  const candidates: unknown[] = [];
  if (origin.el && origin.el.isConnected !== false) candidates.push(origin.el);
  if (origin.address && typeof doc.querySelector === 'function') { try { candidates.push(doc.querySelector(`[data-axf-target="${escaped(origin.address)}"]`)); } catch { /* not an address a selector takes */ } }
  for (const c of candidates) {
    if (!c || typeof (c as PolishNode).getBoundingClientRect !== 'function' || (c as PolishNode).isConnected === false) continue;
    const r = rectOf(c as MotionEl);
    if (inSight(r, doc)) return r;
  }
  // a rectangle that was handed in as it is (no element): still where it was said to be
  if (!origin.el && !origin.address && origin.rect && inSight(origin.rect, doc)) return origin.rect;
  return null;
}
/** The center of a thing, as a rectangle with no size: what it grows from and shrinks to when nothing was tapped. */
export function centerOf(el: RectLike): Rect {
  const r = rectOf(el);
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: 0, height: 0 };
}

/* ================================================================== windows and dialogs */

/** The event a script without the sounds in its own bundle sends a signal with (sounds.ts listens for it on the document). */
const SIGNAL_EVENT = 'axf-polish-signal';
/**
 * Signal a window's opening or closing. Where nobody in this copy of the library listens (a page loads the window
 * library and the polish library as two bundles, each with its own signals), it goes out as the document's event the
 * sounds listen for, so it is heard once either way and never twice.
 */
function say(kind: SignalKind, userCaused: boolean): void {
  if (signal(kind, { userCaused }) > 0) return;
  try {
    const g = globalThis as { document?: { dispatchEvent?(e: unknown): unknown }; CustomEvent?: new (type: string, init: { detail: unknown }) => unknown };
    if (typeof g.CustomEvent === 'function' && typeof g.document?.dispatchEvent === 'function') g.document.dispatchEvent(new g.CustomEvent(SIGNAL_EVENT, { detail: { kind, userCaused } }));
  } catch { /* no sound is never a broken window */ }
}

export interface OpenedO {
  /** a name for the thing (`window:settings`), when its element may be made again */
  key?: string;
  /** what it opens from (`originOf`); left out or null: its own center, and nobody caused it */
  origin?: Origin | null;
  /** no sound for it (it is not a window or a dialog of its own) */
  silent?: boolean;
  /** it keeps the way in its own stylesheet gives it (a sheet, a drawer): the layer and the sound only */
  plain?: boolean;
}
/**
 * A window or a dialog was opened: it wears the window layer, grows and fades in from what was tapped, and
 * `window-open` is signalled. It is usable at once; the move is only how it looks. Once per thing.
 */
export function windowOpened(el: PolishNode, o: OpenedO = {}): void {
  layer(el, WINDOW_LAYER);
  if (!o.silent) say('window-open', o.origin?.userCaused === true);
  if (o.plain || !canMove(el)) return;
  // an opening animation the stylesheet has for it does not play as well
  el.setAttribute(SHOWN_ATTR, '');
  later(el, () => growFrom(el, o.origin?.rect ?? centerOf(el), { key: o.key }));
}

export interface ClosingO {
  key?: string;
  /** where it goes back to: the rectangle of what was tapped as it is now (`originRect`); null = its own center */
  to?: Rect | null;
  userCaused?: boolean;
  silent?: boolean;
  /** takes the element away; runs when the move is over, at once where nothing moves */
  then?: () => void;
}
/**
 * A window or a dialog is closed: it shrinks back to what was tapped and fades out, `window-close` is signalled, and
 * `then` takes it away. It is closed for everything else already: what leaves takes no tap and no key.
 */
export function windowClosing(el: PolishNode, o: ClosingO = {}): Move {
  if (!o.silent) say('window-close', o.userCaused === true);
  instead(el);
  if (!canMove(el) || el.isConnected === false) { forget(o.key); o.then?.(); return ended('motion.shrink-to'); }
  const to = o.to ?? centerOf(el);
  leaving(el);
  return shrinkTo(el, to, { key: o.key, then: o.then });
}

/** Minimize: the window slides to the dock (its own icon there, when the page names one) and `then` hides it. */
export function windowMinimizing(el: PolishNode, dock: RectLike | null | undefined, o: { key?: string; then?: () => void } = {}): Move {
  instead(el);
  if (!canMove(el) || el.isConnected === false || !dock) { forget(o.key); o.then?.(); return ended('motion.slide-to'); }
  return slideTo(el, dock, { key: o.key, then: o.then });
}
/** Brought back: it grows out of the dock again (its own center when the page names no dock). */
export function windowRestored(el: PolishNode, dock: RectLike | null | undefined, o: { key?: string } = {}): void {
  if (!canMove(el)) return;
  // (whatever is moving on it now, its slide to the dock, ends here: it is back at once)
  settle(el as MotionEl);
  forget(o.key);
  forget(el);
  later(el, () => growFrom(el, dock ?? centerOf(el), { key: o.key }));
}
/** Full screen and back: `change()` puts the window in its new place (always, and at once); it stretches there. */
export function windowStretching(el: PolishNode, change: () => void): Move {
  instead(el);
  if (!canMove(el) || el.isConnected === false) { change(); return ended('motion.stretch'); }
  return moved(el, stretch(el, change));
}
/** What is behind a dialog (the dimmed screen) goes with it: it fades, and `then` takes it away. */
export function fadeAway(el: PolishNode, then?: () => void): Move {
  instead(el);
  if (!canMove(el) || el.isConnected === false) { then?.(); return ended('motion.shrink-to'); }
  leaving(el);
  return shrinkTo(el, rectOf(el), { then });
}

/* ================================================================== menus and drop-downs */

/** A menu or a drop-down was opened: it wears the menu layer and unfolds from its button. Once per thing. */
export function menuOpened(el: PolishNode, button: RectLike | null | undefined, o: { key?: string } = {}): void {
  layer(el, MENU_LAYER);
  if (!canMove(el)) return;
  el.setAttribute(SHOWN_ATTR, '');
  // (where its button is, is read now: a page may take the button away before the move starts)
  let from: RectLike;
  try { from = button ? hangsFrom(el, button) : centerOf(el); } catch { from = centerOf(el); }
  later(el, () => unfold(el, from, { key: o.key }));
}
/** It closes: it folds back to its button, and `then` takes it away (at once where nothing moves). */
export function menuClosing(el: PolishNode, button: RectLike | null | undefined, o: { key?: string; then?: () => void } = {}): Move {
  instead(el);
  if (!canMove(el) || el.isConnected === false) { forget(o.key); o.then?.(); return ended('motion.fold'); }
  leaving(el);
  return fold(el, button ? hangsFrom(el, button) : centerOf(el), { key: o.key, then: o.then });
}

/** A point far under a thing: a sheet that comes up from the bottom of the screen unfolds from there. */
const below = (el: RectLike): Rect => { const r = rectOf(el); return { x: r.x + r.width / 2, y: r.y + r.height * 2 + 1, width: 0, height: 0 }; };

/**
 * What the framework's drop-down (framework/core/dropdown.mjs) is handed with `setDropdownDress`: its list unfolds
 * from its field and folds back, a sheet comes up from the bottom, its yes-or-no question and message box open and
 * close as a dialog does. The drop-down file itself imports nothing.
 */
export const dropdownDress = Object.freeze({
  opened(panel: PolishNode, field: RectLike, o: { sheet?: boolean } = {}): void { menuOpened(panel, o.sheet ? below(panel as MotionEl) : field); },
  closing(panel: PolishNode, field: RectLike, then: () => void, o: { sheet?: boolean; scrim?: PolishNode | null } = {}): void {
    if (o.scrim) fadeAway(o.scrim, () => o.scrim?.remove?.());
    let to: RectLike | null = null;
    try { to = o.sheet ? below(panel as MotionEl) : ((field as PolishNode).isConnected === false ? null : field); } catch { to = null; }
    menuClosing(panel, to, { then });
  },
  asked(box: PolishNode, doc?: PolishDoc): Origin | null {
    const origin = doc ? originOf(doc) : null;
    windowOpened(box, { origin });
    return origin;
  },
  answered(box: PolishNode, back: PolishNode, then: () => void, o: { doc?: PolishDoc; origin?: Origin | null } = {}): void {
    windowClosing(box, { to: o.doc ? originRect(o.doc, o.origin) : null, userCaused: true });
    fadeAway(back, then);
  },
});

/* ================================================================== a page that draws its menus and dialogs again */

export interface Redrawn {
  /**
   * A menu as it was just drawn. `button`: what it hangs from: an element, a rectangle (where it was asked), or a
   * function that finds it once the draw is over (the button is drawn in the same draw). Once per key.
   */
  menu(el: PolishNode, button: RectLike | (() => RectLike | null | undefined) | null, key: string): void;
  /** A dialog as it was just drawn; `backdrop` is what dims the screen behind it. Once per key. */
  dialog(el: PolishNode, key: string, o?: { backdrop?: PolishNode | null; from?: RectLike | null }): void;
  /** The draw is over and everything is on the page: what is new comes in, what was not drawn this time goes out. */
  done(): void;
  /** The keys of what is open. */
  open(): string[];
}
type Button = RectLike | (() => RectLike | null | undefined) | null;
interface Drawn { kind: 'menu' | 'dialog'; el: PolishNode; from: Button; button: Rect | null; origin: Origin | null; backdrop: PolishNode | null; parent: PolishNode | null; outer: PolishNode; entered: boolean }

/**
 * For a page that makes its menus and dialogs again with every update (the shell answered, a live value changed).
 * Call `menu` or `dialog` for each as it is drawn and `done()` when the draw is over. A thing comes in the first time
 * its key is drawn and never again while it stays (a live update never replays an entrance); when a draw no longer
 * has it, what was last drawn of it is put back for the length of its way out, on top of nothing (it takes no tap),
 * and folds or shrinks away.
 */
export function createRedrawn(doc: PolishDoc): Redrawn {
  const open = new Map<string, Drawn>();
  const seen = new Set<string>();
  // what was tapped is remembered from here on (a dialog grows from it), and the pieces' stylesheet is on the page
  watchTaps(doc);
  installPolishCss(doc);
  const note = (kind: Drawn['kind'], el: PolishNode, key: string, button: Button, backdrop: PolishNode | null, from?: RectLike | null) => {
    seen.add(key);
    layer(el, kind === 'menu' ? MENU_LAYER : WINDOW_LAYER);
    if (canMove(el)) el.setAttribute(SHOWN_ATTR, '');
    const have = open.get(key);
    if (have) { have.el = el; have.backdrop = backdrop; have.outer = backdrop ?? el; return; }
    open.set(key, { kind, el, from: button, button: null, origin: kind === 'dialog' ? originOf(doc, from) : null, backdrop, parent: null, outer: backdrop ?? el, entered: false });
  };
  /** Where a menu's button is, now that the draw is over; a button that is not on the page has no place. */
  const placeOf = (b: Button): Rect | null => {
    try {
      const x = typeof b === 'function' ? b() : b;
      if (!x || (x as PolishNode).isConnected === false) return null;
      return rectOf(x);
    } catch { return null; }
  };
  return {
    menu: (el, button, key) => note('menu', el, key, button, null),
    dialog: (el, key, o = {}) => note('dialog', el, key, null, o.backdrop ?? null, o.from),
    done() {
      for (const [key, d] of [...open]) {
        if (seen.has(key)) {
          if (!d.entered) { d.entered = true; if (d.kind === 'menu') { d.button = placeOf(d.from); menuOpened(d.el, d.button, { key }); } else windowOpened(d.el, { key, origin: d.origin }); }
          d.parent = (d.outer.parentNode as PolishNode | null) ?? null;
          continue;
        }
        open.delete(key);
        // what was last drawn of it, back where it was for the length of its way out
        const home = d.parent as (PolishNode & { append?(n: unknown): void }) | null;
        const back = d.outer.isConnected !== false || (!!home && home.isConnected !== false && typeof home.append === 'function' && canMove(d.el));
        if (back && d.outer.isConnected === false) { leaving(d.outer); home!.append!(d.outer); }
        const gone = () => d.outer.remove?.();
        if (!back) { forget(key); if (d.kind === 'dialog') say('window-close', userDid(doc)); continue; }
        if (d.kind === 'menu') menuClosing(d.el, d.button, { key, then: gone });
        else {
          windowClosing(d.el, { key, to: originRect(doc, d.origin), userCaused: userDid(doc), then: d.backdrop ? undefined : gone });
          if (d.backdrop) fadeAway(d.backdrop, gone);
        }
      }
      seen.clear();
    },
    open: () => [...open.keys()],
  };
}

/* ================================================================== the pieces' stylesheet on the page */

interface Sheet { replaceSync(css: string): void }
const sheets = new WeakMap<object, { sheet: Sheet; off(): void }>();
/**
 * Put the registered pieces' stylesheet (`polishCss()`) on the page, once per page, and keep it up to date when a
 * piece is registered later. It is a constructed stylesheet, so a page whose policy allows no inline style takes it.
 * Answers whether it is on (false where the page has no such stylesheets: a test's stand-in, a very old browser).
 */
export function installPolishCss(doc: PolishDoc): boolean {
  if (sheets.has(doc)) return true;
  const view = (doc.defaultView ?? globalThis) as { CSSStyleSheet?: new () => Sheet };
  if (typeof view.CSSStyleSheet !== 'function' || !Array.isArray(doc.adoptedStyleSheets)) return false;
  try {
    const sheet = new view.CSSStyleSheet();
    sheet.replaceSync(polishCss());
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    const off = onPieces(() => { try { sheet.replaceSync(polishCss()); } catch { /* the sheet stays as it was */ } });
    sheets.set(doc, { sheet, off });
    return true;
  } catch { return false; }
}
