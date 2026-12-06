#!/usr/bin/env node
/**
 * CI scope (build rule ci-only-what-changed; Brett Nov 4 2026: "We're paying to do these CI checks twice."). Decides,
 * from the files a change touches, which parts of the repo it touched and so which CI jobs it needs, and whether a push
 * to main is code CI already tested before the merge. Plain Node, no install, no model calls.
 * `.github/workflows/android.yml`'s `ci-scope` job runs it first and every other job reads its outputs.
 *
 *   node framework/cli/ci-scope.mjs parts --event <e> --ref <r> [--before <sha>] [--base <sha>] [--head <sha>]   GitHub Actions outputs (key=value lines)
 *   node framework/cli/ci-scope.mjs parts --range <a>..<b> | parts <file>…          dry run: the parts of a range or of these paths (JSON)
 *   node framework/cli/ci-scope.mjs flag [get] | flag set <on|off> [--publish]      the committed switch runOnMainAfterMerge
 *   node framework/cli/ci-scope.mjs files <file>…                                   the light-check scope of these paths (JSON)
 *   node framework/cli/ci-scope.mjs light [--run]                                   the light checks for this change (or run them)
 *
 * When the workflow runs at all (Brett, Nov 28 2026): a push to main or a queue branch, or a workflow_dispatch. It has
 * no pull_request trigger: a finished build or step starts no CI. The lander starts the one run on a build's branch
 * (workflow_dispatch) after it pulled the latest main in, right before the merge.
 *
 * Parts (one workflow output each): android, web, console, server, framework, docs-only. PART_RULES below is the path →
 * part map; a path nothing lists counts as every part (an unknown path is never skipped).
 *
 * Modes:
 *   full           a build's branch (workflow_dispatch) or a queue branch: the jobs of the parts the change touches;
 *   everything     a workflow_dispatch on main: every part, whatever changed;
 *   main-skip      a push to main while runOnMainAfterMerge is off (framework/schemas/ci-scope.json, the default) and
 *                  the merged code already has a green run of this workflow: nothing runs again;
 *   main-untested  a push to main while the switch is off, but no green run is on record for this code (a CI skip, a
 *                  push by hand): the jobs of the touched parts run, so main-hold@1 still gets a real answer;
 *   main           a push to main while the switch is on: the jobs of the touched parts run again.
 *
 * Shallow and partial clones (_claude/memory/docs/ci-scope-shallow-clone.md): the changed-file list is read from the
 * commits the checkout already holds. This file never deepens the clone and never fetches history; the workflow
 * fetches the base. Base and head come from --base / --head or AXF_CI_BASE / AXF_CI_HEAD (default: the commit before
 * the push on main, origin/main everywhere else, and HEAD). A merge base in reach: `git diff <base>...<head>`. No
 * merge base in reach (the history is cut): `git diff <base>..<head>`, which can only list more files. A base, head
 * or diff git cannot read counts as everything changed, so a shallow clone can never hide a check.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

export const SCOPE_FRAME = 'ci-scope@1';
/** The jobs (and app builds inside the console job) a change can need. */
export const KEYS = Object.freeze(['engine', 'console', 'molly', 'walkthrough', 'android']);
const ALL = Object.freeze(Object.fromEntries(KEYS.map((k) => [k, true])));

/** Paths → what they need, first match wins. Anything not listed runs everything (an unknown path is never skipped). */
export const RULES = Object.freeze([
  // the shared framework every app bakes, the fixtures both ports must match, and CI itself: everything
  { re: /^\.github\//, needs: 'all' },
  { re: /^framework\/(core|react|ui|schemas|libs|assets)\//, needs: 'all' },
  { re: /^framework\/spec\/fixtures\//, needs: 'all' },
  { re: /^framework\/android\//, needs: ['engine', 'android'] },
  { re: /^framework\//, needs: ['engine', 'console'] },
  { re: /^apps\/console-web\//, needs: ['engine', 'console'] },
  { re: /^apps\/molly\//, needs: ['engine', 'console', 'molly'] },
  { re: /^apps\/walkthrough-studio\//, needs: ['engine', 'console', 'walkthrough'] },
  { re: /^apps\/(console|console-droid|voicevault|axhub-android|phone-connect)\//, needs: ['engine', 'android'] },
  { re: /^apps\/demo\//, needs: ['engine'] },
  { re: /^deploy\//, needs: ['engine', 'console'] },
  // data and docs: the builds store, tracker and manifests are checked by the engine sweep
  { re: /^_claude\//, needs: ['engine'] },
  { re: /^(tracker\.json|project\.manifest\.json|\.mcp\.json)$/, needs: ['engine'] },
  { re: /^[^/]+\.md$/, needs: [] },
  { re: /^\.(gitignore|gitattributes|axf-queue\.log)$/, needs: [] },
]);

const clean = (p) => String(p || '').trim().replace(/^\.\//, '');

/** What one path needs: a list of keys, or 'all'. */
export function needsOf(path) {
  const p = clean(path);
  const r = RULES.find((x) => x.re.test(p));
  return r ? r.needs : 'all';
}

/** The scope of a change: { engine: bool, console: bool, … , files: n, why: { key: first path that needs it } }. */
export function scopeFor(files) {
  const out = Object.fromEntries(KEYS.map((k) => [k, false]));
  const why = {};
  const list = (files || []).map(clean).filter(Boolean);
  for (const f of list) {
    const n = needsOf(f);
    for (const k of n === 'all' ? KEYS : n) { if (!out[k]) why[k] = f; out[k] = true; }
  }
  return { ...out, files: list.length, why };
}

/** Is the code at two commits the same, given the files that differ between them? Status data under _claude/ doesn't count. */
export const sameCode = (diffFiles) => (diffFiles || []).map(clean).filter(Boolean).every((f) => f.startsWith('_claude/'));

/** The console plugins a change touches (folder names). */
export function touchedPlugins(files) {
  const out = new Set();
  for (const f of (files || []).map(clean)) { const m = f.match(/^apps\/console-web\/plugins\/([^/_][^/]*)\//); if (m) out.add(m[1]); }
  return [...out].sort();
}

// ------------------------------------------------------------------ parts (what the workflow's jobs read)

/** The parts of the repo a change can touch; one workflow output each. `docs-only` is true when nothing else is. */
export const PARTS = Object.freeze(['android', 'web', 'console', 'server', 'framework', 'docs-only']);
export const CODE_PARTS = Object.freeze(PARTS.filter((p) => p !== 'docs-only'));
/** The app builds inside the console job that have their own switch. */
export const WEB_APPS = Object.freeze({ molly: /^apps\/molly\//, walkthrough: /^apps\/walkthrough-studio\// });

/**
 * Path → parts, first match wins ('all' = every code part, [] = docs). Anything not listed is 'all'.
 *   android    Kotlin, Gradle and the Android apps: the Gradle job (kernel tests, framework modules, every APK);
 *   web        web front-end code: the console job (console build, theme swap, the TS checks; Molly and Walkthrough
 *              Studio build only when their own folder or the shared framework changed);
 *   console    the console app and what it bakes or checks: the console job;
 *   server     Python: the console job (API, MCP, plugin self-tests);
 *   framework  framework tools, specs, deploy scripts, services: the Node sweep;
 *   docs-only  every changed file is docs or status data: no heavy job.
 */
export const PART_RULES = Object.freeze([
  // CI itself, the shared framework every app bakes and the fixtures both ports must match: everything
  { re: /^\.github\//, parts: 'all' },
  { re: /^framework\/(core|react|ui|schemas|libs|assets)\//, parts: 'all' },
  { re: /^framework\/spec\/fixtures\//, parts: 'all' },
  { re: /^framework\/android\//, parts: ['android'] },
  { re: /^framework\/python\//, parts: ['server', 'framework'] },
  { re: /^framework\//, parts: ['framework', 'console'] },
  { re: /^apps\/console-web\/(server\/|plugins\/[^/]+\/server\/|.*\.py$|.*requirements[^/]*\.txt$)/, parts: ['console', 'server'] },
  { re: /^apps\/console-web\//, parts: ['console', 'web'] },
  { re: /^apps\/(molly|walkthrough-studio)\//, parts: ['web'] },
  { re: /^apps\/(console|console-droid|voicevault|axhub-android|phone-connect)\//, parts: ['android'] },
  { re: /^apps\/demo\//, parts: ['framework'] },          // validated by the sweep; deploy.yml builds and publishes it
  { re: /^apps\/xgallery-mockup\//, parts: ['framework'] }, // static mockup: xgallery-mockup.yml builds and publishes it
  { re: /^(deploy|services)\//, parts: ['framework', 'console'] },
  { re: /^(tracker\.json|project\.manifest\.json|\.mcp\.json)$/, parts: ['framework'] },
  // the generated rules list every build reads: the sweep proves it still matches the checks (check-rules.mjs --check)
  { re: /^_claude\/rules\/CHECK-RULES\.md$/, parts: ['framework'] },
  // docs and status data: nothing heavy (the always-on cheap checks still read the tracker and the framework data)
  { re: /^_claude\//, parts: [] },
  { re: /^docs\//, parts: [] },
  { re: /^[^/]+\.md$/, parts: [] },
  { re: /^\.(gitignore|gitattributes|axf-queue\.log)$/, parts: [] },
]);
/** Kotlin and Gradle files are Android wherever they live (templates, boilerplates, generators' samples). */
const ANDROID_FILE = /\.(kt|kts)$|(^|\/)(gradlew(\.bat)?|gradle\.properties|[^/]+\.gradle|gradle\/.*)$/;

/** The code parts one path belongs to: a list, or 'all'. */
export function partsOf(path) {
  const p = clean(path);
  const r = PART_RULES.find((x) => x.re.test(p));
  if (!r || r.parts === 'all') return 'all';
  return ANDROID_FILE.test(p) && !r.parts.includes('android') ? [...r.parts, 'android'] : r.parts;
}

/** The parts of a change: { android, web, console, server, framework, 'docs-only', molly, walkthrough, files, why }. */
export function partsFor(files) {
  const out = Object.fromEntries(PARTS.map((k) => [k, false]));
  const why = {};
  const list = (files || []).map(clean).filter(Boolean);
  for (const f of list) {
    const n = partsOf(f);
    for (const k of n === 'all' ? CODE_PARTS : n) { if (!out[k]) why[k] = f; out[k] = true; }
  }
  out['docs-only'] = list.length > 0 && CODE_PARTS.every((k) => !out[k]);
  const apps = Object.fromEntries(Object.entries(WEB_APPS).map(([k, re]) => [k, list.some((f) => re.test(f) || partsOf(f) === 'all')]));
  return { ...out, ...apps, files: list.length, why };
}

/**
 * The outputs for the workflow: mode, cheap (the always-on cheap checks run), light (kept false: no pull_request
 * trigger), one true/false per part, and the two app builds.
 *   event: push | workflow_dispatch; ref: the branch; files: what the change touches (['*'] = no base: everything);
 *   runOnMain: the committed switch runOnMainAfterMerge; tested: (main pushes) this code already has a green run.
 */
export function partsOutputs({ event, ref, files = [], runOnMain = false, tested = false }) {
  const everything = { ...Object.fromEntries(CODE_PARTS.map((k) => [k, true])), 'docs-only': false, molly: true, walkthrough: true };
  const nothing = { ...Object.fromEntries(PARTS.map((k) => [k, false])), molly: false, walkthrough: false };
  const touched = files[0] === '*' ? everything : partsFor(files);
  let mode = 'full'; let on = touched;
  if (event === 'workflow_dispatch' && ref === 'main') { mode = 'everything'; on = everything; }
  else if (event === 'push' && ref === 'main') {
    if (runOnMain) mode = 'main';
    else if (tested) { mode = 'main-skip'; on = nothing; }
    else mode = 'main-untested';
  }
  return { mode, cheap: mode !== 'main-skip', light: false, ...Object.fromEntries([...PARTS, ...Object.keys(WEB_APPS)].map((k) => [k, !!on[k]])) };
}

// ------------------------------------------------------------------ the committed switch (runOnMainAfterMerge)

export const FLAG_REL = 'framework/schemas/ci-scope.json';
export const FLAG_KEY = 'runOnMainAfterMerge';
const FLAG_DOC = Object.freeze({
  $axf: SCOPE_FRAME,
  description: 'CI scope switches the workflow reads (framework/cli/ci-scope.mjs). runOnMainAfterMerge: run CI again on main after a merge. Off (the default): a build\'s branch is tested once with the latest main pulled in and lands one at a time, so main is not tested a second time. Changed from the console setting "Run CI on main after a merge" (the same over REST, MCP, the CLI and voice) or with `node framework/cli/ci-scope.mjs flag set on|off --publish`.',
  [FLAG_KEY]: false,
});
const flagFile = (file) => file || process.env.AXF_CI_SCOPE_FILE || join(ROOT, FLAG_REL);
const flagFrom = (text) => { try { return JSON.parse(text)?.[FLAG_KEY] === true; } catch { return false; } };

/** The switch as the file says: true only when the file holds runOnMainAfterMerge: true (missing or unreadable = off). */
export function readFlag(file) {
  try { return flagFrom(readFileSync(flagFile(file), 'utf8')); } catch { return false; }
}

/** The file's text with the switch set (every other key kept). */
export function flagText(value, current = '') {
  let doc = null; try { doc = JSON.parse(current); } catch { /* a fresh file */ }
  return `${JSON.stringify({ ...FLAG_DOC, ...(doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {}), [FLAG_KEY]: value === true }, null, 2)}\n`;
}

/** Write the switch to the file (the working tree; tests and hand edits). */
export function writeFlag(value, file) {
  const f = flagFile(file); let cur = ''; try { cur = readFileSync(f, 'utf8'); } catch { /* new */ }
  mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, flagText(value, cur));
  return readFlag(f);
}

/**
 * The switch as main has it, from this checkout's copy of main (refs/remotes/<remote>/main; no fetch), else the file.
 * This is what the console shows: the workflow reads main, and publishFlag moves that ref with its own push.
 */
export function readFlagLive({ root = ROOT, remote = 'origin', file } = {}) {
  if (file || process.env.AXF_CI_SCOPE_FILE) return readFlag(file);
  const r = spawnSync('git', ['show', `refs/remotes/${remote}/main:${FLAG_REL}`], { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? flagFrom(r.stdout) : readFlag(join(root, FLAG_REL));
}

/**
 * Put the switch on main: one commit that changes only framework/schemas/ci-scope.json, built on the latest main
 * without touching the working tree, pushed the way builds-live pushes status commits (its push target on a protected
 * main; never forced; main moved = fetch and try again). The commit says [skip ci]: flipping the switch starts no run.
 */
export async function publishFlag(value, { root = ROOT, remote = 'origin', by = 'console', attempts = 4 } = {}) {
  const gh = await import('./github.mjs');
  const run = (args, o = {}) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 60000, ...o, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(o.env || {}) } }); return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: gh.scrub((r.stderr || '').trim() || (r.error ? String(r.error.message) : '')) }; };
  const live = await import('./builds-live.mjs');
  // this checkout pushes like builds-live does (its switch, its push target, the GitHub token for an https remote);
  // another root (tests: a scratch repo) pushes plainly
  const own = root === ROOT;
  if (own && !live.liveOn()) return { ok: false, error: 'publishing to main is off here (builds-live is off: a test or scratch store, or AXF_BUILDS_LIVE=0)' };
  const to = own ? live.pushTarget() : null;
  let auth = {};
  if (own && !run(['config', '--get', 'credential.helper']).out && /github\.com/.test(run(['remote', 'get-url', remote]).out)) {
    try { auth = gh.gitAuthEnv(gh.githubToken()); } catch { /* no token: git answers */ }
  }
  const ref = `refs/remotes/${remote}/main`;
  let last = '';
  for (let i = 0; i < attempts; i++) {
    const f = run(['fetch', '-q', remote, `+refs/heads/main:${ref}`], { env: auth });
    if (f.code) return { ok: false, error: `fetch main: ${f.err.slice(-300)}` };
    const base = run(['rev-parse', ref]).out;
    const cur = run(['show', `${base}:${FLAG_REL}`]);
    if (cur.code === 0 && flagFrom(cur.out) === (value === true)) return { ok: true, value: value === true, sha: '', unchanged: true };
    const blob = run(['hash-object', '-w', '--stdin'], { input: flagText(value, cur.code === 0 ? cur.out : '') });
    const index = join(tmpdir(), `axf-ci-scope-${process.pid}-${Date.now()}.index`);
    const env = { GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'axf ci-scope', GIT_AUTHOR_EMAIL: 'axf@localhost', GIT_COMMITTER_NAME: 'axf ci-scope', GIT_COMMITTER_EMAIL: 'axf@localhost' };
    try {
      const steps = [run(['read-tree', base], { env }), run(['update-index', '--add', '--cacheinfo', `100644,${blob.out},${FLAG_REL}`], { env })];
      const tree = run(['write-tree'], { env });
      const bad = [blob, ...steps, tree].find((x) => x.code);
      if (bad) return { ok: false, error: `commit: ${bad.err.slice(-300)}` };
      const msg = `CI scope: run CI on main after a merge ${value === true ? 'on' : 'off'} [skip ci]\n\nSet by ${String(by).slice(0, 80)} (runOnMainAfterMerge, framework/cli/ci-scope.mjs).`;
      const commit = run(['commit-tree', tree.out, '-p', base, '-m', msg], { env });
      if (commit.code) return { ok: false, error: `commit: ${commit.err.slice(-300)}` };
      const p = run(['push', '-q', to?.url ?? remote, `${commit.out}:refs/heads/main`], { env: to?.key ? { GIT_SSH_COMMAND: `ssh -i "${to.key}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new` } : auth });
      if (p.code === 0) { run(['update-ref', ref, commit.out]); return { ok: true, value: value === true, sha: commit.out }; }
      last = p.err;
      if (!live.pushRetryable(p.err)) return { ok: false, error: `push to main refused: ${p.err.slice(-300)}` };
    } finally { rmSync(index, { force: true }); }
  }
  return { ok: false, error: `main kept moving: gave up after ${attempts} tries (${last.slice(-200)})` };
}

/**
 * The check rules and the pre-flight (rules first: every build step knows and runs the repo's checks before it
 * finishes). The rules list (_claude/rules/CHECK-RULES.md) is generated from the check scripts in framework/cli and
 * framework/spec, so a change to any of them, to the two engines or to the list itself runs these three commands: in
 * the sweep (the `framework` part, or everything for framework/core) and in the light checks.
 */
export const CHECK_RULES_PATHS = Object.freeze([
  /^framework\/cli\//,
  /^framework\/spec\//,
  /^framework\/core\/(check-rules|preflight)\.mjs$/,
  /^_claude\/rules\/CHECK-RULES\.md$/,
]);
export const CHECK_RULES_COMMANDS = Object.freeze([
  'node framework/spec/check-check-rules.mjs',
  'node framework/spec/check-preflight.mjs',
  'node framework/cli/check-rules.mjs --check',
]);
/** Does a change touch what the check rules and the pre-flight are made from? */
export const touchesCheckRules = (files) => (files || []).map(clean).some((f) => CHECK_RULES_PATHS.some((re) => re.test(f)));

/**
 * The light PR checks, as shell commands. Always the cheap framework validators; the console type-check when the
 * console or the framework it bakes changed; each touched plugin's own tests (test.py, test.mjs, test.mts,
 * land/*.test.mjs …) found on disk (`exists`).
 */
export function lightCommands(files, { exists = () => false, list = () => [] } = {}) {
  const s = scopeFor(files);
  const cmds = [
    'node framework/cli/axf.mjs validate --framework',
    'node framework/cli/tracker.mjs --check',
    'node framework/cli/project.mjs validate --all',
    'node framework/cli/builds-store.mjs verify',
    'node framework/cli/check-tracking-files.mjs',
    'node framework/cli/check-theme.mjs',
    'node framework/cli/check-controls.mjs',
    'node framework/cli/check-toolbars.mjs',
  ];
  if (s.console) {
    cmds.push('(cd apps/console-web && rm -rf src/axf && mkdir -p src/axf && for d in core react ui schemas libs; do cp -r ../../framework/$d src/axf/; done && node ../../framework/cli/shared-assets.mjs bake . && npm ci --no-audit --no-fund --silent && node scripts/sync-data.mjs && npx tsc --noEmit)');
  }
  for (const p of touchedPlugins(files)) {
    const dir = `apps/console-web/plugins/${p}`;
    if (exists(`${dir}/test.py`)) cmds.push(`python ${dir}/test.py`);
    if (exists(`${dir}/test.mjs`)) cmds.push(`node ${dir}/test.mjs`);
    if (exists(`${dir}/test.mts`)) cmds.push(`node --experimental-strip-types ${dir}/test.mts`);
    for (const t of list(dir).filter((x) => /\.test\.mjs$/.test(x))) cmds.push(`node ${dir}/${t}`);
  }
  if (touchesCheckRules(files)) cmds.push(...CHECK_RULES_COMMANDS);
  if (files.map(clean).includes('framework/cli/ci-scope.mjs') || files.map(clean).some((f) => f.startsWith('.github/'))) cmds.push('node framework/spec/check-ci-scope.mjs');
  return cmds;
}

// ------------------------------------------------------------------ IO (CI only)

// GIT_NO_LAZY_FETCH: a partial clone (blob:none) answers from what it holds; a missing object is an error, never a download
const git = (args, cwd = ROOT) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' } }); return { code: r.status ?? 1, out: (r.stdout || '').trim() }; };
const lines = (t) => t.split('\n').map((x) => x.trim()).filter(Boolean);
const ZERO = /^0+$/;

/**
 * The files that differ between two commits, read from what this clone holds (no fetch, nothing deepened):
 *   { files, how: 'merge-base' }  `git diff --name-only <base>...<head>`: what head changed since it left base;
 *   { files, how: 'two-dot' }     no merge base in reach (a shallow clone cut the history): `<base>..<head>`, every
 *                                 path that differs between the two trees. It also lists what base changed since, so
 *                                 it can only add checks;
 *   { files: null, how: <why> }   base or head is not a commit here, or git could not read the diff: the caller runs
 *                                 everything.
 * Renames are listed as both paths (--no-renames): rename detection reads blobs, which a blob:none clone does not hold.
 */
export function diffFiles(base, head = 'HEAD', { root = ROOT } = {}) {
  const sha = (x) => { const r = git(['rev-parse', '--verify', '--quiet', `${x}^{commit}`], root); return r.code === 0 ? r.out : ''; };
  const b = base && !ZERO.test(base) ? sha(base) : ''; const h = sha(head || 'HEAD');
  if (!b) return { files: null, how: `no base commit here (${base || 'none'})` };
  if (!h) return { files: null, how: `no head commit here (${head})` };
  if (b === h) return { files: null, how: 'base is head' };
  const three = git(['merge-base', b, h], root).code === 0;
  const d = git(['diff', '--name-only', '--no-renames', three ? `${b}...${h}` : `${b}..${h}`], root);
  if (d.code) return { files: null, how: `git could not read the diff (${three ? 'merge-base' : 'two-dot'})` };
  return { files: lines(d.out), how: three ? 'merge-base' : 'two-dot', base: b, head: h };
}

/** Where a change is compared from and to: --base / --head, AXF_CI_BASE / AXF_CI_HEAD, else the commit before the push (main) or origin/main, and HEAD. */
export function diffEnds({ event, ref, before = '', base = '', head = '', env = process.env } = {}) {
  return {
    base: base || env.AXF_CI_BASE || (event === 'push' && ref === 'main' ? before : 'origin/main'),
    head: head || env.AXF_CI_HEAD || 'HEAD',
  };
}

/**
 * The files this change touches: main pushes against the previous main, everything else against where it left main.
 * null = no answer (no base, main itself, a diff git cannot read): the caller treats it as everything changed.
 * Safe on a shallow or partial clone: see diffFiles. `say` gets one line on how the list was read.
 */
export function changedFiles({ event, ref, before = '', base = '', head = '', root = ROOT, env = process.env, say = () => {} } = {}) {
  const ends = diffEnds({ event, ref, before, base, head, env });
  const d = diffFiles(ends.base, ends.head, { root });
  say(d.files ? `${d.how} diff ${d.base.slice(0, 9)}${d.how === 'two-dot' ? '..' : '...'}${d.head.slice(0, 9)}${d.how === 'two-dot' ? ' (no merge base in this clone: the list may hold more than the change)' : ''}` : `${d.how}: everything`);
  return d.files;
}

/**
 * Has the merge queue already run CI green on this code? A queue/* branch (queue/batch, queue/pr-<n>) whose files equal HEAD's outside
 * _claude/, and whose head commit has a successful run of this workflow (GitHub API, the job's own token).
 */
/**
 * Is the merge queue on for CI? The repo variable AXF_MERGE_QUEUE wins when it is set (on | off); without it, the
 * committed switch `.github/merge-queue.json` ({ "on": true }) decides (Nov 4 2026: the token the queue runner has may
 * not write Actions variables, and every PR then paid for a full run).
 */
export function queueIsOn(env = process.env, file = '.github/merge-queue.json') {
  const v = String(env.AXF_MERGE_QUEUE || '').trim().toLowerCase();
  if (v === 'on' || v === 'off') return v === 'on';
  try { return JSON.parse(readFileSync(file, 'utf8'))?.on === true; } catch { return false; }
}

/** Does this commit have a green run of this workflow (GitHub API, the job's own token; needs actions: read)? */
async function greenRun(sha, { repo, token, workflow }) {
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/actions/runs?head_sha=${sha}&per_page=30`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
    const runs = (await r.json())?.workflow_runs || [];
    return runs.some((x) => x.name === workflow && x.conclusion === 'success');
  } catch { return false; }
}

/**
 * Which commits could hold the CI run of the code a main push brought in: the merged branch heads (every parent of a
 * merge commit but the first, for each commit of the push) and the queue branches. Pure over what git answers.
 */
export function testedCandidates({ parents = [], queueRefs = [] } = {}) {
  return [...new Set([...parents.flatMap((p) => p.slice(1)), ...queueRefs])].filter(Boolean);
}

/**
 * Has CI already run green on the code this main push brought in? True when one candidate (the merged build branch's
 * head, a queue branch) holds the same files as HEAD outside _claude/ and has a successful run of this workflow.
 * Anything that cannot be read counts as not tested: main then runs its own CI.
 */
export async function mergeTested({ before = '', repo = process.env.GITHUB_REPOSITORY, token = process.env.GH_TOKEN, workflow = process.env.GITHUB_WORKFLOW } = {}) {
  // the queue heads only: on a shallow clone a plain fetch of a new branch brings its whole history, and the compare below needs just the tip
  const tips = git(['rev-parse', '--is-shallow-repository']).out === 'true' ? ['--depth=1'] : [];
  spawnSync('git', ['fetch', '-q', '--no-tags', ...tips, 'origin', '+refs/heads/queue/*:refs/remotes/origin/queue/*'], { cwd: ROOT, encoding: 'utf8', timeout: 120000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  const queueRefs = lines(git(['for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/queue/']).out);
  const range = before && !/^0+$/.test(before) && git(['cat-file', '-e', `${before}^{commit}`]).code === 0 ? `${before}..HEAD` : 'HEAD~1..HEAD';
  const parents = lines(git(['log', '--first-parent', '--format=%P', range]).out).map((l) => l.split(/\s+/));
  for (const sha of testedCandidates({ parents, queueRefs })) {
    const d = git(['diff', '--name-only', '--no-renames', sha, 'HEAD']);
    if (d.code || !sameCode(lines(d.out))) continue;
    if (!repo || !token) return { tested: false, why: 'no token to read the run' };
    if (await greenRun(sha, { repo, token, workflow })) return { tested: true, sha };
  }
  return { tested: false };
}

async function main(argv) {
  const opt = (n, d = '') => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] ?? d : d; };
  const [cmd = 'help', ...rest] = argv;
  if (cmd === 'files') return console.log(JSON.stringify(scopeFor(rest)));
  if (cmd === 'parts') {
    const say = (o, why, files) => {
      const on = [...PARTS, ...Object.keys(WEB_APPS)].filter((k) => o[k]);
      console.error(`ci-scope: ${o.mode ?? 'dry run'}; ${files[0] === '*' ? 'no base: everything' : `${files.length} file(s)`}; parts ${on.join(', ') || 'none'}`);
      for (const [k, f] of Object.entries(why)) console.error(`  ${k}: ${f}`);
    };
    if (opt('event')) {
      const event = opt('event'); const ref = opt('ref'); const before = opt('before');
      // no base to compare with (main itself, a brand-new history, a clone too shallow to read the diff): treat it as touching everything
      const files = changedFiles({ event, ref, before, base: opt('base'), head: opt('head'), say: (m) => console.error(`ci-scope: ${m}`) }) || ['*'];
      const onMain = event === 'push' && ref === 'main';
      const runOnMain = readFlag();
      const tested = onMain && !runOnMain ? (await mergeTested({ before })).tested : false;
      const o = partsOutputs({ event, ref, files, runOnMain, tested });
      for (const [k, v] of Object.entries(o)) console.log(`${k}=${v}`);
      if (onMain) console.error(`ci-scope: ${FLAG_KEY} is ${runOnMain ? 'on' : 'off'}${runOnMain ? '' : `; this code ${tested ? 'already has a green run' : 'has no green run on record'}`}`);
      return say(o, files[0] === '*' ? {} : partsFor(files).why, files);
    }
    let files = rest.filter((x) => !x.startsWith('--'));
    if (opt('range')) {
      const [a, b] = opt('range').split(/\.{2,3}/);
      const d = diffFiles(a, b || 'HEAD');
      if (!d.files) { console.error(`ci-scope: ${d.how}`); process.exitCode = 1; return; }
      files = d.files;
    }
    const o = partsFor(files);
    console.log(JSON.stringify(o));
    return say(o, o.why, files);
  }
  if (cmd === 'flag') {
    const [sub = 'get', v = ''] = rest;
    if (sub === 'get') return console.log(JSON.stringify({ ok: true, [FLAG_KEY]: argv.includes('--file') ? readFlag() : readFlagLive(), file: FLAG_REL }));
    const value = /^(on|true|1|yes)$/i.test(v) ? true : /^(off|false|0|no)$/i.test(v) ? false : null;
    if (sub !== 'set' || value === null) { console.error('usage: ci-scope.mjs flag [get] [--file] | flag set <on|off> [--publish]'); process.exitCode = 2; return; }
    const r = argv.includes('--publish') ? await publishFlag(value, { by: opt('by', 'cli') }) : { ok: true, value: writeFlag(value) };
    console.log(JSON.stringify({ ...r, [FLAG_KEY]: r.ok ? r.value : undefined, file: FLAG_REL }));
    if (!r.ok) process.exitCode = 1;
    return;
  }
  if (cmd === 'light') {
    const files = changedFiles({ event: 'pull_request', ref: '' }) || [];
    const cmds = lightCommands(files, { exists: (p) => existsSync(join(ROOT, p)), list: (d) => { try { return lines(git(['ls-files', d]).out).filter((f) => !f.slice(d.length + 1).includes('/') || /\/land\//.test(f)).map((f) => f.slice(d.length + 1)); } catch { return []; } } });
    if (!argv.includes('--run')) return console.log(cmds.join('\n'));
    for (const c of cmds) {
      console.log(`== ${c}`);
      const r = spawnSync('bash', ['-c', c], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, AXF_BUILD_PROFILE: 'all' } });
      if (r.status !== 0) { console.error(`light check failed: ${c}`); process.exitCode = 1; return; }
    }
    return;
  }
  console.log('usage: ci-scope.mjs parts --event <e> --ref <r> [--before <sha>] [--base <sha>] [--head <sha>] | parts --range <a>..<b> | parts <file>… | flag [get] | flag set <on|off> [--publish] | files <file>… | light [--run]');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
}
