// node --test deploy/lander/test/store-contract.test.mjs — the repaired lander against the builds store's own rules:
// every write goes through the store's normalizer (which drops what the contract does not name), the done-means-merged
// guard and the Pipeline 2.0 flow guard, exactly as builds-store withStore runs them. What the lander needs to end its
// ladder (its own attempt count, the stop, the fix count, the green head, a hand merge's CI) must survive that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sh, repo, github, check, clock, onMain, statuses, base, pushMain, holds, fixSessionFake } from './helpers.mjs';

const { tick, isFixStop } = await import('../run.mjs');
const { applyChange, lost, keepsMergeLine, memoryStore } = await import('../store.mjs');
const L = await import('../lander-core.mjs');
const core = await import('../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../framework/core/pipeline-status.mjs');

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
    /** A new record (the lander's fix builds), through the store's normaliser, as builds-store withStore keeps it. */
    create(rec) {
      if (s.builds.some((b) => b.id === rec.id)) return { ok: false, why: `${rec.id} is there already` };
      s = core.normalizeStore({ ...s, builds: [...s.builds, core.normBuild(clone(rec))] });
      return { ok: true, build: clone(s.builds.find((b) => b.id === rec.id)) };
    },
    /** A closed fix build is archived through the flow's own transition (builds-store setFlowStatus). */
    close(id, note = '') {
      const b = s.builds.find((x) => x.id === id); if (!b) return { ok: false, why: `no build ${id}` };
      const t = P2.transition(b, 'archived', { at: now(), by: 'lander', why: String(note).slice(0, 300) || 'closed' });
      if (!t.ok) return { ok: false, why: t.why };
      s = core.normalizeStore({ ...s, builds: s.builds.map((x) => (x.id === id ? t.rec : x)) });
      return { ok: true, build: clone(s.builds.find((x) => x.id === id)) };
    },
    /** What the launcher's hand-build hook does when a fix session ends cleanly (hand-build.mjs exit). */
    finish(id) {
      const b = s.builds.find((x) => x.id === id);
      const step = P2.transition(b.steps[0], 'completed', { at: now(), by: 'headless', kind: 'step', why: 'session ended cleanly' });
      const t = P2.transition({ ...b, steps: [step.rec] }, 'build-complete', { at: now(), by: 'headless', why: 'the hand session ended cleanly' });
      assert.ok(step.ok && t.ok, step.why || t.why);
      s = core.normalizeStore({ ...s, builds: s.builds.map((x) => (x.id === id ? t.rec : x)) });
    },
  };
}
const p2 = (now, steps, more = {}) => ({ id: 'b', title: 'Build B', flow: P2.FLOW, status: 'build-complete', statusAt: now(), statusBy: 'orchestrator', branch: 'claude/b', attempt: 7,
  steps: steps.map(([id, branch]) => ({ id, text: id, title: id, status: 'completed', branch, statusAt: now() })), ...more });
const run = async (opts) => { const out = await tick(opts); assert.equal(out.error, '', `the store refused nothing (${out.error})`); return out; };

test('the store keeps what ends the ladder: the lander\'s own attempt, the fix count, the stop; a re-send starts again', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  // failing build rules: the failure whose ladder (fix sessions on the PR branch, then the stop) the store has to keep
  const gh = github(r);
  const now = clock(); const store = contractStore([p2(now, [['s1', 'claude/b-s1']])], { now });
  const fixes = [];
  const opts = base(r, gh, store, now, { buildRules: () => ({ ok: false, failing: ['theme'], fixed: [], detail: 'FAIL a.test: expected 1' }), fixSession: (job) => { fixes.push(job); return { exit: 0, session: `fixer-${job.n}` }; } });
  await run(opts);
  let b = store.list[0];
  assert.equal(b.status, 'failed'); assert.equal(b.failedFrom, 'running-ci');
  assert.equal(b.landing.attempt, 1, 'the landing run\'s own count is kept by the store');
  assert.equal(b.attempt, 1, 'and it is the count the store\'s attempt ceiling reads: seven dispatcher retries do not lock the build in failed');
  assert.equal(b.failure.attempt, 1); assert.equal(b.failure.kind, 'rules');
  assert.equal(b.failure.retry, 'fix', 'failing rules go to a fix session on the PR branch');
  now.add(3); await run(opts);
  b = store.list[0];
  assert.deepEqual(b.landing.fixes, { pr: 1, n: 1 }); assert.equal(b.failure.fix.n, 1); assert.equal(b.failure.fix.model, 'fable'); assert.equal(b.failure.fix.session, 'fixer-1');
  now.add(61); await run(opts);
  b = store.list[0];
  assert.equal(b.failure.kind, 'fix-timeout'); assert.equal(b.failure.of.kind, 'rules'); assert.equal(b.failure.of.log, 'FAIL a.test: expected 1');
  // fix-rule@1: the one fix session did not get it through: the build stops, and the store keeps the stop
  assert.equal(b.status, 'failed'); assert.equal(b.failure.retry, 'hold'); assert.equal(b.failure.needsBrett, true);
  assert.equal(b.failure.stopped, 'the fix failed (one try): 1 fix session did not get it through'); assert.equal(b.failure.resume, 'fix'); assert.equal(b.landing.attempt, 2);
  assert.ok(L.isHeld(b), 'read back from the store, the build is still stopped'); assert.ok(isFixStop(b), 'and it is the stop that holds the line');
  for (let i = 0; i < 4; i++) { now.add(90); const out = await run(opts); assert.equal(out.lineHeld.build, 'b'); }
  assert.equal(fixes.length, 1, 'stopped stays stopped across ticks: no second fix session'); assert.equal(store.list[0].landing.attempt, 2);
  const re = store.write('b', L.releaseHold(store.list[0], { at: now(), by: 'Brett' }));
  assert.ok(re.ok, re.why);
  b = store.list[0];
  assert.equal(b.status, 'running-ci'); assert.equal(b.failure, undefined); assert.equal(b.landing?.attempt ?? 0, 0); assert.equal(b.landing?.fixes, undefined);
  assert.equal(b.statusLog.at(-1).reset, true, 'the re-send is a marked reset, with its reason'); assert.match(b.statusLog.at(-1).why, /re-sent by Brett/);
  now.add(1); await run(opts); now.add(3); await run(opts); // failing again: attempt 1, fix session 1
  assert.equal(fixes.length, 2); assert.equal(fixes[1].n, 1); assert.equal(fixes[1].log, 'FAIL a.test: expected 1');
});

test('at the store\'s attempt ceiling a stopped build still gets out: by a re-send, and by a hand merge', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const gh = github(r);
  const now = clock(); const store = contractStore([p2(now, [['s1', 'claude/b-s1']])], { now });
  // build rules that fail and a fix session that never starts: the ladder runs to its top, attempt 5 of 5
  const opts = base(r, gh, store, now, { cfg: L.normConfig({ flakyReruns: 0, fixStartTries: 1 }), buildRules: () => ({ ok: false, failing: ['theme'], fixed: [], detail: 'FAIL a.test: expected 1' }), fixSession: () => ({ exit: 3, why: 'no account can take it' }) });
  for (let i = 0; i < 30 && !L.isHeld(store.list[0]); i++) { await run(opts); now.add(31); }
  let b = store.list[0];
  assert.ok(L.isHeld(b)); assert.equal(b.failure.stopped, 'attempt 5 of 5'); assert.equal(b.attempt, P2.MAX_ATTEMPTS, 'the build sits at the contract\'s ceiling');
  assert.equal(P2.checkTransition(b, 'running-ci').ok, false, 'the store lets nothing out of failed here without a reset');
  const re = store.write('b', L.releaseHold(b, { at: now(), by: 'Brett' }));
  assert.ok(re.ok, re.why);
  assert.equal(store.list[0].status, 'running-ci'); assert.equal(store.list[0].attempt, 1);
  // to the top again, then Brett merges the PR by hand: the lander records it and the build leaves failed
  for (let i = 0; i < 30 && !L.isHeld(store.list[0]); i++) { await run(opts); now.add(31); }
  assert.equal(store.list[0].attempt, P2.MAX_ATTEMPTS);
  gh.mergeByHand(1); now.add(1);
  await run(opts);
  b = store.list[0];
  assert.equal(b.status, 'landed'); assert.deepEqual(b.landing.merged, [1]);
  assert.ok(b.statusLog.some((l) => l.reset === true && /merged by hand/.test(l.why)), 'the way out of failed is a reset with its reason');
});

test('the store lets a hand merge through: recorded from running-ci, landed with what GitHub says about its CI', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  let state = 'running'; const gh = github(r, () => state);
  const now = clock(); const store = contractStore([p2(now, [['s1', 'claude/b-s1']])], { now });
  const opts = base(r, gh, store, now);
  await run(opts);
  assert.equal(store.list[0].status, 'running-ci');
  const pr = gh.mergeByHand(1); state = 'failure'; now.add(1);
  await run(opts);
  let b = store.list[0];
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'hand-merge'); assert.equal(b.failure.needsBrett, true);
  assert.deepEqual(b.landing.lastMerge, { pr: 1, sha: pr.merge_commit_sha, head: pr.head.sha, at: pr.merged_at, byHand: true, ci: 'failure', by: '' });
  assert.notEqual(b.status, 'landed', 'red CI on a hand merge is never "landed": the done guard would refuse it, and the lander does not ask');
  state = 'success'; now.add(1);
  await run(opts);
  b = store.list[0];
  assert.equal(b.status, 'landed'); assert.equal(b.landed.sha, pr.merge_commit_sha); assert.equal(b.landed.ci, 'success'); assert.equal(b.landing.lastMerge.ci, 'success');
});

test('the store lets a landing run go on from a closed PR to a reopened one, and merge a green head as it is after main moved', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  let state = 'running'; const gh = github(r, () => state);
  const now = clock(); const store = contractStore([p2(now, [['s1', 'claude/b-s1']])], { now });
  const opts = base(r, gh, store, now);
  await run(opts);
  // closed by hand, then reopened
  gh.prs.get(1).state = 'closed'; now.add(1); await run(opts);
  assert.equal(store.list[0].failure.kind, 'pr-closed'); assert.ok(L.isHeld(store.list[0]));
  gh.prs.get(1).state = 'open'; now.add(1); await run(opts);
  let b = store.list[0];
  assert.equal(b.status, 'running-ci'); assert.equal(b.failure, undefined);
  // CI green was recorded on this head; the tick died before the merge; main moved meanwhile
  const green = sh(r.work, 'rev-parse', 'origin/lander/b');
  assert.ok(store.write('b', { status: 'merging-main', landing: { green: { head: green, at: now() } } }).ok);
  assert.deepEqual(store.list[0].landing.green, { head: green, at: now() }, 'the green head is kept by the store');
  const moved = pushMain(r, { 'other.txt': 'o\n' });
  state = 'success'; now.add(1);
  await run(opts);
  b = store.list[0];
  assert.equal(b.status, 'landed'); assert.equal(b.landing.lastMerge.head, green, 'merged as it is, on the head CI went green on');
  assert.ok(!holds(r, b.landing.lastMerge.head, moved), 'main was not pulled into the PR');
  assert.deepEqual(statuses(b).slice(-2), ['merging-main', 'landed']);
  assert.ok(onMain(r, 'a.txt'));
});

test('the store keeps rules that could not run as an error with its try count: the gate stays closed across ticks', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const gh = github(r); const now = clock(); const store = contractStore([p2(now, [['s1', 'claude/b-s1']])], { now });
  const opts = base(r, gh, store, now, { buildRules: () => ({ error: 'the rules runner printed no JSON (exit 1)', tail: 'TypeError: x' }) });
  await run(opts);
  let b = store.list[0];
  assert.equal(b.landing.rules.error, 'the rules runner printed no JSON (exit 1)'); assert.equal(b.landing.rules.tries, 1); assert.equal(b.landing.rules.ok, false);
  now.add(1); await run(opts);
  b = store.list[0];
  assert.equal(b.status, 'failed'); assert.equal(b.failure.kind, 'infra'); assert.match(b.failure.why, /Last lines: TypeError: x/);
  assert.equal(gh.calls.filter((c) => c.startsWith('PUT')).length, 0);
  // the one allowed skip still lands, and says why it skipped
  const r2 = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const gh2 = github(r2); const store2 = contractStore([p2(now, [['s1', 'claude/b-s1']])], { now });
  const out = await run(base(r2, gh2, store2, now, { buildRules: () => ({ skipped: 'no build-rules provider installed' }) }));
  assert.equal(store2.list[0].status, 'landed'); assert.ok(out.actions.some((a) => a.includes('build rules skipped: no build-rules provider installed')));
});

test('the merge line and the store\'s contract: a store that does not name `mergeLine` is never written to for it; one that does keeps it', async () => {
  const kept = keepsMergeLine(core);
  assert.equal(typeof kept, 'boolean', 'the store\'s own normalizer answers the question');
  assert.equal(keepsMergeLine({ normalizeStore: () => { throw new Error('no'); } }), undefined, 'a contract that can\'t be asked: not known');
  const r = repo({ 'claude/a': { 'a.txt': 'a\n' }, 'claude/b2': { 'b.txt': 'b\n' } });
  const gh = github(r, () => 'running'); const now = clock();
  const a = p2(now, [['s1', 'claude/a']], { id: 'a', title: 'Build A' }); now.add(1);
  const b2 = p2(now, [['s1', 'claude/b2']], { id: 'b2', title: 'Build B2' });
  // a store bound to the contract's answer, as makeStore binds it
  const store = contractStore([a, b2], { now }); store.keeps = { mergeLine: kept };
  let lineWrites = 0; const write = store.write; store.write = (id, ch) => { if (ch.mergeLine !== undefined) lineWrites += 1; return write(id, ch); };
  await run(base(r, gh, store, now));
  const waiting = store.list.find((x) => x.id === 'b2');
  // kept = on the build or in its landing record (storedLine); the contract names the build waited for by `buildId`
  if (kept) { const line = L.storedLine(waiting); assert.deepEqual([line?.position, line?.waitingFor?.buildId], [2, 'a'], 'the store keeps each build\'s place and the build it waits for'); }
  else { assert.equal(lineWrites, 0, 'no write is spent on a field the store drops'); assert.equal(L.storedLine(waiting), null); }
  assert.equal(waiting.status, 'build-complete', 'a build waiting in the line is not moved by its place being written');
  assert.ok(memoryStore([]).keeps === undefined, 'the memory store keeps everything: nothing to ask');
});

test('fix-pr@1 through the store\'s own rules: the fix build, the link, the on-fix record and the verdict are kept; red fix and the stop, re-sent, green fix, the original on top', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const show = (head) => { try { return sh(r.work, 'show', `${head}:fix.txt`); } catch { return ''; } };
  const first = sh(r.work, 'rev-parse', 'origin/claude/b-s1');
  // the build's head is red; fix attempt 1 is red on its own run; attempt 2 is green
  const gh = github(r, (head) => [check('tests', head === first || /attempt 1/.test(show(head)) ? 'failure' : 'success', { id: 7 })]); gh.logs[7] = 'FAIL a.test: expected 1';
  const now = clock(); const store = contractStore([p2(now, [['s1', 'claude/b-s1']])], { now });
  const fake = fixSessionFake(r, { list: [] }, { files: (job) => ({ 'fix.txt': `attempt ${job.n}\n` }), finish: false });
  const fixPr = (job) => { const out = fake(job); store.finish(job.fix.id); return out; };
  const opts = base(r, gh, store, now, { fixPr });
  const by = (id) => store.list.find((b) => b.id === id);
  await run(opts);
  let b = by('b'); let f1 = by('fix-b-1');
  assert.equal(b.status, 'failed'); assert.equal(b.failure.retry, 'fix-pr'); assert.equal(b.failedFrom, 'running-ci');
  assert.deepEqual(b.fixPrs.map((l) => [l.build, l.branch, l.attempt, l.state]), [['fix-b-1', 'fix/b-1', 1, 'fix-pending']], 'the store keeps the link');
  assert.equal(b.failure.fix.build, 'fix-b-1'); assert.equal(b.failure.fix.branch, 'fix/b-1'); assert.equal(b.failure.fix.launches, 1); assert.equal(b.failure.fix.session, 'axf-fix-b-1--joey');
  assert.deepEqual(f1.fixFor, { build: 'b', attempt: 1, failedHead: first, failedChecks: ['tests'] }, 'the store keeps fixFor');
  assert.equal(f1.flow, P2.FLOW); assert.ok(P2.isHand(f1), 'a hand build: the dispatcher never starts it'); assert.equal(f1.priority, 'P0'); assert.equal(f1.status, 'build-complete');
  assert.deepEqual(core.validateStore(core.normalizeStore({ builds: store.read() })).errors, []);
  // the red fix: closed and archived, and the original stops (fix-rule@1). The store keeps the stop the line hold reads
  for (let i = 0; i < 10 && !L.isHeld(by('b')); i++) { now.add(3); await run(opts); }
  assert.ok(isFixStop(by('b')), 'read back from the store, it is the stop that holds the line');
  assert.equal(by('b').failure.stopped, 'the fix failed (one try): fix attempt 1 (fix-b-1, PR #2) did not land'); assert.equal(by('b').failure.resume, 'fix-pr');
  now.add(30); assert.equal((await run(opts)).lineHeld.build, 'b'); assert.equal(by('fix-b-2'), undefined, 'no second fix goes out');
  // Brett re-sends it: a marked reset; the new landing run gets its own try: attempt 2, green, landed; then the original on top
  const re = store.write('b', L.releaseHold(by('b'), { at: now(), by: 'Brett' }));
  assert.ok(re.ok, re.why);
  for (let i = 0; i < 30 && by('b').status !== 'landed'; i++) {
    now.add(3); await run(opts);
    const cur = by('b');
    if (cur.status === 'running-ci' && cur.landing?.onFix) {
      assert.equal(cur.landing.onFix.attempt, 2); assert.equal(cur.landing.onFix.failedHead, first); assert.deepEqual(cur.landing.onFix.checks, [], 'every check is read on the merged head'); assert.match(cur.landing.onFix.sha, /^[0-9a-f]{40}$/);
    }
  }
  b = by('b'); f1 = by('fix-b-1'); const f2 = by('fix-b-2');
  assert.equal(b.status, 'landed'); assert.equal(f2.status, 'landed');
  assert.equal(f1.status, 'archived'); assert.equal(f1.failure.retry, 'closed'); assert.equal(f1.failure.kind, 'ci-red');
  assert.deepEqual(b.fixPrs.map((l) => [l.attempt, l.state]), [[1, 'ci-red'], [2, 'fix-landed']]);
  assert.equal(b.landing.lastMerge.verdict, 'fixed-by-pr'); assert.equal(b.landing.lastMerge.fixPr, b.fixPrs[1].pr); assert.deepEqual(b.landing.lastMerge.checks, []);
  assert.equal(b.landing.onFix, undefined, 'cleared with the merge');
  assert.equal(b.landed.ci, 'success'); assert.equal(b.landed.pr, 1);
  assert.ok(b.statusLog.some((l) => l.reset === true && /fix PR #\d+ \(fix-b-2, attempt 2\) is on main/.test(l.why)), 'leaving failed for the landing on top is a marked reset with its reason');
  assert.ok(onMain(r, 'a.txt') && /attempt 2/.test(sh(r.work, 'show', 'origin/main:fix.txt')));
  assert.deepEqual(core.validateStore(core.normalizeStore({ builds: store.read() })).errors, []);
});

