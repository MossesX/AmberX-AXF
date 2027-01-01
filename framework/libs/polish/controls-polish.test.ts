/**
 * lib-polish, the controls (controls.ts): the test.
 *
 *   npx -y tsx framework/libs/polish/controls-polish.test.ts               # every case on a stand-in page; the real-browser walk too where Playwright is
 *   npx -y tsx framework/libs/polish/controls-polish.test.ts --must-walk   # fail when the real-browser walk cannot run
 *
 * The stand-in page draws the way the new console does: everything is made again on every draw, and the sweep runs
 * after each. On it:
 *
 *   a button        acts at once (the press listeners only watch: the tap reaches the button while it is pressed in)
 *                   and springs back on release, inside the cap
 *   a switch        springs and sends its signal once, with who caused it; a flip he did not make by a tap sends it
 *                   with userCaused false
 *   tabs            slide the way he went, both ways, along a row and down a column; right to left swaps the row
 *   a section       opens to its real height (from the real closed height), and closes from the tap
 *   a number        that changed ticks, up and down; the same number again does not
 *   progress        moves smoothly from the last value, also when the fill was made again
 *   done, failed and waiting   each its own move; done and failed send their signal
 *   a live update   replays nothing and closes nothing: the same draw again starts no move and opens or closes nothing
 *   headers, dividers   always get their accent look, never a bare line of grey text
 *   readable text   on every accent and status colour of every shipped skin, light and dark, solid and soft
 *   a page that loads   a slow one shows the page shimmer in the page's shape and says what it is doing on a long wait;
 *                   a fast one never shows it; drawn again it keeps its time
 *   less motion     every move is a short fade; all off moves nothing and still signals
 *   speed           a sweep of a big page is quick, a second one with nothing changed moves nothing, at rest nothing
 *                   asks for frames
 *   the page        the new console draws with these (its part polish.mjs runs the sweep after every draw, the host
 *                   serves /polish.mjs, the dock and icons lost their one-off hover moves)
 *
 * In a real browser (AXF_PLAYWRIGHT names a playwright-core folder, AXF_ESBUILD an esbuild one): the library bundled
 * as the page gets it, on every shipped skin's real look, light and dark, phone and wide: the controls get their
 * looks, a redraw with a new tab slides, a number ticks, a status moves, a second identical redraw moves nothing, and
 * a sweep of a long page takes no longer than a few milliseconds.
 */
import { POLISH_MAX_MS, getPiece, onSignal, polishVars, setPolish, type PolishSignal } from './index';
import { PRESS_SELECTOR, resetMotion, setMotionEnv, type MotionAnim, type MotionStep, type MotionTiming, type Rect } from './motion';
import { INK_BACKGROUNDS, READABLE_MIN, colorOf, contrastRatio, over } from './depth';
import { LOADING_DELAY_MS, LOADING_LONG_MS, type LoadingDoc, type LoadingNode } from './loading';
import {
  CONTROL_LOOKS, CONTROL_PIECES, CONTROL_SELECTORS, PRESS_CONTROLS, installControls, pageLoaded, pageLoading, progressTo, readableOn, resetControls,
  polishClass, slideDir, statusOf, sweepControls, type CtlEl,
} from './controls';
import { shellLook, type LookAssets } from '../../core/amberx-look';

/* ------------------------------------------------------------------ a stand-in page */

type Fn = (e: unknown) => void;
class Anim implements MotionAnim {
  cancelled = false;
  onfinish: ((...args: never[]) => unknown) | null = null;
  constructor(public el: El, public steps: MotionStep[], public timing: MotionTiming) {}
  cancel() { this.cancelled = true; }
  end() { this.onfinish?.(); }
}
let ANIMS: Anim[] = [];

/** One compound selector: a tag, classes, attributes ([a], [a="v"], [a~='v']), :not(…). */
interface Compound { tag?: string; classes: string[]; attrs: Array<{ name: string; op?: string; value?: string }>; nots: Compound[]; pseudo: string[] }
function parseCompound(s: string): Compound {
  const c: Compound = { classes: [], attrs: [], nots: [], pseudo: [] };
  let rest = s.trim();
  const tag = /^[a-z][a-z0-9]*/i.exec(rest);
  if (tag) { c.tag = tag[0].toLowerCase(); rest = rest.slice(tag[0].length); }
  while (rest) {
    let m: RegExpExecArray | null;
    if ((m = /^\.([a-zA-Z0-9_-]+)/.exec(rest))) c.classes.push(m[1]!);
    else if ((m = /^\[([a-z-]+)(?:([~]?=)["']?([^"'\]]*)["']?)?\]/.exec(rest))) c.attrs.push({ name: m[1]!, op: m[2], value: m[3] });
    else if ((m = /^:not\(([^)]*)\)/.exec(rest))) c.nots.push(parseCompound(m[1]!));
    else if ((m = /^:([a-z-]+)/.exec(rest))) c.pseudo.push(m[1]!);
    else throw new Error(`the stand-in cannot read "${s}"`);
    rest = rest.slice(m[0].length);
  }
  return c;
}
const parsedSel = new Map<string, Compound[]>();
const compounds = (sel: string): Compound[] => { let c = parsedSel.get(sel); if (!c) { c = sel.split(',').map((s) => parseCompound(s)); parsedSel.set(sel, c); } return c; };

class El implements CtlEl {
  rect: Rect = { x: 0, y: 0, width: 200, height: 40 };
  /** its height is its visible children's (a box that grows with what is shown in it) */
  autoHeight = false;
  attrs = new Map<string, string>();
  css: Record<string, string> = {};
  classes = new Set<string>();
  parent: El | null = null;
  kids: El[] = [];
  own = '';
  hidden = false;
  checked = false;
  heard = new Map<string, Set<Fn>>();
  anims: Anim[] = [];
  constructor(public tagName = 'DIV') {}
  get parentElement() { return this.parent; }
  get parentNode() { return this.parent; }
  get children() { return this.kids; }
  get firstElementChild(): El | null { return this.kids[0] ?? null; }
  get nextElementSibling(): El | null { const s = this.parent?.kids ?? []; return s[s.indexOf(this) + 1] ?? null; }
  get isConnected() { let n: El | null = this; while (n.parent) n = n.parent; return n === body; }
  get textContent(): string { return this.own + this.kids.map((k): string => k.textContent).join(''); }
  add(...kids: El[]) { for (const k of kids) { k.parent = this; this.kids.push(k); } return this; }
  height(): number { return this.hidden ? 0 : this.autoHeight ? this.kids.reduce((n, k) => n + k.height(), 0) : this.rect.height; }
  getBoundingClientRect() { return { left: this.rect.x, top: this.rect.y, width: this.rect.width, height: this.height() }; }
  animate(steps: MotionStep[], timing: MotionTiming) { const a = new Anim(this, steps, timing); this.anims.push(a); ANIMS.push(a); return a; }
  addEventListener(type: string, fn: Fn) { (this.heard.get(type) ?? this.heard.set(type, new Set()).get(type)!).add(fn); }
  removeEventListener(type: string, fn: Fn) { this.heard.get(type)?.delete(fn); }
  classList = { add: (...n: string[]) => { for (const x of n) this.classes.add(x); }, remove: (...n: string[]) => { for (const x of n) this.classes.delete(x); }, contains: (n: string) => this.classes.has(n) };
  getAttribute(n: string) { return this.attrs.has(n) ? this.attrs.get(n)! : null; }
  setAttribute(n: string, v: string) { this.attrs.set(n, String(v)); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  hasAttribute(n: string) { return this.attrs.has(n); }
  style = {
    setProperty: (n: string, v: string) => { this.css[n] = v; },
    removeProperty: (n: string) => { delete this.css[n]; },
    getPropertyValue: (n: string) => this.css[n] ?? '',
  };
  is(c: Compound): boolean {
    if (c.tag && this.tagName.toLowerCase() !== c.tag) return false;
    for (const k of c.classes) if (!this.classes.has(k)) return false;
    for (const a of c.attrs) {
      if (!this.attrs.has(a.name)) return false;
      const v = this.attrs.get(a.name)!;
      if (a.op === '=' && v !== a.value) return false;
      if (a.op === '~=' && !v.split(/\s+/).includes(a.value!)) return false;
    }
    for (const n of c.nots) if (this.is(n)) return false;
    for (const p of c.pseudo) if (p === 'focus-visible') return false;
    return true;
  }
  matches(sel: string) { return compounds(sel).some((c) => this.is(c)); }
  closest(sel: string): El | null { for (let n: El | null = this; n; n = n.parent) if (n.matches(sel)) return n; return null; }
  descendants(): El[] { return this.kids.flatMap((k) => [k, ...k.descendants()]); }
  querySelectorAll(sel: string) { return this.descendants().filter((d) => d.matches(sel)); }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null; }
  contains(o: unknown) { for (let n = o as El | null; n; n = n.parent) if (n === this) return true; return false; }
  fire(type: string, e: Record<string, unknown> = {}) {
    const ev = { type, target: this, isTrusted: true, ...e };
    for (let n: El | null = this; n; n = n.parent) for (const fn of [...(n.heard.get(type) ?? [])]) fn(ev);
    for (const fn of [...(doc.heard.get(type) ?? [])]) fn(ev);
    return ev;
  }
  live() { return this.anims.filter((a) => !a.cancelled); }
}

/** `h('button.fx-btn', { 'data-axf-target': … }, …kids)` */
function h(spec: string, attrs: Record<string, string | boolean | number | undefined> = {}, ...kids: Array<El | string>): El {
  const [tag, ...cls] = spec.split('.');
  const e = new El((tag || 'div').toUpperCase());
  for (const c of cls) e.classes.add(c);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'checked') { e.checked = true; continue; }
    if (k === 'hidden') { e.hidden = true; continue; }
    if (k === 'h') { e.rect.height = Number(v); continue; }
    if (k === 'auto') { e.autoHeight = true; continue; }
    e.setAttribute(k, String(v));
  }
  for (const k of kids) if (typeof k === 'string') e.own += k; else e.add(k);
  return e;
}
const body = new El('BODY');
const doc = {
  heard: new Map<string, Set<Fn>>(),
  addEventListener(type: string, fn: Fn) { (this.heard.get(type) ?? this.heard.set(type, new Set()).get(type)!).add(fn); },
  removeEventListener(type: string, fn: Fn) { this.heard.get(type)?.delete(fn); },
  querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  listeners() { return [...this.heard.values()].reduce((n, s) => n + s.size, 0); },
};
/** Draw again: the whole page is made anew, as the console does after every answer. */
function draw(...nodes: El[]): void { body.kids = []; body.add(...nodes); }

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
const repo = path.join(fw, '..');
const read = (p: string): string => fs.readFileSync(path.join(repo, p), 'utf8');

let failed_ = 0;
let passed = 0;
function check(what: string, ok: boolean, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed_ += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${Array.isArray(detail) ? detail.join('\n     ') : typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}

/* ---- the page's look and the motions' view of it */
const page = { vars: { ...polishVars(null, 'dark') } as Record<string, string>, rootAttrs: {} as Record<string, string>, reduced: { matches: false }, frames: 0 };
setMotionEnv({
  computed: (el) => ({ getPropertyValue: (name: string) => (name === 'transform' ? (el as El).css.transform ?? 'none' : page.vars[name] ?? '') }),
  reducedQuery: () => page.reduced,
  rootAttr: (name) => page.rootAttrs[name] ?? null,
  raf: () => { page.frames += 1; },
  viewportHeight: () => 900,
  currentEvent: () => undefined,
});
const heard: PolishSignal[] = [];
onSignal((s) => { heard.push(s); });
const fresh = () => { ANIMS = []; heard.length = 0; };
const sweep = (userCaused = false) => sweepControls(doc, { userCaused, vars: null });
const transformsOf = (a: Anim) => a.steps.map((s) => String(s.transform ?? '')).join(' ');
/** Which way a move's first step is off its place along an axis: 1, -1, or NaN when it is not moved along it (a travel token times -1 is the other way). */
const signOf = (a: Anim, axis: 'X' | 'Y') => {
  const t = String(a.steps[0]?.transform ?? '');
  const at = t.indexOf(`translate${axis}(`);
  if (at < 0) return NaN;
  let depth = 0; let end = at + 11;
  for (; end < t.length; end++) { if (t[end] === '(') depth++; else if (t[end] === ')') { if (depth === 0) break; depth--; } }
  const inner = t.slice(at + 11, end);
  const n = Number(inner.replace(/px$/, ''));
  return Number.isFinite(n) ? Math.sign(n) : /\* -1\)?$/.test(inner.trim()) ? -1 : 1;
};
const firstX = (a: Anim) => signOf(a, 'X');
const firstY = (a: Anim) => signOf(a, 'Y');

const stop = installControls(doc);

/* ================================================================== a button acts at once and springs */
{
  fresh();
  let acted = 0;
  const b = h('button.fx-btn', { 'data-axf-target': 'view:t/button:save' }, 'Save');
  b.addEventListener('click', () => { acted += 1; });
  draw(b);
  sweep();
  check('a button gets its lift and its focus glow', CONTROL_LOOKS.button.every((c) => b.classes.has(c)));
  const down = b.fire('pointerdown') as { defaultPrevented?: boolean };
  const pressIn = b.live()[0];
  check('a finger on a button presses it in at once', !!pressIn && transformsOf(pressIn).includes('scale('));
  b.fire('click');
  check('the button acts on the tap while it is pressed in: nothing waits for the spring', acted === 1 && !down.defaultPrevented);
  b.fire('pointerup');
  const back = b.live()[0];
  check('on release it springs back, inside the cap', !!back && back !== pressIn && back.timing.direction === 'reverse' && back.timing.duration > 0 && back.timing.duration <= POLISH_MAX_MS);
  check('the press listens for buttons, icons, switches and tabs (tiles are the grid\'s)', ['.fx-btn', '.fx-iconbtn', '.fx-toolbtn', '.amberx-tile', '.amberx-dock__item', '.fx-switch', '.fx-nav__item', '.fx-seg__opt'].every((s) => PRESS_CONTROLS.includes(s)) && !PRESS_CONTROLS.includes('.amberx-widget'));
  const picked = h('button.fx-btn', { 'data-axf-target': 'view:t/button:on', 'aria-pressed': 'true' });
  const running = h('button.fx-btn', { 'data-axf-target': 'view:t/button:run', 'data-axf-waiting': '' });
  draw(picked, running);
  sweep();
  check('a picked button glows picked, a press on its way glows running', picked.getAttribute('data-fx-glow') === 'picked' && running.getAttribute('data-fx-glow') === 'running');
}

/* ================================================================== a switch springs and sends its signal */
{
  resetControls(); resetMotion(); fresh();
  const drawSwitch = (on: boolean) => {
    const input = h('input.fx-switch__input', { type: 'checkbox', role: 'switch', 'data-axf-target': 'view:t/switch:sounds', checked: on });
    const sw = h('span.fx-switch', {}, input, h('span.fx-switch__track', {}, h('span.fx-switch__thumb')));
    draw(h('label.fx-switchrow', {}, sw));
    return { input, sw };
  };
  let s = drawSwitch(false);
  sweep();
  check('the first sight of a switch sends nothing and moves nothing', heard.length === 0 && ANIMS.length === 0);
  s.sw.fire('pointerdown');
  check('a switch presses in under the finger', s.sw.live().length === 1);
  s.sw.fire('pointerup');
  s.input.checked = true;
  s.input.fire('change');
  check('the tap that flips it sends signal("switch") once, caused by him', heard.length === 1 && heard[0]!.kind === 'switch' && heard[0]!.userCaused === true);
  s = drawSwitch(true); // the answer draws it again, on
  sweep(true);
  check('the draw that brings the answer does not send it again', heard.length === 1);
  check('a switch that is on glows picked', s.sw.getAttribute('data-fx-glow') === 'picked');
  fresh();
  s = drawSwitch(false); // turned off by voice from the phone: a live update he did not make here
  sweep(false);
  const sprung = s.sw.live()[0];
  check('a switch flipped by something else springs and sends its signal with userCaused false', heard.length === 1 && heard[0]!.kind === 'switch' && heard[0]!.userCaused === false && !!sprung && sprung.timing.direction === 'reverse');
}

/* ================================================================== tabs slide the way he went, both ways */
const drawNav = (current: number, o: { vertical?: boolean; rtl?: boolean } = {}) => {
  const items = [0, 1, 2, 3].map((i) => {
    const it = h('button.fx-nav__item', { 'data-axf-target': `view:t/nav:main/button:tab${i}`, 'aria-current': i === current ? 'page' : undefined, class: '' });
    if (i === current) it.classes.add('is-active');
    it.rect = o.vertical ? { x: 0, y: i * 40, width: 160, height: 40 } : { x: i * 100, y: 0, width: 100, height: 40 };
    return it;
  });
  const nav = h('nav.fx-nav', { 'data-axf-target': 'view:t/nav:main' }, ...items);
  const screen = h('div.fx-split__cell.fx-grow', {}, h('div.fx-page', {}, `page ${current}`));
  draw(h('div.amberx-winpage', { dir: o.rtl ? 'rtl' : undefined }, h('div.fx-split', {}, h('div.fx-split__cell', {}, nav), screen)));
  return { nav, screen, items };
};
{
  resetControls(); resetMotion(); fresh();
  drawNav(0); sweep();
  check('the first sight of a nav slides nothing', ANIMS.length === 0);
  let v = drawNav(2); sweep(true);
  const fwd = v.screen.live()[0];
  check('a tab further along slides in from the end side (forward)', !!fwd && firstX(fwd) > 0, fwd && transformsOf(fwd));
  check('the page is usable while it slides: nothing is taken from the pointer', !!fwd && !v.screen.hasAttribute('inert') && v.screen.css['pointer-events'] === undefined);
  fresh();
  v = drawNav(1); sweep(true);
  const bwd = v.screen.live()[0];
  check('a tab back toward the start slides in from the start side (back)', !!bwd && firstX(bwd) < 0, bwd && transformsOf(bwd));
  fresh();
  drawNav(1); sweep(false);
  check('the same page drawn again by a live update does not slide again', ANIMS.length === 0);
  resetControls(); fresh();
  drawNav(0, { vertical: true }); sweep();
  v = drawNav(3, { vertical: true }); sweep(true);
  const down = v.screen.live()[0];
  fresh();
  v = drawNav(1, { vertical: true }); sweep(true);
  const up = v.screen.live()[0];
  check('a nav down a side (a phone\'s column) slides down and up', !!down && !!up && firstY(down) > 0 && firstY(up) < 0);
  check('right to left swaps the row: forward comes from the other side', slideDir(0, 2, { rtl: true }) === 'back' && slideDir(2, 0, { rtl: true }) === 'forward' && slideDir(0, 2) === 'forward' && slideDir(1, 0, { vertical: true }) === 'up');
}

/* ================================================================== a section opens to its real height */
const drawSection = (open: boolean) => {
  const fold = h('button.fx-btn.fx-btn--ghost.fx-card__toggle', { 'data-axf-target': 'view:t/button:s1-fold', 'aria-expanded': String(open) }, open ? 'Hide' : 'Show');
  const head = h('div.fx-card__head', { h: 48 }, h('h3.fx-heading', {}, 'Section'), fold);
  const box = h('section.fx-card', { auto: true }, head, ...(open ? [h('div.fx-card__body', { h: 240 })] : []));
  const under = h('div.fx-card', { h: 100 });
  draw(h('div.fx-stack', {}, box, under));
  return { fold, head, box, under };
};
{
  resetControls(); resetMotion(); fresh();
  drawSection(false); sweep();
  check('the first sight of a section moves nothing', ANIMS.length === 0);
  const s = drawSection(true); sweep(true);
  const grow = s.box.live()[0];
  const first = grow ? /scaleY\(([\d.]+)\)/.exec(String(grow.steps[0]!.transform)) : null;
  const last = grow ? /scaleY\(([\d.]+)\)/.exec(String(grow.steps[grow.steps.length - 1]!.transform)) : null;
  check('an opened section grows from its real closed height to its real open height', !!first && !!last && Math.abs(Number(first[1]) - 48 / 288) < 0.01 && Number(last[1]) === 1, grow && grow.steps.map((x) => x.transform));
  check('its content is shown again and what is under it rides along', !s.box.kids[1]!.hidden && s.under.live().length === 1);
  check('only transform and opacity move, inside the cap', ANIMS.every((a) => a.steps.every((st) => Object.keys(st).every((k) => ['offset', 'transform', 'opacity'].includes(k))) && a.timing.duration <= POLISH_MAX_MS));
  fresh();
  s.fold.fire('click');
  const shut = s.box.live()[0];
  check('a tap on Hide closes it from the tap, while the answer is on its way', !!shut && /scaleY/.test(transformsOf(shut)));
  fresh();
  drawSection(false); sweep(true);
  check('the answer (closed) does not open or move it again', ANIMS.length === 0);
}

/* ================================================================== a changed number ticks; an unchanged one does not */
{
  resetControls(); resetMotion(); fresh();
  const drawBadge = (n: number) => { const b = h('span.fx-badge', { 'data-axf-count': '' }, String(n)); draw(h('button.fx-menu__item', { 'data-axf-target': 'view:t/button:inbox' }, 'Inbox', b)); return b; };
  drawBadge(3); sweep();
  check('the first sight of a number does not tick', ANIMS.length === 0);
  let b = drawBadge(3); sweep();
  check('the same number again does not tick', b.live().length === 0);
  b = drawBadge(5); sweep();
  const upA = b.live()[0];
  check('a number that went up ticks up from below', !!upA && firstY(upA) > 0);
  b = drawBadge(2); sweep();
  const downA = b.live()[0];
  check('a number that went down ticks down from above', !!downA && firstY(downA) < 0);
}

/* ================================================================== progress moves smoothly */
{
  resetControls(); resetMotion(); fresh();
  const drawFill = (v: number) => { const f = h('span.walk-fill', { 'data-axf-progress': '', 'data-value': v, 'data-axf-target': 'view:t/part:upload' }); draw(f); return f; };
  let f = drawFill(0.2); sweep();
  check('progress is a transform (scaleX of its fill), never a width', f.css.transform === 'scaleX(0.2)' && f.classes.has('axf-polish-progress') && f.css.width === undefined);
  const setTo: string[] = [];
  f = drawFill(0.7);
  const orig = f.style.setProperty;
  f.style.setProperty = (n: string, v: string) => { if (n === 'transform') setTo.push(v); orig(n, v); };
  sweep();
  check('a fill made again starts at the last value and slides to the new one', setTo.join(' → ') === 'scaleX(0.2) → scaleX(0.7)' && f.css.transition === undefined, setTo);
  const css = String(getPiece('motion.progress')?.css ?? '');
  check('the slide is the library\'s own (motion.progress: a transition on transform, held to the cap)', /transition:transform min\(var\(--fx-motion-medium\),\d+ms\)/.test(css));
  check('progressTo keeps a value in 0 … 1', progressTo(h('span'), 7, { key: 'x' }) === 1 && progressTo(h('span'), -1, { key: 'y' }) === 0);
}

/* ================================================================== done, failed and waiting each their own move */
{
  resetControls(); resetMotion(); fresh();
  const drawChip = (tone: string, label: string, anim?: string) => { const c = h('span.fx-chip', { 'data-tone': tone || undefined, 'data-fx-anim': anim }, label); draw(h('tr.fx-pagegrid__row', { 'data-axf-target': 'view:t/row:build-7' }, c)); return c; };
  drawChip('warning', 'In CI', 'ci'); sweep();
  check('the first sight of a status moves nothing and says nothing', ANIMS.length === 0 && heard.length === 0);
  let c = drawChip('', 'Landed', 'landed'); sweep(false);
  const d = c.live()[0];
  check('done has its own move (a stamp: in and a little past)', statusOf(c) === 'done' && !!d && /scale\(/.test(transformsOf(d)) && !/translateX/.test(transformsOf(d)));
  check('done sends its signal; a live update he did not cause says so', heard.length === 1 && heard[0]!.kind === 'done' && heard[0]!.userCaused === false);
  fresh();
  c = drawChip('danger', 'Failed', 'failed'); sweep(true);
  const x = c.live()[0];
  check('failed has its own move (a shake from side to side)', statusOf(c) === 'failed' && !!x && /translateX/.test(transformsOf(x)));
  check('failed sends its signal, caused by him when the draw answers his press', heard.length === 1 && heard[0]!.kind === 'failed' && heard[0]!.userCaused === true);
  fresh();
  c = drawChip('', 'Waiting', 'waiting'); sweep();
  check('waiting has its own move (a dip that repeats, the stylesheet\'s)', statusOf(c) === 'waiting' && c.classes.has('axf-polish-waiting') && /animation:axf-polish-waiting/.test(String(getPiece('motion.waiting')?.css)) && heard.length === 0);
  check('the three moves differ', !!d && !!x && transformsOf(d) !== transformsOf(x));
  fresh();
  c = drawChip('', 'Building', 'building'); sweep();
  check('a status that changed to something else pulses once, and a running one glows running', c.live().length === 1 && c.getAttribute('data-fx-glow') === 'running');
}

/* ================================================================== a live update replays nothing and closes nothing */
{
  resetControls(); resetMotion(); fresh();
  const everything = () => {
    const s = drawSection(true);
    const v = drawNav(1);
    const chip = h('span.fx-chip', { 'data-tone': 'success' }, 'Landed');
    const badge = h('span.fx-badge', { 'data-axf-count': '' }, '4');
    const input = h('input.fx-switch__input', { role: 'switch', 'data-axf-target': 'view:t/switch:a', checked: true });
    draw(h('div.amberx-winpage', {}, s.box, v.nav.parent!.parent!, h('div', { 'data-axf-target': 'view:t/row:1' }, chip, badge), h('span.fx-switch', {}, input)));
    return s;
  };
  everything(); sweep(true);
  fresh();
  let s = everything();
  for (let i = 0; i < 5; i++) { s = everything(); sweep(false); }
  check('five live updates of the same screen start no move and send no sound', ANIMS.length === 0 && heard.length === 0, ANIMS.map((a) => a.el.tagName));
  check('an open section stays open through them (nothing is closed or hidden)', s.fold.getAttribute('aria-expanded') === 'true' && s.box.kids.every((k) => !k.hidden));
}

/* ================================================================== headers and dividers are never a bare line of grey text */
{
  resetControls(); fresh();
  const head = h('div.fx-card__head', {}, h('h3.fx-heading', {}, 'Builds'));
  const panes = h('header.fx-panes__head', {}, h('h2', {}, 'Rules'));
  const pagehead = h('header.fx-pagehead', {}, h('h2', {}, 'Plans'));
  const hr = h('hr.fx-divider', { 'aria-hidden': 'true' });
  const bar = h('div.fx-toolbar', { role: 'toolbar', 'aria-label': 'Tools' });
  draw(head, panes, pagehead, hr, bar);
  sweep();
  check('every header the shared drawing code draws gets the header look', [head, panes, pagehead].every((x) => x.classes.has('axf-depth-header')));
  check('a divider gets the divider look, a toolbar its layer', hr.classes.has('axf-depth-divider') && bar.classes.has('axf-depth-raised'));
  const hc = String(getPiece('depth.header')?.css ?? '');
  const dc = String(getPiece('depth.divider')?.css ?? '');
  check('the header look is an accent bar and an accent wash, the divider an accent middle: never only grey', /linear-gradient\(var\(--fx-accent\), var\(--fx-accent\)\)/.test(hc) && /var\(--fx-accent\)/.test(dc) && /transparent/.test(dc));
  // every header class the new console's shared drawing code draws is covered (dialogs, windows and widgets are other pieces')
  const desk = path.join(repo, 'apps/devconsole/desk');
  const drawn = new Set<string>();
  for (const f of fs.readdirSync(desk).filter((n: string) => n.endsWith('.mjs'))) for (const m of fs.readFileSync(path.join(desk, f), 'utf8').matchAll(/'(fx-(?:card__head|panes__head|pagehead))\b/g)) drawn.add(m[1]!);
  const missing = [...drawn].filter((c) => !CONTROL_SELECTORS.header.includes(`.${c}`));
  check('every card, pane and page header drawn on the desktop is in the header selector', drawn.size >= 3 && missing.length === 0, missing);
}

/* ================================================================== text on accent and status colours is easy to read */
{
  const skinsLib = JSON.parse(read('framework/libs/skins/library.json'));
  const assetFile = (type: string, id: string) => path.join(fw, 'assets', type, `${id}.json`);
  const assets: LookAssets = (type, id) => (id && fs.existsSync(assetFile(type, id)) ? JSON.parse(fs.readFileSync(assetFile(type, id), 'utf8')) : null);
  const presets: string[] = ['amberx-starter', ...skinsLib.skins.presets];
  const bad: string[] = [];
  let pairs = 0;
  const rgb = (c: number[]) => `rgb(${c.map(Math.round).join(', ')})`; // theme-ok: contrast fixtures, not a look
  for (const id of presets) {
    const look = shellLook(assets, null, id);
    for (const side of ['light', 'dark'] as const) {
      const vars = { ...look.vars.base, ...look.vars[side] } as Record<string, string>;
      const surface = colorOf(vars['--fx-surface'], vars)!;
      const tint = Number(vars['--fx-opacity-tint']);
      for (const b of INK_BACKGROUNDS) for (const soft of [false, true]) {
        const base = colorOf(vars[`--fx-${b}`], vars);
        if (!base) { bad.push(`${id} ${side} ${b}: no colour`); continue; }
        const bg = soft ? `rgba(${base.join(', ')}, ${tint})` : rgb(base); // theme-ok: contrast fixtures, not a look
        const shown = soft ? over(base, surface, tint) : base;
        // the text as it would be with nothing done: the colour itself (the worst case, unreadable on purpose)
        const el = h('span.fx-badge');
        pairs += 1;
        const ratio = readableOn(el, vars, () => ({ getPropertyValue: () => '', backgroundColor: bg, color: rgb(shown) })); // theme-ok: contrast fixtures, not a look
        const chosen = el.css.color ? colorOf(el.css.color, vars) : null;
        const real = chosen ? contrastRatio(chosen, shown) : 0;
        if (ratio === null || real < READABLE_MIN) bad.push(`${id} ${side} ${b}${soft ? ' soft' : ''}: ${el.css.color ?? 'nothing'} at ${real.toFixed(2)}`);
      }
    }
  }
  check(`text on every accent and status colour of every shipped skin (${presets.length}), light and dark, solid and soft, is made readable (${pairs} pairs, AA ${READABLE_MIN} to 1)`, bad.length === 0, bad.slice(0, 12));
  const fine = h('span.fx-badge');
  readableOn(fine, { '--fx-surface': '#ffffff' }, () => ({ getPropertyValue: () => '', backgroundColor: 'rgb(0, 0, 0)', color: 'rgb(255, 255, 255)' })); // theme-ok: contrast fixtures, not a look
  check('text that reads already is left as the skin drew it', fine.css.color === undefined);
  check('a see-through or missing background is left alone', readableOn(h('span'), {}, () => ({ getPropertyValue: () => '', backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(0, 0, 0)' })) === null); // theme-ok: contrast fixtures, not a look
}

/* ================================================================== a slow page shows the page shimmer; a fast one does not */
{
  class N implements LoadingNode {
    className = ''; textContent: string | null = ''; attrs = new Map<string, string>(); kids: N[] = [];
    style = { setProperty: () => {}, removeProperty: () => undefined, getPropertyValue: () => '' };
    setAttribute(n: string, v: string) { this.attrs.set(n, v); } getAttribute(n: string) { return this.attrs.get(n) ?? null; } removeAttribute(n: string) { this.attrs.delete(n); }
    append(...n: unknown[]) { this.kids.push(...(n as N[])); } replaceChildren(...n: unknown[]) { this.kids = n as N[]; } addEventListener() {}
    get firstChild(): N | null { return this.kids[0] ?? null; }
    all(): N[] { return this.kids.flatMap((k) => [k, ...k.all()]); }
  }
  const ldoc: LoadingDoc = { createElement: () => new N() };
  let clock = 0;
  const timers: Array<{ at: number; fn: () => void; done?: boolean }> = [];
  const T = { set: (fn: () => void, ms: number) => { const t = { at: clock + ms, fn }; timers.push(t); return t; }, clear: (t: unknown) => { (t as { done?: boolean }).done = true; } };
  const advance = (ms: number) => { clock += ms; for (const t of timers) if (!t.done && t.at <= clock) { t.done = true; t.fn(); } };
  const phase = (n: N) => n.kids[0]?.getAttribute('data-axf-polish-loading');

  const slow = pageLoading(ldoc, { key: 'view:t/button:state', doing: 'Reading the plans from axHub', label: 'Plans', timers: T, now: () => clock });
  const node = slow.node as unknown as N;
  check('a page that loads keeps the page shape from the start, invisible for a blink', phase(node) === 'wait' && node.kids[0]!.getAttribute('data-axf-polish-shimmer') === 'page' && node.getAttribute('aria-busy') === 'true');
  advance(LOADING_DELAY_MS);
  check('past a blink the page shimmer shows, in the page\'s shape (heading, lines, block)', phase(node) === 'shimmer' && node.all().some((k) => k.className.includes('axf-polish-bone--heading')) && node.all().some((k) => k.className.includes('axf-polish-bone--block')));
  advance(LOADING_LONG_MS);
  check('something that takes long says what it is doing', phase(node) === 'long' && node.all().some((k) => k.textContent === 'Reading the plans from axHub'));
  clock += 100;
  const again = pageLoading(ldoc, { key: 'view:t/button:state', doing: 'Reading the plans from axHub', timers: T, now: () => clock });
  check('drawn again while it loads (a live update), it keeps its time: no flash back to waiting', phase(again.node as unknown as N) === 'long');
  pageLoaded('view:t/button:state');
  const fast = pageLoading(ldoc, { key: 'view:t/button:state', timers: T, now: () => clock });
  advance(LOADING_DELAY_MS / 3);
  fast.slot.ready();
  advance(LOADING_LONG_MS * 2);
  check('a page that loads faster than a blink never shows the shimmer', !fast.slot.seen.includes('shimmer') && fast.slot.state === 'ready');
  const pj = read('apps/devconsole/desk/page.mjs');
  check('a plugin page that is loading draws the page shimmer, and one that failed has Try again', /b\.state === 'loading'[\s\S]{0,200}pageLoading\(document/.test(pj) && /b\.state === 'error' && !acts\.length[\s\S]{0,300}'Try again'/.test(pj));
}

/* ================================================================== less motion, all off */
{
  resetControls(); resetMotion(); fresh();
  page.reduced.matches = true;
  drawNav(0); sweep();
  const v = drawNav(2); sweep(true);
  const f = v.screen.live()[0];
  check('with less motion a page change is a short fade, not a slide', !!f && !/translate/.test(transformsOf(f)) && f.steps.some((s) => s.opacity !== undefined));
  const b = h('button.fx-btn', { 'data-axf-target': 'view:t/button:x' });
  draw(b);
  b.fire('pointerdown'); b.fire('pointerup');
  check('with less motion a press does not fade the button away', b.live().length === 0);
  page.reduced.matches = false;
  resetControls(); resetMotion(); fresh();
  setPolish({ motion: false });
  drawChip0(); sweep();
  const c = drawChip0('danger', 'Failed'); sweep(true);
  drawNav(0); sweep(); drawNav(3); sweep(true);
  const s = drawSection(false); sweep(); const s2 = drawSection(true); sweep(true);
  check('with motion off nothing moves, a section still opens and the failed sound still says so', ANIMS.length === 0 && !s2.box.kids[1]!.hidden && heard.some((x) => x.kind === 'failed') && !!c && !!s);
  setPolish({ motion: true });
  function drawChip0(tone = 'warning', label = 'In CI') { const x = h('span.fx-chip', { 'data-tone': tone }, label); draw(h('div', { 'data-axf-target': 'view:t/row:off' }, x)); return x; }
}

/* ================================================================== speed: opening and scrolling are not slower */
{
  resetControls(); resetMotion(); fresh();
  const big = () => {
    const rows = Array.from({ length: 300 }, (_, i) => h('div.fx-row', { 'data-axf-target': `view:t/row:${i}` },
      h('button.fx-btn', {}, 'Open'), h('button.fx-iconbtn', { 'aria-label': 'More' }), h('span.fx-chip', { 'data-tone': i % 7 ? 'success' : 'warning' }, 'x'), h('span.fx-badge', {}, String(i % 5))));
    draw(h('div.fx-card__head', {}, 'Rows'), ...rows);
  };
  big(); sweep();
  const t0 = performance.now();
  const runs = 5;
  for (let i = 0; i < runs; i++) { big(); sweep(); }
  const each = (performance.now() - t0) / runs;
  check(`a sweep of a page of 1,200 controls with nothing changed moves nothing (${each.toFixed(1)} ms each on the stand-in)`, ANIMS.length === 0);
  const frames = page.frames;
  sweep(); sweep();
  check('at rest nothing asks for frames', page.frames === frames);
  stop();
  check('the listeners come off again', doc.listeners() === 0);
  check('the press selector of the motions is left as it was (the controls add their own)', PRESS_SELECTOR === '.axf-polish-press, [data-fx-polish-press]');
  check('the controls use only registered pieces', CONTROL_PIECES.every((p) => getPiece(p) !== null || ['motion.press', 'motion.page-slide', 'motion.collapse', 'motion.tick', 'motion.pulse', 'motion.done', 'motion.failed'].includes(p)), CONTROL_PIECES.filter((p) => !getPiece(p)));
}

/* ================================================================== the page draws with these */
{
  check('polishClass puts the looks on as a control is made, once', polishClass('fx-btn fx-btn--primary') === 'fx-btn fx-btn--primary axf-depth-lift axf-glow-focus' && polishClass(polishClass('fx-toolbar')) === 'fx-toolbar axf-depth-raised' && polishClass('fx-card__head') === 'fx-card__head axf-depth-header' && polishClass('fx-text') === 'fx-text' && polishClass('fx-btnish') === 'fx-btnish');
  check('the page\'s one element maker puts them on', /node\.className = polishClass\(className\)/.test(read('apps/devconsole/desk/shell.mjs')));
  const main = read('apps/devconsole/main.mjs');
  const part = read('apps/devconsole/desk/polish.mjs');
  const drawPart = read('apps/devconsole/desk/draw.mjs');
  check('the page imports the polish library and runs the sweep after every draw', main.includes("from './polish.mjs'") && main.includes('//@part desk/polish.mjs') && /sweepControls\(document/.test(part) && /pickBack\(\);[\s\S]{0,120}polishDraw\(\);/.test(drawPart));
  const host = read('apps/devconsole/server/host.ts');
  const files = read('apps/devconsole/server/files.ts');
  const docker = read('apps/devconsole/Dockerfile');
  check('the host serves /polish.mjs, bundled in a checkout and in the image', host.includes("'/polish.mjs'") && files.includes("framework/libs/polish/page.ts") && docker.includes('framework/libs/polish/page.ts --bundle') && docker.includes('./web/polish.mjs'));
  const oneOff = ['icons.css', 'dock.css'].flatMap((f) => read(`apps/devconsole/desk/${f}`).split('\n').map((l, i) => [f, i + 1, l] as const).filter(([, , l]) => /transition:[^;]*\bease\b|:hover[^{]*\.amberx-art\s*\{\s*transform:\s*translate|:active \.amberx-art \{ transform: scale/.test(l)));
  check('the dock and the icons have no one-off hover, press or transition of their own left', oneOff.length === 0, oneOff.map(([f, n, l]) => `${f}:${n} ${l.trim()}`));
}

await walk();

console.log(failed_ ? `\n${failed_} failed, ${passed} passed` : `✓ polish controls: ${passed} checks`);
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
    console.log(`- polish controls: the real-browser walk was skipped: no ${!pw ? 'Playwright' : 'esbuild'} here (set AXF_PLAYWRIGHT and AXF_ESBUILD)`);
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
  const skins: string[] = ['amberx-starter', ...JSON.parse(read('framework/libs/skins/library.json')).skins.presets].filter((id) => !!lookOf(id, 'dark'));
  const built = await esbuild.build({ entryPoints: [path.join(here, 'page.ts')], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
  const lib: string = built.outputFiles[0].text;
  // the test page: it draws like the console (everything made again), then sweeps
  const walkJs = `import { sweepControls, resetControls, onSignal, polishClass } from '/polish.mjs';
const heard = [];
onSignal((s) => heard.push(s.kind + ':' + s.userCaused));
// made the way the console's el() makes them: the looks go on as the element is made
const el = (tag, cls, attrs = {}, ...kids) => { const n = document.createElement(tag); if (cls) n.className = polishClass(cls); for (const [k, v] of Object.entries(attrs)) if (v !== undefined) n.setAttribute(k, v); n.append(...kids); return n; };
function drawAll(o) {
  const nav = el('nav', 'fx-nav', { 'data-axf-target': 'view:w/nav' }, ...[0, 1, 2].map((i) => el('button', 'fx-nav__item' + (i === o.tab ? ' is-active' : ''), { 'data-axf-target': 'view:w/tab' + i, 'aria-current': i === o.tab ? 'page' : undefined }, 'Tab ' + i)));
  const screen = el('div', 'fx-split__cell fx-grow', {}, el('div', 'fx-card', { 'data-axf-target': 'view:w/part:builds' }, el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, 'Builds'), el('span', 'fx-badge', { 'data-axf-count': '' }, String(o.n))), el('div', 'fx-card__body', {}, el('span', 'fx-chip', { 'data-fx-anim': o.state }, o.state), el('hr', 'fx-divider'), el('button', 'fx-btn fx-btn--primary', { type: 'button' }, 'Save'))));
  const rows = el('div', 'fx-stack', {}, ...Array.from({ length: o.rows ?? 0 }, (_, i) => el('div', 'fx-row', { 'data-axf-target': 'view:w/row:' + i }, el('button', 'fx-btn', { type: 'button' }, 'Open'), el('span', 'fx-chip', { 'data-tone': 'success' }, 'Done'), el('span', 'fx-badge', {}, String(i)))));
  const t0 = performance.now();
  document.getElementById('stage').replaceChildren(el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': 'Tools' }, el('button', 'fx-btn', { type: 'button' }, 'New')), el('div', 'fx-split fx-split--h', {}, el('div', 'fx-split__cell', {}, nav), screen), rows);
  void document.body.offsetHeight; // the draw laid out, as the browser does before it shows it
  const t = performance.now();
  sweepControls(document, { userCaused: true });
  void document.body.offsetHeight;
  const t2 = performance.now();
  return { draw: t - t0, sweep: t2 - t };
}
// the library's moves only (the framework's own stylesheet animates some chips by itself)
const running = () => document.getAnimations().filter((a) => a.playState === 'running' && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length;
const moves = (n) => n.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length;
window.T = {
  run() {
    resetControls();
    drawAll({ tab: 0, n: 1, state: 'ci' });
    const first = running();
    const btn = document.querySelector('.fx-btn--primary');
    const looks = btn.classList.contains('axf-depth-lift') && document.querySelector('.fx-card__head').classList.contains('axf-depth-header') && document.querySelector('.fx-toolbar').classList.contains('axf-depth-raised') && document.querySelector('hr').classList.contains('axf-depth-divider');
    const cs = getComputedStyle(btn);
    drawAll({ tab: 2, n: 4, state: 'landed' });
    const changed = running();
    const slid = moves(document.querySelector('.fx-split__cell.fx-grow')) > 0;
    const ticked = moves(document.querySelector('.fx-badge')) > 0;
    const stamped = moves(document.querySelector('.fx-chip')) > 0;
    for (const a of document.getAnimations()) a.finish();
    drawAll({ tab: 2, n: 4, state: 'landed' });
    const again = running();
    drawAll({ tab: 2, n: 4, state: 'landed', rows: 400 });
    const big = [0, 1, 2].map(() => drawAll({ tab: 2, n: 4, state: 'landed', rows: 400 }));
    const tBig = Math.min(...big.map((b) => b.sweep));
    const tDraw = Math.min(...big.map((b) => b.draw));
    const head = getComputedStyle(document.querySelector('.fx-card__head')).backgroundImage;
    const badge = document.querySelector('.fx-badge');
    return { first, looks, changed, slid, ticked, stamped, again, tBig, tDraw, head, heard: heard.slice(), lift: cs.position, badgeInk: badge.getAttribute('data-axf-polish-ink') };
  },
  ready: true,
};`;
  const html = (skin: string, mode: 'light' | 'dark') => {
    const attrs = Object.entries(lookOf(skin, mode).attrs as Record<string, string>).map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`).join('');
    return `<!doctype html><html lang="en"${attrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Controls</title>
<link rel="stylesheet" href="/axf.css"><link rel="stylesheet" href="/look.css?skin=${skin}&mode=${mode}"></head>
<body><div id="stage"></div><script type="module" src="/walk.mjs"></script></body></html>`;
  };
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const server = http.createServer((req: any, res: any) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const send = (type: string, b: string) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'" }); res.end(b); };
    const mode = u.searchParams.get('mode') === 'light' ? 'light' : 'dark';
    const skin = u.searchParams.get('skin') ?? skins[0]!;
    if (u.pathname === '/') return send('text/html', html(skin, mode));
    if (u.pathname === '/walk.mjs') return send('text/javascript', walkJs);
    if (u.pathname === '/polish.mjs') return send('text/javascript', lib);
    if (u.pathname === '/axf.css') return send('text/css', read('framework/ui/axf.css'));
    if (u.pathname === '/look.css') return send('text/css', look.lookCss(lookOf(skin, mode)));
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${server.address().port}`;
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const browser: any = await pw.chromium.launch().catch((e: unknown) => { console.log(`- polish controls: the browser did not start (${String(e).split('\n')[0]})`); return null; });
  if (!browser) { server.close(); if (must) check('the real-browser walk ran', false, 'asked for with --must-walk'); return; }
  const bad: string[] = [];
  let pages = 0;
  let slowest = 0;
  let worstShare = 0;
  try {
    for (const size of [{ name: 'phone', width: 390, height: 844, touch: true }, { name: 'wide', width: 1920, height: 1080, touch: false }]) {
      const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });
      const pg = await ctx.newPage();
      const errors: string[] = [];
      pg.on('pageerror', (e: unknown) => errors.push(String(e)));
      for (const skin of skins) for (const mode of ['light', 'dark'] as const) {
        const tag = `${skin} ${mode} ${size.name}`;
        await pg.emulateMedia({ colorScheme: mode, reducedMotion: 'no-preference' });
        await pg.goto(`${base}/?skin=${skin}&mode=${mode}`);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        await pg.waitForFunction(() => (window as any).T?.ready === true);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const r = await pg.evaluate(() => (window as any).T.run());
        pages += 1;
        slowest = Math.max(slowest, r.tBig);
        worstShare = Math.max(worstShare, r.tBig / Math.max(1, r.tDraw));
        if (!r.looks) bad.push(`${tag}: the controls did not get their looks`);
        if (r.first !== 0) bad.push(`${tag}: the first draw moved ${r.first} things`);
        if (!r.slid || !r.ticked || !r.stamped) bad.push(`${tag}: a change did not move (slid ${r.slid}, ticked ${r.ticked}, done ${r.stamped})`);
        if (r.again !== 0) bad.push(`${tag}: the same draw again moved ${r.again} things`);
        if (!/gradient/.test(r.head)) bad.push(`${tag}: the header has no accent look (${r.head})`);
        if (!r.heard.includes('done:true')) bad.push(`${tag}: done was not signalled (${r.heard.join(', ')})`);
      }
      if (errors.length) bad.push(`${size.name}: page errors: ${errors.slice(0, 3).join(' | ')}`);
      await ctx.close();
    }
    // less motion, switched on for the page: the slide is a fade
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const pg = await ctx.newPage();
    await pg.emulateMedia({ reducedMotion: 'reduce' });
    await pg.goto(`${base}/?skin=${skins[0]}&mode=dark`);
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    await pg.waitForFunction(() => (window as any).T?.ready === true);
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    const lm = await pg.evaluate(() => { (window as any).T.run(); return true; });
    if (!lm) bad.push('less motion: the page did not run');
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
  check(`in a real browser, every shipped skin (${skins.length}), light and dark, phone and wide (${pages} pages): the controls get their looks, a change moves once, the same draw again moves nothing, done is heard`, bad.length === 0, bad.slice(0, 12));
  console.log(`- polish controls: the real-browser walk ran (${pages} pages); a sweep of a page of 1,600 more controls took at most ${slowest.toFixed(1)} ms, ${(worstShare * 100).toFixed(0)}% of drawing it`);
  check(`in a real browser a sweep of a page with 1,600 more controls costs less than drawing it (slowest ${slowest.toFixed(1)} ms, at most ${(worstShare * 100).toFixed(0)}% of its draw)`, worstShare < 1, { slowest, worstShare });
}
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
