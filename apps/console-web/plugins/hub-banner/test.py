#!/usr/bin/env python3
"""Self-test for James's banner (hub-banner): the real web code (web/banner.tsx, web/items.ts) and the ChatGPT plugin's
real check run over the framework's own settings registry and command bus, and the banner is drawn to markup. A missing
key shows an item with a fix button, a broken plugin shows an item, a new plugin shows once as new, dismissing hides
it, no items means no banner, and Brett's console never gets any of it.

    python3 apps/console-web/plugins/hub-banner/test.py
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
CONSOLE = REPO / "apps" / "console-web"
APP = json.loads((HERE.parent / "hub-landing" / "assets" / "james-app.json").read_text())
ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


print("the plugin")
manifest = json.loads((HERE / "plugin.json").read_text())
check(manifest["id"] == "ai.amberx.axf.console.hub-banner" and "settings-tab:hub-banner" in manifest["provides"] and manifest["builtWith"]["model"] == "fable",
      "plugin.json names the plugin, its tab and the model that built it")
check(manifest["banner"] is False and not (HERE / "server").exists() and manifest["scopes"] == [],
      "a web-only plugin, and not a Dev Console banner (James's app shows none of those): no server part, no routes")
web = "".join(p.read_text() for p in sorted((HERE / "web").glob("*.ts*")))
_tsx = "".join(p.read_text() for p in (HERE / "web").glob("*.tsx"))
check("style=" not in _tsx and "<button" not in _tsx and "className=\"axp" not in _tsx and not list((HERE / "web").glob("*.css")),
      "no inline styles, no stylesheet and no raw buttons in its UI: framework Note, Button and Switch and layout classes only")
check("BANNER_SLOT = 'app.frame.top'" in web and "[BANNER_SLOT]" in web and "banners:" not in web,
      "it is drawn in the page frame's top slot, above every page, not in the Dev Console's banner frame")

print("james's app takes it in")
check("hub-banner" in APP["plugins"]["own"], "Banner is one of James's own plugins (on in his container)")
check(APP["banner"] == {"show": False, "plugins": False} and "banner" in APP["hidden"], "the Dev Console's top banner and plugin banners stay off in his app")
tab = APP["settings"]["plugins"]["tabs"]["hub-banner"]
check(tab["from"] == "hub-banner" and tab["panels"] == ["hub-banner.settings"] and "open" not in tab, "his Plugins settings get a Banner tab with the banner's own settings (and nothing else of the plugin)")
check("id: 'hub-banner.settings'" in web and "tab: FOLDER" in web, "that section is this plugin's, on its own tab for the app to take")

print("the real code: missing key, broken, new, dismiss, no items")
_harness = r"""import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const web = resolve('plugins/hub-banner/web');
const chatgpt = resolve('plugins', 'hub-chatgpt', 'web');
const core = resolve('src/axf/core');
const virtual = {
  entry: `export * from ${JSON.stringify(join(web, 'banner.tsx'))}; export * as items from ${JSON.stringify(join(web, 'items.ts'))}; export { plugin as bannerLib } from ${JSON.stringify(join(web, 'index.tsx'))};
    export { plugin as chatgptLib } from ${JSON.stringify(join(chatgpt, 'index.tsx'))};
    export { ActionBus } from ${JSON.stringify(join(core, 'engines', 'actions.ts'))}; export { SettingsRegistry } from ${JSON.stringify(join(core, 'settings.ts'))};
    export { renderToStaticMarkup } from 'react-dom/server'; export { createElement } from 'react';`,
  '@console/axf/core': 'export {};',
  // the framework's controls, drawn as plain marks the test can read
  '@console/axf/react': `import { createElement as h } from 'react';
    export const Button = ({ children, id, tone, disabled }) => h('x-button', { id, 'data-tone': tone, 'data-disabled': disabled ? '1' : undefined }, children);
    export const Note = ({ children, tone }) => h('x-note', { 'data-tone': tone }, children);
    export const Switch = ({ label, checked }) => h('x-switch', { 'data-on': checked ? '1' : '0' }, label);
    export const useRuntime = () => globalThis.__rt;`,
  '@console/plugins': "export const PLUGINS_CHANGED = 'axf:plugins-changed'; export const fetchPluginStatus = async () => { if (globalThis.__status === 'throw') throw new Error('down'); return globalThis.__status; };",
  '@console/pluginLifecycle': 'export const PluginLifecyclePanel = () => null;',
  // the ChatGPT plugin's page and server calls: what its setup answers is the test's to say
  './chatgpt-setup': `export const CHATGPT_TITLE = 'ChatGPT'; export const CHATGPT_VIEW = 'mcp-chatgpt'; export const ChatgptSetupPage = () => null;
    export const chatgptApi = { setup: async () => { globalThis.__setupCalls = (globalThis.__setupCalls ?? 0) + 1; if (globalThis.__setup === 'throw') throw new Error('down'); return globalThis.__setup; } };
    export const registerChatgptActions = (rt) => { rt.actions.register('mcpchatgpt.open', () => { globalThis.__opened = (globalThis.__opened ?? 0) + 1; }, { label: 'Open ChatGPT setup' }); };`,
};
const bundle = async (tag) => {
  const out = join(mkdtempSync(join(tmpdir(), `hub-banner-${tag}-`)), 'bundle.mjs');
  await build({
    entryPoints: ['entry'], bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', outfile: out, logLevel: 'silent',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    plugins: [{ name: 'stubs', setup(b) {
      b.onResolve({ filter: /.*/ }, (a) => (a.path in virtual ? { path: a.path, namespace: 'stub' } : null));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: virtual[a.path], loader: 'tsx', resolveDir: process.cwd() }));
    } }],
  });
  return import(pathToFileURL(out).href);
};
// the browser's storage (the settings registry saves there), kept across "reloads"
const store = new Map();
globalThis.__full = false;
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { if (globalThis.__full) { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; } store.set(k, String(v)); }, removeItem: (k) => store.delete(k) };
// the page root: hub-app@1 marks it with the app's id while James's app is in force
const attrs = new Map();
const observers = new Set();
globalThis.document = { documentElement: { getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => { attrs.set(k, v); for (const o of [...observers]) o(); } } };
globalThis.MutationObserver = class { constructor(fn) { this.fn = () => fn([]); } observe() { observers.add(this.fn); } disconnect() { observers.delete(this.fn); } };
const bus = new EventTarget();
globalThis.addEventListener = bus.addEventListener.bind(bus);
globalThis.dispatchEvent = bus.dispatchEvent.bind(bus);
const OWN = ['hub-landing', 'hub-files', 'hub-gallery', 'hub-chatgpt', 'hub-banner'];
const NAMES = { 'hub-gallery': 'Gallery', 'hub-notes': 'Notes' };
const status = ({ extra = [], broken = [], off = [] } = {}) => [...OWN, ...extra].map((folder) => ({ folder, name: NAMES[folder] ?? folder, enabled: !off.includes(folder), server: broken.includes(folder) ? 'error' : 'none', error: broken.includes(folder) ? 'boom' : null }))
  .concat([{ folder: 'build-studio', name: 'Build Studio', enabled: false, server: 'none', error: null }]);
/** A runtime with the framework's own settings registry and command bus. */
const runtime = (m) => {
  const rt = { settings: new m.SettingsRegistry('hub-banner-test'), actions: new m.ActionBus(), terminal: { log() {} }, toasts: [], toast: (t) => rt.toasts.push(t), can: () => true };
  rt.dispatch = (spec, ctx = {}) => rt.actions.dispatch(spec, { runtime: rt, ...ctx });
  return rt;
};
const tick = () => new Promise((r) => setTimeout(r, 5));
const install = (m, rt) => { for (const lib of [m.chatgptLib, m.bannerLib]) lib.register(rt); }; // ChatGPT first: load order must not matter
const draw = (m) => m.renderToStaticMarkup(m.createElement(m.HubBanner));
const ids = (m, rt) => m.bannerItems(rt).map((i) => i.id);
const hub = (m) => [...m.allItems()].map((i) => i.id);
const res = {};

// ---- Brett's console: the page is never marked, so nothing registers and nothing is drawn ----
{
  const m = await bundle('console');
  const rt = runtime(m); globalThis.__rt = rt; globalThis.__status = status(); globalThis.__setup = { connections: [] };
  install(m, rt);
  rt.dispatch('mcpchatgpt.banner-check'); await tick();
  res.console = { actions: rt.actions.list().map((a) => a.id).filter((a) => a.startsWith('hubbanner.')), panels: rt.settings.panelsIn('hub-banner').map((p) => p.id), markup: draw(m), setupCalls: globalThis.__setupCalls ?? 0, items: hub(m).length };
  res.slot = Object.keys(m.bannerLib.slots); res.libBanners = m.bannerLib.banners ?? null;
}
// ---- James's app ----
attrs.clear(); observers.clear(); store.clear();
{
  const m = await bundle('james');
  const rt = runtime(m); globalThis.__rt = rt; globalThis.__status = status(); globalThis.__setup = { connections: [] }; globalThis.__setupCalls = 0;
  install(m, rt);
  res.waits = rt.actions.list().some((a) => a.id.startsWith('hubbanner.'));
  document.documentElement.setAttribute('data-axp-hub-app', 'axhub-james-web'); // app.ts marks the page as James's app
  res.actions = rt.actions.list().filter((a) => a.id.startsWith('hubbanner.')).map((a) => [a.id, a.meta.module]);
  res.panel = rt.settings.panelsIn('hub-banner').map((p) => [p.id, p.module]);
  await tick();
  // a required sign-in is missing: ChatGPT is not connected (posted by the ChatGPT plugin's own check)
  res.missing = { ids: ids(m, rt), item: m.allItems().find((i) => i.id === 'hub-chatgpt.connect'), markup: draw(m) };
  res.firstRunNew = hub(m).filter((id) => id.startsWith('hub-banner.new.'));
  rt.dispatch('hubbanner.fix:hub-chatgpt.connect');
  res.fixRan = globalThis.__opened;
  res.fixKeeps = ids(m, rt);
  // he connects it: the plugin's check takes the item back, and no items means no banner
  globalThis.__setup = { connections: [{ id: 'c1', connected: true }] };
  rt.dispatch('hubbanner.check'); await tick();
  res.fixed = { ids: ids(m, rt), markup: draw(m) };
  // the connector stops answering: a broken item, then it is back
  globalThis.__setup = 'throw';
  rt.dispatch('hubbanner.check'); await tick();
  res.down = { ids: ids(m, rt), kind: m.allItems().find((i) => i.id === 'hub-chatgpt.down')?.kind };
  globalThis.__setup = { connections: [{ id: 'c1', connected: true }] };
  rt.dispatch('hubbanner.check'); await tick();
  res.up = ids(m, rt);
  // a plugin that is switched on didn't load
  globalThis.__status = status({ broken: ['hub-gallery'] });
  globalThis.dispatchEvent(new Event('axf:plugins-changed')); await tick();
  res.broken = { ids: ids(m, rt), item: m.allItems().find((i) => i.id === 'hub-banner.plugin.hub-gallery'), markup: draw(m) };
  globalThis.__status = status();
  rt.dispatch('hubbanner.check'); await tick();
  res.brokenFixed = ids(m, rt);
  // the hub's server isn't answering (no plugin list), then it is back
  globalThis.__status = null;
  rt.dispatch('hubbanner.check'); await tick();
  res.server = ids(m, rt);
  globalThis.__status = 'throw';
  rt.dispatch('hubbanner.check'); await tick();
  res.serverThrow = ids(m, rt);
  globalThis.__status = status();
  rt.dispatch('hubbanner.check'); await tick();
  res.serverBack = ids(m, rt);
  // this browser's storage is full
  globalThis.__full = true;
  rt.dispatch('hubbanner.check'); await tick();
  res.full = ids(m, rt);
  globalThis.__full = false;
  rt.dispatch('hubbanner.check'); await tick();
  res.notFull = ids(m, rt);
  // a new plugin: announced once
  globalThis.__status = status({ extra: ['hub-notes'] });
  globalThis.dispatchEvent(new Event('axf:plugins-changed')); await tick();
  res.fresh = { ids: ids(m, rt), item: m.allItems().find((i) => i.id === 'hub-banner.new.hub-notes'), markup: draw(m) };
  rt.dispatch('hubbanner.check'); await tick();
  res.freshAgain = ids(m, rt);
  rt.dispatch('hubbanner.show-new:off');
  res.newOff = ids(m, rt);
  rt.dispatch('hubbanner.show-new:on');
  res.newOn = ids(m, rt);
  // any plugin posts with the one call; a bad item is refused; posting the same id again updates it
  const post = (item) => rt.dispatch('hubbanner.post', { payload: JSON.stringify(item) });
  post({ id: 'hub-notes.key', kind: 'needs', title: 'Notes needs its key', text: 'Paste it in.', fix: 'notes.open', fixLabel: 'Add the key', plugin: 'hub-notes' });
  post({ id: 'hub-notes.sync', kind: 'broken', title: 'Notes stopped syncing', plugin: 'hub-notes' });
  post({ id: 'hub-notes.key', kind: 'needs', title: 'Notes needs its API key', fix: 'notes.open', plugin: 'hub-notes' });
  post({ id: '', kind: 'needs', title: 'no id' }); post({ id: 'x.y', kind: 'loud', title: 'no such kind' }); post({ id: 'x.z', kind: 'needs' });
  rt.dispatch('hubbanner.post', { payload: 'not json' });
  res.posted = { ids: ids(m, rt), title: m.allItems().find((i) => i.id === 'hub-notes.key').title, markup: draw(m) };
  // the fix button only shows while its command exists
  rt.actions.register('notes.open', () => { globalThis.__notes = true; }, { label: 'Open Notes' });
  res.fixNow = draw(m).includes('id="hubbanner-fix-hub-notes-key"');
  // dismissing hides it
  rt.dispatch('hubbanner.dismiss:hub-notes.sync');
  res.dismissed = { ids: ids(m, rt), markup: draw(m).includes('Notes stopped syncing'), saved: rt.settings.get('axf.hub-banner.dismissed') };
  post({ id: 'hub-notes.sync', kind: 'broken', title: 'Notes stopped syncing', plugin: 'hub-notes' });
  res.dismissedStays = ids(m, rt);
  // it is fixed, then breaks again: it shows again
  rt.dispatch('hubbanner.clear:hub-notes.sync');
  post({ id: 'hub-notes.sync', kind: 'broken', title: 'Notes stopped syncing', plugin: 'hub-notes' });
  res.again = ids(m, rt);
  rt.dispatch('hubbanner.dismiss:hub-notes.sync');
  rt.dispatch('hubbanner.restore');
  res.restored = ids(m, rt);
  res.settingsMarkup = m.renderToStaticMarkup(m.createElement(m.HubBannerSettings));
  // the plugin is switched off: everything it posted goes
  globalThis.__status = status({ extra: ['hub-notes'], off: ['hub-notes'] });
  globalThis.dispatchEvent(new Event('axf:plugins-changed')); await tick();
  res.pluginOff = ids(m, rt);
  globalThis.__status = status({ extra: ['hub-notes'] });
  globalThis.dispatchEvent(new Event('axf:plugins-changed')); await tick();
  rt.dispatch('hubbanner.dismiss:hub-notes.key');
  rt.dispatch('hubbanner.dismiss:hub-banner.new.hub-notes');
  res.beforeReload = ids(m, rt);
  res.toasts = rt.toasts.length;
}
// ---- reload: a fresh page with the same storage ----
observers.clear();
{
  const m = await bundle('reload');
  const rt = runtime(m); globalThis.__rt = rt; globalThis.__setup = { connections: [] };
  install(m, rt); // the page is already marked: the banner starts at once, before... and ChatGPT registered first here
  await tick();
  const post = (item) => rt.dispatch('hubbanner.post', { payload: JSON.stringify(item) });
  post({ id: 'hub-notes.key', kind: 'needs', title: 'Notes needs its API key', plugin: 'hub-notes' });
  post({ id: 'hub-notes.sync', kind: 'broken', title: 'Notes stopped syncing', plugin: 'hub-notes' });
  post({ id: 'hub-banner.new.hub-notes', kind: 'new', title: 'New in your hub: Notes' });
  res.reload = { ids: ids(m, rt), newAgain: hub(m).includes('hub-banner.new.hub-notes') };
  // every item dismissed: no banner
  rt.dispatch('hubbanner.dismiss');
  res.allDismissed = { ids: ids(m, rt), markup: draw(m) };
}
// ---- the other load order: the banner registers before the plugin that has a check ----
observers.clear(); store.clear();
{
  const m = await bundle('order');
  const rt = runtime(m); globalThis.__rt = rt; globalThis.__status = status(); globalThis.__setup = { connections: [] };
  m.bannerLib.register(rt); m.chatgptLib.register(rt);
  await tick();
  res.order = ids(m, rt);
}
// ---- the pure part ----
{
  const m = await bundle('pure');
  const { items } = m;
  const a = { id: 'a', kind: 'new', title: 'A' }, b = { id: 'b', kind: 'needs', title: 'B' }, c = { id: 'c', kind: 'broken', title: 'C', plugin: 'p' };
  res.pure = {
    order: items.visibleItems([a, b, c]).map((i) => i.id),
    off: items.visibleItems([a, b, c], { pluginsOn: ['q'] }).map((i) => i.id),
    first: items.newPlugins(status(), null, 'hub-banner'),
    self: items.newPlugins(status(), ['hub-landing'], 'hub-banner').items.map((i) => i.id),
    trimmed: items.itemOf({ id: 'k.v', kind: 'needs', title: '  a   b  ', extra: 1, fixLabel: 'x' }),
    slug: items.slug('hub-chatgpt.connect'),
  };
}
console.log(JSON.stringify(res));
"""
_d = subprocess.run(["node", "--input-type=module", "-e", _harness], capture_output=True, text=True, cwd=CONSOLE, timeout=300)
check(_d.returncode == 0, "banner.tsx and the ChatGPT plugin's check run over the framework's settings registry and command bus" + ("" if _d.returncode == 0 else f": {_d.stderr[-1200:]}"))
r = json.loads(_d.stdout)

c = r["console"]
check(c == {"actions": [], "panels": [], "markup": "", "setupCalls": 0, "items": 0}, "in Brett's console it registers no command and no settings, draws nothing, and the ChatGPT plugin asks nothing and posts nothing")
check(r["slot"] == ["app.frame.top"] and r["libBanners"] is None, "the library adds one thing to the page frame's top slot and no Dev Console banner")
CMDS = ["hubbanner.check", "hubbanner.clear", "hubbanner.dismiss", "hubbanner.fix", "hubbanner.post", "hubbanner.restore", "hubbanner.show-new"]
check(r["waits"] is False and sorted(a for a, _ in r["actions"]) == CMDS and all(mod == manifest["id"] for _, mod in r["actions"]),
      "in James's app, once the page is his, everything is a command of this plugin: " + ", ".join(CMDS))
check(r["panel"] == [["hub-banner.settings", manifest["id"]]], "and its settings section is there for his Banner tab")

m_ = r["missing"]
check(m_["ids"] == ["hub-chatgpt.connect"] and m_["item"]["kind"] == "needs" and m_["item"]["plugin"] == "hub-chatgpt", "a missing sign-in shows an item: ChatGPT isn't connected (posted by the ChatGPT plugin, which registered before the banner)")
check('id="hubbanner-fix-hub-chatgpt-connect"' in m_["markup"] and ">Connect<" in m_["markup"] and 'id="hubbanner-dismiss-hub-chatgpt-connect"' in m_["markup"] and 'data-tone="warning"' in m_["markup"],
      "the item is drawn with a fix button (Connect) and Dismiss")
check(r["fixRan"] == 1 and r["fixKeeps"] == ["hub-chatgpt.connect"], "the fix button's command (hubbanner.fix:<id>) opens ChatGPT setup; the item stays until it really is connected")
check(r["firstRunNew"] == [], "the first time it runs nothing is announced as new (there is nothing to compare with)")
check(r["fixed"] == {"ids": [], "markup": ""}, "once ChatGPT is connected the item goes, and no items means no banner (nothing is drawn)")
check(r["down"] == {"ids": ["hub-chatgpt.down"], "kind": "broken"} and r["up"] == [], "a service that is down shows as broken (the ChatGPT connector not answering) and goes when it is back")

b_ = r["broken"]
check(b_["ids"] == ["hub-banner.plugin.hub-gallery"] and b_["item"]["kind"] == "broken" and b_["item"]["title"] == "Gallery didn't load" and 'data-tone="danger"' in b_["markup"],
      "a broken plugin (switched on, didn't load) shows an item")
check(r["brokenFixed"] == [], "and it goes when the plugin loads again")
check(r["server"] == ["hub-banner.server"] and r["serverThrow"] == ["hub-banner.server"] and r["serverBack"] == [], "the hub's server not answering shows an item, and it goes when the server is back")
check(r["full"] == ["hub-banner.storage"] and r["notFull"] == [], "storage that is full shows an item, and it goes when there is room again")

f_ = r["fresh"]
check(f_["ids"] == ["hub-banner.new.hub-notes"] and f_["item"]["kind"] == "new" and f_["item"]["title"] == "New in your hub: Notes" and 'data-tone="info"' in f_["markup"], "a new plugin shows as new")
check(r["freshAgain"] == ["hub-banner.new.hub-notes"], "checking again does not announce it twice")
check(r["newOff"] == [] and r["newOn"] == ["hub-banner.new.hub-notes"], "new things can be switched off in the banner's settings (hubbanner.show-new:off) and on again")

p_ = r["posted"]
check(p_["ids"] == ["hub-notes.sync", "hub-notes.key", "hub-banner.new.hub-notes"], "any plugin posts an item with the one call (hubbanner.post with the item as payload): broken first, then what needs him, then what is new")
check(p_["title"] == "Notes needs its API key" and "x.y" not in json.dumps(p_["ids"]), "posting the same id again updates the item; an item with no id, kind or title is refused")
check('id="hubbanner-fix-hub-notes-key"' not in p_["markup"] and r["fixNow"] is True, "an item's fix button shows only while its command exists (no dead button)")
d_ = r["dismissed"]
check(d_["ids"] == ["hub-notes.key", "hub-banner.new.hub-notes"] and d_["markup"] is False and d_["saved"] == ["hub-notes.sync"] and r["dismissedStays"] == d_["ids"], "dismissing hides the item, and it stays hidden when it is posted again")
check(r["again"][0] == "hub-notes.sync", "once it was fixed (hubbanner.clear:<id>) and breaks again, it shows again")
check(r["restored"][0] == "hub-notes.sync" and "hubbanner-restore" in r["settingsMarkup"] and "hubbanner-check" in r["settingsMarkup"] and "x-switch" in r["settingsMarkup"],
      "Show dismissed again brings dismissed items back; the settings section has it, Check again and the switch for new things")
check(r["pluginOff"] == [], "a plugin that is switched off takes everything it posted with it")
check(r["beforeReload"] == ["hub-notes.sync"] and r["toasts"] == 0, "dismissing by command works one item at a time")
rl = r["reload"]
check(rl["ids"] == ["hub-notes.sync", "hub-chatgpt.connect"] and rl["newAgain"] is False, "after a reload a dismissed item stays hidden and the new plugin is not announced a second time: it showed once")
check(r["allDismissed"] == {"ids": [], "markup": ""}, "with every item dismissed there is no banner")
check(r["order"] == ["hub-chatgpt.connect"], "load order does not matter: a plugin installed after the banner is asked too")
pu = r["pure"]
check(pu["order"] == ["c", "b", "a"] and pu["off"] == ["b", "a"], "the list is broken, needs, new; an item of a plugin that is off is left out")
check(pu["first"]["items"] == [] and "hub-chatgpt" in pu["first"]["seen"] and "build-studio" not in pu["first"]["seen"] and "hub-banner.new.hub-banner" not in pu["self"] and "hub-banner.new.hub-files" in pu["self"],
      "new is measured against the plugins that were on last time; a plugin that is off, and the banner itself, are never announced")
check(pu["trimmed"] == {"id": "k.v", "kind": "needs", "title": "a b"} and pu["slug"] == "hub-chatgpt-connect", "a posted item keeps only the fields of the contract, cleaned")

print("the ChatGPT plugin uses the one call")
_cg = (HERE.parent / "hub-chatgpt" / "web" / "index.tsx").read_text()
check("rt.dispatch('hubbanner.post', { payload:" in _cg and "'mcpchatgpt.banner-check'" in _cg and "hub-banner" not in _cg and "from '../" not in _cg,
      "it posts through the command bus only: no import from the banner's folder and no mention of it, so either plugin can be removed alone")

print("uninstall leaves nothing behind")
_u = subprocess.run(["node", str(REPO / "framework" / "cli" / "plugin-lifecycle.mjs"), "check", "hub-banner"], capture_output=True, text=True, cwd=REPO, timeout=120)
check(_u.returncode == 0, "plugin-lifecycle check passes (code only in its folder, install.mjs and uninstall.mjs are opposites)" + ("" if _u.returncode == 0 else f": {(_u.stdout + _u.stderr)[-600:]}"))
_un = subprocess.run(["node", str(HERE / "uninstall.mjs"), "--all", "--dry-run", "--json"], capture_output=True, text=True, cwd=REPO, timeout=300)
_o = json.loads(_un.stdout.strip().splitlines()[-1]) if _un.returncode == 0 and _un.stdout.strip() else {}
check(_o.get("ok") is True and _o.get("dry") is True and any("would delete apps/console-web/plugins/hub-banner/" in line for line in _o.get("log", [])),
      "uninstalling would take its whole folder (its slot, commands, menu entry, help and settings)" + ("" if _o else f": {(_un.stdout + _un.stderr)[-400:]}"))
check(_o.get("stale") == [], "and would leave no stale reference behind anywhere" + (f": {_o.get('stale')}" if _o.get("stale") else ""))
check("module: MODULE" in web and web.count("rt.actions.register(") == web.count("module: MODULE") - 1,
      "every command and the settings section carry the plugin as their module, so turning it off takes them out of James's app")

print(f"hub-banner test.py: {ok} checks passed")
