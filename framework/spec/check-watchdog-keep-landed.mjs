#!/usr/bin/env node
/* axf-check@1 {"id":"watchdog-keep-landed","command":"node framework/spec/check-watchdog-keep-landed.mjs","applies":["framework/cli/watchdog-keep-landed.mjs","framework/core/pipeline-status.mjs","framework/plan/builds-store-core.mjs","framework/spec/check-watchdog-keep-landed.mjs"],"rules":[{"text":"A build whose step branches are all in main is marked landed by the watchdog with the merging PR; the write goes through the store guards (done-means-merged@1, the Pipeline 2.0 status contract).","pattern":"framework/cli/watchdog-keep-landed.mjs"}],"generates":[]} */
// watchdog-keep-landed@1: a build whose step branches are all in main is marked landed by the watchdog, with the
// merging PR. The verdict is pure (no git, no store); the git side runs here on a throwaway repository, and the write
// is put through the store's own guards (done-means-merged@1, the Pipeline 2.0 status contract).
// node framework/spec/check-watchdog-keep-landed.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as K from '../cli/watchdog-keep-landed.mjs';
import * as P2 from '../core/pipeline-status.mjs';
import * as core from '../plan/builds-store-core.mjs';

let n = 0;
const t = async (name, fn) => { try { await fn(); } catch (e) { console.error(`✗ ${name}`); throw e; } n += 1; };
const SHA = '4605518d75787d8ed5d29d52c6f7a87db2c2737a';
const MERGE = { pr: 959, sha: SHA, at: '2026-11-29T01:43:38.000Z', from: 'main' };
const step = (id, o = {}) => ({ id, uid: `st-${id}`, text: `step ${id}`, status: 'completed', done: true, branch: `claude/demo--${id}`, ...o });
const build = (o = {}) => ({ id: 'demo', title: 'Demo', flow: 'pipeline-2', status: 'building', statusAt: '2026-11-29T01:00:00.000Z', statusBy: 'orchestrator', attempt: 1, pr: '959', notes: [], statusLog: [{ status: 'building', at: '2026-11-29T01:00:00.000Z', by: 'orchestrator', attempt: 1 }], steps: [step('s1'), step('s2')], ...o });
const allIn = (b, how = 'tree') => Object.fromEntries(b.steps.filter((s) => s.branch).map((s) => [s.branch, { inMain: true, how }]));

/* ------------------------------------------------------------------ the verdict (pure) */

await t('all branches in main → landed with the PR', () => {
  const b = build();
  const v = K.verdict(b, allIn(b), { merge: MERGE });
  assert.equal(v.action, 'land'); assert.equal(v.pr, 959); assert.equal(v.sha, SHA); assert.equal(v.mergedAt, MERGE.at);
  assert.deepEqual(v.branches.map((x) => x.branch), ['claude/demo--s1', 'claude/demo--s2']);
  // plain booleans work as results too
  assert.equal(K.verdict(b, { 'claude/demo--s1': true, 'claude/demo--s2': true }, { merge: MERGE }).action, 'land');
  // the PR comes from the merge commit on main; a commit that names none falls back to the build's recorded PR
  assert.equal(K.verdict(build({ pr: '12' }), allIn(b), { merge: MERGE }).pr, 959);
  assert.equal(K.verdict(build({ pr: '#12' }), allIn(b), { merge: { ...MERGE, pr: 0 } }).pr, 12);
  const r = K.applyLanded(b, v, { at: '2026-11-29T02:00:00.000Z' });
  assert.ok(r.ok, r.why);
  assert.equal(r.build.status, 'landed'); assert.equal(r.build.statusBy, 'watchdog'); assert.equal(r.build.pr, '959');
  assert.equal(r.build.mergedAt, MERGE.at); assert.deepEqual({ pr: r.build.landed.pr, sha: r.build.landed.sha, ci: r.build.landed.ci }, { pr: 959, sha: SHA, ci: 'success' });
  const note = r.build.notes.at(-1);
  assert.equal(note.by, 'watchdog'); assert.match(note.text, /^Watchdog \(keep landed\): .*PR #959.*marked landed; it was building\.$/);
  assert.equal(b.status, 'building', 'the record given is not changed');
});

await t('one branch not in main → untouched', () => {
  const b = build();
  const v = K.verdict(b, { 'claude/demo--s1': { inMain: true, how: 'tree' }, 'claude/demo--s2': { inMain: false, why: 'abc has work main lacks' } }, { merge: MERGE });
  assert.equal(v.action, 'leave'); assert.match(v.why, /claude\/demo--s2 \(step s2\) is not in main/);
  assert.equal(K.verdict(b, { 'claude/demo--s1': true }, { merge: MERGE }).action, 'leave', 'a branch nobody checked is not in main');
  assert.equal(K.verdict(build({ steps: [step('s1'), step('s2', { branch: '', status: 'pending', done: false })] }), { 'claude/demo--s1': true }, { merge: MERGE }).action, 'leave', 'a step that never got a branch has no work on main');
  assert.equal(K.applyLanded(b, v).ok, false);
  // a skipped step does not count
  const skipped = build({ steps: [step('s1'), step('s2', { branch: '', skip: true })] });
  assert.equal(K.verdict(skipped, { 'claude/demo--s1': true }, { merge: MERGE }).action, 'land');
});

await t('no branches recorded → untouched', () => {
  for (const b of [build({ steps: [] }), build({ steps: [step('s1', { branch: '' }), step('s2', { branch: '' })] }), build({ steps: undefined })]) {
    const v = K.verdict(b, {}, { merge: MERGE });
    assert.equal(v.action, 'leave'); assert.match(v.why, /no step branch on record/);
  }
  assert.deepEqual(K.candidates({ builds: [build({ steps: [] }), build({ id: 'b2', steps: [step('s1', { branch: '' })] })] }), []);
});

await t('already landed → untouched', () => {
  for (const status of ['landed', 'complete', 'built', 'archived']) {
    const b = build({ status });
    const v = K.verdict(b, allIn(b), { merge: MERGE });
    assert.equal(v.action, 'leave', status); assert.match(v.why, new RegExp(`already ${status}`));
    assert.equal(K.applyLanded(b, { ...v, action: 'land', pr: 959, sha: SHA }).ok, false, status);
    assert.deepEqual(K.candidates({ builds: [b] }), []);
  }
  assert.equal(K.verdict(build({ deleted: true }), {}, { merge: MERGE }).action, 'leave');
});

await t('deleted branch with recorded commits in main → landed', () => {
  const b = build({ steps: [step('s1', { commit: 'aaaaaaa1' }), step('s2', { commits: ['bbbbbbb2', { sha: 'ccccccc3' }] })] });
  assert.deepEqual(K.stepBranches(b).map((s) => s.commits), [['aaaaaaa1'], ['bbbbbbb2', 'ccccccc3']]);
  const v = K.verdict(b, { 'claude/demo--s1': { inMain: true, how: 'commits', gone: true }, 'claude/demo--s2': { inMain: true, how: 'commits', gone: true } }, { merge: MERGE });
  assert.equal(v.action, 'land'); assert.equal(v.pr, 959);
  assert.deepEqual(v.branches.map((x) => [x.how, x.gone]), [['commits', true], ['commits', true]]);
  // deleted, and nothing recorded that git still has: not provable, so untouched
  assert.equal(K.verdict(b, { 'claude/demo--s1': { inMain: true, how: 'commits', gone: true }, 'claude/demo--s2': { inMain: false, gone: true, why: 'the branch is deleted and no recorded commit of it is left' } }, { merge: MERGE }).action, 'leave');
});

await t('no merge commit on main → untouched (a branch with no commits yet is "in main" too)', () => {
  const b = build({ pr: '964' });
  assert.equal(K.verdict(b, allIn(b, 'ancestor'), { merge: null }).action, 'leave');
  assert.match(K.verdict(b, allIn(b, 'ancestor'), {}).why, /no merge commit/);
  assert.equal(K.verdict(build({ pr: '' }), allIn(b), { merge: { sha: SHA, pr: 0 } }).action, 'leave', 'no PR number known');
});

await t('the merge commit is found on main by PR number, then by "Land <id>:"', () => {
  const log = [
    { sha: 'f'.repeat(40), at: '2026-11-29T03:00:00.000Z', subject: 'Builds live: demo → landed, PR 959, merged (all) [skip ci]' },
    { sha: SHA, at: MERGE.at, subject: 'Land demo: a demo build (#959)' },
    { sha: 'e'.repeat(40), at: '2026-11-28T03:00:00.000Z', subject: 'Merge pull request #950 from x/y' },
    { sha: 'd'.repeat(40), at: '2026-11-27T03:00:00.000Z', subject: 'Land demo-two: other (#940)' },
  ];
  assert.deepEqual(K.findMergeInLog(build(), log), MERGE);
  assert.equal(K.findMergeInLog(build({ pr: '950' }), log).sha, 'e'.repeat(40));
  assert.equal(K.findMergeInLog(build({ pr: '' }), log).pr, 959, 'found by its id, the PR read from the subject');
  assert.equal(K.findMergeInLog(build({ id: 'demo-t', pr: '' }), log), null, 'never another build whose id starts the same');
  assert.equal(K.findMergeInLog(build({ pr: '964' , id: 'other' }), log), null);
  assert.equal(K.findMergeInLog(build({ pr: '', id: 'x', steps: [step('s1', { prNumber: 940 })] }), log).pr, 940);
  assert.deepEqual(K.prCandidates(build({ pr: '#7', landed: { pr: 9 }, landing: { merged: [3, 5], lastMerge: { pr: 5 } } })), [9, 5, 3, 7]);
});

/* ------------------------------------------------------------------ the write passes the store's guards */

await t('the landed write passes done-means-merged@1 and the status contract; a build out of attempts leaves failed as a reset', () => {
  const guard = (before, after) => { const g = core.enforceDoneGuard({ builds: [before] }, { builds: [after] }, { by: 'watchdog' }); const f = P2.enforceFlow({ builds: [before] }, g.store, { by: 'watchdog' }); return { build: f.store.builds[0], refused: [...g.refused, ...f.refused] }; };
  const b = build();
  const r = K.applyLanded(b, K.verdict(b, allIn(b), { merge: MERGE }), { at: '2026-11-29T02:00:00.000Z' });
  const kept = guard(b, r.build);
  assert.deepEqual(kept.refused, []); assert.equal(kept.build.status, 'landed'); assert.equal(kept.build.statusLog.at(-1).by, 'watchdog');
  // failed at attempt 5 of 5: only a reset with its reason moves it on
  const dead = build({ status: 'failed', failedFrom: 'building', attempt: P2.MAX_ATTEMPTS, failure: { status: 'building' } });
  const r2 = K.applyLanded(dead, K.verdict(dead, allIn(dead), { merge: MERGE }), { at: '2026-11-29T02:00:00.000Z' });
  assert.ok(r2.ok, r2.why);
  const kept2 = guard(dead, r2.build);
  assert.deepEqual(kept2.refused, []); assert.equal(kept2.build.status, 'landed'); assert.equal(kept2.build.failedFrom, undefined); assert.equal(kept2.build.failure, undefined);
  // what the record already says about CI on that merge commit is kept, never overwritten with a pass
  const red = build({ landed: { pr: 959, sha: SHA, mergedAt: MERGE.at, ci: 'failure' } });
  const r3 = K.applyLanded(red, K.verdict(red, allIn(red), { merge: MERGE }));
  assert.equal(r3.build.landed.ci, 'failure');
  assert.equal(guard(red, r3.build).refused.length, 1, 'the store guard still decides: a red merge commit is refused');
});

/* ------------------------------------------------------------------ git: a real repository */

const tmp = mkdtempSync(join(tmpdir(), 'axf-keep-landed-'));
const repo = join(tmp, 'repo'); mkdirSync(repo);
const g = (...args) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const put = (f, text) => writeFileSync(join(repo, f), text);
const commit = (f, text, msg) => { put(f, text); g('add', '-A'); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD'); };
g('init', '-q', '-b', 'main');
commit('base.txt', 'base\n', 'base');
// two steps of build "demo", each on its own branch with two commits
g('checkout', '-q', '-b', 'claude/demo--s1'); commit('one.txt', 'one\n', 's1 a'); const s1Tip = commit('one.txt', 'one\nmore\n', 's1 b');
g('checkout', '-q', 'main'); g('checkout', '-q', '-b', 'claude/demo--s2'); const s2Tip = commit('two.txt', 'two\n', 's2');
// a step of build "late" that is not merged, and one of build "fresh" with no commit yet
g('checkout', '-q', 'main'); g('checkout', '-q', '-b', 'claude/late--s1'); commit('late.txt', 'late\n', 'late s1');
g('checkout', '-q', 'main'); g('branch', 'claude/fresh--s1');
// main moves on, then the lander squash-merges both steps of demo as PR 77
commit('other.txt', 'other\n', 'Other work (#70)');
g('checkout', '-q', '-b', 'lander/demo'); g('merge', '-q', '--no-edit', 'claude/demo--s1'); g('merge', '-q', '--no-edit', 'claude/demo--s2');
g('checkout', '-q', 'main'); g('merge', '-q', '--squash', 'lander/demo'); g('commit', '-q', '-m', 'Land demo: a demo build (#77)'); g('branch', '-q', '-D', 'lander/demo');
const mergeSha = g('rev-parse', 'HEAD');
commit('later.txt', 'later\n', 'Builds live: demo → landed [skip ci]');
const git = K.makeGit(repo);
const storeOf = () => ({ builds: [
  build({ pr: '77' }),
  build({ id: 'late', pr: '78', steps: [step('s1', { branch: 'claude/late--s1' })] }),
  build({ id: 'fresh', pr: '79', steps: [step('s1', { branch: 'claude/fresh--s1', status: 'building', done: false })] }),
  build({ id: 'done', status: 'landed', pr: '60', steps: [step('s1', { branch: 'claude/demo--s1' })] }),
  build({ id: 'plain', steps: [] }),
] });

await t('git: a squash-merged branch is in main, an unmerged one is not', () => {
  assert.deepEqual(K.commitInMain(git, s1Tip, { main: 'main', mergeSha }), { inMain: true, how: 'tree' });
  assert.deepEqual(K.commitInMain(git, s2Tip, { main: 'main' }), { inMain: true, how: 'tree' });
  assert.equal(K.commitInMain(git, g('rev-parse', 'claude/late--s1'), { main: 'main', mergeSha }).inMain, false);
  assert.deepEqual(K.commitInMain(git, g('rev-parse', 'claude/fresh--s1'), { main: 'main' }), { inMain: true, how: 'ancestor' });
  assert.equal(K.mainLog(git, 'main')[1].subject, 'Land demo: a demo build (#77)');
});

await t('git: judge lands the merged build only, and notes the branch tips', () => {
  const memory = {};
  const j = K.judge(storeOf(), { git, main: 'main', memory });
  assert.deepEqual(j.verdicts.map((v) => [v.build, v.action]), [['demo', 'land'], ['late', 'leave'], ['fresh', 'leave']]);
  const v = j.verdicts[0];
  assert.equal(v.pr, 77); assert.equal(v.sha, mergeSha); assert.deepEqual(v.branches.map((x) => x.how), ['tree', 'tree']);
  assert.match(j.verdicts[2].why, /no merge commit/, 'a branch with no commits is never proof');
  assert.deepEqual(memory.tips['demo/s1'].shas, [s1Tip]); assert.deepEqual(memory.tips['demo/s2'].shas, [s2Tip]);
  assert.equal(memory.tips['done/s1'], undefined, 'a landed build needs no memory');
});

await t('git: the pass marks it landed in the store with the PR and a watchdog note, once', async () => {
  const dir = join(tmp, 'wd'); const file = join(tmp, 'store.json');
  writeFileSync(file, JSON.stringify(storeOf()));
  const env = { AXF_WATCHDOG2_STORE: file, AXF_WATCHDOG2_DIR: dir, AXF_WATCHDOG_KEEP_LANDED_REPO: repo, AXF_WATCHDOG_KEEP_LANDED_MAIN: 'main' };
  assert.deepEqual((await K.pass({ env, dry: true })).map((a) => [a.build, a.action]), [['demo', 'would-land']]);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).builds[0].status, 'building', 'a dry pass writes nothing');
  const actions = await K.pass({ env });
  assert.deepEqual(actions.map((a) => [a.build, a.action, a.pr]), [['demo', 'keep-landed', 77]]);
  const after = JSON.parse(readFileSync(file, 'utf8')).builds;
  const demo = after.find((b) => b.id === 'demo');
  assert.equal(demo.status, 'landed'); assert.equal(demo.pr, '77'); assert.equal(demo.landed.sha, mergeSha); assert.equal(demo.landed.pr, 77);
  assert.match(demo.notes.at(-1).text, /Watchdog \(keep landed\).*PR #77/); assert.equal(demo.notes.at(-1).by, 'watchdog');
  assert.deepEqual(after.filter((b) => b.id !== 'demo').map((b) => b.status), ['building', 'building', 'landed', 'building'], 'every other build is as it was');
  assert.deepEqual(await K.pass({ env }), [], 'nothing to do on the next pass');
  assert.deepEqual(await K.pass({ env: { ...env, AXF_WATCHDOG_KEEP_LANDED: 'off' } }), []);
});

await t('git: a landed build flipped back after its branches were deleted is landed again from the noted tips', async () => {
  const dir = join(tmp, 'wd2'); const file = join(tmp, 'store2.json');
  const env = { AXF_WATCHDOG2_STORE: file, AXF_WATCHDOG2_DIR: dir, AXF_WATCHDOG_KEEP_LANDED_REPO: repo, AXF_WATCHDOG_KEEP_LANDED_MAIN: 'main' };
  // pass 1: the build is still building and not merged as far as its record says (no PR on record): the tips are noted
  const open = storeOf(); open.builds[0].pr = ''; open.builds[0].id = 'demo9';
  writeFileSync(file, JSON.stringify(open));
  assert.deepEqual(await K.pass({ env }), []);
  assert.deepEqual(JSON.parse(readFileSync(K.memoryFile(env), 'utf8')).tips['demo9/s1'].shas, [s1Tip]);
  // the lander lands it and deletes the branches; a stale writer then flips it back to building
  g('checkout', '-q', 'main'); g('branch', '-D', 'claude/demo--s1', 'claude/demo--s2');
  const flipped = JSON.parse(readFileSync(file, 'utf8')); flipped.builds[0].pr = '77';
  writeFileSync(file, JSON.stringify(flipped));
  const j = K.judge(flipped, { git, main: 'main', memory: {} });
  assert.equal(j.verdicts[0].action, 'leave', 'without the noted tips a deleted branch proves nothing');
  const actions = await K.pass({ env });
  assert.deepEqual(actions.map((a) => [a.build, a.action, a.pr]), [['demo9', 'keep-landed', 77]]);
  const demo = JSON.parse(readFileSync(file, 'utf8')).builds[0];
  assert.equal(demo.status, 'landed'); assert.equal(demo.landed.sha, mergeSha);
  // the same from the commits on the step record, with no memory at all
  const rec = storeOf(); rec.builds[0].steps[0].commit = s1Tip; rec.builds[0].steps[1].commits = [s2Tip];
  const v = K.judge(rec, { git, main: 'main', memory: {} }).verdicts[0];
  assert.equal(v.action, 'land'); assert.deepEqual(v.branches.map((x) => [x.how, x.gone]), [['commits', true], ['commits', true]]);
});

await t('git: a conflict the lander resolved still counts; a recorded merge commit on main stands in for the log', () => {
  // step s1 of "mix" adds lines to a list that main changed too: the squash merge resolves the conflict keeping both
  g('checkout', '-q', '-b', 'claude/mix--s1', 'main~3');
  put('base.txt', 'base\nmix one\nmix two\nmix three\nmix four\nmix five\n'); put('mix.txt', 'mix\n'); g('add', '-A'); g('commit', '-q', '-m', 'mix s1');
  g('checkout', '-q', 'main'); commit('base.txt', 'base\nmain line\n', 'Main edits the list (#80)');
  put('base.txt', 'base\nmain line\nmix one\nmix two\nmix three\nmix four\nmix five\n'); put('mix.txt', 'mix\n'); g('add', '-A'); g('commit', '-q', '-m', 'Combined work');
  const sha = g('rev-parse', 'HEAD');
  const tip = g('rev-parse', 'claude/mix--s1');
  assert.deepEqual(K.commitInMain(git, tip, { main: 'main', mergeSha: sha }), { inMain: true, how: 'resolved' });
  assert.equal(K.commitInMain(git, tip, { main: 'main' }).inMain, false, 'only against the build\'s own merge commit');
  // the subject names neither a PR nor the build: the merge commit on the record, confirmed on main, is the evidence
  const b = build({ id: 'mix', pr: '81', landed: { pr: 81, sha, mergedAt: '', ci: 'success' }, steps: [step('s1', { branch: 'claude/mix--s1' })] });
  const v = K.judge({ builds: [b] }, { git, main: 'main', memory: {} }).verdicts[0];
  assert.equal(v.action, 'land'); assert.equal(v.pr, 81); assert.equal(v.sha, sha); assert.equal(v.from, 'record');
  // a recorded commit that is not on main is no evidence
  g('checkout', '-q', '-b', 'side', 'main~1'); const off = commit('side.txt', 'side\n', 'side'); g('checkout', '-q', 'main');
  assert.equal(K.judge({ builds: [{ ...b, landed: { ...b.landed, sha: off } }] }, { git, main: 'main', memory: {} }).verdicts[0].action, 'leave');
});

rmSync(tmp, { recursive: true, force: true });
console.log(`✓ watchdog-keep-landed: ${n} checks`);
