#!/usr/bin/env node
/**
 * Protect main so only the lander merges (rule 46, Amber's suggestion from the Tighten Up Watchdog review).
 *
 * NOT APPLIED. Brett has not decided this rule. Nothing runs this script on its own, and no session or step applies it:
 * it is a systems check banner item for Brett ("Protect main: only the lander merges"). Until he says yes, only the
 * dry run is used. Brett's steps, once he decides:
 *   1. node deploy/github/protect-main.mjs                              read the plan (changes nothing)
 *   2. node deploy/branch-protection.mjs status-key --yes               the builds-live deploy key, if the plan says it is missing
 *   3. node deploy/github/protect-main.mjs --apply --yes                create or update the ruleset on GitHub
 *   Undo: node deploy/branch-protection.mjs off --yes --why "<reason>"
 *
 *   node deploy/github/protect-main.mjs [--dry-run] [--json] [--lander-app <id>]   print what would be set, and what GitHub has now
 *   node deploy/github/protect-main.mjs --apply --yes [--lander-app <id>]          apply it (Brett only)
 *
 * What it sets: the ruleset of deploy/branch-protection.mjs ("main: green PRs only": PRs only, the CI checks green and
 * the branch up to date, no force push, no delete) plus restrict-updates, with exactly two bypass actors:
 *   - the lander's GitHub App (the app id of the console's github-app@1 credentials, framework/cli/github-app.mjs):
 *     the only identity that can move main, so a hand merge, an admin or a session's token cannot land anything;
 *   - deploy keys: the builds-live status snapshot (framework/cli/builds-live.mjs pushTarget) pushes its `[skip ci]`
 *     status-only commit straight to main with its own deploy key, so the live builds status keeps working.
 * It refuses to apply without the lander app (the restriction would then lock everyone out, the lander included) or
 * without the builds-live deploy key (the status commits would be refused).
 *
 * Token: AXF_GITHUB_ADMIN_TOKEN (Administration: read and write), else the token broker's. Repository: AXF_GITHUB_REPO
 * (owner/name), else origin's. The token is never printed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULESET_NAME, REQUIRED_CHECKS, missingChecks, ruleset } from '../branch-protection.mjs';
import * as githubApp from '../../framework/cli/github-app.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(HERE, '..', '..');

export const BANNER = Object.freeze({
  id: 'protect-main',
  title: 'Protect main: only the lander merges (rule 46, not decided)',
  description: 'Branch protection is written but not applied. Decide, then run the steps.',
  steps: [
    'node deploy/github/protect-main.mjs',
    'node deploy/branch-protection.mjs status-key --yes   (only if the plan says the deploy key is missing)',
    'node deploy/github/protect-main.mjs --apply --yes',
  ],
});

/** The lander's app id: --lander-app, else the console's GitHub App credentials. { id, source }. */
export function landerApp({ override = '', meta } = {}) {
  if (Number(override) > 0) return { id: Number(override), source: '--lander-app' };
  let m = meta;
  if (m === undefined) { try { m = githubApp.readMeta(githubApp.appDir()); } catch { m = null; } }
  const id = Number(m?.appId) || 0;
  return id ? { id, source: `github-app (${m.slug ?? m.name ?? 'app'})` } : { id: 0, source: 'none' };
}

/** Where the builds-live deploy key config lives (the same lookup as builds-live.mjs pushTarget). */
export function statusKeyConfig(env = process.env) {
  if (env.AXF_BUILDS_LIVE_PUSH_CONFIG) return existsSync(env.AXF_BUILDS_LIVE_PUSH_CONFIG) ? env.AXF_BUILDS_LIVE_PUSH_CONFIG : '';
  const roots = [ROOT, env.AXF_CONSOLE_ROOT && env.AXF_CONSOLE_ROOT !== 'off' ? env.AXF_CONSOLE_ROOT : '', existsSync('/opt/axf/.axf-console') ? '/opt/axf' : ''];
  return roots.filter(Boolean).map((r) => join(r, '.axf-console', 'builds-live-push.json')).find((f) => existsSync(f)) ?? '';
}

/** The plan: the ruleset and every reason it cannot be applied yet. Pure. */
export function plan({ appId = 0, statusKey = '', lostChecks = [] } = {}) {
  const want = ruleset({ landerApp: appId });
  const blockers = [];
  if (!appId) blockers.push('the lander has no GitHub App id (set up the console\'s GitHub App, or pass --lander-app <id>): without it nobody could merge');
  if (!statusKey) blockers.push('no builds-live deploy key (node deploy/branch-protection.mjs status-key --yes): the status commits would be refused');
  if (lostChecks.length) blockers.push(`required checks no job of .github/workflows/android.yml reports any more: ${lostChecks.join('; ')}`);
  return { ruleset: want, blockers };
}

// ------------------------------------------------------------------ GitHub

function token() {
  if (process.env.AXF_GITHUB_ADMIN_TOKEN) return process.env.AXF_GITHUB_ADMIN_TOKEN;
  try { return execFileSync(process.execPath, [join(ROOT, 'framework/cli/github-token.mjs'), 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop(); } catch { return ''; }
}
function repo() {
  if (process.env.AXF_GITHUB_REPO) return process.env.AXF_GITHUB_REPO;
  const url = spawnSync('git', ['-C', ROOT, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout?.trim() ?? '';
  const m = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  if (!m) throw new Error('no GitHub repository: set AXF_GITHUB_REPO=owner/name');
  return m[1];
}
async function gh(method, path, body) {
  const t = token(); if (!t) throw new Error('no GitHub token: set AXF_GITHUB_ADMIN_TOKEN');
  const r = await fetch(`https://api.github.com${path}`, { method, headers: { authorization: `Bearer ${t}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'axf-protect-main', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) throw new Error(`GitHub ${method} ${path}: ${r.status} ${githubApp.redact(String(data?.message ?? text.slice(0, 200)), [t])}`);
  return data;
}
async function current(slug) {
  const list = await gh('GET', `/repos/${slug}/rulesets?includes_parents=false`);
  const hit = (list ?? []).find((x) => x.name === RULESET_NAME);
  return hit ? gh('GET', `/repos/${slug}/rulesets/${hit.id}`) : null;
}

async function main(argv) {
  const flag = (n) => argv.includes(`--${n}`);
  const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : ''; };
  const known = new Set(['--dry-run', '--apply', '--yes', '--json', '--lander-app']);
  const bad = argv.filter((a, i) => !known.has(a) && argv[i - 1] !== '--lander-app');
  if (bad.length) throw new Error(`unknown argument ${bad[0]}: [--dry-run] | --apply --yes, [--json] [--lander-app <id>]`);
  if (flag('apply') && flag('dry-run')) throw new Error('--apply and --dry-run: pick one');

  const app = landerApp({ override: opt('lander-app') });
  const key = statusKeyConfig();
  const lost = missingChecks(readFileSync(join(ROOT, '.github/workflows/android.yml'), 'utf8'));
  const p = plan({ appId: app.id, statusKey: key, lostChecks: lost });
  const json = flag('json');

  if (!flag('apply')) {
    let now = null; let err = '';
    try { now = await current(repo()); } catch (e) { err = e.message; }
    if (json) return console.log(JSON.stringify({ ok: true, mode: 'dry-run', applied: false, landerApp: app, statusKey: key || null, blockers: p.blockers, ruleset: p.ruleset, current: now, currentError: err || null, banner: BANNER }, null, 1));
    return console.log([
      'protect-main: DRY RUN, nothing changed. Not applied: Brett decides (banner item "protect-main").',
      '',
      JSON.stringify(p.ruleset, null, 1),
      '',
      `who can move main: the lander's app ${app.id ? `${app.id} (${app.source})` : '(none found)'} + deploy keys (builds-live status commits)`,
      `required checks: ${REQUIRED_CHECKS.length}, from GitHub Actions, branch up to date before the merge`,
      `builds-live deploy key: ${key || 'missing'}`,
      `on GitHub now: ${err || (now ? `"${now.name}" ${now.enforcement}, ${now.rules?.length ?? 0} rule(s), ${now.bypass_actors?.length ?? 0} bypass actor(s)` : 'no such ruleset')}`,
      p.blockers.length ? `\ncannot apply yet:\n${p.blockers.map((b) => `  - ${b}`).join('\n')}` : '\nready to apply: node deploy/github/protect-main.mjs --apply --yes (Brett only)',
    ].join('\n'));
  }

  if (!flag('yes')) throw new Error('--apply changes repository settings on GitHub: add --yes (Brett only, see the header: this rule is not decided)');
  if (p.blockers.length) throw new Error(`not applied:\n${p.blockers.map((b) => `  - ${b}`).join('\n')}`);
  const slug = repo();
  const now = await current(slug);
  const r = now ? await gh('PUT', `/repos/${slug}/rulesets/${now.id}`, p.ruleset) : await gh('POST', `/repos/${slug}/rulesets`, p.ruleset);
  const out = { ok: true, mode: 'apply', applied: true, id: r.id, enforcement: r.enforcement, updated: !!now, landerApp: app };
  return console.log(json ? JSON.stringify(out, null, 1) : `ruleset "${r.name}" ${now ? 'updated' : 'created'} (${r.enforcement}) on ${slug}: only app ${app.id} and the builds-live deploy key move main. Undo: node deploy/branch-protection.mjs off --yes --why "<reason>"`);
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
}
