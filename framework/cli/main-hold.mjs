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
 *   … blocks building|landing|pulling [--build <id>] [--sha <main commit>] [--json]
 *                                                                    exit 0 = free, 4 = held (the reason is printed)
 *   … repull-needed <build> [--status s] [--branch b] [--branched-at iso] [--main-sha sha] [--json]
 *                                                                    exit 4 = this build merges main first, 0 = it does not
 *   … repulled <build>                                               the build merged the patched main
 *
 * Main is checked before anything pulls it (Brett, Dec 6 2026: "We need a rule on the VPS to check main before it pulls
 * anything in. Before anything ever pulls main in. Why would it even pull in a red main?"). The one gate is `blocks`:
 * besides the hold it answers held while the CI run on main's exact head commit is not green (red, still running, or
 * not known). The head's run is the run on that commit; a commit pushed with a skip marker ([skip ci]: the builds
 * store's bookkeeping commits) has no run by design and stands on the commit under it. Every place that starts a
 * build, lands a PR or merges main into a branch asks it first; the fix-forward build is the one thing let through.
 *
 * tick (every pass; with AXF_MAIN_HOLD_WATCH=off only while main is held, and a hold then starts with `skip` alone):
 *   1. reads the CI run on main's head commit (a token from framework/cli/github-token.mjs) and gives its conclusion
 *      to the engine: a red main holds, with or without a CI skip on record, and one phone alert says so. A run on a
 *      commit that does not contain the skip merge proves nothing (`covers`).
 *   2. main is red and no session is on it: starts ONE fix-forward session on Fable through deploy/claude-headless.sh,
 *      which takes an agent slot (or queues for one). The session works in its own worktree on the branch
 *      claude/fix-forward-<pr>-<attempt>, cut from main, so the launcher files it as a hand build (hand-build@1) and
 *      the lander lands its branch: it is the one build the hold lets through. Its brief names the red run, the skipped
 *      PR and the rule "fix forward, do not revert". The attempt is put on record before the launch, so two ticks
 *      never start two sessions.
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
 *   AXF_MAIN_HOLD_WATCH        `off`: main is read only while a hold is on, and `blocks` asks the hold alone.
 *                              `always`: main's head is read on every tick and `blocks` holds while it is not green.
 *                              Unset: `always`, except in a checkout with no data store (AXF_DATA_DIR=off), which is `off`
 *   AXF_MAIN_HOLD_NOTIFY_CMD   a shell command that gets the red-main alert JSON on stdin (tests); else the console
 *                              container (AXF_PIPELINE_CONSOLE, default axf-console; `off` = no alert)
 *   AXF_MAIN_HOLD_SLUG / _API / _WORKFLOW   the repo (default AXF_LAND_REPO_SLUG, else MossesX/AmberX-AXF), the API
 *                              root, the CI workflow file (default android.yml)
 *   AXF_MAIN_HOLD_CI           a JSON file read instead of GitHub (tests): { sha, conclusion, runId, url, failing, covers }
 *   AXF_MAIN_HOLD_LAUNCHER     the launcher script (default deploy/claude-headless.sh)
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

/**
 * The tick stores its reading of main's head when the reading changes, and again every CI_BEAT_MS so the document says
 * the tick is alive (not once a pass: the document is not rewritten every minute). A stored reading older than
 * CI_FRESH_MS means no tick is keeping it, so `blocks` reads main itself.
 */
export const CI_BEAT_MS = 10 * 60e3;
export const CI_FRESH_MS = 12 * 60e3;
/** Two readings say the same about main (when they were taken aside). */
const sameReading = (a, b) => !!a && !!b && ['sha', 'headSha', 'conclusion', 'runId', 'covers'].every((k) => a[k] === b[k]) && JSON.stringify(a.failing || []) === JSON.stringify(b.failing || []);
/** A commit on main with no CI run yet counts as still starting for this long; after it, its CI is not known. */
export const RUN_START_MIN = 15;
/** A push whose head commit carries one of these starts no workflow run (GitHub's own skip markers). */
export const SKIP_CI = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]/i;
/**
 * Is main's head read on every tick and before every pull? Yes, unless AXF_MAIN_HOLD_WATCH=off. A checkout with no data
 * store (AXF_DATA_DIR=off: a test, a CI job) runs no pipeline and reads nothing unless AXF_MAIN_HOLD_WATCH=always.
 */
export const watchOn = (env = process.env) => (env.AXF_MAIN_HOLD_WATCH === 'always' ? true : env.AXF_MAIN_HOLD_WATCH !== 'off' && env.AXF_DATA_DIR !== 'off');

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

/** What the reading of main's head says: 'green', 'red', 'pending' (its run has not finished) or 'unknown'. */
export function headVerdict(ci) {
  if (!ci || typeof ci !== 'object' || ci.covers === false) return 'unknown';
  return H.verdictOf(ci.conclusion) || (str(ci.conclusion, 40) === 'pending' ? 'pending' : 'unknown');
}

/** Why a head that is not green holds, in one plain line. */
export function headLine(ci, verdict = headVerdict(ci)) {
  const sha = str(ci?.headSha || ci?.sha, 64).slice(0, 9) || 'its head';
  if (verdict === 'red') return `Main is red: CI failed on ${sha}${ci.failing?.length ? ` (${ci.failing.slice(0, 3).join(', ')})` : ''}. Nothing pulls main until it is green.`;
  if (verdict === 'pending') return `CI on main (${sha}) has not finished: nothing pulls main until it is green.`;
  return `CI on main (${sha}) is not known${ci?.error ? ` (${str(ci.error, 120)})` : ''}: nothing pulls main until a green run on that commit is seen.`;
}

/**
 * The reading of main's head `blocks` answers from: the one the last tick stored while it is fresh and (when the
 * caller names the commit it is about to pull) about that very commit, else a new read. A read that fails is a reading
 * that is not known: it holds, it never passes.
 */
async function headReading({ env = process.env, sha = '', reader, now } = {}) {
  const stored = (await readHold({ env })).ci;
  const at = now ?? Date.now();
  const names = (ci) => !sha || [ci?.headSha, ci?.sha].includes(sha);
  if (stored && names(stored) && at - (Date.parse(stored.at) || 0) < CI_FRESH_MS) return stored;
  let ci;
  try {
    reader ??= env.AXF_MAIN_HOLD_CI ? fileReader(env.AXF_MAIN_HOLD_CI) : githubReader({ env });
    const run = await reader.mainCi({ anchor: '' });
    ci = run ? ciOf(run, iso(at)) : { sha: '', headSha: '', conclusion: 'unknown', runId: '', url: '', failing: [], covers: true, at: iso(at), error: 'no CI run on main' };
  } catch (e) { return { sha: str(sha, 64), headSha: str(sha, 64), conclusion: 'unknown', runId: '', url: '', failing: [], covers: true, at: iso(at), error: str(e.message, 200) }; }
  if (!names(ci)) return { ...ci, conclusion: 'unknown', error: `main moved to ${str(ci.headSha || ci.sha, 64).slice(0, 9)} since ${sha.slice(0, 9)} was fetched` };
  return ci;
}

/** The run a reader returned, as the `ci` the state document keeps. */
const ciOf = (run, at) => ({ sha: str(run.sha, 64), headSha: str(run.headSha || run.sha, 64), conclusion: str(run.conclusion, 40), runId: str(run.runId, 40), url: str(run.url, 300), failing: (run.failing || []).map((x) => str(x, 100)).slice(0, 30), covers: run.covers !== false, at });

async function blocks(what, build, { env = process.env, sha = '', reader, now } = {}) {
  const record = H.norm(await readHold({ env }));
  const b = buildOf(build);
  const fixForward = !!b && H.isFixForward(b, record);
  let held = what === 'landing' ? H.blocksLanding(record, b) : H.blocksBuilding(record, b);
  let reason = held ? H.describe(record) : '';
  let main = '';
  // main is checked before anything pulls it: its head commit's CI run is green, or nothing starts, lands or merges it
  if (!held && !fixForward && watchOn(env)) {
    const ci = await headReading({ env, sha: str(sha, 64), reader, now });
    main = headVerdict(ci);
    if (main !== 'green') { held = true; reason = headLine(ci, main); }
  }
  return { held, reason, state: record.state, what, build: b?.id ?? '', fixForward, repull: !!b && H.needsRepull(record, b), ...(main ? { main } : {}) };
}
/** May a build start or take its next step? `build` is an id or a build ({ id, session, kind, … }). → { held, reason, state, … } */
export const blocksBuilding = (build, opts) => blocks('building', build, opts);
/** May a PR land? Only the fix-forward build lands through a hold. → { held, reason, state, … } */
export const blocksLanding = (build, opts) => blocks('landing', build, opts);
/** May main be merged into a branch (a step's worktree, a PR branch, a re-pull)? `sha` = the main commit about to be merged. */
export const blocksPulling = (build, opts) => blocks('pulling', build, opts);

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
 * The run that answers for main's head, picked from main's newest commits (newest first: { sha, message, at }) and the
 * CI workflow's push runs on main (newest first: { sha, … }). The head's own run when it has one; a head pushed with a
 * skip marker has none by design and stands on the commit under it, and so on down. A commit with no run and no marker
 * is 'pending' while its run can still be starting, then 'unknown'. Pure. → { headSha, sha, run | null, conclusion }
 */
export function headRun(commits = [], runs = [], { now = Date.now(), startMin = RUN_START_MIN } = {}) {
  const headSha = str(commits[0]?.sha, 64);
  for (const c of commits) {
    const sha = str(c?.sha, 64);
    const run = runs.find((r) => str(r?.sha, 64) === sha);
    if (run) return { headSha, sha, run, conclusion: run.status === 'completed' ? str(run.conclusion, 40) || 'unknown' : 'pending' };
    if (SKIP_CI.test(str(c?.message, 4000))) continue;
    const age = (now - (Date.parse(c?.at) || 0)) / 60e3;
    return { headSha, sha, run: null, conclusion: age >= 0 && age < startMin ? 'pending' : 'unknown' };
  }
  return { headSha, sha: headSha, run: null, conclusion: 'unknown' };
}

/**
 * The GitHub reader. `mainCi({ anchor })` → the CI run that answers for main's head commit (headRun) as
 * { sha, headSha, conclusion, runId, url, failing: [job names], covers }, or null when main has no commit. `conclusion`
 * is 'pending' until the run completes and 'unknown' when no run can be found for the head. `covers` says the run's
 * commit contains `anchor` (the skip merge).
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
      const [log, list] = await Promise.all([
        gh(`/repos/${repo}/commits?sha=main&per_page=30`),
        gh(`/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=main&event=push&per_page=30`),
      ]);
      const commits = (Array.isArray(log) ? log : []).map((c) => ({ sha: c?.sha, message: c?.commit?.message, at: c?.commit?.committer?.date }));
      if (!commits.length) return null;
      const runs = (list?.workflow_runs || []).map((r) => ({ ...r, sha: r.head_sha }));
      const head = headRun(commits, runs);
      const { sha, conclusion, headSha } = head;
      const run = head.run || { id: '', html_url: '' };
      let covers = true;
      if (anchor && anchor !== sha) {
        // the run's commit must be the skip merge or come after it; a commit GitHub cannot compare covers nothing
        try { covers = ['ahead', 'identical'].includes((await gh(`/repos/${repo}/compare/${encodeURIComponent(anchor)}...${sha}`))?.status); } catch { covers = false; }
      }
      let failing = [];
      if (H.verdictOf(conclusion) === 'red' && run.id) {
        try {
          const jobs = await gh(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
          failing = (jobs?.jobs || []).filter((j) => j.status === 'completed' && !['success', 'skipped', 'neutral'].includes(j.conclusion)).map((j) => str(j.name, 100));
        } catch { /* the brief links the run instead */ }
      }
      return { sha, headSha, conclusion, runId: str(run.id, 40), url: str(run.html_url, 300), failing, covers };
    },
  };
}

/** A reader that answers from a JSON file (AXF_MAIN_HOLD_CI): no GitHub, no token. */
export function fileReader(file) {
  return { async mainCi() { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } } };
}

// ------------------------------------------------------------------ the fix-forward session

/** The session's name, which is also its hand build's id and (after `claude/`) its branch: fix-forward-<pr | commit>-<attempt>. */
export function fixName(plan) {
  const key = slug(plan?.skip?.pr) || slug(str(plan?.sha, 9)) || 'main';
  return `fix-forward-${key}-${Math.max(1, Number(plan?.attempt) || 1)}`;
}
export const fixWorktree = (name, env = process.env) => join(env.AXF_PIPELINE_WORKTREES || '/root/axf-builds', name);

/** The brief, pure. `plan` = the engine's fixForwardPlan, `ci` = the red run as the reader gave it. */
export function fixBrief({ plan, ci = null, name = fixName(plan), worktree = '', of = MAX_FIX_ATTEMPTS, repo = 'MossesX/AmberX-AXF' }) {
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
 * queue's id while it waits for a slot (the launcher starts it by itself).
 */
export function launchFix({ plan, ci = null, name = fixName(plan) }, { env = process.env } = {}) {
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
  if (!fix?.build) return { alive: null, exit: null };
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
 * (with AXF_MAIN_HOLD_WATCH=off; otherwise main's head is read on every pass and a red main starts the hold). `reader`, `launch` and `alive` are injectable (the check passes fakes).
 * → { ok, state, was, holding, ci, started, ended, needsHand, line, notes }
 */
/** The phone alert for a main that went red: plain words, since when, which check, what is fixing it. Pure. */
export function mainRedAlert({ ci, attemptsLeft = true, at = '' } = {}) {
  const sha = str(ci?.sha, 64);
  const checks = (ci?.failing || []).slice(0, 5).join(', ');
  return {
    source: 'pipeline', key: `main-hold:red:${sha.slice(0, 12) || 'main'}`, severity: 'error', link: 'view:pipeline',
    title: `Main is red (${sha.slice(0, 9) || 'head'})`,
    body: str(`CI failed on main${at ? ` at ${at}` : ''}${checks ? `: ${checks}` : ''}. Nothing starts, lands or pulls main until it is green. ${attemptsLeft ? 'A Fable fix-forward session is being started to fix it.' : 'The fix-forward attempts are used up: it needs a hand.'}${ci?.url ? ` Run: ${ci.url}` : ''}`, 1500),
    meta: { sha, runId: str(ci?.runId, 40) },
  };
}

/** Send the red-main alert to the console's alert hub (or AXF_MAIN_HOLD_NOTIFY_CMD). Never throws. → { sent, why } */
export function alertMainRed(what, { env = process.env } = {}) {
  try {
    const body = JSON.stringify(mainRedAlert({ ...what, at: iso() }));
    if (env.AXF_MAIN_HOLD_NOTIFY_CMD) {
      const r = spawnSync('sh', ['-c', env.AXF_MAIN_HOLD_NOTIFY_CMD], { input: body, encoding: 'utf8', timeout: 20000 });
      return r.status === 0 ? { sent: true, why: '' } : { sent: false, why: `exit ${r.status ?? -1}` };
    }
    const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
    if (name === 'off' || env.AXF_DATA_DIR === 'off') return { sent: false, why: 'alerts are off here' };
    const cmd = `curl -s -m 15 -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}/api/alerts"`;
    const r = spawnSync('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: body, encoding: 'utf8', timeout: 25000 });
    const code = str(r.stdout, 10).trim();
    return r.status === 0 && code === '200' ? { sent: true, why: '' } : { sent: false, why: r.error ? str(r.error.message, 120) : `the console answered ${code || `exit ${r.status}`}` };
  } catch (e) { return { sent: false, why: str(e?.message || e, 120) }; }
}

export async function tick({ env = process.env, reader, launch = launchFix, alive = fixAlive, now, by, log = () => {} } = {}) {
  const at = iso(now);
  const opts = { env, now, by };
  const notes = [];
  const note = (t) => { notes.push(t); log(t); };
  let rec = H.norm(await readHold({ env }));
  const was = rec.state;
  const out = { ok: true, was, state: was, holding: false, ci: null, started: null, ended: '', needsHand: false, line: '', notes };

  // 1. CI on main
  if (H.HOLDING.includes(rec.state) || watchOn(env)) {
    reader ??= env.AXF_MAIN_HOLD_CI ? fileReader(env.AXF_MAIN_HOLD_CI) : githubReader({ env });
    let run = null;
    try { run = await reader.mainCi({ anchor: rec.skip?.mergeSha || '' }); } catch (e) { out.ok = false; note(`CI on main could not be read: ${str(e.message, 200)}`); }
    if (run) {
      out.ci = ciOf(run, at);
      if (!out.ci.covers) note(`the newest CI run on main (${out.ci.sha.slice(0, 9)}) does not contain the skip merge: no verdict yet`);
      const r = await change((cur, doc) => ({
        record: H.onMainCi(cur, { sha: out.ci.sha, conclusion: out.ci.conclusion, covers: out.ci.covers }, { at }),
        // the same reading as the one stored is kept as it is until the next beat
        ci: sameReading(doc.ci, out.ci) && Date.parse(at) - (Date.parse(doc.ci.at) || 0) < CI_BEAT_MS ? doc.ci : out.ci,
        event: { event: 'main-ci', sha: out.ci.sha, conclusion: out.ci.conclusion },
      }), opts);
      rec = r.record;
      // main went red on this pass: Brett is told now, once per red commit, in plain words
      if (r.changed && rec.state === 'red' && !['red', 'fixing'].includes(was)) {
        out.alert = alertMainRed({ ci: out.ci, attemptsLeft: !H.needsHand(rec, POLICY) }, { env });
        note(`phone alert for the red main: ${out.alert.sent ? 'sent' : `not sent (${out.alert.why})`}`);
      }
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

  // 3. main is red and nobody is on it: ONE fix-forward session. The attempt goes on record first (red → fixing), so a
  //    second tick finds the hold already fixing and starts nothing; then the launch, then the session's real name.
  if (H.wantsFixForward(rec, POLICY)) {
    let plan = null; let name = '';
    const claim = await change((cur) => {
      plan = H.fixForwardPlan(cur, POLICY);
      if (!plan) return cur;
      name = fixName(plan);
      return { record: H.onFixStarted(cur, { session: `starting:${name}`, build: name }, { at }), event: { event: 'fix-started', sha: plan.sha, build: name } };
    }, opts);
    rec = claim.record;
    if (plan && claim.changed && rec.fix.session === `starting:${name}`) {
      const ci = (await readHold({ env })).ci;
      let res;
      try { res = await launch({ plan, ci, name }, { env }); } catch (e) { res = { ok: false, why: str(e.message, 300) }; }
      if (res?.ok && res.session) {
        const r = await change((cur) => (cur.state === 'fixing' && cur.fix.session === `starting:${name}` ? { ...cur, fix: { ...cur.fix, session: str(res.session, 200) } } : cur), opts);
        rec = r.record;
        out.started = { session: res.session, build: name, attempt: plan.attempt, queued: !!res.queued, model: plan.model };
        note(`fix-forward session ${res.session} started (attempt ${plan.attempt} of ${MAX_FIX_ATTEMPTS})${res.queued ? ', waiting for a slot' : ''}`);
      } else {
        const r = await change((cur) => ({ record: H.onFixEnded(cur, { session: `starting:${name}`, result: 'failed' }), event: { event: 'fix-start-failed', build: name } }), opts);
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
  if (out.needsHand) note(`main is red and ${rec.fix.attempts} fix-forward session(s) did not fix it: it needs a hand`);
  return out;
}

// ------------------------------------------------------------------ CLI

function usage(text) { const e = new Error(`usage: main-hold.mjs ${text}`); e.code = 2; return e; }
const USAGE = 'status | skip <build> --pr <n> --sha <sha> | tick | blocks building|landing|pulling [--build <id>] [--sha <main commit>] | repull-needed <build> | repulled <build>   [--json]';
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
      if (!['building', 'landing', 'pulling'].includes(a1)) throw usage('blocks building|landing|pulling [--build <id>] [--sha <main commit>]');
      const r = await blocks(a1, val('build'), { env, sha: val('sha') });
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
