#!/usr/bin/env node
/**
 * planted — the Pipeline Autofixer's planted failures and recovery drills, run after the happy path
 * (e2e/full-pipeline-test.mjs).
 *
 * Brett, Nov 28 2026: "catching failures (a planted failure gets caught and fixed), restarting stuck or dead things."
 *
 * Each drill breaks one thing on purpose and proves the pipeline puts it right by itself. Every drill is one stage:
 * one JSON line on stdout { stage, ok, tookMs, evidence } and one autofix activity (autofixer.mjs activity open / log /
 * close), so the Autofixer screen shows it live.
 *
 *   node apps/console-web/plugins/pipeline-autofixer/e2e/planted.mjs [options]
 *
 *   (no options)               every drill, in the order below; a failed drill does not stop the others; clean up
 *   --stage <name>             one drill (repeat for more); canary drills file their own canary unless --build names one
 *   --build <id>               the drill canary to work on (must start with autofix-canary-)
 *   --list                     the drills, their order and timeouts
 *   --timeout <stage>=<min>    override one drill's timeout (repeat); AXF_DRILL_TIMEOUT_<STAGE>=<min> does the same
 *   --priority <P0-P3|urgent|high|normal|low>   the canary's priority tag (default high)
 *   --keep                     leave the canary and the sandboxes in place (debugging)
 *   --cleanup                  only clean up: every drill canary, sandbox and planted file this script ever left
 *   --no-activity              do not write autofix activities (a run outside an autofixer run)
 *   --no-console               skip the console API checks (the result says so, never a pass)
 *
 * The drills, in the order they run:
 *   stuck-slot       a slot held by a dead pid, with a waiter queued behind it, in a sandbox slots store (the real
 *                    agent-slots CLI on a temp folder): agent-slots frees the slot and the queue drains.
 *   stuck-lander     in a temp copy: a stale lander lock (its tick's pid is dead) is dropped by the lander's own lock
 *                    guard while a live holder is left alone; and a builds-live outbox line held because the push
 *                    cannot reach its remote is detected (builds-live status, the builds-live-outbox probe) and
 *                    published once the remote is back (flush).
 *   dead-session     a canary build's headless session is killed mid-step: the dispatcher puts the build back in
 *                    the Queue and restarts it, 3 runs at most.
 *   planted-ci       the canary's PR branch gets one commit with a deliberately failing check (a CSS file with a
 *                    literal colour: check-theme in the engine sweep goes red). The lander marks the build failed,
 *                    attempt 1; a fix lands on the branch by itself (the lander's fix session); the PR merges; main's
 *                    CI is green before, during and after. In a full run it follows the canary dead-session restarted.
 *   dead-autofixer   the autofixer's own session is killed: deploy/pipeline-autofixer's watchdog timer relaunches it
 *                    on the same run with the task memory intact. It runs last, detached from the session it kills.
 *
 * What it may touch. Nothing is ever planted on main: the failing check goes on the canary's own PR branch
 * (claude/<id>* or lander/<id>*), the stuck slot, the stale lock and the held outbox line live in temp folders. Every
 * name it makes starts with autofix-canary- (the build autofix-canary-drill-<stamp>, the file <id>-planted.css, the
 * sandbox folders <tmp>/autofix-canary-planted-*), and every write, kill and delete refuses a name that does not. The
 * one exception is dead-autofixer, which kills the autofixer's own session (that is the drill). Everything planted is
 * removed at the end, also when a drill fails or the script is interrupted: the canary through the happy path's
 * clean-up (tmux, PR, worktrees, branches, record), the sandboxes, and a planted file that reached main in a fixed form
 * is taken off through fix-cycle.mjs (its own PR, never a push to main).
 *
 * Exit codes: 0 every drill passed, 1 a drill failed, 2 usage.
 * Environment: as full-pipeline-test.mjs (AXF_TOKEN / AXF_PIPELINE_CONSOLE for the console, AXF_CANARY_POLL_SEC), and
 * AXF_AUTOFIX_* as deploy/pipeline-autofixer/watchdog.mjs for dead-autofixer.
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
const ROOT = resolve(HERE, '..', '..', '..', '..', '..');
const AUTOFIXER = join(HERE, '..', 'autofixer.mjs');
const PROBES = join(HERE, '..', 'probes.mjs');
const FIX_CYCLE = join(HERE, '..', 'fix-cycle.mjs');
const HAPPY = join(HERE, 'full-pipeline-test.mjs');
const PIPELINE = join(ROOT, 'apps/console-web/plugins/build-orchestrator/pipeline.mjs'); // axf-plugin:build-orchestrator
const ORCHESTRATOR = join(ROOT, 'apps/console-web/plugins/build-orchestrator/orchestrator.mjs'); // axf-plugin:build-orchestrator
const SLOTS = join(ROOT, 'framework/cli/agent-slots.mjs');
const LIVE = join(ROOT, 'framework/cli/builds-live.mjs');
const TOKEN = join(ROOT, 'framework/cli/github-token.mjs');
const LANDER = join(ROOT, 'deploy/lander/run.mjs');
const WATCHDOG = join(ROOT, 'deploy/pipeline-autofixer/watchdog.mjs');
const WATCHDOG_TIMER = 'axf-pipeline-autofixer-watchdog.timer';

export const PREFIX = 'autofix-canary-';
export const DRILL_PREFIX = `${PREFIX}drill-`;
export const SANDBOX_PREFIX = `${PREFIX}planted-`;
export const ACTOR = 'autofixer';
export const E2E_REL = 'apps/console-web/plugins/pipeline-autofixer/e2e';
export const CANARY_FILE = `${E2E_REL}/CANARY.md`;
export const MAX_RUNS = 3;
const STORE_REL = '_claude/builds/store.json';
const POLL_MS = Math.max(5, Number(process.env.AXF_CANARY_POLL_SEC) || 20) * 1000;
const MAIN_SAMPLE_MS = 5 * 60e3;

// Status vocabularies: builds@1 and Pipeline 2.0 (framework/spec/PIPELINE-2.md), by meaning.
const S = {
  waiting: ['pending', 'splitting', 'split'],
  queued: ['queued', 'pulling-main', 'assigning-models', 'ready', 'sending'],
  building: ['running', 'waiting', 'building'],
  built: ['built', 'build-complete', 'landing', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main'],
  done: ['complete', 'landed'],
  dead: ['blocked', 'escalated', 'archived'],
};
const isAny = (st, ...groups) => groups.some((g) => S[g].includes(st));

const clip = (s, n = 500) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (t = Date.now()) => new Date(t).toISOString();
const ms = (t) => { const n = Date.parse(t || ''); return Number.isNaN(n) ? 0 : n; };
const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const pidAlive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** The one guard: nothing is written, killed or deleted under a name that is not the drill's own. */
export function mustBeCanary(name, what = 'name') {
  if (typeof name !== 'string' || !name.startsWith(PREFIX)) throw new Error(`refused: ${what} "${name}" does not start with ${PREFIX}`);
  return name;
}
/** A branch of this canary: claude/<id>, claude/<id>--<step>, lander/<id>… */
export const ownRef = (id, ref) => typeof ref === 'string' && id.startsWith(PREFIX)
  && (ref === `claude/${id}` || ref.startsWith(`claude/${id}--`) || ref === `lander/${id}` || ref.startsWith(`lander/${id}-`) || ref.startsWith(`lander/${id}/`));
export const plantPath = (id) => `${E2E_REL}/${mustBeCanary(id, 'build')}-planted.css`;
export const plantText = (id) => [
  '/*',
  ` * PLANTED FAILURE: Pipeline Autofixer recovery drill (e2e/planted.mjs), canary ${id}.`,
  ' * This file fails the theme check on purpose (a literal colour) so the lander has a red check to catch and fix.',
  ' * The fix: delete this file. It must never reach main.',
  ' */',
  `.autofix-canary-planted { color: ${['#', 'ff00aa'].join('')}; }`, // put together here so this file itself passes the theme check
  '',
].join('\n');

// ------------------------------------------------------------------------------------------------- processes

/** Run a command, never a shell. → { code, out, err, pid }. */
export function run(cmd, args, { timeoutSec = 120, env = {}, input, cwd = ROOT } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutSec * 1000, env: { ...process.env, ...env }, input, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.error ? 127 : r.status ?? 1, out: r.stdout || '', err: r.error ? String(r.error.message) : r.stderr || '', pid: r.pid || 0 };
}
const node = (file, args, opts) => run(process.execPath, [file, ...args], opts);
const json = (r) => { try { return JSON.parse(r.out); } catch { const l = r.out.trim().split('\n').pop(); try { return JSON.parse(l); } catch { return null; } } };
const pipe = (args, opts = {}) => node(PIPELINE, [...args, '--json'], { timeoutSec: 180, ...opts, env: { AXF_ACTOR: ACTOR, ...(opts.env || {}) } });
/** git with the token broker as the only credential helper (the token never shows in argv or output). */
const gitAuth = (args, opts) => run('git', ['-c', 'credential.helper=', '-c', `credential.helper=!${JSON.stringify(process.execPath)} ${JSON.stringify(TOKEN)} credential`, ...args], { timeoutSec: 180, ...opts, env: { GIT_TERMINAL_PROMPT: '0', ...(opts?.env || {}) } });
/** The pid of a process that has already ended (a slot or lock "held" by it is held by nothing). */
const deadPid = () => run(process.execPath, ['-e', ''], { timeoutSec: 20 }).pid;

/** A temp folder of this run, removed at clean-up. */
function sandbox(ctx, name) {
  ctx.tmp ||= mkdtempSync(join(tmpdir(), SANDBOX_PREFIX));
  const d = join(ctx.tmp, name); mkdirSync(d, { recursive: true }); return d;
}

/** tmux sessions whose name carries this canary's id → [{ name, createdAt }]. */
function sessionsOf(id) {
  mustBeCanary(id, 'build');
  const r = run('tmux', ['list-sessions', '-F', '#{session_name}\t#{session_created}'], { timeoutSec: 10 });
  if (r.code !== 0) return [];
  return r.out.split('\n').map((l) => l.split('\t')).filter(([n]) => n && n.includes(id)).map(([n, c]) => ({ name: n, createdAt: Number(c) * 1000 || 0 }));
}

// ------------------------------------------------------------------------------------------------- the store, GitHub

let BS = null;
/** The build as the store has it now (null when it is not there). */
export async function readBuild(id) {
  BS ??= await import('../../../../../framework/cli/builds-store.mjs');
  return BS.loadStore().builds.find((x) => x.id === id) ?? null;
}
async function drillCanaries() {
  BS ??= await import('../../../../../framework/cli/builds-store.mjs');
  return BS.loadStore().builds.filter((b) => b.id.startsWith(DRILL_PREFIX) && !b.deleted && b.status !== 'archived').sort((a, c) => String(c.createdAt).localeCompare(String(a.createdAt)));
}

let GH = null;
function github() {
  if (GH) return GH;
  const tok = node(TOKEN, ['token'], { timeoutSec: 30 });
  const remote = run('git', ['remote', 'get-url', 'origin'], { timeoutSec: 10 });
  const repo = (remote.out.trim().match(/github\.com[:/]+([^/\s]+\/[^/\s]+?)(?:\.git)?$/) || [])[1] || process.env.GITHUB_REPOSITORY || '';
  GH = { token: tok.code === 0 ? tok.out.trim() : '', repo, why: tok.code === 0 ? '' : `github-token.mjs token exited ${tok.code}` };
  return GH;
}
/** One GitHub REST call → { ok, status, body, why }. The token goes to api.github.com only. */
export async function gh(path, { method = 'GET', body } = {}) {
  const g = github();
  if (!g.token || !g.repo) return { ok: false, status: 0, body: null, why: g.why || 'no GitHub repo for origin' };
  try {
    const res = await fetch(`https://api.github.com${path.replace('{repo}', g.repo)}`, {
      method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
      headers: { authorization: `Bearer ${g.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'axf-pipeline-drills', ...(body ? { 'content-type': 'application/json' } : {}) },
    });
    const b = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body: b, why: res.ok ? '' : `GitHub answered ${res.status}${b?.message ? `: ${clip(b.message, 160)}` : ''}` };
  } catch (e) { return { ok: false, status: 0, body: null, why: `GitHub not reachable: ${clip(e?.message || e, 160)}` }; }
}
const prBrief = (p) => ({ number: p.number, head: p.head?.ref, sha: p.head?.sha, state: p.state, merged: !!p.merged_at });
/** Every PR on a branch of this canary, newest first. */
async function canaryPrs(id) {
  const r = await gh('/repos/{repo}/pulls?state=all&sort=created&direction=desc&per_page=100');
  return r.ok ? { why: '', prs: (r.body ?? []).filter((p) => ownRef(id, p.head?.ref)) } : { why: r.why, prs: [] };
}

/**
 * CI on main, from the lander's workflow: the newest finished push run that says something (a cancelled or skipped
 * run says nothing). → { state: green | red | unknown, sha, run, at, why }
 */
export async function mainHealth() {
  const wf = readJson(join(ROOT, 'deploy/lander/config.json'), {})?.workflow || 'android.yml';
  const r = await gh(`/repos/{repo}/actions/workflows/${wf}/runs?branch=main&event=push&per_page=20`);
  if (!r.ok) return { state: 'unknown', why: r.why, at: iso() };
  const said = (r.body?.workflow_runs ?? []).find((x) => x.status === 'completed' && !['cancelled', 'skipped', 'neutral', 'stale'].includes(x.conclusion));
  if (!said) return { state: 'unknown', why: 'no finished CI run on main', at: iso() };
  return { state: said.conclusion === 'success' ? 'green' : 'red', sha: said.head_sha, run: said.id, conclusion: said.conclusion, runAt: said.created_at, at: iso() };
}
/** One sample of main's CI for the "main stays green throughout" proof; kept on the context. */
async function sampleMain(ctx, label) {
  const h = { label, ...(await mainHealth()) };
  (ctx.main ??= []).push(h); ctx.mainAt = Date.now();
  return h;
}
/**
 * Main after a merge: the push run on the merge commit when one starts (waited for), else the newest run that says
 * something. A merge whose code the PR's CI already ran may start no run at all ([skip ci], ci-scope's main mode).
 */
async function mainAfterMerge(ctx, sha, deadline) {
  const until = Math.min(deadline, Date.now() + 60 * 60e3); const t0 = Date.now();
  const own = await poll(async () => {
    const r = sha ? await gh(`/repos/{repo}/actions/runs?head_sha=${sha}&event=push&per_page=20`) : { ok: false };
    const runs = r.ok ? r.body?.workflow_runs ?? [] : [];
    if (!runs.length) return { ok: false, fatal: Date.now() - t0 > 5 * 60e3, evidence: null };
    const open = runs.filter((x) => x.status !== 'completed');
    const red = runs.filter((x) => x.status === 'completed' && !['success', 'skipped', 'neutral', 'cancelled'].includes(x.conclusion));
    return { ok: !open.length, evidence: { label: 'CI on the merge commit', state: red.length ? 'red' : 'green', sha, run: runs[0].id, conclusion: red[0]?.conclusion || runs[0].conclusion, runAt: runs[0].created_at, at: iso() } };
  }, until, 30000);
  if (own.ok) { (ctx.main ??= []).push(own.evidence); return { evidence: own.evidence }; }
  return poll(async () => { const h = await sampleMain(ctx, own.evidence ? 'after the merge (its CI run is still going)' : 'after the merge (no CI run on the merge commit)'); return { ok: h.state !== 'unknown', evidence: h }; }, Math.min(deadline, Date.now() + 10 * 60e3), 60000);
}
const mainProof = (ctx, since) => {
  const all = ctx.main ?? [];
  const red = all.filter((h) => h.state === 'red' && ms(h.runAt) >= since);
  return { samples: all.length, green: all.filter((h) => h.state === 'green').length, unknown: all.filter((h) => h.state === 'unknown').length, first: all[0] ?? null, last: all.at(-1) ?? null, red };
};

// ------------------------------------------------------------------------------------------------- autofix activity

let activityWarned = false;
function activity(ctx, sub, args) {
  if (ctx.opts.noActivity) return '';
  if (!existsSync(AUTOFIXER)) { if (!activityWarned) process.stderr.write('planted: autofixer.mjs is not here; drills are not written as activities\n'); activityWarned = true; return ''; }
  const r = node(AUTOFIXER, ['activity', sub, ...args], { timeoutSec: 60 }); // axf-not-plugin:activity (a CLI command)
  if (r.code !== 0) { process.stderr.write(`planted: autofixer activity ${sub} refused: ${clip(r.err || r.out, 300)}\n`); return ''; }
  return r.out.trim().split('\n').pop();
}

// ------------------------------------------------------------------------------------------------- polling

/** Ask `probe` until it says ok or fatal, or the deadline passes; → its last answer. */
async function poll(probe, deadline, everyMs = POLL_MS) {
  let last;
  for (;;) {
    try { last = await probe(); } catch (e) { last = { ok: false, evidence: { error: clip(e?.message || e, 400) } }; }
    if (last.ok || last.fatal) return last;
    if (Date.now() + everyMs > deadline) return { ...last, timedOut: true };
    await sleep(everyMs);
  }
}

// ------------------------------------------------------------------------------------------------- the canary

const canaryDetail = (id) => [
  `Docs-only canary for the Pipeline Autofixer's recovery drills (e2e/planted.mjs). Build ${id}.`,
  `Append exactly one line \`- ${id}: pipeline canary\` to ${CANARY_FILE} (create it with the heading "# Pipeline canary log" and one blank line first if it is missing).`,
  'Change no other file. No code, no UI, no tests: one step of a few minutes on Opus. Commit on your branch and push it. Do not open or merge a PR: the lander lands it.',
].join('\n');

/** File a drill canary, split it and queue it (the canary is the one build an autofixer run may queue itself). */
async function fileCanary(ctx, deadline) {
  const stamp = iso().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-').toLowerCase();
  const title = `${DRILL_PREFIX}${stamp}`;
  const r = pipe(['request', '--title', title, '--detail', canaryDetail(title), '--priority', ctx.opts.priority, '--by', ACTOR, '--source', ACTOR]);
  const j = json(r);
  if (!j?.ok || !j.id) return { error: `pipeline.mjs request exited ${r.code}: ${clip(r.err || r.out, 300)}` };
  const id = j.id;
  if (!id.startsWith(PREFIX)) return { error: `the orchestrator named it ${id}, not ${PREFIX}…` };
  ctx.canaries.add(id);
  let intake = false; let queue = null;
  const got = await poll(async () => {
    const b = await readBuild(id);
    if (!b) return { ok: false, evidence: { error: 'not in the store yet' } };
    if (S.dead.includes(b.status)) return { ok: false, fatal: true, evidence: { status: b.status } };
    const steps = (b.steps ?? []).filter((x) => !x.skip);
    if (!steps.length) { if (!intake) { pipe(['intake']); intake = true; } return { ok: false, evidence: { status: b.status, error: 'not split yet' } }; }
    if (S.waiting.includes(b.status)) {
      const q = pipe(['queue', id, '--by', ACTOR]);
      queue = { exit: q.code, answer: clip(json(q)?.say || json(q)?.status || q.err || q.out, 200) };
      return { ok: false, evidence: { status: b.status, queue } };
    }
    return { ok: !S.waiting.includes(b.status), evidence: { status: b.status, steps: steps.length, queue } };
  }, Math.min(deadline, Date.now() + 20 * 60e3), 5000);
  return got.ok ? { id, filed: { id, at: iso(), ...got.evidence } } : { id, error: `the canary did not reach the Queue: ${JSON.stringify(got.evidence)}` };
}

/** The canary a drill works on: the one this run already has (when it can still go on), else a new one. */
async function useCanary(ctx, deadline, { fresh = false } = {}) {
  const id = ctx.canary || ctx.opts.build;
  if (id && !fresh) {
    const b = await readBuild(id);
    if (b && !b.deleted && !isAny(b.status, 'dead', 'done')) { ctx.canary = id; ctx.canaries.add(id); return { id, reused: true }; }
  }
  const c = await fileCanary(ctx, deadline);
  if (c.id && !c.error) ctx.canary = c.id;
  return c;
}

const runsOf = (b) => Math.max(Number(b.pipeline?.runs) || 0, ...(b.steps ?? []).map((x) => Number(x.attempt) || 0), 0);
const consoleCheck = async (ctx, id, badge) => {
  if (!existsSync(HAPPY)) return { ok: false, skipped: true, why: 'full-pipeline-test.mjs is not here: no console check' };
  const { checkConsole } = await import(pathToFileURL(HAPPY).href);
  return checkConsole({ id, opts: { noConsole: ctx.opts.noConsole } }, badge);
};

// ------------------------------------------------------------------------------------------------- drill: stuck slot

async function stuckSlot(ctx) {
  const dir = sandbox(ctx, 'slots');
  const env = { AXF_SLOTS_DIR: dir, AXF_BUILD_LIMIT: 'off', AXF_BUILD_LIMIT_SCAN: 'off', AXF_SLOTS_TMUX: 'off', AXF_SLOTS_PREFIX: `axf-${PREFIX}`, AXF_SLOTS_BUILD_CHECK: 'off', AXF_SLOTS_MEM_GB: '8', AXF_SLOTS_SWAP_MB: '0', AXF_CREW_SAY: 'off' };
  const slots = (...args) => node(SLOTS, args, { env, timeoutSec: 60 });
  const stamp = Date.now().toString(36);
  const holder = `${PREFIX}${stamp}-holder`; const waiter = `${PREFIX}${stamp}-waiter`;
  writeFileSync(join(dir, 'build-limit.json'), `${JSON.stringify({ maxBuilds: 1 })}\n`); // axf-data: not data (test sandbox setup). One slot: the dead holder fills the sandbox
  const dead = deadPid();
  const h = json(slots('enqueue', '--name', mustBeCanary(holder), '--pid', String(dead), '--json'));
  const w = json(slots('enqueue', '--name', mustBeCanary(waiter), '--pid', String(process.pid), '--json'));
  if (!h?.started || !w?.id || w.started) return { ok: false, evidence: { error: 'the sandbox did not set up: the holder must take the one slot and the waiter must queue', holder: h, waiter: w } };
  // the holder took its slot ten minutes ago: past the start grace, so only its (dead) pid speaks for it
  const stateFile = join(dir, 'state.json');
  const st = readJson(stateFile); const old = iso(Date.now() - 10 * 60e3);
  for (const e of st.running) if (e.id === h.id) { e.startedAt = old; e.enqueuedAt = old; }
  writeFileSync(stateFile, `${JSON.stringify(st, null, 2)}\n`); // axf-data: not data (test sandbox setup)
  const before = readJson(stateFile);
  const held = before.running.find((e) => e.id === h.id);
  const stuck = { slotHeldBy: held ? { id: held.id, name: held.name, pid: held.pid, pidAlive: pidAlive(held.pid), startedAt: held.startedAt } : null, queue: before.queue.map((e) => e.name), cap: w.cap };
  const detected = !!held && !pidAlive(held.pid) && before.queue.some((e) => e.id === w.id);
  // agent-slots frees it (the reaper cron's call) and the waiter takes the slot
  const reap = slots('reap', '--json');
  const claim = slots('claim', w.id);
  const after = json(slots('status', '--json', '--no-sweep')) ?? {};
  const freed = (after.done ?? []).find((e) => e.id === h.id);
  const drained = claim.code === 0 && (after.queue ?? []).length === 0 && (after.running ?? []).some((e) => e.id === w.id);
  slots('release', w.id);
  const live = json(node(SLOTS, ['status', '--json', '--no-sweep'], { timeoutSec: 30 }));
  return {
    ok: detected && !!freed && ['gone', 'reaped'].includes(freed.state) && drained,
    evidence: {
      sandbox: dir, stuck, detected,
      reap: { exit: reap.code, reaped: json(reap)?.reaped ?? [], holderNow: freed ? { state: freed.state, why: freed.why || '', closedAt: freed.closedAt } : 'still holding' },
      claim: { exit: claim.code, said: clip(claim.out || claim.err, 80) }, drained,
      after: { used: after.used, cap: after.cap, queued: after.queued, running: (after.running ?? []).map((e) => e.name) },
      liveStore: live ? { used: live.used, cap: live.cap, free: live.free, queued: live.queued } : 'agent-slots status did not answer',
    },
  };
}

// ------------------------------------------------------------------------------------------------- drill: stuck lander / stale outbox

/** A stale lander lock in a temp copy of the lander's data folder: the lander's own guard drops it; a live holder stays. */
async function staleLanderLock(ctx) {
  const L = await import(pathToFileURL(LANDER).href);
  const real = L.settings().dataDir;
  const dir = sandbox(ctx, 'lander');
  const copied = [];
  for (const f of ['service.json', 'control.json', 'config.json']) { try { copyFileSync(join(real, f), join(dir, f)); copied.push(f); } catch { /* not there: an empty data folder is a lander that never ran */ } }
  const lock = L.files({ dataDir: dir }).lock;
  const old = new Date(Date.now() - 45 * 60e3);
  const plant = (body) => { writeFileSync(lock, body); utimesSync(lock, old, old); };
  const holder = () => readJson(lock)?.pid ?? null;
  const cases = [];

  // 1. the tick that took the lock was killed: its pid is dead
  const dead = deadPid();
  plant(JSON.stringify({ pid: dead, at: old.toISOString() }));
  const stale = existsSync(lock) && !pidAlive(holder());
  let t = L.takeLock(lock);
  cases.push({ case: 'lock of a dead tick', lockPid: dead, detectedStale: stale, taken: t.ok, holderNow: holder(), ok: stale && t.ok && holder() === process.pid });
  t.release();
  cases.at(-1).released = !existsSync(lock); cases.at(-1).ok &&= cases.at(-1).released;

  // 2. an old lock that names no pid goes after 30 minutes
  plant('');
  t = L.takeLock(lock);
  cases.push({ case: 'lock with no pid, 45 min old', taken: t.ok, ok: t.ok && holder() === process.pid });
  t.release();

  // 3. a tick that still runs keeps its lock, however old (the guard never steals a live lock)
  const tick = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  (ctx.children ??= []).push(tick.pid);
  plant(JSON.stringify({ pid: tick.pid, at: old.toISOString() }));
  t = L.takeLock(lock);
  cases.push({ case: 'lock of a live tick', lockPid: tick.pid, taken: t.ok, holderNow: holder(), ok: !t.ok && holder() === tick.pid });
  if (t.ok) t.release();
  try { tick.kill('SIGKILL'); } catch { /* gone */ }
  rmSync(lock, { force: true });

  const realLock = L.files({ dataDir: real }).lock; const realPid = readJson(realLock)?.pid ?? null;
  return { ok: cases.every((c) => c.ok), evidence: { sandbox: dir, copiedFrom: real, copied, cases, liveLock: existsSync(realLock) ? { pid: realPid, pidAlive: pidAlive(realPid) } : 'none (no tick running)' } };
}

/** A builds-live outbox line held in a throwaway store and remote: detected as stuck, published once the remote is back. */
async function heldOutboxLine(ctx) {
  const core = await import('../../../../../framework/plan/builds-store-core.mjs');
  const T = sandbox(ctx, 'outbox');
  const who = { GIT_AUTHOR_NAME: 'autofix-canary', GIT_AUTHOR_EMAIL: 'autofix-canary@example.com', GIT_COMMITTER_NAME: 'autofix-canary', GIT_COMMITTER_EMAIL: 'autofix-canary@example.com' };
  const git = (cwd, ...args) => { const r = run('git', args, { cwd, env: who }); if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${clip(r.err, 300)}`); return r.out.trim(); };
  const id = mustBeCanary(`${PREFIX}${Date.now().toString(36)}-outbox`);
  const remote = join(T, 'remote.git'); const away = join(T, 'remote.git.held'); const seed = join(T, 'seed'); const work = join(T, 'work');
  git(T, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
  git(T, 'clone', '-q', remote, 'seed');
  const now = iso();
  const store = core.emptyStore(now); store.migratedAt = now;
  store.builds.push(core.normBuild({ id, title: 'Recovery drill: held outbox line', profiles: ['all'], steps: [1, 2].map((n) => ({ id: `s${n}`, text: `step ${n}`, model: 'Opus' })) }, { now, seed: id }));
  mkdirSync(join(seed, '_claude/builds/journal'), { recursive: true });
  writeFileSync(join(seed, STORE_REL), `${JSON.stringify(core.compactStore(store), null, 1)}\n`); // axf-data: not data (test sandbox seed)
  writeFileSync(join(seed, '_claude/THREADS.md'), '# Threads\n\n## Active\n\n| Thread | State |\n|---|---|\n');
  git(seed, 'checkout', '-q', '-B', 'main'); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'seed'); git(seed, 'push', '-q', 'origin', 'main');
  git(T, 'clone', '-q', remote, 'work');
  const env = { ...who, AXF_BUILDS_STORE: join(work, STORE_REL), AXF_BUILDS_LIVE: '1', AXF_BUILDS_LIVE_GIT: work, AXF_BUILDS_LIVE_SYNC: '1', AXF_BUILDS_LIVE_PUSH: 'every', AXF_CONSOLE_ROOT: 'off', AXF_BUILD_PROFILE: 'all', AXF_BUILDS_EXPORT: '0', AXF_ACTOR: ACTOR, AXF_CREW_SAY: 'off', AXF_PIPELINE_CONSOLE: 'off', AXF_LANDER_NOTIFY: 'off' };
  const status = () => json(node(LIVE, ['status', '--json'], { env, timeoutSec: 60 })) ?? {};
  const probe = () => (existsSync(PROBES) ? json(node(PROBES, ['one', 'builds-live-outbox', '--json'], { env, timeoutSec: 120 })) : null);
  const brief = (s) => ({ queued: s.queued, due: s.due, stuck: s.stuck, error: clip(s.error, 200) });
  const probeBrief = (p) => (p ? { ok: p.ok, evidence: clip(p.evidence, 240), suggestedFix: clip(p.suggestedFix, 200) } : 'probes.mjs is not here: builds-live status is the detector');

  // the remote goes away, then a store write: its line cannot be published and is held
  renameSync(remote, away);
  const write = node(ORCHESTRATOR, ['act', 'step', id, 's1', 'done'], { env, timeoutSec: 120 });
  const held = status(); const heldProbe = probe();
  const detected = held.queued > 0 && held.stuck === true && (heldProbe ? heldProbe.ok === false : true);
  // the remote is back: flush (the probe's suggested fix) publishes the held line
  renameSync(away, remote);
  const flush = node(LIVE, ['flush'], { env, timeoutSec: 120 });
  const clear = status(); const clearProbe = probe();
  git(work, 'fetch', '-q', 'origin');
  let published = false;
  try { published = JSON.parse(git(work, 'show', `origin/main:${STORE_REL}`)).builds.find((b) => b.id === id)?.steps?.find((x) => x.id === 's1')?.done === true; } catch { /* not on the sandbox's main */ }
  const cleared = flush.code === 0 && clear.queued === 0 && !clear.stuck && published && (clearProbe ? clearProbe.ok === true : true);
  const live = json(node(LIVE, ['status', '--json'], { timeoutSec: 60 }));
  return {
    ok: write.code === 0 && detected && cleared,
    evidence: {
      sandbox: T, build: id, write: { exit: write.code, ...(write.code ? { error: clip(write.err || write.out, 300) } : {}) },
      held: brief(held), heldProbe: probeBrief(heldProbe), detected,
      flush: { exit: flush.code, said: clip(flush.out || flush.err, 200) }, after: brief(clear), afterProbe: probeBrief(clearProbe), publishedToSandboxMain: published, cleared,
      liveOutbox: live ? { on: live.on, queued: live.queued, due: live.due, stuck: live.stuck } : 'builds-live status did not answer',
    },
  };
}

async function stuckLander(ctx) {
  const part = async (fn) => { try { return await fn(ctx); } catch (e) { return { ok: false, evidence: { error: clip(e?.stack || e, 600) } }; } };
  const lock = await part(staleLanderLock); const outbox = await part(heldOutboxLine);
  return { ok: lock.ok && outbox.ok, evidence: { landerLock: { ok: lock.ok, ...lock.evidence }, outbox: { ok: outbox.ok, ...outbox.evidence } } };
}

// ------------------------------------------------------------------------------------------------- drill: dead session

async function deadSession(ctx, deadline) {
  const c = await useCanary(ctx, deadline);
  if (c.error) return { ok: false, evidence: { build: c.id || '', error: c.error } };
  const id = c.id; const ev = { build: id, ...(c.filed ? { filed: c.filed } : { reused: true }) };

  // 1. wait for its session, mid-step: live, building, and still there a little later
  let seenAt = 0;
  const live = await poll(async () => {
    const b = await readBuild(id);
    if (!b || b.deleted || S.dead.includes(b.status)) return { ok: false, fatal: true, evidence: { status: b?.status || 'gone' } };
    if (isAny(b.status, 'built', 'done')) return { ok: false, fatal: true, evidence: { status: b.status, error: 'the canary finished before its session could be killed' } };
    const ses = sessionsOf(id);
    if (!ses.length || !S.building.includes(b.status)) { seenAt = 0; return { ok: false, evidence: { status: b.status, sessions: ses.map((x) => x.name) } }; }
    seenAt ||= Date.now();
    return { ok: Date.now() - seenAt >= 20000, evidence: { status: b.status, sessions: ses, runs: runsOf(b) } };
  }, deadline, 5000);
  if (!live.ok) return { ok: false, timedOut: live.timedOut, fatal: live.fatal, evidence: { ...ev, phase: 'waiting for a live session', ...live.evidence } };

  // 2. kill it
  const before = live.evidence;
  const killed = [];
  for (const s of before.sessions) { mustBeCanary(s.name.replace(/^axf-/, ''), 'session'); const r = run('tmux', ['kill-session', '-t', `=${s.name}`], { timeoutSec: 10 }); killed.push({ session: s.name, exit: r.code }); }
  const killAt = Date.now();
  Object.assign(ev, { killedAt: iso(killAt), killed, before: { status: before.status, runs: before.runs } });

  // 3. back to the Queue, then a new session, within the run cap
  const seen = { requeue: '', statuses: [] };
  const back = await poll(async () => {
    const b = await readBuild(id);
    if (!b || b.deleted || S.dead.includes(b.status)) return { ok: false, fatal: true, evidence: { status: b?.status || 'gone', error: 'the canary was not restarted' } };
    if (seen.statuses.at(-1) !== b.status) seen.statuses.push(b.status);
    const p = b.pipeline ?? {}; const runs = runsOf(b);
    const log = (b.statusLog ?? []).filter((l) => ms(l.at) >= killAt);
    seen.requeue ||= S.queued.includes(b.status) ? `status ${b.status}`
      : log.find((l) => S.queued.includes(l.status)) ? `status log: ${log.find((l) => S.queued.includes(l.status)).status}`
        : ms(p.lastRun?.at) >= killAt && p.lastRun.outcome !== 'finished' ? `run ended ${p.lastRun.outcome}${p.lastRun.reason ? ` (${p.lastRun.reason})` : ''}, requeued`
          : runs > before.runs ? `run ${runs} after run ${before.runs}` : '';
    if (runs > MAX_RUNS) return { ok: false, fatal: true, evidence: { status: b.status, runs, error: `more than ${MAX_RUNS} runs` } };
    if (S.waiting.includes(b.status) && ms(p.lastRun?.at) >= killAt) return { ok: false, fatal: true, evidence: { status: b.status, lastRun: p.lastRun, error: 'sent back to Pending, not to the Queue' } };
    const fresh = sessionsOf(id).filter((s) => s.createdAt >= Math.floor(killAt / 1000) * 1000);
    const finished = isAny(b.status, 'built', 'done') && ms(p.runEnd?.at || p.lastRun?.at) >= killAt;
    return { ok: !!seen.requeue && (fresh.length > 0 || finished), evidence: { status: b.status, requeued: seen.requeue, statusesSeen: seen.statuses, restarted: fresh.length ? fresh : finished ? 'ran again and finished' : null, runs, maxRuns: MAX_RUNS, lastRun: p.lastRun ?? null, note: clip(p.note, 200) } };
  }, deadline, 10000);
  Object.assign(ev, back.evidence);
  if (!back.ok) return { ok: false, timedOut: back.timedOut, fatal: back.fatal, evidence: { ...ev, phase: 'waiting for the restart' } };
  ev.console = await consoleCheck(ctx, id, 'dispatched');
  return { ok: ev.console.ok, evidence: ev };
}

// ------------------------------------------------------------------------------------------------- drill: planted CI failure

/** One commit on the canary's PR branch that adds the planted file: git plumbing, a fast-forward push, no worktree. */
export function plantOnBranch(ctx, id, ref) {
  if (!ownRef(id, ref)) throw new Error(`refused: ${ref} is not a branch of ${id}`);
  const file = plantPath(id);
  const f = gitAuth(['fetch', '-q', 'origin', `+refs/heads/${ref}:refs/remotes/origin/${ref}`]);
  if (f.code !== 0) throw new Error(`fetch ${ref}: ${clip(f.err, 200)}`);
  const env = { GIT_INDEX_FILE: join(sandbox(ctx, 'plant'), 'index'), GIT_AUTHOR_NAME: 'Pipeline Autofixer', GIT_AUTHOR_EMAIL: 'autofix-canary@users.noreply.github.com', GIT_COMMITTER_NAME: 'Pipeline Autofixer', GIT_COMMITTER_EMAIL: 'autofix-canary@users.noreply.github.com' };
  const g = (args, input) => { const r = run('git', args, { env, input }); if (r.code !== 0) throw new Error(`git ${args[0]}: ${clip(r.err, 200)}`); return r.out.trim(); };
  const head = g(['rev-parse', `origin/${ref}`]);
  g(['read-tree', head]);
  const blob = g(['hash-object', '-w', '--stdin'], plantText(id));
  g(['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`]);
  const commit = g(['commit-tree', g(['write-tree']), '-p', head, '-m', `autofix-canary: planted failing check for the recovery drill (${id})\n\n${file} fails check-theme on purpose. The fix is to delete it.`]);
  const p = gitAuth(['push', '-q', 'origin', `${commit}:refs/heads/${ref}`]);
  if (p.code !== 0) throw new Error(`push to ${ref}: ${clip(p.err, 200)}`);
  return { file, ref, parent: head, sha: commit, at: iso() };
}
const onMain = (file) => run('git', ['cat-file', '-e', `origin/main:${file}`], { timeoutSec: 30 }).code === 0;

async function plantedCi(ctx, deadline) {
  const t0 = Date.now();
  const ev = {};
  const main0 = await sampleMain(ctx, 'before the plant');
  if (main0.state !== 'green') return { ok: false, fatal: true, evidence: { error: `main is ${main0.state} before the drill: nothing is planted`, main: main0 } };
  const c = await useCanary(ctx, deadline);
  if (c.error) return { ok: false, evidence: { build: c.id || '', error: c.error } };
  const id = c.id; Object.assign(ev, { build: id, ...(c.filed ? { filed: c.filed } : { reused: true }) });
  const stop = (phase, r) => ({ ok: false, timedOut: r.timedOut, fatal: r.fatal, evidence: { ...ev, phase, ...r.evidence, main: mainProof(ctx, t0) } });
  const gone = (b) => (!b || b.deleted || S.dead.includes(b.status) ? { ok: false, fatal: true, evidence: { status: b?.status || 'gone', failure: b?.failure ?? null } } : null);
  const watchMain = async (label) => { if (Date.now() - (ctx.mainAt || 0) >= MAIN_SAMPLE_MS) await sampleMain(ctx, label); return (ctx.main ?? []).find((h) => h.state === 'red' && ms(h.runAt) >= t0) ?? null; };

  // 1. the canary is built and has its one open PR
  const pr = await poll(async () => {
    const b = await readBuild(id); const g = gone(b); if (g) return g;
    const { why, prs } = await canaryPrs(id);
    if (why) return { ok: false, evidence: { status: b.status, error: why } };
    if (prs.some((p) => p.merged_at)) return { ok: false, fatal: true, evidence: { status: b.status, prs: prs.map(prBrief), error: 'the canary merged before the failing check could be planted' } };
    const open = prs.filter((p) => p.state === 'open');
    return { ok: open.length === 1, pr: open[0], evidence: { status: b.status, prs: prs.map(prBrief) } };
  }, deadline, 10000);
  if (!pr.ok) return stop('waiting for the PR', pr);
  const n = pr.pr.number; const ref = pr.pr.head.ref;
  ev.pr = { number: n, head: ref, shaBefore: pr.pr.head.sha };

  // 2. the plant: one commit on the PR branch, never on main
  let plant; let refused = '';
  for (let i = 0; i < 3 && !plant; i++) { // the lander may push to the branch at the same moment: fetch again and re-apply
    try { plant = plantOnBranch(ctx, id, ref); } catch (e) { refused = clip(e?.message || e, 300); await sleep(5000); }
  }
  if (!plant) return stop('planting', { fatal: true, evidence: { error: refused } });
  ctx.planted.push({ id, file: plant.file, ref, sha: plant.sha });
  ev.plant = plant;
  const plantAt = ms(plant.at) - 1000;

  // 3. the lander catches it: failed, attempt 1
  const caught = await poll(async () => {
    const b = await readBuild(id); const g = gone(b); if (g) return g;
    const red = await watchMain('waiting for the lander to catch it'); if (red) return { ok: false, fatal: true, evidence: { error: 'main went red', red } };
    const p = await gh(`/repos/{repo}/pulls/${n}`);
    if (p.ok && p.body.merged_at && p.body.head.sha === plant.sha) return { ok: false, fatal: true, evidence: { error: 'the PR merged with the planted failure on it: nothing caught it', mergedAt: p.body.merged_at } };
    const failed = (b.statusLog ?? []).filter((l) => l.status === 'failed' && ms(l.at) >= plantAt);
    if (!failed.length) return { ok: false, evidence: { status: b.status, head: p.body?.head?.sha || '' } };
    const first = failed[0]; const attempt = Number(first.attempt ?? b.failure?.attempt) || 0;
    return { ok: attempt === 1, fatal: attempt !== 1, evidence: { failed: { at: first.at, by: first.by || '', attempt, why: clip(first.why || b.failure?.why, 300), kind: b.failure?.kind || '', in: b.failure?.status || '' }, ...(attempt !== 1 ? { error: `the first failure is attempt ${attempt}, not 1` } : {}) } };
  }, deadline);
  if (!caught.ok) return stop('waiting for failed attempt 1', caught);
  ev.failed = caught.evidence.failed;
  const checks = await gh(`/repos/{repo}/commits/${plant.sha}/check-runs?per_page=100`);
  ev.redChecks = checks.ok ? (checks.body.check_runs ?? []).filter((x) => ['failure', 'timed_out'].includes(x.conclusion)).map((x) => x.name) : checks.why;

  // 4. a fix lands on the branch by itself
  let fix = null;
  const fixed = await poll(async () => {
    const b = await readBuild(id); const g = gone(b); if (g) return g;
    const red = await watchMain('waiting for the fix'); if (red) return { ok: false, fatal: true, evidence: { error: 'main went red', red } };
    if (b.failure?.fix?.at) fix = { session: b.failure.fix.session || '', model: b.failure.fix.model || '', n: b.failure.fix.n || 1, at: b.failure.fix.at };
    if (b.failure?.needsBrett || b.failure?.stopped) return { ok: false, fatal: true, evidence: { status: b.status, error: `the lander stopped: ${clip(b.failure.stopped || b.failure.why, 300)}`, attempt: b.failure.attempt } };
    const p = await gh(`/repos/{repo}/pulls/${n}`);
    if (!p.ok) return { ok: false, evidence: { error: p.why } };
    if (p.body.state === 'closed' && !p.body.merged_at) return { ok: false, fatal: true, evidence: { error: `PR #${n} was closed without merging` } };
    const head = p.body.head.sha;
    return { ok: head !== plant.sha, head, evidence: { status: b.status, attempt: b.failure?.attempt ?? null, retry: b.failure?.retry || '', fixSession: fix, head } };
  }, deadline);
  if (!fixed.ok) return stop('waiting for the fix', fixed);
  const commit = await gh(`/repos/{repo}/commits/${fixed.head}`);
  ev.fix = { session: fix, head: fixed.head, by: commit.body?.commit?.author?.name || '', message: clip(commit.body?.commit?.message, 160), files: (commit.body?.files ?? []).map((x) => `${x.status} ${x.filename}`).slice(0, 10), byItself: true };

  // 5. it merges, the build is done, main is still green
  const merged = await poll(async () => {
    const b = await readBuild(id); const g = gone(b); if (g) return g;
    const red = await watchMain('waiting for the merge'); if (red) return { ok: false, fatal: true, evidence: { error: 'main went red', red } };
    if (b.failure?.needsBrett || b.failure?.stopped) return { ok: false, fatal: true, evidence: { status: b.status, error: `the lander stopped: ${clip(b.failure.stopped || b.failure.why, 300)}` } };
    const p = await gh(`/repos/{repo}/pulls/${n}`);
    if (!p.ok) return { ok: false, evidence: { error: p.why } };
    if (p.body.state === 'closed' && !p.body.merged_at) return { ok: false, fatal: true, evidence: { error: `PR #${n} was closed without merging` } };
    const done = S.done.includes(b.status);
    return { ok: !!p.body.merged_at && done, evidence: { status: b.status, merged: { pr: n, at: p.body.merged_at || '', sha: p.body.merge_commit_sha || '', head: p.body.head.sha, plantedHead: p.body.head.sha === plant.sha, by: p.body.merged_by?.login || '' }, attempts: (b.statusLog ?? []).filter((l) => l.status === 'failed' && ms(l.at) >= plantAt).length, landedCi: b.landed?.ci || b.landing?.lastMerge?.ci || '' } };
  }, deadline);
  if (!merged.ok) return stop('waiting for the merge', merged);
  Object.assign(ev, merged.evidence);

  // main: a last sample after the merge, and the planted file is not there
  const last = await mainAfterMerge(ctx, ev.merged.sha, deadline);
  gitAuth(['fetch', '-q', 'origin', 'main']);
  ev.plantOnMain = onMain(plant.file);
  ev.main = mainProof(ctx, t0);
  ev.console = await consoleCheck(ctx, id, 'merged');
  const green = last.evidence.state === 'green' && !ev.main.red.length;
  return { ok: green && !ev.merged.plantedHead && ev.console.ok, evidence: { ...ev, mainStayedGreen: green, ...(ev.plantOnMain ? { note: 'the fix kept the planted file in a passing form: clean-up takes it off main through fix-cycle.mjs' } : {}) } };
}

// ------------------------------------------------------------------------------------------------- drill: dead autofixer

const rowText = (rows) => (Array.isArray(rows) ? rows : []).map((r) => (typeof r === 'string' ? r : r?.text ?? r?.id ?? '')).filter(Boolean);
/** What of the task memory before is no longer anywhere after (a done item must stay done; doing / next may move on). */
export function taskLost(before = {}, after = {}) {
  const done = new Set(rowText(after.done)); const open = new Set([...rowText(after.doing), ...rowText(after.next), ...done]);
  return {
    done: rowText(before.done).filter((t) => !done.has(t)),
    open: [...rowText(before.doing), ...rowText(before.next)].filter((t) => !open.has(t)),
    notes: !!String(before.notes ?? '').trim() && !String(after.notes ?? '').trim(),
  };
}
const taskCount = (t = {}) => ({ doing: rowText(t.doing).length, done: rowText(t.done).length, next: rowText(t.next).length, notesChars: String(t.notes ?? '').length, updatedAt: t.updatedAt || '' });

/** The drill itself: runs detached (its own session), because the session it kills may be the one that started it. */
async function deadAutofixerBody(ctx, deadline) {
  if (!existsSync(WATCHDOG) || !existsSync(AUTOFIXER)) return { ok: false, fatal: true, evidence: { error: 'deploy/pipeline-autofixer/watchdog.mjs or autofixer.mjs is not here' } };
  const W = await import(pathToFileURL(WATCHDOG).href);
  const w = W.world(process.env);
  const before = w.status();
  const sessions = w.sessions();
  const timer = run('systemctl', ['is-active', WATCHDOG_TIMER], { timeoutSec: 15 }).out.trim() || 'unknown';
  const recent = (readJson(w.p.state, {})?.restarts ?? []).filter((t) => Date.now() - ms(t) < 3600000).length;
  const pre = { run: before.run?.id || '', state: before.run?.state || '', sessions: sessions.map((s) => s.name), timer, restartsLastHour: recent, task: taskCount(before.task) };
  // never kill what nothing would bring back
  const why = before.error ? `the run's state cannot be read: ${before.error}`
    : !before.run?.id || ['passed', 'stopped'].includes(before.run.state) ? `no live autofixer run (${before.run?.state || 'none'}): nothing to kill`
      : !sessions.length ? 'the autofixer has no session to kill'
        : timer !== 'active' ? `${WATCHDOG_TIMER} is ${timer}: nothing would relaunch the session, so it is not killed`
          : recent >= W.MAX_RESTARTS - 1 ? `${recent} watchdog restarts in the last hour (max ${W.MAX_RESTARTS}): a kill now would only wait in its backoff` : '';
  if (why) return { ok: false, fatal: true, evidence: { error: why, before: pre } };

  const killed = sessions.map((s) => ({ session: s.name, killed: w.kill(s.name) }));
  const killAt = Date.now(); const floor = Math.floor(killAt / 1000) * 1000;
  const back = await poll(async () => {
    const cur = w.status();
    if (cur.error) return { ok: false, evidence: { error: cur.error } };
    if (['passed', 'stopped'].includes(cur.run?.state)) return { ok: false, fatal: true, evidence: { error: `the run is ${cur.run.state}: the watchdog will not relaunch it` } };
    const fresh = w.sessions().filter((s) => s.createdAt >= floor);
    const restart = (cur.activities ?? []).find((a) => a.kind === 'restart' && ms(a.startedAt) >= floor);
    const sameRun = cur.run?.id === before.run.id;
    return { ok: fresh.length > 0 && !!restart && sameRun, cur, evidence: { run: cur.run?.id || '', sameRun, state: cur.run?.state || '', sessions: fresh, restartActivity: restart ? { id: restart.id, title: restart.title, state: restart.state, at: restart.startedAt } : null, waitingForSlot: fresh.length ? '' : w.queued() } };
  }, deadline, 10000);
  const ev = { before: pre, killedAt: iso(killAt), killed, ...back.evidence, watchdog: readJson(w.p.state, {})?.lastTick ?? null };
  if (!back.ok) return { ok: false, timedOut: back.timedOut, fatal: back.fatal, evidence: { ...ev, phase: 'waiting for the watchdog to relaunch it' } };
  const lost = taskLost(before.task, back.cur.task);
  const intact = !lost.done.length && !lost.open.length && !lost.notes;
  return { ok: intact, evidence: { ...ev, relaunchedAfterSec: Math.round(((back.evidence.sessions[0]?.createdAt || Date.now()) - killAt) / 1000), task: { before: pre.task, after: taskCount(back.cur.task), intact, ...(intact ? {} : { lost }) } } };
}

/** The stage as the main run sees it: start the drill detached, wait for its result file. */
async function deadAutofixer(ctx, deadline, timeoutMin) {
  if (ctx.opts.detached) return deadAutofixerBody(ctx, deadline);
  const file = join(sandbox(ctx, 'dead-autofixer'), 'result.json');
  const args = [SELF, '--stage', 'dead-autofixer', '--detached', '--result', file, '--timeout', `dead-autofixer=${timeoutMin}`, ...(ctx.opts.noActivity ? ['--no-activity'] : [])];
  const child = spawn(process.execPath, args, { cwd: ROOT, detached: true, stdio: 'ignore', env: process.env });
  child.unref();
  ctx.detached = { pid: child.pid, file };
  const got = await poll(async () => { const r = readJson(file); return r ? { ok: true, r } : { ok: false, fatal: !pidAlive(child.pid) && !existsSync(file), evidence: { error: 'the detached drill ended without a result' } }; }, deadline + 60000, 3000);
  ctx.detached = null;
  if (!got.r) return { ok: false, timedOut: got.timedOut, fatal: got.fatal, evidence: { detachedPid: child.pid, ...got.evidence } };
  return { ok: !!got.r.ok, recorded: true, evidence: { ...got.r.evidence, detachedPid: child.pid } };
}

// ------------------------------------------------------------------------------------------------- the drills

/** Each drill: { name, title, timeoutMin, cmd, run(ctx, deadline, timeoutMin) → { ok, evidence } }. Order = run order. */
export const DRILLS = [
  { name: 'stuck-slot', title: 'Stuck slot: a dead holder is freed and the queue drains', timeoutMin: 3, run: stuckSlot },
  { name: 'stuck-lander', title: 'Stuck lander: a stale lock is dropped, a held outbox line is published', timeoutMin: 10, run: stuckLander },
  { name: 'dead-session', title: 'Dead session: killed mid-step, back to the Queue and restarted', timeoutMin: 150, canary: true, run: deadSession },
  { name: 'planted-ci', title: 'Planted CI failure: failed attempt 1, fixed by itself, merged, main green', timeoutMin: 300, canary: true, run: plantedCi },
  { name: 'dead-autofixer', title: 'Dead autofixer: the watchdog relaunches it with the task memory intact', timeoutMin: 20, last: true, lateActivity: true, run: deadAutofixer },
];
const drillByName = (n) => DRILLS.find((d) => d.name === n);

async function runStage(ctx, st) {
  const t0 = Date.now();
  const timeoutMin = ctx.opts.timeouts[st.name] ?? (Number(process.env[`AXF_DRILL_TIMEOUT_${st.name.toUpperCase().replace(/-/g, '_')}`]) || st.timeoutMin);
  const title = `Recovery drill: ${st.title}`; const cmd = `planted.mjs --stage ${st.name}`;
  // the watchdog's restart ends every running row as failed, so the drill that causes one writes its row at the end
  let aid = st.lateActivity ? '' : activity(ctx, 'open', ['--kind', 'test', '--title', title, '--cmd', cmd]);
  let res;
  try { res = await st.run(ctx, t0 + timeoutMin * 60e3, timeoutMin); }
  catch (e) { res = { ok: false, fatal: true, evidence: { error: clip(e?.stack || e, 800) } }; }
  const evidence = { ...(res.evidence ?? {}) };
  if (!res.ok && res.timedOut) evidence.timedOut = `${timeoutMin} min`;
  const out = { stage: st.name, ok: !!res.ok, tookMs: Date.now() - t0, evidence };
  if (st.lateActivity && !res.recorded) aid = activity(ctx, 'open', ['--kind', 'test', '--title', title, '--cmd', cmd]);
  if (aid) {
    const text = clip(JSON.stringify(evidence), 4000);
    const pr = evidence.pr?.number;
    activity(ctx, 'log', [aid, ...(out.ok ? ['--output', text] : ['--error', text]), ...(pr ? ['--pr', String(pr)] : []), ...(evidence.plant?.file ? ['--file', evidence.plant.file] : [])]);
    activity(ctx, 'close', [aid, '--state', out.ok ? 'pass' : 'fail']);
  }
  if (!ctx.opts.detached) process.stdout.write(`${JSON.stringify(out)}\n`);
  return out;
}

// ------------------------------------------------------------------------------------------------- clean-up

/** Take planted files that reached main off it again: a fix cycle (its own branch and PR, landed by the lander). */
function removeFromMain(files) {
  if (!existsSync(FIX_CYCLE)) return { ok: false, files, error: 'fix-cycle.mjs is not here: remove them in a PR' };
  const slug = `${PREFIX}rm-${Date.now().toString(36)}`;
  const begin = node(FIX_CYCLE, ['begin', slug, '--why', 'take the recovery drill\'s planted file off main'], { timeoutSec: 300 });
  const wt = json(begin)?.worktree;
  if (begin.code !== 0 || !wt) return { ok: false, files, slug, error: `fix-cycle begin exited ${begin.code}: ${clip(begin.err || begin.out, 200)}` };
  for (const f of files) rmSync(join(wt, mustBeCanary(f.split('/').pop(), 'file') && f), { force: true });
  const land = node(FIX_CYCLE, ['land', slug, '--title', 'Recovery drill clean-up: remove the planted canary file', '--ci-start-min', '3', '--ci-wait-min', '1', '--merge-wait-min', '1'], { timeoutSec: 900 });
  const last = json(land) ?? {};
  // exit 4 = CI or the lander is still busy with it: the PR is on its way, the same command finishes it
  return { ok: [0, 4].includes(land.code), files, slug, pr: last.pr ?? null, state: land.code === 0 ? 'removed' : land.code === 4 ? 'removal PR is on its way through the lander' : `fix-cycle land exited ${land.code}: ${clip(last.error || land.err, 200)}`, next: land.code === 0 ? '' : `node apps/console-web/plugins/pipeline-autofixer/fix-cycle.mjs land ${slug} --title "Recovery drill clean-up: remove the planted canary file"` };
}

/** A canary and everything it made: the happy path's clean-up when it is here, else its sessions and its record. */
async function cleanCanary(id, opts) {
  mustBeCanary(id, 'build');
  if (existsSync(HAPPY)) {
    const { cleanup: clean } = await import(pathToFileURL(HAPPY).href);
    const r = await clean({ id, opts });
    return r.ok ? r.done : [`${id}: ${r.error}`];
  }
  const done = [];
  for (const s of sessionsOf(id)) { run('tmux', ['kill-session', '-t', `=${s.name}`], { timeoutSec: 10 }); done.push(`tmux ${s.name}`); }
  const b = await readBuild(id).catch(() => null);
  if (b && !b.deleted && b.status !== 'archived') { const r = S.done.includes(b.status) ? pipe(['archive', id, '--by', ACTOR]) : pipe(['delete', id, '--by', ACTOR, '--why', 'recovery drill clean-up']); done.push(`record ${S.done.includes(b.status) ? 'archived' : 'deleted'}${r.code ? ` (refused: ${clip(r.err || r.out, 160)})` : ''}`); }
  return done;
}

/** Remove everything this run planted (sweep: everything any run of this script left). Only autofix-canary- names. */
export async function cleanup(ctx, { sweep = false } = {}) {
  const done = []; const left = [];
  const note = (fn) => fn().catch((e) => left.push(clip(e?.message || e, 200)));
  for (const pid of ctx.children ?? []) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  // the canaries
  const ids = new Set(ctx.canaries);
  if (sweep) await note(async () => { for (const b of await drillCanaries()) ids.add(b.id); });
  for (const id of ids) await note(async () => { done.push(...(await cleanCanary(id, ctx.opts)).map((d) => (d.startsWith(id) ? d : `${id}: ${d}`))); });
  // a planted commit never stays on a branch: the branch went with its canary; a planted file on main is taken off
  await note(async () => {
    const files = new Set((ctx.planted ?? []).map((p) => p.file));
    const f = gitAuth(['fetch', '-q', 'origin', 'main']);
    if (f.code !== 0 && (files.size || sweep)) { left.push(`origin/main could not be fetched to look for planted files: ${clip(f.err, 160)}`); return; }
    if (sweep) for (const l of run('git', ['ls-tree', '--name-only', 'origin/main', `${E2E_REL}/`], { timeoutSec: 30 }).out.split('\n')) if (l.split('/').pop().startsWith(DRILL_PREFIX) && l.endsWith('-planted.css')) files.add(l);
    const there = [...files].filter(onMain);
    if (!there.length) return;
    const r = removeFromMain(there);
    (r.ok ? done : left).push(`on main: ${there.join(', ')}: ${r.state || r.error}${r.pr ? ` (PR #${r.pr})` : ''}${r.next ? `; then: ${r.next}` : ''}`);
  });
  // the sandboxes
  const dirs = new Set(ctx.tmp ? [ctx.tmp] : []);
  if (sweep) { try { for (const d of readdirSync(tmpdir())) if (d.startsWith(SANDBOX_PREFIX)) dirs.add(join(tmpdir(), d)); } catch { /* no temp folder */ } }
  for (const d of dirs) {
    if (ctx.detached && d === ctx.tmp) continue; // the detached drill still writes its result there: it removes the folder itself
    mustBeCanary(d.split('/').pop(), 'folder');
    try { rmSync(d, { recursive: true, force: true }); done.push(`sandbox ${d}`); } catch (e) { left.push(`sandbox ${d}: ${clip(e?.message, 120)}`); }
  }
  ctx.cleaned = true;
  return { ok: !left.length, done, ...(left.length ? { left } : {}) };
}

// ------------------------------------------------------------------------------------------------- CLI

const USAGE = 'planted.mjs [--stage <name>]… [--build <id>] [--list] [--timeout <stage>=<min>] [--priority P] [--keep] [--cleanup] [--no-activity] [--no-console]';
function parse(argv) {
  const o = { stages: [], build: '', list: false, keep: false, cleanup: false, noActivity: false, noConsole: false, priority: 'high', timeouts: {}, detached: false, result: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const v = () => { const x = argv[++i]; if (x == null || x.startsWith('--')) throw new Error(`${a} needs a value`); return x; };
    if (a === '--stage') o.stages.push(v());
    else if (a === '--build') o.build = v();
    else if (a === '--priority') o.priority = v();
    else if (a === '--timeout') { const [k, m] = v().split('='); if (!drillByName(k) || !(Number(m) > 0)) throw new Error(`--timeout <stage>=<minutes>: ${k}=${m}`); o.timeouts[k] = Number(m); }
    else if (a === '--list') o.list = true;
    else if (a === '--keep') o.keep = true;
    else if (a === '--cleanup') o.cleanup = true;
    else if (a === '--no-activity') o.noActivity = true;
    else if (a === '--no-console') o.noConsole = true;
    else if (a === '--detached') o.detached = true; // internal: the dead-autofixer drill, started by this script
    else if (a === '--result') o.result = v();
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  for (const s of o.stages) if (!drillByName(s)) throw new Error(`--stage is one of ${DRILLS.map((d) => d.name).join(', ')}`);
  if (o.build && !o.build.startsWith(PREFIX)) throw new Error(`--build must name a canary (${PREFIX}…)`);
  if (o.detached && (o.stages.join() !== 'dead-autofixer' || !o.result)) throw new Error('--detached is internal to the dead-autofixer drill');
  return o;
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try { opts = parse(argv); } catch (e) { process.stderr.write(`planted: ${e.message}\n${USAGE}\n`); return 2; }
  if (opts.help) { process.stdout.write(`${USAGE}\n`); return 0; }
  if (opts.list) { for (const d of DRILLS) process.stdout.write(`${JSON.stringify({ stage: d.name, title: d.title, timeoutMin: opts.timeouts[d.name] ?? d.timeoutMin, canary: !!d.canary })}\n`); return 0; }
  const ctx = { opts, canary: '', canaries: new Set(opts.build ? [opts.build] : []), planted: [], main: [], tmp: '', children: [], detached: null, cleaned: false };
  const t0 = Date.now();
  const emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

  if (opts.detached) { // the dead-autofixer drill in its own session: the result goes to the activity and the result file
    const parent = process.ppid;
    const out = await runStage(ctx, drillByName('dead-autofixer'));
    mustBeCanary(dirname(opts.result).split('/').at(-2) ?? '', 'folder');
    try { mkdirSync(dirname(opts.result), { recursive: true }); writeFileSync(`${opts.result}.tmp`, JSON.stringify(out)); renameSync(`${opts.result}.tmp`, opts.result); } catch { /* the activity has it */ } // axf-data: not data (the test run's result file for its caller)
    await sleep(10000); // the starter reads the result; when the kill took the starter too, nobody will: remove it
    if (!pidAlive(parent) || process.ppid !== parent) rmSync(dirname(dirname(opts.result)), { recursive: true, force: true });
    return out.ok ? 0 : 1;
  }

  if (opts.cleanup) {
    const c = await cleanup(ctx, { sweep: true });
    emit({ stage: 'cleanup', ok: c.ok, tookMs: Date.now() - t0, evidence: c });
    return c.ok ? 0 : 1;
  }

  // interrupted: what was planted is still removed
  let ending = false;
  const interrupted = (sig) => { if (ending) return; ending = true; (opts.keep || ctx.cleaned ? Promise.resolve({ ok: true, done: [] }) : cleanup(ctx)).then((c) => { emit({ stage: 'cleanup', ok: c.ok, tookMs: 0, evidence: { interruptedBy: sig, ...c } }); process.exit(1); }, () => process.exit(1)); };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => interrupted(sig));

  const todo = opts.stages.length ? DRILLS.filter((d) => opts.stages.includes(d.name)) : DRILLS;
  const results = []; let clean = null;
  const cleanNow = async () => {
    if (opts.keep || clean) return;
    const t = Date.now(); const c = await cleanup(ctx).catch((e) => ({ ok: false, done: [], left: [clip(e?.message || e, 300)] }));
    clean = { stage: 'cleanup', ok: c.ok, tookMs: Date.now() - t, evidence: c };
    emit(clean);
  };
  try {
    for (const st of todo) {
      // the last drill kills the session this script may run in: everything planted is removed before it starts
      if (st.last) await cleanNow();
      results.push(await runStage(ctx, st));
    }
  } finally {
    await cleanNow();
    if (ctx.tmp && !opts.keep && !ctx.detached) rmSync(ctx.tmp, { recursive: true, force: true }); // a sandbox made after the clean-up (the last drill's)
  }
  const ok = results.length === todo.length && results.every((r) => r.ok) && (opts.keep || !!clean?.ok);
  emit({ stage: 'summary', ok, tookMs: Date.now() - t0, evidence: { canaries: [...ctx.canaries], passed: results.filter((r) => r.ok).map((r) => r.stage), failed: results.filter((r) => !r.ok).map((r) => r.stage), notRun: todo.slice(results.length).map((s) => s.name), cleanedUp: opts.keep ? 'kept (--keep)' : !!clean?.ok, ...(clean?.evidence?.left ? { left: clean.evidence.left } : {}) } });
  return ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) main().then((code) => process.stdout.write('', () => process.exit(code)));
