// Plugin loader: discover → validate → order by dependencies → activate.
// Every step is isolated per plugin. A manifest that does not validate, a
// module that will not import, a register() that throws or hangs: each marks
// that one plugin (and whatever depends on it) and the rest of the IDE loads.

import { PluginHostError, fail, satisfies, withTimeout, toError } from './util.mjs';
import { validateManifest } from './manifest.mjs';

export const PLUGIN_STATUS = Object.freeze({
  PENDING: 'pending',     // discovered, not loaded yet
  ACTIVE: 'active',       // registered and running
  DISABLED: 'disabled',   // switched off
  BLOCKED: 'blocked',     // a dependency is missing, off, failed, or in a cycle
  FAILED: 'failed',       // import or register() failed; contributions rolled back
  INVALID: 'invalid',     // plugin.json did not validate
});
const S = PLUGIN_STATUS;
const ENABLED_KEY = 'pluginHost.enabled';

/**
 * @param {object} options
 * @param {object} options.host Host from createHost() / createServerHost().
 * @param {{ discover(): Promise<object[]> }} options.source staticSource, fsSource, httpSource or combineSources.
 * @param {{ get(): object, set(map: object): void }} [options.state] Where on/off choices persist. Default: host settings.
 * @param {string} [options.builderVersion] Checked against each manifest's engines.builder.
 * @param {number} [options.timeoutMs] Limit for importing a plugin and for its register(). Default 10000; 0 disables.
 */
export function createLoader({ host, source, state, builderVersion, timeoutMs = 10_000 } = {}) {
  if (!host?.forPlugin) fail('invalid_options', 'createLoader needs the host from createHost()');
  if (typeof source?.discover !== 'function') fail('invalid_options', 'createLoader needs a plugin source');
  const side = host.side;
  const store = state || {
    get: () => host.settings.get(ENABLED_KEY, {}),
    set: (map) => host.settings.set(ENABLED_KEY, map),
  };
  const records = new Map();
  let discovered = false;
  let queue = Promise.resolve();
  const serial = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  const usable = (rec) => rec && rec.status !== S.INVALID;
  const isEnabled = (rec) => {
    if (rec.manifest.required) return true;
    const map = store.get() || {};
    return Object.prototype.hasOwnProperty.call(map, rec.id) ? map[rec.id] !== false : rec.manifest.enabledByDefault;
  };
  const setEnabled = (id, on) => store.set({ ...(store.get() || {}), [id]: on });
  const hardDeps = (rec) => Object.keys(rec.manifest.dependencies);
  const softDeps = (rec) => Object.keys(rec.manifest.optionalDependencies).filter((d) => usable(records.get(d)));

  function invalid(entry, errors, warnings = []) {
    return {
      id: entry.id, entry, manifest: null, status: S.INVALID, reason: errors[0], errors, warnings,
      error: null, scope: null, builtin: !!entry.builtin, origin: entry.origin || '',
    };
  }

  async function discover() {
    let entries;
    try {
      entries = await source.discover();
    } catch (e) {
      host.diagnostics.report('core', 'plugins.discover', e);
      entries = [];
    }
    const seen = new Set();
    for (const entry of entries) {
      const current = records.get(entry.id);
      if (current?.status === S.ACTIVE && !seen.has(entry.id)) {
        seen.add(entry.id);
        continue; // a running plugin keeps its code until reload()
      }
      let rec;
      if (entry.error || !entry.raw) rec = invalid(entry, [entry.error || 'plugin.json is missing']);
      else {
        const res = validateManifest(entry.raw, { expectedId: entry.expectedId });
        if (!res.ok) rec = invalid(entry, res.errors, res.warnings);
        else if (seen.has(res.manifest.id)) {
          host.diagnostics.report(res.manifest.id, 'plugins.discover', new PluginHostError('duplicate_plugin', `Plugin "${res.manifest.id}" was found twice; the copy at ${entry.origin} is ignored`), 'warn');
          continue;
        } else {
          rec = {
            id: res.manifest.id, entry, manifest: res.manifest, status: S.PENDING, reason: '', errors: [], warnings: res.warnings,
            error: null, scope: null, builtin: !!entry.builtin, origin: entry.origin || '',
          };
          if (current?.status === S.FAILED) Object.assign(rec, { status: S.FAILED, reason: current.reason, error: current.error });
        }
      }
      if (seen.has(rec.id)) continue;
      seen.add(rec.id);
      records.set(rec.id, rec);
      if (rec.status === S.INVALID) {
        host.diagnostics.report(rec.id, 'manifest', new PluginHostError('invalid_manifest', `Plugin "${rec.id}" skipped: ${rec.errors.join('; ')}`, { errors: rec.errors }));
      }
      for (const origin of entry.shadows || []) {
        host.diagnostics.report(rec.id, 'plugins.discover', new PluginHostError('duplicate_plugin', `Plugin "${rec.id}" at ${origin} is shadowed by ${rec.origin}`), 'warn');
      }
    }
    for (const [id, rec] of [...records]) {
      if (seen.has(id)) continue;
      rec.scope?.dispose();
      records.delete(id);
    }
    discovered = true;
    return list();
  }

  /** Plugins caught in a hard-dependency cycle, with the loop spelled out. */
  function findCycles() {
    const cycles = new Map();
    for (const start of records.values()) {
      if (!usable(start)) continue;
      const path = [];
      const visited = new Set();
      const walk = (id) => {
        const rec = records.get(id);
        if (!usable(rec)) return false;
        path.push(id);
        for (const dep of hardDeps(rec)) {
          if (dep === start.id) return true;
          if (!visited.has(dep)) {
            visited.add(dep);
            if (walk(dep)) return true;
          }
        }
        path.pop();
        return false;
      };
      if (walk(start.id)) cycles.set(start.id, [...path, start.id].join(' → '));
    }
    return cycles;
  }

  /** Dependency order: dependencies first, then manifest `order`, then id. */
  function order(cycles = findCycles()) {
    const pool = [...records.values()]
      .filter((r) => usable(r) && !cycles.has(r.id))
      .sort((a, b) => a.manifest.order - b.manifest.order || (a.id < b.id ? -1 : 1));
    const placed = new Set();
    const out = [];
    const inPool = new Set(pool.map((r) => r.id));
    const ready = (rec, soft) =>
      [...hardDeps(rec), ...(soft ? softDeps(rec) : [])].every((d) => !inPool.has(d) || placed.has(d));
    while (out.length < pool.length) {
      // Optional dependencies only shape the order; if they form a loop, ignore them.
      const next = pool.find((r) => !placed.has(r.id) && ready(r, true))
        || pool.find((r) => !placed.has(r.id) && ready(r, false))
        || pool.find((r) => !placed.has(r.id));
      placed.add(next.id);
      out.push(next);
    }
    return out;
  }

  /** Why `rec` cannot run as things stand, or '' when it can. */
  function staticProblem(rec, cycles, wanted) {
    if (cycles.has(rec.id)) return `Dependency cycle: ${cycles.get(rec.id)}`;
    if (builderVersion && rec.manifest.engines.builder && !satisfies(builderVersion, rec.manifest.engines.builder)) {
      return `Needs Android Builder ${rec.manifest.engines.builder}; this is ${builderVersion}`;
    }
    for (const [dep, range] of Object.entries(rec.manifest.dependencies)) {
      const other = records.get(dep);
      if (!other) return `Needs plugin "${dep}", which is not installed`;
      if (other.status === S.INVALID) return `Needs plugin "${dep}", whose plugin.json is invalid`;
      if (!satisfies(other.manifest.version, range)) return `Needs plugin "${dep}" ${range}; installed is ${other.manifest.version}`;
      if (!wanted.has(dep)) {
        return !isEnabled(other) ? `Needs plugin "${dep}", which is disabled` : `Needs plugin "${dep}", which is not running`;
      }
    }
    return '';
  }

  const moduleLoader = (rec) => (side === 'server' ? rec.entry.loadServer : rec.entry.load);

  async function activate(rec) {
    const load = moduleLoader(rec);
    if (!load && side === 'server') {
      // Client-only plugin: nothing to run here, but dependants may proceed.
      Object.assign(rec, { status: S.ACTIVE, reason: '', error: null, scope: null });
      return true;
    }
    let scope;
    try {
      if (!load) fail('invalid_plugin', `Plugin "${rec.id}" has no ${rec.manifest.main}`);
      scope = host.forPlugin(rec.manifest);
      const mod = await withTimeout(Promise.resolve().then(load), timeoutMs, `Loading plugin "${rec.id}"`);
      const name = side === 'server' ? 'registerServer' : 'register';
      const fn = mod?.[name] ?? mod?.default?.[name] ?? (side === 'client' && typeof mod?.default === 'function' ? mod.default : undefined);
      if (typeof fn !== 'function') fail('invalid_plugin', `Plugin "${rec.id}" does not export ${name}(host)`);
      const out = await withTimeout(Promise.resolve().then(() => fn(scope.host)), timeoutMs, `${name}() of plugin "${rec.id}"`);
      if (typeof out === 'function') scope.host.onDispose(out);
      Object.assign(rec, { status: S.ACTIVE, reason: '', error: null, scope });
      host.events.emit('plugin:activated', { id: rec.id });
      return true;
    } catch (e) {
      scope?.dispose(); // roll back whatever it managed to register
      const error = host.diagnostics.report(rec.id, 'register', toError(e));
      Object.assign(rec, { status: S.FAILED, reason: error.message, error, scope: null });
      host.events.emit('plugin:failed', { id: rec.id, error });
      return false;
    }
  }

  function deactivate(rec) {
    if (rec.status !== S.ACTIVE) return;
    rec.scope?.dispose();
    rec.scope = null;
    rec.status = S.PENDING;
    host.events.emit('plugin:deactivated', { id: rec.id });
  }

  /** Bring the running set in line with what is installed, enabled and satisfiable. */
  async function settle(retry = new Set()) {
    const cycles = findCycles();
    const sequence = order(cycles);
    const wanted = new Set();
    const problems = new Map();
    const judge = (rec) => {
      if (!isEnabled(rec)) return problems.set(rec.id, { status: S.DISABLED, reason: '' });
      const problem = staticProblem(rec, cycles, wanted);
      if (problem) return problems.set(rec.id, { status: S.BLOCKED, reason: problem });
      if (rec.status === S.FAILED && !retry.has(rec.id)) return problems.set(rec.id, { status: S.FAILED, reason: rec.reason });
      return wanted.add(rec.id);
    };
    for (const rec of sequence) judge(rec);
    for (const id of cycles.keys()) judge(records.get(id));

    // Stop dependants before the plugins they depend on.
    for (const rec of [...sequence].reverse()) if (!wanted.has(rec.id)) deactivate(rec);
    for (const id of cycles.keys()) deactivate(records.get(id));

    for (const rec of [...sequence, ...[...cycles.keys()].map((id) => records.get(id))]) {
      const problem = problems.get(rec.id);
      if (problem) {
        Object.assign(rec, problem, problem.status === S.FAILED ? {} : { error: null });
        continue;
      }
      if (rec.status === S.ACTIVE) continue;
      const down = hardDeps(rec).find((d) => records.get(d)?.status !== S.ACTIVE);
      if (down) {
        Object.assign(rec, { status: S.BLOCKED, reason: `Needs plugin "${down}", which failed to start`, error: null });
        continue;
      }
      await activate(rec);
    }
    host.events.emit('plugins:changed', { plugins: list() });
    return list();
  }

  const known = (id) => {
    const rec = records.get(id);
    if (!rec) fail('unknown_plugin', `No plugin "${id}"`);
    if (rec.status === S.INVALID) fail('invalid_manifest', `Plugin "${id}" cannot be used: ${rec.errors.join('; ')}`, { errors: rec.errors });
    return rec;
  };

  function dependentsOf(id) {
    return [...records.values()].filter((r) => usable(r) && hardDeps(r).includes(id)).map((r) => r.id);
  }

  function describe(rec) {
    const m = rec.manifest;
    return {
      id: rec.id,
      name: m?.name ?? rec.id,
      version: m?.version ?? '',
      description: m?.description ?? '',
      icon: m?.icon ?? '',
      status: rec.status,
      reason: rec.reason || '',
      enabled: m ? isEnabled(rec) : false,
      required: !!m?.required,
      builtin: rec.builtin,
      origin: rec.origin,
      dependencies: m ? { ...m.dependencies } : {},
      optionalDependencies: m ? { ...m.optionalDependencies } : {},
      dependents: m ? dependentsOf(rec.id) : [],
      errors: [...rec.errors],
      warnings: [...rec.warnings],
      declares: m ? m.contributes : null,
      contributions: rec.status === S.ACTIVE ? host.contributionsOf(rec.id) : null,
    };
  }

  function list() {
    const cycles = findCycles();
    const sorted = order(cycles).map((r) => r.id);
    const rest = [...records.keys()].filter((id) => !sorted.includes(id)).sort();
    return [...sorted, ...rest].map((id) => describe(records.get(id)));
  }

  return {
    /** Read the source and validate every manifest. Never rejects. */
    discover: () => serial(discover),
    /** Discover (first time) and start every enabled plugin in dependency order. Never rejects. */
    loadAll: () => serial(async () => {
      if (!discovered) await discover();
      return settle();
    }),
    /** Switch a plugin on (persisted) and start it plus anything that was waiting on it. */
    enable: (id) => serial(async () => {
      known(id);
      setEnabled(id, true);
      await settle(new Set([id]));
      return describe(records.get(id));
    }),
    /** Switch a plugin off (persisted). Plugins that depend on it stop first and show as blocked. */
    disable: (id) => serial(async () => {
      const rec = known(id);
      if (rec.manifest.required) fail('plugin_required', `"${rec.manifest.name}" is part of the builder and cannot be disabled`);
      setEnabled(id, false);
      await settle();
      return describe(records.get(id));
    }),
    /** Stop a plugin, re-read the source and start it again; also retries a failed plugin. */
    reload: (id) => serial(async () => {
      const rec = known(id);
      const stopped = [];
      const stop = (r) => {
        for (const d of dependentsOf(r.id)) stop(records.get(d));
        if (r.status === S.ACTIVE) stopped.push(r.id);
        deactivate(r);
      };
      stop(rec);
      await discover();
      if (!records.has(id)) fail('unknown_plugin', `Plugin "${id}" is no longer installed`);
      await settle(new Set([id, ...stopped]));
      return describe(records.get(id));
    }),
    /** Stop everything, dependants first. */
    unloadAll: () => serial(async () => {
      for (const rec of order().reverse()) deactivate(rec);
      host.events.emit('plugins:changed', { plugins: list() });
    }),
    list,
    get: (id) => (records.has(id) ? describe(records.get(id)) : undefined),
    isActive: (id) => records.get(id)?.status === S.ACTIVE,
    /** Ids in the order they load. */
    order: () => order().map((r) => r.id),
    subscribe: (fn) => host.events.on('plugins:changed', ({ plugins }) => fn(plugins)),
  };
}

/** One call for app start-up: create a loader, discover and load everything. */
export async function bootPlugins(options) {
  const loader = createLoader(options);
  await loader.loadAll();
  return loader;
}
