/**
 * Host adapter: the one place the shell touches the builder's plugin host (../../core/plugin-host/).
 *
 * The contract the shell relies on is the write side every plugin uses:
 *   host.panes.add(id, def) · host.menus.add(menuId, item) · host.actions.add(id, def)
 *   host.project.get / patch / subscribe · host.settings.get / set · host.events.on / emit
 * Reading the registries back is done here, tolerantly (list / all / get / entries / a Map), so the shell keeps
 * working whichever read helpers the host exposes. When the plugin host module is not present (the shell opened
 * on its own), createLocalHost() provides the same contract in memory.
 */
import { MENU_IDS, normalizeAction } from './build.mjs';

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

function emitter() {
  const listeners = new Map();
  return {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => listeners.get(name)?.delete(fn);
    },
    off(name, fn) { listeners.get(name)?.delete(fn); },
    emit(name, payload) {
      for (const fn of [...(listeners.get(name) ?? [])]) { try { fn(payload); } catch (err) { console.error(`[android-builder] listener for "${name}" failed`, err); } }
    },
  };
}

function mergeDeep(base, patch) {
  if (!isObj(patch)) return patch;
  const out = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) delete out[k]; else out[k] = isObj(v) ? mergeDeep(out[k], v) : v;
  }
  return out;
}

/** In-memory host with the plugin-host contract, used when ../../core/plugin-host/ is not available. */
export function createLocalHost({ project = {}, storage = safe(() => globalThis.localStorage, null), storageKey = 'android-builder.settings' } = {}) {
  const events = emitter();
  const panes = new Map();
  const menus = new Map(MENU_IDS.map((id) => [id, []]));
  const actions = new Map();
  let doc = project;
  const subs = new Set();
  let settings = safe(() => JSON.parse(storage?.getItem(storageKey) ?? '{}'), {}) ?? {};
  const changed = (what) => events.emit(`${what}:changed`, { what });

  const host = {
    local: true,
    events,
    panes: {
      add(id, def) { panes.set(String(id), { id: String(id), ...def }); changed('panes'); return () => { panes.delete(String(id)); changed('panes'); }; },
      remove(id) { panes.delete(String(id)); changed('panes'); },
      get: (id) => panes.get(String(id)),
      list: () => [...panes.values()],
    },
    menus: {
      add(menuId, item) {
        if (!menus.has(menuId)) menus.set(menuId, []);
        menus.get(menuId).push(item);
        changed('menus');
        return () => { const list = menus.get(menuId); const i = list.indexOf(item); if (i >= 0) list.splice(i, 1); changed('menus'); };
      },
      list: (menuId) => [...(menus.get(menuId) ?? [])],
    },
    actions: {
      add(id, def) { actions.set(String(id), { ...def, id: String(id) }); changed('actions'); return () => { actions.delete(String(id)); changed('actions'); }; },
      get: (id) => actions.get(String(id)),
      has: (id) => actions.has(String(id)),
      list: () => [...actions.values()],
      async run(id, params = {}) {
        const def = actions.get(String(id));
        if (!def || typeof def.run !== 'function') throw new Error(`Unknown action: ${id}`);
        return def.run(params ?? {}, host);
      },
    },
    project: {
      get: () => doc,
      patch(patch) { doc = mergeDeep(doc, patch); for (const fn of [...subs]) safe(() => fn(doc, patch)); return doc; },
      subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    },
    settings: {
      get: (key, fallback) => (key in settings ? settings[key] : fallback),
      set(key, value) {
        settings = { ...settings, [key]: value };
        safe(() => storage?.setItem(storageKey, JSON.stringify(settings)));
        events.emit('settings:changed', { key, value });
      },
      all: () => ({ ...settings }),
    },
  };
  return host;
}

/**
 * Resolves the host: one handed in (the compiled single-piece build sets globalThis.__androidBuilderHost), the
 * plugin host module's factory, or the local in-memory host. Returns { host, source, error }.
 */
export async function resolveHost({ load = () => import('../../core/plugin-host/index.mjs'), given = globalThis.__androidBuilderHost } = {}) {
  if (given && isObj(given)) return { host: given, source: 'given' };
  let mod = null, error = null;
  try { mod = await load(); } catch (err) { error = err; }
  if (mod) {
    const factory = mod.createHost ?? mod.createPluginHost ?? mod.createBuilderHost ?? (typeof mod.default === 'function' ? mod.default : null);
    try {
      let host = factory ? await factory() : isObj(mod.host) ? mod.host : isObj(mod.default) ? mod.default : null;
      if (host && isObj(host.host)) host = host.host; // a { host, loader } bundle
      if (host && host.menus && host.actions) {
        const loadPlugins = mod.loadPlugins ?? mod.loadBuiltInPlugins ?? mod.loadBuiltinPlugins;
        if (typeof loadPlugins === 'function') { try { await loadPlugins(host); } catch (err) { console.error('[android-builder] loading plugins failed', err); } }
        return { host, source: 'plugin-host' };
      }
    } catch (err) { error = err; }
  }
  return { host: createLocalHost(), source: 'local', error };
}

function listFrom(registry, ...args) {
  if (!registry) return [];
  for (const name of ['list', 'all', 'items', 'entries', 'getAll', 'get']) {
    if (typeof registry[name] !== 'function') continue;
    const out = safe(() => registry[name](...args), undefined);
    if (out === undefined || out === null) continue;
    if (out instanceof Map) return [...out].map(([id, def]) => (isObj(def) ? { id, ...def } : def));
    if (Array.isArray(out)) return out.map((e) => (Array.isArray(e) && e.length === 2 && isObj(e[1]) ? { id: e[0], ...e[1] } : e));
    if (typeof out[Symbol.iterator] === 'function') return [...out].map((e) => (Array.isArray(e) && isObj(e[1]) ? { id: e[0], ...e[1] } : e));
    if (isObj(out)) return Object.entries(out).map(([id, def]) => (isObj(def) ? { id, ...def } : def));
  }
  return [];
}

/** The read side the shell uses, over any host that honours the contract. */
export function hostReader(host) {
  const reader = {
    host,
    /** Items registered for a menu ('nav' | 'app' | 'context', or any other id a host carries). */
    menu(menuId) {
      const reg = host?.menus;
      for (const name of ['list', 'items', 'get', 'entries']) {
        if (typeof reg?.[name] !== 'function') continue;
        const out = safe(() => reg[name](menuId), null);
        if (!out) continue;
        const list = Array.isArray(out) ? out : out instanceof Map ? [...out.values()] : isObj(out) && Array.isArray(out[menuId]) ? out[menuId] : null;
        if (!list) continue;
        // a host whose list() ignores the id returns every menu's items tagged with theirs
        return list.some((it) => isObj(it) && it.menuId) ? list.filter((it) => it.menuId === menuId) : list;
      }
      const all = safe(() => reg?.all?.(), null);
      if (all instanceof Map) return all.get(menuId) ?? [];
      return isObj(all) && Array.isArray(all[menuId]) ? all[menuId] : [];
    },
    actions() {
      return listFrom(host?.actions).map((a) => normalizeAction(a?.id, a)).filter(Boolean);
    },
    hasAction: (id) => reader.actions().some((a) => a.id === id),
    async run(id, params = {}) {
      const reg = host?.actions;
      if (typeof reg?.run === 'function') return reg.run(id, params ?? {});
      if (typeof reg?.invoke === 'function') return reg.invoke(id, params ?? {});
      if (typeof reg?.execute === 'function') return reg.execute(id, params ?? {});
      const def = reader.actions().find((a) => a.id === id);
      if (!def?.run) throw new Error(`Unknown action: ${id}`);
      return def.run(params ?? {}, host);
    },
    panes: () => listFrom(host?.panes),
    project: () => safe(() => host?.project?.get?.(), null) ?? {},
    setting: (key, fallback) => { const v = safe(() => host?.settings?.get?.(key, fallback), fallback); return v === undefined ? fallback : v; },
    setSetting(key, value) { safe(() => host?.settings?.set?.(key, value)); },
    /** Calls fn whenever a registry, the project or a setting changes. Returns an unsubscribe. */
    watch(fn) {
      const offs = [];
      const on = host?.events?.on?.bind(host.events);
      if (on) {
        for (const name of ['menus:changed', 'actions:changed', 'panes:changed', 'settings:changed', 'plugins:changed', 'menu:added', 'action:added', 'pane:added', 'registry:changed', 'layout:changed']) {
          const off = safe(() => on(name, (payload) => fn(name, payload)), null);
          if (typeof off === 'function') offs.push(off);
        }
      }
      for (const [name, reg] of [['menus', host?.menus], ['actions', host?.actions], ['panes', host?.panes], ['project', host?.project], ['settings', host?.settings]]) {
        if (typeof reg?.subscribe !== 'function') continue;
        const off = safe(() => reg.subscribe((...args) => fn(`${name}:changed`, args[0])), null);
        if (typeof off === 'function') offs.push(off);
      }
      return () => offs.forEach((off) => safe(off));
    },
  };
  return reader;
}
