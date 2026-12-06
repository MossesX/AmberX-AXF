/**
 * ui-driver@1 reference engine (spec/CONSOLE-CONTROL.md → The UI driver; build whole-console-drivable-by-voice, Nov 30 2026).
 *
 * Anything visible is drivable by what it says: "click Save", "type hello in the search box", "tick Dark mode", "pick Opus in
 * Model", "open the menu on the Builds tab". This file is the pure half (no DOM): it takes a snapshot of the elements on
 * screen (ui-elements@1: the page, banners, toolbars, dialogs, menus, portals), folds names, ranks the candidates by ref,
 * target address, text, label, aria-label, title / placeholder, prefix and words, breaks ties (front-most layer, on screen,
 * enabled, unguarded, nth) and answers a plan for the DOM half to carry out, an ambiguity list, or not_found with the nearest
 * names. Approve / deny and owner-only controls are refused here whatever the collector says; a destructive press needs its
 * confirm token.
 *
 * Kotlin twin deferred (Android on hold, spec/PORTING.md). Fixture: spec/fixtures/ui-driver.json.
 */
import { CONSOLE_CONTROL_SCROLL_DIRS, CONSOLE_CONTROL_WIRE, type ConsoleControlCode, type ConsoleControlScrollDir } from './console-control-rules.mjs';
import { addressEndsWith, addressLeaf, formatAddress, parseAddress, type Address } from './console-control';

/* ================================================================== rules */

export const UI_DRIVER_FRAME = 'ui-driver@1';
export const UI_ELEMENTS_FRAME = 'ui-elements@1';

/** The seven verbs, append-only. `needsQuery`: the verb cannot run without naming an element. */
export const UI_DRIVER_VERBS = {
  find: { effect: 'read', requires: 'control.console.read', needsQuery: false, takes: ['query', 'options'], doc: 'lists what matches, best first, each with what it can do and whether it is drivable' },
  click: { effect: 'write', requires: 'control.console.write', needsQuery: true, takes: ['query', 'confirm'], doc: 'presses the element (a button, link, tab, menu item, row; a text field takes focus)' },
  type: { effect: 'write', requires: 'control.console.write', needsQuery: true, takes: ['query', 'value', 'options'], doc: 'puts the value in a text field, replacing what is there unless clear is false' },
  toggle: { effect: 'write', requires: 'control.console.write', needsQuery: true, takes: ['query', 'value'], doc: 'sets a checkbox, switch, radio or pressed button on, off or the other way' },
  pick: { effect: 'write', requires: 'control.console.write', needsQuery: true, takes: ['query', 'value', 'confirm'], doc: 'chooses one option of a select, list, radio group, tab row or open menu' },
  scroll: { effect: 'navigate', requires: 'control.console.navigate', needsQuery: false, takes: ['query', 'scroll'], doc: 'scrolls the element\'s scroll container, or the one in front when no element is named' },
  'open-menu': { effect: 'navigate', requires: 'control.console.navigate', needsQuery: true, takes: ['query', 'options'], doc: 'opens the element\'s own popup menu, or its context menu' },
} as const;
export type UiDriverVerb = keyof typeof UI_DRIVER_VERBS;
export const UI_DRIVER_VERB_IDS = Object.keys(UI_DRIVER_VERBS) as UiDriverVerb[];
export const isUiDriverVerb = (v: unknown): v is UiDriverVerb => typeof v === 'string' && Object.prototype.hasOwnProperty.call(UI_DRIVER_VERBS, v);
export const uiDriverEffect = (verb: string) => (isUiDriverVerb(verb) ? UI_DRIVER_VERBS[verb].effect : null);
export const uiDriverPermission = (verb: string) => (isUiDriverVerb(verb) ? UI_DRIVER_VERBS[verb].requires : null);

/** How an element was matched, best first, with its score. Append-only. */
export const UI_DRIVER_TIERS = { ref: 110, target: 100, text: 90, label: 80, ariaLabel: 70, title: 60, placeholder: 60, prefix: 40, words: 30, all: 0 } as const;
export type UiDriverMatchedBy = keyof typeof UI_DRIVER_TIERS;

/** Where an element is drawn (open list: an unknown scope reads as `page`). */
export const UI_DRIVER_SCOPES = ['page', 'banner', 'toolbar', 'nav', 'dialog', 'menu', 'popover', 'toast', 'drawer'] as const;
export const UI_DRIVER_MENUS = ['popup', 'context'] as const;
export type UiDriverMenu = (typeof UI_DRIVER_MENUS)[number];

/** Spoken role → ARIA role (keys are folded). A role not listed is used as said, spaces removed. */
export const UI_DRIVER_ROLE_ALIASES: Record<string, string> = {
  field: 'textbox', box: 'textbox', input: 'textbox', 'text field': 'textbox', 'text box': 'textbox', 'text input': 'textbox', edit: 'textbox',
  search: 'searchbox', 'search box': 'searchbox', 'search field': 'searchbox', 'search bar': 'searchbox',
  dropdown: 'combobox', 'drop down': 'combobox', select: 'combobox', picker: 'combobox',
  'tick box': 'checkbox', tickbox: 'checkbox', 'check box': 'checkbox', toggle: 'switch',
  'radio button': 'radio', 'menu item': 'menuitem', hyperlink: 'link', btn: 'button', line: 'row',
};
export const UI_DRIVER_TYPE_ROLES = ['textbox', 'searchbox', 'combobox', 'spinbutton'];
export const UI_DRIVER_TOGGLE_ROLES = ['checkbox', 'switch', 'radio', 'menuitemcheckbox', 'menuitemradio'];
export const UI_DRIVER_PICK_ROLES = ['combobox', 'listbox', 'radiogroup', 'tablist', 'menu'];

/** An element inside a surface whose scope or label carries one of these words is never drivable. */
export const UI_DRIVER_GUARD_SCOPES = ['approval', 'approvals'];
/** A button target whose id is, or starts with, one of these words is never drivable. */
export const UI_DRIVER_GUARD_BUTTONS = ['approve', 'deny', 'veto', 'reject'];
/** A name starting with one of these words is a destructive press (backstop to the collector's flag). */
export const UI_DRIVER_DESTRUCTIVE_WORDS = ['delete', 'remove', 'discard', 'reset', 'restore', 'uninstall', 'wipe', 'clear', 'erase', 'revoke', 'kill', 'force', 'drop', 'purge'];

export const UI_DRIVER_FIND_LIMIT = 12;
export const UI_DRIVER_FIND_MAX = 50;
export const UI_DRIVER_NEAREST_MAX = 5;
export const UI_DRIVER_NEAREST_MIN = 0.45;

/* ================================================================== types */

export type UiGuard = 'person' | 'owner';
export interface UiOption { value: string; label?: string; disabled?: boolean; destructive?: boolean }

export interface UiElement {
  ref: string;
  role: string;
  text?: string;
  label?: string;
  ariaLabel?: string;
  title?: string;
  placeholder?: string;
  /** console-control address (data-axf-target or the framework control's registered target) */
  target?: string;
  scope?: string;
  scopeLabel?: string;
  /** 0 = the page and what is attached to it; each open portal takes the next number */
  layer?: number;
  value?: unknown;
  checked?: boolean;
  pressed?: boolean;
  expanded?: boolean;
  options?: UiOption[];
  menus?: UiDriverMenu[];
  disabled?: boolean;
  offscreen?: boolean;
  destructive?: boolean;
  guard?: UiGuard;
}

export interface UiElementSnapshot {
  $axf?: typeof UI_ELEMENTS_FRAME;
  app?: string;
  view?: string;
  at?: string;
  /** the layer of the top-most modal dialog: lower layers are out of reach */
  modalLayer?: number;
  modalLabel?: string;
  elements: UiElement[];
}

export interface UiQuery { name?: string; text?: string; label?: string; ariaLabel?: string; target?: string; role?: string; in?: string; nth?: number; ref?: string }
export interface UiDriverOptions { clear?: boolean; submit?: boolean; menu?: UiDriverMenu; limit?: number }

export interface UiDriverCommand {
  $axf?: string;
  verb: UiDriverVerb;
  query?: string | UiQuery;
  value?: unknown;
  scroll?: { dir: ConsoleControlScrollDir; amount?: number };
  options?: UiDriverOptions;
  confirm?: string;
  by?: string;
  reason?: string;
}
export type UiDriverNormalized = Omit<UiDriverCommand, 'query'> & { $axf: typeof UI_DRIVER_FRAME; query?: UiQuery };

export interface UiElementSummary { ref: string; name: string; role: string; scope: string; scopeLabel?: string; target?: string }
export interface UiMatch extends UiElementSummary { matchedBy: UiDriverMatchedBy; score: number; can: UiDriverVerb[]; drivable: boolean; guard?: UiGuard; disabled?: true; destructive?: true }
export type UiAction =
  | { do: 'click'; ref: string }
  | { do: 'type'; ref: string; value: string; clear: boolean; submit: boolean }
  | { do: 'toggle'; ref: string; to: boolean }
  | { do: 'pick'; ref: string; option: string }
  | { do: 'scroll'; ref?: string; scroll: { dir: ConsoleControlScrollDir; amount?: number } }
  | { do: 'open-menu'; ref: string; menu: UiDriverMenu }
  | { do: 'none'; ref: string };

export interface UiDriverFailure { $axf: typeof UI_DRIVER_FRAME; ok: false; code: ConsoleControlCode; message: string; [k: string]: unknown }
export interface UiDriverPlan { $axf: typeof UI_DRIVER_FRAME; ok: true; verb: UiDriverVerb; matchedBy?: UiDriverMatchedBy; score?: number; element?: UiElementSummary; action?: UiAction; changed?: false; count?: number; matches?: UiMatch[]; nearest?: Omit<UiElementSummary, 'ref'>[] }
export type UiDriverResult = UiDriverPlan | UiDriverFailure;

/* ================================================================== names */

/** Fold a name for comparing: lower case, accents stripped, `&` → and, anything but letters and digits → one space. */
export function foldUiName(s: unknown): string {
  if (typeof s !== 'string') return '';
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** A spoken or written role as the ARIA role the snapshot carries. */
export function uiDriverRole(role: string): string {
  const f = foldUiName(role);
  return UI_DRIVER_ROLE_ALIASES[f] ?? f.replace(/ /g, '');
}

const targetLeafId = (target: string | undefined): string | null => {
  if (!target) return null;
  try { return addressLeaf(parseAddress(target)).id; } catch { return null; }
};

/** The name an element is shown and spoken by: its text, else label, aria-label, title, placeholder, target id, ref. */
export function uiElementName(el: UiElement): string {
  for (const v of [el.text, el.label, el.ariaLabel, el.title, el.placeholder]) if (typeof v === 'string' && v.trim()) return v.trim();
  return targetLeafId(el.target) ?? el.ref;
}

const scopeOf = (el: UiElement) => el.scope || 'page';
const layerOf = (el: UiElement) => (typeof el.layer === 'number' ? el.layer : 0);

export function uiElementSummary(el: UiElement): UiElementSummary {
  const out: UiElementSummary = { ref: el.ref, name: uiElementName(el), role: el.role, scope: scopeOf(el) };
  if (el.scopeLabel) out.scopeLabel = el.scopeLabel;
  if (el.target) out.target = el.target;
  return out;
}

/* ================================================================== guards */

/**
 * Who alone may press it: `person` (approve / deny, every control of an approval) or `owner` (an owner-only setting, a
 * secret field), else null. The collector's flag counts, and so do the engine's own rules: an approval surface, and a
 * button target named approve / deny / veto / reject.
 */
export function uiElementGuard(el: UiElement): UiGuard | null {
  if (el.guard) return el.guard === 'owner' ? 'owner' : 'person';
  const words = `${foldUiName(el.scope)} ${foldUiName(el.scopeLabel)}`.split(' ');
  if (words.some((w) => UI_DRIVER_GUARD_SCOPES.includes(w))) return 'person';
  if (el.target) {
    try {
      const leaf = addressLeaf(parseAddress(el.target));
      if (leaf.kind === 'button' && UI_DRIVER_GUARD_BUTTONS.includes(foldUiName(leaf.id).split(' ')[0]!)) return 'person';
    } catch { /* a bad address guards nothing and matches nothing */ }
  }
  return null;
}

const destructiveName = (name: unknown) => UI_DRIVER_DESTRUCTIVE_WORDS.includes(foldUiName(name).split(' ')[0]!);
/** Pressing it deletes or resets something: the collector's flag, or a name starting with a destructive word. */
export const uiElementDestructive = (el: UiElement): boolean => el.destructive === true || destructiveName(uiElementName(el));

/** The confirm token of a destructive press: `ui-driver:<target, else role:folded name>` (plus `=<option value>` for a pick). */
export function uiDriverConfirmToken(el: UiElement, option?: string): string {
  const base = `ui-driver:${el.target ?? `${el.role}:${foldUiName(uiElementName(el))}`}`;
  return option === undefined ? base : `${base}=${option}`;
}

/* ================================================================== verbs an element fits */

function fits(el: UiElement, verb: UiDriverVerb): boolean {
  switch (verb) {
    case 'type': return UI_DRIVER_TYPE_ROLES.includes(el.role);
    case 'toggle': return UI_DRIVER_TOGGLE_ROLES.includes(el.role) || typeof el.checked === 'boolean' || typeof el.pressed === 'boolean';
    case 'pick': return UI_DRIVER_PICK_ROLES.includes(el.role) || (Array.isArray(el.options) && el.options.length > 0);
    case 'open-menu': return Array.isArray(el.menus) && el.menus.length > 0;
    default: return true;
  }
}

/** The verbs an element answers; a guarded one answers only `find`. */
export function uiElementCan(el: UiElement): UiDriverVerb[] {
  if (uiElementGuard(el)) return ['find'];
  return UI_DRIVER_VERB_IDS.filter((v) => fits(el, v));
}

/* ================================================================== the command */

const COMMAND_FIELDS = ['$axf', 'verb', 'query', 'value', 'scroll', 'options', 'confirm', 'by', 'reason'];
const QUERY_FIELDS = ['name', 'text', 'label', 'ariaLabel', 'target', 'role', 'in', 'nth', 'ref'];
const QUERY_NAMING = ['name', 'text', 'label', 'ariaLabel', 'target', 'ref'] as const;
const OPTION_FIELDS: Record<string, string[]> = { type: ['clear', 'submit'], 'open-menu': ['menu'], find: ['limit'] };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function queryOf(raw: unknown): UiQuery | null {
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return null;
    try { return { target: formatAddress(parseAddress(text)) }; } catch { return { name: text }; }
  }
  return isObj(raw) ? (raw as UiQuery) : null;
}

/** Every problem of a raw command, named; empty when it is good. */
export function uiDriverErrors(raw: unknown): string[] {
  if (!isObj(raw)) return ['command must be an object'];
  const out: string[] = [];
  if (raw.$axf !== undefined && raw.$axf !== UI_DRIVER_FRAME) out.push(`$axf must be ${UI_DRIVER_FRAME}`);
  for (const k of Object.keys(raw)) if (!COMMAND_FIELDS.includes(k)) out.push(`no field ${k}`);
  if (!isUiDriverVerb(raw.verb)) { out.push(`verb must be one of ${UI_DRIVER_VERB_IDS.join(', ')}`); return out; }
  const verb = raw.verb;
  const spec = UI_DRIVER_VERBS[verb];
  for (const k of ['query', 'value', 'scroll', 'options', 'confirm'] as const) if (raw[k] !== undefined && !(spec.takes as readonly string[]).includes(k)) out.push(`${verb} does not take ${k}`);

  const q = raw.query;
  let naming = false;
  if (q !== undefined) {
    if (typeof q === 'string') { if (!foldUiName(q) && !queryOf(q)?.target) out.push('query names nothing'); else naming = true; }
    else if (!isObj(q)) out.push('query must be text or an object');
    else {
      for (const k of Object.keys(q)) if (!QUERY_FIELDS.includes(k)) out.push(`query: no field ${k}`);
      for (const k of ['name', 'text', 'label', 'ariaLabel', 'role', 'in', 'ref'] as const) {
        if (q[k] === undefined) continue;
        if (typeof q[k] !== 'string' || !(k === 'ref' ? (q[k] as string).trim() : foldUiName(q[k]))) out.push(`query.${k} must be text that names something`);
      }
      if (q.target !== undefined) { try { parseAddress(q.target); } catch (e) { out.push(`query.target: ${(e as Error).message}`); } }
      if (q.nth !== undefined && !(Number.isInteger(q.nth) && (q.nth as number) >= 1)) out.push('query.nth must be a whole number from 1');
      naming = QUERY_NAMING.some((k) => q[k] !== undefined);
      if (!naming && spec.needsQuery) out.push(`query needs one of ${QUERY_NAMING.join(', ')}`);
    }
  } else if (spec.needsQuery) out.push(`${verb} needs a query`);

  if (verb === 'type' && typeof raw.value !== 'string') out.push('type needs a value (text)');
  if (verb === 'pick' && !(['string', 'number', 'boolean'].includes(typeof raw.value) && foldUiName(String(raw.value)))) out.push('pick needs a value (the option)');
  if (verb === 'toggle' && raw.value !== undefined && typeof raw.value !== 'boolean' && raw.value !== 'toggle') out.push('toggle value must be true, false or "toggle"');

  if (verb === 'scroll') {
    const s = raw.scroll;
    if (!isObj(s)) out.push('scroll needs scroll { dir, amount? }');
    else {
      for (const k of Object.keys(s)) if (k !== 'dir' && k !== 'amount') out.push(`scroll: no field ${k}`);
      if (!CONSOLE_CONTROL_SCROLL_DIRS.includes(s.dir as ConsoleControlScrollDir)) out.push(`scroll.dir must be one of ${CONSOLE_CONTROL_SCROLL_DIRS.join(', ')}`);
      if (s.amount !== undefined && !(typeof s.amount === 'number' && Number.isFinite(s.amount) && s.amount > 0)) out.push('scroll.amount must be a number above 0');
      if (s.dir === 'to' && !naming) out.push('scroll to needs a query (the element to bring into view)');
    }
  }

  const o = raw.options;
  if (o !== undefined && (spec.takes as readonly string[]).includes('options')) {
    if (!isObj(o)) out.push('options must be an object');
    else {
      for (const k of Object.keys(o)) if (!(OPTION_FIELDS[verb] ?? []).includes(k)) out.push(`options: no field ${k} for ${verb}`);
      for (const k of ['clear', 'submit'] as const) if (o[k] !== undefined && typeof o[k] !== 'boolean') out.push(`options.${k} must be true or false`);
      if (o.menu !== undefined && !UI_DRIVER_MENUS.includes(o.menu as UiDriverMenu)) out.push(`options.menu must be one of ${UI_DRIVER_MENUS.join(', ')}`);
      if (o.limit !== undefined && !(Number.isInteger(o.limit) && (o.limit as number) >= 1 && (o.limit as number) <= UI_DRIVER_FIND_MAX)) out.push(`options.limit must be a whole number from 1 to ${UI_DRIVER_FIND_MAX}`);
    }
  }
  for (const k of ['confirm', 'by', 'reason'] as const) if (raw[k] !== undefined && typeof raw[k] !== 'string') out.push(`${k} must be text`);
  return out;
}

/** The canonical command: query as an object (text → name, or target when it parses as an address), role as an ARIA role, text trimmed. Call after uiDriverErrors is empty. */
export function normalizeUiDriver(raw: UiDriverCommand): UiDriverNormalized {
  const out: UiDriverNormalized = { $axf: UI_DRIVER_FRAME, verb: raw.verb };
  const q = queryOf(raw.query);
  if (q) {
    const nq: UiQuery = {};
    for (const k of ['name', 'text', 'label', 'ariaLabel', 'in', 'ref'] as const) if (typeof q[k] === 'string') nq[k] = q[k]!.trim();
    if (q.target !== undefined) nq.target = formatAddress(parseAddress(q.target));
    if (q.role !== undefined) nq.role = uiDriverRole(q.role);
    if (q.nth !== undefined) nq.nth = q.nth;
    out.query = nq;
  }
  if (raw.value !== undefined) out.value = raw.value;
  if (raw.scroll) out.scroll = raw.scroll.amount === undefined ? { dir: raw.scroll.dir } : { dir: raw.scroll.dir, amount: raw.scroll.amount };
  if (raw.options) out.options = { ...raw.options };
  for (const k of ['confirm', 'by', 'reason'] as const) { const v = raw[k]; if (typeof v === 'string' && v.trim()) out[k] = v.trim(); }
  return out;
}

/* ================================================================== matching */

interface Scored { el: UiElement; index: number; by: UiDriverMatchedBy; score: number }
const hit = (by: UiDriverMatchedBy) => ({ by, score: UI_DRIVER_TIERS[by] as number });
const NAME_FIELDS = ['text', 'label', 'ariaLabel', 'title', 'placeholder'] as const;

/** The tier one wanted name reaches on the given fields of an element, or null. */
function nameTier(el: UiElement, wanted: string, fields: readonly (typeof NAME_FIELDS)[number][]): { by: UiDriverMatchedBy; score: number } | null {
  const names = fields.map((f) => ({ f, v: foldUiName(el[f]) })).filter((n) => n.v);
  const exact = names.find((n) => n.v === wanted);
  if (exact) return hit(exact.f);
  if (names.some((n) => n.v.startsWith(`${wanted} `))) return hit('prefix');
  const words = wanted.split(' ');
  if (names.some((n) => { const have = n.v.split(' '); return words.every((w) => have.includes(w)); })) return hit('words');
  return null;
}

/** How well an element answers a query (its best tier), or null when it does not. Reach, verb and guard are not looked at here. */
export function scoreUiElement(el: UiElement, q: UiQuery): { by: UiDriverMatchedBy; score: number } | null {
  if (q.role !== undefined) { const r = uiDriverRole(q.role); if (el.role !== r && !(r === 'textbox' && el.role === 'searchbox')) return null; }
  if (q.in !== undefined) { const w = foldUiName(q.in); if (foldUiName(scopeOf(el)) !== w && foldUiName(el.scopeLabel) !== w) return null; }
  if (q.ref !== undefined) return el.ref === q.ref ? hit('ref') : null;
  let best: { by: UiDriverMatchedBy; score: number } | null = null;
  const names: [string | undefined, readonly (typeof NAME_FIELDS)[number][]][] = [[q.name, NAME_FIELDS], [q.text, ['text']], [q.label, ['label']], [q.ariaLabel, ['ariaLabel']]];
  for (const [wanted, fields] of names) {
    if (wanted === undefined) continue;
    const t = nameTier(el, foldUiName(wanted), fields);
    if (!t) return null;
    if (!best || t.score < best.score) best = t; // several names: the weakest one is the tier
  }
  if (q.target !== undefined) {
    if (!el.target) return null;
    let mine: Address; let wanted: Address;
    try { mine = parseAddress(el.target); wanted = parseAddress(q.target); } catch { return null; }
    if (!addressEndsWith(mine, wanted)) return null;
    return hit('target');
  }
  return best ?? hit('all');
}

const reachable = (snapshot: UiElementSnapshot, el: UiElement) => typeof snapshot.modalLayer !== 'number' || layerOf(el) >= snapshot.modalLayer;

function scoreAll(snapshot: UiElementSnapshot, q: UiQuery): Scored[] {
  const out: Scored[] = [];
  snapshot.elements.forEach((el, index) => { const s = scoreUiElement(el, q); if (s) out.push({ el, index, ...s }); });
  return out;
}

/** Best first: score, front-most layer, on screen, enabled, snapshot order. */
const byRank = (a: Scored, b: Scored) => b.score - a.score || layerOf(b.el) - layerOf(a.el) || Number(!!a.el.offscreen) - Number(!!b.el.offscreen) || Number(!!a.el.disabled) - Number(!!b.el.disabled) || a.index - b.index;

function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) / Math.max(a.length, b.length) * 0.9 + 0.1;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n]! / Math.max(m, n);
}

/** Up to five reachable, unguarded elements whose names are closest to what was asked for (role and scope filters ignored). */
export function nearestUiElements(snapshot: UiElementSnapshot, q: UiQuery): Omit<UiElementSummary, 'ref'>[] {
  const wanted = foldUiName(q.name ?? q.text ?? q.label ?? q.ariaLabel ?? targetLeafId(q.target) ?? '');
  if (!wanted) return [];
  return snapshot.elements
    .map((el, index) => ({ el, index, score: Math.max(0, ...[...NAME_FIELDS.map((f) => foldUiName(el[f])), foldUiName(targetLeafId(el.target))].filter(Boolean).map((n) => similarity(n, wanted))) }))
    .filter((x) => x.score > UI_DRIVER_NEAREST_MIN && reachable(snapshot, x.el) && !uiElementGuard(x.el))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, UI_DRIVER_NEAREST_MAX)
    .map(({ el }) => { const { ref: _ref, ...rest } = uiElementSummary(el); return rest; });
}

function matchOf(s: Scored): UiMatch {
  const guard = uiElementGuard(s.el);
  const out: UiMatch = { ...uiElementSummary(s.el), matchedBy: s.by, score: s.score, can: uiElementCan(s.el), drivable: !guard };
  if (guard) out.guard = guard;
  if (s.el.disabled) out.disabled = true;
  if (uiElementDestructive(s.el)) out.destructive = true;
  return out;
}

/** Every reachable element a query matches (every tier), best first; an empty query matches everything in reach. */
export function findUiElements(snapshot: UiElementSnapshot, query: UiQuery = {}): UiMatch[] {
  return scoreAll(snapshot, query).filter((s) => reachable(snapshot, s.el)).sort(byRank).map(matchOf);
}

/* ================================================================== the plan */

class Fail extends Error {
  constructor(public readonly code: ConsoleControlCode, message: string, public readonly extra: Record<string, unknown> = {}) { super(message); }
}
const W = CONSOLE_CONTROL_WIRE;
const failure = (code: ConsoleControlCode, message: string, extra: Record<string, unknown> = {}): UiDriverFailure => ({ $axf: UI_DRIVER_FRAME, ok: false, code, message, ...extra });
const said = (q: UiQuery) => q.ref ?? q.name ?? q.text ?? q.label ?? q.ariaLabel ?? q.target ?? '';

/** The one element a query names for a verb; throws the failure otherwise (order: not_found, behind-dialog, not_implemented, denied, ambiguous, disabled). */
function resolveOne(snapshot: UiElementSnapshot, q: UiQuery, verb: UiDriverVerb): Scored {
  const acts = UI_DRIVER_VERBS[verb].effect !== 'read';
  const scored = scoreAll(snapshot, q);
  const inReach = scored.filter((s) => reachable(snapshot, s.el));
  if (!inReach.length) {
    if (scored.length) throw new Fail(W.UNAVAILABLE, `"${said(q)}" is behind the ${snapshot.modalLabel ? `${snapshot.modalLabel} ` : ''}dialog`, { because: 'behind-dialog', ...(snapshot.modalLabel ? { dialog: snapshot.modalLabel } : {}) });
    throw new Fail(W.NOT_FOUND, `nothing on screen is "${said(q)}"`, { nearest: nearestUiElements(snapshot, q) });
  }
  const fit = inReach.filter((s) => fits(s.el, verb));
  if (!fit.length) {
    const best = [...inReach].sort(byRank)[0]!;
    throw new Fail(W.NOT_IMPLEMENTED, `${uiElementName(best.el)} (${best.el.role}) does not answer ${verb}`, { can: uiElementCan(best.el) });
  }
  const top = Math.max(...fit.map((s) => s.score));
  let left = fit.filter((s) => s.score === top);
  const narrow = (keep: (s: Scored) => boolean) => { const kept = left.filter(keep); if (kept.length) left = kept; };
  const front = Math.max(...left.map((s) => layerOf(s.el)));
  narrow((s) => layerOf(s.el) === front);
  narrow((s) => !s.el.offscreen);
  if (acts) narrow((s) => !s.el.disabled);
  const guarded = left.find((s) => uiElementGuard(s.el));
  narrow((s) => !uiElementGuard(s.el));
  if (guarded && left.includes(guarded)) {
    const guard = uiElementGuard(guarded.el)!;
    throw new Fail(W.DENIED, `${uiElementName(guarded.el)} is ${guard === 'owner' ? 'owner-only' : 'for a person to press'}: only Brett's own hand in the console does it`, { requires: 'person', personOnly: true, guard });
  }
  if (left.length > 1 && q.nth !== undefined && left[q.nth - 1]) left = [left[q.nth - 1]!];
  if (left.length > 1) {
    throw new Fail(W.AMBIGUOUS, `"${said(q)}" names ${left.length} things on screen; say which (in, role or nth)`, { candidates: left.map((s, i) => ({ ...uiElementSummary(s.el), nth: i + 1 })) });
  }
  const one = left[0]!;
  if (acts && one.el.disabled) throw new Fail(W.UNAVAILABLE, `${uiElementName(one.el)} is disabled right now`, { because: 'disabled' });
  return one;
}

function pickOption(el: UiElement, value: unknown): UiOption {
  const options = el.options ?? [];
  const wanted = foldUiName(String(value));
  const labelOf = (o: UiOption) => o.label ?? o.value;
  let found = options.filter((o) => foldUiName(o.value) === wanted || foldUiName(labelOf(o)) === wanted);
  if (!found.length) found = options.filter((o) => foldUiName(labelOf(o)).startsWith(wanted));
  if (found.length !== 1) {
    throw new Fail(W.VALIDATION, found.length ? `"${String(value)}" matches ${found.length} options of ${uiElementName(el)}` : `${uiElementName(el)} has no option "${String(value)}"`, { options: (found.length ? found : options).map(labelOf) });
  }
  const option = found[0]!;
  if (option.disabled) throw new Fail(W.UNAVAILABLE, `${labelOf(option)} cannot be picked right now`, { because: 'disabled', option: option.value });
  return option;
}

function needConfirm(cmd: UiDriverNormalized, el: UiElement, what: string, option?: string) {
  const confirm = uiDriverConfirmToken(el, option);
  if (cmd.confirm !== confirm) throw new Fail(W.CONFIRMATION_REQUIRED, `${what} is destructive: send the command again with confirm`, { confirm });
}

/**
 * The whole driver step, never throws: validate the command, match the element in the snapshot and answer the plan the DOM
 * half carries out, or the failure with its wire code.
 */
export function planUiDrive(snapshot: UiElementSnapshot, raw: unknown): UiDriverResult {
  const problems = uiDriverErrors(raw);
  if (problems.length) return failure(W.INVALID, problems.join('; '), { problems });
  const cmd = normalizeUiDriver(raw as UiDriverCommand);
  const { verb } = cmd;
  const q = cmd.query ?? {};
  try {
    if (verb === 'find') {
      const all = findUiElements(snapshot, q);
      const out: UiDriverPlan = { $axf: UI_DRIVER_FRAME, ok: true, verb, count: all.length, matches: all.slice(0, cmd.options?.limit ?? UI_DRIVER_FIND_LIMIT) };
      if (!all.length) out.nearest = nearestUiElements(snapshot, q);
      return out;
    }
    if (verb === 'scroll' && !cmd.query) return { $axf: UI_DRIVER_FRAME, ok: true, verb, action: { do: 'scroll', scroll: cmd.scroll! } };

    const one = resolveOne(snapshot, q, verb);
    const el = one.el;
    const ref = el.ref;
    const plan = (action: UiAction, extra: Partial<UiDriverPlan> = {}): UiDriverPlan => ({ $axf: UI_DRIVER_FRAME, ok: true, verb, matchedBy: one.by, score: one.score, element: uiElementSummary(el), action, ...extra });
    switch (verb) {
      case 'click':
        if (uiElementDestructive(el)) needConfirm(cmd, el, uiElementName(el));
        return plan({ do: 'click', ref });
      case 'type':
        return plan({ do: 'type', ref, value: cmd.value as string, clear: cmd.options?.clear ?? true, submit: cmd.options?.submit ?? false });
      case 'toggle': {
        const now = el.checked ?? el.pressed ?? false;
        const to = typeof cmd.value === 'boolean' ? cmd.value : !now;
        return to === now ? plan({ do: 'none', ref }, { changed: false }) : plan({ do: 'toggle', ref, to });
      }
      case 'pick': {
        const option = pickOption(el, cmd.value);
        if (el.value === option.value) return plan({ do: 'none', ref }, { changed: false });
        if (option.destructive === true || destructiveName(option.label ?? option.value)) needConfirm(cmd, el, option.label ?? option.value, option.value);
        return plan({ do: 'pick', ref, option: option.value });
      }
      case 'scroll':
        return plan({ do: 'scroll', ref, scroll: cmd.scroll! });
      default: { // open-menu
        const menus = el.menus ?? [];
        const menu = cmd.options?.menu ?? (menus.includes('popup') ? 'popup' : 'context');
        if (!menus.includes(menu)) throw new Fail(W.NOT_IMPLEMENTED, `${uiElementName(el)} has no ${menu} menu`, { menus });
        return plan({ do: 'open-menu', ref, menu });
      }
    }
  } catch (e) {
    if (e instanceof Fail) return failure(e.code, e.message, e.extra);
    return failure(W.UNEXPECTED, e instanceof Error ? e.message : String(e));
  }
}

/** The rules as data (the fixture's registry block; what a non-TS consumer reads). */
export function uiDriverRegistry() {
  return {
    frame: UI_DRIVER_FRAME, elementsFrame: UI_ELEMENTS_FRAME,
    verbs: Object.fromEntries(UI_DRIVER_VERB_IDS.map((v) => [v, { effect: UI_DRIVER_VERBS[v].effect, requires: UI_DRIVER_VERBS[v].requires, needsQuery: UI_DRIVER_VERBS[v].needsQuery, takes: [...UI_DRIVER_VERBS[v].takes] }])),
    tiers: { ...UI_DRIVER_TIERS }, scopes: [...UI_DRIVER_SCOPES], menus: [...UI_DRIVER_MENUS], roleAliases: { ...UI_DRIVER_ROLE_ALIASES },
    typeRoles: [...UI_DRIVER_TYPE_ROLES], toggleRoles: [...UI_DRIVER_TOGGLE_ROLES], pickRoles: [...UI_DRIVER_PICK_ROLES],
    guardScopes: [...UI_DRIVER_GUARD_SCOPES], guardButtons: [...UI_DRIVER_GUARD_BUTTONS], destructiveWords: [...UI_DRIVER_DESTRUCTIVE_WORDS],
    findLimit: UI_DRIVER_FIND_LIMIT, findMax: UI_DRIVER_FIND_MAX, nearestMax: UI_DRIVER_NEAREST_MAX, nearestMin: UI_DRIVER_NEAREST_MIN,
  };
}
