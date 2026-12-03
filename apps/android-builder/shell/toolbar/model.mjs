/**
 * Shared toolbar model (pure, no DOM). The toolbar is populated from the registries, never from a fixed list:
 *   - an action registered with `toolbar: true | { order, group, label, icon }` gets a button;
 *   - a menu item (nav / app / context) registered with `toolbar: …` gets one too, with its own params;
 *   - Settings is always the last button, so the toolbar always carries Settings.
 */
import { actionIndex, normalizeItem, DEFAULT_ORDER } from '../menus/build.mjs';

export const SETTINGS_ACTION = 'shell.settings';
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function flagOf(v) { return v === true || isObj(v) ? (isObj(v) ? v : {}) : null; }
function truthy(value, ctx) { if (typeof value === 'function') { try { return !!value(ctx ?? {}); } catch { return false; } } return value === true; }

/**
 * opts: { actions, menus: { nav, app, context }, ctx, shortcutLabel(actionId) }.
 * Returns groups: [{ id, items: [{ id, action, params, title, icon, showLabel, disabled, checked, danger, shortcutLabel }] }].
 */
export function buildToolbar({ actions, menus = {}, ctx = {}, shortcutLabel } = {}) {
  const index = actions instanceof Map && [...actions.values()].every((a) => a && 'category' in a) ? actions : actionIndex(actions);
  const seen = new Map();
  let n = 0;
  const put = (key, entry) => { if (!seen.has(key)) seen.set(key, { ...entry, index: n++ }); };

  const fromItem = (raw) => {
    const it = normalizeItem(raw, 0);
    if (!it) return;
    for (const c of it.children) fromItem(c);
    const f = flagOf(it.toolbar);
    if (!f || !it.action) return;
    const a = index.get(it.action);
    put(`${it.action}:${JSON.stringify(it.params ?? null)}`, {
      id: it.id, action: it.action, params: it.params, title: f.title ?? (it.title || a?.title || it.action), icon: f.icon ?? (it.icon || a?.icon || ''),
      group: f.group ?? it.group ?? '', order: Number.isFinite(f.order) ? f.order : it.order, showLabel: f.label === true,
      disabled: !a || truthy(it.disabled, ctx) || (a.enabled !== undefined && (typeof a.enabled === 'function' ? !truthy(a.enabled, ctx) : a.enabled === false)),
      checked: it.checked === undefined ? undefined : truthy(it.checked, ctx), danger: it.danger || a?.danger === true,
    });
  };
  for (const id of Object.keys(menus)) for (const raw of menus[id] ?? []) fromItem(raw);

  for (const a of index.values()) {
    const f = flagOf(a.toolbar);
    if (!f || a.id === SETTINGS_ACTION) continue;
    put(`${a.id}:null`, {
      id: a.id, action: a.id, params: undefined, title: f.title ?? a.title, icon: f.icon ?? a.icon, group: f.group ?? a.category.toLowerCase(),
      order: Number.isFinite(f.order) ? f.order : DEFAULT_ORDER, showLabel: f.label === true,
      disabled: a.enabled !== undefined && (typeof a.enabled === 'function' ? !truthy(a.enabled, ctx) : a.enabled === false),
      checked: undefined, danger: a.danger,
    });
  }

  const entries = [...seen.values()].filter((e) => e.action !== SETTINGS_ACTION).sort((x, y) => x.order - y.order || x.index - y.index);
  const groups = [];
  const where = new Map();
  for (const e of entries) {
    const key = e.group || 'general';
    if (!where.has(key)) { where.set(key, groups.length); groups.push({ id: key, items: [] }); }
    groups[where.get(key)].items.push({ ...e, shortcutLabel: shortcutLabel ? shortcutLabel(e.action) : '' });
  }
  const settings = index.get(SETTINGS_ACTION);
  groups.push({
    id: 'shell', items: [{
      id: SETTINGS_ACTION, action: SETTINGS_ACTION, params: undefined, title: settings?.title ?? 'Settings', icon: settings?.icon || 'settings',
      group: 'shell', order: Number.MAX_SAFE_INTEGER, showLabel: false, disabled: false, checked: undefined, danger: false,
      shortcutLabel: shortcutLabel ? shortcutLabel(SETTINGS_ACTION) : '',
    }],
  });
  return groups;
}
