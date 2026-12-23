/**
 * What the host serves and compiles the look from, read once when the process starts: the page (`index.html`,
 * `main.mjs`), the framework's base stylesheet (`axf.css`) and the assets a look is made of (amberx-look@1's types:
 * skins, colour and style themes, the scale and control assets).
 *
 * Read only: this file opens files that ship in the image and never makes or changes one (the container's file
 * system is read-only). Nothing here is data, a setting or a credential; those are rows in Postgres on axHub.
 *
 *   image    <host.mjs's folder>/web/{index.html,main.mjs,axf.css},  /assets/<type>/<id>.json  and  /apps/<id>.json
 *   checkout apps/devconsole/{index.html,main.mjs,app.manifest.json}, framework/ui/axf.css, framework/assets/<type>/<id>.json
 *
 * `apps` are the app manifests the host ships (amberx-app@1), as they were read: the app registry checks them and
 * installs them on a first start. Which apps are installed afterwards is a row in Postgres, never a file here.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOK_ASSET_TYPES, type LookAsset, type LookAssets } from '../../../framework/core/amberx-look';
import type { HostPage } from './host';

export interface HostFiles { page: HostPage; assets: LookAssets; assetCount: number; apps: unknown[] }

export function loadHostFiles(): HostFiles {
  const here = dirname(fileURLToPath(import.meta.url));
  const image = existsSync(join(here, 'web/index.html'));
  const web = image ? join(here, 'web') : resolve(here, '..');
  const css = image ? join(here, 'web/axf.css') : resolve(here, '../../../framework/ui/axf.css');
  const assetDir = image ? join(here, 'assets') : resolve(here, '../../../framework/assets');
  const read = (file: string) => readFileSync(file, 'utf8');

  const byRef = new Map<string, LookAsset>();
  for (const type of LOOK_ASSET_TYPES) {
    const dir = join(assetDir, type);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const a = JSON.parse(read(join(dir, name))) as LookAsset;
      if (a && a.type === type && typeof a.id === 'string' && a.data && typeof a.data === 'object') byRef.set(`${type}/${a.id}`, a);
    }
  }
  // the app manifests that ship: every file of the image's apps folder, or this app's own in a checkout
  const appFiles = image
    ? (existsSync(join(here, 'apps')) ? readdirSync(join(here, 'apps')).filter((n) => n.endsWith('.json')).sort().map((n) => join(here, 'apps', n)) : [])
    : [resolve(here, '../app.manifest.json')].filter((f) => existsSync(f));
  const apps: unknown[] = [];
  for (const f of appFiles) { try { apps.push(JSON.parse(read(f))); } catch { /* not JSON: not a manifest, never offered */ } }

  return {
    apps,
    page: { html: read(join(web, 'index.html')), script: read(join(web, 'main.mjs')), baseCss: read(css) },
    assets: (type, id) => byRef.get(`${type}/${id}`) ?? null,
    assetCount: byRef.size,
  };
}
