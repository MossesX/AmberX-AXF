/**
 * lib-polish: the loading looks' test (framework/libs/polish/loading.ts).
 *
 *   npx -y tsx framework/libs/polish/loading.test.ts
 *   AXF_PLAYWRIGHT=<playwright-core folder> npx -y tsx framework/libs/polish/loading.test.ts   # and in a browser
 *   … AXF_LOADING_SHOTS=<folder>                                                             # with pictures
 *
 * On a stand-in page, with a stand-in clock:
 *   the pieces     every piece is registered by name, its stylesheet is in polishCss(), held to the contract
 *   the delay      a load faster than the delay never shows a shimmer; a slower one shows the shape, and the shape
 *                  is there (invisibly, holding the space) from the start, so nothing moves when it shows or goes
 *   the shapes     row, card, picture and page, with the caller's size; a grid's cards are its cells
 *   the picture    blurred copy to sharp; no small copy = the picture shimmer; failed; cached = sharp at once
 *   the long wait  shows the caller's text past the longer wait, over the first shape
 *   empty, error   their text, the add button and Try again, each calling the caller's action
 *   loadInto       content, empty, error, and Try again loading again
 *   motion off     the stylesheet stands the shimmer still and fades pictures in shortly
 *
 * In a browser (when AXF_PLAYWRIGHT names a playwright-core): every shipped skin, light and dark, phone and wide:
 * the shapes are exactly the real things' size (a row list, a card grid, a picture, a page), the sweep runs on
 * transform only, motion off / reduced motion stand it still, and a long list with shimmers lays out and scrolls
 * about as fast as without them.
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { getPiece, hasPiece, pieceNames, pieceProblems, polishCss, POLISH_VARS } from './index';
import {
  LOADING_DELAY_MS, LOADING_LONG_MS, LOADING_MAX_COUNT, LOADING_PIECES, LOADING_PIECE_DEFS, LOADING_SHAPES, SHIMMER_KEYFRAMES, TRY_AGAIN,
  delayOf, emptyState, errorState, loadInto, loadingPhase, loadingSlot, msOf, picture, shape, shimmer,
  type LoadingDoc, type LoadingNode, type LoadingTimers,
} from './loading';

/* eslint-disable @typescript-eslint/no-explicit-any */

let failed = 0;
let passed = 0;
function check(what: string, ok: boolean, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${Array.isArray(detail) ? detail.join('\n     ') : typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}
const throws = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); } };

/* ================================================================== a stand-in page and clock */

const VOID = new Set(['img']);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
class FNode implements LoadingNode {
  tag: string;
  className = '';
  attrs: Record<string, string> = {};
  kids: FNode[] = [];
  parent: FNode | null = null;
  own = '';
  vars: Record<string, string> = {};
  on: Record<string, Array<(e?: unknown) => void>> = {};
  alt?: string;
  type?: string;
  complete?: boolean;
  naturalWidth?: number;
  private _src = '';
  constructor(tag: string) { this.tag = tag; if (tag === 'img') { this.complete = false; this.naturalWidth = 0; } }
  get src() { return this._src; }
  set src(v: string) { this._src = v; if (FNode.cached.has(v)) { this.complete = true; this.naturalWidth = 64; } }
  static cached = new Set<string>();
  get textContent(): string { return this.own + this.kids.map((k) => k.textContent).join(''); }
  set textContent(v: string | null) { this.kids = []; this.own = v ?? ''; }
  style = {
    setProperty: (n: string, v: string) => { this.vars[n] = v; },
    removeProperty: (n: string) => { delete this.vars[n]; },
    getPropertyValue: (n: string) => this.vars[n] ?? '',
  };
  setAttribute(n: string, v: string) { this.attrs[n] = String(v); }
  getAttribute(n: string) { return n in this.attrs ? this.attrs[n]! : null; }
  removeAttribute(n: string) { delete this.attrs[n]; }
  append(...nodes: unknown[]) { for (const n of nodes) { const k = n as FNode; k.parent?.kids.splice(k.parent.kids.indexOf(k), 1); k.parent = this; this.kids.push(k); } }
  replaceChildren(...nodes: unknown[]) { for (const k of this.kids) k.parent = null; this.kids = []; this.own = ''; this.append(...nodes); }
  get firstChild(): FNode | null { return this.kids[0] ?? null; }
  addEventListener(t: string, fn: (e?: unknown) => void) { (this.on[t] ??= []).push(fn); }
  fire(t: string) { for (const fn of this.on[t] ?? []) fn({ type: t }); }
  click() { this.fire('click'); }
  all(): FNode[] { return [this, ...this.kids.flatMap((k) => k.all())]; }
  find(pred: (n: FNode) => boolean): FNode[] { return this.all().filter(pred); }
  byClass(c: string): FNode[] { return this.find((n) => n.className.split(/\s+/).includes(c)); }
  html(): string {
    const a: Record<string, string> = { ...(this.className ? { class: this.className } : {}), ...this.attrs };
    if (this.tag === 'img') { a.src = this._src; a.alt = this.alt ?? ''; }
    if (this.type) a.type = this.type;
    const st = Object.entries(this.vars).map(([k, v]) => `${k}: ${v}`).join('; ');
    if (st) a.style = st;
    const open = `<${this.tag}${Object.entries(a).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')}>`;
    return VOID.has(this.tag) ? open : `${open}${esc(this.own)}${this.kids.map((k) => k.html()).join('')}</${this.tag}>`;
  }
}
const doc: { createElement(tag: string): FNode } = { createElement: (tag: string) => new FNode(tag) };
const asLoadingDoc: LoadingDoc = doc; // the stand-in is a LoadingDoc (checked here, once)
void asLoadingDoc;

/** A clock the test moves by hand. */
function clock() {
  let now = 0;
  let id = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  const timers: LoadingTimers = { set: (fn, ms) => { id += 1; due.set(id, { at: now + ms, fn }); return id; }, clear: (h) => { due.delete(h as number); } };
  const tick = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = [...due.entries()].filter(([, d]) => d.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at;
      due.delete(next[0]);
      next[1].fn();
    }
    now = end;
  };
  return { timers, tick, pending: () => due.size };
}

/* ================================================================== the pieces */

check('every loading piece is registered by name', LOADING_PIECES.every((n) => hasPiece(n)), LOADING_PIECES.filter((n) => !hasPiece(n)));
check('and only those, all in the loading group', JSON.stringify(pieceNames('loading')) === JSON.stringify([...LOADING_PIECES]), pieceNames('loading'));
check('each piece passes the registry\'s own rules (contract tokens, keyframes of the one set, no token defined)', LOADING_PIECE_DEFS.every((p) => pieceProblems(p).length === 0), LOADING_PIECE_DEFS.flatMap((p) => pieceProblems(p)));
check('each says what it does in plain words', LOADING_PIECES.every((n) => (getPiece(n)?.label ?? '').length > 20));
const css = polishCss();
check('polishCss carries every piece\'s stylesheet and the shimmer keyframes once', LOADING_PIECE_DEFS.every((p) => css.includes(String(p.css))) && (css.match(new RegExp(`@keyframes ${SHIMMER_KEYFRAMES}\\{`, 'g')) ?? []).length === 1);
check('the shimmer moves with transform only', /@keyframes axf-polish-shimmer\{from\{transform:translateX\(-100%\)\}to\{transform:translateX\(100%\)\}\}/.test(css));
const ownCss = LOADING_PIECE_DEFS.map((p) => String(p.css)).join('\n');
check('no literal time in the stylesheets: every duration and delay is a token', ![...ownCss.matchAll(/(?:animation|transition)[^;{}]*?\b(\d*\.?\d+m?s)\b/g)].some((m) => m[1] !== '0s'), [...ownCss.matchAll(/(?:animation|transition)[^;{}]*?\b(\d*\.?\d+m?s)\b/g)].map((m) => m[0]));
const lengthsCss = ownCss.split('max(var(--fx-row-h), 2.75rem)').join('FINGER');
check('the one fixed length is the framework\'s finger floor, on touch only', /@media \(pointer: coarse\) \{ \.axf-polish-empty > \.fx-btn \{ min-height: max\(var\(--fx-row-h\), 2\.75rem\)/.test(ownCss));
check('no other hard-coded length or colour in the stylesheets', !/\d(px|rem|em)\b|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(lengthsCss), lengthsCss.match(/[^;{}]*(\d(px|rem|em)\b|#[0-9a-f]{3,8}\b|rgba?\()[^;{}]*/i)?.[0]);
const usedVars = [...new Set([...ownCss.matchAll(/var\((--fx-[a-z0-9-]+)\)/g)].map((m) => m[1]!))];
check('every polish token the stylesheets read is in the contract', usedVars.filter((v) => /^--fx-(skeleton|motion|depth|glow|polish|sound)-/.test(v)).every((v) => POLISH_VARS.includes(v)), usedVars.filter((v) => /^--fx-(skeleton|motion|depth|glow|polish|sound)-/.test(v) && !POLISH_VARS.includes(v)));
check('no var() fallbacks', !/var\(--fx-[a-z0-9-]+\s*,/.test(ownCss));

/* ================================================================== the numbers */

check('the delay is the contract\'s middle when the page has none', LOADING_DELAY_MS === 150 && delayOf(null) === 150);
check('a time token reads in ms', msOf('150ms') === 150 && msOf('.2s') === 200 && msOf('') === null && msOf('fast') === null);
check('the phases: wait, shimmer, long, done', loadingPhase(0) === 'wait' && loadingPhase(LOADING_DELAY_MS - 1) === 'wait' && loadingPhase(LOADING_DELAY_MS) === 'shimmer' && loadingPhase(LOADING_LONG_MS) === 'long' && loadingPhase(5, { done: true }) === 'done');
check('no delay = the shimmer at once', loadingPhase(0, { delayMs: 0 }) === 'shimmer');

/* ================================================================== the delay: fast loads never flash */

{
  const c = clock();
  const host = doc.createElement('ul');
  host.style.setProperty('min-height', 'calc(var(--fx-row-h) * 4)');
  const before = JSON.stringify(host.vars);
  const slot = loadingSlot(host, { shape: 'row', count: 4, doc, timers: c.timers, delayMs: 150 });
  slot.start();
  const wrap = host.firstChild!;
  check('at the start the shapes are in place but waiting (invisible), the host busy', wrap.getAttribute('data-axf-polish-loading') === 'wait' && host.byClass('axf-polish-shape--row').length === 4 && host.getAttribute('aria-busy') === 'true');
  c.tick(100);
  const row = doc.createElement('li'); row.textContent = 'Harbor';
  slot.ready([row]);
  c.tick(1000);
  check('a load faster than the delay never shows a shimmer', !slot.seen.includes('shimmer') && JSON.stringify(slot.seen) === '["wait","ready"]', slot.seen);
  check('what came is in its place, the host no longer busy, no timer left', host.kids.length === 1 && host.kids[0] === row && host.getAttribute('aria-busy') === null && c.pending() === 0);
  check('and the host\'s own size was never touched', JSON.stringify(host.vars) === before);
}
{
  const c = clock();
  const host = doc.createElement('div');
  const size = { height: 'calc(var(--fx-row-h) * 1.5)' };
  const slot = loadingSlot(host, { shape: 'row', count: 3, size, doc, timers: c.timers, delayMs: 150 });
  slot.start();
  const shapesAtStart = host.byClass('axf-polish-shape');
  c.tick(149);
  check('just before the delay it still waits', slot.state === 'wait');
  c.tick(1);
  check('a slower load shows the shimmer once the delay is over', slot.state === 'shimmer' && host.firstChild!.getAttribute('data-axf-polish-loading') === 'shimmer');
  const shapesNow = host.byClass('axf-polish-shape');
  check('the very same shapes that held the space show: nothing is added or moved when the shimmer shows', shapesNow.length === 3 && shapesNow.every((s, i) => s === shapesAtStart[i]));
  check('each takes the size the caller gave, the real row\'s', shapesNow.every((s) => s.vars.height === size.height));
  check('the shapes are hidden from a screen reader; the group says it is loading', shapesNow.every((s) => s.getAttribute('aria-hidden') === 'true') && host.firstChild!.getAttribute('role') === 'status' && /^Loading/.test(host.firstChild!.getAttribute('aria-label') ?? ''));
  slot.ready(null);
  check('ready with nothing leaves the place empty', host.kids.length === 0 && slot.state === 'ready');
}
{
  const c = clock();
  const host = doc.createElement('div');
  host.style.setProperty('--fx-skeleton-delay', '400ms');
  const g = globalThis as any;
  const had = g.getComputedStyle;
  g.getComputedStyle = (el: FNode) => ({ getPropertyValue: (n: string) => el.vars[n] ?? '' });
  try {
    check('the delay is the skin\'s own token where the page has it', delayOf(host) === 400);
    const slot = loadingSlot(host, { shape: 'card', doc, timers: c.timers });
    slot.start();
    c.tick(399);
    const waiting = slot.state;
    c.tick(1);
    check('and the slot waits that long', waiting === 'wait' && slot.state === 'shimmer');
    slot.dispose();
  } finally { g.getComputedStyle = had; }
}

/* ================================================================== the shapes */

check('there are four shapes', JSON.stringify(LOADING_SHAPES) === '["row","card","picture","page"]');
{
  const r = shape(doc, 'row') as FNode;
  const k = shape(doc, 'card', { pictureRatio: '4 / 3', size: { height: 'calc(var(--fx-row-h) * 8)' } }) as FNode;
  const p = shape(doc, 'picture', { size: { ratio: '3 / 2' } }) as FNode;
  const pg = shape(doc, 'page') as FNode;
  check('a row: a spot, a long and a short line', r.kids.map((x) => x.className.split(' ')[1]).join() === 'axf-polish-bone--dot,axf-polish-bone--line,axf-polish-bone--short');
  check('a card: its picture at the card\'s ratio, a title, a line, and the card\'s height', k.kids.length === 3 && k.kids[0]!.vars['aspect-ratio'] === '4 / 3' && k.vars.height === 'calc(var(--fx-row-h) * 8)');
  check('a picture: one bone at the picture\'s ratio', p.kids.length === 0 && p.className.includes('axf-polish-bone') && p.vars['aspect-ratio'] === '3 / 2');
  check('a number ratio is written as it is', (shape(doc, 'picture', { size: { ratio: 1.5 } }) as FNode).vars['aspect-ratio'] === '1.5');
  check('a page: a heading, lines and a block', pg.kids.length === 5 && pg.kids[0]!.className.includes('heading') && pg.kids[4]!.className.includes('block'));
  check('an unknown shape is refused with the list', /not a shape/.test(throws(() => shape(doc, 'blob' as never))));
  const grid = shimmer(doc, 'card', { count: 6, label: 'pictures' }) as FNode;
  check('a grid\'s cards: six shapes straight in one wrapper that lays nothing out (display: contents)', grid.kids.length === 6 && grid.className === 'axf-polish-loading' && /\.axf-polish-loading \{ display: contents; \}/.test(css) && grid.getAttribute('aria-label') === 'Loading pictures');
  check('without the script the group waits the delay token before it fades in', /\.axf-polish-loading:not\(\[data-axf-polish-loading\]\) > \.axf-polish-shape \{ animation: axf-look-fade var\(--fx-motion-short\) var\(--fx-ease\) var\(--fx-skeleton-delay\) both; \}/.test(css));
}

/* ================================================================== the picture */

{
  let loaded = 0;
  const pic = picture(doc, { src: 'big.jpg', thumb: 'tiny.jpg', alt: 'Harbor at night', size: { ratio: '3 / 2' }, onLoad: () => { loaded += 1; } }) as FNode;
  const [thumb, full] = pic.kids;
  check('the small blurred copy shows at once, at the final size', pic.getAttribute('data-axf-polish-picture') === 'blurred' && thumb!.className === 'axf-polish-picture__thumb' && thumb!.src === 'tiny.jpg' && pic.vars['aspect-ratio'] === '3 / 2');
  check('the full picture waits over it, said for a screen reader; the copy is not', full!.className === 'axf-polish-picture__full' && full!.src === 'big.jpg' && full!.alt === 'Harbor at night' && thumb!.alt === '' && thumb!.getAttribute('aria-hidden') === 'true');
  full!.fire('load');
  check('when it has loaded, it sharpens: blurred copy to sharp', pic.getAttribute('data-axf-polish-picture') === 'sharp' && loaded === 1);
  check('the stylesheet blurs the copy and the full picture until sharp, then clears it', /\.axf-polish-picture__thumb \{ filter: blur\(var\(--fx-skeleton-blur\)\)/.test(css) && /\[data-axf-polish-picture='sharp'\] > \.axf-polish-picture__full \{ opacity: 1; filter: none; \}/.test(css));
  const bare = picture(doc, { src: 'x.jpg', alt: '' }) as FNode;
  check('with no small copy it shows the picture shimmer', bare.getAttribute('data-axf-polish-picture') === 'shimmer' && bare.kids[0]!.className.includes('axf-polish-bone'));
  bare.kids[1]!.fire('error');
  check('a picture that fails says so and stops its shimmer', bare.getAttribute('data-axf-polish-picture') === 'failed' && /\[data-axf-polish-picture='failed'\] > \.axf-polish-picture__shimmer::after \{ animation: none/.test(css));
  FNode.cached.add('seen.jpg');
  const cached = picture(doc, { src: 'seen.jpg', thumb: 't.jpg', alt: 'Seen' }) as FNode;
  check('a picture already in the cache is sharp at once, with nothing to watch', cached.getAttribute('data-axf-polish-picture') === 'sharp' && cached.getAttribute('data-axf-polish-instant') === '');
  check('a picture says what it shows', /alt/.test(throws(() => picture(doc, { src: 'x' } as never))));
}

/* ================================================================== the long wait */

{
  const c = clock();
  const host = doc.createElement('div');
  const slot = loadingSlot(host, { shape: 'page', doing: 'Reading your pictures from axHub', doc, timers: c.timers, delayMs: 150, longMs: 2000 });
  slot.start();
  c.tick(1999);
  check('before the longer wait it only shimmers', slot.state === 'shimmer' && host.byClass('axf-polish-doing').length === 0);
  c.tick(1);
  const line = host.byClass('axf-polish-doing');
  check('past it, the caller\'s text shows: what it is doing', slot.state === 'long' && line.length === 1 && line[0]!.textContent === 'Reading your pictures from axHub' && line[0]!.getAttribute('aria-live') === 'polite');
  check('over the first shape, in the shimmer\'s place: the page around it keeps its size', line[0]!.parent === host.byClass('axf-polish-shape')[0] && /\.axf-polish-doing \{ position: absolute; inset: 0;/.test(css));
  check('the default longer wait is a couple of seconds', LOADING_LONG_MS === 2000);
  slot.ready(doc.createElement('article'));
  check('and it goes with the shimmer when the page arrives', host.byClass('axf-polish-doing').length === 0 && JSON.stringify(slot.seen) === '["wait","shimmer","long","ready"]', slot.seen);
  const quiet = loadingSlot(doc.createElement('div'), { shape: 'row', doc, timers: c.timers, delayMs: 150 });
  quiet.start(); c.tick(5000);
  check('with no text given nothing is written, it just keeps shimmering', quiet.state === 'long' && (quiet as any).state === 'long');
  quiet.dispose();
}

/* ================================================================== empty and error */

{
  let added = 0;
  const icon = doc.createElement('span'); icon.className = 'fx-icon';
  const e = emptyState(doc, { title: 'No pictures yet', text: 'Pictures you add show here.', icon, addLabel: 'Add a picture', onAdd: () => { added += 1; }, target: 'app:xgallery/button:add' }) as FNode;
  const btn = e.find((n) => n.tag === 'button')[0]!;
  check('empty says what goes there', e.byClass('axf-polish-empty__title')[0]?.textContent === 'No pictures yet' && e.byClass('axf-polish-empty__text')[0]?.textContent === 'Pictures you add show here.');
  check('and has a button to add it, a framework button with its command address', btn.textContent === 'Add a picture' && btn.className.split(' ').includes('fx-btn') && btn.type === 'button' && btn.getAttribute('data-axf-target') === 'app:xgallery/button:add');
  btn.click();
  check('the button calls the add action', added === 1);
  check('with some character: the icon in an accent disc on an accent glow', e.byClass('axf-polish-empty__icon')[0]?.kids[0] === icon && /\.axf-polish-empty \{[^}]*radial-gradient\([^}]*var\(--fx-accent\)/.test(css) && /\.axf-polish-empty__icon \{[^}]*color: var\(--fx-accent\)/.test(css));
  check('empty without what goes there, or without the add button, is refused', /what goes there/.test(throws(() => emptyState(doc, { title: '', addLabel: 'Add', onAdd: () => {} }))) && /button to add/.test(throws(() => emptyState(doc, { title: 'No rows' } as never))));

  let retried = 0;
  const er = errorState(doc, { title: 'The pictures could not be read', text: 'axHub did not answer.', onRetry: () => { retried += 1; } }) as FNode;
  const again = er.find((n) => n.tag === 'button')[0]!;
  check('error says what happened', er.byClass('axf-polish-error__title')[0]?.textContent === 'The pictures could not be read' && er.byClass('axf-polish-error__text')[0]?.textContent === 'axHub did not answer.' && er.getAttribute('role') === 'alert');
  check('and has Try again', again.textContent === 'Try again' && TRY_AGAIN === 'Try again' && again.className.split(' ').includes('fx-btn'));
  again.click();
  check('Try again calls retry', retried === 1);
  check('an error without retry is refused', /Try again/.test(throws(() => errorState(doc, { title: 'Broke' } as never))));
}

/* ================================================================== loadInto */

async function loads(): Promise<void> {
  const c = clock();
  const host = doc.createElement('ul');
  const li = (t: string) => { const n = doc.createElement('li'); n.textContent = t; return n; };
  const empty = { title: 'No rows yet', addLabel: 'Add a row', onAdd: () => {} };
  const error = { title: 'The rows could not be read' };
  const a = loadInto(host, async () => ['a', 'b'], { shape: 'row', count: 3, doc, timers: c.timers, render: (d: string[]) => d.map(li), empty, error });
  check('loadInto: the content', (await a.done) === 'ready' && host.textContent === 'ab');
  const b = loadInto(host, async () => [] as string[], { shape: 'row', doc, timers: c.timers, render: (d: string[]) => d.map(li), empty, error });
  check('loadInto: an empty list is the empty state', (await b.done) === 'empty' && host.byClass('axf-polish-empty').length === 1);
  let tries = 0;
  const d = loadInto(host, async () => { tries += 1; if (tries === 1) throw new Error('axHub did not answer.'); return ['x']; }, { shape: 'row', doc, timers: c.timers, render: (x: string[]) => x.map(li), empty, error });
  check('loadInto: a failure is the error, its message as the text', (await d.done) === 'error' && host.byClass('axf-polish-error__text')[0]?.textContent === 'axHub did not answer.');
  host.find((n) => n.tag === 'button')[0]!.click();
  check('Try again shows the shimmer\'s place again at once and loads again', d.slot.state === 'wait');
  await new Promise((r) => setTimeout(r, 0));
  check('and the second load lands', d.slot.state === 'ready' && host.textContent === 'x' && tries === 2);
}

/* ================================================================== motion off */

check('motion off or reduced motion: the sweep stands still and is not drawn', css.includes("[data-fx-polish-motion='off'] .axf-polish-shape::after, [data-fx-motion='reduced'] .axf-polish-shape::after, [data-fx-polish-motion='off'] .axf-polish-picture__shimmer::after, [data-fx-motion='reduced'] .axf-polish-picture__shimmer::after { animation: none; opacity: 0; }"));
check('the system\'s reduced motion too', /@media \(prefers-reduced-motion: reduce\) \{ \.axf-polish-shape::after, \.axf-polish-picture__shimmer::after \{ animation: none; opacity: 0; \}/.test(css));
check('the placeholder itself stays as a soft fill (its background is not switched off)', !/motion='off'\][^{]*\.axf-polish-bone \{/.test(css));
check('pictures fade in shortly, with no blur, when motion is off', css.includes("[data-fx-polish-motion='off'] .axf-polish-picture__full, [data-fx-motion='reduced'] .axf-polish-picture__full { filter: none; transition: opacity var(--fx-motion-short) var(--fx-ease); }"));
check('the sweep is as strong as the loading amount (skin × app × person)', /opacity: min\(1, var\(--fx-skeleton-amount\)\)/.test(css));

/* ================================================================== in a browser */

async function browser(): Promise<void> {
  const proc = (globalThis as any).process;
  const pwDir: string | undefined = proc?.env?.AXF_PLAYWRIGHT;
  if (!pwDir) { console.log('in a browser: skipped (AXF_PLAYWRIGHT names no playwright-core)'); return; }
  const fs = await import('node:' + 'fs');
  const path = await import('node:' + 'path');
  const url = await import('node:' + 'url');
  const { createRequire } = await import('node:' + 'module');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const fw = path.join(here, '..', '..');
  const { lookCss, shellLook } = await import('../../core/amberx-look');
  const assetFile = (type: string, id: string) => path.join(fw, 'assets', type, `${id}.json`);
  const assets = (type: string, id: string | null) => (id && fs.existsSync(assetFile(type, id)) ? JSON.parse(fs.readFileSync(assetFile(type, id), 'utf8')) : null);
  const skinsLib = JSON.parse(fs.readFileSync(path.join(fw, 'libs', 'skins', 'library.json'), 'utf8'));
  const skins: string[] = ['amberx-starter', ...skinsLib.skins.presets];
  const baseCss = fs.readFileSync(path.join(fw, 'ui', 'axf.css'), 'utf8');
  const shots: string | undefined = proc.env.AXF_LOADING_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const pw = createRequire(path.join(pwDir, 'index.js'))(pwDir);

  // the stage: a row list, a card grid, a picture, a page, each once loading and once real, and empty + error
  const rows = shimmer(doc, 'row', { count: 3 }) as FNode;
  const cards = shimmer(doc, 'card', { count: 3, pictureRatio: '16 / 9', size: { height: 'calc(var(--fx-row-h) * 6)' } }) as FNode;
  const pic = shimmer(doc, 'picture', { size: { ratio: '3 / 2' } }) as FNode;
  const page = shimmer(doc, 'page') as FNode;
  for (const w of [rows, cards, pic, page]) w.setAttribute('data-axf-polish-loading', 'shimmer');
  const slow = shimmer(doc, 'row') as FNode; slow.setAttribute('data-axf-polish-loading', 'long');
  const doing = doc.createElement('span'); doing.className = 'axf-polish-doing'; doing.textContent = 'Reading your pictures from axHub'; slow.firstChild!.append(doing);
  const sharpening = picture(doc, { src: 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', thumb: 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', alt: 'A picture', size: { ratio: '3 / 2' } }) as FNode;
  const icon = doc.createElement('span'); icon.className = 'fx-icon'; icon.textContent = '+';
  const em = emptyState(doc, { title: 'No pictures yet', text: 'Pictures you add show here.', icon, addLabel: 'Add a picture', onAdd: () => {} }) as FNode;
  const er = errorState(doc, { title: 'The pictures could not be read', text: 'axHub did not answer. Check the connection and try again.', onRetry: () => {} }) as FNode;
  const realRows = Array.from({ length: 3 }, (_, i) => `<div class="real-row">Row ${i + 1}</div>`).join('');
  const realCards = Array.from({ length: 3 }, (_, i) => `<div class="real-card">Card ${i + 1}</div>`).join('');
  const stageCss = `
    body { margin: 0; background: var(--fx-bg); color: var(--fx-text); }
    .stage { display: grid; gap: var(--fx-dens-gap-xl); padding: var(--fx-dens-gap-xl); }
    .pair { display: grid; grid-template-columns: 1fr 1fr; gap: var(--fx-dens-gap-md); }
    .list { display: grid; background: var(--fx-surface); border-radius: var(--fx-radius-md); }
    .real-row { height: var(--fx-row-h); box-sizing: border-box; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(calc(var(--fx-space) * 20), 1fr)); gap: var(--fx-dens-gap-md); }
    .real-card { height: calc(var(--fx-row-h) * 6); box-sizing: border-box; }
    .pic { display: grid; } .real-pic { aspect-ratio: 3 / 2; width: 100%; }
    .pagebox { height: calc(var(--fx-row-h) * 10); background: var(--fx-surface); border-radius: var(--fx-radius-md); }
    .real-page { height: 100%; }
    .msg { height: calc(var(--fx-row-h) * 8); background: var(--fx-surface); border-radius: var(--fx-radius-md); }`;
  const html = (look: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${baseCss}\n${look}\n${css}\n${stageCss}</style></head><body>
    <div class="stage">
      <div class="pair"><div class="list" id="l-load">${rows.html()}</div><div class="list" id="l-real">${realRows}</div></div>
      <div class="pair"><div class="grid" id="g-load">${cards.html()}</div><div class="grid" id="g-real">${realCards}</div></div>
      <div class="pair"><div class="pic" id="p-load">${pic.html()}</div><div class="pic" id="p-real"><div class="real-pic"></div></div></div>
      <div class="pair"><div class="pagebox" id="pg-load">${page.html()}</div><div class="pagebox" id="pg-real"><div class="real-page"></div></div></div>
      <div class="pair"><div class="list" id="slow">${slow.html()}</div><div class="pic">${sharpening.html()}</div></div>
      <div class="pair"><div class="msg">${em.html()}</div><div class="msg">${er.html()}</div></div>
    </div></body></html>`;

  // tsx names the functions it hands the page with a helper the page does not have
  const NAME_SHIM = 'window.__name = (f) => f;';
  const b = await pw.chromium.launch();
  const bad: string[] = [];
  const views = [{ id: 'phone', width: 390, height: 844 }, { id: 'wide', width: 1920, height: 1080 }];
  let pages = 0;
  try {
    for (const id of skins) {
      const look = lookCss(shellLook(assets as never, null, id));
      for (const scheme of ['light', 'dark'] as const) {
        for (const v of views) {
          const ctx = await b.newContext({ viewport: { width: v.width, height: v.height }, colorScheme: scheme, ...(v.id === 'phone' ? { hasTouch: true, isMobile: true } : {}) });
          await ctx.addInitScript(NAME_SHIM);
          const pg = await ctx.newPage();
          await pg.setContent(html(look));
          pages += 1;
          const r = await pg.evaluate(() => {
            const box = (sel: string) => { const rs = [...document.querySelectorAll(sel)].map((e) => e.getBoundingClientRect()); return rs.map((x) => [Math.round(x.width), Math.round(x.height)]); };
            const bone = document.querySelector('#l-load .axf-polish-bone') as Element;
            const after = getComputedStyle(document.querySelector('#l-load .axf-polish-shape') as Element, '::after');
            const em = document.querySelector('.axf-polish-empty__title') as Element;
            const btn = document.querySelector('.axf-polish-empty__add') as HTMLElement;
            return {
              rows: [box('#l-load .axf-polish-shape'), box('#l-real .real-row')],
              lists: [box('#l-load'), box('#l-real')],
              cards: [box('#g-load .axf-polish-shape'), box('#g-real .real-card')],
              pics: [box('#p-load .axf-polish-shape'), box('#p-real .real-pic')],
              pages: [box('#pg-load .axf-polish-shape'), box('#pg-real .real-page')],
              anim: after.animationName, moves: after.transform, amount: after.opacity,
              fill: getComputedStyle(bone).backgroundColor,
              title: [getComputedStyle(em).color, getComputedStyle(em).fontSize],
              btnH: btn.getBoundingClientRect().height,
              doing: (document.querySelector('.axf-polish-doing') as HTMLElement).getBoundingClientRect().height > 0,
              overflowX: document.documentElement.scrollWidth > window.innerWidth ? [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 3).map((e) => e.className + ' ' + Math.round(e.getBoundingClientRect().right)).join(' | ') : '',
            };
          });
          const tag = `${id} ${scheme} ${v.id}`;
          const same = (what: string, p: number[][][]) => { if (p[0]!.length !== p[1]!.length || p[0]!.some((x, i) => Math.abs(x[0]! - p[1]![i]![0]!) > 1 || Math.abs(x[1]! - p[1]![i]![1]!) > 1)) bad.push(`${tag}: ${what} loading ${JSON.stringify(p[0])} vs real ${JSON.stringify(p[1])}`); };
          same('rows', r.rows); same('the list', r.lists); same('cards', r.cards); same('the picture', r.pics); same('the page', r.pages);
          if (r.anim !== SHIMMER_KEYFRAMES) bad.push(`${tag}: the sweep runs "${r.anim}"`);
          if (!/^matrix/.test(r.moves)) bad.push(`${tag}: the sweep does not move by transform (${r.moves})`);
          if (/rgba\(0, 0, 0, 0\)|transparent/.test(r.fill)) bad.push(`${tag}: the placeholder has no fill`);
          if (!r.doing) bad.push(`${tag}: the long wait's line is not drawn`);
          if (r.overflowX) bad.push(`${tag}: the page scrolls sideways (${r.overflowX})`);
          if (v.id === 'phone' && r.btnH < 44) bad.push(`${tag}: the add button is ${r.btnH} tall`);
          if (shots && (id === 'amberx-starter' || id === 'neon' || id === 'meadow')) await pg.screenshot({ path: path.join(shots, `${id}-${scheme}-${v.id}.png`), fullPage: true });
          // motion off, then reduced motion: still, and a soft fill stays
          await pg.evaluate(() => document.documentElement.setAttribute('data-fx-polish-motion', 'off'));
          const off = await pg.evaluate(() => { const bone = document.querySelector('#l-load .axf-polish-bone') as Element; const a = getComputedStyle(document.querySelector('#l-load .axf-polish-shape') as Element, '::after'); return { anim: a.animationName, op: a.opacity, fill: getComputedStyle(bone).backgroundColor, pic: getComputedStyle(document.querySelector('.axf-polish-picture__full') as Element).filter }; });
          if (off.anim !== 'none' || off.op !== '0') bad.push(`${tag} motion off: the sweep still runs (${off.anim}, ${off.op})`);
          if (/rgba\(0, 0, 0, 0\)/.test(off.fill)) bad.push(`${tag} motion off: no soft placeholder left`);
          if (off.pic !== 'none') bad.push(`${tag} motion off: the picture still blurs (${off.pic})`);
          await pg.evaluate(() => document.documentElement.removeAttribute('data-fx-polish-motion'));
          await pg.emulateMedia({ reducedMotion: 'reduce' });
          const red = await pg.evaluate(() => getComputedStyle(document.querySelector('#l-load .axf-polish-shape') as Element, '::after').animationName);
          if (red !== 'none') bad.push(`${tag} reduced motion: the sweep still runs`);
          if (shots && id === 'amberx-starter' && v.id === 'phone') await pg.screenshot({ path: path.join(shots, `${id}-${scheme}-${v.id}-reduced.png`), fullPage: true });
          await ctx.close();
        }
      }
    }
    check(`in a browser: every skin (${skins.length}), light and dark, phone and wide (${pages} pages): the shapes are the real things' size, the sweep runs on transform, motion off and reduced motion stand it still`, bad.length === 0, bad.slice(0, 20));

    // opening and scrolling: a long list of shimmering rows against the same list of real rows
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(NAME_SHIM);
    const pg = await ctx.newPage();
    const look = lookCss(shellLook(assets as never, null, 'amberx-starter'));
    await pg.setContent(`<!doctype html><html><head><style>${baseCss}\n${look}\n${css}\n.real-row{height:var(--fx-row-h)}</style></head><body><div id="list" style="display:grid"></div></body></html>`);
    const many = shimmer(doc, 'row', { count: 300 }) as FNode; // the slot's own cap keeps it to a screenful and more many.setAttribute('data-axf-polish-loading', 'shimmer');
    const manyHtml = many.html();
    const realHtml = Array.from({ length: LOADING_MAX_COUNT }, (_, i) => `<div class="real-row">Row ${i}</div>`).join('');
    const timeOf = (h: string) => pg.evaluate(async (h: string) => {
      const list = document.getElementById('list') as HTMLElement;
      list.innerHTML = '';
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const t0 = performance.now();
      list.innerHTML = h;
      void list.getBoundingClientRect().height;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
      const open = performance.now() - t0;
      const frames: number[] = [];
      let last = performance.now();
      for (let i = 0; i < 60; i += 1) {
        window.scrollBy(0, 40);
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        const now = performance.now(); frames.push(now - last); last = now;
      }
      window.scrollTo(0, 0);
      frames.sort((a, b) => a - b);
      return { open, frame: frames[Math.floor(frames.length * 0.9)]! };
    }, h);
    const realT = await timeOf(realHtml);
    const loadT = await timeOf(manyHtml);
    const realT2 = await timeOf(realHtml);
    const base = Math.max(realT.open, realT2.open);
    console.log(`in a browser: ${LOADING_MAX_COUNT} rows open in ${loadT.open.toFixed(1)} ms shimmering vs ${base.toFixed(1)} ms real; 90th percentile scroll frame ${loadT.frame.toFixed(1)} ms vs ${Math.max(realT.frame, realT2.frame).toFixed(1)} ms`);
    check('a long list draws at most a screenful and more of shimmering rows', many.kids.length === LOADING_MAX_COUNT);
    check('opening a long list of shimmering rows stays within a frame or two of the real list', loadT.open < base + 50, { loadT, realT, realT2 });
    check('scrolling it keeps the frame rate (the sweep runs on the compositor)', loadT.frame < Math.max(realT.frame, realT2.frame) + 8, { loadT, realT, realT2 });
    await ctx.close();
  } finally { await b.close(); }
}

loads().then(browser).then(() => {
  console.log(`${failed ? 'FAILED' : 'ok'}: ${passed} passed, ${failed} failed`);
  (globalThis as any).process?.exit?.(failed ? 1 : 0);
}, (e) => { console.log('FAIL', e); (globalThis as any).process?.exit?.(1); });
