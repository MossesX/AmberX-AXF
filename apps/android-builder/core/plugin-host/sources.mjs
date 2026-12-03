// Where plugins come from. A source answers discover() with one entry per
// plugin: `{ id, raw, origin, builtin, load?, loadServer? }` where `raw` is the
// parsed plugin.json (or `error` when it could not be read) and the loaders
// return the plugin's modules. Browser-safe; the folder scanner that needs
// node:fs lives in source-fs.mjs.

import { fail, isPlainObject } from './util.mjs';

/**
 * Built-in plugins from a static manifest: the mode the compiled single-piece
 * build uses. Each item is `{ manifest, module?, load?, serverModule?, loadServer? }`;
 * `module` is the plugin's already-imported index.mjs namespace. Nothing is
 * discovered or fetched at run time.
 */
export function staticSource(plugins, { origin = 'builtin' } = {}) {
  if (!Array.isArray(plugins)) fail('invalid_source', 'staticSource needs an array of built-in plugins');
  return {
    kind: 'static',
    async discover() {
      return plugins.map((p, i) => {
        if (!isPlainObject(p) || !isPlainObject(p.manifest)) {
          return { id: `builtin-${i}`, raw: null, error: 'Built-in plugin entry has no manifest', origin, builtin: true };
        }
        const load = p.module ? async () => p.module : p.load;
        const loadServer = p.serverModule ? async () => p.serverModule : p.loadServer;
        return { id: p.manifest.id, raw: p.manifest, origin, builtin: true, load, loadServer };
      });
    },
  };
}

/**
 * Plugins served over HTTP, for development in the browser. Expects
 * `<baseUrl>/index.json` (an array of plugin ids, or `{ plugins: [...] }`) and
 * `<baseUrl>/<id>/plugin.json` + the plugin's modules next to it.
 */
export function httpSource(baseUrl, { fetch: fetchImpl = globalThis.fetch, importModule = (url) => import(/* @vite-ignore */ url) } = {}) {
  const base = String(baseUrl).replace(/\/+$/, '');
  const getJson = async (url) => {
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return res.json();
  };
  return {
    kind: 'http',
    async discover() {
      const index = await getJson(`${base}/index.json`);
      const ids = Array.isArray(index) ? index : index?.plugins;
      if (!Array.isArray(ids)) throw new Error(`${base}/index.json must list plugin ids`);
      return Promise.all(ids.map(async (item) => {
        const id = typeof item === 'string' ? item : item?.id;
        const origin = `${base}/${id}`;
        if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id)) return { id: String(id), raw: null, error: 'Invalid plugin id in index.json', origin, builtin: false };
        try {
          const raw = await getJson(`${origin}/plugin.json`);
          const main = typeof raw?.main === 'string' ? raw.main : 'index.mjs';
          const server = raw?.server === true ? 'server.mjs' : raw?.server;
          return {
            id, raw, origin, builtin: false, expectedId: id,
            load: () => importModule(`${origin}/${main}`),
            loadServer: typeof server === 'string' ? () => importModule(`${origin}/${server}`) : undefined,
          };
        } catch (e) {
          return { id, raw: null, error: `Could not read plugin.json: ${e.message}`, origin, builtin: false };
        }
      }));
    },
  };
}

/**
 * Several sources as one. When two sources carry the same plugin id the
 * earlier source wins and the later copy is reported as shadowed.
 */
export function combineSources(...sources) {
  return {
    kind: 'combined',
    async discover() {
      const seen = new Map();
      const out = [];
      for (const source of sources) {
        let entries;
        try {
          entries = await source.discover();
        } catch (e) {
          out.push({ id: `source-${out.length}`, raw: null, error: `Plugin source failed: ${e.message}`, origin: source.kind || 'source', builtin: false });
          continue;
        }
        for (const entry of entries) {
          if (seen.has(entry.id)) seen.get(entry.id).shadows = [...(seen.get(entry.id).shadows || []), entry.origin];
          else {
            seen.set(entry.id, entry);
            out.push(entry);
          }
        }
      }
      return out;
    },
  };
}
