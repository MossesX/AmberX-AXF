/**
 * lib-polish: the controls (build p-61bbc6a4, Brett, Dec 31 2026: "Why did they look so bland ... Everything looks
 * very bland."). The shared drawing code's buttons, icons, switches, tabs and page changes, collapsible sections,
 * number and status badges, progress, done / failed / waiting, toolbars, headers and dividers, put on the library's
 * pieces (motion.ts, depth.ts, loading.ts, signals.ts). Nothing here is a move, a time, a keyframe or a sound of its
 * own: every move is a motion piece, every look a depth or glow piece, every sound a signal.
 *
 *   import { installControls, sweepControls } from '<framework>/libs/polish/controls';
 *   const stop = installControls(document);          // once: presses, the switch's own signal, focus glow, closing sections
 *   sweepControls(document, { userCaused });         // after every draw: what changed since the last draw moves
 *
 * A page that draws everything again after every answer (the new console does) makes new elements every time, so
 * what a control was the last time is remembered by its address (`data-axf-target`, the console-control@1 address),
 * never by its element. That is also what keeps a live update from replaying anything: only a real change moves.
 *
 * | What                          | How                                                                                   |
 * | ---                           | ---                                                                                   |
 * | buttons, icon buttons, tool buttons | press in and spring back (`motion.press`, one set of listeners); lift under the pointer (`depth.lift`); a soft glow on focus (`glow.focus`); picked (`aria-pressed`, `is-on`, `is-active`, `aria-current`) glows `picked`; a press on its way (`data-axf-waiting`) glows `running` |
 * | the desktop's and the dock's icons | press in and spring back; the tile's art lifts under the pointer                  |
 * | switches                      | press in and spring back; a flip sends `signal('switch', { userCaused })` once (the tap itself, or the draw that shows a change he did not make by a tap); on glows `picked`; focus glows |
 * | tabs and pages                | the entry in force of a nav or a tab row is remembered per place; when it changes the page beside it slides the way he went (`motion.page-slide`: forward from the end side, back from the start side; a nav down a side: down and up) |
 * | collapsible sections          | a section's fold button (`aria-expanded`, not a menu's) opening: the section opens to its real height (`motion.collapse`); closing: it closes from the tap, while the answer is on its way |
 * | number badges                 | a changed number ticks (`motion.tick`, up from below, down from above); the same number does nothing |
 * | status badges and chips       | a changed status pulses (`motion.pulse`); a change to done, failed or waiting has its own move (`motion.done`, `motion.failed`, `motion.waiting`) and done / failed send their signal |
 * | progress                      | the fill slides from the last value to the new one (`motion.progress`), also when the draw made it again |
 * | toolbars                      | their own layer (`depth.raised`)                                                        |
 * | headers, dividers             | `depth.header` (accent bar, wash, icon on an accent disc), `depth.divider` (fading, accent middle) |
 * | text on accent and status colours | a badge, a chip, a picked tab or a primary button whose text would not read on its colour takes the look's colour that does (`readableInk`, WCAG AA) |
 * | a page that loads             | `pageLoading`: the page shimmer in the real page's shape, only past a blink, saying what it does on a long wait; the same page drawn again keeps its time |
 *
 * The rules of the motions are the runner's (motion.ts): a tap works at once and cuts a move short, nothing runs longer
 * than about a third of a second, only transform and opacity move, less motion is short fades, motion off is nothing.
 * The sweep reads the page once per draw, and only what it needs (one query, then the few things that changed).
 *
 * Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */
import { signal } from './index';
import { colorOf, contrastRatio, over, readableInk, READABLE_MIN, type LookColors } from './depth';
import { loadingSlot, LOADING_DELAY_MS, LOADING_LONG_MS, type LoadingDoc, type LoadingNode, type LoadingSlot } from './loading';
import {
  collapse, installPress, pageSlide, press, progress as moveProgress, pulse, status as moveStatus, tick,
  type MotionEl, type Move, type PageDir, type StatusState,
} from './motion';
import './sounds';

/* ================================================================== the smallest part of a page this file touches */

/** An element of the page (a page's element is one; so is a test's stand-in). */
export interface CtlEl extends MotionEl {
  readonly tagName?: string;
  classList: { add(...n: string[]): void; remove(...n: string[]): void; contains(n: string): boolean };
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
  matches(selector: string): boolean;
  closest(selector: string): CtlEl | null;
  querySelectorAll(selector: string): ArrayLike<CtlEl>;
  querySelector(selector: string): CtlEl | null;
  readonly parentElement?: CtlEl | null;
  readonly children?: ArrayLike<CtlEl>;
  readonly textContent: string | null;
  hidden?: boolean;
  checked?: boolean;
  contains?(other: unknown): boolean;
  isConnected?: boolean;
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown; getPropertyValue(name: string): string };
}
/** What the sweep looks in: the document, or a part of it. */
export interface CtlRoot { querySelectorAll(selector: string): ArrayLike<CtlEl> }
/** A computed style (the browser's getComputedStyle, or a test's). */
export type Computed = (el: CtlEl) => { getPropertyValue(name: string): string; color?: string; backgroundColor?: string; direction?: string } | null;

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const G = globalThis as any;
const browserComputed: Computed = (el) => (typeof G.getComputedStyle === 'function' ? G.getComputedStyle(el) : null);
const all = (list: ArrayLike<CtlEl> | null | undefined): CtlEl[] => (list ? Array.from(list) : []);

/* ================================================================== what each control gets */

/** The framework's controls, by what they are: the selectors the sweep and the press listeners match. */
export const CONTROL_SELECTORS = Object.freeze({
  button: '.fx-btn, .fx-iconbtn, .fx-toolbtn',
  icon: '.amberx-tile, .amberx-dock__item',
  iconArt: '.amberx-art',
  switch: '.fx-switch',
  switchInput: 'input[role="switch"], .fx-switch__input',
  tab: '.fx-nav__item, .fx-seg__opt, .fx-pagenav__btn, [role="tab"]',
  nav: 'nav, [role="tablist"], [role="menubar"]',
  fold: 'button[aria-expanded]:not([aria-haspopup])',
  numberBadge: '.fx-badge, .fx-nav__badge, .fx-toolbtn__badge, [data-axf-count]',
  status: '.fx-chip[data-tone], .fx-chip[data-fx-anim], .fx-statusbadge, [data-axf-status]',
  progress: '[data-axf-progress]',
  toolbar: '.fx-toolbar, [role="toolbar"]',
  header: '.fx-card__head, .fx-panes__head, .fx-pagehead',
  divider: 'hr.fx-divider, .fx-divider',
});

/** The class each kind is given (the pieces' own class names, depth.ts). */
export const CONTROL_LOOKS = Object.freeze({
  button: ['axf-depth-lift', 'axf-glow-focus'],
  iconArt: ['axf-depth-lift'],
  tab: ['axf-glow-focus'],
  toolbar: ['axf-depth-raised'],
  header: ['axf-depth-header'],
  divider: ['axf-depth-divider'],
} as const);

/** What presses in under the finger and springs back: buttons, icons and switches (tiles are the grid's). */
export const PRESS_CONTROLS = [CONTROL_SELECTORS.button, CONTROL_SELECTORS.icon, CONTROL_SELECTORS.switch, CONTROL_SELECTORS.tab].join(', ');

/** Picked, in every way the framework's controls say it. */
const PICKED = '.is-on, .is-active, .is-current, [aria-current="page"], [aria-selected="true"], [aria-pressed="true"]';
/** A press on its way, or a status that is going on. */
const RUNNING_ANIMS = ['splitting', 'building', 'ci', 'fixing', 'merging', 'running'];
/** Where a control's address comes from: its own, or the nearest one around it. */
const TARGET = '[data-axf-target]';

/** The address a control is remembered by, or null (what has no address is never remembered: it may not move). */
export function keyOf(el: CtlEl, what: string): string | null {
  const own = el.getAttribute('data-axf-target');
  if (own) return `${own}|${what}`;
  const around = el.closest?.(TARGET)?.getAttribute('data-axf-target');
  return around ? `${around}|${what}` : null;
}

/* ================================================================== glows by state: data-fx-glow */

function setGlow(el: CtlEl, state: string, on: boolean): void {
  const now = (el.getAttribute('data-fx-glow') ?? '').split(/\s+/).filter(Boolean);
  const has = now.includes(state);
  if (on === has) return;
  const next = on ? [...now, state] : now.filter((s) => s !== state);
  if (next.length) el.setAttribute('data-fx-glow', next.join(' ')); else el.removeAttribute('data-fx-glow');
}

/** The look classes that go with a control's own classes (what `polishClass` and `decorate` add). */
const BY_CLASS: ReadonlyArray<[RegExp, readonly string[]]> = [
  [/(?:^|\s)fx-(?:btn|iconbtn|toolbtn)(?:\s|$)/, CONTROL_LOOKS.button],
  [/(?:^|\s)(?:fx-nav__item|fx-seg__opt|fx-pagenav__btn)(?:\s|$)/, CONTROL_LOOKS.tab],
  [/(?:^|\s)fx-toolbar(?:\s|$)/, CONTROL_LOOKS.toolbar],
  [/(?:^|\s)(?:fx-card__head|fx-panes__head|fx-pagehead)(?:\s|$)/, CONTROL_LOOKS.header],
  [/(?:^|\s)fx-divider(?:\s|$)/, CONTROL_LOOKS.divider],
];
/**
 * A control's classes with its looks added, for the code that makes it: `el.className = polishClass('fx-btn')`. Put on
 * when the element is made, the looks cost nothing more than the draw (put on after it is laid out, the page is styled
 * twice); `decorate` in the sweep still puts on what was drawn without it.
 */
export function polishClass(className: string): string {
  let out = className;
  for (const [re, add] of BY_CLASS) if (re.test(className)) for (const c of add) if (!` ${out} `.includes(` ${c} `)) out += ` ${c}`;
  return out;
}

const addMissing = (el: CtlEl, add: readonly string[]) => { for (const c of add) if (!el.classList.contains(c)) el.classList.add(c); };
/** Put the looks on one control: its class pieces and its glow by state. Idempotent; a draw may call it again. */
export function decorate(el: CtlEl): void {
  if (el.matches(CONTROL_SELECTORS.button)) { addMissing(el, CONTROL_LOOKS.button); glowStates(el); }
  if (el.matches(CONTROL_SELECTORS.tab)) { addMissing(el, CONTROL_LOOKS.tab); glowStates(el); }
  if (el.matches(CONTROL_SELECTORS.iconArt) && el.parentElement?.matches(CONTROL_SELECTORS.icon)) addMissing(el, CONTROL_LOOKS.iconArt);
  if (el.matches(CONTROL_SELECTORS.toolbar)) addMissing(el, CONTROL_LOOKS.toolbar);
  if (el.matches(CONTROL_SELECTORS.header)) addMissing(el, CONTROL_LOOKS.header);
  if (el.matches(CONTROL_SELECTORS.divider)) addMissing(el, CONTROL_LOOKS.divider);
  if (el.matches(CONTROL_SELECTORS.switch)) {
    const input = el.querySelector(CONTROL_SELECTORS.switchInput);
    setGlow(el, 'picked', !!input?.checked);
  }
  if (el.matches(CONTROL_SELECTORS.status)) setGlow(el, 'running', RUNNING_ANIMS.includes(el.getAttribute('data-fx-anim') ?? ''));
}
function glowStates(el: CtlEl): void {
  setGlow(el, 'picked', el.matches(PICKED));
  setGlow(el, 'running', el.hasAttribute('data-axf-waiting'));
  setGlow(el, 'new', el.hasAttribute('data-axf-new'));
}

/* ================================================================== readable text on accent and status colours */

type Rgba = [number, number, number, number];
/** A computed colour: the rgb and rgba functions or the srgb color function, as the browser writes them. */
export function parseComputed(v: string | null | undefined): Rgba | null {
  const s = String(v ?? '').trim();
  let m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const n = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
    return n.length >= 3 && n.slice(0, 3).every(Number.isFinite) ? [n[0]!, n[1]!, n[2]!, Number.isFinite(n[3]) ? n[3]! : 1] : null;
  }
  m = /^color\(srgb\s+([^)]+)\)$/i.exec(s);
  if (m) {
    const n = m[1]!.split(/[\s/]+/).filter(Boolean).map(Number);
    return n.length >= 3 && n.slice(0, 3).every(Number.isFinite) ? [n[0]! * 255, n[1]! * 255, n[2]! * 255, Number.isFinite(n[3]) ? n[3]! : 1] : null;
  }
  const rgb = colorOf(s);
  return rgb ? [rgb[0], rgb[1], rgb[2], 1] : null;
}

/** The look's colours the readable text is picked from, read once per look (data-fx-skin and the side worn). */
export const INK_VARS = Object.freeze(['--fx-accent-text', '--fx-text', '--fx-bg', '--fx-surface', '--fx-surface2', '--fx-surface3', '--fx-accent', '--fx-success', '--fx-warning', '--fx-danger', '--fx-info', '--fx-opacity-tint']);

/** What a badge, a chip, a picked tab or a primary button sits on: the things whose text must read on a colour. */
export const ON_COLOR = '.fx-badge, .fx-nav__badge, .fx-toolbtn__badge, .fx-chip[data-tone], .fx-chip[data-fx-anim], .fx-chip.is-on, .fx-statusbadge, .fx-nav__item.is-active, .fx-seg__opt.is-on, .fx-btn--primary, .fx-btn--danger';

/**
 * Make the text of one element easy to read on its own colour: when its computed text reaches READABLE_MIN on its
 * background (laid over the surface where it is see-through) nothing changes; else it takes the look's colour that
 * does (a `var(--fx-…)`, so a skin change restyles it). Returns the contrast it ends with, or null when it has no
 * colour of its own.
 */
export function readableOn(el: CtlEl, vars: LookColors, computed: Computed = browserComputed): number | null {
  const cs = computed(el);
  if (!cs) return null;
  const bg = parseComputed(cs.backgroundColor ?? cs.getPropertyValue('background-color'));
  if (!bg || bg[3] < 0.05) return null;
  const surface = colorOf(vars['--fx-surface'], vars) ?? [255, 255, 255];
  const solid = bg[3] >= 1 ? ([bg[0], bg[1], bg[2]] as [number, number, number]) : over([bg[0], bg[1], bg[2]], surface, bg[3]);
  const fg = parseComputed(cs.color ?? cs.getPropertyValue('color'));
  // a colour set by this function before is a look variable: it is worked out again, so a skin change is followed
  if (fg && !el.hasAttribute('data-axf-polish-ink')) {
    const ratio = contrastRatio(fg[3] >= 1 ? [fg[0], fg[1], fg[2]] : over([fg[0], fg[1], fg[2]], solid, fg[3]), solid);
    if (ratio >= READABLE_MIN) return ratio;
  }
  const ink = readableInk(`rgb(${Math.round(solid[0])}, ${Math.round(solid[1])}, ${Math.round(solid[2])})`, vars); // theme-ok: a measured colour handed to the contrast check, never drawn
  el.style.setProperty('color', ink.css);
  el.setAttribute('data-axf-polish-ink', ink.token);
  return ink.ratio;
}

/* ================================================================== what was seen at the last draw */

interface Seen { nav: Map<string, { id: string; index: number }>; open: Map<string, boolean>; on: Map<string, boolean>; fraction: Map<string, number>; hand: Set<string>; started: Map<string, number> }
const KEEP = 4000;
const seen: Seen = { nav: new Map(), open: new Map(), on: new Map(), fraction: new Map(), hand: new Set(), started: new Map() };
function keep<V>(map: Map<string, V>, key: string, value: V): V | undefined {
  const was = map.get(key);
  map.delete(key);
  map.set(key, value);
  if (map.size > KEEP) map.delete(map.keys().next().value as string);
  return was;
}
/** Forget what every control was (a test's; a page that starts over). */
export function resetControls(): void {
  for (const m of [seen.nav, seen.open, seen.on, seen.fraction, seen.started, statusSeen]) m.clear();
  seen.hand.clear();
  pageHosts.clear();
}

/* ================================================================== switches */

/**
 * A switch was flipped: it presses in and springs back, and `signal('switch', { userCaused })` is sent, once. The tap
 * itself calls this (userCaused true); a draw that shows a switch changed by something else (a voice command from the
 * phone, another window) calls it through the sweep with what the draw knows. The same flip is never signalled twice.
 */
export function switchFlipped(sw: CtlEl, on: boolean, o: { key?: string | null; userCaused?: boolean; press?: boolean } = {}): Move | null {
  const key = o.key ?? keyOf(sw, 'switch');
  if (key) {
    const was = keep(seen.on, key, on);
    if (was === on && seen.hand.has(key)) { seen.hand.delete(key); return null; } // the tap said it already
    if (o.userCaused) seen.hand.add(key);
  }
  signal('switch', { userCaused: o.userCaused === true });
  return o.press === false ? null : press(sw);
}

/** The switch's own state as the draw shows it; the first sight and the same state again do nothing. */
function sweepSwitch(sw: CtlEl, userCaused: boolean, report: SweepReport): void {
  const input = sw.querySelector(CONTROL_SELECTORS.switchInput);
  const key = input ? keyOf(input, 'switch') : keyOf(sw, 'switch');
  if (!input || !key) return;
  const on = !!input.checked;
  if (!seen.on.has(key)) { keep(seen.on, key, on); return; }
  const was = seen.on.get(key);
  if (seen.hand.has(key)) { seen.hand.delete(key); keep(seen.on, key, on); return; } // flipped by the tap: said and pressed then
  if (was === on) return;
  keep(seen.on, key, on);
  report.switches += 1;
  switchFlipped(sw, on, { key: null, userCaused });
}

/* ================================================================== tabs and pages */

/** The way a nav's entry in force moved: forward or back along a row, down or up along a column; right to left swaps a row. */
export function slideDir(from: number, to: number, o: { vertical?: boolean; rtl?: boolean } = {}): PageDir {
  const ahead = to > from;
  if (o.vertical) return ahead ? 'down' : 'up';
  return ahead !== !!o.rtl ? 'forward' : 'back';
}

const pageHosts = new Map<string, object>();
const hostFor = (key: string): object => { let h = pageHosts.get(key); if (!h) { h = {}; pageHosts.set(key, h); } return h; };

/**
 * A tab or a page was picked: the page beside the nav slides in the way he went. `from` and `to` are the entries'
 * places along the nav. The page is usable at once while it moves; the same page drawn again does not slide.
 */
export function tabChanged(page: CtlEl, from: number, to: number, o: { key: string; page: string; vertical?: boolean; rtl?: boolean }): Move {
  return pageSlide(page, { dir: slideDir(from, to, o), key: `${o.key}|${o.page}`, host: hostFor(o.key) });
}

/** The page a nav drives: the plugin page's body, the window's screen beside its nav, or what follows the nav. */
export function pageOfNav(nav: CtlEl): CtlEl | null {
  const page = nav.closest('.fx-page');
  if (page) return page.querySelector('.fx-page__body');
  const split = nav.closest('.fx-split');
  if (split) return split.querySelector('.fx-split__cell.fx-grow');
  const next = nav.nextElementSibling as CtlEl | undefined;
  return next && typeof next.getBoundingClientRect === 'function' ? next : null;
}

function sweepNav(nav: CtlEl, computed: Computed, slid: CtlEl[], report: SweepReport): void {
  const items = all(nav.querySelectorAll(CONTROL_SELECTORS.tab)).filter((i) => !i.hasAttribute('aria-haspopup') || i.hasAttribute('aria-current'));
  if (items.length < 2) return;
  const index = items.findIndex((i) => i.matches(PICKED));
  if (index < 0) return;
  const key = keyOf(nav, 'nav');
  if (!key) return;
  const id = items[index]!.getAttribute('data-axf-target') ?? String(index);
  const was = keep(seen.nav, key, { id, index });
  if (!was || was.id === id) return;
  const page = pageOfNav(nav);
  if (!page || slid.some((s) => s.contains?.(page) || s === page)) return;
  const a = items[0]!.getBoundingClientRect();
  const b = items[1]!.getBoundingClientRect();
  const vertical = Math.abs(b.top - a.top) > Math.abs(b.left - a.left);
  const rtl = (computed(nav)?.direction ?? '') === 'rtl';
  const at = items.findIndex((i) => i.getAttribute('data-axf-target') === was.id);
  const from = at >= 0 ? at : was.index;
  tabChanged(page, from, index, { key, page: id, vertical, rtl });
  slid.push(page);
  report.pages += 1;
}

/* ================================================================== collapsible sections */

/** The section a fold button opens and closes: the card, the nav group or the section around it. */
export function sectionOf(button: CtlEl): CtlEl | null {
  return button.closest('[data-fx-section], .fx-nav__group, .fx-card, section');
}
/** What a section shows when it is open: its parts that do not hold the button. */
function contentOf(box: CtlEl, button: CtlEl): CtlEl[] {
  return all(box.children).filter((c) => c !== button && !c.contains?.(button));
}

/**
 * A section was opened (the draw shows it open now, and it was closed): it opens to its real height. Its content is
 * put away for the one measure of the closed height and shown again by `apply`, so the move is from the real closed
 * height to the real open one.
 */
export function sectionOpened(box: CtlEl, button: CtlEl): Move {
  const content = contentOf(box, button).filter((c) => !c.hidden);
  for (const c of content) c.hidden = true;
  return collapse(box, { open: true, inner: content.length === 1 ? content[0]! : null, apply: () => { for (const c of content) c.hidden = false; } });
}
/**
 * A section is being closed by a tap: it closes from the tap, while the command is on its way (nothing waits for it;
 * the draw that brings the answer replaces it, closed). `apply` puts the content away when the move is over.
 */
export function sectionClosing(box: CtlEl, button: CtlEl): Move {
  const content = contentOf(box, button).filter((c) => !c.hidden);
  const head = button.closest('.fx-card__head, .fx-nav__head, header') ?? button;
  return collapse(box, { open: false, inner: content.length === 1 ? content[0]! : null, closedHeight: head.getBoundingClientRect().height, apply: () => { for (const c of content) if (c.isConnected !== false) c.hidden = true; } });
}

function sweepFold(button: CtlEl, report: SweepReport): void {
  const key = keyOf(button, 'fold');
  if (!key) return;
  const open = button.getAttribute('aria-expanded') === 'true';
  const was = keep(seen.open, key, open);
  if (was === undefined || was === open || !open) return; // the first sight, the same again, or closed (closed from the tap)
  const box = sectionOf(button);
  if (!box) return;
  sectionOpened(box, button);
  report.sections += 1;
}

/* ================================================================== badges, status, progress */

/** A number badge's value: its number when it is one, else its words. */
const valueOf = (el: CtlEl): string | number => { const t = (el.textContent ?? '').trim(); const n = Number(t); return t !== '' && Number.isFinite(n) ? n : t; };

/** The status a chip or a badge shows: done, failed, waiting, or nothing in particular. */
export function statusOf(el: CtlEl): StatusState {
  const own = el.getAttribute('data-axf-status');
  if (own === 'done' || own === 'failed' || own === 'waiting') return own;
  const anim = el.getAttribute('data-fx-anim') ?? '';
  if (anim === 'landed') return 'done';
  if (anim === 'failed') return 'failed';
  if (anim === 'waiting') return 'waiting';
  if (anim) return null;
  const tone = el.getAttribute('data-tone') ?? '';
  return tone === 'success' ? 'done' : tone === 'danger' ? 'failed' : null;
}

/**
 * A status changed: done, failed and waiting each have their own move; a change of anything else it says (its words)
 * pulses once. Done and failed send their signal (the sound), with whether he caused it, also with motion off. The
 * first sight and the same status again do nothing. Returns the move, and whether its state changed.
 */
export function statusChanged(el: CtlEl, o: { key: string; userCaused?: boolean }): { move: Move; changed: boolean } {
  const state = statusOf(el);
  // the pulse first: a change of state that follows cuts it short with its own move
  const p = pulse(el, `${state ?? ''}:${(el.textContent ?? '').trim()}`, { key: `${o.key}|label` });
  const m = moveStatus(el, state, { key: `${o.key}|state` });
  const had = statusSeen.has(o.key);
  const was = keep(statusSeen, o.key, state);
  const changed = had && was !== state;
  if (changed && state === 'done') signal('done', { userCaused: o.userCaused === true });
  if (changed && state === 'failed') signal('failed', { userCaused: o.userCaused === true });
  return { move: m.running || !p.running ? m : p, changed };
}
const statusSeen = new Map<string, StatusState>();

function sweepStatus(el: CtlEl, userCaused: boolean, report: SweepReport): void {
  const key = keyOf(el, `status:${indexIn(el, CONTROL_SELECTORS.status)}`);
  if (!key) return;
  const r = statusChanged(el, { key, userCaused });
  if (r.changed) report.statuses += 1;
  if (r.changed && (statusOf(el) === 'done' || statusOf(el) === 'failed')) report.signals += 1;
}

/** A badge's place among the badges of its address: two badges under one address are two things. */
function indexIn(el: CtlEl, selector: string): number {
  const around = el.closest(TARGET);
  if (!around) return 0;
  // asked once per address and kind in a sweep (a page of many badges under one address stays one query each)
  let byKind = indexCache.get(around);
  if (!byKind) { byKind = new Map(); indexCache.set(around, byKind); }
  let list = byKind.get(selector);
  if (!list) { list = all(around.querySelectorAll(selector)); byKind.set(selector, list); }
  return Math.max(0, list.indexOf(el));
}
let indexCache = new Map<CtlEl, Map<string, CtlEl[]>>();
let inkCache: { look: string; by: Map<string, { css: string; token: string | null } | null> } = { look: '', by: new Map() };

/** A number badge that changed ticks; the same number does nothing. */
export function badgeChanged(el: CtlEl, o: { key: string }): Move {
  return tick(el, valueOf(el), { key: `${o.key}|n` });
}

/**
 * Progress moves smoothly from the last value, even when the draw made the fill again: the new fill is put at the
 * last value first, then slid to the new one (the library's transition on transform).
 */
export function progressTo(fill: CtlEl, fraction: number, o: { key?: string | null } = {}): number {
  const key = o.key ?? keyOf(fill, 'progress');
  const was = key ? seen.fraction.get(key) : undefined;
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  if (key) keep(seen.fraction, key, f);
  if (was !== undefined && was !== f) {
    moveProgress(fill, was);
    fill.style.setProperty('transition', 'none');
    fill.getBoundingClientRect(); // the old value is laid out before the new one, so the change slides
    fill.style.removeProperty('transition');
  }
  return moveProgress(fill, f);
}

/** The fraction a progress fill shows: its bar's aria-valuenow over its range, else its data-value (0 … 1). */
export function fractionOf(fill: CtlEl): number | null {
  const bar = fill.closest('[role="progressbar"]') ?? (fill.matches('[role="progressbar"]') ? fill : null);
  const now = Number(bar?.getAttribute('aria-valuenow'));
  if (bar && Number.isFinite(now)) {
    const min = Number(bar.getAttribute('aria-valuemin') ?? 0);
    const max = Number(bar.getAttribute('aria-valuemax') ?? 100);
    return max > min ? (now - min) / (max - min) : null;
  }
  const v = Number(fill.getAttribute('data-value'));
  return Number.isFinite(v) ? v : null;
}

/* ================================================================== a page that loads */

/**
 * A page that is loading: the page shimmer in the real page's shape, shown only when loading takes longer than a
 * blink (the skin's delay), and past a longer wait a line saying what it is doing. A page drawn again while it loads
 * (a live update) keeps the time it started, so it never goes back to waiting and never flashes.
 */
export function pageLoading(doc: LoadingDoc, o: { key: string; doing?: string; label?: string; host?: LoadingNode; timers?: Parameters<typeof loadingSlot>[1]['timers']; now?: () => number }): { node: LoadingNode; slot: LoadingSlot } {
  const now = o.now ?? (() => Date.now());
  const started = seen.started.get(o.key) ?? now();
  keep(seen.started, o.key, started);
  const gone = Math.max(0, now() - started);
  const node = o.host ?? doc.createElement('div');
  if (!o.host) node.className = 'axf-polish-page-loading';
  const slot = loadingSlot(node, { shape: 'page', doc, doing: o.doing, label: o.label, delayMs: Math.max(0, LOADING_DELAY_MS - gone), longMs: Math.max(0, LOADING_LONG_MS - gone), timers: o.timers });
  slot.start();
  return { node, slot };
}
/** The page has loaded (or failed): its next load starts its own time again. */
export function pageLoaded(key: string): void { seen.started.delete(key); }

/* ================================================================== the sweep, after every draw */

export interface SweepO {
  /** the draw answers something he did himself (a tap, a key): the sounds of what changed play */
  userCaused?: boolean;
  /** the computed style (the browser's unless given) */
  computed?: Computed;
  /** the look's colours for readable text; read from the root once per look unless given */
  vars?: LookColors | null;
}
export interface SweepReport { decorated: number; switches: number; pages: number; sections: number; ticks: number; statuses: number; signals: number; progress: number; inked: number }

const SWEEP = [
  CONTROL_SELECTORS.button, CONTROL_SELECTORS.iconArt, CONTROL_SELECTORS.switch, CONTROL_SELECTORS.tab, CONTROL_SELECTORS.nav,
  CONTROL_SELECTORS.fold, CONTROL_SELECTORS.numberBadge, CONTROL_SELECTORS.status, CONTROL_SELECTORS.progress,
  CONTROL_SELECTORS.toolbar, CONTROL_SELECTORS.header, CONTROL_SELECTORS.divider,
].join(', ');

let lookVars: { key: string; vars: LookColors } | null = null;
function rootVars(computed: Computed): LookColors | null {
  const root = G.document?.documentElement as CtlEl | undefined;
  if (!root) return null;
  const key = `${root.getAttribute('data-fx-skin') ?? ''}|${root.getAttribute('data-fx-scheme') ?? ''}`;
  if (lookVars?.key === key) return lookVars.vars;
  const cs = computed(root);
  if (!cs) return null;
  const vars: LookColors = {};
  for (const v of INK_VARS) vars[v] = cs.getPropertyValue(v).trim();
  lookVars = { key, vars };
  return vars;
}

/**
 * After a draw: put the looks on what it drew, and move what changed since the last draw (and only that). One query
 * for the whole page; the rest is the few things that changed. Returns what it did.
 */
export function sweepControls(root: CtlRoot, o: SweepO = {}): SweepReport {
  const computed = o.computed ?? browserComputed;
  const userCaused = o.userCaused === true;
  const report: SweepReport = { decorated: 0, switches: 0, pages: 0, sections: 0, ticks: 0, statuses: 0, signals: 0, progress: 0, inked: 0 };
  const slid: CtlEl[] = [];
  indexCache = new Map();
  const found = all(root.querySelectorAll(SWEEP));
  for (const el of found) {
    decorate(el);
    report.decorated += 1;
    if (el.matches(CONTROL_SELECTORS.switch)) sweepSwitch(el, userCaused, report);
    if (el.matches(CONTROL_SELECTORS.nav)) sweepNav(el, computed, slid, report);
    if (el.matches(CONTROL_SELECTORS.fold)) sweepFold(el, report);
    if (el.matches(CONTROL_SELECTORS.numberBadge)) {
      const key = keyOf(el, `badge:${indexIn(el, CONTROL_SELECTORS.numberBadge)}`);
      if (key && badgeChanged(el, { key }).running) report.ticks += 1;
    }
    if (el.matches(CONTROL_SELECTORS.status)) sweepStatus(el, userCaused, report);
    if (el.matches(CONTROL_SELECTORS.progress)) {
      const f = fractionOf(el);
      if (f !== null) { progressTo(el, f); report.progress += 1; }
    }
  }
  const vars = o.vars === undefined ? rootVars(computed) : o.vars;
  if (vars) {
    // one look per kind of thing (its classes, tone and status): worked out once per look, then put on every one like it
    const look = lookVars?.key ?? '';
    if (inkCache.look !== look || o.vars !== undefined) inkCache = { look, by: new Map() };
    for (const el of all(root.querySelectorAll(ON_COLOR))) {
      const kind = `${el.getAttribute('class') ?? ''}|${el.getAttribute('data-tone') ?? ''}|${el.getAttribute('data-fx-anim') ?? ''}`;
      let ink = inkCache.by.get(kind);
      if (ink === undefined) {
        const r = readableOn(el, vars, computed);
        ink = r === null ? null : { css: el.style.getPropertyValue('color'), token: el.getAttribute('data-axf-polish-ink') };
        inkCache.by.set(kind, ink);
      } else if (ink?.token) { el.style.setProperty('color', ink.css); el.setAttribute('data-axf-polish-ink', ink.token); }
      if (ink) report.inked += 1;
    }
  }
  indexCache = new Map();
  return report;
}

/* ================================================================== once per page */

export interface ControlsRoot {
  addEventListener(type: string, fn: (e: unknown) => void, o?: { capture?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, fn: (e: unknown) => void, o?: { capture?: boolean }): void;
}

/**
 * Once per page: buttons, icons, switches and tabs press in under the finger and spring back (the listeners only
 * watch: the tap goes on to the control at once); a switch's own tap sends its signal; a switch's focus glows on the
 * switch (its input is out of sight); a section's fold button closing it closes it from the tap. Returns what takes
 * every listener off again.
 */
export function installControls(root: ControlsRoot | null = G.document ?? null, o: { pressSelector?: string } = {}): () => void {
  if (!root) return () => { /* no page */ };
  const offPress = installPress(root, { selector: o.pressSelector ?? PRESS_CONTROLS });
  const target = (e: unknown) => (e as { target?: CtlEl })?.target ?? null;
  const onChange = (e: unknown) => {
    const t = target(e);
    if (!t?.matches?.(CONTROL_SELECTORS.switchInput)) return;
    const sw = t.closest(CONTROL_SELECTORS.switch) ?? t;
    switchFlipped(sw, !!t.checked, { key: keyOf(t, 'switch'), userCaused: (e as { isTrusted?: boolean }).isTrusted !== false, press: false });
    setGlow(sw, 'picked', !!t.checked);
  };
  const onFocus = (on: boolean) => (e: unknown) => {
    const t = target(e);
    if (!t?.matches?.(CONTROL_SELECTORS.switchInput)) return;
    const sw = t.closest(CONTROL_SELECTORS.switch);
    if (sw) setGlow(sw, 'focus', on && (t.matches(':focus-visible') !== false));
  };
  const onClick = (e: unknown) => {
    const b = target(e)?.closest?.(CONTROL_SELECTORS.fold);
    if (!b || b.getAttribute('aria-expanded') !== 'true') return;
    const box = sectionOf(b);
    const key = keyOf(b, 'fold');
    if (key) keep(seen.open, key, false);
    if (box) sectionClosing(box, b);
  };
  const focusIn = onFocus(true);
  const focusOut = onFocus(false);
  const on: Array<[string, (e: unknown) => void]> = [['change', onChange], ['focusin', focusIn], ['focusout', focusOut], ['click', onClick]];
  const opts = { capture: true, passive: true };
  for (const [type, fn] of on) root.addEventListener(type, fn, opts);
  return () => { offPress(); for (const [type, fn] of on) root.removeEventListener(type, fn, opts); };
}

/** What this file puts on the controls, for a report. */
export const CONTROL_PIECES = Object.freeze([
  'motion.press', 'motion.page-slide', 'motion.collapse', 'motion.tick', 'motion.pulse', 'motion.progress', 'motion.done', 'motion.failed', 'motion.waiting',
  'depth.lift', 'depth.raised', 'depth.header', 'depth.divider', 'depth.readable', 'glow.focus', 'glow.picked', 'glow.running', 'glow.new',
  'loading.page', 'loading.long-wait',
]);
