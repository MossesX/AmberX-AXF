#!/usr/bin/env python3
"""Self-test for Follow Amber in James's hub (hub-amber): the real web code (web/amber.tsx, web/core.ts) runs over the
framework's own settings registry and command bus. With Follow Amber on, Amber naming one of his screens opens it; a
spoken line opens a screen or runs one of his own commands (never a Dev Console one, never a delete); his hub's
approvals show in his banner and open on the hub's own page; off = nothing happens; Brett's console gets none of it.

    python3 apps/console-web/plugins/hub-amber/test.py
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
check(manifest["id"] == "ai.amberx.axf.console.hub-amber" and manifest["provides"] == ["settings-tab:hub-amber"] and manifest["builtWith"]["model"] in ("opus", "fable"),
      "plugin.json names the plugin, its tab and the model that built it")
check(not (HERE / "server").exists() and manifest["scopes"] == [], "web-only: no server part and no routes (Brett's Follow Amber keeps its own)")
web = "".join(p.read_text() for p in sorted((HERE / "web").glob("*.ts*")))
tsx = "".join(p.read_text() for p in (HERE / "web").glob("*.tsx"))
check(not re.search(r"style=|<button|<input|className=\"axp|\d+(px|rem|em)\b|#[0-9a-fA-F]{3,8}\b|var\(", tsx) and not list((HERE / "web").glob("*.css")),
      "framework controls and engine classes only: no inline styles, sizes, colours, raw controls or stylesheet")
check("from '../" not in web and not re.search(r"from '[^']*follow-amber", web) and "pluginFetch" not in web,
      "it imports nothing from Brett's Follow Amber or any other plugin, and never calls Brett's console server")
check("decideOnHub" not in web and "vetoAction" not in web and "approve-now" not in web, "it never decides an approval: it only opens the hub's own page")

print("james's app takes it in")
check("hub-amber" in APP["plugins"]["own"] and "follow-amber" not in APP["plugins"]["own"] and APP["plugins"]["others"] is False,
      "his own Follow Amber is one of his plugins; Brett's stays off in his container")
tab = APP["settings"]["plugins"]["tabs"]["hub-amber"]
check(tab["from"] == "hub-amber" and tab["panels"] == ["hub-amber.settings"] and "open" not in tab, "his Plugins settings get a Follow Amber tab with only its own settings")
check("id: 'hub-amber.settings'" in web and "tab: FOLDER" in web, "that section is this plugin's, on its own tab for the app to take")

print("the real code")
_harness = r"""import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const web = resolve('plugins/hub-amber/web');
const core = resolve('src/axf/core');
const virtual = {
  entry: `export * from ${JSON.stringify(join(web, 'amber.tsx'))}; export * as core from ${JSON.stringify(join(web, 'core.ts'))}; export { plugin as amberLib } from ${JSON.stringify(join(web, 'index.tsx'))};
    export { ActionBus } from ${JSON.stringify(join(core, 'engines', 'actions.ts'))}; export { SettingsRegistry } from ${JSON.stringify(join(core, 'settings.ts'))};
    export { renderToStaticMarkup } from 'react-dom/server'; export { createElement } from 'react';`,
  '@console/axf/core': 'export {};',
  '@console/axf/react': `import { createElement as h } from 'react';
    export const Button = ({ children, id, tone, disabled, ...rest }) => h('x-button', { id, 'data-tone': tone, 'data-disabled': disabled ? '1' : undefined, 'aria-pressed': rest['aria-pressed'] ? 'true' : undefined }, children);
    export const Switch = ({ label, checked }) => h('x-switch', { 'data-on': checked ? '1' : '0' }, label);
    export const flashWhenReady = (find) => { globalThis.__flashed.push(find()); };
    export const useRuntime = () => globalThis.__rt;`,
  // his hub's approvals feed: what waits is the test's to say
  '@console/axf/libs/approvals': `export const approvalsWatcher = (hub) => { globalThis.__hub = hub; const subs = new Set();
    const w = { state: { status: 'ok', items: globalThis.__waiting }, subscribe: (f) => { subs.add(f); return () => subs.delete(f); }, start() { globalThis.__started = (globalThis.__started ?? 0) + 1; }, stop() { globalThis.__stopped = (globalThis.__stopped ?? 0) + 1; } };
    globalThis.__feed = (items) => { w.state = { status: 'ok', items }; subs.forEach((f) => f()); }; return w; };`,
  '@console/pluginLifecycle': 'export const PluginLifecyclePanel = () => null;',
};
const out = join(mkdtempSync(join(tmpdir(), 'hub-amber-')), 'bundle.mjs');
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
const els = { '#files-upload': { id: 'files-upload' } };
globalThis.document = { documentElement: { getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => { attrs.set(k, v); for (const o of [...observers]) o(); } },
  querySelector: (s) => els[s] ?? null, querySelectorAll: () => [{ textContent: 'Upload' }] };
globalThis.MutationObserver = class { constructor(fn) { this.fn = () => fn([]); } observe() { observers.add(this.fn); } disconnect() { observers.delete(this.fn); } };
globalThis.addEventListener = () => {};
globalThis.location = { origin: 'https://james.example' };
globalThis.fetch = async (url) => ({ ok: true, json: async () => ({ hub: 'https://james.example' }) });
globalThis.__flashed = []; globalThis.__waiting = [];
globalThis.__opened = []; globalThis.open = (url) => globalThis.__opened.push(url);
// the browser's voice: speech recognition hears what the test says; speaking ends when the test says
globalThis.__spoken = [];
globalThis.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; this.onend = null; } };
globalThis.speechSynthesis = { speak: (u) => { globalThis.__spoken.push(u.text); globalThis.__utter = u; } };
globalThis.webkitSpeechRecognition = class { constructor() { globalThis.__rec = this; } start() { globalThis.__listening = true; } stop() { globalThis.__listening = false; this.onend?.(); } };
const hearSay = (t) => { const r = globalThis.__rec; r.onresult({ results: [[{ transcript: t }]] }); r.onend?.(); };

const rt = { settings: new m.SettingsRegistry('hub-amber-test'), actions: new m.ActionBus(), terminal: { log() {} }, toasts: [], toast: (t) => rt.toasts.push(t), can: () => true };
rt.dispatch = (spec, ctx = {}) => rt.actions.dispatch(spec, { runtime: rt, ...ctx });
globalThis.__rt = rt;
const ran = [];
const fake = (id, meta = {}) => rt.actions.register(id, (p) => ran.push([id, ...p].join(':')), { label: id, ...meta });
// James's own plugins' commands (hub-landing, Files, the banner), and one of the Dev Console's
fake('mcpshell.go', { label: 'Shell: open a page', params: true, effect: 'navigate' });
fake('mcplanding.open', { label: 'Open the landing page', effect: 'navigate' });
fake('mcpdesktop.open', { label: 'Desktop: show the desktop', effect: 'write' });
fake('mcpfiles.refresh', { label: 'Files: read the list again', effect: 'read' });
fake('mcpfiles.file-delete', { label: 'Files: delete a file', effect: 'write' });
fake('mcpfiles.tidy-finished', { label: 'Files: tidy finished uploads', effect: 'write' });
fake('builds.refresh', { label: 'Builds: read the list again', effect: 'read' });
const posted = [], cleared = [];
rt.actions.register('hubbanner.post', (_, ctx) => posted.push(JSON.parse(ctx.payload)), { label: 'post', params: true });
rt.actions.register('hubbanner.clear', (p) => cleared.push(p.join(':')), { label: 'clear', params: true });
const tick = () => new Promise((r) => setTimeout(r, 10));
const widget = () => m.renderToStaticMarkup(m.createElement(m.AmberWidget));
const res = {};

// ---- Brett's console ----
m.amberLib.register(rt);
await tick();
res.console = { actions: rt.actions.list().map((a) => a.id).filter((a) => a.startsWith('hubamber.')), panels: rt.settings.panelsIn('hub-amber').map((p) => p.id), widget: widget() };
res.slot = Object.keys(m.amberLib.slots);
res.hidden = m.amberLib.slots['hub-widgets.bar'][0].render({ shown: () => false });

// ---- James's app, Follow Amber off ----
document.documentElement.setAttribute('data-axp-hub-app', 'axhub-james-web');
await tick();
res.actions = rt.actions.list().filter((a) => a.id.startsWith('hubamber.')).map((a) => [a.id, a.meta.module]);
res.panel = rt.settings.panelsIn('hub-amber').map((p) => [p.id, p.module]);
res.offWidget = widget();
res.offShow = rt.dispatch('hubamber.show:files') && ran.length;
rt.dispatch('hubamber.hear:open my photos');
res.offHear = ran.length;
rt.dispatch('hubamber.listen');
res.offListen = !!globalThis.__listening;
res.offFeed = globalThis.__started ?? 0;

// ---- he turns it on (by voice-free tap: the widget's switch runs hubamber.on) ----
globalThis.__waiting = [{ id: 'job-1', title: 'Share the Beach album', url: 'https://james.example/#/approvals/job-1' }];
rt.dispatch('hubamber.on');
await tick();
res.onWidget = widget();
res.hub = globalThis.__hub;
res.posted = posted.map((p) => [p.id, p.kind, p.title, p.fix]);
rt.dispatch('hubbanner.fix-sim'); rt.dispatch('hubamber.approval:job-1');
res.openedApproval = globalThis.__opened;
globalThis.__utter?.onend?.();
// Amber names one of his screens: it opens, highlighted
ran.length = 0;
rt.dispatch('hubamber.show:files:#files-upload');
rt.dispatch('hubamber.show', { payload: { say: 'Here are your photos.' } });
rt.dispatch('hubamber.show:Photos');
rt.dispatch('hubamber.show:screen:desktop');
rt.dispatch('hubamber.show:builds');
res.shown = [...ran]; res.flashed = globalThis.__flashed;
// he talks: the mic listens, what he says runs
ran.length = 0;
rt.dispatch('hubamber.listen');
res.listening = { on: globalThis.__listening, widget: widget() };
hearSay('Hey Amber, open my videos please');
hearSay('show me the landing page');
rt.dispatch('hubamber.listen'); hearSay('tidy finished uploads');
rt.dispatch('hubamber.listen'); hearSay('delete a file');
rt.dispatch('hubamber.listen'); hearSay('builds read the list again');
rt.dispatch('hubamber.listen'); hearSay('do a backflip');
res.heard = [...ran];
res.spoken = globalThis.__spoken.slice(-6);
res.talking = widget();
globalThis.__utter?.onend?.();
res.idle = widget();
// the approval is decided on the hub: it comes off his banner
globalThis.__feed([]);
res.cleared = [...cleared];
// off by voice: everything stops
cleared.length = 0;
globalThis.__feed([{ id: 'job-2', title: 'Rename an album', url: 'https://james.example/#/approvals/job-2' }]);
rt.dispatch('hubamber.hear:stop following');
res.off = { saved: rt.settings.get('axf.hub-amber.on'), widget: widget(), stopped: globalThis.__stopped ?? 0, cleared: [...cleared] };
ran.length = 0; rt.dispatch('hubamber.show:files');
res.offAgain = ran.length;
res.settingsMarkup = m.renderToStaticMarkup(m.createElement(m.HubAmberSettings));
const c = m.core;
const cmds = rt.actions.list();
res.pure = {
  screens: ['files', 'Photos', 'open my settings', 'screen:chatgpt', 'pictures', 'nothing'].map((t) => c.screenOf(t)?.id ?? null),
  hear: ['follow amber', 'turn off follow amber', 'never mind', 'go to desktop', 'read the list again'].map((t) => { const h = c.hear(t, cmds); return h.kind + ':' + (h.on ?? h.screen?.id ?? h.id ?? ''); }),
  may: ['mcpfiles.refresh', 'mcpfiles.file-delete', 'mcpshare.off', 'mcplanding.reset', 'hubbanner.post', 'hubamber.on', 'builds.refresh', 'mcpchatgpt.disconnect'].map((id) => c.voiceMayRun(id, {})),
};
console.log(JSON.stringify(res));
process.exit(0);
"""
_d = subprocess.run(["node", "--input-type=module", "-e", _harness], capture_output=True, text=True, cwd=CONSOLE, timeout=300)
check(_d.returncode == 0, "amber.tsx runs over the framework's settings registry and command bus" + ("" if _d.returncode == 0 else f": {_d.stderr[-1500:]}"))
r = json.loads(_d.stdout)

check(r["console"] == {"actions": [], "panels": [], "widget": ""}, "in Brett's console it registers no command and no settings and draws nothing")
check(r["slot"] == ["hub-widgets.bar"] and r["hidden"] is None, "its only contribution is its widget in James's widgets bar, and it draws nothing there when he switched it off")
CMDS = sorted(["hubamber.on", "hubamber.off", "hubamber.toggle", "hubamber.hub-widget", "hubamber.listen", "hubamber.stop", "hubamber.hear", "hubamber.show", "hubamber.approval", "hubamber.speak"])
check(sorted(a for a, _ in r["actions"]) == CMDS and all(mod == manifest["id"] for _, mod in r["actions"]), "in James's app everything is a command of this plugin: " + ", ".join(CMDS))
check(r["panel"] == [["hub-amber.settings", manifest["id"]]], "and its settings section is there for his Follow Amber tab")
check("Follow Amber off" in r["offWidget"] and 'data-on="0"' in r["offWidget"] and 'id="hubamber-mic"' in r["offWidget"] and 'data-disabled="1"' in r["offWidget"],
      "off: the widget shows the switch off and the mic greyed out")
check(r["offShow"] == 0 and r["offHear"] == 0 and r["offListen"] is False and r["offFeed"] == 0, "off: nothing Amber names opens, nothing said runs, the mic doesn't listen, no approvals are read")
check("Amber is talking" in r["onWidget"] and 'data-on="1"' in r["onWidget"] and 'data-disabled' not in r["onWidget"],
      "on: the switch is on and the mic is live; Amber is talking (she says what waits for his OK)")
check(r["hub"] == "https://james.example", "the approvals are read from his own hub (the hub his page's wall is), never Brett's")
check(r["posted"] == [["hub-amber.approval.job-1", "needs", "Share the Beach album", "hubamber.approval:job-1"]], "what waits for his OK pops up in his banner with an Open button")
check(r["openedApproval"] == ["https://james.example/#/approvals/job-1"], "Open takes him to the hub's own page, where only his tap decides")
check(r["shown"] == ["mcpshell.go:files", "mcpshell.go:photos", "mcpdesktop.open"] and r["flashed"] == [{"id": "files-upload"}],
      "with Follow Amber on, Amber naming one of his screens opens it in his app (and highlights what she named); a screen that isn't his opens nothing")
check(r["listening"]["on"] is True and "Amber is listening" in r["listening"]["widget"] and 'aria-pressed="true"' in r["listening"]["widget"], "the mic listens, and the widget shows Amber is listening")
check(r["heard"] == ["mcpshell.go:videos", "mcplanding.open", "mcpfiles.tidy-finished"],
      "a spoken command runs: it opens his screens and runs his own commands; a delete and a Dev Console command are never run by voice")
check("Opening Videos." in r["spoken"] and any(s.startswith("I didn't get") for s in r["spoken"]) and "Amber is talking" in r["talking"] and "Following Amber" in r["idle"],
      "Amber answers out loud, the widget shows when she is talking, then goes back to following")
check(r["cleared"] == ["hub-amber.approval.job-1"], "an approval decided on the hub comes off his banner")
o = r["off"]
check(o["saved"] is None and "Follow Amber off" in o["widget"] and o["stopped"] >= 1 and o["cleared"] == ["hub-amber.approval.job-2"] and r["offAgain"] == 0,
      "\"stop following\" turns it off: the feed stops, its banner items go, and nothing Amber names opens")
check(r["settingsMarkup"].count("<x-switch") == 2 and 'id="hubamber-talk"' in r["settingsMarkup"] and "Files, Photos, Videos" in r["settingsMarkup"],
      "his Follow Amber settings: the switch, Amber talks back, Talk to Amber, and the screens she can open")
pu = r["pure"]
check(pu["screens"] == ["files", "photos", "settings", "chatgpt", "photos", None], "his screens are found by name, label or everyday words")
check(pu["hear"] == ["follow:true", "follow:false", "stop:", "screen:desktop", "command:mcpfiles.refresh"], "spoken lines: the switch, stop, a screen, one of his commands")
check(pu["may"] == [True, False, False, False, False, False, False, False], "by voice: only his own commands, never one that deletes, resets, switches off or disconnects, never the Dev Console's")

print("uninstall leaves nothing behind")
_u = subprocess.run(["node", str(REPO / "framework" / "cli" / "plugin-lifecycle.mjs"), "check", "hub-amber"], capture_output=True, text=True, cwd=REPO, timeout=120)
check(_u.returncode == 0, "plugin-lifecycle check passes" + ("" if _u.returncode == 0 else f": {(_u.stdout + _u.stderr)[-600:]}"))
_un = subprocess.run(["node", str(HERE / "uninstall.mjs"), "--all", "--dry-run", "--json"], capture_output=True, text=True, cwd=REPO, timeout=300)
_o = json.loads(_un.stdout.strip().splitlines()[-1]) if _un.returncode == 0 and _un.stdout.strip() else {}
check(_o.get("ok") is True and any("would delete apps/console-web/plugins/hub-amber/" in line for line in _o.get("log", [])),
      "uninstalling would take its whole folder (its widget, commands, menu entry, help and settings)" + ("" if _o else f": {(_un.stdout + _un.stderr)[-400:]}"))
check(_o.get("stale") == [], "and would leave no stale reference behind anywhere" + (f": {_o.get('stale')}" if _o.get("stale") else ""))
check(web.count("rt.actions.register(") == web.count("...m });") == 10 and "module: MODULE, render" in web, "every command and the settings section carry the plugin as their module, so turning it off takes them out")

print(f"hub-amber test.py: {ok} checks passed")
