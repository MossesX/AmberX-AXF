// node --test deploy/lander/test/ci-skip.test.mjs — the CI skip gate and the main hold in the lander: real git (a bare
// origin), a fake GitHub, an in-memory builds store, a fake hold and a fake engine. No network, no model, no console.
// Rule 17 (Brett, Dec 7 2026): no rule skips by itself; only Brett's request for one head lands it without CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sh, repo, github, build, clock, onMain, base, one, byId, holds, pushMain, check } from './helpers.mjs';

const { tick } = await import('../run.mjs');
const { memoryStore } = await import('../store.mjs');
const C = await import('../ci-skip.mjs');

/** A main hold that records every call. `o`: blocks(id) → { held, why }, needed(id) → bool, skip() → { ok }. */
function fakeHold(o = {}) {
  const calls = [];
  return {
    calls, on: true,
    tick: async () => { calls.push('tick'); return { ok: true }; },
    blocksLanding: async (id) => { calls.push(`blocks landing ${id}`); return o.blocks?.(id) ?? { held: false, why: '' }; },
    skip: async (id, x) => { calls.push(`skip ${id} --pr ${x.pr} --sha ${x.sha}`); return o.skip?.() ?? { ok: true }; },
    repullNeeded: async (id) => { calls.push(`repull-needed ${id}`); return o.needed?.(id) ?? false; },
    repulled: async (id) => { calls.push(`repulled ${id}`); o.onRepulled?.(id); return { ok: true }; },
  };
}
/** Brett's Skip CI on one head: the record the console's person-only route writes (ci-skip-record@1). */
function request(r, head, { build: id = 'b', by = 'Brett', ...more } = {}) {
  const dir = join(r.dir, 'skips'); mkdirSync(dir, { recursive: true });
  writeFileSync(C.skipFile(dir, id, head), JSON.stringify({ $axf: 'ci-skip-record@1', id: C.skipId(id, head), build: id, rule: 'by-request', verdict: 'skip', decidedBy: by, at: '2026-12-08T10:00:00.000Z', headSha: head, reasons: [`${by} asked for this head to land without CI.`], state: 'ci-skip-requested', ...more }));
}
/**
 * The gate with a fake engine: `answer(input)` → { verdict, rule, reasons }. Records are kept under the test's folder.
 * `asked` (a name, or the record's fields): the request is on the record for whatever head the lander brings.
 */
function gate(r, answer, { asked, ...more } = {}) {
  const seen = [];
  const g = C.makeCiSkip({ s: r.s, env: {}, dir: join(r.dir, 'skips'), settings: C.DEFAULT_SETTINGS, evaluate: (input) => { seen.push(input); return answer(input); }, ...more });
  if (asked) { const decide = g.decide; g.decide = (a) => { request(r, a.head, { build: a.b.id, ...(typeof asked === 'string' ? { by: asked } : asked) }); return decide(a); }; }
  g.seen = seen;
  return g;
}
const records = (r) => { try { return readdirSync(join(r.dir, 'skips')).map((f) => JSON.parse(readFileSync(join(r.dir, 'skips', f), 'utf8'))); } catch { return []; } };
const headOf = (r, branch) => { sh(r.work, 'fetch', '-q', 'origin'); return sh(r.work, 'rev-parse', `origin/${branch}`); };
const two = () => repo({ 'claude/b-s1': { 'src/a.mjs': 'a\n' }, 'claude/b-s2': { 'src/b.mjs': 'b\n' } });
const steps2 = [['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']];

// ------------------------------------------------------------------ 1. the main hold

test('main hold: the hold ticks first, and while it blocks landing nothing lands', async () => {
  const r = two(); const gh = github(r); const now = clock(); const store = memoryStore([build(steps2)], { now });
  let held = true;
  const hold = fakeHold({ blocks: () => (held ? { held: true, why: 'main is red after the CI skip of PR #945' } : { held: false }) });
  const out = await tick(base(r, gh, store, now, { hold, ciSkip: null }));
  assert.equal(hold.calls[0], 'tick', 'the hold\'s tick is the first thing in the run');
  assert.equal(out.held, 'main is red after the CI skip of PR #945');
  assert.match(out.waiting, /main is held: nothing lands until main is green again/);
  assert.equal(store.list[0].status, 'build-complete', 'the build was not touched');
  assert.equal(gh.prs.size, 0, 'no PR was opened'); assert.deepEqual(out.actions, []);
  held = false;
  await tick(base(r, gh, store, now, { hold, ciSkip: null }));
  assert.equal(store.list[0].status, 'landed', 'main is green again: the build lands');
});

test('main hold: only the fix-forward build lands through it', async () => {
  const r = repo({ 'claude/a': { 'a.txt': 'a\n' }, 'claude/fix': { 'fix.txt': 'fix\n' } });
  const gh = github(r); const now = clock();
  const store = memoryStore([one('a', 'claude/a'), one('fix-forward-945', 'claude/fix', { fixForward: true })], { now });
  const hold = fakeHold({ blocks: (id) => (id === 'fix-forward-945' ? { held: false } : { held: true, why: 'main is red' }) });
  const out = await tick(base(r, gh, store, now, { hold, ciSkip: null }));
  assert.equal(out.build, 'fix-forward-945'); assert.equal(out.held, 'main is red');
  assert.equal(byId(store, 'fix-forward-945').status, 'landed'); assert.ok(onMain(r, 'fix.txt'));
  assert.equal(byId(store, 'a').status, 'build-complete', 'every other build waits');
  assert.ok(!onMain(r, 'a.txt'));
});

test('main hold: a PR merged by hand is still recorded while main is held', async () => {
  const r = two(); const gh = github(r, () => 'running'); const now = clock(); const store = memoryStore([build(steps2)], { now });
  await tick(base(r, gh, store, now, { hold: fakeHold(), ciSkip: null })); // PR 1 is open, CI runs
  gh.mergeByHand(1);
  const out = await tick(base(r, gh, store, now, { hold: fakeHold({ blocks: () => ({ held: true, why: 'main is red' }) }), ciSkip: null }));
  assert.deepEqual(store.list[0].landing.merged, [1], 'the hand merge is on the record');
  assert.match(out.waiting, /main is held/);
  assert.notEqual(store.list[0].status, 'landed', 'and nothing more is done while main is held');
});

// ------------------------------------------------------------------ 2. the CI skip

test('CI skip: CI red and Brett asked for this head: merged pinned to the head without CI, the record kept, the hold started', async () => {
  const r = two(); const gh = github(r, () => 'failure'); gh.logs[7] = 'FAIL src/b.mjs: expected 1, got 2';
  const now = clock(); const store = memoryStore([build(steps2)], { now });
  const hold = fakeHold(); const g = gate(r, () => ({ verdict: 'ask', rule: 'docs-only', reasons: ['Every changed file is docs.'] }), { asked: 'Brett' });
  const out = await tick(base(r, gh, store, now, { hold, ciSkip: g }));
  assert.equal(out.error, '');
  const b = store.list[0];
  assert.equal(b.status, 'landed'); assert.ok(onMain(r, 'src/a.mjs') && onMain(r, 'src/b.mjs'));
  assert.equal(gh.calls.filter((c) => c.startsWith('PUT')).length, 1, 'one merge (the fake GitHub checks it is pinned to the head)');
  assert.ok(!gh.calls.some((c) => /rerun-failed-jobs|dispatches/.test(c)), 'no re-run: CI was not waited for');
  assert.equal(b.landing.lastMerge.ciSkipped, true); assert.equal(b.landing.lastMerge.ciSkipRule, 'docs-only');
  assert.equal(b.landing.ciSkip.state, 'landed'); assert.equal(b.landing.ciSkip.holdStarted, true);
  assert.deepEqual(hold.calls.filter((c) => c.startsWith('skip')), [`skip b --pr 1 --sha ${b.landing.lastMerge.sha}`], 'main-hold skip <build> --pr --sha, once, after the merge');
  const [rec] = records(r);
  assert.equal(rec.$axf, 'ci-skip-record@1'); assert.equal(rec.build, 'b'); assert.equal(rec.pr, 1); assert.equal(rec.rule, 'docs-only');
  assert.equal(rec.verdict, 'skip'); assert.equal(rec.decidedBy, 'Brett'); assert.equal(rec.headSha, b.landing.lastMerge.head); assert.equal(b.landing.ciSkip.by, 'Brett');
  assert.match(rec.reasons[0], /^Brett asked for [0-9a-f]{9} to land without CI\.$/); assert.equal(rec.reasons[1], 'Every changed file is docs.');
  assert.equal(rec.mergeSha, b.landing.lastMerge.sha); assert.equal(rec.state, 'landed'); assert.ok(rec.mainSha && rec.at && rec.landedAt);
  // what the engine was given
  const [input] = g.seen;
  assert.deepEqual(input.build.steps.map((s) => s.id), ['s1', 's2']); assert.equal(input.build.pr, 1); assert.equal(input.build.headSha, rec.headSha);
  assert.deepEqual([...input.changedFiles].sort(), ['src/a.mjs', 'src/b.mjs']);
  assert.deepEqual(input.stepFiles, { s1: ['src/a.mjs'], s2: ['src/b.mjs'] });
  assert.deepEqual(input.settings, C.DEFAULT_SETTINGS);
  const red = input.ciRuns.find((x) => x.step === '');
  assert.equal(red.conclusion, 'failure'); assert.deepEqual(red.failures, [{ check: 'tests', file: 'src/b.mjs' }]);
  assert.deepEqual(input.ciRuns.filter((x) => x.attributed).map((x) => [x.step, x.conclusion]), [['s1', 'success'], ['s2', 'failure']], 'the one PR run, read per step');
});

test('CI skip: CI still pending and Brett asked for this head: merged without waiting; no rule needs to match', async () => {
  const r = two(); const gh = github(r, () => 'running'); const now = clock(); const store = memoryStore([build(steps2)], { now });
  const hold = fakeHold();
  await tick(base(r, gh, store, now, { hold, ciSkip: gate(r, () => ({ verdict: 'no', rule: '', reasons: ['docs-only: 2 changed files are code.'] }), { asked: 'Brett' }) }));
  assert.equal(store.list[0].status, 'landed');
  assert.equal(store.list[0].landing.lastMerge.ciSkipRule, 'by-request');
  assert.equal(hold.calls.filter((c) => c.startsWith('skip')).length, 1);
  assert.deepEqual(records(r)[0].reasons.slice(1), ['No CI skip rule matched: it lands on the request alone.']);
});

test('CI skip: a matching rule lands nothing and asks nobody; only a person\'s request for exactly this head does', async () => {
  const r = two(); const gh = github(r, () => 'running');
  const now = clock(); const store = memoryStore([build(steps2)], { now });
  const hold = fakeHold(); const said = [];
  // the engine would say 'skip' (as a rule set to 'auto' did before Dec 7 2026): it changes nothing
  const g = gate(r, () => ({ verdict: 'skip', rule: 'docs-only', reasons: ['docs'] }));
  const opts = base(r, gh, store, now, { hold, ciSkip: g, say: (ev, text) => said.push([ev, text]) });
  let out = await tick(opts);
  assert.equal(out.waiting, 'CI is running'); assert.equal(out.ciSkip, '', 'no build waits for an answer: nobody is asked');
  assert.ok(!store.list[0].landing?.ciSkip, 'nothing about a skip on the build');
  assert.deepEqual(records(r), [], 'the lander writes no question'); assert.equal(g.seen.length, 0, 'without a request the rules are not even tried');
  assert.equal(said.filter(([ev]) => ev === 'waiting').length, 0);
  const head = headOf(r, gh.prs.get(1).head.ref);
  const waits = async (why) => { now.add(1); await tick(opts); assert.notEqual(store.list[0].status, 'landed', why); assert.ok(!gh.calls.some((c) => c.startsWith('PUT')), why); };

  request(r, head, { headSha: 'f'.repeat(40) }); await waits('a request is for one head only');
  request(r, head, { by: 'rule' }); await waits('a rule signs no skip');
  request(r, head, { by: 'console-token' }); await waits('the console token is not a person');
  request(r, head, { by: '', decidedBy: '', decision: 'approved' }); await waits('an approval nobody signed is no request');
  request(r, head, { verdict: 'ask', decidedBy: '' }); await waits('an open question from before Dec 7 2026 is no request');

  request(r, head);
  now.add(1); out = await tick(opts);
  const b = store.list[0];
  assert.equal(b.status, 'landed'); assert.ok(onMain(r, 'src/b.mjs'));
  assert.equal(b.landing.lastMerge.head, head, 'merged pinned to the head the request is for');
  assert.equal(b.landing.ciSkip.by, 'Brett');
  assert.deepEqual(hold.calls.filter((c) => c.startsWith('skip')), [`skip b --pr 1 --sha ${b.landing.lastMerge.sha}`]);
  const [rec] = records(r);
  assert.equal(rec.verdict, 'skip'); assert.equal(rec.decidedBy, 'Brett'); assert.equal(rec.rule, 'docs-only', 'the rule it matched is written beside the request'); assert.equal(rec.state, 'landed');
});

test('CI skip: an approval given through the console\'s decide route (decision: approved, by a person) counts as the request', async () => {
  const r = two(); const gh = github(r, () => 'failure'); const now = clock(); const store = memoryStore([build(steps2)], { now });
  const hold = fakeHold();
  await tick(base(r, gh, store, now, { hold, ciSkip: gate(r, () => ({ verdict: 'ask', rule: 'last-step-only-failure', reasons: ['last step'] }), { asked: { verdict: 'ask', decidedBy: '', decision: { decision: 'approved', by: 'Brett' } } }) }));
  assert.equal(store.list[0].status, 'landed'); assert.equal(store.list[0].landing.ciSkip.by, 'Brett');
  assert.equal(records(r)[0].decision.decision, 'approved', 'the answer stays on the record');
});

test('CI skip: no request on a pending head leaves CI running; green CI lands it the usual way, with no hold', async () => {
  const r = two(); let ci = 'running'; const gh = github(r, () => ci); const now = clock(); const store = memoryStore([build(steps2)], { now });
  const hold = fakeHold();
  const opts = base(r, gh, store, now, { hold, ciSkip: gate(r, () => ({ verdict: 'ask', rule: 'docs-only', reasons: ['docs'] })) });
  const out = await tick(opts);
  assert.equal(out.waiting, 'CI is running'); assert.equal(out.ciSkip, '');
  assert.deepEqual(records(r), []);
  ci = 'success';
  await tick(opts);
  const b = store.list[0];
  assert.equal(b.status, 'landed'); assert.ok(!b.landing.lastMerge.ciSkipped);
  assert.equal(hold.calls.filter((c) => c.startsWith('skip')).length, 0, 'CI passed: nothing was skipped, main is not held');
});

test('CI skip: a refused skip, and a red build nobody asked about, go the usual way (CI red is a failure)', async () => {
  for (const mode of ['refused', 'not-asked']) {
    const r = two(); const gh = github(r, () => 'failure'); const now = clock(); const store = memoryStore([build(steps2)], { now });
    const hold = fakeHold();
    const g = gate(r, () => ({ verdict: 'ask', rule: 'docs-only', reasons: ['docs'] }), mode === 'refused' ? { asked: { verdict: 'no', decision: 'declined' } } : {});
    await tick(base(r, gh, store, now, { hold, ciSkip: g }));
    if (mode === 'not-asked') assert.deepEqual(records(r), [], 'a rule that matches writes nothing and holds nothing');
    else assert.equal(records(r)[0].verdict, 'no', 'the refusal stays as it was written');
    const b = store.list[0];
    assert.equal(b.status, 'failed', mode); assert.equal(b.failure.kind, 'ci-red'); assert.equal(b.failure.retry, 'fix-pr', 'a real red goes out as its own fix PR off main, never a re-run');
    assert.equal(hold.calls.filter((c) => c.startsWith('skip')).length, 0);
  }
});

test('CI skip: a hold that does not start after the skip is tried twice and said out loud', async () => {
  const r = two(); const gh = github(r, () => 'failure'); const now = clock(); const store = memoryStore([build(steps2)], { now });
  const hold = fakeHold({ skip: () => ({ ok: false, why: 'exit 1' }) }); const said = [];
  await tick(base(r, gh, store, now, { hold, ciSkip: gate(r, () => ({ verdict: 'ask', rule: 'docs-only', reasons: ['docs'] }), { asked: 'Brett' }), say: (ev, text) => said.push([ev, text]) }));
  const b = store.list[0];
  assert.equal(b.status, 'landed'); assert.equal(b.landing.ciSkip.holdStarted, false);
  assert.equal(hold.calls.filter((c) => c.startsWith('skip')).length, 2);
  assert.ok(said.some(([ev, text]) => ev === 'failed' && /main hold did not start/.test(text) && /main-hold\.mjs skip b --pr 1 --sha/.test(text)));
});

test('CI skip: without the engine in the checkout nothing changes (CI decides)', async () => {
  const r = two(); const gh = github(r, () => 'failure'); const now = clock(); const store = memoryStore([build(steps2)], { now });
  await tick(base(r, gh, store, now)); // the default gate and hold: neither file is in the test checkout
  assert.equal(store.list[0].status, 'failed'); assert.equal(store.list[0].failure.kind, 'ci-red');
});

// ------------------------------------------------------------------ 3. the re-pull

test('re-pull: a build that owes one gets main merged into its landing branch before anything else, and is marked', async () => {
  const r = two(); let ci = 'running'; const gh = github(r, () => ci); const now = clock(); const store = memoryStore([build(steps2)], { now });
  let owed = false;
  const hold = fakeHold({ needed: () => owed, onRepulled: () => { owed = false; } });
  const opts = base(r, gh, store, now, { hold, ciSkip: null });
  await tick(opts); // PR 1 is open on lander/b, CI runs
  const before = headOf(r, 'lander/b');
  assert.equal(store.list[0].status, 'running-ci');
  const patched = pushMain(r, { 'patch.txt': 'main is green again\n' }, 'fix forward');
  owed = true; ci = 'success'; // main was patched: every open build re-pulls
  const out = await tick(opts);
  const b = store.list[0];
  const after = b.landing.repulled.sha;
  assert.notEqual(after, before, 'a new head'); assert.ok(holds(r, after, patched), 'with patched main in it');
  assert.equal(b.landing.repulled.main, patched);
  assert.deepEqual(hold.calls.filter((c) => c.startsWith('repulled')), ['repulled b'], 'marked repulled, once');
  const i = out.actions.findIndex((a) => /re-pull owed/.test(a));
  assert.equal(i, 0, 'before anything else');
  assert.equal(b.status, 'landed', 'and it lands on the new head'); assert.equal(b.landing.lastMerge.head, after);
});

test('re-pull: a build that already has its own PR is not tried as it is while it owes a re-pull', async () => {
  const r = repo({ 'claude/own': { 'own.txt': 'own\n' } }); const gh = github(r); const now = clock();
  const pr = await gh('POST', '/repos/o/r/pulls', { head: 'claude/own', title: 'own', body: '' });
  const store = memoryStore([one('own', 'claude/own')], { now });
  const patched = pushMain(r, { 'patch.txt': 'patched\n' }, 'fix forward');
  let owed = true;
  const hold = fakeHold({ needed: () => owed, onRepulled: () => { owed = false; } });
  await tick(base(r, gh, store, now, { hold, ciSkip: null }));
  const b = store.list[0];
  assert.equal(b.status, 'landed'); assert.equal(gh.prs.size, 1); assert.equal(pr.number, 1);
  assert.ok(holds(r, b.landing.lastMerge.head, patched), 'the head that merged holds patched main');
  assert.deepEqual(hold.calls.filter((c) => c.startsWith('repulled')), ['repulled own']);
});

test('re-pull: nothing is pulled for a build that owes none', async () => {
  const r = repo({ 'claude/own': { 'own.txt': 'own\n' } }); const gh = github(r); const now = clock();
  await gh('POST', '/repos/o/r/pulls', { head: 'claude/own', title: 'own', body: '' });
  const store = memoryStore([one('own', 'claude/own')], { now });
  pushMain(r, { 'other.txt': 'other\n' });
  const head = headOf(r, 'claude/own');
  const hold = fakeHold();
  await tick(base(r, gh, store, now, { hold, ciSkip: null }));
  assert.equal(store.list[0].landing.lastMerge.head, head, 'merged as it is (the merge rule)');
  assert.equal(hold.calls.filter((c) => c.startsWith('repulled')).length, 0);
});

// ------------------------------------------------------------------ the seam's own pieces

test('settings: the rule set\'s ciSkip section, read defensively (default: both rules on; no setting lets a rule skip by itself)', () => {
  assert.deepEqual(C.ciSkipSettings(undefined), C.DEFAULT_SETTINGS);
  assert.deepEqual(C.ciSkipSettings({ rules: 'x', enabled: 'yes' }), C.DEFAULT_SETTINGS);
  assert.deepEqual(C.ciSkipSettings({ enabled: false, rules: { 'docs-only': { decide: 'auto' }, 'last-step-only-failure': { decide: 'never', on: false }, extra: {} } }), {
    enabled: false, rules: { 'docs-only': { on: true, decide: 'ask' }, 'last-step-only-failure': { on: false, decide: 'ask' }, extra: { on: true, decide: 'ask' } },
  });
  const r = repo({});
  assert.deepEqual(C.readCiSkipSettings(r.s, { env: {} }), C.DEFAULT_SETTINGS, 'no rule set file');
  const f = C.gateRulesFile(r.s, {}); mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, JSON.stringify({ $axf: 'gate-rule-set@1', rules: [], ciSkip: { enabled: true, rules: { 'docs-only': { decide: 'auto' } }, holdMainUntilGreen: true } }));
  assert.equal(C.readCiSkipSettings(r.s, { env: {} }).rules['docs-only'].decide, 'ask', 'an auto saved before Dec 7 2026 reads as ask');
  writeFileSync(f, '{ not json');
  assert.deepEqual(C.readCiSkipSettings(r.s, { env: {} }), C.DEFAULT_SETTINGS, 'a file that cannot be read');
});

test('decisions: only what a person signed, for exactly this head, counts', () => {
  const head = 'a'.repeat(40);
  assert.equal(C.decisionOf({ headSha: head, verdict: 'ask' }, head), '');
  assert.equal(C.decisionOf({ headSha: head, verdict: 'ask', decision: 'approved' }, head), '', 'an approval nobody signed');
  assert.equal(C.decisionOf({ headSha: head, verdict: 'ask', decision: { decision: 'approved', by: 'Brett' } }, head), 'approved');
  assert.equal(C.decisionOf({ headSha: head, verdict: 'ask', decision: { decision: 'approved', by: 'console-token' } }, head), '', 'the console token is not a person');
  assert.equal(C.decisionOf({ headSha: head, verdict: 'ask', decision: { decision: 'declined', by: 'Brett' } }, head), 'declined');
  assert.equal(C.decisionOf({ headSha: head, verdict: 'skip', decidedBy: 'Brett' }, head), 'approved', 'a request: the record the Skip CI route writes');
  assert.equal(C.decisionOf({ headSha: head, verdict: 'no', decidedBy: 'Brett' }, head), 'declined');
  for (const by of ['rule', 'lander', 'Rule', 'session', 'agent', '']) assert.equal(C.decisionOf({ headSha: head, verdict: 'skip', decidedBy: by }, head), '', `"${by}" signs no skip`);
  assert.equal(C.decisionOf({ headSha: 'b'.repeat(40), verdict: 'skip', decidedBy: 'Brett' }, head), '');
  assert.equal(C.decisionOf(null, head), ''); assert.equal(C.decisionOf({ decision: 'approved', decidedBy: 'Brett' }, ''), '');
});

test('inputs: a failure no changed file can be tied to leaves the steps unread; renames give both paths', async () => {
  const r = repo({ 'claude/b-s1': { 'src/a.mjs': 'a\n' }, 'claude/b-s2': { 'docs/b.md': 'b\n' } });
  const { makeGit } = await import('../git.mjs');
  const git = makeGit(r.work);
  sh(r.work, 'checkout', '-q', '-B', 'lander/b', 'origin/claude/b-s1'); sh(r.work, 'merge', '-q', '--no-edit', 'origin/claude/b-s2');
  sh(r.work, 'mv', 'base.txt', 'base-renamed.txt'); sh(r.work, 'commit', '-q', '-m', 'rename');
  sh(r.work, 'push', '-q', 'origin', 'HEAD:lander/b'); sh(r.work, 'checkout', '-q', '--detach', 'origin/main'); sh(r.work, 'fetch', '-q', 'origin');
  const b = build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']]);
  const runs = [check('tests', 'failure', { id: 7 }), check('lint', 'success', { id: 8 }), check('other app', 'failure', { id: 9, app: { slug: 'some-bot' } })];
  const args = { s: r.s, git, b, pr: 3, branch: 'lander/b', head: headOf(r, 'lander/b'), steps: b.steps, runs };
  const blind = await C.gatherInputs({ ...args, logOf: async () => 'something broke, no path in sight' });
  assert.deepEqual([...blind.changedFiles].sort(), ['base-renamed.txt', 'base.txt', 'docs/b.md', 'src/a.mjs']);
  assert.deepEqual(blind.ciRuns.map((x) => x.name), ['tests', 'lint'], 'another app\'s check is not CI; no per-step rows without a traced failure');
  assert.deepEqual(blind.ciRuns[0].failures, []);
  const traced = await C.gatherInputs({ ...args, logOf: async (ids) => (ids[0] === 7 ? 'FAIL docs/b.md:3 broken link' : '') });
  assert.deepEqual(traced.ciRuns.filter((x) => x.attributed).map((x) => [x.step, x.conclusion]), [['s1', 'success'], ['s2', 'failure']]);
  // the builds store's own list of a step's files wins over git
  const stored = await C.gatherInputs({ ...args, b: { ...b, steps: [{ ...b.steps[0], files: ['src'] }, b.steps[1]] }, steps: [{ ...b.steps[0], files: ['src'] }, b.steps[1]], logOf: async () => '' });
  assert.deepEqual(stored.stepFiles.s1, ['src']);
});

test('the real engine, when the checkout has it: a docs-only build never skips by itself; asked for, it lands and the record names the rule', async (t) => {
  const engine = await C.loadEngine(join(import.meta.dirname, '../../..'));
  if (!engine) return t.skip('framework/core/ci-skip.mjs lands with a parallel step');
  for (const asked of [false, true]) {
    const r = repo({ 'claude/d': { 'docs/guide.md': 'guide\n' } }); const gh = github(r, () => 'failure'); const now = clock();
    const store = memoryStore([one('d', 'claude/d')], { now });
    const g = C.makeCiSkip({ s: r.s, env: {}, dir: join(r.dir, 'skips'), settings: C.DEFAULT_SETTINGS, evaluate: engine.evaluateCiSkip });
    if (asked) { const decide = g.decide; g.decide = (a) => { request(r, a.head, { build: 'd' }); return decide(a); }; }
    const out = await tick(base(r, gh, store, now, { hold: fakeHold(), ciSkip: g }));
    assert.equal(out.ciSkip, asked ? 'ci-skip' : '');
    if (asked) { assert.equal(store.list[0].status, 'landed'); assert.equal(records(r)[0].rule, 'docs-only'); assert.equal(records(r)[0].decidedBy, 'Brett'); }
    else { assert.equal(store.list[0].status, 'failed'); assert.deepEqual(records(r), []); }
  }
});

test('the hold\'s driver: exit codes and answers are read as the driver documents them', async () => {
  assert.deepEqual(C.readBlocks({ status: 4, stdout: 'held: main is red after a CI skip\n' }), { held: true, why: 'held: main is red after a CI skip' });
  assert.deepEqual(C.readBlocks({ status: 4, stdout: '{"held":true,"reason":"main is red"}' }), { held: true, why: 'main is red' });
  assert.deepEqual(C.readBlocks({ status: 0, stdout: 'free' }), { held: false, why: '' });
  assert.equal(C.readBlocks({ status: 1, stderr: 'boom' }).held, false); assert.equal(C.readBlocks({ status: 1, stderr: 'boom' }).error, 'boom');
  assert.equal(C.readRepullNeeded({ status: 0, stdout: '{"needed":true}' }), true);
  assert.equal(C.readRepullNeeded({ status: 0, stdout: '{"needed":false}' }), false);
  assert.equal(C.readRepullNeeded({ status: 0, stdout: 'true\n' }), true);
  assert.equal(C.readRepullNeeded({ status: 4, stdout: '' }), true); assert.equal(C.readRepullNeeded({ status: 0, stdout: '' }), false);

  const r = repo({});
  assert.equal(C.defaultHold(r.s, { env: {} }), C.NO_HOLD, 'no driver in the checkout: no hold');
  // a stand-in driver that logs its arguments and answers by exit code
  mkdirSync(join(r.work, 'framework/cli'), { recursive: true });
  const logFile = join(r.dir, 'hold.log');
  writeFileSync(join(r.work, 'framework/cli/main-hold.mjs'), `import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2); appendFileSync(${JSON.stringify(logFile)}, a.join(' ') + '\\n');
if (a[0] === 'blocks') { console.log(JSON.stringify({ held: a[3] !== 'fix', reason: 'main is red' })); process.exit(a[3] === 'fix' ? 0 : 4); }
if (a[0] === 'repull-needed') console.log(JSON.stringify({ needed: a[1] === 'b' }));
`);
  assert.equal(C.defaultHold(r.s, { env: { AXF_LANDER_MAIN_HOLD: 'off' } }), C.NO_HOLD);
  const hold = C.defaultHold(r.s, { env: {} });
  assert.deepEqual(await hold.tick(), { ok: true });
  assert.deepEqual(await hold.blocksLanding('b'), { held: true, why: 'main is red' });
  assert.deepEqual(await hold.blocksLanding('fix'), { held: false, why: '' });
  assert.equal(await hold.repullNeeded('b'), true); assert.equal(await hold.repullNeeded('c'), false);
  assert.deepEqual(await hold.skip('b', { pr: 945, sha: 'abc1234' }), { ok: true });
  assert.deepEqual(await hold.repulled('b'), { ok: true });
  assert.ok(existsSync(logFile));
  assert.deepEqual(readFileSync(logFile, 'utf8').trim().split('\n'), ['tick --json', 'blocks landing --build b --json', 'blocks landing --build fix --json', 'repull-needed b --json', 'repull-needed c --json', 'skip b --pr 945 --sha abc1234 --json', 'repulled b --json']);
});
