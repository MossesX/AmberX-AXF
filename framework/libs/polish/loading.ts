/**
 * lib-polish: the loading looks (build p-61bbc6a4). While something loads, its place shows a shimmer in the shape of
 * the real thing, so nothing jumps when it arrives; it shows only when loading takes longer than a blink; pictures
 * sharpen in from a small blurred copy; a long wait says what it is doing; an empty list says what goes there and has
 * a button to add it; an error says what happened and has Try again. The shared lists, grids, cards, pictures and
 * pages use these pieces, so every app gets them. Everything here reads the loading tokens of the contract
 * (tokens.ts: `--fx-skeleton-*`) and the look's; it adds none.
 *
 * Loading this file registers the pieces (index.ts `registerPiece`); `polishCss()` then carries their stylesheet and
 * the one keyframe they add (`axf-polish-shimmer`, a sweep that moves with transform only).
 *
 * ---------------------------------------------------------------------------------------------------- the pieces
 *
 *   loading.shimmer   the placeholder every shape is made of: a "bone" (`.axf-polish-bone`) filled with
 *                     `--fx-skeleton-bg`, rounded by `--fx-skeleton-radius`; over each shape a light
 *                     (`--fx-skeleton-shine-color`) sweeps at `--fx-skeleton-angle` once every `--fx-skeleton-motion`,
 *                     as strong as `--fx-skeleton-amount` (one sweep per shape; at most LOADING_MAX_COUNT shapes). The group wrapper (`.axf-polish-loading`) is `display: contents`, so the
 *                     shapes inside it are laid out by the caller's own list or grid, in the same cells as the real
 *                     things. Without the script the wrapper waits `--fx-skeleton-delay` before it fades in.
 *   loading.row       a list row: a round spot, a long and a short line; as tall as a row (`--fx-row-h`) or `size.height`
 *   loading.card      a card: a picture at the card's ratio, a title and a line; the card's own background and edge
 *                     (`--fx-depth-card-*`); one grid cell, as tall as `size.height` when given
 *   loading.picture   a picture: one bone at the picture's ratio (`size.ratio`, or `size.width` + `size.height`)
 *   loading.page      a page: a heading, three lines of text and a block that fills the rest
 *   loading.picture-sharpen
 *                     `picture(doc, { src, thumb, alt, size })`: a picture that shows its small blurred copy at once, at
 *                     the final size (`--fx-skeleton-blur`), and sharpens to the full picture when it has loaded; with
 *                     no small copy it shows the picture shimmer (after the delay) until then
 *   loading.long-wait `doing: '…'`: past a longer wait (`longMs`, LOADING_LONG_MS by default) a line of the caller's
 *                     text (what it is doing) shows over the first shape, in the shimmer's place, read out politely
 *   loading.empty     `emptyState(doc, { title, text, icon, addLabel, onAdd })`: what goes there and a button to add it,
 *                     on an accent glow with the icon in an accent disc: never a bare line of grey text
 *   loading.error     `errorState(doc, { title, text, icon, onRetry })`: what happened and a "Try again" button that
 *                     calls `onRetry`; read out at once (role alert)
 *
 * ---------------------------------------------------------------------------------------------------- how to use them
 *
 *   // a list that loads: the slot is the list's own element, so the rows take the list's own rows' place
 *   const slot = loadingSlot(listEl, { shape: 'row', count: 8, doing: 'Reading your pictures from axHub' });
 *   slot.start();                                   // nothing shows yet; the rows' space is kept, see below
 *   slot.ready(rows);                               // the real rows (a node, or a list of nodes); the shimmer goes
 *   slot.empty({ title: 'No pictures yet', text: 'Pictures you add show here.', addLabel: 'Add a picture', onAdd });
 *   slot.error({ title: 'The pictures could not be read', text: 'axHub did not answer.', onRetry: () => load() });
 *
 *   // or all of it at once: load, then the content, the empty state or the error (Try again loads again)
 *   loadInto(listEl, () => fetchRows(), { shape: 'row', count: 8, render: (rows) => rows.map(drawRow), empty: {…}, error: {…} });
 *
 *   // a single shape, drawn by the caller (a card grid keeps its columns: the cards are its cells)
 *   gridEl.append(shimmer(document, 'card', { count: 6, size: { ratio: '4 / 3' } }));
 *
 *   // a picture that sharpens in
 *   cell.append(picture(document, { src: big, thumb: tiny, alt: 'Harbor at night', size: { ratio: '3 / 2' } }));
 *
 * When the shimmer shows (`loadingPhase`): for the first `delayMs` (the `--fx-skeleton-delay` token of the page,
 * LOADING_DELAY_MS when it has none) the shapes are in place but invisible, holding the real thing's space; something
 * that arrives before then never flashes a shimmer. After it the shimmer fades in; after `longMs` the long-wait line
 * shows. The wrapper carries `data-axf-polish-loading="wait|shimmer|long"`, the slot's element `aria-busy="true"`.
 *
 * The size never changes when the real thing arrives: every shape is the real thing's size (a row's height, the grid
 * cell, the picture's ratio) and `size` puts the caller's own values on it (token expressions such as
 * `calc(var(--fx-row-h) * 2)`; never a hard-coded length). The slot's element keeps its own size throughout.
 *
 * Switches: with the person's motion off (`data-fx-polish-motion="off"`), the framework's reduced motion
 * (`data-fx-motion="reduced"`) or the system's (`prefers-reduced-motion`), the shimmer stands still as a soft
 * placeholder and a picture fades in shortly (`--fx-motion-short`) with no blur to sharpen. An app turning the loading
 * group down (`--fx-polish-app-loading`) or the person's calm level makes the sweep fainter (`--fx-skeleton-amount`).
 *
 * Everything here works on the smallest part of a page it needs (LoadingDoc / LoadingNode), so the shared drawing code
 * of the web port and a test's stand-in use it alike. Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import { registerKeyframes, registerPiece, type PolishPiece } from './index';
import { polishToken } from './tokens';

/* ================================================================== the smallest part of a page this file touches */

export interface LoadingNode {
  className: string;
  textContent: string | null;
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown; getPropertyValue?(name: string): string };
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: unknown[]): void;
  replaceChildren(...nodes: unknown[]): void;
  addEventListener(type: string, fn: (e?: unknown) => void): void;
  /** an image's own */
  src?: string;
  alt?: string;
  complete?: boolean;
  naturalWidth?: number;
  type?: string;
}
export interface LoadingDoc { createElement(tag: string): LoadingNode }
export interface LoadingTimers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

const realTimers: LoadingTimers = {
  set: (fn, ms) => (globalThis as { setTimeout: (f: () => void, ms: number) => unknown }).setTimeout(fn, ms),
  clear: (h) => (globalThis as { clearTimeout: (h: unknown) => void }).clearTimeout(h),
};

/* ================================================================== the numbers */

/** The wait before a shimmer shows, in milliseconds, when the page has no `--fx-skeleton-delay`: the contract's middle. */
export const LOADING_DELAY_MS: number = Number(polishToken('--fx-skeleton-delay')?.middle.light ?? 150);
/** What the plan calls a longer wait: past it, a wait says what it is doing. */
export const LOADING_LONG_MS = 2000;

/**
 * The most shapes one group draws: a screenful of a long list, never the whole list (what is below the screen has
 * nothing to hold in place, and hundreds of sweeps would cost frames).
 */
export const LOADING_MAX_COUNT = 48;

/** The shapes a shimmer takes. */
export const LOADING_SHAPES = Object.freeze(['row', 'card', 'picture', 'page'] as const);
export type LoadingShape = (typeof LOADING_SHAPES)[number];
export type LoadingPhase = 'wait' | 'shimmer' | 'long' | 'done';
export type LoadingState = 'idle' | LoadingPhase | 'ready' | 'empty' | 'error';

/** The pieces this file registers, by name. */
export const LOADING_PIECES = Object.freeze([
  'loading.shimmer', 'loading.row', 'loading.card', 'loading.picture', 'loading.page',
  'loading.picture-sharpen', 'loading.long-wait', 'loading.empty', 'loading.error',
] as const);

/**
 * What a load looks like this long after it started: nothing yet (`wait`, the shapes hold the space invisibly),
 * the shimmer, the shimmer with what it is doing (`long`), or `done` once it arrived.
 */
export function loadingPhase(elapsedMs: number, o: { delayMs?: number; longMs?: number; done?: boolean } = {}): LoadingPhase {
  if (o.done) return 'done';
  const delay = o.delayMs ?? LOADING_DELAY_MS;
  const long = Math.max(delay, o.longMs ?? LOADING_LONG_MS);
  if (elapsedMs < delay) return 'wait';
  return elapsedMs < long ? 'shimmer' : 'long';
}

/** A time token's value (`150ms`, `.2s`) in milliseconds, or null. */
export function msOf(v: string | null | undefined): number | null {
  const m = /^\s*(-?\d*\.?\d+)\s*(ms|s)\s*$/.exec(String(v ?? ''));
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === 's' ? 1000 : 1);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** The page's `--fx-skeleton-delay` as seen from an element (the skin's value), else LOADING_DELAY_MS. */
export function delayOf(el?: LoadingNode | null): number {
  const g = globalThis as { getComputedStyle?: (e: unknown) => { getPropertyValue(n: string): string } };
  try {
    if (el && g.getComputedStyle) {
      const ms = msOf(g.getComputedStyle(el).getPropertyValue('--fx-skeleton-delay'));
      if (ms !== null) return ms;
    }
  } catch { /* not a page element: the middle */ }
  return LOADING_DELAY_MS;
}

/* ================================================================== the shapes */

/** The real thing's size, as the caller's own CSS values (token expressions): the shape takes exactly this. */
export interface LoadingSize {
  width?: string;
  height?: string;
  /** a picture's ratio: `'4 / 3'`, or a number (width ÷ height) */
  ratio?: string | number;
}
export interface ShimmerOptions {
  /** how many of the shape (rows of a list, cards of a grid): a screenful; 1 by default, LOADING_MAX_COUNT at most */
  count?: number;
  size?: LoadingSize;
  /** the ratio of a card's picture (a card's own `size.ratio` is the whole card's) */
  pictureRatio?: string | number;
  /** what is loading, for a screen reader: "Loading <label>" */
  label?: string;
}

const ratioCss = (r: string | number): string => (typeof r === 'number' ? String(r) : r);
function sizeOn(el: LoadingNode, size: LoadingSize | undefined): void {
  if (!size) return;
  if (size.width) el.style.setProperty('width', size.width);
  if (size.height) el.style.setProperty('height', size.height);
  if (size.ratio !== undefined) el.style.setProperty('aspect-ratio', ratioCss(size.ratio));
}
function make(doc: LoadingDoc, tag: string, cls: string): LoadingNode {
  const n = doc.createElement(tag);
  n.className = cls;
  return n;
}
const bone = (doc: LoadingDoc, kind: string): LoadingNode => make(doc, 'span', `axf-polish-bone axf-polish-bone--${kind}`);

/** One shape, the size of the real thing. */
export function shape(doc: LoadingDoc, kind: LoadingShape, o: ShimmerOptions = {}): LoadingNode {
  if (!(LOADING_SHAPES as readonly string[]).includes(kind)) throw new Error(`loading: "${kind}" is not a shape (${LOADING_SHAPES.join(', ')})`);
  const el = make(doc, 'div', `axf-polish-shape axf-polish-shape--${kind}`);
  el.setAttribute('data-axf-polish-shape', kind);
  el.setAttribute('aria-hidden', 'true');
  if (kind === 'row') el.append(bone(doc, 'dot'), bone(doc, 'line'), bone(doc, 'short'));
  else if (kind === 'card') {
    const pic = bone(doc, 'picture');
    if (o.pictureRatio !== undefined) pic.style.setProperty('aspect-ratio', ratioCss(o.pictureRatio));
    el.append(pic, bone(doc, 'title'), bone(doc, 'line'));
  } else if (kind === 'picture') el.className += ' axf-polish-bone';
  else el.append(bone(doc, 'heading'), bone(doc, 'line'), bone(doc, 'line'), bone(doc, 'short'), bone(doc, 'block'));
  sizeOn(el, o.size);
  return el;
}

/**
 * A group of shapes in one wrapper (`display: contents`: the shapes are laid out by the caller's list or grid).
 * Without the script around it, it waits the delay token before it fades in; `loadingSlot` runs it by time instead.
 */
export function shimmer(doc: LoadingDoc, kind: LoadingShape, o: ShimmerOptions = {}): LoadingNode {
  const wrap = make(doc, 'div', 'axf-polish-loading');
  wrap.setAttribute('data-axf-polish-shimmer', kind);
  wrap.setAttribute('role', 'status');
  wrap.setAttribute('aria-label', o.label ? `Loading ${o.label}` : 'Loading');
  const n = Math.min(LOADING_MAX_COUNT, Math.max(1, Math.floor(o.count ?? 1)));
  for (let i = 0; i < n; i += 1) wrap.append(shape(doc, kind, o));
  return wrap;
}

/* ================================================================== empty and error */

export interface EmptyOptions {
  /** what goes there: "No pictures yet" */
  title: string;
  /** one line more: "Pictures you add show here." */
  text?: string;
  /** the icon node the caller draws with its own icon set (shown in an accent disc) */
  icon?: unknown;
  /** the add button's label: "Add a picture" */
  addLabel: string;
  onAdd: () => void;
  /** the add action's console-control@1 address, so it is reachable by voice, REST and MCP too */
  target?: string;
}
export interface ErrorOptions {
  /** what happened: "The pictures could not be read" */
  title: string;
  /** why, or what to do next: "axHub did not answer. Check the connection and try again." */
  text?: string;
  icon?: unknown;
  onRetry: () => void;
  /** the retry action's console-control@1 address */
  target?: string;
}

/** The label of the error's button, the same everywhere. */
export const TRY_AGAIN = 'Try again';

function message(doc: LoadingDoc, kind: 'empty' | 'error', title: string, text: string | undefined, icon: unknown): LoadingNode {
  if (typeof title !== 'string' || !title.trim()) throw new Error(`loading: ${kind} says ${kind === 'empty' ? 'what goes there' : 'what happened'} (title)`);
  const box = make(doc, 'div', `axf-polish-${kind}`);
  box.setAttribute('data-axf-polish-state', kind);
  box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  if (icon) {
    const disc = make(doc, 'span', `axf-polish-${kind}__icon`);
    disc.setAttribute('aria-hidden', 'true');
    disc.append(icon);
    box.append(disc);
  }
  const h = make(doc, 'p', `axf-polish-${kind}__title`);
  h.textContent = title;
  box.append(h);
  if (text) {
    const p = make(doc, 'p', `axf-polish-${kind}__text`);
    p.textContent = text;
    box.append(p);
  }
  return box;
}
function button(doc: LoadingDoc, label: string, cls: string, fn: () => void, target?: string): LoadingNode {
  const b = make(doc, 'button', cls);
  b.type = 'button';
  b.textContent = label;
  if (target) b.setAttribute('data-axf-target', target);
  b.addEventListener('click', () => fn());
  return b;
}

/** An empty list: what goes there, and a button to add it. */
export function emptyState(doc: LoadingDoc, o: EmptyOptions): LoadingNode {
  if (typeof o?.addLabel !== 'string' || !o.addLabel.trim() || typeof o.onAdd !== 'function') throw new Error('loading: empty has a button to add what goes there (addLabel, onAdd)');
  const box = message(doc, 'empty', o.title, o.text, o.icon);
  box.append(button(doc, o.addLabel, 'fx-btn fx-btn--primary axf-polish-empty__add', o.onAdd, o.target));
  return box;
}

/** An error: what happened, and Try again. */
export function errorState(doc: LoadingDoc, o: ErrorOptions): LoadingNode {
  if (typeof o?.onRetry !== 'function') throw new Error('loading: an error has Try again (onRetry)');
  const box = message(doc, 'error', o.title, o.text, o.icon);
  box.append(button(doc, TRY_AGAIN, 'fx-btn axf-polish-error__retry', o.onRetry, o.target));
  return box;
}

/* ================================================================== the slot: a place that loads */

export interface SlotOptions extends ShimmerOptions {
  shape: LoadingShape;
  /** what it is doing, shown past the longer wait: "Reading your pictures from axHub" */
  doing?: string;
  /** the wait before the shimmer shows; the page's `--fx-skeleton-delay` by default */
  delayMs?: number;
  longMs?: number;
  doc?: LoadingDoc;
  timers?: LoadingTimers;
  /** hears every state the slot goes through */
  onState?: (s: LoadingState) => void;
}
export interface LoadingSlot {
  readonly state: LoadingState;
  /** every state the slot went through, in order (what a test reads) */
  readonly seen: readonly LoadingState[];
  start(): void;
  ready(content?: unknown): void;
  empty(o: EmptyOptions): void;
  error(o: ErrorOptions): void;
  dispose(): void;
}

const docOf = (o: { doc?: LoadingDoc }): LoadingDoc => {
  const d = o.doc ?? (globalThis as { document?: LoadingDoc }).document;
  if (!d) throw new Error('loading: there is no page to draw on (pass doc)');
  return d;
};

/**
 * A place that loads (a list, a grid, a card, a page): `start` puts the shapes in, invisible, holding the real
 * thing's space; past the delay they shimmer, past the longer wait they say what is going on; `ready`, `empty` or
 * `error` put what came in their place. The element is the caller's own and keeps its size and layout throughout.
 */
export function loadingSlot(host: LoadingNode, o: SlotOptions): LoadingSlot {
  const doc = docOf(o);
  const timers = o.timers ?? realTimers;
  let state: LoadingState = 'idle';
  const seen: LoadingState[] = [];
  let handles: unknown[] = [];
  let wrap: LoadingNode | null = null;
  const set = (s: LoadingState) => { state = s; seen.push(s); o.onState?.(s); };
  const stop = () => { for (const h of handles) timers.clear(h); handles = []; };
  const phase = (p: 'wait' | 'shimmer' | 'long') => {
    if (!wrap) return;
    wrap.setAttribute('data-axf-polish-loading', p);
    if (p === 'long' && o.doing) {
      const line = make(doc, 'span', 'axf-polish-doing');
      line.setAttribute('aria-live', 'polite');
      line.setAttribute('title', o.doing);
      line.textContent = o.doing;
      // over the first shape, in the shimmer's place: nothing around it moves
      const first = (wrap as unknown as { firstChild?: LoadingNode | null }).firstChild ?? null;
      (first ?? wrap).append(line);
    }
    set(p);
  };
  const finish = (s: 'ready' | 'empty' | 'error', content: unknown[]) => {
    stop();
    wrap = null;
    host.removeAttribute('aria-busy');
    host.replaceChildren(...content);
    set(s);
  };
  return {
    get state() { return state; },
    get seen() { return seen; },
    start() {
      stop();
      const delay = o.delayMs ?? delayOf(host);
      const long = Math.max(delay, o.longMs ?? LOADING_LONG_MS);
      wrap = shimmer(doc, o.shape, o);
      host.setAttribute('aria-busy', 'true');
      host.replaceChildren(wrap);
      const first = loadingPhase(0, { delayMs: delay, longMs: long }) as 'wait' | 'shimmer' | 'long';
      phase(first);
      if (first === 'wait') handles.push(timers.set(() => phase('shimmer'), delay));
      if (first !== 'long') handles.push(timers.set(() => phase('long'), long));
    },
    ready(content?: unknown) {
      finish('ready', content === undefined || content === null ? [] : Array.isArray(content) ? content : [content]);
    },
    empty(e: EmptyOptions) { finish('empty', [emptyState(doc, e)]); },
    error(e: ErrorOptions) { finish('error', [errorState(doc, e)]); },
    dispose() { stop(); },
  };
}

export interface LoadIntoOptions<T> extends SlotOptions {
  /** draws what came (a node or a list of nodes) */
  render: (data: T) => unknown;
  /** whether what came is empty (an empty list by default) */
  isEmpty?: (data: T) => boolean;
  /** the empty state; left out, an empty result is drawn by `render` */
  empty?: EmptyOptions;
  /** the error: what happened (the error's own message is its text when `text` is left out); Try again loads again */
  error: { title: string; text?: string; icon?: unknown; target?: string };
}

/** Load, with the shimmer while it takes, then the content, the empty state or the error with Try again. */
export function loadInto<T>(host: LoadingNode, load: () => Promise<T>, o: LoadIntoOptions<T>): { slot: LoadingSlot; done: Promise<LoadingState> } {
  const slot = loadingSlot(host, o);
  const isEmpty = o.isEmpty ?? ((d: T) => Array.isArray(d) && d.length === 0);
  let run = 0;
  const go = (): Promise<LoadingState> => {
    const mine = ++run;
    slot.start();
    return Promise.resolve().then(load).then(
      (data) => { if (mine === run) { if (o.empty && isEmpty(data)) slot.empty(o.empty); else slot.ready(o.render(data)); } return slot.state; },
      (err) => {
        if (mine === run) slot.error({ ...o.error, text: o.error.text ?? (err instanceof Error ? err.message : undefined), onRetry: () => { void go(); } });
        return slot.state;
      },
    );
  };
  return { slot, done: go() };
}

/* ================================================================== a picture that sharpens in */

export interface PictureOptions {
  src: string;
  /** a small copy (a few dozen pixels wide, or a data: URL), shown blurred at once */
  thumb?: string;
  /** what the picture shows, for a screen reader */
  alt: string;
  size?: LoadingSize;
  onLoad?: () => void;
  onError?: () => void;
}
export type PictureState = 'blurred' | 'shimmer' | 'sharp' | 'failed';

/**
 * A picture at its final size from the first moment: the small copy blurred (or the picture shimmer), then the full
 * picture sharpening in over it once it has loaded. `data-axf-polish-picture` says where it is.
 */
export function picture(doc: LoadingDoc, o: PictureOptions): LoadingNode {
  if (typeof o?.alt !== 'string') throw new Error('loading: a picture says what it shows (alt; an empty alt for one that only decorates)');
  const box = make(doc, 'span', 'axf-polish-picture');
  sizeOn(box, o.size);
  const stateOf = (s: PictureState) => box.setAttribute('data-axf-polish-picture', s);
  if (o.thumb) {
    const small = make(doc, 'img', 'axf-polish-picture__thumb');
    small.alt = '';
    small.setAttribute('aria-hidden', 'true');
    small.src = o.thumb;
    box.append(small);
    stateOf('blurred');
  } else {
    const ph = make(doc, 'span', 'axf-polish-bone axf-polish-picture__shimmer');
    ph.setAttribute('aria-hidden', 'true');
    box.append(ph);
    stateOf('shimmer');
  }
  const full = make(doc, 'img', 'axf-polish-picture__full');
  full.alt = o.alt;
  full.setAttribute('decoding', 'async');
  full.addEventListener('load', () => { stateOf('sharp'); o.onLoad?.(); });
  full.addEventListener('error', () => { stateOf('failed'); o.onError?.(); });
  full.src = o.src;
  box.append(full);
  // already in the browser's cache: sharp at once, no sharpening to watch
  if (full.complete && (full.naturalWidth ?? 0) > 0) { box.setAttribute('data-axf-polish-instant', ''); stateOf('sharp'); }
  return box;
}

/* ================================================================== the keyframe and the pieces' stylesheets */

export const SHIMMER_KEYFRAMES = 'axf-polish-shimmer';
registerKeyframes({ [SHIMMER_KEYFRAMES]: `@keyframes ${SHIMMER_KEYFRAMES}{from{transform:translateX(-100%)}to{transform:translateX(100%)}}` });

/** Where motion stands still: the person's switch, the framework's reduced motion. (The system's is a media query.) */
const STILL = (sel: string) => `[data-fx-polish-motion='off'] ${sel}, [data-fx-motion='reduced'] ${sel}`;
const SWEEP = '.axf-polish-shape::after, .axf-polish-picture__shimmer::after';
const STILL_MEDIA = (rules: string) => `@media (prefers-reduced-motion: reduce) { ${rules} }`;
const mixOf = (token: string, opacity: string) => `color-mix(in srgb, var(--fx-${token}) calc(var(--fx-opacity-${opacity}) * 100%), transparent)`;
const line = 'calc(var(--fx-font-size) * 0.9)';
const FINGER = 'max(var(--fx-row-h), 2.75rem)';

const SHIMMER_CSS = [
  `.axf-polish-loading { display: contents; }`,
  // without the script: wait the delay, then fade in; the script runs it by time (data-axf-polish-loading)
  `.axf-polish-loading:not([data-axf-polish-loading]) > .axf-polish-shape { animation: axf-look-fade var(--fx-motion-short) var(--fx-ease) var(--fx-skeleton-delay) both; }`,
  `.axf-polish-loading[data-axf-polish-loading='wait'] > .axf-polish-shape { visibility: hidden; }`,
  `.axf-polish-loading[data-axf-polish-loading='shimmer'] > .axf-polish-shape, .axf-polish-loading[data-axf-polish-loading='long'] > .axf-polish-shape { animation: axf-look-fade var(--fx-motion-short) var(--fx-ease) both; }`,
  `.axf-polish-shape { position: relative; box-sizing: border-box; min-width: 0; overflow: hidden; }`,
  `.axf-polish-bone { position: relative; display: block; background: var(--fx-skeleton-bg); border-radius: var(--fx-skeleton-radius); }`,
  // one sweep per shape (not per bone): a long list keeps its frame rate
  `${SWEEP} { content: ''; position: absolute; inset: 0; pointer-events: none; background: linear-gradient(var(--fx-skeleton-angle), transparent, var(--fx-skeleton-shine-color), transparent); opacity: min(1, var(--fx-skeleton-amount)); transform: translateX(-100%); animation: ${SHIMMER_KEYFRAMES} var(--fx-skeleton-motion) var(--fx-ease) infinite; }`,
  `.axf-polish-loading[data-axf-polish-loading='wait'] > .axf-polish-shape::after { animation: none; }`,
  `${STILL('.axf-polish-shape::after')}, ${STILL('.axf-polish-picture__shimmer::after')} { animation: none; opacity: 0; }`,
  `${STILL('.axf-polish-loading > .axf-polish-shape')} { animation: none; }`,
  STILL_MEDIA(`${SWEEP} { animation: none; opacity: 0; } .axf-polish-loading > .axf-polish-shape { animation: none; }`),
].join('\n');

const ROW_CSS = [
  // a row always has its height, so one off screen is neither laid out inside, painted nor swept
  `.axf-polish-shape--row { content-visibility: auto; display: flex; align-items: center; gap: var(--fx-dens-gap-md); height: var(--fx-row-h); padding-inline: var(--fx-dens-gap-md); }`,
  `.axf-polish-shape--row > .axf-polish-bone--dot { flex: none; width: calc(var(--fx-row-h) * 0.6); height: calc(var(--fx-row-h) * 0.6); border-radius: 50%; }`,
  `.axf-polish-shape--row > .axf-polish-bone--line { flex: 1 1 auto; max-width: 60%; height: ${line}; }`,
  `.axf-polish-shape--row > .axf-polish-bone--short { flex: 0 1 auto; width: 18%; height: ${line}; margin-inline-start: auto; }`,
].join('\n');

const CARD_CSS = [
  `.axf-polish-shape--card { display: flex; flex-direction: column; gap: var(--fx-dens-gap-sm); padding: var(--fx-card-pad); overflow: hidden; border-radius: var(--fx-radius-md); background: var(--fx-depth-card-bg); box-shadow: var(--fx-depth-card-edge), var(--fx-depth-card-shadow); }`,
  `.axf-polish-shape--card > .axf-polish-bone--picture { flex: 1 1 auto; min-height: 0; aspect-ratio: 16 / 9; }`,
  `.axf-polish-shape--card > .axf-polish-bone--title { flex: none; width: 70%; height: calc(var(--fx-font-size) * 1.1); }`,
  `.axf-polish-shape--card > .axf-polish-bone--line { flex: none; width: 45%; height: ${line}; }`,
].join('\n');

const PICTURE_CSS = `.axf-polish-shape--picture { width: 100%; aspect-ratio: 1; }`;

const PAGE_CSS = [
  `.axf-polish-shape--page { display: flex; flex-direction: column; gap: var(--fx-dens-gap-md); height: 100%; padding: var(--fx-dens-gap-xl); }`,
  `.axf-polish-shape--page > .axf-polish-bone--heading { flex: none; width: 40%; height: calc(var(--fx-font-size) * 1.8); margin-block-end: var(--fx-dens-gap-sm); }`,
  `.axf-polish-shape--page > .axf-polish-bone--line { flex: none; width: 85%; height: ${line}; }`,
  `.axf-polish-shape--page > .axf-polish-bone--short { flex: none; width: 55%; height: ${line}; }`,
  `.axf-polish-shape--page > .axf-polish-bone--block { flex: 1 1 auto; min-height: calc(var(--fx-row-h) * 4); margin-block-start: var(--fx-dens-gap-md); }`,
].join('\n');

const SHARPEN_CSS = [
  `.axf-polish-picture { position: relative; display: block; overflow: hidden; background: var(--fx-skeleton-bg); border-radius: var(--fx-skeleton-radius); }`,
  `.axf-polish-picture__shimmer { overflow: hidden; }`,
  `.axf-polish-picture > img, .axf-polish-picture > .axf-polish-picture__shimmer { position: absolute; inset: 0; width: 100%; height: 100%; display: block; object-fit: cover; border-radius: inherit; }`,
  // the small copy is blurred and a little larger, so its soft edge stays inside the frame
  `.axf-polish-picture__thumb { filter: blur(var(--fx-skeleton-blur)); transform: scale(1.06); }`,
  `.axf-polish-picture__shimmer { animation: axf-look-fade var(--fx-motion-short) var(--fx-ease) var(--fx-skeleton-delay) both; }`,
  `.axf-polish-picture__full { opacity: 0; filter: blur(var(--fx-skeleton-blur)); transition: opacity var(--fx-motion-long) var(--fx-ease), filter var(--fx-motion-long) var(--fx-ease); }`,
  `.axf-polish-picture[data-axf-polish-picture='sharp'] > .axf-polish-picture__full { opacity: 1; filter: none; }`,
  `.axf-polish-picture[data-axf-polish-picture='sharp'] > .axf-polish-picture__thumb, .axf-polish-picture[data-axf-polish-picture='sharp'] > .axf-polish-picture__shimmer { visibility: hidden; transition: visibility 0s var(--fx-ease) var(--fx-motion-long); }`,
  `.axf-polish-picture[data-axf-polish-instant] > * { transition: none; }`,
  `.axf-polish-picture[data-axf-polish-picture='failed'] > .axf-polish-picture__full { visibility: hidden; }`,
  `.axf-polish-picture[data-axf-polish-picture='failed'] > .axf-polish-picture__shimmer::after { animation: none; opacity: 0; }`,
  // motion off: no blur to sharpen, a short fade
  `${STILL('.axf-polish-picture__full')} { filter: none; transition: opacity var(--fx-motion-short) var(--fx-ease); }`,
  `${STILL('.axf-polish-picture__shimmer')} { animation: none; }`,
  STILL_MEDIA(`.axf-polish-picture__full { filter: none; transition: opacity var(--fx-motion-short) var(--fx-ease); } .axf-polish-picture__shimmer { animation: none; }`),
].join('\n');

const LONG_CSS = [
  `.axf-polish-doing { position: absolute; inset: 0; z-index: 1; display: flex; align-items: center; justify-content: center; padding-inline: var(--fx-dens-gap-md); overflow: hidden; color: var(--fx-muted); font-size: var(--fx-type-root-sm); white-space: nowrap; text-overflow: ellipsis; animation: axf-look-fade var(--fx-motion-medium) var(--fx-ease) both; }`,
  `.axf-polish-shape--row > .axf-polish-doing { justify-content: flex-start; padding-inline-start: calc(var(--fx-row-h) * 0.6 + var(--fx-dens-gap-md) * 2); background: linear-gradient(to right, transparent, var(--fx-surface) 20%); }`,
  `${STILL('.axf-polish-doing')} { animation: none; }`,
].join('\n');

const message_css = (kind: 'empty' | 'error', token: string) => [
  `.axf-polish-${kind} { box-sizing: border-box; display: grid; justify-items: center; align-content: center; gap: var(--fx-dens-gap-md); min-height: 100%; padding: var(--fx-dens-gap-2xl) var(--fx-dens-gap-xl); text-align: center; border-radius: var(--fx-radius-lg); background: radial-gradient(ellipse at 50% 0%, ${mixOf(token, 'tint')}, transparent 70%); grid-column: 1 / -1; }`,
  `.axf-polish-${kind}__icon { display: grid; place-items: center; width: calc(var(--fx-row-h) * 1.6); height: calc(var(--fx-row-h) * 1.6); border-radius: 50%; color: var(--fx-${token}); background: ${mixOf(token, 'tint')}; box-shadow: 0 0 0 var(--fx-dens-gap-sm) ${mixOf(token, 'hover')}; }`,
  `.axf-polish-${kind}__title { margin: 0; color: var(--fx-text); font-size: var(--fx-type-root-md); font-weight: var(--fx-type-weights-strong); }`,
  `.axf-polish-${kind}__text { margin: 0; max-width: calc(var(--fx-space) * 60); color: var(--fx-muted); font-size: var(--fx-type-root-sm); line-height: var(--fx-type-line-normal); }`,
  `.axf-polish-${kind} > .fx-btn { margin-block-start: var(--fx-dens-gap-xs); }`,
  // a finger needs 44 px whatever the skin's scale: the framework's own floor (framework/ui/axf.css, the pages and panes)
  `@media (pointer: coarse) { .axf-polish-${kind} > .fx-btn { min-height: ${FINGER}; min-width: ${FINGER}; } }`,
].join('\n');

const SHAPE_TOKENS = ['--fx-skeleton-bg', '--fx-skeleton-radius', '--fx-row-h', '--fx-font-size'] as const;

export const LOADING_PIECE_DEFS: readonly PolishPiece[] = Object.freeze([
  {
    name: 'loading.shimmer', label: 'While something loads, its place shows a soft shimmer, only when it takes longer than a blink',
    tokens: ['--fx-skeleton-bg', '--fx-skeleton-shine-color', '--fx-skeleton-radius', '--fx-skeleton-motion', '--fx-skeleton-angle', '--fx-skeleton-delay', '--fx-skeleton-amount', '--fx-motion-short', '--fx-ease'],
    keyframes: [SHIMMER_KEYFRAMES, 'axf-look-fade'], css: SHIMMER_CSS, shimmer, loadingSlot, loadInto, loadingPhase,
  },
  { name: 'loading.row', label: 'A list row loading: a spot and two lines, as tall as the row', tokens: [...SHAPE_TOKENS, '--fx-dens-gap-md'], css: ROW_CSS, shape: 'row' },
  { name: 'loading.card', label: 'A card loading: its picture, title and a line, in the card\'s own cell', tokens: [...SHAPE_TOKENS, '--fx-card-pad', '--fx-radius-md', '--fx-depth-card-bg', '--fx-depth-card-edge', '--fx-depth-card-shadow', '--fx-dens-gap-sm'], css: CARD_CSS, shape: 'card' },
  { name: 'loading.picture', label: 'A picture loading, at the picture\'s own ratio', tokens: ['--fx-skeleton-bg', '--fx-skeleton-radius'], css: PICTURE_CSS, shape: 'picture' },
  { name: 'loading.page', label: 'A page loading: a heading, lines of text and a block', tokens: [...SHAPE_TOKENS, '--fx-dens-gap-md', '--fx-dens-gap-xl'], css: PAGE_CSS, shape: 'page' },
  { name: 'loading.picture-sharpen', label: 'A picture sharpens in from a small blurred copy', tokens: ['--fx-skeleton-blur', '--fx-skeleton-bg', '--fx-skeleton-radius', '--fx-skeleton-delay', '--fx-motion-long', '--fx-motion-short', '--fx-ease'], keyframes: ['axf-look-fade'], css: SHARPEN_CSS, picture },
  { name: 'loading.long-wait', label: 'A long wait says what it is doing', tokens: ['--fx-muted', '--fx-type-root-sm', '--fx-motion-medium', '--fx-surface'], keyframes: ['axf-look-fade'], css: LONG_CSS, longMs: LOADING_LONG_MS },
  { name: 'loading.empty', label: 'An empty list says what goes there and has a button to add it', tokens: ['--fx-accent', '--fx-opacity-tint', '--fx-opacity-hover', '--fx-text', '--fx-muted'], css: message_css('empty', 'accent'), emptyState },
  { name: 'loading.error', label: 'An error says what happened and has Try again', tokens: ['--fx-danger', '--fx-opacity-tint', '--fx-opacity-hover', '--fx-text', '--fx-muted'], css: message_css('error', 'danger'), errorState, retryLabel: TRY_AGAIN },
]);

for (const p of LOADING_PIECE_DEFS) registerPiece(p);
