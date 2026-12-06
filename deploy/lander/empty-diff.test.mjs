// node --test deploy/lander/empty-diff.test.mjs — already-landed@1: a build whose branches have no diff against main is
// closed as already landed and the line moves on (B-0007, Dec 4-5 2026: failed at running-ci for a day, holding the
// active place, because its fix had landed in PR 1099 and its own PR 1100 was closed by GitHub at 0 commits).
// Real git (a bare origin and a clone), a fake GitHub, and the builds store's own guards (normalizer, done guard, flow).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sh, repo, github, clock, onMain, base, pushMain, one, byId, holds, fixSessionFake } from './test/helpers.mjs';

const { tick, noDiffAgainstMain, carrierOnMain, ALREADY_LANDED } = await import('./run.mjs');
const { applyChange, lost, memoryStore } = await import('./store.mjs');
const { makeGit } = await import('./git.mjs');
const L = await import('./lander-core.mjs');
const core = await import('../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../framework/core/pipeline-status.mjs');

const clone = (v) => JSON.parse(JSON.stringify(v));
/** The builds store's write path over a list in memory: normalize → done guard → flow guard → normalize → read back. */
function contractStore(builds, { now }) {
  let s = core.normalizeStore({ builds });
  const why = (x) => (typeof x === 'string' ? x : x?.why || JSON.stringify(x));
  return {
    get list() { return s.builds; },
    read: () => clone(s.builds),
    write(id, ch) {
      const start = s; const next = clone(start);
      const i = next.builds.findIndex((b) => b.id === id);
      if (i < 0) return { ok: false, why: `no build ${id}`, refused: [] };
      const r = applyChange(next.builds[i], ch, { at: now(), by: 'lander' });
      next.builds[i] = r.build;
      const g = core.enforceDoneGuard(start, core.normalizeStore(next), { by: 'lander' });
      const f = P2.enforceFlow(start, g.store, { by: 'lander' });
      s = core.normalizeStore(f.store);
      const b = s.builds.find((x) => x.id === id);
      const refused = [...r.refused, ...g.refused.map(why), ...f.refused.map(why), ...lost(b, ch)];
      return { ok: !refused.length, build: clone(b), refused, why: refused.join('; ') };
    },
    create(rec) {
      if (s.builds.some((b) => b.id === rec.id)) return { ok: false, why: `${rec.id} is there already` };
      s = core.normalizeStore({ ...s, builds: [...s.builds, core.normBuild(clone(rec))] });
      return { ok: true, build: clone(s.builds.find((b) => b.id === rec.id)) };
    },
    /** Archived through the flow's own transition, as builds-store setFlowStatus does it. */
    close(id, note = '') {
      const b = s.builds.find((x) => x.id === id); if (!b) return { ok: false, why: `no build ${id}` };
      const t = P2.transition(b, 'archived', { at: now(), by: 'lander', why: String(note).slice(0, 300) || 'closed' });
      if (!t.ok) return { ok: false, why: t.why };
      s = core.normalizeStore({ ...s, builds: s.builds.map((x) => (x.id === id ? t.rec : x)) });
      return { ok: true, build: clone(s.builds.find((x) => x.id === id)) };
    },
  };
}
/** A Pipeline 2.0 build at build-complete, one step on `branch`. */
const p2 = (now, id, branch, more = {}) => ({ id, title: `Build ${id}`, flow: P2.FLOW, status: 'build-complete', statusAt: now(), statusBy: 'orchestrator', completedAt: now(), branch,
  steps: [{ id: 's1', text: 's1', title: 's1', status: 'completed', branch, statusAt: now() }], ...more });
/** A branch on the remote at main's head: cut from main, nothing committed on it. */
const branchAtMain = (r, branch) => { sh(r.work, 'fetch', '-q', 'origin'); sh(r.work, 'push', '-q', 'origin', `origin/main:refs/heads/${branch}`); sh(r.work, 'fetch', '-q', 'origin'); };
const notesOf = (b) => (b.notes || []).map((n) => n.text || '').join('\n');
const fixBuilds = (store) => store.list.filter((b) => b.fixFor);
const ticks = async (opts, now, n) => { let out; for (let i = 0; i < n; i++) { now.add(1); out = await tick(opts); } return out; };

test('noDiffAgainstMain: in main\'s history, the same change on another commit, a real change, a branch that is not there', () => {
  const r = repo({ 'claude/same': { 'a.txt': 'a\n' }, 'claude/real': { 'c.txt': 'c\n' } });
  const git = makeGit(r.work);
  branchAtMain(r, 'claude/cut');
  assert.equal(noDiffAgainstMain({ s: r.s, git, branches: ['claude/cut'] }).empty, true, 'cut from main, nothing on it');
  assert.equal(noDiffAgainstMain({ s: r.s, git, branches: ['claude/same'] }).empty, false, 'a.txt is not on main yet');
  const sha = pushMain(r, { 'a.txt': 'a\n' }, 'Merge pull request #1099 from o/fix');
  assert.equal(noDiffAgainstMain({ s: r.s, git, branches: ['claude/same'] }).empty, true, 'main has the same a.txt from another commit');
  assert.equal(noDiffAgainstMain({ s: r.s, git, branches: ['claude/same', 'claude/real'] }).empty, false, 'one branch with a real change is a diff');
  assert.equal(noDiffAgainstMain({ s: r.s, git, branches: ['claude/gone'] }).empty, false, 'a branch that can\'t be read is never called empty');
  assert.equal(noDiffAgainstMain({ s: r.s, git, branches: [] }).empty, false);
  const c = carrierOnMain({ s: r.s, git, refs: ['refs/remotes/origin/claude/same'] });
  assert.equal(c.sha, sha); assert.equal(c.pr, 1099);
  assert.equal(carrierOnMain({ s: r.s, git, refs: ['refs/remotes/origin/claude/cut'] }), null, 'a branch with no commits of its own names no carrier');
});

test('B-0007 planted: failed at running-ci with a closed PR and no diff against main: closed, no fix PR, the line moves on', async () => {
  const r = repo({ 'claude/b2-s1': { 'b2.txt': 'two\n' } });
  // the landing branch the lander pushed was main itself; GitHub closed the PR at 0 commits
  branchAtMain(r, 'claude/b1-s1'); branchAtMain(r, 'lander/b1');
  const gh = github(r, () => 'success');
  gh.prs.set(1100, { number: 1100, state: 'closed', merged: false, head: { ref: 'lander/b1', sha: sh(r.work, 'rev-parse', 'origin/main') }, mergeable: null });
  const now = clock();
  const stuck = p2(now, 'b1', 'claude/b1-s1', { pr: '1100' });
  stuck.steps[0] = { ...stuck.steps[0], status: 'in-pr', prNumber: 1100 };
  const store = contractStore([stuck, p2(now, 'b2', 'claude/b2-s1')], { now });
  // the lander's own record of the stop, written the way it wrote it on Dec 4: failed in running-ci, needs Brett
  for (const status of ['merging-pr', 'pr-pulling-main', 'running-ci']) assert.ok(store.write('b1', { status }).ok, status);
  const fr = L.failure(byId(store, 'b1'), 'pr-closed', { at: now(), status: 'running-ci', pr: 1100, why: 'PR #1100 was closed without merging.' }, L.normConfig({}));
  assert.ok(store.write('b1', { status: 'failed', attempt: fr.attempt, failure: fr.failure, landing: { attempt: fr.attempt } }).ok);
  assert.ok(L.isHeld(byId(store, 'b1')), 'planted: stopped for Brett'); assert.equal(L.failedIn(byId(store, 'b1')), 'running-ci');
  assert.ok(L.isLanding(byId(store, 'b1')), 'planted: it still holds a place in the line');

  const said = []; const fixes = [];
  const opts = base(r, gh, store, now, { say: (ev, text) => said.push(`${ev}: ${text}`), fixPr: (job) => { fixes.push(job); return { exit: 0, session: 'x' }; }, fixSession: (job) => { fixes.push(job); return { exit: 0, session: 'x' }; } });
  now.add(1);
  const out = await tick(opts);
  assert.equal(out.error, '', out.error);
  const b1 = byId(store, 'b1');
  assert.equal(L.isLanding(b1), false, 'b1 is out of the line');
  assert.equal(b1.status, 'archived', 'no merge of its own to prove: closed with the note');
  assert.match(notesOf(b1) + JSON.stringify(b1.statusLog), new RegExp(ALREADY_LANDED));
  assert.equal(out.build, 'b2', 'the same tick works on the next build');
  assert.ok(out.actions.some((a) => a.includes(ALREADY_LANDED)), 'logged');
  assert.ok(said.some((t) => t.includes('b1') && t.includes(ALREADY_LANDED)), 'said');
  await ticks(opts, now, 4);
  assert.equal(byId(store, 'b2').status, 'landed', 'the line moved on: b2 landed'); assert.ok(onMain(r, 'b2.txt'));
  assert.equal(fixBuilds(store).length, 0, 'no fix build'); assert.equal(fixes.length, 0, 'no fix session');
  assert.equal(store.list.length, 2);
  assert.equal([...gh.prs.values()].filter((p) => p.head.ref !== 'lander/b1' && !/b2/.test(p.head.ref)).length, 0, 'no PR was opened for b1');
  assert.equal(byId(store, 'b1').status, 'archived', 'and it stays closed');
});

test('the old path, for the record: a build with a real diff whose PR is closed still stops for Brett', async () => {
  const r = repo({ 'claude/b1-s1': { 'a.txt': 'a\n' } });
  const gh = github(r, () => 'running');
  const now = clock(); const store = memoryStore([one('b1', 'claude/b1-s1')], { now });
  const opts = base(r, gh, store, now);
  await tick(opts);
  gh.prs.get(1).state = 'closed'; now.add(1);
  await tick(opts);
  const b = byId(store, 'b1');
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'pr-closed'); assert.doesNotMatch(notesOf(b), new RegExp(ALREADY_LANDED));
});

test('before CI: the work already reached main in another PR: landed with that PR as the evidence, no PR opened, no CI started', async () => {
  const r = repo({ 'claude/b1-s1': { 'a.txt': 'fix\n' }, 'claude/b2-s1': { 'b2.txt': 'two\n' } });
  const carried = pushMain(r, { 'a.txt': 'fix\n' }, 'Merge pull request #1099 from o/the-fix');
  const gh = github(r, () => 'success');
  const now = clock(); const store = contractStore([p2(now, 'b1', 'claude/b1-s1'), (now.add(1), p2(now, 'b2', 'claude/b2-s1'))], { now });
  const opts = base(r, gh, store, now);
  now.add(1);
  const out = await tick(opts);
  assert.equal(out.error, '', out.error); assert.equal(out.build, 'b1');
  const b1 = byId(store, 'b1');
  assert.equal(b1.status, 'landed', 'the done guard takes it: PR 1099 merged it');
  assert.equal(b1.landed.pr, 1099); assert.equal(b1.landed.sha, carried); assert.equal(b1.landed.ci, 'success'); assert.equal(String(b1.pr), '1099');
  assert.match(notesOf(b1), new RegExp(`${ALREADY_LANDED}.*PR #1099 carried it`));
  assert.deepEqual(out.alreadyLanded, { build: 'b1', as: 'landed', pr: 1099, sha: carried });
  assert.equal(gh.prs.size, 0, 'no PR for a build with nothing to merge');
  assert.equal(gh.calls.filter((c) => /dispatches|rerun/.test(c)).length, 0, 'no CI started');
  await ticks(opts, now, 4);
  assert.equal(byId(store, 'b2').status, 'landed', 'the line moved on'); assert.ok(onMain(r, 'b2.txt'));
});

test('CI red on a PR whose work reached main meanwhile: closed as already landed, its PR closed, never a fix PR', async () => {
  const r = repo({ 'claude/b1-s1': { 'a.txt': 'fix\n' }, 'claude/b2-s1': { 'b2.txt': 'two\n' } });
  let state = 'running'; const gh = github(r, (sha) => (holds(r, 'origin/main', sha) ? 'success' : state)); gh.logs[7] = 'FAIL tests: expected 1, got 2';
  const now = clock(); const store = memoryStore([one('b1', 'claude/b1-s1', { completedAt: '2026-11-19T11:00:00Z' }), one('b2', 'claude/b2-s1', { completedAt: '2026-11-19T11:30:00Z' })], { now });
  const fixes = [];
  const opts = base(r, gh, store, now, { fixPr: (job) => { fixes.push(job); return { exit: 0, session: 'x' }; } });
  await tick(opts);
  assert.equal(byId(store, 'b1').status, 'running-ci'); assert.equal(gh.prs.get(1).state, 'open');
  // the same fix lands on main through another PR; this build's one CI run comes back red
  const carried = pushMain(r, { 'a.txt': 'fix\n' }, 'The fix, from the other build (#77)');
  state = 'failure'; now.add(1);
  const out = await tick(opts);
  assert.equal(out.error, '', out.error);
  const b1 = byId(store, 'b1');
  assert.equal(b1.status, 'landed'); assert.equal(b1.landed.pr, 77); assert.equal(b1.landed.sha, carried);
  assert.equal(b1.failure, undefined, 'never failed: nothing to fix');
  assert.equal(gh.prs.get(1).state, 'closed', 'its own PR is closed'); assert.notEqual(gh.prs.get(1).merged, true);
  assert.equal(fixBuilds(store).length, 0, 'no fix build'); assert.equal(fixes.length, 0, 'no fix session');
  assert.equal(L.isLanding(b1), false);
  state = 'success';
  await ticks(opts, now, 4);
  assert.equal(byId(store, 'b2').status, 'landed', 'the line moved on');
});

test('a build already failed on red CI, waiting for a fix PR, whose work then reaches main: closed, the fix chain is not fed', async () => {
  const r = repo({ 'claude/b1-s1': { 'a.txt': 'fix\n' } });
  let state = 'failure'; const gh = github(r, () => state); gh.logs[7] = 'FAIL tests: expected 1, got 2';
  const now = clock(); const store = memoryStore([one('b1', 'claude/b1-s1')], { now });
  // its fix session is at work (it has pushed nothing yet)
  const fixPr = fixSessionFake(r, store, { files: {}, finish: false }); const fixes = fixPr.jobs;
  const opts = base(r, gh, store, now, { fixPr });
  await tick(opts);
  assert.equal(byId(store, 'b1').status, 'failed'); assert.equal(byId(store, 'b1').failure.retry, 'fix-pr'); assert.equal(fixes.length, 1);
  pushMain(r, { 'a.txt': 'fix\n' }, 'Merge pull request #1099 from o/the-fix'); state = 'success'; now.add(1);
  const out = await tick(opts);
  assert.equal(out.error, '', out.error);
  const b1 = byId(store, 'b1');
  assert.equal(b1.status, 'landed'); assert.equal(b1.landed.pr, 1099); assert.equal(b1.failure, undefined);
  assert.equal(fixes.length, 1, 'no further fix session'); assert.equal(fixBuilds(store).length, 1, 'no further fix build');
  now.add(30); await tick(opts);
  assert.equal(byId(store, 'b1').status, 'landed', 'it stays closed'); assert.equal(fixes.length, 1);
});
