/**
 * desktop-titlebar@1: the banner that is a window's title bar (Brett, Dec 31 2026, voice: it stays an asset, it is not
 * static, and "I can put whatever information in it I want per app.").
 *
 * Every app and every plugin opened on the desktop gets ONE bar: a banner that is also the window's title bar. This
 * file is the one shared piece every window is drawn with, so no app builds its own:
 *
 *   the asset     `title-bar` (framework/assets/title-bar/default.json; an app names another one in its manifest):
 *                 what an app that says nothing gets, each kind's priority, the clock, what happens to what does not fit.
 *   the manifest  "titleBar": { "asset"?, "left": [...], "middle": [...], "right": [...], "looksOnly"?: ["account","gear"] }
 *                 Piece kinds: logo-name, title, badge, count, progress, clock, search, button, menu, widget (any
 *                 banner widget the framework has), account, gear. Each piece has a priority (1 to 9; low leaves first).
 *   the person    their own edits, per app: add, take off, show, hide, reorder, and back to the app's own
 *                 (`TitleBarEdit`, `mergeTitleBarEdits`, `withoutTitleBarEdits`).
 *   the skin      height, fill, where the name sits and the window buttons come from the skin's title bar and window
 *                 buttons parts (desk-skin@1, core/engines/desk-skin.mjs); nothing here is a colour or a size of its own.
 *
 *   `titleBarModel(input)`   manifest + the person's edits + the skin's parts + the window's width -> what sits in
 *                            which slot, at what size, what went into the More menu, and where each piece is.
 *   `drawTitleBar(doc, m, on)`   draws it once, from the framework's own controls (fx-iconbtn, fx-btn, fx-chip, fx-input).
 *   `updateTitleBar(bar, m)`     patches it in place: a value that changed is written into the node that shows it; a
 *                                node is never made again while its piece stays, so an open menu stays open and the
 *                                cursor stays in the search box.
 *   `windowTitleText(...)`       the window's current title (app or plugin name + the changing title), for a tab's name.
 *
 * The window's own buttons (Close, Minimize, Maximize) are never one of the pieces: they are placed first, on the side
 * the person picked, and everything else shrinks, then goes into the More menu by priority, in the room that is left.
 *
 * Pure but for the two functions that touch a document, and those take the document they are given (a page's own, or
 * a stand-in in a test). Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { formatClock, type ClockParts } from './engines/banner';
import { BANNER_WIDGET_PRIORITY, BANNER_WIDGET_WIDTH, bannerWidgetView, overflowWidgets, type BannerWidgetHint } from './engines/bannerwidgets';
import { deskSkinParts } from './engines/desk-skin.mjs';

export const TITLE_BAR_FRAME = 'desktop-titlebar@1';
/** The asset type (framework/schemas/asset-types.amberx.json) and the asset an app gets when it names none. */
export const TITLE_BAR_TYPE = 'title-bar';
export const TITLE_BAR_DEFAULT_ASSET = 'default';
/** Its map in the map of maps (defined with the shell's own maps, core/engines/console-assets.mjs). */
export const TITLE_BAR_MAP = Object.freeze({ id: TITLE_BAR_TYPE, label: 'Title bar', plural: 'Title bars', assetTypes: Object.freeze([TITLE_BAR_TYPE]) });
export const TITLE_BAR_SLOTS = ['left', 'middle', 'right'] as const;
export type TitleBarSlot = typeof TITLE_BAR_SLOTS[number];
export const TITLE_BAR_KINDS = ['logo-name', 'title', 'badge', 'count', 'progress', 'clock', 'search', 'button', 'menu', 'widget', 'account', 'gear'] as const;
export type TitleBarKind = typeof TITLE_BAR_KINDS[number];
/** The two an app may say are only for looks. */
export const TITLE_BAR_LOOKS_ONLY = ['account', 'gear'] as const;
export const TITLE_BAR_TONES = ['neutral', 'success', 'warning', 'danger', 'accent'] as const;
export type TitleBarTone = typeof TITLE_BAR_TONES[number];
export const TITLE_BAR_OVERFLOWS = ['menu', 'hide'] as const;
export const TITLE_BAR_BUTTON_SIDES = ['person', 'left', 'right'] as const;
export const WINDOW_BUTTONS = ['close', 'minimize', 'maximize'] as const;
export type WindowButton = typeof WINDOW_BUTTONS[number];
/** A window narrower than this is a phone's: a button is never under a finger's size there. */
export const TITLE_BAR_PHONE_BELOW = 600;
export const TITLE_BAR_LIMITS = Object.freeze({ pieces: 24, edits: 100, id: 40, label: 80, text: 200, items: 32, tapPx: 44 });
/** Where the person's own edits are kept (one row per person in the shell's own part of the store on axHub; a later step stores them). */
export const TITLE_BAR_EDITS_DOC = 'title-bar-edits';
export const TITLE_BAR_MORE = 'more';

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const has = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/* ------------------------------------------------------------------ what an app says */

export interface TitleBarMenuItem { id: string; label: string; command?: string; args?: Record<string, unknown>; icon?: string; hint?: string; separator?: boolean }

/** One piece as an app (or the person) writes it: a kind's name alone, or the kind with what it shows. */
export interface TitleBarPieceSpec {
  kind: TitleBarKind;
  /** its own id in this bar (default: its kind); values and edits name it */
  id?: string;
  /** 1 to 9; low numbers shrink and leave the bar first (default: the asset's for its kind) */
  priority?: number;
  /** its name: what a button says, what a count counts, what a screen reader and the More menu call it */
  label?: string;
  icon?: string;
  /** what it shows until the app sends a value (a title's words, a badge's word, a count, a progress from 0 to max) */
  value?: unknown;
  tone?: TitleBarTone;
  max?: number;
  /** the command a press runs (button, search: what is typed is `args.text`; count and badge may have one) */
  command?: string;
  args?: Record<string, unknown>;
  /** a menu's items */
  items?: TitleBarMenuItem[];
  placeholder?: string;
  /** widget: the banner widget it is (`type:id` of an attachable asset) and its hint (size, show) */
  widget?: string;
  hint?: BannerWidgetHint;
  /** clock */
  format?: '12h' | '24h';
  seconds?: boolean;
  date?: 'none' | 'short' | 'weekday';
}
export type TitleBarPieceInput = TitleBarKind | TitleBarPieceSpec;

/** The manifest field, exactly as an app or a plugin writes it. */
export interface TitleBarManifest {
  asset?: string;
  left?: TitleBarPieceInput[];
  middle?: TitleBarPieceInput[];
  right?: TitleBarPieceInput[];
  looksOnly?: Array<typeof TITLE_BAR_LOOKS_ONLY[number]>;
}

/** The data of a `title-bar` asset. */
export interface TitleBarAssetData {
  slots: Partial<Record<TitleBarSlot, TitleBarPieceInput[]>>;
  priority?: Partial<Record<TitleBarKind, number>>;
  clock?: { format?: '12h' | '24h'; seconds?: boolean; date?: 'none' | 'short' | 'weekday' };
  /** what does not fit goes into the More menu, or is left out */
  overflow?: typeof TITLE_BAR_OVERFLOWS[number];
  /** the side of the window's own buttons: the person's pick, or always one side */
  windowButtons?: typeof TITLE_BAR_BUTTON_SIDES[number];
  moreLabel?: string;
}

/** What the framework's own default asset says (framework/assets/title-bar/default.json is checked against it). */
export const TITLE_BAR_DEFAULT: Readonly<Required<TitleBarAssetData>> = Object.freeze({
  slots: Object.freeze({ left: Object.freeze(['logo-name']) as never, middle: Object.freeze([]) as never, right: Object.freeze(['clock', 'account', 'gear']) as never }),
  priority: Object.freeze({ 'logo-name': 9, title: 8, gear: 7, account: 6, button: 5, menu: 5, widget: 5, search: 4, badge: 4, count: 4, progress: 3, clock: 2 }),
  clock: Object.freeze({ format: '24h', seconds: false, date: 'none' }),
  overflow: 'menu',
  windowButtons: 'person',
  moreLabel: 'More',
});

/** A piece with every field settled. */
export interface TitleBarPiece extends Omit<TitleBarPieceSpec, 'id' | 'priority'> {
  id: string;
  priority: number;
  /** drawn, but a press does nothing (the app said so) */
  looksOnly?: boolean;
  /** the person hid it (it stays in their list, greyed) */
  hidden?: boolean;
  /** `app` = the app's own, `asset` = what an app that says nothing gets, `person` = the person added it, `host` = the window's (pin, back to the desktop) */
  from: 'app' | 'asset' | 'person' | 'host';
}
export type TitleBarLayout = Record<TitleBarSlot, TitleBarPiece[]>;

const priorityOf = (kind: TitleBarKind, asset: TitleBarAssetData | null | undefined) => {
  const p = asset?.priority?.[kind];
  return clamp(Math.round(num(p) ? p : TITLE_BAR_DEFAULT.priority[kind] ?? BANNER_WIDGET_PRIORITY.default), BANNER_WIDGET_PRIORITY.min, BANNER_WIDGET_PRIORITY.max);
};

/** One piece as written -> a piece, or null when it is not one (an unknown kind, a broken id). */
export function normalizeTitleBarPiece(raw: unknown, from: TitleBarPiece['from'], asset?: TitleBarAssetData | null): TitleBarPiece | null {
  const r: Record<string, unknown> | null = typeof raw === 'string' ? { kind: raw } : isObj(raw) ? raw : null;
  if (!r || !has(TITLE_BAR_KINDS, r.kind)) return null;
  const kind = r.kind;
  const id = r.id === undefined ? kind : r.id;
  if (typeof id !== 'string' || !ID.test(id) || id === TITLE_BAR_MORE || has(WINDOW_BUTTONS, id)) return null;
  const out: TitleBarPiece = { kind, id, priority: num(r.priority) ? clamp(Math.round(r.priority), BANNER_WIDGET_PRIORITY.min, BANNER_WIDGET_PRIORITY.max) : priorityOf(kind, asset), from };
  const label = str(r.label, TITLE_BAR_LIMITS.label); if (label) out.label = label;
  const icon = str(r.icon, TITLE_BAR_LIMITS.id); if (icon) out.icon = icon;
  if (r.value !== undefined && r.value !== null) out.value = r.value;
  if (has(TITLE_BAR_TONES, r.tone)) out.tone = r.tone;
  if (num(r.max) && r.max > 0) out.max = r.max;
  const command = str(r.command, TITLE_BAR_LIMITS.text); if (command) out.command = command;
  if (isObj(r.args)) out.args = { ...r.args };
  if (Array.isArray(r.items)) {
    out.items = r.items.filter(isObj).slice(0, TITLE_BAR_LIMITS.items).flatMap((i, n): TitleBarMenuItem[] => {
      if (i.separator === true) return [{ id: typeof i.id === 'string' ? i.id : `sep-${n}`, label: '', separator: true }];
      const l = str(i.label, TITLE_BAR_LIMITS.label);
      if (!l || typeof i.id !== 'string' || !i.id) return [];
      return [{ id: i.id, label: l, ...(str(i.command, 200) ? { command: str(i.command, 200) } : {}), ...(isObj(i.args) ? { args: { ...i.args } } : {}), ...(str(i.icon, 40) ? { icon: str(i.icon, 40) } : {}), ...(str(i.hint, 200) ? { hint: str(i.hint, 200) } : {}) }];
    });
  }
  const placeholder = str(r.placeholder, TITLE_BAR_LIMITS.label); if (placeholder) out.placeholder = placeholder;
  const widget = str(r.widget, 130); if (widget) out.widget = widget;
  if (isObj(r.hint)) out.hint = r.hint as BannerWidgetHint;
  if (r.format === '12h' || r.format === '24h') out.format = r.format;
  if (typeof r.seconds === 'boolean') out.seconds = r.seconds;
  if (r.date === 'none' || r.date === 'short' || r.date === 'weekday') out.date = r.date;
  return out;
}

/** What is wrong with a piece as written, in plain words. */
function pieceErrors(raw: unknown, at: string): string[] {
  const r: Record<string, unknown> | null = typeof raw === 'string' ? { kind: raw } : isObj(raw) ? raw : null;
  if (!r) return [`${at} is not a piece: a kind's name, or { kind, ... }`];
  if (!has(TITLE_BAR_KINDS, r.kind)) return [`${at}: "${String(r.kind)}" is no kind of piece (${TITLE_BAR_KINDS.join(', ')})`];
  const out: string[] = [];
  if (r.id !== undefined && (typeof r.id !== 'string' || !ID.test(r.id) || r.id === TITLE_BAR_MORE || has(WINDOW_BUTTONS, r.id))) out.push(`${at}: its id is lower case letters, digits and dashes, and not more, close, minimize or maximize`);
  if (r.priority !== undefined && !(num(r.priority) && r.priority >= BANNER_WIDGET_PRIORITY.min && r.priority <= BANNER_WIDGET_PRIORITY.max)) out.push(`${at}: its priority is a number from ${BANNER_WIDGET_PRIORITY.min} to ${BANNER_WIDGET_PRIORITY.max}`);
  if (r.kind === 'button' && !str(r.command, 200)) out.push(`${at}: a button names the command it runs`);
  if (r.kind === 'button' && !str(r.label, 80)) out.push(`${at}: a button has a label (what it is called, by voice too)`);
  if (r.kind === 'menu' && !(Array.isArray(r.items) && r.items.length > 0)) out.push(`${at}: a menu lists its items`);
  if (r.kind === 'menu' && !str(r.label, 80)) out.push(`${at}: a menu has a label`);
  if (r.kind === 'widget' && !/^[a-z0-9-]{1,40}:[A-Za-z0-9._-]{1,80}$/.test(String(r.widget ?? ''))) out.push(`${at}: a widget names the banner widget it is, as type:id`);
  if (r.kind === 'search' && !str(r.command, 200)) out.push(`${at}: a search box names the command that gets what is typed`);
  if (r.tone !== undefined && !has(TITLE_BAR_TONES, r.tone)) out.push(`${at}: its tone is one of ${TITLE_BAR_TONES.join(', ')}`);
  return out;
}

function slotErrors(slots: Record<string, unknown>, at: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let n = 0;
  for (const s of TITLE_BAR_SLOTS) {
    const list = slots[s];
    if (list === undefined) continue;
    if (!Array.isArray(list)) { out.push(`${at}.${s} is a list of pieces`); continue; }
    list.forEach((raw, i) => {
      n += 1;
      const errs = pieceErrors(raw, `${at}.${s}[${i}]`);
      out.push(...errs);
      if (errs.length) return;
      const id = typeof raw === 'string' ? raw : (raw as { id?: string; kind: string }).id ?? (raw as { kind: string }).kind;
      if (seen.has(id)) out.push(`${at}.${s}[${i}]: "${id}" is in the bar twice: give the second one an id of its own`);
      seen.add(id);
    });
  }
  if (n > TITLE_BAR_LIMITS.pieces) out.push(`${at} holds ${n} pieces, more than ${TITLE_BAR_LIMITS.pieces}`);
  return out;
}

/** What is wrong with an app's `titleBar` (empty = it is fine; none at all is fine too: the app gets the asset's own). */
export function titleBarManifestErrors(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!isObj(raw)) return ['titleBar is { asset?, left?, middle?, right?, looksOnly? }'];
  const out: string[] = [];
  for (const k of Object.keys(raw)) if (!['asset', 'looksOnly', ...TITLE_BAR_SLOTS].includes(k)) out.push(`titleBar.${k} is no field of a title bar (asset, left, middle, right, looksOnly)`);
  if (raw.asset !== undefined && (typeof raw.asset !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(raw.asset))) out.push('titleBar.asset is the id of a title-bar asset');
  if (raw.looksOnly !== undefined && !(Array.isArray(raw.looksOnly) && raw.looksOnly.every((k) => has(TITLE_BAR_LOOKS_ONLY, k)))) out.push(`titleBar.looksOnly lists ${TITLE_BAR_LOOKS_ONLY.join(' or ')} only`);
  out.push(...slotErrors(raw, 'titleBar'));
  return out;
}

/** What is wrong with a `title-bar` asset's data (the build engine checks the envelope, the required fields and the choices). */
export function titleBarAssetErrors(data: unknown): string[] {
  if (!isObj(data)) return ['data is an object'];
  const out: string[] = [];
  if (!isObj(data.slots)) out.push('data.slots is { left, middle, right }: what an app that says nothing gets');
  else {
    for (const k of Object.keys(data.slots)) if (!has(TITLE_BAR_SLOTS, k)) out.push(`data.slots.${k} is no slot (${TITLE_BAR_SLOTS.join(', ')})`);
    out.push(...slotErrors(data.slots, 'data.slots'));
  }
  if (data.priority !== undefined) {
    if (!isObj(data.priority)) out.push('data.priority maps a kind of piece to a number from 1 to 9');
    else for (const [k, v] of Object.entries(data.priority)) if (!has(TITLE_BAR_KINDS, k) || !(num(v) && v >= BANNER_WIDGET_PRIORITY.min && v <= BANNER_WIDGET_PRIORITY.max)) out.push(`data.priority.${k} is a kind of piece with a number from ${BANNER_WIDGET_PRIORITY.min} to ${BANNER_WIDGET_PRIORITY.max}`);
  }
  if (data.overflow !== undefined && !has(TITLE_BAR_OVERFLOWS, data.overflow)) out.push(`data.overflow is one of ${TITLE_BAR_OVERFLOWS.join(', ')}`);
  if (data.windowButtons !== undefined && !has(TITLE_BAR_BUTTON_SIDES, data.windowButtons)) out.push(`data.windowButtons is one of ${TITLE_BAR_BUTTON_SIDES.join(', ')}`);
  return out;
}

/** The asset a manifest names (the default when it names none). */
export function titleBarAssetName(manifest: { titleBar?: TitleBarManifest | null; [other: string]: unknown } | null | undefined): string {
  const a = manifest?.titleBar?.asset;
  return typeof a === 'string' && a ? a : TITLE_BAR_DEFAULT_ASSET;
}

function layoutOf(slots: Partial<Record<TitleBarSlot, unknown>>, from: TitleBarPiece['from'], asset: TitleBarAssetData | null | undefined): TitleBarLayout {
  const seen = new Set<string>();
  const out: TitleBarLayout = { left: [], middle: [], right: [] };
  for (const s of TITLE_BAR_SLOTS) {
    for (const raw of Array.isArray(slots[s]) ? (slots[s] as unknown[]) : []) {
      const p = normalizeTitleBarPiece(raw, from, asset);
      if (!p || seen.has(p.id) || seen.size >= TITLE_BAR_LIMITS.pieces) continue;
      seen.add(p.id);
      out[s].push(p);
    }
  }
  return out;
}

/**
 * The app's own bar: what its manifest puts in each slot, or, when it says nothing, what the asset gives every app
 * (its logo and name, the clock, the account icon and the gear). A slot the manifest leaves out is empty once it
 * names any slot: an app that says what goes in its bar says all of it.
 */
export function titleBarOwnLayout(titleBar: TitleBarManifest | null | undefined, asset?: TitleBarAssetData | null): TitleBarLayout {
  const says = isObj(titleBar) && TITLE_BAR_SLOTS.some((s) => Array.isArray(titleBar[s]));
  const layout = says ? layoutOf(titleBar as never, 'app', asset) : layoutOf(asset?.slots ?? TITLE_BAR_DEFAULT.slots, 'asset', asset);
  const looks = isObj(titleBar) && Array.isArray(titleBar.looksOnly) ? titleBar.looksOnly : [];
  for (const s of TITLE_BAR_SLOTS) for (const p of layout[s]) if (has(TITLE_BAR_LOOKS_ONLY, p.kind) && looks.includes(p.kind)) p.looksOnly = true;
  return layout;
}

/* ------------------------------------------------------------------ the person's own edits */

/** One change of the person's own to an app's bar. Kept in order; applied in order over the app's own. */
export type TitleBarEdit =
  | { op: 'add'; piece: TitleBarPieceInput; slot: TitleBarSlot; before?: string | null }
  /** take a piece off the bar */
  | { op: 'remove'; id: string }
  | { op: 'hide'; id: string }
  | { op: 'show'; id: string }
  /** reorder: into a slot (its own when left out), before another piece (at the end when left out) */
  | { op: 'move'; id: string; slot?: TitleBarSlot; before?: string | null };
/** Every app's edits of one person: app or plugin id -> its edits. An app with none is on its own bar. */
export type TitleBarEdits = Record<string, TitleBarEdit[]>;

/** The edits as kept, with only the ones that are edits. */
export function normalizeTitleBarEditList(raw: unknown): TitleBarEdit[] {
  const out: TitleBarEdit[] = [];
  for (const e of Array.isArray(raw) ? raw : []) {
    if (out.length >= TITLE_BAR_LIMITS.edits || !isObj(e)) continue;
    const before = typeof e.before === 'string' && ID.test(e.before) ? { before: e.before } : {};
    if (e.op === 'add' && has(TITLE_BAR_SLOTS, e.slot) && normalizeTitleBarPiece(e.piece, 'person')) out.push({ op: 'add', piece: e.piece as TitleBarPieceInput, slot: e.slot, ...before });
    else if ((e.op === 'remove' || e.op === 'hide' || e.op === 'show') && typeof e.id === 'string' && ID.test(e.id)) out.push({ op: e.op, id: e.id });
    else if (e.op === 'move' && typeof e.id === 'string' && ID.test(e.id)) out.push({ op: 'move', id: e.id, ...(has(TITLE_BAR_SLOTS, e.slot) ? { slot: e.slot } : {}), ...before });
  }
  return out;
}
export function normalizeTitleBarEdits(raw: unknown): TitleBarEdits {
  const out: TitleBarEdits = {};
  if (!isObj(raw)) return out;
  for (const [app, list] of Object.entries(raw)) {
    if (!ID.test(app)) continue;
    const edits = normalizeTitleBarEditList(list);
    if (edits.length) out[app] = edits;
  }
  return out;
}

const whereIs = (layout: TitleBarLayout, id: string): [TitleBarSlot, number] | null => {
  for (const s of TITLE_BAR_SLOTS) { const i = layout[s].findIndex((p) => p.id === id); if (i >= 0) return [s, i]; }
  return null;
};
const putIn = (list: TitleBarPiece[], piece: TitleBarPiece, before?: string | null) => {
  const i = before ? list.findIndex((p) => p.id === before) : -1;
  if (i >= 0) list.splice(i, 0, piece); else list.push(piece);
};

/**
 * The app's own bar with the person's edits over it. An edit that names a piece the app no longer has does nothing
 * (the app changed; the rest of their edits still hold). The app's own layout is never changed: no edits = it back.
 */
export function mergeTitleBarEdits(own: TitleBarLayout, edits: readonly TitleBarEdit[] | null | undefined, asset?: TitleBarAssetData | null): TitleBarLayout {
  const out: TitleBarLayout = { left: own.left.map((p) => ({ ...p })), middle: own.middle.map((p) => ({ ...p })), right: own.right.map((p) => ({ ...p })) };
  for (const e of edits ?? []) {
    if (e.op === 'add') {
      const p = normalizeTitleBarPiece(e.piece, 'person', asset);
      if (!p || whereIs(out, p.id) || TITLE_BAR_SLOTS.reduce((n, s) => n + out[s].length, 0) >= TITLE_BAR_LIMITS.pieces) continue;
      putIn(out[e.slot], p, e.before);
      continue;
    }
    const at = whereIs(out, e.id);
    if (!at) continue;
    const [slot, i] = at;
    if (e.op === 'remove') out[slot].splice(i, 1);
    else if (e.op === 'hide') out[slot][i]!.hidden = true;
    else if (e.op === 'show') delete out[slot][i]!.hidden;
    else if (e.op === 'move') {
      if (e.before === e.id) continue;
      const [p] = out[slot].splice(i, 1);
      putIn(out[e.slot ?? slot], p!, e.before);
    }
  }
  return out;
}

/** One more edit of an app's bar (a show after a hide of the same piece, or the other way, replaces it). */
export function withTitleBarEdit(all: TitleBarEdits, app: string, edit: TitleBarEdit): TitleBarEdits {
  const [clean] = normalizeTitleBarEditList([edit]);
  if (!clean || !ID.test(app)) return { ...all };
  const list = [...(all[app] ?? [])];
  const last = list[list.length - 1];
  // a show right after the hide of the same piece takes the hide back (and the other way round replaces it)
  if (last && (clean.op === 'show' || clean.op === 'hide') && (last.op === 'show' || last.op === 'hide') && last.id === clean.id) {
    list.pop();
    if (last.op === 'hide' && clean.op === 'show') return list.length ? { ...all, [app]: list } : withoutTitleBarEdits(all, app);
  }
  return { ...all, [app]: [...list, clean].slice(-TITLE_BAR_LIMITS.edits) };
}
/** Back to the app's own: the person's edits of that app are gone (the others' stay). */
export function withoutTitleBarEdits(all: TitleBarEdits, app: string): TitleBarEdits {
  const out = { ...all };
  delete out[app];
  return out;
}
/** Has the person changed this app's bar? (the Back to the app's own button shows only then) */
export const titleBarEdited = (all: TitleBarEdits | null | undefined, app: string): boolean => (all?.[app]?.length ?? 0) > 0;

/* ------------------------------------------------------------------ the skin's part */

export interface TitleBarSkin {
  height: 'standard' | 'compact' | 'tall';
  fill: string;
  /** where the name sits: at the start, or in the middle of the bar */
  name: 'start' | 'center';
  weight: string; divider: string; inactive: string; font: string; case: string;
  /** the window buttons: their shape and what a hover does */
  buttons: { shape: string; hover: string };
}
/** How tall a bar is under each height, as a multiple of a control (the same numbers the skin's title scale token carries). */
export const TITLE_BAR_HEIGHT_SCALE: Readonly<Record<TitleBarSkin['height'], number>> = Object.freeze({ standard: 1, compact: 0.85, tall: 1.25 });

/** What the skin says about the title bar and the window buttons (a part it leaves out is the framework's own). */
export function titleBarSkin(skin: unknown): TitleBarSkin {
  const { parts } = deskSkinParts(skin as never);
  const t = parts.titlebar!;
  const b = parts.buttons!;
  return { height: t.height as TitleBarSkin['height'], fill: t.fill!, name: t.name as TitleBarSkin['name'], weight: t.weight!, divider: t.divider!, inactive: t.inactive!, font: t.font!, case: t.case!, buttons: { shape: b.shape!, hover: b.hover! } };
}

/* ------------------------------------------------------------------ live values */

/** What an app sends for a piece while its window is open: the words, the number, or the fields that changed. */
export type TitleBarValue = string | number | null | {
  text?: string; label?: string; tone?: TitleBarTone; value?: number; max?: number;
  pressed?: boolean; disabled?: boolean; icon?: string; items?: TitleBarMenuItem[]; hidden?: boolean;
};
export type TitleBarValues = Record<string, TitleBarValue | undefined>;

export interface TitleBarAction { command: string; args?: Record<string, unknown>; label?: string; pressed?: boolean }

/** What a placed piece shows right now. */
export interface TitleBarShown {
  /** the words on it (a title, a badge's word, a count as words, a clock's time, "42%") */
  text: string;
  /** what a screen reader, a tooltip and the More menu call it */
  label: string;
  icon?: string;
  tone?: TitleBarTone;
  /** progress: 0 to 100 */
  percent?: number;
  count?: number;
  pressed?: boolean;
  disabled?: boolean;
  placeholder?: string;
  items?: TitleBarMenuItem[];
  command?: string;
  args?: Record<string, unknown>;
}
export interface TitleBarPlaced extends TitleBarShown {
  id: string;
  kind: TitleBarKind;
  slot: TitleBarSlot;
  priority: number;
  /** `full`, or `compact` (its small form: a logo without its name, an icon without its words) */
  size: 'full' | 'compact';
  looksOnly: boolean;
  from: TitleBarPiece['from'];
  /** console-control@1 address */
  address: string;
  /** where it is on the bar, in px from the bar's left edge */
  x: number;
  width: number;
  widget?: string;
}
export interface TitleBarWindowButton { id: WindowButton; label: string; title: string; command?: string; args?: Record<string, unknown>; pressed?: boolean; address: string; x: number; width: number }

/** The sizes a bar is worked out with, in px (a page hands in what its look comes to; these are the framework's at the default look). */
export interface TitleBarMetrics {
  /** a control's height and an icon button's width */
  control: number;
  /** the average width of a letter of the bar */
  char: number;
  gap: number;
  /** the bar's own padding at each end */
  pad: number;
  /** the theme's space token (a banner widget's width cap is counted in it) */
  space: number;
}
export const TITLE_BAR_METRICS: Readonly<TitleBarMetrics> = Object.freeze({ control: 28, char: 7.5, gap: 8, pad: 8, space: 4 });

export interface TitleBarInput {
  /** the app or the plugin the window shows: its id, its name, its logo or icon, and its manifest's `titleBar` */
  app: { id: string; name: string; icon?: string; logo?: string; titleBar?: TitleBarManifest | null };
  /** the data of the title-bar asset the app names (none = the framework's own default) */
  asset?: TitleBarAssetData | null;
  /** the person's own edits of this app's bar */
  edits?: readonly TitleBarEdit[] | null;
  /** the skin being worn (asset@1 skin, or null: the framework's own) */
  skin?: unknown;
  window: {
    width: number;
    /** console-control@1 address of the window */
    address?: string;
    /** `window` (default), a `tab`, or a `dialog`: a dialog is only closed, a tab is not made bigger */
    placement?: 'window' | 'tab' | 'dialog';
    maximized?: boolean;
    /** it fills the whole screen: the same bar, window buttons included */
    fullScreen?: boolean;
    /** the page is a phone's (the page knows); left out = a window under TITLE_BAR_PHONE_BELOW px wide is taken for one */
    phone?: boolean;
    focused?: boolean;
  };
  /** the side the person picked for the window's own buttons (desktop-look@1) */
  buttons?: 'left' | 'right';
  /** live values, by piece id */
  values?: TitleBarValues | null;
  /** the time the clock shows (the page fills it from its own clock) */
  now?: ClockParts | null;
  /** what the window's own buttons, the gear and the account icon run; a piece with nothing to run is not drawn unless it is only for looks */
  host?: {
    close?: TitleBarAction; minimize?: TitleBarAction; maximize?: TitleBarAction; gear?: TitleBarAction; account?: TitleBarAction;
    /** the buttons a title bar has today that work (pin, back to the desktop): they go last on the right */
    extras?: TitleBarPieceInput[];
  } | null;
  metrics?: Partial<TitleBarMetrics> | null;
}

export interface TitleBarModel {
  $axf: typeof TITLE_BAR_FRAME;
  app: string;
  asset: string;
  /** the app's or plugin's name */
  name: string;
  /** the window's current title: the name, and the changing title after it when there is one */
  title: string;
  width: number;
  /** the bar's height in px under the skin's height and the metrics */
  height: number;
  phone: boolean;
  fullScreen: boolean;
  focused: boolean;
  /** the side the window's own buttons are on */
  side: 'left' | 'right';
  skin: TitleBarSkin;
  slots: Record<TitleBarSlot, TitleBarPlaced[]>;
  /** what did not fit, in the More menu, the one that left last first */
  more: TitleBarPlaced[];
  /** the More button, when anything is in its menu */
  moreButton: { label: string; address: string; x: number; width: number } | null;
  /** taken off for good at this width (only-for-looks pieces, or everything when the asset says `hide`) */
  dropped: string[];
  /** hidden by the person */
  hidden: string[];
  /** the window's own buttons, in the order they are drawn (Close is always the one in the corner) */
  windowButtons: TitleBarWindowButton[];
  logo: { icon?: string; logo?: string };
}

const KIND_LABEL: Readonly<Record<TitleBarKind, string>> = Object.freeze({ 'logo-name': 'App', title: 'Title', badge: 'Status', count: 'Count', progress: 'Progress', clock: 'Clock', search: 'Search', button: 'Button', menu: 'Menu', widget: 'Widget', account: 'Account', gear: 'Settings' });
const KIND_ICON: Readonly<Partial<Record<TitleBarKind, string>>> = Object.freeze({ search: 'search', menu: 'menu', account: 'user', gear: 'settings' });

/** The clock's time of a moment, in the clock's own place (the page's time zone). */
export function titleBarClockParts(d: Date): ClockParts {
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), weekday: d.getDay(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() };
}

function shownOf(p: TitleBarPiece, input: TitleBarInput, asset: TitleBarAssetData): TitleBarShown {
  const raw = input.values?.[p.id];
  const v: Record<string, unknown> = isObj(raw) ? raw : {};
  const plain = typeof raw === 'string' || typeof raw === 'number' ? raw : undefined;
  const base = isObj(p.value) ? p.value : {};
  const first = plain ?? v.text ?? v.value ?? (isObj(p.value) ? base.text ?? base.value : p.value);
  const label = str(v.label, TITLE_BAR_LIMITS.label) ?? p.label ?? KIND_LABEL[p.kind];
  const text = (x: unknown) => (typeof x === 'string' ? x.slice(0, TITLE_BAR_LIMITS.text) : num(x) ? String(x) : '');
  const out: TitleBarShown = { text: '', label };
  const icon = str(v.icon, 40) ?? p.icon ?? KIND_ICON[p.kind]; if (icon) out.icon = icon;
  if (p.command) { out.command = p.command; if (p.args) out.args = p.args; }
  if (v.disabled === true) out.disabled = true;
  switch (p.kind) {
    case 'logo-name': out.text = input.app.name; out.label = input.app.name; break;
    case 'title': out.text = text(first); break;
    case 'badge': {
      out.text = text(first) || label;
      out.tone = has(TITLE_BAR_TONES, v.tone) ? v.tone : p.tone ?? 'neutral';
      // a status is a word as well as a colour: its name and its word are both said
      out.label = p.label && p.label !== out.text ? `${p.label}: ${out.text}` : out.text;
      break;
    }
    case 'count': {
      const n = num(first) ? Math.max(0, Math.floor(first)) : Number.parseInt(text(first), 10) || 0;
      out.count = n; out.text = n > 999 ? '999+' : String(n); out.label = `${n} ${label}`;
      break;
    }
    case 'progress': {
      const max = num(v.max) && v.max > 0 ? v.max : p.max ?? 100;
      const n = num(first) ? first : Number.parseFloat(text(first)) || 0;
      out.percent = Math.round(clamp(n / max, 0, 1) * 100);
      out.text = `${out.percent}%`; out.label = `${label}: ${out.text}`;
      break;
    }
    case 'clock': {
      const c = { format: p.format ?? asset.clock?.format ?? '24h', seconds: p.seconds ?? asset.clock?.seconds ?? false, date: p.date ?? asset.clock?.date ?? 'none' } as const;
      out.text = input.now ? formatClock(c, input.now) : '';
      out.label = out.text ? `${label}: ${out.text}` : label;
      break;
    }
    case 'search': out.text = typeof first === 'string' ? first : ''; out.placeholder = p.placeholder ?? label; break;
    case 'button': out.text = label; if (typeof v.pressed === 'boolean') out.pressed = v.pressed; break;
    case 'menu': out.text = label; out.items = Array.isArray(v.items) ? (normalizeTitleBarPiece({ kind: 'menu', items: v.items }, 'app')?.items ?? []) : p.items ?? []; break;
    case 'widget': out.text = text(first); break;
    case 'account': case 'gear': {
      const a = p.kind === 'gear' ? input.host?.gear : input.host?.account;
      if (a && !p.looksOnly) { out.command = a.command; if (a.args) out.args = a.args; if (a.label) out.label = a.label; if (typeof a.pressed === 'boolean') out.pressed = a.pressed; }
      break;
    }
  }
  return out;
}

interface Sized { full: number; compact: number; min: number }
/** How much room a piece takes: whole, in its small form, and the least a title can be squeezed to. */
function sizeOf(p: TitleBarPiece, s: TitleBarShown, m: TitleBarMetrics): Sized {
  const chars = (t: string, cap: number) => Math.min(cap, t.length) * m.char;
  const chip = (t: string, cap: number) => chars(t, cap) + m.gap * 2;
  const withIcon = (t: string, cap: number) => (s.icon ? m.control : m.gap) + chars(t, cap) + m.gap;
  switch (p.kind) {
    case 'logo-name': { const full = m.control + m.gap + chars(s.text, 28); return { full, compact: m.control, min: full }; }
    case 'title': { const full = Math.max(chars(s.text, 48), m.char * 3); return { full, compact: Math.min(full, m.char * 6), min: Math.min(full, m.char * 6) }; }
    case 'badge': { const full = chip(s.text, 24); return { full, compact: Math.min(full, chip(s.text, 8)), min: full }; }
    case 'count': { const full = chip(s.text, 6); return { full, compact: full, min: full }; }
    case 'progress': { const full = m.control * 3 + m.gap + m.char * 4; return { full, compact: m.char * 4 + m.gap, min: full }; }
    case 'clock': { const full = Math.max(chars(s.text, 24), m.char * 5) + m.gap; return { full, compact: full, min: full }; }
    case 'search': { const full = Math.max(m.control * 5, m.char * 20); return { full, compact: m.control, min: full }; }
    case 'button': case 'menu': { const full = withIcon(s.text, 20); return { full, compact: s.icon ? m.control : full, min: full }; }
    case 'widget': {
      const view = bannerWidgetView(String(p.widget ?? '').split(':')[0] ?? '', p.hint, null);
      const cap = view.cap && view.cap.unit === 'space' ? view.cap.n * m.space : view.cap && view.cap.unit === 'px' ? view.cap.n : (BANNER_WIDGET_WIDTH.normal ?? 52) * m.space;
      const full = view.size === 'icon' ? m.control : Math.min(cap, m.control + m.gap + Math.max(chars(s.text, 24), m.char * 6));
      return { full, compact: m.control, min: full };
    }
    default: return { full: m.control, compact: m.control, min: m.control };
  }
}

const WINDOW_BUTTON_WORDS: Readonly<Record<WindowButton, readonly [string, string]>> = Object.freeze({ close: ['Close', 'Close'], minimize: ['Minimize', 'Minimize'], maximize: ['Maximize', 'Maximize'] });

/**
 * The bar of one window: what sits in which slot. Everything is worked out from what is handed in; nothing is read
 * from a page. The same input gives the same bar.
 */
export function titleBarModel(input: TitleBarInput): TitleBarModel {
  const asset: TitleBarAssetData = input.asset && isObj(input.asset.slots) ? input.asset : TITLE_BAR_DEFAULT;
  const skin = titleBarSkin(input.skin);
  const width = Math.max(0, Math.round(num(input.window.width) ? input.window.width : 0));
  const phone = typeof input.window.phone === 'boolean' ? input.window.phone : width > 0 && width < TITLE_BAR_PHONE_BELOW;
  const base: TitleBarMetrics = { ...TITLE_BAR_METRICS, ...(input.metrics ?? {}) };
  // the skin's height scales the bar; on a phone a control is never under a finger's size
  const scaled = base.control * TITLE_BAR_HEIGHT_SCALE[skin.height];
  const m: TitleBarMetrics = { ...base, control: phone ? Math.max(scaled, TITLE_BAR_LIMITS.tapPx) : scaled };
  const address = input.window.address ?? `window:${input.app.id}`;
  const placement = input.window.placement ?? 'window';

  /* -- the pieces: the app's own, the person's edits over them, the window's own extras last on the right -- */
  const layout = mergeTitleBarEdits(titleBarOwnLayout(input.app.titleBar, asset), input.edits, asset);
  const taken = new Set(TITLE_BAR_SLOTS.flatMap((s) => layout[s].map((p) => p.id)));
  for (const raw of input.host?.extras ?? []) {
    const p = normalizeTitleBarPiece(raw, 'host', asset);
    if (p && !taken.has(p.id)) { taken.add(p.id); layout.right.push(p); }
  }
  // where the name sits is the skin's: in the middle, the logo and name lead the middle slot (unless the person moved them)
  const moved = new Set((input.edits ?? []).filter((e) => e.op === 'move').map((e) => (e as { id: string }).id));
  if (skin.name === 'center') {
    const i = layout.left.findIndex((p) => p.kind === 'logo-name' && !moved.has(p.id));
    if (i >= 0) layout.middle.unshift(...layout.left.splice(i, 1));
  }

  const hidden: string[] = [];
  const dropped: string[] = [];
  interface Row { p: TitleBarPiece; slot: TitleBarSlot; s: TitleBarShown; z: Sized; size: 'full' | 'compact'; w: number }
  const rows: Row[] = [];
  for (const slot of TITLE_BAR_SLOTS) {
    for (const p of layout[slot]) {
      const live = input.values?.[p.id];
      if (p.hidden || (isObj(live) && live.hidden === true)) { hidden.push(p.id); continue; }
      const s = shownOf(p, input, asset);
      // nothing dead on the bar: a gear or an account icon with nothing to run is drawn only when it is only for looks
      if ((p.kind === 'gear' || p.kind === 'account') && !p.looksOnly && !s.command) continue;
      // a title with no words yet takes no room
      if (p.kind === 'title' && !s.text) continue;
      const z = sizeOf(p, s, m);
      rows.push({ p, slot, s, z, size: 'full', w: z.full });
    }
  }
  const changing = TITLE_BAR_SLOTS.flatMap((s) => layout[s]).filter((p) => p.kind === 'title').map((p) => shownOf(p, input, asset).text).find((t) => t) ?? '';

  /* -- the window's own buttons: placed first, never one of the pieces -- */
  const side: 'left' | 'right' = asset.windowButtons === 'left' || asset.windowButtons === 'right' ? asset.windowButtons : input.buttons === 'right' ? 'right' : 'left';
  const wants: WindowButton[] = placement === 'dialog' ? ['close'] : placement === 'tab' ? ['close', 'minimize'] : ['close', 'minimize', 'maximize'];
  const big = input.window.maximized === true || input.window.fullScreen === true;
  const fromCorner = wants.map((id): Omit<TitleBarWindowButton, 'x' | 'width'> => {
    const a = input.host?.[id];
    const words = id === 'maximize' && big ? (['Restore', 'Restore'] as const) : WINDOW_BUTTON_WORDS[id];
    return { id, label: a?.label ?? `${words[0]} ${input.app.name}`, title: words[1], ...(a ? { command: a.command, ...(a.args ? { args: a.args } : {}) } : {}), ...(id === 'maximize' ? { pressed: big } : {}), address: `${address}/button:${id}` };
  });
  const wbGap = m.gap;
  const wbWidth = fromCorner.length * m.control + wbGap * Math.max(0, fromCorner.length - 1);

  /* -- fitting: everything whole; then the title is squeezed; then small forms, low priority first; then the More menu -- */
  const avail = Math.max(0, width - m.pad * 2 - wbWidth - m.gap);
  const total = () => rows.reduce((n, r) => n + r.w, 0) + m.gap * Math.max(0, rows.length - 1);
  if (width > 0 && total() > avail) {
    for (const r of rows.filter((x) => x.p.kind === 'title')) { const over = total() - avail; if (over > 0) r.w = Math.max(r.z.min, r.w - over); }
    const order = rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.p.priority - b.r.p.priority || b.i - a.i);
    for (const { r } of order) {
      if (total() <= avail) break;
      if (r.z.compact < r.w) { r.size = 'compact'; r.w = r.z.compact; }
    }
  }
  const more: Row[] = [];
  let moreWidth = 0;
  if (width > 0 && total() > avail) {
    const out = overflowWidgets(rows.map((r) => ({ key: r.p.id, width: r.w, priority: r.p.priority, overflow: true })), avail, m.control, m.gap);
    for (const id of out) {
      const i = rows.findIndex((r) => r.p.id === id);
      const [r] = rows.splice(i, 1);
      // a piece that is only for looks has nothing to do in a menu; `hide` leaves everything out
      if (r!.p.looksOnly || asset.overflow === 'hide') dropped.push(id); else more.push(r!);
    }
    // the More button is there only when it has a menu, and only where it fits beside the window's buttons
    if (more.length && m.control <= avail) moreWidth = m.control;
    else for (const r of more.splice(0)) dropped.push(r.p.id);
    // whatever is left that still does not fit beside More (nothing may leave: it was all asked) is dropped, last first
    while (rows.length && total() + (moreWidth ? m.gap + moreWidth : 0) > avail) dropped.push(rows.pop()!.p.id);
  }

  /* -- where everything is: the window's buttons in their corner, left from the start, right to the end, the middle between -- */
  const place = (r: Row, x: number): TitleBarPlaced => ({
    ...r.s, id: r.p.id, kind: r.p.kind, slot: r.slot, priority: r.p.priority, size: r.size, looksOnly: r.p.looksOnly === true, from: r.p.from,
    address: `${address}/${r.s.command || r.p.kind === 'menu' || r.p.kind === 'search' ? 'button' : 'part'}:${r.p.kind === 'gear' ? 'settings' : r.p.id}`,
    x: Math.round(x), width: Math.round(r.w), ...(r.p.widget ? { widget: r.p.widget } : {}),
  });
  const group = (slot: TitleBarSlot) => rows.filter((r) => r.slot === slot);
  const widthOf = (list: Row[]) => list.reduce((n, r) => n + r.w, 0) + m.gap * Math.max(0, list.length - 1);
  const start = m.pad + (side === 'left' ? wbWidth + m.gap : 0);
  const end = width - m.pad - (side === 'right' ? wbWidth + m.gap : 0);
  const slots: Record<TitleBarSlot, TitleBarPlaced[]> = { left: [], middle: [], right: [] };
  let x = start;
  for (const r of group('left')) { slots.left.push(place(r, x)); x += r.w + m.gap; }
  const leftEnd = group('left').length ? x : start;
  const rightW = widthOf(group('right')) + (moreWidth ? (group('right').length ? m.gap : 0) + moreWidth : 0);
  const rightStart = end - rightW;
  x = rightStart;
  for (const r of group('right')) { slots.right.push(place(r, x)); x += r.w + m.gap; }
  const moreButton = moreWidth ? { label: asset.moreLabel ?? TITLE_BAR_DEFAULT.moreLabel, address: `${address}/button:${TITLE_BAR_MORE}`, x: Math.round(end - moreWidth), width: Math.round(moreWidth) } : null;
  const midW = widthOf(group('middle'));
  const lo = leftEnd;
  const hi = rightStart - (rightW ? m.gap : 0) - midW;
  x = Math.max(lo, Math.min(hi, (width - midW) / 2));
  for (const r of group('middle')) { slots.middle.push(place(r, x)); x += r.w + m.gap; }
  // Close is always the one in the corner: on the right the buttons come the other way round
  const drawn = side === 'right' ? [...fromCorner].reverse() : fromCorner;
  const wbStart = side === 'left' ? m.pad : width - m.pad - wbWidth;
  const windowButtons = drawn.map((b, i): TitleBarWindowButton => ({ ...b, x: Math.round(wbStart + i * (m.control + wbGap)), width: Math.round(m.control) }));

  return {
    $axf: TITLE_BAR_FRAME, app: input.app.id, asset: titleBarAssetName(input.app), name: input.app.name, title: windowTitleText(input.app.name, changing),
    width, height: Math.round(m.control + m.pad), phone, fullScreen: input.window.fullScreen === true, focused: input.window.focused !== false, side, skin,
    slots, more: more.map((r) => place(r, 0)), moreButton, dropped, hidden, windowButtons,
    logo: { ...(input.app.icon ? { icon: input.app.icon } : {}), ...(input.app.logo ? { logo: input.app.logo } : {}) },
  };
}

/** A window's current title: the app's or plugin's name, and the changing title after it (the open photo, plan or file). */
export function windowTitleText(name: string, changing?: string | null): string {
  const t = typeof changing === 'string' ? changing.trim() : '';
  return t && t !== name ? `${name}: ${t}` : name;
}
/** The same, straight from what a window has: its app or plugin and the live values (no width needed). For a tab's name. */
export function titleBarTitleText(app: TitleBarInput['app'], values?: TitleBarValues | null, edits?: readonly TitleBarEdit[] | null, asset?: TitleBarAssetData | null): string {
  return titleBarModel({ app, values, edits, asset, window: { width: 0 } }).title;
}

/** Every rectangle on the bar, for a check that nothing overlaps and nothing is off the bar. */
export function titleBarBoxes(model: TitleBarModel): Array<{ id: string; x: number; width: number }> {
  return [
    ...TITLE_BAR_SLOTS.flatMap((s) => model.slots[s].map((p) => ({ id: p.id, x: p.x, width: p.width }))),
    ...(model.moreButton ? [{ id: TITLE_BAR_MORE, x: model.moreButton.x, width: model.moreButton.width }] : []),
    ...model.windowButtons.map((b) => ({ id: b.id, x: b.x, width: b.width })),
  ];
}
/** What is wrong with where things are (empty = nothing overlaps, nothing is off the bar, the window's buttons are whole). */
export function titleBarLayoutProblems(model: TitleBarModel): string[] {
  const out: string[] = [];
  const boxes = titleBarBoxes(model).sort((a, b) => a.x - b.x);
  for (const b of boxes) if (b.x < 0 || b.x + b.width > model.width) out.push(`${b.id} is off the bar (${b.x} to ${b.x + b.width} of ${model.width})`);
  for (let i = 1; i < boxes.length; i += 1) if (boxes[i]!.x < boxes[i - 1]!.x + boxes[i - 1]!.width) out.push(`${boxes[i - 1]!.id} and ${boxes[i]!.id} overlap`);
  if (!model.windowButtons.some((b) => b.id === 'close')) out.push('the window has no Close button');
  const corner = model.side === 'left' ? model.windowButtons[0] : model.windowButtons[model.windowButtons.length - 1];
  if (corner?.id !== 'close') out.push('Close is not the button in the corner');
  return out;
}

/** The items of the More menu: every piece that left the bar, with what it shows now. */
export function titleBarMoreItems(model: TitleBarModel): TitleBarMenuItem[] {
  return model.more.map((p): TitleBarMenuItem => ({
    id: p.id, label: p.kind === 'title' || p.kind === 'clock' || p.kind === 'widget' ? p.text || p.label : p.label,
    ...(p.icon ? { icon: p.icon } : {}), ...(p.command ? { command: p.command, ...(p.args ? { args: p.args } : {}) } : {}),
  }));
}

/* ------------------------------------------------------------------ drawing (the only part that touches a document) */

/** The little of a node this file uses: a page's own elements have all of it, and so does a stand-in in a test. */
export interface TitleBarNode {
  className: string;
  textContent: string | null;
  value?: string;
  style?: { setProperty(name: string, value: string): void };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
  append(...nodes: TitleBarNode[]): void;
  insertBefore(node: TitleBarNode, before: TitleBarNode | null): unknown;
  removeChild(node: TitleBarNode): unknown;
  addEventListener(type: string, fn: (e: { stopPropagation?: () => void; target?: unknown }) => void): void;
}
export interface TitleBarDoc { createElement(tag: string): TitleBarNode; activeElement?: unknown }

/** What the page does for the bar: it runs commands, opens menus with the framework's own menu, and draws icons and logos its way. */
export interface TitleBarHandlers {
  /** a press: run this command (a window button, a button piece, the gear, the account icon, a count or badge with a command) */
  run?(command: string, args: Record<string, unknown>, from: { id: string; node: TitleBarNode }): void;
  /** open a menu under `anchor` with the framework's menu; call `closed()` when it closes. `items()` reads them fresh, so an open menu can show a value that changed */
  menu?(menu: { id: string; label: string; anchor: TitleBarNode; items(): TitleBarMenuItem[]; closed(): void }): void;
  /** what was typed in a search box (every keystroke); the piece's command gets it as `args.text` */
  search?(text: string, piece: TitleBarPlaced, node: TitleBarNode): void;
  /** an icon of the skin's icon pack */
  icon?(name: string): TitleBarNode | null;
  /** the app's logo (its icon where it has none) */
  logo?(app: string, logo: { icon?: string; logo?: string }): TitleBarNode | null;
  /** the node of a banner widget (`type:id`), drawn by the framework's widget host */
  widget?(widget: string, piece: TitleBarPlaced): TitleBarNode | null;
}

interface PieceNodes { root: TitleBarNode; kind: TitleBarKind; size: 'full' | 'compact'; looksOnly: boolean; text?: TitleBarNode; icon?: TitleBarNode; iconName?: string; input?: TitleBarNode; fill?: TitleBarNode; shown: TitleBarPlaced; sent?: string; open?: boolean }
interface BarState {
  doc: TitleBarDoc; on: TitleBarHandlers; model: TitleBarModel; root: TitleBarNode;
  slots: Record<TitleBarSlot, TitleBarNode>; order: Record<TitleBarSlot, string[]>; pieces: Map<string, PieceNodes>;
  lights: TitleBarNode; lightNodes: Map<WindowButton, TitleBarNode>; lightsKey: string; more: TitleBarNode | null; moreOpen: boolean;
}
const STATE = new WeakMap<object, BarState>();

const TONE_CLASS: Readonly<Record<TitleBarTone, string>> = Object.freeze({ neutral: '', success: ' fx-chip--success', warning: ' fx-chip--warning', danger: ' fx-chip--danger', accent: ' fx-chip--accent' });
const LIGHT_CLASS: Readonly<Record<WindowButton, string>> = Object.freeze({ close: 'amberx-light amberx-light--close', minimize: 'amberx-light amberx-light--min', maximize: 'amberx-light amberx-light--max' });

function make(doc: TitleBarDoc, tag: string, cls: string, attrs: Record<string, string | undefined> = {}, ...kids: Array<TitleBarNode | null | undefined>): TitleBarNode {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) n.setAttribute(k, v);
  for (const k of kids) if (k) n.append(k);
  return n;
}
const setAttr = (n: TitleBarNode, name: string, value: string | undefined) => {
  if (value === undefined) { if (n.getAttribute(name) !== null) n.removeAttribute(name); } else if (n.getAttribute(name) !== value) n.setAttribute(name, value);
};
const setText = (n: TitleBarNode | undefined, text: string) => { if (n && n.textContent !== text) n.textContent = text; };

function drawPiece(st: BarState, p: TitleBarPlaced): PieceNodes {
  const { doc, on } = st;
  const common = { 'data-axf-titlebar-piece': p.id, 'data-axf-titlebar-kind': p.kind, 'data-axf-titlebar-size': p.size, 'data-axf-target': p.address };
  const press = (root: TitleBarNode, nodes: () => PieceNodes) => {
    root.setAttribute('data-axf-nodrag', '');
    root.addEventListener('click', (e) => {
      e.stopPropagation?.();
      const now = nodes().shown;
      if (now.disabled || !now.command) return;
      st.on.run?.(now.command, now.args ?? {}, { id: now.id, node: root });
    });
  };
  const iconOf = (name: string | undefined) => (name ? on.icon?.(name) ?? null : null);
  let nodes: PieceNodes;
  const get = () => nodes;
  switch (p.kind) {
    case 'logo-name': {
      const text = make(doc, 'span', 'fx-window__name', {});
      const root = make(doc, 'span', 'amberx-titlebar', common, on.logo?.(st.model.app, st.model.logo) ?? iconOf(st.model.logo.icon), text);
      nodes = { root, kind: p.kind, size: p.size, looksOnly: false, text, shown: p };
      break;
    }
    case 'title': case 'clock': {
      const root = make(doc, p.kind === 'clock' ? 'time' : 'span', p.kind === 'clock' ? 'fx-titlebar__clock fx-text' : 'fx-titlebar__title fx-window__name fx-text--truncate', common);
      nodes = { root, kind: p.kind, size: p.size, looksOnly: false, text: root, shown: p };
      break;
    }
    case 'badge': case 'count': {
      const interactive = Boolean(p.command);
      const root = make(doc, interactive ? 'button' : 'span', 'fx-chip', { ...common, ...(interactive ? { type: 'button' } : { role: 'status' }) });
      nodes = { root, kind: p.kind, size: p.size, looksOnly: false, text: root, shown: p };
      if (interactive) press(root, get);
      break;
    }
    case 'progress': {
      const fill = make(doc, 'span', 'fx-meter__fill', {});
      const text = make(doc, 'span', 'fx-titlebar__percent fx-text', {});
      const root = make(doc, 'span', 'fx-titlebar__progress', { ...common, role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, make(doc, 'span', 'fx-meter fx-meter--line', { 'aria-hidden': 'true' }, fill), text);
      nodes = { root, kind: p.kind, size: p.size, looksOnly: false, text, fill, shown: p };
      break;
    }
    case 'search': {
      if (p.size === 'compact') {
        const root = make(doc, 'button', 'fx-iconbtn', { ...common, type: 'button' }, iconOf(p.icon));
        nodes = { root, kind: p.kind, size: p.size, looksOnly: false, shown: p, iconName: p.icon };
        press(root, get);
      } else {
        const input = make(doc, 'input', 'fx-input fx-input--sm', { type: 'search', autocomplete: 'off', 'data-axf-nodrag': '' });
        const root = make(doc, 'span', 'fx-titlebar__search', common, input);
        nodes = { root, kind: p.kind, size: p.size, looksOnly: false, input, shown: p };
        input.addEventListener('input', () => { nodes.sent = input.value ?? ''; st.on.search?.(input.value ?? '', nodes.shown, input); });
        input.addEventListener('click', (e) => e.stopPropagation?.());
      }
      break;
    }
    case 'widget': {
      const text = make(doc, 'span', 'fx-text fx-text--truncate', {});
      const root = make(doc, 'span', 'fx-titlebar__widget', { ...common, 'data-axf-widget': p.widget }, p.widget ? on.widget?.(p.widget, p) ?? text : text);
      nodes = { root, kind: p.kind, size: p.size, looksOnly: false, text, shown: p };
      break;
    }
    default: {
      // button, menu, account, gear: the framework's own buttons; only-for-looks ones are drawn and do nothing
      const iconOnly = p.kind === 'account' || p.kind === 'gear' || (p.size === 'compact' && Boolean(p.icon));
      if (p.looksOnly) {
        const root = make(doc, 'span', 'fx-iconbtn', { ...common, 'aria-hidden': 'true', 'data-axf-looks-only': '' }, iconOf(p.icon));
        nodes = { root, kind: p.kind, size: p.size, looksOnly: true, shown: p, iconName: p.icon };
        break;
      }
      const icon = iconOf(p.icon) ?? undefined;
      const text = iconOnly ? undefined : make(doc, 'span', 'fx-btn__label', {});
      const root = make(doc, 'button', iconOnly ? 'fx-iconbtn' : 'fx-btn fx-btn--quiet', { ...common, type: 'button', ...(p.kind === 'menu' ? { 'aria-haspopup': 'menu', 'aria-expanded': 'false' } : {}) }, icon, text);
      nodes = { root, kind: p.kind, size: p.size, looksOnly: false, text, icon, iconName: p.icon, shown: p };
      if (p.kind === 'menu') {
        root.setAttribute('data-axf-nodrag', '');
        root.addEventListener('click', (e) => {
          e.stopPropagation?.();
          if (nodes.shown.disabled || nodes.open || !st.on.menu) return;
          nodes.open = true;
          root.setAttribute('aria-expanded', 'true');
          st.on.menu({ id: p.id, label: nodes.shown.label, anchor: root, items: () => nodes.shown.items ?? [], closed: () => { nodes.open = false; root.setAttribute('aria-expanded', 'false'); } });
        });
      } else press(root, get);
    }
  }
  patchPiece(st, nodes, p);
  return nodes;
}

/** Write what a piece shows now into the nodes it already has. Nothing is made again; what did not change is not touched. */
function patchPiece(st: BarState, n: PieceNodes, p: TitleBarPlaced): void {
  n.shown = p;
  const { root } = n;
  setAttr(root, 'data-axf-target', p.address);
  setAttr(root, 'data-axf-command', p.command);
  if (n.looksOnly) return;
  switch (p.kind) {
    case 'logo-name':
      setText(n.text, p.text);
      setAttr(n.text!, 'hidden', p.size === 'compact' ? '' : undefined);
      setAttr(root, 'aria-label', p.size === 'compact' ? p.label : undefined);
      setAttr(root, 'title', p.label);
      break;
    case 'title': setText(n.text, p.text); setAttr(root, 'title', p.text); break;
    case 'clock': setText(n.text, p.text); setAttr(root, 'aria-label', p.label); break;
    case 'badge': case 'count': {
      setText(n.text, p.text);
      const cls = `fx-chip${TONE_CLASS[p.tone ?? 'neutral']}`;
      if (root.className !== cls) root.className = cls;
      setAttr(root, 'data-tone', p.tone);
      setAttr(root, 'aria-label', p.label); setAttr(root, 'title', p.label);
      break;
    }
    case 'progress': {
      const pct = String(p.percent ?? 0);
      if (root.getAttribute('aria-valuenow') !== pct) { root.setAttribute('aria-valuenow', pct); n.fill?.style?.setProperty('width', `${pct}%`); }
      setText(n.text, p.text); setAttr(root, 'aria-label', p.label); setAttr(root, 'title', p.label);
      break;
    }
    case 'search': {
      const field = n.input ?? root;
      setAttr(field, 'aria-label', p.label); setAttr(field, 'title', p.label);
      if (n.input) {
        setAttr(n.input, 'placeholder', p.placeholder);
        // what the app says is in the box is written only when the app changed it, and never under the person's cursor
        if (p.text !== n.sent && st.doc.activeElement !== n.input) { n.input.value = p.text; n.sent = p.text; }
      }
      break;
    }
    case 'widget': setText(n.text, p.text); setAttr(root, 'aria-label', p.label); break;
    default: {
      setText(n.text, p.text);
      setAttr(root, 'aria-label', p.label); setAttr(root, 'title', p.label);
      setAttr(root, 'aria-pressed', typeof p.pressed === 'boolean' ? String(p.pressed) : undefined);
      setAttr(root, 'aria-disabled', p.disabled ? 'true' : undefined);
      const cls = `${n.text ? 'fx-btn fx-btn--quiet' : 'fx-iconbtn'}${p.pressed ? ' is-active' : ''}`;
      if (root.className !== cls) root.className = cls;
      // an icon that changed (a star that filled) is the one small part that is drawn again; the button itself stays
      if (p.icon !== n.iconName) {
        const next = p.icon ? st.on.icon?.(p.icon) ?? null : null;
        if (n.icon) root.removeChild(n.icon);
        if (next) root.insertBefore(next, n.text ?? null);
        n.icon = next ?? undefined; n.iconName = p.icon;
      }
    }
  }
}

function drawLights(st: BarState, model: TitleBarModel): void {
  for (const node of st.lightNodes.values()) st.lights.removeChild(node);
  st.lightNodes.clear();
  for (const b of model.windowButtons) {
    const node = make(st.doc, 'button', LIGHT_CLASS[b.id], { type: 'button', 'data-fx-row': '', 'data-axf-nodrag': '', 'data-axf-window-button': b.id }, b.id === 'close' ? st.on.icon?.('x') ?? null : null);
    node.addEventListener('click', (e) => {
      e.stopPropagation?.();
      const now = st.model.windowButtons.find((x) => x.id === b.id);
      if (now?.command) st.on.run?.(now.command, now.args ?? {}, { id: b.id, node });
    });
    st.lightNodes.set(b.id, node);
    st.lights.append(node);
  }
  st.lightsKey = model.windowButtons.map((b) => b.id).join(',');
}
function patchLights(st: BarState, model: TitleBarModel): void {
  for (const b of model.windowButtons) {
    const node = st.lightNodes.get(b.id)!;
    setAttr(node, 'aria-label', b.label); setAttr(node, 'title', b.title);
    setAttr(node, 'data-axf-target', b.address); setAttr(node, 'data-axf-command', b.command);
    setAttr(node, 'aria-pressed', typeof b.pressed === 'boolean' ? String(b.pressed) : undefined);
  }
}

function patchRoot(st: BarState, model: TitleBarModel): void {
  const { root } = st;
  setAttr(root, 'data-axf-titlebar', model.app);
  setAttr(root, 'data-axf-titlebar-asset', model.asset);
  setAttr(root, 'data-amberx-buttons', model.side);
  setAttr(root, 'data-axf-titlebar-name', model.skin.name);
  setAttr(root, 'data-axf-titlebar-height', model.skin.height);
  setAttr(root, 'data-axf-titlebar-fill', model.skin.fill);
  setAttr(root, 'data-axf-titlebar-buttons', model.skin.buttons.shape);
  setAttr(root, 'data-axf-titlebar-phone', model.phone ? '' : undefined);
  setAttr(root, 'data-axf-titlebar-full-screen', model.fullScreen ? '' : undefined);
  setAttr(root, 'aria-label', model.title);
}

/** Put the slots' pieces right: a piece that stays keeps its node, a new one is drawn, one that left is taken out. */
function reconcile(st: BarState, model: TitleBarModel): void {
  const wanted = new Set(TITLE_BAR_SLOTS.flatMap((s) => model.slots[s].map((p) => p.id)));
  for (const s of TITLE_BAR_SLOTS) {
    for (const id of st.order[s]) {
      const n = st.pieces.get(id);
      // gone from the bar, or its shape changed (a search box that became a button): its old node goes
      const next = model.slots[s].find((p) => p.id === id);
      const reshaped = n && next && (n.kind !== next.kind || n.looksOnly !== next.looksOnly || (n.size !== next.size && (next.kind === 'search' || next.kind === 'button' || next.kind === 'menu')));
      if (n && (!wanted.has(id) || !next || reshaped)) { st.slots[s].removeChild(n.root); st.pieces.delete(id); }
    }
    st.order[s] = st.order[s].filter((id) => st.pieces.has(id));
  }
  for (const s of TITLE_BAR_SLOTS) {
    const slot = st.slots[s];
    const have = st.order[s];
    model.slots[s].forEach((p, i) => {
      let n = st.pieces.get(p.id);
      if (n) { if (n.size !== p.size) { n.size = p.size; n.root.setAttribute('data-axf-titlebar-size', p.size); } patchPiece(st, n, p); }
      else { n = drawPiece(st, p); st.pieces.set(p.id, n); }
      // a node already in its place is left alone (moving one would take the focus from it)
      if (have[i] !== p.id) {
        const at = have.indexOf(p.id);
        if (at >= 0) have.splice(at, 1);
        const before = have[i] ? st.pieces.get(have[i]!)?.root ?? null : null;
        slot.insertBefore(n.root, before ?? (s === 'right' ? st.more : null));
        have.splice(i, 0, p.id);
      }
    });
  }
  // the More button: the last thing of the right slot, there only while it has a menu
  if (model.moreButton && !st.more) {
    const more = make(st.doc, 'button', 'fx-iconbtn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-axf-titlebar-piece': TITLE_BAR_MORE, 'data-axf-nodrag': '' }, st.on.icon?.('menu') ?? null);
    more.addEventListener('click', (e) => {
      e.stopPropagation?.();
      if (st.moreOpen || !st.on.menu) return;
      st.moreOpen = true;
      more.setAttribute('aria-expanded', 'true');
      st.on.menu({ id: TITLE_BAR_MORE, label: st.model.moreButton?.label ?? TITLE_BAR_DEFAULT.moreLabel, anchor: more, items: () => titleBarMoreItems(st.model), closed: () => { st.moreOpen = false; more.setAttribute('aria-expanded', 'false'); } });
    });
    st.slots.right.append(more);
    st.more = more;
  } else if (!model.moreButton && st.more) { st.slots.right.removeChild(st.more); st.more = null; st.moreOpen = false; }
  if (st.more && model.moreButton) {
    const label = `${model.moreButton.label} (${model.more.length})`;
    setAttr(st.more, 'aria-label', label); setAttr(st.more, 'title', model.moreButton.label); setAttr(st.more, 'data-axf-target', model.moreButton.address);
  }
}

/**
 * Draw a window's title bar. Answers the bar's node (`<header class="fx-window__title fx-titlebar">`): the window's own
 * buttons at the side the person picked, then the three slots. The page lays it out with its stylesheet and the skin's
 * tokens; nothing here sets a colour or a size.
 */
export function drawTitleBar(doc: TitleBarDoc, model: TitleBarModel, on: TitleBarHandlers = {}): TitleBarNode {
  const root = make(doc, 'header', 'fx-window__title fx-titlebar', { 'data-axf-titlebar-drag': '' });
  const lights = make(doc, 'div', 'amberx-lights', { role: 'group', 'aria-label': 'Window' });
  const slots = Object.fromEntries(TITLE_BAR_SLOTS.map((s) => [s, make(doc, 'div', `fx-titlebar__slot fx-titlebar__slot--${s}`, { 'data-axf-titlebar-slot': s })])) as Record<TitleBarSlot, TitleBarNode>;
  const st: BarState = { doc, on, model, root, slots, order: { left: [], middle: [], right: [] }, pieces: new Map(), lights, lightNodes: new Map(), lightsKey: '', more: null, moreOpen: false };
  STATE.set(root, st);
  root.append(...(model.side === 'right' ? [slots.left, slots.middle, slots.right, lights] : [lights, slots.left, slots.middle, slots.right]));
  patchRoot(st, model);
  drawLights(st, model);
  patchLights(st, model);
  reconcile(st, model);
  return root;
}

/**
 * Bring a drawn bar up to a new model, in place. A value that changed is written into the node that shows it; a piece
 * that stays keeps its node, so a menu that is open under it stays open and a search box keeps its cursor and what was
 * typed. Answers what was done: the ids whose nodes were made or taken out (`remade`, empty when only values changed).
 */
export function updateTitleBar(bar: TitleBarNode, model: TitleBarModel): { ok: boolean; remade: string[] } {
  const st = STATE.get(bar);
  if (!st) return { ok: false, remade: [] };
  const before = new Map([...st.pieces].map(([id, n]) => [id, n.root]));
  const sideChanged = st.model.side !== model.side;
  st.model = model;
  patchRoot(st, model);
  if (sideChanged) {
    // the window's buttons change ends (and their order turns round, so Close stays in the corner)
    if (model.side === 'right') bar.append(st.lights); else bar.insertBefore(st.lights, st.slots.left);
  }
  const key = model.windowButtons.map((b) => b.id).join(',');
  if (key !== st.lightsKey) drawLights(st, model);
  patchLights(st, model);
  reconcile(st, model);
  const remade = [...new Set([...before.keys(), ...st.pieces.keys()])].filter((id) => before.get(id) !== st.pieces.get(id)?.root);
  return { ok: true, remade };
}

/** The model a drawn bar shows now (null when the node is not a bar this file drew). */
export function titleBarOf(bar: TitleBarNode): TitleBarModel | null {
  return STATE.get(bar)?.model ?? null;
}
