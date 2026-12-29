/**
 * The UI driver, DOM half (ui-driver@1; spec/CONSOLE-CONTROL.md → The UI driver; build whole-console-drivable-by-voice).
 *
 * The pure engine (core/engines/ui-driver.ts) matches and plans; this module is what touches the page:
 *
 *   collectUiElements()  → the ui-elements@1 snapshot: every rendered, visible, interactive element wherever it is drawn
 *                           (the page, banners, toolbars, nav, dialogs, menus, popovers, toasts, drawers, any portal), with
 *                           its role, names, address, scope, layer, state, menus and guards; refs stay valid until the next one
 *   runUiDriver(rt, cmd) → collect, plan, carry the plan out: click, type into a field by its label, flip a switch, pick a
 *                           select / dropdown / tab / radio / menu item, scroll a container or to an element, open an element's
 *                           popup or context menu; answers the plan plus `done` and what changed
 *   walkUiMenu(rt, …)    → open a menu and walk its submenus by name ("File › Export › PNG")
 *   installUiDriver(rt)  → the `ui-driver:<json>` action on console.actions (what REST, MCP, CLI and voice send); AxfProvider calls it
 *
 * An element with a registered console-control address is pressed through its target (same gates as console-control); the
 * rest is driven as a person would: real DOM events, React-safe value setters. Approve / deny and owner-only controls are
 * marked `guard` here and refused by the engine as well.
 */
import type { AxfRuntime } from '../core';
import {
  planUiDrive, UI_DRIVER_FRAME, UI_ELEMENTS_FRAME, UI_DRIVER_PICK_ROLES,
  type UiDriverResult, type UiDriverPlan, type UiElement, type UiElementSnapshot, type UiOption, type UiDriverMenu, type UiAction,
} from '../core/engines/ui-driver';
import { CONSOLE_CONTROL_WIRE, type ScrollState } from '../core/engines/console-control';
import { composeAddress, controlRegistry, CONTROL_SCOPE_ATTR, CONTROL_TARGET_ATTR } from './controlTargets';
import { runScroll, scrollContainerOf } from './scrollControl';
import { confirmedPress } from './tapConfirm';

export const UI_DRIVER_ACTION = 'ui-driver';
/** Marks on any ancestor: `data-axf-guard="person|owner"` (never drivable), `data-axf-destructive` (needs confirm). */
export const UI_GUARD_ATTR = 'data-axf-guard';
export const UI_DESTRUCTIVE_ATTR = 'data-axf-destructive';
export const UI_TEXT_MAX = 200;

/* ================================================================== what counts */

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'checkbox', 'switch', 'radio',
  'textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'row', 'treeitem', 'gridcell',
  'listbox', 'radiogroup', 'tablist', 'menu',
]);
const CANDIDATES = [
  'a[href]', 'button', 'input:not([type="hidden"])', 'select', 'textarea', 'summary', '[role]', '[tabindex]:not([tabindex="-1"])',
  '[contenteditable=""]', '[contenteditable="true"]', `[${CONTROL_TARGET_ATTR}]`,
].join(',');

/** Surfaces, nearest first wins: [selector, scope, portal?]. A portal surface takes its own layer. */
const SURFACES: [string, string, boolean][] = [
  ['[role="menu"], [role="menubar"].fx-ctx, .fx-ctx', 'menu', true],
  ['[role="dialog"], [role="alertdialog"], dialog[open], .fx-dialog', 'dialog', true],
  ['.fx-drawer, [data-fx-drawer]', 'drawer', true],
  ['.fx-popover, [data-fx-overlay], [popover]', 'popover', true],
  ['.fx-toast, .fx-toasts', 'toast', true],
  ['[data-fx-ctx-target="banner"], [data-fx-ctx-target="axf-banner"], [role="banner"], .fx-banner', 'banner', false],
  ['[role="toolbar"]', 'toolbar', false],
  ['nav, [role="navigation"], [role="menubar"]', 'nav', false],
];
const SURFACE_SELECTOR = SURFACES.map(([s]) => s).join(',');

/* ================================================================== small DOM readers */

const collapse = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s: string) => (s.length > UI_TEXT_MAX ? `${s.slice(0, UI_TEXT_MAX - 1)}…` : s);
const textOf = (el: Element | null | undefined) => clip(collapse(el?.textContent));
const attr = (el: Element, a: string) => { const v = el.getAttribute(a); return v === null ? undefined : collapse(v) || undefined; };

function byIds(ids: string | null, doc: Document): string | undefined {
  if (!ids) return undefined;
  const t = ids.split(/\s+/).map((id) => textOf(doc.getElementById(id))).filter(Boolean).join(' ');
  return t || undefined;
}

/** The ARIA role: explicit, else the tag's implied one, else `button` for something addressed or focusable. */
export function domRole(el: Element): string | null {
  const explicit = el.getAttribute('role')?.split(/\s+/)[0];
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === 'a') return el.hasAttribute('href') ? 'link' : null;
  if (tag === 'button' || tag === 'summary') return 'button';
  if (tag === 'select') return (el as HTMLSelectElement).multiple || (el as HTMLSelectElement).size > 1 ? 'listbox' : 'combobox';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'input') {
    const t = ((el as HTMLInputElement).type || 'text').toLowerCase();
    if (t === 'checkbox') return 'checkbox';
    if (t === 'radio') return 'radio';
    if (t === 'range') return 'slider';
    if (t === 'number') return 'spinbutton';
    if (t === 'search') return 'searchbox';
    if (t === 'button' || t === 'submit' || t === 'reset' || t === 'image') return 'button';
    if (t === 'file' || t === 'color' || t === 'date' || t === 'time' || t === 'datetime-local' || t === 'month' || t === 'week') return 'button';
    return (el as HTMLInputElement).list ? 'combobox' : 'textbox';
  }
  if (el.getAttribute('contenteditable') === '' || el.getAttribute('contenteditable') === 'true') return 'textbox';
  const target = el.getAttribute(CONTROL_TARGET_ATTR);
  if (target) { const kind = target.split('/').pop()!.split(':')[0]; return kind === 'tab' ? 'tab' : kind === 'row' ? 'row' : 'button'; }
  if (el.hasAttribute('tabindex')) return 'button';
  return null;
}

/** Is there a layout engine (a real browser)? jsdom draws nothing, so box and viewport checks are skipped there. */
const hasLayout = (doc: Document) => { const r = doc.documentElement.getBoundingClientRect(); return r.width > 0 || r.height > 0; };

function hiddenByTree(el: Element): boolean {
  if (el.closest('[hidden], [aria-hidden="true"], [inert], template')) return true;
  const ck = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
  if (typeof ck === 'function') { try { return !ck.call(el, { visibilityProperty: true }); } catch { /* fall through */ } }
  const view = el.ownerDocument.defaultView;
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const cs = view?.getComputedStyle(cur);
    if (cs && (cs.display === 'none' || (cur === el && cs.visibility === 'hidden'))) return true;
  }
  return false;
}

function isDisabled(el: Element): boolean {
  if ((el as HTMLButtonElement).disabled === true) return true;
  if (el.closest('[aria-disabled="true"], fieldset[disabled]')) return true;
  return false;
}

/** The label tied to a field: `<label for>` / a wrapping label (minus the field's own text), the settings row's label, a fieldset legend. */
function labelOf(el: Element, doc: Document): string | undefined {
  const labels = (el as HTMLInputElement).labels;
  if (labels && labels.length) {
    const lab = labels[0]!;
    const named = lab.querySelector('.fx-switchrow__label, .fx-checkrow__label, .fx-field__label');
    const t = named ? textOf(named) : collapse(lab.textContent?.replace(el.textContent ?? '', ''));
    if (t) return clip(t.replace(/\s*\*$/, ''));
  }
  const field = el.closest('.fx-field, [data-axf-setting-row], .fx-switchrow, .fx-checkrow');
  const own = field?.querySelector('.fx-field__label, .fx-switchrow__label, .fx-checkrow__label, [data-axf-label]');
  if (own && !own.contains(el)) return textOf(own).replace(/\s*\*$/, '') || undefined;
  const legend = el.closest('fieldset')?.querySelector('legend');
  if (legend && (el.matches('input, select, textarea') || domRole(el) === 'radiogroup')) return textOf(legend) || undefined;
  void doc;
  return undefined;
}

function surfaceLabel(s: Element, doc: Document): string | undefined {
  return attr(s, 'aria-label') ?? byIds(s.getAttribute('aria-labelledby'), doc)
    ?? (s.matches('[role="dialog"], [role="alertdialog"], dialog, .fx-dialog') ? textOf(s.querySelector('h1, h2, h3, .fx-dialog__title, header')) || undefined : undefined)
    ?? attr(s, 'data-axf-banner') ?? attr(s, 'data-axf-toolbar') ?? attr(s, 'data-axf-nav') ?? attr(s, 'data-fx-ctx-target');
}

const scopeOfSurface = (s: Element) => SURFACES.find(([sel]) => s.matches(sel))!;

/** The options a picker offers, and the element each one is pressed through (native select options are set, not pressed). */
function optionsOf(el: Element, role: string, doc: Document): { options: UiOption[]; els: Map<string, Element>; value?: string } {
  const els = new Map<string, Element>();
  if (el instanceof (doc.defaultView?.HTMLSelectElement ?? HTMLSelectElement)) {
    const sel = el as HTMLSelectElement;
    const options = Array.from(sel.options).map((o) => ({ value: o.value, label: collapse(o.label || o.text) || o.value, ...(o.disabled ? { disabled: true } : {}), ...(o.hasAttribute(UI_DESTRUCTIVE_ATTR) ? { destructive: true } : {}) }));
    return { options, els, value: sel.value };
  }
  const itemRole: Record<string, string> = { listbox: 'option', combobox: 'option', radiogroup: 'radio', tablist: 'tab', menu: 'menuitem' };
  const want = itemRole[role];
  if (!want) return { options: [], els };
  let host: Element | null = el;
  if (role === 'combobox') host = byIdEl(el.getAttribute('aria-controls') ?? el.getAttribute('aria-owns'), doc);
  if (!host) return { options: [], els };
  const options: UiOption[] = [];
  let value: string | undefined;
  for (const o of host.querySelectorAll(want === 'menuitem' ? '[role^="menuitem"]' : `[role="${want}"]`)) {
    if (hiddenByTree(o)) continue;
    if (want === 'menuitem' && o.closest('[role="menu"]') !== host) continue; // a submenu's items belong to the submenu
    const label = textOf(o) || attr(o, 'aria-label') || '';
    const v = attr(o, 'data-value') ?? attr(o, 'value') ?? (o.id && o.getAttribute(CONTROL_TARGET_ATTR) ? o.getAttribute(CONTROL_TARGET_ATTR)!.split(':').pop() : undefined) ?? label;
    if (!v) continue;
    const opt: UiOption = { value: v, label: label || v };
    if (isDisabled(o)) opt.disabled = true;
    if (o.closest(`[${UI_DESTRUCTIVE_ATTR}]`)) opt.destructive = true;
    options.push(opt);
    els.set(v, o);
    if (o.getAttribute('aria-selected') === 'true' || o.getAttribute('aria-checked') === 'true') value = v;
  }
  return { options, els, value };
}
const byIdEl = (ids: string | null, doc: Document) => (ids ? doc.getElementById(ids.split(/\s+/)[0]!) : null);

/* ================================================================== the snapshot */

export interface UiCollected { snapshot: UiElementSnapshot; refs: Map<string, Element>; optionEls: Map<string, Map<string, Element>> }
export interface UiCollectOptions { root?: ParentNode; app?: string; view?: string }

/** Collect the ui-elements@1 snapshot of what is on screen now. `rt` adds registered addresses and the current view. */
export function collectUiElements(rt: AxfRuntime | null, opts: UiCollectOptions = {}): UiCollected {
  const doc: Document = (opts.root as Node | undefined)?.ownerDocument ?? document;
  const root = opts.root ?? doc;
  const layout = hasLayout(doc);
  const view = doc.defaultView;
  const vw = view?.innerWidth ?? 0, vh = view?.innerHeight ?? 0;
  const targets = rt ? controlRegistry(rt).elementTargets() : new Map<Element, string>();

  // every portal surface on screen gets a layer: by z-index, then by document order (later = opened later = on top)
  const portals = Array.from(root.querySelectorAll(SURFACE_SELECTOR)).filter((s) => scopeOfSurface(s)[2] && !hiddenByTree(s));
  const z = (s: Element) => { const v = parseInt(view?.getComputedStyle(s).zIndex ?? '', 10); return Number.isFinite(v) ? v : 0; };
  const order = portals.map((s, i) => ({ s, i, z: z(s) })).sort((a, b) => a.z - b.z || a.i - b.i);
  const layerOf = new Map<Element, number>(order.map((o, n) => [o.s, n + 1]));
  let modalLayer: number | undefined, modalLabel: string | undefined;
  for (const [s, n] of layerOf) {
    const modal = s.getAttribute('aria-modal') === 'true' || (() => { try { return s.matches(':modal'); } catch { return false; } })();
    if (modal && (modalLayer === undefined || n > modalLayer)) { modalLayer = n; modalLabel = surfaceLabel(s, doc); }
  }

  const refs = new Map<string, Element>();
  const optionEls = new Map<string, Map<string, Element>>();
  const elements: UiElement[] = [];
  const seen = new Set<Element>();
  const all = new Set<Element>([...root.querySelectorAll(CANDIDATES), ...targets.keys()]);
  for (const el of all) {
    if (seen.has(el) || !el.isConnected) continue;
    seen.add(el);
    const role = domRole(el);
    if (!role || !INTERACTIVE_ROLES.has(role)) continue;
    if (role === 'menu' && !el.querySelector('[role^="menuitem"]')) continue;
    if (hiddenByTree(el)) continue;
    const rect = el.getBoundingClientRect();
    if (layout && rect.width === 0 && rect.height === 0 && el.getClientRects().length === 0) continue;

    const ref = `e${elements.length + 1}`;
    const out: UiElement = { ref, role };
    const isField = el.matches('input, select, textarea');
    const text = isField ? '' : textOf(el);
    if (text) out.text = text;
    const label = labelOf(el, doc);
    if (label && label !== text) out.label = label;
    const aria = attr(el, 'aria-label') ?? byIds(el.getAttribute('aria-labelledby'), doc);
    if (aria) out.ariaLabel = clip(aria);
    const title = attr(el, 'title');
    if (title) out.title = clip(title);
    const ph = attr(el, 'placeholder') ?? attr(el, 'aria-placeholder');
    if (ph) out.placeholder = clip(ph);

    const rel = el.getAttribute(CONTROL_TARGET_ATTR);
    const target = targets.get(el) ?? (rel ? composeAddress(el.closest(`[${CONTROL_SCOPE_ATTR}]`)?.getAttribute(CONTROL_SCOPE_ATTR) ?? null, rel) : undefined);
    if (target) out.target = target;

    const surface = el.closest(SURFACE_SELECTOR);
    const portal = el.parentElement?.closest(SURFACES.filter(([, , p]) => p).map(([s]) => s).join(',')) ?? (layerOf.has(el) ? el : null);
    if (surface) { out.scope = scopeOfSurface(surface)[1]; const sl = surfaceLabel(surface, doc); if (sl) out.scopeLabel = sl; }
    else out.scope = 'page';
    // a field inside a menu's own toolbar (the context bar) is still the menu's layer
    const layer = portal ? layerOf.get(portal) ?? 0 : 0;
    if (layer) out.layer = layer;
    if (portal && surface && surface !== portal && out.scope !== 'menu' && !out.scopeLabel) { const pl = surfaceLabel(portal, doc); if (pl) out.scopeLabel = pl; }

    // state
    const input = el as HTMLInputElement;
    const secret = el.matches('input[type="password"], [autocomplete="current-password"], [autocomplete="new-password"], [data-axf-secret]');
    if (role === 'checkbox' || role === 'switch' || role === 'radio' || role === 'menuitemcheckbox' || role === 'menuitemradio') {
      const ac = el.getAttribute('aria-checked');
      out.checked = el.matches('input') ? !!input.checked : ac === 'true';
    } else if (el.matches('input, textarea') && !secret) out.value = input.value;
    else if (el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') out.value = textOf(el);
    const pressed = el.getAttribute('aria-pressed');
    if (pressed === 'true' || pressed === 'false') out.pressed = pressed === 'true';
    const expanded = el.getAttribute('aria-expanded');
    if (expanded === 'true' || expanded === 'false') out.expanded = expanded === 'true';
    if (UI_DRIVER_PICK_ROLES.includes(role) || el.matches('select')) {
      const o = optionsOf(el, role, doc);
      if (o.options.length) { out.options = o.options; optionEls.set(ref, o.els); }
      if (o.value !== undefined) out.value = o.value;
    }

    // menus: its own popup (aria-haspopup), and the context menu every element of the shell answers (not fields, not menus)
    const menus: UiDriverMenu[] = [];
    const pop = el.getAttribute('aria-haspopup');
    if (pop && pop !== 'false') menus.push('popup');
    const inShell = !!el.closest('.fx-shell, [data-fx-ctx-target="banner"], [data-fx-ctx-target="axf-banner"]');
    if (inShell && !el.closest('input, textarea, .fx-ctx, [data-fx-ctx-ignore]')) menus.push('context');
    if (menus.length) out.menus = menus;

    if (isDisabled(el)) out.disabled = true;
    if (layout && (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw || outsideScroller(el, rect))) out.offscreen = true;
    if (el.closest(`[${UI_DESTRUCTIVE_ATTR}]`) || el.matches('.is-danger, .fx-btn--danger, [data-variant="danger"]')) out.destructive = true;
    const g = el.closest(`[${UI_GUARD_ATTR}]`)?.getAttribute(UI_GUARD_ATTR);
    if (g === 'person' || g === 'owner') out.guard = g;
    else if (el.closest('[data-axf-approval], [data-axf-owner-only="person"]')) out.guard = 'person';
    else if (secret || el.closest('[data-axf-owner-only]')) out.guard = 'owner';

    refs.set(ref, el);
    elements.push(out);
  }

  const snapshot: UiElementSnapshot = { $axf: UI_ELEMENTS_FRAME, at: new Date().toISOString(), elements };
  const app = opts.app ?? (rt as unknown as { appId?: string } | null)?.appId;
  if (app) snapshot.app = app;
  const v = opts.view ?? (rt ? String(rt.getState().view ?? '') : '');
  if (v) snapshot.view = v;
  if (modalLayer !== undefined) { snapshot.modalLayer = modalLayer; if (modalLabel) snapshot.modalLabel = modalLabel; }
  return { snapshot, refs, optionEls };
}

function outsideScroller(el: Element, rect: DOMRect): boolean {
  const c = scrollContainerOf(el.parentElement);
  if (!c || c === el.ownerDocument.scrollingElement) return false;
  const cr = c.getBoundingClientRect();
  return rect.bottom < cr.top || rect.top > cr.bottom || rect.right < cr.left || rect.left > cr.right;
}

/* ================================================================== carrying a plan out */

export type UiDriveOutcome = (UiDriverPlan & { done?: true; state?: Record<string, unknown>; scrollState?: ScrollState; menu?: { scopeLabel?: string; items: string[] }; changes?: UiDriveChanges; awaiting?: 'confirm-dialog'; via?: string }) | Exclude<UiDriverResult, UiDriverPlan>;

const frame = () => new Promise<void>((r) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 16)));
const settle = async () => { await frame(); await new Promise((r) => setTimeout(r, 0)); };
const fail = (code: string, message: string, extra: Record<string, unknown> = {}) => ({ $axf: UI_DRIVER_FRAME, ok: false as const, code, message, ...extra }) as Exclude<UiDriverResult, UiDriverPlan>;

function bringIntoView(el: Element) {
  const r = el.getBoundingClientRect();
  const vh = el.ownerDocument.defaultView?.innerHeight ?? 0;
  if (hasLayout(el.ownerDocument) && (r.bottom < 0 || r.top > vh || outsideScroller(el, r))) (el as HTMLElement).scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

function center(el: Element) { const r = el.getBoundingClientRect(); return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }; }

/**
 * A press as a mouse makes it, in the order a browser fires them: pointerover / enter, mouseover, pointerdown, mousedown,
 * focus, pointerup, mouseup, click (React, Radix-style menus that open on pointerdown, and the tap-confirm host all see a
 * mouse). The click is a confirmed press (tapConfirm.confirmedPress): the command that asked for it is the second tap.
 * A `pointerdown` or `mousedown` a handler cancels stops focus, as in a browser.
 */
export function pressElement(el: Element): void {
  const view = el.ownerDocument.defaultView!;
  const at = center(el);
  const PE = (view as unknown as { PointerEvent?: typeof PointerEvent }).PointerEvent ?? view.MouseEvent;
  const ptr = (type: string, extra: Record<string, unknown> = {}) => new PE(type, { bubbles: !/enter/.test(type), cancelable: !/enter/.test(type), composed: true, button: 0, ...at, ...(PE !== view.MouseEvent ? { pointerType: 'mouse', pointerId: 1, isPrimary: true } : {}), ...extra } as PointerEventInit);
  const mouse = (type: string, extra: Record<string, unknown> = {}) => new view.MouseEvent(type, { bubbles: !/enter/.test(type), cancelable: !/enter/.test(type), composed: true, button: 0, ...at, ...extra });
  el.dispatchEvent(ptr('pointerover'));
  el.dispatchEvent(ptr('pointerenter'));
  el.dispatchEvent(mouse('mouseover'));
  el.dispatchEvent(mouse('mouseenter'));
  const downOk = el.dispatchEvent(ptr('pointerdown', { buttons: 1 }));
  const mouseOk = el.dispatchEvent(mouse('mousedown', { buttons: 1, detail: 1 }));
  if (downOk && mouseOk) (el as HTMLElement).focus?.({ preventScroll: true });
  el.dispatchEvent(ptr('pointerup'));
  el.dispatchEvent(mouse('mouseup', { detail: 1 }));
  // click() keeps the browser's activation (checkbox flips, link follows, summary toggles)
  confirmedPress(() => (el as HTMLElement).click());
}

/** A key as a keyboard makes it: keydown, (keypress for a printable key), keyup. Answers whether keydown went through. */
export function pressKey(el: Element, key: string, opts: { code?: string; keyCode?: number } = {}): boolean {
  const view = el.ownerDocument.defaultView!;
  const printable = key.length === 1;
  const keyCode = opts.keyCode ?? (key === 'Enter' ? 13 : key === 'Escape' ? 27 : key === ' ' ? 32 : printable ? key.toUpperCase().charCodeAt(0) : 0);
  const init = { key, code: opts.code ?? (key === ' ' ? 'Space' : printable ? `Key${key.toUpperCase()}` : key), keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true } as KeyboardEventInit;
  const go = el.dispatchEvent(new view.KeyboardEvent('keydown', init));
  if (go && (printable || key === 'Enter')) el.dispatchEvent(new view.KeyboardEvent('keypress', { ...init, charCode: printable ? key.charCodeAt(0) : 13 } as KeyboardEventInit));
  el.dispatchEvent(new view.KeyboardEvent('keyup', init));
  return go;
}

const nativeSetter = (el: Element, prop: 'value' | 'checked') => {
  const view = el.ownerDocument.defaultView!;
  const proto = el instanceof view.HTMLTextAreaElement ? view.HTMLTextAreaElement.prototype : el instanceof view.HTMLSelectElement ? view.HTMLSelectElement.prototype : view.HTMLInputElement.prototype;
  return Object.getOwnPropertyDescriptor(proto, prop)?.set;
};

/**
 * Set a field's value so a React-controlled input sees it: the prototype's native setter (React's own value tracker on the
 * instance would otherwise swallow the change), then beforeinput, input and change. Contenteditable takes text + input.
 */
export function setFieldValue(el: Element, value: string): void {
  const view = el.ownerDocument.defaultView!;
  const IE = view.InputEvent ?? view.Event;
  if (el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') {
    el.dispatchEvent(new IE('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertReplacementText', data: value } as InputEventInit));
    el.textContent = value;
    el.dispatchEvent(new IE('input', { bubbles: true, inputType: 'insertReplacementText', data: value } as InputEventInit));
    return;
  }
  if (!el.matches('select')) el.dispatchEvent(new IE('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertReplacementText', data: value } as InputEventInit));
  const setter = nativeSetter(el, 'value');
  if (setter) setter.call(el, value); else (el as HTMLInputElement).value = value;
  el.dispatchEvent(el.matches('select') ? new view.Event('input', { bubbles: true }) : new IE('input', { bubbles: true, inputType: 'insertReplacementText', data: value } as InputEventInit));
  el.dispatchEvent(new view.Event('change', { bubbles: true }));
}

/**
 * Type as a person does: focus, then a keydown / keyup around the value change (the last key of the text stands for the
 * typing; a keydown a handler cancels leaves the field as it was, as a browser would), the value set through the native setter.
 */
export function typeInto(el: Element, value: string): boolean {
  (el as HTMLElement).focus?.({ preventScroll: true });
  const view = el.ownerDocument.defaultView!;
  const key = value.slice(-1) || 'Backspace';
  const init = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, composed: true } as KeyboardEventInit;
  const go = el.dispatchEvent(new view.KeyboardEvent('keydown', init));
  if (go) setFieldValue(el, value);
  el.dispatchEvent(new view.KeyboardEvent('keyup', init));
  return go;
}

function pressEnter(el: Element) {
  const go = pressKey(el, 'Enter');
  const form = (el as HTMLInputElement).form;
  if (go && form && el.matches('input')) (form.requestSubmit ?? form.submit).call(form);
}

/** Open an element's context menu as a right-click would (the framework's host listens for `contextmenu`). */
export function openContextOn(el: Element): void {
  const view = el.ownerDocument.defaultView!;
  el.dispatchEvent(new view.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, ...center(el) }));
}

function stateAfter(el: Element): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const role = domRole(el);
  if (el.matches('input[type="checkbox"], input[type="radio"]')) out.checked = (el as HTMLInputElement).checked;
  else if (el.getAttribute('aria-checked') !== null) out.checked = el.getAttribute('aria-checked') === 'true';
  if (el.getAttribute('aria-pressed') !== null) out.pressed = el.getAttribute('aria-pressed') === 'true';
  if (el.getAttribute('aria-expanded') !== null) out.expanded = el.getAttribute('aria-expanded') === 'true';
  if (el.matches('select, textarea, input:not([type="password"]):not([type="checkbox"]):not([type="radio"])')) out.value = (el as HTMLInputElement).value;
  if (role === 'tablist' || role === 'radiogroup') { const sel = el.querySelector('[aria-selected="true"], [aria-checked="true"]'); if (sel) out.value = textOf(sel); }
  return out;
}

/* ------------------------------------------------------------------ what changed */

/** What a press can change beyond the element itself: the screen, the dialogs and menus in front, the focus. */
interface UiPageMark { screen: string; url: string; dialogs: string[]; menus: number }
export interface UiDriveChanges {
  /** The screen address now (`view:<id>`, else the URL path + hash) and whether the press moved there. */
  screen: string;
  screenChanged?: true;
  from?: string;
  /** A dialog that opened (its label): a destructive press's confirm dialog stays open for the person, never accepted here. */
  dialogOpened?: string;
  dialogsClosed?: string[];
  menuOpened?: true;
  menuClosed?: true;
  /** The element's state now (checked / pressed / expanded / value). */
  state?: Record<string, unknown>;
  /** The element left the page (a dialog that closed, a row that was removed). */
  gone?: true;
}

const DIALOGS = '[role="dialog"], [role="alertdialog"], dialog[open], .fx-dialog';
function markPage(rt: AxfRuntime | null, doc: Document): UiPageMark {
  const v = rt ? String(rt.getState().view ?? '') : '';
  const loc = doc.defaultView?.location;
  const url = loc ? `${loc.pathname}${loc.search}${loc.hash}` : '';
  const dialogs = Array.from(doc.querySelectorAll(DIALOGS)).filter((d) => !hiddenByTree(d)).map((d) => surfaceLabel(d, doc) ?? 'dialog');
  const menus = Array.from(doc.querySelectorAll('[role="menu"], .fx-ctx')).filter((m) => !hiddenByTree(m)).length;
  return { screen: v ? `view:${v}` : url, url, dialogs, menus };
}

function diffPage(before: UiPageMark, after: UiPageMark, el: Element | null): UiDriveChanges {
  const out: UiDriveChanges = { screen: after.screen };
  if (after.screen !== before.screen || after.url !== before.url) { out.screenChanged = true; out.from = before.screen === after.screen ? before.url : before.screen; }
  const left = [...before.dialogs];
  const opened: string[] = [];
  for (const d of after.dialogs) { const i = left.indexOf(d); if (i >= 0) left.splice(i, 1); else opened.push(d); }
  if (opened.length) out.dialogOpened = opened[opened.length - 1];
  if (left.length) out.dialogsClosed = left;
  if (after.menus > before.menus) out.menuOpened = true;
  else if (after.menus < before.menus) out.menuClosed = true;
  if (el && el.isConnected) out.state = stateAfter(el); else if (el) out.gone = true;
  return out;
}

/** The menu that is now in front, as names (after open-menu, so a voice can say what is in it). */
function frontMenu(rt: AxfRuntime | null): { scopeLabel?: string; items: string[] } | undefined {
  const { snapshot } = collectUiElements(rt);
  const menuEls = snapshot.elements.filter((e) => e.scope === 'menu');
  if (!menuEls.length) return undefined;
  const top = Math.max(...menuEls.map((e) => e.layer ?? 0));
  const front = menuEls.filter((e) => (e.layer ?? 0) === top && e.role.startsWith('menuitem'));
  return { ...(front[0]?.scopeLabel ? { scopeLabel: front[0].scopeLabel } : {}), items: front.map((e) => e.text ?? e.ariaLabel ?? e.label ?? e.ref) };
}

async function perform(rt: AxfRuntime | null, cmd: Record<string, unknown>, plan: UiDriverPlan, got: UiCollected): Promise<UiDriveOutcome> {
  const action = plan.action as UiAction | undefined;
  const el = action && 'ref' in action && action.ref ? got.refs.get(action.ref) ?? null : null;
  const doc = el?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const before = doc ? markPage(rt, doc) : null;
  const out = await carryOut(rt, cmd, plan, got);
  if (!before || !doc || !out.ok || !(out as { done?: true }).done) return out;
  const changes = diffPage(before, markPage(rt, doc), el);
  // a confirmed destructive press that opened the app's own confirm dialog leaves it for the person: say so
  const destructive = !!cmd.confirm || !!got.snapshot.elements.find((e) => e.ref === plan.element?.ref)?.destructive;
  if (changes.dialogOpened && destructive) return { ...out, changes, awaiting: 'confirm-dialog' };
  return { ...out, changes };
}

async function carryOut(rt: AxfRuntime | null, cmd: Record<string, unknown>, plan: UiDriverPlan, got: UiCollected): Promise<UiDriveOutcome> {
  const action = plan.action as UiAction | undefined;
  if (!action) return plan;
  const el = action.ref ? got.refs.get(action.ref) : null;
  if (action.do !== 'scroll' && (!el || !el.isConnected)) return fail(CONSOLE_CONTROL_WIRE.UNAVAILABLE, `${plan.element?.name ?? 'that element'} left the screen`, { because: 'gone' });
  if (action.do === 'none') return { ...plan, state: stateAfter(el!) };
  const done = (extra: Record<string, unknown> = {}): UiDriveOutcome => ({ ...plan, done: true, ...extra });

  switch (action.do) {
    case 'click': {
      bringIntoView(el!);
      // an element with a registered address is pressed through its target, so console-control's gates apply too
      const address = plan.element?.target;
      const entry = rt && address ? controlRegistry(rt).entry(address) : null;
      if (rt && entry && (entry.def.kind === 'button' || entry.def.kind === 'function') && entry.def.invoke) {
        const r = await controlRegistry(rt).run({ verb: 'press', address, ...(cmd.confirm ? { confirm: cmd.confirm } : {}), ...(cmd.by ? { by: cmd.by } : {}), ...(cmd.reason ? { reason: cmd.reason } : {}) });
        if (!r.ok) return fail(r.code, r.message, { via: address });
        return done({ via: address });
      }
      if (el!.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, [contenteditable]')) (el as HTMLElement).focus();
      else pressElement(el!);
      await settle();
      return done({ state: stateAfter(el!) });
    }
    case 'type': {
      bringIntoView(el!);
      const before = el!.matches('input, textarea') ? (el as HTMLInputElement).value : textOf(el);
      if (!typeInto(el!, action.clear ? action.value : `${before}${action.value}`)) return fail(CONSOLE_CONTROL_WIRE.UNAVAILABLE, `${plan.element?.name ?? 'that field'} did not take the text`, { because: 'refused', state: stateAfter(el!) });
      if (action.submit) pressEnter(el!);
      await settle();
      return done({ state: stateAfter(el!) });
    }
    case 'toggle': {
      bringIntoView(el!);
      pressElement(el!);
      await settle();
      const s = stateAfter(el!);
      const now = (s.checked ?? s.pressed) as boolean | undefined;
      if (now !== undefined && now !== action.to) return fail(CONSOLE_CONTROL_WIRE.UNAVAILABLE, `${plan.element?.name} did not change`, { because: 'refused', state: s });
      return done({ state: s });
    }
    case 'pick': {
      bringIntoView(el!);
      if (el!.matches('select')) { setFieldValue(el!, action.option); await settle(); return done({ state: stateAfter(el!) }); }
      const opt = got.optionEls.get(action.ref)?.get(action.option);
      if (!opt || !opt.isConnected) return fail(CONSOLE_CONTROL_WIRE.UNAVAILABLE, `${action.option} left the screen`, { because: 'gone' });
      bringIntoView(opt);
      pressElement(opt);
      await settle();
      return done({ state: stateAfter(el!) });
    }
    case 'scroll': {
      const spec = { dir: action.scroll.dir, ...(action.scroll.amount !== undefined ? { amount: action.scroll.amount } : {}) };
      try {
        const s = action.scroll.dir === 'to' && el ? runScroll(spec, null, el) : runScroll(spec, el ? (scrollContainerOf(el) as HTMLElement | null) : null);
        return done({ scrollState: s });
      } catch (e) {
        const x = e as { code?: string; message?: string; extra?: Record<string, unknown> };
        return fail(x.code ?? CONSOLE_CONTROL_WIRE.UNEXPECTED, x.message ?? String(e));
      }
    }
    case 'open-menu': {
      bringIntoView(el!);
      if (action.menu === 'popup') { if (el!.getAttribute('aria-expanded') !== 'true') pressElement(el!); }
      else openContextOn(el!);
      await settle();
      const menu = frontMenu(rt);
      return done({ state: stateAfter(el!), ...(menu ? { menu } : {}) });
    }
  }
  return plan;
}

/* ================================================================== the driver */

const lastCollected = new WeakMap<object, UiCollected>();
const NO_RT = {};

/** Run one ui-driver@1 command against the page: collect, plan (core engine), carry it out. Never throws. */
export async function runUiDriver(rt: AxfRuntime | null, raw: unknown, opts: UiCollectOptions = {}): Promise<UiDriveOutcome> {
  try {
    const key = rt ?? NO_RT;
    const cmd = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const q = cmd.query as Record<string, unknown> | undefined;
    // a ref names an element of the snapshot the caller last read: keep that one while its element is still on the page
    const prior = lastCollected.get(key);
    const byRef = q && typeof q === 'object' && typeof q.ref === 'string';
    let got = byRef && prior?.refs.get(q!.ref as string)?.isConnected ? prior : collectUiElements(rt, opts);
    lastCollected.set(key, got);
    let plan = planUiDrive(got.snapshot, raw);

    // a closed custom dropdown lists no options: open it, read them, plan again
    if (!plan.ok && plan.code === CONSOLE_CONTROL_WIRE.VALIDATION && cmd.verb === 'pick') {
      const again = planUiDrive(got.snapshot, { ...cmd, verb: 'find', value: undefined, confirm: undefined }) as UiDriverPlan;
      const m = again.ok ? again.matches?.find((x) => x.can.includes('pick')) : undefined;
      const el = m ? got.refs.get(m.ref) : null;
      if (el && domRole(el) === 'combobox' && !el.matches('select') && el.getAttribute('aria-expanded') !== 'true') {
        pressElement(el);
        await settle();
        got = collectUiElements(rt, opts);
        lastCollected.set(key, got);
        plan = planUiDrive(got.snapshot, raw);
      }
    }
    if (!plan.ok) return plan;
    if (plan.verb === 'find') return plan;
    return await perform(rt, cmd, plan, got);
  } catch (e) {
    return fail(CONSOLE_CONTROL_WIRE.UNEXPECTED, e instanceof Error ? e.message : String(e));
  }
}

/** The snapshot alone (REST `GET …/ui/elements`, "what can I press here"); refs from it work in the next command. */
export function readUiElements(rt: AxfRuntime | null, opts: UiCollectOptions = {}): UiElementSnapshot {
  const got = collectUiElements(rt, opts);
  lastCollected.set(rt ?? NO_RT, got);
  return got.snapshot;
}

/**
 * Open a menu and walk its submenus: `owner` is the element whose menu opens (its popup, or its context menu with
 * `menu: "context"`), `path` the items by name; every item but the last opens its submenu, the last is clicked.
 * Answers the last step's outcome (the first failure stops the walk).
 */
export async function walkUiMenu(rt: AxfRuntime | null, owner: unknown, path: string[], opts: { menu?: UiDriverMenu; confirm?: string; by?: string; reason?: string } = {}): Promise<UiDriveOutcome> {
  const meta = { ...(opts.by ? { by: opts.by } : {}), ...(opts.reason ? { reason: opts.reason } : {}) };
  let out = await runUiDriver(rt, { verb: 'open-menu', query: owner, ...(opts.menu ? { options: { menu: opts.menu } } : {}), ...meta });
  for (let i = 0; out.ok && i < path.length; i++) {
    const last = i === path.length - 1;
    const query = { name: path[i], in: 'menu' };
    out = last
      ? await runUiDriver(rt, { verb: 'click', query, ...(opts.confirm ? { confirm: opts.confirm } : {}), ...meta })
      : await runUiDriver(rt, { verb: 'open-menu', query, options: { menu: 'popup' }, ...meta });
    if (!last && !out.ok && out.code === CONSOLE_CONTROL_WIRE.NOT_IMPLEMENTED) out = await runUiDriver(rt, { verb: 'click', query, ...meta });
  }
  return out;
}

/* ================================================================== install */

export interface UiDriverHost {
  run(raw: unknown): Promise<UiDriveOutcome>;
  elements(): UiElementSnapshot;
  walk(owner: unknown, path: string[], opts?: { menu?: UiDriverMenu; confirm?: string; by?: string; reason?: string }): Promise<UiDriveOutcome>;
  /** The answer of the last command run through the action (transports read it back). */
  readonly last: UiDriveOutcome | null;
}

const hosts = new WeakMap<AxfRuntime, UiDriverHost>();

/** The runtime's UI driver (created on first use). */
export function uiDriver(rt: AxfRuntime): UiDriverHost {
  let h = hosts.get(rt);
  if (!h) {
    let last: UiDriveOutcome | null = null;
    h = {
      run: async (raw) => (last = await runUiDriver(rt, raw)),
      elements: () => readUiElements(rt),
      walk: async (owner, path, o) => (last = await walkUiMenu(rt, owner, path, o)),
      get last() { return last; },
    };
    hosts.set(rt, h);
  }
  return h;
}

/**
 * Install the driver on a runtime: the `ui-driver:<json>` action (the command; `ui-driver:elements` reads the snapshot) on
 * console.actions, which REST, MCP, the CLI and voice all send. AxfProvider calls it.
 */
export function installUiDriver(rt: AxfRuntime): () => void {
  const host = uiDriver(rt);
  return rt.actions.register(UI_DRIVER_ACTION, (args) => {
    const text = args.join(':').trim();
    if (text === 'elements') { host.elements(); return true; }
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { rt.terminal.warn('ui-driver', 'command is not JSON'); return true; }
    void host.run(raw).then((r) => { if (!r.ok) rt.terminal.warn('ui-driver', `${r.code}: ${r.message}`); });
    return true;
  }, { label: 'Drive anything on screen by what it says (ui-driver@1)', params: true, module: 'axf.framework' });
}
