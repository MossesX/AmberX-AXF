#!/usr/bin/env node
/**
 * CI scope (build rule ci-only-what-changed; Brett Nov 4 2026: "We're paying to do these CI checks twice."). Decides,
 * from the files a change touches, which parts of the repo it touched and so which CI jobs it needs, and whether a push
 * to main is code CI already tested before the merge. Plain Node, no install, no model calls.
 * `.github/workflows/android.yml`'s `ci-scope` job runs it first and every other job reads its outputs.
 *
 *   node framework/cli/ci-scope.mjs parts --event <e> --ref <r> [--before <sha>] [--base <sha>] [--head <sha>]   GitHub Actions outputs (key=value lines)
 *   node framework/cli/ci-scope.mjs parts --range <a>..<b> | parts <file>…          dry run: the parts of a range or of these paths (JSON)
 *   node framework/cli/ci-scope.mjs flag [get] [--mirror] | flag set <on|off> [--no-mirror] | flag sync   the VPS switch runOnMainAfterMerge
 *                                                                                   and its copy, the repo variable AXF_CI_RUN_ON_MAIN
 *   node framework/cli/ci-scope.mjs files <file>…                                   the light-check scope of these paths (JSON)
 *   node framework/cli/ci-scope.mjs light [--run]                                   the light checks for this change (or run them)
 *   node framework/cli/ci-scope.mjs tests [--run] [--json] [--job engine|console|plugins|all] [--base <ref> | --range <a>..<b> | <file>…]
 *                                                                                   the tests this change needs (against origin/main, plus
 *                                                                                   uncommitted files), or run them: what CI runs (the PR's whole set)
 *   node framework/cli/ci-scope.mjs tests --step [--run] [--json] [--since <commit>] [--timeout <s>] [<file>…]
 *                                                                                   a build step's own tests only: those of the files it
 *                                                                                   touched (given, else its uncommitted files plus its
 *                                                                                   commits since <commit>), each with a time limit
 *   node framework/cli/ci-scope.mjs run --job engine|console|plugins [--ids "<ids>|*"] [--plugins "<folders>|*"]
 *                                                                                   CI: run the selection the ci-scope job put in its outputs
 *
 * When the workflow runs at all (Brett, Nov 28 2026): a push to main, or a workflow_dispatch. It has
 * no pull_request trigger: a branch gets its CI run by a workflow_dispatch on that branch.
 *
 * Parts (one workflow output each): android, web, console, server, framework, devconsole, docs-only. PART_RULES below is the path →
 * part map; a path nothing lists counts as every part (an unknown path is never skipped).
 *
 * Modes:
 *   full           a branch (workflow_dispatch): the jobs of the parts the change touches;
 *   everything     a workflow_dispatch on main: every part, whatever changed;
 *   main-skip      a push to main while runOnMainAfterMerge is off (the VPS setting; CI reads the repo variable
 *                  AXF_CI_RUN_ON_MAIN, its copy; off is the default) and
 *                  the merged code already has a green run of this workflow: nothing runs again;
 *   main-untested  a push to main while the switch is off, but no green run is on record for this code (a CI skip, a
 *                  push by hand): the jobs of the touched parts run;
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
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

export const SCOPE_FRAME = 'ci-scope@1';
/** The jobs (and app builds inside the console job) a change can need. */
export const KEYS = Object.freeze(['engine', 'console', 'molly', 'walkthrough', 'android', 'devconsole']);
const ALL = Object.freeze(Object.fromEntries(KEYS.map((k) => [k, true])));

/*
 * Files every build rewrites on its own (the tracker, the plan, the libraries index) and a check kept in a file of its
 * own (framework/cli/ci-checks.d/<id>.json). They are data the always-on checks read (validate, tracker --check,
 * check-ci-scope in the cheap job; the `always` checks in the sweep), so on their own they turn on no heavy job: not
 * the old console's job (re-bake and build, theme swap, library templates, Python smoke, plugin tests), not X Gallery,
 * not Android. A ci-checks.d file also runs its own check (the id = the file's name) wherever the sweep runs.
 */
export const GENERATED = /^(tracker\.json|framework\/plan\/plan\.json|framework\/catalog\/libraries\.json|framework\/cli\/ci-checks\.d\/[^/]+\.json)$/;
/** The new console (Dev Console 2.0): its own part, `devconsole`, and its own checks (those listing a path under it). */
export const DEVCONSOLE = /^apps\/devconsole\//;
export const DEVCONSOLE_REL = 'apps/devconsole/';

/** Paths → what they need, first match wins. Anything not listed runs everything (an unknown path is never skipped). */
export const RULES = Object.freeze([
  // the shared framework every app bakes, the fixtures both ports must match, and CI itself: everything
  { re: /^\.github\//, needs: 'all' },
  { re: /^framework\/(core|react|ui|schemas|libs|assets)\//, needs: 'all' },
  { re: /^framework\/spec\/fixtures\//, needs: 'all' },
  { re: /^framework\/android\//, needs: ['engine', 'android'] },
  { re: GENERATED, needs: ['engine'] },                     // generated data and a ci-checks.d file: the sweep's always-on checks only
  { re: /^framework\//, needs: ['engine', 'console'] },
  { re: /^apps\/console-web\//, needs: ['engine', 'console'] },
  { re: DEVCONSOLE, needs: ['engine', 'devconsole'] },      // the new console: its own key, never the old console's
  { re: /^apps\/molly\//, needs: ['engine', 'console', 'molly'] },
  { re: /^apps\/walkthrough-studio\//, needs: ['engine', 'console', 'walkthrough'] },
  { re: /^apps\/(console|console-droid|voicevault|axhub-android|phone-connect)\//, needs: ['engine', 'android'] },
  { re: /^apps\/demo\//, needs: ['engine'] },
  { re: /^deploy\//, needs: ['engine', 'console'] },
  // data and docs: the builds store, tracker and manifests are checked by the engine sweep
  { re: /^_claude\//, needs: ['engine'] },
  { re: /^(tracker\.json|project\.manifest\.json|\.mcp\.json)$/, needs: ['engine'] },
  { re: /^[^/]+\.md$/, needs: [] },
  { re: /^\.(gitignore|gitattributes)$/, needs: [] },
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
export const PARTS = Object.freeze(['android', 'web', 'console', 'server', 'framework', 'devconsole', 'docs-only']);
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
 *   devconsole the new console (apps/devconsole/): its own checks in the engine and console jobs, never the old
 *              console's re-bake and build, theme swap, library templates, Python smoke, plugin tests, X Gallery or
 *              Android (workflow output `devconsole`);
 *   docs-only  every changed file is docs or status data: no heavy job.
 */
export const PART_RULES = Object.freeze([
  // CI itself, the shared framework every app bakes and the fixtures both ports must match: everything
  { re: /^\.github\//, parts: 'all' },
  { re: /^framework\/(core|react|ui|schemas|libs|assets)\//, parts: 'all' },
  { re: /^framework\/spec\/fixtures\//, parts: 'all' },
  { re: /^framework\/android\//, parts: ['android'] },
  { re: /^framework\/python\//, parts: ['server', 'framework'] },
  // generated data (tracker, plan, libraries index) and a ci-checks.d file: no heavy job of their own; the cheap job
  // (validate, tracker --check, check-ci-scope) reads them, and they ride along with whatever else the change touches
  { re: GENERATED, parts: [] },
  { re: /^framework\//, parts: ['framework', 'console'] },
  { re: /^apps\/console-web\/(server\/|plugins\/[^/]+\/server\/|.*\.py$|.*requirements[^/]*\.txt$)/, parts: ['console', 'server'] },
  { re: /^apps\/console-web\//, parts: ['console', 'web'] },
  // the new console: part `devconsole`, workflow output `devconsole` (needs.ci-scope.outputs.devconsole); step 2 of
  // build p-bfe46a13 wires .github/workflows/android.yml to it
  { re: DEVCONSOLE, parts: ['devconsole'] },
  { re: /^apps\/(molly|walkthrough-studio)\//, parts: ['web'] },
  { re: /^apps\/(console|console-droid|voicevault|axhub-android|phone-connect)\//, parts: ['android'] },
  { re: /^apps\/demo\//, parts: ['framework'] },          // validated by the sweep; deploy.yml builds and publishes it
  { re: /^apps\/xgallery-mockup\//, parts: ['framework'] }, // static mockup: xgallery-mockup.yml builds and publishes it
  { re: /^(deploy|services)\//, parts: ['framework', 'console'] },
  { re: /^(tracker\.json|project\.manifest\.json|\.mcp\.json)$/, parts: ['framework'] },
  // docs and status data: nothing heavy (the always-on cheap checks still read the tracker and the framework data)
  { re: /^_claude\//, parts: [] },
  { re: /^docs\//, parts: [] },
  { re: /^[^/]+\.md$/, parts: [] },
  { re: /^\.(gitignore|gitattributes)$/, parts: [] },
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

/** The parts of a change: { android, web, console, server, framework, devconsole, 'docs-only', molly, walkthrough, files, why }. */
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
 *   runOnMain: the switch runOnMainAfterMerge (CI: the repo variable AXF_CI_RUN_ON_MAIN); tested: (main pushes) this code already has a green run.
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

// ------------------------------------------------------------------ the switch runOnMainAfterMerge (a VPS setting)

/*
 * Run CI on main after a merge. Changing it commits nothing to main (rule 46). The one source is the VPS settings
 * store: <AXF_CONSOLE_ROOT | AXF_ROOT | /opt/axf | this repo>/.axf-console/ci-scope.json (AXF_CI_SCOPE_FILE: that file
 * instead; tests, a scratch console). A runner on GitHub cannot read the VPS, so the store keeps one copy there: the
 * repo's Actions variable AXF_CI_RUN_ON_MAIN (on | off), written before the VPS file changes, so the two never disagree.
 * The workflow hands that variable to `parts` as the env AXF_CI_RUN_ON_MAIN; unset or anything but "on" is off (the default).
 */
export const FLAG_KEY = 'runOnMainAfterMerge';
export const FLAG_VAR = 'AXF_CI_RUN_ON_MAIN';
export const FLAG_REL = '.axf-console/ci-scope.json';
const FLAG_DOC = Object.freeze({
  $axf: SCOPE_FRAME,
  description: `The VPS setting "Run CI on main after a merge" (runOnMainAfterMerge; framework/cli/ci-scope.mjs). Off (the default): a build's branch is tested once with the latest main pulled in and lands one at a time, so main is not tested a second time. CI reads its copy, the repo Actions variable ${FLAG_VAR}. Changed from the console setting (the same over REST, MCP, the CLI and voice) or with \`node framework/cli/ci-scope.mjs flag set on|off\`; never committed to main.`,
  [FLAG_KEY]: false,
});
/** Where the VPS keeps the switch. */
export function flagFile(file, env = process.env) {
  if (file) return file;
  if (env.AXF_CI_SCOPE_FILE) return env.AXF_CI_SCOPE_FILE;
  const root = env.AXF_CONSOLE_ROOT || env.AXF_ROOT || (existsSync('/opt/axf/.axf-console') ? '/opt/axf' : ROOT);
  return join(root, FLAG_REL);
}
const flagFrom = (text) => { try { return JSON.parse(text)?.[FLAG_KEY] === true; } catch { return false; } };

/** The switch as the VPS file says: true only when it holds runOnMainAfterMerge: true (missing or unreadable = off). */
export function readFlag(file) {
  try { return flagFrom(readFileSync(flagFile(file), 'utf8')); } catch { return false; }
}

/** The switch as CI sees it: the env AXF_CI_RUN_ON_MAIN (the repo variable) says "on". Anything else is off. */
export const ciFlag = (env = process.env) => String(env[FLAG_VAR] ?? '').trim().toLowerCase() === 'on';

/** The file text for a value; keeps any other keys of the current text. */
export function flagText(value, current = '', extra = {}) {
  let doc = {}; try { doc = JSON.parse(current); } catch { /* new */ }
  return `${JSON.stringify({ ...FLAG_DOC, ...(doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {}), ...extra, description: FLAG_DOC.description, [FLAG_KEY]: value === true }, null, 2)}\n`;
}

/** Write the VPS file (no mirror); answers what it now reads. */
export function writeFlag(value, file, extra = {}) {
  const f = flagFile(file); let cur = ''; try { cur = readFileSync(f, 'utf8'); } catch { /* new */ }
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.tmp-${process.pid}`; writeFileSync(tmp, flagText(value, cur, extra)); renameSync(tmp, f);
  return readFlag(f);
}

/** owner/name of the repo CI runs in: GITHUB_REPOSITORY, else the origin remote of `root`. */
export async function flagRepo({ root = ROOT, env = process.env } = {}) {
  const gh = await import('./github.mjs');
  if (gh.validRepo(env.GITHUB_REPOSITORY || '')) return env.GITHUB_REPOSITORY;
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? gh.parseRepo(r.stdout.trim()) : null;
}

/**
 * Put the value in the repo's Actions variable AXF_CI_RUN_ON_MAIN (update it, or create it when GitHub has none).
 * The token is the GitHub App's (github.mjs githubToken); it needs "Variables: read and write" on the repo.
 */
export async function mirrorFlag(value, { repo, root = ROOT, client } = {}) {
  const gh = await import('./github.mjs');
  const slug = repo || await flagRepo({ root });
  if (!slug) return { ok: false, error: 'no GitHub repo (set GITHUB_REPOSITORY or an origin remote on github.com)' };
  const api = client || gh.createGitHub({ userAgent: 'axf-ci-scope' });
  const body = { name: FLAG_VAR, value: value === true ? 'on' : 'off' };
  try {
    const r = await api.call('PATCH', gh.repoPath(slug, ['actions', 'variables', FLAG_VAR]), body);
    if (r.status === 404) await api.json('POST', gh.repoPath(slug, ['actions', 'variables']), body);
    else if (r.status < 200 || r.status >= 300) throw new gh.GitHubError(r.status, `GitHub ${r.status}`);
    return { ok: true, repo: slug, variable: FLAG_VAR, value: body.value };
  } catch (e) {
    const why = String(e?.message || e).slice(0, 200);
    const perm = /\b(403|404)\b/.test(why) ? ': give the GitHub App "Variables: read and write" on the repo (GitHub → Settings → Developer settings → GitHub Apps → Permissions), accept the new permission on the install, then save the setting again' : '';
    return { ok: false, error: `the repo variable ${FLAG_VAR} on ${slug} was not written (${why})${perm}` };
  }
}

/** The repo variable as GitHub has it now: 'on' | 'off' | '' (not set) | null (cannot read). */
export async function mirroredFlag({ repo, root = ROOT, client } = {}) {
  const gh = await import('./github.mjs');
  const slug = repo || await flagRepo({ root });
  if (!slug) return null;
  const api = client || gh.createGitHub({ userAgent: 'axf-ci-scope' });
  try {
    const r = await api.call('GET', gh.repoPath(slug, ['actions', 'variables', FLAG_VAR]));
    if (r.status === 404) return '';
    if (r.status < 200 || r.status >= 300) return null;
    return String(JSON.parse(r.body.toString('utf8'))?.value ?? '').trim().toLowerCase();
  } catch { return null; }
}

/**
 * Change the switch: the repo variable first, then the VPS file, so CI and the VPS never disagree (a refused mirror
 * changes nothing). mirror: false writes the file only (tests, a scratch console). Nothing is committed anywhere.
 */
export async function setFlag(value, { file, by = 'console', mirror = true, repo, root = ROOT, client, now = () => new Date() } = {}) {
  const v = value === true;
  if (mirror) {
    const m = await mirrorFlag(v, { repo, root, client });
    if (!m.ok) return { ok: false, error: m.error };
  }
  const read = writeFlag(v, file, { setBy: String(by).slice(0, 80), setAt: now().toISOString(), mirrored: mirror ? FLAG_VAR : false });
  return { ok: true, value: read, mirrored: mirror };
}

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
  if (files.map(clean).includes('framework/cli/ci-scope.mjs') || files.map(clean).some((f) => f.startsWith('.github/'))) cmds.push('node framework/spec/check-ci-scope.mjs');
  return cmds;
}

// ------------------------------------------------------------------ tests in scope (one source for CI and a build's test step)

/*
 * Which tests a change runs (Brett Dec 16 2026: "test only what changed"). Parts above decide which jobs run; this
 * decides what runs inside them:
 *   checks   the entries of framework/cli/ci-checks.mjs (the Build engine sweep and the console job's web/Python
 *            tests) whose paths a changed file starts with, plus the `always` scanners on any code change;
 *   plugins  the console plugins whose own tests run: the ones the change touches plus every plugin that needs them
 *            (plugin.json requires / optional against provides), transitively. A change outside the plugins (console
 *            app, framework tools, deploy …) runs every plugin's tests, since any of them may use it.
 * Everything runs when a changed file is shared framework code or CI itself (SHARED), when a code path is listed by no
 * check and is no plugin file (an unknown path is never skipped), or when there is no file list at all.
 * The new console (apps/devconsole/) is apart: its files run the checks covering them, never every old console
 * plugin's tests, and a path under it no new-console check lists (a check with a path under apps/devconsole/) runs
 * every new-console check, not everything. GENERATED files run only the always-on checks (and a ci-checks.d file its
 * own check): the checks that merely list them (the plan, the libraries index) are not picked for them.
 */
export const SHARED = Object.freeze([/^\.github\//, /^framework\/(core|react|ui|schemas|libs|assets)\//, /^framework\/spec\/fixtures\//]);
export const PLUGINS_REL = 'apps/console-web/plugins';
/** The jobs whose checks come from the registry. */
export const TEST_JOBS = Object.freeze(['engine', 'console']);

/** The check registry (framework/cli/ci-checks.mjs) of a checkout. */
export async function loadChecks(root = ROOT) {
  const { pathToFileURL } = await import('node:url');
  return (await import(pathToFileURL(join(root, 'framework/cli/ci-checks.mjs')).href)).CHECKS;
}

/** The plugin graph of a checkout: [{ folder, id, caps: [capability…], needs: [entry…] }] read from every plugin.json. */
export function pluginGraph({ root = ROOT, list } = {}) {
  const dir = join(root, PLUGINS_REL);
  let names = list;
  if (!names) { try { names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { names = []; } }
  const out = [];
  for (const folder of names.filter((n) => !n.startsWith('_') && !n.startsWith('.')).sort()) {
    let m; try { m = JSON.parse(readFileSync(join(dir, folder, 'plugin.json'), 'utf8')); } catch { continue; }
    const strip = (e) => String(e).replace(/^service:/, '');
    out.push({
      folder, id: String(m.id || ''),
      caps: (m.provides || []).filter((p) => /^service:/.test(p)).map(strip),
      needs: [...(m.requires || []), ...(m.optional || [])].map(String),
    });
  }
  return out;
}

/** The plugins whose tests a change to `touched` runs: those plugins and every plugin needing one of them, transitively. */
export function pluginsToTest(touched, graph = []) {
  const by = new Map(graph.map((p) => [p.folder, p]));
  const seen = new Set(touched);
  const queue = [...touched];
  while (queue.length) {
    const p = by.get(queue.shift());
    if (!p) continue;
    const mine = new Set([...p.caps, ...(p.id ? [`plugin:${p.id}`] : [])]);
    for (const q of graph) {
      if (seen.has(q.folder)) continue;
      if (q.needs.some((e) => mine.has(e) || mine.has(e.replace(/^service:/, '')))) { seen.add(q.folder); queue.push(q.folder); }
    }
  }
  return [...seen].sort();
}

const covers = (check, f) => (check.paths || []).some((p) => f.startsWith(p));
const isDoc = (f) => { const n = partsOf(f); return Array.isArray(n) && n.length === 0; };

/**
 * The tests a change runs: { all, why, checks: { engine: '*' | [id…], console: '*' | [id…] }, plugins: '*' | [folder…],
 * touchedPlugins, unknown: [path…] }. files: the changed paths (null or ['*'] = unknown: everything).
 */
export function testScope(files, { checks = [], graph = [] } = {}) {
  const everything = (why) => ({ all: true, why, checks: Object.fromEntries(TEST_JOBS.map((j) => [j, '*'])), plugins: '*', touchedPlugins: [], unknown: [] });
  if (!files || files[0] === '*') return everything('no list of changed files');
  const list = files.map(clean).filter(Boolean);
  const picked = new Set(); const touched = new Set(); const unknown = [];
  let code = false; let outsidePlugins = false; let allDevconsole = false; let dev = false;
  const devChecks = checks.filter((c) => (c.paths || []).some((p) => p.startsWith(DEVCONSOLE_REL)));
  for (const f of list) {
    if (SHARED.some((re) => re.test(f))) return everything(`shared code: ${f}`);
    if (GENERATED.test(f)) {
      code = true;
      const own = f.match(/^framework\/cli\/ci-checks\.d\/([^/]+)\.json$/);
      if (own && checks.some((c) => c.id === own[1])) picked.add(own[1]);
      continue;
    }
    if (isDoc(f)) continue;
    code = true;
    if (DEVCONSOLE.test(f)) {
      dev = true;
      checks.filter((c) => covers(c, f)).forEach((c) => picked.add(c.id));
      if (!devChecks.some((c) => covers(c, f))) allDevconsole = true;
      continue;
    }
    const m = f.match(new RegExp(`^${PLUGINS_REL}/([^/]+)/`));
    const inPlugin = m && !m[1].startsWith('_') && !m[1].startsWith('.');
    if (inPlugin) touched.add(m[1]); else outsidePlugins = true;
    const hits = checks.filter((c) => covers(c, f));
    hits.forEach((c) => picked.add(c.id));
    if (!hits.length && !inPlugin) unknown.push(f);
  }
  if (unknown.length) return { ...everything(`no check lists ${unknown[0]}${unknown.length > 1 ? ` (+${unknown.length - 1} more)` : ''}`), unknown };
  if (allDevconsole) devChecks.forEach((c) => picked.add(c.id));
  if (code) checks.filter((c) => c.always).forEach((c) => picked.add(c.id));
  const byJob = Object.fromEntries(TEST_JOBS.map((j) => [j, checks.filter((c) => c.job === j && picked.has(c.id)).map((c) => c.id)]));
  const plugins = outsidePlugins ? '*' : pluginsToTest([...touched], graph);
  const why = outsidePlugins ? 'code outside the console plugins: every plugin\'s tests' : [`${touched.size} plugin(s) changed`, dev && 'the new console\'s checks', allDevconsole && 'a new-console path no check lists: every new-console check'].filter(Boolean).join('; ');
  return { all: false, why, checks: byJob, plugins, touchedPlugins: [...touched].sort(), unknown: [] };
}

/** One plugin's own tests, found in its folder (the same files CI ran by glob): test.py, toolbar.test.mjs, test.mts. */
export function pluginTestCommands(folder, { exists = (p) => existsSync(join(ROOT, p)) } = {}) {
  const dir = `${PLUGINS_REL}/${folder}`;
  const out = [];
  if (exists(`${dir}/test.py`)) out.push({ id: `plugin:${folder}:test.py`, run: `python3 ${dir}/test.py` });
  if (exists(`${dir}/toolbar.test.mjs`)) out.push({ id: `plugin:${folder}:toolbar.test.mjs`, run: `node ${dir}/toolbar.test.mjs` });
  if (exists(`${dir}/test.mts`)) out.push({ id: `plugin:${folder}:test.mts`, run: `node --experimental-strip-types ${dir}/test.mts` });
  return out;
}

/** The plugin-scope condition every plugin's own workflow step carries (`run: … # axf-plugin:<folder>`). */
export const pluginStepIf = (folder) => `\${{ needs.ci-scope.outputs.plugins == '*' || contains(needs.ci-scope.outputs.plugins, ' ${folder} ') }}`;

/**
 * The plugin steps of the workflow: every single-line `run:` marked `# axf-plugin:<folder>` in the engine and console
 * jobs, with its `if:` ({ folder, run, scoped, line }). scoped = it carries pluginStepIf(folder); unscoped ones run always.
 */
export function workflowPluginSteps(text) {
  const lines = String(text).split('\n');
  const out = []; let job = ''; let step = null;
  const flush = () => { if (step?.run && step.folder && TEST_JOBS.includes(job)) out.push({ ...step, job }); };
  lines.forEach((l, i) => {
    let m;
    if ((m = l.match(/^  ([a-z][\w-]*):\s*$/))) { flush(); step = null; job = m[1]; return; }
    if (/^      - /.test(l)) { flush(); step = { if: '', run: '', folder: '', line: i + 1 }; }
    if (!step) return;
    if ((m = l.match(/^      (?:- |  )if: (.+)$/))) step.if = m[1].trim();
    if ((m = l.match(/^      (?:- |  )run: (?!\|)(.+?)\s+#\s*axf-plugin:([\w-]+)\s*$/))) { step.run = m[1].replace(/\s+#\s.*$/, '').trim(); step.folder = m[2]; }
  });
  flush();
  return out.map((s) => ({ folder: s.folder, job: s.job, run: s.run, line: s.line, scoped: s.if === pluginStepIf(s.folder), if: s.if }));
}

/** The GitHub Actions outputs of a scope: engine-checks, console-checks ('*' | ids, space separated), plugins ('*' | ' a b ' | ''). */
export function testOutputs(scope, { mode = 'full' } = {}) {
  if (mode === 'main-skip') return { 'engine-checks': '', 'console-checks': '', plugins: '' };
  if (mode === 'everything') return { 'engine-checks': '*', 'console-checks': '*', plugins: '*' };
  const ids = (v) => (v === '*' ? '*' : v.join(' '));
  return {
    'engine-checks': ids(scope.checks.engine),
    'console-checks': ids(scope.checks.console),
    plugins: scope.plugins === '*' ? '*' : scope.plugins.length ? ` ${scope.plugins.join(' ')} ` : '',
  };
}

/** Parse an output back: '*' → '*', else the list of words. */
const words = (v) => (String(v ?? '').trim() === '*' ? '*' : String(v ?? '').split(/\s+/).filter(Boolean));

/**
 * The commands a scope runs, in order: [{ id, job, run }]. job: engine | console | plugins | all. For `plugins` (and
 * `all`): each plugin's own tests (pluginTestCommands) and the workflow's plugin steps (workflowPluginSteps) in scope.
 */
export function testCommands({ job = 'all', checks = [], engine = '*', console: con = '*', plugins = '*', workflow = '', exists, folders = [] } = {}) {
  const out = [];
  const pick = (j, sel) => { const s = words(sel); for (const c of checks.filter((x) => x.job === j)) if (s === '*' || s.includes(c.id)) out.push({ id: c.id, job: j, run: c.run }); };
  if (job === 'engine' || job === 'all') pick('engine', engine);
  if (job === 'plugins' || job === 'all') {
    const p = words(plugins);
    const inScope = (f) => p === '*' || p.includes(f);
    for (const f of (p === '*' ? folders : p)) for (const c of pluginTestCommands(f, exists ? { exists } : undefined)) out.push({ ...c, job: 'plugins' });
    for (const s of workflowPluginSteps(workflow)) if (!s.scoped || inScope(s.folder)) out.push({ id: `step:${s.folder}:${s.line}`, job: 'plugins', run: s.run });
  }
  if (job === 'console' || job === 'all') pick('console', con);
  return out;
}

/**
 * The framework rules (framework/schemas/framework-rules.json, rules that are on) a failed check enforces, one plain
 * line each, so CI says which rule the change broke, the same words `axf rules check` uses. [] when none or unreadable.
 */
export function brokenRules(checkId, root = ROOT) {
  try {
    const doc = JSON.parse(readFileSync(join(root, 'framework/schemas/framework-rules.json'), 'utf8'));
    return (doc.rules || []).map((r, i) => ({ ...r, n: i + 1 })).filter((r) => r.on && (r.checks || []).includes(checkId))
      .map((r) => `${checkId} enforces rule ${r.n}, "${r.title}" (${r.id}): ${r.text}`);
  } catch { return []; }
}

// ------------------------------------------------------------------ a step's own tests (tests --step)

/*
 * A build step tests only the files it touched (Brett Jan 1 2027: "I want all builds to only run any tests on what was
 * touched, except the end."). The whole set (testScope above, what CI runs) runs once, on the PR, when every step is in;
 * a step asks for its own tests only:
 *   - a touched file that is itself a test runs;
 *   - the tests next to a touched file: in its folder, `<stem>.test.<ext>` and any test there that imports it
 *     (`./<stem>`), and the folder tests of the plugin or library it sits in (test.py, test.mjs, test.mts,
 *     <folder>.test.ts …);
 *   - the spec check named after it (framework/spec/check-<stem>.mjs | .mts);
 *   - the registry checks (ci-checks.mjs) that list that exact file, whose command names it, or (assets only) that list
 *     the asset type's own folder (framework/assets/<type>/); a ci-checks.d file runs its own check.
 * A folder a check lists is never widened to "everything under it", and a shared framework file never turns into
 * "everything" here. A file nothing covers is said so, and nothing runs for it. Each test runs with a time limit.
 */
export const STEP_TIMEOUT_S = 600;
const TEST_NAME = /(^|\/)(test\.(py|mjs|mts)|[^/]+\.test\.(py|mjs|mts|ts|tsx|js))$/;
const UNIT = [/^(apps\/[^/]+\/plugins\/[^/]+\/)/, /^(framework\/libs\/[^/]+\/)/];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stemOf = (f) => f.split('/').pop().replace(/\.[^.]+$/, '');
const dirOf = (f) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : '');

/** How a test file runs on its own: python3, node, node --experimental-strip-types (a plugin's test.mts, as CI) or tsx. */
export function testRun(f) {
  if (/\.py$/.test(f)) return `python3 ${f}`;
  if (/\.(mjs|js)$/.test(f)) return `node ${f}`;
  if (/(^|\/)test\.mts$/.test(f)) return `node --experimental-strip-types ${f}`;
  return `npx -y tsx ${f}`;
}

/**
 * The tests of a step's own files: { step: true, tests: [{ id, run, for: [file…] }], uncovered: [file…], skipped:
 * [file…] (docs, status data, generated data) }. list(dir) = the file names in a folder; read(path) = a file's text.
 */
export function stepScope(files, { checks = [], list = () => [], read = () => '', exists = () => false } = {}) {
  const tests = new Map(); const uncovered = []; const skipped = [];
  const add = (id, run, f) => {
    const hit = [...tests.values()].find((x) => x.run === run);
    if (hit) { if (!hit.for.includes(f)) hit.for.push(f); return; }
    tests.set(id, { id, run, for: [f] });
  };
  const asTest = (p, f) => { const c = checks.find((x) => x.run === testRun(p) || x.run.split(/\s+/).includes(p)); add(c ? c.id : `test:${p}`, c ? c.run : testRun(p), f); };
  for (const f of [...new Set((files || []).map(clean).filter(Boolean))]) {
    if (GENERATED.test(f)) {
      const own = f.match(/^framework\/cli\/ci-checks\.d\/([^/]+)\.json$/);
      const c = own && checks.find((x) => x.id === own[1]);
      if (c) add(c.id, c.run, f); else skipped.push(f);
      continue;
    }
    if (isDoc(f)) { skipped.push(f); continue; }
    if ((TEST_NAME.test(f) || /^framework\/spec\/check-[^/]+\.(mjs|mts)$/.test(f)) && exists(f)) asTest(f, f);
    const dir = dirOf(f); const stem = stemOf(f); const base = f.slice(dir.length);
    const imports = new RegExp(`['"\`]\\.{1,2}/(?:[^'"\`]*/)?${esc(stem)}(?:\\.[cm]?[jt]sx?)?['"\`]`);
    for (const n of list(dir)) {
      const p = `${dir}${n}`;
      if (p === f || !TEST_NAME.test(n)) continue;
      if (n.startsWith(`${stem}.test.`) || (base !== n && imports.test(read(p)))) asTest(p, f);
    }
    const unit = UNIT.map((re) => f.match(re)?.[1]).find(Boolean);
    if (unit) {
      const name = unit.split('/').filter(Boolean).pop();
      for (const n of list(unit)) if (new RegExp(`^(test\\.(py|mjs|mts)|${esc(name)}\\.test\\.(ts|mts|mjs|tsx))$`).test(n)) asTest(`${unit}${n}`, f);
    }
    for (const ext of ['mjs', 'mts']) { const p = `framework/spec/check-${stem}.${ext}`; if (p !== f && exists(p)) asTest(p, f); }
    for (const c of checks) {
      const paths = c.paths || [];
      const asset = /^framework\/assets\/[^/]+\//.test(f) && paths.some((p) => p.endsWith('/') && p === f.match(/^framework\/assets\/[^/]+\//)[0]);
      if (paths.includes(f) || asset || c.run.split(/[\s;&|()]+/).includes(f)) add(c.id, c.run, f);
    }
    if (![...tests.values()].some((x) => x.for.includes(f))) uncovered.push(f);
  }
  return { step: true, tests: [...tests.values()], uncovered, skipped };
}

/** A step's files: those given, else its uncommitted and untracked files, plus what it committed since `since`. Never origin/main. */
export function stepFiles({ given = [], since = '', root = ROOT } = {}) {
  if (given.length) return [...new Set(given.map(clean).filter(Boolean))];
  const out = [...lines(git(['diff', '--name-only', '--no-renames', 'HEAD'], root).out), ...lines(git(['ls-files', '--others', '--exclude-standard'], root).out)];
  if (since) { const d = git(['diff', '--name-only', '--no-renames', since, 'HEAD'], root); if (d.code) throw new Error(`ci-scope: cannot read the step's commits since ${since}`); out.push(...lines(d.out)); }
  return [...new Set(out)];
}

/** Run commands one after another (bash -eo pipefail, repo root); every one runs, failures are listed at the end. timeoutS: a limit per command (0 = none). */
function runAll(cmds, { root = ROOT, timeoutS = 0 } = {}) {
  const failed = [];
  const limit = timeoutS > 0 && spawnSync('timeout', ['--version'], { stdio: 'ignore' }).status === 0;
  for (const c of cmds) {
    console.log(`::group::${c.id}`); console.log(`== ${c.run.split('\n')[0]}${c.run.includes('\n') ? ' …' : ''}`);
    const t0 = Date.now();
    // GNU timeout signals its whole process group, so a test's children go with it
    const r = limit
      ? spawnSync('timeout', ['-k', '10', String(timeoutS), 'bash', '-eo', 'pipefail', '-c', c.run], { cwd: root, stdio: 'inherit', env: process.env })
      : spawnSync('bash', ['-eo', 'pipefail', '-c', c.run], { cwd: root, stdio: 'inherit', env: process.env, ...(timeoutS > 0 ? { timeout: (timeoutS + 10) * 1000, killSignal: 'SIGKILL' } : {}) });
    console.log('::endgroup::');
    const s = ((Date.now() - t0) / 1000).toFixed(1);
    if (r.status !== 0) {
      failed.push(c.id);
      if (timeoutS > 0 && (r.status === 124 || r.status === 137 || r.signal)) console.log(`::error::${c.id} ran past its ${timeoutS}s limit`);
      console.log(`::error::${c.id} failed (${s}s): ${c.run.split('\n')[0]}`);
      for (const line of brokenRules(c.id, root)) console.log(`::error::${line}`);
    } else console.log(`ok ${c.id} (${s}s)`);
  }
  console.log(`ci-scope: ${cmds.length - failed.length}/${cmds.length} passed${failed.length ? `; failed: ${failed.join(', ')}` : ''}`);
  return failed;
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
 * merge commit but the first, for each commit of the push). Pure over what git answers.
 */
export function testedCandidates({ parents = [] } = {}) {
  return [...new Set(parents.flatMap((p) => p.slice(1)))].filter(Boolean);
}

/**
 * Has CI already run green on the code this main push brought in? True when one candidate (the merged build branch's
 * head) holds the same files as HEAD outside _claude/ and has a successful run of this workflow.
 * Anything that cannot be read counts as not tested: main then runs its own CI.
 */
export async function mergeTested({ before = '', repo = process.env.GITHUB_REPOSITORY, token = process.env.GH_TOKEN, workflow = process.env.GITHUB_WORKFLOW } = {}) {
  const range = before && !/^0+$/.test(before) && git(['cat-file', '-e', `${before}^{commit}`]).code === 0 ? `${before}..HEAD` : 'HEAD~1..HEAD';
  const parents = lines(git(['log', '--first-parent', '--format=%P', range]).out).map((l) => l.split(/\s+/));
  for (const sha of testedCandidates({ parents })) {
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
      const runOnMain = ciFlag();   // the repo variable AXF_CI_RUN_ON_MAIN, the copy of the VPS setting
      const tested = onMain && !runOnMain ? (await mergeTested({ before })).tested : false;
      const o = partsOutputs({ event, ref, files, runOnMain, tested });
      for (const [k, v] of Object.entries(o)) console.log(`${k}=${v}`);
      // the tests inside the jobs (ci-checks.mjs entries and console plugins): the same pick as `tests` on a build's checkout
      const scope = testScope(files, { checks: await loadChecks(), graph: pluginGraph() });
      for (const [k, v] of Object.entries(testOutputs(scope, { mode: o.mode }))) console.log(`${k}=${v}`);
      console.error(`ci-scope: tests ${scope.all ? `everything (${scope.why})` : `${scope.why}; engine ${scope.checks.engine.length}, console ${scope.checks.console.length} check(s); plugins ${scope.plugins === '*' ? 'all' : scope.plugins.join(' ') || 'none'}`}`);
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
    if (sub === 'get') {
      const out = { ok: true, [FLAG_KEY]: readFlag(), file: flagFile(), variable: FLAG_VAR };
      if (argv.includes('--mirror')) { const m = await mirroredFlag(); out.mirror = m; out.inSync = m === null ? null : (m === 'on') === out[FLAG_KEY]; }
      return console.log(JSON.stringify(out));
    }
    const value = /^(on|true|1|yes)$/i.test(v) ? true : /^(off|false|0|no)$/i.test(v) ? false : null;
    if (sub === 'sync') {   // write the VPS value to the repo variable again (after the GitHub App got its permission)
      const r = await mirrorFlag(readFlag());
      console.log(JSON.stringify({ ...r, [FLAG_KEY]: readFlag(), file: flagFile() }));
      if (!r.ok) process.exitCode = 1;
      return;
    }
    if (sub !== 'set' || value === null) { console.error('usage: ci-scope.mjs flag [get] [--mirror] | flag set <on|off> [--no-mirror] [--by <who>] | flag sync'); process.exitCode = 2; return; }
    const r = await setFlag(value, { by: opt('by', 'cli'), mirror: !argv.includes('--no-mirror') });
    console.log(JSON.stringify({ ...r, [FLAG_KEY]: r.ok ? r.value : undefined, file: flagFile(), variable: FLAG_VAR }));
    if (!r.ok) process.exitCode = 1;
    return;
  }
  if (cmd === 'tests' && argv.includes('--step')) {   // a build step: only the tests of the files it touched
    const checks = await loadChecks();
    const VALUED = ['--since', '--timeout', '--job', '--base', '--range'];
    const given = rest.filter((x, i) => !x.startsWith('--') && !VALUED.includes(rest[i - 1]));
    let files;
    try { files = stepFiles({ given, since: opt('since') }); } catch (e) { console.error(e.message); process.exitCode = 2; return; }
    const sc = stepScope(files, {
      checks,
      exists: (p) => existsSync(join(ROOT, p)),
      list: (d) => { try { return readdirSync(join(ROOT, d), { withFileTypes: true }).filter((x) => x.isFile()).map((x) => x.name); } catch { return []; } },
      read: (p) => { try { return readFileSync(join(ROOT, p), 'utf8'); } catch { return ''; } },
    });
    const timeoutS = Number(opt('timeout', String(STEP_TIMEOUT_S))) || STEP_TIMEOUT_S;
    console.error(`ci-scope: step mode; ${files.length} file(s) this step touched; ${sc.tests.length} test(s) of their own; the whole set runs once, on the PR`);
    for (const f of sc.uncovered) console.error(`ci-scope: no test covers ${f}: nothing runs for it`);
    if (argv.includes('--json')) { console.log(JSON.stringify({ ...sc, files, timeoutS })); if (!argv.includes('--run')) return; }
    else if (!argv.includes('--run')) { for (const c of sc.tests) console.log(`${c.id}\t${c.run.split('\n')[0]}\t(${c.for.join(', ')})`); return; }
    if (!sc.tests.length) { console.log('ci-scope: no tests of its own for the files this step touched'); return; }
    if (runAll(sc.tests, { timeoutS }).length) process.exitCode = 1;
    return;
  }
  if (cmd === 'tests' || cmd === 'run') {
    const checks = await loadChecks();
    const workflow = (() => { try { return readFileSync(join(ROOT, '.github/workflows/android.yml'), 'utf8'); } catch { return ''; } })();
    const graph = pluginGraph();
    const folders = graph.map((p) => p.folder);
    let sel;
    if (cmd === 'run') {   // CI: the job's selection comes from the ci-scope job's outputs
      sel = { job: opt('job', 'all'), engine: opt('ids', '*'), console: opt('ids', '*'), plugins: opt('plugins', '*') };
    } else {               // a build's test step (or by hand): what this checkout changed against main, committed or not
      const VALUED = ['--range', '--base', '--job'];
      let files = rest.filter((x, i) => !x.startsWith('--') && !VALUED.includes(rest[i - 1]));
      if (!files.length) {
        const [a, b] = (opt('range') || `${opt('base', 'origin/main')}...HEAD`).split(/\.{2,3}/);
        const d = diffFiles(a, b || 'HEAD');
        const wt = [...lines(git(['diff', '--name-only', '--no-renames', 'HEAD']).out), ...lines(git(['ls-files', '--others', '--exclude-standard']).out)];
        files = d.files ? [...new Set([...d.files, ...wt])] : null;
        if (!d.files) console.error(`ci-scope: ${d.how}: everything`);
      }
      const scope = testScope(files, { checks, graph });
      const o = testOutputs(scope);
      sel = { job: opt('job', 'all'), engine: o['engine-checks'], console: o['console-checks'], plugins: o.plugins };
      console.error(`ci-scope: ${files ? files.length : 'no'} changed file(s); ${scope.all ? `everything (${scope.why})` : scope.why}`);
      if (argv.includes('--json')) { console.log(JSON.stringify({ ...scope, files })); if (!argv.includes('--run')) return; }
    }
    // CI runs the workflow's own plugin steps itself; a build's test step runs them here
    const cmds = testCommands({ ...sel, checks, workflow: cmd === 'tests' ? workflow : '', folders });
    if (cmd === 'tests' && !argv.includes('--run')) { for (const c of cmds) console.log(`${c.id}\t${c.run.split('\n')[0]}`); return; }
    if (!cmds.length) { console.log(`ci-scope: no ${sel.job === 'all' ? '' : `${sel.job} `}tests in scope for this change`); return; }
    if (runAll(cmds).length) process.exitCode = 1;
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
  console.log('usage: ci-scope.mjs parts --event <e> --ref <r> [--before <sha>] [--base <sha>] [--head <sha>] | parts --range <a>..<b> | parts <file>… | flag [get] [--mirror] | flag set <on|off> [--no-mirror] | flag sync | files <file>… | light [--run] | tests [--run] [--json] [--job <j>] [--base <ref> | --range <a>..<b> | <file>…] | tests --step [--run] [--json] [--since <commit>] [--timeout <s>] [<file>…] | run --job <j> [--ids <ids>] [--plugins <folders>]');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
}
