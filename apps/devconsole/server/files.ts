/**
 * What the host serves and compiles the look from, read once when the process starts: the page (`index.html`,
 * `main.mjs`), the framework's base stylesheet (`axf.css`) and the assets a look is made of (amberx-look@1's types:
 * skins, colour and style themes, the scale and control assets).
 *
 * Read only: this file opens files that ship in the image and never makes or changes one (the container's file
 * system is read-only). Nothing here is data, a setting or a credential; those are rows in Postgres on axHub.
 *
 *   image    <host.mjs's folder>/web/{index.html,main.mjs,page-errors.mjs,desktop-widget-rules.mjs,dropdown.mjs,windows.mjs,polish.mjs,windows.css,desktop.css,axf.css,desk/},  /assets/<type>/<id>.json,  /apps/<id>.json,
 *            /plugins/<folder>/{plugin.json,<code>}  and  /landed/<type>/<id>.json
 *   checkout apps/devconsole/{index.html,main.mjs,page-errors.mjs,desktop.css,desk/,app.manifest.json,plugins/,assets/}, framework/ui/axf.css, framework/assets/<type>/<id>.json
 *
 * The page's script and the desktop's layout are kept as parts (amberx-page-parts@1: `main.mjs` and `desktop.css`
 * start them, each part is a file in `desk/`). They are put together here, once, and served whole as `/main.mjs` and
 * `/desktop.css`: the browser asks for the same two files as when each was one file. A part that is named and not
 * there stops the host from starting, so a page with a piece missing is never served.
 *
 * `apps` are the app manifests the host ships (amberx-app@1), as they were read: the app registry checks them and
 * installs them on a first start. Which apps are installed afterwards is a row in Postgres, never a file here.
 *
 * `landed` are the edit-mode tweaks that were landed (amberx-edit-landing@1): asset@1 documents in `LANDED_DIR`, put
 * there only by a pull request that passed CI. They are how the apps ship; edit mode checks each before it counts.
 *
 * `plugins` are the plugin folders the host ships (amberx-plugin@1): each folder's parsed `plugin.json` and the text of
 * its code files, so the loader checks the contract before anything runs (`plugins.ts` loads the code itself).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOK_ASSET_TYPES, type LookAsset, type LookAssets } from '../../../framework/core/amberx-look';
import { LAND_TYPES } from '../../../framework/core/amberx-edit-land';
import { DESKTOP_WIDGET_TYPE } from '../../../framework/core/engines/desktop-widget-rules.mjs';
import { joinParts } from '../page-parts.mjs';
import type { HostPage } from './host';

/** Where the landed tweaks of the apps this host ships are in the repo (`<type>/<id>.json`); a landing names no other folder. */
export const LANDED_DIR = 'apps/devconsole/assets';

/** One plugin folder as it ships: its parsed manifest (null when it is not JSON) and the text of its code files. */
export interface HostPluginFiles { folder: string; manifest: unknown; files: Record<string, string> }
export interface HostFiles {
  page: HostPage; assets: LookAssets; assetCount: number; apps: unknown[]; plugins: HostPluginFiles[]; landed: unknown[];
  /** the desktop's own widgets: every asset of the type `desktop-widget` that ships (desktop-widget@1), as it was read */
  widgets: unknown[];
}

/**
 * The fonts the skins wear (skin-fonts@1, framework/libs/skins/fonts): every `<family>/<file>.woff2` and each family's
 * licence (`<family>/OFL.txt`), as bytes, by that path. They ship in the image beside the page (`web/fonts`).
 */
export function readFonts(root: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  if (!existsSync(root)) return out;
  for (const fam of readdirSync(root, { withFileTypes: true })) {
    if (!fam.isDirectory() || !/^[a-z0-9-]+$/.test(fam.name)) continue;
    for (const n of readdirSync(join(root, fam.name))) if (/^[a-z0-9-]+\.woff2$|^OFL\.txt$/.test(n)) out[`${fam.name}/${n}`] = readFileSync(join(root, fam.name, n));
  }
  return out;
}

/** Every landed asset under `root` (`<type>/<id>.json` of the types a landing writes), as it was read. */
export function readLanded(root: string): unknown[] {
  const out: unknown[] = [];
  for (const type of LAND_TYPES) {
    const dir = join(root, type);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.json')) continue;
      try { out.push(JSON.parse(readFileSync(join(dir, name), 'utf8'))); } catch { /* not JSON: not an asset, never applied */ }
    }
  }
  return out;
}

const CODE_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
/** A test file (`<name>.test.<ext>`) or the setup a folder's tests share (`test-setup.<ext>`): never the plugin's code. */
const TEST_RE = /\.test\.[a-z]+$|^test-setup\.[a-z]+$/;

/**
 * The text of every code file of a plugin folder, its sub-folders included, by path inside the folder (`screen/plans.ts`):
 * the contract checks every file the plugin's code can import. Tests and their shared setup are left out: they never
 * ship as the plugin's code (the image's ignore file leaves them out too).
 */
function codeOf(dir: string, rel = '', out: Record<string, string> = {}): Record<string, string> {
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) codeOf(dir, at, out);
    else if (CODE_RE.test(e.name) && !TEST_RE.test(e.name)) out[at] = readFileSync(join(dir, at), 'utf8');
  }
  return out;
}

/** Every folder of `root` that holds a `plugin.json`, sorted by name. */
export function readPluginFolders(root: string): HostPluginFiles[] {
  if (!existsSync(root)) return [];
  const out: HostPluginFiles[] = [];
  for (const e of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = join(root, e.name, 'plugin.json');
    if (!e.isDirectory() || !existsSync(file)) continue;
    let manifest: unknown = null;
    try { manifest = JSON.parse(readFileSync(file, 'utf8')); } catch { manifest = null; }
    out.push({ folder: e.name, manifest, files: codeOf(join(root, e.name)) });
  }
  return out;
}

/**
 * The window and dialog library (framework/libs/windows) as one module the page imports: the image has it bundled
 * when it was built (the Dockerfile's build stage); a checkout bundles it here, once, with the esbuild the host is
 * built with. No esbuild in a checkout stops the host from starting: a page without its dialogs is never served.
 */
export function bundleWindowsLibrary(root: string): string {
  return bundleLibrary(root, 'framework/libs/windows/index.ts', 'the window and dialog library');
}

/**
 * The polish library (framework/libs/polish, polish@1: motion, depth and glow, loading looks, little sounds and the
 * controls' polish) as one module the page imports (`/polish.mjs`), bundled like the window library: in the image when
 * it was built, in a checkout here, once.
 */
export function bundlePolishLibrary(root: string): string {
  return bundleLibrary(root, 'framework/libs/polish/page.ts', 'the polish library');
}

function bundleLibrary(root: string, entry: string, what: string): string {
  type Esbuild = { buildSync: (o: Record<string, unknown>) => { outputFiles?: Array<{ text: string }> } };
  // where esbuild may be: named outright, this app's own (npm ci in apps/devconsole), the repo's, or the one tsx
  // brought with it (a run of `npx tsx`: its loader is named in the process's own arguments)
  const from = [join(root, 'apps/devconsole/package.json'), join(root, 'package.json'),
    ...process.execArgv.map((a) => a.replace(/^file:\/\//, '')).filter((a) => /[\\/]tsx[\\/]/.test(a))];
  let esbuild: Esbuild | null = null;
  for (const name of [process.env.AXF_ESBUILD, 'esbuild']) {
    if (!name) continue;
    for (const at of from) {
      try { esbuild = createRequire(at)(name) as Esbuild; break; } catch { /* the next one */ }
    }
    if (esbuild) break;
  }
  if (!esbuild) throw new Error(`${what} cannot be bundled: no esbuild here (npm ci in apps/devconsole, or set AXF_ESBUILD)`);
  const out = esbuild.buildSync({ entryPoints: [join(root, entry)], bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, write: false, logLevel: 'silent' });
  return out.outputFiles?.[0]?.text ?? '';
}

export function loadHostFiles(): HostFiles {
  const here = dirname(fileURLToPath(import.meta.url));
  const image = existsSync(join(here, 'web/index.html'));
  const web = image ? join(here, 'web') : resolve(here, '..');
  const css = image ? join(here, 'web/axf.css') : resolve(here, '../../../framework/ui/axf.css');
  const assetDir = image ? join(here, 'assets') : resolve(here, '../../../framework/assets');
  const read = (file: string) => readFileSync(file, 'utf8');
  // a start file with its parts in place (amberx-page-parts@1): what the browser is sent
  const whole = (file: string) => joinParts(read(join(web, file)), (part: string) => read(join(web, part)));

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

  // the desktop's own widgets (assets of the type desktop-widget): one that is not JSON is not a widget, never drawn
  const widgets: unknown[] = [];
  const widgetDir = join(assetDir, DESKTOP_WIDGET_TYPE);
  if (existsSync(widgetDir)) {
    for (const name of readdirSync(widgetDir).sort()) {
      if (!name.endsWith('.json')) continue;
      try { widgets.push(JSON.parse(read(join(widgetDir, name)))); } catch { /* not JSON */ }
    }
  }

  return {
    apps, widgets,
    landed: readLanded(image ? join(here, 'landed') : resolve(here, '../assets')),
    plugins: readPluginFolders(image ? join(here, 'plugins') : resolve(here, '../plugins')),
    page: { fonts: readFonts(image ? join(web, 'fonts') : resolve(here, '../../../framework/libs/skins/fonts')), html: read(join(web, 'index.html')), script: whole('main.mjs'), widgetRules: read(image ? join(web, 'desktop-widget-rules.mjs') : resolve(here, '../../../framework/core/engines/desktop-widget-rules.mjs')), dropdown: read(image ? join(web, 'dropdown.mjs') : resolve(here, '../../../framework/core/dropdown.mjs')), windows: image ? read(join(web, 'windows.mjs')) : bundleWindowsLibrary(resolve(here, '../../..')), polish: image ? read(join(web, 'polish.mjs')) : bundlePolishLibrary(resolve(here, '../../..')), errorsScript: read(join(web, 'page-errors.mjs')), baseCss: read(css), desktopCss: `${whole('desktop.css')}\n${read(image ? join(web, 'windows.css') : resolve(here, '../../../framework/libs/windows/windows.css'))}` },
    assets: (type, id) => byRef.get(`${type}/${id}`) ?? null,
    assetCount: byRef.size,
  };
}
