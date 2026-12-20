// @ts-nocheck: a Node test, not part of the console's build
/*
 * No application menu on any page of James's app, for James or for the admin login, and nothing in his app that
 * links to Brett's console (Brett, Dec 20 2026). test.py runs this with tsx; it fails when an application menu shows.
 *
 *   npx -y tsx apps/console-web/plugins/hub-landing/james-web.test.mts                               the tests
 *   npx -y tsx apps/console-web/plugins/hub-landing/james-web.test.mts --live https://<his domain>   the real domain
 *
 * The tests run the console's real runtime (framework/core) with the console's own manifest and assets, put James's
 * app config in force with the plugin's own code (web/app.ts) and read the application menu the frame would draw.
 * The same probe is first pointed at Brett's console, where a menu does show, so a probe that sees nothing is caught.
 *
 * --live reads what the real domain answers without a login (the app config his pages apply, the front door and the
 * sign-in page). It never signs in and never sends a password; pages behind the sign-in are not opened.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { register } from 'node:module';

const HERE = new URL('./', import.meta.url).pathname;
const REPO = join(HERE, '..', '..', '..', '..');
const PLUGINS = join(HERE, '..');
const BRETT = ['console.amberxai.com', 'axhub.amberxai.com'];
const CONSOLE_MENU = 'default-console-web-appmenu';
const appDoc = () => JSON.parse(readFileSync(join(HERE, 'assets', 'james-app.json'), 'utf8'));

let n = 0;
/** --live reports every check that fails (the page is somebody's real site), the tests stop at the first. */
const failed: string[] = [];
const live = process.argv.includes('--live');
const ok = (c: unknown, m: string) => {
  if (!c && live) { failed.push(m); console.log(`  ✗ ${m}`); return; }
  assert.ok(c, m); n++; console.log(`  ✓ ${m}`);
};

/** What is wrong with an app config for "no application menu, no way to Brett's console"; [] when nothing is. */
function configProblems(app: any): string[] {
  const out: string[] = [];
  if (app?.$axf !== 'hub-app@1') return ['not a hub-app@1 app config'];
  if (app.appMenu?.show !== false) out.push('appMenu.show is not false');
  if (app.appMenu?.contributions !== false) out.push('plugins may add application-menu items');
  if ((app.appMenu?.asset?.data?.menus ?? [0]).length) out.push('its application menu has menus');
  if (app.appMenu?.asset?.id === CONSOLE_MENU) out.push("its application menu is the Dev Console's");
  if (!(app.hidden ?? []).includes('app-menu')) out.push('the application menu is not a hidden slot');
  if (app.console !== null) out.push('it names a console');
  const text = JSON.stringify(app).toLowerCase();
  for (const h of BRETT) if (text.includes(h)) out.push(`it names ${h}`);
  return out;
}

// ── the real domain ────────────────────────────────────────────────────────────────────────────────────────────────
const liveAt = process.argv.indexOf('--live');
if (liveAt > 0) {
  const base = String(process.argv[liveAt + 1] ?? '').replace(/\/+$/, '');
  assert.ok(/^https:\/\/[a-z0-9.-]+$/.test(base), 'usage: james-web.test.mts --live https://<domain>');
  const host = new URL(base).host;
  assert.ok(!BRETT.includes(host), "that is Brett's own domain, not James's");
  console.log(`live check on ${base} (no login)`);
  const get = (path: string, init: RequestInit = {}) => fetch(base + path, { redirect: 'manual', ...init });
  const names = (text: string) => BRETT.filter((h) => text.toLowerCase().includes(h));

  const r = await get('/api/plugins/hub-landing/device/app');
  const app = r.status === 200 ? (await r.json()).app ?? {} : {};
  ok(r.status === 200 && r.headers.get('cache-control') === 'no-store', `his pages are told which app they are, fresh every time (${r.status}; without it they are the Dev Console, application menu and all)`);
  ok(configProblems(app).length === 0, `the app config in force has no application menu and names no console${configProblems(app).map((p) => `; ${p}`).join('')}`);
  ok(app.id === appDoc().id && JSON.stringify(app.appMenu) === JSON.stringify(appDoc().appMenu) && JSON.stringify(app.hidden) === JSON.stringify(appDoc().hidden),
    'it is the app config of this code (same app, same empty application menu, same hidden slots)');
  ok(app.admin?.panel === 'mcplanding.admin-home', 'the admin sign-in lands on the admin panel');
  // the admin browser (an admin cookie, no hub session) is handed the very same app config: no menu for the admin either
  const asAdmin = await get('/api/plugins/hub-landing/device/app', { headers: { cookie: 'axp_hub_landing_admin=x' } });
  ok(asAdmin.status === 200 && JSON.stringify((await asAdmin.json()).app ?? {}) === JSON.stringify(app), 'a browser on the admin path gets the same app config as James');

  for (const path of ['/', '/index.html', '/assets/index.js']) {
    const d = await get(path);
    const text = await d.text();
    const to = d.headers.get('location') ?? '';
    ok([301, 302, 303, 307, 401, 403].includes(d.status) && names(text + to).length === 0 && (!to || new URL(to, base).host === host),
      `${path} without a login: sent to his own sign-in (${d.status}), never to Brett's console or hub`);
  }
  const login = await get('/auth/login');
  const page = await login.text();
  ok(login.status === 200 && /<form/i.test(page) && /type="?password/i.test(page), 'the sign-in page opens');
  ok(names(page).length === 0, `the sign-in page has no link to Brett's console or hub${names(page).join(', ')}`);
  const hrefs = [...page.matchAll(/(?:href|action|src)="([^"]+)"/gi)].map((m) => m[1]!).filter((u) => /^https?:/i.test(u) && new URL(u).host !== host);
  ok(hrefs.length === 0, `every link, form and script on it stays on his own domain${hrefs.map((u) => ` ${u}`).join('')}`);
  // a cookie that only looks like an admin session: never the admin, and never sent off to Brett's console or hub
  const admin = await get('/api/plugins/hub-landing/landing/admin', { headers: { cookie: 'axp_hub_landing_admin=x' } });
  const adminText = await admin.text();
  const adminTo = admin.headers.get('location') ?? '';
  ok(!/"admin":\s*true/.test(adminText) && names(adminText + adminTo).length === 0, `a made-up admin cookie is no admin session (${admin.status}) and is not sent to Brett's console`);
  console.log(failed.length ? `FAIL: ${failed.length} of ${n + failed.length} live checks` : `ok: ${n} live checks`);
  process.exit(failed.length ? 1 : 0);
}

// ── the tests ──────────────────────────────────────────────────────────────────────────────────────────────────────
// web/app.ts loads its stylesheet the way the console's build does; here a stylesheet is an empty module
register('data:text/javascript,' + encodeURIComponent("export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', shortCircuit: true, source: '' } : next(url, context); }"));

const g = globalThis as any;
const store = new Map<string, string>();
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), key: () => null, length: 0 };
const rootAttrs = new Map<string, string>();
const rootEl = { setAttribute: (k: string, v: string) => void rootAttrs.set(k, v), getAttribute: (k: string) => rootAttrs.get(k) ?? null };
// the page root is only there once the runtimes are made, so each starts the way it does on a server: no page yet
const page = { documentElement: rootEl };

const { AxfRuntime } = await import(join(REPO, 'framework', 'core', 'runtime.ts'));
const folder = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []).flatMap((t) => (existsSync(join(dir, t)) && !t.includes('.') ? readdirSync(join(dir, t)) : []).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, t, f), 'utf8'))));
const assets = [...folder(join(REPO, 'framework', 'assets')), ...folder(join(REPO, 'apps', 'console-web', 'src', 'assets'))];
const manifest = () => JSON.parse(readFileSync(join(REPO, 'apps', 'console-web', 'axf.manifest.json'), 'utf8'));
const make = (key: string) => new AxfRuntime({ manifest: manifest(), assets, storageKey: key });

/** The application menu the frame would draw: the names of its menus, [] when there is nothing to draw. */
const shown = (rt: any): string[] => rt.appMenu().menus.map((m: any) => String(m.label ?? m.id));
/** A plugin adding an application-menu item, the way any console plugin does. */
const contribute = (rt: any, id: string) => rt.addAppMenuItems({ id, module: id, menu: 'tools', menuLabel: 'Tools', items: [{ id: `${id}.open`, label: 'Open builds', action: 'nav:builds' }] });

console.log('the probe sees an application menu where there is one');
const brett = make('test:james-web:console');
ok(brett.getState().active['app-menu'] === CONSOLE_MENU && shown(brett).length > 0, `Brett's console draws its application menu (${shown(brett).length} menus), so the probe would see one in James's app`);
contribute(brett, 'probe-plugin');
ok(shown(brett).includes('Tools'), "and a plugin's application-menu item shows there");

console.log("no application menu in James's app");
const app = appDoc();
ok(configProblems(app).length === 0, `the app config has no application menu and names no console${configProblems(app).map((p) => `; ${p}`).join('')}`);
const { applyHubApp, hubAppOf, APP_ATTR } = await import(join(HERE, 'web', 'app.ts'));
const rt = make('test:james-web:james');
contribute(rt, 'early-plugin');
ok(shown(rt).length > 0, "before the app config is in force the page is the Dev Console's, menu and all");
ok(hubAppOf(app) !== null && hubAppOf({ app: null }) === null && hubAppOf(null) === null, "the app config is read as James's app; no app config is no app");
g.document = page;
applyHubApp(rt, hubAppOf(app));
ok(rt.getState().active['app-menu'] === app.appMenu.asset.id && rt.getState().active['app-menu'] !== CONSOLE_MENU, "the application menu in use is the app's own, not the Dev Console's");
ok(shown(rt).length === 0, `no application menu shows${shown(rt).map((m) => ` ${m}`).join(',')}`);
ok(rt.appMenuContributed().length === 0, "no plugin's application-menu item is left");
contribute(rt, 'late-plugin');
ok(shown(rt).length === 0 && rt.appMenuContributed().length === 0, 'a plugin that adds an item later: still no application menu');
rt.swapAll({ 'app-menu': CONSOLE_MENU });
ok(rt.getState().active['app-menu'] === app.appMenu.asset.id && shown(rt).length === 0, "picking the Dev Console's application menu (a look, a setting, a voice command) does not bring it back");
rt.swap('app-menu', 'next');
ok(shown(rt).length === 0, 'cycling to the next application menu shows none either');
ok(rt.manifest.defaults['app-menu'] === app.appMenu.asset.id, '"back to default" lands on the app\'s own empty menu');
ok(rootAttrs.get(APP_ATTR) === app.id, "the page is marked as James's app");

// the bar itself: taken off by the plugin's stylesheet on every page of the app, and never put back
const web = (f: string) => (existsSync(join(PLUGINS, f, 'web')) ? readdirSync(join(PLUGINS, f, 'web')).map((x) => [`${f}/web/${x}`, readFileSync(join(PLUGINS, f, 'web', x), 'utf8')] as const) : []);
const own = app.plugins.own as string[];
const files = own.flatMap(web);
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1]!.trim(), body: m[2]!.trim() }));
const bar = files.filter(([f]) => f.endsWith('.css')).flatMap(([f, css]) => rules(css).filter((r) => /fx-frame__menubar|fx-menubar/.test(r.sel)).map((r) => ({ f, ...r })));
ok(bar.some((r) => r.sel === `:root[${APP_ATTR}] .fx-frame > .fx-frame__menubar` && /^display:\s*none;?$/.test(r.body)), 'the menu bar is off on every page of his app (launcher or not, James or the admin login)');
ok(bar.every((r) => /^display:\s*none;?$/.test(r.body)), `no stylesheet of his plugins puts the menu bar back${bar.filter((r) => !/^display:\s*none;?$/.test(r.body)).map((r) => ` ${r.f}`).join('')}`);
const code = files.filter(([f]) => /\.tsx?$/.test(f));
const draws = code.filter(([, src]) => /<MenuBar\b|<AppMenuDropdown\b|fx-menubar|role="menubar"/.test(src)).map(([f]) => f);
ok(draws.length === 0, `no page of his plugins draws an application menu of its own${draws.map((f) => ` ${f}`).join(',')}`);
// Each of his plugins may still declare application-menu items for Brett's console (appMenu on its library); in his
// app they are the contributions taken off above, and nothing but app.ts decides that.
ok(readFileSync(join(HERE, 'web', 'index.tsx'), 'utf8').includes('startHubApp(rt)'), 'the plugin puts the app config in force when it starts, before any page is drawn from an answer');

console.log('the test fails when an application menu shows');
const loud = { ...app, id: 'loud', appMenu: { show: true, contributions: true, asset: { ...app.appMenu.asset, id: 'loud-menu', data: { ...app.appMenu.asset.data, menus: [{ id: 'file', label: 'File', items: [{ id: 'file.builds', label: 'Builds', action: 'nav:builds' }] }] } } }, hidden: ['toolbar'] };
ok(configProblems(loud).length === 4, `an app config with a menu is refused, each reason named (${configProblems(loud).join('; ')})`);
const fresh = await import(join(HERE, 'web', 'app.ts') + '?loud');
delete g.document;
const rt2 = make('test:james-web:loud');
g.document = page;
fresh.applyHubApp(rt2, fresh.hubAppOf(loud));
ok(shown(rt2).includes('File'), 'put in force, its menu is what the probe reports: the check above would fail');
contribute(rt2, 'late-plugin');
ok(shown(rt2).includes('Tools'), "and so would a plugin's item that is not taken off");

console.log("nothing in James's app links to Brett's console");
const shipped = own.flatMap((f) => ['web', 'server', 'assets'].flatMap((d) => (existsSync(join(PLUGINS, f, d)) ? readdirSync(join(PLUGINS, f, d)) : []).filter((x) => /\.(tsx?|css|py|json|ya?ml|html)$/.test(x)).map((x) => [`${f}/${d}/${x}`, readFileSync(join(PLUGINS, f, d, x), 'utf8')] as const)));
ok(shipped.length > 40, `every shipped file of his ${own.length} plugins is read (${shipped.length})`);
const named = shipped.filter(([, src]) => BRETT.some((h) => src.toLowerCase().includes(h))).map(([f]) => f);
ok(named.length === 0, `none names Brett's console or hub${named.map((f) => ` ${f}`).join(',')}`);
const outside = shipped.flatMap(([f, src]) => [...src.matchAll(/(?:href|action)=\{?["'`](https?:\/\/[^"'`\s]+)/g)].map((m) => `${f}: ${m[1]}`));
ok(outside.length === 0, `no link or form in them leaves his own domain${outside.map((x) => ` ${x}`).join(',')}`);
// what his own menus can run: his plugins' commands only, never a Dev Console screen
const runs = (items: any[]): string[] => (items ?? []).flatMap((i) => [i.action, i.run, i.command, ...runs(i.items ?? i.children ?? [])].filter((x) => typeof x === 'string'));
const ctx = app.contextMenu.asset.data;
const menuRuns = [...runs(Object.values(ctx.targets ?? {}).flat()), ...runs(ctx.items ?? []), ...runs(app.appMenu.asset.data.menus)];
const consoleRuns = menuRuns.filter((a) => /^(nav:|builds\.|console\.|plugins\.|app\.)/.test(a) || BRETT.some((h) => a.includes(h)));
ok(menuRuns.length > 10 && consoleRuns.length === 0, `his right-click menu runs only his own plugins' commands (${menuRuns.length}), none of the Dev Console's${consoleRuns.map((a) => ` ${a}`).join(',')}`);

console.log(`ok: ${n} checks`);
