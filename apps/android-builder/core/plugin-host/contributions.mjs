// Contribution registries: panes, menus, actions, wizard pages and rollables.
// Every registry stores plain frozen entries tagged with the owning plugin and
// calls plugin code only through the kernel's guards, so a throwing render,
// run, validate, roll or `when` is reported against that plugin and contained.

import { PluginHostError, fail, isPlainObject, getPath, deepEqual, deepClone, createRng, toError } from './util.mjs';
import { CONTRIBUTION_ID, MENU_IDS } from './manifest.mjs';

export const PANE_DOCKS = Object.freeze(['left', 'right', 'center', 'bottom', 'top', 'float']);
export const PARAM_TYPES = Object.freeze(['string', 'number', 'integer', 'boolean', 'object', 'array', 'any']);

const need = (cond, code, message) => {
  if (!cond) fail(code, message);
};
const checkId = (kind, id) =>
  need(typeof id === 'string' && CONTRIBUTION_ID.test(id), 'invalid_contribution', `${kind} id "${id}" is not valid`);
const optFn = (kind, id, def, key) =>
  need(def[key] === undefined || typeof def[key] === 'function', 'invalid_contribution', `${kind} "${id}": "${key}" must be a function`);
const optFlag = (kind, id, def, key) =>
  need(
    def[key] === undefined || typeof def[key] === 'boolean' || typeof def[key] === 'function',
    'invalid_contribution',
    `${kind} "${id}": "${key}" must be a boolean or a function`,
  );
const order = (def) => (Number.isFinite(def.order) ? def.order : 100);
const byOrder = (a, b) => a.order - b.order || a.seq - b.seq;

/** Keyed registry with ownership, change events and idempotent disposers. */
function createRegistry(k, kind) {
  const items = new Map();
  const subs = new Set();
  let seq = 0;
  const changed = (type, entry) => {
    for (const fn of [...subs]) k.guard('core', `${kind}.subscribe`, () => fn({ type, entry }));
    k.emit(`${kind}:changed`, { type, id: entry.id, plugin: entry.plugin });
  };
  return {
    add(owner, key, entry) {
      if (items.has(key)) {
        fail('duplicate_contribution', `${kind} "${key}" is already registered by "${items.get(key).plugin}"`);
      }
      const stored = Object.freeze({ ...entry, plugin: owner, seq: seq++ });
      items.set(key, stored);
      changed('add', stored);
      return () => {
        if (items.get(key) !== stored) return;
        items.delete(key);
        changed('remove', stored);
      };
    },
    get: (key) => items.get(key),
    has: (key) => items.has(key),
    list: () => [...items.values()],
    subscribe(fn) {
      need(typeof fn === 'function', 'invalid_subscriber', 'subscribe needs a function');
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

/** Run a plugin's render function and hand back a safe disposer. */
function mount(k, entry, where, el, ctx) {
  let cleanup;
  try {
    const out = entry.render(el, { ...ctx, host: k.facade(entry.plugin) });
    if (out && typeof out.then === 'function') {
      cleanup = out.then(
        (v) => v,
        (e) => void k.report(entry.plugin, where, e),
      );
    } else cleanup = out;
  } catch (e) {
    const error = k.report(entry.plugin, where, e);
    return { ok: false, error, dispose() {} };
  }
  let done = false;
  return {
    ok: true,
    dispose() {
      if (done) return;
      done = true;
      const run = (c) => {
        const fn = typeof c === 'function' ? c : typeof c?.dispose === 'function' ? () => c.dispose() : null;
        if (fn) k.guard(entry.plugin, `${where}.dispose`, fn);
      };
      if (cleanup && typeof cleanup.then === 'function') cleanup.then(run);
      else run(cleanup);
    },
  };
}

const flag = (k, entry, key, ctx, dflt) => {
  const v = entry[key];
  if (v === undefined) return dflt;
  if (typeof v !== 'function') return !!v;
  return !!k.guard(entry.plugin, `${entry.id}.${key}`, () => v(ctx), false);
};

// ── panes ────────────────────────────────────────────────────────────────────

export function createPanes(k) {
  const reg = createRegistry(k, 'panes');
  return {
    add(owner, id, def) {
      checkId('Pane', id);
      need(isPlainObject(def), 'invalid_contribution', `Pane "${id}" needs a definition object`);
      need(typeof def.title === 'string' && def.title.trim(), 'invalid_contribution', `Pane "${id}" needs a title`);
      need(typeof def.render === 'function', 'invalid_contribution', `Pane "${id}" needs a render(el, ctx) function`);
      const defaultDock = def.defaultDock ?? 'center';
      need(PANE_DOCKS.includes(defaultDock), 'invalid_contribution', `Pane "${id}": defaultDock must be one of ${PANE_DOCKS.join(', ')}`);
      return reg.add(owner, id, {
        id,
        title: def.title.trim(),
        icon: def.icon ?? '',
        render: def.render,
        defaultDock,
        defaultVisible: def.defaultVisible !== false,
        closable: def.closable !== false,
        category: def.category ?? '',
        description: def.description ?? '',
        order: order(def),
      });
    },
    get: reg.get,
    has: reg.has,
    list: () => reg.list().sort(byOrder),
    subscribe: reg.subscribe,
    /** Render pane `id` into `el`. Never throws: `{ ok, error?, dispose() }`. */
    mount(id, el, ctx = {}) {
      const entry = reg.get(id);
      if (!entry) return { ok: false, error: new PluginHostError('unknown_pane', `No pane "${id}"`), dispose() {} };
      return mount(k, entry, `pane ${id}`, el, ctx);
    },
  };
}

// ── actions ──────────────────────────────────────────────────────────────────

function normaliseParams(id, params) {
  if (params === undefined || params === null) return [];
  const list = Array.isArray(params)
    ? params
    : isPlainObject(params)
      ? Object.entries(params).map(([name, spec]) => (typeof spec === 'string' ? { name, type: spec } : { ...spec, name }))
      : fail('invalid_contribution', `Action "${id}": params must be an object or an array`);
  const seen = new Set();
  return list.map((p) => {
    need(isPlainObject(p) && typeof p.name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(p.name), 'invalid_contribution', `Action "${id}": every param needs a name`);
    need(!seen.has(p.name), 'invalid_contribution', `Action "${id}": param "${p.name}" is declared twice`);
    seen.add(p.name);
    const type = p.type ?? 'string';
    need(PARAM_TYPES.includes(type), 'invalid_contribution', `Action "${id}": param "${p.name}" has unknown type "${type}"`);
    need(p.enum === undefined || (Array.isArray(p.enum) && p.enum.length > 0), 'invalid_contribution', `Action "${id}": param "${p.name}" enum must be a non-empty array`);
    return Object.freeze({
      name: p.name,
      type,
      required: p.required === true,
      enum: p.enum ? Object.freeze([...p.enum]) : undefined,
      default: p.default,
      description: p.description ?? '',
    });
  });
}

const words = (s) =>
  String(s).toLowerCase().replace(/[^\p{L}\p{N}\s'{}_-]/gu, ' ').replace(/\s+/g, ' ').trim();

function coerce(actionId, spec, value) {
  const bad = (why) => fail('invalid_params', `Action "${actionId}": param "${spec.name}" ${why}`, { param: spec.name });
  let v = value;
  if (typeof v === 'string' && spec.type !== 'string' && spec.type !== 'any') {
    const t = v.trim();
    if (spec.type === 'number' || spec.type === 'integer') {
      if (t === '' || !Number.isFinite(Number(t))) bad('must be a number');
      v = Number(t);
    } else if (spec.type === 'boolean') {
      if (/^(true|yes|on|1)$/i.test(t)) v = true;
      else if (/^(false|no|off|0)$/i.test(t)) v = false;
      else bad('must be true or false');
    } else {
      try {
        v = JSON.parse(t);
      } catch {
        bad(`must be ${spec.type === 'array' ? 'an array' : 'an object'}`);
      }
    }
  }
  switch (spec.type) {
    case 'string': if (typeof v !== 'string') bad('must be text'); break;
    case 'number': if (typeof v !== 'number' || !Number.isFinite(v)) bad('must be a number'); break;
    case 'integer': if (!Number.isInteger(v)) bad('must be a whole number'); break;
    case 'boolean': if (typeof v !== 'boolean') bad('must be true or false'); break;
    case 'object': if (!isPlainObject(v)) bad('must be an object'); break;
    case 'array': if (!Array.isArray(v)) bad('must be an array'); break;
    default: break;
  }
  if (spec.enum) {
    let hit = spec.enum.find((o) => deepEqual(o, v));
    if (hit === undefined && typeof v === 'string') {
      // Spoken and typed values arrive in any case and spacing: "Shared Axis" → "shared-axis".
      const loose = (x) => words(x).replace(/[\s_-]+/g, '');
      hit = spec.enum.find((o) => typeof o === 'string' && loose(o) === loose(v));
    }
    if (hit === undefined) bad(`must be one of: ${spec.enum.join(', ')}`);
    v = hit;
  }
  return v;
}

/** Validate and coerce raw params (from UI, voice, CLI or API) against an action's schema. */
export function resolveParams(action, raw = {}) {
  need(raw === undefined || raw === null || isPlainObject(raw), 'invalid_params', `Action "${action.id}": params must be an object`);
  const input = raw || {};
  const known = new Set(action.params.map((p) => p.name));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) fail('invalid_params', `Action "${action.id}" has no param "${key}"`, { param: key });
  }
  const out = {};
  for (const spec of action.params) {
    const value = input[spec.name];
    if (value === undefined || value === null || value === '') {
      if (spec.default !== undefined) out[spec.name] = deepClone(spec.default);
      else if (spec.required) fail('invalid_params', `Action "${action.id}" needs param "${spec.name}"`, { param: spec.name });
      continue;
    }
    out[spec.name] = coerce(action.id, spec, value);
  }
  return out;
}

function compilePhrase(actionId, phrase, params) {
  need(typeof phrase === 'string' && phrase.trim(), 'invalid_contribution', `Action "${actionId}": voice phrases must be non-empty strings`);
  const names = [];
  let literal = 0;
  const source = words(phrase)
    .split(/(\{[A-Za-z_][A-Za-z0-9_]*\})/)
    .map((part) => {
      const m = /^\{(.+)\}$/.exec(part);
      if (m) {
        need(params.some((p) => p.name === m[1]), 'invalid_contribution', `Action "${actionId}": voice phrase "${phrase}" uses unknown param "${m[1]}"`);
        need(!names.includes(m[1]), 'invalid_contribution', `Action "${actionId}": voice phrase "${phrase}" repeats "${m[1]}"`);
        names.push(m[1]);
        return '(.+?)';
      }
      literal += part.replace(/\s/g, '').length;
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
    })
    .join('');
  need(literal > 0, 'invalid_contribution', `Action "${actionId}": voice phrase "${phrase}" needs at least one word`);
  return { phrase, regex: new RegExp(`^${source}$`, 'u'), names, literal };
}

export function createActions(k) {
  const reg = createRegistry(k, 'actions');
  const compiled = new Map();

  const describe = (a) => ({
    id: a.id,
    title: a.title,
    description: a.description,
    category: a.category,
    params: a.params.map((p) => ({ ...p })),
    voice: [...a.voice],
    shortcut: a.shortcut,
    plugin: a.plugin,
  });

  const api = {
    add(owner, id, def) {
      checkId('Action', id);
      need(isPlainObject(def), 'invalid_contribution', `Action "${id}" needs a definition object`);
      need(typeof def.title === 'string' && def.title.trim(), 'invalid_contribution', `Action "${id}" needs a title`);
      need(typeof def.run === 'function', 'invalid_contribution', `Action "${id}" needs a run(params, ctx) function`);
      need(def.voice === undefined || Array.isArray(def.voice), 'invalid_contribution', `Action "${id}": voice must be an array of phrases`);
      optFlag('Action', id, def, 'enabled');
      const params = Object.freeze(normaliseParams(id, def.params));
      const phrases = (def.voice || []).map((p) => compilePhrase(id, p, params));
      const dispose = reg.add(owner, id, {
        id,
        title: def.title.trim(),
        description: def.description ?? '',
        category: def.category ?? '',
        icon: def.icon ?? '',
        shortcut: def.shortcut ?? '',
        params,
        voice: Object.freeze((def.voice || []).slice()),
        run: def.run,
        enabled: def.enabled,
        order: order(def),
      });
      compiled.set(id, phrases);
      return () => {
        if (reg.get(id)?.plugin === owner) compiled.delete(id);
        dispose();
      };
    },
    get: reg.get,
    has: reg.has,
    list: () => reg.list().sort(byOrder),
    subscribe: reg.subscribe,
    /** JSON-safe catalogue for the command palette, API, MCP and CLI. */
    describe: (id) => (id === undefined ? api.list().map(describe) : reg.get(id) ? describe(reg.get(id)) : undefined),
    isEnabled: (id, ctx = {}) => {
      const a = reg.get(id);
      return !!a && flag(k, a, 'enabled', ctx, true);
    },
    /**
     * Run an action. Resolves with the action's result; rejects with a
     * PluginHostError (`unknown_action`, `action_disabled`, `invalid_params`)
     * or with the action's own error, which is also reported against its plugin.
     */
    async run(id, params, ctx = {}) {
      const action = reg.get(id);
      if (!action) fail('unknown_action', `No action "${id}"`);
      if (!flag(k, action, 'enabled', ctx, true)) fail('action_disabled', `Action "${id}" is not available right now`);
      const resolved = resolveParams(action, params);
      const source = ctx.source || 'ui';
      try {
        const result = await action.run(resolved, { ...ctx, source, host: k.facade(action.plugin) });
        k.emit('action:run', { id, params: resolved, source, plugin: action.plugin });
        return result;
      } catch (e) {
        const error = k.report(action.plugin, `action ${id}`, e);
        k.emit('action:error', { id, params: resolved, source, plugin: action.plugin, error });
        throw error;
      }
    },
    /** Like run(), but never rejects: `{ ok:true, result }` or `{ ok:false, error }`. */
    tryRun: (id, params, ctx) =>
      api.run(id, params, ctx).then(
        (result) => ({ ok: true, result }),
        (error) => ({ ok: false, error: toError(error) }),
      ),
    /**
     * Find the action a spoken or typed sentence means. Phrases may carry
     * `{param}` slots: "set navigation to {kind}". The phrase with the most
     * literal text wins. Returns `{ id, params, phrase, action }` or null.
     */
    matchVoice(utterance, ctx = {}) {
      const text = words(utterance).replace(/[{}]/g, '').replace(/^(?:please|hey builder|ok builder)\s+/, '').replace(/\s+please$/, '');
      if (!text) return null;
      let best = null;
      for (const action of reg.list()) {
        for (const c of compiled.get(action.id) || []) {
          const m = c.regex.exec(text);
          if (!m) continue;
          if (best && (best.c.literal > c.literal || (best.c.literal === c.literal && best.action.seq < action.seq))) continue;
          const raw = {};
          c.names.forEach((name, i) => {
            raw[name] = m[i + 1].trim();
          });
          let params;
          try {
            params = resolveParams(action, raw);
          } catch {
            continue;
          }
          if (!flag(k, action, 'enabled', ctx, true)) continue;
          best = { c, action, params };
        }
      }
      return best && { id: best.action.id, params: best.params, phrase: best.c.phrase, action: describe(best.action) };
    },
    /** matchVoice + run. Resolves `{ matched:false }` when nothing matches. */
    async runVoice(utterance, ctx = {}) {
      const match = api.matchVoice(utterance, ctx);
      if (!match) return { matched: false };
      const result = await api.run(match.id, match.params, { ...ctx, source: 'voice', utterance });
      return { matched: true, id: match.id, params: match.params, result };
    },
  };
  return api;
}

// ── menus ────────────────────────────────────────────────────────────────────

export function createMenus(k, actions) {
  const reg = createRegistry(k, 'menus');
  let auto = 0;
  const checkMenu = (menuId) =>
    need(MENU_IDS.includes(menuId), 'invalid_contribution', `Menu must be one of ${MENU_IDS.join(', ')} (got "${menuId}")`);

  const api = {
    add(owner, menuId, def) {
      checkMenu(menuId);
      need(isPlainObject(def), 'invalid_contribution', 'Menu item needs a definition object');
      const separator = def.separator === true;
      const id = def.id ?? (separator ? `separator-${++auto}` : def.action);
      checkId('Menu item', id);
      need(separator || typeof def.title === 'string' || typeof def.action === 'string', 'invalid_contribution', `Menu item "${id}" needs a title or an action`);
      need(def.action === undefined || typeof def.action === 'string', 'invalid_contribution', `Menu item "${id}": "action" must be an action id`);
      need(!(def.action && def.run), 'invalid_contribution', `Menu item "${id}": give "action" or "run", not both`);
      optFn('Menu item', id, def, 'run');
      for (const key of ['when', 'checked', 'enabled']) optFlag('Menu item', id, def, key);
      need(def.parent === undefined || typeof def.parent === 'string', 'invalid_contribution', `Menu item "${id}": "parent" must be a menu item id`);
      need(def.parent !== id, 'invalid_contribution', `Menu item "${id}" cannot be its own parent`);
      return reg.add(owner, `${menuId}:${id}`, {
        id,
        menu: menuId,
        title: typeof def.title === 'string' ? def.title : '',
        icon: def.icon ?? '',
        group: def.group ?? '',
        parent: def.parent ?? '',
        action: def.action ?? '',
        params: def.params ? deepClone(def.params) : undefined,
        run: def.run,
        shortcut: def.shortcut ?? '',
        separator,
        danger: def.danger === true,
        when: def.when,
        checked: def.checked,
        enabled: def.enabled,
        order: order(def),
      });
    },
    get: (menuId, id) => reg.get(`${menuId}:${id}`),
    /** Every registered item of a menu, unresolved and flat. */
    raw: (menuId) => reg.list().filter((i) => i.menu === menuId),
    subscribe: reg.subscribe,
    /**
     * The menu as the shell should draw it for `ctx`: hidden items removed,
     * `checked`/`enabled` evaluated, titles and shortcuts filled in from the
     * action, children nested, groups kept together and sorted.
     */
    list(menuId, ctx = {}) {
      checkMenu(menuId);
      const visible = [];
      for (const item of api.raw(menuId)) {
        if (!flag(k, item, 'when', ctx, true)) continue;
        const action = item.action ? actions.get(item.action) : null;
        if (item.action && !action) continue;
        const enabled = flag(k, item, 'enabled', ctx, true) && (!action || actions.isEnabled(action.id, ctx));
        visible.push({
          id: item.id,
          menu: menuId,
          title: item.title || action?.title || '',
          icon: item.icon || action?.icon || '',
          group: item.group,
          parent: item.parent,
          action: item.action,
          params: item.params,
          shortcut: item.shortcut || action?.shortcut || '',
          separator: item.separator,
          danger: item.danger,
          checked: item.checked === undefined ? undefined : flag(k, item, 'checked', ctx, false),
          enabled,
          order: item.order,
          seq: item.seq,
          plugin: item.plugin,
          children: [],
        });
      }
      const byId = new Map(visible.map((i) => [i.id, i]));
      const roots = [];
      for (const item of visible) {
        const parent = item.parent ? byId.get(item.parent) : null;
        if (item.parent && !parent) continue; // parent hidden or gone: hide the child too
        (parent ? parent.children : roots).push(item);
      }
      const sort = (list) => {
        const rank = new Map();
        for (const i of list) rank.set(i.group, Math.min(rank.get(i.group) ?? Infinity, i.order));
        list.sort((a, b) =>
          rank.get(a.group) - rank.get(b.group) || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0) || byOrder(a, b));
        for (const i of list) sort(i.children);
        return list;
      };
      // A child whose ancestors loop back on themselves never reaches a root, so cycles drop out here.
      return sort(roots);
    },
    /** Activate an item. Never rejects: `{ ok, result?, error? }`. */
    async invoke(menuId, id, ctx = {}) {
      const item = api.get(menuId, id);
      if (!item) return { ok: false, error: new PluginHostError('unknown_menu_item', `No item "${id}" in menu "${menuId}"`) };
      if (!flag(k, item, 'when', ctx, true) || !flag(k, item, 'enabled', ctx, true)) {
        return { ok: false, error: new PluginHostError('menu_item_disabled', `Menu item "${id}" is not available right now`) };
      }
      if (item.action) return actions.tryRun(item.action, item.params, { ...ctx, source: ctx.source || 'menu', menu: menuId });
      if (!item.run) return { ok: true, result: undefined };
      try {
        return { ok: true, result: await item.run({ ...ctx, menu: menuId, host: k.facade(item.plugin) }) };
      } catch (e) {
        return { ok: false, error: k.report(item.plugin, `menu ${menuId}:${id}`, e) };
      }
    },
  };
  return api;
}

// ── wizard pages ─────────────────────────────────────────────────────────────

function normaliseValidation(result) {
  const errs = (list) => list.map((e) => (typeof e === 'string' ? { message: e } : { ...e, message: String(e?.message ?? e) }));
  if (result === undefined || result === null || result === true) return { ok: true, errors: [] };
  if (result === false) return { ok: false, errors: [{ message: 'This step is not complete yet' }] };
  if (typeof result === 'string') return { ok: false, errors: [{ message: result }] };
  if (Array.isArray(result)) return { ok: result.length === 0, errors: errs(result) };
  const errors = errs(Array.isArray(result.errors) ? result.errors : []);
  return { ok: result.ok === undefined ? errors.length === 0 : !!result.ok, errors };
}

export function createWizard(k) {
  const reg = createRegistry(k, 'wizard');
  const api = {
    addPage(owner, def) {
      need(isPlainObject(def), 'invalid_contribution', 'Wizard page needs a definition object');
      const { id } = def;
      checkId('Wizard page', id);
      need(typeof def.title === 'string' && def.title.trim(), 'invalid_contribution', `Wizard page "${id}" needs a title`);
      need(typeof def.render === 'function', 'invalid_contribution', `Wizard page "${id}" needs a render(el, ctx) function`);
      optFn('Wizard page', id, def, 'validate');
      optFlag('Wizard page', id, def, 'when');
      return reg.add(owner, id, {
        id,
        title: def.title.trim(),
        description: def.description ?? '',
        icon: def.icon ?? '',
        order: order(def),
        optional: def.optional === true,
        render: def.render,
        validate: def.validate,
        when: def.when,
      });
    },
    get: reg.get,
    has: reg.has,
    subscribe: reg.subscribe,
    /** Pages in order. With a `ctx`, pages whose `when(ctx)` is false are left out. */
    pages(ctx) {
      const all = reg.list().sort((a, b) => byOrder(a, b));
      return ctx === undefined ? all : all.filter((p) => flag(k, p, 'when', ctx, true));
    },
    mount(id, el, ctx = {}) {
      const entry = reg.get(id);
      if (!entry) return { ok: false, error: new PluginHostError('unknown_wizard_page', `No wizard page "${id}"`), dispose() {} };
      return mount(k, entry, `wizard page ${id}`, el, ctx);
    },
    /**
     * Validate one page against a project document (default: the open project).
     * Never rejects. A validator that throws counts as invalid, so a broken
     * plugin cannot wave a bad project through.
     */
    async validate(id, doc = k.project.get(), ctx = {}) {
      const page = reg.get(id);
      if (!page) return { ok: false, errors: [{ message: `No wizard page "${id}"` }] };
      if (!page.validate) return { ok: true, errors: [] };
      try {
        return normaliseValidation(await page.validate(doc, { ...ctx, host: k.facade(page.plugin) }));
      } catch (e) {
        k.report(page.plugin, `wizard page ${id} validate`, e);
        return { ok: false, errors: [{ message: `"${page.title}" could not be checked` }], failed: true };
      }
    },
    async validateAll(doc = k.project.get(), ctx = {}) {
      const pages = {};
      let firstInvalid = null;
      for (const page of api.pages({ ...ctx, doc })) {
        pages[page.id] = await api.validate(page.id, doc, ctx);
        if (!pages[page.id].ok && firstInvalid === null) firstInvalid = page.id;
      }
      return { ok: firstInvalid === null, firstInvalid, pages };
    },
  };
  return api;
}

// ── rollables ────────────────────────────────────────────────────────────────

const titleCase = (s) => s.replace(/[-_]+/g, ' ').replace(/\b\p{L}/gu, (c) => c.toUpperCase());
const under = (value, prefix, sep) => value === prefix || value.startsWith(prefix + sep);

/**
 * True when `path` or one of its ancestors is locked. `locks` may be a list
 * of paths, a flat `{ 'theme.colors': true }` map or a nested
 * `{ theme: { colors: true } }` tree.
 */
export function isLocked(path, locks) {
  if (!locks) return false;
  if (Array.isArray(locks)) return locks.some((l) => typeof l === 'string' && under(path, l, '.'));
  if (!isPlainObject(locks)) return false;
  for (const [key, value] of Object.entries(locks)) if (value === true && under(path, key, '.')) return true;
  let cur = locks;
  for (const seg of path.split('.')) {
    if (!isPlainObject(cur)) return false;
    cur = cur[seg];
    if (cur === true) return true;
  }
  return false;
}

export function createRollables(k) {
  const reg = createRegistry(k, 'rollables');
  const categories = createRegistry(k, 'rollableCategories');

  const select = (target) => {
    const all = reg.list().sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : byOrder(a, b)));
    if (target === undefined || target === null || target === 'all') return all;
    const targets = (Array.isArray(target) ? target : [target]).map(String);
    return all.filter((r) => targets.some((t) => t === 'all' || under(r.path, t, '.') || under(r.category, t, '/')));
  };

  const api = {
    add(owner, def) {
      need(isPlainObject(def), 'invalid_contribution', 'Rollable needs a definition object');
      const { path } = def;
      need(typeof path === 'string' && /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(path), 'invalid_contribution', `Rollable path "${path}" must be a dotted project path`);
      const category = Array.isArray(def.category) ? def.category.join('/') : def.category;
      need(typeof category === 'string' && /^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(category), 'invalid_contribution', `Rollable "${path}": category must look like "style" or "style/colors"`);
      need(typeof def.label === 'string' && def.label.trim(), 'invalid_contribution', `Rollable "${path}" needs a label`);
      need(typeof def.roll === 'function', 'invalid_contribution', `Rollable "${path}" needs a roll(ctx) function`);
      return reg.add(owner, path, {
        id: path,
        path,
        category,
        label: def.label.trim(),
        description: def.description ?? '',
        roll: def.roll,
        order: order(def),
      });
    },
    /** Give a category a display label and position: `category('style/colors', { label, order })`. */
    category(owner, id, def = {}) {
      need(typeof id === 'string' && /^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(id), 'invalid_contribution', `Rollable category "${id}" is not valid`);
      return categories.add(owner, id, { id, label: def.label ?? '', order: order(def) });
    },
    get: reg.get,
    has: reg.has,
    list: () => select('all'),
    subscribe: reg.subscribe,
    isLocked: (path, locks = k.project.get('locks')) => isLocked(path, locks),
    /**
     * Everything rollable as a category tree for the Roll panel:
     * `[{ id, label, order, locked, children: [...], rollables: [{ path, label, locked, ... }] }]`.
     * A category's `locked` is true when everything under it is locked.
     */
    tree({ locks = k.project.get('locks') } = {}) {
      const nodes = new Map();
      const roots = [];
      const node = (id) => {
        if (nodes.has(id)) return nodes.get(id);
        const cut = id.lastIndexOf('/');
        const meta = categories.get(id);
        const n = {
          id,
          label: meta?.label || titleCase(id.slice(cut + 1)),
          order: meta?.order ?? 100,
          locked: false,
          children: [],
          rollables: [],
        };
        nodes.set(id, n);
        (cut === -1 ? roots : node(id.slice(0, cut)).children).push(n);
        return n;
      };
      for (const r of reg.list().sort(byOrder)) {
        node(r.category).rollables.push({
          path: r.path,
          label: r.label,
          description: r.description,
          category: r.category,
          plugin: r.plugin,
          locked: isLocked(r.path, locks),
        });
      }
      const finish = (list) => {
        list.sort((a, b) => a.order - b.order || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
        for (const n of list) {
          finish(n.children);
          n.locked = n.rollables.every((r) => r.locked) && n.children.every((c) => c.locked);
        }
      };
      finish(roots);
      return roots;
    },
    /**
     * Roll one part, a category, several of them, or 'all'. Locked parts are
     * skipped; a rollable that throws is skipped and reported, the rest still
     * roll. Nothing is written unless `apply` is true, in which case every
     * change lands in one project patch.
     *
     * @param {string|string[]} [target] rollable path, path prefix, category, or 'all'
     * @param {{ seed?: number, rng?: Function, locks?: any, doc?: object, apply?: boolean }} [opts]
     * @returns {Promise<{ seed, changes: {path,label,category,from,to}[], skipped: {path,reason}[], patch: {path,value}[], applied: boolean }>}
     */
    async roll(target = 'all', opts = {}) {
      const rng = opts.rng || createRng(opts.seed);
      const doc = opts.doc ?? k.project.get();
      const locks = opts.locks ?? getPath(doc, 'locks');
      const changes = [];
      const skipped = [];
      for (const r of select(target)) {
        if (isLocked(r.path, locks)) {
          skipped.push({ path: r.path, reason: 'locked' });
          continue;
        }
        const from = getPath(doc, r.path);
        try {
          const to = await r.roll({
            rng,
            pick: rng.pick ?? ((list) => list[Math.floor(rng() * list.length)]),
            int: rng.int ?? ((min, max) => Math.floor(min + rng() * (max - min + 1))),
            float: rng.float ?? ((min = 0, max = 1) => min + rng() * (max - min)),
            chance: rng.chance ?? ((p = 0.5) => rng() < p),
            doc,
            current: from,
            path: r.path,
            host: k.facade(r.plugin),
          });
          if (to === undefined || deepEqual(from, to)) skipped.push({ path: r.path, reason: 'unchanged' });
          else changes.push({ path: r.path, label: r.label, category: r.category, from, to: deepClone(to) });
        } catch (e) {
          k.report(r.plugin, `rollable ${r.path}`, e);
          skipped.push({ path: r.path, reason: 'error' });
        }
      }
      const patch = changes.map((c) => ({ path: c.path, value: c.to }));
      const applied = opts.apply === true && patch.length > 0;
      if (applied) k.project.patch(patch, { source: 'roll', seed: rng.seed });
      const result = { seed: rng.seed, changes, skipped, patch, applied };
      k.emit('rollables:rolled', result);
      return result;
    },
  };
  return api;
}
