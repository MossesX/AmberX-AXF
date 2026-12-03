// Default stores and the event emitter behind host.project, host.settings and
// host.events. The builder injects its real project store (core/project-doc
// validation, persistence, undo) through createHost({ project }); anything
// with the same get/patch/subscribe shape works.

import { deepFreeze, deepClone, getPath, setPath, mergePatch, isPlainObject, fail, toError } from './util.mjs';

/**
 * Event emitter where a throwing listener never stops the others.
 * `on('*', fn)` receives `(name, payload)` for every event.
 */
export function createEmitter({ onError } = {}) {
  const listeners = new Map();
  const call = (fn, args, name) => {
    try {
      const out = fn(...args);
      if (out && typeof out.catch === 'function') out.catch((e) => onError?.(toError(e), name, fn));
    } catch (e) {
      onError?.(toError(e), name, fn);
    }
  };
  const api = {
    on(name, fn) {
      if (typeof name !== 'string' || !name) fail('invalid_event', 'Event name must be a non-empty string');
      if (typeof fn !== 'function') fail('invalid_event', `Listener for "${name}" must be a function`);
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => api.off(name, fn);
    },
    once(name, fn) {
      const off = api.on(name, (...args) => {
        off();
        return fn(...args);
      });
      return off;
    },
    off(name, fn) {
      const set = listeners.get(name);
      if (!set) return false;
      const had = set.delete(fn);
      if (set.size === 0) listeners.delete(name);
      return had;
    },
    emit(name, payload) {
      let count = 0;
      for (const fn of [...(listeners.get(name) || [])]) {
        call(fn, [payload], name);
        count++;
      }
      if (name !== '*') {
        for (const fn of [...(listeners.get('*') || [])]) {
          call(fn, [name, payload], name);
          count++;
        }
      }
      return count;
    },
    listenerCount: (name) => listeners.get(name)?.size || 0,
  };
  return api;
}

/**
 * In-memory project document store.
 *
 *   get(path?)                 frozen document, or the value at a dotted path
 *   patch(mergePatch, meta?)   JSON Merge Patch (objects merge, arrays replace, null deletes)
 *   patch(path, value, meta?)  set one path (undefined deletes)
 *   patch([{path,value}], meta?)  set several paths in one change
 *   patch(fn, meta?)           fn(doc) returns any of the forms above
 *   replace(doc, meta?)        swap the whole document (open, undo, restore)
 *   subscribe(fn)              fn(doc, change) after every change
 *   subscribe(path, fn)        fn(value, change) only when that path changed
 *
 * `validate(nextDoc)` may throw or return `{ ok:false, errors }` (or `false`)
 * to reject a change; a rejected change leaves the document untouched.
 */
export function createProjectStore(initial = {}, { validate, onError } = {}) {
  let doc = deepFreeze(deepClone(initial));
  const subs = new Set();

  const check = (next) => {
    if (!validate) return;
    const res = validate(next);
    if (res === false || (res && res.ok === false)) {
      fail('invalid_project', 'Project change rejected by validation', { errors: res?.errors || [] });
    }
  };

  const commit = (next, paths, meta) => {
    if (next === doc) return doc;
    check(next);
    const prev = doc;
    doc = deepFreeze(next);
    const change = { prev, paths, source: meta?.source, meta: meta || {} };
    for (const sub of [...subs]) {
      try {
        if (sub.path === null) sub.fn(doc, change);
        else {
          const value = getPath(doc, sub.path);
          if (value !== getPath(prev, sub.path)) sub.fn(value, change);
        }
      } catch (e) {
        onError?.(toError(e), sub);
      }
    }
    return doc;
  };

  const apply = (base, patch, value, paths) => {
    if (typeof patch === 'function') return apply(base, patch(base), undefined, paths);
    if (typeof patch === 'string') {
      const next = setPath(base, patch, value === undefined ? undefined : deepClone(value));
      if (next !== base) paths.push(patch);
      return next;
    }
    if (Array.isArray(patch)) {
      let next = base;
      for (const op of patch) {
        if (!op || typeof op.path !== 'string') fail('invalid_patch', 'Each patch entry needs a string "path"');
        next = apply(next, op.path, op.value, paths);
      }
      return next;
    }
    if (isPlainObject(patch)) return mergePatch(base, patch, paths);
    return fail('invalid_patch', 'Patch must be an object, a path, a list of {path,value} or a function');
  };

  return {
    get: (path) => (path === undefined ? doc : getPath(doc, path)),
    patch(patch, a, b) {
      const byPath = typeof patch === 'string';
      const paths = [];
      const next = apply(doc, patch, byPath ? a : undefined, paths);
      return commit(next, paths, byPath ? b : a);
    },
    replace(next, meta) {
      if (!isPlainObject(next)) fail('invalid_project', 'Project document must be an object');
      return commit(deepClone(next), [''], meta);
    },
    subscribe(a, b) {
      const sub = typeof a === 'function' ? { path: null, fn: a } : { path: String(a), fn: b };
      if (typeof sub.fn !== 'function') fail('invalid_subscriber', 'subscribe needs a function');
      subs.add(sub);
      return () => subs.delete(sub);
    },
  };
}

/** Settings backend on a Web Storage object (localStorage by default). */
export function storageBackend(key = 'android-builder.settings', storage = globalThis.localStorage) {
  return {
    load() {
      try {
        const raw = storage?.getItem(key);
        const parsed = raw ? JSON.parse(raw) : {};
        return isPlainObject(parsed) ? parsed : {};
      } catch {
        return {};
      }
    },
    save(all) {
      try {
        storage?.setItem(key, JSON.stringify(all));
      } catch {
        // Storage full or blocked: settings stay in memory for this session.
      }
    },
  };
}

/**
 * Flat key/value settings store. Values must be JSON-serialisable.
 *
 *   get(key, fallback?)  set(key, value)  delete(key)  all()
 *   subscribe(fn)        fn(key, value) for every change
 *   subscribe(key, fn)   fn(value) for one key
 */
export function createSettingsStore({ backend, initial, onError } = {}) {
  const values = { ...(initial || {}), ...(backend?.load?.() || {}) };
  const subs = new Set();
  const notify = (key, value) => {
    for (const sub of [...subs]) {
      try {
        if (sub.key === null) sub.fn(key, value);
        else if (sub.key === key) sub.fn(value);
      } catch (e) {
        onError?.(toError(e), sub);
      }
    }
  };
  const checkKey = (key) => {
    if (typeof key !== 'string' || !key) fail('invalid_setting', 'Setting key must be a non-empty string');
  };
  return {
    get(key, fallback) {
      checkKey(key);
      return Object.prototype.hasOwnProperty.call(values, key) ? deepClone(values[key]) : fallback;
    },
    set(key, value) {
      checkKey(key);
      if (value === undefined) return this.delete(key);
      let clean;
      try {
        clean = JSON.parse(JSON.stringify(value));
      } catch {
        fail('invalid_setting', `Setting "${key}" is not JSON-serialisable`);
      }
      values[key] = clean;
      backend?.save?.(values);
      notify(key, deepClone(clean));
      return clean;
    },
    delete(key) {
      checkKey(key);
      if (!Object.prototype.hasOwnProperty.call(values, key)) return undefined;
      delete values[key];
      backend?.save?.(values);
      notify(key, undefined);
      return undefined;
    },
    all: () => deepClone(values),
    subscribe(a, b) {
      const sub = typeof a === 'function' ? { key: null, fn: a } : { key: String(a), fn: b };
      if (typeof sub.fn !== 'function') fail('invalid_subscriber', 'subscribe needs a function');
      subs.add(sub);
      return () => subs.delete(sub);
    },
  };
}
