/**
 * Menu building for the IDE shell (pure, no DOM): turns what plugins registered through
 * host.menus.add(menuId, item) and host.actions.add(id, def) into the trees the shell draws.
 *
 * Menu item contract (every field but one of id / title / action / separator is optional):
 *   id          stable id; an item registered later under the same id replaces the earlier one in place
 *   title       text shown (label is accepted too); falls back to the bound action's title
 *   icon        framework icon name
 *   action      id of a host action to run; params are passed to it
 *   shortcut    "Mod+S" style default shortcut (shown in the menu, bound by the shell)
 *   parent      id of the item this one sits under (submenu); children: [...] nests inline instead
 *   menu        application menu only: id or title of the top-level menu a loose item belongs to
 *   group       items of one group stay together; a separator is drawn between groups
 *   order       number, lower first (default 100); ties keep registration order
 *   separator   true for an explicit separator
 *   when        function(ctx) → boolean, or a context kind / list of kinds ("pane", "file", …) the item shows for
 *   checked     boolean or function(ctx): draws a check mark (toggle items)
 *   disabled    boolean or function(ctx)
 *   danger      destructive action (confirm styling)
 *   badge       short text or number shown at the end of the row (navigation menu)
 *   toolbar     true | { order, group, label }: also show the item in the shared toolbar
 *
 * Nothing a plugin registers is silently lost: an item whose parent is missing is kept at the top level, an item
 * whose action is not registered is shown disabled, and a throwing `when` / `checked` only hides that one item.
 */

export const MENU_IDS = ['nav', 'app', 'context'];
export const DEFAULT_ORDER = 100;

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const slug = (s) => str(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Title for an action id with no title of its own: "project.saveAs" → "Project: Save as". */
export function titleFromId(id) {
  const text = str(id);
  if (!text) return '';
  const words = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').trim().toLowerCase();
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  const parts = text.split(/[.:/]/).filter(Boolean).map(words);
  if (parts.length < 2) return cap(parts[0] ?? '');
  return `${cap(parts.slice(0, -1).join(' '))}: ${cap(parts[parts.length - 1])}`;
}

/** One action parameter, from either an array of descriptors or a { name: type | descriptor } object. */
function normalizeParam(name, raw) {
  const d = isObj(raw) ? raw : { type: str(raw) || 'string' };
  const options = Array.isArray(d.options ?? d.enum)
    ? (d.options ?? d.enum).map((o) => (isObj(o) ? { value: o.value ?? o.id, label: str(o.label ?? o.title ?? o.name) || String(o.value ?? o.id) } : { value: o, label: String(o) }))
    : null;
  const type = options ? 'choice' : (str(d.type).toLowerCase() || 'string');
  return {
    name: str(d.name ?? name), type, label: str(d.label ?? d.title) || titleFromId(d.name ?? name),
    description: str(d.description), required: d.required === true, options,
    ...(d.default !== undefined ? { default: d.default } : {}),
  };
}

export function normalizeParams(raw) {
  if (Array.isArray(raw)) return raw.map((p, i) => (typeof p === 'string' ? normalizeParam(p, {}) : normalizeParam(p?.name ?? `arg${i}`, p))).filter((p) => p.name);
  if (isObj(raw)) {
    // JSON-Schema shaped ({ type:'object', properties, required }) or a plain { name: descriptor } map
    const props = isObj(raw.properties) ? raw.properties : raw;
    const required = Array.isArray(raw.required) ? raw.required : [];
    return Object.entries(props).map(([name, d]) => {
      const p = normalizeParam(name, d);
      return required.includes(name) ? { ...p, required: true } : p;
    });
  }
  return [];
}

/** An action as the shell reads it. `def` is what a plugin passed to host.actions.add(id, def). */
export function normalizeAction(id, def) {
  const d = isObj(def) ? def : typeof def === 'function' ? { run: def } : {};
  const key = str(id ?? d.id);
  if (!key) return null;
  const title = str(d.title ?? d.label) || titleFromId(key);
  const category = str(d.category) || (key.includes('.') ? titleFromId(key.split('.')[0]) : 'General');
  return {
    id: key, title, category, description: str(d.description), icon: str(d.icon), shortcut: str(d.shortcut),
    params: normalizeParams(d.params), voice: Array.isArray(d.voice) ? d.voice.map(str).filter(Boolean) : [],
    danger: d.danger === true || d.destructive === true, hidden: d.hidden === true || d.palette === false,
    toolbar: d.toolbar ?? null, enabled: d.enabled, run: typeof d.run === 'function' ? d.run : null,
  };
}

/** Map of id → normalised action from an array, a Map or a plain object of definitions. */
export function actionIndex(actions) {
  const out = new Map();
  const put = (id, def) => { const a = normalizeAction(id, def); if (a) out.set(a.id, a); };
  if (actions instanceof Map) for (const [id, def] of actions) put(id, def);
  else if (Array.isArray(actions)) for (const a of actions) { if (Array.isArray(a)) put(a[0], a[1]); else if (isObj(a)) put(a.id, a); }
  else if (isObj(actions)) for (const [id, def] of Object.entries(actions)) put(id, def);
  return out;
}

let anon = 0;
/** One registered item, normalised. Returns null for something that cannot be shown at all. */
export function normalizeItem(raw, index = 0) {
  if (!isObj(raw)) return null;
  const separator = raw.separator === true || raw.type === 'separator';
  const title = str(raw.title ?? raw.label ?? raw.name);
  const action = str(raw.action ?? raw.actionId ?? raw.command);
  const children = Array.isArray(raw.children ?? raw.items ?? raw.submenu) ? (raw.children ?? raw.items ?? raw.submenu) : null;
  if (!separator && !title && !action && !str(raw.id) && !children) return null;
  const id = str(raw.id) || (separator ? `sep-${index}-${anon++}` : action || slug(title) || `item-${index}`);
  const order = Number.isFinite(Number(raw.order)) && raw.order !== null && raw.order !== '' ? Number(raw.order) : DEFAULT_ORDER;
  return {
    id, title, icon: str(raw.icon), action, params: raw.params, shortcut: str(raw.shortcut ?? raw.key),
    parent: str(raw.parent ?? raw.parentId), menu: str(raw.menu), group: str(raw.group), order, index, separator,
    when: raw.when, checked: raw.checked, disabled: raw.disabled, danger: raw.danger === true,
    badge: raw.badge, description: str(raw.description), toolbar: raw.toolbar ?? null, active: raw.active,
    children: children ? children.map((c, i) => normalizeItem(c, i)).filter(Boolean) : [],
  };
}

function passes(when, ctx) {
  if (when === undefined || when === null || when === true) return true;
  if (when === false) return false;
  if (typeof when === 'function') { try { return !!when(ctx ?? {}); } catch { return false; } }
  const want = (Array.isArray(when) ? when : [when]).map(str).filter(Boolean);
  if (!want.length) return true;
  const have = new Set([str(ctx?.kind), ...(Array.isArray(ctx?.kinds) ? ctx.kinds.map(str) : [])].filter(Boolean));
  return want.some((k) => have.has(k));
}

function flag(value, ctx) {
  if (typeof value === 'function') { try { return !!value(ctx ?? {}); } catch { return false; } }
  return value === true;
}

/** Later registrations under an id replace the earlier item but keep its place in the list. */
function dedupe(items) {
  const at = new Map();
  const out = [];
  for (const it of items) {
    if (at.has(it.id)) out[at.get(it.id)] = { ...it, index: out[at.get(it.id)].index };
    else { at.set(it.id, out.length); out.push(it); }
  }
  return out;
}

/** Links `parent` references into a tree. Orphans and cycles stay at the top level. */
function link(items) {
  const byId = new Map(items.map((it) => [it.id, { ...it, children: [...it.children] }]));
  const reaches = (from, target) => { for (let cur = byId.get(from), n = 0; cur && n < 64; cur = byId.get(cur.parent), n++) if (cur.id === target) return true; return false; };
  const roots = [];
  for (const it of byId.values()) {
    const parent = it.parent && it.parent !== it.id ? byId.get(it.parent) : null;
    if (parent && !reaches(parent.id, it.id)) parent.children.push(it);
    else roots.push(it);
  }
  return roots;
}

/** Sorts one level, clusters groups and places separators (none leading, trailing or doubled). */
function arrange(nodes) {
  const sorted = [...nodes].sort((a, b) => a.order - b.order || a.index - b.index);
  const groups = [];
  const where = new Map();
  for (const n of sorted) {
    // an ungrouped item is its own run; an explicit separator always breaks the run
    if (n.type === 'separator' || !n.group) { groups.push({ key: null, nodes: [n] }); continue; }
    if (!where.has(n.group)) { where.set(n.group, groups.length); groups.push({ key: n.group, nodes: [] }); }
    groups[where.get(n.group)].nodes.push(n);
  }
  const out = [];
  const sep = (id) => ({ type: 'separator', id });
  let prevKey;
  groups.forEach((g, gi) => {
    const first = g.nodes[0];
    if (first.type === 'separator') { out.push(sep(first.id)); prevKey = undefined; return; }
    const boundary = gi > 0 && prevKey !== undefined && (g.key !== null || prevKey !== null) && g.key !== prevKey;
    if (boundary) out.push(sep(`sep-before-${first.id}`));
    out.push(...g.nodes);
    prevKey = g.key;
  });
  const clean = [];
  for (const n of out) {
    if (n.type === 'separator' && (!clean.length || clean[clean.length - 1].type === 'separator')) continue;
    clean.push(n);
  }
  while (clean.length && clean[clean.length - 1].type === 'separator') clean.pop();
  return clean;
}

function toNode(item, opts) {
  const { actions, ctx, shortcutLabel } = opts;
  if (item.separator) return { type: 'separator', id: item.id, order: item.order, index: item.index, group: item.group };
  if (!passes(item.when, ctx)) return null;
  const action = item.action && actions ? actions.get(item.action) : null;
  const children = arrange(item.children.map((c) => toNode(c, opts)).filter(Boolean));
  const hasChildren = children.some((c) => c.type !== 'separator');
  if (!hasChildren && !item.action) return null; // an empty container: a menu nothing was added to, or whose items are all hidden
  const missing = !!item.action && !!actions && !action;
  const shortcut = item.shortcut || action?.shortcut || '';
  let enabled = true;
  if (action && action.enabled !== undefined) enabled = typeof action.enabled === 'function' ? flag(action.enabled, ctx) : action.enabled !== false;
  return {
    type: hasChildren ? 'submenu' : 'item', id: item.id,
    title: item.title || action?.title || titleFromId(item.action || item.id),
    icon: item.icon || action?.icon || '', action: item.action, params: item.params,
    shortcut, shortcutLabel: shortcut && shortcutLabel ? shortcutLabel(shortcut, item.action) : shortcut,
    checked: item.checked === undefined ? undefined : flag(item.checked, ctx), active: flag(item.active, ctx),
    disabled: missing || !enabled || flag(item.disabled, ctx), missing,
    danger: item.danger || action?.danger === true, badge: item.badge ?? null, description: item.description || action?.description || '',
    menu: item.menu, group: item.group, order: item.order, index: item.index, toolbar: item.toolbar,
    children: hasChildren ? children : [],
  };
}

/**
 * The tree for one menu. opts: { actions: Map (actionIndex), ctx, shortcutLabel(shortcut, actionId) }.
 * Returns nodes: { type: 'item' | 'submenu' | 'separator', id, title, icon, action, params, shortcutLabel,
 * checked, disabled, missing, danger, badge, children }.
 */
export function buildMenu(rawItems, opts = {}) {
  const items = dedupe((rawItems ?? []).map((r, i) => normalizeItem(r, i)).filter(Boolean));
  return arrange(link(items).map((it) => toNode(it, opts)).filter(Boolean));
}

/**
 * The application menu bar: [{ id, title, icon, items }]. Top-level items with children are the menus; a loose
 * top-level item joins the menu its `menu` field names (by id or title) or, failing that, a trailing "More" menu.
 */
export function buildAppMenu(rawItems, opts = {}) {
  const tree = buildMenu(rawItems, opts).filter((n) => n.type !== 'separator');
  const menus = tree.filter((n) => n.type === 'submenu').map((n) => ({ id: n.id, title: n.title, icon: n.icon, order: n.order, items: [...n.children] }));
  const declared = (rawItems ?? []).map((r, i) => normalizeItem(r, i)).filter((it) => it && !it.separator && !it.parent && !it.action);
  const find = (name) => { const key = name.toLowerCase(); return menus.find((m) => m.id.toLowerCase() === key || m.title.toLowerCase() === key); };
  const more = [];
  const extra = new Map();
  for (const n of tree) {
    if (n.type !== 'item') continue;
    if (!n.menu) { more.push(n); continue; }
    let target = find(n.menu);
    if (!target) {
      // a declared menu nothing sits under yet keeps its own title and place; otherwise the name makes a new menu
      const d = declared.find((c) => c.id.toLowerCase() === n.menu.toLowerCase() || c.title.toLowerCase() === n.menu.toLowerCase());
      target = { id: d?.id ?? (slug(n.menu) || n.menu), title: d?.title || n.menu, icon: d?.icon ?? '', order: d?.order ?? DEFAULT_ORDER, items: [] };
      menus.push(target);
    }
    if (!extra.has(target)) extra.set(target, []);
    extra.get(target).push(n);
  }
  for (const [target, added] of extra) target.items = arrange([...target.items.map((n, i) => ({ ...n, order: n.order ?? DEFAULT_ORDER, index: i })), ...added.map((n, i) => ({ ...n, index: target.items.length + i }))]);
  if (more.length) menus.push({ id: opts.moreId ?? 'more', title: opts.moreTitle ?? 'More', icon: '', order: Number.MAX_SAFE_INTEGER, items: arrange(more) });
  return menus.filter((m) => m.items.some((n) => n.type !== 'separator')).map((m, i) => ({ m, i })).sort((a, b) => a.m.order - b.m.order || a.i - b.i).map((x) => x.m);
}

/**
 * The navigation menu: { sections: [{ id, title, items }], items } where items are the leaves in order. Groups
 * become sections; submenus are flattened one level (the rail and the phone bar are single-level).
 */
export function buildNav(rawItems, opts = {}) {
  const tree = buildMenu(rawItems, opts);
  const sections = [];
  let cur = null;
  const open = (group) => { cur = { id: group || `section-${sections.length}`, title: group ? titleFromId(group) : '', items: [] }; sections.push(cur); };
  for (const n of tree) {
    if (n.type === 'separator') { cur = null; continue; }
    if (!cur || (n.group || '') !== (cur.group ?? '')) { open(n.group); cur.group = n.group || ''; }
    if (n.type === 'submenu') cur.items.push(...n.children.filter((c) => c.type !== 'separator'));
    else cur.items.push(n);
  }
  const live = sections.filter((s) => s.items.length);
  return { sections: live, items: live.flatMap((s) => s.items) };
}

/** The context menu for a target: `ctx` is { kind, kinds, paneId, target, … } and filters items through `when`. */
export function buildContextMenu(rawItems, ctx, opts = {}) {
  return buildMenu(rawItems, { ...opts, ctx: ctx ?? {} });
}

/** Every { shortcut, action, params, source } binding a set of menus and actions declares, menus first. */
export function collectBindings(menus, actions) {
  const out = [];
  const walk = (items, source) => {
    for (const it of items ?? []) {
      const n = normalizeItem(it, 0);
      if (!n) continue;
      if (n.shortcut && n.action) out.push({ shortcut: n.shortcut, action: n.action, params: n.params, source });
      if (n.children.length) walk(n.children, source);
    }
  };
  for (const [menuId, items] of Object.entries(menus ?? {})) walk(items, `menu:${menuId}`);
  for (const a of actionIndex(actions).values()) if (a.shortcut) out.push({ shortcut: a.shortcut, action: a.id, source: 'action' });
  return out;
}

/** Walks a built tree depth-first, calling fn(node, depth) for every non-separator node. */
export function walkMenu(nodes, fn, depth = 0) {
  for (const n of nodes ?? []) {
    if (n.type === 'separator') continue;
    fn(n, depth);
    if (n.children?.length) walkMenu(n.children, fn, depth + 1);
  }
}
