#!/usr/bin/env node
/* axf-check@1 {"id":"main-hold","command":"node framework/spec/check-main-hold.mjs","applies":["framework/core/main-hold.mjs","framework/spec/fixtures/main-hold.json","framework/spec/MAIN-HOLD.md","framework/spec/check-main-hold.mjs"],"rules":[{"text":"After a CI skip nothing builds or lands until main is green; a red main gets one Fable fix-forward at a time up to the attempt cap (the fix-forward itself is exempt from the hold).","pattern":"framework/core/main-hold.mjs"},{"text":"Once main is patched every open build owes a re-pull before the hold clears.","pattern":"framework/core/main-hold.mjs"}],"generates":[{"command":"node framework/spec/check-main-hold.mjs --write","outputs":["framework/spec/fixtures/main-hold.json"]}]} */
/**
 * main-hold@1 checks (framework/spec/MAIN-HOLD.md): the hold a CI skip starts, what CI on main does to it, the Fable
 * fix-forward (wanted, started, ended, the attempt cap), the two gates (building, landing; the fix-forward exempt) and
 * the re-pull every open build owes once main is patched. Golden cases live in fixtures/main-hold.json.
 *   node framework/spec/check-main-hold.mjs            compare the engine with the fixture
 *   node framework/spec/check-main-hold.mjs --write    regenerate the fixture's `out` blocks from the engine
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures/main-hold.json');
const WRITE = process.argv.includes('--write');

const MH = await import('../core/main-hold.mjs');

let n = 0; let failed = 0;
const ok = (cond, what) => { n++; if (!cond) { failed++; console.error(`FAIL ${what}`); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'));
eq(fixture.$axf, 'main-hold@1', 'fixture schema');
const AT = fixture.at;
const frozen = (o) => { if (o && typeof o === 'object') { Object.freeze(o); Object.values(o).forEach(frozen); } return o; };
const copy = (o) => JSON.parse(JSON.stringify(o));

// ---------------- the vocabulary
eq(MH.SCHEMA, 'main-hold@1', 'schema id');
eq(MH.STATES, ['clear', 'watching', 'red', 'fixing', 'patched'], 'the five states');
eq(MH.HOLDING, ['watching', 'red', 'fixing'], 'the states that hold');
eq(MH.DEFAULTS.fixModel, 'Fable', 'the fix-forward runs on Fable');
eq(Object.keys(MH.initial()), ['$axf', 'state', 'since', 'skip', 'redSha', 'fix', 'patchedSha', 'repull'], 'record fields');
eq(MH.validate(MH.initial()), { ok: true, errors: [] }, 'the initial record is valid');
eq(MH.norm(null), MH.initial(), 'nothing normalises to the initial record');
eq(['success', 'failure', 'timed_out', 'cancelled', 'skipped', '', undefined].map(MH.verdictOf), ['green', 'red', 'red', '', '', '', ''], 'verdicts: cancelled and skipped are no verdict');

// what every record the engine returns must satisfy
const answers = (s, policy) => ({
  blocksBuilding: MH.blocksBuilding(s), blocksLanding: MH.blocksLanding(s),
  wantsFixForward: MH.wantsFixForward(s, policy), needsHand: MH.needsHand(s, policy), says: MH.describe(s),
});
const sound = (s, what) => {
  const v = MH.validate(s);
  ok(v.ok, `${what}: valid record (${v.errors.join('; ')})`);
  eq(MH.norm(s), s, `${what}: already normalised`);
  eq(MH.blocksBuilding(s), MH.HOLDING.includes(s.state), `${what}: building is blocked exactly while holding`);
  eq(MH.blocksLanding(s), MH.HOLDING.includes(s.state), `${what}: landing is blocked exactly while holding`);
  ok(!MH.blocksBuilding(s, { id: 'fx', fixForward: true }) && !MH.blocksLanding(s, { id: 'fx', fixForward: true }), `${what}: the fix-forward build is never blocked`);
  ok(!MH.wantsFixForward(s) || s.state === 'red', `${what}: a fix-forward is only wanted while red`);
  ok(!(MH.wantsFixForward(s) && MH.needsHand(s)), `${what}: never both another session and a hand`);
  eq(MH.fixForwardPlan(s) !== null, MH.wantsFixForward(s), `${what}: a plan exactly when a fix-forward is wanted`);
  ok(MH.describe(s).length > 10, `${what}: says what it is in words`);
  const open = { id: 'open-build', status: 'running', branch: 'claude/open-build' };
  for (const [name, g] of [['mayBuild', MH.mayBuild(s, open)], ['mayLand', MH.mayLand(s, open)]]) {
    eq(g.ok, !MH.HOLDING.includes(s.state) && !MH.needsRepull(s, open), `${what}: ${name} follows the hold and the re-pull`);
    eq(g.action, MH.HOLDING.includes(s.state) ? 'wait' : MH.needsRepull(s, open) ? 'repull' : '', `${what}: ${name} names the action`);
    ok(g.ok || g.why.length > 10, `${what}: ${name} says why`);
  }
};

// ---------------- walks: a journal of events replayed through `apply`, the record and its answers after every event
for (const w of fixture.walks) {
  let s = MH.norm(w.from ?? null);
  const got = [];
  w.events.forEach((ev, i) => {
    const before = frozen(copy(s));
    const viaApply = MH.apply(before, ev);
    eq(MH.apply(before, ev), viaApply, `walk ${w.name} #${i + 1}: deterministic`);
    s = viaApply;
    sound(s, `walk ${w.name} #${i + 1} (${ev.type})`);
    got.push({ state: s.state, record: s, ...answers(s, w.policy) });
  });
  const states = got.map((g) => g.state);
  if (WRITE) { w.states = states; w.out = got; } else { eq(states, w.states, `walk ${w.name}: states`); eq(got, w.out, `walk ${w.name}`); }
}

// the named exports and the reducer agree
{
  const skip = { build: 'b1', pr: '#945', mergeSha: 'aaa111' };
  const a = MH.afterSkip(MH.initial(), skip, { at: AT });
  eq(MH.apply(MH.initial(), { type: 'skip', skip, at: AT }), a, 'apply(skip) is afterSkip');
  eq(a.skip, { build: 'b1', pr: '945', mergeSha: 'aaa111' }, 'the skip is recorded, the PR number bare');
  const r = MH.onMainCi(a, { sha: 'aaa111', conclusion: 'failure', at: AT });
  eq(MH.apply(a, { type: 'main-ci', sha: 'aaa111', conclusion: 'failure', at: AT }), r, 'apply(main-ci) is onMainCi');
  const f = MH.onFixStarted(r, 'fix-1', { at: AT });
  eq(MH.apply(r, { type: 'fix-started', session: 'fix-1', at: AT }), f, 'apply(fix-started) is onFixStarted');
  eq(MH.onFixStarted(r, { session: 'fix-1', at: AT }), f, 'onFixStarted takes an id or a record');
  eq(MH.apply(f, { type: 'nope' }), f, 'an unknown event changes nothing');
  eq(MH.afterSkip(MH.initial(), {}, { at: AT }), MH.initial(), 'an empty skip starts no hold');
  eq(MH.onFixStarted(a, 'fix-1', { at: AT }), a, 'a fix session is only taken while red');
  eq(MH.onFixStarted(f, 'fix-2', { at: AT }), f, 'a second fix session is not started while one runs');
  eq(MH.onFixEnded(f, { session: 'other', result: 'failed' }), f, 'an end from another session is ignored');
  eq(MH.onMainCi(a, { sha: 'old000', conclusion: 'success', covers: false, at: AT }), a, 'a green run that does not contain the skip merge proves nothing');
  eq(MH.onMainCi(a, { sha: 'aaa111', conclusion: 'cancelled', at: AT }), a, 'a cancelled run is no verdict');
  ok(MH.isFixForward({ id: 'fx-build' }, { ...f, fix: { ...f.fix, build: 'fx-build' } }) && MH.isFixForward({ session: 'fix-1' }, f), 'the record names the fix-forward by build id or session');
  ok(!MH.isFixForward({ id: 'b2', session: 's2' }, f) && !MH.isFixForward(null, f), 'any other build is not the fix-forward');
  ok(!MH.blocksLanding(f, { session: 'fix-1' }) && MH.blocksLanding(f, { id: 'b2' }), 'while fixing only the fix-forward lands');
}

// every state × every event: the result is always a sound record, and the input is never mutated
{
  const samples = fixture.walks.flatMap((w) => (w.out ?? []).map((o) => o.record));
  const events = [
    { type: 'skip', skip: { build: 'z', pr: '9', mergeSha: 'zzz999' }, at: AT },
    { type: 'main-ci', sha: 'zzz999', conclusion: 'success', at: AT }, { type: 'main-ci', sha: 'zzz999', conclusion: 'failure', at: AT },
    { type: 'main-ci', sha: 'zzz999', conclusion: 'cancelled', at: AT }, { type: 'fix-started', session: 'fix-z', at: AT },
    { type: 'fix-ended', result: 'failed' }, { type: 'fix-ended', result: 'pushed' }, { type: 'repulled', build: 'open-build' }, { type: 'settle', open: [], at: AT },
  ];
  ok(MH.STATES.every((st) => samples.some((s) => s.state === st)), 'the walks reach every state');
  for (const s of samples) for (const ev of events) {
    const what = `${s.state} × ${ev.type}${ev.conclusion ? `:${ev.conclusion}` : ev.result ? `:${ev.result}` : ''}`;
    const next = MH.apply(frozen(copy(s)), ev);
    sound(next, what);
    if (ev.type === 'main-ci' && ev.conclusion === 'failure') eq(next.state === 'red' || next.state === 'fixing', true, `${what}: a red main always holds`);
    if (ev.type === 'main-ci' && ev.conclusion === 'success') ok(!MH.HOLDING.includes(next.state), `${what}: a green main never holds`);
    if (ev.type === 'main-ci' && ev.conclusion === 'cancelled') eq(next, s, `${what}: no verdict, no change`);
    if (ev.type === 'skip') ok(MH.HOLDING.includes(next.state), `${what}: after a skip the hold is on`);
    if (s.repull.requiredSince && ev.type !== 'settle' && !(ev.type === 'main-ci' && ev.conclusion === 'success' && ['red', 'fixing'].includes(s.state))) eq(next.repull.requiredSince, s.repull.requiredSince, `${what}: an owed re-pull is never dropped`);
    if (ev.type === 'settle' && s.state !== 'patched') eq(next, s, `${what}: only a patched main settles`);
  }
}

// ---------------- re-pull: who owes the merge once main is patched
for (const c of fixture.repull) {
  const s = MH.norm(c.in.state);
  const got = { needsRepull: MH.needsRepull(s, c.in.build), mayBuild: MH.mayBuild(s, c.in.build), mayLand: MH.mayLand(s, c.in.build) };
  if (WRITE) c.out = got; else eq(got, c.out, `repull: ${c.name}`);
  const id = typeof c.in.build === 'string' ? c.in.build : c.in.build?.id;
  if (got.needsRepull) {
    const after = MH.markRepulled(s, id);
    ok(!MH.needsRepull(after, c.in.build), `repull: ${c.name}: marked, it no longer owes`);
    eq(MH.markRepulled(after, id), after, `repull: ${c.name}: marking twice records once`);
    ok(MH.mayBuild(after, c.in.build).ok === !MH.blocksBuilding(after, c.in.build), `repull: ${c.name}: after the merge only the hold decides`);
    eq(MH.settle(s, [c.in.build], { at: AT }).state, s.state, `repull: ${c.name}: not settled while it owes`);
  }
}

// ---------------- norm: stored records, older shapes, records that contradict themselves
for (const c of fixture.norm) {
  const got = { record: MH.norm(c.in), valid: MH.validate(c.in).ok };
  if (WRITE) c.out = got; else eq(got, c.out, `norm: ${c.name}`);
  eq(MH.norm(got.record), got.record, `norm: ${c.name}: idempotent`);
  ok(MH.validate(got.record).ok, `norm: ${c.name}: the result is valid`);
}

if (WRITE) { writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 1)}\n`); console.log(`main-hold: fixture written (${fixture.walks.length} walks, ${fixture.repull.length} repull, ${fixture.norm.length} norm cases)`); }
if (failed) { console.error(`main-hold: ${failed}/${n} checks failed`); process.exit(1); }
console.log(`main-hold: ${n}/${n} checks passed`);
