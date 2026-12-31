/**
 * desktop-layout@1: the one layout engine of the new desktop (Brett, Dec 31 2026, voice: "I don't know if I should
 * have skins be doing that. I think I should just keep using the same layout engine." and "make sure you remove that
 * from the skins, the layout thing.").
 *
 * It decides, for every app and plugin window, by the width of that window:
 *
 *   the toolbar      shown or not, and where: top, bottom, left or right
 *   the navigation   left, right or top
 *   the inspector    left, right or none
 *   the status bar   shown or not
 *   the menu bar     shown or not
 *   the content      how wide it may get (0 = as wide as the window)
 *
 * One setting for the whole desktop (`DESKTOP_LAYOUT_SETTING`) names a layout asset (framework/assets/layout); its
 * default (`DESKTOP_LAYOUT_DEFAULT`) lays the desktop out as it was before this engine. A skin picks no layout here:
 * it does colours, icons, shapes, fonts and how a toolbar looks. Switching skins moves nothing, because the engine
 * never takes a skin in.
 *
 * Who wins, strongest first (`LAYOUT_ORDER`):
 *
 *   1. edit     what Brett changed himself in edit mode (amberx-edit@1: the app's edits)
 *   2. keep     a piece the app's manifest says must stay where it is, with the reason
 *               (`"layout": { "keep": [ { "piece": "toolbar", "reason": "…" } ] }`)
 *   3. rule     the choices made from his plain English layout rules (`LayoutRule`), the later rule over the earlier
 *   4. setting  the desktop's one layout setting
 *
 * Last, the winner is fitted to the window: a window too narrow for a side navigation or a side toolbar gets it as a
 * strip on top, and has no room for an inspector. The cut-offs are the layout's own (its phone width), measured
 * against the window, never the screen: a small window on a wide screen is laid out as a small window.
 *
 * Every decision says who made it (`from`), so Settings and the rules screen can say why a piece is where it is, and
 * what a rule asked for that it did not get (`passed`).
 *
 * Pure: no DOM, no store, no file. The host hands in the layout assets, the setting, the app and the window's width.
 * Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { normalizeLayout } from './engines/layout';

export const DESKTOP_LAYOUT_MODULE = 'desktop-layout@1';

/** The key of the desktop's one layout setting (the desktop's own settings, on axHub). Its value is a layout asset's id. */
export const DESKTOP_LAYOUT_SETTING = 'desktop.layout';
/** The layout the desktop is on until another is picked: the one it was laid out with before this engine. */
export const DESKTOP_LAYOUT_DEFAULT = 'axhub-console';
/** What the default layout is called (its asset's name), for a host that does not ship the asset. */
export const DESKTOP_LAYOUT_DEFAULT_NAME = 'AXHub (console)';
/** The layout assets the framework ships (framework/assets/layout), A to Z: what the setting can be. */
export const DESKTOP_LAYOUT_ASSETS = Object.freeze([
  'axhub-console', 'canvas-studio', 'classic-ide', 'command-center', 'console-pro', 'data-grid', 'document-reader', 'enterprise-shell',
  'focus-top', 'kiosk', 'portal-top', 'right-handed', 'signature-dock', 'split-review', 'studio-dock', 'windows-explorer',
] as const);
/**
 * What the default layout says, kept here too so the desktop is laid out the same on a host that does not ship the
 * asset (the test holds it to framework/assets/layout/axhub-console.json).
 */
export const DESKTOP_LAYOUT_BASE = Object.freeze({
  nav: 'left', navWidth: 224, showMenubar: true, showToolbar: true, toolbarPosition: 'top', showStatusbar: false,
  inspector: 'none', inspectorWidth: 0, contentMaxWidth: 920,
} as const);

export const TOOLBAR_PLACES = Object.freeze(['top', 'bottom', 'left', 'right'] as const);
export type ToolbarPlace = (typeof TOOLBAR_PLACES)[number];
export const NAV_PLACES = Object.freeze(['left', 'right', 'top'] as const);
export type NavPlace = (typeof NAV_PLACES)[number];
export const INSPECTOR_PLACES = Object.freeze(['left', 'right', 'none'] as const);
export type InspectorPlace = (typeof INSPECTOR_PLACES)[number];

/** The pieces the engine places; an app's keep names one of them. */
export const LAYOUT_PIECES = Object.freeze(['toolbar', 'nav', 'inspector', 'status', 'menubar', 'content'] as const);
export type LayoutPiece = (typeof LAYOUT_PIECES)[number];

/**
 * A choice about where pieces go: any of the fields, named as a layout asset names them (so a layout asset's data and
 * the edits of edit mode, `{ nav, showMenubar }`, are choices as they are). A field left out is no choice about it.
 * A toolbar may also sit on a side, which a layout asset cannot say.
 */
export interface LayoutChoice {
  showToolbar?: boolean;
  toolbarPosition?: ToolbarPlace;
  nav?: NavPlace;
  inspector?: InspectorPlace;
  showStatusbar?: boolean;
  showMenubar?: boolean;
  /** px; 0 = as wide as the window */
  contentMaxWidth?: number;
}
export type LayoutField = keyof LayoutChoice;
/** The fields of each piece. */
export const PIECE_FIELDS: Readonly<Record<LayoutPiece, readonly LayoutField[]>> = Object.freeze({
  toolbar: ['showToolbar', 'toolbarPosition'], nav: ['nav'], inspector: ['inspector'], status: ['showStatusbar'], menubar: ['showMenubar'], content: ['contentMaxWidth'],
});
const FIELD_PIECE = Object.fromEntries(LAYOUT_PIECES.flatMap((p) => PIECE_FIELDS[p].map((f) => [f, p]))) as Record<LayoutField, LayoutPiece>;
const FIELDS = Object.keys(FIELD_PIECE) as LayoutField[];

/** Who can decide where a piece goes, strongest first. */
export const LAYOUT_ORDER = Object.freeze(['edit', 'keep', 'rule', 'setting'] as const);
export type LayoutSource = (typeof LAYOUT_ORDER)[number];

/** A piece an app's manifest says must stay where it is, and why. */
export interface LayoutKeep { piece: LayoutPiece; reason: string }

/**
 * One choice made from Brett's plain English layout rules (a later step turns his words into these). `set` is what
 * the rule asks for; `when` narrows it to some apps or to windows of some widths (px, of the window). Rules are
 * given in his order: where two set the same thing for the same window, the later one wins and the earlier is
 * reported as passed over.
 */
export interface LayoutRule {
  /** the rule's id, as the rules screen knows it */
  id: string;
  /** his own words, for saying why a piece is where it is */
  text?: string;
  when?: { apps?: readonly string[]; minWidth?: number; maxWidth?: number };
  set: LayoutChoice;
}

/** An asset@1 as a host hands it in, and the host's assets (null = it does not ship that one). */
export interface LayoutAsset { type: string; id: string; name?: string; description?: string; data: Record<string, unknown> }
export type LayoutAssets = (type: string, id: string) => LayoutAsset | null | undefined;

export interface LayoutInput {
  /** the desktop's layout setting as stored (anything that is not a shipped layout's id counts as the default) */
  setting?: unknown;
  /** the host's assets; without them the default layout's own values are used */
  assets?: LayoutAssets | null;
  /** the width of this window, px; none = wide enough for everything */
  width?: number | null;
  /** the app or plugin in the window */
  app?: {
    id?: string;
    /** the manifest's `layout.keep`, as written (checked here: `layoutKeeps`) */
    keep?: unknown;
    /** where the app ships its pieces, for the ones it keeps; a kept piece it says nothing about stays where the default layout puts it */
    shipped?: LayoutChoice | null;
  } | null;
  /** what Brett changed in edit mode for this app (amberx-edit@1 `edits.layout`, or any choice) */
  edit?: LayoutChoice | null;
  /** the choices made from his layout rules, in his order */
  rules?: readonly LayoutRule[] | null;
}

/** Who decided a field: the source, the rule's id or the keep's reason with it, and whether the window's width moved it after. */
export interface LayoutWhy { from: LayoutSource; rule?: string; reason?: string; fitted?: boolean }
/** Something asked for that did not happen: by whom, what, and what won instead. */
export interface LayoutPassed { from: 'rule' | 'keep'; rule?: string; piece: LayoutPiece; field: LayoutField; asked: unknown; lostTo: LayoutSource; by?: string; reason?: string }

export interface LayoutDecision {
  $axf: typeof DESKTOP_LAYOUT_MODULE;
  /** the layout asset the setting names */
  layout: string;
  /** how wide the window counts as: `narrow` up to the layout's phone width, `medium` up to its medium width, else `wide` */
  size: 'narrow' | 'medium' | 'wide';
  toolbar: { shown: boolean; place: ToolbarPlace };
  nav: { side: NavPlace };
  inspector: { side: InspectorPlace };
  status: { shown: boolean };
  menubar: { shown: boolean };
  /** px; 0 = as wide as the window */
  content: { maxWidth: number };
  /** who decided each field */
  why: Record<LayoutField, LayoutWhy>;
  /** what a rule or a keep asked for and did not get */
  passed: LayoutPassed[];
  /** what was wrong with the app's keep list (a keep with no reason does not hold) */
  errors: string[];
}

const VALID: { [F in LayoutField]: (v: unknown) => v is NonNullable<LayoutChoice[F]> } = {
  showToolbar: (v): v is boolean => typeof v === 'boolean',
  toolbarPosition: (v): v is ToolbarPlace => (TOOLBAR_PLACES as readonly unknown[]).includes(v),
  nav: (v): v is NavPlace => (NAV_PLACES as readonly unknown[]).includes(v),
  inspector: (v): v is InspectorPlace => (INSPECTOR_PLACES as readonly unknown[]).includes(v),
  showStatusbar: (v): v is boolean => typeof v === 'boolean',
  showMenubar: (v): v is boolean => typeof v === 'boolean',
  contentMaxWidth: (v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0,
};

/** Only the fields of a choice that say something valid; anything else is no choice. */
export function layoutChoice(raw: unknown): LayoutChoice {
  const out: Record<string, unknown> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const f of FIELDS) { const v = (raw as Record<string, unknown>)[f]; if (VALID[f](v)) out[f] = v; }
  return out;
}

/** The layout the setting names: a shipped layout's id, else the default. */
export function desktopLayoutId(setting: unknown): string {
  return typeof setting === 'string' && (DESKTOP_LAYOUT_ASSETS as readonly string[]).includes(setting) ? setting : DESKTOP_LAYOUT_DEFAULT;
}

/**
 * The data of the layout the setting names (what `layoutVars` compiles the desktop's sizes from). A layout the host
 * does not ship falls back to the default layout, and that to its own values here, so there is always a whole layout.
 */
export function desktopLayout(assets: LayoutAssets | null | undefined, setting?: unknown): { id: string; data: Record<string, unknown> } {
  const id = desktopLayoutId(setting);
  const named = assets?.('layout', id);
  if (named?.data) return { id, data: named.data };
  const def = id === DESKTOP_LAYOUT_DEFAULT ? null : assets?.('layout', DESKTOP_LAYOUT_DEFAULT);
  return { id: DESKTOP_LAYOUT_DEFAULT, data: def?.data ?? { ...DESKTOP_LAYOUT_BASE } };
}

/** What Settings lists for the layout setting: every shipped layout the host has, by name, the default marked. */
export function layoutOptions(assets: LayoutAssets | null | undefined): Array<{ id: string; label: string; hint: string; isDefault: boolean }> {
  const out: Array<{ id: string; label: string; hint: string; isDefault: boolean }> = [];
  for (const id of DESKTOP_LAYOUT_ASSETS) {
    const a = assets?.('layout', id);
    if (!a && id !== DESKTOP_LAYOUT_DEFAULT) continue;
    out.push({ id, label: a?.name ?? DESKTOP_LAYOUT_DEFAULT_NAME, hint: a?.description ?? '', isDefault: id === DESKTOP_LAYOUT_DEFAULT });
  }
  return out;
}

/**
 * An app manifest's `layout.keep`, checked: each entry names a piece and gives a reason in plain words. One that
 * names no known piece, or gives no reason, does not hold and is reported. `raw` is the manifest's `layout` field, its
 * `keep` list, or the whole manifest.
 */
export function layoutKeeps(raw: unknown): { keeps: LayoutKeep[]; errors: string[] } {
  const keeps: LayoutKeep[] = [];
  const errors: string[] = [];
  const o = raw as { layout?: { keep?: unknown }; keep?: unknown } | null | undefined;
  const list = Array.isArray(raw) ? raw : o?.layout?.keep ?? o?.keep;
  if (list === undefined || list === null) return { keeps, errors };
  if (!Array.isArray(list)) return { keeps, errors: ['layout.keep must be a list of { piece, reason }'] };
  list.forEach((k: { piece?: unknown; reason?: unknown } | null, i) => {
    const piece = k?.piece;
    const reason = typeof k?.reason === 'string' ? k.reason.replace(/\s+/g, ' ').trim() : '';
    if (!(LAYOUT_PIECES as readonly unknown[]).includes(piece)) errors.push(`layout.keep[${i}]: "${String(piece)}" is not a piece (${LAYOUT_PIECES.join(', ')})`);
    else if (!reason) errors.push(`layout.keep[${i}]: keeping the ${String(piece)} needs a reason`);
    else if (keeps.some((x) => x.piece === piece)) errors.push(`layout.keep[${i}]: the ${String(piece)} is kept twice`);
    else keeps.push({ piece: piece as LayoutPiece, reason });
  });
  return { keeps, errors };
}

const ruleApplies = (r: LayoutRule, app: string | undefined, width: number | null): boolean => {
  const w = r.when;
  if (!w) return true;
  if (w.apps && !(app !== undefined && w.apps.includes(app))) return false;
  // a rule about a width says nothing about a window whose width is not known
  if (w.minWidth !== undefined && !(width !== null && width >= w.minWidth)) return false;
  if (w.maxWidth !== undefined && !(width !== null && width <= w.maxWidth)) return false;
  return true;
};

/** Where every piece of one window goes. */
export function decideLayout(input: LayoutInput = {}): LayoutDecision {
  const { id, data } = desktopLayout(input.assets, input.setting);
  const n = normalizeLayout(data as never) as unknown as Record<string, unknown>;
  const width = typeof input.width === 'number' && Number.isFinite(input.width) && input.width > 0 ? input.width : null;
  const size: LayoutDecision['size'] = width === null ? 'wide' : width <= (n.phoneMaxWidth as number) ? 'narrow' : width <= (n.mediumMaxWidth as number) ? 'medium' : 'wide';

  // 4. the setting: the layout asset's own values
  const value = { ...DESKTOP_LAYOUT_BASE, ...layoutChoice(n) } as Required<LayoutChoice>;
  const why = Object.fromEntries(FIELDS.map((f) => [f, { from: 'setting' }])) as Record<LayoutField, LayoutWhy>;
  const passed: LayoutPassed[] = [];
  const set = <F extends LayoutField>(f: F, v: Required<LayoutChoice>[F], w: LayoutWhy) => { value[f] = v; why[f] = w; };

  const { keeps, errors } = layoutKeeps(input.app?.keep);
  const keptBy = new Map(keeps.map((k) => [k.piece, k]));
  const edit = layoutChoice(input.edit);

  // 3. the rules, in his order: the later one wins; a kept piece is not theirs to move
  for (const r of input.rules ?? []) {
    if (!r || typeof r.id !== 'string' || !ruleApplies(r, input.app?.id, width)) continue;
    const asks = layoutChoice(r.set);
    for (const f of FIELDS) {
      if (asks[f] === undefined) continue;
      const piece = FIELD_PIECE[f];
      const kept = keptBy.get(piece);
      if (kept) { passed.push({ from: 'rule', rule: r.id, piece, field: f, asked: asks[f], lostTo: 'keep', reason: kept.reason }); continue; }
      const before = why[f];
      if (before.from === 'rule' && value[f] !== asks[f]) passed.push({ from: 'rule', rule: before.rule, piece, field: f, asked: value[f], lostTo: 'rule', by: r.id });
      set(f, asks[f] as never, { from: 'rule', rule: r.id });
    }
  }

  // 2. the app's keep: the piece stays where the app ships it (where the default layout puts it, if it does not say)
  const shipped = layoutChoice(input.app?.shipped);
  const home = { ...DESKTOP_LAYOUT_BASE, ...layoutChoice(normalizeLayout(desktopLayout(input.assets, DESKTOP_LAYOUT_DEFAULT).data as never)) } as Required<LayoutChoice>;
  for (const k of keeps) for (const f of PIECE_FIELDS[k.piece]) set(f, (shipped[f] ?? home[f]) as never, { from: 'keep', reason: k.reason });

  // 1. his own edit
  for (const f of FIELDS) {
    if (edit[f] === undefined) continue;
    const before = why[f];
    if (value[f] !== edit[f]) {
      if (before.from === 'rule') passed.push({ from: 'rule', rule: before.rule, piece: FIELD_PIECE[f], field: f, asked: value[f], lostTo: 'edit' });
      else if (before.from === 'keep') passed.push({ from: 'keep', piece: FIELD_PIECE[f], field: f, asked: value[f], lostTo: 'edit', reason: before.reason });
    }
    set(f, edit[f] as never, { from: 'edit' });
  }

  // the fit: what the window has no room for (a side navigation or toolbar becomes a strip on top; no inspector)
  if (size === 'narrow') {
    if (value.nav !== 'top') { value.nav = 'top'; why.nav = { ...why.nav, fitted: true }; }
    if (value.toolbarPosition === 'left' || value.toolbarPosition === 'right') { value.toolbarPosition = 'top'; why.toolbarPosition = { ...why.toolbarPosition, fitted: true }; }
    if (value.inspector !== 'none') { value.inspector = 'none'; why.inspector = { ...why.inspector, fitted: true }; }
  }
  // the content is never held narrower than a window that is narrower than its limit already
  if (width !== null && value.contentMaxWidth > 0 && width <= value.contentMaxWidth) { value.contentMaxWidth = 0; why.contentMaxWidth = { ...why.contentMaxWidth, fitted: true }; }

  return {
    $axf: DESKTOP_LAYOUT_MODULE,
    layout: id,
    size,
    toolbar: { shown: value.showToolbar, place: value.toolbarPosition },
    nav: { side: value.nav },
    inspector: { side: value.inspector },
    status: { shown: value.showStatusbar },
    menubar: { shown: value.showMenubar },
    content: { maxWidth: value.contentMaxWidth },
    why,
    passed,
    errors,
  };
}
