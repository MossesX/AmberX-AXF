#!/usr/bin/env node
/**
 * Nothing in the framework stores data or settings in the app (Brett, Dec 2026: "Everything is stored on axHub,
 * nothing in the app"): no framework engine or library writes data or settings to a file or to browser storage.
 * Everything goes to the one store on axHub (axf-data, its Postgres) through data-store@1: `ownerStore`
 * (data-store.mjs) and `pluginStore` (data-files.mjs), which have no file behind them.
 *
 * This test reads every code file of the framework's engines and libraries (framework/core, framework/libs,
 * framework/react) and fails when one of them stores something locally:
 *
 *   browser   localStorage, sessionStorage, indexedDB, the Cache API (`caches.open`), a `document.cookie` write
 *   file      writeFile / writeFileSync / appendFile / appendFileSync / createWriteStream / copyFile / copyFileSync
 *
 *   - a file that is not in `STILL_LOCAL` below does either                       → fails
 *   - a file in `STILL_LOCAL` does it more often than its recorded count          → fails
 *   - `STILL_LOCAL` holds an entry that is no longer true                         → fails (lower it in the same change)
 *   - `pluginStore` touches the disk, or falls back to a file with no store       → fails (run for real, below)
 *
 * `STILL_LOCAL` is the local storage that existed when the store-only helpers landed (Dec 22 2026): the file modes
 * of the data layer that a namespace leaves at cutover, and the device stores of the web libraries. It only comes
 * down: nothing may be added to it and no count may rise. With `--strict` (or AXF_STORAGE_STRICT=1) the list is
 * ignored and anything left fails, which is the state the move to axHub ends in.
 *
 * Not counted: comments, tests, type declarations, and a line marked `axf-data: not data (<reason>)` on it or the
 * line above (the marker of framework/spec/check-json-data-writes.mjs; a marker without a reason is no marker).
 *
 *   node framework/core/storage-guard.test.mjs             the test (CI)
 *   node framework/core/storage-guard.test.mjs --list      every counted line
 *   node framework/core/storage-guard.test.mjs --baseline  the list as it would be written now
 *   node framework/core/storage-guard.test.mjs --strict    fail on anything left
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { pluginData, pluginStore } from './data-files.mjs';
import { createDataStore, memoryBackend, ownerStore } from './data-store.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const args = new Set(process.argv.slice(2));
const STRICT = args.has('--strict') || process.env.AXF_STORAGE_STRICT === '1';

/** The framework's engines and libraries. */
export const SCOPE = /^framework\/(core|libs|react)\//;
const CODE = /\.(ts|tsx|mts|mjs|cjs|js|jsx)$/;
const SKIP = /(^|\/)(node_modules|dist|build|fixtures)\/|(^|\/)(test\.[^/]+|[^/]+[._-]test\.[^/]+)$|\.d\.(ts|mts|cts)$/;

const BROWSER = /\b(localStorage|sessionStorage|indexedDB)\b|\bcaches\s*\.\s*open\s*\(|\bdocument\s*\.\s*cookie\s*[-+]?=(?!=)/g;
const FILE = /\b(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|copyFileSync|copyFile)\s*\(/g;
const MARK = /axf-data: not data \(\s*\S[^)]*\)/;

/** Is this repo path framework engine or library code? */
export const inScope = (path) => SCOPE.test(path) && CODE.test(path) && !SKIP.test(path);

/** One line without its comments (block comments on the line, then a trailing `//`; `://` in a URL is kept). */
const code = (line) => line.replace(/\/\*.*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/.*$/, '$1');

/** The local storage one source text does: `[{ line, kind: 'browser' | 'file', text }]`, one per use. */
export function localStorageUses(text) {
  const lines = String(text).split('\n');
  const out = [];
  let inBlock = false;
  for (let i = 0; i < lines.length; i += 1) {
    let l = lines[i];
    if (inBlock) { const end = l.indexOf('*/'); if (end < 0) continue; l = l.slice(end + 2); inBlock = false; }
    l = code(l);
    const open = l.indexOf('/*');
    if (open >= 0) { l = l.slice(0, open); inBlock = true; }
    if (!l.trim()) continue;
    if (MARK.test(lines[i]) || (i > 0 && MARK.test(lines[i - 1]))) continue;
    for (const [kind, re] of [['browser', BROWSER], ['file', FILE]]) {
      for (let n = (l.match(re) ?? []).length; n > 0; n -= 1) out.push({ line: i + 1, kind, text: lines[i].trim().slice(0, 160) });
    }
  }
  return out;
}

const say = { browser: 'keeps data in browser storage', file: 'writes a file' };

/**
 * Compare what was found with what is recorded. `found` = { file: [use…] }, `still` = { file: count }.
 * One plain line per problem.
 */
export function storageProblems(found, still = {}, { strict = false } = {}) {
  const out = [];
  for (const [file, uses] of Object.entries(found)) {
    if (!uses.length) continue;
    if (strict || !(file in still)) for (const u of uses) out.push(`${file}:${u.line}: ${say[u.kind]}; data and settings go to the store on axHub (ownerStore / pluginStore), nothing is stored in the app: ${u.text}`);
    else if (uses.length > still[file]) out.push(`${file}: stores locally in ${uses.length} places, it was ${still[file]} when the store-only helpers landed (lines ${uses.map((u) => u.line).join(', ')}); the count only comes down`);
  }
  if (!strict) for (const [file, n] of Object.entries(still)) {
    const now = found[file]?.length ?? 0;
    if (now < n) out.push(`${file}: now stores locally in ${now} places, STILL_LOCAL says ${n}; ${now ? `lower it to ${now}` : 'take it out of STILL_LOCAL'} (run with --baseline)`);
  }
  return out.sort();
}

/* ------------------------------------------------------------------ what is still local (only ever comes down) */

/** Engine and library files that stored something locally when the store-only helpers landed: file → uses. */
export const STILL_LOCAL = /* @still-local */ {
  'framework/core/data-files.mjs': 9,
  'framework/core/data-store.mjs': 3,
  'framework/core/runtime.ts': 4,
  'framework/core/settings.ts': 2,
  'framework/libs/alerts/alerts-sw.js': 1,
  'framework/libs/alerts/index.tsx': 4,
  'framework/libs/apiclient/client.ts': 3,
  'framework/libs/approvals/details.ts': 2,
  'framework/libs/docstore/index.ts': 7,
  'framework/libs/hubstore/index.ts': 2,
  'framework/libs/mcp/host.ts': 2,
  'framework/libs/workspace/store.ts': 2,
} /* @end */;

/* ------------------------------------------------------------------ the scanner on known inputs */

const failures = [];
let checks = 0;
const ok = (cond, what) => { checks += 1; if (!cond) failures.push(what); };
const kinds = (text) => localStorageUses(text).map((u) => u.kind).join(',');
const is = (text, want, what) => ok(kinds(text) === want, `${what}: got "${kinds(text)}", wanted "${want}"`);

is("globalThis.localStorage?.setItem(key, JSON.stringify(values));", 'browser', 'a localStorage write is local storage');
is("const raw = localStorage.getItem(key);", 'browser', 'reading settings back from localStorage is local storage');
is("try { sessionStorage.setItem(k, v); } catch { /* fine */ }", 'browser', 'sessionStorage is local storage');
is("const r = indexedDB.open(dbName(), 1);", 'browser', 'indexedDB is local storage');
is("const c = await caches.open('axf'); document.cookie = `look=${id}`;", 'browser,browser', 'the Cache API and a cookie write are local storage');
is("writeFileSync(tmp, text); renameSync(tmp, p);", 'file', 'a file write is local storage');
is("await fs.writeFile(tmp, data); appendFileSync(f, `${JSON.stringify(e)}\\n`);", 'file,file', 'every write on a line counts');
is("fs.createWriteStream(p).end(buf); copyFileSync(a, b);", 'file,file', 'a write stream and a file copy are local storage');
is("import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';", '', 'importing is not writing');
is("const text = readFileSync(f, 'utf8'); if (document.cookie === '') return; if (existsSync(f)) return;", '', 'reading a file or a cookie is not storing');
is("// values persist per app in localStorage\n/** kept in localStorage */\n/**\n * writeFileSync(tmp, text)\n */", '', 'a comment is not code');
is("/*\n  localStorage.setItem(a, b)\n  writeFileSync(a, b)\n*/\nconst x = 1; // localStorage", '', 'a block comment is not code');
is("const url = 'https://x.test/a'; localStorage.setItem(url, '1');", 'browser', 'a URL does not hide the code after it');
is("await mine.set('items/a1.json', item); await store.append('log.jsonl', [e]); rt.settings.set('k', v);", '', 'the store on axHub is where data goes');
is("writeFileSync(out, bundle); // axf-data: not data (build output, generated from the registry)", '', 'a marked line with a reason is not data');
is("// axf-data: not data (build output)\nwriteFileSync(out, bundle);", '', 'the marker may sit on the line above');
is("writeFileSync(out, bundle); // axf-data: not data ()", 'file', 'a marker without a reason is no marker');

ok(inScope('framework/core/settings.ts') && inScope('framework/core/engines/skin-rules.mjs') && inScope('framework/libs/docstore/index.ts') && inScope('framework/react/AxfProvider.tsx'), 'engines, libraries and the React layer are checked');
ok(!inScope('framework/core/storage-guard.test.mjs') && !inScope('framework/libs/hub/test.mts') && !inScope('framework/core/data-store.d.mts'), 'tests and type declarations are not checked');
ok(!inScope('framework/cli/axf.mjs') && !inScope('apps/console-web/src/axf/core/settings.ts') && !inScope('framework/libs/docstore/library.json'), 'tools, baked copies and manifests are not this test');

const use = (kind, line = 1) => ({ kind, line, text: 'x' });
ok(storageProblems({}, {}).length === 0, 'nothing found, nothing recorded: clean');
ok(/^a\.ts:7: keeps data in browser storage/.test(storageProblems({ 'a.ts': [use('browser', 7)] }, {})[0] ?? ''), 'a new browser store fails, with its line');
ok(/^a\.mjs:3: writes a file/.test(storageProblems({ 'a.mjs': [use('file', 3)] }, {})[0] ?? ''), 'a new file write fails, with its line');
ok(storageProblems({ 'a.ts': [use('browser'), use('browser')] }, { 'a.ts': 2 }).length === 0, 'a recorded file at its count passes');
ok(/only comes down/.test(storageProblems({ 'a.ts': [use('browser'), use('file')] }, { 'a.ts': 1 })[0] ?? ''), 'a recorded file that stores more fails');
ok(/lower it to 1/.test(storageProblems({ 'a.ts': [use('browser')] }, { 'a.ts': 4 })[0] ?? ''), 'a recorded count that is too high fails');
ok(/take it out/.test(storageProblems({}, { 'a.ts': 4 })[0] ?? ''), 'a recorded file that stopped storing must leave the list');
ok(storageProblems({ 'a.ts': [use('browser'), use('file')] }, { 'a.ts': 2 }, { strict: true }).length === 2, 'strict: recorded storage fails too');

/* ------------------------------------------------------------------ the store-only helper, run for real */

/** Every file under a folder (relative paths). */
const tree = (dir, at = '') => readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(dir, join(at, e.name)) : [join(at, e.name)]));
const code$ = async (fn) => { try { await fn(); return 'ok'; } catch (e) { return e?.code ?? `threw ${e?.message}`; } };

const scratch = mkdtempSync(join(tmpdir(), 'axf-storage-guard-'));
try {
  const env = { AXF_ROOT: scratch, AXF_STATE: join(scratch, 'state', 'state.json'), AXF_PLUGINS_DATA_DIR: join(scratch, 'plugins'), AXHUB_PROJECTS_DIR: join(scratch, 'projects'), AXF_DATA_URL: 'off', AXF_DATA_DIR: join(scratch, 'data') };
  const store = createDataStore({ backend: memoryBackend() });
  const mine = pluginStore('storage-guard', { store, env });

  await mine.set('settings.json', { level: 'basic' });
  await mine.update('settings.json', (s = {}) => ({ ...s, level: 'developer' }), { create: true });
  await mine.append('log.jsonl', [{ did: 'saved' }]);
  ok((await mine.value('settings.json', null))?.level === 'developer', 'pluginStore: what was set is read back from the store');
  ok(((await mine.read('log.jsonl')).entries ?? []).length === 1, 'pluginStore: an appended line is read back from the store');
  ok((await store.get('plugins/storage-guard/settings.json'))?.data?.level === 'developer', 'pluginStore: the record is in the one store under plugins/<folder>');
  ok((await mine.list()).items.some((i) => i.path === 'settings.json'), 'pluginStore: list answers paths relative to the plugin');
  await mine.delete('settings.json');
  ok((await mine.value('settings.json', 'gone')) === 'gone', 'pluginStore: a deleted record is gone from the store');
  ok(tree(scratch).length === 0, `pluginStore: a set, update, append, list and delete wrote no file (found ${tree(scratch).join(', ')})`);

  const none = pluginStore('storage-guard', { env });
  ok((await code$(() => none.set('settings.json', { a: 1 }))) === 'unavailable', 'pluginStore: with no store a write answers unavailable');
  ok((await code$(() => none.value('settings.json', null))) === 'unavailable', 'pluginStore: with no store a read answers unavailable, never a file');
  ok((await code$(() => pluginData('storage-guard', env).store.append('log.jsonl', [{}]))) === 'unavailable', 'pluginData(folder).store: the same store-only helper');
  ok((await code$(() => ownerStore(null, 'plugins/storage-guard').set('a.json', 1))) === 'unavailable', 'ownerStore: with no store a write answers unavailable');
  ok(tree(scratch).length === 0, `pluginStore: with no store nothing fell back to a file (found ${tree(scratch).join(', ')})`);
} catch (e) {
  failures.push(`the store-only helper could not be run: ${e?.stack ?? e}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

/* ------------------------------------------------------------------ the framework's engines and libraries */

let paths = null;
try { paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'framework/core', 'framework/libs', 'framework/react'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean).filter((p) => existsSync(join(ROOT, p))); }
catch (e) { failures.push(`could not list the framework's files (git ls-files: ${String(e.message).split('\n')[0]}); the engines and libraries were not checked`); }

const found = {};
let scanned = 0;
for (const p of paths ?? []) {
  if (!inScope(p)) continue;
  scanned += 1;
  const uses = localStorageUses(readFileSync(join(ROOT, p), 'utf8'));
  if (uses.length) found[p] = uses;
}
if (paths) ok(scanned > 100, `only ${scanned} engine and library files were found; the scan is not reading the framework`);

if (args.has('--list')) {
  for (const [file, uses] of Object.entries(found).sort()) for (const u of uses) console.log(`${file}:${u.line}: ${u.kind}: ${u.text}`);
  process.exit(0);
}
if (args.has('--baseline')) {
  console.log('export const STILL_LOCAL = /* @still-local */ {');
  for (const [file, uses] of Object.entries(found).sort()) console.log(`  '${file}': ${uses.length},`);
  console.log('} /* @end */;');
  process.exit(0);
}

if (paths) { failures.push(...storageProblems(found, STILL_LOCAL, { strict: STRICT })); checks += 1; }

const files = Object.keys(found).length;
const uses = Object.values(found).reduce((a, u) => a + u.length, 0);
const state = files ? `still local: ${uses} use${uses === 1 ? '' : 's'} in ${files} file${files === 1 ? '' : 's'}` : 'nothing is stored in the app';
if (failures.length) {
  console.error(`storage-guard: ${failures.length} problem${failures.length === 1 ? '' : 's'}${STRICT ? ' (strict)' : ''}`);
  for (const f of failures.slice(0, 200)) console.error(`  ✗ ${f}`);
  if (failures.length > 200) console.error(`  … and ${failures.length - 200} more (--list shows every line)`);
  process.exit(1);
}
console.log(`storage-guard: ok (${checks} checks, ${scanned} files read; ${state})`);
