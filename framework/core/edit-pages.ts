/**
 * edit-pages@1: the one way a page is wired for edit mode.
 *
 * An app's or a plugin's page is a page@1 document (`engines/page.ts`). Edit mode (`amberx-edit.ts`) changes the
 * pieces of a screen it was told about (`amberx.edit.screen`: regions and parts). This module is the bridge, and the
 * only one: every app and plugin goes through these three functions, so every page is wired the same way.
 *
 *   editScreenOf(page, { app, plugin, fixed })   what is on the page, as the EditScreen edit mode takes
 *   applyPageEdits(page, edits)                  the page with the saved names, order, folds and looks on it
 *   editPageProblems(page, fixed)                what keeps a page from being wired, in plain words
 *
 * Pieces: every block of the page (nav, head, note, toolbar, badges, grid, facts, section and the blocks in it, form,
 * text, actions, skins), every tab of a nav, and every group and tool of a toolbar. A section is a `section`, a tab
 * and a tool are a `row`, everything else a `part` (the kinds edit mode knows). Rows of data in a grid are not pieces
 * (nor the blocks an opened row shows), a state block (empty, error) is not one, and the page's dialog is not read.
 *
 * Ids come from the page's own ids, so a piece is the same on every draw and an edit still fits after the page's
 * data changes: a block is its `id`, a tab `<nav id>.<tab id>`, a tool `<toolbar id>.<tool id>`, a toolbar group
 * `<toolbar id>.group-<its id, or its label in small letters>`. A name is the block's title or label.
 *
 * Regions: `top` (the page's navs, heads, badges and toolbars), `main` (its other blocks), one for each section (its
 * id), and one each for what holds pieces that only change places with each other: a nav's tabs (the nav's id), a
 * toolbar's groups (the toolbar's id) and a group's tools (the group's id). A block may go to `top`, `main` or a
 * section (never into itself); a tab stays in its nav; a group stays in its toolbar; a tool stays in its toolbar (it
 * may go to another group of it). A move that breaks this is not applied: the piece stays where it ships.
 *
 * A fixed piece (`{ piece, reason }`, the manifest's `edit.fixed`) is not handed to edit mode and no saved edit is
 * applied to it: it keeps its name, its look and its place. What is inside it (a fixed section's blocks, a fixed
 * nav's tabs) can still be edited unless it is fixed too.
 *
 * The order of a list (the page's blocks, a section's, a nav's tabs, a toolbar's groups and tools) is the page's own
 * until one of its pieces is moved; then its regions are drawn in order (`top` first, then `main`). What is not a
 * piece there (a state block, a fixed piece, a block with no id) keeps its place in the list.
 *
 * What an edit puts on a piece: its new name (in the title or label it was read from), a fold (`folded` on a
 * section) and, for a look or a fold of anything else, `edit: { collapsed?, look?, tokens? }` on the piece: the look
 * as ids and as the skin tokens a port draws it with (`lookTokens`), never a value of its own.
 *
 * Pure: no DOM, no storage, no clock. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { EDIT_LABEL_MAX, SCREEN_MAIN_REGION, cleanLook, lookTokens, type AppEdits, type EditScreen, type ScreenPart, type ScreenPartKind, type ScreenRegion } from './amberx-edit';
import type { PageDoc } from './engines/page';

export const EDIT_PAGES_CONTRACT = 'edit-pages@1';
/** The region the page's navs, heads, badges and toolbars ship in. */
export const PAGE_TOP_REGION = Object.freeze({ id: 'top', label: 'Top' });
/** The region the page's other blocks ship in (edit mode's own main region). */
export const PAGE_MAIN_REGION = SCREEN_MAIN_REGION;
/** The kinds of block that ship in the top region when they are the page's own (not inside a section). */
export const PAGE_TOP_KINDS = Object.freeze(['nav', 'head', 'badges', 'toolbar'] as const);
/** The longest id edit mode takes for a piece. */
export const EDIT_PIECE_ID_MAX = 64;

/** A piece that is not edited, and why (the manifest's `edit.fixed`). */
export interface FixedPiece { piece: string; reason: string }
export interface EditPageOptions {
  /** the app whose screen the page is on */
  app?: string;
  /** the plugin that draws the page, when it is not the app itself */
  plugin?: string;
  fixed?: ReadonlyArray<FixedPiece>;
}
/** The saved edits a page takes: the pieces that were changed and the regions that were arranged (`AppEdits`). */
export type PageEdits = Pick<AppEdits, 'parts' | 'arrange'>;

type Rec = Record<string, unknown>;
type What = 'block' | 'tab' | 'group' | 'tool';
const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = EDIT_LABEL_MAX) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const idFits = (id: string) => !!id && !id.includes('/') && id.length <= EDIT_PIECE_ID_MAX && !!slug(id);
const RESERVED: ReadonlySet<string> = new Set([PAGE_TOP_REGION.id, PAGE_MAIN_REGION.id]);

/** Something on the page that is a piece (or would be one, with an id and a name). */
interface Found {
  what: What;
  node: Rec;
  /** its own id on the page ('' = none) */
  own: string;
  /** its piece id ('' = none can be made: it, or what holds it, has no id) */
  id: string;
  name: string;
  /** where it is, for a problem's words */
  where: string;
  kind: ScreenPartKind;
  /** the region it ships in (null = what holds it cannot be a region) */
  region: string | null;
  /** a tab: its nav; a group or a tool: its toolbar */
  home: string;
  collapsed: boolean;
  /** it can be handed to edit mode: an id that fits, met once, in a region there is */
  ok: boolean;
}
interface Place { of: 'blocks' | 'tabs' | 'groups' | 'tools'; home: string; /** the section whose region it is */ owner?: Found }
interface Model { found: Found[]; regions: ScreenRegion[]; places: Map<string, Place> }

/** Everything on a page that is a piece, in the order it ships, and the regions there are. */
function read(page: unknown): Model {
  const found: Found[] = [];
  const regions: ScreenRegion[] = [{ ...PAGE_TOP_REGION }, { ...PAGE_MAIN_REGION }];
  const places = new Map<string, Place>([[PAGE_TOP_REGION.id, { of: 'blocks', home: '' }], [PAGE_MAIN_REGION.id, { of: 'blocks', home: '' }]]);
  const seen = new Set<string>();
  const add = (f: Omit<Found, 'ok'>): Found => {
    const key = slug(f.id);
    const ok = f.region !== null && idFits(f.id) && !RESERVED.has(key) && !seen.has(key);
    if (ok) seen.add(key);
    const out = { ...f, ok };
    found.push(out);
    return out;
  };
  const region = (id: string, label: string, place: Place) => { regions.push({ id, label }); places.set(id, place); };
  const blocks = (items: unknown, where: string, regionOf: (kind: string) => string | null) => {
    list(items).forEach((b, i) => {
      if (!isObj(b) || typeof b.kind !== 'string' || b.kind === 'state') return;
      const at = `${where}[${i}] ${b.kind}`;
      const own = text(b.id, 200);
      const f = add({ what: 'block', node: b, own, id: own, name: text(b.title) || text(b.label), where: at, kind: b.kind === 'section' ? 'section' : 'part', region: regionOf(b.kind), home: '', collapsed: b.kind === 'section' && b.folded === true });
      const called = f.name || f.id;
      if (b.kind === 'nav') {
        if (f.ok) region(f.id, called, { of: 'tabs', home: f.id });
        list(b.items).forEach((t, j) => {
          if (!isObj(t) || t.separator === true) return;
          const tid = text(t.id, 200);
          add({ what: 'tab', node: t, own: tid, id: own && tid ? `${own}.${tid}` : '', name: text(t.label), where: `${at} tab[${j}]`, kind: 'row', region: f.ok ? f.id : null, home: f.id, collapsed: false });
        });
      } else if (b.kind === 'toolbar') {
        if (f.ok) region(f.id, called, { of: 'groups', home: f.id });
        list(b.groups).forEach((g, j) => {
          if (!isObj(g)) return;
          const label = text(g.label);
          const gid = text(g.id, 200) || slug(label);
          const gf = add({ what: 'group', node: g, own: gid, id: own && gid ? `${own}.group-${gid}` : '', name: label, where: `${at} group[${j}]`, kind: 'part', region: f.ok ? f.id : null, home: f.id, collapsed: false });
          if (gf.ok) region(gf.id, `${called}: ${label || gid}`, { of: 'tools', home: f.id });
          list(g.items).forEach((t, k) => {
            if (!isObj(t)) return;
            const tid = text(t.id, 200);
            // a tool that is only words (`kind: 'text'`) is called by its label, else by its words
            add({ what: 'tool', node: t, own: tid, id: own && tid ? `${own}.${tid}` : '', name: text(t.label) || (t.kind === 'text' ? text(t.text) : ''), where: `${at} group[${j}] tool[${k}]`, kind: 'row', region: gf.ok ? gf.id : null, home: f.id, collapsed: false });
          });
        });
      } else if (b.kind === 'section') {
        if (f.ok) region(f.id, called, { of: 'blocks', home: '', owner: f });
        blocks(b.blocks, at, () => (f.ok ? f.id : null));
      }
    });
  };
  blocks(isObj(page) ? page.blocks : [], 'blocks', (kind) => ((PAGE_TOP_KINDS as readonly string[]).includes(kind) ? PAGE_TOP_REGION.id : PAGE_MAIN_REGION.id));
  return { found, regions, places };
}

const fixedIds = (fixed: unknown): Set<string> => new Set(list(fixed).flatMap((x) => (isObj(x) && typeof x.piece === 'string' && x.piece ? [x.piece] : [])));
const ownerOf = (page: unknown, o: EditPageOptions) => o.plugin || o.app || (isObj(page) && typeof page.screen === 'string' ? page.screen : '');

/**
 * Whether a piece may sit in a region. `regionOf` says where a section is now (so a section is never put into
 * itself, nor into a section that is inside it).
 */
function mayGo(m: Model, f: Found, regionId: string, regionOf: (section: Found) => string | null): boolean {
  const p = m.places.get(regionId);
  if (!p) return false;
  if (f.what === 'tab') return p.of === 'tabs' && p.home === f.home;
  if (f.what === 'group') return p.of === 'groups' && p.home === f.home;
  if (f.what === 'tool') return p.of === 'tools' && p.home === f.home;
  if (p.of !== 'blocks') return false;
  let at: string | null = regionId;
  for (let n = 0; at !== null && n <= m.found.length; n++) {
    const owner = m.places.get(at)?.owner;
    if (!owner) return true;
    if (owner === f) return false;
    at = regionOf(owner);
  }
  return false;
}

/**
 * What is on a page, as the EditScreen edit mode takes (`amberx.edit.screen`): its regions and its pieces, in the
 * order the page ships them. A fixed piece is left out; so is one with no id, or an id met before.
 */
export function editScreenOf(page: PageDoc, o: EditPageOptions = {}): EditScreen {
  const m = read(page);
  const fixed = fixedIds(o.fixed);
  const owner = o.plugin ? { owner: o.plugin } : {};
  const parts: ScreenPart[] = m.found.filter((f) => f.ok && !fixed.has(f.id)).map((f) => ({
    id: f.id, label: f.name || f.id, ...owner, region: f.region!, kind: f.kind, ...(f.collapsed ? { collapsed: true } : {}),
  }));
  return { regions: m.regions.map((r) => ({ ...r })), parts };
}

/** The regions each piece of a page may be moved to, by piece id (a port offers a drop only there). */
export function editPlacesOf(page: PageDoc, o: EditPageOptions = {}): Record<string, string[]> {
  const m = read(page);
  const fixed = fixedIds(o.fixed);
  const out: Record<string, string[]> = {};
  for (const f of m.found) if (f.ok && !fixed.has(f.id)) out[f.id] = m.regions.filter((r) => mayGo(m, f, r.id, (s) => s.region)).map((r) => r.id);
  return out;
}

/**
 * The page with the saved edits on it: names, order, folds and looks. The page handed in is never changed. An edit
 * of a piece that is not on the page now is left out (and stays saved: it fits again when the piece is back). A page
 * with no edits comes back as it is.
 */
export function applyPageEdits(page: PageDoc, edits: PageEdits | null | undefined, o: EditPageOptions = {}): PageDoc {
  const changes = isObj(edits?.parts) ? (edits!.parts as Rec) : {};
  const arrange = isObj(edits?.arrange) ? (edits!.arrange as Rec) : {};
  if (!isObj(page) || !Array.isArray(page.blocks) || (!Object.keys(changes).length && !Object.keys(arrange).length)) return page;
  const m = read(page);
  const fixed = fixedIds(o.fixed);
  const prefix = `${ownerOf(page, o)}/`;
  const live = m.found.filter((f) => f.ok && !fixed.has(f.id));
  const byId = new Map(live.map((f) => [f.id, f]));
  const ofNode = new Map<unknown, Found>(m.found.map((f) => [f.node, f]));

  /* ---- where every piece sits: what the arranged regions name first, the rest where it ships ---- */
  const lists: Record<string, string[]> = Object.fromEntries(m.regions.map((r) => [r.id, [] as string[]]));
  const now = new Map<string, string>(live.map((f) => [f.id, f.region!]));
  const used = new Set<string>();
  for (const r of m.regions) {
    for (const key of list(arrange[r.id])) {
      const f = typeof key === 'string' && key.startsWith(prefix) ? byId.get(key.slice(prefix.length)) : undefined;
      if (!f || used.has(f.id) || !mayGo(m, f, r.id, (s) => now.get(s.id) ?? s.region)) continue;
      lists[r.id]!.push(f.id); used.add(f.id); now.set(f.id, r.id);
    }
  }
  for (const f of live) if (!used.has(f.id)) lists[f.region!]!.push(f.id);
  const ships = (regionId: string) => live.filter((f) => f.region === regionId).map((f) => f.id).join('\u0000') === lists[regionId]!.join('\u0000');

  /* ---- a piece with its own edit on it ---- */
  const edited = (f: Found): Rec => {
    const out: Rec = { ...f.node };
    const e = changes[`${prefix}${f.id}`];
    if (!isObj(e)) return out;
    const label = text(e.label);
    if (label) out[f.what === 'block' && (typeof f.node.title === 'string' || ['head', 'section', 'note'].includes(f.node.kind as string)) ? 'title' : 'label'] = label;
    const stamp: Rec = {};
    if (typeof e.collapsed === 'boolean') { if (f.kind === 'section') out.folded = e.collapsed; else stamp.collapsed = e.collapsed; }
    const look = cleanLook(e.look);
    if (look) { stamp.look = look; stamp.tokens = lookTokens(look); }
    if (Object.keys(stamp).length) out.edit = stamp;
    return out;
  };

  /* ---- the page again, list by list ---- */
  const build = (f: Found, own: boolean): Rec => {
    const out = own ? edited(f) : { ...f.node };
    const kind = f.what === 'block' ? f.node.kind : f.what;
    if (kind === 'nav' && Array.isArray(f.node.items)) out.items = laid(f.node.items, [f.id]);
    else if (kind === 'toolbar' && Array.isArray(f.node.groups)) out.groups = laid(f.node.groups, [f.id]);
    else if (kind === 'group' && Array.isArray(f.node.items)) out.items = laid(f.node.items, [f.id]);
    else if (kind === 'section' && Array.isArray(f.node.blocks)) out.blocks = laid(f.node.blocks, [f.id]);
    return out;
  };
  /** what is not a piece here keeps its place; a fixed piece does too, with what is inside it still edited */
  const kept = (node: unknown): unknown => { const f = ofNode.get(node); return f?.ok ? build(f, false) : node; };
  const isLive = (node: unknown) => { const f = ofNode.get(node); return !!f && byId.get(f.id) === f; };
  function laid(shipped: unknown[], regionIds: string[]): unknown[] {
    if (regionIds.every(ships)) return shipped.map((n) => (isLive(n) ? build(ofNode.get(n)!, true) : kept(n)));
    const out: unknown[] = regionIds.flatMap((r) => lists[r]!.map((id) => build(byId.get(id)!, true)));
    shipped.forEach((n, i) => { if (!isLive(n)) out.splice(Math.min(i, out.length), 0, kept(n)); });
    return out;
  }
  return { ...page, blocks: laid(page.blocks, [PAGE_TOP_REGION.id, PAGE_MAIN_REGION.id]) } as PageDoc;
}

/**
 * What keeps a page from being wired for edit mode, in plain words (empty = it is wired): a block, tab or tool with
 * no id or no name, an id that is there twice or that edit mode cannot take, and a fixed piece that is not on the
 * page or has no reason.
 */
export function editPageProblems(page: PageDoc, fixed: ReadonlyArray<FixedPiece> = []): string[] {
  if (!isObj(page) || !Array.isArray(page.blocks)) return ['a page has its blocks (a page@1 document): edit mode reads them'];
  const out: string[] = [];
  const m = read(page);
  const a: Record<What, string> = { block: 'a block', tab: 'a tab', group: 'a toolbar group', tool: 'a tool' };
  const twice = new Map<string, Found[]>();
  for (const f of m.found) {
    if (f.what === 'group' && !f.name) { out.push(`${f.where}: a toolbar group needs a label (its name, and what its id is made from)`); continue; }
    if (!f.own) out.push(`${f.where}: ${a[f.what]} needs an id, so an edit still fits it after the page's data changes`);
    else if (f.id && !idFits(f.id)) out.push(`${f.where}: the id "${f.id}" is one edit mode cannot take (no "/", at most ${EDIT_PIECE_ID_MAX} characters, a letter or a number in it)`);
    else if (f.id && RESERVED.has(slug(f.id))) out.push(`${f.where}: "${f.id}" is the name of a place on every page (top, main); give it another id`);
    else if (f.id) twice.set(slug(f.id), [...(twice.get(slug(f.id)) ?? []), f]);
    if (!f.name) out.push(`${f.where}${f.own ? ` "${f.own}"` : ''}: ${a[f.what]} needs a name (${f.what === 'block' ? 'a title or a label' : 'a label'}): what edit mode calls it`);
  }
  for (const same of twice.values()) {
    if (same.length < 2) continue;
    const ids = [...new Set(same.map((f) => f.id))];
    out.push(`the id "${ids[0]}" is there twice (${same.map((f) => f.where).join(' and ')})${ids.length > 1 ? `: ${ids.map((x) => `"${x}"`).join(' and ')} read the same to edit mode` : ''}; every piece needs an id of its own`);
  }
  if (!Array.isArray(fixed)) { out.push('fixed is a list of { piece: "id", reason: "why" }'); return out; }
  const ids = new Set(m.found.map((f) => f.id).filter(Boolean));
  const named = new Set<string>();
  fixed.forEach((x: unknown, i) => {
    if (!isObj(x) || typeof x.piece !== 'string' || !x.piece) { out.push(`fixed[${i}]: names its piece and says why ({ piece: "id", reason: "why" })`); return; }
    if (named.has(x.piece)) out.push(`the fixed piece "${x.piece}" is listed twice`);
    named.add(x.piece);
    if (!ids.has(x.piece)) out.push(`the fixed piece "${x.piece}" is not on the page`);
    if (!text(x.reason, 400)) out.push(`the fixed piece "${x.piece}" needs a reason: why it cannot be edited`);
  });
  return out;
}
