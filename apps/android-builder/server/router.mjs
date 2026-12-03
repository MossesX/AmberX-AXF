// Route table, the server host handed to route files and plugins, and the
// loader that discovers both:
//
//   server/routes/*.mjs        export register(serverHost)       → routes at any path
//   plugins/<id>/server.mjs    export registerServer(serverHost) → routes under /api/plugins/<id>
//
// A plugin that fails to load is rolled back and reported; it never stops the
// server or another plugin.

import { EventEmitter } from 'node:events';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createActions } from './lib/actions.mjs';
import { isPlainObject } from './lib/http.mjs';
import { writeFileAtomic } from './store/atomic.mjs';

export const ROUTE_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
export const PLUGIN_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const PLUGIN_ROUTE_BASE = '/api/plugins';
export const SERVER_HOST_API_VERSION = '1.0.0';

const SEGMENT = /^(?:[:*][A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9._~-]+)$/;

export class RouterError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RouterError';
    this.code = code;
  }
}
const fail = (code, message) => {
  throw new RouterError(code, message);
};

const splitPath = (path) => {
  const clean = String(path).split('?')[0].replace(/\/+$/, '');
  return clean === '' ? [] : clean.replace(/^\//, '').split('/');
};

/**
 * Route table. Patterns are literal segments, `:name` params and a final
 * `*name` that captures the rest of the path. The most specific match wins.
 */
export function createRouter() {
  const routes = new Map();
  let seq = 0;

  const candidates = (segs) => {
    const byMethod = new Map();
    for (const route of routes.values()) {
      const { segments, wildcard } = route;
      if (wildcard ? segs.length < segments.length - 1 : segs.length !== segments.length) continue;
      const params = {};
      let score = 0;
      let ok = true;
      for (let i = 0; i < segments.length && ok; i++) {
        const want = segments[i];
        if (want.startsWith('*')) {
          params[want.slice(1)] = segs.slice(i).join('/');
        } else if (want.startsWith(':')) {
          params[want.slice(1)] = segs[i];
          score += 1;
        } else if (want === segs[i]) score += 2;
        else ok = false;
      }
      if (!ok) continue;
      const best = byMethod.get(route.method);
      if (!best || best.score < score) byMethod.set(route.method, { route, params, score });
    }
    return byMethod;
  };

  const decodeSegments = (pathname) => {
    try {
      return splitPath(pathname).map((s) => decodeURIComponent(s));
    } catch {
      return null;
    }
  };

  const api = {
    /**
     * add(method, path, handler, opts?) or add({ method, path, handler, ...opts }).
     * Options: `public` (no sign-in needed), `description`, `maxBodyBytes`, `plugin` (owner).
     * Returns a dispose function.
     */
    add(a, b, c, d) {
      const def = isPlainObject(a) ? a : { ...(d || {}), method: a, path: b, handler: c };
      const method = String(def.method || 'GET').toUpperCase();
      if (!ROUTE_METHODS.includes(method)) fail('invalid_route', `Route method must be one of ${ROUTE_METHODS.join(', ')}`);
      if (typeof def.path !== 'string' || !def.path.startsWith('/')) fail('invalid_route', 'Route path must start with "/"');
      if (typeof def.handler !== 'function') fail('invalid_route', `Route ${method} ${def.path} needs a handler(ctx) function`);
      const segments = splitPath(def.path);
      segments.forEach((seg, i) => {
        if (!SEGMENT.test(seg) || seg === '.' || seg === '..') fail('invalid_route', `Route path "${def.path}" has an invalid segment "${seg}"`);
        if (seg.startsWith('*') && i !== segments.length - 1) fail('invalid_route', `Route path "${def.path}": a *wildcard must come last`);
      });
      const shape = segments.map((s) => (s.startsWith(':') ? ':' : s.startsWith('*') ? '*' : s)).join('/');
      const key = `${method} /${shape}`;
      if (routes.has(key)) fail('duplicate_route', `Route ${method} ${def.path} is already registered by "${routes.get(key).plugin}"`);
      const route = Object.freeze({
        id: `${method} /${segments.join('/')}`,
        method,
        path: `/${segments.join('/')}`,
        segments: Object.freeze(segments),
        wildcard: segments.at(-1)?.startsWith('*') === true,
        handler: def.handler,
        public: def.public === true,
        description: typeof def.description === 'string' ? def.description : '',
        maxBodyBytes: Number.isInteger(def.maxBodyBytes) && def.maxBodyBytes > 0 ? def.maxBodyBytes : undefined,
        plugin: typeof def.plugin === 'string' ? def.plugin : 'core',
        seq: seq++,
      });
      routes.set(key, route);
      return () => {
        if (routes.get(key) === route) routes.delete(key);
      };
    },
    list: () => [...routes.values()].sort((x, y) => x.seq - y.seq),
    /** JSON-safe route table for API docs, the CLI and MCP. */
    describe: () => api.list().map(({ method, path, description, plugin, public: open }) => ({ method, path, description, plugin, public: open })),
    /**
     * @returns {{ route, params } | { allowed: string[] } | null}
     *   a match, the methods this path does support (405), or null (404)
     */
    match(method, pathname) {
      const segs = decodeSegments(pathname);
      if (!segs) return null;
      const byMethod = candidates(segs);
      const wanted = String(method).toUpperCase();
      const found = byMethod.get(wanted === 'HEAD' ? 'GET' : wanted);
      if (found) return { route: found.route, params: found.params };
      return byMethod.size ? { allowed: [...byMethod.keys()].sort() } : null;
    },
  };
  return api;
}

/** Per-owner settings kept as one small JSON file each. */
function createSettings(dir) {
  const cache = new Map();
  const fileFor = (owner) => join(dir, `${owner}.json`);
  const load = async (owner) => {
    if (!cache.has(owner)) {
      let data = {};
      try {
        const parsed = JSON.parse(await readFile(fileFor(owner), 'utf8'));
        if (isPlainObject(parsed)) data = parsed;
      } catch (e) {
        if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
      }
      cache.set(owner, data);
    }
    return cache.get(owner);
  };
  return (owner) => ({
    async get(key, fallback) {
      const data = await load(owner);
      if (key === undefined) return structuredClone(data);
      return Object.hasOwn(data, key) ? structuredClone(data[key]) : fallback;
    },
    async set(key, value) {
      if (typeof key !== 'string' || key === '' || key === '__proto__') throw new TypeError('settings.set needs a key');
      const data = { ...(await load(owner)) };
      if (value === undefined) delete data[key];
      else data[key] = structuredClone(value);
      cache.set(owner, data);
      if (dir) await writeFileAtomic(fileFor(owner), `${JSON.stringify(data, null, 1)}\n`);
    },
  });
}

/**
 * The server host: what route files and plugin server modules receive.
 *
 *   routes.add(method, path, handler, opts?)   handler(ctx) → value | { status, headers, body }
 *   actions.add(id, { title, params, run, voice })  run(params, ctx)
 *   projects                                   the project store
 *   settings.get/set, events.on/emit, log, config
 */
export function createServerHost({ router = createRouter(), actions, store, config = {}, log = console, settingsDir } = {}) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  const registry = actions || createActions({ onChange: (change) => emitter.emit('actions:changed', change) });
  const settingsFor = createSettings(settingsDir);
  const plugins = new Map();

  const emit = (name, payload) => {
    // A throwing listener must not break the emitter's caller.
    for (const listener of emitter.listeners(name)) {
      try {
        listener(payload);
      } catch (e) {
        log.error?.(`[android-builder] event listener for "${name}" failed:`, e);
      }
    }
  };

  const facade = (owner, track = (dispose) => dispose) => {
    const core = owner === 'core';
    const prefix = core ? '' : `${PLUGIN_ROUTE_BASE}/${owner}`;
    return Object.freeze({
      side: 'server',
      apiVersion: SERVER_HOST_API_VERSION,
      plugin: owner,
      config,
      log,
      projects: store,
      routes: Object.freeze({
        basePath: prefix || '/',
        add(a, b, c, d) {
          const def = isPlainObject(a) ? { ...a } : { ...(d || {}), method: a, path: b, handler: c };
          if (typeof def.path !== 'string' || !def.path.startsWith('/')) fail('invalid_route', 'Route path must start with "/"');
          return track(router.add({ ...def, path: `${prefix}${def.path}`, plugin: owner }));
        },
        url: (path = '') => `${prefix}${path}` || '/',
        list: router.list,
        describe: router.describe,
        match: router.match,
      }),
      actions: Object.freeze({
        add: (id, def) => track(registry.add(owner, id, def)),
        has: registry.has,
        get: registry.get,
        list: registry.list,
        describe: registry.describe,
        run: registry.run,
      }),
      events: Object.freeze({
        on(name, listener) {
          emitter.on(name, listener);
          return track(() => emitter.off(name, listener));
        },
        emit,
      }),
      settings: settingsFor(owner),
      plugins: Object.freeze({ list: () => [...plugins.values()].map((p) => ({ ...p })) }),
    });
  };

  const host = facade('core');
  return Object.assign(Object.create(host), {
    router,
    actionRegistry: registry,
    /** Scoped host for one plugin; `dispose()` removes everything it contributed. */
    forPlugin(id) {
      if (!PLUGIN_ID.test(id) || id === 'core') fail('invalid_plugin', `"${id}" is not a valid plugin id`);
      const disposers = [];
      const scoped = facade(id, (dispose) => {
        disposers.push(dispose);
        return dispose;
      });
      return {
        host: scoped,
        dispose() {
          for (const dispose of disposers.splice(0).reverse()) {
            try {
              dispose();
            } catch {
              /* keep unwinding */
            }
          }
        },
      };
    },
    recordPlugin: (state) => plugins.set(state.id, state),
  });
}

const withTimeout = (promise, ms, what) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms} ms`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
};

const entryOf = (module, names) => {
  for (const name of names) if (typeof module?.[name] === 'function') return module[name];
  return null;
};

/** Import every `*.mjs` in `routesDir` (sorted) and call its register(serverHost). A broken core route file is fatal. */
export async function loadRouteFiles(host, routesDir, { importModule = (url) => import(url) } = {}) {
  const dir = resolve(routesDir);
  let names;
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter((d) => d.isFile() && d.name.endsWith('.mjs') && !d.name.endsWith('.test.mjs') && !/^[_.]/.test(d.name))
      .map((d) => d.name)
      .sort();
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const loaded = [];
  for (const name of names) {
    const module = await importModule(pathToFileURL(join(dir, name)).href);
    const register = entryOf(module, ['register', 'registerServer', 'default']);
    if (!register) fail('invalid_route_file', `routes/${name} must export register(serverHost)`);
    await register(host);
    loaded.push(name);
  }
  return loaded;
}

/**
 * Load `<pluginsDir>/<id>/server.mjs` for every plugin folder with a
 * plugin.json. Folders starting with "_" or "." are skipped. Each plugin gets
 * a scoped host; a failure removes what that plugin registered and is recorded
 * in the returned state list (also at GET /api/plugins).
 */
export async function loadPluginServers(host, pluginsDir, { importModule = (url) => import(url), timeoutMs = 10_000, disabled = [] } = {}) {
  const dir = resolve(pluginsDir);
  let folders;
  try {
    folders = (await readdir(dir, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && !/^[_.]/.test(d.name))
      .map((d) => d.name)
      .sort();
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const states = [];
  for (const folder of folders) {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(join(dir, folder, 'plugin.json'), 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      states.push({ id: folder, status: 'failed', server: false, error: 'plugin.json is not valid JSON' });
      continue;
    }
    const state = { id: folder, name: manifest?.name ?? folder, version: manifest?.version ?? null, status: 'client-only', server: false, error: null };
    states.push(state);
    if (!PLUGIN_ID.test(folder) || manifest?.id !== folder) {
      Object.assign(state, { status: 'failed', error: 'plugin.json "id" must match the folder name' });
      continue;
    }
    if (disabled.includes(folder) || manifest.enabled === false) {
      state.status = 'disabled';
      continue;
    }
    const serverFile = typeof manifest.server === 'string' ? manifest.server : 'server.mjs';
    if (manifest.server === false || /(^|[\\/])\.\.([\\/]|$)/.test(serverFile) || /^[\\/]/.test(serverFile)) continue;
    let scope;
    try {
      const file = join(dir, folder, serverFile);
      // No server module: a browser-only plugin.
      if (!(await stat(file).then((info) => info.isFile(), () => false))) continue;
      const module = await importModule(pathToFileURL(file).href);
      const register = entryOf(module, ['registerServer']);
      if (!register) throw new Error('server module must export registerServer(serverHost)');
      scope = host.forPlugin(folder);
      await withTimeout(Promise.resolve(register(scope.host)), timeoutMs, 'registerServer');
      Object.assign(state, { status: 'active', server: true });
    } catch (e) {
      scope?.dispose();
      Object.assign(state, { status: 'failed', error: String(e?.message || e) });
      host.log.error?.(`[android-builder] plugin "${folder}" server module failed to load:`, e);
    }
  }
  for (const state of states) host.recordPlugin(state);
  return states;
}
