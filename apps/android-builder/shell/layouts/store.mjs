// Per-user layout persistence. The saved document goes to the builder's settings (host.settings, which the server
// keeps per user) and to the browser's localStorage as a copy that is there before the settings have loaded, both
// under a key that carries the user id, so two customers on one browser never share a layout.

export const STORE_KEY = 'layout';
const LOCAL_PREFIX = 'axf.android-builder.layout.v1';

const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
const isThenable = (v) => v !== null && typeof v === 'object' && typeof v.then === 'function';

/** The signed-in user's id, wherever this host keeps it; 'default' when there is no user (single-user install). */
export function userIdOf(host) {
  const candidates = [
    () => host?.user?.id, () => host?.user?.get?.()?.id, () => host?.session?.user?.id, () => host?.session?.userId,
    () => host?.settings?.get?.('user.id'), () => host?.settings?.get?.('userId'),
  ];
  for (const read of candidates) {
    const v = safe(read, undefined);
    if ((typeof v === 'string' && v !== '') || typeof v === 'number') return String(v).replace(/[^\w.@-]/g, '_').slice(0, 120);
  }
  return 'default';
}

function localStorageOf(options) {
  if (options.storage !== undefined) return options.storage;
  return safe(() => (typeof globalThis.localStorage === 'object' ? globalThis.localStorage : null), null);
}

/**
 * createLayoutStore(host, { storage?, userId? }) → { key, load(), loadAsync(), save(doc), clear() }.
 * load() answers synchronously with the freshest copy it can read right away (or null); loadAsync() also waits for a
 * host whose settings are asynchronous. Storage failures (quota, private mode, a host without settings) are swallowed:
 * the IDE keeps working, the layout is just not remembered.
 */
export function createLayoutStore(host, options = {}) {
  const user = options.userId ?? userIdOf(host);
  const key = `${STORE_KEY}.${user}`;
  const localKey = `${LOCAL_PREFIX}:${user}`;
  const storage = localStorageOf(options);
  const settings = host?.settings && typeof host.settings.get === 'function' ? host.settings : null;

  const parse = (v) => {
    if (typeof v === 'string') return safe(() => JSON.parse(v), null);
    return v !== null && typeof v === 'object' ? v : null;
  };
  const readLocal = () => parse(safe(() => storage?.getItem(localKey), null));
  const readSettings = () => safe(() => settings?.get(key), undefined);

  return {
    key,
    load() {
      const v = readSettings();
      return (isThenable(v) ? null : parse(v)) ?? readLocal();
    },
    async loadAsync() {
      const v = await Promise.resolve(readSettings()).catch(() => null);
      return parse(v) ?? readLocal();
    },
    save(doc) {
      safe(() => storage?.setItem(localKey, JSON.stringify(doc)));
      const r = safe(() => (typeof settings?.set === 'function' ? settings.set(key, doc) : undefined));
      if (isThenable(r)) r.then(undefined, () => {});
    },
    clear() {
      safe(() => storage?.removeItem(localKey));
      const r = safe(() => (typeof settings?.set === 'function' ? settings.set(key, undefined) : undefined));
      if (isThenable(r)) r.then(undefined, () => {});
    },
  };
}
