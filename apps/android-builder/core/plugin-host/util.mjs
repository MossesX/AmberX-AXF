// Shared helpers for the Android Builder plugin host. No dependencies, runs in
// the browser and in Node.

/** Error type thrown by the plugin host. `code` is stable and safe to branch on. */
export class PluginHostError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'PluginHostError';
    this.code = code;
    Object.assign(this, extra);
  }
}

export const fail = (code, message, extra) => {
  throw new PluginHostError(code, message, extra);
};

export const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const isUnsafeKey = (k) => UNSAFE_KEYS.has(String(k));

export function deepFreeze(v) {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return v;
  Object.freeze(v);
  for (const k of Object.keys(v)) deepFreeze(v[k]);
  return v;
}

export function deepClone(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(deepClone);
  const out = {};
  for (const k of Object.keys(v)) if (!isUnsafeKey(k)) out[k] = deepClone(v[k]);
  return out;
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

/** 'shell.nav.kind' or ['shell','nav','kind'] → segment array. '' or undefined → []. */
export function toPath(path) {
  if (path === undefined || path === null || path === '') return [];
  const segs = Array.isArray(path) ? path.map(String) : String(path).split('.');
  for (const s of segs) {
    if (s === '' || isUnsafeKey(s)) fail('invalid_path', `Invalid path "${Array.isArray(path) ? path.join('.') : path}"`);
  }
  return segs;
}

export function getPath(obj, path) {
  let cur = obj;
  for (const seg of toPath(path)) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[seg];
  }
  return cur;
}

const isIndex = (seg) => /^(0|[1-9]\d*)$/.test(seg);

/**
 * Immutable set. Returns a new root that shares every untouched branch with
 * `obj`; returns `obj` itself when nothing changes. `value === undefined`
 * deletes the key.
 */
export function setPath(obj, path, value) {
  const segs = toPath(path);
  if (segs.length === 0) return value;
  const step = (cur, i) => {
    const seg = segs[i];
    const last = i === segs.length - 1;
    const container = cur !== null && typeof cur === 'object' ? cur : isIndex(seg) ? [] : {};
    const prev = container[seg];
    const next = last ? value : step(prev, i + 1);
    if (next === prev && (next !== undefined || !(seg in container))) return cur;
    if (Array.isArray(container)) {
      if (!isIndex(seg)) fail('invalid_path', `"${seg}" is not an array index in "${segs.join('.')}"`);
      const copy = container.slice();
      if (next === undefined && Number(seg) === copy.length - 1) copy.pop();
      else copy[Number(seg)] = next;
      return copy;
    }
    const copy = { ...container };
    if (next === undefined) delete copy[seg];
    else copy[seg] = next;
    return copy;
  };
  return step(obj, 0);
}

/**
 * JSON Merge Patch (RFC 7396) with structural sharing: objects merge, arrays
 * and scalars replace, `null` deletes. Returns `target` itself when the patch
 * changes nothing. `changed` collects the dotted leaf paths that changed.
 */
export function mergePatch(target, patch, changed = [], prefix = '') {
  if (!isPlainObject(patch)) {
    if (deepEqual(target, patch)) return target;
    changed.push(prefix);
    return deepClone(patch);
  }
  const base = isPlainObject(target) ? target : {};
  let out = base;
  const write = () => {
    if (out === base) out = { ...base };
    return out;
  };
  if (base !== target) changed.push(prefix);
  for (const key of Object.keys(patch)) {
    if (isUnsafeKey(key)) continue;
    const at = prefix ? `${prefix}.${key}` : key;
    const pv = patch[key];
    if (pv === null) {
      if (key in base) {
        delete write()[key];
        changed.push(at);
      }
      continue;
    }
    const next = mergePatch(base[key], pv, changed, at);
    if (next !== base[key]) write()[key] = next;
  }
  return base !== target && out === base ? { ...base } : out;
}

// ── semver (the small subset plugin manifests need) ──────────────────────────

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(v) {
  const m = typeof v === 'string' ? SEMVER.exec(v.trim()) : null;
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || '' };
}

export function compareVersions(a, b) {
  const pa = typeof a === 'string' ? parseVersion(a) : a;
  const pb = typeof b === 'string' ? parseVersion(b) : b;
  if (!pa || !pb) fail('invalid_version', `Cannot compare versions "${a}" and "${b}"`);
  for (const k of ['major', 'minor', 'patch']) if (pa[k] !== pb[k]) return pa[k] < pb[k] ? -1 : 1;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

const COMPARATOR = /^(\^|~|>=|<=|>|<|=)?\s*(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:-([0-9A-Za-z.-]+))?$/;

/** True when `range` is a range this host understands. */
export function isValidRange(range) {
  if (typeof range !== 'string') return false;
  const r = range.trim();
  if (r === '' || r === '*') return true;
  return r.split(/\s+(?=[\^~<>=\d])/).every((part) => COMPARATOR.test(part.trim()));
}

/** Supports `*`, `1.2.3`, `1.x`, `^1.2.3`, `~1.2.3`, `>=1.0.0 <2.0.0`. */
export function satisfies(version, range) {
  const v = parseVersion(version);
  if (!v) return false;
  const r = String(range ?? '*').trim();
  if (r === '' || r === '*') return true;
  return r.split(/\s+(?=[\^~<>=\d])/).every((raw) => {
    const m = COMPARATOR.exec(raw.trim());
    if (!m) return false;
    const [, op = '', maj, min, pat, pre = ''] = m;
    const wildMin = min === undefined || min === 'x' || min === '*';
    const wildPat = pat === undefined || pat === 'x' || pat === '*';
    const lo = { major: +maj, minor: wildMin ? 0 : +min, patch: wildPat ? 0 : +pat, pre };
    const cmp = compareVersions(v, lo);
    const below = (major, minor) => compareVersions(v, { major, minor, patch: 0, pre: '' }) < 0;
    switch (op) {
      case '>=': return cmp >= 0;
      case '>': return cmp > 0;
      case '<=': return cmp <= 0;
      case '<': return cmp < 0;
      case '^':
        if (cmp < 0) return false;
        if (lo.major > 0 || wildMin) return below(lo.major + 1, 0);
        if (lo.minor > 0 || wildPat) return below(0, lo.minor + 1);
        return cmp === 0;
      case '~':
        if (cmp < 0) return false;
        return wildMin ? below(lo.major + 1, 0) : below(lo.major, lo.minor + 1);
      default:
        if (wildMin) return v.major === lo.major;
        if (wildPat) return v.major === lo.major && v.minor === lo.minor;
        return cmp === 0;
    }
  });
}

// ── async helpers ────────────────────────────────────────────────────────────

/** Rejects with `timeout` when `promise` has not settled after `ms`. `ms <= 0` disables it. */
export function withTimeout(promise, ms, what) {
  if (!(ms > 0)) return Promise.resolve(promise);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new PluginHostError('timeout', `${what} did not finish within ${ms} ms`)),
      ms,
    );
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

export const toError = (e) => (e instanceof Error ? e : new Error(typeof e === 'string' ? e : JSON.stringify(e)));

/** Deterministic PRNG (mulberry32) with the helpers rollables use. */
export function createRng(seed = (Math.random() * 0x100000000) >>> 0) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
  next.seed = seed >>> 0;
  next.float = (min = 0, max = 1) => min + next() * (max - min);
  next.int = (min, max) => Math.floor(next.float(min, max + 1));
  next.pick = (list) => list[Math.floor(next() * list.length)];
  next.chance = (p = 0.5) => next() < p;
  return next;
}
