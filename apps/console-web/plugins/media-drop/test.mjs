#!/usr/bin/env node
/**
 * Media Drop skeleton self-test: node apps/console-web/plugins/media-drop/test.mjs
 *   1. the manifest names this folder, its data folder is its own, and no doc line outside the folder is declared
 *   2. install and uninstall are exact opposites: entries are added first to last and removed last to first, and
 *      after add + remove the outside world is what it was
 *   3. nothing outside the folder names Media Drop's folder or id
 *   4. the server (uploads in pieces, folders, list, rename, delete, download): test.py, when Python has FastAPI
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
for (const f of ['install.mjs', 'uninstall.mjs', 'hooks.mjs', 'outside.mjs', 'help.json', 'web/index.tsx', 'web/menu.ts', 'server/__init__.py', 'server/store.py', 'requirements.txt', 'test.py', `assets/settings/default-${FOLDER}.json`]) assert.ok(existsSync(join(DIR, f)), `${f} is in the folder`);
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

  // the real list through the real hooks
  for (const e of OUTSIDE) for (const k of ['add', 'remove', 'present']) assert.equal(typeof e[k], 'function', `${e.id}.${k}`);
  await hooks.onInstall(ctx);
  assert.ok((await report(ctx)).every((r) => r.present));
  await hooks.onUninstall(ctx);
  assert.ok((await report(ctx)).every((r) => !r.present));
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

console.log(`media-drop: ${n} checks passed`);
