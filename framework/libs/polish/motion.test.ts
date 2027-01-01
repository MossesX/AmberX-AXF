/**
 * lib-polish, the motions (motion.ts): the test.
 *
 *   npx -y tsx framework/libs/polish/motion.test.ts               # every case on a stand-in page; the real-browser walk too where Playwright is
 *   npx -y tsx framework/libs/polish/motion.test.ts --must-walk   # fail when the real-browser walk cannot run
 *
 * On a stand-in page (just what the motions touch: an element that can be animated, measured, listened on):
 *
 *   the pieces      every piece is registered by name, with what plays it; an app's manifest can turn each
 *   the cap         nothing runs longer than about a third of a second, a stagger's wait and a two-part change
 *                   included, when a token asks for longer
 *   a tap           cuts a move short, in its final state; so does a key, and a new move on the same thing; nothing
 *                   is taken from the pointer
 *   entrances       run once per thing: a second render does not replay one, by element and by key; its way out
 *                   lets it enter again
 *   cheap only      only transform and opacity are animated, in every piece and in the keyframes of the set
 *   the stagger     stops after the first screenful, on a phone and on a wide screen
 *   less motion     every move becomes a short fade, watched live
 *   motion off      every piece ends at once and still does what it was asked; an app's manifest can turn one off
 *   the watcher     steps down when frames drop (shorter, fewer staggered rows, plain fades) and recovers; it
 *                   watches only while something moves
 *   the level       calm to loud and the app's up or down scale how far through the amount
 *   every skin      every shipped skin, light and dark: each piece runs on its tokens and inside the cap
 *   at rest         nothing listens, nothing asks for frames: opening and scrolling pay nothing
 *
 * In a real browser (Playwright: AXF_PLAYWRIGHT names a playwright-core folder; AXF_ESBUILD an esbuild one): the
 * motions bundled as a page gets them, on every shipped skin's real look, light and dark, at a phone's size and a
 * wide one: each piece really animates only transform and opacity inside the cap with the look's tokens worked out,
 * a real tap cuts a move short and still presses the button, everything is let go when it is over, less motion
 * (the system's setting, switched live) turns moves into fades, motion off ends at once, and opening and scrolling
 * are not slower with the motions than without.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import {
  POLISH_MAX_MS, POLISH_VARS, appPolishProblems, getPiece, hasKeyframes, hasPiece, keyframes, pieceNames, polishCss, polishVars, setPolish,
} from './index';
import {
  AMOUNT_MAX, FRAME_STEPS, MOTION_CLASSES, MOTION_KEYFRAMES, MOTION_PIECES, MOTION_PIECE_NAMES, PRESS_SELECTOR, RIDE_MAX, SLOW_FRAME_MS, STAGGER_ROWS,
  capMs, cheapOnly, collapse, createFrameWatcher, done, failed, fold, forget, frameWatcher, glide, growFrom, hasEntered, installPress, lessMotion, listChange, listIn,
  motionAmount, pageSlide, press, progress, pulse, resetMotion, rowIn, rowOut, setMotionEnv, settle, shrinkTo, slideTo, status, stretch, tick, unfold, waiting,
  type MotionAnim, type MotionEl, type MotionStep, type MotionTiming, type Move, type Rect,
} from './motion';
import { shellLook, type LookAssets } from '../../core/amberx-look';

/* ------------------------------------------------------------------ a stand-in page (just what the motions touch) */

type Fn = (e: unknown) => void;
class Anim implements MotionAnim {
  cancelled = false;
  onfinish: ((...args: never[]) => unknown) | null = null;
  constructor(public el: El, public steps: MotionStep[], public timing: MotionTiming) {}
  cancel() { this.cancelled = true; }
  /** the browser says it ran to its end */
  end() { this.onfinish?.(); }
}
const ALL: Anim[] = [];
class El implements MotionEl {
  rect: Rect = { x: 0, y: 0, width: 200, height: 40 };
  vars: Record<string, string> = {};
  attrs: Record<string, string> = {};
  css: Record<string, string> = {};
  classes = new Set<string>();
  parentNode: El | null = null;
  kids: El[] = [];
  anims: Anim[] = [];
  heard = new Map<string, Set<Fn>>();
  constructor(rect: Partial<Rect> = {}, parent: El | null = null) { Object.assign(this.rect, rect); if (parent) parent.add(this); }
  add(kid: El) { kid.parentNode = this; this.kids.push(kid); return kid; }
  get firstElementChild(): El | null { return this.kids[0] ?? null; }
  get nextElementSibling(): El | null { const s = this.parentNode?.kids ?? []; return s[s.indexOf(this) + 1] ?? null; }
  getBoundingClientRect() { return { left: this.rect.x, top: this.rect.y, width: this.rect.width, height: this.rect.height }; }
  animate(steps: MotionStep[], timing: MotionTiming) { const a = new Anim(this, steps, timing); this.anims.push(a); ALL.push(a); return a; }
  addEventListener(type: string, fn: Fn) { (this.heard.get(type) ?? this.heard.set(type, new Set()).get(type)!).add(fn); }
  removeEventListener(type: string, fn: Fn) { this.heard.get(type)?.delete(fn); }
  listeners() { return [...this.heard.values()].reduce((n, s) => n + s.size, 0); }
  fire(type: string, e: Record<string, unknown> = {}) { const ev = { type, target: this, ...e }; for (const fn of [...(this.heard.get(type) ?? [])]) fn(ev); return ev; }
  matches(sel: string): boolean {
    return sel.split(',').map((s) => s.trim()).some((s) => {
      const has = /^\[([a-z-]+)~='([^']+)'\]$/.exec(s);
      if (has) return (this.attrs[has[1]!] ?? '').split(' ').includes(has[2]!);
      const attr = /^\[([a-z-]+)\]$/.exec(s);
      if (attr) return attr[1]! in this.attrs;
      return s.startsWith('.') && this.classes.has(s.slice(1));
    });
  }
  closest(sel: string): El | null { for (let n: El | null = this; n; n = n.parentNode) if (n.matches(sel)) return n; return null; }
  classList = { add: (n: string) => { this.classes.add(n); }, remove: (n: string) => { this.classes.delete(n); } };
  style = {
    setProperty: (n: string, v: string) => { this.css[n] = v; },
    removeProperty: (n: string) => { delete this.css[n]; },
    getPropertyValue: (n: string) => this.css[n] ?? '',
  };
  /** what is running on it now */
  live() { return this.anims.filter((a) => !a.cancelled); }
}

/** Checked by the compiler only, never called: a page's real elements fit every piece as they are. */
export function realElementsFit(el: HTMLElement, button: HTMLButtonElement, doc: Document): void {
  growFrom(el, button); growFrom(el, button.getBoundingClientRect(), { key: 'k' }); shrinkTo(el, button, { then: () => el.remove() }); slideTo(el, button); stretch(el, () => el.classList.add('x'));
  unfold(el, button); fold(el, button); collapse(el, { open: true, apply: () => { el.hidden = false; } }); pageSlide(el, { dir: 'back' });
  listIn([el], { keyOf: (r) => (r as HTMLElement).id }); listChange(() => [el], () => {}, { removing: [button] }); glide([el], () => {}); rowIn(el); rowOut(el);
  installPress(doc); installPress(el, { selector: '.fx-btn' }); press(button); tick(el, 3); pulse(el, 'x'); progress(el, 0.5); done(el); failed(el); waiting(el); status(el, 'done');
}

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const url = await import('node:' + 'url');
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const proc = (globalThis as any).process;
const argv: string[] = proc.argv.slice(2);
const here = path.dirname(url.fileURLToPath(import.meta.url));
const fw = path.join(here, '..', '..');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

let failed_ = 0;
let passed = 0;
function check(what: string, ok: boolean, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed_ += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${Array.isArray(detail) ? detail.join('\n     ') : typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}
const throws = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); } };

/* ---- the page the stand-in elements live on */
const page = {
  vars: { ...polishVars(null, 'dark') } as Record<string, string>,
  rootAttrs: {} as Record<string, string>,
  reduced: { matches: false },
  frames: [] as Array<(t: number) => void>,
  height: 800,
  event: undefined as unknown,
};
const varOf = (el: El, name: string): string => { for (let n: El | null = el; n; n = n.parentNode) if (name in n.vars) return n.vars[name]!; return page.vars[name] ?? ''; };
setMotionEnv({
  computed: (el) => ({ getPropertyValue: (name: string) => (name === 'transform' ? (el as El).css.transform ?? 'none' : varOf(el as El, name)) }),
  reducedQuery: () => page.reduced,
  rootAttr: (name) => page.rootAttrs[name] ?? null,
  raf: (fn) => { page.frames.push(fn); },
  viewportHeight: () => page.height,
  currentEvent: () => page.event,
});
/** Run the frames that were asked for, `ms` apart. */
let clock = 0;
const frame = (ms = 16) => { clock += ms; const due = page.frames.splice(0); for (const fn of due) fn(clock); };
const fresh = () => {
  endAll(); for (let i = 0; i < 50 && page.frames.length; i++) frame();
  ALL.length = 0; page.rootAttrs = {}; page.vars = { ...polishVars(null, 'dark') }; page.height = 800; page.reduced.matches = false; page.event = undefined;
  resetMotion(); setPolish({ level: 'middle', motion: true, glow: true, sounds: true }, null);
};
function endAll() { for (const a of [...ALL]) if (!a.cancelled) a.end(); }
const BUTTON: Rect = { x: 20, y: 700, width: 60, height: 40 };
const win = (r: Partial<Rect> = {}) => new El({ x: 100, y: 100, width: 600, height: 400, ...r });
const rowsOf = (n: number, h = 40, parent = new El({ height: n * h })) => Array.from({ length: n }, (_, i) => new El({ y: i * h, height: h, width: 300 }, parent));
const drawn = (el: El): string | undefined => el.css.transform;
const propsOf = (anims: Anim[]) => [...new Set(anims.flatMap((a) => a.steps.flatMap((s) => Object.keys(s))))].sort();

/** Every piece, played once on fresh things: what ran, and what each was asked to do besides. */
function playAll() {
  const did: string[] = [];
  const moves: Record<string, Move> = {};
  const w = win();
  moves['motion.grow-from'] = growFrom(w, BUTTON);
  moves['motion.shrink-to'] = shrinkTo(win(), BUTTON, { then: () => did.push('shrink-to then') });
  moves['motion.slide-to'] = slideTo(win(), BUTTON, { then: () => did.push('slide-to then') });
  const full = win();
  moves['motion.stretch'] = stretch(full, () => { did.push('stretch change'); full.rect = { x: 0, y: 0, width: 1200, height: 800 }; });
  moves['motion.unfold'] = unfold(new El({ x: 20, y: 500, width: 200, height: 200 }), BUTTON);
  moves['motion.fold'] = fold(new El({ x: 20, y: 500, width: 200, height: 200 }), BUTTON, { then: () => did.push('fold then') });
  const section = new El({ y: 100, height: 0 });
  const box = new El({ y: 140, height: 0 }, section);
  const inner = new El({ y: 140, height: 240 }, box);
  const under = new El({ y: 140, height: 40 }, section);
  moves['motion.collapse'] = collapse(box, { open: true, apply: () => { did.push('collapse apply'); box.rect.height = 240; under.rect.y = 380; } });
  moves['motion.page-slide'] = pageSlide(new El({}, new El()), { dir: 'forward' });
  moves['motion.list-in'] = listIn(rowsOf(6));
  moves['motion.row-add'] = rowIn(new El());
  const list = rowsOf(4);
  moves['motion.row-move'] = glide(list, () => { did.push('glide change'); list[0]!.rect.y = 120; list[3]!.rect.y = 0; });
  moves['motion.row-remove'] = rowOut(new El(), { then: () => did.push('row-remove then') });
  moves['motion.press'] = press(new El());
  const count = new El(); tick(count, 1);
  moves['motion.tick'] = tick(count, 2);
  const badge = new El(); pulse(badge, 'queued');
  moves['motion.pulse'] = pulse(badge, 'running');
  moves['motion.done'] = done(new El());
  moves['motion.failed'] = failed(new El());
  return { moves, did, parts: { w, inner, box, under } };
}
const MOVED = MOTION_PIECE_NAMES.filter((n) => n !== 'motion.progress' && n !== 'motion.waiting');
const ASKED = ['shrink-to then', 'slide-to then', 'stretch change', 'fold then', 'collapse apply', 'glide change', 'row-remove then'];

/* ================================================================== the pieces */

const EXPECTED = ['grow-from', 'shrink-to', 'slide-to', 'stretch', 'unfold', 'fold', 'collapse', 'page-slide', 'list-in', 'row-add', 'row-move', 'row-remove', 'press', 'tick', 'pulse', 'progress', 'done', 'failed', 'waiting'].map((n) => `motion.${n}`);
check('every piece is registered by name', same(MOTION_PIECE_NAMES, EXPECTED) && same(pieceNames('motion'), EXPECTED) && EXPECTED.every(hasPiece), pieceNames('motion'));
check('each says what it does in plain words and hands over what plays it', EXPECTED.every((n) => { const p = getPiece(n); return !!p && p.group === 'motion' && p.label.trim().length > 10 && typeof p.run === 'function'; }) && getPiece('motion.grow-from')!.run === growFrom && getPiece('motion.press')!.install === installPress);
check('an app\'s manifest can turn each of them, and nothing else', same(appPolishProblems(Object.fromEntries(EXPECTED.map((n) => [n, 'down']))), []) && appPolishProblems({ 'motion.wobble': 'up' }).length === 1);
check('their keyframes are in the library\'s one set, each once, and none is written a second time', Object.keys(MOTION_KEYFRAMES).every((n) => hasKeyframes(n) && keyframes([n]) === MOTION_KEYFRAMES[n]) && !/@keyframes\s+axf-(cu|look)-/.test(fs.readFileSync(path.join(here, 'motion.ts'), 'utf8')) && (polishCss().match(/@keyframes axf-polish-from-below\{/g) ?? []).length === 1);
check('the pieces read only tokens of the contract and of the look', MOTION_PIECES.every((p) => p.tokens.every((t) => POLISH_VARS.includes(t) || t === '--fx-opacity-muted')));
{
  fresh();
  const { moves } = playAll();
  check('every piece that moves really runs', MOVED.every((n) => moves[n]?.running && moves[n]!.mode === 'full' && moves[n]!.ms > 0), MOVED.filter((n) => !moves[n]?.running));
  endAll();
  check('and is over, and let go, when the browser says it ran to its end', MOVED.every((n) => !moves[n]!.running) && ALL.every((a) => a.cancelled || (frame(), a.cancelled)));
}

/* ================================================================== the cap */

check('the cap is about a third of a second, whatever is asked', capMs(900) === POLISH_MAX_MS && capMs(1e9) === POLISH_MAX_MS && capMs(120) === 120 && capMs(-5) === 0 && capMs(NaN) === 0 && POLISH_MAX_MS <= 340);
{
  fresh();
  Object.assign(page.vars, { '--fx-motion-short': '900ms', '--fx-motion-medium': '2s', '--fx-motion-long': '60000ms', '--fx-motion-stagger': '500ms' }); // theme-ok: a stand-in page's tokens, asking for too long
  const { moves } = playAll();
  const over = ALL.filter((a) => a.timing.duration + a.timing.delay > POLISH_MAX_MS);
  check('the cap holds when a token asks for longer: no piece runs over it', MOVED.every((n) => moves[n]!.ms <= POLISH_MAX_MS && moves[n]!.ms > 0) && over.length === 0 && ALL.length > 20, over.map((a) => `${a.timing.duration}+${a.timing.delay}`));
  const rows = rowsOf(30);
  ALL.length = 0;
  listIn(rows);
  check('a stagger\'s wait counts too: the last row is in before the cap', ALL.length > 0 && ALL.every((a) => a.timing.delay + a.timing.duration <= POLISH_MAX_MS));
  fresh();
  Object.assign(page.vars, { '--fx-motion-short': '320ms', '--fx-motion-medium': '320ms' }); // theme-ok: a stand-in page's tokens
  const list = rowsOf(5);
  ALL.length = 0;
  const m = listChange(() => list.filter((r) => r !== list[1] || !gone), () => { gone = true; list.slice(2).forEach((r) => { r.rect.y -= 40; }); }, { removing: [list[1]!] });
  var gone = false; // eslint-disable-line no-var
  const first = ALL.map((a) => a.timing.duration);
  endAll();
  const second = ALL.slice(first.length).map((a) => a.timing.duration);
  check('a change in two parts (rows fade out, the rest glide) stays inside the cap as a whole', first.length === 1 && second.length === 3 && Math.max(...first) + Math.max(...second) <= POLISH_MAX_MS && gone, { first, second });
  endAll(); void m;
}
{
  fresh();
  delete page.vars['--fx-motion-long']; delete page.vars['--fx-motion-spring'];
  const m = growFrom(win(), BUTTON);
  check('a page with no look gets the middle of the contract, never nothing and never more', m.ms === 300 && ALL[0]!.timing.easing.startsWith('cubic-bezier('));
  fresh();
  page.vars['--fx-motion-spring'] = 'steps(4, wobble)';
  check('a spring that is not one is the middle', (growFrom(win(), BUTTON), ALL[0]!.timing.easing) === polishVars(null)['--fx-motion-spring']);
}

/* ================================================================== a tap cuts a move short */

{
  fresh();
  const w = win();
  let resolved = false;
  const m = growFrom(w, BUTTON);
  void m.finished.then(() => { resolved = true; });
  check('while it moves, a tap and a key on the thing are listened for, and nothing else is touched', m.running && w.heard.get('pointerdown')?.size === 1 && w.heard.get('keydown')?.size === 1 && same(w.css, {}) && w.classes.size === 0);
  let prevented = false;
  const ev = w.fire('pointerdown', { preventDefault: () => { prevented = true; }, stopPropagation: () => { prevented = true; } });
  await Promise.resolve();
  check('a tap cuts the move short: it is over at once, in its final state, and the tap itself goes on untouched', !m.running && w.live().length === 0 && resolved && !prevented && ev.type === 'pointerdown');
  check('and nothing is left listening', w.listeners() === 0);
  forget(w);
  const again = growFrom(w, BUTTON);
  w.fire('keydown', { key: 'Escape' });
  check('a key cuts it short too', !again.running && w.live().length === 0);
}
{
  fresh();
  const w = win();
  forget(w);
  const a = growFrom(w, BUTTON);
  const b = stretch(w, () => { w.rect = { x: 0, y: 0, width: 1200, height: 800 }; });
  check('a new move on the thing ends the running one first', !a.running && b.running && w.live().length === 1 && w.anims.length === 2);
  settle(w);
  check('settle ends what is moving', !b.running && w.live().length === 0);
}
{
  fresh();
  const w = win();
  let closed = 0;
  const m = shrinkTo(w, BUTTON, { then: () => { closed += 1; } });
  w.fire('pointerdown');
  m.finish();
  check('a way out that is cut short still does what it was asked, once', closed === 1 && !m.running);
  const held = shrinkTo(win(), BUTTON);
  const el = ALL[ALL.length - 1]!;
  el.end();
  check('without a `then`, a way out keeps its last step on for one frame, so the thing can be removed before it shows again', !held.running && !el.cancelled && (frame(), el.cancelled));
}
{
  fresh();
  const button = new El();
  const menu = new El({ y: 60, height: 200 });
  const e = { type: 'pointerdown' };
  page.event = e; // the move starts while this tap is being handled (a button that opens the thing under the finger)
  const m = unfold(menu, button);
  for (const fn of [...(menu.heard.get('pointerdown') ?? [])]) fn(e);
  const stillOn = m.running;
  menu.fire('pointerdown');
  check('the tap that started a move is not a tap on it; the next one is', stillOn && !m.running);
}

/* ================================================================== an entrance runs once */

{
  fresh();
  const w = win();
  const first = growFrom(w, BUTTON);
  endAll();
  const n = ALL.length;
  const second = growFrom(w, BUTTON);
  check('an entrance does not replay on a second render', first.mode === 'full' && second.mode === 'none' && !second.running && ALL.length === n && hasEntered(w));
  const a = growFrom(win(), BUTTON, { key: 'window:settings' });
  endAll();
  const b = growFrom(win(), BUTTON, { key: 'window:settings' });
  check('nor when a live update made its element again: the key is what is remembered', a.mode === 'full' && b.mode === 'none' && hasEntered('window:settings'));
  shrinkTo(w, BUTTON, { key: 'window:settings', then: () => {} });
  endAll();
  const c = growFrom(w, BUTTON, { key: 'window:settings' });
  check('its way out lets it enter again (he really opened it again)', c.mode === 'full' && c.running);
  endAll();
}
{
  fresh();
  const rows = rowsOf(5);
  listIn(rows, { scope: 'builds', keyOf: (_r, i) => `row:${i}` });
  endAll();
  const n = ALL.length;
  const again = listIn(rowsOf(5), { scope: 'builds', keyOf: (_r, i) => `row:${i}` });
  const more = listIn([...rowsOf(5), new El({ y: 200, height: 40 })], { scope: 'builds', keyOf: (_r, i) => `row:${i}` });
  check('a list drawn again by a live update does not come in again; only a row that is new does', n === 5 && again.mode === 'none' && more.running && ALL.length === n + 1);
  endAll();
  const host = new El();
  const pageA = new El({}, host);
  const pageB = new El({}, host);
  const s1 = pageSlide(pageA, { dir: 'forward' }); endAll();
  const s2 = pageSlide(pageA, { dir: 'forward' });
  const s3 = pageSlide(pageB, { dir: 'forward' }); endAll();
  const s4 = pageSlide(pageA, { dir: 'back' });
  check('a page shown again stays put; going to another and back slides both ways', s1.mode === 'full' && s2.mode === 'none' && s3.mode === 'full' && s4.mode === 'full' && ALL[ALL.length - 1]!.steps[0]!.transform!.includes('translateX') && ALL[ALL.length - 1]!.steps[0]!.transform !== ALL[ALL.length - 2]!.steps[0]!.transform);
  endAll();
  const menu = new El({ y: 60 });
  const u1 = unfold(menu, BUTTON); endAll();
  const u2 = unfold(menu, BUTTON);
  fold(menu, BUTTON, { then: () => {} }); endAll();
  const u3 = unfold(menu, BUTTON);
  check('a menu that is open does not unfold again; folded and opened again, it does', u1.mode === 'full' && u2.mode === 'none' && u3.mode === 'full');
  endAll();
  const r = new El();
  check('a row pops in once', rowIn(r).mode === 'full' && (endAll(), rowIn(r).mode) === 'none');
}
{
  fresh();
  const count = new El();
  const t0 = tick(count, 7); const t1 = tick(count, 7); const t2 = tick(count, 8); endAll(); const t3 = tick(count, 3);
  check('a number ticks only when it changed, never on the first sight: up from below, down from above', t0.mode === 'none' && t1.mode === 'none' && t2.mode === 'full' && t3.mode === 'full' && ALL.length === 2 && ALL[0]!.steps[0]!.transform !== ALL[1]!.steps[0]!.transform);
  endAll();
  const n = ALL.length;
  const s0 = status(new El(), 'done', { key: 'build:9' });
  const s1 = status(new El(), 'done', { key: 'build:9' });
  const el = new El();
  const s2 = status(el, 'failed', { key: 'build:9' }); endAll();
  const s3 = status(el, 'waiting', { key: 'build:9' });
  const waitingOn = el.classes.has(MOTION_CLASSES.waiting);
  const s4 = status(el, 'done', { key: 'build:9' });
  check('done, failed and waiting move only when the state changed, each with its own move', s0.mode === 'none' && s1.mode === 'none' && s2.piece === 'motion.failed' && s2.mode === 'full' && s3.mode === 'none' && waitingOn && s4.piece === 'motion.done' && s4.running && !el.classes.has(MOTION_CLASSES.waiting) && ALL.length === n + 2 && !same(ALL[n]!.steps, ALL[n + 1]!.steps));
  endAll();
}

/* ================================================================== only transform and opacity */

{
  fresh();
  playAll();
  const props = propsOf(ALL);
  check('only transform and opacity are animated, in every piece', same(props, ['offset', 'opacity', 'transform']) && ALL.length > 20, props);
  check('the runner refuses anything else', throws(() => cheapOnly([{ transform: 'none' }, { height: '10px' } as never])).includes('only transform and opacity') && throws(() => cheapOnly([{ opacity: 0, offset: 0 }])) === ''); // theme-ok: what the runner must refuse
  const inSet = Object.values(MOTION_KEYFRAMES).flatMap((css) => [...css.slice(css.indexOf('{') + 1).matchAll(/[{;]\s*([a-z-]+)\s*:/g)].map((m) => m[1]!));
  check('and the keyframes of the set change nothing else either', inSet.length >= 10 && inSet.every((p) => p === 'transform' || p === 'opacity'), [...new Set(inSet)]);
  check('no size or place of the layout is written frame by frame: the height of a collapsible changes once, by apply', !/\b(height|width|top|left|margin|padding)\s*:/.test(polishCss().replace(/@media[^{]+/g, '')));
  endAll();
}
{
  fresh();
  const el = new El();
  el.css.transform = 'matrix(1, 0, 0, 1, 40, 12)';
  forget(el);
  growFrom(el, BUTTON);
  const a = ALL[ALL.length - 1]!;
  check('a thing\'s own transform is kept under the move', a.steps[0]!.transform!.startsWith('matrix(1, 0, 0, 1, 40, 12) translate(') && a.steps[1]!.transform === 'matrix(1, 0, 0, 1, 40, 12)');
  endAll();
}
{
  // a collapsible: its real height, one change of layout
  fresh();
  const section = new El();
  const box = new El({ y: 100, height: 0 }, section);
  const inner = new El({ y: 100, height: 300 }, box);
  const below = [new El({ y: 100, height: 40 }, section), new El({ y: 140, height: 40 }, section), new El({ y: 5000, height: 40 }, section)];
  let applied = 0;
  const times = (): number => applied;
  const open = collapse(box, { open: true, apply: () => { applied += 1; box.rect.height = 300; below[0]!.rect.y = 400; below[1]!.rect.y = 440; } });
  const ofBox = box.anims[0]!; const ofInner = inner.anims[0]!; const ride = below[0]!.anims[0]!;
  check('opening: the real change is made once, first, and the box grows to the height it really has', applied === 1 && open.running && ofBox.steps[0]!.transform!.includes('scaleY(0.02)') && ofBox.steps[ofBox.steps.length - 1]!.transform === 'translateY(0px) scaleY(1)'); // theme-ok: a measured distance
  check('its content is scaled back so it is not squashed, and fades in', Number(ofInner.steps[0]!.opacity) === 0 && ofInner.steps[0]!.transform!.includes('scaleY(50)') && ofInner.steps[ofInner.steps.length - 1]!.transform === 'translateY(0px) scaleY(1)'); // theme-ok: a measured distance
  check('what sits under it rides along from where it was; what is off the screen is left alone', ride.steps[0]!.transform === 'translateY(-294px)' && ride.steps[ride.steps.length - 1]!.transform === 'translateY(0px)' && below[1]!.anims.length === 1 && below[2]!.anims.length === 0); // theme-ok: a measured distance
  check('the box cuts off what is outside it while it moves, and not after', box.css.overflow === 'clip' && (endAll(), box.css.overflow === undefined) && !open.running);
  const close = collapse(box, { open: false, apply: () => { applied += 1; box.rect.height = 0; } });
  check('closing: the box shrinks first, and the real change is made when it is shut, or at once on a tap', close.running && times() === 1 && (box.fire('pointerdown'), times() === 2) && !close.running && box.live().length === 0 && inner.live().length === 0);
  check('every step of it is a transform or see-through', same(propsOf([...box.anims, ...inner.anims, ...below.flatMap((b) => b.anims)]), ['offset', 'opacity', 'transform']));
}
{
  // grow from and shrink to a rectangle: a window from its button, a photo out of its grid and back into it
  fresh();
  const photo = new El({ x: 0, y: 0, width: 1000, height: 800 });
  const thumb: Rect = { x: 100, y: 200, width: 100, height: 80 };
  growFrom(photo, thumb);
  const g = ALL[0]!;
  check('a photo opens out of its place in the grid: it starts on the thumbnail, see-through, and ends where it is', g.steps[0]!.transform === 'translate(-350px, -160px) scale(0.1, 0.1)' && g.steps[0]!.opacity === 0 && g.steps[1]!.transform === 'none' && g.steps[1]!.opacity === undefined); // theme-ok: a measured distance
  endAll();
  shrinkTo(photo, thumb, { then: () => {} });
  const s = ALL[1]!;
  check('and goes back into it', s.steps[0]!.transform === 'none' && s.steps[1]!.transform === g.steps[0]!.transform && s.steps[1]!.opacity === 0);
  endAll();
  const w = win();
  slideTo(w, { x: 380, y: 760, width: 40, height: 40 }, { then: () => {} });
  check('minimized, a window slides to the dock', ALL[2]!.steps[1]!.transform!.startsWith('translate(0px, 480px) scale(calc(1 - var(--fx-motion-scale) * 1))') && ALL[2]!.steps[1]!.opacity === 0); // theme-ok: a measured distance
  endAll();
  const before = { ...w.rect };
  stretch(w, () => { w.rect = { x: 0, y: 0, width: 1200, height: 800 }; });
  check('to full screen it stretches from where it was', ALL[3]!.steps[0]!.transform === 'translate(-200px, -100px) scale(0.5, 0.5)' && ALL[3]!.steps[1]!.transform === 'none'); // theme-ok: a measured distance
  endAll();
  const n = ALL.length;
  stretch(w, { x: 0, y: 0, width: 1200, height: 800 });
  check('and a thing that did not move does not stretch', ALL.length === n && before.width === 600);
  const below = unfold(new El({ x: 0, y: 60, width: 200, height: 300 }), { x: 0, y: 20, width: 80, height: 40 });
  const beside = unfold(new El({ x: 300, y: 0, width: 200, height: 300 }), { x: 100, y: 100, width: 200, height: 40 });
  check('a menu unfolds from the side its button is on', below.running && beside.running && ALL[n]!.steps[0]!.transform!.includes('translateY(calc(var(--fx-motion-travel) * 1 * -1))') && ALL[n + 1]!.steps[0]!.transform!.includes('translateX(calc(var(--fx-motion-travel) * 1 * -1))'));
  endAll();
}

/* ================================================================== the stagger stops after the first screenful */

for (const size of [{ name: 'phone', height: 844 }, { name: 'wide', height: 1080 }]) {
  fresh();
  page.height = size.height;
  const rows = rowsOf(200, 56);
  const m = listIn(rows);
  const onScreen = Math.ceil(size.height / 56);
  const moving = rows.filter((r) => r.anims.length);
  const delays = moving.map((r) => r.anims[0]!.timing.delay);
  check(`[${size.name}] the stagger stops after the first screenful: ${onScreen} of 200 rows come in, the rest just appear`, m.running && moving.length === onScreen && rows.slice(onScreen).every((r) => r.anims.length === 0) && rows.indexOf(moving[moving.length - 1]!) === onScreen - 1, moving.length);
  check(`[${size.name}] one row after another, quick: each waits a little longer, at most ${STAGGER_ROWS} steps, all inside the cap`, delays[0] === 0 && delays[1] === 24 && delays.every((d, i) => i === 0 || d >= delays[i - 1]!) && new Set(delays).size <= STAGGER_ROWS && Math.max(...delays) + m.ms <= POLISH_MAX_MS, delays);
  check(`[${size.name}] rows under the fold count as entered: scrolling to them or a live update never moves them`, rows.every((r) => hasEntered(r)) && (endAll(), listIn(rows).mode === 'none'));
}
{
  fresh();
  const rows = rowsOf(400, 2);
  listIn(rows);
  check('a screen of very many small rows moves only so many', ALL.length === RIDE_MAX);
}
{
  // a row that is added, moved or removed glides
  fresh();
  const list = new El();
  let rows = rowsOf(4, 40, list);
  const added = new El({ y: 0, height: 40, width: 300 });
  const offScreen = new El({ y: 4000, height: 40, width: 300 });
  const m = listChange(() => rows, () => { rows.forEach((r) => { r.rect.y += 40; }); rows = [added, ...rows, offScreen]; });
  check('a row that is added pops in and the rows it pushed glide from where they were; what is off the screen does not move', m.running && added.anims.length === 1 && Number(added.anims[0]!.steps[0]!.opacity) === 0 && rows.slice(1, 5).every((r) => r.anims.length === 1 && r.anims[0]!.steps[0]!.transform === 'translate(0px, -40px)') && offScreen.anims.length === 0); // theme-ok: a measured distance
  endAll();
  const n = ALL.length;
  const again = listChange(() => rows, () => {});
  check('a live update that changes nothing moves nothing', !again.running && ALL.length === n);
  const out = rows[1]!;
  let changed = 0;
  const rm = listChange(() => rows, () => { changed += 1; rows = rows.filter((r) => r !== out); rows.slice(1, 4).forEach((r) => { r.rect.y -= 40; }); }, { removing: [out] });
  check('a row that is removed fades out first', rm.running && rm.piece === 'motion.row-remove' && out.live().length === 1 && out.live()[0]!.timing.direction === 'reverse' && changed === 0);
  out.fire('pointerdown');
  check('a tap makes the change at once; the rows under it glide up', changed === 1 && rows.slice(1, 4).every((r) => r.live().length === 1) && rm.running);
  rm.finish();
  check('and the whole of it can be ended', !rm.running && ALL.every((a) => a.cancelled || a.el === out));
  // rows made again by the change are matched by their key
  fresh();
  let made = rowsOf(3).map((r, i) => { r.attrs.id = `k${i}`; return r; });
  const byKey = listChange(() => made, () => { made = [made[2]!, made[0]!, made[1]!].map((old, i) => { const r = new El({ y: i * 40, height: 40 }); r.attrs.id = old.attrs.id!; return r; }); }, { keyOf: (r) => (r as El).attrs.id });
  check('rows a live update made again are the same rows: they glide, they do not pop in', byKey.running && made.every((r) => r.anims.length === 1 && r.anims[0]!.steps[0]!.opacity === undefined) && made[0]!.anims[0]!.steps[0]!.transform === 'translate(0px, 80px)'); // theme-ok: a measured distance
  endAll();
}

/* ================================================================== press, progress, waiting */

{
  fresh();
  const doc = new El();
  const button = new El({}, doc); button.classes.add('axf-polish-press');
  const icon = new El({}, button);
  const plain = new El({}, doc);
  const off = installPress(doc);
  for (const fn of [...(doc.heard.get('pointerdown') ?? [])]) fn({ target: icon });
  const held = button.live()[0];
  check('a button presses in under the finger, and stays in while it is held', !!held && held.steps[1]!.transform === 'scale(calc(1 - var(--fx-motion-press) * 1))' && held.timing.duration === 60 && held.onfinish === null && page.frames.length === 0);
  for (const fn of [...(doc.heard.get('pointerup') ?? [])]) fn({ target: icon });
  const back = button.live()[0];
  check('and springs back when it is let go', !!back && back !== held && held!.cancelled && back.timing.direction === 'reverse' && back.timing.easing.startsWith('cubic-bezier(') && back.timing.duration === 120);
  endAll();
  for (const fn of [...(doc.heard.get('pointerdown') ?? [])]) fn({ target: plain });
  for (const fn of [...(doc.heard.get('keydown') ?? [])]) fn({ target: button, key: 'Enter' });
  check('what is not a button does not press; Enter presses once', plain.anims.length === 0 && button.live().length === 1 && PRESS_SELECTOR.includes('.axf-polish-press'));
  endAll();
  const other = new El({}, doc); other.classes.add('axf-polish-press');
  for (const fn of [...(doc.heard.get('pointerdown') ?? [])]) fn({ target: button });
  for (const fn of [...(doc.heard.get('pointerdown') ?? [])]) fn({ target: other }); // the finger let go outside the page: no pointer up came
  check('a press left hanging is let go by the next press', button.live().length === 0 && other.live().length === 1);
  for (const fn of [...(doc.heard.get('pointercancel') ?? [])]) fn({ target: other });
  endAll();
  check('a press by voice or by key is one call', press(button).running && (endAll(), true));
  off();
  check('the listeners come off again', doc.listeners() === 0);
  const fill = new El();
  check('progress is a scale, never a width', progress(fill, 0.42) === 0.42 && drawn(fill) === 'scaleX(0.42)' && fill.classes.has(MOTION_CLASSES.progress) && progress(fill, 7) === 1 && progress(fill, NaN) === 0 && drawn(fill) === 'scaleX(0)');
  const css = polishCss();
  check('the stylesheet moves it smoothly, inside the cap, and not at all when motion is off or less is asked', css.includes(`.axf-polish-progress{transform-origin:left center;transition:transform min(var(--fx-motion-medium),${POLISH_MAX_MS}ms) linear}`) && css.includes('[data-fx-polish-motion=\'off\'] .axf-polish-progress') && css.includes('@media (prefers-reduced-motion:reduce){.axf-polish-progress{transition:none}}'));
  const w = new El();
  waiting(w); const on = w.classes.has(MOTION_CLASSES.waiting); waiting(w, false);
  check('waiting is a short dip that repeats, each beat inside the cap, off with motion', on && !w.classes.has(MOTION_CLASSES.waiting) && css.includes(`.axf-polish-waiting{animation:axf-polish-waiting calc(min(var(--fx-motion-long),${POLISH_MAX_MS}ms) * 4) linear infinite}`) && css.includes('[data-fx-polish-motion=\'off\'] .axf-polish-waiting') && MOTION_KEYFRAMES['axf-polish-waiting']!.includes('0%,30%,100%{opacity:1}'));
}

/* ================================================================== less motion: short fades */

{
  fresh();
  page.reduced.matches = true;
  check('the system asks for less motion', lessMotion());
  const { moves, did } = playAll();
  const faders = MOVED.filter((n) => n !== 'motion.press');
  check('less motion turns every move into a short fade', faders.every((n) => moves[n]!.mode === 'fade' && moves[n]!.running && moves[n]!.ms === 120) && same(propsOf(ALL), ['offset', 'opacity']) && ALL.every((a) => a.timing.duration === 120 && a.timing.delay === 0 && a.timing.easing === 'linear'), faders.filter((n) => moves[n]!.mode !== 'fade'));
  check('a press does not fade the button away: it just does not move', moves['motion.press']!.mode === 'none');
  check('ways out fade out, ways in fade in', ALL.filter((a) => a.timing.direction === 'reverse').length === 4);
  endAll();
  check('and everything that was asked is still done', same([...did].sort(), [...ASKED].sort()), did);
  page.reduced.matches = false;
  forget('x');
  const m = growFrom(win(), BUTTON);
  check('it is watched live: when the setting goes back, the moves are back, with nothing reloaded', !lessMotion() && m.mode === 'full');
  endAll();
  page.rootAttrs['data-fx-motion'] = 'reduced';
  check('the look\'s own "reduced" does the same', lessMotion() && growFrom(win(), BUTTON).mode === 'fade');
}

/* ================================================================== motion off: ends at once */

{
  fresh();
  setPolish({ motion: false }, null);
  const { moves, did, parts } = playAll();
  check('motion off ends every piece at once: nothing runs, nothing listens, no frame is asked for', MOVED.every((n) => moves[n]!.mode === 'none' && !moves[n]!.running && moves[n]!.ms === 0) && ALL.length === 0 && page.frames.length === 0 && parts.w.listeners() === 0);
  check('in its final state, with everything that was asked done', same([...did].sort(), [...ASKED].sort()) && parts.box.rect.height === 240 && same(parts.box.css, {}), did);
  let settled = false;
  void moves['motion.grow-from']!.finished.then(() => { settled = true; });
  await Promise.resolve();
  check('and whoever waits for it does not wait', settled);
  setPolish({ motion: true }, null);
  page.rootAttrs['data-fx-polish-motion'] = 'off';
  check('the root\'s switch alone does the same', growFrom(win(), BUTTON).mode === 'none');
  fresh();
  page.vars['--fx-polish-motion-on'] = '0';
  check('and so does the switch\'s number', motionAmount(win(), 'motion.grow-from') === 0 && growFrom(win(), BUTTON).mode === 'none');
  fresh();
  const app = new El(); app.attrs['data-fx-polish-off'] = 'glow.new motion.unfold';
  const menu = new El({ y: 60 }, app);
  const w = new El({}, app);
  check('an app that turned one piece off in its manifest gets that one at once and the others as ever', unfold(menu, BUTTON).mode === 'none' && growFrom(w, BUTTON).mode === 'full');
  endAll();
  const quiet = new El(); quiet.vars['--fx-polish-app-motion'] = '0';
  check('an app that turned the whole group off gets none', growFrom(new El({}, quiet), BUTTON).mode === 'none' && ALL.every((a) => a.cancelled));
}

/* ================================================================== the level and the app scale the pieces */

{
  fresh();
  const at = (level: string, attrs: Record<string, string> = {}) => {
    fresh();
    page.vars['--fx-polish-person'] = String(({ calm: 0.4, soft: 0.7, middle: 1, lively: 1.3, loud: 1.6 } as Record<string, number>)[level]);
    const app = new El(); Object.assign(app.attrs, attrs);
    const el = new El({ x: 0, y: 0, width: 1000, height: 800 }, app);
    const amount = motionAmount(el, 'motion.grow-from');
    growFrom(el, { x: 100, y: 200, width: 100, height: 80 });
    const menu = new El({ y: 60 }, app);
    unfold(menu, BUTTON);
    return { amount, grow: ALL[0]!.steps[0]!.transform!, unfold: ALL[1]?.steps[0]?.transform ?? '' };
  };
  const calm = at('calm'); const middle = at('middle'); const loud = at('loud');
  check('calm to loud scales how far: calm moves less, loud more', calm.amount === 0.4 && middle.amount === 1 && loud.amount === 1.6 && calm.unfold.includes('var(--fx-motion-travel) * 0.4') && loud.unfold.includes('var(--fx-motion-travel) * 1.6'));
  check('a thing that grows from a rectangle starts that much of the way from it; at the middle and louder, on it', calm.grow === 'translate(-140px, -64px) scale(0.64, 0.64)' && middle.grow === 'translate(-350px, -160px) scale(0.1, 0.1)' && loud.grow === middle.grow); // theme-ok: a measured distance
  const down = at('middle', { 'data-fx-polish-down': 'motion.grow-from' }); const up = at('middle', { 'data-fx-polish-up': 'motion.unfold' });
  check('the app\'s manifest turns one piece down or up and leaves the others', down.amount === 0.5 && down.unfold.includes('var(--fx-motion-travel) * 1)') && up.amount === 1 && up.unfold.includes('var(--fx-motion-travel) * 1.5'));
  fresh();
  Object.assign(page.vars, { '--fx-polish-level': '1.6', '--fx-polish-person': '1.6', '--fx-polish-app-motion': '1.5' }); // theme-ok: a stand-in page's tokens
  check('a loud skin, a loud person and an app\'s "up" together are held to a limit', motionAmount(win(), 'motion.press') === AMOUNT_MAX);
  fresh();
  Object.assign(page.vars, polishVars({ data: { polish: { motion: { short: 60, medium: 100, long: 140, spring: 0 } } } }, 'dark'));
  const sharp = growFrom(win(), BUTTON);
  check('the times and the spring are the skin\'s own tokens', sharp.ms === 140 && ALL[0]!.timing.easing === 'cubic-bezier(.34, 1, .64, 1)' && (endAll(), unfold(new El({ y: 60 }), BUTTON).ms) === 100);
}

/* ================================================================== the frame watcher */

{
  const w = createFrameWatcher(() => {});
  const runOf = (slow: number, total = 10) => { for (let i = 0; i < total; i++) w.frame(i < slow ? 50 : 16); w.judge(); };
  check('the watcher starts at full', w.step === 0 && same(FRAME_STEPS, ['full', 'shorter', 'fewer staggered rows', 'plain fades']) && SLOW_FRAME_MS > 16 && SLOW_FRAME_MS < 34);
  runOf(1); const fine = w.step;
  runOf(5); const one = w.step;
  runOf(4); const two = w.step;
  runOf(9); const three = w.step;
  runOf(10);
  check('when frames drop it steps down by itself: shorter, fewer staggered rows, then plain fades, and no further', fine === 0 && one === 1 && two === 2 && three === 3 && w.step === 3);
  runOf(0); runOf(0); const still = w.step; runOf(0); const back = w.step;
  runOf(0); runOf(2); runOf(0); runOf(0); const mixed = w.step; runOf(0); runOf(0); runOf(0); runOf(0); runOf(0); runOf(0); runOf(0);
  check('and recovers when they are smooth again, a step at a time', still === 3 && back === 2 && mixed === 2 && w.step === 0);
  w.frame(50); w.frame(50); w.judge();
  check('a move too short to tell (cut short) changes nothing', w.step === 0);
}
{
  fresh();
  const slowRun = () => { const m = growFrom(win(), BUTTON); frame(16); for (let i = 0; i < 6; i++) frame(60); endAll(); return m; };
  const full = slowRun();
  const shorter = slowRun();
  check('step 1: the moves are shorter', frameWatcher.step === 2 && full.ms === 300 && shorter.ms === 180 && shorter.mode === 'full');
  const rows = rowsOf(20);
  ALL.length = 0;
  listIn(rows);
  const delays = new Set(ALL.map((a) => a.timing.delay));
  check('step 2: fewer rows are staggered', delays.size === STAGGER_ROWS / 2 && ALL.length === 20, [...delays]);
  frame(16); for (let i = 0; i < 6; i++) frame(60); endAll();
  const fade = growFrom(win(), BUTTON);
  check('step 3: plain fades', frameWatcher.step === 3 && fade.mode === 'fade' && same(propsOf([ALL[ALL.length - 1]!]), ['offset', 'opacity']));
  for (let i = 0; i < 6; i++) frame(16);
  endAll();
  for (let k = 0; k < 9; k++) { const m = growFrom(win(), BUTTON); frame(16); for (let i = 0; i < 6; i++) frame(16); endAll(); void m; }
  check('smooth again, it goes back to the whole move', frameWatcher.step === 0 && growFrom(win(), BUTTON).mode === 'full');
  endAll();
  frame(); frame();
  check('it watches only while something moves: at rest no frame is asked for', page.frames.length === 0);
}

/* ================================================================== at rest: opening and scrolling pay nothing */

{
  fresh();
  const { parts } = playAll();
  endAll(); frame(); frame();
  const src: string = fs.readFileSync(path.join(here, 'motion.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  check('when nothing moves nothing is left on the page: no listener, no frame asked for, no style', parts.w.listeners() === 0 && parts.box.listeners() === 0 && page.frames.length === 0 && same(parts.w.css, {}) && same(parts.box.css, {}));
  check('nothing listens to scrolling, resizing or timers, and nothing is taken from the pointer', !/['"](scroll|wheel|touchmove|resize)['"]|setInterval|setTimeout|pointer-events|preventDefault|stopPropagation|\binert\b/.test(src));
  check('no layout is animated anywhere in the file', !/\b(height|width|top|left|margin|max-height)\s*:\s*['"`$]/.test(src.replace(/\{ x: [^}]+\}/g, '')));
  const t0 = proc.hrtime.bigint();
  for (let i = 0; i < 200; i++) { const w = win(); growFrom(w, BUTTON); settle(w); }
  const each = Number(proc.hrtime.bigint() - t0) / 1e6 / 200;
  check(`opening with a move costs next to nothing before the first frame (${each.toFixed(3)} ms here)`, each < 2);
}

/* ================================================================== every shipped skin, light and dark, phone and wide */

{
  const skinsLib = JSON.parse(fs.readFileSync(path.join(fw, 'libs', 'skins', 'library.json'), 'utf8'));
  const assetFile = (type: string, id: string) => path.join(fw, 'assets', type, `${id}.json`);
  const assets: LookAssets = (type, id) => (id && fs.existsSync(assetFile(type, id)) ? JSON.parse(fs.readFileSync(assetFile(type, id), 'utf8')) : null);
  const presets: string[] = ['amberx-starter', ...skinsLib.skins.presets];
  const wrong: string[] = [];
  let runs = 0;
  for (const id of presets) {
    const look = shellLook(assets, null, id);
    for (const side of ['light', 'dark'] as const) for (const size of [844, 1080]) {
      fresh();
      page.vars = { ...look.vars.base, ...look.vars[side] } as Record<string, string>;
      page.height = size;
      const ms = (v: string) => Math.min(POLISH_MAX_MS, parseFloat(page.vars[v]!));
      const { moves } = playAll();
      runs += 1;
      const tag = `${id} ${side} ${size}`;
      if (!MOVED.every((n) => moves[n]!.mode === 'full')) wrong.push(`${tag}: ${MOVED.filter((n) => moves[n]!.mode !== 'full').join(', ')} did not run`);
      if (moves['motion.grow-from']!.ms !== Math.round(ms('--fx-motion-long')) || moves['motion.unfold']!.ms !== Math.round(ms('--fx-motion-medium')) || moves['motion.press']!.ms !== Math.round(ms('--fx-motion-short'))) wrong.push(`${tag}: the times are not the skin's`);
      if (ALL.some((a) => a.timing.duration + a.timing.delay > POLISH_MAX_MS)) wrong.push(`${tag}: over the cap`);
      if (!same(propsOf(ALL), ['offset', 'opacity', 'transform'])) wrong.push(`${tag}: ${propsOf(ALL).join(', ')}`);
      if (ALL.some((a) => a.timing.easing !== 'linear' && a.timing.easing !== page.vars['--fx-motion-spring'])) wrong.push(`${tag}: a spring that is not the skin's`);
      endAll();
    }
  }
  check(`every shipped skin (${presets.length}), light and dark, at a phone's height and a wide one (${runs} runs): every piece runs on the skin's own tokens, inside the cap, cheap only`, wrong.length === 0 && presets.length >= 20, wrong.slice(0, 12));
}

await walk();

console.log(failed_ ? `\n${failed_} failed, ${passed} passed` : `✓ polish motions: ${passed} checks, ${MOTION_PIECE_NAMES.length} pieces, ${Object.keys(MOTION_KEYFRAMES).length} keyframes added to the one set`);
if (failed_) proc.exit(1);

/* ================================================================== the real browser */

async function walk() {
  const must = argv.includes('--must-walk');
  const mod = await import('node:' + 'module');
  const http = await import('node:' + 'http');
  const require = mod.createRequire(import.meta.url);
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const firstOf = (names: Array<string | undefined>, ok: (m: any) => boolean) => { for (const n of names) { if (!n) continue; try { const m = require(n); if (ok(m)) return m; } catch { /* the next one */ } } return null; };
  const pw = firstOf([proc.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright', '/root/expense-tracker/node_modules/playwright-core'], (m) => !!m?.chromium);
  const esbuild = firstOf([proc.env.AXF_ESBUILD, 'esbuild', '/root/expense-tracker/node_modules/esbuild'], (m) => typeof m?.build === 'function');
  if (!pw || !esbuild) {
    console.log(`- polish motions: the real-browser walk was skipped: no ${!pw ? 'Playwright' : 'esbuild'} here (set AXF_PLAYWRIGHT to a playwright-core folder${!esbuild ? ' and AXF_ESBUILD to an esbuild one' : ''})`);
    if (must) check('the real-browser walk ran', false, 'asked for with --must-walk');
    return;
  }
  const look = await import(path.join(fw, 'core', 'amberx-look.ts'));
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const byRef = new Map<string, any>();
  for (const type of look.LOOK_ASSET_TYPES as string[]) {
    const dir = path.join(fw, 'assets', type);
    if (!fs.existsSync(dir)) continue;
    for (const n of fs.readdirSync(dir)) if (n.endsWith('.json')) { const a = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); if (a?.type === type && a.data) byRef.set(`${type}/${a.id}`, a); }
  }
  const lookOf = (skin: string, mode: 'light' | 'dark') => look.previewLook((t: string, id: string) => byRef.get(`${t}/${id}`) ?? null, skin, mode);
  const skins: string[] = ['amberx-starter', ...JSON.parse(fs.readFileSync(path.join(fw, 'libs', 'skins', 'library.json'), 'utf8')).skins.presets].filter((id) => !!lookOf(id, 'dark'));
  const built = await esbuild.build({
    stdin: { contents: PAGE_SCRIPT, resolveDir: here, loader: 'ts', sourcefile: 'motion-walk.ts' },
    bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', loader: { '.json': 'json' },
  });
  const script: string = built.outputFiles[0].text;
  const html = (skin: string, mode: 'light' | 'dark') => {
    const attrs = Object.entries(lookOf(skin, mode).attrs as Record<string, string>).map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`).join('');
    return `<!doctype html><html lang="en"${attrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Motions</title>
<link rel="stylesheet" href="/axf.css"><link rel="stylesheet" href="/look.css?skin=${skin}&mode=${mode}"><link rel="stylesheet" href="/page.css"></head>
<body><button id="open" class="fx-btn axf-polish-press" type="button">Open</button><div id="stage"></div><div id="list"></div><script type="module" src="/walk.mjs"></script></body></html>`;
  };
  // the test page's own layout only (tokens of the look)
  const pageCss = `body { margin: 0; background: var(--fx-bg); color: var(--fx-text); font-family: var(--fx-font); font-size: var(--fx-font-size); }
#open { position: fixed; left: var(--fx-space); bottom: var(--fx-space); z-index: 5; }
.walk-win { position: fixed; inset: 10% 10% 20% 10%; background: var(--fx-surface); border: var(--fx-border-w) solid var(--fx-border); border-radius: var(--fx-radius-md); }
.walk-win[data-full] { inset: 0; }
.walk-menu { position: fixed; left: var(--fx-space); bottom: calc(var(--fx-size-button-height) * 2); padding: var(--fx-dens-gap-3xl); background: var(--fx-surface2); }
.walk-row { padding: var(--fx-dens-gap-2xl); border-bottom: var(--fx-border-w) solid var(--fx-border); }
.walk-box[hidden] { display: none; }
.walk-track { background: var(--fx-surface2); } .walk-fill { background: var(--fx-accent); height: var(--fx-space); }`;
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const server = http.createServer((req: any, res: any) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const send = (type: string, body: string) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
    const mode = u.searchParams.get('mode') === 'light' ? 'light' : 'dark';
    const skin = u.searchParams.get('skin') ?? skins[0]!;
    if (u.pathname === '/') return send('text/html', html(skin, mode));
    if (u.pathname === '/walk.mjs') return send('text/javascript', script);
    if (u.pathname === '/axf.css') return send('text/css', fs.readFileSync(path.join(fw, 'ui', 'axf.css'), 'utf8'));
    if (u.pathname === '/page.css') return send('text/css', pageCss);
    if (u.pathname === '/look.css') return send('text/css', look.lookCss(lookOf(skin, mode)));
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${server.address().port}`;
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const browser: any = await pw.chromium.launch().catch((e: unknown) => { console.log(`- polish motions: the real-browser walk was skipped: the browser did not start (${String(e).split('\n')[0]})`); return null; });
  if (!browser) { server.close(); if (must) check('the real-browser walk ran', false, 'asked for with --must-walk'); return; }
  const getLessOk = (r: { slide: number }) => r.slide <= 1; // the framework's own stylesheet holds every transition to 1 ms under less motion; ours is off besides
  const SIZES = [{ name: 'phone', width: 390, height: 844, touch: true }, { name: 'wide', width: 1920, height: 1080, touch: false }];
  const bad: string[] = [];
  let loads = 0;
  try {
    for (const size of SIZES) {
      const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch, deviceScaleFactor: size.touch ? 2 : 1 });
      const pg = await ctx.newPage();
      const errors: string[] = [];
      pg.on('pageerror', (e: unknown) => errors.push(String(e)));
      for (const skin of skins) for (const mode of ['light', 'dark'] as const) {
        const tag = `${skin} ${mode} ${size.name}`;
        await pg.emulateMedia({ colorScheme: mode, reducedMotion: 'no-preference' });
        await pg.goto(`${base}/?skin=${skin}&mode=${mode}`);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        await pg.waitForFunction(() => (window as any).T?.ready === true);
        loads += 1;
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const r = await pg.evaluate(() => (window as any).T.all());
        if (r.notFull.length) bad.push(`${tag}: ${r.notFull.join(', ')} did not run whole`);
        if (r.props.some((p: string) => p !== 'transform' && p !== 'opacity')) bad.push(`${tag}: animates ${r.props.join(', ')}`);
        if (r.longest > POLISH_MAX_MS + 0.5) bad.push(`${tag}: ${r.longest} ms`);
        if (r.unresolved.length) bad.push(`${tag}: the look's tokens were not worked out in ${r.unresolved.join(', ')}`);
        if (r.leftOver) bad.push(`${tag}: ${r.leftOver} animations left on when it was over`);
        if (r.listed !== r.onScreen) bad.push(`${tag}: ${r.listed} of 300 rows came in, ${r.onScreen} are on the screen`);
        if (r.overflow) bad.push(`${tag}: the page got a scrollbar from a move`);
        if (!r.sheetOk) bad.push(`${tag}: progress or waiting is not inside the cap (a beat ${r.beat} ms, a slide ${r.slide} ms)`);
      }
      check(`[browser, ${size.name}] every skin (${skins.length}), light and dark: each piece animates only transform and opacity, inside the cap, with the look's tokens worked out, only the first screenful of a list, and lets go when it is over`, bad.length === 0 && errors.length === 0, [...bad.slice(0, 10), ...errors.slice(0, 5)]);
      bad.length = 0;

      // a real tap cuts a move short and still presses the button
      await pg.goto(`${base}/?skin=${skins[0]}&mode=dark`);
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      await pg.waitForFunction(() => (window as any).T?.ready === true);
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const spot: { x: number; y: number } = await pg.evaluate(() => (window as any).T.slowOpen());
      if (size.touch) await pg.touchscreen.tap(spot.x, spot.y); else await pg.mouse.click(spot.x, spot.y);
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const tap = await pg.evaluate(() => (window as any).T.afterTap());
      check(`[browser, ${size.name}] a real tap on a window that is still opening works right away (its button is pressed) and cuts the move short`, tap.clicks === 1 && tap.running === false && tap.anims === 0, tap);
      if (size.touch) await pg.touchscreen.tap(30, size.height - 20); else await pg.mouse.click(30, size.height - 20);
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const pressed = await pg.evaluate(() => (window as any).T.pressed());
      check(`[browser, ${size.name}] a real tap presses the button in and it springs back, and the tap still reaches it`, pressed.clicks === 1 && pressed.sawPress === true, pressed);

      // less motion, switched live; then everything off
      await pg.emulateMedia({ reducedMotion: 'reduce' });
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const less = await pg.evaluate(() => (window as any).T.all());
      check(`[browser, ${size.name}] the system asks for less motion (switched live, nothing reloaded): every move is a short fade`, less.modes.every((m: string) => m === 'fade' || m === 'none') && less.modes.includes('fade') && same(less.props, ['opacity']) && less.longest <= 200 && less.leftOver === 0 && less.beat === -1 && getLessOk(less), less);
      await pg.emulateMedia({ reducedMotion: 'no-preference' });
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const backOn = await pg.evaluate(() => (window as any).T.all());
      check(`[browser, ${size.name}] and back, the moves are back`, backOn.notFull.length === 0, backOn.notFull);
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const off = await pg.evaluate(() => { (window as any).T.setPolish({ motion: false }); return (window as any).T.all(); });
      check(`[browser, ${size.name}] motion off: every piece ends at once, in its final state`, off.modes.every((m: string) => m === 'none') && off.props.length === 0 && off.leftOver === 0 && off.finalOk && off.beat === -1 && off.slide === 0, off);
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      await pg.evaluate(() => (window as any).T.setPolish({ motion: true }));

      // opening and scrolling are not slower than before
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const speed = await pg.evaluate(() => (window as any).T.speed());
      console.log(`- [browser, ${size.name}] opening a window: ${speed.openPlain.toFixed(2)} ms without a move, ${speed.openMove.toFixed(2)} ms with one; a list of 300 rows: ${speed.listPlain.toFixed(2)} ms, ${speed.listMove.toFixed(2)} ms (the same rows animated by hand: ${speed.listBare.toFixed(2)} ms); scrolling it: ${speed.scrollPlain.toFixed(1)} ms a frame before, ${speed.scrollAfter.toFixed(1)} ms after (${speed.scrollListeners} scroll listeners added)`);
      check(`[browser, ${size.name}] opening is not slower: a window's move adds next to nothing before the first frame, and a list's costs about what animating the same rows by hand does`, speed.openMove - speed.openPlain < 4 && speed.listMove - speed.listPlain <= (speed.listBare - speed.listPlain) * 3 + 4, speed);
      check(`[browser, ${size.name}] scrolling is not slower: nothing of the motions runs while the page scrolls`, speed.scrollListeners === 0 && speed.animsAtRest === 0 && speed.scrollAfter <= speed.scrollPlain * 2 + 17, speed);
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`- polish motions: the real-browser walk ran (${loads} pages: ${skins.length} skins, light and dark, phone and wide)`);
}
}

/** The page of the real-browser walk: the motions as a page gets them, and what the walk asks of them. */
const PAGE_SCRIPT = `
import { polishCss, setPolish } from './index';
import * as M from './motion';

const sheet = document.createElement('style');
sheet.textContent = polishCss();
document.head.append(sheet);
const stage = document.getElementById('stage');
const list = document.getElementById('list');
const open = document.getElementById('open');
const el = (cls, parent = stage, text = '') => { const e = document.createElement('div'); e.className = cls; e.textContent = text; parent.append(e); return e; };
const rectOf = (e) => e.getBoundingClientRect();
let clicks = 0; let pressClicks = 0; let sawPress = false; let slow = null;
open.addEventListener('click', () => { pressClicks += 1; });
open.addEventListener('pointerdown', () => { sawPress = open.getAnimations().length > 0; });
M.installPress(document);

/** What is running on the page now: which properties, how long, and whether the look's tokens were worked out. */
function look(moves) {
  const props = new Set(); let longest = 0; const unresolved = [];
  for (const a of document.getAnimations()) {
    if (a.effect?.target?.id === 'open' || a instanceof CSSTransition || a.animationName === 'axf-polish-waiting') continue; // the page's own; progress and waiting are the stylesheet's, looked at apart
    const t = a.effect.getComputedTiming();
    longest = Math.max(longest, Number(t.duration) + Number(t.delay));
    for (const k of a.effect.getKeyframes()) for (const p of Object.keys(k)) if (!['offset', 'computedOffset', 'easing', 'composite'].includes(p)) props.add(p);
  }
  // a fixed move's first step is worked out of the look's tokens: it must really move the thing
  for (const [name, m] of Object.entries(moves)) {
    if (!m.probe || m.move.mode !== 'full') continue;
    const a = m.probe.getAnimations()[0];
    if (!a) { unresolved.push(name + ' (no animation)'); continue; }
    a.pause(); a.currentTime = m.at ?? 0;
    const t = getComputedStyle(m.probe).transform;
    if (!t || t === 'none' || t === 'matrix(1, 0, 0, 1, 0, 0)') unresolved.push(name);
    a.play();
  }
  return { props: [...props].sort(), longest, unresolved };
}

async function all() {
  stage.replaceChildren(); list.replaceChildren(); M.resetMotion();
  const from = rectOf(open);
  const moves = {};
  const put = (name, move, probe, at) => { moves[name] = { move, probe, at }; };
  const win = el('walk-win'); put('motion.grow-from', M.growFrom(win, from), win);
  const gone = el('walk-win'); put('motion.shrink-to', M.shrinkTo(gone, from, { then: () => gone.remove() }));
  const dock = el('walk-win'); put('motion.slide-to', M.slideTo(dock, from, { then: () => dock.remove() }));
  const full = el('walk-win'); put('motion.stretch', M.stretch(full, () => full.setAttribute('data-full', '')), full);
  const menu = el('walk-menu', stage, 'Menu'); put('motion.unfold', M.unfold(menu, open), menu);
  const menu2 = el('walk-menu', stage, 'Menu'); put('motion.fold', M.fold(menu2, open, { then: () => menu2.remove() }));
  const section = el('walk-section');
  const box = el('walk-box', section); box.hidden = true; const inner = el('walk-row', box, 'Inside the section'); inner.append(el('walk-row', inner, 'More'), el('walk-row', inner, 'And more'));
  const under = el('walk-row', section, 'Under the section');
  put('motion.collapse', M.collapse(box, { open: true, apply: () => { box.hidden = false; } }), under);
  const page = el('walk-row', el('walk-host'), 'A page'); put('motion.page-slide', M.pageSlide(page, { dir: 'forward' }), page);
  const rows = Array.from({ length: 300 }, (_, i) => el('walk-row', list, 'Row ' + (i + 1)));
  const onScreen = rows.filter((r) => rectOf(r).top < innerHeight && rectOf(r).bottom > 0).length;
  put('motion.list-in', M.listIn(rows), rows[0]);
  const listed = rows.filter((r) => r.getAnimations().length).length;
  const added = el('walk-row', stage, 'Added'); put('motion.row-add', M.rowIn(added), added);
  const movers = [el('walk-row', stage, 'One'), el('walk-row', stage, 'Two')];
  put('motion.row-move', M.glide(movers, () => movers[0].before(movers[1])), movers[0]);
  const out = el('walk-row', stage, 'Removed'); put('motion.row-remove', M.rowOut(out, { then: () => out.remove() }));
  const key = el('walk-row', stage, 'Pressed'); put('motion.press', M.press(key), key);
  const num = el('walk-row', stage, '1'); M.tick(num, 1); num.textContent = '2'; put('motion.tick', M.tick(num, 2), num);
  const badge = el('walk-row', stage, 'queued'); M.pulse(badge, 'queued'); put('motion.pulse', M.pulse(badge, 'running'), badge, 40);
  const ok = el('walk-row', stage, 'Done'); put('motion.done', M.done(ok), ok);
  const no = el('walk-row', stage, 'Failed'); put('motion.failed', M.failed(no), no, 50);
  const track = el('walk-track', stage); const fill = el('walk-fill', track); M.progress(fill, 0.4);
  const wait = el('walk-row', stage, 'Waiting'); M.waiting(wait);
  const beat = wait.getAnimations().map((a) => Number(a.effect.getComputedTiming().duration) / 4)[0] ?? -1;
  const slide = parseFloat(getComputedStyle(fill).transitionDuration) * 1000;
  const sheetOk = (document.documentElement.getAttribute('data-fx-polish-motion') === 'off' ? beat === -1 : beat > 0 && beat <= 320) && slide <= 320 && getComputedStyle(fill).transitionProperty === 'transform';
  const overflow = document.documentElement.scrollWidth > innerWidth + 1;
  const seen = look(moves);
  const modes = Object.values(moves).map((m) => m.move.mode);
  const notFull = Object.entries(moves).filter(([, m]) => m.move.mode !== 'full').map(([n]) => n);
  await Promise.all(Object.values(moves).map((m) => m.move.finished));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  M.waiting(wait, false);
  const leftOver = document.getAnimations().filter((a) => a.effect?.target !== fill && a.effect?.target?.id !== 'open').length;
  const finalOk = !gone.isConnected && !dock.isConnected && !menu2.isConnected && !out.isConnected && !box.hidden && full.hasAttribute('data-full') && getComputedStyle(win).transform === 'none' && getComputedStyle(win).opacity === '1' && box.style.overflow === '';
  return { ...seen, modes, notFull, leftOver, listed, onScreen, overflow, finalOk, sheetOk, beat, slide };
}

function slowOpen() {
  stage.replaceChildren(); list.replaceChildren(); M.resetMotion(); clicks = 0;
  const win = el('walk-win');
  const button = document.createElement('button'); button.className = 'fx-btn'; button.textContent = 'In the window'; button.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
  button.addEventListener('click', () => { clicks += 1; });
  win.append(button);
  slow = { win, move: M.growFrom(win, rectOf(open)) };
  for (const a of win.getAnimations()) { a.currentTime = Number(a.effect.getComputedTiming().duration) * 0.6; a.playbackRate = 0.001; } // so the tap surely lands while it still moves
  const r = rectOf(win);
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
}
const afterTap = () => ({ clicks, running: slow.move.running, anims: slow.win.getAnimations().length });
const pressed = () => ({ clicks: pressClicks, sawPress });

async function speed() {
  stage.replaceChildren(); list.replaceChildren(); M.resetMotion();
  const frames = (n) => new Promise((done) => { const at = []; const step = (t) => { at.push(t); scrollBy(0, 40); if (at.length > n) done((at[at.length - 1] - at[0]) / n); else requestAnimationFrame(step); }; requestAnimationFrame(step); });
  // each way is timed in turn, many times, and its best time kept, so a busy machine slows them all alike
  const ways = {
    openPlain: () => { el('walk-win'); },
    openMove: () => { M.growFrom(el('walk-win'), from); },
    listPlain: () => { for (let i = 0; i < 300; i++) el('walk-row', list, 'Row ' + i); },
    listMove: () => { const rows = []; for (let i = 0; i < 300; i++) rows.push(el('walk-row', list, 'Row ' + i)); M.listIn(rows); },
    // the least a list entrance can cost: the same rows animated by hand, with nothing of the library
    listBare: () => { const rows = []; for (let i = 0; i < 300; i++) rows.push(el('walk-row', list, 'Row ' + i)); const n = rows.filter((r) => rectOf(r).top < innerHeight).length; for (let i = 0; i < n; i++) rows[i].animate([{ opacity: 0, transform: 'translateY(8px) scale(.96)' }, { transform: 'none' }], { duration: 120, delay: Math.min(i, 11) * 24, fill: 'both' }); }, // theme-ok: a yardstick for the timing, never shown
  };
  const from = rectOf(open);
  const best = Object.fromEntries(Object.keys(ways).map((k) => [k, Infinity]));
  for (let i = 0; i < 25; i++) for (const [k, fn] of Object.entries(ways)) { M.resetMotion(); const t = performance.now(); fn(); void document.body.offsetHeight; best[k] = Math.min(best[k], performance.now() - t); stage.replaceChildren(); list.replaceChildren(); }
  const { openPlain, openMove, listPlain, listMove, listBare } = best;
  let scrollListeners = 0;
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, ...rest) { if (['scroll', 'wheel', 'touchmove', 'resize'].includes(type)) scrollListeners += 1; return add.call(this, type, ...rest); };
  for (let i = 0; i < 300; i++) el('walk-row', list, 'Row ' + i);
  scrollTo(0, 0);
  const scrollPlain = await frames(40);
  list.replaceChildren(); scrollTo(0, 0);
  const rows = []; for (let i = 0; i < 300; i++) rows.push(el('walk-row', list, 'Row ' + i));
  await M.listIn(rows).finished;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const animsAtRest = document.getAnimations().length;
  const scrollAfter = await frames(40);
  EventTarget.prototype.addEventListener = add;
  scrollTo(0, 0);
  return { openPlain, openMove, listPlain, listMove, listBare, scrollPlain, scrollAfter, scrollListeners, animsAtRest };
}

window.T = { ready: true, all, slowOpen, afterTap, pressed, speed, setPolish, M };
`;

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
