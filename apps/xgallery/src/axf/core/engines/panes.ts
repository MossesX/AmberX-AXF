/**
 * Panes engine (panes@1): the shape of a list screen with filters and an opened item, on a computer and on a phone.
 *
 * Three parts, always the same three:
 *
 *   side    the filters, on the left. Can be made wider or narrower, or folded away.
 *   list    the list, in the middle. It takes the room the other two leave; it never goes under its least width.
 *   detail  the opened item, on the right. Opening one makes the list narrower and never covers it. Can be made wider
 *           or narrower, or folded away (the item stays open, the list gets its room back).
 *
 * On a screen too narrow for the list beside anything (a phone), the parts become pages: the list fills the window,
 * an opened item is its own page with a way back, and the filters come up in a sheet over the list.
 *
 * What a person set (each part's width, which parts are folded) is the saved part (`PanesSaved`); what is open and
 * whether the sheet is up belong to the running screen (`PanesState` adds them). `panesLayout` turns the two and the
 * width the window has into what is drawn: which parts show, how wide, and on a phone which page. When the room is
 * short it narrows the opened item, then the filters, then folds the filters for now (never saved), and only then
 * turns into pages. Every function returns a new value and never changes the one it was given.
 *
 * Widths are numbers of CSS pixels (port-neutral, like the layout engine's): the page applies them as they come.
 */

export const PANES_CONTRACT = 'panes@1';

export type PanePart = 'side' | 'list' | 'detail';
export const PANE_PARTS: readonly PanePart[] = Object.freeze(['side', 'list', 'detail']);
/** The parts that have a width of their own and can be folded; the list takes the rest. */
export type SizedPart = 'side' | 'detail';
export const SIZED_PARTS: readonly SizedPart[] = Object.freeze(['side', 'detail']);
export const isPanePart = (v: unknown): v is PanePart => (PANE_PARTS as readonly unknown[]).includes(v);
export const isSizedPart = (v: unknown): v is SizedPart => (SIZED_PARTS as readonly unknown[]).includes(v);

/** The limits a screen gives its parts. */
export interface PanesRules {
  side: { width: number; min: number; max: number };
  detail: { width: number; min: number; max: number };
  /** the list never goes narrower than this beside another part */
  listMin: number;
  /** how far one keyboard press or one spoken "wider" moves an edge */
  step: number;
}
export const DEFAULT_PANES_RULES: PanesRules = Object.freeze({
  side: Object.freeze({ width: 232, min: 184, max: 360 }),
  detail: Object.freeze({ width: 480, min: 336, max: 800 }),
  listMin: 360,
  step: 32,
}) as PanesRules;

/** What a person set, and what is kept for them between visits. */
export interface PanesSaved {
  $axf: typeof PANES_CONTRACT;
  side: { width: number; folded: boolean };
  detail: { width: number; folded: boolean };
  list: { folded: boolean };
}
/** The saved part and what is open now. */
export interface PanesState extends PanesSaved {
  /** the id of the opened item, or null */
  open: string | null;
  /** the filters sheet is up (pages only) */
  sheet: boolean;
}

const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const bool = (v: unknown) => v === true;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Rules with every field there and every range the right way round. */
export function normalizePanesRules(raw?: Partial<PanesRules> | null): PanesRules {
  const r = obj(raw);
  const part = (k: SizedPart) => {
    const d = DEFAULT_PANES_RULES[k]; const p = obj(r[k]);
    const min = Math.max(0, Math.round(finite(p.min) ?? d.min));
    const max = Math.max(min, Math.round(finite(p.max) ?? d.max));
    return { width: clamp(Math.round(finite(p.width) ?? d.width), min, max), min, max };  };
  return { side: part('side'), detail: part('detail'), listMin: Math.max(0, Math.round(finite(r.listMin) ?? DEFAULT_PANES_RULES.listMin)), step: Math.max(1, Math.round(finite(r.step) ?? DEFAULT_PANES_RULES.step)) };
}

/** The saved part as it is first: the rules' widths, nothing folded. */
export function defaultPanes(rules: PanesRules = DEFAULT_PANES_RULES): PanesState {
  return { $axf: PANES_CONTRACT, side: { width: rules.side.width, folded: false }, detail: { width: rules.detail.width, folded: false }, list: { folded: false }, open: null, sheet: false };
}

/** Whatever was stored (or nothing) as a whole state: widths inside the rules, unknown fields dropped. */
export function normalizePanes(raw: unknown, rules: PanesRules = DEFAULT_PANES_RULES): PanesState {
  const r = obj(raw); const d = defaultPanes(rules);
  const sized = (k: SizedPart) => { const p = obj(r[k]); return { width: clamp(Math.round(finite(p.width) ?? d[k].width), rules[k].min, rules[k].max), folded: bool(p.folded) }; };
  const open = typeof r.open === 'string' && r.open.trim() ? r.open.trim() : null;
  return { $axf: PANES_CONTRACT, side: sized('side'), detail: sized('detail'), list: { folded: bool(obj(r.list).folded) }, open, sheet: bool(r.sheet) };
}

/** Only what is kept between visits (widths and folds); what is open is not. */
export const savedPanes = (s: PanesState): PanesSaved => ({ $axf: PANES_CONTRACT, side: { ...s.side }, detail: { ...s.detail }, list: { ...s.list } });

/** A part made this wide (kept inside its limits). Unfolds it: a part being sized is a part being shown. */
export function resizePane(s: PanesState, part: SizedPart, width: number, rules: PanesRules = DEFAULT_PANES_RULES): PanesState {
  const w = finite(width);
  if (w === null) return s;
  return { ...s, [part]: { width: clamp(Math.round(w), rules[part].min, rules[part].max), folded: false } };
}
/** A part made wider (`by` > 0) or narrower by `by` pixels; no `by` = one step. */
export const nudgePane = (s: PanesState, part: SizedPart, by: number, rules: PanesRules = DEFAULT_PANES_RULES): PanesState =>
  resizePane(s, part, s[part].width + by, rules);

/**
 * A part folded away, or brought back. The list can be folded only while an item is open and shown (it then has the
 * whole room); with nothing open the list is always there.
 */
export function foldPane(s: PanesState, part: PanePart, folded = true): PanesState {
  if (part === 'list') return { ...s, list: { folded }, ...(folded ? { detail: { ...s.detail, folded: false } } : {}) };
  // folding the opened item while the list is folded would leave nothing: the list comes back
  return { ...s, [part]: { ...s[part], folded }, ...(part === 'detail' && folded ? { list: { folded: false } } : {}) };
}
export const togglePane = (s: PanesState, part: PanePart): PanesState => foldPane(s, part, !s[part].folded);

/** An item opened (its part unfolds), or closed (`null`; the list comes back if it was folded). */
export function openPaneItem(s: PanesState, id: string | null): PanesState {
  const open = typeof id === 'string' && id.trim() ? id.trim() : null;
  return open ? { ...s, open, sheet: false, detail: { ...s.detail, folded: false } } : { ...s, open: null, list: { folded: false } };
}
/** The filters sheet up or down (it only shows as pages). */
export const paneSheet = (s: PanesState, on: boolean): PanesState => ({ ...s, sheet: on });
/** Back to the rules' widths, nothing folded; what is open stays open. */
export const resetPanes = (s: PanesState, rules: PanesRules = DEFAULT_PANES_RULES): PanesState => ({ ...defaultPanes(rules), open: s.open, sheet: s.sheet });

/* ------------------------------------------------------------------ what is drawn */

export interface PaneLayoutPart {
  part: PanePart;
  /** drawn now */
  shown: boolean;
  /** folded by the person (saved) */
  folded: boolean;
  /** folded for now because the room is short (never saved) */
  squeezed: boolean;
  /** its width in pixels; null = takes what is left (the list) */
  width: number | null;
  /** the least and most it can be made (null for the list) */
  min: number | null;
  max: number | null;
}
export interface PanesLayout {
  $axf: typeof PANES_CONTRACT;
  /** side by side, or one page at a time */
  mode: 'columns' | 'pages';
  /** the width the layout was made for */
  width: number;
  side: PaneLayoutPart;
  list: PaneLayoutPart;
  detail: PaneLayoutPart;
  /** pages only: the page on screen */
  page: 'list' | 'detail';
  /** pages only: the opened item's page has a way back to the list */
  back: boolean;
  /** pages only: the filters are up in a sheet */
  sheet: boolean;
  /** the id of the opened item, or null */
  open: string | null;
}

/** The width below which the list cannot sit beside the smallest opened item: the screen turns into pages. */
export const panesPagesBelow = (rules: PanesRules = DEFAULT_PANES_RULES): number => rules.listMin + rules.detail.min;

/**
 * What is drawn in a window `width` pixels wide. Side by side: the opened item and the filters keep their widths while
 * they fit; when they do not, the opened item narrows to its least, then the filters, then the filters fold for now.
 * Narrower than `panesPagesBelow`: pages.
 */
export function panesLayout(s: PanesState, width: number, rules: PanesRules = DEFAULT_PANES_RULES): PanesLayout {
  const w = Math.max(0, Math.round(finite(width) ?? 0));
  const part = (p: PanePart, shown: boolean, folded: boolean, squeezed: boolean, px: number | null): PaneLayoutPart => ({
    part: p, shown, folded, squeezed, width: px,
    min: p === 'list' ? null : rules[p].min, max: p === 'list' ? null : rules[p].max,
  });
  const open = s.open;
  if (w < panesPagesBelow(rules)) {
    const page = open ? 'detail' : 'list';
    return {
      $axf: PANES_CONTRACT, mode: 'pages', width: w, page, back: page === 'detail', sheet: page === 'list' && s.sheet, open,
      side: part('side', page === 'list' && s.sheet, s.side.folded, false, null),
      list: part('list', page === 'list', false, false, null),
      detail: part('detail', page === 'detail', false, false, null),
    };
  }
  const detailOn = !!open && !s.detail.folded;
  const listOn = !(detailOn && s.list.folded);
  let detail = detailOn ? s.detail.width : 0;
  let side = s.side.folded ? 0 : s.side.width;
  let squeezed = false;
  const listNeeds = listOn ? rules.listMin : 0;
  // the list with nothing beside it but the opened item: the item may then grow into the list's room
  if (!listOn) detail = w - side;
  let over = side + listNeeds + detail - w;
  if (over > 0 && detailOn && listOn) { const cut = Math.min(over, detail - rules.detail.min); detail -= cut; over -= cut; }
  if (over > 0 && side) { const cut = Math.min(over, side - rules.side.min); side -= cut; over -= cut; }
  if (over > 0 && side) { over -= side; side = 0; squeezed = true; }
  if (!listOn) detail = Math.max(rules.detail.min, w - side);
  return {
    $axf: PANES_CONTRACT, mode: 'columns', width: w, page: open ? 'detail' : 'list', back: false, sheet: false, open,
    side: part('side', side > 0, s.side.folded, squeezed, side > 0 ? side : null),
    list: part('list', listOn, s.list.folded && detailOn, false, null),
    detail: part('detail', detailOn, s.detail.folded, false, detailOn ? detail : null),
  };
}
