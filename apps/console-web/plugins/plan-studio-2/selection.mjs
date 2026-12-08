/**
 * Plan Studio 2.0 selection core (pure, no IO): a multi-select over one plan of the plan-tree@1 document, made into ONE
 * build. The page, the CLI (selection-build.mjs) and any other surface share these two functions.
 *
 *   normalizeSelection(tree, planId, itemIds, { whole })
 *     → { planId, plan: {id,title}, whole, items: [ids in tree order], dropped: [unknown ids], subsumed: [ids] }
 *     Unknown ids (not in the tree, or not inside the plan) are dropped. A selected ancestor subsumes its selected
 *     descendants at any depth. The plan root in the list, or an empty list with whole = true, is the whole plan
 *     (items = [planId]). Throws SelectionError (field 'plan') when the plan is not in the tree.
 *
 *   composeBuild(tree, planId, selection, { title, said })
 *     → { title, body, sources: [{ planId, itemId, path }], notes: [], said }
 *     `selection` is normalizeSelection's answer or a plain list of ids. The body lists each selected item with its
 *     path, its own text and its nested children as planning notes. Default title: the plan title (whole plan), else
 *     '<plan title>: <first item> (+N more)'.
 */
import * as tc from './web/tree-core.mjs';

export const SCHEMA = 'plan-selection@1';
export const TITLE_MAX = 300;
export const BODY_MAX = 8000;

export class SelectionError extends Error {
  constructor(message, field = 'items') { super(message); this.code = 'invalid_selection'; this.field = field; }
}

const itemsOf = (tree) => (Array.isArray(tree?.items) ? tree.items : []);
const indexOf = (tree) => new Map(itemsOf(tree).map((i) => [i.id, i]));
const kids = (tree, parent) => itemsOf(tree).filter((i) => (i.parent ?? null) === parent).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Ids of the item's ancestors, nearest first (cycle-safe). */
function ancestorIds(byId, id) {
  const out = []; const seen = new Set([id]);
  for (let p = byId.get(id)?.parent ?? null; p && !seen.has(p); p = byId.get(p)?.parent ?? null) { out.push(p); seen.add(p); }
  return out;
}
/** Every item under `id` in tree order (depth first). */
function under(tree, id, depth = 1, out = [], seen = new Set([id])) {
  for (const c of kids(tree, id)) { if (seen.has(c.id)) continue; seen.add(c.id); out.push({ item: c, depth }); under(tree, c.id, depth + 1, out, seen); }
  return out;
}
/** The path of an item as the page shows it: titles from the top level down, joined with ' › '. */
export function pathOf(tree, id) {
  const byId = indexOf(tree);
  if (!byId.has(id)) return '';
  return [...ancestorIds(byId, id).reverse(), id].map((x) => byId.get(x)?.title ?? '').join(' › ');
}

export function normalizeSelection(tree, planId, itemIds = [], { whole = false } = {}) {
  const byId = indexOf(tree);
  const pid = String(planId ?? '').trim();
  const plan = byId.get(pid);
  if (!pid || !plan) throw new SelectionError(pid ? `no plan "${pid}" in Plan Studio` : 'name the plan (--plan <planId>)', 'plan');
  const asked = [...new Set((Array.isArray(itemIds) ? itemIds : [itemIds]).map((x) => String(x ?? '').trim()).filter(Boolean))];
  const inPlan = (id) => id === pid || ancestorIds(byId, id).includes(pid);
  const dropped = asked.filter((id) => !byId.has(id) || !inPlan(id));
  const known = asked.filter((id) => !dropped.includes(id));
  const base = { $axf: SCHEMA, planId: pid, plan: { id: pid, title: plan.title ?? '' }, dropped };
  if (known.includes(pid) || (whole === true && !asked.length)) {
    return { ...base, whole: true, items: [pid], subsumed: known.filter((id) => id !== pid) };
  }
  const picked = new Set(known);
  const subsumed = known.filter((id) => ancestorIds(byId, id).some((a) => picked.has(a)));
  const keep = new Set(known.filter((id) => !subsumed.includes(id)));
  // tree order, so the body and the default title follow the plan as it is drawn
  const order = under(tree, pid).map((x) => x.item.id).filter((id) => keep.has(id));
  return { ...base, whole: false, items: order, subsumed };
}

/** The default title: the plan title (whole plan), else '<plan title>: <first item> (+N more)'. */
export function defaultTitle(tree, sel) {
  const byId = indexOf(tree);
  const planTitle = String(sel.plan?.title ?? byId.get(sel.planId)?.title ?? '').trim();
  if (sel.whole) return clip(planTitle, TITLE_MAX);
  const first = String(byId.get(sel.items[0])?.title ?? '').trim();
  const more = sel.items.length - 1;
  return clip(`${planTitle}: ${first}${more > 0 ? ` (+${more} more)` : ''}`, TITLE_MAX);
}

const firstLines = (s, n = 400) => String(s ?? '').trim().replace(/\s+\n/g, '\n').slice(0, n);
const mark = (i) => (tc.CHECKABLE.has(i.kind) ? (i.done ? '[x] ' : '[ ] ') : '');

export function composeBuild(tree, planId, selection, { title = '', said = '' } = {}) {
  const sel = Array.isArray(selection) || selection == null ? normalizeSelection(tree, planId, selection ?? []) : selection;
  if (!sel.items?.length) throw new SelectionError('nothing is selected: pick at least one item, or the whole plan', 'items');
  const byId = indexOf(tree);
  const pid = sel.planId || planId;
  const sources = sel.items.map((id) => ({ planId: pid, itemId: id, path: pathOf(tree, id) }));
  const notes = [];
  const parts = [sel.whole
    ? `Built from the whole Plan Studio 2.0 plan "${sel.plan?.title ?? ''}" (${pid}).`
    : `Built from ${sel.items.length} selected item${sel.items.length === 1 ? '' : 's'} of the Plan Studio 2.0 plan "${sel.plan?.title ?? ''}" (${pid}).`];
  sel.items.forEach((id, n) => {
    const it = byId.get(id);
    const lines = [`## ${n + 1}. ${it.title ?? ''}`, `Path: ${sources[n].path}`, `Item: ${id} (${it.kind ?? 'item'})`];
    if (String(it.body ?? '').trim()) lines.push('', firstLines(it.body, 2000));
    const nested = under(tree, id);
    if (nested.length) {
      lines.push('', 'Planning notes:');
      for (const { item: c, depth } of nested) {
        const body = firstLines(c.body, 300).replace(/\n+/g, ' ');
        const line = `${mark(c)}${c.title ?? ''}${body ? `: ${body}` : ''}`;
        lines.push(`${'  '.repeat(depth - 1)}- ${line}`);
        notes.push(`${pathOf(tree, c.id)}${body ? `: ${body}` : ''}`);
      }
    }
    parts.push(lines.join('\n'));
  });
  const body = clip(parts.join('\n\n'), BODY_MAX);
  const t = String(title ?? '').trim();
  return { title: t ? clip(t, TITLE_MAX) : defaultTitle(tree, sel), body, sources, notes, said: String(said ?? '') };
}
