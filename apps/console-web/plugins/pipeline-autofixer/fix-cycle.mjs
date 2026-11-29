#!/usr/bin/env node
/**
 * fix-cycle — the Pipeline Autofixer's safe fix cycle (autofix-cycle@1). The headless session makes every change to
 * the pipeline through these four commands, so a fix always goes the same way: its own branch cut from fresh main,
 * main pulled in, CI run once on the head, landed by the lander, then checked; and main is never left broken.
 *
 *   node apps/console-web/plugins/pipeline-autofixer/fix-cycle.mjs begin <slug> [--probe <id>] [--why "…"]
 *   … land <slug> --title "…" [--body "…"] [--message "…"] [--probe <id>] [--ci-start-min n] [--ci-wait-min n] [--merge-wait-min n]
 *   … verify <slug> [--probe <id>] [--no-revert] [--ci-wait-min n]
 *   … abandon <slug> [--close-pr] [--why "…"]
 *   … show <slug>                                    the cycle's record (read-only)
 *
 * begin    fetches main and cuts a worktree on the branch autofix/<slug> from origin/main (an existing worktree of the
 *          same cycle is resumed as it is). The probe that motivated the fix (--probe) is kept for verify.
 * land     commits what the worktree holds, merges origin/main in (a conflict stops the cycle: fix it, land again),
 *          pushes autofix/<slug> with the GitHub App token (framework/cli/github-token.mjs as the git credential
 *          helper; the token never shows in argv or output), opens the PR (or takes the open one), and runs CI ONCE
 *          for that head: the pull_request run when one starts, else ONE workflow_dispatch of the lander's workflow
 *          (android.yml), recorded per head so a repeated land never dispatches twice. It waits for the result. A red
 *          head stops here: it is never handed on and never merged. A green head is handed to the lander as a hand
 *          build (`autofix-<slug>`, at build-complete, its own PR on the branch), so the lander merges it pinned to
 *          that head. Only when the lander itself is the broken part (a lander probe fails now in a way
 *          that means it cannot merge: timer dead or not ticking, or the line held by a stuck build; never a paused
 *          lander, a probe with no result or a build stopped on its own red checks) does land do ONE deliberate merge of that green PR, pinned to the head CI went
 *          green on, and record why (cycle record, PR comment, build note). Then it waits for the merge.
 * verify   re-runs the motivating probe and checks main's health: the CI run on main for the merge commit (else the
 *          ci-main probe). A failed verify opens a revert PR (revert-<slug>) through the same begin → land path, so main
 *          is never left broken. --no-revert reports only; a probe that could not run at all, with main healthy, fails
 *          the verify but reverts nothing.
 * abandon  removes the worktree and the local branch, takes the hand build out of the merge line (archived) and keeps
 *          the pushed branch so the fix can be picked up again; exit 5 = move on, come back later.
 *
 * Nothing here pushes to main: the only push is autofix/<slug> (or revert-…) to the same name on origin, and every
 * merge goes through the GitHub API on a green PR, pinned to its head.
 *
 * Output: every phase prints ONE JSON line on stdout for the activity log:
 *   { "$axf": "autofix-cycle@1", phase, ok, slug, pr, ciRun, sha, error, at, ...details }
 * phases: begin, commit, pull-main, push, pr, ci-dispatch, ci, handoff, deliberate-merge, merge, probe, main-health,
 * verify, revert, abandon, show. Progress notes go to stderr.
 * Exit: 0 done, 1 failed (red CI, conflict, verify failed), 2 usage, 4 waiting (CI or the lander still busy: run the
 * same command again later), 5 abandoned (move on, come back later).
 *
 * Data: the cycle record is cycles/<slug>.json in the plugin's data (framework/core/data-files.mjs pluginData).
 * Environment: AXF_AUTOFIX_WORKTREES (where worktrees go; default /root/axf-builds, else <tmp>/axf-autofix),
 * AXF_LAND_REPO_SLUG (owner/repo; default from the origin remote), AXF_LAND_GITHUB_API (https://api.github.com),
 * AXF_AUTOFIX_POLL_SEC (20), AXF_AUTOFIX_COAUTHOR (the model named in the commit trailer; default Claude Opus 5.5).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginData } from '../../../../framework/core/data-files.mjs';

export const SCHEMA = 'autofix-cycle@1';
const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
const ROOT = resolve(HERE, '..', '..', '..', '..');
const TOKEN_CLI = join(ROOT, 'framework', 'cli', 'github-token.mjs');
const PROBES_CLI = join(HERE, 'probes.mjs');
const LIVE_CLI = join(ROOT, 'framework', 'cli', 'builds-live.mjs');
const BY = 'autofixer';
const BASE = 'main';
const REMOTE = 'origin';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;
const LANDER_PROBES = ['lander-timer', 'lander-stuck'];
const API = (process.env.AXF_LAND_GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
const POLL_MS = Math.max(1, Number(process.env.AXF_AUTOFIX_POLL_SEC) || 20) * 1000;
const TRAILER = `Co-Authored-By: ${process.env.AXF_AUTOFIX_COAUTHOR || 'Claude Opus 5.5'} <noreply@anthropic.com>`;

const EXIT = { ok: 0, failed: 1, usage: 2, waiting: 4, abandoned: 5 };
const str = (v, n = 300) => (v == null ? '' : String(v)).slice(0, n);
const clip = (s, n = 800) => { const t = str(s, 1e6).trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const nowIso = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const note = (t) => process.stderr.write(`fix-cycle: ${t}\n`);
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const landerCfg = () => readJson(join(ROOT, 'deploy', 'lander', 'config.json')) || {};

/** Phase output: one JSON line per phase, the same keys every time. */
export function emit(phase, ok, { slug = '', pr = null, ciRun = null, sha = null, error = null, ...rest } = {}) {
  const line = { $axf: SCHEMA, phase, ok: !!ok, slug, pr: pr ?? null, ciRun: ciRun ?? null, sha: sha ?? null, error: error ? clip(redact(error), 600) : null, at: nowIso(), ...rest };
  process.stdout.write(`${JSON.stringify(line)}\n`);
  return line;
}
class CycleError extends Error { constructor(phase, message, { code = EXIT.failed, ...extra } = {}) { super(message); this.phase = phase; this.code = code; this.extra = extra; } }
const fail = (phase, message, opts) => { throw new CycleError(phase, message, opts); };

// ------------------------------------------------------------------------------------------------- git + the token

let tokenMemo = null;
const redact = (s) => { let t = String(s ?? ''); if (tokenMemo) t = t.split(tokenMemo).join('***'); return t.replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, '***').replace(/x-access-token:[^@\s]+@/g, 'x-access-token:***@'); };

function token() {
  if (tokenMemo) return tokenMemo;
  const r = spawnSync(process.execPath, [TOKEN_CLI, 'token'], { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
  const t = (r.stdout || '').trim();
  if (r.status !== 0 || !t) fail('token', `no GitHub token from framework/cli/github-token.mjs: ${clip(r.stderr || 'no output', 300)}`);
  tokenMemo = t; return t;
}

/** git, never through a shell; with `auth` the token broker is the only credential helper. */
function git(args, { cwd = ROOT, auth = false, allowFail = false, timeout = 300_000 } = {}) {
  const pre = auth ? ['-c', 'credential.helper=', '-c', `credential.helper=!${JSON.stringify(process.execPath)} ${JSON.stringify(TOKEN_CLI)} credential`] : [];
  const r = spawnSync('git', [...pre, ...args], { cwd, encoding: 'utf8', timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 32 * 1024 * 1024 });
  const out = { code: r.status ?? 1, out: (r.stdout || '').trim(), err: redact((r.stderr || '').trim() || r.error?.message || '') };
  if (out.code !== 0 && !allowFail) fail('git', `git ${args[0]} failed: ${clip(out.err || out.out, 400)}`);
  return out;
}

function repoSlug() {
  if (process.env.AXF_LAND_REPO_SLUG) return process.env.AXF_LAND_REPO_SLUG;
  const url = git(['remote', 'get-url', REMOTE], { allowFail: true }).out;
  const m = url.match(/github\.com[:/]+([^/]+\/[^/]+?)(?:\.git)?\/?$/);
  if (!m) fail('repo', `the ${REMOTE} remote is not a github.com repo: set AXF_LAND_REPO_SLUG`);
  return m[1];
}

const GH_TRIES = 3; const GH_RETRY_MS = Number(process.env.AXF_AUTOFIX_GH_RETRY_MS) || 2000;
async function gh(method, path, body) {
  const send = () => fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token()}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'axf-autofix-cycle', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  // a GET is safe to repeat: a network error (no response at all, "fetch failed") is tried twice more before it counts;
  // a write is never repeated blind (it may have reached GitHub)
  let res;
  for (let n = 1; ; n += 1) {
    try { res = await send(); break; } catch (e) { if (method !== 'GET' || n >= GH_TRIES) throw e; await sleep(GH_RETRY_MS * n); }
  }
  const text = await res.text(); let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) { const e = new Error(`GitHub ${method} ${path.split('?')[0]}: ${res.status} ${clip(json?.message || text, 200)}`); e.status = res.status; e.body = json; throw e; }
  return json;
}

// --------------------------------------------------------------------------------------------- the cycle's record

const data = (() => { let d = null; return () => (d ??= pluginData('pipeline-autofixer')); })();
const recKey = (slug) => `cycles/${slug}.json`;
export function readCycle(slug) { try { return data().readJsonSync(recKey(slug), null); } catch (e) { note(`cycle record of ${slug} could not be read: ${e.message}`); return null; } }
function saveCycle(rec) {
  rec.updatedAt = nowIso();
  try { data().writeJsonSync(recKey(rec.slug), rec); } catch (e) { note(`cycle record of ${rec.slug} could not be written: ${e.message}`); }
  return rec;
}
const event = (rec, phase, ok, extra = {}) => { rec.log = [...(rec.log || []), { phase, ok, at: nowIso(), ...extra }].slice(-60); };

export const branchOf = (slug) => `autofix/${slug}`;
const buildIdOf = (slug, n = 1) => `autofix-${slug}${n > 1 ? `-${n}` : ''}`;
function worktreeHome() {
  if (process.env.AXF_AUTOFIX_WORKTREES) return resolve(process.env.AXF_AUTOFIX_WORKTREES);
  return existsSync('/root/axf-builds') ? '/root/axf-builds' : join(tmpdir(), 'axf-autofix');
}
const worktreeOf = (slug) => join(worktreeHome(), `autofix-${slug}`);
function worktreeOn(branch) {
  const list = git(['worktree', 'list', '--porcelain'], { allowFail: true }).out.split('\n\n');
  for (const block of list) {
    const dir = block.match(/^worktree (.+)$/m)?.[1]; const br = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
    if (dir && br === branch) return dir;
  }
  return '';
}

// ---------------------------------------------------------------------------------------------------------- begin

export async function begin(slug, { probe = '', why = '', from = '' } = {}) {
  const branch = branchOf(slug);
  const rec = readCycle(slug) || { $axf: SCHEMA, slug, branch, createdAt: nowIso(), dispatched: {}, log: [] };
  rec.branch = branch; rec.dispatched ||= {};
  if (probe) rec.probe = probe; if (why) rec.why = why; if (from) rec.revertOf = from;
  const have = worktreeOn(branch);
  if (have && existsSync(have)) {
    rec.worktree = have; rec.phase = 'begun'; event(rec, 'begin', true, { resumed: true }); saveCycle(rec);
    return emit('begin', true, { slug, pr: rec.pr ?? null, sha: git(['rev-parse', 'HEAD'], { cwd: have }).out, resumed: true, branch, worktree: have, probe: rec.probe || null });
  }
  git(['fetch', '--quiet', REMOTE, `+refs/heads/${BASE}:refs/remotes/${REMOTE}/${BASE}`], { auth: true });
  const base = git(['rev-parse', `${REMOTE}/${BASE}`]).out;
  const dir = worktreeOf(slug);
  if (existsSync(dir)) fail('begin', `${dir} exists but is not the worktree of ${branch}: move it away or abandon the cycle`);
  git(['worktree', 'prune'], { allowFail: true });
  git(['worktree', 'add', '--quiet', '-B', branch, dir, `${REMOTE}/${BASE}`]);
  git(['branch', '--quiet', '--unset-upstream', branch], { cwd: dir, allowFail: true });
  Object.assign(rec, { worktree: dir, base, phase: 'begun', pr: null, head: null, ciRun: null, mergedSha: null, buildId: null, deliberate: null, verify: null, abandonedAt: null });
  event(rec, 'begin', true, { base }); saveCycle(rec);
  return emit('begin', true, { slug, sha: base, branch, worktree: dir, probe: rec.probe || null });
}

// ----------------------------------------------------------------------------------------------------------- land

async function findRuns(repo, wf, sha) {
  const r = await gh('GET', `/repos/${repo}/actions/workflows/${encodeURIComponent(wf)}/runs?head_sha=${sha}&per_page=30`);
  return (r?.workflow_runs || []).filter((x) => x.head_sha === sha);
}
/** Every check run on the head, all pages. */
async function checkRuns(repo, sha) {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const r = await gh('GET', `/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`);
    const got = r?.check_runs || []; all.push(...got);
    if (got.length < 100) break;
  }
  return all;
}
/** The lander's rule: green = every check run on the head ended success (or skipped/neutral) and every required check reported. */
export function judgeChecks(runs, required = []) {
  const latest = new Map();
  for (const c of runs) { const k = c.name; const prev = latest.get(k); if (!prev || Date.parse(c.started_at || 0) >= Date.parse(prev.started_at || 0)) latest.set(k, c); }
  const list = [...latest.values()];
  const pending = list.filter((c) => c.status !== 'completed').map((c) => c.name);
  const red = list.filter((c) => c.status === 'completed' && !['success', 'skipped', 'neutral'].includes(c.conclusion)).map((c) => `${c.name} (${c.conclusion})`);
  const missing = required.filter((n) => !latest.has(n));
  // a required check the CI scope skipped has reported (lander-core ciOf): only a completed one that is neither
  // success nor skipped is not green
  const notGreen = required.filter((n) => latest.has(n) && latest.get(n).status === 'completed' && !['success', 'skipped'].includes(latest.get(n).conclusion)).map((n) => `${n} (${latest.get(n).conclusion})`);
  if (red.length || notGreen.length) return { state: 'red', why: [...new Set([...red, ...notGreen])].join(', ') };
  if (pending.length || missing.length) return { state: 'pending', why: [pending.length ? `running: ${pending.join(', ')}` : '', missing.length ? `not reported: ${missing.join(', ')}` : ''].filter(Boolean).join('; ') };
  return { state: 'green', why: `${list.length} check(s) green` };
}

async function probeOne(id) {
  const r = spawnSync(process.execPath, [PROBES_CLI, 'one', id, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
  try { const j = JSON.parse(r.stdout); if (j && typeof j.ok === 'boolean') return j; } catch { /* no result: below */ }
  return { id, ok: false, noResult: true, severity: 'high', evidence: `probe ${id} gave no result: ${clip(r.stderr || r.error?.message || r.stdout, 300)}` };
}

/**
 * Does this failed lander probe say the lander cannot merge? Only a judged failure counts: a probe that gave no result,
 * one that could not judge this host (severity low), a lander somebody paused (a decision, not a fault) and builds
 * stopped on their own red checks (the lander did its job) never open the way to a deliberate merge.
 */
export function landerFault(r) {
  if (!r || r.ok || r.noResult || r.severity === 'low') return false;
  if (r.id === 'lander-timer') return !r.data?.paused;
  if (r.id === 'lander-stuck') return (r.data?.slow?.length ?? 0) > 0;
  return false;
}

/** Is the lander itself the broken part? A lander probe fails now, on this host, in a way that means it cannot merge. */
async function landerBroken(rec) {
  const results = []; for (const id of LANDER_PROBES) results.push(await probeOne(id));
  const failing = results.filter(landerFault);
  if (rec.probe && LANDER_PROBES.includes(rec.probe) && failing.length) return { broken: true, why: `the cycle fixes ${rec.probe} and the lander probes still fail: ${failing.map((r) => `${r.id}: ${clip(r.evidence, 200)}`).join('; ')}`, results };
  if (failing.length) return { broken: true, why: failing.map((r) => `${r.id}: ${clip(r.evidence, 200)}`).join('; '), results };
  return { broken: false, why: '', results };
}

/** File the green PR as a hand build at build-complete, so the lander lands it on its own PR. → build id. */
async function handToLander(rec, { title, prNumber, sha }) {
  const store = await import('../../../../framework/cli/builds-store.mjs');
  const core = await import('../../../../framework/plan/builds-store-core.mjs');
  const P2 = await import('../../../../framework/core/pipeline-status.mjs');
  const { activeProfile } = await import('../../../../framework/cli/persist.mjs');
  const landing = (b) => P2.LANDING_GROUP.includes(b.status) || b.status === 'build-complete' || (b.status === P2.FAILED && [...P2.LANDING_GROUP, 'build-complete'].includes(b.failedFrom));
  let id = '';
  for (let n = 1; n <= 20 && !id; n += 1) {
    const cand = buildIdOf(rec.slug, n);
    const b = core.findBuild(store.loadStore(), cand);
    if (!b) { id = cand; break; }
    if (!b.deleted && b.branch === rec.branch && (landing(b) || (b.status === 'landed' && String(b.pr).includes(String(prNumber))))) return { id: cand, existing: true, status: b.status };
  }
  if (!id) fail('handoff', `no free build id for ${rec.slug}`);
  const at = nowIso(); const prof = activeProfile().id;
  const run = { model: 'Opus', branch: rec.branch, worktree: rec.worktree };
  let step = P2.transition({ id: 's1', text: title, phase: 1, ...run }, 'building', { at, by: BY, kind: 'step', why: `autofix fix cycle ${rec.slug}` });
  if (step.ok) step = P2.transition(step.rec, 'completed', { at, by: BY, kind: 'step', why: `CI green on ${sha.slice(0, 9)}` });
  let b = P2.transition({
    id, title, detail: str(`Autofix fix cycle ${rec.slug}${rec.probe ? ` (probe ${rec.probe})` : ''}${rec.why ? `: ${rec.why}` : ''}`, 8000), source: 'hand', branch: rec.branch,
    profiles: [prof], createdAt: at, updatedAt: at, flow: P2.FLOW, hand: { at, by: BY },
    notes: [{ text: `Pipeline Autofixer fix cycle: PR #${prNumber} on ${rec.branch}, CI green on ${sha}. Handed to the lander to merge pinned to that head.`, at, by: BY }],
    steps: [step.rec],
  }, 'building', { at, by: BY, why: 'autofix fix cycle' });
  if (b.ok) b = P2.transition(b.rec, 'build-complete', { at, by: BY, why: `autofix ${rec.slug}: CI green on ${sha.slice(0, 9)}` });
  if (!step.ok || !b.ok) fail('handoff', `the build record was refused: ${step.why || b.why}`);
  store.withStore((s) => { if (!core.findBuild(s, id)) s.builds.push(core.normBuild(b.rec, { now: at, profile: prof })); return s; }, { by: BY, action: 'autofix-cycle:handoff', note: id });
  const link = spawnSync(process.execPath, [LIVE_CLI, 'link', id, '--branch', rec.branch, '--pr', String(prNumber)], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 });
  if (link.status !== 0) note(`builds-live link ${id}: ${clip(link.stderr, 200)}`);
  return { id, existing: false, status: 'build-complete' };
}

async function buildNote(id, text) {
  try {
    const store = await import('../../../../framework/cli/builds-store.mjs');
    store.withBuild(id, (b) => { b.notes = [...(b.notes || []), { text: str(text, 2000), at: nowIso(), by: BY }]; return b; }, { by: BY, action: 'autofix-cycle:note', note: id });
  } catch (e) { note(`note on ${id}: ${e.message}`); }
}

export async function land(slug, { title = '', body = '', message = '', probe = '', ciStartMin = 3, ciWaitMin = 0, mergeWaitMin = 90 } = {}) {
  const rec = readCycle(slug);
  if (!rec?.worktree || !existsSync(rec.worktree)) fail('land', `no worktree for ${slug}: run begin ${slug} first`, { code: EXIT.usage });
  if (probe) rec.probe = probe;
  const dir = rec.worktree; const branch = rec.branch;
  if (!branch.startsWith('autofix/')) fail('land', `refusing to land from ${branch}: only autofix/* branches`);
  const repo = repoSlug(); const cfg = landerCfg();
  const wf = cfg.workflow || 'android.yml'; const required = Array.isArray(cfg.requiredChecks) ? cfg.requiredChecks : [];
  title = str(title || rec.title || `Autofix: ${slug}`, 200); rec.title = title;

  // commit
  const cur = git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }).out;
  if (cur !== branch) fail('commit', `the worktree is on ${cur}, not ${branch}`);
  git(['add', '-A'], { cwd: dir });
  const staged = git(['diff', '--cached', '--name-only'], { cwd: dir }).out.split('\n').filter(Boolean);
  if (staged.length) {
    git(['commit', '--quiet', '-m', `${message || title}\n\n${body ? `${clip(body, 2000)}\n\n` : ''}${TRAILER}`], { cwd: dir });
    emit('commit', true, { slug, sha: git(['rev-parse', 'HEAD'], { cwd: dir }).out, files: staged.slice(0, 40) });
  } else emit('commit', true, { slug, sha: git(['rev-parse', 'HEAD'], { cwd: dir }).out, files: [], note: 'nothing new to commit' });

  // pull main in
  git(['fetch', '--quiet', REMOTE, `+refs/heads/${BASE}:refs/remotes/${REMOTE}/${BASE}`], { cwd: dir, auth: true });
  const ahead = Number(git(['rev-list', '--count', `${REMOTE}/${BASE}..HEAD`], { cwd: dir }).out) || 0;
  if (!ahead) fail('pull-main', `${branch} has nothing main lacks: nothing to land (abandon the cycle, or make the change first)`);
  const mergeMain = git(['merge', '--no-edit', '--quiet', `${REMOTE}/${BASE}`], { cwd: dir, allowFail: true });
  if (mergeMain.code !== 0) {
    const files = git(['diff', '--name-only', '--diff-filter=U'], { cwd: dir, allowFail: true }).out.split('\n').filter(Boolean);
    git(['merge', '--abort'], { cwd: dir, allowFail: true });
    fail('pull-main', `main does not merge into ${branch}: ${files.length ? `conflicts in ${files.join(', ')}` : clip(mergeMain.err, 300)}`, { files });
  }
  const sha = git(['rev-parse', 'HEAD'], { cwd: dir }).out;
  emit('pull-main', true, { slug, sha, main: git(['rev-parse', `${REMOTE}/${BASE}`], { cwd: dir }).out });

  // push: only ever to the same autofix branch on origin (a lease on what origin had, never a blind force, never main)
  const remoteHead = git(['ls-remote', REMOTE, `refs/heads/${branch}`], { cwd: dir, auth: true }).out.split(/\s+/)[0] || '';
  const lease = remoteHead && git(['merge-base', '--is-ancestor', remoteHead, sha], { cwd: dir, allowFail: true }).code !== 0 ? [`--force-with-lease=refs/heads/${branch}:${remoteHead}`] : [];
  if (remoteHead !== sha) git(['push', '--quiet', ...lease, REMOTE, `${sha}:refs/heads/${branch}`], { cwd: dir, auth: true });
  rec.head = sha; saveCycle(rec);
  emit('push', true, { slug, sha, branch, replaced: lease.length ? remoteHead : null });

  // the PR: the open one on this branch, else a new one
  const owner = repo.split('/')[0];
  let pr = ((await gh('GET', `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=5`)) || []).find((p) => p.base?.ref === BASE);
  const prBody = `${body || `Pipeline Autofixer fix cycle \`${slug}\`.`}\n\n${rec.probe ? `Motivating probe: \`${rec.probe}\`${rec.why ? ` (${rec.why})` : ''}.\n\n` : ''}CI runs once on this head; the lander merges it pinned to the head CI went green on.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)`;
  if (!pr) pr = await gh('POST', `/repos/${repo}/pulls`, { title, head: branch, base: BASE, body: prBody });
  rec.pr = pr.number; saveCycle(rec);
  emit('pr', true, { slug, pr: pr.number, sha, url: pr.html_url });

  // CI once for this head
  let runs = await findRuns(repo, wf, sha);
  if (!runs.length && !rec.dispatched[sha]) {
    const until = Date.now() + ciStartMin * 60e3;
    while (!runs.length && Date.now() < until) { await sleep(POLL_MS); runs = await findRuns(repo, wf, sha); }
    if (!runs.length) {
      rec.dispatched[sha] = nowIso(); saveCycle(rec); // recorded before the call: a retry never dispatches this head twice
      await gh('POST', `/repos/${repo}/actions/workflows/${encodeURIComponent(wf)}/dispatches`, { ref: branch });
      emit('ci-dispatch', true, { slug, pr: pr.number, sha, workflow: wf, why: `no pull_request run started in ${ciStartMin} min` });
    }
  }
  const timeoutMin = ciWaitMin || Number(cfg.ciTimeoutMin) || 120;
  const ciUntil = Date.now() + timeoutMin * 60e3;
  let verdict = { state: 'pending', why: 'no run yet' }; let run = null;
  for (;;) {
    runs = await findRuns(repo, wf, sha);
    run = runs.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] || null;
    if (run) { rec.ciRun = run.id; verdict = run.status === 'completed' ? judgeChecks(await checkRuns(repo, sha), required) : { state: 'pending', why: `run ${run.id} ${run.status}` }; }
    if (run?.status === 'completed' && verdict.state === 'pending' && run.conclusion !== 'success') verdict = { state: 'red', why: `run ${run.id} ${run.conclusion}` };
    if (verdict.state !== 'pending' || Date.now() > ciUntil) break;
    await sleep(POLL_MS);
  }
  saveCycle(rec);
  const ciExtra = { slug, pr: pr.number, ciRun: run?.id ?? null, sha, url: run?.html_url ?? null, workflow: wf, why: verdict.why };
  if (verdict.state === 'pending') fail('ci', `CI on ${sha.slice(0, 9)} has no result after ${timeoutMin} min (${verdict.why}): land again later`, { code: EXIT.waiting, ...ciExtra });
  if (verdict.state === 'red') { event(rec, 'ci', false, { sha, why: verdict.why }); saveCycle(rec); fail('ci', `CI is red on ${sha.slice(0, 9)}: ${verdict.why}. Not handed on, not merged: fix it and land again`, ciExtra); }
  event(rec, 'ci', true, { sha }); emit('ci', true, ciExtra);

  // hand to the lander, unless the lander is the broken part
  const fresh = await gh('GET', `/repos/${repo}/pulls/${pr.number}`);
  if (fresh.merged) return finishMerged(rec, fresh, sha);
  if (fresh.head?.sha !== sha) fail('handoff', `PR #${pr.number} head moved to ${str(fresh.head?.sha, 9)} after CI went green on ${sha.slice(0, 9)}: land again`, { pr: pr.number, sha });
  const lb = await landerBroken(rec);
  const handed = await handToLander(rec, { title, prNumber: pr.number, sha });
  rec.buildId = handed.id; saveCycle(rec);
  emit('handoff', true, { slug, pr: pr.number, ciRun: run.id, sha, build: handed.id, existing: handed.existing, landerBroken: lb.broken });

  if (lb.broken && !rec.deliberate) {
    const why = `the lander is the broken part (${lb.why}); CI was green on ${sha} (run ${run.id}), so this one PR is merged pinned to that head`;
    rec.deliberate = { at: nowIso(), sha, ciRun: run.id, why }; saveCycle(rec); // recorded first: one deliberate merge per cycle, never two
    try {
      const m = await gh('PUT', `/repos/${repo}/pulls/${pr.number}/merge`, { sha, merge_method: cfg.mergeMethod || 'merge', commit_title: `${title} (#${pr.number})` });
      rec.deliberate.mergedSha = m.sha; saveCycle(rec);
      await gh('POST', `/repos/${repo}/issues/${pr.number}/comments`, { body: `Pipeline Autofixer: deliberate merge pinned to ${sha}. Why: ${why}.` }).catch((e) => note(`PR comment: ${e.message}`));
      await buildNote(handed.id, `Deliberate merge by the Pipeline Autofixer, pinned to ${sha}: ${why}.`);
      emit('deliberate-merge', true, { slug, pr: pr.number, ciRun: run.id, sha: m.sha, head: sha, why });
    } catch (e) {
      emit('deliberate-merge', false, { slug, pr: pr.number, ciRun: run.id, sha, error: e.message, why });
    }
  }

  // wait for the merge
  const mergeUntil = Date.now() + mergeWaitMin * 60e3;
  for (;;) {
    const p = await gh('GET', `/repos/${repo}/pulls/${pr.number}`);
    if (p.merged) return finishMerged(rec, p, sha);
    if (p.state === 'closed') fail('merge', `PR #${pr.number} was closed without merging`, { pr: pr.number, sha, ciRun: run.id });
    if (Date.now() > mergeUntil) fail('merge', `the lander has not merged PR #${pr.number} in ${mergeWaitMin} min (build ${handed.id}): land again later to keep waiting`, { code: EXIT.waiting, pr: pr.number, sha, ciRun: run.id, build: handed.id });
    await sleep(POLL_MS);
  }
}

function finishMerged(rec, p, head) {
  rec.mergedSha = p.merge_commit_sha; rec.mergedAt = p.merged_at; rec.phase = 'merged';
  event(rec, 'merge', true, { sha: rec.mergedSha }); saveCycle(rec);
  emit('merge', true, { slug: rec.slug, pr: p.number, ciRun: rec.ciRun ?? null, sha: rec.mergedSha, head, by: p.merged_by?.login || null, deliberate: !!rec.deliberate?.mergedSha });
  return EXIT.ok;
}

// --------------------------------------------------------------------------------------------------------- verify

/** The newest push run of `wf` on main created after `run` (it contains run's commit), or null. */
async function newerMainRun(repo, wf, run) {
  const j = await gh('GET', `/repos/${repo}/actions/workflows/${encodeURIComponent(wf)}/runs?branch=${BASE}&event=push&per_page=20`);
  const later = (j?.workflow_runs || []).filter((x) => x.head_branch === BASE && Date.parse(x.created_at) > Date.parse(run.created_at));
  return later.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] || null;
}

async function mainHealth(repo, wf, sha, waitMin) {
  const until = Date.now() + waitMin * 60e3;
  for (;;) {
    const runs = (await findRuns(repo, wf, sha)).filter((x) => x.event === 'push' && x.head_branch === BASE);
    let r = runs.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    let superseded = '';
    // a pending main run is cancelled when a newer push queues behind it (concurrency group ci-<ref>): that is not red.
    // The newer push run on main contains this commit, so it judges; until it finishes, keep waiting
    if (r?.status === 'completed' && r.conclusion === 'cancelled') {
      const later = await newerMainRun(repo, wf, r);
      if (later) { superseded = ` (its run was cancelled by the newer push ${str(later.head_sha, 9)}: that run judges)`; r = later; } else r = { ...r, status: 'superseded-wait' };
    }
    if (r?.status === 'completed') return { ok: r.conclusion === 'success' || ['skipped', 'neutral'].includes(r.conclusion), ciRun: r.id, why: `${wf} on main at ${sha.slice(0, 9)}: ${r.conclusion}${superseded}`, url: r.html_url };
    if (Date.now() > until) {
      if (r) return { ok: null, ciRun: r.id, why: `${wf} on main at ${sha.slice(0, 9)} still ${r.status} after ${waitMin} min`, url: r.html_url };
      const p = await probeOne('ci-main'); // no run for the merge commit (main moved on, or [skip ci]): main's newest finished run judges
      return { ok: p.ok, ciRun: p.data?.run ?? null, why: `no run for ${sha.slice(0, 9)}; ci-main: ${clip(p.evidence, 300)}`, url: p.data?.url ?? null };
    }
    await sleep(POLL_MS);
  }
}

export async function verify(slug, { probe = '', noRevert = false, ciWaitMin = 0 } = {}) {
  const rec = readCycle(slug);
  if (!rec) fail('verify', `no cycle ${slug}`, { code: EXIT.usage });
  const repo = repoSlug(); const cfg = landerCfg(); const wf = cfg.workflow || 'android.yml';
  if (!rec.mergedSha) {
    const p = rec.pr ? await gh('GET', `/repos/${repo}/pulls/${rec.pr}`) : null;
    if (p?.merged) { rec.mergedSha = p.merge_commit_sha; rec.mergedAt = p.merged_at; saveCycle(rec); }
    else fail('verify', `${slug} is not merged yet${rec.pr ? ` (PR #${rec.pr} ${p?.state || 'unknown'})` : ''}: land it first`, { code: EXIT.waiting, pr: rec.pr ?? null });
  }
  const id = probe || rec.probe || '';
  let pr = null;
  if (id) {
    pr = await probeOne(id);
    emit('probe', pr.ok, { slug, pr: rec.pr, sha: rec.mergedSha, probe: id, evidence: clip(pr.evidence, 400), error: pr.ok ? null : clip(pr.evidence, 400) });
  }
  const mh = await mainHealth(repo, wf, rec.mergedSha, ciWaitMin || Number(cfg.ciTimeoutMin) || 120);
  emit('main-health', mh.ok === true, { slug, pr: rec.pr, ciRun: mh.ciRun, sha: rec.mergedSha, url: mh.url, why: mh.why, error: mh.ok === true ? null : mh.why });
  if (mh.ok === null) fail('verify', `main's CI on the merge has no result yet (${mh.why}): verify again later`, { code: EXIT.waiting, pr: rec.pr, ciRun: mh.ciRun, sha: rec.mergedSha });
  const ok = mh.ok && (!pr || pr.ok);
  const why = [pr && !pr.ok ? `probe ${id} still fails: ${clip(pr.evidence, 200)}` : '', !mh.ok ? `main is not healthy: ${mh.why}` : ''].filter(Boolean).join('; ');
  rec.verify = { at: nowIso(), ok, probe: id || null, probeOk: pr ? pr.ok : null, main: mh }; event(rec, 'verify', ok, { why }); saveCycle(rec);
  emit('verify', ok, { slug, pr: rec.pr, ciRun: mh.ciRun, sha: rec.mergedSha, error: ok ? null : why });
  if (ok) return EXIT.ok;
  if (noRevert || rec.revertOf) {
    if (rec.revertOf) note(`${slug} is itself a revert: not reverting a revert; main needs a fix cycle`);
    return EXIT.failed;
  }
  if (mh.ok && pr?.noResult) { note(`probe ${id} could not run and main is healthy: nothing says the fix broke anything, not reverting`); return EXIT.failed; }
  return revert(rec, why);
}

async function revert(rec, why) {
  const rslug = `revert-${rec.slug}`.slice(0, 30).replace(/-+$/, '');
  try {
    await begin(rslug, { probe: 'ci-main', why: `revert ${rec.slug}: ${why}`, from: rec.slug });
    const r = readCycle(rslug);
    if (git(['cat-file', '-e', `${rec.mergedSha}^{commit}`], { cwd: r.worktree, allowFail: true }).code) git(['fetch', '--quiet', REMOTE, BASE], { cwd: r.worktree, auth: true });
    const parents = git(['rev-list', '--parents', '-n', '1', rec.mergedSha], { cwd: r.worktree, allowFail: true }).out.split(' ').length - 1;
    const rv = git(['revert', '--no-edit', ...(parents > 1 ? ['-m', '1'] : []), rec.mergedSha], { cwd: r.worktree, allowFail: true });
    if (rv.code) { git(['revert', '--abort'], { cwd: r.worktree, allowFail: true }); fail('revert', `git revert of ${rec.mergedSha.slice(0, 9)} does not apply on main: ${clip(rv.err, 300)}`, { sha: rec.mergedSha }); }
    emit('revert', true, { slug: rec.slug, pr: rec.pr, sha: git(['rev-parse', 'HEAD'], { cwd: r.worktree }).out, reverts: rec.mergedSha, revertSlug: rslug, why });
    rec.revertedBy = rslug; saveCycle(rec);
    const code = await land(rslug, { title: `Revert autofix ${rec.slug} (PR #${rec.pr})`, body: `Pipeline Autofixer: verify of \`${rec.slug}\` failed after it merged as ${rec.mergedSha}. ${why}. This reverts it so main is not left broken.` });
    return code === EXIT.ok ? EXIT.failed : code;
  } catch (e) {
    if (e instanceof CycleError) { emit(e.phase === 'revert' ? 'revert' : e.phase, false, { slug: rslug, error: e.message, ...e.extra }); return e.code === EXIT.waiting ? EXIT.waiting : EXIT.failed; }
    throw e;
  }
}

// -------------------------------------------------------------------------------------------------------- abandon

export async function abandon(slug, { closePr = false, why = '' } = {}) {
  const rec = readCycle(slug) || { $axf: SCHEMA, slug, branch: branchOf(slug), log: [], dispatched: {} };
  const branch = rec.branch || branchOf(slug);
  const dir = worktreeOn(branch) || rec.worktree || '';
  const done = [];
  if (dir && existsSync(dir)) { git(['worktree', 'remove', '--force', dir], { allowFail: true }); done.push(`worktree ${dir} removed`); }
  git(['worktree', 'prune'], { allowFail: true });
  if (git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`], { allowFail: true }).code === 0) { git(['branch', '-D', branch], { allowFail: true }); done.push(`local ${branch} deleted (origin keeps it)`); }
  if (rec.buildId) {
    try {
      const store = await import('../../../../framework/cli/builds-store.mjs'); const P2 = await import('../../../../framework/core/pipeline-status.mjs');
      const b = store.readBuild(rec.buildId);
      if (b && b.status !== 'landed' && b.status !== P2.EXIT) { store.setFlowStatus(rec.buildId, P2.EXIT, { by: BY, why: `autofix cycle ${slug} abandoned${why ? `: ${why}` : ''}` }); done.push(`build ${rec.buildId} out of the merge line`); }
    } catch (e) { note(`build ${rec.buildId}: ${e.message}`); }
  }
  if (closePr && rec.pr) {
    try {
      const repo = repoSlug();
      await gh('POST', `/repos/${repo}/issues/${rec.pr}/comments`, { body: `Pipeline Autofixer: cycle \`${slug}\` set aside${why ? ` (${why})` : ''}; the branch stays, it comes back later.` });
      await gh('PATCH', `/repos/${repo}/pulls/${rec.pr}`, { state: 'closed' }); done.push(`PR #${rec.pr} closed`);
    } catch (e) { note(`PR #${rec.pr}: ${e.message}`); }
  }
  rec.phase = 'abandoned'; rec.abandonedAt = nowIso(); rec.worktree = ''; event(rec, 'abandon', true, { why }); saveCycle(rec);
  emit('abandon', true, { slug, pr: rec.pr ?? null, ciRun: rec.ciRun ?? null, sha: rec.head ?? null, done, why: why || null, next: 'move on; begin this slug again later' });
  return EXIT.abandoned;
}

// ------------------------------------------------------------------------------------------------------------ CLI

function parse(argv) {
  const pos = []; const o = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const k = a.slice(2); const v = argv[i + 1];
    if (['no-revert', 'close-pr', 'json'].includes(k) || v === undefined || v.startsWith('--')) o[k] = true; else { o[k] = v; i += 1; }
  }
  return { pos, o };
}
const minutes = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const USAGE = 'usage: fix-cycle.mjs begin <slug> [--probe id] [--why …] | land <slug> --title … [--body …] [--message …] [--probe id] | verify <slug> [--probe id] [--no-revert] | abandon <slug> [--close-pr] [--why …] | show <slug>';

export async function main(argv) {
  const { pos, o } = parse(argv); const [cmd, slug] = pos;
  if (!cmd || !['begin', 'land', 'verify', 'abandon', 'show'].includes(cmd)) { console.error(USAGE); return EXIT.usage; }
  if (!slug || !SLUG_RE.test(slug)) { emit(cmd, false, { slug: str(slug, 40), error: `a slug is lowercase letters, digits and dashes, 30 at most (got "${str(slug, 40)}")` }); return EXIT.usage; }
  try {
    if (cmd === 'begin') { await begin(slug, { probe: str(o.probe || '', 60), why: str(o.why || '', 300) }); return EXIT.ok; }
    if (cmd === 'land') {
      if (!o.title || o.title === true) { emit('land', false, { slug, error: '--title is required' }); return EXIT.usage; }
      return await land(slug, { title: String(o.title), body: o.body === true ? '' : str(o.body || '', 4000), message: o.message === true ? '' : str(o.message || '', 300), probe: o.probe === true ? '' : str(o.probe || '', 60), ciStartMin: minutes(o['ci-start-min'], 3), ciWaitMin: minutes(o['ci-wait-min'], 0), mergeWaitMin: minutes(o['merge-wait-min'], 90) });
    }
    if (cmd === 'verify') return await verify(slug, { probe: o.probe === true ? '' : str(o.probe || '', 60), noRevert: !!o['no-revert'], ciWaitMin: minutes(o['ci-wait-min'], 0) });
    if (cmd === 'abandon') return await abandon(slug, { closePr: !!o['close-pr'], why: o.why === true ? '' : str(o.why || '', 300) });
    const rec = readCycle(slug);
    emit('show', !!rec, { slug, pr: rec?.pr ?? null, ciRun: rec?.ciRun ?? null, sha: rec?.mergedSha || rec?.head || null, error: rec ? null : `no cycle ${slug}`, cycle: rec });
    return rec ? EXIT.ok : EXIT.failed;
  } catch (e) {
    if (e instanceof CycleError) { emit(e.phase, false, { slug, error: e.message, ...e.extra }); return e.code; }
    emit(cmd, false, { slug, error: e?.message || String(e) });
    return EXIT.failed;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { emit('error', false, { error: e?.message || String(e) }); process.exitCode = EXIT.failed; });
}
