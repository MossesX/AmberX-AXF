/**
 * lib-polish, lists and rows, grids, cards, tiles and photo pieces (lists.ts): the test.
 *
 *   npx -y tsx framework/libs/polish/lists-polish.test.ts
 *
 * On a stand-in page (just what the pieces touch: elements that can be found, measured, animated and listened on):
 *
 *   the stagger     a list seen for the first time comes in one row after another, only its first screenful, on a
 *                   phone and on a wide screen
 *   a live update   draws the list again (every row made again) and replays nothing; scrolling starts nothing
 *   a second draw   right after the first never cuts an entrance short: a move in flight goes on, on the row made again
 *   a change        an added row pops in and glows as new, rows that moved glide, the rows under a removed one glide
 *                   up; a page that takes a row out itself fades it out first
 *   a tap           a row is tappable during its entrance: nothing is taken from the pointer, the tap ends its move
 *   depth           cards and raised cards carry their layers; a tile lifts, sinks and presses; a photo has its frame
 *   glow            picked, focused, running and new show their glow, and take it off again
 *   colour          an accent or status colour as a background gets the text colour that is easy to read on it
 *   loading         a loading list shows row shimmers of the real size in the list's own element and nothing jumps
 *                   on arrival; a fast load shows none; a long one says what it is doing
 *   a picture       sharpens in from its small blurred copy, in its frame, at its final size
 *   empty, error    empty shows its text and the add button; error shows what happened and Try again; an app that
 *                   says nothing gets the usual words, never blank space
 *   removed         the signal is sent with userCaused true only when he removed the row he pressed, false when a
 *                   live update took it, and not at all for a filter
 *   less, off       less motion turns every move into a short fade; motion off measures nothing and moves nothing
 *   every skin      every shipped skin, light and dark: the tokens the pieces read are there, text on colour reads
 *   nothing its own this file's pieces hold no keyframes, times, colours or sounds
 *   quick to find   the pieces' stylesheet written so a browser finds every rule by a class, an attribute or a tag
 *                   (quick-css.ts): the same rules, the same weight, the same declarations
 *
 * The real page is walked by apps/devconsole/lists-polish.clickthrough.test.ts (every skin, light and dark, a phone
 * and a wide screen, less motion, all off, the speed numbers).
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { POLISH_MAX_MS, getPiece, onSignal, pieceProblems, polishCss, polishVars, setPolish, type PolishSignal } from './index';
import { STAGGER_ROWS, resetMotion, setMotionEnv, type MotionAnim, type MotionStep, type MotionTiming } from './motion';
import { READABLE_MIN, readableInk } from './depth';
import { LOADING_DELAY_MS, LOADING_LONG_MS, TRY_AGAIN as TRY_AGAIN_LABEL, type LoadingTimers } from './loading';
import {
  LIST_ATTR, LIST_DEFAULTS, LIST_DEPTH_PIECES, OWN_SHAPE_PIECE, PHOTO_PIECE, ROW_ATTR, ROW_GLOW_PIECE, TILE_PRESS_ATTR, TILE_PRESS_SELECTOR, TRY_AGAIN, WEAR_CLASSES,
  createLists, dress, lineBone as lineBoneOf, listEmpty as listEmptyOf, listError as listErrorOf, listLoading as listLoadingOf, loadList, loadingGroup as loadingGroupOf, loadingIn, markList, markRow,
  photo as photoOf, removeRow, sayIn, startLists, wear, wearing,
} from './lists';
import { QUIET_LAYER, quickCss, quickSelector, weightOf } from './quick-css';
import { shellLook, type LookAssets } from '../../core/amberx-look';

/* ------------------------------------------------------------------ a stand-in page */

type Fn = (e?: unknown) => void;
class Anim implements MotionAnim {
  cancelled = false;
  currentTime: unknown = 0;
  playState = 'running';
  onfinish: ((...args: never[]) => unknown) | null = null;
  effect: { getKeyframes(): unknown[]; getTiming(): Record<string, unknown> };
  constructor(public el: El, public steps: MotionStep[], public timing: MotionTiming) { this.effect = { getKeyframes: () => steps, getTiming: () => ({ ...timing }) }; }
  cancel() { this.cancelled = true; this.playState = 'idle'; }
  end() { this.playState = 'finished'; this.onfinish?.(); }
}
const ALL: Anim[] = [];
class El {
  tag: string;
  kids: El[] = [];
  parentNode: El | null = null;
  attrs: Record<string, string> = {};
  css: Record<string, string> = {};
  classes = new Set<string>();
  textContent: string | null = null;
  rect = { x: 0, y: 0, width: 300, height: 40 };
  anims: Anim[] = [];
  heard = new Map<string, Set<Fn>>();
  src?: string; alt?: string; complete?: boolean; naturalWidth?: number; type?: string;
  constructor(tag = 'div') { this.tag = tag; }
  get className() { return [...this.classes].join(' '); }
  set className(v: string) { this.classes = new Set(v.split(/\s+/).filter(Boolean)); }
  classList = { add: (...n: string[]) => { for (const c of n) this.classes.add(c); }, remove: (...n: string[]) => { for (const c of n) this.classes.delete(c); } };
  style = { setProperty: (n: string, v: string) => { this.css[n] = v; }, removeProperty: (n: string) => { delete this.css[n]; }, getPropertyValue: (n: string) => this.css[n] ?? '' };
  setAttribute(n: string, v: string) { this.attrs[n] = String(v); }
  getAttribute(n: string) { return n in this.attrs ? this.attrs[n]! : null; }
  removeAttribute(n: string) { delete this.attrs[n]; }
  append(...nodes: unknown[]) { for (const n of nodes) if (n instanceof El) { n.parentNode = this; this.kids.push(n); } }
  replaceChildren(...nodes: unknown[]) { for (const k of this.kids) k.parentNode = null; this.kids = []; this.append(...nodes); }
  get firstChild(): El | null { return this.kids[0] ?? null; }
  get firstElementChild(): El | null { return this.kids[0] ?? null; }
  get nextElementSibling(): El | null { const s: El[] = this.parentNode?.kids ?? []; return s[s.indexOf(this) + 1] ?? null; }
  getBoundingClientRect() { return { left: this.rect.x, top: this.rect.y, width: this.rect.width, height: this.rect.height }; }
  animate(steps: MotionStep[], timing: MotionTiming) { const a = new Anim(this, steps, timing); this.anims.push(a); ALL.push(a); return a; }
  getAnimations() { return this.anims.filter((a) => !a.cancelled && a.playState === 'running'); }
  addEventListener(type: string, fn: Fn) { (this.heard.get(type) ?? this.heard.set(type, new Set()).get(type)!).add(fn); }
  removeEventListener(type: string, fn: Fn) { this.heard.get(type)?.delete(fn); }
  fire(type: string, e: Record<string, unknown> = {}) { const ev = { type, target: this, ...e }; for (const fn of [...(this.heard.get(type) ?? [])]) fn(ev); return ev; }
  matches(sel: string): boolean {
    return sel.split(',').map((s) => s.trim()).some((s) => {
      const attr = /^\[([a-z-]+)\]$/.exec(s);
      if (attr) return attr[1]! in this.attrs;
      const has = /^\[([a-z-]+)~='([^']+)'\]$/.exec(s);
      if (has) return (this.attrs[has[1]!] ?? '').split(' ').includes(has[2]!);
      return s.startsWith('.') && this.classes.has(s.slice(1));
    });
  }
  closest(sel: string): El | null { for (let n: El | null = this; n; n = n.parentNode) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel: string): El[] { const out: El[] = []; const walk = (n: El) => { for (const k of n.kids) { if (k.matches(sel)) out.push(k); walk(k); } }; walk(this); return out; }
  live() { return this.anims.filter((a) => !a.cancelled && a.playState === 'running'); }
  text(): string { return [this.textContent ?? '', ...this.kids.map((k) => k.text())].join(' ').trim(); }
}
const doc = { createElement: (tag: string) => new El(tag) };
/** What the pieces make on the stand-in page are its own elements. */
const made = <A extends unknown[]>(fn: (...a: A) => unknown) => (...a: A): El => fn(...a) as El;
const lineBone = made(lineBoneOf);
const listEmpty = made(listEmptyOf);
const listError = made(listErrorOf);
const listLoading = made(listLoadingOf);
const loadingGroup = made(loadingGroupOf);
const photo = made(photoOf);

async function main(): Promise<void> {
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const url = await import('node:' + 'url');
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const proc = (globalThis as any).process;
const here = path.dirname(url.fileURLToPath(import.meta.url));
const fw = path.join(here, '..', '..');

let failed = 0;
let passed = 0;
function check(what: string, ok: unknown, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}
const throws = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); } };

const page = { vars: { ...polishVars(null, 'dark') } as Record<string, string>, rootAttrs: {} as Record<string, string>, reduced: { matches: false }, height: 800, frames: [] as Array<(t: number) => void> };
setMotionEnv({
  computed: (el) => ({ getPropertyValue: (name: string) => (name === 'transform' ? (el as unknown as El).css.transform ?? 'none' : page.vars[name] ?? '') }),
  reducedQuery: () => page.reduced,
  rootAttr: (name) => page.rootAttrs[name] ?? null,
  raf: (fn) => { page.frames.push(fn); },
  viewportHeight: () => page.height,
  currentEvent: () => undefined,
});
const endAll = () => { for (const a of ALL.splice(0)) if (!a.cancelled && a.playState === 'running') a.end(); for (let i = 0; i < 20 && page.frames.length; i += 1) { const due = page.frames.splice(0); for (const fn of due) fn(i * 16); } };
const fresh = () => { endAll(); ALL.length = 0; page.rootAttrs = {}; page.vars = { ...polishVars(null, 'dark') }; page.height = 800; page.reduced.matches = false; resetMotion(); setPolish({ level: 'middle', motion: true, glow: true, sounds: true }, null); };
const propsOf = (anims: Anim[]) => [...new Set(anims.flatMap((a) => a.steps.flatMap((s) => Object.keys(s))))].filter((k) => k !== 'offset').sort();

/** A page with one list: `draw(ids)` makes every row again (as a page that redraws does), 40 high, one under the other. */
function listPage(scope = 'gallery/grid:media') {
  const root = new El('main');
  let host = new El('tbody');
  const draw = (ids: string[], o: { top?: number } = {}) => {
    host = markList(new El('tbody'), scope);
    ids.forEach((id, i) => { const row = markRow(new El('tr'), id); row.rect = { x: 0, y: (o.top ?? 0) + i * 40, width: 300, height: 40 }; host.append(row); });
    root.replaceChildren(host);
    return host;
  };
  const row = (id: string) => host.kids.find((r) => r.attrs[ROW_ATTR] === id)!;
  return { root, draw, row, rows: () => host.kids };
}
const ids = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `m${from + i}`);

/* ================================================================== the stagger: only the first screenful, once */

for (const size of [{ name: 'a phone', height: 844 }, { name: 'a wide screen', height: 1080 }]) {
  fresh();
  page.height = size.height;
  const lists = createLists({ viewportHeight: () => page.height });
  const p = listPage();
  lists.before(p.root);
  p.draw(ids(200));
  const r = lists.after(p.root);
  const moving = p.rows().filter((x) => x.live().length);
  const onScreen = Math.ceil(size.height / 40);
  check(`[${size.name}] a list seen for the first time comes in (motion.list-in)`, r.entered.length === 1 && r.moves.length === 1 && r.moves[0]!.piece === 'motion.list-in' && r.moves[0]!.mode === 'full');
  check(`[${size.name}] only the first screenful staggers: ${moving.length} of 200 rows move, none of them under the fold`, moving.length > 0 && moving.length <= onScreen && moving.every((x) => x.rect.y < size.height), moving.length);
  const waits = moving.map((x) => x.anims[0]!.timing.delay);
  check(`[${size.name}] one row after another: each waits a little longer than the one before, for the first ${STAGGER_ROWS} rows at most, and never past the cap`, waits[1]! > waits[0]! && waits.every((w, i) => i === 0 || w >= waits[i - 1]!) && new Set(waits).size > 3 && new Set(waits).size <= STAGGER_ROWS, waits.slice(0, 14));
  check(`[${size.name}] nothing runs longer than about a third of a second, its wait included`, moving.every((x) => x.anims[0]!.timing.duration + x.anims[0]!.timing.delay <= POLISH_MAX_MS));
  check(`[${size.name}] only place, scale and see-through move`, JSON.stringify(propsOf(ALL)) === JSON.stringify(['opacity', 'transform']), propsOf(ALL));
  // a row is tappable during its entrance: the move only listens, and the tap ends it in its final state
  const tapped = moving[1]!;
  let prevented = false;
  tapped.fire('pointerdown', { preventDefault: () => { prevented = true; }, stopPropagation: () => { prevented = true; } });
  check(`[${size.name}] a row is tappable during its entrance: the tap is not taken, and it ends the row's move at once`, !prevented && tapped.live().length === 0 && !('pointer-events' in tapped.css) && tapped.classes.size === 0);
  endAll();
  // a live update: every row is made again, nothing moves
  lists.before(p.root);
  p.draw(ids(200));
  const again = lists.after(p.root);
  check(`[${size.name}] a live update does not replay the entrance`, again.entered.length === 0 && again.moves.length === 0 && ALL.length === 0, [again.entered, ALL.length]);
  // scrolling: the rows he scrolls to are drawn where they are, nothing starts
  lists.before(p.root);
  p.draw(ids(200), { top: -4000 });
  lists.after(p.root);
  lists.before(p.root);
  p.draw(ids(200), { top: -4000 });
  const scrolled = lists.after(p.root);
  check(`[${size.name}] rows he scrolls to just are there: scrolling starts no entrance`, scrolled.moves.length === 0 && p.rows().every((x) => x.anims.every((a) => !a.steps.some((s) => String(s.opacity ?? '') === '0'))), ALL.length);
}

/* ================================================================== a second draw right after the first */

{
  fresh();
  const lists = createLists({ viewportHeight: () => page.height });
  const p = listPage();
  lists.change(p.root, () => p.draw(ids(30)));
  const first = p.rows().slice(0, 5).map((x) => x.live()[0]!);
  for (const a of first) a.currentTime = 40;
  lists.before(p.root);
  p.draw(ids(30));
  const r = lists.after(p.root);
  const carried = p.rows().slice(0, 5).map((x) => x.anims[0]);
  check('a second draw right after the first does not cut the entrance short: the moves in flight go on, on the rows made again', carried.every((a, i) => a && a.steps === first[i]!.steps && a.currentTime === 40 && a.timing.delay === first[i]!.timing.delay), carried.map((a) => a?.currentTime));
  check('and starts no entrance and no glide of its own', r.entered.length === 0 && r.moves.length === 0);
  carried[0]!.end();
  check('a carried move lets go of the row when it is over', carried[0]!.cancelled);
  endAll();
}

/* ================================================================== with the page's frame: one look per frame */

{
  fresh();
  const frames: Array<() => void> = [];
  const told: string[] = [];
  const lists = createLists({ viewportHeight: () => page.height, frame: (fn) => { frames.push(fn); }, onSettled: (r) => told.push(`${r.entered.length}/${r.added.length}/${r.removed.length}/${r.moves.length}`) });
  const p = listPage();
  let measured = 0;
  const count = () => { for (const row of p.rows()) { const real = row.getBoundingClientRect.bind(row); row.getBoundingClientRect = () => { measured += 1; return real(); }; } };
  // two draws before a frame: looked at once, as one change
  lists.before(p.root); p.draw(ids(20)); count(); lists.after(p.root);
  lists.before(p.root); p.draw(ids(20)); count(); const r = lists.after(p.root);
  check('with the page\'s frame a draw is not looked at on the spot: nothing is measured and nothing moves until the frame', r.moves.length === 0 && measured === 0 && ALL.length === 0 && frames.length === 1, [measured, ALL.length, frames.length]);
  frames.splice(0).forEach((fn) => fn());
  check('at the frame the two draws are one change: the list comes in once', told.join() === '1/0/0/1' && p.rows().slice(0, 5).every((x) => x.live().length === 1), told);
  endAll();
  // a draw that changes no row reads nothing of the page's layout
  measured = 0;
  lists.before(p.root); p.draw(ids(20)); count(); lists.after(p.root);
  frames.splice(0).forEach((fn) => fn());
  lists.before(p.root); p.draw(ids(20)); count(); lists.after(p.root);
  frames.splice(0).forEach((fn) => fn());
  measured = 0;
  lists.before(p.root); p.draw(ids(20)); count(); lists.after(p.root);
  frames.splice(0).forEach((fn) => fn());
  check('a draw that changed no row measures no row at all, before or after: it costs what it did before', measured === 0 && ALL.length === 0, measured);
  // a change uses where the rows were at the last frame, and his press among the waiting draws counts
  lists.touched('gallery/grid:media', 'm2');
  lists.before(p.root); p.draw(ids(20).filter((x) => x !== 'm2')); lists.after(p.root, { byHim: true });
  lists.before(p.root); p.draw(ids(20).filter((x) => x !== 'm2')); lists.after(p.root);
  const heard: PolishSignal[] = [];
  const off = onSignal((s) => heard.push(s));
  frames.splice(0).forEach((fn) => fn());
  check('a removal drawn twice before the frame is one removal, his own: the rows under it glide, removed is sent once', heard.length === 1 && heard[0]!.userCaused === true && p.row('m3').live().length === 1 && /translate\(0px, 40px\)/.test(String(p.row('m3').anims[0]!.steps[0]!.transform)), [heard.length, p.row('m3').anims.length]);
  off();
  endAll();
  // he scrolled: where the rows were is measured again at the next draw
  frames.splice(0).forEach((fn) => fn());
  lists.before(p.root); p.draw(ids(20).filter((x) => x !== 'm2')); lists.after(p.root); frames.splice(0).forEach((fn) => fn());
  lists.before(p.root); p.draw(ids(20).filter((x) => x !== 'm2')); lists.after(p.root); frames.splice(0).forEach((fn) => fn());
  count(); measured = 0;
  lists.scrolled();
  lists.before(p.root);
  check('after he scrolled, the next draw measures the rows where they are now', measured > 0, measured);
  p.draw(ids(20).filter((x) => x !== 'm2')); lists.after(p.root); frames.splice(0).forEach((fn) => fn());
  endAll();
}

/* ================================================================== added, moved, removed */

{
  fresh();
  const lists = createLists({ viewportHeight: () => page.height });
  const p = listPage();
  lists.change(p.root, () => p.draw(ids(10)));
  endAll();
  // added at the top: it pops, the others glide down
  const r = lists.change(p.root, () => p.draw(['m11', ...ids(10)]), { byHim: true });
  const added = p.row('m11');
  const below = p.row('m3');
  check('an added row pops in (motion.row-add), once', r.added.join() === 'gallery/grid:media/m11' && added.live().length === 1 && added.anims[0]!.steps.some((s) => /scale/.test(String(s.transform ?? ''))), [r.added, added.anims.length]);
  check('and glows as what is new', (added.attrs['data-fx-glow'] ?? '').split(' ').includes('new'));
  check('the rows it pushed glide from where they were (motion.row-move)', below.live().length === 1 && /translate\(0px, -40px\)/.test(String(below.anims[0]!.steps[0]!.transform)), below.anims[0]?.steps);
  check('the change stays inside the cap and cheap', ALL.every((a) => a.timing.duration + a.timing.delay <= POLISH_MAX_MS) && JSON.stringify(propsOf(ALL)) === JSON.stringify(['opacity', 'transform']));
  endAll();
  // a live draw: the added row stays new until his next press draws the page, and nothing moves
  const live = lists.change(p.root, () => p.draw(['m11', ...ids(10)]));
  check('a live draw after it moves nothing, and the new row still glows as new', live.moves.length === 0 && (p.row('m11').attrs['data-fx-glow'] ?? '').includes('new'));
  const pressed = lists.change(p.root, () => p.draw(['m11', ...ids(10)]), { byHim: true });
  check('his next press: it is new no longer', pressed.moves.length === 0 && !('data-fx-glow' in p.row('m11').attrs));
  // moved: the last goes first
  lists.change(p.root, () => p.draw(['m10', 'm11', ...ids(9)]));
  check('rows that moved glide to their new place', p.row('m10').live().length === 1 && /translate\(0px, 400px\)/.test(String(p.row('m10').anims[0]!.steps[0]!.transform)) && p.row('m11').live().length === 1, p.row('m10').anims[0]?.steps);
  endAll();
  // removed: the rows under it glide up
  const gone = lists.change(p.root, () => p.draw(['m10', ...ids(9)]), { byHim: true });
  check('a removed row is told, and the rows under it glide up into its place', gone.removed.join() === 'gallery/grid:media/m11' && p.row('m1').live().length === 1 && /translate\(0px, 40px\)/.test(String(p.row('m1').anims[0]!.steps[0]!.transform)) && p.row('m10').live().length === 0, [gone.removed, p.row('m1').anims[0]?.steps]);
  endAll();
  // a page that takes a row out itself: it fades out first, then is taken out
  const heard: PolishSignal[] = [];
  const off = onSignal((s) => heard.push(s));
  let taken = false;
  const m = removeRow(p.row('m5') as never, { userCaused: true, then: () => { taken = true; } });
  check('removeRow fades the row out first (motion.row-remove) and says removed, his own', m.piece === 'motion.row-remove' && m.running && !taken && heard.length === 1 && heard[0]!.kind === 'removed' && heard[0]!.userCaused === true);
  endAll();
  check('then it is taken out', taken);
  off();
}

/* ================================================================== the removed signal */

{
  fresh();
  const heard: PolishSignal[] = [];
  const off = onSignal((s) => heard.push(s));
  const lists = createLists({ viewportHeight: () => page.height });
  const p = listPage();
  lists.change(p.root, () => p.draw(ids(8)));
  endAll();
  // he pressed row m3 (its Remove), and his press's draw has it no more
  lists.touched('gallery/grid:media', 'm3');
  const his = lists.change(p.root, () => p.draw(ids(8).filter((x) => x !== 'm3')), { byHim: true });
  check('he removed the row he pressed: removed is sent with userCaused true', his.signalled === true && heard.length === 1 && heard[0]!.kind === 'removed' && heard[0]!.userCaused === true, heard);
  check('and that row is forgotten as the one he pressed', lists.lastTouched === '');
  endAll();
  // a live update takes a row away
  const live = lists.change(p.root, () => p.draw(ids(8).filter((x) => x !== 'm3' && x !== 'm6')));
  check('a live update took a row: removed is sent with userCaused false', live.signalled === false && heard.length === 2 && heard[1]!.userCaused === false, heard);
  endAll();
  // a filter he asked for: rows leave, he pressed none of them
  lists.touched('gallery/grid:media', 'm1');
  const filter = lists.change(p.root, () => p.draw(['m1', 'm2']), { byHim: true });
  check('a filter he asked for is no removal: nothing is sent', filter.removed.length > 0 && filter.signalled === null && heard.length === 2);
  endAll();
  // a live update that swaps rows (one out, one in) is another list, not a removal
  const swap = lists.change(p.root, () => p.draw(['m1', 'm9']));
  check('a live update that brings a row as it takes one is no removal', swap.signalled === null && heard.length === 2);
  endAll();
  // a list that leaves the page (its window closed) removed nothing
  const closed = lists.change(p.root, () => p.root.replaceChildren());
  check('a list that is gone with its window removed nothing', closed.removed.length === 0 && heard.length === 2);
  off();
}

/* ================================================================== less motion, motion off */

{
  fresh();
  page.reduced.matches = true;
  const lists = createLists({ viewportHeight: () => page.height });
  const p = listPage();
  lists.change(p.root, () => p.draw(ids(30)));
  check('less motion: the list fades in shortly, all rows at once, nothing travels', ALL.length > 0 && JSON.stringify(propsOf(ALL)) === JSON.stringify(['opacity']) && ALL.every((a) => a.timing.delay === 0 && a.timing.duration <= POLISH_MAX_MS), propsOf(ALL));
  endAll();
  lists.change(p.root, () => p.draw(['m31', ...ids(30)]));
  check('less motion: an added row and the rows it pushed fade, nothing glides', ALL.length > 0 && JSON.stringify(propsOf(ALL)) === JSON.stringify(['opacity']), propsOf(ALL));

  fresh();
  setPolish({ motion: false }, null);
  const off = createLists({ viewportHeight: () => page.height });
  const q = listPage();
  let measured = 0;
  const count = (root: El) => { for (const row of root.querySelectorAll(`[${ROW_ATTR}]`)) { const real = row.getBoundingClientRect.bind(row); row.getBoundingClientRect = () => { measured += 1; return real(); }; } };
  off.change(q.root, () => { q.draw(ids(30)); count(q.root); });
  off.before(q.root);
  q.draw(['m31', ...ids(30)]); count(q.root);
  const r = off.after(q.root);
  check('motion off: nothing moves, and a draw measures no row at all (it costs what it did before)', ALL.length === 0 && measured === 0 && r.added.length === 1, [ALL.length, measured]);
  // the page's own stamp (another copy of the library set it) counts too
  fresh();
  (globalThis as { document?: unknown }).document = { documentElement: { getAttribute: (n: string) => (n === 'data-fx-polish-motion' ? 'off' : null) } };
  page.rootAttrs['data-fx-polish-motion'] = 'off';
  const stamped = createLists({ viewportHeight: () => page.height });
  const s = listPage();
  measured = 0;
  stamped.before(s.root); s.draw(ids(5)); count(s.root); stamped.after(s.root);
  stamped.before(s.root);
  check('motion off stamped on the page: nothing is measured either', measured === 0);
  delete (globalThis as { document?: unknown }).document;
  setPolish({ motion: true }, null);
}

/* ================================================================== depth and glow: what a thing wears */

{
  fresh();
  const has = (el: El, ...c: string[]) => c.every((x) => el.classes.has(x));
  const card = wear(new El(), 'card');
  const raised = wear(new El(), 'card', { raised: true });
  check('a card carries the card layer, a raised card the raised layer', has(card, 'axf-depth-card') && !card.classes.has('axf-depth-raised') && has(raised, 'axf-depth-raised') && !raised.classes.has('axf-depth-card'));
  check('the frame of a list and of a grid is the card layer, and does not lift', has(wear(new El(), 'list'), 'axf-depth-card') && !wear(new El(), 'grid').classes.has('axf-depth-lift'));
  const tile = wear(new El('button'), 'tile');
  check('a tile: the card layer, lifts under the pointer, sinks when pressed, presses in and springs back, glows with the keyboard on it', has(tile, 'axf-depth-card', 'axf-depth-lift', 'axf-depth-sink', 'axf-glow-focus') && TILE_PRESS_ATTR in tile.attrs && tile.matches(TILE_PRESS_SELECTOR));
  const icon = wear(new El('button'), 'tile', { layer: false });
  check('a tile with no layer of its own (an icon on the wallpaper) still lifts, sinks and presses', !icon.classes.has('axf-depth-card') && has(icon, 'axf-depth-lift', 'axf-depth-sink') && TILE_PRESS_ATTR in icon.attrs);
  const row = wear(new El('tr'), 'row', { picked: true, running: true, fresh: true });
  check('a row has no layer of its own and shows the glow of what is picked, running and new', !row.classes.has('axf-depth-card') && has(row, 'axf-glow-picked', 'axf-glow-running', 'axf-glow-new'));
  wear(row, 'row', { picked: true });
  check('what no longer holds comes off: a row that stopped running stops glowing', has(row, 'axf-glow-picked') && !row.classes.has('axf-glow-running') && !row.classes.has('axf-glow-new'));
  const focused = wear(new El(), 'card', { focused: true });
  check('what has the focus says so for the glow (and stops when it has not)', focused.attrs['data-fx-glow'] === 'focus' && !('data-fx-glow' in wear(focused, 'card')));
  check('wearing() is the same as a class list', wearing('card', { raised: true, picked: true }).join(' ') === 'axf-depth-raised axf-glow-picked' && throws(() => wearing('window' as never)) !== '');
  // every class it puts on is a class of a registered piece, with rules in the stylesheet
  const css = polishCss();
  check('every class a thing wears is a registered piece\'s, in the library\'s stylesheet', WEAR_CLASSES.every((c) => css.includes(`.${c}`)) && LIST_DEPTH_PIECES.every((n) => getPiece(n)) && ['glow.focus', 'glow.picked', 'glow.running', 'glow.new'].every((n) => getPiece(n)), WEAR_CLASSES.filter((c) => !css.includes(`.${c}`)));
  for (const layer of ['card', 'raised'] as const) check(`the ${layer} layer has its own background, edge light and shadow`, [`--fx-depth-${layer}-bg`, `--fx-depth-${layer}-edge`, `--fx-depth-${layer}-shadow`].every((t) => getPiece(`depth.${layer}`)!.css!.includes(`var(${t})`)));
  for (const glow of ['focus', 'picked', 'running', 'new'] as const) check(`the ${glow} glow reads its own strength and colour`, getPiece(`glow.${glow}`)!.css!.includes(`var(--fx-glow-${glow})`) && getPiece(`glow.${glow}`)!.css!.includes(`var(--fx-glow-${glow}-color)`));
  // a dresser: what a page drew wears its kind
  const root = new El('main');
  const a = new El('section'); a.className = 'fx-card';
  const b = new El('section'); b.className = 'fx-card'; b.setAttribute('data-on', '');
  const t = new El('button'); t.className = 'amberx-tile';
  root.append(a, b, t);
  const n = dress(root, [{ match: '.fx-card', kind: 'card', wear: (el) => ({ raised: el.getAttribute('data-on') !== null, picked: el.getAttribute('data-on') !== null }) }, { match: '.amberx-tile', kind: 'tile', wear: { layer: false } }]);
  check('dress: every card and tile a page drew wears its pieces (a picked one stands out and glows)', n === 3 && has(a, 'axf-depth-card') && has(b, 'axf-depth-raised', 'axf-glow-picked') && has(t, 'axf-depth-lift') && TILE_PRESS_ATTR in t.attrs);
  // a tile presses in under the finger and springs back, and nothing is taken from the tap
  const pageRoot = new El('html');
  pageRoot.append(tile);
  const stop = startLists(pageRoot);
  let stopped = false;
  pageRoot.fire('pointerdown', { target: tile, stopPropagation: () => { stopped = true; }, preventDefault: () => { stopped = true; } });
  const pressedIn = tile.live().length;
  pageRoot.fire('pointerup', { target: tile });
  check('a tile presses in under the finger and springs back (motion.press); the tap goes on to the tile', pressedIn === 1 && tile.anims.length === 2 && !stopped && tile.anims.every((x) => x.timing.duration <= POLISH_MAX_MS) && JSON.stringify(propsOf(tile.anims)) === JSON.stringify(['transform']), [pressedIn, tile.anims.length, propsOf(tile.anims)]);
  const plain = new El('button');
  pageRoot.append(plain);
  pageRoot.fire('pointerdown', { target: plain });
  check('only tiles are pressed here (a button is pressed by its own drawing code)', plain.anims.length === 0);
  stop();
  endAll();
}

/* ================================================================== every skin: the tokens, and text on colour */

{
  const skinsLib = JSON.parse(fs.readFileSync(path.join(fw, 'libs', 'skins', 'library.json'), 'utf8'));
  const assetFile = (type: string, id: string) => path.join(fw, 'assets', type, `${id}.json`);
  const assets: LookAssets = (type, id) => (id && fs.existsSync(assetFile(type, id)) ? JSON.parse(fs.readFileSync(assetFile(type, id), 'utf8')) : null);
  const presets: string[] = ['amberx-starter', ...skinsLib.skins.presets];
  const need = ['--fx-depth-card-bg', '--fx-depth-card-edge', '--fx-depth-card-shadow', '--fx-depth-raised-bg', '--fx-depth-raised-edge', '--fx-depth-raised-shadow', '--fx-depth-lift', '--fx-depth-sink',
    '--fx-glow-size', '--fx-glow-focus', '--fx-glow-picked', '--fx-glow-running', '--fx-glow-new', '--fx-glow-picked-color', '--fx-glow-running-color', '--fx-glow-new-color',
    '--fx-motion-short', '--fx-motion-medium', '--fx-motion-stagger', '--fx-skeleton-bg', '--fx-skeleton-shine-color', '--fx-skeleton-radius', '--fx-skeleton-delay', '--fx-skeleton-blur'];
  const wrong: string[] = [];
  let runs = 0;
  for (const id of presets) {
    const look = shellLook(assets, null, id);
    for (const side of ['light', 'dark'] as const) {
      const vars = { ...look.vars.base, ...look.vars[side] } as Record<string, string>;
      const missing = need.filter((t) => !vars[t]);
      if (missing.length) wrong.push(`${id} ${side}: no ${missing.join(', ')}`);
      for (const tone of ['accent', 'success', 'warning', 'danger', 'info'] as const) {
        const ink = readableInk(tone, vars);
        if (!(ink.ratio >= READABLE_MIN)) wrong.push(`${id} ${side}: text on ${tone} is ${ink.ratio}`);
        const el = wear(new El(), 'card', { tone, look: vars });
        if (!el.css['background-color'] || !el.css.color || el.attrs['data-axf-polish-tone'] !== tone) wrong.push(`${id} ${side}: a ${tone} card has no readable text colour`);
        wear(el, 'card');
        if ('background-color' in el.css || 'color' in el.css) wrong.push(`${id} ${side}: the ${tone} colour stays after it is taken off`);
      }
      for (const size of [844, 1080]) {
        fresh();
        page.vars = vars; page.height = size;
        const lists = createLists({ viewportHeight: () => page.height });
        const p = listPage();
        lists.change(p.root, () => p.draw(ids(60)));
        const stagger = parseFloat(vars['--fx-motion-stagger']!);
        const first = ALL.length;
        if (!first || ALL.some((a) => a.timing.duration + a.timing.delay > POLISH_MAX_MS)) wrong.push(`${id} ${side} ${size}: the entrance did not run inside the cap`);
        if (stagger > 0 && new Set(ALL.map((a) => a.timing.delay)).size < 2) wrong.push(`${id} ${side} ${size}: no stagger`);
        endAll();
        lists.change(p.root, () => p.draw(['m61', ...ids(60)]));
        if (!p.row('m61').anims.length || !p.row('m2').anims.length || ALL.some((a) => a.timing.duration + a.timing.delay > POLISH_MAX_MS)) wrong.push(`${id} ${side} ${size}: an added row did not pop, or the rest did not glide, inside the cap`);
        if (JSON.stringify(propsOf(ALL)) !== JSON.stringify(['opacity', 'transform'])) wrong.push(`${id} ${side} ${size}: ${propsOf(ALL).join(', ')}`);
        runs += 1;
      }
    }
  }
  check(`every shipped skin (${presets.length}), light and dark, a phone's height and a wide one (${runs} runs): the tokens are there, the list comes in and changes inside the cap, and text on an accent or status colour reads (${READABLE_MIN}:1)`, wrong.length === 0 && presets.length >= 20, wrong.slice(0, 10));
  fresh();
}

/* ================================================================== loading: the real size, only past the blink */

{
  const clock = { now: 0, due: [] as Array<{ at: number; fn: () => void; id: number }>, n: 0 };
  const timers: LoadingTimers = { set: (fn, ms) => { clock.n += 1; clock.due.push({ at: clock.now + ms, fn, id: clock.n }); return clock.n; }, clear: (h) => { clock.due = clock.due.filter((d) => d.id !== h); } };
  const pass = (ms: number) => { clock.now += ms; for (const d of clock.due.filter((x) => x.at <= clock.now).sort((a, b) => a.at - b.at)) { clock.due = clock.due.filter((x) => x !== d); d.fn(); } };
  const later = <T,>(): { promise: Promise<T>; give: (v: T) => void; fail: (e: Error) => void } => { let give!: (v: T) => void; let fail!: (e: Error) => void; const promise = new Promise<T>((a, b) => { give = a; fail = b; }); return { promise, give, fail }; };
  const rowsOf = (names: string[]) => names.map((n) => { const r = markRow(new El('li'), n); r.textContent = n; return r; });
  const size = { height: 'calc(var(--fx-row-h) * 1.5)' };

  // a slow load: the shapes hold the rows' place from the start, show past the blink, and the rows take their place
  fresh();
  const host = new El('ul');
  host.css.height = 'keeps';
  const lists = createLists({ viewportHeight: () => page.height });
  const slow = later<string[]>();
  const seen: string[] = [];
  const l = loadList(host, () => slow.promise, { doc, timers, scope: 'pictures', lists, count: 8, size, label: 'your pictures', doing: 'Reading your pictures from axHub', render: rowsOf, onState: (s) => seen.push(s) });
  await Promise.resolve();
  const wrap = host.kids[0]!;
  const shapes = wrap.kids;
  check('a loading list holds its rows\' place at once: 8 row shapes in the list\'s own element, not shown before the blink', host.attrs['aria-busy'] === 'true' && wrap.classes.has('axf-polish-loading') && wrap.attrs['data-axf-polish-loading'] === 'wait' && shapes.length === 8 && shapes.every((s) => s.classes.has('axf-polish-shape--row')), [wrap.attrs, shapes.length]);
  check('each shape is the real row\'s size (the caller\'s own token expression)', shapes.every((s) => s.css.height === size.height), shapes[0]!.css);
  check('it is named for a screen reader', wrap.attrs.role === 'status' && wrap.attrs['aria-label'] === 'Loading your pictures');
  pass(LOADING_DELAY_MS);
  check('past the blink the shimmer shows', wrap.attrs['data-axf-polish-loading'] === 'shimmer');
  pass(LOADING_LONG_MS);
  check('something that takes long says what it is doing', wrap.attrs['data-axf-polish-loading'] === 'long' && /Reading your pictures from axHub/.test(wrap.text()));
  slow.give(['Harbor', 'Pier', 'Lighthouse']);
  await l.done;
  check('on arrival the rows take the shapes\' place in the same element: nothing around the list moves', l.slot.state === 'ready' && host.kids.length === 3 && host.kids.every((k) => k.tag === 'li') && !('aria-busy' in host.attrs) && host.css.height === 'keeps' && host.attrs[LIST_ATTR] === 'pictures');
  check('and they come in one after another, once', host.kids.every((k) => k.anims.length === 1) && seen.join() === 'wait,shimmer,long,ready', seen);
  endAll();

  // a fast load: no shimmer was ever seen
  fresh();
  const quick = new El('ul');
  const states: string[] = [];
  const q = loadList(quick, () => Promise.resolve(['Harbor']), { doc, timers, render: rowsOf, onState: (s) => states.push(s) });
  await q.done;
  pass(LOADING_DELAY_MS + LOADING_LONG_MS);
  check('a fast load shows no shimmer: it went from waiting straight to the rows', states.join() === 'wait,ready' && !states.includes('shimmer') && quick.kids.length === 1 && quick.kids[0]!.tag === 'li', states);

  // an empty list: what goes there and the button to add it
  fresh();
  let addedOne = 0;
  const none = new El('ul');
  const e = loadList(none, () => Promise.resolve([] as string[]), { doc, timers, render: rowsOf, empty: { title: 'No pictures yet', text: 'Pictures you add show here.', addLabel: 'Add a picture', onAdd: () => { addedOne += 1; }, target: 'view:gallery/button:add' } });
  await e.done;
  const emptyBox = none.kids[0]!;
  const addButton = emptyBox.kids.find((k) => k.tag === 'button')!;
  addButton?.fire('click');
  check('an empty list says what goes there and has its button to add it', emptyBox.classes.has('axf-polish-empty') && /No pictures yet/.test(emptyBox.text()) && /Pictures you add show here\./.test(emptyBox.text()) && addButton.textContent === 'Add a picture' && addButton.attrs['data-axf-target'] === 'view:gallery/button:add' && addedOne === 1 && emptyBox.attrs.role === 'status', emptyBox.text());
  check('its button is the framework\'s own', addButton.classes.has('fx-btn'));

  // an error: what happened and Try again, which loads again
  fresh();
  let tries = 0;
  const bad = new El('ul');
  const f = loadList(bad, () => { tries += 1; return tries === 1 ? Promise.reject(new Error('axHub did not answer.')) : Promise.resolve(['Harbor']); }, { doc, timers, render: rowsOf, error: { title: 'The pictures could not be read' } });
  await f.done;
  const errorBox = bad.kids[0]!;
  const retry = errorBox.kids.find((k) => k.tag === 'button')!;
  check('an error says what happened and has Try again', errorBox.classes.has('axf-polish-error') && errorBox.attrs.role === 'alert' && /The pictures could not be read/.test(errorBox.text()) && /axHub did not answer\./.test(errorBox.text()) && retry.textContent === TRY_AGAIN && TRY_AGAIN === TRY_AGAIN_LABEL, errorBox.text());
  retry.fire('click');
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  check('Try again loads again, and the rows come', tries === 2 && bad.kids.length === 1 && bad.kids[0]!.tag === 'li');

  // an app that says nothing: the usual words, never blank space
  fresh();
  const silent = new El('ul');
  const s1 = loadList(silent, () => Promise.resolve([] as string[]), { doc, timers, render: rowsOf });
  await s1.done;
  check('an app that says nothing about its empty list gets the usual words, never blank space', silent.kids.length === 1 && silent.kids[0]!.text().includes(LIST_DEFAULTS.emptyTitle) && silent.kids[0]!.text().includes(LIST_DEFAULTS.emptyText), silent.kids[0]?.text());
  const silentBad = new El('ul');
  const s2 = loadList(silentBad, () => Promise.reject(new Error('')), { doc, timers, render: rowsOf });
  await s2.done;
  check('and about its error: what the usual words are, with Try again', silentBad.kids[0]!.text().includes(LIST_DEFAULTS.errorTitle) && silentBad.kids[0]!.kids.some((k) => k.textContent === TRY_AGAIN));
  check('listEmpty and listError with nothing said are the same words', listEmpty(doc).text().includes(LIST_DEFAULTS.emptyTitle) && listError(doc).text().includes(LIST_DEFAULTS.errorTitle) && listError(doc).attrs.role === 'alert');
  // the caller's own ready-made buttons (framework buttons that run its commands) instead of the library's
  const own = new El('button'); own.className = 'fx-btn fx-btn--primary'; own.textContent = 'Add a picture';
  const withOwn = listEmpty(doc, { title: 'No pictures yet', actions: [own] });
  check('an empty state takes the caller\'s own ready-made buttons', withOwn.kids.includes(own) && withOwn.kids.filter((k) => k.tag === 'button').length === 1 && !withOwn.text().includes(LIST_DEFAULTS.emptyText));
  // the shapes by themselves, for a page that draws its own list
  const six = listLoading(doc, {});
  const cards = listLoading(doc, { shape: 'card', count: 4, pictureRatio: '4 / 3' });
  const many = listLoading(doc, { count: 500 });
  check('listLoading: a screenful of row shapes by default, cards or pictures when asked, never more than a screenful', six.kids.length === LIST_DEFAULTS.rows && cards.kids.length === 4 && cards.kids[0]!.classes.has('axf-polish-shape--card') && many.kids.length < 100, [six.kids.length, cards.kids.length, many.kids.length]);
  // the caller's own loading row, in the exact shape of the real one
  const ownRow = new El('div'); const grey = new El('span'); grey.className = 'fx-skel'; ownRow.append(grey);
  loadingIn(ownRow, [grey]);
  const group = loadingGroup(doc, [ownRow], { label: 'the list', shown: true });
  const waiting = loadingGroup(doc, [loadingIn(new El('div'))]);
  check('a caller\'s own loading row becomes a shape of the shimmer, its grey shapes the library\'s bones', ownRow.classes.has('axf-polish-shape') && grey.classes.has('axf-polish-bone') && ownRow.attrs['aria-hidden'] === 'true');
  check('a group of them shows at once when the caller waited the blink itself, else waits the blink by itself', group.attrs['data-axf-polish-loading'] === 'shimmer' && group.attrs['aria-label'] === 'Loading the list' && !('data-axf-polish-loading' in waiting.attrs) && polishCss().includes('.axf-polish-loading:not([data-axf-polish-loading]) > .axf-polish-shape'));
  const bone = lineBone(doc, 'short');
  check('a bone that is a line of text is as tall as a line of the cell\'s own type (it holds a space, and no height of its own)', bone.textContent === ' ' && bone.classes.has('axf-polish-bone--text') && !/axf-polish-bone--text[^}]*height/.test(OWN_SHAPE_PIECE.css as string));
  // a page's own state block wears the library's look
  const box = new El('div'); const title = new El('p'); const text = new El('p'); box.append(title, text);
  sayIn(box, 'error', { title, text });
  check('a page\'s own state block wears the library\'s empty or error look', box.classes.has('axf-polish-error') && title.classes.has('axf-polish-error__title') && text.classes.has('axf-polish-error__text'));
}

/* ================================================================== a picture sharpens in */

{
  fresh();
  const frame = photo(doc, { src: '/big.jpg', thumb: 'data:image/jpeg;base64,AAAA', alt: 'Harbor at night', size: { ratio: '3 / 2' } });
  const pic = frame.kids[0]!;
  const small = pic.kids.find((k) => k.classes.has('axf-polish-picture__thumb'))!;
  const full = pic.kids.find((k) => k.classes.has('axf-polish-picture__full'))!;
  check('a photo is a picture in its frame: the card layer, lifts under the pointer', frame.classes.has('axf-polish-photo') && frame.classes.has('axf-depth-card') && frame.classes.has('axf-depth-lift') && pic.classes.has('axf-polish-picture'));
  check('it shows its small blurred copy at once, at its final size', pic.attrs['data-axf-polish-picture'] === 'blurred' && small.src === 'data:image/jpeg;base64,AAAA' && pic.css['aspect-ratio'] === '3 / 2' && full.alt === 'Harbor at night');
  full.fire('load');
  check('and sharpens in when the full picture has loaded', pic.attrs['data-axf-polish-picture'] === 'sharp' && /blur\(var\(--fx-skeleton-blur\)\)/.test(polishCss()));
  const bare = photo(doc, { src: '/big.jpg', alt: '', frame: false });
  check('with no small copy it shows the picture shimmer until then; with no frame it is the picture alone', bare.classes.has('axf-polish-picture') && bare.attrs['data-axf-polish-picture'] === 'shimmer');
  const picked = photo(doc, { src: '/big.jpg', alt: 'Pier', picked: true, pressable: false });
  check('a picked photo glows; one that cannot be pressed does not lift', picked.classes.has('axf-glow-picked') && !picked.classes.has('axf-depth-lift'));
}

/* ================================================================== nothing of its own */

{
  const own = [PHOTO_PIECE, OWN_SHAPE_PIECE, ROW_GLOW_PIECE];
  check('this file\'s own pieces are registered and pass the library\'s rules', own.every((p) => getPiece(p.name) && pieceProblems(p).length === 0));
  const text = fs.readFileSync(path.join(here, 'lists.ts'), 'utf8');
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  check('lists.ts writes no keyframes, times, colours or sounds of its own', !/@keyframes|registerKeyframes|\b\d+(?:\.\d+)?m?s\b|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|AudioContext|\.play\(/i.test(code), (code.match(/@keyframes|registerKeyframes|\b\d+(?:\.\d+)?m?s\b|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi) ?? []).slice(0, 5));
  check('its stylesheets set no length, time or colour: layout and tokens only', own.every((p) => !/\d(?:px|rem|em|ms|s)\b|#[0-9a-f]{3,8}\b|rgba?\(/i.test(String(p.css ?? ''))), own.map((p) => p.css));
  check('no var() has a fallback', own.every((p) => !/var\([^)]*,/.test(String(p.css ?? ''))));
  check('a name that is not a list kind is refused', throws(() => wear(new El(), 'menu' as never)) !== '');
  const twice = new El('main');
  const one = markList(new El('ul'), 'same'); const two = markList(new El('ul'), 'same');
  one.append(markRow(new El('li'), 'a')); two.append(markRow(new El('li'), 'a'));
  twice.append(one, two);
  const lists = createLists({ viewportHeight: () => page.height });
  fresh();
  const r = lists.change(twice, () => undefined);
  check('a name given to two lists on one page: the first has it, nothing breaks', r.entered.join() === 'same' && one.kids[0]!.anims.length === 1 && two.kids[0]!.anims.length === 0);
  lists.forget('same');
  endAll();
  const again = lists.change(twice, () => undefined);
  check('a forgotten list is seen for the first time again, and a row that has entered does not enter twice', again.entered.join() === 'same' && again.moves.length === 0);
}

/* ================================================================== the stylesheet, quick to find (quick-css.ts) */

{
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  check('a choice as the last part of a selector is written out, one selector per part', same(quickSelector(":root[x] :is(.a, [b='c']):hover::after"), [':root[x] .a:hover::after', ":root[x] [b='c']:hover::after"]) && same(quickSelector(':is(.a, .b)'), ['.a', '.b']));
  check('what stands before the last part is left as it is, a choice there too', same(quickSelector(':is(:root[x], :root [x]) .a'), [':is(:root[x], :root [x]) .a']));
  check('a selector a browser finds already is left alone', same(quickSelector('tr:is(.a, .b)'), ['tr:is(.a, .b)']) && same(quickSelector('.a:not(.b, .c)'), ['.a:not(.b, .c)']) && same(quickSelector('.a > *'), ['.a > *']));
  const evened = quickSelector(":is(.a:focus-visible, [b~='f'])");
  check('a lighter part says itself again, so every part weighs what the choice weighed', same(evened, ['.a:focus-visible', "[b~='f'][b]"]) && same(weightOf(evened[0]!), weightOf(evened[1]!)) && same(weightOf(":is(.a:focus-visible, [b~='f'])"), weightOf(evened[1]!)), evened);
  check('parts that differ by a tag or an id are left as the choice they were', same(quickSelector(':is(.a, b)'), [':is(.a, b)']) && same(quickSelector(':is(#a, .b)'), [':is(#a, .b)']));
  check('weights: classes, attributes and states count alike, :where() counts nothing, :not() its heaviest part', same(weightOf('.a.b[c]:hover'), [0, 4, 0]) && same(weightOf(':where(.a.b)'), [0, 0, 0]) && same(weightOf('a:not(.b, #c)::after'), [1, 0, 2]));
  const quiet = quickCss(':where(:is(.a, [b])) { position: relative; }');
  check('a rule that weighs nothing goes in a layer of its own as the plain selector (it still loses to everything outside)', quiet === `@layer ${QUIET_LAYER} { .a, [b] { position: relative; } }`, quiet);
  check('a rule that is only partly :where() stays as it is', quickCss(':where(.a) .b { color: red; }') === ':where(.a) .b { color: red; }');
  check('rules inside @media are done too; keyframes are left alone', quickCss('@media (hover: hover) { :is(.a, [b]):hover { opacity: 1; } }\n@keyframes axf-x{from{opacity:0}}') === '@media (hover: hover) { .a:hover, [b]:hover { opacity: 1; } }\n@keyframes axf-x{from{opacity:0}}');
  // the library's whole stylesheet
  const raw = polishCss();
  const quick = quickCss(raw);
  const bodies = (css: string) => [...css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!.trim()).filter(Boolean).sort();
  check('the whole stylesheet: every declaration is there as it was, once, and the braces balance', same(bodies(raw), bodies(quick)) && (quick.match(/\{/g) ?? []).length === (quick.match(/\}/g) ?? []).length && quickCss(quick) === quick, [bodies(raw).length, bodies(quick).length]);
  const lastPart = (t: string) => { let d = 0; let at = 0; for (let i = 0; i < t.length; i += 1) { const ch = t[i]!; if (ch === '(' || ch === '[') d += 1; if (ch === ')' || ch === ']') d -= 1; if (d === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) at = i + 1; } return t.slice(at); };
  const split = (list: string) => { const out: string[] = []; let d = 0; let cur = ''; for (const ch of list) { if (ch === '(' || ch === '[') d += 1; if (ch === ')' || ch === ']') d -= 1; if (ch === ',' && d === 0) { out.push(cur.trim()); cur = ''; } else cur += ch; } if (cur.trim()) out.push(cur.trim()); return out; };
  const selectors = (css: string) => [...css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/([^{}]+)\{/g)].map((m) => m[1]!.trim()).filter((x) => x && !x.startsWith('@')).flatMap(split);
  const unfound = (css: string) => selectors(css).map(lastPart).filter((l) => !/^[.[a-zA-Z#]/.test(l));
  check(`the whole stylesheet: a browser can find every rule by a class, an attribute or a tag (as written, ${unfound(raw).length} rules were tried against every element; now ${unfound(quick).length}, a picture's own children)`, unfound(raw).length > 50 && unfound(quick).length <= 1 && unfound(quick).every((l) => l === '*'), unfound(quick).slice(0, 4));
  check('no rule uses !important (the one thing a layer would turn around)', !/!important/.test(raw));
}

console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ polish lists, grids, cards, tiles and photo pieces: ${passed} checks`);
if (failed) proc.exit(1);
}

void main();
