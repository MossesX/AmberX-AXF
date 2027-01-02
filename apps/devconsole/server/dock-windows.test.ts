/**
 * The dock and the same window more than once on the Dev Console itself (desktop-dock@1 with the real plugins).
 *
 *   npx -y tsx apps/devconsole/server/dock-windows.test.ts
 *
 * The plugins this host ships, with their real manifests and code: which ones may be open twice (Sandbox, Pipeline,
 * Phone Connect) and which run in one window only (Build Studio, Rules, Users: their open item, dialogs and typed
 * drafts are held by the plugin, so a second window would show and change the very same thing). Two windows of
 * Sandbox each get their own page from the shell's view, with their own address; the dock groups them under one icon,
 * and its menus offer New window only where it can be.
 */
import { createAmberxShell } from '../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../../../framework/core/amberx-apps';
import { createAppSettings } from '../../../framework/core/amberx-settings';
import { createSettingsPages, type SettingsOwner } from '../../../framework/core/settings-page';
import { readPluginFolders } from './files';
import { hostCommands, shellView } from './host';
import { pluginSource } from './plugins';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../app.manifest.json'), 'utf8'));
  const folders = readPluginFolders(path.resolve(here, '../plugins'));

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 900) : ''}`);
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  const data = new Map<string, unknown>();
  const ownerStore = (owner: string) => ({
    value: async (rel: string, fallback: unknown = null) => (data.has(`${owner}|${rel}`) ? JSON.parse(JSON.stringify(data.get(`${owner}|${rel}`))) : fallback),
    set: async (rel: string, v: unknown) => { data.set(`${owner}|${rel}`, JSON.parse(JSON.stringify(v))); },
    delete: async (rel: string) => { data.delete(`${owner}|${rel}`); },
    list: async (o: { prefix?: string } = {}) => ({ items: [...data.keys()].filter((k) => k.startsWith(`${owner}|${o.prefix ?? ''}`)).map((k) => ({ path: k.slice(owner.length + 1) })) }),
  });
  const store = (owner: string): PluginStore => ownerStore(owner) as unknown as PluginStore;
  const env: Record<string, string> = { AMBERX_SHA: '0123456789abcdef0123', AMBERX_DOMAIN: 'devconsole.amberxai.com' };
  const shell = createAmberxShell({ store });
  shell.extend(hostCommands((n) => env[n]));
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
  const defaults = createAppSettings({ shell, store, desktop: true });
  const manifestOf = (folder: string) => folders.find((f) => f.folder === folder)?.manifest as any;
  const pages = createSettingsPages({
    shell, settings: defaults, store,
    owners: (): SettingsOwner[] => [
      ...apps.apps().map((a): SettingsOwner => ({ id: a.id, label: a.name, kind: 'app', manifest: a })),
      ...loader.plugins().map((p): SettingsOwner => ({ id: p.id, label: p.label, kind: 'plugin', ...(p.app ? { app: p.app } : {}), manifest: manifestOf(p.folder) ?? {} })),
    ],
  });
  const restored = await apps.restore();
  check('the Dev Console and its plugins are there', restored.ok, restored);
  // the plugins that stand on their own load like the host loads them
  for (const f of folders) if (!manifestOf(f.folder)?.app) await loader.load(f.folder);

  /* ---------------- which may be open twice ---------------- */

  const single = (id: string) => manifestOf(id)?.single === true;
  check('Build Studio, Every App, Rules, RunPod, Skins, Users and X Gallery say they run in one window only', ['build-studio', 'every-app', 'rules', 'runpod', 'skins', 'users', 'xgallery'].every(single));
  check('Sandbox, Pipeline and Phone Connect may be open twice', ['sandbox', 'pipeline', 'phone-connect'].every((id) => !single(id)));
  check('the shell knows each of them as it says', same(shell.apps().filter((a) => a.single).map((a) => a.id).sort(), ['build-studio', 'every-app', 'rules', 'runpod', 'skins', 'users', 'xgallery']));

  /* ---------------- two windows of Sandbox ---------------- */

  await shell.run('amberx.open', { app: 'sandbox' });
  let r: any = await shell.run('amberx.window.new', { app: 'sandbox' });
  check('more than once is off at first: New window says where to turn it on', !r.ok && /Dock settings/.test(r.message), r);
  r = await shell.voice('allow more than one window');
  check('turned on by voice', r.ok && (await pages.dock()).prefs.multi === true, r);
  r = await shell.run('amberx.window.new', { app: 'sandbox' });
  check('New window: a second Sandbox window', r.ok && r.window === 'sandbox--2', r);
  const view: any = await shellView(shell, apps);
  const keys = view.workspace.windows.map((w: any) => w.key);
  check('the view has both windows, each with its own address', same(keys, ['sandbox', 'sandbox--2']) && new Set(view.workspace.windows.map((w: any) => w.address)).size === 2, view.workspace.windows);
  check('each window gets its own page from the shell, and both are real pages', view.appScreens.sandbox?.ok && view.appScreens['sandbox--2']?.ok && view.appScreens.sandbox.kind === 'page' && view.appScreens['sandbox--2'].kind === 'page', Object.keys(view.appScreens));
  const item = view.workspace.dock.find((d: any) => d.id === 'sandbox');
  check('the dock has one Sandbox icon with both windows', view.workspace.dock.filter((d: any) => d.id === 'sandbox').length === 1 && item.windows.length === 2 && item.windows[1].label === 'Sandbox 2', item);
  const dock = await pages.dock();
  check('its menu offers New window and lists both windows', dock.items.sandbox!.items.some((i) => i.id === 'new') && dock.items.sandbox!.items.find((i) => i.id === 'windows')!.items!.length === 2);

  /* ---------------- one that runs in one window ---------------- */

  await shell.run('amberx.open', { app: 'build-studio' });
  r = await shell.run('amberx.window.new', { app: 'build-studio' });
  check('Build Studio is never opened twice, and says why', !r.ok && /runs in one window only/.test(r.message), r);
  check('its dock menu has no New window', !(await pages.dock()).items['build-studio']!.items.some((i) => i.id === 'new'));
  r = await shell.voice('new rules window');
  check('by voice too: "new rules window" opens Rules once, a second time is refused', r.ok && !(await shell.voice('new rules window')).ok);

  /* ---------------- the Dock section names them ---------------- */

  await shell.voice('dock settings');
  const page: any = await pages.desktop();
  const multi = page.sections.find((s: any) => s.label === 'Dock').settings.find((s: any) => s.key === 'desktop.dock.multi');
  check('Dock settings names the ones it is never offered for', /Not offered for Build Studio, Every App, Rules, RunPod, Skins, Users/.test(multi.hint), multi.hint);

  shell.dispose();
  console.log(`dock-windows: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}
main().catch((e) => { console.error(e); proc.exit(1); });
