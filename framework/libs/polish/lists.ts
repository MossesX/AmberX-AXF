/**
 * lib-polish: lists and rows, grids, cards, tiles and photo pieces (build p-61bbc6a4, Brett, Dec 31 2026: "Why did
 * they look so bland ... Everything looks very bland."). What the shared drawing code calls so that every app gets
 * the library's glide, depth and shimmer without writing any of it: this file holds no keyframes, times, colours or
 * sounds of its own, only the library's pieces (motion.ts, depth.ts, loading.ts, signals.ts) put on the right things.
 *
 *   import { createLists, wear, markList, markRow, listLoading, listEmpty, listError, photo } from '<framework>/libs/polish/lists';
 *
 * ------------------------------------------------------------------------------------------------ what a thing wears
 *
 *   wear(el, 'card')                      a card: its own layer (depth.card)
 *   wear(el, 'card', { raised: true })    a card that stands out: the raised layer (depth.raised)
 *   wear(el, 'list') / wear(el, 'grid')   the frame of a list or a grid: the card layer
 *   wear(el, 'tile', { pressable: true }) a tile: the card layer, lifts under the pointer, sinks and presses in under
 *                                         the finger and springs back, glows with the keyboard on it
 *   wear(el, 'tile', { layer: false })    the same without the layer (an icon on the wallpaper has no card behind it)
 *   wear(el, 'row', { picked, running, fresh })   a row: the glow of what it is
 *   wear(el, 'photo')                     the frame of a picture: the card layer, lifts under the pointer
 *   { picked, running, fresh, focused }   on any of them: the soft glow of what is picked, running, new or focused
 *   { tone: 'success', look }             a status or accent colour as its background where it means something, with
 *                                         the text colour that is easy to read on it in that look (depth.readable)
 *
 * `wearing(kind, o)` is the same as a class list, for code that builds a class name. Calling `wear` again takes off
 * what no longer holds, so a row that stopped running stops glowing.
 *
 * Put a layer on a thing as it is made, before the page shows it. A layer's class put on a card the browser has
 * already styled makes it style everything inside the card again (measured on the desktop: a 600-row grid drew twice
 * as slowly); `dress(root, rules)` is for a page that can run it before its first styling.
 *
 * -------------------------------------------------------------------------------------------------- how a list moves
 *
 * The drawing code names a list and its rows (`markList(host, scope)`, `markRow(row, key)`, or the two attributes
 * `data-axf-polish-list` and `data-axf-polish-row`), and tells the watcher when it draws:
 *
 *   const lists = createLists();
 *   lists.before(root);                   // before the draw: where the rows on the screen are
 *   …draw (the rows may all be made again)…
 *   lists.after(root, { byHim });         // after it
 *   lists.change(root, draw, { byHim })   // or the three at once
 *
 * A page that draws often gives the watcher its frame: `createLists({ frame: (fn) => requestAnimationFrame(fn) })`.
 * Then a draw is looked at once, with the next frame, however many draws came before it (two draws in a row are
 * one change), the rows are measured when the page lays itself out anyway, and a draw that changed no row reads
 * nothing of the page's layout at all: opening, drawing again and scrolling cost what they did without the library.
 * `lists.scrolled()` tells it he scrolled (or the page changed size), so the next change measures the rows again.
 *
 *   - A list seen for the first time comes in one row after another, quick, and only its first screenful
 *     (motion.list-in). Never again: a live update draws it with nothing moving, and rows he scrolls to just are there.
 *   - A row that is added pops in (motion.row-add) and wears the glow of what is new until the next draw; rows that
 *     moved glide to their new place (motion.row-move); when a row is removed the rows under it glide up into its
 *     place. A page that takes a row out itself calls `removeRow(row, { userCaused, then })`: it fades out first
 *     (motion.row-remove).
 *   - Rows are tappable all the while: the motions never take the pointer, and a tap on a moving row ends its move.
 *   - `signal('removed', { userCaused })` is sent when a row is removed. userCaused is true only when he did it: the
 *     row he last pressed (or whose menu he used: `lists.touched(scope, key)`) is gone after a draw his own press
 *     caused (`byHim`). A draw nobody pressed for (a live update) that only takes rows away says it with
 *     userCaused false. A filter, a search or a sort he asked for is no removal and says nothing.
 *   - With motion off nothing is measured at all, so a draw costs what it did before.
 *
 * ------------------------------------------------------------------------------------- loading, empty and an error
 *
 * An app only says it is loading, what goes there and how to add it, or what happened and how to retry; where it
 * says nothing a sensible default shows, never blank space:
 *
 *   listLoading(doc, { shape: 'row', count, size, label })   shimmers in the shape and size of the real rows, cards
 *                                                            or pictures; they show only past the blink (the delay
 *                                                            token), in the cells of the caller's own list or grid
 *   listEmpty(doc, { title, text, addLabel, onAdd })         what goes there and the button to add it; `actions` takes
 *                                                            the caller's own ready-made buttons instead
 *   listError(doc, { title, text, onRetry })                 what happened and Try again
 *   loadList(host, load, { render, empty, error, … })        all of it: the shimmer while `load()` takes, then the rows
 *                                                            coming in, the empty state or the error; Try again loads again
 *   photo(doc, { src, thumb, alt, size })                    a picture in its frame, sharpening in from its small
 *                                                            blurred copy (loading.picture-sharpen), at its final size
 *
 * Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import { POLISH_ATTRS, getPolish, registerPiece, type PolishPiece } from './index';
import { signal } from './signals';
import { RIDE_MAX, installPress, listChange, listIn, rowOut, type MotionEl, type Move, type PressRoot, type Rect } from './motion';
import { DEPTH_PIECE_NAMES, inkStyle, type InkBackground, type LookColors } from './depth';
import {
  LOADING_MAX_COUNT, TRY_AGAIN, emptyState, errorState, loadInto, picture, shimmer,
  type LoadingDoc, type LoadingNode, type LoadingShape, type LoadingSize, type LoadingSlot, type LoadingState, type PictureOptions, type SlotOptions,
} from './loading';

/* ================================================================== what a thing wears */

/** The things the shared drawing code draws. */
export const LIST_KINDS = Object.freeze(['list', 'grid', 'card', 'tile', 'row', 'photo'] as const);
export type ListKind = (typeof LIST_KINDS)[number];

/** The attribute that makes a tile press in and spring back (motion.press, through `startLists`). */
export const TILE_PRESS_ATTR = 'data-axf-polish-tile';
/** What `startLists` presses: tiles only (buttons, icons and switches are pressed by their own drawing code). */
export const TILE_PRESS_SELECTOR = `[${TILE_PRESS_ATTR}]`;

export interface Wear {
  /** a card or a tile that stands out (a picked tile, a pinned card): the raised layer */
  raised?: boolean;
  /** false = no layer of its own (a row in a list's frame, an icon on the wallpaper) */
  layer?: boolean;
  /** it can be pressed: lifts under the pointer and sinks under the finger; a tile presses in and springs back */
  pressable?: boolean;
  picked?: boolean;
  running?: boolean;
  /** new (`new` is a word of the language) */
  fresh?: boolean;
  /** it has the focus now, for code that tracks it itself; a thing that can take the keyboard glows by itself */
  focused?: boolean;
  /** an accent or status colour as its background, where it means something */
  tone?: InkBackground;
  /** the look's variables (`shellLook(...).vars`, one side), to pick the text colour that is easy to read on `tone` */
  look?: LookColors;
}

const LAYER = 'axf-depth-card';
const RAISED = 'axf-depth-raised';
const LIFT = 'axf-depth-lift';
const SINK = 'axf-depth-sink';
const FOCUS = 'axf-glow-focus';
const GLOWS = Object.freeze({ picked: 'axf-glow-picked', running: 'axf-glow-running', fresh: 'axf-glow-new' } as const);
/** Every class `wear` may put on or take off. */
export const WEAR_CLASSES: readonly string[] = Object.freeze([LAYER, RAISED, LIFT, SINK, FOCUS, ...Object.values(GLOWS)]);

/** The classes of the library's pieces a thing wears, in one list. */
export function wearing(kind: ListKind, o: Wear = {}): string[] {
  if (!(LIST_KINDS as readonly string[]).includes(kind)) throw new Error(`lists: "${kind}" is not one of ${LIST_KINDS.join(', ')}`);
  const out: string[] = [];
  const layered = o.layer ?? kind !== 'row';
  if (layered) out.push(o.raised ? RAISED : LAYER);
  const pressable = o.pressable ?? (kind === 'tile' || kind === 'photo');
  if (pressable && kind !== 'list' && kind !== 'grid') {
    if (kind !== 'row') out.push(LIFT);
    out.push(SINK, FOCUS);
  }
  if (o.picked) out.push(GLOWS.picked);
  if (o.running) out.push(GLOWS.running);
  if (o.fresh) out.push(GLOWS.fresh);
  return out;
}

/** The smallest part of an element `wear` touches. */
export interface WearEl {
  classList: { add(...names: string[]): void; remove(...names: string[]): void };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
  style?: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown };
}

const GLOW_ATTR = 'data-fx-glow';
const TONE_ATTR = 'data-axf-polish-tone';
/** The part of an element a glow's word is written on. */
interface AttrEl {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
}
function glowWord<T extends AttrEl>(el: T, word: string, on: boolean): T {
  const have = (el.getAttribute(GLOW_ATTR) ?? '').split(/\s+/).filter((w) => w && w !== word);
  if (on) have.push(word);
  if (have.length) el.setAttribute(GLOW_ATTR, have.join(' ')); else el.removeAttribute(GLOW_ATTR);
  return el;
}

/** Put the library's pieces on a thing; what no longer holds comes off. Returns the element. */
export function wear<T extends WearEl>(el: T, kind: ListKind, o: Wear = {}): T {
  const on = wearing(kind, o);
  const off = WEAR_CLASSES.filter((c) => !on.includes(c));
  if (off.length) el.classList.remove(...off);
  if (on.length) el.classList.add(...on);
  if (kind === 'tile' && (o.pressable ?? true)) el.setAttribute(TILE_PRESS_ATTR, ''); else el.removeAttribute(TILE_PRESS_ATTR);
  glowWord(el, 'focus', o.focused === true);
  if (o.tone && o.look && el.style) {
    const ink = inkStyle(o.tone, o.look);
    el.style.setProperty('background-color', ink.background);
    el.style.setProperty('color', ink.color);
    el.setAttribute(TONE_ATTR, o.tone);
  } else if (el.getAttribute(TONE_ATTR) !== null && el.style) {
    el.style.removeProperty('background-color');
    el.style.removeProperty('color');
    el.removeAttribute(TONE_ATTR);
  }
  return el;
}

/** One line of a dresser: what matches `match` wears `kind` (with `wear` worked out from the element when given). */
export interface DressRule {
  match: string;
  kind: ListKind;
  wear?: Wear | ((el: WearEl) => Wear);
}
export interface DressRoot { querySelectorAll(selector: string): ArrayLike<unknown> }

/**
 * Dress what a page has drawn: everything under `root` that matches a rule wears its kind. For drawing code that
 * makes its cards and tiles in many places: one list of what is a card and what is a tile, run after a draw.
 * Returns how many things it dressed.
 */
export function dress(root: DressRoot, rules: readonly DressRule[]): number {
  let n = 0;
  for (const rule of rules) {
    const found = root.querySelectorAll(rule.match);
    for (let i = 0; i < found.length; i += 1) {
      const el = found[i] as WearEl;
      wear(el, rule.kind, typeof rule.wear === 'function' ? rule.wear(el) : rule.wear);
      n += 1;
    }
  }
  return n;
}

/**
 * Tiles press in under the finger and spring back (motion.press): one set of listeners for the page, for tiles only.
 * Returns what takes them off again.
 */
export function startLists(root?: PressRoot | null): () => void {
  return installPress(root === undefined ? ((globalThis as { document?: PressRoot }).document ?? null) : root, { selector: TILE_PRESS_SELECTOR });
}

/* ================================================================== a list and its rows, by name */

/** On a list's element (the parent the rows glide in): the list's name. */
export const LIST_ATTR = 'data-axf-polish-list';
/** On a row, a card or a tile of a named list: its own name in it. */
export const ROW_ATTR = 'data-axf-polish-row';

/** Name a list: `scope` is what it is (`'xgallery/grid:media'`), the same on every draw. */
export function markList<T extends WearEl>(host: T, scope: string): T {
  host.setAttribute(LIST_ATTR, scope);
  return host;
}
/** Name a row of a named list (`key`: its id, the same on every draw) and put on what it wears. */
export function markRow<T extends WearEl>(row: T, key: string, o?: Wear): T {
  row.setAttribute(ROW_ATTR, key);
  return o ? wear(row, 'row', o) : row;
}

/** A move running on an element, as the browser hands it out (`getAnimations`). */
export interface RunningMove {
  currentTime: unknown;
  playState?: string;
  effect?: { getKeyframes?(): unknown[]; getTiming?(): Record<string, unknown> } | null;
  /** a stylesheet's own transition or animation has one of these; a move of the library has neither */
  transitionProperty?: unknown;
  animationName?: unknown;
  cancel(): void;
  onfinish: ((...args: never[]) => unknown) | null;
}
/** The smallest part of a page the watcher reads. */
export interface ListEl extends MotionEl {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): ArrayLike<unknown>;
  getAnimations?(): RunningMove[];
}
export interface ListRoot { querySelectorAll(selector: string): ArrayLike<unknown> }

export interface AfterO {
  /** this draw was caused by his own press (a command he ran), not by a live update */
  byHim?: boolean;
}
export interface ListsResult {
  /** lists that came in for the first time */
  entered: string[];
  /** rows that were added, `scope/key` */
  added: string[];
  /** rows that are gone, `scope/key` */
  removed: string[];
  /** whether `removed` was signalled, and with which userCaused */
  signalled: boolean | null;
  moves: Move[];
}
export interface Lists {
  /** before a draw: remember the rows on the screen and where they are */
  before(root: ListRoot): void;
  /** after it: lists seen for the first time come in, added rows pop, moved rows glide, a removal is signalled */
  after(root: ListRoot, o?: AfterO): ListsResult;
  /** the two around a draw */
  change(root: ListRoot, draw: () => void, o?: AfterO): ListsResult;
  /** he pressed this row, or used its menu: if it is gone after his next press's draw, he removed it */
  touched(scope: string, key: string): void;
  /** he scrolled, or the page changed size: where the rows were is not known any more, the next draw measures them */
  scrolled(): void;
  /** the row he last pressed, `scope/key`, or '' */
  readonly lastTouched: string;
  /** forget a list (or every list), so it comes in again the next time it shows */
  forget(scope?: string): void;
}

/** A move in flight on a row that a draw is about to make again: its steps, its timing and how far it is. */
interface Flight { steps: unknown[]; timing: Record<string, unknown>; at: unknown }
interface Snap {
  /** every key of every list on the page, by list */
  keys: Map<string, Set<string>>;
  /** the keys of each list in the order they were drawn, as one text: the same text after a draw = nothing changed */
  order: Map<string, string>;
  /** the names of the rows that were measured */
  measured: Set<string>;
  /** the measured rows themselves, by name */
  els: Map<string, ListEl>;
  /** the moves in flight on the rows on the screen, by the row's name */
  flights: Map<string, Flight[]>;
  /** the rows on the screen: stand-ins that answer with where the row was */
  rows: MotionEl[];
  names: Map<object, string>;
}

const NOTHING: ListsResult = Object.freeze({ entered: [], added: [], removed: [], signalled: null, moves: [] }) as ListsResult;
const listen = () => { /* a stand-in for a row that is gone: nothing to hear */ };
const viewport = (): number => { const h = (globalThis as { innerHeight?: number }).innerHeight; return typeof h === 'number' && h > 0 ? h : Infinity; };
const rootAttr = (name: string): string | null => (globalThis as { document?: { documentElement?: { getAttribute?(n: string): string | null } } }).document?.documentElement?.getAttribute?.(name) ?? null;
const attr = (el: unknown, name: string): string | null => (el as AttrEl).getAttribute?.(name) ?? null;
const all = (root: ListRoot, selector: string): ListEl[] => Array.from(root.querySelectorAll(selector) as ArrayLike<ListEl>);

export interface CreateListsO {
  viewportHeight?: () => number;
  /**
   * The page's next frame (`(fn) => requestAnimationFrame(fn)`). With it a draw is looked at once, at the next
   * frame, however many draws came before it: the rows are measured when the page lays itself out anyway, so a
   * draw never pays for a layout of its own, and two draws in a row are one change. The rows are in place and
   * tappable at once; their moves start with the frame that first shows them. Without it `after` works at once.
   */
  frame?: (fn: () => void) => void;
  /** hears what every looked-at draw did (with `frame`, where `after` cannot hand it back) */
  onSettled?: (r: ListsResult) => void;
}

/**
 * The watcher of a page's lists. One per page: it remembers which lists have come in, so a list comes in once.
 * `viewportHeight` is the page's (a test's stand-in gives its own).
 */
export function createLists(o: CreateListsO = {}): Lists {
  const height = o.viewportHeight ?? viewport;
  /** draws that are waiting for the next frame (`frame`): the page they drew, and whether one of them was his */
  let pending: { root: ListRoot; byHim: boolean } | null = null;
  const seen = new Set<string>();
  let snap: Snap | null = null;
  let last = '';
  /** the rows that are new, `scope/key`: they glow as new until his next press draws the page */
  let fresh = new Set<string>();

  /** the library's own moves running on a row now (a stylesheet's transitions are the page's, and start again by themselves) */
  const flightsOf = (el: ListEl): Flight[] => {
    const out: Flight[] = [];
    for (const a of el.getAnimations?.() ?? []) {
      if (a.transitionProperty !== undefined || a.animationName !== undefined || (a.playState !== undefined && a.playState !== 'running' && a.playState !== 'pending')) continue;
      const steps = a.effect?.getKeyframes?.();
      const timing = a.effect?.getTiming?.();
      if (steps?.length && timing) out.push({ steps, timing, at: a.currentTime });
    }
    return out;
  };
  /**
   * A row made again by a draw while it was moving goes on from where it was: the same steps, the same timing, at
   * the same moment. So a second draw right after the first (the page fitting a window it just opened) never cuts an
   * entrance short and never starts one again.
   */
  const carry = (el: ListEl, flights: Flight[]): void => {
    for (const f of flights) {
      try {
        const a = (el as unknown as { animate(steps: unknown[], timing: Record<string, unknown>): RunningMove }).animate(f.steps, f.timing);
        a.currentTime = f.at;
        a.onfinish = () => { a.cancel(); };
      } catch { /* a row that cannot be animated just is where it ends up */ }
    }
  };

  /** the lists under a root, each with its own rows (a list inside a row of another list keeps its own) */
  const scan = (root: ListRoot): Array<{ scope: string; host: ListEl; rows: Array<{ el: ListEl; key: string }> }> => {
    const out: Array<{ scope: string; host: ListEl; rows: Array<{ el: ListEl; key: string }> }> = [];
    const used = new Set<string>();
    for (const host of all(root, `[${LIST_ATTR}]`)) {
      const scope = attr(host, LIST_ATTR) ?? '';
      if (!scope || used.has(scope)) continue; // a name given twice on one page: the first list has it
      used.add(scope);
      const rows: Array<{ el: ListEl; key: string }> = [];
      const keys = new Set<string>();
      for (const el of all(host, `[${ROW_ATTR}]`)) {
        const key = attr(el, ROW_ATTR) ?? '';
        const owner = el.closest?.(`[${LIST_ATTR}]`);
        if (!key || keys.has(key) || (owner && owner !== host)) continue;
        keys.add(key);
        rows.push({ el, key });
      }
      out.push({ scope, host, rows });
    }
    return out;
  };

  // motion off (his switch, here or stamped on the page by another copy of the library): nothing is measured
  const moving = (): boolean => getPolish().motion && rootAttr(POLISH_ATTRS.motion) !== 'off';

  /** what the last looked-at frame showed (with `frame`), kept for the next draw; and whether he scrolled since */
  let shown: Snap | null = null;
  let stale = false;
  /** the moves the last look started: while one runs, rows made again take their moves along */
  let started: Move[] = [];
  const flying = (): boolean => started.some((m) => m.running);

  /** The lists as they are: their keys and order, and (with motion on) where the rows on the screen are. */
  const look = (lists: ReturnType<typeof scan>, withFlights: boolean): Snap => {
    const keys = new Map<string, Set<string>>();
    const rows: MotionEl[] = [];
    const names = new Map<object, string>();
    const flights = new Map<string, Flight[]>();
    const order = new Map<string, string>();
    const measured = new Set<string>();
    const els = new Map<string, ListEl>();
    const measure = moving();
    const h = height();
    for (const l of lists) {
      keys.set(l.scope, new Set(l.rows.map((r) => r.key)));
      order.set(l.scope, l.rows.map((r) => r.key).join('\n'));
      if (!measure) continue;
      for (const r of l.rows) {
        if (rows.length >= RIDE_MAX) break;
        const b = r.el.getBoundingClientRect();
        if (b.top >= h) break; // the rest of this list is under the screen
        if (b.top + b.height <= 0) continue;
        const was: Rect = { x: b.left, y: b.top, width: b.width, height: b.height };
        const standIn: MotionEl = { getBoundingClientRect: () => ({ left: was.x, top: was.y, width: was.width, height: was.height }), addEventListener: listen, removeEventListener: listen };
        const name = `${l.scope}/${r.key}`;
        rows.push(standIn);
        names.set(standIn, name);
        measured.add(name);
        els.set(name, r.el);
        if (withFlights) { const f = flightsOf(r.el); if (f.length) flights.set(name, f); }
      }
    }
    return { keys, order, measured, rows, names, flights, els };
  };

  return {
    before(root) {
      // draws that no frame has shown yet are one change: what was on the screen is what the first of them saw
      if (pending) return;
      // what the last frame showed is known already (looked at when the page had just laid itself out), unless he
      // has scrolled since: then the rows are measured now
      if (shown && !stale) {
        snap = shown;
        if (flying()) { snap = { ...shown, flights: new Map() }; for (const [name, el] of shown.els) { const f = flightsOf(el); if (f.length) snap.flights.set(name, f); } }
        return;
      }
      snap = look(scan(root), true);
    },

    after(root, ao = {}) {
      if (!o.frame) return settled(root, ao);
      if (pending) { pending.root = root; pending.byHim ||= ao.byHim === true; return NOTHING; }
      pending = { root, byHim: ao.byHim === true };
      o.frame(() => { const p = pending; pending = null; if (p) settled(p.root, { byHim: p.byHim }); });
      return NOTHING;
    },

    change(root, draw, co) {
      this.before(root);
      draw();
      return this.after(root, co);
    },

    touched(scope, key) { last = scope && key ? `${scope}/${key}` : ''; },
    scrolled() { stale = true; },
    get lastTouched() { return last; },
    forget(scope) { if (scope === undefined) seen.clear(); else seen.delete(scope); snap = null; shown = null; },
  };

  /** Look at what a draw did (see `after`). */
  function settled(root: ListRoot, ao: AfterO): ListsResult {
      const was = snap;
      snap = null;
      const lists = scan(root);
      if (!lists.length && !was) { shown = null; o.onSettled?.(NOTHING); return NOTHING; }
      const result: ListsResult = { entered: [], added: [], removed: [], signalled: null, moves: [] };
      const measure = moving();
      const names = new Map<object, string>(was?.names ?? []);
      const now: MotionEl[] = [];
      let grew = false;
      /** whether a list came, went or has other rows (or another order) than the last frame showed */
      let changed = !was || lists.length !== was.keys.size;
      // what was new stays new until his next press draws the page
      if (ao.byHim) fresh = new Set();
      const stillFresh = new Set<string>();
      for (const l of lists) {
        const before = was?.keys.get(l.scope);
        if (!before || !seen.has(l.scope)) {
          // first sight (or back after it was away): the first screenful comes in, each row once
          if (!seen.has(l.scope)) result.entered.push(l.scope);
          seen.add(l.scope);
          changed = true;
          const keyOf = new Map<object, string>(l.rows.map((r) => [r.el, r.key]));
          const m = listIn(l.rows.map((r) => r.el), { scope: l.scope, keyOf: (row) => keyOf.get(row) });
          if (m.mode !== 'none') result.moves.push(m);
          continue;
        }
        // the same rows in the same order (a live update that changed no row, a press somewhere else): no row of
        // this list can have been added, moved or removed, so none is measured; only what was new or in flight goes on
        const same = was!.order.get(l.scope) === l.rows.map((r) => r.key).join('\n');
        if (same) {
          if (fresh.size || was!.flights.size) for (const r of l.rows) {
            const name = `${l.scope}/${r.key}`;
            if (fresh.has(name)) { stillFresh.add(name); glowWord(r.el, 'new', true); }
            const flying = measure ? was!.flights.get(name) : undefined;
            if (flying) carry(r.el, flying);
          }
          continue;
        }
        changed = true;
        const have = new Set(l.rows.map((r) => r.key));
        for (const k of before) if (!have.has(k)) result.removed.push(`${l.scope}/${k}`);
        for (const r of l.rows) {
          const name = `${l.scope}/${r.key}`;
          const isNew = !before.has(r.key);
          if (isNew) { result.added.push(name); grew = true; fresh.add(name); }
          if (fresh.has(name)) { stillFresh.add(name); glowWord(r.el, 'new', true); }
          // a move that was running on the row this one replaces goes on, on this one
          const flying = measure ? was!.flights.get(name) : undefined;
          if (flying) carry(r.el, flying);
          // a row that was measured may glide, a new one pops; one that was under the screen just is there
          if (measure && (isNew || was!.measured.has(name))) { now.push(r.el); names.set(r.el, name); }
        }
      }
      if (measure && was && now.length) {
        let after = false;
        const m = listChange(() => (after ? now : was.rows), () => { after = true; }, { keyOf: (row) => names.get(row) });
        if (m.mode !== 'none') result.moves.push(m);
      }
      fresh = stillFresh;
      if (result.removed.length) {
        // his own: the row he last pressed is gone after a draw his press caused. By itself: a draw nobody pressed
        // for that only took rows away. Anything else (a filter, a search, a sort) is no removal.
        if (ao.byHim) { if (last && result.removed.includes(last)) result.signalled = true; }
        else if (!grew) result.signalled = false;
        if (result.signalled !== null) signal('removed', { userCaused: result.signalled });
        if (result.removed.includes(last)) last = '';
      }
      started = result.moves;
      // with a frame: what this frame shows is looked at for the next draw, but only when this draw changed a list
      // (or nothing is known yet): a draw that changed no row reads nothing of the page's layout, so it costs what
      // it did before. A row in the middle of a move is not where it will be: then the next draw measures for itself
      if (o.frame && (changed || !shown)) { stale = flying(); shown = stale ? null : look(lists, false); }
      o.onSettled?.(result);
      return result;
  }
}

let shared: Lists | null = null;
/** The watcher a page's lists share when the caller has none of its own (one per page). */
export function pageLists(): Lists {
  shared ??= createLists();
  return shared;
}

export interface RemoveO {
  /** he took it out himself (a tap, a key, a word said); false = it went by itself */
  userCaused?: boolean;
  /** a name for the row, when its element is made again on every draw */
  key?: string;
  /** runs when it has faded: take the element out here */
  then?: () => void;
}
/** A page that takes a row, a card or a tile out itself: it says so (`removed`) and the row fades out first. */
export function removeRow(row: MotionEl, o: RemoveO = {}): Move {
  signal('removed', { userCaused: o.userCaused === true });
  return rowOut(row, { key: o.key, then: o.then });
}

/* ================================================================== loading, empty and an error */

/** What shows when an app says nothing about its empty list or its error. */
export const LIST_DEFAULTS = Object.freeze({
  loading: 'Loading',
  emptyTitle: 'Nothing here yet',
  emptyText: 'What is added shows here.',
  errorTitle: 'This could not be shown',
  errorText: 'Something went wrong while it was read. Nothing was changed.',
  rows: 6,
});

export interface ListLoadingO {
  /** the shape of the real thing: rows of a list, cards or pictures of a grid */
  shape?: LoadingShape;
  /** how many: as many as were there, or a screenful */
  count?: number;
  /** the real thing's size, as the caller's own CSS values (token expressions) */
  size?: LoadingSize;
  pictureRatio?: string | number;
  /** what is loading, for a screen reader */
  label?: string;
}
/**
 * A list, grid or picture grid that is loading: shimmers in the shape and size of the real things, laid out by the
 * caller's own list or grid (in the same cells), shown only past the blink. Put it where the rows go.
 */
export function listLoading(doc: LoadingDoc, o: ListLoadingO = {}): LoadingNode {
  const count = Math.min(LOADING_MAX_COUNT, Math.max(1, Math.floor(o.count ?? LIST_DEFAULTS.rows)));
  return shimmer(doc, o.shape ?? 'row', { count, size: o.size, pictureRatio: o.pictureRatio, label: o.label });
}

function sayBox(doc: LoadingDoc, kind: 'empty' | 'error', title: string, text: string | undefined, icon: unknown, actions: readonly unknown[]): LoadingNode {
  const make = (tag: string, cls: string, words?: string): LoadingNode => { const n = doc.createElement(tag); n.className = cls; if (words !== undefined) n.textContent = words; return n; };
  const box = make('div', `axf-polish-${kind}`);
  box.setAttribute('data-axf-polish-state', kind);
  box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  if (icon) { const disc = make('span', `axf-polish-${kind}__icon`); disc.setAttribute('aria-hidden', 'true'); disc.append(icon); box.append(disc); }
  box.append(make('p', `axf-polish-${kind}__title`, title));
  if (text) box.append(make('p', `axf-polish-${kind}__text`, text));
  if (actions.length) box.append(...actions);
  return box;
}

export interface ListEmptyO {
  /** what goes there: "No pictures yet" */
  title?: string;
  text?: string;
  icon?: unknown;
  /** how to add it: the button's label and what it does */
  addLabel?: string;
  onAdd?: () => void;
  /** the add action's console-control@1 address */
  target?: string;
  /** the caller's own ready-made buttons instead (framework buttons that run its commands) */
  actions?: readonly unknown[];
}
/** An empty list: what goes there and the button to add it. With nothing said, the default words; never blank space. */
export function listEmpty(doc: LoadingDoc, o: ListEmptyO = {}): LoadingNode {
  const title = o.title?.trim() ? o.title : LIST_DEFAULTS.emptyTitle;
  const text = o.text ?? (o.title?.trim() ? undefined : LIST_DEFAULTS.emptyText);
  if (o.addLabel && typeof o.onAdd === 'function' && !o.actions?.length) return emptyState(doc, { title, text, icon: o.icon, addLabel: o.addLabel, onAdd: o.onAdd, target: o.target });
  return sayBox(doc, 'empty', title, text, o.icon, o.actions ?? []);
}

export interface ListErrorO {
  /** what happened: "The pictures could not be read" */
  title?: string;
  text?: string;
  icon?: unknown;
  /** how to retry */
  onRetry?: () => void;
  target?: string;
  /** the caller's own ready-made buttons instead (its Try again among them) */
  actions?: readonly unknown[];
}
/** An error: what happened and Try again. With nothing said, the default words. */
export function listError(doc: LoadingDoc, o: ListErrorO = {}): LoadingNode {
  const title = o.title?.trim() ? o.title : LIST_DEFAULTS.errorTitle;
  const text = o.text ?? (o.title?.trim() ? undefined : LIST_DEFAULTS.errorText);
  if (typeof o.onRetry === 'function' && !o.actions?.length) return errorState(doc, { title, text, icon: o.icon, onRetry: o.onRetry, target: o.target });
  return sayBox(doc, 'error', title, text, o.icon, o.actions ?? []);
}
export { TRY_AGAIN };

/** The class of a caller's own grey shape that is a bone of the library's shimmer (`loadingIn`). */
export const OWN_BONE = 'axf-polish-bone';
/**
 * The caller's own loading row, card or tile, drawn in the exact shape of the real one (its own cells, its own grey
 * shapes): it becomes a shape of the library's shimmer, so one light sweeps over it and its grey shapes are the
 * library's bones, on the loading tokens. `bones` are its grey shapes. Returns the element.
 */
export function loadingIn<T extends WearEl>(el: T, bones: readonly WearEl[] = []): T {
  el.classList.add('axf-polish-shape');
  el.setAttribute('data-axf-polish-shape', 'own');
  el.setAttribute('aria-hidden', 'true');
  for (const b of bones) b.classList.add(OWN_BONE);
  return el;
}

/**
 * A group of the caller's own loading shapes (`loadingIn`), laid out by the caller's own list or grid (the wrapper
 * takes no room). Left alone it waits the blink (the delay token) before it fades in; `shown: true` is for a caller
 * that has waited the blink itself: the shapes fade in at once.
 */
export function loadingGroup(doc: LoadingDoc, shapes: readonly unknown[], o: { label?: string; shown?: boolean } = {}): LoadingNode {
  const wrap = doc.createElement('div');
  wrap.className = 'axf-polish-loading';
  wrap.setAttribute('data-axf-polish-shimmer', 'own');
  wrap.setAttribute('role', 'status');
  wrap.setAttribute('aria-label', o.label ? `Loading ${o.label}` : LIST_DEFAULTS.loading);
  if (o.shown) wrap.setAttribute('data-axf-polish-loading', 'shimmer');
  wrap.append(...shapes.slice(0, LOADING_MAX_COUNT));
  return wrap;
}

/**
 * The caller's own state block (its own title, text and ready-made buttons, with its own address and role) wears the
 * library's empty or error look: the accent or danger glow, the title and the text in the library's type.
 */
export function sayIn<T extends WearEl>(box: T, kind: 'empty' | 'error', parts: { title?: WearEl | null; text?: WearEl | null } = {}): T {
  box.classList.add(`axf-polish-${kind}`);
  box.setAttribute('data-axf-polish-state', kind);
  parts.title?.classList.add(`axf-polish-${kind}__title`);
  parts.text?.classList.add(`axf-polish-${kind}__text`);
  return box;
}

/**
 * A bone that is one line of the text it stands for: as tall as a line of the cell's own type, so a loading row
 * built from the real row's cells is exactly as tall as the real row. `share` is how much of the cell it fills.
 */
export function lineBone(doc: LoadingDoc, share: 'long' | 'short' = 'long'): LoadingNode {
  const n = doc.createElement('span');
  n.className = `axf-polish-bone axf-polish-bone--text axf-polish-bone--text-${share}`;
  n.setAttribute('aria-hidden', 'true');
  n.textContent = '\u00a0';
  return n;
}

/** Layout only: a caller's own loading row keeps its own pulse off (the sweep is the library's), and a grid's rows stack. */
export const OWN_SHAPE_PIECE: PolishPiece = Object.freeze({
  name: 'loading.own-shape',
  label: 'A loading row drawn in the exact shape of the real one gets the shimmer\'s sweep',
  tokens: ['--fx-skeleton-bg', '--fx-skeleton-radius'],
  css: [
    '.fx-skel.axf-polish-bone { animation: none; }',
    '.axf-polish-bone--text { width: 62%; max-width: 100%; user-select: none; }',
    '.axf-polish-bone--text-short { width: 38%; }',
    // a part of the real row kept only for its size (a row's More button): it takes its room and is not seen
    '.axf-polish-shape [data-axf-polish-ghost] { visibility: hidden; }',
    // a loading grid: the whole table is one shape, so one light sweeps over it; it is laid out as the table it is
    ".axf-polish-shape[data-axf-polish-shape='own'] > table { width: 100%; }",
    ".axf-polish-shape[data-axf-polish-shape='own'] { content-visibility: visible; }",
  ].join('\n'),
});
registerPiece(OWN_SHAPE_PIECE);

export interface LoadListO<T> {
  /** draws what came: the rows (a node or a list of nodes). Name them (`markRow`) and they come in one after another */
  render: (data: T) => unknown;
  shape?: LoadingShape;
  count?: number;
  size?: LoadingSize;
  pictureRatio?: string | number;
  label?: string;
  /** what it is doing, shown when it takes long: "Reading your pictures from axHub" */
  doing?: string;
  isEmpty?: (data: T) => boolean;
  /** what goes there and how to add it; left out, the default words */
  empty?: ListEmptyO;
  /** what happened; left out, the default words. Try again loads again */
  error?: { title?: string; text?: string; icon?: unknown; target?: string };
  /** the list's name, so its rows come in once (`markList` is put on the host) */
  scope?: string;
  /** the page's watcher, when it has one of its own; else the one every list shares (`pageLists`) */
  lists?: Lists;
  doc?: LoadingDoc;
  timers?: SlotOptions['timers'];
  delayMs?: number;
  longMs?: number;
  onState?: (s: LoadingState) => void;
}
/**
 * A list that loads, all of it: the shimmer in the rows' place while `load()` takes (none when it is quick), then the
 * rows coming in, the empty state or the error with Try again. The host is the list's own element and keeps its
 * size and layout throughout.
 */
export function loadList<T>(host: LoadingNode & ListRoot, load: () => Promise<T>, o: LoadListO<T>): { slot: LoadingSlot; done: Promise<LoadingState> } {
  const doc = o.doc ?? (globalThis as { document?: LoadingDoc }).document;
  if (!doc) throw new Error('lists: there is no page to draw on (pass doc)');
  if (o.scope) host.setAttribute(LIST_ATTR, o.scope);
  const isEmpty = o.isEmpty ?? ((d: T) => Array.isArray(d) && d.length === 0);
  const emptyNode = (): LoadingNode => listEmpty(doc, o.empty);
  const r = loadInto<T>(host, load, {
    shape: o.shape ?? 'row', count: o.count ?? LIST_DEFAULTS.rows, size: o.size, pictureRatio: o.pictureRatio, label: o.label, doing: o.doing,
    doc, timers: o.timers, delayMs: o.delayMs, longMs: o.longMs,
    // the rows are in: the list (this very element) is seen, so they come in one after another, once
    onState: (s) => { if (s === 'ready') (o.lists ?? pageLists()).after({ querySelectorAll: (sel: string) => (sel === `[${LIST_ATTR}]` && host.getAttribute(LIST_ATTR) !== null ? [host] : host.querySelectorAll(sel)) }); o.onState?.(s); },
    render: (data) => (isEmpty(data) ? emptyNode() : o.render(data)),
    error: { title: o.error?.title?.trim() ? o.error.title : LIST_DEFAULTS.errorTitle, text: o.error?.text, icon: o.error?.icon, target: o.error?.target },
  });
  return r;
}

/* ================================================================== photo pieces */

export interface PhotoO extends PictureOptions {
  /** false = the picture alone, no frame */
  frame?: boolean;
  /** the frame can be pressed (it opens the picture): it lifts, sinks and presses in. True unless said */
  pressable?: boolean;
  picked?: boolean;
}
/**
 * A picture in its frame: the frame is a card that lifts under the pointer, the picture shows its small blurred copy
 * at once at its final size and sharpens in when the full one has loaded (no small copy: the picture shimmer).
 */
export function photo(doc: LoadingDoc, o: PhotoO): LoadingNode {
  const pic = picture(doc, o);
  if (o.frame === false) return pic;
  const frame = doc.createElement('span');
  frame.className = ['axf-polish-photo', ...wearing('photo', { pressable: o.pressable ?? true, picked: o.picked })].join(' ');
  frame.append(pic);
  return frame;
}

/** The frame of a picture: a block with the picture's own corners, so its lift's shadow follows them. Layout only. */
export const PHOTO_PIECE: PolishPiece = Object.freeze({
  name: 'depth.photo-frame',
  label: 'The frame of a picture: a card with the picture\'s own corners that lifts under the pointer',
  tokens: ['--fx-skeleton-radius'],
  css: '.axf-polish-photo { display: block; border-radius: var(--fx-skeleton-radius); }\n.axf-polish-photo > .axf-polish-picture { width: 100%; }',
  className: 'axf-polish-photo',
});
registerPiece(PHOTO_PIECE);

/** Layout only: a row of a table that glows stands over its neighbours, so its glow is not cut by their backgrounds. */
export const ROW_GLOW_PIECE: PolishPiece = Object.freeze({
  name: 'glow.table-row',
  label: 'A row of a grid that glows stands over the rows beside it, so its glow shows whole',
  css: 'tr:is(.axf-glow-picked, .axf-glow-running, .axf-glow-new, [data-fx-glow]) { position: relative; z-index: 1; }',
});
registerPiece(ROW_GLOW_PIECE);

/** The depth pieces this file puts on things (what an app's manifest can turn for its lists, cards and tiles). */
export const LIST_DEPTH_PIECES: readonly string[] = Object.freeze(DEPTH_PIECE_NAMES.filter((n) => ['depth.card', 'depth.raised', 'depth.lift', 'depth.sink'].includes(n)));
