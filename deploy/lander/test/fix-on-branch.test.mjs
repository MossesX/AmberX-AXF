// node --test deploy/lander/test/fix-on-branch.test.mjs — where the fix for a red CI goes (Dec 1 2026): when every
// failing file exists only on the build's branch and not on main, the fix goes on the build's own branch (recorded as
// fixOnBranch with its reason); otherwise the normal fix PR off main. Real git, a fake GitHub, an in-memory store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sh, repo, github, check, clock, base, one, byId, fixSessionFake } from './helpers.mjs';

const { tick } = await import('../run.mjs');
const { memoryStore, applyChange } = await import('../store.mjs');
const L = await import('../lander-core.mjs');
const core = await import('../../../framework/plan/builds-store-core.mjs');

const headOf = (r, br) => sh(r.work, 'rev-parse', `origin/${br}`);
/** Build `b` adds a test file under src/newthing/ (not on main) and edits nothing else; its CI is red with `logText`. */
function scene(logText) {
  const r = repo({ 'claude/b': { 'src/newthing/calc.mjs': 'export const add = (a, b) => a - b;\n', 'src/newthing/calc.test.mjs': 'test\n' } });
  const red = new Set([headOf(r, 'claude/b')]);
  const gh = github(r, (head) => [check('tests', red.has(head) ? 'failure' : 'success', { id: 7 }), check('lint', 'success', { id: 8 })]); gh.logs[7] = logText;
  const now = clock(); const store = memoryStore([one('b', 'claude/b')], { now });
  const fixPr = fixSessionFake(r, store, { finish: false });
  const onBranch = [];
  const opts = base(r, gh, store, now, { fixPr, fixSession: (job) => { onBranch.push(job); return { exit: 0, session: 'axf-b--fixer' }; } });
  return { r, gh, now, store, fixPr, onBranch, opts };
}

test('failingFiles and fixPlace: only paths with a folder count; one file main has too means the normal fix PR', () => {
  const files = ['README.md', 'src/newthing/calc.mjs', 'src/newthing/calc.test.mjs', 'shared/lib.mjs'];
  assert.deepEqual(L.failingFiles('FAIL src/newthing/calc.test.mjs > add\n  at /home/runner/work/x/x/src/newthing/calc.mjs:1\nsee README.md', files), ['src/newthing/calc.mjs', 'src/newthing/calc.test.mjs']);
  assert.deepEqual(L.failingFiles('', files), []); assert.deepEqual(L.failingFiles('FAIL tests: expected 1, got 2', files), []);
  const only = L.fixPlace(['src/newthing/calc.mjs'], () => false);
  assert.equal(only.branchOnly, true); assert.match(only.reason, /only on this build's branch, not on main \(src\/newthing\/calc\.mjs\)/);
  assert.equal(L.fixPlace(['src/newthing/calc.mjs', 'shared/lib.mjs'], (f) => f === 'shared/lib.mjs').branchOnly, false, 'one failing file is on main');
  assert.equal(L.fixPlace([], () => false).branchOnly, false, 'no file named: nothing says the failure is the branch\'s alone');
});

test('branch-only files: the fix goes on the build\'s own branch, recorded as fixOnBranch with its reason; no fix PR, no fix build', async () => {
  const x = scene('FAIL src/newthing/calc.test.mjs > add\n  expected 3, got -1\n  at src/newthing/calc.mjs:1:30');
  const head = headOf(x.r, 'claude/b');
  let out = await tick(x.opts);
  let b = byId(x.store, 'b');
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'ci-red'); assert.equal(b.failure.retry, 'fix', 'a fix session on the branch, not a fix PR');
  assert.deepEqual(b.fixOnBranch.files, ['src/newthing/calc.mjs', 'src/newthing/calc.test.mjs']); assert.equal(b.fixOnBranch.head, head);
  assert.match(b.fixOnBranch.reason, /every failing file exists only on this build's branch, not on main/);
  assert.equal(b.fixPrs, undefined, 'no fix PR link'); assert.equal(byId(x.store, 'fix-b-1'), undefined, 'no fix build'); assert.equal(x.fixPr.jobs.length, 0);
  assert.ok(b.notes.some((n) => /No fix PR is opened for it/.test(n.text)));
  assert.ok(out.actions.some((a) => /fix on its own branch/.test(a)));
  // the fix session goes out on the build's branch once the retry is due
  x.now.add(L.backoffMinutes(1) + 1);
  out = await tick(x.opts);
  assert.equal(x.onBranch.length, 1); assert.match(x.onBranch[0].branch, /b/); assert.equal(x.fixPr.jobs.length, 0);
  b = byId(x.store, 'b');
  assert.equal(b.failure.fix.session, 'axf-b--fixer'); assert.ok(b.fixOnBranch, 'the record stays on the build');
});

test('a failing file that main has too: the normal fix PR off main, nothing on the build\'s branch', async () => {
  // main carries lib/shared.mjs; the build edits it and adds its own src/newthing files; the red log names both
  const r = repo({ 'claude/seed': { 'lib/shared.mjs': 'export const x = 1;\n' } });
  sh(r.work, 'push', '-q', 'origin', 'origin/claude/seed:main'); sh(r.work, 'fetch', '-q', 'origin');
  sh(r.work, 'checkout', '-q', '-B', 'claude/b', 'origin/main');
  mkdirSync(join(r.work, 'src/newthing'), { recursive: true });
  writeFileSync(join(r.work, 'src/newthing/calc.mjs'), 'export const add = (a, b) => a - b;\n'); writeFileSync(join(r.work, 'lib/shared.mjs'), 'export const x = 2;\n');
  sh(r.work, 'add', '-A'); sh(r.work, 'commit', '-q', '-m', 'b work'); sh(r.work, 'push', '-q', 'origin', 'HEAD:claude/b'); sh(r.work, 'checkout', '-q', '--detach', 'origin/main');
  const red = new Set([headOf(r, 'claude/b')]);
  const gh = github(r, (head) => [check('tests', red.has(head) ? 'failure' : 'success', { id: 7 }), check('lint', 'success', { id: 8 })]);
  gh.logs[7] = 'FAIL lib/shared.test.mjs\n  at lib/shared.mjs:1 (called from src/newthing/calc.mjs:1)';
  const now = clock(); const store = memoryStore([one('b', 'claude/b')], { now });
  const fixPr = fixSessionFake(r, store, { finish: false }); const onBranch = [];
  await tick(base(r, gh, store, now, { fixPr, fixSession: (job) => { onBranch.push(job); return { exit: 0, session: 'axf-b--fixer' }; } }));
  const b = byId(store, 'b');
  assert.equal(b.status, 'failed'); assert.equal(b.failure.retry, 'fix-pr'); assert.equal(b.fixOnBranch, undefined);
  assert.equal(b.fixPrs.length, 1); assert.equal(fixPr.jobs.length, 1, 'the fix PR off main goes out'); assert.equal(onBranch.length, 0);
});

test('the normal case: a red run that names no branch-only file opens the fix PR off main', async () => {
  const x = scene('FAIL tests: expected 1, got 2');
  await tick(x.opts);
  const b = byId(x.store, 'b');
  assert.equal(b.failure.retry, 'fix-pr'); assert.equal(b.fixOnBranch, undefined);
  assert.equal(b.fixPrs.length, 1); assert.ok(byId(x.store, 'fix-b-1')); assert.equal(x.fixPr.jobs.length, 1); assert.equal(x.onBranch.length, 0);
});

test('the fix budget still holds on the branch: past maxFixes the build stops for Brett instead of opening a fix PR', () => {
  const b = { id: 'b', status: 'running-ci', landing: { attempt: 0 } };
  const place = L.fixPlace(['src/newthing/calc.mjs'], () => false);
  assert.equal(L.failure(b, 'ci-red', { branchOnly: place, fixes: 0 }).failure.retry, 'fix');
  const top = L.failure(b, 'ci-red', { branchOnly: place, fixes: L.normConfig({}).maxFixes }).failure;
  assert.equal(top.retry, 'hold'); assert.equal(top.resume, 'fix'); assert.equal(top.needsBrett, true);
  assert.equal(L.failure(b, 'ci-red', { fixes: 0 }).failure.retry, 'fix-pr'); assert.equal(L.failure(b, 'ci-red', { infra: true, branchOnly: place }).failure.retry, 'rerun', 'an infra error is still re-dispatched first');
});

test('the builds store keeps fixOnBranch (builds@1 names it), and the lander\'s change writes and clears it', () => {
  const rec = { at: '2026-12-01T10:00:00.000Z', reason: 'every failing file exists only on this build\'s branch', files: ['src/a/b.mjs'], head: 'abc' };
  const kept = core.normBuild({ id: 'b', title: 'b', fixOnBranch: rec });
  assert.deepEqual(kept.fixOnBranch, rec); assert.equal(core.normBuild({ id: 'c', title: 'c' }).fixOnBranch, undefined); assert.equal(core.normBuild({ id: 'd', title: 'd', fixOnBranch: { files: ['x/y'] } }).fixOnBranch, undefined, 'never without its reason');
  const w = applyChange({ id: 'b', status: 'running-ci' }, { fixOnBranch: rec }); assert.deepEqual(w.build.fixOnBranch, rec);
  assert.equal(applyChange(w.build, { fixOnBranch: null }).build.fixOnBranch, undefined);
});
