// node deploy/lander/test-second-pr-onfix.mjs — the second PR of a build gets its CI after a fix landed.
//
// Dec 5 2026, X Gallery: the build was over the size cap, so it landed as several PRs. CI was red on the first
// (PR #1103), fix PR #1104 landed, #1103 merged on top of it (fixed-by-pr). For the leftover PR #1105 the lander merged
// main into the branch, and nothing recorded which head main was merged into for THAT PR, so the rule answered "fix
// attempt 1 is on main, and main is not merged into the build yet" on every pass. Updating the branch on GitHub changed
// nothing: the rule read the record, not the branch. No CI run was ever started on #1105.
//
// The contract this test is written against (deploy/lander/lander-core.mjs):
//   per-PR record      every PR of a build may carry its own `onFix: { attempt, head, at }` on the landing record
//   recordOnFix        recordOnFix(landing, prNumber, { attempt, head }) → the new landing record
//   mayRunCi           mayRunCi(build, pr, facts) → { ok, why }; `facts.branchContainsMain === true` (read from git by
//                      the caller) lets a PR whose fix is already on main run its CI with no record of its own
//   sizeCapLines       0 or absent is no cap: one PR for the build
//
// Everything outside the core is a fake: git and GitHub are one commit graph in memory (branches, PRs, check runs,
// workflow dispatches), the builds store is a Map whose writes obey the core's own forward-only rule, the fix session
// is a commit on fix/<build>-1. `pass()` is the test's own small driver: one lander pass over the build at the front of
// the line, in the order run.mjs makes the calls. It holds no rule of its own: every decision (the line, the groups, CI
// read, the failure and its retry, may CI run) is asked of the core. run.mjs's own tick is covered in deploy/lander/test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as L from './lander-core.mjs';
import { FIXED_BY_PR, fixBranchName, lastFixPr } from '../../framework/core/fix-pr.mjs';

const BUILD = 'gallery'; const FIX_BUILD = `fix-${BUILD}-1`;
const FIRST_PR = 1103; const FIX_PR = 1104; const SECOND_PR = 1105;
/** Two steps, 25,000 lines together: over the old 20,000-line cap, so the build lands as two PRs when that cap is set. */
const SIZES = { s1: 15000, s2: 10000 };
const OLD_CAP = 20000;
const NOT_MERGED = /main is not merged into the build yet/;
const T0 = Date.parse('2026-12-06T01:00:00.000Z');

/** The PR's own onFix as the record holds it: the core's reader when it has one, else the PR entry read directly. */
function prOnFix(b, pr) {
  if (typeof L.prOnFix === 'function') return L.prOnFix(b, pr) || null;
  const prs = b?.landing?.prs;
  const list = Array.isArray(prs) ? prs : Object.entries(prs && typeof prs === 'object' ? prs : {}).map(([k, v]) => ({ ...v, pr: Number(v?.pr) || Number(k) }));
  return list.find((e) => Number(e?.pr ?? e?.number) === Number(pr))?.onFix || null;
}

/**
 * Git, GitHub, the builds store and the clock, in memory.
 *   cap      the lander's sizeCapLines setting (undefined: not set at all)
 *   broken   CI is red on every head that does not hold the fix commit (what the fix PR puts on main)
 */
function world({ cap, broken = true } = {}) {
  const w = { n: 0, pass: 0, commits: new Map(), refs: new Map(), prs: new Map(), nextPr: FIRST_PR, checks: new Map(), dispatches: [], builds: new Map(), log: [], asked: [], fixSha: '', broken };
  w.cfg = L.normConfig(cap === undefined ? {} : { sizeCapLines: cap });
  w.at = () => new Date(T0 + w.pass * 60000).toISOString();

  // ---- git: a commit graph
  w.commit = (branch, label, parents = [w.refs.get(branch)]) => {
    const sha = createHash('sha1').update(`${(w.n += 1)} ${label}`).digest('hex');
    w.commits.set(sha, { label, parents: parents.filter(Boolean) }); w.refs.set(branch, sha); return sha;
  };
  w.head = (branch) => w.refs.get(branch) || '';
  /** Is commit `sha` in `head` (git merge-base --is-ancestor sha head)? */
  w.contains = (head, sha) => {
    const seen = new Set(); const todo = [head];
    while (todo.length) { const c = todo.pop(); if (c === sha) return true; if (!c || seen.has(c)) continue; seen.add(c); todo.push(...(w.commits.get(c)?.parents || [])); }
    return false;
  };
  w.hasMain = (head) => w.contains(head, w.head('main'));
  /** Merge main into a branch: a new head with both parents. */
  w.mergeMain = (branch) => w.commit(branch, `Merge main into ${branch}`, [w.head(branch), w.head('main')]);

  // ---- GitHub: PRs, check runs, workflow dispatches
  w.openPr = (branch, build) => { const number = w.nextPr; w.nextPr += 1; w.prs.set(number, { number, branch, build, state: 'open' }); return number; };
  w.mergePr = (number) => { const pr = w.prs.get(number); const sha = w.commit('main', `Merge pull request #${number}`, [w.head('main'), w.head(pr.branch)]); Object.assign(pr, { state: 'merged', mergeSha: sha }); return sha; };
  w.dispatch = (branch) => {
    const head = w.head(branch); w.dispatches.push({ branch, head, pass: w.pass });
    w.checks.set(head, ['tests', 'lint'].map((name, i) => ({ id: w.dispatches.length * 10 + i, name, status: 'in_progress', conclusion: null, started_at: w.at(), app: { slug: 'github-actions' } })));
  };
  /** Every run in progress ends: `tests` is red on a head without the fix while the world is broken, all else green. */
  w.ciFinishes = () => {
    for (const [head, runs] of w.checks) for (const r of runs) {
      if (r.status === 'completed') continue;
      r.status = 'completed'; r.conclusion = w.broken && r.name === 'tests' && !(w.fixSha && w.contains(head, w.fixSha)) ? 'failure' : 'success';
    }
  };
  w.runsOn = (branchOrHead) => w.dispatches.filter((d) => d.branch === branchOrHead || d.head === branchOrHead);
  w.prsOf = (build) => [...w.prs.values()].filter((p) => p.build === build);

  // ---- the builds store: landing keys merge (null removes), statuses only move the way the core allows
  w.get = (id) => w.builds.get(id);
  w.write = (id, patch, { group = false } = {}) => {
    const b = w.builds.get(id); const { landing, steps, ...rest } = patch;
    if (rest.status && rest.status !== b.status) assert.ok(L.canMove(b.status, rest.status, { group }), `${id}: ${b.status} → ${rest.status} is not a move the lander may make`);
    const next = { ...b, ...rest };
    if (landing) { next.landing = { ...b.landing, ...landing }; for (const [k, v] of Object.entries(next.landing)) if (v === null) delete next.landing[k]; }
    if (steps) next.steps = b.steps.map((s) => ({ ...s, ...(steps[s.id] || {}) }));
    if (rest.status && rest.status !== b.status) next.statusAt = w.at();
    w.builds.set(id, next); return next;
  };

  // ---- the scene: main, and a finished build of two steps on their own branches
  w.commit('main', 'base', []);
  const base = w.head('main');
  for (const id of Object.keys(SIZES)) w.commit(`claude/${BUILD}--${id}`, `${BUILD} ${id}: ${SIZES[id]} lines`, [base]);
  // main moves on after the steps were cut: no build branch has the current main by itself
  w.commit('main', 'other work lands');
  w.builds.set(BUILD, { id: BUILD, title: 'Gallery', status: 'build-complete', statusAt: w.at(), completedAt: w.at(), landing: {}, notes: [], steps: Object.keys(SIZES).map((id) => ({ id, status: 'completed', branch: `claude/${BUILD}--${id}` })) });
  return w;
}

/**
 * Main into the PR's branch, when it is not there yet. After a fix landed, the head that holds main is recorded for
 * THIS PR (recordOnFix): the first PR, a later PR of a split build, a re-pull. → the head CI is to run on.
 */
function mainIntoPr(w, b, pr, branch) {
  const head = w.head(branch);
  if (w.hasMain(head)) return head;
  const merged = w.mergeMain(branch);
  const link = lastFixPr(b);
  let landing = { ...b.landing, mainPull: { head: merged, at: w.at() } };
  // a build-level record waiting for its head (a one-PR build, or the PR the fix was made for) gets it, as before
  if (landing.onFix && !landing.onFix.head) landing = { ...landing, onFix: { ...landing.onFix, head: merged, at: w.at() } };
  if (link?.state === 'fix-landed' && typeof L.recordOnFix === 'function') {
    landing = L.recordOnFix(landing, pr, { attempt: link.attempt, head: merged, at: w.at() });
    w.log.push(`onFix recorded for PR #${pr}, attempt ${link.attempt}, head ${merged.slice(0, 9)}`);
  }
  w.builds.set(b.id, { ...w.get(b.id), landing });
  w.log.push(`main merged into PR #${pr} (${merged.slice(0, 9)})`);
  return merged;
}

/**
 * One lander pass: the build at the front of the line moves one phase. → { build, did: [text], waiting: text }
 *   mergeMain: false   this pass can't merge main (the fetch failed): nothing is merged, nothing is recorded
 */
function pass(w, { mergeMain = true } = {}) {
  w.pass += 1;
  const out = { build: '', did: [], waiting: '' };
  const { build: picked } = L.pickBuild([...w.builds.values()]);
  if (!picked) { out.waiting = 'nothing to land'; return out; }
  let b = picked; out.build = b.id;
  const at = w.at();
  const write = (patch, o) => { b = w.write(b.id, patch, o); return b; };
  const did = (text) => { out.did.push(text); w.log.push(`${b.id}: ${text}`); };

  if (b.status === 'failed') {
    // red CI: it waits for its fix PR; once that is on main the build goes on, main (with the fix) first
    if (!L.fixReady(b)) { out.waiting = `waits for fix build ${lastFixPr(b)?.build}`; return out; }
    const link = lastFixPr(b); const f = b.failure;
    write({ status: L.retryStatus(f), failure: null, landing: { attempt: 0, mainPull: null, onFix: { attempt: link.attempt, pr: link.pr, sha: w.get(link.build).landing.lastMerge.sha, checks: f.failing || [], failedHead: f.head, head: '', at } } });
    did(`fix PR #${link.pr} is on main: landing on top of it`);
    return out;
  }

  const g = L.groupState(b);
  if (b.status === 'build-complete' || b.status === 'merging-pr') {
    // one PR for the next group of steps (a fix build lands on its own fix branch)
    const groups = L.groupSteps(g.waiting, SIZES, w.cfg.sizeCapLines, { branchOf: (s) => s.branch });
    const steps = groups[0]; const k = L.landingOf(b).merged.length + 1;
    let branch = L.groupBranch(b.id, k);
    if (L.isFixBuild(b)) branch = steps[0].branch;
    else w.commit(branch, `${branch}: ${steps.map((s) => s.id).join(', ')}`, steps.map((s) => w.head(s.branch)));
    const pr = w.openPr(branch, b.id);
    write({ status: 'pr-pulling-main', branch, pr: String(pr), steps: Object.fromEntries(steps.map((s) => [s.id, { status: 'in-pr', prNumber: pr }])) }, { group: true });
    did(`PR #${pr} opened on ${branch} for ${steps.map((s) => s.id).join(', ')} (${groups.length} PR(s) left)`);
    return out;
  }

  const pr = g.inFlight.pr; const branch = w.prs.get(pr).branch;
  if (b.status === 'pr-pulling-main') {
    if (mergeMain) { mainIntoPr(w, b, pr, branch); b = w.get(b.id); }
    write({ status: 'running-ci' });
    did(`PR #${pr} is at ${w.head(branch).slice(0, 9)}`);
    return out;
  }

  if (b.status === 'running-ci') {
    let head = w.head(branch);
    const link = lastFixPr(b);
    // a fix is on main and main is not in this head: it is merged in now, and the head recorded for this PR
    if (mergeMain && link?.state === 'fix-landed' && !w.hasMain(head)) { head = mainIntoPr(w, b, pr, branch); b = w.get(b.id); }
    const facts = { head, branchContainsMain: w.hasMain(head) };
    const may = L.mayRunCi(b, pr, facts);
    w.asked.push({ pass: w.pass, build: b.id, pr, head, ok: may.ok, why: may.why });
    // main is in the head by git and no record says so for this PR (the branch was updated on GitHub): written now
    if (may.ok && link?.state === 'fix-landed' && facts.branchContainsMain && prOnFix(b, pr)?.head !== head && typeof L.recordOnFix === 'function') {
      b = { ...w.get(b.id), landing: L.recordOnFix(b.landing, pr, { attempt: link.attempt, head, at }) }; w.builds.set(b.id, b);
      did(`onFix recorded for PR #${pr}, attempt ${link.attempt}, head ${head.slice(0, 9)} (main was already in the branch)`);
    }
    const runs = w.checks.get(head) || [];
    const onFix = b.landing.onFix?.head === head ? b.landing.onFix : null;
    const ci = L.ciOf(onFix?.checks?.length ? L.scopedRuns(runs, onFix.checks) : runs);
    if (ci.ci === 'none') {
      if (!may.ok) { out.waiting = `no CI run started: ${may.why}`; return out; }
      w.dispatch(branch); did(`no CI on ${head.slice(0, 9)}: started the full CI run`);
      return out;
    }
    if (ci.ci === 'running' || ci.ci === 'missing') { out.waiting = `CI is ${ci.ci} on ${head.slice(0, 9)}`; return out; }
    if (ci.ci === 'failure') {
      const fl = L.failure(b, 'ci-red', { status: 'running-ci', why: `CI is red on ${head.slice(0, 9)} (${ci.failing.join(', ')})`, head, pr, at, failing: ci.failing, groupSize: g.inFlight.steps.length }, w.cfg);
      write({ status: 'failed', failure: fl.failure, landing: { attempt: fl.attempt } });
      did(`CI is red on ${head.slice(0, 9)}: ${fl.failure.retry}`);
      if (fl.failure.retry === 'fix-pr') {
        // the fix goes out as its own build and PR, cut from main, with only the fix (the fake fix session: one commit)
        const fixBranch = fixBranchName(b.id, 1);
        w.fixSha = w.commit(fixBranch, 'what CI needed', [w.head('main')]);
        w.builds.set(FIX_BUILD, { id: FIX_BUILD, title: `Fix ${b.id}`, status: 'build-complete', statusAt: at, completedAt: at, fixFor: { build: b.id, attempt: 1, failedHead: head, failedChecks: ci.failing }, landing: {}, notes: [], steps: [{ id: 's1', status: 'completed', branch: fixBranch }] });
        write({ fixPrs: [{ build: FIX_BUILD, pr: 0, branch: fixBranch, attempt: 1, state: 'fix-pending', at }] });
        did(`fix build ${FIX_BUILD} opened on ${fixBranch}`);
      }
      return out;
    }
    if (onFix) { write({ landing: { verdicts: [...(b.landing.verdicts || []), { pr, verdict: FIXED_BY_PR, head }] } }); did(`${FIXED_BY_PR}: the checks that were red are green on ${head.slice(0, 9)}, on top of fix PR #${onFix.pr}`); }
    write({ status: 'merging-main', landing: { green: { head, at } } });
    did(`CI is green on ${head.slice(0, 9)}`);
    return out;
  }

  if (b.status === 'merging-main') {
    const sha = w.mergePr(pr);
    // the merge uses the build-level record up, as the lander does: what is left for a later PR is its own entry
    write({ landing: { merged: [...L.landingOf(b).merged, pr], lastMerge: { pr, sha, at }, mainPull: null, green: null, onFix: null } });
    did(`PR #${pr} merged into main (${sha.slice(0, 9)})`);
    if (L.groupState(b).waiting.length) { write({ status: 'merging-pr' }, { group: true }); return out; }
    write({ status: 'landed', ...L.landedEvidence(b, at) });
    did('landed');
    // a fix build on main: the build it fixes is told (its link goes fix-landed)
    if (L.isFixBuild(b)) { const o = w.get(b.fixFor.build); w.builds.set(o.id, { ...o, fixPrs: o.fixPrs.map((l) => (l.build === b.id ? { ...l, pr, state: 'fix-landed', at } : l)) }); }
    return out;
  }
  out.waiting = `nothing to do in ${b.status}`;
  return out;
}

/** Passes (CI finishing between them) until `until()` holds. Nothing else acts: no hand, no retry, no edit of the record. */
function run(w, until, { max = 60 } = {}) {
  let last = { waiting: '' };
  for (let i = 0; i < max; i++) {
    if (until()) return;
    last = pass(w);
    w.ciFinishes();
    assert.deepEqual(L.escalations([...w.builds.values()]), [], 'no build ever stops for Brett');
  }
  if (until()) return;
  assert.fail(`stalled after ${max} passes${last.waiting ? `: ${last.build}: ${last.waiting}` : ''}\n${w.log.slice(-12).join('\n')}`);
}
const landed = (w, id = BUILD) => () => w.get(id).status === 'landed';
/** The moment of Dec 5 2026: the first PR is on main on top of the fix, the second PR is open and waits for main. */
const secondPrOpen = (w) => () => { const b = w.get(BUILD); return b.status === 'pr-pulling-main' && L.prInFlight(b) === SECOND_PR; };

test('the contract is in the core: recordOnFix writes one PR\'s onFix and leaves the record it was given alone', () => {
  assert.equal(typeof L.recordOnFix, 'function', 'lander-core.mjs exports recordOnFix(landing, prNumber, { attempt, head })');
  const H = 'a'.repeat(40); const before = { merged: [FIRST_PR], attempt: 0 };
  const after = L.recordOnFix(before, SECOND_PR, { attempt: 1, head: H });
  assert.deepEqual(before, { merged: [FIRST_PR], attempt: 0 }, 'pure: the landing passed in is not changed');
  assert.deepEqual(after.merged, [FIRST_PR], 'the rest of the record is kept');
  const b = { id: BUILD, landing: after };
  const on = prOnFix(b, SECOND_PR);
  assert.equal(on.attempt, 1); assert.equal(on.head, H); assert.ok(on.at, 'the record carries when it was written');
  assert.equal(prOnFix(b, FIRST_PR), null, 'the record is that PR\'s alone');
});

test('a build split into two PRs: red CI on the first, the fix lands, the first merges on top, the second gets its CI and lands, with no human', () => {
  const w = world({ cap: OLD_CAP });
  run(w, landed(w));
  const b = w.get(BUILD); const fix = w.get(FIX_BUILD);

  // the split: 25,000 lines over a 20,000-line cap is two PRs, with the fix PR between them
  assert.deepEqual(w.prsOf(BUILD).map((p) => p.number), [FIRST_PR, SECOND_PR]);
  assert.deepEqual(b.steps.map((s) => [s.id, s.status, s.prNumber]), [['s1', 'in-pr', FIRST_PR], ['s2', 'in-pr', SECOND_PR]]);
  assert.deepEqual(w.prsOf(FIX_BUILD).map((p) => p.number), [FIX_PR]);
  assert.equal(fix.status, 'landed'); assert.equal(fix.fixFor.build, BUILD);
  assert.deepEqual(b.fixPrs.map((l) => [l.build, l.pr, l.attempt, l.state]), [[FIX_BUILD, FIX_PR, 1, 'fix-landed']]);

  // the order things reached main: the fix, then the first PR on top of it, then the second
  const order = [FIX_PR, FIRST_PR, SECOND_PR].map((n) => w.prs.get(n));
  assert.ok(order.every((p) => p.state === 'merged'));
  assert.ok(w.contains(order[1].mergeSha, order[0].mergeSha) && w.contains(order[2].mergeSha, order[1].mergeSha));
  assert.deepEqual(b.landing.merged, [FIRST_PR, SECOND_PR]);
  assert.deepEqual(b.landing.verdicts.map((v) => [v.pr, v.verdict]), [[FIRST_PR, FIXED_BY_PR]], 'the first PR merged on top of its fix, on the checks that were red');

  // the second PR: main was merged into it, and that head is on the record for that PR
  const first = w.prs.get(FIRST_PR); const second = w.prs.get(SECOND_PR);
  const on = prOnFix(b, SECOND_PR);
  assert.ok(on, `PR #${SECOND_PR} has its own onFix on the landing record`);
  assert.equal(on.attempt, 1); assert.equal(on.head, w.head(second.branch)); assert.ok(on.at);
  assert.ok(w.contains(on.head, w.fixSha) && w.contains(on.head, first.mergeSha), 'that head holds main: the fix and the first PR');
  assert.ok(w.log.includes(`onFix recorded for PR #${SECOND_PR}, attempt 1, head ${on.head.slice(0, 9)}`));
  assert.equal(prOnFix(b, FIRST_PR)?.attempt, 1, 'the first PR has its own record too');

  // CI: one run on the first PR's head (red), one on its merged head, one on the fix, and one on the second PR's
  // merged head. The rule allowed the second PR's run, and never held it
  assert.deepEqual(w.runsOn(second.branch).map((d) => d.head), [on.head], 'one CI run on the second PR, on the head main was merged into');
  assert.equal(w.runsOn(first.branch).length, 2); assert.equal(w.runsOn(fixBranchName(BUILD, 1)).length, 1);
  assert.equal(w.dispatches.length, 4);
  assert.deepEqual(w.checks.get(on.head).map((r) => r.conclusion), ['success', 'success']);
  const asked = w.asked.filter((a) => a.pr === SECOND_PR);
  assert.ok(asked.length >= 2);
  assert.deepEqual(asked.filter((a) => !a.ok), [], `every pass allowed CI on PR #${SECOND_PR}`);
  assert.equal(w.asked.filter((a) => NOT_MERGED.test(a.why)).length, 0, 'no pass answered "main is not merged into the build yet"');

  // landed, by the passes alone
  assert.equal(b.status, 'landed'); assert.equal(b.landed.pr, SECOND_PR); assert.equal(b.landed.sha, second.mergeSha); assert.equal(b.landed.ci, 'success');
  assert.equal(b.failure, null);
  assert.ok(w.pass <= 30, `${w.pass} passes`);
});

test('the second PR already holds main and nothing was recorded for it (the branch was updated on GitHub): CI runs on it, and the record is filled in', () => {
  const w = world({ cap: OLD_CAP });
  run(w, secondPrOpen(w));
  const branch = w.prs.get(SECOND_PR).branch;
  assert.equal(w.hasMain(w.head(branch)), false);
  const head = w.mergeMain(branch); // "Update branch" on GitHub: the lander merged nothing and recorded nothing
  let b = w.get(BUILD);
  assert.equal(prOnFix(b, SECOND_PR), null, `nothing on the record for PR #${SECOND_PR}`);
  assert.equal(b.landing.onFix, undefined, 'and the build-level record went with the first PR\'s merge');

  // the record alone is what the rule read on Dec 5 2026: held, whatever the branch holds
  const byRecord = L.mayRunCi({ ...b, status: 'running-ci' }, SECOND_PR, { head });
  assert.equal(byRecord.ok, false); assert.match(byRecord.why, NOT_MERGED);
  // with what git says about the branch, CI may run
  assert.deepEqual(L.mayRunCi({ ...b, status: 'running-ci' }, SECOND_PR, { head, branchContainsMain: true }), { ok: true, why: '' });

  run(w, () => w.runsOn(branch).length > 0);
  b = w.get(BUILD);
  assert.deepEqual(w.runsOn(branch).map((d) => d.head), [head], 'CI started on the head GitHub updated, with no merge by the lander');
  assert.equal(w.head(branch), head);
  const on = prOnFix(b, SECOND_PR);
  assert.equal(on?.attempt, 1); assert.equal(on?.head, head, 'the record now names that head');
  // from here the record answers by itself
  assert.equal(L.mayRunCi(b, SECOND_PR, { head }).ok, true);

  run(w, landed(w));
  assert.equal(w.runsOn(branch).length, 1, 'one CI run on the second PR');
  assert.deepEqual(w.asked.filter((a) => a.pr === SECOND_PR && !a.ok), []);
  assert.deepEqual(w.get(BUILD).landing.merged, [FIRST_PR, SECOND_PR]);
});

test('the second PR does not hold main: CI is still held on it, whatever the first PR\'s record says, until main is merged in', () => {
  const w = world({ cap: OLD_CAP });
  run(w, secondPrOpen(w));
  const branch = w.prs.get(SECOND_PR).branch; const head = w.head(branch);
  let b = w.get(BUILD);
  assert.equal(w.hasMain(head), false);
  assert.equal(prOnFix(b, FIRST_PR)?.attempt, 1, 'the first PR has its record');
  for (const facts of [{ head, branchContainsMain: false }, { head }, { head, branchContainsMain: 'true' }, { head, branchContainsMain: 1 }]) {
    const may = L.mayRunCi({ ...b, status: 'running-ci' }, SECOND_PR, facts);
    assert.equal(may.ok, false, JSON.stringify(facts)); assert.match(may.why, NOT_MERGED);
  }
  // a build-level record that names the first PR's head opens nothing for the second
  const firstHead = prOnFix(b, FIRST_PR).head;
  const stale = { ...b, status: 'running-ci', landing: { ...b.landing, onFix: { attempt: 1, pr: FIX_PR, head: firstHead, at: w.at() } } };
  assert.equal(L.mayRunCi(stale, SECOND_PR, { head, branchContainsMain: false }).ok, false);

  // passes that can't merge main (the fetch failed): no CI run is started, and the pass says why
  for (let i = 0; i < 3; i++) {
    const out = pass(w, { mergeMain: false }); w.ciFinishes();
    if (i) assert.match(out.waiting, NOT_MERGED);
  }
  assert.equal(w.runsOn(branch).length, 0, 'no CI run on a head without main');
  assert.equal(w.head(branch), head);
  assert.equal(prOnFix(w.get(BUILD), SECOND_PR), null, 'and nothing is recorded for a merge that was not made');
  assert.equal(w.get(BUILD).status, 'running-ci', 'held, not failed');

  // the next pass that can merge does, records the head, and CI runs on it
  const held = w.asked.length;
  run(w, landed(w));
  b = w.get(BUILD);
  const on = prOnFix(b, SECOND_PR);
  assert.notEqual(on.head, head); assert.ok(w.hasMain(on.head) || w.contains(w.head('main'), on.head));
  assert.deepEqual(w.runsOn(branch).map((d) => d.head), [on.head]);
  assert.deepEqual(w.asked.slice(held).filter((a) => !a.ok), [], 'not held once main is merged in');
});

test('sizeCapLines 0 is no cap: a 25,000-line build lands as one PR', () => {
  assert.equal(SIZES.s1 + SIZES.s2, 25000);
  for (const cap of [0, undefined]) {
    const w = world({ cap, broken: false });
    assert.ok(!w.cfg.sizeCapLines, `the setting reads as no cap (${cap}): ${w.cfg.sizeCapLines}`);
    const steps = w.get(BUILD).steps;
    assert.deepEqual(L.groupSteps(steps, SIZES, w.cfg.sizeCapLines, { branchOf: (s) => s.branch }).map((g) => g.map((s) => s.id)), [['s1', 's2']]);
    run(w, landed(w));
    const b = w.get(BUILD);
    assert.deepEqual(w.prsOf(BUILD).map((p) => p.number), [FIRST_PR], 'one PR for the build');
    assert.deepEqual(b.steps.map((s) => s.prNumber), [FIRST_PR, FIRST_PR]);
    assert.deepEqual(b.landing.merged, [FIRST_PR]);
    assert.equal(w.dispatches.length, 1, 'one CI run');
    assert.equal(w.prs.size, 1);
  }
  // a cap that is set still splits (the setting is kept): 20,000 puts the two steps in two PRs
  assert.deepEqual(L.groupSteps(world({ cap: OLD_CAP }).get(BUILD).steps, SIZES, L.normConfig({ sizeCapLines: OLD_CAP }).sizeCapLines, { branchOf: (s) => s.branch }).map((g) => g.map((s) => s.id)), [['s1'], ['s2']]);
});
