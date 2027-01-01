#!/usr/bin/env node
/**
 * check-edit-pages (edit-pages@1): every app and plugin of the new console is wired for edit mode.
 *
 *   node framework/spec/check-edit-pages.mjs                 the new console (apps/devconsole)
 *   node framework/spec/check-edit-pages.mjs --root <dir>    another folder laid out the same way (the tests use one)
 *   node framework/spec/check-edit-pages.mjs --json          the result as JSON
 *
 * It finds each app and plugin by its manifest: the app at the root (`app.manifest.json`, amberx-app@1), the apps in
 * `apps/<id>/` (`app.manifest.json`, or `axf.manifest.json` for an app `axf create-app` made) and the plugins in
 * `plugins/<id>/` (`plugin.json`, amberx-plugin@1). It reads the pieces each one says may not be edited from its
 * manifest the way the plugin contract gives them (`editFixedOf`, the same for an app and a plugin), gets its pages
 * (page@1 documents) in the states its own tests make, and asks `editPageProblems(page, fixed)` of each
 * (framework/core/edit-pages.ts). One with a problem fails, and the message names the app or plugin, the piece and
 * what to do.
 *
 * The states are the ones the test each is made with makes (framework/templates/*: page.test.ts):
 *   a plugin    its `screen` command (the entry its manifest names, index.ts when none), with its settings at their
 *               defaults on a phone (400 wide) and on a computer (1400 wide), and with its settings empty; its
 *               tables start empty. A plugin with no `screen` command has no page, so nothing to wire.
 *   an app      each page its `src/page.ts` exports (a function named `…Page`), drawn with its name on a phone and
 *               with another name on a computer. An app with no `src/page.ts` has no page of its own (its screens
 *               are its plugins'), so nothing to wire.
 *
 * NOT WIRED YET. Every app and plugin there was when the check came in (Jan 1 2027) is on NOT_WIRED_YET and is
 * skipped: it does not fail. The plan "Edit mode on every screen" wires them and takes each off the list. The list may
 * only get shorter: NOT_WIRED_YET_FROZEN is the record of the names allowed on it, and a name on the list that is not
 * in that record fails the check. A name may be taken off either at any time (wired now, or gone from the repo); the
 * check says when one can be.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const CORE = join(REPO, 'framework', 'core');
export const DEFAULT_ROOT = join(REPO, 'apps', 'devconsole');

/**
 * The apps and plugins of the new console that are not wired for edit mode yet, skipped by the check. Take a name
 * off when it is wired (or gone). Never add one: a new app or plugin is born wired (axf create-app / create-plugin).
 */
export const NOT_WIRED_YET = Object.freeze([
  'app:devconsole',
  'plugin:build-studio', // axf-not-plugin:build-studio (the new console's own plugin folder)
  'plugin:every-app',
  'plugin:phone-connect', // axf-not-plugin:phone-connect (the new console's own plugin folder)
  'plugin:pipeline',
  'plugin:rules',
  'plugin:sandbox',
  'plugin:skins',
  'plugin:users',
  'plugin:xgallery', // axf-not-plugin:xgallery (the new console's own plugin folder)
]);

/**
 * The record of the names allowed on NOT_WIRED_YET: the apps and plugins there were on Jan 1 2027. Frozen: it may lose
 * a name, never gain one (check-edit-pages.test.mjs holds it to that day's names).
 */
export const NOT_WIRED_YET_FROZEN = Object.freeze([
  'app:devconsole',
  'plugin:build-studio', // axf-not-plugin:build-studio (the new console's own plugin folder)
  'plugin:every-app',
  'plugin:phone-connect', // axf-not-plugin:phone-connect (the new console's own plugin folder)
  'plugin:pipeline',
  'plugin:rules',
  'plugin:sandbox',
  'plugin:skins',
  'plugin:users',
  'plugin:xgallery', // axf-not-plugin:xgallery (the new console's own plugin folder)
]);

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const dirs = (d) => { try { return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').map((e) => e.name).sort(); } catch { return []; } };

/** Every app and plugin under `root`, found by its manifest: `{ name, kind, id, dir, manifest, entry?, pageFile? }`. */
export function findUnits(root = DEFAULT_ROOT) {
  const out = [];
  const app = (dir, fallbackId) => {
    const amberx = readJson(join(dir, 'app.manifest.json'));
    const made = amberx ? null : readJson(join(dir, 'axf.manifest.json'));
    const manifest = amberx ?? made;
    if (!manifest) return;
    const id = (amberx && typeof amberx.id === 'string' && amberx.id) || fallbackId;
    const pageFile = join(dir, 'src', 'page.ts');
    out.push({ name: `app:${id}`, kind: 'app', id, dir, manifestFile: amberx ? 'app.manifest.json' : 'axf.manifest.json', manifest, ...(existsSync(pageFile) ? { pageFile } : {}) });
  };
  app(root, 'app');
  for (const d of dirs(join(root, 'apps'))) app(join(root, 'apps', d), d);
  for (const d of dirs(join(root, 'plugins'))) {
    const dir = join(root, 'plugins', d);
    const manifest = readJson(join(dir, 'plugin.json'));
    if (!manifest || manifest.$axf !== 'amberx-plugin@1') continue;
    const id = typeof manifest.id === 'string' && manifest.id ? manifest.id : d;
    const entry = join(dir, typeof manifest.entry === 'string' && manifest.entry ? manifest.entry : 'index.ts');
    out.push({ name: `plugin:${id}`, kind: 'plugin', id, dir, manifestFile: 'plugin.json', manifest, ...(existsSync(entry) ? { entry } : {}) });
  }
  return out;
}

/**
 * What is wrong with the not-wired-yet list itself (`problems`, which fail) and the names that may be taken off it
 * (`notes`, which do not). `units` = what is in the repo now.
 */
export function listProblems(list = NOT_WIRED_YET, frozen = NOT_WIRED_YET_FROZEN, units = []) {
  const problems = [];
  const notes = [];
  const allowed = new Set(frozen);
  const seen = new Set();
  for (const name of list) {
    if (seen.has(name)) problems.push(`"${name}" is on the not-wired-yet list twice: take one off`);
    seen.add(name);
    if (!allowed.has(name)) problems.push(`"${name}" is on the not-wired-yet list, and it may only get shorter: a new app or plugin is wired for edit mode, not listed. Take "${name}" off the list and give every block, tab and tool of its pages an id and a name (framework/core/edit-pages.ts says how)`);
  }
  const there = new Set(units.map((u) => u.name));
  for (const name of list) if (!there.has(name)) notes.push(`"${name}" is on the not-wired-yet list but is not in the repo any more: it can be taken off`);
  return { problems, notes };
}

/** The TypeScript that draws the pages (run with tsx, so the framework's own .ts files are read, never a copy). */
function probeSource(units) {
  const url = (f) => JSON.stringify(pathToFileURL(f).href);
  return `
import { editPageProblems } from ${url(join(CORE, 'edit-pages.ts'))};
import * as pageEngine from ${url(join(CORE, 'engines', 'page.ts'))};
import { editFixedOf } from ${url(join(CORE, 'amberx-plugin-contract.ts'))};
const units: any[] = ${JSON.stringify(units.map((u) => ({ name: u.name, kind: u.kind, id: u.id, entry: u.entry ? pathToFileURL(u.entry).href : '', pageFile: u.pageFile ? pathToFileURL(u.pageFile).href : '', manifest: u.manifest })))};
const said = (e: unknown) => String((e as Error)?.message ?? e).split('\\n')[0].slice(0, 300);
/** An empty table in memory: a plugin's tables start with nothing in them. */
const table = () => { const rows = new Map<string, unknown>(); return { get: async (r: string) => rows.get(r) ?? null, put: async (r: string, d: unknown) => { rows.set(r, d); }, delete: async (r: string) => { rows.delete(r); }, rows: async () => [...rows.keys()] }; };
const files = new Proxy({}, { get: (_t, k) => (k === 'owner' ? '' : async () => { throw new Error('files are not there in the check'); }) });
function ctxOf(u: any, values: Record<string, unknown>) {
  const tables = new Map<string, any>();
  const settings = { all: async () => ({ ...values }), get: async (k: string) => values[k], set: async (_k: string, v: unknown) => v, reset: async () => {} };
  return { id: u.id, engines: { get: (n: string) => (n === 'page' ? pageEngine : undefined) }, settings, files, table: (id: string) => { if (!tables.has(id)) tables.set(id, table()); return tables.get(id); }, run: async () => ({ ok: false, code: 'not_available', message: 'not available in the check' }), on: () => () => {}, emit: () => {} };
}
const out: any[] = [];
for (const u of units) {
  const fixed = editFixedOf(u.manifest);
  const states: { state: string; problems: string[] }[] = [];
  const add = (state: string, page: unknown) => {
    const shape = pageEngine.pageProblems(page as any);
    states.push({ state, problems: [...editPageProblems(page as any, fixed), ...shape.map((p: string) => 'the page is not a page@1 document: ' + p)] });
  };
  let error = '';
  let pages = 0;
  try {
    if (u.kind === 'plugin' && u.entry) {
      const mod: any = await import(u.entry);
      const screen = mod?.commands?.screen ?? mod?.default?.commands?.screen;
      if (typeof screen === 'function') {
        const defaults = Object.fromEntries((Array.isArray(u.manifest.settings) ? u.manifest.settings : []).map((s: any) => [s.key, s.default]));
        const draws: [string, Record<string, unknown>, number][] = [['its settings at their defaults, on a phone', defaults, 400], ['its settings at their defaults, on a computer', defaults, 1400], ['its settings empty', {}, 1400]];
        for (const [state, values, width] of draws) {
          try { add(state, await screen({ width }, ctxOf(u, values))); pages++; }
          catch (e) { states.push({ state, problems: ['its screen command did not draw (' + said(e) + '): it has to draw with its settings and no data'] }); }
        }
      }
    } else if (u.kind === 'app' && u.pageFile) {
      const mod: any = await import(u.pageFile);
      const name = String(u.manifest.name ?? u.id);
      for (const [fn, draw] of Object.entries(mod)) {
        if (typeof draw !== 'function' || !/Page$/.test(fn)) continue;
        for (const [state, input] of [[fn + ', on a phone', { name, width: 400 }], [fn + ', on a computer, another name', { name: 'Another name', width: 1400 }]] as const) {
          try { add(state, (draw as any)(input)); pages++; }
          catch (e) { states.push({ state, problems: ['the page did not draw (' + said(e) + ')'] }); }
        }
      }
    }
  } catch (e) { error = said(e); }
  out.push({ name: u.name, pages, states, error });
}
console.log('@@EDIT-PAGES@@' + JSON.stringify(out));
`;
}

/** What to do about a problem editPageProblems said, in a few words. */
function whatToDo(problem) {
  const m = /:\s*(a block|a tab|a toolbar group|a tool) needs (an id|a name|a label)/.exec(problem);
  if (m) return `give this ${m[1].replace(/^an? /, '')} ${m[2]}`;
  if (/is there twice/.test(problem)) return 'give each of them an id of its own';
  if (/cannot take|name of a place/.test(problem)) return 'give it another id';
  if (/fixed piece .* not on the page|is listed twice/.test(problem)) return 'take it off edit.fixed in the manifest, or put the piece back';
  if (/fixed piece .* needs a reason/.test(problem)) return 'say in edit.fixed why it cannot be edited';
  if (/did not draw/.test(problem)) return 'make its page draw in these states, the way its own page test draws it';
  if (/not a page@1 document/.test(problem)) return 'make it a page@1 document (framework/core/engines/page.ts says what each block holds)';
  return 'fix the page so editPageProblems says nothing';
}

/** Draws every unit not on the list and asks editPageProblems of each page. */
function probe(units) {
  if (!units.length) return [];
  const tmp = mkdtempSync(join(tmpdir(), 'axf-edit-pages-'));
  try {
    const file = join(tmp, 'probe.mts');
    writeFileSync(file, probeSource(units));
    const r = spawnSync('npx', ['-y', 'tsx', file], { cwd: tmp, encoding: 'utf8', timeout: 240_000, env: { ...process.env, AXF_FRAMEWORK_CORE: CORE } });
    const line = String(r.stdout ?? '').split('\n').find((l) => l.startsWith('@@EDIT-PAGES@@'));
    if (!line) return units.map((u) => ({ name: u.name, pages: 0, states: [], error: `its pages could not be drawn: ${`${r.stderr ?? ''}${r.error ? r.error.message : ''}`.trim().split('\n').slice(0, 6).join(' ').slice(0, 600)}` }));
    return JSON.parse(line.slice('@@EDIT-PAGES@@'.length));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

/**
 * The whole check: `{ ok, failures: [{ name, where, problems: [{ problem, todo, states }] }], skipped, wired, notes, list }`.
 * `notWired` / `frozen` stand in for the two lists (the tests use them).
 */
export function checkEditPages({ root = DEFAULT_ROOT, notWired = NOT_WIRED_YET, frozen = NOT_WIRED_YET_FROZEN } = {}) {
  const units = findUnits(root);
  const list = listProblems(notWired, frozen, units);
  const skip = new Set(notWired);
  const skipped = units.filter((u) => skip.has(u.name)).map((u) => u.name);
  const todo = units.filter((u) => !skip.has(u.name));
  const drawn = probe(todo);
  const failures = [];
  const wired = [];
  for (const d of drawn) {
    const u = todo.find((x) => x.name === d.name);
    const rel = u ? relative(REPO, u.dir) : '';
    const where = !u ? '' : rel.startsWith('..') ? u.dir : rel || '.';
    const byProblem = new Map();
    if (d.error) byProblem.set(`its pages could not be drawn: ${d.error}`, ['loading it']);
    for (const s of d.states) for (const p of s.problems) byProblem.set(p, [...(byProblem.get(p) ?? []), s.state]);
    if (byProblem.size) failures.push({ name: d.name, where, problems: [...byProblem].map(([problem, states]) => ({ problem, todo: whatToDo(problem), states })) });
    else wired.push({ name: d.name, pages: d.pages });
  }
  // a name not in another folder says nothing: the list is about the new console
  const notes = resolve(root) === DEFAULT_ROOT ? list.notes : [];
  return { ok: !failures.length && !list.problems.length, failures, skipped, wired, notes, list: list.problems };
}

function report(r) {
  for (const p of r.list) console.error(`  ✗ ${p}`);
  for (const f of r.failures) {
    console.error(`  ✗ ${f.name} (${f.where}) is not wired for edit mode:`);
    for (const p of f.problems) console.error(`      ${p.problem}\n        what to do: ${p.todo} (seen: ${p.states.join('; ')})`);
  }
  for (const w of r.wired) console.log(`  ✓ ${w.name}: ${w.pages ? `${w.pages} page draw(s), every block, tab and tool has an id and a name` : 'no page of its own, nothing to wire'}`);
  if (r.skipped.length) console.log(`  · not wired yet, skipped: ${r.skipped.join(', ')}`);
  for (const n of r.notes) console.log(`  · ${n}`);
  console.log(r.ok ? `edit-pages check: every app and plugin not on the not-wired-yet list is wired for edit mode (${r.wired.length} checked, ${r.skipped.length} not wired yet)` : `edit-pages check: ${r.failures.length + r.list.length} problem(s)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--root');
  const root = at >= 0 && args[at + 1] ? resolve(args[at + 1]) : DEFAULT_ROOT;
  const r = checkEditPages({ root });
  if (args.includes('--json')) console.log(JSON.stringify(r, null, 2)); else report(r);
  process.exit(r.ok ? 0 : 1);
}
