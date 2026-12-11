/**
 * Rule settings, pure half (no React, no fetch): which settings-store@1 entries are tied to a rule, what a typed-in
 * value becomes, and how a value reads. Runs in the browser and under node (settings-core.check.mjs).
 *
 * Inputs are the two answers of `/api/settings-store` (framework/spec/SETTINGS-STORE.md):
 *   GET /api/settings-store            { items: [settings-view@1 { key, plugin, id, type, value, source, ownerOnly, rules, label }] }
 *   GET /api/settings-store/registry   { settings: [definition { id, plugin, type, default, options?, min?, max?, integer?, maxLength?, description? }] }
 * The list carries the value; the registry adds what an editor needs (options, limits, description).
 */

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v : '');
const arr = (v) => (Array.isArray(v) ? v : []);

/** Rule ids sort as the review numbers them: "r2" before "r10", plain text after. */
export function ruleOrder(a, b) {
  const n = (s) => { const m = /(\d+)/.exec(s); return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER; };
  return n(a) - n(b) || a.localeCompare(b);
}

/**
 * Every setting tied to a rule, one row per setting: `{ key, plugin, id, label, description, type, value, default,
 * source, ownerOnly, rules, options, min, max, integer, maxLength }`. `rule` keeps one rule's settings only.
 * Sorted by first rule, then label.
 */
export function ruleSettings(list, registry, rule = '') {
  const defs = new Map();
  for (const d of arr(obj(registry)?.settings ?? registry)) {
    const o = obj(d);
    if (o && str(o.plugin) && str(o.id)) defs.set(`${o.plugin}.${o.id}`, o);
  }
  const rows = [];
  for (const v of arr(obj(list)?.items ?? list)) {
    const o = obj(v);
    if (!o) continue;
    const key = str(o.key) || `${str(o.plugin)}.${str(o.id)}`;
    const d = defs.get(key) ?? {};
    const rules = [...new Set(arr(o.rules ?? d.rules).filter((r) => typeof r === 'string' && r))].sort(ruleOrder);
    if (!rules.length || (rule && !rules.includes(rule))) continue;
    rows.push({
      key,
      plugin: str(o.plugin) || str(d.plugin),
      id: str(o.id) || str(d.id),
      label: str(o.label) || str(d.label) || str(o.id),
      description: str(d.description),
      type: str(o.type) || str(d.type),
      value: o.value,
      default: d.default,
      source: str(o.source) || 'default',
      ownerOnly: o.ownerOnly === true || d.ownerOnly === true,
      rules,
      options: arr(d.options).filter((x) => typeof x === 'string'),
      min: typeof d.min === 'number' ? d.min : undefined,
      max: typeof d.max === 'number' ? d.max : undefined,
      integer: d.integer === true,
      maxLength: typeof d.maxLength === 'number' ? d.maxLength : undefined,
    });
  }
  return rows.sort((a, b) => ruleOrder(a.rules[0], b.rules[0]) || a.label.localeCompare(b.label));
}

/** Every rule id the rows name, in rule order. */
export function rulesOf(rows) {
  return [...new Set(rows.flatMap((r) => r.rules))].sort(ruleOrder);
}

/** The text an editor starts from for a value (numbers and text as is, a list one item per line, JSON pretty). */
export function editText(row, value = row.value) {
  if (value === undefined || value === null) return '';
  if (row.type === 'list') return arr(value).join('\n');
  if (row.type === 'json') return JSON.stringify(value, null, 2);
  return String(value);
}

/** What a value reads as in one line. */
export function showValue(row, value = row.value) {
  if (value === undefined || value === null) return '—';
  if (row.type === 'switch') return value ? 'On' : 'Off';
  if (row.type === 'list') return arr(value).length ? arr(value).join(', ') : 'none';
  if (row.type === 'json') return JSON.stringify(value);
  return String(value);
}

/**
 * Typed-in text → the value to save, checked the way the store checks it (it checks again; this only saves a round
 * trip). → `{ ok: true, value }` or `{ ok: false, why }`.
 */
export function parseEdit(row, text) {
  const t = String(text ?? '');
  switch (row.type) {
    case 'switch':
      return typeof text === 'boolean' ? { ok: true, value: text } : { ok: false, why: 'a switch is on or off' };
    case 'number': {
      if (!t.trim()) return { ok: false, why: 'enter a number' };
      const n = Number(t.trim());
      if (!Number.isFinite(n)) return { ok: false, why: 'not a number' };
      if (row.integer && !Number.isInteger(n)) return { ok: false, why: 'a whole number' };
      if (row.min !== undefined && n < row.min) return { ok: false, why: `at least ${row.min}` };
      if (row.max !== undefined && n > row.max) return { ok: false, why: `at most ${row.max}` };
      return { ok: true, value: n };
    }
    case 'text':
      return row.maxLength && [...t].length > row.maxLength ? { ok: false, why: `at most ${row.maxLength} characters` } : { ok: true, value: t };
    case 'choice':
      return row.options.includes(t) ? { ok: true, value: t } : { ok: false, why: `one of ${row.options.join(', ')}` };
    case 'list': {
      const items = t.split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean);
      const bad = row.options.length ? items.find((x) => !row.options.includes(x)) : undefined;
      return bad ? { ok: false, why: `“${bad}” is not one of ${row.options.join(', ')}` } : { ok: true, value: items };
    }
    case 'json': {
      try {
        const v = JSON.parse(t);
        return obj(v) ? { ok: true, value: v } : { ok: false, why: 'a JSON object ({ … })' };
      } catch {
        return { ok: false, why: 'not valid JSON' };
      }
    }
    default:
      return { ok: false, why: `cannot edit a ${row.type || 'untyped'} setting here` };
  }
}

/** A store refusal (settings-error@1) or any other failed answer → one plain sentence. */
export function refusalText(status, body) {
  const b = obj(body) ?? {};
  const code = str(b.code);
  if (code === 'owner_only' || code === 'owner_only_lowered') return 'Only Brett can change this, from his own signed-in session.';
  if (code === 'unknown_key') return 'No plugin registers this setting any more.';
  if (status === 401) return 'Console token required (Settings → Account & security).';
  return str(b.message) || str(b.detail) || `Not saved (${status}).`;
}
