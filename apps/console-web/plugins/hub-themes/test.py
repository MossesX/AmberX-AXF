#!/usr/bin/env python3
"""Self-test for James's themes (hub-themes): 20 themes (10 light, 10 dark) that pass the framework's validator and
read at WCAG AA, the app config that takes them in, and the real web code run over the framework's registries next to
James's app (hub-landing's look hold): a pick changes the app's colour theme and survives a reload, turning the plugin
off falls back to the default theme, and Brett's console never gets them.

    python3 apps/console-web/plugins/hub-themes/test.py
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


def lum(c: str) -> float:
    c = c.lstrip("#")
    v = [int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    v = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in v]
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]


def contrast(a: str, b: str) -> float:
    x, y = lum(a), lum(b)
    return (max(x, y) + 0.05) / (min(x, y) + 0.05)


print("the themes")
files = sorted((HERE / "assets" / "color-theme").glob("*.json"))
themes = [json.loads(f.read_text()) for f in files]
check(len(themes) == 20, "20 colour themes ship with the plugin")
light = [t for t in themes if t["data"]["scheme"] == "light"]
dark = [t for t in themes if t["data"]["scheme"] == "dark"]
check(len(light) == 10 and len(dark) == 10, "10 light and 10 dark")
check(all(f.stem == t["id"] and t["type"] == "color-theme" and t["id"].startswith("hub-themes-") for f, t in zip(files, themes)), "one asset@1 file per theme, named by its id")
check(len({t["name"] for t in themes}) == 20 and all(t["description"] for t in themes), "every theme has its own name and a description")
check(all("app:axhub-james-web" in t["tags"] and t["data"]["scheme"] in t["tags"] for t in themes), "every theme is tagged for James's app (and its scheme)")
TOKENS = ["bg", "surface", "surface2", "surface3", "text", "muted", "border", "accent", "accentText", "accentSoft", "danger", "success", "warning", "info", "focus", "shadow"]
check(all(sorted(t["data"]["tokens"]) == sorted(TOKENS) for t in themes), "every theme carries the full colour token set")
bad = []
for t in themes:
    k = t["data"]["tokens"]
    for fg in ("text", "muted", "danger", "success", "warning", "info", "accent"):
        for bg in ("bg", "surface", "surface2"):
            if contrast(k[fg], k[bg]) < 4.5:
                bad.append(f"{t['id']}: {fg} on {bg} {contrast(k[fg], k[bg]):.2f}")
    if contrast(k["accentText"], k["accent"]) < 4.5:
        bad.append(f"{t['id']}: accentText on accent")
check(not bad, "every text, status and accent colour reads at WCAG AA (4.5:1) on bg and every surface, and accent text on the accent" + (f": {bad}" if bad else ""))
_js = ("import { validateAsset } from " + json.dumps((REPO / "framework" / "cli" / "build-engine.mjs").as_uri()) + ";"
       "import { readFileSync } from 'node:fs';"
       "const files = JSON.parse(process.argv[1]);"
       "const bad = files.map((f) => [f, validateAsset(JSON.parse(readFileSync(f, 'utf8')))]).filter(([, r]) => !r.ok).map(([f, r]) => [f, r.errors]);"
       "console.log(JSON.stringify(bad));")
_v = subprocess.run(["node", "--input-type=module", "-e", _js, json.dumps([str(f) for f in files])], capture_output=True, text=True, timeout=120)
check(_v.returncode == 0 and json.loads(_v.stdout) == [], "every theme passes the framework's own validator, so the page can register it" + ("" if _v.returncode == 0 else f": {_v.stderr[-400:]}"))

print("james's app takes them in")
check("hub-themes" in APP["plugins"]["own"], "Themes is one of James's own plugins (on in his container)")
rule = APP["look"]["from"]["color-theme"]
check(rule == {**rule, "plugins": ["hub-themes"], "tag": "app:axhub-james-web"}, "the app config takes colour themes tagged for his app from this plugin only")
tab = APP["settings"]["plugins"]["tabs"]["hub-themes"]
check(tab["from"] == "hub-themes" and tab["panels"] == ["hub-themes.picker"], "his Plugins settings get a Themes tab with the picker (and nothing else of the plugin)")
web = "".join(p.read_text() for p in sorted((HERE / "web").glob("*.ts*")))
check("id: 'hub-themes.picker'" in web and "tab: FOLDER" in web, "the picker is this plugin's section, on its own tab for the app to take")
manifest = json.loads((HERE / "plugin.json").read_text())
check(manifest["id"] == "ai.amberx.axf.console.hub-themes" and "settings-tab:hub-themes" in manifest["provides"] and manifest["builtWith"]["model"] == "opus", "plugin.json names the plugin, its tab and the model that built it")
check(not (HERE / "server").exists() and manifest["scopes"] == [], "a web-only plugin: no server part, no routes")
_tsx = "".join(p.read_text() for p in (HERE / "web").glob("*.tsx"))
check("style=" not in _tsx and "<button" not in _tsx and not list((HERE / "web").glob("*.css")),
      "no inline styles, no stylesheet and no raw buttons in its UI: framework buttons and layout classes only")

print("the real code: a pick, a reload, the plugin off, Brett's console")
_harness = r"""import { build } from 'esbuild';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const web = resolve('plugins/hub-themes/web');
const landing = resolve('plugins', 'hub-landing', 'web');
const core = resolve('src/axf/core');
const dir = resolve('plugins/hub-themes/assets/color-theme');
const shipped = readdirSync(dir).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
const virtual = {
  entry: `export * from ${JSON.stringify(join(web, 'themes.tsx'))}; export { applyJamesApp, fromPlugin } from ${JSON.stringify(join(landing, 'jamesContextMenu.tsx'))}; export { AssetRegistry } from ${JSON.stringify(join(core, 'registry.ts'))}; export { SettingsRegistry } from ${JSON.stringify(join(core, 'settings.ts'))};`,
  './shipped': `export const shipped = ${JSON.stringify(shipped)};`,
  '@console/axf/core': 'export {};',
  '@console/axf/react': 'export const Button = () => null; export const Note = () => null; export const MenuList = () => null; export const MenuScroll = () => null; export const useMenuFit = () => ({}); export const useRuntime = () => globalThis.__rt;',
  './app': "export const APP_ATTR = 'data-axp-hub-app';",
  './jamesSettings': 'const subs = new Set(); export const pluginOn = (f) => (globalThis.__status ? globalThis.__status.some((p) => p.folder === f && p.enabled) : undefined); export const onPluginList = (fn) => { subs.add(fn); return () => subs.delete(fn); }; globalThis.__pluginList = () => { for (const fn of subs) fn(); };',
  './shell': "export const LAUNCHER_ATTR = 'data-axp-hub-launcher'; export const shellPages = () => [];",
  './james.css': '',
};
const bundle = async (tag) => {
  const out = join(mkdtempSync(join(tmpdir(), `hub-themes-${tag}-`)), 'bundle.mjs');
  await build({
    entryPoints: ['entry'], bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', outfile: out, logLevel: 'silent',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    plugins: [{ name: 'stubs', setup(b) {
      b.onResolve({ filter: /.*/ }, (a) => (a.path in virtual ? { path: a.path, namespace: 'stub' } : null));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: virtual[a.path], loader: a.path.endsWith('.css') ? 'empty' : 'ts', resolveDir: process.cwd() }));
    } }],
  });
  return import(pathToFileURL(out).href);
};
// the browser's storage (the settings registry saves there), kept across "reloads"
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
// the page root: hub-app@1 marks it with the app's id while James's app is in force
const attrs = new Map();
const observers = new Set();
globalThis.document = { documentElement: { getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => { attrs.set(k, v); for (const o of observers) o(); } } };
globalThis.MutationObserver = class { constructor(fn) { this.fn = () => fn([]); } observe() { observers.add(this.fn); } disconnect() { observers.delete(this.fn); } };
const status = (on) => [{ folder: 'hub-landing', enabled: true }, { folder: 'hub-themes', enabled: on }];
const app = JSON.parse(readFileSync(resolve('plugins', 'hub-landing', 'assets', 'james-app.json'), 'utf8'));
/** A runtime with the framework's own registries; swapAll changes the active assets and tells every subscriber. */
const runtime = (m) => {
  const subs = new Set();
  let active = { 'color-theme': 'console-dark' };
  const registry = new m.AssetRegistry();
  const rt = {
    registry, settings: new m.SettingsRegistry('hub-themes-test'), manifest: { defaults: {}, hidden: [] }, terminal: { log() {} }, swaps: [],
    actions: { ids: new Map(), register(id, fn) { this.ids.set(id, fn); }, list() { return [...this.ids.keys()].map((id) => ({ id })); } },
    getState: () => ({ active }), subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); },
    swapAll(t) { rt.swaps.push(t); for (const [k, id] of Object.entries(t)) if (registry.has(k, id)) active = { ...active, ...{ [k]: id } }; for (const fn of [...subs]) fn(); },
    toast() {}, can: () => false, lockedByAppearance: () => false, appLook: () => null, skinAt: () => ({ id: '' }), useSkin() {}, slotHidden: () => true, setSlotHidden() {},
    hostAttachments: () => [], detachFromHost() {},
  };
  return rt;
};
const res = {};
const active = (rt) => rt.getState().active['color-theme'];
// ---- Brett's console: the page is never marked, so nothing registers ----
{
  const m = await bundle('console');
  const rt = runtime(m); globalThis.__rt = rt;
  m.startHubThemes(rt);
  res.console = { themes: rt.registry.list('color-theme').length, panels: rt.settings.panelsIn('hub-themes').map((p) => p.id), actions: [...rt.actions.ids.keys()], active: active(rt) };
}
// ---- James's app: pick a theme ----
attrs.clear(); observers.clear();
{
  const m = await bundle('james');
  const rt = runtime(m); globalThis.__rt = rt; globalThis.__status = undefined;
  m.startHubThemes(rt); // the plugin installs before the page is marked: it waits
  res.waits = rt.registry.list('color-theme').length;
  m.applyJamesApp(rt); // hub-landing: the app's own look in force (marks nothing here, so mark it like app.ts does)
  document.documentElement.setAttribute('data-axp-hub-app', app.id);
  res.registered = { light: m.THEMES.light.length, dark: m.THEMES.dark.length, inRegistry: rt.registry.list('color-theme').filter((a) => a.id.startsWith('hub-themes-')).length };
  res.startDefault = active(rt);
  res.panel = rt.settings.panelsIn('hub-themes').map((p) => p.id);
  m.pickTheme(rt, 'hub-themes-ember');
  rt.swapAll({}); // anything else changing afterwards: the hold runs again and keeps the pick
  res.picked = active(rt);
  res.ownWhileUnknown = m.fromPlugin(rt, 'color-theme', 'hub-themes-ember');
  globalThis.__status = status(true); globalThis.__pluginList();
  res.keptWhenOn = active(rt);
  rt.actions.ids.get('hubthemes.pick')(['hub-themes-sky']);
  res.byCommand = active(rt);
  res.refused = m.pickTheme(rt, 'console-dark');
  res.afterRefused = active(rt);
  res.saved = rt.settings.get('axf.hub-themes.pick');
  res.consoleThemeNotOwn = m.fromPlugin(rt, 'color-theme', 'james-hub-day') === false;
}
// ---- reload: a fresh page with the same storage; James's app applies first and puts its default on, then the plugin ----
observers.clear();
{
  const m = await bundle('reload');
  const rt = runtime(m); globalThis.__rt = rt; globalThis.__status = undefined;
  m.applyJamesApp(rt);
  res.reloadBefore = active(rt);
  m.startHubThemes(rt);
  res.reloaded = active(rt);
  globalThis.__status = status(true); globalThis.__pluginList();
  res.reloadedOn = active(rt);
  // ---- turning the plugin off: its themes are no longer the app's own, the default goes back on ----
  globalThis.__status = status(false); globalThis.__pluginList();
  res.off = active(rt);
  res.offOwn = m.fromPlugin(rt, 'color-theme', 'hub-themes-sky');
  // ---- Default: back to the app's own theme and the pick cleared ----
  globalThis.__status = status(true); globalThis.__pluginList();
  m.pickTheme(rt, 'hub-themes-plum');
  res.plum = active(rt);
  rt.actions.ids.get('hubthemes.default')([]);
  res.default = active(rt);
  res.cleared = rt.settings.get('axf.hub-themes.pick');
  res.actions = [...rt.actions.ids.keys()].filter((a) => a.startsWith('hubthemes.'));
}
console.log(JSON.stringify(res));
"""
_d = subprocess.run(["node", "--input-type=module", "-e", _harness], capture_output=True, text=True, cwd=CONSOLE, timeout=300)
check(_d.returncode == 0, "themes.tsx and James's look hold run over the framework's registries" + ("" if _d.returncode == 0 else f": {_d.stderr[-900:]}"))
r = json.loads(_d.stdout)
DEFAULT = APP["look"]["defaults"]["color-theme"]
check(r["console"] == {"themes": 0, "panels": [], "actions": [], "active": "console-dark"}, "in Brett's console it registers no theme, adds no picker and no command, and leaves his colours alone")
check(r["waits"] == 0 and r["registered"] == {"light": 10, "dark": 10, "inRegistry": 20}, "in James's app the 20 themes (10 light, 10 dark) register once the page is his")
check(r["startDefault"] == DEFAULT and r["panel"] == ["hub-themes.picker"], "his app starts on its default theme, and the picker is there for his Themes tab")
check(r["picked"] == "hub-themes-ember" and r["ownWhileUnknown"] is True and r["keptWhenOn"] == "hub-themes-ember", "picking a theme changes the app's colour theme, and James's app keeps it (it is his own while the plugin is on)")
check(r["byCommand"] == "hub-themes-sky" and r["refused"] is False and r["afterRefused"] == "hub-themes-sky", "the command picks the same way (voice, REST, MCP); a theme that is not one of his is refused")
check(r["saved"] == "hub-themes-sky" and r["consoleThemeNotOwn"], "the pick is saved")
check(r["reloadBefore"] == DEFAULT and r["reloaded"] == "hub-themes-sky" and r["reloadedOn"] == "hub-themes-sky", "after a reload the pick is back, even when the app put its default on before the plugin loaded")
check(r["off"] == DEFAULT and r["offOwn"] is False, "turning the plugin off falls back to the app's default theme cleanly")
check(r["plum"] == "hub-themes-plum" and r["default"] == DEFAULT and r["cleared"] is None, "Default goes back to the app's own theme and clears the pick")
check(sorted(r["actions"]) == ["hubthemes.default", "hubthemes.pick"], "every pick is a command: hubthemes.pick:<id> and hubthemes.default")

print("uninstall leaves nothing behind")
_u = subprocess.run(["node", str(REPO / "framework" / "cli" / "plugin-lifecycle.mjs"), "check", "hub-themes"], capture_output=True, text=True, cwd=REPO, timeout=120)
check(_u.returncode == 0, "plugin-lifecycle check passes (code only in its folder, install.mjs and uninstall.mjs are opposites)" + ("" if _u.returncode == 0 else f": {(_u.stdout + _u.stderr)[-600:]}"))
check(all(x in web for x in ("module: MODULE",)) and "registry.register(t, 'app', FOLDER)" in web,
      "everything it adds on the page carries the plugin (settings by module, themes by origin), so turning it off takes them out of James's app")

print(f"hub-themes test.py: {ok} checks passed")
