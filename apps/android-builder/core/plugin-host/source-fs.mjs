// Node-only plugin source: scans a plugins/ folder on disk. Kept apart from
// sources.mjs so browser bundles never pull in node:fs.

import { readdir, readFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const exists = (file) => access(file).then(() => true, () => false);

/**
 * Discover plugins in `<dir>/<id>/plugin.json`. Folders starting with "_" or
 * "." are skipped (templates, scratch). `server.mjs` is picked up when it
 * exists even if plugin.json does not name it.
 * @param {string} dir
 * @param {{ importModule?: (url: string) => Promise<object>, cacheBust?: boolean }} [opts]
 *   `cacheBust` appends a query so reload() re-reads changed files in development.
 */
export function fsSource(dir, { importModule = (url) => import(url), cacheBust = false } = {}) {
  const root = resolve(dir);
  const load = (file) => () => importModule(pathToFileURL(file).href + (cacheBust ? `?t=${Date.now()}` : ''));
  return {
    kind: 'fs',
    root,
    async discover() {
      let names;
      try {
        names = (await readdir(root, { withFileTypes: true }))
          .filter((d) => d.isDirectory() && !/^[_.]/.test(d.name))
          .map((d) => d.name)
          .sort();
      } catch (e) {
        if (e.code === 'ENOENT') return [];
        throw e;
      }
      const entries = [];
      for (const name of names) {
        const folder = join(root, name);
        const manifestFile = join(folder, 'plugin.json');
        if (!(await exists(manifestFile))) continue;
        let raw;
        try {
          raw = JSON.parse(await readFile(manifestFile, 'utf8'));
        } catch (e) {
          entries.push({ id: name, raw: null, error: `plugin.json is not valid JSON: ${e.message}`, origin: folder, builtin: false });
          continue;
        }
        const main = typeof raw?.main === 'string' ? raw.main : 'index.mjs';
        let server = raw?.server === true ? 'server.mjs' : raw?.server;
        if (server === undefined && (await exists(join(folder, 'server.mjs')))) server = 'server.mjs';
        const inside = (rel) => resolve(folder, rel).startsWith(folder + '/') || resolve(folder, rel) === folder;
        entries.push({
          id: name,
          raw,
          origin: folder,
          builtin: false,
          expectedId: name,
          load: inside(main) && (await exists(join(folder, main))) ? load(join(folder, main)) : undefined,
          loadServer: typeof server === 'string' && inside(server) ? load(join(folder, server)) : undefined,
        });
      }
      return entries;
    },
  };
}
