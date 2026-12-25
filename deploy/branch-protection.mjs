#!/usr/bin/env node
/**
 * Branch protection for main: GitHub lets only green PRs into main, and only the commit Brett approved in the sandbox.
 * The sandbox gate creates this ruleset when main has none (`deploy/sandbox-gate.mjs --install`, and every pass of its
 * tick, as soon as the server's token may manage repository rules); a ruleset somebody switched off with `off` stays
 * off until `apply`. `show` changes nothing.
 *
 *   node deploy/branch-protection.mjs show [--json]        the exact ruleset, and what GitHub has now (read-only)
 *   … apply --yes                                          create or update the ruleset on GitHub
 *   … off --yes --why "<reason>"                           the emergency path: disable the ruleset (apply turns it on again)
 *
 * The ruleset ("main: green PRs only"), on the default branch:
 *   - changes reach main through a pull request only (no direct pushes, no approvals needed);
 *   - required status checks, branch up to date before the merge: the five jobs of .github/workflows/android.yml that
 *     report on every pull request (a job the CI scope skips reports "skipped", which GitHub counts as passed);
 *   - the commit status "Sandbox approval (Brett)": Brett approved that exact commit in the sandbox (the sandbox gate,
 *     deploy/sandbox-gate.mjs; written only by .github/workflows/merge-gate.yml for an answer the VPS signed);
 *   - no force pushes, no deleting main;
 *   - no bypass: admins and Brett included, a merge is only of a green, up-to-date PR.
 *
 * Token: AXF_GITHUB_ADMIN_TOKEN (needs Administration: read and write on the repository), else the token broker's.
 * Repository: AXF_GITHUB_REPO (owner/name), else origin's.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
export const RULESET_NAME = 'main: green PRs only';
/** GitHub Actions' app id: a required check only counts when Actions reported it (a status of the same name from a token does not). */
export const ACTIONS_APP_ID = 15368;
/** The jobs of .github/workflows/android.yml (their `name:`), each reported on every pull request. */
export const REQUIRED_CHECKS = Object.freeze([
  'CI scope (what changed)',
  'Light PR checks',
  'Build engine sweep (Node)',
  'Web Dev Console (React/TS) + Python API',
  'Gradle — framework modules, kernel tests, console APK',
]);
/**
 * The sandbox gate's commit status (deploy/sandbox-gate.mjs `GATE_CONTEXT`): written by .github/workflows/merge-gate.yml
 * on the one commit Brett approved in the sandbox. Required like the CI jobs, so no merge skips him, and with no bypass.
 */
export const GATE_CHECK = 'Sandbox approval (Brett)';

/** The ruleset as the REST API takes it (POST /repos/{owner}/{repo}/rulesets). Pure. */
export function ruleset({ enforcement = 'active', checks = REQUIRED_CHECKS, gate = GATE_CHECK } = {}) {
  return {
    name: RULESET_NAME,
    target: 'branch',
    enforcement,
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    bypass_actors: [],
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      { type: 'pull_request', parameters: { required_approving_review_count: 0, dismiss_stale_reviews_on_push: false, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false } },
      { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true, do_not_enforce_on_create: false, required_status_checks: [...checks, ...(gate ? [gate] : [])].map((context) => ({ context, integration_id: ACTIONS_APP_ID })) } },
    ],
  };
}

/** The `name:` of every job in a workflow file (to catch a renamed job before it blocks every merge). Pure. */
export function jobNames(yaml) {
  const out = []; let inJobs = false; let job = false;
  for (const line of String(yaml).split('\n')) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (!inJobs) continue;
    if (/^\S/.test(line)) break;
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(line)) { job = true; continue; }
    const m = job && /^ {4}name:\s*(.+?)\s*$/.exec(line);
    if (m) { out.push(m[1].replace(/^(['"])(.*)\1$/, '$2')); job = false; }
  }
  return out;
}
/** Required checks that no job of the workflow reports any more. Pure. */
export const missingChecks = (yaml, checks = REQUIRED_CHECKS) => { const names = jobNames(yaml); return checks.filter((c) => !names.includes(c)); };

// ------------------------------------------------------------------ GitHub

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : ''; };
const root = () => resolve(HERE, '..');

function token() {
  if (process.env.AXF_GITHUB_ADMIN_TOKEN) return process.env.AXF_GITHUB_ADMIN_TOKEN;
  try { return execFileSync(process.execPath, [join(root(), 'framework/cli/github-token.mjs'), 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop(); } catch { return ''; }
}
function repo() {
  if (process.env.AXF_GITHUB_REPO) return process.env.AXF_GITHUB_REPO;
  const url = spawnSync('git', ['-C', root(), 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout?.trim() ?? '';
  const m = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  if (!m) throw new Error('no GitHub repository: set AXF_GITHUB_REPO=owner/name');
  return m[1];
}
async function gh(method, path, body) {
  const t = token(); if (!t) throw new Error('no GitHub token: set AXF_GITHUB_ADMIN_TOKEN');
  const r = await fetch(`https://api.github.com${path}`, { method, headers: { authorization: `Bearer ${t}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'axf-branch-protection', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) {
    const why = r.status === 403 || r.status === 404 ? ' (this token cannot manage repository settings: give AXF_GITHUB_ADMIN_TOKEN a token with Administration: read and write on the repository)' : '';
    throw Object.assign(new Error(`GitHub ${method} ${path}: ${r.status} ${data?.message ?? text.slice(0, 200)}${why}`), { status: r.status });
  }
  return data;
}
async function current(slug) {
  const list = await gh('GET', `/repos/${slug}/rulesets?includes_parents=false`);
  const hit = (list ?? []).find((x) => x.name === RULESET_NAME);
  return hit ? gh('GET', `/repos/${slug}/rulesets/${hit.id}`) : null;
}

async function main() {
  const cmd = argv.find((a) => !a.startsWith('--') && a !== opt('why')) ?? 'show';
  const want = ruleset();
  const lost = missingChecks(readFileSync(join(root(), '.github/workflows/android.yml'), 'utf8'));
  if (lost.length) throw new Error(`required checks that .github/workflows/android.yml no longer reports (fix REQUIRED_CHECKS first, or every merge blocks): ${lost.join('; ')}`);
  const say = (o, text) => console.log(flag('json') ? JSON.stringify(o, null, 1) : text);

  if (cmd === 'show') {
    let now = null; let err = '';
    try { now = await current(repo()); } catch (e) { err = e.message; }
    return say({ ok: true, ruleset: want, current: now, error: err },
      `${JSON.stringify(want, null, 1)}\n\non GitHub now: ${err || (now ? `"${now.name}" ${now.enforcement}, ${now.rules?.length ?? 0} rule(s)` : 'no such ruleset')}`);
  }
  if (!flag('yes')) throw new Error(`${cmd} changes repository settings: add --yes (Brett only)`);
  const slug = repo();

  if (cmd === 'apply') {
    const now = await current(slug);
    const r = now ? await gh('PUT', `/repos/${slug}/rulesets/${now.id}`, want) : await gh('POST', `/repos/${slug}/rulesets`, want);
    return say({ ok: true, id: r.id, enforcement: r.enforcement, updated: !!now }, `ruleset "${r.name}" ${now ? 'updated' : 'created'} (${r.enforcement}) on ${slug}: ${REQUIRED_CHECKS.length} required checks and Brett's approval in the sandbox, up to date before merge, PRs only, no bypass`);
  }
  if (cmd === 'off') {
    if (!opt('why')) throw new Error('off needs --why "<reason>"');
    const now = await current(slug); if (!now) throw new Error(`no ruleset "${RULESET_NAME}" on ${slug}`);
    const r = await gh('PUT', `/repos/${slug}/rulesets/${now.id}`, { ...want, enforcement: 'disabled' });
    console.error(`${new Date().toISOString()} branch protection OFF on ${slug}: ${opt('why')}`);
    return say({ ok: true, id: r.id, enforcement: r.enforcement, why: opt('why') }, `ruleset "${r.name}" is ${r.enforcement}. Turn it back on: node deploy/branch-protection.mjs apply --yes`);
  }
  throw new Error(`unknown command ${cmd}: show | apply | off`);
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
