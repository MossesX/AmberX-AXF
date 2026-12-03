// The plugin host: one kernel that owns every registry, and a scoped facade
// per plugin (`register(host)` receives the facade). The facade remembers
// everything its plugin adds, so disabling or failing a plugin removes all of
// its contributions, listeners and subscriptions in one step.

import { PluginHostError, fail, toError, isPlainObject } from './util.mjs';
import { createEmitter, createProjectStore, createSettingsStore } from './stores.mjs';
import { createPanes, createActions, createMenus, createWizard, createRollables } from './contributions.mjs';
import { createRoutes } from './routes.mjs';
import { validateManifest } from './manifest.mjs';

export const HOST_API_VERSION = '1.0.0';
const CORE = 'core';

/**
 * Create a plugin host.
 *
 * @param {object} [options]
 * @param {'client'|'server'} [options.side] Which half of the builder this host runs in. Default 'client'.
 * @param {object} [options.project] Project store with get/patch/subscribe. Default: in-memory store.
 * @param {object} [options.settings] Settings store with get/set/subscribe. Default: in-memory store.
 * @param {string} [options.basePath] URL prefix of plugin routes. Default '/api/android-builder/plugins'.
 * @param {Function} [options.authorize] Server: `(request, route) => truthy | user` for non-public routes.
 * @param {{ open(id, ctx): object }} [options.projects] Server: opens the project a request names.
 * @param {number} [options.maxDiagnostics] How many diagnostics to keep. Default 200.
 * @param {Function} [options.onError] Called with every diagnostic of level 'error'.
 */
export function createHost(options = {}) {
  const side = options.side === 'server' ? 'server' : 'client';
  const maxDiagnostics = options.maxDiagnostics ?? 200;
  const diagnostics = [];
  const scopes = new Map();
  let reporting = false;

  const k = {
    side,
    report(plugin, where, err, level = 'error') {
      const error = toError(err);
      const entry = { time: Date.now(), level, plugin, where, message: error.message, error };
      diagnostics.push(entry);
      if (diagnostics.length > maxDiagnostics) diagnostics.splice(0, diagnostics.length - maxDiagnostics);
      if (!reporting) {
        reporting = true;
        try {
          if (level === 'error') options.onError?.(entry);
          emitter.emit(level === 'error' ? 'plugin:error' : 'plugin:diagnostic', entry);
        } catch {
          // A failing error listener must not turn one fault into two.
        } finally {
          reporting = false;
        }
      }
      return error;
    },
    guard(plugin, where, fn, fallback) {
      try {
        const out = fn();
        if (out && typeof out.catch === 'function') out.catch((e) => k.report(plugin, where, e));
        return out;
      } catch (e) {
        k.report(plugin, where, e);
        return fallback;
      }
    },
    emit: (name, payload) => emitter.emit(name, payload),
    facade: (plugin) => (plugin === CORE ? host : scopes.get(plugin)?.host ?? host),
    settingsFor: (plugin) => (plugin === CORE ? settingsStore : scopedSettings(plugin, scopes.get(plugin)?.manifest)),
  };

  const emitter = createEmitter({ onError: (e, name) => k.report(CORE, `event ${name}`, e) });
  const projectStore = options.project || createProjectStore({}, { onError: (e) => k.report(CORE, 'project.subscribe', e) });
  const settingsStore = options.settings || createSettingsStore({ onError: (e) => k.report(CORE, 'settings.subscribe', e) });
  for (const [name, store, methods] of [['project', projectStore, ['get', 'patch', 'subscribe']], ['settings', settingsStore, ['get', 'set', 'subscribe']]]) {
    for (const m of methods) if (typeof store?.[m] !== 'function') fail('invalid_options', `options.${name} must implement ${methods.join('/')}`);
  }
  k.project = projectStore;

  const panes = createPanes(k);
  const actions = createActions(k);
  const menus = createMenus(k, actions);
  const wizard = createWizard(k);
  const rollables = createRollables(k);
  const routes = createRoutes(k, options);
  const services = new Map();

  const settingKey = (plugin, key) => `plugins.${plugin}.${key}`;
  function scopedSettings(plugin, manifest, track = (d) => d) {
    const declared = (key) => manifest?.contributes?.settings?.find((s) => s.key === key)?.default;
    return {
      get: (key, fallback) => settingsStore.get(settingKey(plugin, key), fallback === undefined ? declared(key) : fallback),
      set: (key, value) => settingsStore.set(settingKey(plugin, key), value),
      subscribe: (key, fn) =>
        track(settingsStore.subscribe(settingKey(plugin, key), (value) =>
          k.guard(plugin, `settings.subscribe ${key}`, () => fn(value === undefined ? declared(key) : value)))),
    };
  }

  const KIND_LABEL = { panes: 'pane', menus: 'menu item', actions: 'action', wizardPages: 'wizard page', rollables: 'rollable', routes: 'route', services: 'service' };

  /** Build the API one owner sees. `scope` is null for the core host. */
  function buildApi(owner, scope) {
    const alive = () => {
      if (scope?.disposed) fail('plugin_disposed', `Plugin "${owner}" is no longer active and cannot use the host`);
    };
    const track = (dispose) => {
      if (!scope) return dispose;
      scope.disposers.add(dispose);
      return () => {
        scope.disposers.delete(dispose);
        dispose();
      };
    };
    const declared = (kind, id, match = (e) => e.id === id) => {
      const manifest = scope?.manifest;
      if (!manifest || scope.undeclared.has(`${kind}:${id}`)) return;
      if (manifest.contributes[kind].some(match)) return;
      scope.undeclared.add(`${kind}:${id}`);
      k.report(owner, 'manifest', new PluginHostError('undeclared_contribution',
        `${KIND_LABEL[kind]} "${id}" is not declared under contributes.${kind} in plugin.json`), 'warn');
    };
    const sideOnly = (want, what) => () =>
      fail('wrong_side', `${what} is only available on the ${want} (this host runs on the ${side})`);
    const guarded = (where, fn) => {
      if (typeof fn !== 'function') fail('invalid_subscriber', `${where} needs a function`);
      return (...args) => k.guard(owner, where, () => fn(...args));
    };
    const client = side === 'client';

    const api = {
      side,
      apiVersion: HOST_API_VERSION,
      plugin: Object.freeze(scope
        ? { id: owner, name: scope.manifest?.name ?? owner, version: scope.manifest?.version ?? '0.0.0' }
        : { id: CORE, name: 'Android Builder', version: HOST_API_VERSION }),

      panes: {
        add: client
          ? (id, def) => {
            alive();
            const d = track(panes.add(owner, id, def));
            declared('panes', id);
            return d;
          }
          : sideOnly('client', 'panes.add'),
        get: panes.get, has: panes.has, list: panes.list, subscribe: (fn) => track(panes.subscribe(guarded('panes.subscribe', fn))), mount: panes.mount,
      },

      menus: {
        add: client
          ? (menuId, item) => {
            alive();
            const d = track(menus.add(owner, menuId, item));
            if (!item.separator) {
              const id = item.id ?? item.action;
              declared('menus', `${menuId}:${id}`, (e) => e.menu === menuId && e.id === id);
            }
            return d;
          }
          : sideOnly('client', 'menus.add'),
        get: menus.get, raw: menus.raw, list: menus.list, invoke: menus.invoke, subscribe: (fn) => track(menus.subscribe(guarded('menus.subscribe', fn))),
      },

      actions: {
        add: (id, def) => {
          alive();
          const d = track(actions.add(owner, id, def));
          declared('actions', id);
          return d;
        },
        get: actions.get, has: actions.has, list: actions.list, describe: actions.describe, isEnabled: actions.isEnabled,
        run: actions.run, tryRun: actions.tryRun, matchVoice: actions.matchVoice, runVoice: actions.runVoice,
        subscribe: (fn) => track(actions.subscribe(guarded('actions.subscribe', fn))),
      },

      wizard: {
        addPage: (def) => {
          alive();
          const d = track(wizard.addPage(owner, def));
          declared('wizardPages', def.id);
          return d;
        },
        get: wizard.get, has: wizard.has, pages: wizard.pages, mount: wizard.mount, validate: wizard.validate, validateAll: wizard.validateAll,
        subscribe: (fn) => track(wizard.subscribe(guarded('wizard.subscribe', fn))),
      },

      rollables: {
        add: (def) => {
          alive();
          const d = track(rollables.add(owner, def));
          declared('rollables', def.path);
          return d;
        },
        category: (id, def) => {
          alive();
          return track(rollables.category(owner, id, def));
        },
        get: rollables.get, has: rollables.has, list: rollables.list, tree: rollables.tree, roll: rollables.roll, isLocked: rollables.isLocked,
        subscribe: (fn) => track(rollables.subscribe(guarded('rollables.subscribe', fn))),
      },

      routes: {
        add: client
          ? sideOnly('server', 'routes.add (export registerServer(serverHost) from server.mjs)')
          : (a, b, c, d) => {
            alive();
            const dispose = track(routes.add(owner, a, b, c, d));
            const method = String((isPlainObject(a) ? a.method : a) || 'GET').toUpperCase();
            const path = isPlainObject(a) ? a.path : b;
            declared('routes', `${method} ${path}`);
            return dispose;
          },
        url: (path) => routes.url(owner, path),
        basePath: routes.basePath,
        list: routes.list, describe: routes.describe, match: routes.match, handle: routes.handle, nodeHandler: routes.nodeHandler,
      },

      project: {
        get: (path) => projectStore.get(path),
        patch: (...args) => {
          alive();
          return projectStore.patch(...args);
        },
        subscribe: (a, b) => {
          alive();
          return track(typeof a === 'function'
            ? projectStore.subscribe(guarded('project.subscribe', a))
            : projectStore.subscribe(a, guarded(`project.subscribe ${a}`, b)));
        },
        ...(typeof projectStore.replace === 'function' ? { replace: (doc, meta) => (alive(), projectStore.replace(doc, meta)) } : {}),
        ...(typeof options.projects?.open === 'function' ? { for: (id, ctx) => options.projects.open(id, ctx) } : {}),
      },

      settings: scope
        ? {
          ...scopedSettings(owner, scope.manifest, track),
          /** IDE-wide settings (layout, theme, ...), not namespaced to this plugin. */
          app: {
            get: (key, fallback) => settingsStore.get(key, fallback),
            set: (key, value) => settingsStore.set(key, value),
            subscribe: (key, fn) => track(settingsStore.subscribe(key, guarded(`settings.app.subscribe ${key}`, fn))),
          },
        }
        : {
          get: (key, fallback) => settingsStore.get(key, fallback),
          set: (key, value) => settingsStore.set(key, value),
          subscribe: (a, b) => settingsStore.subscribe(a, b),
          all: () => settingsStore.all?.() ?? {},
          forPlugin: (id) => scopedSettings(id, scopes.get(id)?.manifest),
          /** Settings declared by active plugins, for the Settings dialog. */
          declared: () => [...scopes.values()].flatMap((s) =>
            (s.manifest?.contributes?.settings || []).map((def) => ({ ...def, plugin: s.id, pluginName: s.manifest.name }))),
        },

      events: {
        on: (name, fn) => {
          alive();
          return track(emitter.on(name, guarded(`event ${name}`, fn)));
        },
        once: (name, fn) => {
          alive();
          const wrapped = guarded(`event ${name}`, fn);
          let off = () => {};
          off = track(emitter.once(name, (...args) => {
            off();
            return wrapped(...args);
          }));
          return off;
        },
        emit: (name, payload) => {
          alive();
          return emitter.emit(name, payload);
        },
      },

      /** Capability services: how plugins use each other without naming each other. */
      services: {
        provide: (name, impl) => {
          alive();
          if (typeof name !== 'string' || !name) fail('invalid_contribution', 'Service name must be a non-empty string');
          if (services.has(name)) fail('duplicate_contribution', `Service "${name}" is already provided by "${services.get(name).plugin}"`);
          const entry = { impl, plugin: owner };
          services.set(name, entry);
          declared('services', name);
          emitter.emit('services:changed', { type: 'add', id: name, plugin: owner });
          return track(() => {
            if (services.get(name) !== entry) return;
            services.delete(name);
            emitter.emit('services:changed', { type: 'remove', id: name, plugin: owner });
          });
        },
        get: (name) => services.get(name)?.impl,
        has: (name) => services.has(name),
        list: () => [...services].map(([name, s]) => ({ name, plugin: s.plugin })),
      },

      log: {
        info: (message) => void k.report(owner, 'log', new Error(String(message)), 'info'),
        warn: (message) => void k.report(owner, 'log', new Error(String(message)), 'warn'),
        error: (message) => void k.report(owner, 'log', message instanceof Error ? message : new Error(String(message))),
      },

      /** Run `fn` when this plugin is disabled, reloaded or fails. */
      onDispose: (fn) => {
        if (typeof fn !== 'function') fail('invalid_subscriber', 'onDispose needs a function');
        if (!scope) return () => {};
        alive();
        return track(() => k.guard(owner, 'onDispose', fn));
      },
    };
    for (const part of Object.values(api)) if (isPlainObject(part)) Object.freeze(part);
    return api;
  }

  const host = buildApi(CORE, null);

  /**
   * Open a scope for one plugin. Returns the facade its register() receives
   * and a dispose() that removes everything the plugin added. Used by the
   * loader; tests and tools can call it directly.
   * @param {object} manifest A validated manifest, or raw plugin.json content.
   */
  host.forPlugin = (manifest) => {
    // Validation is idempotent, so an already-normalised manifest passes through unchanged.
    const res = validateManifest(manifest);
    if (!res.ok) fail('invalid_manifest', `Invalid plugin manifest: ${res.errors.join('; ')}`, { errors: res.errors });
    const normal = res.manifest;
    const { id } = normal;
    if (id === CORE) fail('invalid_manifest', '"core" is reserved');
    if (scopes.has(id)) fail('plugin_active', `Plugin "${id}" already has an active scope`);
    const scope = { id, manifest: normal, disposers: new Set(), undeclared: new Set(), disposed: false, host: null };
    scope.host = Object.freeze(buildApi(id, scope));
    scopes.set(id, scope);
    return {
      host: scope.host,
      dispose() {
        if (scope.disposed) return;
        scope.disposed = true;
        scopes.delete(id);
        // Last added, first removed.
        for (const dispose of [...scope.disposers].reverse()) k.guard(id, 'dispose', dispose);
        scope.disposers.clear();
      },
    };
  };

  host.diagnostics = Object.freeze({
    list: (filter = {}) => diagnostics.filter((d) => (!filter.plugin || d.plugin === filter.plugin) && (!filter.level || d.level === filter.level)),
    clear: () => void diagnostics.splice(0),
    report: (plugin, where, error, level) => k.report(plugin, where, error, level),
  });
  /** Ids of plugins that currently hold a scope. */
  host.activePlugins = () => [...scopes.keys()];
  /** Everything one plugin has registered right now, by kind. */
  host.contributionsOf = (id) => ({
    panes: panes.list().filter((e) => e.plugin === id).map((e) => e.id),
    menus: ['nav', 'app', 'context'].flatMap((m) => menus.raw(m)).filter((e) => e.plugin === id).map((e) => `${e.menu}:${e.id}`),
    actions: actions.list().filter((e) => e.plugin === id).map((e) => e.id),
    wizardPages: wizard.pages().filter((e) => e.plugin === id).map((e) => e.id),
    rollables: rollables.list().filter((e) => e.plugin === id).map((e) => e.path),
    routes: routes.list().filter((e) => e.plugin === id).map((e) => e.id),
    services: [...services].filter(([, s]) => s.plugin === id).map(([name]) => name),
  });
  return host;
}

/** Shorthand for the server half: `createHost({ ...options, side: 'server' })`. */
export const createServerHost = (options = {}) => createHost({ ...options, side: 'server' });
