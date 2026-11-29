#!/usr/bin/env node
/**
 * Watchdog rule "keep landed" (watchdog-keep-landed@1): a build whose work is on main is landed, whatever a stale
 * writer made of its status (Brett, Nov 28 2026: landed builds kept flipping back to building).
 *
 * Every watchdog pass (deploy/watchdog/layer2.mjs run), for each build in the builds store that is not at rest
 * (landed, built, complete, archived):
 *   1. every live step must have a branch on record (a step that never got one has no work on main);
 *   2. each branch must be in origin/main: its tip is an ancestor of main, or merging it into the build's merge
 *      commit (or into main) changes nothing (how a squash merge is recognised), or `git cherry` finds every commit
 *      already applied. A branch that was deleted falls back to its recorded commits: the ones on the step record and
 *      the tips this rule noted on earlier passes (<watchdog dir>/keep-landed.json);
 *   3. the merge commit must be known: the commit on main that names one of the build's PRs ("… (#123)", "Merge pull
 *      request #123"), or "Land <build id>: …", or the build's recorded merge commit when it is on main. Without it a
 *      build is never landed: a branch that has no commits yet is "in main" too, and proves nothing.
 * When all three hold the build is marked landed through the builds store API, with the merging PR, the merge commit
 * and a note saying the watchdog did it. The store's own guards still judge the write (done-means-merged@1, the
 * Pipeline 2.0 status contract): a refusal is logged as refused and tried again after RETRY_HOURS, never forced.
 *
 * The decision is pure (verdict, applyLanded, findMergeInLog: no git, no store), so it is checked without either:
 * framework/spec/check-watchdog-keep-landed.mjs.
 *
 *   node framework/cli/watchdog-keep-landed.mjs scan [--json]   dry run: every open build with branches and its verdict
 *   node framework/cli/watchdog-keep-landed.mjs run [--json]    one pass by hand
 *
 * Env: AXF_WATCHDOG_KEEP_LANDED=off (the rule does nothing), AXF_WATCHDOG_KEEP_LANDED_REPO (the checkout git runs in),
 * AXF_WATCHDOG_KEEP_LANDED_MAIN (the ref that stands for main, default origin/main), AXF_WATCHDOG_KEEP_LANDED_FETCH=off
 * (no `git fetch`), and the watchdog's own AXF_WATCHDOG2_DIR / AXF_WATCHDOG2_STORE / AXF_WATCHDOG2_DRY_EXEC.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P2 from '../core/pipeline-status.mjs';

export const SCHEMA = 'watchdog-keep-landed@1';
export const BY = 'watchdog';
export const LANDED = 'landed';
/** Statuses the rule leaves alone: the build is landed already, or was put away on purpose. */
export const AT_REST = Object.freeze(['landed', 'built', 'complete', 'archived']);
/** A write the store refused is tried again after this long (its guard may have new evidence by then). */
export const RETRY_HOURS = 6;
/** A conflicted file counts as merged when this share of the lines the branch added to it is in the merge commit. */
export const RESOLVED_SHARE = 0.8;
/** How far back on main the merge commit is looked for. */
export const LOG_DEPTH = 4000;

const SELF = fileURLToPath(import.meta.url);
const REPO = resolve(dirname(SELF), '../..');
const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const num = (v) => { const n = Number(String(v ?? '').replace(/^#/, '')); return Number.isInteger(n) && n > 0 ? n : 0; };
const clone = (v) => JSON.parse(JSON.stringify(v));
const SHA_RE = /^[0-9a-f]{7,64}$/i;
const isSha = (v) => typeof v === 'string' && SHA_RE.test(v);
const short = (sha) => str(sha, 12);

/* ------------------------------------------------------------------ pure: what a build record says */

/** Is the build already landed (or put away)? Then the rule never touches it. */
export const atRest = (b) => !b || b.deleted === true || AT_REST.includes(str(b.status, 40));

/** The steps whose work has to be on main: every step that is not skipped. */
export const liveSteps = (b) => (Array.isArray(b?.steps) ? b.steps : []).filter((s) => s && !s.skip);

/** The commits a step record carries (a deleted branch is judged by these). */
export function recordedCommits(step) {
  const out = [];
  for (const v of [step?.commit, step?.head, step?.sha, step?.landed?.sha, ...(Array.isArray(step?.commits) ? step.commits : [])]) {
    const sha = typeof v === 'string' ? v : str(v?.sha, 64);
    if (isSha(sha) && !out.includes(sha)) out.push(sha);
  }
  return out;
}

/** → [{ step, branch, commits }] for every live step ('' when the step has no branch on record). */
export const stepBranches = (b) => liveSteps(b).map((s) => ({ step: str(s.id, 40), branch: str(s.branch, 200), commits: recordedCommits(s) }));

/** The PR numbers a build has on record, the most telling first (the merge evidence, then the build, then its steps). */
export function prCandidates(b) {
  const out = [];
  const add = (v) => { const n = num(v); if (n && !out.includes(n)) out.push(n); };
  add(b?.landed?.pr); add(b?.landing?.lastMerge?.pr);
  for (const n of [...(Array.isArray(b?.landing?.merged) ? b.landing.merged : [])].reverse()) add(n);
  add(b?.pr); add(b?.prNumber);
  for (const s of liveSteps(b)) add(s.prNumber);
  return out;
}

/** The merge commits a build has on record (they count only once git says they are on main). */
export function recordedMergeShas(b) {
  const out = [];
  for (const v of [b?.landed?.sha, b?.landing?.lastMerge?.sha]) if (isSha(v) && !out.includes(v)) out.push(v);
  return out;
}

/** The PR a commit subject on main names: "… (#123)" (squash) or "Merge pull request #123 from …" → 123, else 0. */
export function prOfSubject(subject) {
  const s = str(subject, 500);
  const m = /\(#(\d+)\)\s*$/.exec(s) || /^Merge pull request #(\d+)\b/.exec(s);
  return m ? num(m[1]) : 0;
}

/**
 * The commit on main that merged the build, from main's first-parent log (newest first: [{ sha, at, subject }]), pure:
 * the newest commit naming one of the build's PRs, else the newest "Land <build id>: …" commit.
 * → { pr, sha, at, from: 'main' } | null
 */
export function findMergeInLog(b, log = []) {
  const prs = prCandidates(b);
  const id = str(b?.id, 80);
  for (const e of log) {
    const pr = prOfSubject(e.subject);
    if (pr && prs.includes(pr)) return { pr, sha: e.sha, at: e.at, from: 'main' };
  }
  if (id) {
    for (const e of log) {
      const s = str(e.subject, 500);
      if (s.startsWith(`Land ${id}:`) || s.startsWith(`Land ${id} `)) { const pr = prOfSubject(s) || prs[0] || 0; return { pr, sha: e.sha, at: e.at, from: 'main' }; }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ pure: the verdict */

const resultOf = (results, branch) => {
  const r = results instanceof Map ? results.get(branch) : results?.[branch];
  if (r === true || r === false) return { inMain: r, how: '', gone: false };
  return r && typeof r === 'object' ? { inMain: r.inMain === true, how: str(r.how, 40), gone: r.gone === true, why: str(r.why, 200) } : null;
};

/**
 * The rule's decision for one build, pure.
 *   build    the builds store record
 *   results  { [branch]: true | false | { inMain, how, gone } } (a Map works too): is that step branch in main?
 *            how = 'ancestor' | 'tree' | 'resolved' | 'cherry' | 'commits' (commits: the branch is deleted, its recorded commits are
 *            in main); a branch with no entry is not known to be in main
 *   merge    { pr, sha, at } the commit on main that merged the build (findMergeInLog, or its recorded merge commit
 *            once git confirmed it is on main), or null
 * → { action: 'land', build, pr, sha, mergedAt, from, branches: [{ step, branch, how, gone }], why }
 *   { action: 'leave', build, why }
 */
export function verdict(build, results = {}, { merge = null } = {}) {
  const id = str(build?.id, 80);
  const leave = (why) => ({ action: 'leave', build: id, why });
  if (!build || !id) return leave('no build');
  if (build.deleted === true) return leave('the build is deleted');
  if (atRest(build)) return leave(`already ${build.status}`);
  const steps = stepBranches(build);
  if (!steps.some((s) => s.branch)) return leave('no step branch on record');
  const bare = steps.filter((s) => !s.branch);
  if (bare.length) return leave(`step ${bare.map((s) => s.step).join(', ')} has no branch on record`);
  const sha = isSha(merge?.sha) ? merge.sha : '';
  if (!sha) return leave('no merge commit for this build is on main');
  const branches = [];
  for (const s of steps) {
    const r = resultOf(results, s.branch);
    if (!r) return leave(`${s.branch} (step ${s.step}): not checked`);
    if (!r.inMain) return leave(`${s.branch} (step ${s.step}) is not in main${r.why ? `: ${r.why}` : ''}`);
    branches.push({ step: s.step, branch: s.branch, how: r.how || 'ancestor', gone: r.gone });
  }
  const pr = num(merge?.pr) || prCandidates(build)[0] || 0;
  if (!pr) return leave(`every step branch is in main (merge commit ${short(sha)}), but no PR number is known`);
  return { action: 'land', build: id, pr, sha, mergedAt: str(merge.at, 40), from: str(merge.from, 20) || 'main', branches, why: `every step branch's commits are on main (PR #${pr}, merge commit ${short(sha)})` };
}

/** The note the build gets. */
export const noteOf = (v, was) => `Watchdog (keep landed): every step branch's commits are on main (PR #${v.pr}, merge commit ${short(v.sha)}): marked landed${was ? `; it was ${was}` : ''}.`;

/**
 * The landed write for one verdict, pure: → { ok, why, build } (a copy; the record as it was when refused). Sets the
 * status through the Pipeline 2.0 contract (a build that used up its attempts leaves `failed` as a marked reset, with
 * the reason), the PR, mergedAt and the merge evidence, and one note by the watchdog. CI on the merge commit: what the
 * record already says about that commit, else `success`, as the lander records it (the merge queue merges only a head
 * that passed CI and the gate); a merge by hand keeps what was recorded for it.
 */
export function applyLanded(build, v, { at = new Date().toISOString(), by = BY } = {}) {
  if (!build || v?.action !== 'land' || atRest(build)) return { ok: false, why: build ? `already ${build.status}` : 'no build', build };
  let b = clone(build);
  const was = str(b.status, 40);
  // every status change has its own moment (the store reads an unchanged statusAt as "not stamped")
  const when = b.statusAt && at <= b.statusAt ? new Date(Date.parse(b.statusAt) + 1).toISOString() : at;
  const text = noteOf(v, was);
  if (P2.isP2(b)) {
    const t = P2.transition(b, LANDED, { at: when, by, why: text, reset: P2.gaveUp(b) });
    if (!t.ok) return { ok: false, why: t.why, build };
    b = t.rec;
  } else { b.status = LANDED; delete b.failedFrom; }
  const mergedAt = str(v.mergedAt, 40) || str(b.mergedAt, 40) || at;
  const old = b.landed && typeof b.landed === 'object' ? b.landed : {};
  const sameCommit = isSha(old.sha) && (old.sha.startsWith(v.sha) || v.sha.startsWith(old.sha));
  const hand = b.landing?.lastMerge?.byHand === true && sameCommit;
  const ci = sameCommit && str(old.ci, 20) && old.ci !== 'none' ? str(old.ci, 20) : hand ? str(b.landing.lastMerge.ci, 20) || 'unknown' : 'success';
  b.pr = String(v.pr);
  b.mergedAt = mergedAt;
  b.landed = { ...(sameCommit ? old : {}), pr: v.pr, sha: v.sha, mergedAt, ci, ciAt: sameCommit && str(old.ciAt, 40) ? old.ciAt : mergedAt };
  if (!b.landedAt) b.landedAt = when;
  delete b.failure; delete b.mergeLine;
  if (b.landing && typeof b.landing === 'object') { b.landing = { ...b.landing, state: 'landed' }; delete b.landing.mergeLine; }
  b.notes = [...(Array.isArray(b.notes) ? b.notes : []), { text, at, by }];
  b.updatedAt = at;
  return { ok: true, why: '', build: b, note: text };
}

/* ------------------------------------------------------------------ git: is a branch in main */

/** git in one checkout: (args, { timeout }) → { code, out, err }. */
export function makeGit(cwd) {
  return (args, { timeout = 30000 } = {}) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
    return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
  };
}

/** Every local and origin branch tip in one call: → { local: Map(branch → sha), remote: Map(branch → sha) }. */
export function branchTips(git, remote = 'origin') {
  const local = new Map(); const far = new Map();
  const r = git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', `refs/remotes/${remote}`]);
  for (const line of r.code ? [] : r.out.split('\n')) {
    const [ref, sha] = line.split(' ');
    if (!ref || !sha) continue;
    if (ref.startsWith('refs/heads/')) local.set(ref.slice(11), sha);
    else if (ref.startsWith(`refs/remotes/${remote}/`)) far.set(ref.slice(14 + remote.length), sha);
  }
  return { local, remote: far };
}

/** main's first-parent log, newest first: [{ sha, at, subject }]. */
export function mainLog(git, main, depth = LOG_DEPTH) {
  const r = git(['log', '--first-parent', '-n', String(depth), '--format=%H%x1f%cI%x1f%s', main]);
  if (r.code) return [];
  return r.out.split('\n').filter(Boolean).map((l) => { const [sha, at, subject] = l.split('\x1f'); const t = Date.parse(at); return { sha, at: Number.isFinite(t) ? new Date(t).toISOString() : '', subject: subject || '' }; });
}

const isAncestor = (git, sha, of) => git(['merge-base', '--is-ancestor', sha, of]).code === 0;
const hasCommit = (git, sha) => git(['cat-file', '-e', `${sha}^{commit}`]).code === 0;
/** Does merging `tip` into `base` change nothing (everything the tip brings is in base already)? */
function mergeAddsNothing(git, base, tip) {
  const tree = git(['rev-parse', '-q', '--verify', `${base}^{tree}`]);
  if (tree.code) return false;
  const m = git(['merge-tree', '--write-tree', base, tip], { timeout: 60000 });
  return m.code === 0 && m.out.split('\n')[0] === tree.out;
}

/**
 * The same question when the merge has conflicts (the lander resolved them when it combined the steps): outside the
 * conflicted files the merge must change nothing, and inside each of them RESOLVED_SHARE of the lines the commit added
 * must be in `base` as they are.
 */
function conflictsKept(git, base, tip) {
  const tree = git(['rev-parse', '-q', '--verify', `${base}^{tree}`]);
  const m = git(['merge-tree', '--write-tree', '--name-only', '--no-messages', base, tip], { timeout: 60000 });
  if (tree.code || m.code !== 1) return false;
  const [merged, ...files] = m.out.split('\n').filter(Boolean);
  const conflicted = new Set(files);
  if (!conflicted.size) return false;
  const changed = git(['diff', '--name-only', '--no-renames', tree.out, merged]);
  if (changed.code || changed.out.split('\n').filter(Boolean).some((f) => !conflicted.has(f))) return false;
  const fork = git(['merge-base', base, tip]);
  if (fork.code || !fork.out) return false;
  for (const f of conflicted) {
    const has = git(['show', `${base}:${f}`]);
    if (has.code) return false;
    const lines = new Set(has.out.split('\n').map((l) => l.trimEnd()));
    const d = git(['diff', '-U0', '--no-renames', fork.out, tip, '--', f]);
    if (d.code) return false;
    let added = 0; let kept = 0;
    for (const l of d.out.split('\n')) {
      if (!l.startsWith('+') || l.startsWith('+++')) continue;
      const text = l.slice(1).trimEnd();
      if (!text.trim()) continue;
      added += 1; if (lines.has(text)) kept += 1;
    }
    // a resolution joins a few lines of both sides (one list both steps added to): most of the lines, not each one
    if (added && kept / added < RESOLVED_SHARE) return false;
  }
  return true;
}

/**
 * Is one commit (a branch tip, or a recorded commit) in main? → { inMain, how }.
 *   ancestor  main contains the commit itself (a merge commit, a fast-forward)
 *   tree      merging it into the build's merge commit, or into main, changes nothing (a squash merge)
 *   resolved  the same, where the merge conflicts: nothing changes outside the conflicted files, and the lines the
 *             commit added to those are in the build's merge commit (the lander resolved the conflict)
 *   cherry    every commit it has beyond main is in main as an equal patch (a rebase merge, a cherry-pick)
 */
export function commitInMain(git, sha, { main, mergeSha = '' } = {}) {
  if (isAncestor(git, sha, main)) return { inMain: true, how: 'ancestor' };
  if (mergeSha && mergeAddsNothing(git, mergeSha, sha)) return { inMain: true, how: 'tree' };
  if (mergeSha && conflictsKept(git, mergeSha, sha)) return { inMain: true, how: 'resolved' };
  if (mergeAddsNothing(git, main, sha)) return { inMain: true, how: 'tree' };
  const c = git(['cherry', main, sha], { timeout: 20000 });
  if (c.code === 0 && c.out && !c.out.split('\n').some((l) => l.startsWith('+'))) return { inMain: true, how: 'cherry' };
  return { inMain: false, how: '' };
}

/**
 * Is one step branch in main? Its tips (the local branch and origin's, when they differ both count); when the branch is
 * deleted, its recorded commits that git still has. `seen` caches a commit's answer for as long as main and the merge
 * commit stay the same.
 * → { inMain, how, gone, tips: [sha], why }
 */
export function branchInMain(git, { branch, commits = [], tips = null, main, mainSha = '', mergeSha = '', seen = {} } = {}) {
  const t = tips ?? branchTips(git);
  let shas = [...new Set([t.local.get(branch), t.remote.get(branch)].filter(Boolean))];
  const gone = shas.length === 0;
  if (gone) shas = commits.filter((c) => isSha(c) && hasCommit(git, c));
  if (!shas.length) return { inMain: false, how: '', gone: true, tips: [], why: 'the branch is deleted and no recorded commit of it is left' };
  let how = '';
  for (const sha of shas) {
    const key = `${mainSha}:${mergeSha}`;
    let r = seen[sha]?.key === key ? seen[sha] : null;
    if (!r) { r = { key, ...commitInMain(git, sha, { main, mergeSha }) }; seen[sha] = r; }
    if (!r.inMain) return { inMain: false, how: '', gone, tips: shas, why: `${short(sha)} has work main lacks` };
    how = how && how !== r.how ? how : r.how;
  }
  return { inMain: true, how: gone ? 'commits' : how, gone, tips: shas, why: '' };
}

/* ------------------------------------------------------------------ the pass */

const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, f); } // axf-data: not data (the watchdog's host-local memory of branch tips; build state goes through the builds store)

function watchdogDir(env) {
  if (env.AXF_WATCHDOG2_DIR) return env.AXF_WATCHDOG2_DIR;
  if (env.AXF_PIPELINE_DIR) return join(env.AXF_PIPELINE_DIR, 'watchdog2');
  const hub = join(env.AXHUB_PROJECTS_DIR || '/projects', 'amberx-axf', '_data');
  return join(existsSync(hub) ? join(hub, 'pipeline') : join(homedir(), '.axf', 'pipeline'), 'watchdog2');
}
export const memoryFile = (env = process.env, dir = '') => join(dir || watchdogDir(env), 'keep-landed.json');

async function storeApi(env) {
  const f = env.AXF_WATCHDOG2_STORE;
  if (!f) return import('./builds-store.mjs');
  return { loadStore: () => readJson(f, { builds: [] }), withStore: (fn) => { const s = readJson(f, { builds: [] }); const r = fn(s); writeJson(f, r?.builds ? r : s); return r; } };
}

/** Builds the rule has to look at: not at rest, and every live step has a branch on record. */
export const candidates = (store) => (store?.builds ?? []).filter((b) => !atRest(b) && stepBranches(b).length > 0 && stepBranches(b).every((s) => s.branch));

/**
 * The verdict for every candidate build, nothing changed in the store. `memory` (the tips noted on earlier passes and
 * the cached answers) is updated in place.
 * → { verdicts: [verdict], main: sha, checked: n }
 */
export function judge(store, { git, main = 'origin/main', remote = 'origin', memory = {}, now = Date.now() } = {}) {
  const list = candidates(store);
  const at = new Date(now).toISOString();
  memory.tips = memory.tips && typeof memory.tips === 'object' ? memory.tips : {};
  memory.seen = memory.seen && typeof memory.seen === 'object' ? memory.seen : {};
  // a build that is at rest or gone needs no memory any more
  const open = new Set((store?.builds ?? []).filter((b) => !atRest(b)).map((b) => b.id));
  for (const k of Object.keys(memory.tips)) if (!open.has(k.split('/')[0])) delete memory.tips[k];
  if (!list.length) { memory.seen = {}; return { verdicts: [], main: '', checked: 0 }; }
  const head = git(['rev-parse', '-q', '--verify', `${main}^{commit}`]);
  if (head.code) return { verdicts: [], main: '', checked: 0, error: `${main} is not a commit here` };
  const mainSha = head.out;
  const tips = branchTips(git, remote);
  const log = mainLog(git, main);
  const used = new Set();
  const verdicts = [];
  for (const b of list) {
    let merge = findMergeInLog(b, log);
    if (!merge) {
      const sha = recordedMergeShas(b).find((s) => hasCommit(git, s) && isAncestor(git, s, main));
      if (sha) { const d = git(['show', '-s', '--format=%H%x1f%cI', sha]).out.split('\x1f'); const t = Date.parse(d[1]); merge = { pr: prCandidates(b)[0] || 0, sha: d[0] || sha, at: Number.isFinite(t) ? new Date(t).toISOString() : '', from: 'record' }; }
    }
    const results = {};
    let open1 = true;
    for (const s of stepBranches(b)) {
      const key = `${b.id}/${s.step}`;
      const live = [...new Set([tips.local.get(s.branch), tips.remote.get(s.branch)].filter(Boolean))];
      // the tips seen now are the recorded commits of later passes (the lander deletes a landed branch)
      if (live.length) memory.tips[key] = { branch: s.branch, shas: live, at };
      const noted = memory.tips[key]?.branch === s.branch ? memory.tips[key].shas ?? [] : [];
      // without a merge commit the build stays as it is whatever its branches say: only their tips are noted
      if (!merge || !open1) continue;
      const r = branchInMain(git, { branch: s.branch, commits: [...new Set([...s.commits, ...noted])], tips, main, mainSha, mergeSha: merge.sha, seen: memory.seen });
      for (const sha of r.tips) used.add(sha);
      results[s.branch] = r;
      if (!r.inMain) open1 = false;
    }
    verdicts.push(verdict(b, results, { merge }));
  }
  for (const k of Object.keys(memory.seen)) if (!used.has(k)) delete memory.seen[k];
  return { verdicts, main: mainSha, checked: list.length };
}

/**
 * One pass of the rule: judge every open build, mark the ones whose work is on main as landed (one store write for all
 * of them), remember the branch tips. → the watchdog actions it took ([{ build, action, note, pr }]); layer 2 logs them.
 *   dry: true  nothing is written (the verdicts come back as actions with action 'would-land')
 */
export async function pass({ env = process.env, api = null, now = Date.now(), dir = '', dry = false, git = null, fetch = true } = {}) {
  if (env.AXF_WATCHDOG_KEEP_LANDED === 'off') return [];
  const store = api ?? (await storeApi(env));
  const before = store.loadStore();
  if (!candidates(before).length) return [];
  const g = git ?? makeGit(env.AXF_WATCHDOG_KEEP_LANDED_REPO || REPO);
  const main = env.AXF_WATCHDOG_KEEP_LANDED_MAIN || 'origin/main';
  const file = memoryFile(env, dir);
  const memory = readJson(file, {}) ?? {};
  // a failed fetch only means main is a little old here: the rule then finds less, never more
  if (fetch && !dry && env.AXF_WATCHDOG_KEEP_LANDED_FETCH !== 'off' && env.AXF_WATCHDOG2_DRY_EXEC !== '1' && main === 'origin/main') g(['fetch', '-q', 'origin', 'main'], { timeout: 60000 });
  const j = judge(before, { git: g, main, memory, now });
  memory.refused = memory.refused && typeof memory.refused === 'object' ? memory.refused : {};
  const due = (v) => { const r = memory.refused[v.build]; return !(r && r.sha === v.sha && now - Date.parse(r.at) < RETRY_HOURS * 3600e3); };
  const lands = j.verdicts.filter((v) => v.action === 'land' && due(v));
  const actions = [];
  if (dry) { for (const v of lands) actions.push({ build: v.build, action: 'would-land', pr: v.pr, note: noteOf(v, before.builds.find((b) => b.id === v.build)?.status) }); return actions; }
  if (lands.length) {
    const at = new Date(now).toISOString();
    try {
      const planned = [];
      const w = store.withStore((s) => {
        planned.length = 0; // the store may run this again on a conflict: only the last run counts
        for (const v of lands) {
          const i = (s.builds ?? []).findIndex((b) => b.id === v.build);
          if (i < 0) continue;
          const r = applyLanded(s.builds[i], v, { at });
          if (!r.ok) { if (!atRest(s.builds[i])) planned.push({ build: v.build, action: 'keep-landed-refused', pr: v.pr, sha: v.sha, note: `Watchdog (keep landed): ${v.build} is on main (PR #${v.pr}) but could not be marked landed: ${r.why}` }); continue; }
          s.builds[i] = r.build;
          planned.push({ build: v.build, action: 'keep-landed', pr: v.pr, sha: v.sha, note: r.note });
        }
        return s;
      }, { by: BY, action: 'watchdog-keep-landed', note: lands.map((v) => `${v.build} → landed (PR #${v.pr})`).join(', ').slice(0, 500) });
      // a write a store guard refused was not kept: logged as refused, never as done
      const refused = new Map((w?.refused ?? []).map((x) => [x.id, x.why]));
      for (const a of planned) {
        const no = a.action === 'keep-landed' && refused.has(a.build);
        const out = no ? { ...a, action: 'keep-landed-refused', note: `Watchdog (keep landed): ${a.build} is on main (PR #${a.pr}) but the store refused landed: ${str(refused.get(a.build), 300)}` } : a;
        if (out.action === 'keep-landed-refused') memory.refused[a.build] = { sha: a.sha, at }; else delete memory.refused[a.build];
        const { sha, ...rest } = out; void sha;
        actions.push(rest);
      }
    } catch (e) { actions.push({ action: 'keep-landed-failed', note: `Watchdog (keep landed): store write failed: ${str(e?.message || e, 300)}` }); }
  }
  for (const k of Object.keys(memory.refused)) if (!j.verdicts.some((v) => v.build === k && v.action === 'land')) delete memory.refused[k];
  try { writeJson(file, { $axf: SCHEMA, at: new Date(now).toISOString(), main: j.main, tips: memory.tips, seen: memory.seen, refused: memory.refused }); } catch { /* the next pass notes the tips again */ }
  return actions;
}

async function main(argv = process.argv.slice(2)) {
  const [cmd = 'scan', ...rest] = argv;
  const json = rest.includes('--json');
  const env = process.env;
  if (cmd === 'scan') {
    const store = (await storeApi(env)).loadStore();
    const g = makeGit(env.AXF_WATCHDOG_KEEP_LANDED_REPO || REPO);
    const memory = readJson(memoryFile(env), {}) ?? {};
    const j = judge(store, { git: g, main: env.AXF_WATCHDOG_KEEP_LANDED_MAIN || 'origin/main', memory });
    if (json) { console.log(JSON.stringify(j, null, 1)); return 0; }
    if (j.error) console.log(j.error);
    for (const v of j.verdicts) console.log(`${v.action === 'land' ? 'LAND ' : 'leave'}  ${v.build}: ${v.why}`);
    console.log(`${j.checked} open build(s) with step branches, ${j.verdicts.filter((v) => v.action === 'land').length} on main`);
    return 0;
  }
  if (cmd === 'run') {
    const actions = await pass({ env });
    if (json) console.log(JSON.stringify(actions, null, 1)); else { for (const a of actions) console.log(a.note); console.log(`${actions.length} action(s)`); }
    return 0;
  }
  console.log('usage: node framework/cli/watchdog-keep-landed.mjs scan | run [--json]');
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) main().then((c) => process.exit(c), (e) => { console.error(e?.message || e); process.exit(1); });
