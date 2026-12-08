/**
 * features@1 — the features table: one row per feature (pure, IO-free; framework/spec/FEATURES.md).
 *
 * One table replaces three things that each held part of the answer to "what does this framework have":
 *   framework/catalog/status.json   id → { status, wave, module?, notes? }      the catalog's status map
 *   tracker.json                    tracker@1: the catalog joined with that map   (generated)
 *   _claude/builds/shipped/*.json   shipped-manifest@1: one per landed build      (the Shipped features manifests)
 *
 * A row lives at `features/<id>.json` in namespace `features` (data-store@1; table `features` on axf-data). The IO
 * side is framework/cli/features.mjs.
 *
 *   features@1 = {
 *     $axf, id, title, status, kind, area, category, module, plugin, app, wave, build, branch, pr, source,
 *     shippedAt, createdAt, updatedAt, updatedBy,                         the table's columns
 *     notes, tag, parent, order,                                          catalog fields (kept as extra)
 *     catalog: { copies: [{ from, status?, statusIndex?, tracker?, trackerIndex?, trackerHead? }] },
 *                                                                         what each imported copy said, verbatim
 *     shipped: shipped-manifest@1,                                        the whole manifest, verbatim
 *     imported: { at, by, sources: [...] },
 *     …any other field a writer put on the row (never dropped)
 *   }
 *
 *   status   built | partial | placeholder | planned      a catalog feature (the tracker's words)
 *            shipped                                      a build that landed (a Shipped features manifest)
 *   kind     catalog | shipped | manual
 *   source   catalog | shipped-manifest | manual
 */
export const SCHEMA = 'features@1';
export const VERSION = 1;
export const NAMESPACE = 'features';
export const CATALOG_STATUSES = ['built', 'partial', 'placeholder', 'planned'];
export const STATUSES = [...CATALOG_STATUSES, 'shipped'];
export const KINDS = ['catalog', 'shipped', 'manual'];
export const SOURCES = ['catalog', 'shipped-manifest', 'manual'];
/** A feature id: one key segment before `.json` (a file name longer than 80 characters is shortened by the data layer). */
export const ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/;
/** The table's columns (services/axf-data/tables.py FEATURE_COLS), in order; everything else on a row is `extra`. */
export const COLUMNS = ['$axf', 'id', 'title', 'status', 'kind', 'area', 'category', 'module', 'plugin', 'app', 'wave', 'build', 'branch', 'pr', 'source', 'shippedAt', 'createdAt', 'updatedAt', 'updatedBy'];
/** Fields `set` may change (the id, the schema and the stamps are the table's own). */
export const SETTABLE = ['title', 'status', 'kind', 'area', 'category', 'module', 'plugin', 'app', 'wave', 'build', 'branch', 'pr', 'shippedAt', 'notes', 'tag', 'parent'];
const TEXT = { title: 2000, area: 120, category: 200, module: 120, plugin: 120, app: 120, build: 200, branch: 300, shippedAt: 40, notes: 20000, tag: 60, parent: 200 };

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const int = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

/** Same JSON value? Key order does not count. */
export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isObj(a) && isObj(b)) { const ka = Object.keys(a); return ka.length === Object.keys(b).length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k])); }
  return false;
}
export const validId = (id) => typeof id === 'string' && ID.test(id) && id !== '.' && id !== '..';
/** The row's file name under the namespace folder. */
export const fileOf = (id) => { if (!validId(id)) fail('invalid_id', `not a feature id: ${str(id, 80)}`); return `${id}.json`; };
export const keyOf = (id) => `${NAMESPACE}/${fileOf(id)}`;

/**
 * A stored document → a row with every column present. Unknown fields are kept as they are; a status or kind the
 * table does not know reads as `planned` / `manual`. Returns null for something that is not a row.
 */
export function norm(doc, id = '') {
  if (!isObj(doc)) return null;
  const rid = validId(doc.id) ? doc.id : id;
  if (!validId(rid)) return null;
  const { $axf: _s, id: _i, ...rest } = doc;
  const kind = KINDS.includes(doc.kind) ? doc.kind : 'manual';
  return ordered({
    ...rest,
    $axf: SCHEMA,
    id: rid,
    title: str(doc.title, TEXT.title) || rid,
    status: STATUSES.includes(doc.status) ? doc.status : 'planned',
    kind,
    area: str(doc.area, TEXT.area),
    category: str(doc.category, TEXT.category),
    module: str(doc.module, TEXT.module),
    plugin: str(doc.plugin, TEXT.plugin),
    app: str(doc.app, TEXT.app),
    wave: int(doc.wave),
    build: str(doc.build, TEXT.build),
    branch: str(doc.branch, TEXT.branch),
    pr: int(doc.pr),
    source: SOURCES.includes(doc.source) ? doc.source : (kind === 'catalog' ? 'catalog' : kind === 'shipped' ? 'shipped-manifest' : 'manual'),
    shippedAt: str(doc.shippedAt, TEXT.shippedAt),
    createdAt: str(doc.createdAt, 40),
    updatedAt: str(doc.updatedAt, 40),
    updatedBy: str(doc.updatedBy, 120),
  });
}
/** Columns first (in table order), then the rest: the order a row is written in. */
export function ordered(row) {
  const out = {};
  for (const c of COLUMNS) out[c] = row[c];
  for (const k of Object.keys(row)) if (!(k in out)) out[k] = row[k];
  return out;
}
/** A row without the imported originals (`catalog`, `shipped`): what a list shows. */
export function brief(row) { const { catalog: _c, shipped: _s, imported: _i, ...rest } = row; return rest; }

/**
 * Apply a change to a row (or create one when `row` is null). → the next row.
 * Throws { code: 'invalid_id' | 'invalid_field' | 'invalid_status' | 'invalid_kind' | 'missing_title' }.
 */
export function applySet(row, id, patch, { by = '', now = new Date().toISOString() } = {}) {
  if (!validId(id)) fail('invalid_id', `not a feature id: ${str(id, 80)}`);
  if (!isObj(patch)) fail('invalid_field', 'the change is not an object');
  for (const k of Object.keys(patch)) if (!SETTABLE.includes(k)) fail('invalid_field', `"${k}" cannot be set (fields: ${SETTABLE.join(', ')})`);
  if (patch.status !== undefined && !STATUSES.includes(patch.status)) fail('invalid_status', `unknown status "${str(patch.status, 40)}" (${STATUSES.join(' | ')})`);
  if (patch.kind !== undefined && !KINDS.includes(patch.kind)) fail('invalid_kind', `unknown kind "${str(patch.kind, 40)}" (${KINDS.join(' | ')})`);
  const cur = row ? norm(row, id) : null;
  if (!cur && !str(patch.title).trim()) fail('missing_title', `"${id}" is not in the table: a new feature needs a title`);
  const next = cur ? { ...cur } : { id, kind: 'manual', source: 'manual', status: 'planned', createdAt: now };
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'wave' || k === 'pr') next[k] = int(v);
    else if (k === 'status' || k === 'kind') next[k] = v;
    else next[k] = str(v, TEXT[k]);
  }
  next.createdAt = next.createdAt || now;
  next.updatedAt = now;
  next.updatedBy = str(by, 120);
  return norm(next, id);
}

/** Rows that match a filter: { status, kind, area, category, module, plugin, app, build, source, parent, search }. */
export function filterRows(rows, f = {}) {
  const q = str(f.search, 200).trim().toLowerCase();
  const eq = ['status', 'kind', 'area', 'category', 'module', 'plugin', 'app', 'build', 'source', 'parent'].filter((k) => f[k] !== undefined && f[k] !== '');
  return rows.filter((r) => eq.every((k) => String(r[k] ?? '') === String(f[k]))
    && (!q || [r.id, r.title, r.notes, r.module, r.plugin, r.app, r.category, r.area, r.build].some((v) => String(v ?? '').toLowerCase().includes(q))));
}
/** Catalog order (the tracker's), then shipped builds newest first, then the rest by id. */
export function sortRows(rows) {
  const rank = (r) => (r.kind === 'catalog' ? 0 : r.kind === 'shipped' ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b)
    || (a.kind === 'catalog' ? (Number.isFinite(a.order) ? a.order : 1e9) - (Number.isFinite(b.order) ? b.order : 1e9) : 0)
    || (a.kind === 'shipped' ? String(b.shippedAt).localeCompare(String(a.shippedAt)) : 0)
    || a.id.localeCompare(b.id));
}
/** Counts by status and by kind. */
export function countRows(rows) {
  const by = (k) => { const o = {}; for (const r of rows) o[r[k]] = (o[r[k]] || 0) + 1; return o; };
  return { total: rows.length, status: by('status'), kind: by('kind') };
}
/**
 * The tracker's summary (tracker@1 `summary`): per area, the catalog features that are nobody's child, by status, with
 * the total and the built share in percent. Takes rows or tracker items (`area` or `tab`).
 */
export function summaryOf(items) {
  const out = {};
  for (const it of items) {
    if (it.kind !== undefined && it.kind !== 'catalog') continue;
    const tab = it.area ?? it.tab;
    if (!tab || it.parent) continue;
    out[tab] ??= { ...Object.fromEntries(CATALOG_STATUSES.map((s) => [s, 0])), total: 0, coverage: 0 };
    if (CATALOG_STATUSES.includes(it.status)) out[tab][it.status] += 1;
    out[tab].total += 1;
  }
  for (const s of Object.values(out)) s.coverage = s.total ? Math.round((s.built / s.total) * 100) : 0;
  return out;
}

// ── the one-time import ──

/** The area a manifest touched most: [{ kind, id, files }] → { kind, id } of the one with the most files. */
function mainArea(areas, kind) {
  let best = null;
  for (const a of Array.isArray(areas) ? areas : []) {
    if (!isObj(a) || (kind && a.kind !== kind)) continue;
    const n = Array.isArray(a.files) ? a.files.length : int(a.files);
    if (!best || n > best.n) best = { kind: str(a.kind, 40), id: str(a.id, 120), n };
  }
  return best;
}
/**
 * The rows an import would write. Pure: the caller reads the sources and writes the rows.
 *
 *   sources = {
 *     copies:    [{ from, status, tracker }]   the status map and the tracker of each place that holds a copy (the live
 *                                              hub copy first, then the repo's): the first copy that knows a field
 *                                              wins, a later copy fills what is missing, and every copy's own entry is
 *                                              kept verbatim under `catalog.copies` when it differs
 *     manifests: [shipped-manifest@1]          raw, as stored
 *   }
 *   → { rows, conflicts: [{ id, field, kept, from, other, otherFrom }], clashes: [id], skipped: [{ what, why }] }
 *
 * `clashes` (a build and a catalog feature with the same id) must be empty before anything is written.
 */
export function planImport(sources, { now = new Date().toISOString(), by = 'import' } = {}) {
  const copies = (Array.isArray(sources?.copies) ? sources.copies : []).filter((c) => isObj(c) && (isObj(c.status) || isObj(c.tracker)));
  const skipped = []; const conflicts = []; const rows = new Map();
  const names = [];
  const cat = new Map(); // id → [{ from, status?, statusIndex?, tracker?, trackerIndex?, trackerHead? }]
  const take = (id, from) => { if (!cat.has(id)) cat.set(id, []); const l = cat.get(id); let e = l.find((x) => x.from === from); if (!e) { e = { from }; l.push(e); } return e; };
  for (const c of copies) {
    const from = str(c.from, 60) || `copy-${names.length + 1}`; names.push(from);
    if (isObj(c.status)) Object.entries(c.status).forEach(([id, e], i) => {
      if (!validId(id)) { skipped.push({ what: `${from} status "${str(id, 80)}"`, why: 'not a feature id' }); return; }
      Object.assign(take(id, from), { status: e, statusIndex: i });
    });
    const items = Array.isArray(c.tracker?.items) ? c.tracker.items : [];
    const { items: _items, summary: _summary, ...head } = isObj(c.tracker) ? c.tracker : {};
    items.forEach((it, i) => {
      if (!isObj(it) || !validId(it.id)) { skipped.push({ what: `${from} tracker item ${i}`, why: 'not a feature id' }); return; }
      const e = take(it.id, from);
      if (e.tracker !== undefined) { skipped.push({ what: `${from} tracker item ${i} "${it.id}"`, why: 'the id is listed twice' }); return; }
      Object.assign(e, { tracker: it, trackerIndex: i, trackerHead: head });
    });
  }
  for (const [id, list] of cat) {
    // the first copy that has a field wins; later copies fill what is missing; a different value is a conflict (kept, listed)
    const pick = (field, get) => {
      let val; let from = '';
      for (const e of list) {
        const v = get(e);
        if (v === undefined || v === null || v === '') continue;
        if (!from) { val = v; from = e.from; } else if (!same(v, val)) conflicts.push({ id, field, kept: val, from, other: v, otherFrom: e.from });
      }
      return val;
    };
    const st = (e) => (isObj(e.status) ? e.status : {});
    const tr = (e) => (isObj(e.tracker) ? e.tracker : {});
    const status = pick('status', (e) => st(e).status ?? tr(e).status);
    const first = list[0]; const order = list.map((e) => e.trackerIndex).find((n) => n !== undefined);
    // a copy's entry is kept when it is the first, or says something the first does not
    const keep = list.filter((e, i) => i === 0 || !same(e.status, first.status) || !same(e.tracker, first.tracker) || !same(e.trackerHead, first.trackerHead));
    rows.set(id, norm({
      id,
      title: pick('title', (e) => tr(e).title),
      status: STATUSES.includes(status) ? status : 'planned',
      kind: 'catalog',
      area: pick('area', (e) => tr(e).tab),
      category: pick('category', (e) => tr(e).group),
      module: pick('module', (e) => st(e).module ?? tr(e).module),
      wave: pick('wave', (e) => st(e).wave ?? tr(e).wave),
      source: 'catalog',
      createdAt: now, updatedAt: now, updatedBy: by,
      notes: str(pick('notes', (e) => st(e).notes ?? st(e).note ?? tr(e).notes), TEXT.notes),
      tag: str(pick('tag', (e) => tr(e).tag), TEXT.tag),
      parent: str(pick('parent', (e) => tr(e).parent), TEXT.parent),
      ...(order !== undefined ? { order } : {}),
      catalog: { copies: keep, same: list.filter((e) => !keep.includes(e)).map((e) => e.from) },
      imported: { at: now, by, sources: list.flatMap((e) => [e.status !== undefined ? `${e.from}:status.json` : '', e.tracker !== undefined ? `${e.from}:tracker.json` : '']).filter(Boolean) },
    }));
  }
  const clashes = [];
  for (const m of Array.isArray(sources?.manifests) ? sources.manifests : []) {
    const id = isObj(m) && isObj(m.build) ? m.build.id : '';
    if (!validId(id)) { skipped.push({ what: `manifest "${str(isObj(m) ? m.id : '', 80)}"`, why: 'no build id' }); continue; }
    if (rows.has(id)) { if (rows.get(id).kind === 'catalog') clashes.push(id); else skipped.push({ what: `manifest "${id}"`, why: 'the build has two manifests' }); continue; }
    const top = mainArea(m.areas);
    rows.set(id, norm({
      id,
      title: str(m.build.title, TEXT.title) || id,
      status: 'shipped',
      kind: 'shipped',
      area: top ? top.kind : '',
      category: str(m.build.category, TEXT.category),
      plugin: mainArea(m.areas, 'plugin')?.id || '',
      app: mainArea(m.areas, 'app')?.id || '',
      build: id,
      branch: str(m.branch, TEXT.branch),
      pr: int(isObj(m.pr) ? m.pr.number : m.pr),
      source: 'shipped-manifest',
      shippedAt: str(m.shippedAt || m.landedAt || m.mergedAt, 40),
      createdAt: now, updatedAt: now, updatedBy: by,
      shipped: m,
      imported: { at: now, by, sources: [`shipped/${id}.json`] },
    }));
  }
  return { rows: [...rows.values()], conflicts, clashes, skipped, copies: names };
}

/**
 * Does the table hold everything the sources hold? Every status entry and tracker item of every copy, the tracker's
 * head fields, and every manifest must be found verbatim on a row; the tracker's summary must be what `summaryOf`
 * computes from its items (it is derived, so it is not stored). → { ok, checked, lost: [{ what, why }] }
 */
export function verifyImport(rows, sources) {
  const by = new Map(rows.map((r) => [r.id, r]));
  const lost = []; let checked = 0;
  const entries = (id, from) => { const c = by.get(id)?.catalog; const l = Array.isArray(c?.copies) ? c.copies : []; const own = l.filter((e) => e.from === from); return own.length ? own : (Array.isArray(c?.same) && c.same.includes(from) ? l.slice(0, 1) : []); };
  for (const c of Array.isArray(sources?.copies) ? sources.copies : []) {
    const from = c.from;
    for (const [id, e] of Object.entries(isObj(c.status) ? c.status : {})) {
      checked += 1;
      if (!by.has(id)) lost.push({ what: `${from} status "${id}"`, why: 'no row' });
      else if (!entries(id, from).some((x) => same(x.status, e))) lost.push({ what: `${from} status "${id}"`, why: 'the row does not hold this entry' });
    }
    if (!isObj(c.tracker)) continue;
    const { items, summary, ...head } = c.tracker;
    for (const it of Array.isArray(items) ? items : []) {
      checked += 1;
      if (!by.has(it?.id)) lost.push({ what: `${from} tracker "${it?.id}"`, why: 'no row' });
      else if (!entries(it.id, from).some((x) => same(x.tracker, it) && same(x.trackerHead, head))) lost.push({ what: `${from} tracker "${it.id}"`, why: 'the row does not hold this item or the tracker head' });
    }
    if (summary !== undefined) { checked += 1; if (!same(summaryOf(Array.isArray(items) ? items : []), summary)) lost.push({ what: `${from} tracker summary`, why: 'not what the items add up to' }); }
  }
  for (const m of Array.isArray(sources?.manifests) ? sources.manifests : []) {
    checked += 1;
    const id = m?.build?.id;
    if (!by.has(id)) lost.push({ what: `manifest "${id}"`, why: 'no row' });
    else if (!same(by.get(id).shipped, m)) lost.push({ what: `manifest "${id}"`, why: 'the row does not hold this manifest' });
  }
  return { ok: lost.length === 0, checked, lost };
}
/** The status map a copy held, rebuilt from the rows (entry order as imported). */
export function exportStatus(rows, from) {
  const list = [];
  for (const r of rows) for (const e of pickCopy(r, from)) if (e.status !== undefined) list.push([e.statusIndex ?? 1e9, r.id, e.status]);
  return Object.fromEntries(list.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).map(([, id, e]) => [id, e]));
}
/** The tracker@1 document a copy held, rebuilt from the rows. */
export function exportTracker(rows, from) {
  const list = []; let head = null;
  for (const r of rows) for (const e of pickCopy(r, from)) if (e.tracker !== undefined) { list.push([e.trackerIndex ?? 1e9, e.tracker]); head ??= e.trackerHead; }
  if (!list.length) return null;
  const items = list.sort((a, b) => a[0] - b[0]).map(([, it]) => it);
  return { ...(head || {}), summary: summaryOf(items), items };
}
function pickCopy(row, from) {
  const c = row?.catalog; const l = Array.isArray(c?.copies) ? c.copies : [];
  const own = l.filter((e) => !from || e.from === from);
  if (own.length) return own.slice(0, 1);
  return Array.isArray(c?.same) && c.same.includes(from) ? l.slice(0, 1) : [];
}
