#!/usr/bin/env node
/**
 * Media Drop skeleton self-test: node apps/console-web/plugins/media-drop/test.mjs
 *   1. the manifest names this folder, its data folder is its own, and no doc line outside the folder is declared
 *   2. install and uninstall are exact opposites: entries are added first to last and removed last to first, and
 *      after add + remove the outside world is what it was
 *   3. nothing outside the folder names Media Drop's folder or id
 *   4. the server (uploads in pieces, folders, list, rename, delete, download): test.py, when Python has FastAPI
 *   5. the page: its files, its view, tab and menu entry, and a page toolbar whose every button has a handler in the
 *      page and an action of the same name (the pure parts and the upload queue have their own test: test.mts)
 *   6. Voice Cut: every control of the tool is a framework control with an action of its own, a server route that is
 *      a named command, and help
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUTSIDE, addAll, removeAll, report } from './outside.mjs';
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
assert.deepEqual(manifest.lifecycle.mentions, [], 'no doc line outside the folder');
for (const f of ['install.mjs', 'uninstall.mjs', 'hooks.mjs', 'outside.mjs', 'help.json', 'web/index.tsx', 'web/menu.ts', 'web/core.ts', 'web/api.ts', 'web/uploader.ts', 'web/page.tsx', 'web/voicecut.ts', 'web/voicecutPanel.tsx', 'server/voicecut.py', 'testdata/speech.opus', 'web/media-drop.css', 'assets/toolbar/media-drop.json', 'test.mts', 'server/__init__.py', 'server/store.py', 'requirements.txt', 'test.py', `assets/settings/default-${FOLDER}.json`]) assert.ok(existsSync(join(DIR, f)), `${f} is in the folder`);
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
  assert.equal(readFileSync(join(tmp, VOICE), 'utf8'), before, 'installing over an install changes nothing');
  await hooks.onUninstall(ctx);
  assert.ok((await report(ctx)).every((r) => !r.present));
  const without = JSON.parse(readFileSync(join(tmp, VOICE), 'utf8'));
  assert.ok(!JSON.stringify(without).includes(FOLDER) && without.count === without.phrases.length, 'uninstall leaves no phrase of the toolbar behind');
  await hooks.onUninstall(ctx); // nothing there: nothing changes
  await hooks.onInstall(ctx);
  assert.equal(readFileSync(join(tmp, VOICE), 'utf8'), before, 'uninstall then install puts back exactly what was there');
  await hooks.onUninstall(ctx);
  ok(`hooks: install then uninstall leaves nothing (${OUTSIDE.length} outside entr${OUTSIDE.length === 1 ? 'y' : 'ies'})`);
} finally { rmSync(tmp, { recursive: true, force: true }); }

// 3. nothing tracked outside the folder names the plugin's folder path or id
let hits = '';
try {
  hits = execFileSync('git', ['grep', '-l', '-e', `plugins/${FOLDER}`, '-e', manifest.id, '-e', `axf-plugin:${FOLDER}`, '--', '.', `:!apps/console-web/plugins/${FOLDER}`], { cwd: ROOT, encoding: 'utf8' });
} catch (e) { if (e.status !== 1) throw e; }
assert.equal(hits.trim(), '', `files outside the folder name it:\n${hits}`);
ok('no file outside the folder names the plugin');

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
assert.match(read('web/menu.ts'), /action: 'media-drop.open-tab'/, 'and a menu entry that opens it');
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
for (const a of ['open', 'open-tab', 'choose', 'photos', 'camera', 'folder', 'preview', 'voice-cut']) assert.ok(read('web/index.tsx').includes(`rt.actions.register('media-drop.${a}'`), `action media-drop.${a}`);
for (const k of ['type="file" multiple hidden aria-label', 'accept="image/*,video/*"', 'capture="environment"', 'onDrop']) assert.ok(read('web/page.tsx').includes(k), `the page has ${k}`);
ok(`the page: view, tab, menu, head and ${buttons.length} toolbar buttons with handlers and actions`);

// 6. Voice Cut: the tool's controls, its actions, its routes as commands
const panel = read('web/voicecutPanel.tsx');
const index = read('web/index.tsx');
const controls = { 'media-drop-voice-cut-find': 'voice-cut-find', 'media-drop-voice-cut-run': 'voice-cut-run', 'media-drop-voice-cut-stop': 'voice-cut-stop', 'media-drop-voice-cut-reset': 'voice-cut-reset', 'media-drop-voice-cut-get': 'voice-cut-get', 'media-drop-voice-cut-close': 'voice-cut-close', 'media-drop-voice-cut-play-': 'voice-cut-play' };
for (const [id, action] of Object.entries(controls)) {
  assert.ok(panel.includes(`id="${id}`) || panel.includes(`id={\`${id}`), `the Voice Cut panel has the button ${id}`);
  assert.ok(index.includes(`rt.actions.register('media-drop.${action}'`), `and the action media-drop.${action} does the same`);
}
assert.ok(index.includes("rt.actions.register('media-drop.voice-cut-set'"), 'the sliders are set by name too');
assert.ok(!/<(button|input|select)\b/.test(panel), 'the panel uses the framework controls only');
for (const k of ["slider('buffer'", "slider('mergeGap'", "slider('sensitivity'", '<SelectField label="Clip"']) assert.ok(panel.includes(k), `the panel has ${k}`);
assert.match(read('web/page.tsx'), /id=\{`media-drop-voice-cut-\$\{id\}`\}/, 'every clip card opens Voice Cut with that clip');
assert.match(read('web/menu.ts'), /action: 'media-drop.voice-cut'/, 'Voice Cut is in the Plugins menu');
const server = read('server/__init__.py');
const routes = [...server.matchAll(/@router\.(get|post|put|delete)\("(\/voicecut[^"]*)"\)/g)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);
assert.equal(routes.length, 8, 'the Voice Cut routes');
for (const r of routes) assert.ok(manifest.commands.items.some((c) => c.route === r && c.id.startsWith('voice-cut') && c.description), `route ${r} is a named command`);
assert.match(server, /"voiceCut": True/, 'status says Voice Cut is built');
const helped = new Set(JSON.parse(read('help.json')).data.entries.map((e) => e.target));
for (const t of ['voice-cut', 'find-voice', 'cut-and-join', 'stop', 'reset-to-defaults', 'get-whats-missing', 'close-voice-cut', 'clip', 'buffer-before-and-after', 'merge-gap', 'sensitivity', 'action:media-drop.voice-cut']) assert.ok(helped.has(t), `help for ${t}`);
ok(`Voice Cut: ${Object.keys(controls).length} buttons and 3 sliders with actions, ${routes.length} routes as commands, help`);

console.log(`media-drop: ${n} checks passed`);
