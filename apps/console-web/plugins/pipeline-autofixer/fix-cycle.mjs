#!/usr/bin/env node
/**
 * fix-cycle — the Pipeline Autofixer's safe fix cycle (autofix-cycle@1). The headless session makes every change to
 * the pipeline through these commands, so a fix always goes the same way: its own branch cut from fresh main, main
 * pulled in, CI run once on the head, merged by the autofixer itself the moment CI is green, then checked; and main
 * is never left broken.
 *
 * Brett, Nov 29 2026: "its job is to fix the pipeline, so how's it putting its fixes into the pipeline?" and "if it
 * fails merging, it's gonna do whatever it has to do to fix it ... try different things and undo shit if it has to
 * ... everything it has to do to get it running." So a fix never waits in the lander's line and is never filed as an
 * orchestrator build: the autofixer opens the PR and merges it itself.
 *
 *   node apps/console-web/plugins/pipeline-autofixer/fix-cycle.mjs begin <slug> [--probe <id>] [--why "…"]
 *   … land <slug> --title "…" [--body "…"] [--message "…"] [--probe <id>] [--retries n] [--ci-start-min n] [--ci-wait-min n]
 *   … verify <slug> [--probe <id>] [--no-revert] [--ci-wait-min n]
 *   … undo <slug> [--why "…"]
 *   … abandon <slug> [--close-pr] [--why "…"]
 *   … sweep [--dry-run]                              close the autofix-* builds queued with the lander earlier
 *   … show <slug>                                    the cycle's record (read-only)
 *
 * begin    fetches main and cuts a worktree on the branch autofix/<slug> from origin/main (an existing worktree of the
 *          same cycle is resumed as it is). The probe that motivated the fix (--probe) is kept for verify.
 * land     commits what the worktree holds, merges origin/main in, pushes autofix/<slug> with the GitHub App token
 *          (framework/cli/github-token.mjs as the git credential helper; the token never shows in argv or output),
 *          opens the PR (or takes the open one), and runs CI ONCE for that head: the pull_request run when one starts,
 *          else ONE workflow_dispatch of the CI workflow (android.yml), recorded per head so a repeated land never
 *          dispatches twice. It waits for the result, and on green it merges the PR itself: a squash merge through
 *          the GitHub API, pinned to the head CI went green on. Nothing is handed to the lander and no build is filed.
 *            - main does not merge into the branch: the conflicted merge is LEFT OPEN in the worktree. Resolve every
 *              file there and run land again; land commits the resolution and carries on. A file that still holds
 *              conflict markers stops it.
 *            - CI is red and main has moved since: main is pulled in again and CI runs once on the new head.
 *              CI red with main unchanged: the head is never re-run and never merged; fix it with a new commit, try
 *              another approach, or undo.
 *            - the merge fails (main moved, a conflict, GitHub refused): main is pulled in, CI runs once on the new
 *              head (never twice on one head) and the merge is tried again, --retries times per land (default 2).
 *            - main is held (main-hold@1): only a cycle that fixes main (probe ci-main, which every undo is) merges;
 *              any other cycle waits (exit 4) until main is green.
 *            - the runaway guard: AXF_AUTOFIX_GUARD_MAX failed attempts of one cycle (default 6) inside
 *              AXF_AUTOFIX_GUARD_WINDOW_MIN (default 360) stop it with exit 5: park it, work the other items, come
 *              back with a different approach. The guard frees itself as the window passes; nothing is dropped.
 * verify   re-runs the motivating probe and checks main's health: the CI run on main for the merge commit (else the
 *          ci-main probe). A failed verify undoes the change: a revert PR (revert-<slug>) through the same begin → land
 *          path, merged by the autofixer itself, so main is never left broken. --no-revert reports only; a probe that
 *          could not run at all, with main healthy, fails the verify but reverts nothing.
 * undo     takes the autofixer's own earlier change back. A merged cycle is reverted on main through its own revert
 *          cycle (revert-<slug>: begin → land, self-merged); a revert that does not apply cleanly is left open in the
 *          revert worktree to resolve, then `land revert-<slug>` finishes it. A cycle that never merged has its PR
 *          closed and its worktree removed.
 * abandon  removes the worktree and the local branch and keeps the pushed branch so the fix can be picked up again;
 *          exit 5 = move on, come back later.
 * sweep    closes every autofix-* hand build an earlier version queued with the lander: the build leaves the merge
 *          line (archived, with a note saying where its PR stands). A PR that is still open is merged by `land <slug>`.
 *
 * Nothing here pushes to main: the only push is autofix/<slug> (or revert-…) to the same name on origin, and every
 * merge goes through the GitHub API on a green PR, pinned to its head. CI is never skipped and a check is never
 * weakened to get green.
 *
 * What the screens show: every merge, retry and undo is recorded here, not left to the session: one row in the
 * autofixer's activity list (autofixer.mjs activity, kinds merge / action / fix) and one action in the plan log Fixer
 * Watch reads (fixer-run@1 plan log, JSON lines). AXF_AUTOFIX_RECORD=off records nothing (tests of other parts).
 *
 * Output: every phase prints ONE JSON line on stdout for the activity log:
 *   { "$axf": "autofix-cycle@1", phase, ok, slug, pr, ciRun, sha, error, at, ...details }
 * phases: begin, commit, pull-main, push, pr, ci-dispatch, ci, retry, hold, guard, merge, probe, main-health, verify,
 * revert, undo, abandon, sweep, show. Progress notes go to stderr.
 * Exit: 0 done, 1 failed (red CI, conflict, merge refused, verify failed), 2 usage, 4 waiting (CI still busy or main
 * held: run the same command again later), 5 parked (abandoned, or the guard stopped it: move on, come back later).
 *
 * Data: the cycle record is cycles/<slug>.json in the plugin's data (framework/core/data-files.mjs pluginData).
 * Environment: AXF_AUTOFIX_WORKTREES (where worktrees go; default /root/axf-builds, else <tmp>/axf-autofix),
 * AXF_LAND_REPO_SLUG (owner/repo; default from the origin remote), AXF_LAND_GITHUB_API (https://api.github.com),
 * AXF_AUTOFIX_POLL_SEC (20), AXF_AUTOFIX_COAUTHOR (the model named in the commit trailer; default Claude Opus 5.5),
 * AXF_AUTOFIX_MERGE_METHOD (squash), AXF_AUTOFIX_LAND_RETRIES (2), AXF_AUTOFIX_GUARD_MAX (6),
 * AXF_AUTOFIX_GUARD_WINDOW_MIN (360), AXF_AUTOFIX_PLAN_LOG (the plan log; default
 * <repo>/.axf-<AXF_AUTOFIX_NAME or pipeline-autofixer-run>.plan.jsonl, beside the session's output log),
 * AXF_AUTOFIX_RECORD (off = no activity rows and no plan log lines), AXF_AUTOFIX_HOLD (off = main's hold is not asked).
 * AXF_AUTOFIX_REPO (the checkout git works in and worktrees are cut from; default: the one this file is in).
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginData } from '../../../../framework/core/data-files.mjs';

export const SCHEMA = 'autofix-cycle@1';
const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
const ROOT = resolve(HERE, '..', '..', '..', '..');
// the checkout git runs in: the one the session runs in (AXF_AUTOFIX_REPO, as deploy/pipeline-autofixer/run.sh), else this one
const GIT_ROOT = process.env.AXF_AUTOFIX_REPO ? resolve(process.env.AXF_AUTOFIX_REPO) : ROOT;
const TOKEN_CLI = join(ROOT, 'framework', 'cli', 'github-token.mjs');
const PROBES_CLI = join(HERE, 'probes.mjs');
const AF_CLI = join(HERE, 'autofixer.mjs');
const HOLD_CLI = join(ROOT, 'framework', 'cli', 'main-hold.mjs');
const BY = 'autofixer';
const BASE = 'main';
const REMOTE = 'origin';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;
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
function git(args, { cwd = GIT_ROOT, auth = false, allowFail = false, timeout = 300_000 } = {}) {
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
  Object.assign(rec, { worktree: dir, base, phase: 'begun', pr: null, head: null, ciRun: null, mergedSha: null, mergedAt: null, buildId: null, selfMerged: null, revertedBy: null, revertedAt: null, verify: null, abandonedAt: null });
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

// ------------------------------------------------------------------------------- what the screens show (recording)

const RECORD = process.env.AXF_AUTOFIX_RECORD !== 'off';
export const planLogPath = () => process.env.AXF_AUTOFIX_PLAN_LOG ?? join(GIT_ROOT, `.axf-${process.env.AXF_AUTOFIX_NAME || 'pipeline-autofixer-run'}.plan.jsonl`);
/** One line of the plan log Fixer Watch tails (fixer-run@1: an event body without the envelope). Never throws. */
function planLine(ev) {
  const file = RECORD ? planLogPath() : '';
  if (!file) return;
  try { appendFileSync(file, `${JSON.stringify({ at: nowIso(), ...ev })}\n`); } catch (e) { note(`plan log: ${e.message}`); } // axf-data: not data (a log beside the session's output log, tailed by Fixer Watch)
}
function activity(args) {
  const r = spawnSync(process.execPath, [AF_CLI, 'activity', ...args, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60_000 }); // axf-not-plugin:activity (the Autofixer's own CLI subcommand)
  if (r.status !== 0) return null; // no run is current (a drill, a test, a hand call): the phase lines still say it all
  try { return JSON.parse(r.stdout); } catch { return null; }
}
let trackSeq = 0;
/**
 * One merge, retry or undo as a row on both screens: an activity (kind merge | action | fix) and a plan-log action.
 * → { end(ok, { output, error, pr, prState, ci, summary }) }. Recording never fails the cycle.
 */
function track(kind, title, { slug = '', summary = '' } = {}) {
  title = str(title, 200);
  const node = `fc-${slug}-${Date.now().toString(36)}${(trackSeq += 1).toString(36)}`.slice(0, 64);
  const id = RECORD ? (activity(['open', '--kind', kind, '--title', title])?.id || '') : '';
  planLine({ kind: 'action-start', id: node, title, detail: { cycle: slug, kind }, ...(summary ? { summary } : {}) });
  return {
    end(ok, { output = '', error = '', pr = null, prState = '', ci = null, summary: said = '' } = {}) {
      if (id) {
        activity(['close', id, '--state', ok ? 'pass' : 'fail', ...(output ? ['--output', clip(redact(output), 1500)] : []), ...(error ? ['--error', clip(redact(error), 600)] : []),
          ...(pr ? ['--pr', String(pr), ...(prState ? ['--pr-state', prState] : [])] : []), ...(ci ? ['--ci', String(ci)] : [])]);
      }
      planLine({ kind: 'action-end', id: node, status: ok ? 'passed' : 'failed', detail: { cycle: slug, ...(pr ? { pr } : {}), ...(error ? { error: clip(redact(error), 400) } : {}) }, ...(said || error ? { summary: clip(redact(said || error), 500) } : {}) });
    },
  };
}
/** A row that is one moment, not a span: the decision to retry. */
const mark = (kind, title, opts, result) => track(kind, title, opts).end(true, result);

// ------------------------------------------------------------------------------------------------ the runaway guard

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
export const GUARD = { max: Math.floor(num(process.env.AXF_AUTOFIX_GUARD_MAX, 6)), windowMin: num(process.env.AXF_AUTOFIX_GUARD_WINDOW_MIN, 360) };
/**
 * Has this cycle failed too often to try again now? Counts its failed attempts (red CI, a merge that did not go
 * through, a conflict) inside the window. → { tripped, count, max, windowMin, freeAt }. Pure.
 */
export function guard(rec, now = Date.now(), { max = GUARD.max, windowMin = GUARD.windowMin } = {}) {
  const recent = (rec?.attempts || []).map((a) => Date.parse(a?.at)).filter((t) => Number.isFinite(t) && now - t < windowMin * 60e3).sort((a, b) => a - b);
  const tripped = recent.length >= max;
  return { tripped, count: recent.length, max, windowMin, freeAt: tripped ? new Date(recent[recent.length - max] + windowMin * 60e3).toISOString() : '' };
}
/** A failed attempt: counted for the guard, kept on the cycle, then thrown like any other failure. */
function failAttempt(rec, phase, message, extra = {}) {
  rec.attempts = [...(rec.attempts || []), { at: nowIso(), phase, why: clip(redact(message), 200) }].slice(-40);
  event(rec, phase, false, { why: clip(redact(message), 200) }); saveCycle(rec);
  fail(phase, message, extra);
}

// ----------------------------------------------------------------------------------------------------------- land

const MERGE_METHODS = ['squash', 'merge', 'rebase'];
const mergeMethod = () => (MERGE_METHODS.includes(process.env.AXF_AUTOFIX_MERGE_METHOD) ? process.env.AXF_AUTOFIX_MERGE_METHOD : 'squash');
const fetchMain = (dir) => git(['fetch', '--quiet', REMOTE, `+refs/heads/${BASE}:refs/remotes/${REMOTE}/${BASE}`], { cwd: dir, auth: true });
const lines = (t) => t.split('\n').filter(Boolean);
/** A merge or a revert left open in the worktree (its conflicts wait to be resolved). → ['MERGE_HEAD' | 'REVERT_HEAD'] */
function openOps(dir) {
  return ['MERGE_HEAD', 'REVERT_HEAD'].filter((f) => { const p = git(['rev-parse', '--git-path', f], { cwd: dir, allowFail: true }).out; return p && existsSync(resolve(dir, p)); });
}
/** Files of the worktree that still hold conflict markers. */
function markedFiles(dir, files) {
  return files.filter((f) => { try { return /^(<{7}|>{7})( |$)/m.test(readFileSync(join(dir, f), 'utf8')); } catch { return false; } });
}

/** Commit what the worktree holds; an open merge or revert is concluded once nothing in it carries conflict markers. */
function commitWork(rec, dir, { title, body, message }) {
  const slug = rec.slug;
  const open = openOps(dir);
  if (open.length) {
    const left = markedFiles(dir, lines(git(['diff', '--name-only', '--diff-filter=U'], { cwd: dir, allowFail: true }).out));
    if (left.length) fail('commit', `${left.length} file(s) in ${dir} still hold conflict markers: ${left.join(', ')}. Resolve them, then land again`, { files: left, worktree: dir });
  }
  git(['add', '-A'], { cwd: dir });
  const staged = lines(git(['diff', '--cached', '--name-only'], { cwd: dir }).out);
  if (!staged.length && !open.length) return emit('commit', true, { slug, sha: git(['rev-parse', 'HEAD'], { cwd: dir }).out, files: [], note: 'nothing new to commit' });
  const subject = open.includes('MERGE_HEAD') ? `Merge ${BASE} into ${rec.branch}: conflicts resolved` : (message || title);
  git(['commit', '--quiet', '--allow-empty', '-m', `${subject}\n\n${body && !open.length ? `${clip(body, 2000)}\n\n` : ''}${TRAILER}`], { cwd: dir });
  if (open.length) { event(rec, 'resolve', true, { op: open[0], files: staged.slice(0, 40) }); mark('action', `Resolved the ${open.includes('MERGE_HEAD') ? `merge of ${BASE}` : 'revert'} in ${slug}: ${staged.length} file(s)`, { slug }, { output: staged.slice(0, 40).join('\n') }); }
  return emit('commit', true, { slug, sha: git(['rev-parse', 'HEAD'], { cwd: dir }).out, files: staged.slice(0, 40), ...(open.length ? { resolved: open[0] === 'MERGE_HEAD' ? 'merge' : 'revert' } : {}) });
}

/** Merge origin/main into the branch. A conflict is left open in the worktree for the session to resolve. → head sha */
function pullMain(rec, dir) {
  const { slug, branch } = rec;
  fetchMain(dir);
  const ahead = Number(git(['rev-list', '--count', `${REMOTE}/${BASE}..HEAD`], { cwd: dir }).out) || 0;
  if (!ahead) fail('pull-main', `${branch} has nothing main lacks: nothing to land (abandon the cycle, or make the change first)`);
  const m = git(['merge', '--no-edit', '--quiet', `${REMOTE}/${BASE}`], { cwd: dir, allowFail: true });
  if (m.code !== 0) {
    const files = lines(git(['diff', '--name-only', '--diff-filter=U'], { cwd: dir, allowFail: true }).out);
    if (!files.length) { git(['merge', '--abort'], { cwd: dir, allowFail: true }); fail('pull-main', `main does not merge into ${branch}: ${clip(m.err || m.out, 300)}`); }
    failAttempt(rec, 'pull-main', `main does not merge into ${branch}: conflicts in ${files.join(', ')}. The merge is left open in ${dir}: resolve every file there (keep what main needs and what the fix needs), then run land again`, { files, worktree: dir, next: 'resolve the conflicts in the worktree, then land again' });
  }
  const sha = git(['rev-parse', 'HEAD'], { cwd: dir }).out;
  emit('pull-main', true, { slug, sha, main: git(['rev-parse', `${REMOTE}/${BASE}`], { cwd: dir }).out });
  return sha;
}

/** Has main moved past what this head holds? (fetches first) */
function mainMoved(dir, sha) {
  fetchMain(dir);
  return git(['merge-base', '--is-ancestor', `${REMOTE}/${BASE}`, sha], { cwd: dir, allowFail: true }).code !== 0;
}

/** CI once for this head: the run that is there, else one dispatch (recorded per head), then wait. → { verdict, run, timeoutMin } */
async function ciOnce(rec, { repo, wf, required, cfg, pr, sha, ciStartMin, ciWaitMin }) {
  let runs = await findRuns(repo, wf, sha);
  if (!runs.length && !rec.dispatched[sha]) {
    const until = Date.now() + ciStartMin * 60e3;
    while (!runs.length && Date.now() < until) { await sleep(POLL_MS); runs = await findRuns(repo, wf, sha); }
    if (!runs.length) {
      rec.dispatched[sha] = nowIso(); saveCycle(rec); // recorded before the call: a retry never dispatches this head twice
      await gh('POST', `/repos/${repo}/actions/workflows/${encodeURIComponent(wf)}/dispatches`, { ref: rec.branch });
      emit('ci-dispatch', true, { slug: rec.slug, pr: pr.number, sha, workflow: wf, why: `no pull_request run started in ${ciStartMin} min` });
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
  return { verdict, run, timeoutMin };
}

/** Is main held for landing (main-hold@1)? A cycle that fixes main is the one thing a hold lets through. */
function heldForLanding(rec) {
  if (process.env.AXF_AUTOFIX_HOLD === 'off' || !existsSync(HOLD_CLI)) return { held: false, why: '' };
  const r = spawnSync(process.execPath, [HOLD_CLI, 'blocks', 'landing', '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 });
  if (r.status !== 4) return { held: false, why: '' };
  let why = ''; try { const j = JSON.parse(r.stdout); why = str(j.why || j.reason || j.line, 300); } catch { why = clip(r.stdout, 300); }
  if (rec.probe === 'ci-main') return { held: false, why, fixesMain: true };
  return { held: true, why: why || 'main is held until its CI is green' };
}

/** The build an earlier version filed with the lander for this cycle leaves the merge line: the autofixer merges it now. */
async function leaveLanderLine(rec, why) {
  if (!rec.buildId) return '';
  try {
    const store = await import('../../../../framework/cli/builds-store.mjs'); const P2 = await import('../../../../framework/core/pipeline-status.mjs');
    const b = store.readBuild(rec.buildId);
    if (!b || b.deleted || b.status === 'landed' || b.status === P2.EXIT) return '';
    store.setFlowStatus(rec.buildId, P2.EXIT, { by: BY, why });
    return rec.buildId;
  } catch (e) { note(`build ${rec.buildId}: ${e.message}`); return ''; }
}

/** The autofixer's own merge of its green PR, pinned to the head CI went green on. → { ok, sha, error } */
async function selfMerge(rec, { repo, pr, sha, title, body, run }) {
  const slug = rec.slug; let method = mergeMethod();
  const t = track('merge', `Merge ${slug}: PR #${pr.number}, ${method}, pinned to ${sha.slice(0, 9)}`, { slug, summary: `CI is green on "${title}", so the autofixer merges it itself.` });
  const message = `${body ? `${clip(body, 2000)}\n\n` : ''}Pipeline Autofixer fix cycle ${slug}${rec.probe ? ` (probe ${rec.probe})` : ''}. CI green on ${sha} (run ${run?.id ?? 'n/a'}).\n\n${TRAILER}`;
  const put = (m) => gh('PUT', `/repos/${repo}/pulls/${pr.number}/merge`, { sha, merge_method: m, commit_title: `${title} (#${pr.number})`, ...(m === 'rebase' ? {} : { commit_message: message }) });
  let merged = null; let error = null;
  try { merged = await put(method); } catch (e) {
    error = e;
    const fallback = landerCfg().mergeMethod;
    if (e.status === 405 && /not allowed/i.test(e.message) && MERGE_METHODS.includes(fallback) && fallback !== method) { // the repo forbids this method: the lander's is allowed
      note(`${method} merges are not allowed on ${repo}: merging with ${fallback}`); method = fallback;
      try { merged = await put(method); error = null; } catch (e2) { error = e2; }
    }
  }
  if (!merged) { // a write may have reached GitHub although the answer did not: the PR itself says whether it merged
    const p = await gh('GET', `/repos/${repo}/pulls/${pr.number}`).catch(() => null);
    if (p?.merged) merged = { sha: p.merge_commit_sha };
  }
  if (!merged) {
    const why = error?.message || 'the merge was not confirmed';
    emit('merge', false, { slug, pr: pr.number, ciRun: run?.id ?? null, sha, error: why, method, status: error?.status ?? null });
    t.end(false, { error: why, pr: pr.number, prState: 'open', ci: run?.id, summary: `The merge of "${title}" did not go through: ${why}` });
    return { ok: false, error: why, status: error?.status ?? null };
  }
  rec.selfMerged = { at: nowIso(), head: sha, sha: merged.sha, ciRun: run?.id ?? null, method }; saveCycle(rec);
  t.end(true, { output: `merged as ${merged.sha} (${method}); CI green on ${sha}, run ${run?.id ?? 'n/a'}`, pr: pr.number, prState: 'merged', ci: run?.id, summary: `Merged "${title}" into main (PR #${pr.number}).` });
  return { ok: true, sha: merged.sha, method };
}

async function buildNote(id, text) {
  try {
    const store = await import('../../../../framework/cli/builds-store.mjs');
    store.withBuild(id, (b) => { b.notes = [...(b.notes || []), { text: str(text, 2000), at: nowIso(), by: BY }]; return b; }, { by: BY, action: 'autofix-cycle:note', note: id });
  } catch (e) { note(`note on ${id}: ${e.message}`); }
}

export async function land(slug, { title = '', body = '', message = '', probe = '', retries = null, ciStartMin = 3, ciWaitMin = 0 } = {}) {
  const rec = readCycle(slug);
  if (!rec?.worktree || !existsSync(rec.worktree)) fail('land', `no worktree for ${slug}: run begin ${slug} first`, { code: EXIT.usage });
  if (probe) rec.probe = probe;
  rec.dispatched ||= {};
  const dir = rec.worktree; const branch = rec.branch;
  if (!branch.startsWith('autofix/')) fail('land', `refusing to land from ${branch}: only autofix/* branches`);
  const repo = repoSlug(); const cfg = landerCfg();
  const wf = cfg.workflow || 'android.yml'; const required = Array.isArray(cfg.requiredChecks) ? cfg.requiredChecks : [];
  title = str(title || rec.title || `Autofix: ${slug}`, 200); rec.title = title;
  const maxRetries = Math.max(0, Math.floor(retries ?? num(process.env.AXF_AUTOFIX_LAND_RETRIES, 2)));

  // the runaway guard: a cycle that keeps failing is parked, not hammered
  const g = guard(rec);
  if (g.tripped) fail('guard', `${slug} failed ${g.count} time(s) in the last ${g.windowMin} min (the guard allows ${g.max}): park it, work the other items, then come back with a different approach (or undo). Free again at ${g.freeAt}`, { code: EXIT.abandoned, attempts: g.count, freeAt: g.freeAt });

  const cur = git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }).out;
  if (cur !== branch) fail('commit', `the worktree is on ${cur}, not ${branch}`);
  commitWork(rec, dir, { title, body, message });

  for (let tries = 0; ; tries += 1) {
    // pull main in (a conflict stays open in the worktree and stops this land)
    const sha = pullMain(rec, dir);

    // push: only ever to the same autofix branch on origin (a lease on what origin had, never a blind force, never main)
    const remoteHead = git(['ls-remote', REMOTE, `refs/heads/${branch}`], { cwd: dir, auth: true }).out.split(/\s+/)[0] || '';
    const lease = remoteHead && git(['merge-base', '--is-ancestor', remoteHead, sha], { cwd: dir, allowFail: true }).code !== 0 ? [`--force-with-lease=refs/heads/${branch}:${remoteHead}`] : [];
    if (remoteHead !== sha) git(['push', '--quiet', ...lease, REMOTE, `${sha}:refs/heads/${branch}`], { cwd: dir, auth: true });
    rec.head = sha; saveCycle(rec);
    emit('push', true, { slug, sha, branch, replaced: lease.length ? remoteHead : null });

    // the PR: the open one on this branch, else a new one
    const owner = repo.split('/')[0];
    let pr = ((await gh('GET', `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=5`)) || []).find((p) => p.base?.ref === BASE);
    const prBody = `${body || `Pipeline Autofixer fix cycle \`${slug}\`.`}\n\n${rec.probe ? `Motivating probe: \`${rec.probe}\`${rec.why ? ` (${rec.why})` : ''}.\n\n` : ''}CI runs once on this head; the autofixer merges it itself, pinned to the head CI went green on.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)`;
    if (!pr) pr = await gh('POST', `/repos/${repo}/pulls`, { title, head: branch, base: BASE, body: prBody });
    rec.pr = pr.number; saveCycle(rec);
    emit('pr', true, { slug, pr: pr.number, sha, url: pr.html_url });

    // CI once for this head
    const { verdict, run, timeoutMin } = await ciOnce(rec, { repo, wf, required, cfg, pr, sha, ciStartMin, ciWaitMin });
    const ciExtra = { slug, pr: pr.number, ciRun: run?.id ?? null, sha, url: run?.html_url ?? null, workflow: wf, why: verdict.why };
    if (verdict.state === 'pending') fail('ci', `CI on ${sha.slice(0, 9)} has no result after ${timeoutMin} min (${verdict.why}): land again later`, { code: EXIT.waiting, ...ciExtra });
    if (verdict.state === 'red') {
      if (tries < maxRetries && mainMoved(dir, sha)) { // main moved under a red head: pull it in and let CI judge the new head once
        event(rec, 'ci', false, { sha, why: verdict.why });
        emit('retry', true, { ...ciExtra, reason: 'ci-red', attempt: tries + 1, of: maxRetries, next: 'main moved since this head: pulling main in, CI runs once on the new head' });
        mark('action', `Retry ${slug}: CI red on ${sha.slice(0, 9)} and main moved, pulling main in (retry ${tries + 1} of ${maxRetries})`, { slug, summary: `CI failed on "${title}" and main has changed since, so main is pulled in and CI runs once more on the new head.` }, { error: verdict.why, pr: pr.number, ci: run?.id });
        continue;
      }
      failAttempt(rec, 'ci', `CI is red on ${sha.slice(0, 9)}: ${verdict.why}. Not merged, and this head is never re-run: fix it with a new commit, try another approach or undo, then land again`, ciExtra);
    }
    event(rec, 'ci', true, { sha }); emit('ci', true, ciExtra);

    // merge it ourselves, pinned to the green head
    const fresh = await gh('GET', `/repos/${repo}/pulls/${pr.number}`);
    if (fresh.merged) return finishMerged(rec, fresh, sha, repo);
    if (fresh.state === 'closed') fail('merge', `PR #${pr.number} was closed without merging: land again opens a new one`, { pr: pr.number, sha, ciRun: run?.id ?? null });
    if (fresh.head?.sha !== sha) fail('merge', `PR #${pr.number} head moved to ${str(fresh.head?.sha, 9)} after CI went green on ${sha.slice(0, 9)}: land again`, { pr: pr.number, sha });
    const hold = heldForLanding(rec);
    if (hold.held) fail('hold', `main is held (${hold.why}): PR #${pr.number} is green and merges as soon as main is green again. Red main is the top item: fix it first, then land again`, { code: EXIT.waiting, pr: pr.number, sha, ciRun: run?.id ?? null });
    const left = await leaveLanderLine(rec, `autofix cycle ${slug}: the autofixer merges its own fixes now`);
    if (left) note(`build ${left} taken out of the lander's line`);
    const m = await selfMerge(rec, { repo, pr, sha, title, body, run });
    if (m.ok) return finishMerged(rec, { ...fresh, merged: true, merge_commit_sha: m.sha, merged_at: nowIso() }, sha, repo, { self: true, method: m.method });

    // the merge failed: pull main in, CI once on the new head (a head CI already judged is not run again), try again
    if (tries >= maxRetries) failAttempt(rec, 'merge', `the merge of PR #${pr.number} failed ${tries + 1} time(s): ${m.error}. Try another approach: change the fix, undo the earlier change it clashes with (undo <slug>), or park it and come back`, { pr: pr.number, sha, ciRun: run?.id ?? null });
    event(rec, 'merge', false, { sha, why: clip(m.error, 200) });
    emit('retry', true, { slug, pr: pr.number, ciRun: run?.id ?? null, sha, reason: 'merge-failed', attempt: tries + 1, of: maxRetries, why: m.error, next: 'pulling main in; CI runs once if the head changes; then the merge is tried again' });
    mark('action', `Retry ${slug}: merge of PR #${pr.number} failed, pulling main in (retry ${tries + 1} of ${maxRetries})`, { slug, summary: `The merge of "${title}" failed, so main is pulled into the fix and it is tried again.` }, { error: m.error, pr: pr.number, ci: run?.id });
    await sleep(Math.min(POLL_MS, 5000));
  }
}

/**
 * The fix is on main: the VPS checkout pulls it now (the host's own update, the one cron runs) and host daemons whose
 * own code it changed are restarted, one at a time, so the fix runs instead of waiting for someone to restart them
 * (deploy/host-services/code-refresh.mjs pull, in a unit of its own). Best effort; a checkout the host services do
 * not run from (a test clone, a worktree) is left alone by the hook itself.
 */
function codeRefresh() {
  const hook = join(GIT_ROOT, 'deploy', 'host-services', 'code-refresh.mjs'); // the deploy folder of the host daemons, not the console plugin: axf-not-plugin:host-services
  if (!existsSync(hook) || process.env.AXF_CODE_REFRESH === 'off') return;
  try { spawnSync(process.execPath, [hook, 'pull', '--detach', '--from', 'autofixer', '--json'], { cwd: GIT_ROOT, encoding: 'utf8', timeout: 30_000 }); } catch (e) { note(`code refresh: ${e.message}`); }
}

async function finishMerged(rec, p, head, repo, { self = false, method = '' } = {}) {
  rec.mergedSha = p.merge_commit_sha; rec.mergedAt = p.merged_at; rec.phase = 'merged';
  event(rec, 'merge', true, { sha: rec.mergedSha, self }); saveCycle(rec);
  if (rec.revertOf) { // this cycle was an undo: the change it reverts is off main now, however the revert got here
    const orig = readCycle(rec.revertOf);
    if (orig && !orig.revertedAt && (!rec.reverts || rec.reverts === orig.mergedSha)) { Object.assign(orig, { revertedBy: rec.slug, revertedAt: nowIso(), phase: 'reverted' }); event(orig, 'undo', true, { by: rec.slug }); saveCycle(orig); }
  }
  // the branch is ours and its work is on main: take it off origin (a failure only leaves a stale branch)
  let branchDeleted = false;
  if (self && rec.branch?.startsWith('autofix/')) branchDeleted = await gh('DELETE', `/repos/${repo}/git/refs/heads/${rec.branch}`).then(() => true, (e) => { note(`branch ${rec.branch}: ${e.message}`); return false; });
  if (rec.buildId) await buildNote(rec.buildId, `PR #${p.number} merged as ${rec.mergedSha}${self ? ' by the Pipeline Autofixer itself' : ''}.`);
  emit('merge', true, { slug: rec.slug, pr: p.number, ciRun: rec.ciRun ?? null, sha: rec.mergedSha, head, by: self ? BY : (p.merged_by?.login || null), self, ...(method ? { method } : {}), branchDeleted });
  codeRefresh();
  return EXIT.ok;
}

// --------------------------------------------------------------------------------------------------------- verify

/**
 * Which later push run on main judges a cancelled one (every later run contains its commit): the earliest that
 * finished (not cancelled itself), else the earliest still going, else null. Taking the newest instead never settled
 * on a busy main: each newest run was cancelled by the next push in turn, while an older later run was already green.
 */
export function judgingRun(runs, run) {
  const later = (runs || []).filter((x) => x.head_branch === BASE && x.id !== run.id && Date.parse(x.created_at) > Date.parse(run.created_at))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  return later.find((x) => x.status === 'completed' && x.conclusion !== 'cancelled') || later.find((x) => x.status !== 'completed') || null;
}

/** The push run of `wf` on main created after `run` that judges it (judgingRun), or null. */
async function newerMainRun(repo, wf, run) {
  const j = await gh('GET', `/repos/${repo}/actions/workflows/${encodeURIComponent(wf)}/runs?branch=${BASE}&event=push&per_page=50`);
  return judgingRun(j?.workflow_runs, run);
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
  // main's CI on the merge first, the probe after it: a probe read while that run is still going sees the state from
  // before the merge (ci-main judged by the previous, red run; an issue the merge's own CI run closes still open), and
  // a verify that failed on that would revert a good fix (PR 1027, Nov 30 2026)
  const mh = await mainHealth(repo, wf, rec.mergedSha, ciWaitMin || Number(cfg.ciTimeoutMin) || 120);
  emit('main-health', mh.ok === true, { slug, pr: rec.pr, ciRun: mh.ciRun, sha: rec.mergedSha, url: mh.url, why: mh.why, error: mh.ok === true ? null : mh.why });
  if (mh.ok === null) fail('verify', `main's CI on the merge has no result yet (${mh.why}): verify again later`, { code: EXIT.waiting, pr: rec.pr, ciRun: mh.ciRun, sha: rec.mergedSha });
  let pr = null;
  if (id) {
    pr = await probeOne(id);
    // a fix of main is judged by main's CI on its own merge: a red run on a later commit (someone else's change) is a
    // new ci-main item, not this fix failing
    if (id === 'ci-main' && mh.ok && !pr.ok) pr = { ...pr, ok: true, evidence: `main's CI on the merge passed (${mh.why}); the probe now says: ${pr.evidence}` };
    emit('probe', pr.ok, { slug, pr: rec.pr, sha: rec.mergedSha, probe: id, evidence: clip(pr.evidence, 400), error: pr.ok ? null : clip(pr.evidence, 400) });
  }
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
  const code = await revert(rec, why); // the change is undone: the verify still failed
  return code === EXIT.ok ? EXIT.failed : code;
}

/**
 * Take a merged cycle back off main: a revert cycle (revert-<slug>) through the same begin → land path, merged by the
 * autofixer itself. A revert that does not apply cleanly is left open in the revert worktree for the session to
 * resolve; `land revert-<slug>` then finishes it. → the land's exit code (0 = the revert is on main).
 */
async function revert(rec, why) {
  const rslug = `revert-${rec.slug}`.slice(0, 30).replace(/-+$/, '');
  const t = track('fix', `Undo ${rec.slug}: revert PR #${rec.pr ?? '?'} (${str(rec.mergedSha, 9)}) on main`, { slug: rec.slug, summary: `Taking "${rec.title || rec.slug}" back off main: ${why}` });
  try {
    const title = `Revert autofix ${rec.slug} (PR #${rec.pr})`;
    const prior = readCycle(rslug);
    const resumed = prior?.revertOf === rec.slug && prior.reverts === rec.mergedSha && prior.phase !== 'merged' && prior.worktree && existsSync(prior.worktree);
    if (!resumed) {
      if (worktreeOn(branchOf(rslug))) await abandon(rslug, { why: `a new undo of ${rec.slug}` }); // an older revert of this slug: start clean
      await begin(rslug, { probe: 'ci-main', why: `revert ${rec.slug}: ${why}`, from: rec.slug });
      const r = readCycle(rslug); r.reverts = rec.mergedSha; r.title = title; saveCycle(r);
      if (git(['cat-file', '-e', `${rec.mergedSha}^{commit}`], { cwd: r.worktree, allowFail: true }).code) git(['fetch', '--quiet', REMOTE, BASE], { cwd: r.worktree, auth: true });
      const parents = git(['rev-list', '--parents', '-n', '1', rec.mergedSha], { cwd: r.worktree, allowFail: true }).out.split(' ').length - 1;
      const rv = git(['revert', '--no-edit', ...(parents > 1 ? ['-m', '1'] : []), rec.mergedSha], { cwd: r.worktree, allowFail: true });
      if (rv.code) {
        const files = lines(git(['diff', '--name-only', '--diff-filter=U'], { cwd: r.worktree, allowFail: true }).out);
        if (!files.length) { git(['revert', '--abort'], { cwd: r.worktree, allowFail: true }); fail('revert', `git revert of ${rec.mergedSha.slice(0, 9)} failed: ${clip(rv.err || rv.out, 300)}`, { sha: rec.mergedSha }); }
        rec.revertedBy = rslug; saveCycle(rec);
        fail('revert', `the revert of ${rec.mergedSha.slice(0, 9)} clashes with what main holds now: conflicts in ${files.join(', ')}. It is left open in ${r.worktree}: resolve every file there, then run land ${rslug}`, { sha: rec.mergedSha, files, worktree: r.worktree, revertSlug: rslug, next: `resolve the conflicts, then land ${rslug}` });
      }
      emit('revert', true, { slug: rec.slug, pr: rec.pr, sha: git(['rev-parse', 'HEAD'], { cwd: r.worktree }).out, reverts: rec.mergedSha, revertSlug: rslug, why });
    }
    rec.revertedBy = rslug; saveCycle(rec);
    const code = await land(rslug, { title, body: `Pipeline Autofixer: \`${rec.slug}\` merged as ${rec.mergedSha} and is taken back. ${why}. This reverts it so main is not left broken.` });
    if (code === EXIT.ok) Object.assign(rec, readCycle(rec.slug) || {}); // the revert's merge marked this cycle undone
    t.end(code === EXIT.ok, { output: `revert cycle ${rslug}, exit ${code}`, pr: readCycle(rslug)?.pr ?? null, summary: code === EXIT.ok ? `"${rec.title || rec.slug}" is off main again.` : '' });
    return code;
  } catch (e) {
    if (e instanceof CycleError) {
      emit(e.phase, false, { slug: rslug, error: e.message, ...e.extra });
      t.end(false, { error: e.message });
      return [EXIT.waiting, EXIT.abandoned].includes(e.code) ? e.code : EXIT.failed;
    }
    t.end(false, { error: e?.message || String(e) });
    throw e;
  }
}

// ----------------------------------------------------------------------------------------------------------- undo

/** Undo the autofixer's own change: revert it on main when it merged, else close its PR and drop its worktree. */
export async function undo(slug, { why = '' } = {}) {
  const rec = readCycle(slug);
  if (!rec) fail('undo', `no cycle ${slug}`, { code: EXIT.usage });
  if (rec.revertOf) fail('undo', `${slug} is itself a revert: a revert is not undone. Begin the fix again under a new slug`, { code: EXIT.usage });
  why = why || 'undone by the autofixer to clear the way for another fix';
  const repo = repoSlug();
  if (!rec.mergedSha && rec.pr) {
    const p = await gh('GET', `/repos/${repo}/pulls/${rec.pr}`);
    if (p?.merged) { rec.mergedSha = p.merge_commit_sha; rec.mergedAt = p.merged_at; saveCycle(rec); }
  }
  if (rec.mergedSha) {
    if (rec.revertedAt) { emit('undo', true, { slug, pr: rec.pr ?? null, sha: rec.mergedSha, note: `already undone by ${rec.revertedBy}` }); return EXIT.ok; }
    const code = await revert(rec, why);
    emit('undo', code === EXIT.ok, { slug, pr: rec.pr ?? null, sha: rec.mergedSha, revertSlug: rec.revertedBy || null, merged: true, error: code === EXIT.ok ? null : `the revert has not landed yet (exit ${code}): see the lines above`, why });
    return code;
  }
  // never merged: nothing is on main, so the undo is closing the PR and dropping the worktree
  const t = track('fix', `Undo ${slug}: not merged, closing PR${rec.pr ? ` #${rec.pr}` : ''} and dropping the worktree`, { slug, summary: `Dropping the unmerged fix "${rec.title || slug}": ${why}` });
  await abandon(slug, { closePr: true, why });
  t.end(true, { pr: rec.pr ?? null, prState: rec.pr ? 'closed' : '' });
  emit('undo', true, { slug, pr: rec.pr ?? null, sha: rec.head ?? null, merged: false, why });
  return EXIT.ok;
}

// ---------------------------------------------------------------------------------------------------------- sweep

/**
 * Close the autofix-* hand builds an earlier version queued with the lander. Each one leaves the merge line (archived)
 * with a note saying where its PR stands; a PR that is still open is merged by `land <slug>`. → exit 0
 */
export async function sweep({ dryRun = false } = {}) {
  const store = await import('../../../../framework/cli/builds-store.mjs'); const P2 = await import('../../../../framework/core/pipeline-status.mjs');
  const open = (store.loadStore().builds || []).filter((b) => /^autofix-/.test(b.id) && b.hand?.by === BY && !b.deleted && b.status !== 'landed' && b.status !== P2.EXIT);
  const repo = open.length ? repoSlug() : ''; const out = [];
  for (const b of open) {
    const slug = String(b.branch || '').startsWith('autofix/') ? b.branch.slice('autofix/'.length) : b.id.replace(/^autofix-/, '');
    const prNo = Number(String(b.pr ?? '').match(/\d+/)?.[0]) || readCycle(slug)?.pr || null;
    let state = 'no PR';
    if (prNo) { const p = await gh('GET', `/repos/${repo}/pulls/${prNo}`).catch(() => null); state = !p ? 'PR unreadable' : p.merged ? 'merged' : p.state; }
    const next = state === 'open' ? `fix-cycle.mjs land ${slug} merges PR #${prNo} itself` : state === 'merged' ? 'nothing: it is on main' : 'dropped';
    const why = `the autofixer merges its own fixes now: PR ${prNo ? `#${prNo} is ${state}` : 'none'}; ${next}`;
    if (!dryRun) {
      try { store.setFlowStatus(b.id, P2.EXIT, { by: BY, why }); await buildNote(b.id, `Taken out of the lander's line: ${why}.`); mark('action', `Closed queued build ${b.id}: PR ${prNo ? `#${prNo} ${state}` : 'none'}`, { slug }, { output: why, pr: prNo, prState: ['open', 'merged', 'closed'].includes(state) ? state : '' }); }
      catch (e) { out.push({ build: b.id, slug, pr: prNo, prState: state, closed: false, error: e.message }); continue; }
    }
    out.push({ build: b.id, slug, pr: prNo, prState: state, was: b.status, closed: !dryRun, next });
  }
  emit('sweep', out.every((x) => !x.error), { slug: '', dryRun, builds: out, toLand: out.filter((x) => x.prState === 'open').map((x) => x.slug), error: out.filter((x) => x.error).map((x) => `${x.build}: ${x.error}`).join('; ') || null });
  return out.some((x) => x.error) ? EXIT.failed : EXIT.ok;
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
    if (['no-revert', 'close-pr', 'dry-run', 'json'].includes(k) || v === undefined || v.startsWith('--')) o[k] = true; else { o[k] = v; i += 1; }
  }
  return { pos, o };
}
const minutes = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const USAGE = 'usage: fix-cycle.mjs begin <slug> [--probe id] [--why …] | land <slug> --title … [--body …] [--message …] [--probe id] [--retries n] | verify <slug> [--probe id] [--no-revert] | undo <slug> [--why …] | abandon <slug> [--close-pr] [--why …] | sweep [--dry-run] | show <slug>';

export async function main(argv) {
  const { pos, o } = parse(argv); const [cmd, slug] = pos;
  if (!cmd || !['begin', 'land', 'verify', 'undo', 'abandon', 'sweep', 'show'].includes(cmd)) { console.error(USAGE); return EXIT.usage; }
  if (cmd === 'sweep') {
    try { return await sweep({ dryRun: !!o['dry-run'] }); } catch (e) { emit('sweep', false, { error: e?.message || String(e) }); return EXIT.failed; }
  }
  if (!slug || !SLUG_RE.test(slug)) { emit(cmd, false, { slug: str(slug, 40), error: `a slug is lowercase letters, digits and dashes, 30 at most (got "${str(slug, 40)}")` }); return EXIT.usage; }
  const text = (k, n) => (o[k] === true ? '' : str(o[k] || '', n));
  try {
    if (cmd === 'begin') { await begin(slug, { probe: text('probe', 60), why: text('why', 300) }); return EXIT.ok; }
    if (cmd === 'land') {
      if (!o.title || o.title === true) { emit('land', false, { slug, error: '--title is required' }); return EXIT.usage; }
      const retries = o.retries === undefined || o.retries === true || !Number.isFinite(Number(o.retries)) ? null : Math.min(5, Math.max(0, Math.floor(Number(o.retries))));
      return await land(slug, { title: String(o.title), body: text('body', 4000), message: text('message', 300), probe: text('probe', 60), retries, ciStartMin: minutes(o['ci-start-min'], 3), ciWaitMin: minutes(o['ci-wait-min'], 0) });
    }
    if (cmd === 'verify') return await verify(slug, { probe: text('probe', 60), noRevert: !!o['no-revert'], ciWaitMin: minutes(o['ci-wait-min'], 0) });
    if (cmd === 'undo') return await undo(slug, { why: text('why', 300) });
    if (cmd === 'abandon') return await abandon(slug, { closePr: !!o['close-pr'], why: text('why', 300) });
    const rec = readCycle(slug);
    emit('show', !!rec, { slug, pr: rec?.pr ?? null, ciRun: rec?.ciRun ?? null, sha: rec?.mergedSha || rec?.head || null, error: rec ? null : `no cycle ${slug}`, guard: rec ? guard(rec) : null, cycle: rec });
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
