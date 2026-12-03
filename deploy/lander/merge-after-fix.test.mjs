// node --test deploy/lander/merge-after-fix.test.mjs — the merge-after-fix decision core: pure decisions over plain
// records, and the clash check against a fake git runner and a real throwaway repo. No network, no store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decideMergeAfterFix, clashCheck, ACTIONS } from './merge-after-fix.mjs';
import { makeGit } from './git.mjs';

const original = (o = {}) => ({ pr: 1064, state: 'open', headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', ...o });
const fix = (o = {}) => ({ pr: 1068, merged: true, ciGreen: true, mergeSha: '9d7bce0661111111111111111111111111111111', ...o });
const FIX_MERGE = { sha: '9d7bce0661111111111111111111111111111111', pr: 1068, subject: 'Merge pull request #1068' };
const OTHER = { sha: '53468fa942222222222222222222222222222222', pr: 1080, subject: 'Merge pull request #1080' };

test('PR 1064 after fix PR 1068: the fix merged green, nothing else landed, the original merges now', () => {
  const d = decideMergeAfterFix({ original: original(), fixPr: fix(), mainCommitsSinceFixBase: [FIX_MERGE] });
  assert.equal(d.action, 'merge-now');
  assert.match(d.reason, /fix PR 1068 merged green/);
  assert.match(d.reason, /original PR 1064 merges now, no second CI run/);
  assert.deepEqual(d.others, []);
});

test('the original needs no green CI of its own: its red run is what the fix answered', () => {
  const d = decideMergeAfterFix({ original: original({ ci: 'red', ciGreen: false }), fixPr: fix(), mainCommitsSinceFixBase: [FIX_MERGE] });
  assert.equal(d.action, 'merge-now');
});

test('the fix is recognised by merge sha, by its own commits and by PR number', () => {
  const squash = decideMergeAfterFix({ original: original(), fixPr: fix(), mainCommitsSinceFixBase: ['9d7bce066'] });
  assert.equal(squash.action, 'merge-now', 'a short sha matches the full merge sha');
  const rebased = decideMergeAfterFix({ original: original(), fixPr: fix({ mergeSha: '', commits: ['aaaaaaa1', { sha: 'bbbbbbb2' }] }), mainCommitsSinceFixBase: [{ sha: 'aaaaaaa1' }, { sha: 'bbbbbbb2' }] });
  assert.equal(rebased.action, 'merge-now');
  const byPr = decideMergeAfterFix({ original: original(), fixPr: fix({ mergeSha: '' }), mainCommitsSinceFixBase: [{ sha: 'ccccccc3', pr: 1068 }] });
  assert.equal(byPr.action, 'merge-now');
  const github = decideMergeAfterFix({ original: { number: 1064, state: 'open' }, fixPr: { number: 1068, state: 'merged', conclusion: 'success', merge_commit_sha: FIX_MERGE.sha }, mainCommitsSinceFixBase: [FIX_MERGE.sha] });
  assert.equal(github.action, 'merge-now', 'GitHub-shaped records read the same');
});

test('something else landed on main in between: clash check first', () => {
  const d = decideMergeAfterFix({ original: original(), fixPr: fix(), mainCommitsSinceFixBase: [FIX_MERGE, OTHER] });
  assert.equal(d.action, 'clash-check');
  assert.match(d.reason, /1 other commit landed on main in between/);
  assert.deepEqual(d.others, [OTHER]);
  const two = decideMergeAfterFix({ original: original(), fixPr: fix(), mainCommitsSinceFixBase: [OTHER, FIX_MERGE, 'eeeeeee5'] });
  assert.equal(two.action, 'clash-check');
  assert.match(two.reason, /2 other commits/);
  assert.equal(two.others.length, 2);
});

test('a bookkeeping commit on main is still another commit', () => {
  const d = decideMergeAfterFix({ original: original(), fixPr: fix(), mainCommitsSinceFixBase: [FIX_MERGE, { sha: 'e339f5369', subject: 'Builds live: 2 build change(s) [skip ci]' }] });
  assert.equal(d.action, 'clash-check');
});

test('main commits unknown: never merge blind, clash check', () => {
  for (const mainCommitsSinceFixBase of [null, undefined, 'abc']) {
    const d = decideMergeAfterFix({ original: original(), fixPr: fix(), mainCommitsSinceFixBase });
    assert.equal(d.action, 'clash-check');
    assert.match(d.reason, /unknown/);
  }
});

test('wait: the fix is not merged, not green, or not on the main we see', () => {
  const open = decideMergeAfterFix({ original: original(), fixPr: fix({ merged: false, mergeSha: '' }), mainCommitsSinceFixBase: [] });
  assert.equal(open.action, 'wait');
  assert.match(open.reason, /fix PR 1068 has not merged yet/);
  const red = decideMergeAfterFix({ original: original(), fixPr: fix({ ciGreen: false, ci: 'red' }), mainCommitsSinceFixBase: [FIX_MERGE] });
  assert.equal(red.action, 'wait');
  assert.match(red.reason, /without green CI/);
  const stale = decideMergeAfterFix({ original: original(), fixPr: fix(), mainCommitsSinceFixBase: [] });
  assert.equal(stale.action, 'wait');
  assert.match(stale.reason, /not on the main we see yet/);
  const blanks = decideMergeAfterFix({ original: original(), fixPr: fix(), mainCommitsSinceFixBase: [null, '', {}] });
  assert.equal(blanks.action, 'wait', 'empty entries are not commits');
});

test('wait: the original is merged, closed, a draft or missing', () => {
  const c = [FIX_MERGE];
  assert.match(decideMergeAfterFix({ original: original({ merged: true }), fixPr: fix(), mainCommitsSinceFixBase: c }).reason, /already merged/);
  assert.match(decideMergeAfterFix({ original: original({ state: 'merged' }), fixPr: fix(), mainCommitsSinceFixBase: c }).reason, /already merged/);
  assert.match(decideMergeAfterFix({ original: original({ state: 'closed' }), fixPr: fix(), mainCommitsSinceFixBase: c }).reason, /closed, not open/);
  assert.match(decideMergeAfterFix({ original: original({ draft: true }), fixPr: fix(), mainCommitsSinceFixBase: c }).reason, /draft/);
  assert.match(decideMergeAfterFix({ fixPr: fix(), mainCommitsSinceFixBase: c }).reason, /no original PR/);
  assert.match(decideMergeAfterFix({ original: original(), mainCommitsSinceFixBase: c }).reason, /no fix PR for original PR 1064/);
  assert.equal(decideMergeAfterFix().action, 'wait');
  for (const o of [{ merged: true }, { state: 'closed' }, { draft: true }]) assert.equal(decideMergeAfterFix({ original: original(o), fixPr: fix(), mainCommitsSinceFixBase: c }).action, 'wait');
});

test('every answer is one of the three actions with a reason', () => {
  const cases = [{}, { original: original() }, { original: original(), fixPr: fix() }, { original: original(), fixPr: fix(), mainCommitsSinceFixBase: [FIX_MERGE] }, { original: original(), fixPr: fix(), mainCommitsSinceFixBase: [OTHER] }];
  for (const c of cases) { const d = decideMergeAfterFix(c); assert.ok(ACTIONS.includes(d.action)); assert.ok(d.reason); assert.ok(Array.isArray(d.others)); }
});

test('clashCheck: one git merge-tree call, main first, nothing else run', () => {
  const calls = [];
  const git = (args) => { calls.push(args); return { code: 0, out: 'f00dtree', err: '' }; };
  assert.deepEqual(clashCheck({ git, originalHead: 'orig111', mainHead: 'main222' }), { clash: false, files: [] });
  assert.deepEqual(calls, [['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', 'main222', 'orig111']]);
});

test('clashCheck: exit 1 lists the conflicted files, sorted, once each', () => {
  const git = () => ({ code: 1, out: 'f00dtree\0deploy/lander/run.mjs\0apps/a b.txt\0deploy/lander/run.mjs\0', err: '' });
  assert.deepEqual(clashCheck({ git, originalHead: 'orig111', mainHead: 'main222' }), { clash: true, files: ['apps/a b.txt', 'deploy/lander/run.mjs'] });
});

test('clashCheck: anything it cannot read counts as a clash, with the error', () => {
  const bad = clashCheck({ git: () => ({ code: 128, out: '', err: 'fatal: not a valid object name' }), originalHead: 'x1', mainHead: 'y2' });
  assert.deepEqual(bad, { clash: true, files: [], error: 'fatal: not a valid object name' });
  const threw = clashCheck({ git: () => { throw new Error('spawn failed'); }, originalHead: 'x1', mainHead: 'y2' });
  assert.deepEqual(threw, { clash: true, files: [], error: 'spawn failed' });
  assert.equal(clashCheck({ originalHead: 'x1', mainHead: 'y2' }).error, 'no git runner');
  let ran = false;
  assert.match(clashCheck({ git: () => { ran = true; return { code: 0 }; }, originalHead: '', mainHead: 'y2' }).error, /both needed/);
  assert.equal(ran, false, 'git is not run without both heads');
});

test('clashCheck on a real repo: a clean merge, then a clash, and the work tree is untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-after-fix-'));
  try {
    const sh = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } }).trim();
    const put = (f, text, msg) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); sh('add', '-A'); sh('commit', '-qm', msg); return sh('rev-parse', 'HEAD'); };
    sh('init', '-q', '-b', 'main');
    put('shared.txt', 'one\n', 'base');
    sh('checkout', '-q', '-b', 'original');
    const originalHead = put('shared.txt', 'original\n', 'the original build');
    sh('checkout', '-q', 'main');
    const afterFix = put('fix.txt', 'fix\n', 'the fix');
    const git = makeGit(dir);
    assert.deepEqual(clashCheck({ git, originalHead, mainHead: afterFix }), { clash: false, files: [] });
    const afterOther = put('shared.txt', 'someone else\n', 'another build');
    assert.deepEqual(clashCheck({ git, originalHead, mainHead: afterOther }), { clash: true, files: ['shared.txt'] });
    assert.equal(sh('status', '--porcelain'), '');
    assert.equal(sh('rev-parse', 'HEAD'), afterOther);
    assert.equal(clashCheck({ git, originalHead: 'deadbeefdeadbeef', mainHead: afterOther }).clash, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
