/**
 * lib-polish, windows, dialogs, menus and drop-downs move and have depth (windows-polish.ts, and where the shared
 * drawing code uses it: framework/libs/windows, framework/core/dropdown.mjs): the test.
 *
 *   npx -y tsx framework/libs/polish/windows-polish.test.ts               # the stand-in page; the real-browser walk too where Playwright is
 *   npx -y tsx framework/libs/polish/windows-polish.test.ts --must-walk   # fail when the real-browser walk cannot run
 *   npx -y tsx framework/libs/polish/windows-polish.test.ts --shots <dir> # the walk's pictures
 *
 * On a stand-in page (the window library itself, on elements that can be measured and animated):
 *
 *   open and close   a window opens from the rectangle of what was tapped and closes back to it; what was tapped
 *                    gone: the center; nothing tapped (it happened by itself): the center
 *   minimize         goes to the dock and is hidden when it gets there; brought back, it grows out of the dock
 *   full screen      stretches there and back
 *   menus            a menu unfolds from its button and folds back to it
 *   never waits      the window is there and usable the moment it is opened; a press during the move reaches what
 *                    was pressed; a second tap, a close or a minimize cuts the move short
 *   live updates     never replay an entrance and never close what is open (a window, a dialog, a menu)
 *   signals          window-open and window-close, with userCaused true only when he did it
 *   layers           a window and a dialog wear the window layer, a menu the menu layer, the focused window the glow
 *   less, off        less motion: short fades; motion off: everything at once, and everything still happens
 *   every skin       light and dark: the moves run on the skin's tokens inside the cap, the layers' tokens are there
 *
 * In a real browser (Playwright: AXF_PLAYWRIGHT names a playwright-core folder; AXF_ESBUILD an esbuild one): the
 * same, with real taps, on every shipped skin's look, light and dark, at a phone's size and a wide one; the
 * framework's drop-down with its dress; and that opening a window is not slower with the moves than without them,
 * with nothing left running when the page is at rest.
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import { POLISH_MAX_MS, polishCss, polishVars, setPolish } from './index';
import { resetMotion, setMotionEnv, type MotionStep, type MotionTiming, type Rect } from './motion';
import { onSignal, type PolishSignal } from './signals';
import {
  GLOW_ATTR, LAYER_ATTR, LEAVING_ATTR, MENU_LAYER, TAP_FRESH_MS, WINDOW_LAYER, centerOf, createRedrawn, dropdownDress, installPolishCss, lastTap, menuClosing, menuOpened,
  originOf, originRect, setTapClock, watchTaps, windowClosing, windowOpened,
} from './windows-polish';
import { createWindows, type WinDoc, type WinEvent, type WinNode, type Windows } from '../windows/index';
import { shellLook, type LookAssets } from '../../core/amberx-look';

/* ------------------------------------------------------------------ a stand-in page: what the window library and the moves touch */

type Fn = (e: WinEvent) => void;
class Anim {
  cancelled = false;
  onfinish: ((...args: never[]) => unknown) | null = null;
  constructor(public el: N, public steps: MotionStep[], public timing: MotionTiming) {}
  cancel() { this.cancelled = true; }
  end() { this.onfinish?.(); }
}
const ALL: Anim[] = [];
const pxOf = (v: string | undefined) => (v === undefined ? NaN : parseFloat(v));
class N implements WinNode {
  className = '';
  value = '';
  disabled = false;
  parentNode: N | null = null;
  kids: N[] = [];
  attrs = new Map<string, string>();
  listeners: Array<{ type: string; fn: Fn; capture: boolean }> = [];
  anims: Anim[] = [];
  rect: Rect | null = null;
  private own = '';
  style = { props: new Map<string, string>(), setProperty: (n: string, v: string) => { this.style.props.set(n, v); }, removeProperty: (n: string) => { this.style.props.delete(n); }, getPropertyValue: (n: string) => this.style.props.get(n) ?? '' };
  constructor(readonly tagName: string, readonly doc: D) {}
  get children(): N[] { return this.kids; }
  get hidden(): boolean { return this.attrs.has('hidden'); }
  get textContent(): string { return this.kids.length ? this.kids.map((k) => k.textContent).join('') : this.own; }
  set textContent(v: string | null) { for (const k of this.kids) k.parentNode = null; this.kids = []; this.own = v ?? ''; }
  get isConnected(): boolean { let top: N = this; while (top.parentNode) top = top.parentNode; return top === this.doc.documentElement; }
  setAttribute(n: string, v: string) { this.attrs.set(n, String(v)); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  getAttribute(n: string) { return this.attrs.has(n) ? this.attrs.get(n)! : null; }
  private take(n: N) { if (n.parentNode) n.parentNode.kids = n.parentNode.kids.filter((k) => k !== n); n.parentNode = this; }
  append(...nodes: unknown[]) { for (const n of nodes as N[]) { this.take(n); this.kids.push(n); } }
  insertBefore(node: unknown, before: unknown) { const n = node as N; this.take(n); const i = before ? this.kids.indexOf(before as N) : -1; if (i >= 0) this.kids.splice(i, 0, n); else this.kids.push(n); return n; }
  removeChild(node: unknown) { const n = node as N; if (n.parentNode !== this) throw new Error('removeChild: not a child'); this.kids = this.kids.filter((k) => k !== n); n.parentNode = null; return n; }
  remove() { this.parentNode?.removeChild(this); }
  addEventListener(type: string, fn: Fn, options?: boolean | { capture?: boolean }) { this.listeners.push({ type, fn, capture: options === true || (typeof options === 'object' && options?.capture === true) }); }
  removeEventListener(type: string, fn: Fn) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn)); }
  focus() { if (this.isConnected) this.doc.activeElement = this; }
  contains(other: unknown) { return other === this || this.all().includes(other as N); }
  setPointerCapture() { /* not needed here */ }
  releasePointerCapture() { /* not needed here */ }
  all(): N[] { return this.kids.flatMap((k) => [k, ...k.all()]); }
  find(attr: string, value?: string): N | undefined { return this.all().find((n) => (value === undefined ? n.attrs.has(attr) : n.attrs.get(attr) === value)); }
  /** where it is: its own place when it has one (a window's, written by the library), else what the test gave it */
  getBoundingClientRect() {
    const s = this.style.props;
    const own = { left: pxOf(s.get('left')), top: pxOf(s.get('top')), width: pxOf(s.get('width')), height: pxOf(s.get('height')) };
    if (Number.isFinite(own.left) && Number.isFinite(own.width)) return this.hidden ? { left: 0, top: 0, width: 0, height: 0 } : own;
    const r = this.rect ?? { x: 0, y: 0, width: 0, height: 0 };
    return { left: r.x, top: r.y, width: r.width, height: r.height };
  }
  animate(steps: MotionStep[], timing: MotionTiming) { const a = new Anim(this, steps, timing); this.anims.push(a); ALL.push(a); return a; }
  /** the nearest thing that can be tapped (the selector names a button), else the nearest with that word in that attribute */
  closest(sel: string): N | null {
    const has = /^\[([a-z-]+)~='([^']+)'\]$/.exec(sel);
    for (let n: N | null = this; n; n = n.parentNode) {
      if (has ? (n.attrs.get(has[1]!) ?? '').split(' ').includes(has[2]!) : n.tagName === 'BUTTON' || n.attrs.has('data-axf-target')) return n;
    }
    return null;
  }
  querySelectorAll(sel: string): N[] { const names = [...sel.matchAll(/\[([a-z-]+)\]/g)].map((m) => m[1]!); return this.all().filter((n) => names.some((a) => n.attrs.has(a))); }
  live() { return this.anims.filter((a) => !a.cancelled); }
  last() { return this.anims[this.anims.length - 1]; }
}
interface Sent extends WinEvent { prevented: boolean; stopped: boolean }
class D implements WinDoc {
  activeElement: unknown = null;
  listeners: Array<{ type: string; fn: Fn; capture: boolean }> = [];
  documentElement: N = new N('HTML', this);
  body: N = new N('BODY', this);
  defaultView = { innerWidth: 1200, innerHeight: 800 };
  constructor() { this.documentElement.append(this.body); }
  createElement(tag: string) { return new N(tag.toUpperCase(), this); }
  addEventListener(type: string, fn: Fn, options?: boolean | { capture?: boolean }) { this.listeners.push({ type, fn, capture: options === true || (typeof options === 'object' && options?.capture === true) }); }
  removeEventListener(type: string, fn: Fn) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn)); }
  querySelector(sel: string): N | null { const m = /^\[data-axf-target="(.*)"\]$/.exec(sel); return m ? this.documentElement.find('data-axf-target', m[1]!.replace(/\\(.)/g, '$1')) ?? null : null; }
  /** an event the way a browser sends it: the page first (capture), down the tree, up again, the page last */
  send(target: N, type: string, init: Partial<WinEvent> = {}): Sent {
    const e: Sent = { type, target, ...init, prevented: false, stopped: false, defaultPrevented: false, preventDefault() { e.prevented = true; e.defaultPrevented = true; }, stopPropagation() { e.stopped = true; } };
    const path: N[] = [];
    for (let n: N | null = target; n; n = n.parentNode) path.push(n);
    for (const l of [...this.listeners]) if (l.type === type && l.capture) l.fn(e);
    for (const n of [...path].reverse()) { if (e.stopped) break; for (const l of [...n.listeners]) if (l.type === type && l.capture) l.fn(e); }
    for (const n of path) { if (e.stopped) break; for (const l of [...n.listeners]) if (l.type === type && !l.capture) l.fn(e); }
    if (!e.stopped) for (const l of [...this.listeners]) if (l.type === type && !l.capture) l.fn(e);
    return e;
  }
}

/** Checked by the compiler only, never called: a page's real elements and document fit as they are. */
export function realPageFits(el: HTMLElement, button: HTMLButtonElement, doc: Document): void {
  watchTaps(doc); installPolishCss(doc);
  const origin = originOf(doc, button);
  windowOpened(el, { key: 'k', origin }); windowClosing(el, { key: 'k', to: originRect(doc, origin), then: () => el.remove() });
  menuOpened(el, button); menuClosing(el, button, { then: () => el.remove() });
  const r = createRedrawn(doc); r.menu(el, button, 'm'); r.menu(el, () => doc.querySelector('button'), 'm'); r.dialog(el, 'd', { backdrop: el }); r.done();
  dropdownDress.opened(el, button); dropdownDress.closing(el, button, () => el.remove());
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

let failed = 0;
let passed = 0;
function check(what: string, ok: boolean, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${Array.isArray(detail) ? detail.join('\n     ') : typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}

/* ---- the page the stand-in elements are on: the look's variables, the system's less-motion, the frames */
const page = { vars: { ...polishVars(null, 'dark') } as Record<string, string>, rootAttrs: {} as Record<string, string>, reduced: { matches: false }, frames: [] as Array<(t: number) => void>, event: undefined as unknown };
setMotionEnv({
  computed: () => ({ getPropertyValue: (name: string) => (name === 'transform' ? 'none' : page.vars[name] ?? '') }),
  reducedQuery: () => page.reduced,
  rootAttr: (name) => page.rootAttrs[name] ?? null,
  raf: (fn) => { page.frames.push(fn); },
  viewportHeight: () => 800,
  currentEvent: () => page.event,
});
let now = 1000;
setTapClock(() => now);
const heard: PolishSignal[] = [];
const hear = () => onSignal((s) => heard.push(s));
let offHeard = hear();
const endAll = () => { for (let i = 0; i < 20; i++) { const live = ALL.filter((a) => !a.cancelled); if (!live.length) break; for (const a of live) a.end(); const due = page.frames.splice(0); for (const fn of due) fn(0); } };
const fresh = () => {
  endAll(); ALL.length = 0; heard.length = 0; page.frames.length = 0;
  page.vars = { ...polishVars(null, 'dark') }; page.rootAttrs = {}; page.reduced.matches = false;
  resetMotion(); setPolish({ level: 'middle', motion: true, glow: true, sounds: true }, null);
  now += TAP_FRESH_MS * 10;
};
/** The end of this turn: an entrance starts when whoever opened the thing is done with it. */
const tick = () => Promise.resolve();
const ICON: Rect = { x: 40, y: 700, width: 64, height: 64 };
const DOCK: Rect = { x: 560, y: 760, width: 40, height: 40 };
/** A page with the window library on it, an icon to tap, and a dock. */
function desk() {
  const doc = new D();
  const host = doc.createElement('div');
  const icon = doc.createElement('button'); icon.rect = { ...ICON }; icon.setAttribute('data-axf-target', 'view:desk/icon:timer');
  const dock = doc.createElement('button'); dock.rect = { ...DOCK };
  doc.body.append(icon, dock, host);
  const events: string[] = [];
  const windows: Windows = createWindows({
    doc, host, screen: () => ({ width: 1200, height: 800 }), area: () => ({ x: 0, y: 0, width: 1200, height: 740 }),
    dock: () => dock, onChange: (e) => events.push(e.kind),
  });
  const tap = (n: N = icon) => { doc.send(n, 'pointerdown', { clientX: 50, clientY: 710 }); doc.send(n, 'click'); };
  const open = (id = 'timer', more: Record<string, unknown> = {}) => windows.open({ id, app: { id, name: id === 'timer' ? 'Timer' : 'Notes', icon: 'clock' }, ...more });
  const nodeOf = (id: string) => host.kids.find((k) => k.attrs.get('data-axf-window-key') === id) as N;
  return { doc, host, icon, dock, windows, events, tap, open, nodeOf };
}
const first = (a: Anim | undefined) => a?.steps[0];
const lastStep = (a: Anim | undefined) => a?.steps[a.steps.length - 1];
/** The place a transform moves a thing's center by. */
const shiftOf = (t: string | undefined) => { const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(t ?? ''); return m ? { x: Number(m[1]), y: Number(m[2]) } : null; };
const mid = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const rectOfNode = (n: N): Rect => { const b = n.getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; };
const near = (a: { x: number; y: number } | null, b: { x: number; y: number }) => !!a && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;

/* ------------------------------------------------------------------ a window opens from what was tapped and closes back to it */
{
  fresh();
  const d = desk();
  d.tap();
  const w = d.open(); await tick();
  const node = w.node as unknown as N;
  const a = node.last();
  const to = mid(rectOfNode(node));
  check('a window that is opened after a tap grows and fades in from the rectangle of what was tapped', !!a && first(a)?.opacity === 0 && near(shiftOf(first(a)?.transform), { x: mid(ICON).x - to.x, y: mid(ICON).y - to.y }) && /scale\(0\.\d+, 0\.\d+\)/.test(first(a)?.transform ?? '') && lastStep(a)?.transform === 'none', a?.steps);
  check('…inside the cap, on the skin\'s time, and only place, scale and see-through move', !!a && a.timing.duration > 0 && a.timing.duration <= POLISH_MAX_MS && a.steps.every((s) => Object.keys(s).every((k) => k === 'offset' || k === 'transform' || k === 'opacity')), a?.timing);
  check('the window is there and usable the moment it is opened, not when the move ends', node.isConnected && !node.hidden && w.state().focused && d.windows.list().length === 1 && d.events.includes('opened') && a!.cancelled === false);
  check('window-open is signalled, and he did it', heard.length === 1 && heard[0]!.kind === 'window-open' && heard[0]!.userCaused === true, heard);
  check('a window wears the window layer, and the one with the focus the glow', node.getAttribute(LAYER_ATTR) === WINDOW_LAYER && node.getAttribute(GLOW_ATTR) === 'focus');

  // input during the move: a press on something in the window reaches it, and cuts the move short
  const inside = d.doc.createElement('button');
  let pressed = 0;
  inside.addEventListener('pointerdown', () => { pressed += 1; });
  w.body.append(inside as unknown as WinNode);
  const e = d.doc.send(inside, 'pointerdown', { pointerType: 'touch', isPrimary: true });
  check('a press during the move reaches what was pressed: nothing is stopped or taken from it', pressed === 1 && !e.stopped && !e.prevented);
  check('…and that tap cuts the move short: the window is in its place at once', a!.cancelled && node.live().length === 0);

  // close: back to what was tapped
  heard.length = 0;
  d.tap(w.bar as unknown as N);
  const before = rectOfNode(node);
  check('closing answers at once', w.close() === true && d.windows.list().length === 0 && d.windows.get('timer') === null && d.events.includes('closed'));
  const c = node.last();
  check('…and what is left of it shrinks back to the rectangle of what was tapped and fades out', !!c && c !== a && lastStep(c)?.opacity === 0 && near(shiftOf(lastStep(c)?.transform), { x: mid(ICON).x - mid(before).x, y: mid(ICON).y - mid(before).y }) && c.timing.duration <= POLISH_MAX_MS, c?.steps);
  check('…marked as leaving: it takes no tap and no key and is not found by its address', node.isConnected && node.attrs.has(LEAVING_ATTR) && node.attrs.has('inert') && !node.attrs.has('data-axf-window-key') && !node.attrs.has('data-axf-target') && !node.find('data-axf-target'));
  check('window-close is signalled, and he did it', heard.length === 1 && heard[0]!.kind === 'window-close' && heard[0]!.userCaused === true, heard);
  c!.end();
  check('…and it is taken away when the move is over', !node.isConnected);
}
{
  // what was tapped is gone, or off the screen: the center
  fresh();
  const d = desk();
  d.tap();
  const w = d.open(); await tick();
  endAll();
  d.icon.remove();
  const node = w.node as unknown as N;
  w.close();
  check('what was tapped is gone when it closes: it shrinks to its own center', near(shiftOf(lastStep(node.last())?.transform), { x: 0, y: 0 }) && /scale\(0, 0\)/.test(lastStep(node.last())?.transform ?? ''), lastStep(node.last()));
  fresh();
  const d2 = desk();
  d2.tap();
  const w2 = d2.open(); await tick();
  endAll();
  d2.icon.rect = { x: 40, y: 5000, width: 64, height: 64 };
  w2.close();
  check('…and so when it is off the screen', near(shiftOf(lastStep((w2.node as unknown as N).last())?.transform), { x: 0, y: 0 }));
  // the page drew the icon again (another element, the same address): back to where that one is
  fresh();
  const d3 = desk();
  d3.tap();
  const w3 = d3.open(); await tick();
  endAll();
  d3.icon.remove();
  const again = d3.doc.createElement('button'); again.rect = { x: 300, y: 600, width: 64, height: 64 }; again.setAttribute('data-axf-target', 'view:desk/icon:timer');
  d3.doc.body.append(again);
  const n3 = w3.node as unknown as N;
  const was = rectOfNode(n3);
  w3.close();
  check('the page drew what was tapped again since (another element, the same address): it closes back to where that is now', near(shiftOf(lastStep(n3.last())?.transform), { x: mid(again.rect!).x - mid(was).x, y: mid(again.rect!).y - mid(was).y }));
}
{
  // the window library and the polish library are two bundles on the desktop, each with its own signals: where nobody
  // in this copy listens, the signal goes out as the document's event the sounds listen for; heard once, never twice
  fresh();
  const g = globalThis as any;
  const had = { document: g.document, CustomEvent: g.CustomEvent };
  const sent: Array<{ type: string; detail: { kind: string; userCaused: boolean } }> = [];
  g.CustomEvent = class { constructor(public type: string, public init: { detail: unknown }) {} get detail() { return this.init.detail; } };
  g.document = { dispatchEvent: (e: any) => { sent.push({ type: e.type, detail: e.detail }); return true; } };
  try {
    const d = desk();
    d.tap(d.icon);
    const w = d.open(); await tick();
    check('a listener in this copy of the library hears the signal: no event goes out as well', heard.length === 1 && sent.length === 0, { heard, sent });
    offHeard(); heard.length = 0;
    d.tap(w.node as unknown as N);
    w.close();
    check('no listener in this copy (two bundles): window-close goes out once as axf-polish-signal, and he did it', sent.length === 1 && sent[0]!.type === 'axf-polish-signal' && sent[0]!.detail.kind === 'window-close' && sent[0]!.detail.userCaused === true && heard.length === 0, sent);
  } finally {
    offHeard = hear();
    if (had.document === undefined) delete g.document; else g.document = had.document;
    if (had.CustomEvent === undefined) delete g.CustomEvent; else g.CustomEvent = had.CustomEvent;
  }
}
{
  // nobody tapped: it happened by itself
  fresh();
  const d = desk();
  const w = d.open(); await tick();
  const a = (w.node as unknown as N).last();
  check('a window that opens by itself (no tap) grows from its own center', !!a && near(shiftOf(first(a)?.transform), { x: 0, y: 0 }));
  check('…and the signal says nobody did it', heard.length === 1 && heard[0]!.userCaused === false, heard);
  heard.length = 0;
  w.close();
  check('…closed by itself: window-close, not his', heard.length === 1 && heard[0]!.kind === 'window-close' && heard[0]!.userCaused === false, heard);
  // a tap long ago is not what opened it; a tap opens one thing
  fresh();
  const e = desk();
  e.tap();
  now += TAP_FRESH_MS + 1;
  e.open(); await tick();
  check('a tap from a while ago did not open what opens now', heard[0]?.userCaused === false);
  e.tap();
  e.open('notes'); await tick();
  heard.length = 0;
  const third = e.windows.open({ id: 'third', app: { id: 'third', name: 'Third', icon: 'clock' } }); await tick();
  check('one tap opens one thing: the next window that opens after it was not opened by that tap', heard.length === 1 && heard[0]!.userCaused === false && near(shiftOf(first((third.node as unknown as N).last())?.transform), { x: 0, y: 0 }));
  // the page says what it opens from, and that he did it (a word said)
  fresh();
  const f = desk();
  const said = f.open('timer', { from: { x: 900, y: 40, width: 20, height: 20 }, userCaused: true }); await tick();
  const sn = said.node as unknown as N;
  check('the page can say what it opens from and that he did it (by voice)', heard[0]?.userCaused === true && near(shiftOf(first(sn.last())?.transform), { x: 910 - mid(rectOfNode(sn)).x, y: 50 - mid(rectOfNode(sn)).y }));
  // a window that was open already when the page was loaded
  fresh();
  const g = desk();
  const still = g.open('timer', { still: true }); await tick();
  check('a window that is only drawn again (the page was loaded again) is just there: no move, no sound, and still on its layer', (still.node as unknown as N).anims.length === 0 && heard.length === 0 && (still.node as unknown as N).getAttribute(LAYER_ATTR) === WINDOW_LAYER);
}

/* ------------------------------------------------------------------ minimize goes to the dock; full screen and back stretches */
{
  fresh();
  const d = desk();
  d.tap();
  const w = d.open(); await tick();
  endAll();
  const node = w.node as unknown as N;
  const at = rectOfNode(node);
  w.minimize();
  const m = node.last();
  check('minimize slides the window to its icon in the dock and fades it out', !!m && lastStep(m)?.opacity === 0 && near(shiftOf(lastStep(m)?.transform), { x: mid(DOCK).x - mid(at).x, y: mid(DOCK).y - mid(at).y }) && m.timing.duration <= POLISH_MAX_MS, m?.steps);
  check('…it is minimized at once (the shell is told, the next window has the focus) and still in sight while it slides', w.state().minimized && d.events.includes('minimized') && !node.hidden && node.attrs.has('inert'));
  m!.end();
  check('…and hidden when it gets there', node.hidden);
  check('minimizing makes no sound of a window closing', heard.filter((s) => s.kind === 'window-close').length === 0);
  w.restore(); await tick();
  const r = node.last();
  check('brought back, it is there at once (it takes taps again) and grows out of the dock', !node.hidden && !node.attrs.has('inert') && !w.state().minimized && r !== m && first(r)?.opacity === 0 && near(shiftOf(first(r)?.transform), { x: mid(DOCK).x - mid(at).x, y: mid(DOCK).y - mid(at).y }), r?.steps);
  // brought back while it is still sliding: the slide is cut short and it is not hidden
  endAll();
  w.minimize();
  const m2 = node.last();
  w.restore(); await tick();
  check('brought back while it slides: the slide is cut short and it stays in sight', m2!.cancelled && !node.hidden && !w.state().minimized);
  endAll();

  // full screen and back
  const floating = rectOfNode(node);
  w.fullScreen(true);
  const s = node.last();
  const full = rectOfNode(node);
  check('full screen: the window is there at once, and stretches to it from where it was', w.state().fullScreen && full.width === 1200 && full.height === 800 && !!s && /scale\(0\.\d+, 0\.\d+\)/.test(first(s)?.transform ?? '') && near(shiftOf(first(s)?.transform), { x: mid(floating).x - mid(full).x, y: mid(floating).y - mid(full).y }) && lastStep(s)?.transform === 'none' && first(s)?.opacity === undefined, s?.steps);
  endAll();
  w.putBack();
  const b = node.last();
  check('…and back: it stretches down to where it was', !w.state().fullScreen && b !== s && /scale\(\d+(\.\d+)?, \d+(\.\d+)?\)/.test(first(b)?.transform ?? '') && near(shiftOf(first(b)?.transform), { x: mid(full).x - mid(rectOfNode(node)).x, y: mid(full).y - mid(rectOfNode(node)).y }), b?.steps);
  endAll();

  // dragging, resizing and a move that is said are not animated
  const n0 = node.anims.length;
  w.moveTo(300, 200); w.resizeTo(500, 400); w.nudge('left'); w.grow(0.2);
  const bar = w.bar as unknown as N;
  d.doc.send(bar, 'pointerdown', { pointerType: 'mouse', button: 0, isPrimary: true, clientX: 320, clientY: 210, pointerId: 1 });
  d.doc.send(bar, 'pointermove', { pointerType: 'mouse', clientX: 400, clientY: 300, pointerId: 1 });
  d.doc.send(bar, 'pointerup', { pointerType: 'mouse', clientX: 400, clientY: 300, pointerId: 1 });
  check('dragging, resizing and moving a window are not animated', node.anims.length === n0);
}

/* ------------------------------------------------------------------ a second tap, a close or a minimize cuts a move short */
{
  fresh();
  const d = desk();
  d.tap();
  const w = d.open(); await tick();
  const node = w.node as unknown as N;
  const a = node.last()!;
  d.tap();
  const same = d.open() === w; await tick();
  check('a second tap on the icon while its window grows: the window that is there comes to the top, nothing opens twice and nothing plays again', same && node.anims.length === 1 && d.windows.list().length === 1);
  d.doc.send(w.bar as unknown as N, 'keydown', { key: 'ArrowLeft' });
  check('a key on it cuts the move short', a.cancelled);
  fresh();
  const e = desk();
  e.tap();
  const w2 = e.open(); await tick();
  const n2 = w2.node as unknown as N;
  const grow = n2.last()!;
  w2.minimize();
  check('minimizing while it grows cuts the grow short and starts the slide', grow.cancelled && n2.last() !== grow && !n2.last()!.cancelled);
  fresh();
  const f = desk();
  f.tap();
  const w3 = f.open(); await tick();
  const n3 = w3.node as unknown as N;
  const g3 = n3.last()!;
  w3.close();
  check('closing while it grows cuts the grow short and starts the way out', g3.cancelled && n3.last() !== g3 && f.windows.list().length === 0);
  {
    fresh();
    const q = desk();
    q.tap();
    const w5 = q.open();
    const n5 = w5.node as unknown as N;
    w5.minimize();
    await tick();
    check('put away in the same turn it was opened: it never grows in, it slides to the dock', n5.anims.length === 1 && lastStep(n5.last())?.opacity === 0);
  }
  // opened again while the old one is still on its way out: a new window, which grows in
  f.tap();
  const w4 = f.open(); await tick();
  check('opened again while the last one is still leaving: it is a new window and it grows in', w4.node !== w3.node && (w4.node as unknown as N).anims.length === 1 && f.windows.list().length === 1);
}

/* ------------------------------------------------------------------ a live update never replays an entrance and never closes what is open */
{
  fresh();
  const d = desk();
  d.tap();
  const w = d.open(); await tick();
  const node = w.node as unknown as N;
  endAll();
  const n0 = ALL.length;
  for (let i = 0; i < 25; i++) { w.values({ title: `Tea ${i}` }); w.update({ app: { name: `Timer ${i}` } }); }
  d.windows.refit();
  d.open(); await tick();
  check('a live update to a window (its values, its app, the screen) does not replay its entrance', ALL.length === n0 && node.live().length === 0);
  check('…and does not close it', d.windows.list().length === 1 && node.isConnected && !node.attrs.has(LEAVING_ATTR) && !heard.some((s) => s.kind === 'window-close'));

  // a dialog
  heard.length = 0;
  const ask = d.doc.createElement('button'); ask.rect = { x: 700, y: 300, width: 80, height: 30 }; ask.setAttribute('data-axf-target', 'view:desk/button:ask');
  d.doc.body.append(ask);
  d.tap(ask);
  const dlg = d.windows.dialog({ id: 'rename', title: 'Rename', owner: 'timer', buttons: [{ id: 'save', label: 'Save', kind: 'primary' }] });
  const box = dlg.box as unknown as N;
  box.rect = { x: 340, y: 200, width: 520, height: 300 };
  await tick();
  check('a dialog opens at once, on the window layer, and window-open says he did it', dlg.open && box.getAttribute(LAYER_ATTR) === WINDOW_LAYER && heard.length === 1 && heard[0]!.kind === 'window-open' && heard[0]!.userCaused === true, heard);
  const da = box.last();
  check('…growing from what was tapped', !!da && first(da)?.opacity === 0 && !!shiftOf(first(da)?.transform));
  endAll();
  const n1 = ALL.length;
  for (let i = 0; i < 25; i++) { dlg.update({ title: `Rename ${i}`, text: `Line ${i}` }); d.windows.dialog({ id: 'rename', title: `Rename ${i}` }); w.values({ title: `Tea ${i}` }); }
  check('a live update never replays a dialog\'s entrance and never closes it', ALL.length === n1 && dlg.open && d.windows.dialogs().length === 1 && box.isConnected);
  heard.length = 0;
  d.doc.send(box, 'keydown', { key: 'Escape' });
  const layer = dlg.node as unknown as N;
  check('Escape closes it at once; window-close says he did it', !dlg.open && d.windows.dialogs().length === 0 && heard.length === 1 && heard[0]!.kind === 'window-close' && heard[0]!.userCaused === true, heard);
  check('…the box shrinks back to what was tapped, the dimmed screen fades with it, and neither takes a tap', near(shiftOf(lastStep(box.last())?.transform), { x: mid(ask.rect!).x - 600, y: mid(ask.rect!).y - 350 }) && layer.isConnected && layer.attrs.has(LEAVING_ATTR) && layer.attrs.has('inert') && lastStep(layer.last())?.opacity === 0, [lastStep(box.last()), lastStep(layer.last())]);
  endAll();
  check('…and both are gone when the move is over', !layer.isConnected && !box.isConnected);
  // closed by a command, nobody near: not his
  now += TAP_FRESH_MS + 1;
  const d2 = d.windows.dialog({ id: 'again', title: 'Again' });
  heard.length = 0;
  d2.close('command');
  check('a dialog closed by itself (a command, no tap): window-close, not his', heard.length === 1 && heard[0]!.userCaused === false, heard);
}

/* ------------------------------------------------------------------ menus unfold from their button; a page that draws them again */
{
  fresh();
  const doc = new D();
  const overlays = doc.createElement('div');
  const button = doc.createElement('button'); button.rect = { x: 100, y: 40, width: 80, height: 30 };
  doc.body.append(button, overlays);
  const redrawn = createRedrawn(doc);
  let menu: N = doc.createElement('div');
  const draw = (withMenu: boolean) => {
    for (const k of [...overlays.kids]) if (!k.attrs.has(LEAVING_ATTR)) k.remove();
    if (withMenu) { menu = doc.createElement('div'); menu.rect = { x: 100, y: 74, width: 220, height: 300 }; menu.setAttribute('data-axf-target', 'view:desk/menu'); redrawn.menu(menu, button, 'menu:more'); overlays.append(menu); }
    redrawn.done();
  };
  draw(true); await tick();
  const opened = menu;
  const a = opened.last();
  check('a menu unfolds from its button: from the side the button is on (it hangs under it: from above)', !!a && Number(first(a)?.opacity) === 0 && /^translateY\(calc\(.*?\* -1\)\)/.test(first(a)?.transform ?? '') && a.timing.duration <= POLISH_MAX_MS, JSON.stringify(a?.steps));
  check('…and wears the menu layer', opened.getAttribute(LAYER_ATTR) === MENU_LAYER);
  endAll();
  const n0 = ALL.length;
  for (let i = 0; i < 25; i++) { draw(true); await tick(); }
  check('a live update that draws the menu again does not replay its entrance', ALL.length === n0 && menu !== opened && menu.anims.length === 0 && menu.getAttribute(LAYER_ATTR) === MENU_LAYER);
  check('…and does not close it', redrawn.open().length === 1 && menu.isConnected && overlays.kids.length === 1);
  const lastDrawn = menu;
  draw(false);
  check('when a draw has it no more, what was last drawn of it folds back to its button', redrawn.open().length === 0 && lastDrawn.isConnected && lastDrawn.attrs.has(LEAVING_ATTR) && lastDrawn.attrs.has('inert') && !lastDrawn.attrs.has('data-axf-target') && lastDrawn.last()?.timing.direction === 'reverse', lastDrawn.last()?.steps);
  endAll();
  check('…and is gone when it has', !lastDrawn.isConnected && overlays.kids.length === 0);
  draw(true); await tick();
  check('opened again, it unfolds again', menu.anims.length === 1);
  endAll();
  // a menu over its button (the dock's) comes from below
  fresh();
  const up = doc.createElement('div'); up.rect = { x: 100, y: 400, width: 220, height: 300 };
  const under = doc.createElement('button'); under.rect = { x: 100, y: 720, width: 60, height: 40 };
  doc.body.append(up, under);
  menuOpened(up, under); await tick();
  check('a menu that opens upward (the dock\'s) unfolds from below', /translateY\(calc\(/.test(first(up.last())?.transform ?? '') && !/^translateY\(calc\(.*?\* -1\)\)/.test(first(up.last())?.transform ?? ''), JSON.stringify(first(up.last())));
  let gone = 0;
  menuClosing(up, under, { then: () => { gone += 1; } });
  check('folding back does not wait for anybody: `then` runs when it is over', gone === 0 && up.attrs.has(LEAVING_ATTR));
  endAll();
  check('…once', gone === 1);

  // the dialog a page draws itself
  fresh();
  const tapped = doc.createElement('button'); tapped.rect = { x: 900, y: 700, width: 50, height: 50 };
  doc.body.append(tapped);
  doc.send(tapped, 'pointerdown');
  let back: N = doc.createElement('div');
  let box: N = doc.createElement('div');
  const drawDialog = (on: boolean) => {
    for (const k of [...overlays.kids]) if (!k.attrs.has(LEAVING_ATTR)) k.remove();
    if (on) { back = doc.createElement('div'); back.rect = { x: 0, y: 0, width: 1200, height: 800 }; box = doc.createElement('div'); box.rect = { x: 340, y: 200, width: 520, height: 400 }; back.append(box); redrawn.dialog(box, 'settings:timer', { backdrop: back }); overlays.append(back); }
    redrawn.done();
  };
  drawDialog(true); await tick();
  check('a dialog the page draws itself grows from what was tapped, on the window layer, with window-open', box.getAttribute(LAYER_ATTR) === WINDOW_LAYER && near(shiftOf(first(box.last())?.transform), { x: 925 - 600, y: 725 - 400 }) && heard.length === 1 && heard[0]!.kind === 'window-open' && heard[0]!.userCaused === true, [first(box.last()), heard]);
  endAll();
  const n1 = ALL.length;
  for (let i = 0; i < 25; i++) { drawDialog(true); await tick(); }
  check('…drawn again by live updates: no entrance again, still open', ALL.length === n1 && redrawn.open().length === 1 && box.isConnected);
  heard.length = 0;
  const lastBack = back;
  drawDialog(false);
  check('…and when a draw has it no more it shrinks back, the dimmed screen with it, with window-close', lastBack.isConnected && lastBack.attrs.has(LEAVING_ATTR) && heard.length === 1 && heard[0]!.kind === 'window-close', heard);
  endAll();
  check('…then it is gone', !lastBack.isConnected);
}

/* ------------------------------------------------------------------ taps */
{
  fresh();
  const doc = new D();
  const b = doc.createElement('button'); b.rect = { x: 10, y: 20, width: 30, height: 40 }; b.setAttribute('data-axf-target', 'a/b');
  const inner = doc.createElement('span');
  b.append(inner); doc.body.append(b);
  check('nothing is remembered on a page nobody watches', lastTap(doc) === null);
  const off = watchTaps(doc);
  const off2 = watchTaps(doc);
  doc.send(inner, 'pointerdown');
  check('a tap inside a button is a tap on the button: its rectangle and its address', lastTap(doc)?.el === b && lastTap(doc)?.address === 'a/b' && lastTap(doc)?.rect.width === 30);
  now += TAP_FRESH_MS + 1;
  check('…for a moment only', lastTap(doc) === null);
  doc.send(b, 'keydown', { key: 'a' });
  check('a letter typed is not a tap', lastTap(doc) === null);
  doc.send(b, 'keydown', { key: 'Enter' });
  check('Enter is', lastTap(doc)?.el === b);
  const heard = (): number => doc.listeners.length;
  check('watching twice listens once, and stops when the last one has', heard() === 3 && (off(), heard() === 3) && (off2(), heard() === 0));
  check('the center of a thing has no size', JSON.stringify(centerOf({ x: 10, y: 20, width: 100, height: 60 })) === JSON.stringify({ x: 60, y: 50, width: 0, height: 0 }));
  check('a page with no constructed stylesheets is left alone (the pieces\' stylesheet is not forced on it)', installPolishCss(doc) === false);
}

/* ------------------------------------------------------------------ less motion, all off */
{
  fresh();
  page.reduced.matches = true;
  const d = desk();
  d.tap();
  const w = d.open(); await tick();
  const node = w.node as unknown as N;
  const a = node.last();
  check('less motion: the window fades in, shortly, and does not move', !!a && a.steps.every((s) => s.transform === undefined) && a.timing.duration <= POLISH_MAX_MS, a?.steps);
  endAll();
  w.fullScreen(true);
  check('…full screen is there at once, with a short fade', w.state().fullScreen && (node.last()?.steps.every((s) => s.transform === undefined) ?? true));
  endAll();
  w.close();
  check('…and it fades out', node.last()?.steps.every((s) => s.transform === undefined) === true && node.last()?.timing.direction === 'reverse');
  endAll();
  check('…and is gone', !node.isConnected);

  fresh();
  setPolish({ motion: false, glow: false, sounds: false }, null);
  const e = desk();
  e.tap();
  const w2 = e.open(); await tick();
  const n2 = w2.node as unknown as N;
  w2.minimize();
  const hiddenAtOnce = n2.hidden;
  w2.restore(); w2.fullScreen(true); w2.putBack();
  const dlg = e.windows.dialog({ id: 'x', title: 'X' });
  dlg.close();
  check('all off: nothing moves, and everything still happens at once (open, minimize, restore, full screen, a dialog)', ALL.length === 0 && hiddenAtOnce && !n2.hidden && !w2.state().fullScreen && !(dlg.node as unknown as N).isConnected, ALL.length);
  w2.close();
  check('…a closed window is gone at once', !n2.isConnected && e.windows.list().length === 0);
  check('…and the signals are still sent (whoever listens decides: the sounds are off)', heard.filter((s) => s.kind === 'window-open').length === 2 && heard.filter((s) => s.kind === 'window-close').length === 2, heard);
}

/* ------------------------------------------------------------------ every skin, light and dark */
{
  const look = await import(path.join(fw, 'core', 'amberx-look.ts'));
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const byRef = new Map<string, any>();
  for (const type of look.LOOK_ASSET_TYPES as string[]) {
    const dir = path.join(fw, 'assets', type);
    if (!fs.existsSync(dir)) continue;
    for (const n of fs.readdirSync(dir)) if (n.endsWith('.json')) { const a = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); if (a?.type === type && a.data) byRef.set(`${type}/${a.id}`, a); }
  }
  const assets: LookAssets = (t, id) => byRef.get(`${t}/${id}`) ?? null;
  const skins: string[] = ['amberx-starter', ...JSON.parse(fs.readFileSync(path.join(fw, 'libs', 'skins', 'library.json'), 'utf8')).skins.presets];
  const bad: string[] = [];
  const NEED = ['--fx-depth-window-shadow', '--fx-depth-window-edge', '--fx-depth-window-bg', '--fx-depth-menu-shadow', '--fx-depth-menu-edge', '--fx-depth-menu-bg', '--fx-glow-focus', '--fx-glow-focus-color', '--fx-glow-size', '--fx-motion-long', '--fx-motion-medium', '--fx-motion-short', '--fx-motion-spring'];
  for (const id of skins) {
    const l = shellLook(assets, null, id);
    if (!l) { bad.push(`${id}: no look`); continue; }
    for (const side of ['light', 'dark'] as const) {
      fresh();
      page.vars = { ...l.vars.base, ...l.vars[side] };
      const missing = NEED.filter((t) => !String(page.vars[t] ?? '').trim());
      if (missing.length) bad.push(`${id} ${side}: no ${missing.join(', ')}`);
      const d = desk();
      d.tap();
      const w = d.open(); await tick();
      const node = w.node as unknown as N;
      const moves = [node.last()];
      endAll(); w.fullScreen(true); moves.push(node.last()); endAll(); w.putBack(); moves.push(node.last()); endAll();
      w.minimize(); moves.push(node.last()); endAll(); w.restore(); await tick(); moves.push(node.last()); endAll(); w.close(); moves.push(node.last());
      const long = moves.filter((m) => m && m.timing.duration > POLISH_MAX_MS);
      if (long.length) bad.push(`${id} ${side}: a move of ${long[0]!.timing.duration} ms`);
      // a skin that sets its times to nothing moves nothing; every other one plays all six
      const zero = Number.parseFloat(page.vars['--fx-motion-long'] ?? '') === 0;
      if (!zero && (moves.some((m) => !m) || new Set(moves).size !== 6)) bad.push(`${id} ${side}: ${new Set(moves.filter(Boolean)).size} of 6 moves played`);
      if (moves.some((m) => m && !/^(linear|cubic-bezier\([^()]+\))$/.test(m.timing.easing))) bad.push(`${id} ${side}: an easing that is not the skin's spring`);
    }
  }
  check(`every shipped skin (${skins.length}), light and dark: a window opens, stretches, slides to the dock, comes back and closes on the skin's own times and spring, inside the cap, and the window and menu layers and the focus glow have their tokens`, bad.length === 0 && skins.length >= 20, bad.slice(0, 12));
}

/* ------------------------------------------------------------------ the layers' looks: the library's stylesheets */
{
  const css = polishCss();
  const winCss = fs.readFileSync(path.join(fw, 'libs', 'windows', 'windows.css'), 'utf8');
  check('the pieces\' stylesheet has the window and menu layers and the focus glow, by the attributes put on here', css.includes(`[${LAYER_ATTR}='${WINDOW_LAYER}']`) && css.includes(`[${LAYER_ATTR}='${MENU_LAYER}']`) && css.includes(`[${GLOW_ATTR}~='focus']`));
  check('the window library\'s stylesheet keeps the skin\'s own window shadow under the layer\'s edge light, and gives the focused window the layer\'s shadow and the glow', /\.axf-windows-frame\.fx-window\[data-fx-depth='window'\]\.is-focused \{[^}]*var\(--axf-glow-ring\)[^}]*var\(--fx-depth-window-edge\)[^}]*var\(--fx-desk-win-shadow\)[^}]*var\(--fx-depth-window-shadow\)/.test(winCss) && /\[data-fx-depth='window'\] \{[^}]*var\(--fx-depth-window-bg\)[^}]*var\(--fx-depth-window-edge\), var\(--fx-desk-win-shadow-back\)/.test(winCss));
  check('…what leaves takes no tap', /\[data-axf-polish-leaving\][^{]*\{ pointer-events: none; \}/.test(winCss));
  check('…and it writes no keyframes, no times and no colour of its own for any of it', !/@keyframes/.test(winCss) && !/animation(-name)?\s*:(?!\s*none)/.test(winCss) && !/(^|[\s(,])\d*\.?\d+m?s\b/.test(winCss.replace(/\/\*[\s\S]*?\*\//g, '')));
  const dd = fs.readFileSync(path.join(fw, 'core', 'dropdown.mjs'), 'utf8');
  check('the framework\'s drop-down takes its dress from the page and still imports nothing', /export function setDropdownDress/.test(dd) && !/^\s*import\s/m.test(dd) && typeof dropdownDress.opened === 'function' && typeof dropdownDress.closing === 'function');
}

await walk();

console.log(`polish windows: ${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);

/* ------------------------------------------------------------------ in a real browser */

async function walk() {
  const must = argv.includes('--must-walk');
  const shotsAt = argv.includes('--shots') ? path.resolve(argv[argv.indexOf('--shots') + 1] ?? 'windows-polish-shots') : '';
  const mod = await import('node:' + 'module');
  const http = await import('node:' + 'http');
  const require = mod.createRequire(import.meta.url);
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const firstOf = (names: Array<string | undefined>, ok: (m: any) => boolean) => { for (const n of names) { if (!n) continue; try { const m = require(n); if (ok(m)) return m; } catch { /* the next one */ } } return null; };
  const pw = firstOf([proc.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright', '/root/expense-tracker/node_modules/playwright-core'], (m) => !!m?.chromium);
  const esbuild = firstOf([proc.env.AXF_ESBUILD, 'esbuild', '/root/expense-tracker/node_modules/esbuild'], (m) => typeof m?.build === 'function');
  if (!pw || !esbuild) {
    console.log(`- polish windows: the real-browser walk was skipped: no ${!pw ? 'Playwright' : 'esbuild'} here (set AXF_PLAYWRIGHT to a playwright-core folder${!esbuild ? ' and AXF_ESBUILD to an esbuild one' : ''})`);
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
    stdin: { contents: PAGE_SCRIPT, resolveDir: here, loader: 'ts', sourcefile: 'windows-polish-walk.ts' },
    bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', loader: { '.json': 'json' },
  });
  const script: string = built.outputFiles[0].text;
  const html = (skin: string, mode: 'light' | 'dark') => {
    const attrs = Object.entries(lookOf(skin, mode).attrs as Record<string, string>).map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`).join('');
    return `<!doctype html><html lang="en"${attrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Windows that move</title>
<link rel="stylesheet" href="/axf.css"><link rel="stylesheet" href="/look.css?skin=${skin}&mode=${mode}"><link rel="stylesheet" href="/windows.css"><link rel="stylesheet" href="/page.css"></head>
<body><main id="behind"><button id="icon" class="fx-btn" type="button" data-axf-target="view:walk/icon:timer">Timer</button><button id="ask" class="fx-btn" type="button" data-axf-target="view:walk/button:ask">Ask</button><button id="more" class="fx-btn" type="button">More</button><span id="pick"></span></main>
<div id="windows"></div><div id="overlays"></div><footer id="dock" class="fx-text"><button id="dock-timer" class="fx-btn" type="button">T</button></footer><script type="module" src="/walk.mjs"></script></body></html>`;
  };
  // the test page's own layout only (tokens of the look; nothing of a frame or a menu is restyled)
  const pageCss = `body { margin: 0; background: var(--fx-bg); color: var(--fx-text); font-family: var(--fx-font); font-size: var(--fx-font-size); }
#behind { display: flex; flex-wrap: wrap; gap: var(--fx-dens-gap-lg); padding: var(--fx-dens-gap-3xl); }
#dock { position: fixed; left: 0; right: 0; bottom: 0; height: calc(var(--fx-size-button-height) * 2); display: flex; align-items: center; justify-content: center; background: var(--fx-surface2); border-top: var(--fx-border-w) solid var(--fx-border); z-index: 55; }
.walk-app { padding: var(--fx-dens-gap-2xl); display: flex; flex-direction: column; gap: var(--fx-dens-gap-lg); }
.walk-menu { position: fixed; z-index: 90; padding: var(--fx-dens-gap-md); }`;
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const server = http.createServer((req: any, res: any) => {
    const u = new URL(req.url ?? '/', 'http://x');
    // the page's own policy: no inline style, as the desktop's
    const send = (type: string, body: string) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'" }); res.end(body); };
    const mode = u.searchParams.get('mode') === 'light' ? 'light' : 'dark';
    const skin = u.searchParams.get('skin') ?? skins[0]!;
    if (u.pathname === '/') return send('text/html', html(skin, mode));
    if (u.pathname === '/walk.mjs') return send('text/javascript', script);
    if (u.pathname === '/axf.css') return send('text/css', fs.readFileSync(path.join(fw, 'ui', 'axf.css'), 'utf8'));
    if (u.pathname === '/windows.css') return send('text/css', fs.readFileSync(path.join(fw, 'libs', 'windows', 'windows.css'), 'utf8'));
    if (u.pathname === '/page.css') return send('text/css', pageCss);
    if (u.pathname === '/look.css') return send('text/css', look.lookCss(lookOf(skin, mode)));
    if (u.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${server.address().port}`;
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const browser: any = await pw.chromium.launch().catch((e: unknown) => { console.log(`- polish windows: the real-browser walk was skipped: the browser did not start (${String(e).split('\n')[0]})`); return null; });
  if (!browser) { server.close(); if (must) check('the real-browser walk ran', false, 'asked for with --must-walk'); return; }
  if (shotsAt) fs.mkdirSync(shotsAt, { recursive: true });
  const SIZES = [{ name: 'phone', width: 390, height: 844, touch: true }, { name: 'wide', width: 1920, height: 1080, touch: false }];
  try {
    for (const size of SIZES) {
      const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch, deviceScaleFactor: size.touch ? 2 : 1 });
      const pg = await ctx.newPage();
      const errors: string[] = [];
      pg.on('pageerror', (e: unknown) => errors.push(String(e)));
      // (the look names the skins' fonts, which this page does not serve)
      pg.on('console', (m: { type(): string; text(): string }) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const T = <R,>(fn: string, ...args: unknown[]): Promise<R> => pg.evaluate(([f, a]: [string, unknown[]]) => (window as any).T[f](...a), [fn, args] as [string, unknown[]]);
      const load = async (skin: string, mode: 'light' | 'dark', reduced = false) => {
        await pg.emulateMedia({ colorScheme: mode, reducedMotion: reduced ? 'reduce' : 'no-preference' });
        await pg.goto(`${base}/?skin=${skin}&mode=${mode}`);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        await pg.waitForFunction(() => (window as any).T?.ready === true);
      };
      const tapOn = async (sel: string) => { const b = await pg.locator(sel).boundingBox(); const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }; if (size.touch) await pg.touchscreen.tap(at.x, at.y); else await pg.mouse.click(at.x, at.y); };
      const tapAt = async (at: { x: number; y: number }) => { if (size.touch) await pg.touchscreen.tap(at.x, at.y); else await pg.mouse.click(at.x, at.y); };
      const rested = () => pg.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
      const shot = async (name: string) => { if (shotsAt) await pg.screenshot({ path: path.join(shotsAt, `${size.name}-${name}.png`) }); };
      const tag = `[browser, ${size.name}]`;

      // every skin, light and dark: the whole round on the skin's real look
      const bad: string[] = [];
      for (const skin of skins) for (const mode of ['light', 'dark'] as const) {
        await load(skin, mode);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const r: any = await T('round');
        const t = `${skin} ${mode}`;
        if (r.props.some((p: string) => p !== 'transform' && p !== 'opacity')) bad.push(`${t}: animates ${r.props.join(', ')}`);
        if (r.longest > POLISH_MAX_MS + 0.5) bad.push(`${t}: ${r.longest} ms`);
        if (r.played.length !== 7 && !r.still) bad.push(`${t}: played ${r.played.join(', ')}`);
        if (r.unresolved.length) bad.push(`${t}: the look's tokens were not worked out in ${r.unresolved.join(', ')}`);
        if (r.leftOver) bad.push(`${t}: ${r.leftOver} animations left on when it was over`);
        if (r.ghosts) bad.push(`${t}: ${r.ghosts} things that left are still on the page`);
        if (!r.layers) bad.push(`${t}: a window, a dialog or a menu is not on its layer (${JSON.stringify(r.layerOf)})`);
        if (!r.readable) bad.push(`${t}: the window or the menu has no background of its own (${r.bg})`);
        if (!r.sheet) bad.push(`${t}: the pieces' stylesheet is not on the page`);
        if (r.overflow) bad.push(`${t}: the page got a scrollbar from a move`);
      }
      check(`${tag} every skin (${skins.length}), light and dark: a window opens, stretches, goes to the dock, comes back and closes, a dialog opens and closes, a menu unfolds and folds: only place, scale and see-through move, inside the cap, on the look's tokens; each is on its layer; nothing is left behind; and the pieces' stylesheet is on a page that allows no inline style`, bad.length === 0 && errors.length === 0, [...bad.slice(0, 12), ...errors.slice(0, 5)]);

      for (const mode of ['dark', 'light'] as const) {
        const tg = `[browser, ${size.name}, ${mode}]`;
        await load(skins[0]!, mode);
        // a real tap opens it from the icon
        await tapOn('#icon');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const o: any = await T('held', 'timer');
        check(`${tg} a real tap on an icon opens its window growing from that icon: it starts on the icon, small and see-through`, o.open && o.anims === 1 && o.opacity0 === 0 && Math.abs(o.from.x - o.icon.x) <= 2 && Math.abs(o.from.y - o.icon.y) <= 2 && o.ms <= POLISH_MAX_MS, o);
        await shot(`${mode}-1-opening`);
        // input during the move: a real tap on a button in the window, while the move is held half way
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const spot: any = await T('insideSpot', 'timer');
        await tapAt(spot);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const after: any = await T('after', 'timer');
        check(`${tg} a real tap on a button inside the window while it is still growing presses that button (input works during the move)`, after.pressed === 1, after);
        check(`${tg} …and cuts the move short: the window is whole and in its place at once`, after.anims === 0 && after.whole, after);
        await shot(`${mode}-2-open`);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const look1: any = await T('looks', 'timer');
        check(`${tg} the window is on the window layer: a shadow and edge of its own, and the glow of what is focused`, look1.layer === 'window' && look1.glow === 'focus' && look1.shadow !== 'none' && look1.shadow !== look1.shadowNoGlow, look1);
        // a second window, by itself: a moment after his last tap (a window that opens right after a tap was opened by it)
        await pg.waitForTimeout(TAP_FRESH_MS + 100);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const two: any = await T('second');
        check(`${tg} another window opened by itself: the signal says nobody did it; the focus glow is on the one in front only`, two.userCaused === false && two.glowFront === 'focus' && two.glowBack === null && two.shadowFront !== two.shadowBack, two);
        await rested();
        await T('closeQuiet', 'notes');
        await rested();
        // live updates
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const live: any = await T('live', 'timer');
        check(`${tg} live updates to the window do not replay its entrance and do not close it`, live.anims === 0 && live.open, live);
        // full screen and back
        await tapOn('[data-axf-window-key="timer"] [data-axf-window-button="maximize"]');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const fs1: any = await T('moving', 'timer');
        check(`${tg} a real tap on Maximize: full screen at once, stretching there from where it was`, fs1.state.fullScreen && fs1.anims === 1 && /scale/.test(fs1.first) && fs1.opacityMoves === false, fs1);
        await rested();
        await shot(`${mode}-3-full-screen`);
        await tapOn('[data-axf-window-key="timer"] [data-axf-window-button="maximize"]');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const fs2: any = await T('moving', 'timer');
        check(`${tg} …and back, stretching down`, !fs2.state.fullScreen && fs2.anims === 1 && /scale/.test(fs2.first), fs2);
        await rested();
        // minimize to the dock, and back
        await tapOn('[data-axf-window-key="timer"] [data-axf-window-button="minimize"]');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const mn: any = await T('moving', 'timer');
        check(`${tg} a real tap on Minimize: it slides to its icon in the dock, still in sight on the way`, mn.state.minimized && mn.anims === 1 && !mn.hidden && Math.abs(mn.to.x - mn.dock.x) <= 2 && Math.abs(mn.to.y - mn.dock.y) <= 2, mn);
        await rested();
        check(`${tg} …and is hidden when it gets there`, await T('hidden', 'timer'));
        await tapOn('#dock-timer');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const rs: any = await T('moving', 'timer');
        check(`${tg} a tap on its dock icon: back at once, growing out of the dock`, !rs.state.minimized && !rs.hidden && rs.anims === 1 && Math.abs(rs.from.x - rs.dock.x) <= 2 && Math.abs(rs.from.y - rs.dock.y) <= 2, rs);
        await rested();
        // a dialog
        await tapOn('#ask');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const dg: any = await T('dialogNow');
        check(`${tg} a real tap opens a dialog growing from the button that was tapped, on the window layer; the keyboard is in it at once`, dg.open && dg.anims === 1 && dg.layer === 'window' && dg.focusIn && Math.abs(dg.from.x - dg.ask.x) <= 2 && Math.abs(dg.from.y - dg.ask.y) <= 2, dg);
        await pg.keyboard.type('Oolong');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const typed: any = await T('dialogLive');
        check(`${tg} typing works while it grows, and live updates neither replay its entrance nor close it`, typed.value === 'Oolong' && typed.open && typed.entrances === 1, typed);
        await rested();
        await shot(`${mode}-4-dialog`);
        await pg.keyboard.press('Escape');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const dc: any = await T('dialogGone');
        check(`${tg} Escape closes it at once: it shrinks back to the button, takes no tap on the way, and the keyboard is back`, dc.closed && dc.leaving === 1 && dc.inert && dc.focus === 'ask', dc);
        await rested();
        check(`${tg} …and nothing of it is left`, (await T<number>('count', '.axf-windows-dialog, .axf-windows-dialog-layer')) === 0);
        // a menu the page draws again with every update
        await tapOn('#more');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const mu: any = await T('menuNow');
        check(`${tg} a menu unfolds from its button (from above: it hangs under it, however wide it is), on the menu layer`, mu.count === 1 && mu.anims === 1 && mu.layer === 'menu' && mu.dy < -1 && Math.abs(mu.dx) < 1 && mu.shadow !== 'none', mu);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const ml: any = await T('menuLive');
        check(`${tg} drawn again by 25 live updates: it does not come in again and stays open`, ml.count === 1 && ml.entrances === 1, ml);
        await rested();
        await shot(`${mode}-5-menu`);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const mc: any = await T('menuClose');
        check(`${tg} closed: it folds back to its button and takes no tap meanwhile`, mc.leaving === 1 && mc.anims === 1, mc);
        await rested();
        check(`${tg} …and is gone`, (await T<number>('count', '.walk-menu')) === 0);
        // the framework's drop-down, with its dress
        await tapOn('#pick .fx-pick');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const dd: any = await T('pickNow');
        check(`${tg} the framework's drop-down: its list unfolds from its field, on the menu layer, and the keyboard is in it at once`, dd.open && dd.anims >= 1 && dd.layer === 'menu' && dd.focusIn && dd.cssAnimation === 'none', dd);
        await pg.keyboard.press('ArrowDown');
        await pg.keyboard.press('Enter');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const dp: any = await T('pickDone');
        check(`${tg} …a key during the move picks a choice; the list folds away and is gone`, dp.value !== '' && dp.panels === dp.leaving, dp);
        await rested();
        check(`${tg} …nothing of it is left`, (await T<number>('count', '.fx-pick__panel, .fx-pick__scrim')) === 0);
        // close: back to the icon
        await tapOn('[data-axf-window-key="timer"] [data-axf-window-button="close"]');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const cl: any = await T('closing');
        check(`${tg} a real tap on Close: closed at once; what is left shrinks back to the icon it was opened from and takes no tap`, cl.windows === 0 && cl.leaving === 1 && cl.anims === 1 && Math.abs(cl.to.x - cl.icon.x) <= 2 && Math.abs(cl.to.y - cl.icon.y) <= 2 && cl.through, cl);
        await rested();
        check(`${tg} …and it is gone`, (await T<number>('count', '.axf-windows-frame')) === 0);
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const sg: any = await T('signals');
        check(`${tg} the signals: window-open and window-close, his when he tapped, not his when it happened by itself`, JSON.stringify(sg) === JSON.stringify(['window-open:true', 'window-open:false', 'window-close:false', 'window-open:true', 'window-close:true', 'window-close:true']), sg);
        // a second tap on the icon during the move
        await tapOn('#icon');
        await tapOn('#icon');
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const tw: any = await T('twice');
        check(`${tg} a second tap while it opens (on the icon, or on the window growing out of it): one window, never a second entrance, and it is whole at once or when its one move ends`, tw.windows === 1 && tw.entrances <= 1 && tw.whole, tw);
        await T('closeQuiet', 'timer');
        await rested();
        check(`${tg} no error on the page`, errors.length === 0, errors.slice(0, 5));
      }

      // less motion (the system's setting), then all off
      await load(skins[0]!, 'dark', true);
      await tapOn('#icon');
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const less: any = await T('moving', 'timer');
      check(`${tag} less motion: the window fades in shortly and does not move`, less.anims === 1 && less.moves === false && less.ms <= POLISH_MAX_MS, less);
      await rested();
      await T('closeQuiet', 'timer');
      await rested();
      await load(skins[0]!, 'dark');
      await T('allOff');
      await tapOn('#icon');
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const off: any = await T('offRound');
      check(`${tag} all off: nothing moves and nothing glows; open, full screen, minimize, a dialog, a menu and close all still happen at once`, off.anims === 0 && off.ghosts === 0 && off.did && off.glowShadow === off.plainShadow, off);

      // speed: opening is not slower with the moves than without, and a page at rest runs nothing
      await load(skins[0]!, 'dark');
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      const speed: any = await T('speed');
      console.log(`- polish windows ${tag}: opening a window takes ${speed.on.toFixed(2)} ms with the moves and ${speed.off.toFixed(2)} ms with motion off (median of ${speed.n}); scrolling inside a window: ${speed.scrollOn.toFixed(2)} ms a frame with, ${speed.scrollOff.toFixed(2)} ms without`);
      check(`${tag} opening a window is not slower with the moves than without (its own work, not the time the move plays: the window is usable at once)`, speed.on <= speed.off * 1.5 + 2, speed);
      check(`${tag} scrolling inside a window is not slower, and a page at rest has nothing running`, speed.scrollOn <= speed.scrollOff * 1.25 + 2 && speed.atRest === 0, speed);
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
}
}

/* The page of the real-browser walk: the window library as a page gets it, with a page's own menu and the framework's drop-down. */
const PAGE_SCRIPT = String.raw`
import { createWindows, createRedrawn, dropdownDress, setPolish } from '../windows/index';
import { onSignal } from './signals';
import { createDropdown, setDropdownDress } from '../../core/dropdown.mjs';

const $ = (id: string) => document.getElementById(id)!;
const heard: string[] = [];
onSignal((s) => heard.push(s.kind + ':' + s.userCaused));
const pressed: string[] = [];
const windows = createWindows({
  doc: document, view: window, host: $('windows'),
  area: () => ({ x: 0, y: 0, width: innerWidth, height: innerHeight - $('dock').getBoundingClientRect().height }),
  dock: (id) => document.getElementById('dock-' + id),
  handlers: { icon: () => null },
});
const redrawn = createRedrawn(document);
setDropdownDress(dropdownDress);
const content = (id: string) => (body: HTMLElement) => {
  const box = document.createElement('div'); box.className = 'walk-app';
  const b = document.createElement('button'); b.className = 'fx-btn'; b.type = 'button'; b.textContent = 'Inside'; b.id = 'inside-' + id;
  b.addEventListener('click', () => pressed.push(id));
  box.append(b);
  for (let i = 0; i < 80; i++) { const p = document.createElement('p'); p.className = 'fx-text'; p.textContent = 'Line ' + (i + 1) + ' of what the app shows, long enough to scroll.'; box.append(p); }
  body.append(box);
};
const open = (id: string, more: Record<string, unknown> = {}) => windows.open({ id, app: { id, name: id === 'timer' ? 'Timer' : 'Notes', icon: 'clock' }, content: content(id) as never, ...more });
const nodeOf = (id: string) => document.querySelector('[data-axf-window-key="' + id + '"]') as HTMLElement;
const mid = (r: DOMRect | { left: number; top: number; width: number; height: number }) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
/** The library's moves on a thing (an animation the stylesheet has for it is not one of them). */
const animsOf = (el: Element | null) => (el ? el.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) : []);
const frames = (a: Animation) => (a.effect as KeyframeEffect).getKeyframes();
const msOf = (a: Animation) => Number((a.effect as KeyframeEffect).getComputedTiming().duration) + Number((a.effect as KeyframeEffect).getComputedTiming().delay);
/** Where a thing is drawn at one end of the move that is on it (0 = its start, 1 = its end). */
const drawnAt = (el: HTMLElement, at: 0 | 1) => { const a = animsOf(el)[0]; if (!a) return mid(el.getBoundingClientRect()); const t = a.currentTime; const was = a.playState; a.pause(); a.currentTime = at ? msOf(a) - 0.01 : 0; const m = mid(el.getBoundingClientRect()); a.currentTime = t; if (was === 'running') a.play(); return m; };
/** What is moving now (an opening animation of the stylesheet that has played stays on its element, at rest). */
const running = () => document.getAnimations().filter((a) => a.playState === 'running').length;
const rest = () => new Promise<void>((done) => { const tick = () => (running() ? requestAnimationFrame(tick) : done()); tick(); });
const shadowOf = (el: Element) => getComputedStyle(el).boxShadow;

$('icon').addEventListener('click', () => open('timer'));
$('dock-timer').addEventListener('click', () => windows.get('timer')?.restore());
let dialog: ReturnType<typeof windows.dialog> | null = null;
$('ask').addEventListener('click', () => {
  const field = document.createElement('input'); field.className = 'fx-input'; field.id = 'ask-field';
  dialog = windows.dialog({ id: 'rename', title: 'Rename the timer', owner: 'timer', content: field as never, buttons: [{ id: 'cancel', label: 'Cancel' }, { id: 'save', label: 'Save', kind: 'primary' }] });
});
// a menu the page draws again with every update, as the desktop's
let menuOpen = false;
const drawMenu = () => {
  const place = $('overlays');
  for (const n of [...place.children]) if (!n.hasAttribute('data-axf-polish-leaving')) n.remove();
  if (menuOpen) {
    const r = $('more').getBoundingClientRect();
    const menu = document.createElement('div'); menu.className = 'fx-popover fx-ctx walk-menu';
    const list = document.createElement('ul'); list.className = 'fx-menu';
    for (const name of ['One', 'Two', 'Three']) { const li = document.createElement('li'); li.className = 'fx-menu__li'; const b = document.createElement('button'); b.className = 'fx-menu__item'; b.type = 'button'; b.textContent = name; li.append(b); list.append(li); }
    menu.append(list);
    menu.style.setProperty('left', Math.round(r.left) + 'px'); menu.style.setProperty('top', Math.round(r.bottom + 4) + 'px');
    redrawn.menu(menu, $('more'), 'menu:more');
    place.append(menu);
  }
  redrawn.done();
};
$('more').addEventListener('click', () => { menuOpen = !menuOpen; drawMenu(); });
const pick = createDropdown({ options: ['Small', 'Middle', 'Large'], value: '', label: 'Size', address: 'view:walk/setting:size' });
$('pick').append(pick.el);
let entrances = 0;
const countEntrances = (el: Element) => { entrances = 0; const seen = new WeakSet<Animation>(); const tick = () => { for (const a of animsOf(el)) if (!seen.has(a)) { seen.add(a); entrances += 1; } if (el.isConnected) requestAnimationFrame(tick); }; tick(); };

(window as any).T = {
  ready: true,
  count: (sel: string) => document.querySelectorAll(sel).length,
  signals: () => heard.splice(0),
  hidden: (id: string) => nodeOf(id).hidden,
  /** hold the move that is on the window half way, and say where it started */
  held: (id: string) => {
    const el = nodeOf(id); const a = animsOf(el)[0];
    const out = { open: !!el && windows.list().length === 1, anims: animsOf(el).length, opacity0: a ? Number(frames(a)[0].opacity) : -1, from: drawnAt(el, 0), icon: mid($('icon').getBoundingClientRect()), ms: a ? msOf(a) : 0 };
    if (a) { a.pause(); a.currentTime = msOf(a) / 2; }
    return out;
  },
  insideSpot: (id: string) => mid(document.getElementById('inside-' + id)!.getBoundingClientRect()),
  after: (id: string) => { const el = nodeOf(id); const s = windows.get(id)!.state(); const r = el.getBoundingClientRect(); return { pressed: pressed.length, anims: animsOf(el).length, whole: Math.abs(r.width - s.rect.width) < 1 && Math.abs(r.left - s.rect.x) < 1 && getComputedStyle(el).opacity === '1' }; },
  looks: (id: string) => {
    const el = nodeOf(id); const shadow = shadowOf(el);
    setPolish({ glow: false }); const shadowNoGlow = shadowOf(el); setPolish({ glow: true });
    return { layer: el.getAttribute('data-fx-depth'), glow: el.getAttribute('data-fx-glow'), shadow, shadowNoGlow };
  },
  second: () => {
    heard.length = 1;
    open('notes');
    return { userCaused: heard[heard.length - 1] === 'window-open:true', glowFront: nodeOf('notes').getAttribute('data-fx-glow'), glowBack: nodeOf('timer').getAttribute('data-fx-glow'), shadowFront: shadowOf(nodeOf('notes')), shadowBack: shadowOf(nodeOf('timer')) };
  },
  closeQuiet: (id: string) => { windows.get(id)?.close(); },
  live: async (id: string) => {
    const w = windows.get(id)!;
    for (let i = 1; i <= 25; i++) { w.values({ title: 'Tea ' + i }); w.update({ app: { name: 'Timer' } }); }
    open(id);
    await new Promise((r) => requestAnimationFrame(r));
    return { anims: animsOf(nodeOf(id)).length, open: windows.list().some((x) => x.id === id), title: w.state().title };
  },
  moving: (id: string) => {
    const el = nodeOf(id); const a = animsOf(el)[0]; const k = a ? frames(a) : [];
    return { state: windows.get(id)!.state(), anims: animsOf(el).length, hidden: el.hidden, first: k[0] ? String(k[0].transform) : '', ms: a ? msOf(a) : 0,
      opacityMoves: k.some((f) => f.opacity !== undefined && Number(f.opacity) !== 1), moves: k.some((f) => f.transform !== undefined && f.transform !== 'none'),
      from: drawnAt(el, 0), to: drawnAt(el, 1), dock: mid($('dock-timer').getBoundingClientRect()) };
  },
  dialogNow: () => {
    const box = document.querySelector('.axf-windows-dialog') as HTMLElement;
    countEntrances(box);
    return { open: !!dialog?.open, anims: animsOf(box).length, layer: box.getAttribute('data-fx-depth'), focusIn: box.contains(document.activeElement), from: drawnAt(box, 0), ask: mid($('ask').getBoundingClientRect()) };
  },
  dialogLive: async () => {
    for (let i = 1; i <= 25; i++) { dialog!.update({ title: 'Rename the timer ' + i, text: 'Line ' + i }); windows.dialog({ id: 'rename', title: 'Rename the timer' }); }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { value: (document.getElementById('ask-field') as HTMLInputElement).value, open: !!dialog?.open, entrances };
  },
  dialogGone: () => ({ closed: !dialog?.open && windows.dialogs().length === 0, leaving: document.querySelectorAll('.axf-windows-dialog[data-axf-polish-leaving]').length, inert: !!document.querySelector('.axf-windows-dialog-layer[inert]'), focus: document.activeElement?.id }),
  menuNow: () => {
    const menu = document.querySelector('.walk-menu') as HTMLElement; const a = animsOf(menu)[0];
    countEntrances($('overlays'));
    const from = drawnAt(menu, 0), to = drawnAt(menu, 1);
    return { count: document.querySelectorAll('.walk-menu').length, anims: animsOf(menu).length, layer: menu.getAttribute('data-fx-depth'), dy: from.y - to.y, dx: from.x - to.x, shadow: shadowOf(menu), ms: a ? msOf(a) : 0 };
  },
  menuLive: async () => {
    let n = 0;
    const seen = new WeakSet<Animation>();
    for (const a of document.querySelectorAll('.walk-menu')[0].getAnimations()) seen.add(a);
    for (let i = 0; i < 25; i++) { drawMenu(); for (const m of document.querySelectorAll('.walk-menu')) for (const a of m.getAnimations()) if (!seen.has(a)) { seen.add(a); n += 1; } }
    await new Promise((r) => requestAnimationFrame(r));
    return { count: document.querySelectorAll('.walk-menu').length, entrances: 1 + n };
  },
  menuClose: () => { menuOpen = false; drawMenu(); const ghost = document.querySelector('.walk-menu') as HTMLElement; return { leaving: document.querySelectorAll('.walk-menu[data-axf-polish-leaving][inert]').length, anims: animsOf(ghost).length }; },
  pickNow: () => {
    const panel = document.querySelector('.fx-pick__panel') as HTMLElement;
    return { open: !!panel, anims: animsOf(panel).length, layer: panel?.getAttribute('data-fx-depth'), focusIn: !!panel && panel.contains(document.activeElement), cssAnimation: getComputedStyle(panel).animationName };
  },
  pickDone: () => ({ value: pick.value(), panels: document.querySelectorAll('.fx-pick__panel').length, leaving: document.querySelectorAll('.fx-pick__panel[data-axf-polish-leaving]').length }),
  closing: () => {
    const ghost = document.querySelector('.axf-windows-frame') as HTMLElement;
    const r = ghost.getBoundingClientRect();
    const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { windows: windows.list().length, leaving: document.querySelectorAll('.axf-windows-frame[data-axf-polish-leaving][inert]').length, anims: animsOf(ghost).length, to: drawnAt(ghost, 1), icon: mid($('icon').getBoundingClientRect()), through: !ghost.contains(under) };
  },
  twice: async () => { const el = nodeOf('timer'); const n = animsOf(el).length; await rest(); const s = windows.get('timer')!.state(); const r = el.getBoundingClientRect(); return { windows: windows.list().length, entrances: n, whole: Math.abs(r.width - s.rect.width) < 1 && getComputedStyle(el).opacity === '1' }; },
  allOff: () => { setPolish({ motion: false, glow: false, sounds: false }); },
  offRound: () => {
    const w = windows.get('timer')!; const el = nodeOf('timer');
    const moves = () => document.getAnimations().filter((a) => a.playState === 'running' && (!(a instanceof CSSAnimation) || !!(a.effect as KeyframeEffect).target?.closest('.axf-windows-dialog-layer, .walk-menu, .axf-windows-frame') && !(a.effect as KeyframeEffect).target?.closest('.fx-titlebar'))  && !(a instanceof CSSTransition)).length;
    let anims = moves();
    const glowShadow = shadowOf(el);
    el.removeAttribute('data-fx-glow'); const plainShadow = shadowOf(el); el.setAttribute('data-fx-glow', 'focus');
    w.fullScreen(true); anims += moves(); const full = w.state().fullScreen;
    w.putBack(); w.minimize(); anims += moves(); const hid = el.hidden;
    w.restore(); anims += moves();
    const d = windows.dialog({ id: 'x', title: 'X' }); anims += moves(); d.close(); anims += moves();
    menuOpen = true; drawMenu(); anims += moves(); const had = document.querySelectorAll('.walk-menu').length; menuOpen = false; drawMenu(); anims += moves();
    w.close(); anims += moves();
    return { anims, ghosts: document.querySelectorAll('[data-axf-polish-leaving]').length + document.querySelectorAll('.axf-windows-frame, .axf-windows-dialog, .walk-menu').length, did: full && hid && had === 1 && windows.list().length === 0, glowShadow, plainShadow };
  },
  /** the whole round on this look, for every skin */
  round: async () => {
    const props = new Set<string>(); const played: string[] = []; const unresolved: string[] = []; let longest = 0;
    const note = (name: string, el: Element | null) => {
      for (const a of animsOf(el)) {
        if (a instanceof CSSAnimation) continue;
        played.push(name); longest = Math.max(longest, msOf(a));
        for (const f of frames(a)) for (const k of Object.keys(f)) if (!['offset', 'easing', 'composite', 'computedOffset'].includes(k)) props.add(k);
        // the look's tokens are worked out: at one end of the move the thing is really drawn somewhere else, or see-through
        const at = a.currentTime; a.pause();
        const ends = [0, msOf(a) - 0.01].map((t) => { a.currentTime = t; const c = getComputedStyle(el as Element); return (c.transform === 'none' || c.transform === 'matrix(1, 0, 0, 1, 0, 0)') && c.opacity === '1'; });
        a.currentTime = at; a.play();
        if (ends[0] && ends[1]) unresolved.push(name);
      }
    };
    $('icon').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    // (an entrance starts at the end of the turn it was opened in)
    const turn = () => Promise.resolve();
    const w = open('timer'); const el = nodeOf('timer');
    await turn(); note('open', el);
    const layerOf: Record<string, string | null> = { window: el.getAttribute('data-fx-depth') };
    const bg = getComputedStyle(el).backgroundColor;
    await rest();
    w.fullScreen(true); note('stretch', el); await rest(); w.putBack(); await rest();
    w.minimize(); note('dock', el); await rest(); w.restore(); await turn(); note('back', el); await rest();
    const d = windows.dialog({ id: 'q', title: 'Q' }); await turn(); note('dialog', d.box as never); layerOf.dialog = (d.box as unknown as Element).getAttribute('data-fx-depth'); await rest(); d.close(); await rest();
    menuOpen = true; drawMenu(); const menu = document.querySelector('.walk-menu'); await turn(); note('menu', menu); layerOf.menu = menu?.getAttribute('data-fx-depth') ?? null; const menuBg = menu ? getComputedStyle(menu).backgroundColor : '';
    await rest(); menuOpen = false; drawMenu(); await rest();
    w.close(); note('close', document.querySelector('.axf-windows-frame')); await rest();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const clear = (c: string) => !c || c === 'transparent' || /rgba?\([^)]*[,/]\s*0\)$/.test(c);
    return {
      props: [...props], played: [...new Set(played)], unresolved, longest, still: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fx-motion-long')) === 0,
      leftOver: running(), ghosts: document.querySelectorAll('[data-axf-polish-leaving], .axf-windows-frame, .axf-windows-dialog, .walk-menu').length,
      layers: layerOf.window === 'window' && layerOf.dialog === 'window' && layerOf.menu === 'menu', layerOf, readable: !clear(bg) && !clear(menuBg), bg: bg + ' / ' + menuBg,
      sheet: document.adoptedStyleSheets.length >= 1, overflow: document.documentElement.scrollWidth > innerWidth + 1,
    };
  },
  speed: async () => {
    const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const n = 15;
    const frame = () => new Promise<number>((r) => requestAnimationFrame((t) => r(t)));
    const run = async (motion: boolean) => {
      setPolish({ motion });
      const times: number[] = [];
      for (let i = 0; i < n; i++) {
        $('icon').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        const t0 = performance.now();
        const w = open('timer');
        // through the end of the turn (the move starts there), and the page laid out as the next frame needs it
        await Promise.resolve();
        void nodeOf('timer').offsetWidth;
        times.push(performance.now() - t0);
        await frame();
        w.close();
        await rest(); await frame();
      }
      // scrolling inside an open window, at rest
      const w = open('timer', { still: true });
      await rest();
      const body = w.body as unknown as HTMLElement;
      const gaps: number[] = [];
      let last = await frame();
      for (let i = 0; i < 40; i++) { body.scrollTop += 24; const t = await frame(); gaps.push(t - last); last = t; }
      const atRest = running();
      w.close(); await rest();
      return { open: median(times), scroll: median(gaps), atRest };
    };
    const off = await run(false);
    const on = await run(true);
    return { n, on: on.open, off: off.open, scrollOn: on.scroll, scrollOff: off.scroll, atRest: on.atRest };
  },
};
`;

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
