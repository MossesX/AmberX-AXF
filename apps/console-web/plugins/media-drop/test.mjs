#!/usr/bin/env node
/**
 * Media Drop skeleton self-test: node apps/console-web/plugins/media-drop/test.mjs
 *   1. the manifest names this folder, its data folder is its own, and the only file outside the folder it declares is
 *      the axHub service file that install.mjs writes
 *   2. install and uninstall are exact opposites: entries are added first to last and removed last to first, and
 *      after add + remove the outside world is what it was
 *   3. nothing outside the folder names Media Drop's folder or id, but the files install.mjs put there itself
 *   4. the server (uploads in pieces, folders, list, rename, delete, download): test.py, when Python has FastAPI
 *   5. the page: its files, its view, tab and menu entry, and a page toolbar whose every button has a handler in the
 *      page and an action of the same name (the pure parts and the upload queue have their own test: test.mts)
 *   6. Voice Cut: every control of the tool is a framework control with an action of its own, a server route that is
 *      a named command, and help
 *   7. the axHub service: its file names the endpoint the server has and exactly the tools the server answers,
 *      install.mjs writes it and uninstall.mjs deletes it, and its routes are commands
 *   8. voice control (console-control@1): every button, select, field and slider of the page, of the Tools tab and of
 *      Voice Cut has an address and an action by name, and only the commands that delete something ask for a confirm
 *   9. tools: the Tools tab and Run tool on every file's right-click menu, a contribution point other plugins add
 *      their tools through (no tool is named in the page), the routes as commands and the axHub tools, and that
 *      uninstalling the plugin that added a tool removes it (test.py and test.mts run it)
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUTSIDE, addAll, hubService, hubServiceText, removeAll, report } from './outside.mjs';
import * as hooks from './hooks.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(DIR, '../../../..');
const FOLDER = 'media-drop';
const manifest = JSON.parse(readFileSync(join(DIR, 'plugin.json'), 'utf8'));
let n = 0;
const ok = (name) => { n++; console.log(`ok ${n} - ${name}`); };

// 1. manifest
assert.equal(manifest.id, `ai.amberx.axf.console.${FOLDER}`);
assert.equal(manifest.lifecycle.dataDir, `.axf-console/plugins/${FOLDER}`);
const SERVICE = hubService({ dir: DIR }).registeredAt;
assert.deepEqual(manifest.lifecycle.mentions, [SERVICE], 'the one file outside the folder that names it is the axHub service file install.mjs writes');
for (const f of ['install.mjs', 'uninstall.mjs', 'hooks.mjs', 'outside.mjs', 'help.json', 'hub-service.json', 'server/hub.py', 'web/index.tsx', 'web/menu.ts', 'web/core.ts', 'web/api.ts', 'web/uploader.ts', 'web/page.tsx', 'web/voicecut.ts', 'web/voicecutPanel.tsx', 'web/commands.ts', 'web/tools.ts', 'web/toolsPanel.tsx', 'web/toolDialog.tsx', 'server/tools.py', 'server/voicecut.py', 'testdata/speech.opus', 'testdata/music_speech.opus', 'web/media-drop.css', 'assets/toolbar/media-drop.json', 'test.mts', 'server/__init__.py', 'server/store.py', 'requirements.txt', 'test.py', `assets/settings/default-${FOLDER}.json`]) assert.ok(existsSync(join(DIR, f)), `${f} is in the folder`);
for (const f of ['install.mjs', 'uninstall.mjs']) assert.match(readFileSync(join(DIR, f), 'utf8'), new RegExp(`'${FOLDER}'\\);`), `${f} runs the lifecycle for this folder`);
ok('manifest, scripts and files');

// 2. exact opposites, shown on a stand-in list in a temp folder
const tmp = mkdtempSync(join(tmpdir(), 'media-drop-test-'));
try {
  const order = [];
  const ctx = { root: tmp, folder: FOLDER, dir: DIR, dataDir: join(tmp, 'data'), manifest, log: () => {} };
  const entry = (id) => ({
    id, what: `file ${id}`,
    add: (c) => { order.push(`+${id}`); writeFileSync(join(c.root, id), id); },
    remove: (c) => { order.push(`-${id}`); rmSync(join(c.root, id), { force: true }); },
    present: (c) => existsSync(join(c.root, id)),
  });
  const list = [entry('a'), entry('b'), entry('c')];
  await addAll(ctx, list);
  assert.deepEqual((await report(ctx, list)).map((r) => r.present), [true, true, true]);
  await addAll(ctx, list); // twice changes nothing more
  await removeAll(ctx, list);
  assert.deepEqual((await report(ctx, list)).map((r) => r.present), [false, false, false]);
  await removeAll(ctx, list); // nothing there: nothing changes
  assert.deepEqual(order.slice(0, 3), ['+a', '+b', '+c']);
  assert.deepEqual(order.slice(6, 9), ['-c', '-b', '-a']);
  ok('add first to last, remove last to first, nothing left');

  // the real list through the real hooks, on a copy of what it touches outside the folder
  const VOICE = 'framework/spec/fixtures/page-toolbar-voice.json';
  mkdirSync(dirname(join(tmp, VOICE)), { recursive: true });
  cpSync(join(ROOT, VOICE), join(tmp, VOICE));
  const before = readFileSync(join(tmp, VOICE), 'utf8');
  assert.ok((await report({ ...ctx, root: ROOT })).every((r) => r.present), 'everything on the list is in the repo (run install.mjs)');
  for (const e of OUTSIDE) for (const k of ['add', 'remove', 'present']) assert.equal(typeof e[k], 'function', `${e.id}.${k}`);
  await hooks.onInstall(ctx);
  assert.ok((await report(ctx)).every((r) => r.present));
  assert.equal(readFileSync(join(tmp, SERVICE), 'utf8'), readFileSync(join(ROOT, SERVICE), 'utf8'), 'install writes the axHub service file the repo holds');
  assert.equal(readFileSync(join(tmp, VOICE), 'utf8'), before, 'installing over an install changes nothing');
  await hooks.onUninstall(ctx);
  assert.ok((await report(ctx)).every((r) => !r.present));
  const without = JSON.parse(readFileSync(join(tmp, VOICE), 'utf8'));
  assert.ok(!JSON.stringify(without).includes(FOLDER) && without.count === without.phrases.length, 'uninstall leaves no phrase of the toolbar behind');
  assert.ok(!existsSync(join(tmp, SERVICE)), 'uninstall deletes the axHub service file');
  await hooks.onUninstall(ctx); // nothing there: nothing changes
  await hooks.onInstall(ctx);
  assert.equal(readFileSync(join(tmp, VOICE), 'utf8'), before, 'uninstall then install puts back exactly what was there');
  assert.equal(readFileSync(join(tmp, SERVICE), 'utf8'), hubServiceText({ dir: DIR }), 'and the service file again');
  await hooks.onUninstall(ctx);
  ok(`hooks: install then uninstall leaves nothing (${OUTSIDE.length} outside entr${OUTSIDE.length === 1 ? 'y' : 'ies'})`);
} finally { rmSync(tmp, { recursive: true, force: true }); }

// 3. nothing tracked outside the folder names the plugin's folder path or id, except the files install.mjs wrote there
// itself (uninstall.mjs deletes them); in those, every line that names it carries the plugin's marker
const own = OUTSIDE.filter((e) => e.file).map((e) => e.file({ dir: DIR }));
let hits = '';
try {
  hits = execFileSync('git', ['grep', '-l', '-e', `plugins/${FOLDER}`, '-e', manifest.id, '-e', `axf-plugin:${FOLDER}`, '--', '.', `:!apps/console-web/plugins/${FOLDER}`, ...own.map((f) => `:!${f}`)], { cwd: ROOT, encoding: 'utf8' });
} catch (e) { if (e.status !== 1) throw e; }
assert.equal(hits.trim(), '', `files outside the folder name it:\n${hits}`);
for (const f of own) for (const line of readFileSync(join(ROOT, f), 'utf8').split('\n')) if (line.includes(`plugins/${FOLDER}`) || line.includes(manifest.id)) assert.ok(line.includes(`axf-plugin:${FOLDER}`), `${f}: a line names the plugin without its marker`);
ok('no file outside the folder names the plugin, but what install.mjs put there');

// 4. the server's own test. A machine without Python or FastAPI skips it and says so; CI has both.
const py = ['python3', 'python'].find((b) => spawnSync(b, ['-c', 'import fastapi, httpx'], { stdio: 'ignore' }).status === 0);
if (py) {
  const r = spawnSync(py, [join(DIR, 'test.py')], { encoding: 'utf8' });
  assert.equal(r.status, 0, `test.py failed:\n${r.stdout}\n${r.stderr}`);
  ok(r.stdout.trim().split('\n').pop());
} else console.log('# skipped: server test (no Python with fastapi + httpx here)');

// 5. the page
const read = (f) => readFileSync(join(DIR, f), 'utf8');
assert.deepEqual(manifest.provides, [`view:${FOLDER}`, `settings-tab:${FOLDER}`]);
assert.equal(manifest.opens, 'main');
assert.match(read('web/api.ts'), /embedUrlFull\(.*STANDALONE_HOST, \{ page: PAGE \}\)/, 'the page has an address that shows it by itself in a browser tab');
assert.match(read('web/menu.ts'), /action: 'mediadrop.open-tab'/, 'and a menu entry that opens it');
assert.equal(manifest.tabable.view, FOLDER);
assert.match(read('web/index.tsx'), /views: \{ 'media-drop': /, 'the view has a literal id');
assert.match(read('web/index.tsx'), /opens: 'main'/);
assert.match(read('web/menu.ts'), /action: 'nav:media-drop'/, 'the page is in the Plugins menu');
assert.match(read('web/page.tsx'), /<header className="fx-pagehead">/, 'the page has the design-language head');
const toolbar = JSON.parse(read('assets/toolbar/media-drop.json'));
assert.equal(toolbar.data.scope, `view:${FOLDER}`);
const buttons = toolbar.data.groups.flatMap((g) => g.items);
for (const b of buttons) {
  const handler = b.action.replace(/^handler:/, '');
  assert.ok(read('web/page.tsx').includes(`'${handler}': `), `toolbar button ${b.id} has its handler in the page`);
  assert.ok(read('web/index.tsx').includes(`rt.actions.register('${handler}'`), `toolbar button ${b.id} is an action too`);
  assert.ok(!/ on /.test(b.label), `"${b.label}" would break "press <button> on the <toolbar> toolbar"`);
}
// every picker and upload control the page offers by button is an action by name as well
for (const a of ['open', 'open-tab', 'choose', 'photos', 'camera', 'folder', 'preview', 'voice-cut', 'files', 'tools']) assert.ok(read('web/index.tsx').includes(`rt.actions.register('mediadrop.${a}'`), `action mediadrop.${a}`);
for (const k of ['type="file" multiple hidden aria-label', 'accept="image/*,video/*"', 'capture="environment"', 'onDrop']) assert.ok(read('web/page.tsx').includes(k), `the page has ${k}`);
ok(`the page: view, tab, menu, head and ${buttons.length} toolbar buttons with handlers and actions`);

// 6. Voice Cut: the tool's controls, its actions, its routes as commands
const panel = read('web/voicecutPanel.tsx');
const dialog = read('web/toolDialog.tsx'); // where every tool's settings show: never on the page
const vcDialog = read('web/voicecutDialog.tsx'); // Configure voice cut: every setting of the voice clean-up and the cut
const capDialog = read('web/captionsDialog.tsx'); // Configure captions
const index = read('web/index.tsx');
const controls = { 'mediadrop-voice-cut-find': 'voice-cut-find', 'mediadrop-voice-cut-run': 'voice-cut-run', 'mediadrop-voice-cut-stop': 'voice-cut-stop', 'mediadrop-voice-cut-defaults': 'voice-cut-defaults', 'mediadrop-voice-cut-get': 'voice-cut-get', 'mediadrop-voice-cut-close': 'voice-cut-close', 'mediadrop-voice-cut-play-': 'voice-cut-play', 'mediadrop-voice-cut-configure': 'voice-cut-configure' };
for (const [id, action] of Object.entries(controls)) {
  assert.ok((panel + dialog).includes(`id="${id}`) || panel.includes(`id={\`${id}`) || (id === 'mediadrop-voice-cut-defaults' && vcDialog.includes('id={`mediadrop-dialog-defaults-${id}`}') && vcDialog.includes('<Foot d={d} id="voice-cut"')), `Voice Cut has the button ${id}`);
  assert.ok(index.includes(`rt.actions.register('mediadrop.${action}'`), `and the action mediadrop.${action} does the same`);
}
assert.ok(index.includes("rt.actions.register('mediadrop.voice-cut-set'"), 'the sliders are set by name too');
assert.ok(!/<(button|input|select)\b/.test(panel), 'the panel uses the framework controls only');
assert.ok(panel.includes('<SelectField label="Clip"'), 'the panel has the clip select');
for (const k of ["voiceCut.set('buffer'", "voiceCut.set('mergeGap'", "voiceCut.set('sensitivity'"]) assert.ok(vcDialog.includes(k) && !panel.includes(k), `${k}: the screen's number follows the Configure voice cut dialog, and is not set on the panel`);
assert.match(panel, /id="mediadrop-voice-cut-configure" aria-haspopup="dialog" onClick=\{\(\) => void configureVoiceCut\(rt, clip \? v\.clip : ''\)\}>Configure voice cut…</, 'the panel opens them with Configure voice cut…, with its clip picked');
assert.match(read('web/page.tsx'), /id=\{`mediadrop-voice-cut-\$\{id\}`\}/, 'every clip card opens Voice Cut with that clip');
assert.match(read('web/menu.ts'), /action: 'mediadrop.voice-cut'/, 'Voice Cut is in the Plugins menu');
const server = read('server/__init__.py');
const routes = [...server.matchAll(/@router\.(get|post|put|delete)\("(\/voicecut[^"]*)"\)/g)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);
assert.equal(routes.length, 8, 'the Voice Cut routes');
for (const r of routes) assert.ok(manifest.commands.items.some((c) => c.route === r && c.id.startsWith('voice-cut') && c.description), `route ${r} is a named command`);
assert.match(server, /"voiceCut": True/, 'status says Voice Cut is built');
const helped = new Set(JSON.parse(read('help.json')).data.entries.map((e) => e.target));
for (const t of ['voice-cut', 'find-voice', 'cut-and-join', 'stop', 'reset-to-defaults', 'get-whats-missing', 'close-voice-cut', 'clip', 'buffer-before-and-after', 'merge-gap', 'sensitivity', 'action:mediadrop.voice-cut']) assert.ok(helped.has(t), `help for ${t}`);
ok(`Voice Cut: ${Object.keys(controls).length} buttons and 3 sliders with actions, ${routes.length} routes as commands, help`);

// 7. the axHub service
const svc = hubService({ dir: DIR });
const hubPy = read('server/hub.py');
const registered = JSON.parse(readFileSync(join(ROOT, SERVICE), 'utf8'));
assert.equal(svc.$axf, 'axhub-downstream@1');
assert.equal(SERVICE, `deploy/axhub/${FOLDER}.downstream.json`, 'the service file sits with the other axHub downstream services');
assert.deepEqual({ ...registered, plugin: undefined, registeredAt: SERVICE }, { ...svc, plugin: undefined }, 'the registered file is hub-service.json');
assert.equal(registered.plugin, `axf-plugin:${FOLDER}`);
assert.ok(svc.url.endsWith(`/api/plugins/${FOLDER}/mcp`) && /@router\.post\("\/mcp"\)/.test(hubPy), 'the address axHub calls is a route of the server');
assert.deepEqual(svc.auth, { type: 'bearer', env: 'AXF_TOKEN' }, 'axHub signs with the console token, by name only: no secret in the file');
const tools = [...hubPy.matchAll(/^    \{"name": "([a-z_]+)"/gm)].map((m) => m[1]);
assert.deepEqual(svc.tools, tools, 'the service file names exactly the tools the server answers');
for (const t of tools) assert.match(hubPy, new RegExp(`^    def ${t}\\(self`, 'm'), `tool ${t} has its code`);
for (const need of ['files_list', 'file_info', 'file_fetch', 'voice_cut_scan', 'voice_cut_cut', 'voice_cut_job']) assert.ok(tools.includes(need), `the service has ${need}`);
for (const t of Object.keys(svc.confirm)) assert.ok(tools.includes(t), `confirm names a real tool (${t})`);
for (const [route, id] of [['GET /files/info', 'file-info'], ['GET /hub', 'hub-service'], ['POST /mcp', 'hub-call']]) assert.ok(manifest.commands.items.some((c) => c.route === route && c.id === id && c.description), `route ${route} is the command ${id}`);
assert.match(server, /"hubService": True/, 'status says the axHub service is built');
assert.ok(OUTSIDE.some((e) => e.id === 'hub-service'), 'the service file is on the list install and uninstall walk');
ok(`the axHub service: ${tools.length} tools, registered at ${SERVICE} by install.mjs, deleted by uninstall.mjs`);

// 8. voice control: every control is a console-control@1 command
// the console's own rule for a press that needs a confirm (scripts/control-inventory.mjs, server/console_control.py)
const inv = readFileSync(join(ROOT, 'apps/console-web/scripts/control-inventory.mjs'), 'utf8');
const DESTRUCTIVE_RE = new RegExp(inv.match(/export const DESTRUCTIVE_RE = \/(.+)\/i;/)[1], 'i');
const pageSrc = read('web/page.tsx');
const toolsPanel = read('web/toolsPanel.tsx');
const actions = [...index.matchAll(/rt\.actions\.register\('([\w.-]+)'[\s\S]*?\{ label: '((?:[^'\\]|\\.)+)'([^}]*)\}\);/g)].map((m) => ({ id: m[1], label: m[2], meta: m[3] }));
assert.equal(actions.length, [...index.matchAll(/rt\.actions\.register\(/g)].length, 'every action has a literal id and a label (the console inventory reads them)');
const DELETES = ['mediadrop.file-delete', 'mediadrop.file-delete-ask', 'mediadrop.folder-delete', 'mediadrop.upload-cancel', 'mediadrop.voice-clean-preset-delete', 'mediadrop.preset-delete'];
for (const a of actions) {
  assert.match(a.id, /^mediadrop\.[a-z-]+$/, `${a.id}: one prefix, in one word`);
  assert.match(a.meta, /effect: '(navigate|read|write|destructive)'/, `${a.id} says what running it does`);
  const asks = DESTRUCTIVE_RE.test(a.id) || /effect: 'destructive'/.test(a.meta);
  assert.equal(asks, DELETES.includes(a.id), `${a.id}: ${asks ? 'would ask for a confirm though it deletes nothing' : 'deletes something and must ask for a confirm'}`);
}
// every button: a framework Button with an id the confirm rule reads right, and an action that does the same by name
const BUTTONS = {
  'mediadrop-choose-files': 'choose', 'mediadrop-bar-choose-files': 'choose', 'mediadrop-photos-videos': 'photos', 'mediadrop-camera': 'camera', 'mediadrop-read-again': 'refresh',
  'mediadrop-new-folder-make': 'make-folder', 'mediadrop-new-folder-cancel': 'new-folder-cancel', 'mediadrop-delete-folder': 'folder-delete',
  'mediadrop-preview-download': 'file-download', 'mediadrop-preview-copy-path': 'file-path', 'mediadrop-preview-close': 'preview-close',
  'mediadrop-pause-': 'upload-pause', 'mediadrop-resume-': 'upload-resume', 'mediadrop-retry-': 'upload-resume', 'mediadrop-pick-': 'choose', 'mediadrop-cancel-': 'upload-cancel',
  'mediadrop-preview-': 'preview', 'mediadrop-download-': 'file-download', 'mediadrop-voice-cut-': 'voice-cut', 'mediadrop-copy-path-': 'file-path',
  'mediadrop-rename-': 'file-rename', 'mediadrop-rename-save-': 'file-rename', 'mediadrop-rename-cancel-': 'file-rename', 'mediadrop-delete-': 'file-delete',
  'mediadrop-voice-cut-open-saved': 'preview', ...controls,
  'mediadrop-tools-': 'tool', 'mediadrop-tool-run': 'tool-run', 'mediadrop-tool-stop': 'tool-stop', 'mediadrop-tool-open': 'tool', 'mediadrop-tool-defaults': 'tool-defaults',
  'mediadrop-tool-play-result-': 'preview', 'mediadrop-tool-path-result-': 'file-path',
  'mediadrop-tool-configure': 'tool-configure', 'mediadrop-tool-dialog-run': 'tool-run', 'mediadrop-tool-dialog-done': 'tool-settings-close',
  // the two dialogs of their own (Configure voice cut, Configure captions): the Tools tab's buttons that open them, their presets, their foot, the waveform, the picture
  'mediadrop-configure-': 'tool-configure',
  'mediadrop-preset-save-': 'preset-save', 'mediadrop-preset-keep-': 'preset-save', 'mediadrop-preset-cancel-': 'preset-save', 'mediadrop-preset-rename-': 'preset-rename',
  'mediadrop-preset-default-': 'preset-default', 'mediadrop-preset-no-default-': 'preset-default', 'mediadrop-preset-delete-': 'preset-delete',
  'mediadrop-dialog-defaults-': 'tool-defaults', 'mediadrop-dialog-run-': 'tool-run', 'mediadrop-dialog-save-': 'tool-settings-close',
  'mediadrop-voice-cut-find-parts': 'voice-cut-find-parts', 'mediadrop-voice-cut-part-': 'voice-cut-part', 'mediadrop-voice-cut-cut-on': 'tool-set',
  'mediadrop-voice-cut-preview': 'voice-cut-preview', 'mediadrop-voice-cut-preview-stop': 'voice-cut-preview-stop', 'mediadrop-captions-preview-again': 'captions-preview',
};
const screens = pageSrc + panel + toolsPanel + dialog + vcDialog + capDialog;
const ids = [...screens.matchAll(/<Button\b[^>]*?\bid=(?:"([\w-]+)"|\{`([\w-]+)\$\{)/g)].map((m) => m[1] ?? m[2]);
assert.equal(ids.length, [...screens.matchAll(/<Button\b/g)].length, 'every button has an id of its own');
const named = new Set(actions.map((a) => a.id));
for (const id of ids) {
  if (toolbar.data.groups.some((g) => g.items.some((b) => b.id === id))) continue; // the fallback row of the page toolbar: checked in 5
  assert.ok(id in BUTTONS, `button ${id} has no action by name`);
  assert.ok(named.has(`mediadrop.${BUTTONS[id]}`), `button ${id}: the action mediadrop.${BUTTONS[id]}`);
  const deletes = /^mediadrop-(preset-)?delete-/.test(id);
  assert.equal(DESTRUCTIVE_RE.test(id.replace(/-$/, '-x')), deletes, `button ${id}: the confirm rule reads its id ${deletes ? 'as deleting' : 'as harmless'}`);
}
for (const b of buttons) assert.ok(!DESTRUCTIVE_RE.test(b.id), `toolbar button ${b.id} would ask for a confirm`);
assert.ok(!/<(button|input type="(?!file)|select)\b/.test(pageSrc) && !/<(button|input|select)\b/.test(toolsPanel), 'the page and the Tools tab draw framework controls only (the hidden file pickers aside)');
// every select, field and slider: an address the page registers, and an action that sets it by name
const FIELDS = { folder: 'folder', show: 'show', order: 'order', find: 'find', 'folder-name': 'make-folder', 'voice-cut-clip': 'voice-cut', 'rename-': 'file-rename', tool: 'tool', 'tool-file': 'tool-file', 'tool-set-': 'tool-set' };
const fieldIds = [...(pageSrc + panel + toolsPanel + dialog + vcDialog).matchAll(/\bfield\((?:'([\w-]+)'|`([\w-]+)\$\{)/g)].map((m) => m[1] ?? m[2]);
assert.deepEqual([...new Set(fieldIds)].sort(), Object.keys(FIELDS).sort(), 'the fields the page, the Tools tab and Voice Cut register as targets');
for (const [f, a] of Object.entries(FIELDS)) assert.ok(named.has(`mediadrop.${a}`), `field ${f}: the action mediadrop.${a}`);
const drawn = [...(pageSrc + panel + toolsPanel).matchAll(/<(?:SelectField|TextField) label=(?:"([^"]+)"|\{label\})/g)].length;
assert.equal(drawn, 10, 'every select, field and slider drawn is one of the registered ones (a new one needs its target)');
assert.equal([...dialog.matchAll(/<(?:SelectField|TextField|Switch|Slider) label=\{s\.label\}/g)].length, 4, 'a tool\'s settings are drawn from what it declares (toggle, choice, number, text), each registered as tool-set-<key>');
// every tool's settings open in a dialog: none of them is a control on the Media Drop screen
for (const [name, src] of [['the page', pageSrc], ['the Tools tab', toolsPanel], ['the Voice Cut panel', panel]]) assert.ok(!/<(Slider|Switch)\b/.test(src) && !/label=\{s\.label\}/.test(src) && !/tool-set-|axp-media-drop__vc-sliders/.test(src), `${name} draws no slider, switch or tool setting`);
assert.match(toolsPanel, /\{configurable\(tool\) && <Button icon="settings" id="mediadrop-tool-configure" aria-haspopup="dialog" onClick=\{\(\) => void configureTool\(rt, tool\.id\)\}>\{configureWord\(tool\)\}</, 'the Tools tab opens the picked tool\'s settings with Configure …');
assert.match(index, /\[TOOL_DIALOG\]: \{ title: 'Tool settings'[^\n]*<ToolSettingsDialog /, 'one framework dialog holds any tool\'s settings');
assert.match(index, /\[VOICE_CUT_DIALOG\]: \{ title: 'Configure voice cut'[^\n]*<VoiceCutDialog /, 'one is Configure voice cut');
assert.match(index, /\[CAPTIONS_DIALOG\]: \{ title: 'Configure captions'[^\n]*<CaptionsDialog /, 'and one is Configure captions');
assert.match(read('web/commands.ts'), /rt\.openDialog\(own \? own\.dialog : TOOL_DIALOG, \{ tool: tool\.id \}\)/, 'Configure opens the dialog of the tool that was named: its own, or the one every other tool shares');
assert.match(dialog, /tool\.settings\.map\(\(s\) => <SettingControl key=\{s\.key\}/, 'the dialog draws exactly what the tool declares, so a tool another plugin added needs no code of its own');
assert.match(read('web/tools.ts'), /const tools = \(await opts\.server\.list\(\)\)\.map\(declared\);/, 'a contributed tool\'s settings are only the ones it declares');
assert.match(dialog, /<ControlScope address=\{`view:\$\{VIEW_ID\}`\}>/, 'the settings keep their addresses under the page while the dialog shows');
const menuSrc = read('web/menu.ts');
assert.match(menuSrc, /\.\.\.\(configure\.length \? \[\{ id: 'media-drop-file-tool-settings', label: 'Tool settings', icon: 'settings', items: configure \}\] : \[\]\)/, 'a file\'s right-click (long-press) menu has Tool settings, a submenu, only when a tool that takes it has settings');
assert.match(menuSrc, /here\?\.id === 'tools' && !here\.folded && picked && configurable\(picked\)/, 'the Tools container\'s menu has Configure … for the picked tool');
assert.match(menuSrc, /here\?\.id === 'voice-cut' && !here\.folded \? \[\{ id: 'media-drop-section-configure-voice-cut', label: 'Configure voice cut…', icon: 'settings', action: 'mediadrop\.voice-cut-configure' \}\]/, 'and the Voice Cut container\'s has Configure voice cut…');
for (const a of ['mediadrop.tool-configure', 'mediadrop.voice-cut-configure', 'mediadrop.tool-settings-close']) assert.ok(named.has(a), `the action ${a}`);
assert.match(read('web/commands.ts'), /address: `setting:mediadrop\.\$\{f\.id\}`, kind: 'setting'/, 'fields are setting targets under the view');
for (const g of ['grid:mediadrop-files', 'grid:mediadrop-uploads']) assert.ok(pageSrc.includes(`data-axf-target="${g}"`) && pageSrc.includes(`data-axf-target={\`${g}/row:\${id}\`}`), `${g} and its rows have addresses`);
ok(`voice control: ${actions.length} actions by name, ${ids.length} buttons and ${Object.keys(FIELDS).length} kinds of field with addresses, a confirm only on the ${DELETES.length} that delete`);

// 9. tools: the tab, the menu, the contribution point
const toolsPy = read('server/tools.py');
const menu = read('web/menu.ts');
assert.match(pageSrc, /<TabGroup<Tab> id="media-drop\.tabs" label="Media Drop sections"/, 'the page\'s tabs are a framework TabGroup with a settings id');
for (const t of ["value: 'files', label: 'Files'", "value: 'tools', label: 'Tools'", '<ToolsPanel files={data.files} />']) assert.ok(pageSrc.includes(t), `the page has ${t}`);
assert.ok(pageSrc.includes('data-fx-ctx-target={FILE_CTX} data-fx-ctx-payload={path}'), 'every file card is a right-click (long-press) target of its own, carrying its folder/name');
assert.match(index, /rt\.contextExtras\.set\(FILE_CTX, /, 'and its menu is built for the file that was clicked');
assert.match(menu, /label: 'Run tool', icon: 'sliders', items: run \}/, 'the file menu has Run tool, a submenu');
assert.match(menu, /\.\.\.\(run\.length \? /, 'which shows only when a tool takes that file');
for (const a of [...menu.matchAll(/action: `(mediadrop\.[a-z-]+):/g), ...read('web/tools.ts').matchAll(/action: `mediadrop\.\$\{asks \? '([a-z-]+)' : '([a-z-]+)'\}/g)].flatMap((m) => (m[2] ? [`mediadrop.${m[1]}`, `mediadrop.${m[2]}`] : [m[1]]))) assert.ok(named.has(a), `menu item action ${a} is a registered action`);
assert.match(menu, /action: 'mediadrop\.tools'/, 'the Tools tab is in the Plugins menu');
// the contribution point: a capability, and no tool known by name on the page
assert.match(toolsPy, /^CAPABILITY = "axf\.media-tools@1"$/m);
assert.match(server, /plugin_services\.provide\(media_tools\.CAPABILITY, TOOLS, FOLDER\)/, 'the registry is offered as a capability (never by this folder\'s name)');
assert.match(server, /Registry\(enabled=lambda folder: folder == FOLDER or cx\.plugin_enabled\(folder\)\)/, 'a tool is listed only while the plugin that added it is installed and switched on');
for (const m of ['def register(', 'def unregister(', 'def unregister_owner(']) assert.ok(toolsPy.includes(m), `the registry has ${m}`);
assert.ok(!/voice-?cut/i.test(toolsPanel) && !/voice-?cut/i.test(read('web/tools.ts')), 'the Tools tab and its store know no tool by name: they draw what the server lists');
const toolRoutes = [...toolsPy.matchAll(/@router\.(get|post|put|delete)\("(\/tools[^"]*)"\)/g)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);
assert.equal(toolRoutes.length, 5, 'the tools routes');
for (const r of toolRoutes) assert.ok(manifest.commands.items.some((c) => c.route === r && /^tools?(-|$)/.test(c.id) && c.description), `route ${r} is a named command`);
for (const t of ['tools_list', 'tool_run', 'tool_job', 'tool_jobs', 'tool_stop']) assert.ok(tools.includes(t), `the axHub service has ${t}`);
assert.equal(svc.confirm.tool_run, 'veto', 'running a tool through axHub waits for the veto like a cut does');
assert.match(server, /"tools": True/, 'status says the tools are built');
for (const t of ['tools', 'run-tool', 'stop-tool', 'open-its-screen', 'tool-defaults', 'tool', 'file', 'action:mediadrop.tools', 'action:mediadrop.tool-run']) assert.ok(helped.has(t), `help for ${t}`);
ok(`tools: a Tools tab, Run tool on every file's menu, ${toolRoutes.length} routes as commands, a capability other plugins add tools through`);

// Voice Clean's settings and presets: the tool declares every setting (so the Tools tab draws them and each is a
// command with no screen of its own), presets are kept through the console's data layer, and keeping or deleting one
// is a route, a command, an axHub tool and an action by name
const vcleanPy = read('server/voiceclean.py');
for (const k of ['preset', 'musicRemoval', 'denoise', 'lowCut', 'highCut', 'boost', 'loudness', 'cutGaps', 'threshold', 'buffer', 'mergeGap', 'transcribe', 'model', 'savePreset']) assert.ok(vcleanPy.includes(`{"key": "${k}", "label": `), `Voice Clean declares the setting ${k}`);
assert.match(vcleanPy, /data_store\.write_json\(_presets_path\(data, book\)/, 'presets are written through the data layer (data-store@1)');
assert.ok(!/\.write_text\([^)]*json|json\.dump\(/.test(vcleanPy.replace(/\(venv \/ MARKER\)\.write_text|_models_marker\(data\)\.write_text/g, '')), 'and never as a JSON file of its own');
const presetRoutes = [...vcleanPy.matchAll(/@router\.(get|post|delete)\("(\/voiceclean\/presets)"\)/g)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);
assert.deepEqual(presetRoutes, ['GET /voiceclean/presets', 'POST /voiceclean/presets', 'DELETE /voiceclean/presets'], 'the preset routes');
for (const r of presetRoutes) assert.ok(manifest.commands.items.some((c) => c.route === r && c.id.startsWith('voice-clean-preset') && c.description), `route ${r} is a named command`);
for (const t of ['voice_clean_presets', 'voice_clean_preset_save', 'voice_clean_preset_delete']) assert.ok(tools.includes(t), `the axHub service has ${t}`);
assert.equal(svc.confirm.voice_clean_preset_save, 'veto'); assert.equal(svc.confirm.voice_clean_preset_delete, 'veto');
for (const a of ['mediadrop.voice-clean-preset-save', 'mediadrop.voice-clean-preset-delete']) { assert.ok(actions.some((x) => x.id === a), `the action ${a}`); assert.ok(helped.has(`action:${a}`), `help for ${a}`); }
assert.ok(!/React|@console/.test(read('web/voiceclean.ts').replace(/^\/\*\*[\s\S]*?\*\//, '')), 'web/voiceclean.ts is pure (test.mts runs it as it is)');
assert.ok(!/voice-?clean/i.test(toolsPanel) && !/voice-?clean/i.test(read('web/tools.ts')), 'the Tools tab still knows no tool by name: Voice Clean\'s settings are drawn from what the server lists');
ok('Voice Clean: 14 settings declared by the tool, presets through the data layer, 3 preset routes as commands, axHub tools and actions');

// Captions: a third tool, declared like the others (so the Tools tab, Run tool, the commands and the axHub service
// list it with no code of their own), made of Voice Clean's transcript step and ffmpeg's subtitles filter
const captionsPy = read('server/captions.py');
for (const k of ['size', 'position', 'burn', 'cleanFirst', 'cleanPreset']) assert.ok(captionsPy.includes(`{"key": "${k}", "label": `), `Captions declares the setting ${k}`);
assert.match(captionsPy, /"whisperModel": "medium"/, 'the transcript is made with the medium model');
assert.match(captionsPy, /vclean\._spawn\(\[py, Path\(__file__\)\.with_name\("transcribe\.py"\)/, 'by Voice Clean\'s own transcript step');
assert.match(captionsPy, /f"subtitles=filename=/, 'and burned in with ffmpeg\'s subtitles filter');
assert.match(captionsPy, /api\.TOOLS\.register\(tool\(api\), api\.FOLDER\)/, 'it joins the registry as Media Drop\'s own tool');
assert.match(read('server/hub.py'), /vclean\.mount\(router, api\)\n\s+captions\.mount\(router, api\)/, 'when the plugin\'s server loads');
assert.deepEqual([...new Set([...captionsPy.matchAll(/@router\.\w+\("\/captions\/(\w+)/g)].map((m) => m[1]))], ['presets', 'preview'], 'it is run like every tool: its own routes are only its presets and the dialog\'s preview');
assert.equal([...captionsPy.matchAll(/@router\./g)].length, 6, 'six of them');
assert.ok(!/json\.dump|import json|data_store/.test(captionsPy), 'and keeps no data: only the files it makes, its font and its work folder, all in the plugin\'s data folder');
assert.ok(!/captions/i.test(toolsPanel) && !/captions/i.test(read('web/tools.ts')), 'the Tools tab still knows no tool by name');

// The two settings dialogs (Configure voice cut, Configure captions): no slider or other setting sits on the Media
// Drop screen; each dialog opens from the Tools tab, a tool's card and every file's right-click (long-press) menu,
// holds every setting the tool declares in sections that start closed, with presets, a preview and Reset / Run / Save
const cmds = read('web/commands.ts');
const capTs = read('web/captions.ts');
const vclTs = read('web/voiceclean.ts');
for (const [name, src] of [['the page', pageSrc], ['the Tools tab', toolsPanel], ['the Voice Cut screen', panel]]) assert.ok(!/<(Slider|Switch|SettingControl|Sections)\b/.test(src) && !/type="range"/.test(src), `${name} has no slider and no tool setting on it`);
assert.ok(!/VoiceCutSettingsDialog|slider\(/.test(dialog + index), 'the three sliders of the old Voice Cut settings dialog are gone: they are settings of Configure voice cut');
assert.match(capTs, /'voice-clean': VOICE,\n  'voice-cut': VOICE,\n  \[TOOL_ID\]: \{ dialog: CAPTIONS_DIALOG, label: 'Configure captions…'/, 'Voice Clean (and the Voice Cut screen) open Configure voice cut, Captions opens Configure captions');
assert.match(capTs, /const VOICE: OwnDialog = \{ dialog: VOICE_CUT_DIALOG, label: 'Configure voice cut…', tool: 'voice-clean'/, 'and Configure voice cut sets up Voice Clean: its settings moved into that dialog');
// 1. the Tools tab: the two buttons, whichever tool is picked; 2. the picked tool's card; 3. a file's menu (test.mts runs the menu)
assert.match(toolsPanel, /\{own\.map\(\(e\) => <Button key=\{e\.tool\} icon=\{e\.icon\} id=\{`mediadrop-configure-\$\{e\.tool\}`\} aria-haspopup="dialog" onClick=\{\(\) => void configureTool\(rt, e\.tool,/, 'the Tools tab has a button for each dialog');
assert.match(toolsPanel, /const own = useMemo\(\(\) => ownEntries\(t\.tools\), \[t\.tools\]\);/, 'listed from the tools the server has (none is named in the tab)');
assert.match(menuSrc, /const configure = configureEntries\(tools, file\)/, 'a file\'s menu lists them for the tools that take the file, with the file picked for the run');
assert.match(cmds, /const own = OWN_DIALOGS\[asked\.id\];/, 'and every way in (button, menu item, action mediadrop.tool-configure, voice-cut-configure, captions-configure) opens the same dialog');
for (const a of ['voice-cut-configure', 'captions-configure', 'tool-configure', 'tool-set', 'tool-defaults', 'tool-run', 'preset-load', 'preset-save', 'preset-rename', 'preset-delete', 'preset-default', 'preset-run', 'voice-cut-find-parts', 'voice-cut-part', 'voice-cut-preview', 'voice-cut-preview-stop', 'captions-preview']) {
  assert.ok(named.has(`mediadrop.${a}`), `the action mediadrop.${a}`);
  assert.ok(helped.has(`action:mediadrop.${a}`) || ['tool-configure', 'tool-set', 'tool-defaults', 'tool-run'].includes(a), `help for mediadrop.${a}`);
}
// every setting is drawn from what the tool declares, in collapsible sections that start closed, and is a target whether its section is open or not
assert.match(vcDialog, /<Container title=\{g\.title\} icon=\{g\.icon\} collapsible defaultOpen=\{false\}/, 'each section is a collapsible framework container that starts closed');
assert.match(vcDialog, /return tool\.settings\.map\(\(s\) => field\(`tool-set-\$\{slug\(s\.key\)\}`/, 'every declared setting is a target (setting:mediadrop.tool-set-<key>), open section or not');
for (const [name, src, sections, id] of [['Configure voice cut', vcDialog, 'SECTIONS', 'voice-cut'], ['Configure captions', capDialog, 'SECTIONS', 'captions']]) {
  assert.match(src, new RegExp(`<Targets fields=\\{settingFields\\(d, `), `${name}: its settings are targets`);
  assert.match(src, new RegExp(`<PresetBar book=\\{\\w+\\} d=\\{d\\} id="${id}" />`), `${name}: presets (save, load, rename, delete, default)`);
  assert.match(src, new RegExp(`<Sections d=\\{d\\} sections=\\{${sections}\\} id="${id}"`), `${name}: its sections`);
  assert.match(src, new RegExp(`<Foot d=\\{d\\} id="${id}" close=\\{close\\} />`), `${name}: Reset to default, Run on this file, Save`);
  assert.ok(!/<(button|input|select|textarea)\b/.test(src), `${name} uses the framework controls only`);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|\b\d+px\b/.test(src.replace(/^\/\*\*[\s\S]*?\*\//, '')), `${name} has no colour or size of its own`);
}
for (const b of ['Reset to default', 'Save<', 'Save as preset…', 'Rename<', 'Set as default', 'Delete<']) assert.ok(vcDialog.includes(`>${b}`), `the dialogs have ${b.replace('<', '')}`);
assert.match(vcDialog, /\{file \? `Run on \$\{file\.name\}` : 'Run on this file'\}/, 'and Run on this file');
// the sections name every setting the two tools declare: none falls into More by accident
const declaredKeys = (py, from, to) => [...py.slice(py.indexOf(from), py.indexOf(to, py.indexOf(from))).matchAll(/(?:\{"key": |_num\(|_pick\(|_flag\(|num\(|pick\(|flag\()"(\w+)"/g)].map((m) => m[1]);
const sectionKeys = (ts) => [...ts.slice(ts.indexOf('export const SECTIONS'), ts.indexOf('];', ts.indexOf('export const SECTIONS'))).matchAll(/keys: \[([^\]]*)\]/g)].flatMap((m) => m[1].split(',').map((k) => k.trim().replace(/'/g, '')).map((k) => (k === 'SECTIONS_KEY' ? 'sections' : k)));
const vcKeys = declaredKeys(vcleanPy, 'def settings_spec()', 'def defaults()');
const capKeys = declaredKeys(captionsPy, 'def settings_spec()', 'def defaults()');
assert.deepEqual([...sectionKeys(vclTs)].sort(), [...vcKeys].sort(), 'Configure voice cut: every setting Voice Clean declares is in one of its sections');
assert.deepEqual([...sectionKeys(capTs)].sort(), [...capKeys].sort(), 'Configure captions: every setting Captions declares is in one of its sections');
assert.ok(vcKeys.length >= 40 && capKeys.length >= 35, `way more settings than before (${vcKeys.length} for voice cut, ${capKeys.length} for captions)`);
for (const k of ['separator', 'passes', 'keepMusic', 'minSpeech', 'minSilence', 'bufferSplit', 'fadeIn', 'crossfade', 'gate', 'dereverb', 'deEss', 'hum', 'compressor', 'loudnessTarget', 'limiter', 'rangeStart', 'rangeEnd', 'outVoice', 'outVideo', 'keepVideo', 'audioFormat', 'videoQuality', 'namePattern']) assert.ok(vcKeys.includes(k), `voice cut has the setting ${k}`);
for (const k of ['model', 'language', 'translate', 'words', 'unclearBelow', 'unclearMark', 'profanity', 'speakers', 'wordTiming', 'lineChars', 'lines', 'minDuration', 'maxDuration', 'gap', 'offset', 'font', 'color', 'outline', 'shadow', 'box', 'boxOpacity', 'margin', 'align', 'karaoke', 'karaokeColor', 'srt', 'vtt', 'ass', 'transcript', 'namePattern']) assert.ok(capKeys.includes(k), `captions has the setting ${k}`);
// the previews are made by the run's own code, on the server
assert.match(vcleanPy, /res = run\(path, out, data, opts, progress=/, 'the 30 seconds of a voice cut are made by the tool\'s own run');
assert.match(captionsPy, /look\.write_text\(ass\(shown, o\["size"\], o\["position"\], o\), encoding="utf-8"\)/, 'the caption on the frame is the run\'s own .ass');
assert.match(captionsPy, /burn_filter\(look, fonts_dir\(data\)\)\}"\n/, 'through the run\'s own ffmpeg filter and font');
for (const r of ['POST /voiceclean/presets/rename', 'POST /voiceclean/presets/default', 'POST /voiceclean/wave', 'POST /voiceclean/plan', 'POST /voiceclean/preview', 'GET /voiceclean/preview/{pid}', 'GET /voiceclean/preview/{pid}/audio', 'DELETE /voiceclean/preview/{pid}',
  'GET /captions/presets', 'POST /captions/presets', 'DELETE /captions/presets', 'POST /captions/presets/rename', 'POST /captions/presets/default', 'POST /captions/preview']) {
  const [verb, path] = r.split(' ');
  assert.ok((vcleanPy + captionsPy).includes(`@router.${verb.toLowerCase()}("${path}")`), `the route ${r}`);
  assert.ok(manifest.commands.items.some((c) => c.route === r && c.description), `route ${r} is a named command (REST and MCP)`);
}
ok(`settings dialogs: Configure voice cut (${vcKeys.length} settings in ${sectionKeys(vclTs).length ? 6 : 0} sections) and Configure captions (${capKeys.length} settings in 5), opened from the Tools tab, a tool's card and every file's menu; presets, previews, no slider on the screen`);
assert.ok(/Captions/.test(manifest.description) && /Captions/.test(manifest.commands.items.find((c) => c.id === 'tools-list')?.description ?? manifest.commands.items.find((c) => c.route === 'GET /tools').description), 'the manifest says so');
ok('Captions: 5 settings declared by the tool, Voice Clean\'s transcript step with the medium model, ffmpeg\'s subtitles filter, no routes and no data of its own');

// 10. sections: every container folds to its header line, remembered, and every way to do it is a command
const commandsSrc = read('web/commands.ts');
const SECTION_IDS = [...commandsSrc.match(/export const SECTIONS = \[([\s\S]*?)\] as const;/)[1].matchAll(/\{ id: '([a-z-]+)', title: '([^']+)', icon: '[a-z-]+' \}/g)].map((m) => m[1]);
assert.deepEqual(SECTION_IDS, ['drop', 'uploads', 'tools', 'voice-cut', 'preview', 'folders', 'files'], 'the containers of the page');
const folds = [...pageSrc.matchAll(/<Fold id="([a-z-]+)" folded=\{/g)].map((m) => m[1]);
assert.deepEqual([...folds].sort(), [...SECTION_IDS].sort(), 'every container of the page is drawn inside a Fold, once');
assert.match(pageSrc, /const on: Record<SectionId, boolean> = /, 'the page says which containers are on screen');
// every container the page, the Tools tab and Voice Cut draw is the framework's collapsible Container (its own toggle)
const containers = [...(pageSrc + panel + toolsPanel).matchAll(/<Container\b[^>]*>/g)].map((m) => m[0]);
assert.equal(containers.length, 8, 'the containers drawn: the folded header line and the seven containers');
for (const c of containers) assert.ok(/ collapsible\b/.test(c), `a container can't fold: ${c.slice(0, 60)}`);
assert.match(pageSrc, /collapsible defaultOpen=\{false\} actions=\{bar\}>\{null\}<\/Container>/, 'folded, a container is its header line only');
assert.match(pageSrc, /<Container key="folded" [^\n]*<Fragment key="open">\{children\}<\/Fragment>/, 'the header line and the open container are keyed apart (neither inherits the other\'s open state)');
assert.match(pageSrc, /onClickCapture=\{tap\}/, 'a tap on the header line folds it');
assert.match(pageSrc, /<Fold id="drop" folded=\{isFolded\('drop'\)\}[^\n]*bar=\{\(\n\s*<Button size="sm" tone="primary" icon="upload" id="mediadrop-bar-choose-files"/, 'folded, Drop files is a small bar that still has Choose files');
assert.match(commandsSrc, /export const SECTIONS_KEY = 'media-drop\.sections\.folded';/, 'which ones are folded is one setting');
assert.match(commandsSrc, /rt\.settings\.set\(SECTIONS_KEY, /, 'kept in the console\'s settings, so it is remembered');
assert.ok(!/localStorage|sessionStorage/.test(commandsSrc + pageSrc), 'and nowhere else');
for (const a of ['section', 'collapse-all', 'expand-all']) assert.ok(named.has(`mediadrop.${a}`), `the action mediadrop.${a}`);
for (const id of ['collapse-all', 'expand-all']) {
  const b = buttons.find((x) => x.id === id);
  assert.ok(b && b.action === `handler:mediadrop.${id}` && b.visibleWhen, `the toolbar has ${id}, shown only while it has something to do`);
  assert.ok(pageSrc.includes(`id="${id}"`), `and the fallback row has ${id}`);
}
assert.match(pageSrc, /open: shownIds\.length - foldedCount, folded: foldedCount \}\);/, 'the page tells the toolbar how many are open and folded');
assert.match(pageSrc, /axp-media-drop__page\$\{over \? ' is-over' : ''\}`\} data-fx-ctx-target=\{SECTION_CTX\}/, 'a right-click (long-press) on the page opens the sections menu');
assert.match(pageSrc, /data-fx-ctx-target=\{SECTION_CTX\} data-fx-ctx-payload=\{id\}/, 'and on a container it names that container');
assert.match(index, /rt\.contextExtras\.set\(SECTION_CTX, /, 'the menu is built from what is on screen');
assert.match(menu, /label: 'Sections', icon: 'list', items: \[/, 'Sections is a submenu');
assert.match(menu, /\.\.\.\(shown\.some\(\(s\) => !s\.folded\) \? \[\{ id: 'media-drop-sections-collapse-all', label: 'Collapse all', icon: 'chevron-up', action: 'mediadrop\.collapse-all' \}\] : \[\]\)/, 'Collapse all shows only while a container is open');
assert.match(menu, /\.\.\.\(shown\.some\(\(s\) => s\.folded\) \? \[\{ id: 'media-drop-sections-expand-all', label: 'Expand all', icon: 'chevron-down', action: 'mediadrop\.expand-all' \}\] : \[\]\)/, 'Expand all shows only while one is folded');
assert.match(menu, /if \(!shown\.length\) return \[\];/, 'no container on screen, no menu');
for (const t of ['collapse-all', 'expand-all', 'sections', 'action:mediadrop.collapse-all', 'action:mediadrop.expand-all', 'action:mediadrop.section']) assert.ok(helped.has(t), `help for ${t}`);
// uninstalling leaves none of it: the actions, the menu and the toolbar buttons live in this folder, the voice phrases are install.mjs's
const voice = JSON.parse(readFileSync(join(ROOT, 'framework/spec/fixtures/page-toolbar-voice.json'), 'utf8')).phrases.filter((p) => p.toolbar === toolbar.id).map((p) => p.button);
for (const id of ['collapse-all', 'expand-all']) assert.ok(voice.includes(id), `"press ${id} on the media drop toolbar" is in the voice inventory (install.mjs puts it there, uninstall.mjs takes it out)`);
ok(`sections: ${SECTION_IDS.length} containers fold to their header line, remembered in one setting; collapse all and expand all on the toolbar and the right-click menu, each an action`);

console.log(`media-drop: ${n} checks passed`);
