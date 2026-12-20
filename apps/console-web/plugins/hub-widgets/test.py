#!/usr/bin/env python3
"""Self-test for James's widgets bar (hub-widgets): the real web code (web/widgets.tsx, web/core.ts) runs over the
framework's own settings registry and command bus and is drawn to markup. Clock, date, his hub's server and axHub
connection show live data; turning a widget off hides it; a contributed widget (his Follow Amber) is listed and can be
hidden; nothing from the Dev Console's banner or widgets loads; Brett's console gets none of it.

    python3 apps/console-web/plugins/hub-widgets/test.py
"""
from __future__ import annotations

import json
import re
import subprocess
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
check(manifest["id"] == "ai.amberx.axf.console.hub-widgets" and manifest["provides"] == ["settings-tab:hub-widgets"] and manifest["builtWith"]["model"] in ("opus", "fable"),
      "plugin.json names the plugin, its tab and the model that built it")
check(manifest["banner"] is False and not (HERE / "server").exists() and manifest["scopes"] == [], "web-only and not a Dev Console banner: no server part, no routes")
web = "".join(p.read_text() for p in sorted((HERE / "web").glob("*.ts*")))
tsx = "".join(p.read_text() for p in (HERE / "web").glob("*.tsx"))
check(not re.search(r"style=|<button|<input|className=\"axp|\d+(px|rem|em)\b|#[0-9a-fA-F]{3,8}\b|var\(", tsx) and not list((HERE / "web").glob("*.css")),
      "framework controls and engine classes only: no inline styles, sizes, colours, raw controls or stylesheet")
check("BAR_SLOT = 'app.frame.top'" in web and "banners:" not in web and "attachToBanner" not in web and "registerWidgetRenderer" not in web,
      "it is drawn in the page frame's top slot, never in the Dev Console's banner frame and never as a Dev Console banner widget")
check("BannerClock" in tsx and "formatClock" in web, "the clock and date reuse the framework's own clock (the code of Brett's banner clock)")
check("hub-amber" not in web and "follow-amber" not in web and "from '../" not in web, "it names no other plugin: widgets come in through its slot")

print("james's app takes it in")
check("hub-widgets" in APP["plugins"]["own"] and APP["widgets"] is False and APP["banner"] == {"show": False, "plugins": False},
      "Widgets is one of James's own plugins, while the Dev Console's widgets and banners stay off in his app")
tab = APP["settings"]["plugins"]["tabs"]["hub-widgets"]
check(tab["from"] == "hub-widgets" and tab["panels"] == ["hub-widgets.settings"] and "open" not in tab, "his Plugins settings get a Widgets tab with only the widgets' own settings")
check("id: 'hub-widgets.settings'" in web and "tab: FOLDER" in web, "that section is this plugin's, on its own tab for the app to take")

print("the real code")
_harness = r"""import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const web = resolve('plugins/hub-widgets/web');
const core = resolve('src/axf/core');
const virtual = {
  entry: `export * from ${JSON.stringify(join(web, 'widgets.tsx'))}; export * as core from ${JSON.stringify(join(web, 'core.ts'))}; export { plugin as widgetsLib } from ${JSON.stringify(join(web, 'index.tsx'))};
    export { ActionBus } from ${JSON.stringify(join(core, 'engines', 'actions.ts'))}; export { SettingsRegistry } from ${JSON.stringify(join(core, 'settings.ts'))};
    export { renderToStaticMarkup } from 'react-dom/server'; export { createElement } from 'react';`,
  '@console/axf/core': 'export {};',
  // the framework's controls, drawn as plain marks; Slot draws what the libraries contribute (filled below)
  '@console/axf/react': `import { createElement as h, Fragment } from 'react';
    export const Button = ({ children, id, tone, disabled, onClick, ...rest }) => h('x-button', { id, 'data-tone': tone, 'data-disabled': disabled ? '1' : undefined, 'aria-label': rest['aria-label'] }, children);
    export const Switch = ({ label, checked }) => h('x-switch', { 'data-on': checked ? '1' : '0' }, label);
    export const BannerClock = ({ data }) => h('x-clock', { 'data-format': data.format }, 'clock');
    export const Slot = ({ name, props }) => h(Fragment, null, ...(globalThis.__slots[name] ?? []).map((d) => h(Fragment, { key: d.id }, d.render(props))));
    export const flashWhenReady = () => {};
    export const useRuntime = () => globalThis.__rt;`,
  '@console/pluginLifecycle': 'export const PluginLifecyclePanel = () => null;',
};
const out = join(mkdtempSync(join(tmpdir(), 'hub-widgets-')), 'bundle.mjs');
await build({
  entryPoints: ['entry'], bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', outfile: out, logLevel: 'silent',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => (a.path in virtual ? { path: a.path, namespace: 'stub' } : null));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: virtual[a.path], loader: 'tsx', resolveDir: process.cwd() }));
  } }],
});
const m = await import(pathToFileURL(out).href);
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const attrs = new Map();
const observers = new Set();
globalThis.document = { documentElement: { getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => { attrs.set(k, v); for (const o of [...observers]) o(); } } };
globalThis.MutationObserver = class { constructor(fn) { this.fn = () => fn([]); } observe() { observers.add(this.fn); } disconnect() { observers.delete(this.fn); } };
const bus = new EventTarget();
globalThis.addEventListener = bus.addEventListener.bind(bus);
globalThis.dispatchEvent = bus.dispatchEvent.bind(bus);
globalThis.location = { origin: 'https://james.example' };
// his hub: the pages server and the hub answer as the test says; every address asked is recorded
globalThis.__up = { '/api/health': true, 'https://james.example/healthz': true };
globalThis.__asked = [];
globalThis.fetch = async (url) => {
  globalThis.__asked.push(url);
  if (url === '/api/me') return { ok: true, json: async () => ({ hub: 'https://james.example' }) };
  if (globalThis.__up[url] === 'throw') throw new Error('offline');
  return { ok: globalThis.__up[url] === true };
};
const runtime = (m) => {
  const rt = { settings: new m.SettingsRegistry('hub-widgets-test'), actions: new m.ActionBus(), terminal: { log() {} }, toasts: [], toast: (t) => rt.toasts.push(t), can: () => true };
  rt.dispatch = (spec, ctx = {}) => rt.actions.dispatch(spec, { runtime: rt, ...ctx });
  return rt;
};
const tick = () => new Promise((r) => setTimeout(r, 10));
// another plugin of his contributing a widget the way the contract says (his Follow Amber does exactly this)
const amberLib = { register: (rt) => { const on = () => rt.actions.register('hubamber.hub-widget', () => {}, { label: 'Follow Amber: the switch and the mic' });
    if (document.documentElement.getAttribute('data-axp-hub-app')) on(); else globalThis.__later = on; },
  slots: { 'hub-widgets.bar': [{ id: 'hub-amber.widget', order: 50, render: (p) => (p.shown?.('hubamber') === false ? null : m.createElement('x-amber', { id: 'hubamber-mic' }, 'Follow Amber off')) }] } };
const libs = [m.widgetsLib, amberLib];
globalThis.__slots = {};
for (const l of libs) for (const [k, v] of Object.entries(l.slots ?? {})) (globalThis.__slots[k] ??= []).push(...v);
const draw = () => m.renderToStaticMarkup(m.createElement(m.HubWidgets));
const res = { slots: Object.keys(m.widgetsLib.slots), banners: m.widgetsLib.banners ?? null };

// ---- Brett's console: never marked, nothing registers, nothing drawn, nothing asked ----
const rt = runtime(m); globalThis.__rt = rt;
for (const l of libs) l.register(rt);
await tick();
res.console = { actions: rt.actions.list().map((a) => a.id).filter((a) => /^hub(widgets|amber)\./.test(a)), panels: rt.settings.panelsIn('hub-widgets').map((p) => p.id), markup: draw(), asked: globalThis.__asked.length };

// ---- James's app ----
document.documentElement.setAttribute('data-axp-hub-app', 'axhub-james-web');
globalThis.__later?.();
await tick();
res.actions = rt.actions.list().filter((a) => a.id.startsWith('hubwidgets.')).map((a) => [a.id, a.meta.module]);
res.panel = rt.settings.panelsIn('hub-widgets').map((p) => [p.id, p.module]);
res.asked = [...new Set(globalThis.__asked)];
res.live = { state: { ...m.widgetsState() }, markup: draw() };
// the server stops answering, the hub answers an error: both show it
globalThis.__up = { '/api/health': 'throw', 'https://james.example/healthz': false };
rt.dispatch('hubwidgets.check'); await tick();
res.down = { state: { ...m.widgetsState() }, markup: draw() };
globalThis.__up = { '/api/health': true, 'https://james.example/healthz': true };
rt.dispatch('hubwidgets.check'); await tick();
res.back = { ...m.widgetsState() };
// every widget the settings can switch: his own four, then Follow Amber's (contributed)
res.all = m.allWidgets(rt).map((w) => w.id);
// turning widgets off hides them (saved), and on again
rt.dispatch('hubwidgets.hide:clock'); rt.dispatch('hubwidgets.hide:vps'); rt.dispatch('hubwidgets.hide:hubamber');
res.hidden = { saved: rt.settings.get('axf.hub-widgets.hidden'), markup: draw() };
rt.dispatch('hubwidgets.show:clock');
res.shownAgain = draw();
rt.dispatch('hubwidgets.hide:nope');
res.toasts = rt.toasts.length;
for (const id of ['clock', 'date', 'axhub']) rt.dispatch(`hubwidgets.hide:${id}`);
res.allOff = draw();
for (const id of ['clock', 'date', 'vps', 'axhub', 'hubamber']) rt.dispatch(`hubwidgets.show:${id}`);
rt.dispatch('hubwidgets.clock24:on');
res.clock24 = draw();
res.settingsMarkup = m.renderToStaticMarkup(m.createElement(m.HubWidgetsSettings));
m.stopHubWidgets();
const c = m.core;
res.pure = {
  date: c.dateText({ year: 2026, month: 12, day: 20, weekday: 0, hour: 13, minute: 21, second: 0 }),
  hubUrl: [c.hubHealthUrl('https://james.amberxai.com/', 'https://x'), c.hubHealthUrl(null, 'https://pages.example'), c.hubHealthUrl('javascript:alert(1)', 'https://pages.example')],
  hiddenOf: c.hiddenOf(['clock', 'clock', 3, 'Bad Id', 'vps']),
  contributed: c.contributed([{ id: 'x.hub-widget', meta: { label: 'X: a thing' } }, { id: 'clock.hub-widget' }, { id: '.hub-widget' }, { id: 'y.other' }]).map((w) => [w.id, w.label]),
  timeout: await c.probe('/slow', () => new Promise(() => {}), 20),
};
console.log(JSON.stringify(res));
process.exit(0);
"""
_d = subprocess.run(["node", "--input-type=module", "-e", _harness], capture_output=True, text=True, cwd=CONSOLE, timeout=300)
check(_d.returncode == 0, "widgets.tsx runs over the framework's settings registry and command bus" + ("" if _d.returncode == 0 else f": {_d.stderr[-1500:]}"))
r = json.loads(_d.stdout)

check(r["console"] == {"actions": [], "panels": [], "markup": "", "asked": 0}, "in Brett's console it registers no command and no settings, draws nothing and asks no server anything")
check(r["slots"] == ["app.frame.top"] and r["banners"] is None, "the library adds one thing to the page frame's top slot and no Dev Console banner")
CMDS = ["hubwidgets.check", "hubwidgets.clock24", "hubwidgets.hide", "hubwidgets.show"]
check(sorted(a for a, _ in r["actions"]) == CMDS and all(mod == manifest["id"] for _, mod in r["actions"]), "in James's app everything is a command of this plugin: " + ", ".join(CMDS))
check(r["panel"] == [["hub-widgets.settings", manifest["id"]]], "and its settings section is there for his Widgets tab")
check(sorted(r["asked"]) == ["/api/health", "/api/me", "https://james.example/healthz"], "it asks only his own hub: his pages server (/api/health) and the axHub his page's wall is (/healthz)")
lv = r["live"]
check(lv["state"]["vps"] == "up" and lv["state"]["axhub"] == "up" and lv["state"]["checkedAt"], "both connections are checked at once: his server and his axHub answer")
check("<x-clock" in lv["markup"] and 'data-format="12h"' in lv["markup"] and re.search(r'aria-label="Date [A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2}"', lv["markup"])
      and "Server connected" in lv["markup"] and "axHub connected" in lv["markup"] and 'data-tone="success"' in lv["markup"],
      "the bar shows the clock (12-hour), today's date, and Server and axHub connected (green)")
check('aria-label="Widgets"' in lv["markup"] and 'role="region"' in lv["markup"] and "Follow Amber off" in lv["markup"] and 'id="hubamber-mic"' in lv["markup"],
      "a widget another plugin of his contributes (his Follow Amber) is drawn inside the bar through its slot")
dn = r["down"]
check(dn["state"]["vps"] == "down" and dn["state"]["axhub"] == "down" and "Server not answering" in dn["markup"] and "axHub not answering" in dn["markup"] and 'data-tone="danger"' in dn["markup"],
      "a server that is offline or a hub that answers an error shows as not answering (red)")
check(r["back"]["vps"] == "up" and r["back"]["axhub"] == "up", "and green again once they answer (hubwidgets.check, also the widget's tap)")
check(r["all"] == ["clock", "date", "vps", "axhub", "hubamber"], "the settings list his four widgets and Follow Amber's, which comes in through its .hub-widget command")
hd = r["hidden"]
check(hd["saved"] == ["clock", "vps", "hubamber"] and "<x-clock" not in hd["markup"] and "Server" not in hd["markup"] and "hubamber-mic" not in hd["markup"] and "axHub connected" in hd["markup"],
      "turning a widget off hides it (clock, server, Follow Amber) and the rest stay; the choice is saved")
check("<x-clock" in r["shownAgain"] and r["toasts"] == 1, "turning it on brings it back; an unknown widget is refused with a note")
check(r["allOff"] == "", "with every widget off there is no bar")
check('data-format="24h"' in r["clock24"], "the clock can be 24-hour")
sm = r["settingsMarkup"]
check(sm.count("<x-switch") == 6 and 'id="hubwidgets-check"' in sm and ">Follow Amber<" in sm, "his Widgets settings: a switch per widget (Follow Amber's too), the 24-hour clock and Check again")
pu = r["pure"]
check(pu["date"] == "Sun Dec 20", "the date reads like the banner clock's date: Sun Dec 20")
check(pu["hubUrl"] == ["https://james.amberxai.com/healthz", "https://pages.example/healthz", "https://pages.example/healthz"], "the axHub check reads his hub's health route, else this site's; never a bad address")
check(pu["hiddenOf"] == ["clock", "vps"] and pu["contributed"] == [["x", "X"]] and pu["timeout"] == "down",
      "saved choices are cleaned, only real .hub-widget commands count, and a check that hangs counts as not answering")

print("nothing of the Dev Console's banner or widgets")
_jcm = (HERE.parent / "hub-landing" / "web" / "jamesContextMenu.tsx").read_text()
check("detachFromBanner" in _jcm or "attach" in _jcm, "James's app still takes every Dev Console banner or toolbar widget off (hub-landing, unchanged)")
check(set(APP["hidden"]) >= {"banner", "toolbar"} and APP["widgets"] is False, "the Dev Console's banner and toolbar stay hidden slots of his app")

print("uninstall leaves nothing behind")
_u = subprocess.run(["node", str(REPO / "framework" / "cli" / "plugin-lifecycle.mjs"), "check", "hub-widgets"], capture_output=True, text=True, cwd=REPO, timeout=120)
check(_u.returncode == 0, "plugin-lifecycle check passes" + ("" if _u.returncode == 0 else f": {(_u.stdout + _u.stderr)[-600:]}"))
_un = subprocess.run(["node", str(HERE / "uninstall.mjs"), "--all", "--dry-run", "--json"], capture_output=True, text=True, cwd=REPO, timeout=300)
_o = json.loads(_un.stdout.strip().splitlines()[-1]) if _un.returncode == 0 and _un.stdout.strip() else {}
check(_o.get("ok") is True and any("would delete apps/console-web/plugins/hub-widgets/" in line for line in _o.get("log", [])),
      "uninstalling would take its whole folder (its slot, commands, menu entry, help and settings)" + ("" if _o else f": {(_un.stdout + _un.stderr)[-400:]}"))
check(_o.get("stale") == [], "and would leave no stale reference behind anywhere" + (f": {_o.get('stale')}" if _o.get("stale") else ""))
check(web.count("rt.actions.register(") == web.count("module: MODULE") - 1, "every command and the settings section carry the plugin as their module, so turning it off takes them out")

print(f"hub-widgets test.py: {ok} checks passed")
