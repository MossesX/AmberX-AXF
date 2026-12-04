#!/usr/bin/env node
/**
 * main-hold — the driver of the hold on main (main-hold@1; build ci-skip-gate, Brett, Nov 28 2026: "Main has to pass CI
 * before anything else gets built or merged. After a CI skip, nothing new builds or lands until main is green again."
 * and "If main goes red after a skip, fix forward with a Fable session.").
 *
 * The rules are the pure engine's (framework/core/main-hold.mjs, spec framework/spec/MAIN-HOLD.md). This file owns what
 * the engine does not: the one state document, GitHub, the clock and the fix-forward session. The lander and the
 * dispatcher import the functions below or run the commands.
 *
 *   node framework/cli/main-hold.mjs status [--json]                 the hold in one line (JSON: the whole record)
 *   … skip <build> --pr <n> --sha <merge sha>                        a build landed without CI: the hold starts
 *   … tick [--json]                                                  read CI on main, move the hold, start the fix-forward
 *   … blocks building|landing [--build <id>] [--json]                exit 0 = free, 4 = held (the reason is printed)
 *   … repull-needed <build> [--status s] [--branch b] [--branched-at iso] [--main-sha sha] [--json]
 *                                                                    exit 4 = this build merges main first, 0 = it does not
 *   … repulled <build>                                               the build merged the patched main
 *
 * tick, while main is held (a hold never starts here: `skip` starts it):
 *   1. reads the newest push run of the CI workflow on main (a token from framework/cli/github-token.mjs) and gives its
 *      conclusion to the engine. A run on a commit that does not contain the skip merge proves nothing (`covers`).
 *   2. main is red and no session is on it: starts ONE fix-forward session on Fable through deploy/claude-headless.sh,
 *      which takes an agent slot (or queues for one). Before anything is created or started the pipeline's stop state
 *      is read (deploy/watchdog/stop.mjs: the dispatcher or the lander switched off or paused): while it is stopped
 *      the tick logs one line and starts nothing, and no attempt is used. The session's name is a build ID asked of
 *      the one maker (framework/cli/build-id.mjs, titled "Fix forward <pr | commit> <attempt>"): no name is made here,
 *      and without an ID from the maker no session starts. The session works in its own worktree on the branch
 *      claude/<build id>, cut from main, so the launcher files it as a hand build (hand-build@1) and the lander lands
 *      its branch: it is the one build the hold lets through. Its brief names the red run, the skipped PR and the
 *      rule "fix forward, do not revert". The attempt is put on record before the ID is asked for and before the
 *      launch, so two ticks never start two sessions.
 *   3. a fix session that ended without a green main puts the hold back to red, and the next attempt starts. After 3
 *      attempts no further session starts: the hold stays and `needsHand` is true in status and in tick's answer.
 *
 * State: one document, <projects>/amberx-axf/_data/ci-skip/main-hold.json, read and written only through
 * framework/core/data-files.mjs (data-store@1 key `ci-skip/main-hold.json`). It is the engine's record plus `history`
 * (one entry per change: at, state, event, sha, conclusion, build, by) and `ci` (the run last read, for status and the
 * brief). The engine never sees those two.
 *
 * Environment:
 *   AXF_MAIN_HOLD_FILE         the state file (tests). Else AXF_DATA_DIR/ci-skip/main-hold.json when AXF_DATA_DIR is a
 *                              folder; AXF_DATA_DIR=off without AXHUB_PROJECTS_DIR keeps it in this checkout
 *                              (.axf-console/ci-skip/main-hold.json), never on the hub
 *   AXF_MAIN_HOLD_WATCH        `always`: tick reads CI on main with no hold on as well (any red main then holds)
 *   AXF_MAIN_HOLD_SLUG / _API / _WORKFLOW   the repo (default AXF_LAND_REPO_SLUG, else MossesX/AmberX-AXF), the API
 *                              root, the CI workflow file (default android.yml)
 *   AXF_MAIN_HOLD_CI           a JSON file read instead of GitHub (tests): { sha, conclusion, runId, url, failing, covers }
 *   AXF_MAIN_HOLD_LAUNCHER     the launcher script (default deploy/claude-headless.sh)
 *   AXF_CRON_DIR / AXF_PIPELINE_STATUS_DIR / AXF_LANDER_DIR   where the stop state is read (deploy/watchdog/stop.mjs);
 *                              a scratch run reads only the folders it names, never the host's
 *   AXF_MAIN_HOLD_GIT=off      no worktree is cut (tests): the session folder is only created
 *   AXF_MAIN_HOLD_ALIVE        a JSON answer instead of the liveness probe (tests): { alive, exit }
 *   AXF_MAIN_HOLD_FIX_GONE_MIN / _FIX_WAIT_MIN   see FIX_GONE_MIN / FIX_WAIT_MIN
 *   AXF_PIPELINE_WORKTREES     where worktrees live (default /root/axf-builds)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as H from '../core/main-hold.mjs';
import * as DF from '../core/data-files.mjs';
import { MODEL_IDS } from '../core/model-policy.mjs';
import { isBuildId } from '../core/build-id.mjs';
import { requestBuildIdSync } from './build-id.mjs';
import { pipelineStop, stopLine } from '../../deploy/watchdog/stop.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The data-store@1 key of the state document (framework/schemas/data-store-paths.json). */
export const KEY = 'ci-skip/main-hold.json';
/** Exit code of `blocks` when main is held, and of `repull-needed` when the merge is owed. */
export const EXIT_HELD = 4;
/** Fix-forward sessions per hold; after these a hand is needed (Brett's brief: 3 attempts at most). */
export const MAX_FIX_ATTEMPTS = 3;
/** The fix-forward runs on Fable (Brett: "fix forward with a Fable session"). */
export const FIX_MODEL = 'fable';
export const HISTORY_MAX = 200;
/** A fix session that is gone with no exit on record counts as crashed after this many minutes. */
export const FIX_GONE_MIN = 20;
/** A fix session that ended cleanly gets this long, from its start, for its fix to land and CI to answer. */
export const FIX_WAIT_MIN = 180;

const POLICY = Object.freeze({ maxFixAttempts: MAX_FIX_ATTEMPTS, fixModel: 'Fable' });
const CLAUDE_ARGS = ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash', 'Edit', 'Write', 'MultiEdit', 'Read', 'Grep', 'Glob'];
const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const slug = (v) => str(v, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const iso = (now) => new Date(now ?? Date.now()).toISOString();
const minutes = (env, key, fallback) => { const n = Number(env[key]); return Number.isFinite(n) && n > 0 ? n : fallback; };

// ------------------------------------------------------------------ the state document

/** Where the state document lives (see Environment). */
export function holdFile(env = process.env) {
  if (env.AXF_MAIN_HOLD_FILE) return resolve(env.AXF_MAIN_HOLD_FILE);
  const data = env.AXF_DATA_DIR;
  if (data && data !== 'off') return join(resolve(data), 'ci-skip', 'main-hold.json');
  if (data !== undefined && !env.AXHUB_PROJECTS_DIR) return join(REPO, '.axf-console', 'ci-skip', 'main-hold.json');
  return join(DF.roots(env).projects, 'amberx-axf', '_data', 'ci-skip', 'main-hold.json');
}

const extras = (doc) => ({
  ci: doc?.ci && typeof doc.ci === 'object' ? doc.ci : null,
  history: (Array.isArray(doc?.history) ? doc.history : []).slice(-HISTORY_MAX),
});
/** The stored document as { record (the engine's, repaired), ci, history }. */
const open = (doc) => ({ record: H.norm(doc), ...extras(doc) });

/** The hold as stored: the engine's record plus `ci` and `history`. */
export async function readHold({ env = process.env } = {}) {
  const d = open(await DF.readJson(holdFile(env), null));
  return { ...d.record, ci: d.ci, history: d.history };
}

/**
 * One read → change → write. `fn(record, { ci, history })` returns the next record, or { record, ci, event }; `event`
 * ({ event, sha, conclusion, build }) goes on the history when the record changed or `event.always` is set.
 * → { before, record, changed }
 */
async function change(fn, { env = process.env, now, by = env.AXF_ACTOR || 'main-hold' } = {}) {
  const out = {};
  await DF.updateJson(holdFile(env), (doc) => {
    const d = open(doc);
    const r = fn(d.record, d) ?? d.record;
    const next = H.norm(r.record ?? r);
    const ci = r.ci === undefined ? d.ci : r.ci;
    const changed = JSON.stringify(next) !== JSON.stringify(d.record);
    const history = d.history.slice();
    if (r.event && (changed || r.event.always)) {
      history.push({ at: iso(now), state: next.state, event: str(r.event.event, 40), sha: str(r.event.sha, 64), conclusion: str(r.event.conclusion, 40), build: str(r.event.build, 200), by: str(by, 80) });
    }
    Object.assign(out, { before: d.record, record: next, changed });
    if (!changed && JSON.stringify(ci) === JSON.stringify(d.ci) && history.length === d.history.length) return undefined;
    return { ...next, ci, history: history.slice(-HISTORY_MAX) };
  }, null);
  return out;
}

// ------------------------------------------------------------------ status, skip, the gates, the re-pull

const buildOf = (build) => (build && typeof build === 'object' ? build : build ? { id: str(build, 200) } : undefined);

/** The hold with what a reader wants next to it: { ...record, holding, needsHand, wantsFix, line, ci, history }. */
export async function status({ env = process.env } = {}) {
  const doc = await readHold({ env });
  const record = H.norm(doc);
  return {
    ...record,
    holding: H.HOLDING.includes(record.state),
    needsHand: H.needsHand(record, POLICY),
    wantsFix: H.wantsFixForward(record, POLICY),
    line: H.describe(record),
    ci: doc.ci,
    history: doc.history,
  };
}

/** A build landed without CI: the hold starts. → { ok, state, changed, line } */
export async function skip(build, { pr = '', sha = '', env = process.env, now, by } = {}) {
  const id = str(build, 200).trim();
  if (!id) throw usage('skip <build> --pr <n> --sha <merge sha>');
  const r = await change((rec) => ({
    record: H.afterSkip(rec, { build: id, pr: str(pr, 40), mergeSha: str(sha, 64) }, { at: iso(now) }),
    event: { event: 'skip', sha, build: id, always: true },
  }), { env, now, by });
  return { ok: true, state: r.record.state, changed: r.changed, line: H.describe(r.record) };
}

async function blocks(what, build, { env = process.env } = {}) {
  const record = H.norm(await readHold({ env }));
  const b = buildOf(build);
  const held = what === 'landing' ? H.blocksLanding(record, b) : H.blocksBuilding(record, b);
  return { held, reason: held ? H.describe(record) : '', state: record.state, what, build: b?.id ?? '', fixForward: !!b && H.isFixForward(b, record), repull: !!b && H.needsRepull(record, b) };
}
/** May a build start or take its next step? `build` is an id or a build ({ id, session, kind, … }). → { held, reason, state, … } */
export const blocksBuilding = (build, opts) => blocks('building', build, opts);
/** May a PR land? Only the fix-forward build lands through a hold. → { held, reason, state, … } */
export const blocksLanding = (build, opts) => blocks('landing', build, opts);

/** Does this build (an id, a branch name, or { id, status, branch, branchedAt, mainSha }) merge main before it goes on? → { needed, reason, patchedSha } */
export async function repullNeeded(build, { env = process.env } = {}) {
  const record = H.norm(await readHold({ env }));
  const needed = H.needsRepull(record, buildOf(build) ?? '');
  return { needed, reason: needed ? `Main was patched (${record.patchedSha.slice(0, 9) || 'new commit'}): merge main into this branch before it continues or lands.` : '', patchedSha: record.patchedSha };
}

/** The build merged the patched main. → { ok, changed } */
export async function repulled(build, { env = process.env, now, by } = {}) {
  const id = str(typeof build === 'object' && build ? build.id : build, 200).trim();
  if (!id) throw usage('repulled <build>');
  const r = await change((rec) => ({ record: H.markRepulled(rec, id), event: { event: 'repulled', build: id } }), { env, now, by });
  return { ok: true, changed: r.changed };
}

/** Close the re-pull once none of the open builds and branches still owes the merge (patched → clear). → { ok, state, changed } */
export async function settle(openBuilds = [], { env = process.env, now, by } = {}) {
  const r = await change((rec) => ({ record: H.settle(rec, openBuilds, { at: iso(now) }), event: { event: 'settle' } }), { env, now, by });
  return { ok: true, state: r.record.state, changed: r.changed };
}

// ------------------------------------------------------------------ GitHub: CI on main

/** A token from the broker (framework/cli/github-token.mjs token), '' when it has none. */
export function brokerToken() {
  const r = spawnSync(process.execPath, [join(REPO, 'framework', 'cli', 'github-token.mjs'), 'token'], { encoding: 'utf8', timeout: 30000 });
  return r.status === 0 ? (r.stdout || '').trim() : '';
}

/**
 * The GitHub reader. `mainCi({ anchor })` → the newest push run of the CI workflow on main as
 * { sha, conclusion, runId, url, failing: [job names], covers }, or null when there is no run. `conclusion` is
 * 'pending' until the run completes. `covers` says the run's commit contains `anchor` (the skip merge).
 */
export function githubReader({ env = process.env, token = brokerToken, fetchFn = fetch } = {}) {
  const repo = env.AXF_MAIN_HOLD_SLUG || env.AXF_LAND_REPO_SLUG || 'MossesX/AmberX-AXF';
  const api = (env.AXF_MAIN_HOLD_API || env.AXF_LAND_GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
  const workflow = env.AXF_MAIN_HOLD_WORKFLOW || 'android.yml';
  let tok = '';
  const gh = async (path) => {
    tok ||= token() || '';
    if (!tok) throw new Error('no GitHub token (framework/cli/github-token.mjs token)');
    const r = await fetchFn(`${api}${path}`, { redirect: 'error', headers: { Authorization: `Bearer ${tok}`, Accept: 'application/vnd.github+json', 'User-Agent': 'axf-main-hold' }, signal: AbortSignal.timeout(20000) });
    const text = await r.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!r.ok) { const e = new Error(`GitHub ${r.status}: ${str(data?.message || text, 200)}`); e.status = r.status; throw e; }
    return data;
  };
  return {
    async mainCi({ anchor = '' } = {}) {
      const list = await gh(`/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=main&event=push&per_page=5`);
      const run = (list?.workflow_runs || [])[0];
      if (!run) return null;
      const sha = str(run.head_sha, 64);
      const conclusion = run.status === 'completed' ? str(run.conclusion, 40) || 'unknown' : 'pending';
      let covers = true;
      if (anchor && anchor !== sha) {
        // the run's commit must be the skip merge or come after it; a commit GitHub cannot compare covers nothing
        try { covers = ['ahead', 'identical'].includes((await gh(`/repos/${repo}/compare/${encodeURIComponent(anchor)}...${sha}`))?.status); } catch { covers = false; }
      }
      let failing = [];
      if (H.verdictOf(conclusion) === 'red') {
        try {
          const jobs = await gh(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
          failing = (jobs?.jobs || []).filter((j) => j.status === 'completed' && !['success', 'skipped', 'neutral'].includes(j.conclusion)).map((j) => str(j.name, 100));
        } catch { /* the brief links the run instead */ }
      }
      return { sha, conclusion, runId: str(run.id, 40), url: str(run.html_url, 300), failing, covers };
    },
  };
}

/** A reader that answers from a JSON file (AXF_MAIN_HOLD_CI): no GitHub, no token. */
export function fileReader(file) {
  return { async mainCi() { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } } };
}

// ------------------------------------------------------------------ the fix-forward session

/**
 * The words the fix-forward build is asked for under: "Fix forward <pr | commit> <attempt>". They are a title, not a
 * name: the build ID (also the session's name and, after `claude/`, its branch) is whatever the maker answers.
 */
export function fixTitle(plan) {
  const key = slug(plan?.skip?.pr) || slug(str(plan?.sha, 9)) || 'main';
  return `Fix forward ${key} ${Math.max(1, Number(plan?.attempt) || 1)}`;
}

/**
 * Ask the one build ID maker (framework/cli/build-id.mjs) for the fix-forward build's ID. → { id, record }; throws
 * when the maker gives none. Nothing here turns words into an ID.
 */
export function requestFixId({ plan, ci = null }, { env = process.env } = {}) {
  const sk = plan?.skip;
  const body = [
    `Main is red${sk?.pr ? ` after PR #${sk.pr} landed without CI` : ''}${plan?.sha ? ` (commit ${str(plan.sha, 12)})` : ''}.`,
    `Fix-forward session ${plan?.attempt || 1} of ${MAX_FIX_ATTEMPTS}, on Fable, started by the hold on main (main-hold@1).`,
    ...(ci?.url ? [`The red run: ${str(ci.url, 300)}`] : []),
  ].join('\n');
  return requestBuildIdSync({ title: fixTitle(plan), via: 'cli', by: 'main-hold', body, env });
}
export const fixWorktree = (name, env = process.env) => join(env.AXF_PIPELINE_WORKTREES || '/root/axf-builds', name);

/** The brief, pure. `plan` = the engine's fixForwardPlan, `ci` = the red run as the reader gave it. */
export function fixBrief({ plan, ci = null, name, worktree = '', of = MAX_FIX_ATTEMPTS, repo = 'MossesX/AmberX-AXF' }) {
  if (!isBuildId(name)) throw new Error('the fix-forward brief needs the build ID the maker gave (framework/cli/build-id.mjs)');
  const sk = plan?.skip;
  const sha = str(plan?.sha || ci?.sha, 64);
  const run = ci?.runId ? `run ${ci.runId}${ci.url ? ` (${ci.url})` : ''}` : 'the newest push run of CI on main';
  const failing = (ci?.failing || []).filter(Boolean);
  const skipped = sk
    ? `PR #${sk.pr || '?'}${sk.build ? ` (build \`${sk.build}\`)` : ''} landed without CI${sk.mergeSha ? ` as merge ${sk.mergeSha.slice(0, 12)}` : ''}.`
    : 'No CI skip is on record for this red main.';
  return [
    `# Fix forward: main is red${sk?.pr ? ` after PR #${sk.pr} landed without CI` : ''}`,
    '',
    `Fix-forward session ${plan?.attempt || 1} of ${of}, on Fable. You run headless; nobody is watching.`,
    `Worktree: ${worktree || '(this folder)'} · branch \`claude/${name}\`, cut from main.`,
    '',
    '## What is red',
    `CI on main failed: ${run}${sha ? `, commit ${sha.slice(0, 12)}` : ''}.`,
    ...(failing.length ? [`Failing jobs: ${failing.join('; ')}.`] : []),
    ...(ci?.runId ? [`Read the log: \`gh run view ${ci.runId} --repo ${repo} --log-failed\` (token: \`node framework/cli/github-token.mjs token\`).`] : []),
    '',
    '## The skipped PR',
    skipped,
    ...(sk?.pr ? [`See what it changed: \`gh pr diff ${sk.pr} --repo ${repo}\`${sk.mergeSha ? ` or \`git show -m --stat ${sk.mergeSha.slice(0, 12)}\`` : ''}.`] : []),
    '',
    '## What to do',
    'Fix forward, do not revert. Find what broke CI on main, reproduce the failing check locally, and fix the code so the same check passes. Do not revert the skipped PR or any other merge, and do not disable, skip or delete the failing check.',
    ...((plan?.attempt || 1) > 1 ? ['An earlier fix-forward session did not get main green. Do not repeat it: start from the failing log.'] : []),
    '',
    '## Rules',
    `- Commit on this branch only and push it: \`git push -u origin HEAD\`. Never push to main. Never force-push. Never open, merge or close a PR.`,
    `- The lander lands this branch as build \`${name}\`: it is the one build let through while main is held. Nothing else builds or lands until main is green, so stay on the failure: no refactors, no unrelated changes.`,
    '- One session, no sub-agents. Opus or Fable only. Heavy steps (npm/vite builds, Playwright) go through `node framework/cli/agent-slots.mjs heavy -- <cmd>`.',
    '- If it cannot be fixed, push nothing and end the session; say why in your last message. The next attempt, or a hand, takes over.',
  ].join('\n');
}

function git(args, { cwd = REPO, timeout = 120000 } = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout });
  return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: (r.stderr || r.error?.message || '').trim() };
}

/** Cut the session's worktree from the newest main, on its own branch claude/<name>. → { ok, dir } | { ok: false, why } */
export function cutWorktree(name, dir, { env = process.env } = {}) {
  if (env.AXF_MAIN_HOLD_GIT === 'off') { mkdirSync(dir, { recursive: true }); return { ok: true, dir }; }
  if (existsSync(join(dir, '.git'))) return { ok: true, dir };
  const f = git(['fetch', '-q', 'origin', 'main'], { timeout: 300000 });
  if (f.code) return { ok: false, why: `git fetch origin main: ${f.err.slice(-200)}` };
  git(['worktree', 'prune']);
  mkdirSync(dirname(dir), { recursive: true });
  const r = git(['worktree', 'add', '-q', '-B', `claude/${name}`, dir, 'origin/main'], { timeout: 300000 });
  return r.code ? { ok: false, why: `worktree ${dir}: ${r.err.slice(-200)}` } : { ok: true, dir };
}

/**
 * Start the fix-forward session through deploy/claude-headless.sh (an agent slot, a worker account, the console's
 * Terminal). → { ok, session, queued, worktree } | { ok: false, why }. `session` is the tmux session, or the slot
 * queue's id while it waits for a slot (the launcher starts it by itself). `name` is the build ID the maker gave: there
 * is no default and no name is made here, so a session never starts under an invented one.
 */
export function launchFix({ plan, ci = null, name }, { env = process.env } = {}) {
  if (!isBuildId(name)) return { ok: false, why: 'no build ID from the maker (framework/cli/build-id.mjs): no session is started under an invented name' };
  const launcher = env.AXF_MAIN_HOLD_LAUNCHER || join(REPO, 'deploy', 'claude-headless.sh');
  const dir = fixWorktree(name, env);
  const cut = cutWorktree(name, dir, { env });
  if (!cut.ok) return { ok: false, why: cut.why };
  // the brief sits beside the worktrees, not in one: it is never committed with the fix
  const briefs = join(dirname(dir), '.main-hold'); mkdirSync(briefs, { recursive: true });
  const brief = join(briefs, `${name}.md`);
  writeFileSync(brief, `${fixBrief({ plan, ci, name, worktree: dir, repo: env.AXF_MAIN_HOLD_SLUG || env.AXF_LAND_REPO_SLUG || 'MossesX/AmberX-AXF' })}\n`);
  const args = ['--name', name, '--brief', brief, '--log', `${name}.log`, '--priority', 'urgent', '--', '--model', MODEL_IDS[FIX_MODEL], ...CLAUDE_ARGS];
  // Fable is Brett's rule for this session, so the triage gate is not asked again. Not a dispatcher launch: no build
  // id, step or dispatch token of whoever runs this tick goes with it, and no surface, so it is filed as a hand build.
  const e = { ...env, HOME: env.HOME || homedir() || '/root', AXF_MODEL: FIX_MODEL, AXF_MODEL_TRIAGED: '1' };
  for (const k of ['AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_DISPATCH_TOKEN', 'AXF_AGENT_BOOKED', 'AXF_SURFACE', 'AXF_SESSION']) delete e[k];
  const r = spawnSync('bash', [launcher, ...args], { cwd: dir, encoding: 'utf8', timeout: 180e3, env: e });
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  const queued = /queued at position/.test(text);
  const session = /started (axf-\S+) in/.exec(text)?.[1] ?? /queued at position \d+ \(([A-Za-z0-9._-]+)/.exec(text)?.[1] ?? '';
  if (r.status !== 0 || !session) return { ok: false, why: str(text.trim().split('\n').filter(Boolean).pop() || r.error?.message || 'the launcher printed nothing', 300) };
  return { ok: true, session, queued, worktree: dir, brief };
}

/**
 * Is the fix session still there? → { alive: true | false | null (cannot tell), exit: its exit code | null }.
 * Asked of the agent cap (agent-slots.mjs alive: tmux, a claude process in the worktree, the exit on record).
 */
export function fixAlive(fix, { env = process.env } = {}) {
  if (env.AXF_MAIN_HOLD_ALIVE) { try { const a = JSON.parse(env.AXF_MAIN_HOLD_ALIVE); return { alive: a.alive ?? null, exit: a.exit ?? null }; } catch { return { alive: null, exit: null }; } }
  // an attempt claimed by a tick that ended before the maker answered: no build, no session, nothing to probe
  if (!fix?.build) return { alive: str(fix?.session).startsWith('starting:') ? false : null, exit: null };
  const r = spawnSync(process.execPath, [join(REPO, 'framework', 'cli', 'agent-slots.mjs'), 'alive', fix.build, '--dir', fixWorktree(fix.build, env), ...(fix.startedAt ? ['--since', fix.startedAt] : []), '--json'], { encoding: 'utf8', timeout: 30000, env });
  try {
    const a = JSON.parse(r.stdout);
    const live = a.tmux === true || a.pid === true || (a.slots || []).some((s) => ['starting', 'running'].includes(s.state));
    return { alive: live ? true : a.tmux === null && a.pid === null ? null : false, exit: Number.isInteger(a.exit) ? a.exit : null };
  } catch { return { alive: null, exit: null }; }
}

/** How a fix session that is not running any more ended: '' (still fine: running, or its fix is on the way), else a FIX_RESULTS word. Pure. */
export function fixEnding(fix, probe, { now = Date.now(), goneMin = FIX_GONE_MIN, waitMin = FIX_WAIT_MIN } = {}) {
  if (probe?.alive === true) return '';
  const age = (now - (Date.parse(fix?.startedAt || '') || now)) / 60e3;
  if (Number.isInteger(probe?.exit) && probe.exit !== 0) return 'crashed';
  if (probe?.exit == null && probe?.alive === false && age > goneMin) return 'crashed';
  return age > waitMin ? 'timeout' : '';
}

// ------------------------------------------------------------------ tick

/**
 * One round: CI on main → the engine → the fix-forward session. Nothing is read from GitHub while no hold is on
 * (unless AXF_MAIN_HOLD_WATCH=always). `reader`, `launch`, `alive`, `makeId` (the ask of the build ID maker) and `stop`
 * (the pipeline's stop state) are injectable (the check passes fakes).
 * → { ok, state, was, holding, ci, started, ended, stopped, needsHand, line, notes }
 */
export async function tick({ env = process.env, reader, launch = launchFix, alive = fixAlive, makeId = requestFixId, stop = pipelineStop, now, by, log = () => {} } = {}) {
  const at = iso(now);
  const opts = { env, now, by };
  const notes = [];
  const note = (t) => { notes.push(t); log(t); };
  let rec = H.norm(await readHold({ env }));
  const was = rec.state;
  const out = { ok: true, was, state: was, holding: false, ci: null, started: null, ended: '', stopped: '', needsHand: false, line: '', notes };

  // 1. CI on main
  if (H.HOLDING.includes(rec.state) || env.AXF_MAIN_HOLD_WATCH === 'always') {
    reader ??= env.AXF_MAIN_HOLD_CI ? fileReader(env.AXF_MAIN_HOLD_CI) : githubReader({ env });
    let run = null;
    try { run = await reader.mainCi({ anchor: rec.skip?.mergeSha || '' }); } catch (e) { out.ok = false; note(`CI on main could not be read: ${str(e.message, 200)}`); }
    if (run) {
      out.ci = { sha: str(run.sha, 64), conclusion: str(run.conclusion, 40), runId: str(run.runId, 40), url: str(run.url, 300), failing: (run.failing || []).map((x) => str(x, 100)).slice(0, 30), covers: run.covers !== false, at };
      if (!out.ci.covers) note(`the newest CI run on main (${out.ci.sha.slice(0, 9)}) does not contain the skip merge: no verdict yet`);
      const r = await change((cur) => ({
        record: H.onMainCi(cur, { sha: out.ci.sha, conclusion: out.ci.conclusion, covers: out.ci.covers }, { at }),
        ci: out.ci,
        event: { event: 'main-ci', sha: out.ci.sha, conclusion: out.ci.conclusion },
      }), opts);
      rec = r.record;
    }
  }

  // 2. a fix session that is gone without a green main: back to red, so the next attempt is wanted
  //    (an attempt still marked `starting:` belongs to a tick that died before its launch: it ends the same way)
  if (rec.state === 'fixing') {
    const ending = fixEnding(rec.fix, alive(rec.fix, { env }), { now: now ?? Date.now(), goneMin: minutes(env, 'AXF_MAIN_HOLD_FIX_GONE_MIN', FIX_GONE_MIN), waitMin: minutes(env, 'AXF_MAIN_HOLD_FIX_WAIT_MIN', FIX_WAIT_MIN) });
    if (ending) {
      const session = rec.fix.session;
      const r = await change((cur) => ({ record: H.onFixEnded(cur, { session, result: ending }), event: { event: `fix-ended:${ending}`, build: cur.fix.build } }), opts);
      if (r.changed) { out.ended = ending; note(`fix-forward session ${session} ended (${ending}) and main is not green`); }
      rec = r.record;
    }
  }

  // 3. main is red and nobody is on it: ONE fix-forward session. The stop state is read first: a stopped pipeline
  //    starts nothing (one line, no attempt used). Then the attempt goes on record (red → fixing), so a second tick
  //    finds the hold already fixing and starts nothing; then the build ID from the maker, the launch, and the
  //    session's real name.
  let halted = null;
  if (H.wantsFixForward(rec, POLICY)) {
    try { halted = stop({ env, lander: true }); } catch (e) { halted = { stopped: true, why: `the stop state could not be read (${str(e.message, 200)})` }; }
    if (halted?.stopped) { out.stopped = str(halted.why, 300) || 'the pipeline is stopped'; note(stopLine('fix-forward', halted)); }
  }
  if (H.wantsFixForward(rec, POLICY) && !out.stopped) {
    let plan = null;
    const claimed = `starting:attempt-${rec.fix.attempts + 1}`;
    const claim = await change((cur) => {
      plan = H.fixForwardPlan(cur, POLICY);
      if (!plan) return cur;
      return { record: H.onFixStarted(cur, { session: claimed, build: '' }, { at }), event: { event: 'fix-started', sha: plan.sha } };
    }, opts);
    rec = claim.record;
    if (plan && claim.changed && rec.fix.session === claimed) {
      const ci = (await readHold({ env })).ci;
      // the build ID: asked of the one maker, never made here; without one no session starts
      let name = ''; let res;
      try {
        name = str((await makeId({ plan, ci }, { env }))?.id, 200);
        if (!isBuildId(name)) { res = { ok: false, why: `the build ID maker gave no usable ID${name ? ` ("${str(name, 80)}")` : ''}: no session is started under an invented name` }; name = ''; }
      } catch (e) { res = { ok: false, why: `no build ID was made (${str(e.message, 240)}): no session is started under an invented name` }; }
      if (name) {
        const named = await change((cur) => (cur.state === 'fixing' && cur.fix.session === claimed ? { record: { ...cur, fix: { ...cur.fix, session: `starting:${name}`, build: name } }, event: { event: 'fix-build', sha: plan.sha, build: name } } : cur), opts);
        rec = named.record;
        if (rec.fix.session === `starting:${name}`) { try { res = await launch({ plan, ci, name }, { env }); } catch (e) { res = { ok: false, why: str(e.message, 300) }; } } else res = { ok: false, why: 'the attempt was taken over before its launch' };
      }
      const mark = name ? `starting:${name}` : claimed;
      if (res?.ok && res.session) {
        const r = await change((cur) => (cur.state === 'fixing' && cur.fix.session === mark ? { ...cur, fix: { ...cur.fix, session: str(res.session, 200) } } : cur), opts);
        rec = r.record;
        out.started = { session: res.session, build: name, attempt: plan.attempt, queued: !!res.queued, model: plan.model };
        note(`fix-forward session ${res.session} started (attempt ${plan.attempt} of ${MAX_FIX_ATTEMPTS})${res.queued ? ', waiting for a slot' : ''}`);
      } else {
        const r = await change((cur) => ({ record: H.onFixEnded(cur, { session: mark, result: 'failed' }), event: { event: 'fix-start-failed', build: name } }), opts);
        rec = r.record;
        out.ok = false;
        note(`fix-forward attempt ${plan.attempt} did not start: ${str(res?.why, 300) || 'no reason given'}`);
      }
    }
  }

  out.state = rec.state;
  out.holding = H.HOLDING.includes(rec.state);
  out.needsHand = H.needsHand(rec, POLICY);
  out.line = H.describe(rec);
  if (out.stopped) out.line = `${out.line} The pipeline is stopped: no fix-forward session starts.`;
  if (out.needsHand) note(`main is red and ${rec.fix.attempts} fix-forward session(s) did not fix it: it needs a hand`);
  return out;
}

// ------------------------------------------------------------------ CLI

function usage(text) { const e = new Error(`usage: main-hold.mjs ${text}`); e.code = 2; return e; }
const USAGE = 'status | skip <build> --pr <n> --sha <sha> | tick | blocks building|landing [--build <id>] | repull-needed <build> | repulled <build>   [--json]';
const VALUE_FLAGS = ['pr', 'sha', 'build', 'status', 'branch', 'branched-at', 'main-sha'];

function parse(argv) {
  const f = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { f._.push(a); continue; }
    const [k, v] = a.slice(2).split(/=(.*)/s);
    if (v !== undefined) f[k] = v;
    else if (VALUE_FLAGS.includes(k) && i + 1 < argv.length) { f[k] = argv[i + 1]; i += 1; } else f[k] = true;
  }
  return f;
}

/** Run one command. → the exit code. `out` prints a line. */
export async function main(argv, { env = process.env, out = (l) => console.log(l) } = {}) {
  const f = parse(argv);
  const [cmd, a1] = f._;
  const say = (obj, plain) => out(f.json ? JSON.stringify(obj) : plain);
  const val = (k) => (typeof f[k] === 'string' ? f[k] : '');
  switch (cmd) {
    case 'status': {
      const s = await status({ env });
      if (f.json) { out(JSON.stringify(s, null, 2)); return 0; }
      const lines = [s.line, `state      ${s.state}${s.since ? ` since ${s.since}` : ''}`];
      if (s.skip) lines.push(`skip       ${s.skip.build || '?'}${s.skip.pr ? ` · PR #${s.skip.pr}` : ''}${s.skip.mergeSha ? ` · ${s.skip.mergeSha.slice(0, 12)}` : ''}`);
      if (s.redSha) lines.push(`red        ${s.redSha.slice(0, 12)}${s.ci?.runId && s.ci.sha === s.redSha ? ` · run ${s.ci.runId}${s.ci.url ? ` ${s.ci.url}` : ''}` : ''}`);
      if (s.fix.attempts) lines.push(`fix        attempt ${s.fix.attempts} of ${MAX_FIX_ATTEMPTS}${s.fix.session ? ` · ${s.fix.session}` : ''}${s.fix.build ? ` · build ${s.fix.build}` : ''}${s.needsHand ? ' · needs a hand' : ''}`);
      if (s.repull.requiredSince) lines.push(`re-pull    owed since ${s.repull.requiredSince}${s.patchedSha ? ` (main ${s.patchedSha.slice(0, 12)})` : ''} · ${s.repull.done.length} build(s) merged it`);
      out(lines.join('\n'));
      return 0;
    }
    case 'skip': {
      if (!a1 || !val('sha')) throw usage('skip <build> --pr <n> --sha <merge sha>');
      const r = await skip(a1, { pr: val('pr'), sha: val('sha'), env });
      say(r, r.line);
      return 0;
    }
    case 'tick': {
      const r = await tick({ env, log: f.json ? () => {} : (l) => console.error(`main-hold: ${l}`) });
      say(r, r.line);
      return 0;
    }
    case 'blocks': {
      if (a1 !== 'building' && a1 !== 'landing') throw usage('blocks building|landing [--build <id>]');
      const r = await (a1 === 'landing' ? blocksLanding : blocksBuilding)(val('build'), { env });
      say(r, r.held ? r.reason : `free: main does not hold ${a1}${r.fixForward ? ' for the fix-forward build' : ''}`);
      return r.held ? EXIT_HELD : 0;
    }
    case 'repull-needed': {
      if (!a1) throw usage('repull-needed <build> [--status s] [--branch b] [--branched-at iso] [--main-sha sha]');
      const r = await repullNeeded({ id: a1, status: val('status'), branch: val('branch'), branchedAt: val('branched-at'), mainSha: val('main-sha') }, { env });
      say(r, r.needed ? `yes: ${r.reason}` : 'no');
      return r.needed ? EXIT_HELD : 0;
    }
    case 'repulled': {
      if (!a1) throw usage('repulled <build>');
      const r = await repulled(a1, { env });
      say(r, r.changed ? `${a1} merged the patched main` : `${a1}: nothing to record`);
      return 0;
    }
    default: throw usage(USAGE);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const json = process.argv.includes('--json');
  main(process.argv.slice(2))
    .then(async (code) => { await DF.flush(); process.exitCode = code; })
    .catch((e) => {
      if (json) console.log(JSON.stringify({ ok: false, error: str(e.message, 300) }));
      console.error(`main-hold: ${e.message}`);
      process.exitCode = e.code === 2 ? 2 : 1;
    });
}
