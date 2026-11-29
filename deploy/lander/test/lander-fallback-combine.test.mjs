// Landing fallback, combine: land/<build> cut from origin/main, every step branch merged in step order (throwaway repos).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { combineStepBranches, inStepOrder, listStepBranches, removeCombineWorktree, stepNumber } from '../lander-fallback-combine.mjs';

const sh = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); if (r.status) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

/** A bare origin with main and one branch per entry of `steps` ({ branch: { file: text } }), and a working clone. */
function repo(steps) {
  const dir = mkdtempSync(join(tmpdir(), 'lander-fallback-test-'));
  const origin = join(dir, 'origin.git'); const work = join(dir, 'work');
  sh(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  sh(dir, 'clone', '-q', origin, work);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false']]) sh(work, 'config', k, v);
  writeFileSync(join(work, 'base.txt'), 'base\n'); writeFileSync(join(work, 'shared.txt'), 'one\ntwo\nthree\n');
  sh(work, 'add', '-A'); sh(work, 'commit', '-q', '-m', 'base'); sh(work, 'push', '-q', 'origin', 'HEAD:main');
  for (const [branch, files] of Object.entries(steps)) {
    sh(work, 'checkout', '-q', '-B', branch, 'origin/main');
    for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(work, f)), { recursive: true }); writeFileSync(join(work, f), t); }
    sh(work, 'add', '-A'); sh(work, 'commit', '-q', '-m', `${branch} work`); sh(work, 'push', '-q', 'origin', `HEAD:${branch}`);
  }
  sh(work, 'checkout', '-q', '--detach', 'origin/main');
  return { dir, origin, work };
}

/** main moves on origin behind the working clone's back. */
function advanceMain(r, file, text) {
  const other = join(r.dir, 'other');
  sh(r.dir, 'clone', '-q', r.origin, other);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false']]) sh(other, 'config', k, v);
  writeFileSync(join(other, file), text);
  sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'main moved'); sh(other, 'push', '-q', 'origin', 'HEAD:main');
  return sh(other, 'rev-parse', 'HEAD');
}

const subjects = (wt) => sh(wt, 'log', '--merges', '--format=%s', '--reverse').split('\n').filter(Boolean);
const clean = (wt) => sh(wt, 'status', '--porcelain') === '' && spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: wt }).status !== 0;

test('step numbers and step order', () => {
  assert.equal(stepNumber('b', 'claude/b--s12'), 12);
  assert.equal(stepNumber('b', 'claude/b--s0'), 0);
  assert.equal(stepNumber('b', 'claude/b--s2-fix'), 0);
  assert.equal(stepNumber('b', 'claude/b-two--s1'), 0);
  assert.deepEqual(inStepOrder('b', ['claude/b--s10', 'origin/claude/b--s2', 'refs/heads/claude/b--s1', 'claude/b--s2', 'extra']), ['claude/b--s1', 'claude/b--s2', 'claude/b--s10', 'extra']);
});

test('clean merge: every step branch from origin, in step order, on a fresh land branch cut from current origin/main', async () => {
  const steps = {};
  for (const n of [10, 2, 1]) steps[`claude/demo--s${n}`] = { [`s${n}.txt`]: `step ${n}\n` };
  steps['claude/demo-other--s1'] = { 'other.txt': 'another build\n' };
  steps['claude/demo--s3-fix'] = { 'fix.txt': 'not a step branch\n' };
  const r = repo(steps);
  const tip = advanceMain(r, 'later.txt', 'main moved after the clone\n');
  let asked = 0;

  assert.deepEqual(listStepBranches({ buildId: 'demo', repoDir: r.work }), { ok: true, branches: ['claude/demo--s1', 'claude/demo--s2', 'claude/demo--s10'] });
  const c = await combineStepBranches({ buildId: 'demo', repoDir: r.work, onConflict: async () => { asked++; return { resolved: false }; } });

  assert.equal(c.ok, true, c.error);
  assert.equal(c.branch, 'land/demo');
  assert.deepEqual(c.merged, ['claude/demo--s1', 'claude/demo--s2', 'claude/demo--s10']);
  assert.deepEqual(c.conflicts, []);
  assert.equal(c.error, undefined);
  assert.equal(asked, 0);
  assert.equal(sh(c.worktree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'land/demo');
  assert.equal(sh(c.worktree, 'merge-base', 'HEAD', 'origin/main'), tip, 'cut from the current origin/main, not the clone\'s old one');
  assert.deepEqual(subjects(c.worktree), [1, 2, 10].map((n) => `Merge claude/demo--s${n} into land/demo (lander fallback)`), 'one merge commit per step (--no-ff)');
  for (const f of ['s1.txt', 's2.txt', 's10.txt', 'later.txt']) assert.ok(existsSync(join(c.worktree, f)), f);
  for (const f of ['other.txt', 'fix.txt']) assert.ok(!existsSync(join(c.worktree, f)), `${f} is not this build's step`);
  assert.ok(clean(c.worktree));
  // nothing pushed
  assert.equal(sh(r.work, 'ls-remote', '--heads', 'origin', 'land/demo'), '');
  assert.equal(sh(r.work, 'ls-remote', '--heads', 'origin', 'main').split(/\s+/)[0], tip);

  removeCombineWorktree({ repoDir: r.work, worktree: c.worktree });
  assert.ok(!existsSync(c.worktree));
  assert.equal(sh(r.work, 'rev-parse', '--abbrev-ref', 'land/demo'), 'land/demo', 'the land branch stays');
});

test('a stale local land branch (and its worktree) is replaced; named step branches are used as given', async () => {
  const r = repo({ 'claude/demo--s1': { 'a.txt': 'a\n' }, 'claude/demo--s2': { 'b.txt': 'b\n' }, 'claude/demo--s3': { 'c.txt': 'c\n' } });
  const first = await combineStepBranches({ buildId: 'demo', repoDir: r.work });
  assert.equal(first.ok, true, first.error);
  writeFileSync(join(first.worktree, 'junk.txt'), 'left by a failed attempt\n');
  sh(first.worktree, 'add', '-A'); sh(first.worktree, 'commit', '-q', '-m', 'stale');

  const c = await combineStepBranches({ buildId: 'demo', repoDir: r.work, stepBranches: ['claude/demo--s3', 'claude/demo--s1'] });
  assert.equal(c.ok, true, c.error);
  assert.deepEqual(c.merged, ['claude/demo--s1', 'claude/demo--s3']);
  assert.notEqual(c.worktree, first.worktree);
  assert.ok(!existsSync(first.worktree), 'the stale worktree is gone');
  assert.ok(!existsSync(join(c.worktree, 'junk.txt')) && !existsSync(join(c.worktree, 'b.txt')));
  assert.equal(sh(r.work, 'rev-parse', 'land/demo'), sh(c.worktree, 'rev-parse', 'HEAD'));
});

test('conflict resolved by the handler: the merge is sealed and the rest of the steps follow', async () => {
  const r = repo({
    'claude/demo--s1': { 'shared.txt': 'one\nTWO from s1\nthree\n' },
    'claude/demo--s2': { 'shared.txt': 'one\nTWO from s2\nthree\n', 's2.txt': 's2\n' },
    'claude/demo--s3': { 's3.txt': 's3\n' },
  });
  const calls = [];
  const c = await combineStepBranches({
    buildId: 'demo', repoDir: r.work,
    onConflict: async (a) => {
      calls.push(a);
      assert.match(readFileSync(join(a.worktree, 'shared.txt'), 'utf8'), /<<<<<<< /, 'the merge is stopped in the worktree');
      writeFileSync(join(a.worktree, 'shared.txt'), 'one\nTWO from s1 and s2\nthree\n');
      sh(a.worktree, 'add', 'shared.txt'); // staged, not committed: the combine seals the merge
      return { resolved: true, sessionId: 'sess-1' };
    },
  });
  assert.equal(c.ok, true, c.error);
  assert.equal(calls.length, 1);
  assert.deepEqual({ ...calls[0] }, { buildId: 'demo', worktree: c.worktree, branch: 'land/demo', stepBranch: 'claude/demo--s2', files: ['shared.txt'] });
  assert.deepEqual(c.merged, ['claude/demo--s1', 'claude/demo--s2', 'claude/demo--s3']);
  assert.deepEqual(c.conflicts, [{ stepBranch: 'claude/demo--s2', files: ['shared.txt'], resolved: true, sessionId: 'sess-1' }]);
  assert.equal(readFileSync(join(c.worktree, 'shared.txt'), 'utf8'), 'one\nTWO from s1 and s2\nthree\n');
  assert.ok(existsSync(join(c.worktree, 's2.txt')) && existsSync(join(c.worktree, 's3.txt')));
  assert.equal(subjects(c.worktree).length, 3);
  assert.ok(clean(c.worktree));
});

test('conflict resolved and committed by the handler itself', async () => {
  const r = repo({ 'claude/demo--s1': { 'shared.txt': 'A\n' }, 'claude/demo--s2': { 'shared.txt': 'B\n' } });
  const c = await combineStepBranches({
    buildId: 'demo', repoDir: r.work,
    onConflict: async ({ worktree }) => { writeFileSync(join(worktree, 'shared.txt'), 'AB\n'); sh(worktree, 'add', '-A'); sh(worktree, 'commit', '-q', '--no-edit'); return { resolved: true }; },
  });
  assert.equal(c.ok, true, c.error);
  assert.deepEqual(c.merged, ['claude/demo--s1', 'claude/demo--s2']);
  assert.deepEqual(c.conflicts, [{ stepBranch: 'claude/demo--s2', files: ['shared.txt'], resolved: true, sessionId: '' }]);
});

test('conflict unresolved: the merge is aborted and the combine stops there', async () => {
  const r = repo({
    'claude/demo--s1': { 'shared.txt': 'one\nTWO from s1\nthree\n' },
    'claude/demo--s2': { 'shared.txt': 'one\nTWO from s2\nthree\n' },
    'claude/demo--s3': { 's3.txt': 's3\n' },
  });
  const c = await combineStepBranches({ buildId: 'demo', repoDir: r.work, onConflict: async () => ({ resolved: false, sessionId: 'sess-2' }) });
  assert.equal(c.ok, false);
  assert.match(c.error, /conflict merging claude\/demo--s2 \(shared\.txt\): not resolved/);
  assert.deepEqual(c.merged, ['claude/demo--s1']);
  assert.deepEqual(c.conflicts, [{ stepBranch: 'claude/demo--s2', files: ['shared.txt'], resolved: false, sessionId: 'sess-2' }]);
  assert.ok(clean(c.worktree), 'merge aborted');
  assert.equal(readFileSync(join(c.worktree, 'shared.txt'), 'utf8'), 'one\nTWO from s1\nthree\n');
  assert.ok(!existsSync(join(c.worktree, 's3.txt')), 'later steps are not merged');
});

test('a handler that claims a fix it did not make, throws, or is missing counts as unresolved', async () => {
  const steps = { 'claude/demo--s1': { 'shared.txt': 'A\n' }, 'claude/demo--s2': { 'shared.txt': 'B\n' } };
  const cases = [
    [async () => ({ resolved: true }), /still unmerged: shared\.txt/],
    [async ({ worktree }) => { sh(worktree, 'merge', '--abort'); return { resolved: true }; }, /the merge was dropped/],
    [async () => { throw new Error('no session slot'); }, /the conflict handler failed: no session slot/],
    [undefined, /not resolved/],
  ];
  for (const [onConflict, why] of cases) {
    const r = repo(steps);
    const c = await combineStepBranches({ buildId: 'demo', repoDir: r.work, onConflict });
    assert.equal(c.ok, false);
    assert.match(c.error, why);
    assert.deepEqual(c.merged, ['claude/demo--s1']);
    assert.equal(c.conflicts.length, 1);
    assert.equal(c.conflicts[0].resolved, false);
    assert.ok(clean(c.worktree));
  }
});

test('nothing to combine: no step branches, a missing named branch, a bad build id', async () => {
  const r = repo({ 'claude/demo--s1': { 'a.txt': 'a\n' } });
  const none = await combineStepBranches({ buildId: 'ghost', repoDir: r.work });
  assert.equal(none.ok, false); assert.match(none.error, /no step branches/); assert.equal(none.worktree, '');
  const missing = await combineStepBranches({ buildId: 'demo', repoDir: r.work, stepBranches: ['claude/demo--s1', 'claude/demo--s2'] });
  assert.equal(missing.ok, false); assert.match(missing.error, /^fetch: /);
  const bad = await combineStepBranches({ buildId: '../x', repoDir: r.work });
  assert.equal(bad.ok, false); assert.match(bad.error, /build id/);
  assert.equal(spawnSync('git', ['rev-parse', '-q', '--verify', 'refs/heads/land/demo'], { cwd: r.work }).status, 1, 'no land branch was made');
});

test('a step branch with nothing main lacks is skipped, not merged', async () => {
  const r = repo({ 'claude/demo--s1': { 'a.txt': 'a\n' } });
  sh(r.work, 'push', '-q', 'origin', 'origin/main:refs/heads/claude/demo--s2');
  const c = await combineStepBranches({ buildId: 'demo', repoDir: r.work });
  assert.equal(c.ok, true, c.error);
  assert.deepEqual(c.merged, ['claude/demo--s1']);
  assert.deepEqual(c.skipped, ['claude/demo--s2']);
});
