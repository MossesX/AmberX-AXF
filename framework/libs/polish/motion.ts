/**
 * lib-polish: the motions (build p-61bbc6a4, Brett, Dec 31 2026: "Why did they look so bland ... Everything looks
 * very bland."). Every move the shared drawing code makes is a named piece here, registered in the library
 * (`registerPiece`), on the tokens of the one contract (tokens.ts) and the keyframes of the one set (index.ts).
 * Loading this file registers them all; nothing else has to be called.
 *
 *   import { growFrom, shrinkTo, listIn, installPress } from '<framework>/libs/polish/motion';
 *
 * THE PIECES. Each is a function that takes the element (and what it needs) and returns a `Move`:
 * `{ piece, mode: 'full' | 'fade' | 'none', ms, running, finished: Promise<void>, finish() }`. `getPiece(name).run`
 * is the same function. A rectangle is `{ x, y, width, height }` in viewport pixels, or an element (its
 * `getBoundingClientRect()` is read).
 *
 * | Piece                | Call                                              | What it does |
 * | ---                  | ---                                               | --- |
 * | `motion.grow-from`   | `growFrom(el, from, { key? })`                    | A window, a dialog or a photo grows and fades in from a rectangle: what was tapped, its place in a grid, its dock icon. Call it once the element is laid out where it ends up. |
 * | `motion.shrink-to`   | `shrinkTo(el, to, { key?, then? })`               | The way back: it shrinks into the rectangle and fades out. Remove or hide it in `then` (or after `finished`). |
 * | `motion.slide-to`    | `slideTo(el, target, { key?, then? })`            | Minimize: it slides to the target (the dock) and fades out. Coming back is `growFrom(el, dockRect)`. |
 * | `motion.stretch`     | `stretch(el, change)` or `stretch(el, rectBefore)` | Full screen and back: `change()` puts the element in its new place at once, and it stretches there smoothly from where it was. |
 * | `motion.unfold`      | `unfold(menu, button, { key? })`                  | A menu or a drop-down unfolds from the side its button is on. |
 * | `motion.fold`        | `fold(menu, button, { key?, then? })`             | And folds back to it. |
 * | `motion.collapse`    | `collapse(box, { open, apply, inner?, follow? })` | A collapsible section opens or closes to its real height. `box` is the part that gets taller and shorter, `inner` its content (its first child unless given), `apply()` makes the real change (shows or hides it), `follow` what sits under it and rides along (the box's next siblings unless given). The height is changed once, by `apply`; only scale and place are animated. |
 * | `motion.page-slide`  | `pageSlide(page, { dir, key?, host? })`           | A tab or a page slides in the way he went: `dir` 'forward' (from the end side), 'back', 'up' or 'down'. The same page shown again in the same host does not slide again. |
 * | `motion.list-in`     | `listIn(rows, { scope?, keyOf? })`                | A list comes in one row after another, quick, only the first screenful; rows under the fold just appear. Each row once. |
 * | `motion.row-add`     | `rowIn(row, { key? })`, or through `listChange`   | A row that is added pops in. |
 * | `motion.row-move`    | `glide(rows, change)`, or through `listChange`    | Rows that moved glide to their new place. |
 * | `motion.row-remove`  | `rowOut(row, { key?, then? })`, or `listChange`   | A row that is removed fades out. |
 * |                      | `listChange(rows, change, { removing?, keyOf? })` | All three at once: `rows()` gives the rows now, `change()` changes the list, `removing` are the rows it takes out. Rows made again by the change are matched by `keyOf(row)`. |
 * | `motion.press`       | `installPress(root?, { selector? })`, `press(el)` | Buttons, icons, tiles and switches press in under the finger and spring back. `installPress` listens once for the whole page and presses whatever matches (`.axf-polish-press` or `[data-fx-polish-press]` unless a selector is given); `press(el)` is one press for a key or a word said. |
 * | `motion.tick`        | `tick(el, value, { key? })`                       | A number that changed ticks: up from below, down from above. The first value seen and the same value again do nothing. |
 * | `motion.pulse`       | `pulse(el, value, { key? })`                      | A status badge that changed pulses once. The first value seen and the same value again do nothing. |
 * | `motion.progress`    | `progress(fill, fraction)`                        | Progress moves smoothly: the fill (class `axf-polish-progress`, as wide as its track) is scaled to the fraction. |
 * | `motion.done`        | `done(el)`                                        | Done: a stamp, in and a little past, then settled. |
 * | `motion.failed`      | `failed(el)`                                      | Failed: a quick shake from side to side. |
 * | `motion.waiting`     | `waiting(el, on?)`                                | Waiting: a short dip that repeats with a rest between (class `axf-polish-waiting`; `waiting(el, false)` stops it). |
 * |                      | `status(el, state, { key? })`                     | Done, failed and waiting by one call: `state` is 'done', 'failed', 'waiting' or null. It moves only when the state changed, never on the first sight. |
 *
 * `key`: a name for the thing (`'window:settings'`, `'builds/row:42'`) when its element is made again on every
 * update; without one the element itself is what is remembered.
 *
 * THE RULES. They are kept inside the runner every piece goes through, so nobody who uses a piece can break them
 * (the plan: "Motion never makes him wait: a tap works right away and cuts a move short, nothing runs longer than
 * about a third of a second, and a live update never replays an entrance or closes what is open. Only what the
 * graphics chip can do cheaply is moved (place, size by scale, see-through), so it stays smooth on his phone; when
 * frames drop it does less by itself."):
 *
 *   - Never blocks input. A move never takes the pointer away, never stops an event and nothing waits for it. A tap
 *     or a key on the thing, or a new move on it, ends the running one at once in its final state.
 *   - Never longer than POLISH_MAX_MS (about a third of a second), a stagger's wait included, whatever a skin or an
 *     app sets: `capMs`.
 *   - An entrance runs once per thing (`growFrom`, `unfold`, `pageSlide`, `listIn`, `rowIn`): what has entered is
 *     remembered by its element or its `key`, so a live update that draws it again never replays it. Its way out
 *     (`shrinkTo`, `slideTo`, `fold`, `rowOut`) or `forget(el or key)` lets it enter again.
 *   - Only `transform` (place, size by scale) and `opacity` are animated; anything else is refused (`cheapOnly`).
 *     An element's own transform is kept under the move.
 *   - The frame watcher (`frameWatcher`): while moves run it counts slow frames; when frames drop it steps down by
 *     itself (1 shorter, 2 fewer staggered rows, 3 plain fades) and steps back up when they are smooth again. It
 *     watches only while something moves, so a page at rest pays nothing.
 *   - Motion off (`setPolish({ motion: false })`, or the app turned the piece or the group off in its manifest):
 *     every piece ends in its final state at once (`mode: 'none'`), and still does what it was asked (`change`,
 *     `apply`, `then`).
 *   - Less motion (the system's setting, watched live; or `data-fx-motion="reduced"` on the root): every move
 *     becomes a short fade (`mode: 'fade'`) without him doing anything.
 *   - The calm-to-loud level and the app manifest's up or down scale how far and how much through the amount
 *     (`--fx-motion-amount` and the piece's own turn); the times and the spring are the skin's tokens as they are.
 *     A thing that grows from a rectangle starts that much of the way from it (at the middle and louder, all the way).
 *
 * Keyframes: the fixed moves are in the library's one set (`axf-polish-*`, added with `registerKeyframes`; the short
 * fade is the set's own `axf-look-fade`), and the runner plays the set's steps. Moves between measured rectangles
 * have no fixed steps; they are worked out from the rectangles.
 *
 * Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import { polishCss as tokenCss } from '../../core/engines/polish.mjs';
import {
  POLISH_APP_VARS, POLISH_ATTRS, POLISH_LEVEL_VAR, POLISH_MAX_MS, POLISH_PERSON_VARS, POLISH_TURNS, POLISH_TURN_ATTRS,
  getPolish, keyframes, polishToken, registerKeyframes, registerPiece,
} from './index';

/* ================================================================== what a move touches */

export interface Rect { x: number; y: number; width: number; height: number }
/** One step of a move: where in it (0 … 1) and the only two things a move may change. */
export type MotionStep = { offset?: number; transform?: string; opacity?: number | string };
/** What the browser hands back for a running animation (a test's stand-in has the same). */
export interface MotionAnim { cancel(): void; onfinish: ((...args: never[]) => unknown) | null }
export type MotionTiming = { duration: number; delay: number; easing: string; fill: 'both'; direction: 'normal' | 'reverse' };
/** The smallest part of an element the motions touch (a page's element is one; so is a test's stand-in). */
export interface MotionEl {
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
  animate?(steps: MotionStep[], timing: MotionTiming): MotionAnim;
  addEventListener(type: string, fn: (e: unknown) => void, o?: { capture?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, fn: (e: unknown) => void, o?: { capture?: boolean }): void;
  closest?(selector: string): unknown;
  firstElementChild?: unknown;
  nextElementSibling?: unknown;
  parentNode?: unknown;
  classList?: { add(name: string): void; remove(name: string): void };
  style?: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown; getPropertyValue?(name: string): string };
}
export type RectLike = Rect | MotionEl;

export type MoveMode = 'full' | 'fade' | 'none';
export interface Move {
  /** the piece's name */
  piece: string;
  /** full = the move; fade = a short fade (less motion, or frames dropped badly); none = it ended at once */
  mode: MoveMode;
  /** how long it runs, never over POLISH_MAX_MS */
  ms: number;
  readonly running: boolean;
  /** settles when the move is over, however it ended */
  finished: Promise<void>;
  /** end it now, in its final state */
  finish(): void;
}

/** Where the motions read the page from. A test (or a port with no page) puts its own in with `setMotionEnv`. */
export interface MotionEnv {
  /** an element's computed style */
  computed(el: MotionEl): { getPropertyValue(name: string): string } | null;
  /** the system's "less motion" question, watched live */
  reducedQuery(): { matches: boolean } | null;
  /** an attribute of the document's root */
  rootAttr(name: string): string | null;
  /** the next frame */
  raf(fn: (t: number) => void): void;
  viewportHeight(): number;
  /** the event being handled right now, if any */
  currentEvent(): unknown;
}

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const G = globalThis as any;
const browserEnv: MotionEnv = {
  computed: (el) => (typeof G.getComputedStyle === 'function' ? G.getComputedStyle(el) : null),
  reducedQuery: () => (typeof G.matchMedia === 'function' ? G.matchMedia('(prefers-reduced-motion: reduce)') : null),
  rootAttr: (name) => G.document?.documentElement?.getAttribute?.(name) ?? null,
  raf: (fn) => { if (typeof G.requestAnimationFrame === 'function') G.requestAnimationFrame(fn); else fn(0); },
  viewportHeight: () => (typeof G.innerHeight === 'number' && G.innerHeight > 0 ? G.innerHeight : Infinity),
  currentEvent: () => G.event,
};
let env: MotionEnv = browserEnv;
let reducedList: ReturnType<MotionEnv['reducedQuery']> | undefined;

/** Put another page in (a test's stand-in). Returns what puts the browser's back. */
export function setMotionEnv(over: Partial<MotionEnv>): () => void {
  const was = env;
  env = { ...env, ...over };
  reducedList = undefined;
  return () => { env = was; reducedList = undefined; };
}

/** Whether moves are short fades now: the system asks for less motion (watched live), or the look says so. */
export function lessMotion(): boolean {
  if (reducedList === undefined) reducedList = env.reducedQuery(); // asked for once; what it says is read live, at every move
  return !!reducedList?.matches || env.rootAttr('data-fx-motion') === 'reduced';
}

/* ================================================================== the frame watcher */

/** What the watcher does at each step down. */
export const FRAME_STEPS = Object.freeze(['full', 'shorter', 'fewer staggered rows', 'plain fades'] as const);
/** A frame later than this is a dropped one (a frame and a half at 60 a second). */
export const SLOW_FRAME_MS = 25;
const SHORTER = 0.6;
const BAD_SHARE = 0.3;
const GOOD_SHARE = 0.1;
const GOOD_RUNS = 3;
const MIN_FRAMES = 3;

export interface FrameWatcher {
  /** 0 full · 1 shorter · 2 fewer staggered rows · 3 plain fades */
  readonly step: number;
  /** a frame came, this long after the last one */
  frame(deltaMs: number): void;
  /** the moves that were running are over: judge the frames they had */
  judge(): void;
  begin(): void;
  end(): void;
  reset(): void;
}

/**
 * Counts the frames the moves get. A run of moves with many slow frames steps down one (shorter, then fewer
 * staggered rows, then plain fades); three smooth runs in a row step back up one. Too few frames to tell (a move cut
 * short) changes nothing.
 */
export function createFrameWatcher(raf: (fn: (t: number) => void) => void = (fn) => env.raf(fn)): FrameWatcher {
  let step = 0;
  let frames = 0;
  let slow = 0;
  let good = 0;
  let active = 0;
  let ticking = false;
  let last: number | null = null;
  let since: number | null = null;
  const tick = (t: number) => {
    since ??= t;
    // no move outlasts the cap: one that never said it was over does not keep the watcher asking for frames
    if (active > 0 && t - since > POLISH_MAX_MS * 3) { active = 0; w.judge(); }
    if (active <= 0) { ticking = false; last = null; return; }
    if (last !== null) w.frame(t - last);
    last = t;
    raf(tick);
  };
  const w: FrameWatcher = {
    get step() { return step; },
    frame(deltaMs) { if (deltaMs > 0) { frames += 1; if (deltaMs > SLOW_FRAME_MS) slow += 1; } },
    judge() {
      if (frames >= MIN_FRAMES) {
        const share = slow / frames;
        if (share >= BAD_SHARE) { step = Math.min(FRAME_STEPS.length - 1, step + 1); good = 0; }
        else if (share > GOOD_SHARE) good = 0;
        else if (++good >= GOOD_RUNS) { step = Math.max(0, step - 1); good = 0; }
      }
      frames = 0;
      slow = 0;
    },
    begin() { active += 1; since = null; if (!ticking) { ticking = true; last = null; raf(tick); } },
    end() { active = Math.max(0, active - 1); if (active === 0) w.judge(); },
    reset() { step = 0; frames = 0; slow = 0; good = 0; active = 0; },
  };
  return w;
}
/** The one watcher every move reports to. */
export const frameWatcher: FrameWatcher = createFrameWatcher();

/* ================================================================== the tokens, the cap, the amount */

/** The hard cap: no move is longer than about a third of a second, whatever a skin or an app sets. */
export const capMs = (ms: number): number => (Number.isFinite(ms) ? Math.min(POLISH_MAX_MS, Math.max(0, ms)) : 0);
/** The amount never multiplies a move past this (a loud skin, a loud person and an app's "up" together). */
export const AMOUNT_MAX = 2;
/** The most rows of a list that come in one after another; the rest of the first screenful come with the last. */
export const STAGGER_ROWS = 12;
/** The most things that ride along with one change (rows gliding, what follows a collapsible). */
export const RIDE_MAX = 48;

type Len = 'short' | 'medium' | 'long';
const TIME: Record<Len, string> = { short: '--fx-motion-short', medium: '--fx-motion-medium', long: '--fx-motion-long' };
const round = (n: number, by = 1000) => Math.round(n * by) / by;
const middleOf = (id: string): string => { const t = polishToken(id); return t ? tokenCss(t, t.middle.dark) : ''; };

function readMs(raw: string): number {
  const m = /^\s*(-?[\d.]+)\s*(ms|s)\s*$/.exec(raw);
  return m ? Number(m[1]) * (m[2] === 's' ? 1000 : 1) : NaN;
}
function tokenMs(el: MotionEl, id: string): number {
  const own = readMs(env.computed(el)?.getPropertyValue(id) ?? '');
  return capMs(Number.isFinite(own) ? own : readMs(middleOf(id)));
}
function springOf(el: MotionEl): string {
  const own = (env.computed(el)?.getPropertyValue('--fx-motion-spring') ?? '').trim();
  return /^cubic-bezier\([^()]+\)$/.test(own) ? own : middleOf('--fx-motion-spring');
}

/**
 * How much of a piece shows on this element, as one number: the skin's loudness, the app's turn of the group and of
 * the piece, and the person's level; 0 where motion is switched off or the app turned the piece off.
 */
export function motionAmount(el: MotionEl, piece: string): number {
  if (!getPolish().motion || env.rootAttr(POLISH_ATTRS.motion) === 'off') return 0;
  const style = env.computed(el);
  const n = (id: string) => { const x = parseFloat(style?.getPropertyValue(id) ?? ''); return Number.isFinite(x) ? x : 1; };
  let a = n(POLISH_LEVEL_VAR) * n(POLISH_APP_VARS.motion) * n(POLISH_PERSON_VARS.level) * n(POLISH_PERSON_VARS.motion);
  for (const how of ['off', 'down', 'up'] as const) {
    if (el.closest?.(`[${POLISH_TURN_ATTRS[how]}~='${piece}']`)) { a *= POLISH_TURNS[how]; break; }
  }
  return a > 0 ? Math.min(AMOUNT_MAX, round(a)) : 0;
}

interface Plan { mode: MoveMode; ms: number; a: number; easing: string }
const NONE: Plan = Object.freeze({ mode: 'none', ms: 0, a: 0, easing: 'linear' });

/** What a piece does on this element right now: the whole move, a short fade or nothing, and for how long. */
function plan(el: MotionEl, piece: string, len: Len, most = POLISH_MAX_MS): Plan {
  const a = motionAmount(el, piece);
  if (a <= 0) return NONE;
  const fade = lessMotion() || frameWatcher.step >= 3;
  let ms = tokenMs(el, TIME[fade ? 'short' : len]);
  if (frameWatcher.step >= 1) ms *= SHORTER;
  ms = Math.round(Math.min(capMs(ms), most));
  if (ms <= 0) return NONE;
  return { mode: fade ? 'fade' : 'full', ms, a, easing: fade ? 'linear' : springOf(el) };
}

/* ================================================================== the keyframes: the library's one set */

const A = 'var(--fx-motion-amount)';
const far = (k = 1) => `calc(var(--fx-motion-travel) * ${A}${k === 1 ? '' : ` * ${k}`})`;
const smaller = (token = '--fx-motion-scale') => `scale(calc(1 - var(${token}) * ${A}))`;
const bigger = `scale(calc(1 + var(--fx-motion-scale) * ${A}))`;

/** The fixed moves, added to the library's one keyframe set. The runner plays these steps. */
export const MOTION_KEYFRAMES: Readonly<Record<string, string>> = Object.freeze({
  'axf-polish-from-below': `@keyframes axf-polish-from-below{from{opacity:0;transform:translateY(${far()}) ${smaller()}}}`,
  'axf-polish-from-above': `@keyframes axf-polish-from-above{from{opacity:0;transform:translateY(${far(-1)}) ${smaller()}}}`,
  'axf-polish-from-start': `@keyframes axf-polish-from-start{from{opacity:0;transform:translateX(${far(-1)}) ${smaller()}}}`,
  'axf-polish-from-end': `@keyframes axf-polish-from-end{from{opacity:0;transform:translateX(${far()}) ${smaller()}}}`,
  'axf-polish-pop': `@keyframes axf-polish-pop{from{opacity:0;transform:${smaller()}}}`,
  'axf-polish-press': `@keyframes axf-polish-press{to{transform:${smaller('--fx-motion-press')}}}`,
  'axf-polish-pulse': `@keyframes axf-polish-pulse{40%{transform:${bigger}}}`,
  'axf-polish-done': `@keyframes axf-polish-done{0%{transform:${smaller('--fx-motion-press')}}55%{transform:${bigger}}}`,
  'axf-polish-failed': `@keyframes axf-polish-failed{20%{transform:translateX(${far(-0.5)})}40%{transform:translateX(${far(0.5)})}60%{transform:translateX(${far(-0.25)})}80%{transform:translateX(${far(0.25)})}}`,
  'axf-polish-waiting': '@keyframes axf-polish-waiting{0%,30%,100%{opacity:1}15%{opacity:var(--fx-opacity-muted)}}',
});
registerKeyframes(MOTION_KEYFRAMES);
/** The short fade every move becomes under less motion: the set's own. */
const FADE = 'axf-look-fade';

const CHEAP = new Set(['offset', 'transform', 'opacity']);
/** Refuse a step that changes anything but place, size by scale (`transform`) and see-through (`opacity`). */
export function cheapOnly(steps: readonly MotionStep[]): void {
  for (const s of steps) for (const k of Object.keys(s)) if (!CHEAP.has(k)) throw new Error(`polish: a move changes only transform and opacity, not "${k}"`);
}

const parsed = new Map<string, MotionStep[]>();
/** The steps of keyframes of the set, as the runner plays them. */
function setSteps(name: string): MotionStep[] {
  let steps = parsed.get(name);
  if (!steps) {
    const text = keyframes([name]);
    if (!text) throw new Error(`polish: keyframes "${name}" are not in the set`);
    steps = [];
    const body = text.slice(text.indexOf('{') + 1, text.lastIndexOf('}'));
    for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const step: Record<string, string> = {};
      for (const d of m[2]!.split(';')) { const i = d.indexOf(':'); if (i > 0) step[d.slice(0, i).trim()] = d.slice(i + 1).trim(); }
      for (const at of m[1]!.split(',')) {
        const w = at.trim();
        steps.push({ ...step, offset: w === 'from' ? 0 : w === 'to' ? 1 : parseFloat(w) / 100 });
      }
    }
    steps.sort((x, y) => x.offset! - y.offset!);
    cheapOnly(steps);
    parsed.set(name, steps);
  }
  return steps;
}
/** Keyframes of the set for one element: the amount written in, its own transform kept under, both ends there. */
function fixedSteps(name: string, a: number, base: string): MotionStep[] {
  const rest = base || 'none';
  const steps = setSteps(name).map((s) => (s.transform === undefined ? { ...s } : { ...s, transform: under(base, s.transform.split(A).join(String(a))) }));
  if (steps.some((s) => s.transform !== undefined)) {
    if (steps[0]!.offset !== 0) steps.unshift({ offset: 0, transform: rest });
    else if (steps[0]!.transform === undefined) steps[0]!.transform = rest;
    const end = steps[steps.length - 1]!;
    if (end.offset !== 1) steps.push({ offset: 1, transform: rest });
    else if (end.transform === undefined) end.transform = rest;
  }
  return steps;
}
const fadeSteps = (): MotionStep[] => setSteps(FADE).map((s) => ({ ...s }));

/* ================================================================== rectangles */

const isEl = (x: unknown): x is MotionEl => typeof (x as MotionEl)?.getBoundingClientRect === 'function';
/** The rectangle of an element on the screen, or the rectangle itself. */
export function rectOf(x: RectLike): Rect {
  if (!isEl(x)) return { x: Number(x.x) || 0, y: Number(x.y) || 0, width: Number(x.width) || 0, height: Number(x.height) || 0 };
  const r = x.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}
const px = (n: number) => `${round(n, 100)}px`; // theme-ok: a measured distance between two rectangles, never a size of the look
const midX = (r: Rect) => r.x + r.width / 2;
const midY = (r: Rect) => r.y + r.height / 2;
const ratio = (from: number, to: number, k: number) => (to > 0 ? round(1 + (from / to - 1) * k) : 1);
/** The transform that draws a thing laid out at `to` as if it were `k` of the way to `from` (1 = on it). */
const shift = (from: Rect, to: Rect, k = 1) => `translate(${px((midX(from) - midX(to)) * k)}, ${px((midY(from) - midY(to)) * k)}) scale(${ratio(from.width, to.width, k)}, ${ratio(from.height, to.height, k)})`;
/** An element's own transform, kept under every move on it. */
function baseOf(el: MotionEl): string {
  const t = (env.computed(el)?.getPropertyValue('transform') ?? '').trim();
  return t && t !== 'none' ? t : '';
}
const under = (base: string, t: string) => (base ? `${base} ${t}` : t);
const onScreen = (r: Rect) => r.y < env.viewportHeight() && r.y + r.height > 0;

/* ================================================================== the runner: every rule is kept here */

interface Part { el: MotionEl; steps: MotionStep[]; delay?: number; easing?: string; reverse?: boolean }
interface RunO {
  /** runs when the move is over (cut short or not), before the element is let go */
  onEnd?: () => void;
  /** a way out: keep the last step on for one more frame, so what removes the element does so before it shows again */
  hold?: boolean;
  /** stay on the last step until another move or `finish()` (a press held down) */
  stay?: boolean;
  /** a tap on the thing does not end it (a press: the tap is what started it) */
  uncut?: boolean;
}

const running = new WeakMap<object, Move>();
const CUT = Object.freeze({ capture: true, passive: true });
const overAlready = Promise.resolve();

/** A move that is over before it began (motion off, nothing to do, entered already). */
const ended = (piece: string, mode: MoveMode = 'none'): Move => ({ piece, mode, ms: 0, running: false, finished: overAlready, finish() { /* over */ } });

/** End whatever is moving on this element now, in its final state. */
export function settle(el: MotionEl): void { running.get(el)?.finish(); }

function animate(el: MotionEl, steps: MotionStep[], timing: MotionTiming): MotionAnim | null {
  if (typeof el.animate !== 'function') return null;
  try { return el.animate(steps, timing); } catch { /* a spring the browser does not take: the same move, plain */ }
  try { return el.animate(steps, { ...timing, easing: 'linear' }); } catch { return null; }
}

/**
 * Run a move. The one way anything here moves, so the rules hold for every piece: whatever was moving on these
 * elements ends first; only transform and opacity; the time and each wait capped; a tap or a key on the thing ends
 * it; nothing is taken from the pointer and nothing waits; the frames are watched while it runs.
 */
function run(piece: string, p: Plan, parts: Part[], o: RunO = {}): Move {
  for (const part of parts) settle(part.el);
  const ms = Math.round(capMs(p.ms));
  if (p.mode === 'none' || ms <= 0 || !parts.length) { o.onEnd?.(); return ended(piece); }
  const anims: MotionAnim[] = [];
  for (const part of parts) {
    cheapOnly(part.steps);
    const delay = Math.max(0, Math.min(part.delay ?? 0, POLISH_MAX_MS - ms));
    const anim = animate(part.el, part.steps, { duration: ms, delay, easing: part.easing ?? 'linear', fill: 'both', direction: part.reverse ? 'reverse' : 'normal' });
    if (anim) anims.push(anim);
  }
  if (!anims.length) { o.onEnd?.(); return ended(piece); }

  const bornIn = env.currentEvent();
  let over = false;
  let left = anims.length;
  let resolve!: () => void;
  const finished = new Promise<void>((r) => { resolve = r; });
  const cut = (e: unknown) => { if (e !== bornIn) move.finish(); }; // the tap that started it is not a tap on it
  const move: Move = {
    piece, mode: p.mode, ms, finished,
    get running() { return !over; },
    finish() {
      if (over) return;
      over = true;
      for (const part of parts) {
        if (running.get(part.el) === move) running.delete(part.el);
        if (!o.uncut) { part.el.removeEventListener('pointerdown', cut, CUT); part.el.removeEventListener('keydown', cut, CUT); }
      }
      if (!o.stay) frameWatcher.end();
      const letGo = () => { for (const anim of anims) { try { anim.cancel(); } catch { /* gone with its element */ } } };
      try { o.onEnd?.(); } finally {
        if (o.hold) env.raf(letGo); else letGo();
        resolve();
      }
    },
  };
  for (const part of parts) {
    running.set(part.el, move);
    if (!o.uncut) { part.el.addEventListener('pointerdown', cut, CUT); part.el.addEventListener('keydown', cut, CUT); }
  }
  if (!o.stay) {
    frameWatcher.begin();
    for (const anim of anims) anim.onfinish = () => { if (--left <= 0) move.finish(); };
  }
  return move;
}

/** Several moves as one. */
function together(piece: string, moves: Move[]): Move {
  const live = moves.filter((m) => m.running);
  if (!live.length) return ended(piece, moves[0]?.mode ?? 'none');
  return {
    piece, mode: live[0]!.mode, ms: Math.max(...live.map((m) => m.ms)),
    get running() { return live.some((m) => m.running); },
    finished: Promise.all(live.map((m) => m.finished)).then(() => undefined),
    finish() { for (const m of live) m.finish(); },
  };
}

/* ================================================================== what has entered, what was last seen */

const KEEP = 4000;
function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > KEEP) map.delete(map.keys().next().value as string);
}
const enteredEls = new WeakSet<object>();
const enteredKeys = new Map<string, true>();

/** Whether this thing (its element, or its `key`) has entered already. */
export const hasEntered = (what: MotionEl | string): boolean => (typeof what === 'string' ? enteredKeys.has(what) : enteredEls.has(what));
/** Let a thing enter again (its way out does this by itself). */
export function forget(what: MotionEl | string | undefined): void {
  if (typeof what === 'string') enteredKeys.delete(what); else if (what) enteredEls.delete(what);
}
/** True the first time a thing enters, false ever after: how a live update never replays an entrance. */
function firstTime(el: MotionEl, key?: string): boolean {
  const had = key !== undefined ? enteredKeys.has(key) : enteredEls.has(el);
  if (key !== undefined) keep(enteredKeys, key, true);
  enteredEls.add(el);
  return !had;
}

const NEVER = Symbol('never seen');
const lastEls = new WeakMap<object, unknown>();
const lastKeys = new Map<string, unknown>();
/** Remember a value for a thing; returns the one before, or NEVER the first time. */
function remember(el: object, key: string | undefined, value: unknown): unknown {
  const was = key !== undefined ? (lastKeys.has(key) ? lastKeys.get(key) : NEVER) : (lastEls.has(el) ? lastEls.get(el) : NEVER);
  if (key !== undefined) keep(lastKeys, key, value); else lastEls.set(el, value);
  return was;
}

/** Forget everything remembered and put the watcher back to full (a test's; a page that starts over). */
export function resetMotion(): void {
  enteredKeys.clear();
  lastKeys.clear();
  frameWatcher.reset();
}

/* ================================================================== windows, dialogs, a photo out of its grid */

export interface EnterO { /** a name for the thing, when its element is made again on every update */ key?: string }
export interface ExitO extends EnterO { /** runs when it is gone: remove or hide the element here */ then?: () => void }

/**
 * Grow and fade in from a rectangle: a window or a dialog from what was tapped, a photo out of its place in a grid.
 * Call it when the element is laid out where it ends up. Once per thing: drawn again by a live update, it stays put.
 */
export function growFrom(el: MotionEl, from: RectLike, o: EnterO = {}): Move {
  const piece = 'motion.grow-from';
  settle(el);
  if (!firstTime(el, o.key)) return ended(piece);
  const p = plan(el, piece, 'long');
  if (p.mode === 'none') return ended(piece);
  if (p.mode === 'fade') return run(piece, p, [{ el, steps: fadeSteps() }]);
  const base = baseOf(el);
  const steps = [{ offset: 0, opacity: 0, transform: under(base, shift(rectOf(from), rectOf(el), Math.min(1, p.a))) }, { offset: 1, transform: base || 'none' }];
  return run(piece, p, [{ el, steps, easing: p.easing }]);
}

function leave(piece: string, el: MotionEl, o: ExitO, len: Len, stepsOf: (p: Plan, base: string) => { steps: MotionStep[]; reverse?: boolean }): Move {
  settle(el);
  forget(el);
  forget(o.key);
  const p = plan(el, piece, len);
  if (p.mode === 'none') { o.then?.(); return ended(piece); }
  const part = p.mode === 'fade' ? { steps: fadeSteps(), reverse: true } : { ...stepsOf(p, baseOf(el)), easing: p.easing };
  return run(piece, p, [{ el, ...part }], { onEnd: o.then, hold: !o.then });
}

/** The way back: shrink into the rectangle and fade out. The element is still there after; `then` removes or hides it. */
export function shrinkTo(el: MotionEl, to: RectLike, o: ExitO = {}): Move {
  return leave('motion.shrink-to', el, o, 'medium', (p, base) => ({
    steps: [{ offset: 0, transform: base || 'none' }, { offset: 1, opacity: 0, transform: under(base, shift(rectOf(to), rectOf(el), Math.min(1, p.a))) }],
  }));
}

/** Minimize: slide to the target (the dock) and fade out, a little smaller. `then` hides the element. */
export function slideTo(el: MotionEl, target: RectLike, o: ExitO = {}): Move {
  return leave('motion.slide-to', el, o, 'long', (p, base) => {
    const to = rectOf(target);
    const now = rectOf(el);
    const k = Math.min(1, p.a);
    const there = `translate(${px((midX(to) - midX(now)) * k)}, ${px((midY(to) - midY(now)) * k)}) ${smaller().split(A).join(String(p.a))}`;
    return { steps: [{ offset: 0, transform: base || 'none' }, { offset: 1, opacity: 0, transform: under(base, there) }] };
  });
}

/**
 * Stretch between two rectangles: full screen and back. `change()` puts the element in its new place at once (one
 * change of layout), and it stretches there from where it was. Or give the rectangle it had before, when the change
 * is made already.
 */
export function stretch(el: MotionEl, change: RectLike | (() => void)): Move {
  const piece = 'motion.stretch';
  settle(el);
  let before: Rect;
  if (typeof change === 'function') { before = rectOf(el); change(); } else before = rectOf(change);
  const p = plan(el, piece, 'long');
  if (p.mode === 'none') return ended(piece);
  if (p.mode === 'fade') return run(piece, p, [{ el, steps: fadeSteps() }]);
  const after = rectOf(el);
  if (before.x === after.x && before.y === after.y && before.width === after.width && before.height === after.height) return ended(piece);
  const base = baseOf(el);
  return run(piece, p, [{ el, steps: [{ offset: 0, transform: under(base, shift(before, after)) }, { offset: 1, transform: base || 'none' }], easing: p.easing }]);
}

/* ================================================================== menus, drop-downs, collapsible sections */

/** The keyframes a thing comes in with, by the side its button is on. */
function sideOf(thing: Rect, button: Rect): string {
  const dx = midX(thing) - midX(button);
  const dy = midY(thing) - midY(button);
  if (Math.abs(dy) >= Math.abs(dx)) return dy >= 0 ? 'axf-polish-from-above' : 'axf-polish-from-below';
  return dx >= 0 ? 'axf-polish-from-start' : 'axf-polish-from-end';
}

/** A menu or a drop-down unfolds from its button. Once per thing, until it folds. */
export function unfold(el: MotionEl, button: RectLike, o: EnterO = {}): Move {
  const piece = 'motion.unfold';
  settle(el);
  if (!firstTime(el, o.key)) return ended(piece);
  const p = plan(el, piece, 'medium');
  if (p.mode === 'none') return ended(piece);
  if (p.mode === 'fade') return run(piece, p, [{ el, steps: fadeSteps() }]);
  return run(piece, p, [{ el, steps: fixedSteps(sideOf(rectOf(el), rectOf(button)), p.a, baseOf(el)), easing: p.easing }]);
}

/** And folds back to it. `then` removes or hides the menu. */
export function fold(el: MotionEl, button: RectLike, o: ExitO = {}): Move {
  return leave('motion.fold', el, o, 'short', (p, base) => ({ steps: fixedSteps(sideOf(rectOf(el), rectOf(button)), p.a, base), reverse: true }));
}

const SAMPLES = 10;
const FLOOR = 0.02;
const easeOut = (t: number) => 1 - (1 - t) ** 3;

export interface CollapseO {
  /** true = it is opening, false = closing */
  open: boolean;
  /** makes the real change: shows or hides the content, so the box has its real height after (open) or is shut (close) */
  apply: () => void;
  /** the content inside the box (its first child unless given) */
  inner?: MotionEl | null;
  /** what sits under the box and rides along (its next siblings unless given) */
  follow?: readonly MotionEl[];
  /** how tall the box is when shut (nothing unless given) */
  closedHeight?: number;
}

/**
 * A collapsible section opens and closes to its real height. The height changes once (`apply`), never frame by
 * frame: the box is scaled from the top, its content is scaled back so it is not squashed, and what sits under it
 * rides along, all with transforms. Opening: `apply` runs first, and the box grows to the height it really has.
 * Closing: the box shrinks, then `apply` runs.
 */
export function collapse(box: MotionEl, o: CollapseO): Move {
  const piece = 'motion.collapse';
  const inner = o.inner !== undefined ? o.inner : (isEl(box.firstElementChild) ? box.firstElementChild : null);
  settle(box);
  if (inner) settle(inner);
  const p = plan(box, piece, 'medium');
  if (p.mode === 'none') { o.apply(); return ended(piece); }
  if (p.mode === 'fade') {
    if (o.open) { o.apply(); return run(piece, p, [{ el: inner ?? box, steps: fadeSteps() }]); }
    return run(piece, p, [{ el: inner ?? box, steps: fadeSteps(), reverse: true }], { onEnd: o.apply });
  }
  const follow: MotionEl[] = [];
  if (o.follow) follow.push(...o.follow.slice(0, RIDE_MAX));
  else for (let n = box.nextElementSibling; isEl(n) && follow.length < RIDE_MAX; n = n.nextElementSibling) follow.push(n);
  const riders = follow.filter((el) => onScreen(rectOf(el)));

  let shut = Math.max(0, o.closedHeight ?? 0);
  if (o.open) { shut = rectOf(box).height; o.apply(); }
  const at = rectOf(box);
  const full = at.height;
  if (!(full > 0) || Math.abs(full - shut) < 1) { if (!o.open) o.apply(); return ended(piece); }
  const content = inner ? rectOf(inner) : null;
  const mid = content ? content.y - at.y + content.height / 2 : 0;
  const boxBase = baseOf(box);
  const innerBase = inner ? baseOf(inner) : '';
  const boxSteps: MotionStep[] = [];
  const innerSteps: MotionStep[] = [];
  const rideSteps: MotionStep[] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const t = i / SAMPLES;
    const e = easeOut(t);
    const s = Math.max(FLOOR, o.open ? shut / full + (1 - shut / full) * e : 1 - (1 - shut / full) * e);
    boxSteps.push({ offset: t, transform: under(boxBase, `translateY(${px(-(1 - s) * full / 2)}) scaleY(${round(s)})`) });
    innerSteps.push({ offset: t, transform: under(innerBase, `translateY(${px((1 - s) * mid / s)}) scaleY(${round(1 / s)})`) });
    rideSteps.push({ offset: t, transform: `translateY(${px((s - 1) * full)})` });
  }
  if (o.open) innerSteps[0]!.opacity = 0; else innerSteps[SAMPLES]!.opacity = 0;
  // the box cuts off what is outside it while it moves (set once, not a frame-by-frame change)
  const clipWas = inner ? box.style?.getPropertyValue?.('overflow') ?? '' : null;
  if (inner) box.style?.setProperty('overflow', 'clip');
  const parts: Part[] = [{ el: box, steps: boxSteps }];
  if (inner) parts.push({ el: inner, steps: innerSteps });
  for (const el of riders) parts.push({ el, steps: rideSteps.map((s) => ({ ...s, transform: under(baseOf(el), s.transform!) })) });
  return run(piece, p, parts, {
    onEnd: () => {
      if (inner) { if (clipWas) box.style?.setProperty('overflow', clipWas); else box.style?.removeProperty('overflow'); }
      if (!o.open) o.apply();
    },
  });
}

/* ================================================================== tabs and pages */

export type PageDir = 'forward' | 'back' | 'up' | 'down';
const PAGE_FROM: Record<PageDir, string> = { forward: 'axf-polish-from-end', back: 'axf-polish-from-start', down: 'axf-polish-from-below', up: 'axf-polish-from-above' };
const shownIn = new WeakMap<object, unknown>();

export interface PageO extends EnterO {
  /** the way he went: forward (the next tab, a page deeper), back, up or down */
  dir?: PageDir;
  /** what holds the pages (the page's parent unless given): the same page shown in it again does not slide again */
  host?: object;
}

/** A tab or a page slides in the way he went. Shown again by a live update, it stays put. */
export function pageSlide(el: MotionEl, o: PageO = {}): Move {
  const piece = 'motion.page-slide';
  settle(el);
  const host = o.host ?? (el.parentNode && typeof el.parentNode === 'object' ? el.parentNode : el);
  const page = o.key ?? el;
  if (shownIn.get(host) === page) return ended(piece);
  shownIn.set(host, page);
  const p = plan(el, piece, 'medium');
  if (p.mode === 'none') return ended(piece);
  if (p.mode === 'fade') return run(piece, p, [{ el, steps: fadeSteps() }]);
  return run(piece, p, [{ el, steps: fixedSteps(PAGE_FROM[o.dir ?? 'forward'] ?? PAGE_FROM.forward, p.a, baseOf(el)), easing: p.easing }]);
}

/* ================================================================== lists */

export interface ListO {
  /** a name for the list, put before each row's key */
  scope?: string;
  /** a row's own name, when rows are made again on every update */
  keyOf?: (row: MotionEl, index: number) => string | undefined;
}
const rowKey = (o: ListO, row: MotionEl, i: number): string | undefined => { const k = o.keyOf?.(row, i); return k === undefined ? undefined : `${o.scope ?? 'list'}/${k}`; };

/**
 * A list comes in one row after another, quick, and only the first screenful: rows under the fold just appear (and
 * count as entered, so scrolling to them or a live update never moves them). Each row once.
 */
export function listIn(rows: readonly MotionEl[], o: ListO = {}): Move {
  const piece = 'motion.list-in';
  const fresh: MotionEl[] = [];
  rows.forEach((row, i) => { if (firstTime(row, rowKey(o, row, i))) fresh.push(row); });
  if (!fresh.length) return ended(piece);
  const p = plan(fresh[0]!, piece, 'short');
  if (p.mode === 'none') return ended(piece);
  const gap = p.mode === 'fade' ? 0 : tokenMs(fresh[0]!, '--fx-motion-stagger');
  const most = frameWatcher.step >= 2 ? Math.ceil(STAGGER_ROWS / 2) : STAGGER_ROWS;
  const parts: Part[] = [];
  for (const row of fresh) {
    const r = rectOf(row);
    if (parts.length >= RIDE_MAX || r.y >= env.viewportHeight()) break; // the first screenful is over: the rest just appear
    if (!onScreen(r)) continue;
    const steps = p.mode === 'fade' ? fadeSteps() : fixedSteps('axf-polish-from-below', p.a, baseOf(row));
    parts.push({ el: row, steps, easing: p.easing, delay: Math.min(parts.length, most - 1) * gap });
  }
  return run(piece, p, parts);
}

/** A row that is added pops in, once. */
export function rowIn(row: MotionEl, o: EnterO = {}): Move {
  const piece = 'motion.row-add';
  settle(row);
  if (!firstTime(row, o.key)) return ended(piece);
  const p = plan(row, piece, 'short');
  if (p.mode === 'none') return ended(piece);
  return run(piece, p, [{ el: row, steps: p.mode === 'fade' ? fadeSteps() : fixedSteps('axf-polish-pop', p.a, baseOf(row)), easing: p.easing }]);
}

/** A row that is removed fades out, a little smaller. `then` takes it out. */
export function rowOut(row: MotionEl, o: ExitO = {}): Move {
  return leave('motion.row-remove', row, o, 'short', (p, base) => ({ steps: fixedSteps('axf-polish-pop', p.a, base), reverse: true }));
}

export interface ListChangeO {
  /** the rows the change takes out: they fade first, then the change is made */
  removing?: readonly MotionEl[];
  /** a row's own name, when the change makes the rows again; without it a row is its element */
  keyOf?: (row: MotionEl) => string | undefined;
}

/**
 * A list changes: rows that are added pop in, rows that moved glide to their new place, rows that are removed fade
 * out first. `rows()` gives the rows as they are now (it is asked before and after), `change()` changes the list.
 * With nothing to remove the change is made at once; with `removing` it is made when they have faded, or at once on
 * a tap. The whole of it stays inside the cap. Only rows on the screen move.
 */
export function listChange(rows: () => readonly MotionEl[], change: () => void, o: ListChangeO = {}): Move {
  const nameOf = (row: MotionEl): unknown => o.keyOf?.(row) ?? row;
  const before = new Map<unknown, Rect>();
  for (const row of rows()) {
    settle(row);
    const r = rectOf(row);
    if (r.y >= env.viewportHeight() || before.size >= RIDE_MAX) break;
    if (onScreen(r)) before.set(nameOf(row), r);
  }
  const going = (o.removing ?? []).filter((row) => before.has(nameOf(row)));
  const half = going.length ? POLISH_MAX_MS / 2 : POLISH_MAX_MS;

  const after = (): Move => {
    change();
    const moved: Part[] = [];
    const added: Part[] = [];
    let mp: Plan | null = null;
    let ap: Plan | null = null;
    for (const row of rows()) {
      const r = rectOf(row);
      if (r.y >= env.viewportHeight() || moved.length + added.length >= RIDE_MAX) break;
      const was = before.get(nameOf(row));
      if (was) {
        firstTime(row, undefined);
        const dx = was.x - r.x;
        const dy = was.y - r.y;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        mp ??= plan(row, 'motion.row-move', 'medium', half);
        if (mp.mode === 'fade') moved.push({ el: row, steps: fadeSteps() });
        else if (mp.mode === 'full') { const base = baseOf(row); moved.push({ el: row, steps: [{ offset: 0, transform: under(base, `translate(${px(dx)}, ${px(dy)})`) }, { offset: 1, transform: base || 'none' }], easing: mp.easing }); }
      } else if (firstTime(row, undefined) && onScreen(r)) {
        ap ??= plan(row, 'motion.row-add', 'short', half);
        if (ap.mode !== 'none') added.push({ el: row, steps: ap.mode === 'fade' ? fadeSteps() : fixedSteps('axf-polish-pop', ap.a, baseOf(row)), easing: ap.easing });
      }
    }
    return together('motion.row-move', [mp && moved.length ? run('motion.row-move', mp, moved) : ended('motion.row-move'), ap && added.length ? run('motion.row-add', ap, added) : ended('motion.row-add')]);
  };

  const gp = going.length ? plan(going[0]!, 'motion.row-remove', 'short', half) : NONE;
  if (gp.mode === 'none') return after();
  let second: Move | null = null;
  for (const row of going) forget(row);
  const first = run('motion.row-remove', gp, going.map((row) => ({ el: row, steps: gp.mode === 'fade' ? fadeSteps() : fixedSteps('axf-polish-pop', gp.a, baseOf(row)), easing: gp.easing, reverse: true })), { onEnd: () => { second = after(); } });
  return {
    piece: 'motion.row-remove', mode: first.mode, ms: first.ms,
    get running() { return first.running || !!second?.running; },
    finished: first.finished.then(() => second?.finished),
    finish() { first.finish(); second?.finish(); },
  };
}

/** Rows that moved glide to their new place: `change()` moves them, and each glides from where it was. */
export const glide = (rows: readonly MotionEl[], change: () => void): Move => listChange(() => rows, change);

/* ================================================================== buttons, icons, tiles, switches */

/** What `installPress` presses unless a selector is given. */
export const PRESS_SELECTOR = '.axf-polish-press, [data-fx-polish-press]';

function pressed(el: MotionEl, held: boolean): Move {
  const piece = 'motion.press';
  const p = plan(el, piece, 'short');
  if (p.mode !== 'full') { settle(el); return ended(piece); } // less motion: a press does not fade the button away
  const steps = fixedSteps('axf-polish-press', p.a, baseOf(el));
  if (held) return run(piece, { ...p, ms: Math.max(1, Math.round(p.ms / 2)) }, [{ el, steps }], { stay: true, uncut: true });
  return run(piece, p, [{ el, steps, easing: p.easing, reverse: true }], { uncut: true });
}

/** One press and spring back, for a key or a word said (a finger's press is `installPress`). */
export const press = (el: MotionEl): Move => pressed(el, false);

export interface PressRoot {
  addEventListener(type: string, fn: (e: unknown) => void, o?: { capture?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, fn: (e: unknown) => void, o?: { capture?: boolean }): void;
}

/**
 * Buttons, icons, tiles and switches press in under the finger and spring back. One set of listeners for the whole
 * page (on `root`, the document unless given): whatever matches the selector presses in on pointer down and springs
 * back on release; Enter and Space press once. The listeners only watch: the tap goes on to the button as ever.
 * Returns what takes the listeners off again.
 */
export function installPress(root: PressRoot | null = G.document ?? null, o: { selector?: string } = {}): () => void {
  if (!root) return () => { /* no page */ };
  const selector = o.selector ?? PRESS_SELECTOR;
  let down: MotionEl | null = null;
  const hit = (e: unknown): MotionEl | null => {
    const t = (e as { target?: MotionEl })?.target;
    const el = typeof t?.closest === 'function' ? t.closest(selector) : null;
    return isEl(el) ? el : null;
  };
  const onDown = (e: unknown) => { const el = hit(e); if (down && down !== el) settle(down); down = el; if (el) pressed(el, true); };
  const onUp = () => { if (down) { const el = down; down = null; pressed(el, false); } };
  const onKey = (e: unknown) => { const k = (e as { key?: string; repeat?: boolean }); if ((k.key === 'Enter' || k.key === ' ') && !k.repeat) { const el = hit(e); if (el) pressed(el, false); } };
  const on: Array<[string, (e: unknown) => void]> = [['pointerdown', onDown], ['pointerup', onUp], ['pointercancel', onUp], ['keydown', onKey]];
  for (const [type, fn] of on) root.addEventListener(type, fn, CUT);
  return () => { for (const [type, fn] of on) root.removeEventListener(type, fn, CUT); };
}

/* ================================================================== a number, a badge, progress */

function once(piece: string, el: MotionEl, name: string, len: Len, plain = false): Move {
  const p = plan(el, piece, len);
  if (p.mode === 'none') { settle(el); return ended(piece); }
  return run(piece, p, [{ el, steps: p.mode === 'fade' ? fadeSteps() : fixedSteps(name, p.a, baseOf(el)), easing: plain ? 'linear' : p.easing }]);
}

/** A number that changed ticks: up from below, down from above. The first value seen and the same again do nothing. */
export function tick(el: MotionEl, value: unknown, o: EnterO = {}): Move {
  const was = remember(el, o.key, value);
  if (was === NEVER || was === value) return ended('motion.tick');
  const down = typeof value === 'number' && typeof was === 'number' && value < was;
  return once('motion.tick', el, down ? 'axf-polish-from-above' : 'axf-polish-from-below', 'short');
}

/** A status badge that changed pulses once. The first value seen and the same again do nothing. */
export function pulse(el: MotionEl, value: unknown, o: EnterO = {}): Move {
  const was = remember(el, o.key, value);
  if (was === NEVER || was === value) return ended('motion.pulse');
  return once('motion.pulse', el, 'axf-polish-pulse', 'short');
}

/** The classes of the two pieces a stylesheet runs by itself. */
export const MOTION_CLASSES = Object.freeze({ progress: 'axf-polish-progress', waiting: 'axf-polish-waiting' });

/**
 * Progress moves smoothly. The fill (class `axf-polish-progress`, laid out as wide as its track) is scaled to the
 * fraction, 0 … 1, and slides there from where it was: a transform, never a width.
 */
export function progress(fill: MotionEl, fraction: number): number {
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  fill.classList?.add(MOTION_CLASSES.progress);
  fill.style?.setProperty('transform', `scaleX(${round(f)})`);
  return f;
}

/* ================================================================== done, failed, waiting */

/** Done: a stamp, in and a little past, then settled. */
export const done = (el: MotionEl): Move => once('motion.done', el, 'axf-polish-done', 'medium');
/** Failed: a quick shake from side to side. */
export const failed = (el: MotionEl): Move => once('motion.failed', el, 'axf-polish-failed', 'long', true);
/** Waiting: a short dip that repeats with a rest between, until `waiting(el, false)`. The stylesheet runs it. */
export function waiting(el: MotionEl, on = true): void {
  if (on) el.classList?.add(MOTION_CLASSES.waiting); else el.classList?.remove(MOTION_CLASSES.waiting);
}

export type StatusState = 'done' | 'failed' | 'waiting' | null;
/**
 * Done, failed and waiting by one call, each with its own move, so he can tell without reading. It moves only when
 * the state changed (a build that finishes while he looks); the first sight of a thing and a live update that draws
 * the same state again do not.
 */
export function status(el: MotionEl, state: StatusState, o: EnterO = {}): Move {
  const was = remember(el, o.key, state);
  waiting(el, state === 'waiting');
  if (was === NEVER || was === state) return ended(state ? `motion.${state}` : 'motion.done');
  return state === 'done' ? done(el) : state === 'failed' ? failed(el) : ended(state ? 'motion.waiting' : 'motion.done');
}

/* ================================================================== the pieces, by name */

const CAP = `${POLISH_MAX_MS}ms`;
const still = (cls: string, piece: string, what: string) => `[${POLISH_ATTRS.motion}='off'] .${cls},[${POLISH_TURN_ATTRS.off}~='${piece}'] .${cls},[data-fx-motion='reduced'] .${cls}{${what}}\n@media (prefers-reduced-motion:reduce){.${cls}{${what}}}`;
const PROGRESS_CSS = `.${MOTION_CLASSES.progress}{transform-origin:left center;transition:transform min(var(--fx-motion-medium),${CAP}) linear}\n${still(MOTION_CLASSES.progress, 'motion.progress', 'transition:none')}`;
const WAITING_CSS = `.${MOTION_CLASSES.waiting}{animation:axf-polish-waiting calc(min(var(--fx-motion-long),${CAP}) * 4) linear infinite}\n${still(MOTION_CLASSES.waiting, 'motion.waiting', 'animation:none')}`;

const TIMES = TIME;
const SPRING = '--fx-motion-spring';
const AMOUNT = '--fx-motion-amount';
const TRAVEL = '--fx-motion-travel';
const SCALE = '--fx-motion-scale';
const SIDES = ['axf-polish-from-above', 'axf-polish-from-below', 'axf-polish-from-start', 'axf-polish-from-end'];

/** Every motion piece, in the plan's order. `run` is the function that plays it. */
export const MOTION_PIECES = Object.freeze([
  { name: 'motion.grow-from', label: 'A window, a dialog or a photo grows and fades in from what was tapped', tokens: [TIMES.long, SPRING, AMOUNT], keyframes: [FADE], run: growFrom },
  { name: 'motion.shrink-to', label: 'A window, a dialog or a photo shrinks back to where it came from', tokens: [TIMES.medium, SPRING, AMOUNT], keyframes: [FADE], run: shrinkTo },
  { name: 'motion.slide-to', label: 'A window slides to the dock when it is minimized', tokens: [TIMES.long, SPRING, SCALE, AMOUNT], keyframes: [FADE], run: slideTo },
  { name: 'motion.stretch', label: 'A window stretches smoothly to full screen and back', tokens: [TIMES.long, SPRING, AMOUNT], keyframes: [FADE], run: stretch },
  { name: 'motion.unfold', label: 'A menu or a drop-down unfolds from its button', tokens: [TIMES.medium, SPRING, TRAVEL, SCALE, AMOUNT], keyframes: [...SIDES, FADE], run: unfold },
  { name: 'motion.fold', label: 'A menu or a drop-down folds back to its button', tokens: [TIMES.short, SPRING, TRAVEL, SCALE, AMOUNT], keyframes: [...SIDES, FADE], run: fold },
  { name: 'motion.collapse', label: 'A collapsible section opens and closes smoothly to its real height', tokens: [TIMES.medium, AMOUNT], keyframes: [FADE], run: collapse },
  { name: 'motion.page-slide', label: 'A tab or a page slides in the way he went', tokens: [TIMES.medium, SPRING, TRAVEL, SCALE, AMOUNT], keyframes: [...SIDES, FADE], run: pageSlide },
  { name: 'motion.list-in', label: 'A list comes in one row after another, only the first screenful', tokens: [TIMES.short, '--fx-motion-stagger', SPRING, TRAVEL, SCALE, AMOUNT], keyframes: ['axf-polish-from-below', FADE], run: listIn },
  { name: 'motion.row-add', label: 'A row that is added pops in', tokens: [TIMES.short, SPRING, SCALE, AMOUNT], keyframes: ['axf-polish-pop', FADE], run: rowIn },
  { name: 'motion.row-move', label: 'A row that moved glides to its new place', tokens: [TIMES.medium, SPRING, AMOUNT], run: glide },
  { name: 'motion.row-remove', label: 'A row that is removed fades out', tokens: [TIMES.short, SPRING, SCALE, AMOUNT], keyframes: ['axf-polish-pop', FADE], run: rowOut },
  { name: 'motion.press', label: 'A button, an icon, a tile or a switch presses in and springs back', tokens: [TIMES.short, SPRING, '--fx-motion-press', AMOUNT], keyframes: ['axf-polish-press'], run: press, install: installPress },
  { name: 'motion.tick', label: 'A number that changed ticks', tokens: [TIMES.short, SPRING, TRAVEL, SCALE, AMOUNT], keyframes: ['axf-polish-from-above', 'axf-polish-from-below', FADE], run: tick },
  { name: 'motion.pulse', label: 'A status badge that changed pulses once', tokens: [TIMES.short, SPRING, SCALE, AMOUNT], keyframes: ['axf-polish-pulse', FADE], run: pulse },
  { name: 'motion.progress', label: 'Progress moves smoothly', tokens: [TIMES.medium], css: PROGRESS_CSS, run: progress },
  { name: 'motion.done', label: 'Done: a stamp, in and a little past', tokens: [TIMES.medium, SPRING, '--fx-motion-press', SCALE, AMOUNT], keyframes: ['axf-polish-done', FADE], run: done },
  { name: 'motion.failed', label: 'Failed: a quick shake from side to side', tokens: [TIMES.long, TRAVEL, AMOUNT], keyframes: ['axf-polish-failed', FADE], run: failed },
  { name: 'motion.waiting', label: 'Waiting: a short dip that repeats', tokens: [TIMES.long, '--fx-opacity-muted'], keyframes: ['axf-polish-waiting'], css: WAITING_CSS, run: waiting },
]);
export const MOTION_PIECE_NAMES: readonly string[] = Object.freeze(MOTION_PIECES.map((p) => p.name));

for (const piece of MOTION_PIECES) registerPiece(piece);
