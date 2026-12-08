// node --test deploy/lander/test/ui-hold.test.mjs — the UI Review hold in the lander (gate rule `ui-review`): its switch,
// the states that hold, and a full tick with real git, a fake GitHub, an in-memory store and a fake console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repo, github, build, clock, onMain, base } from './helpers.mjs';

const { tick } = await import('../run.mjs');
const { memoryStore } = await import('../store.mjs');
const U = await import('../ui-hold.mjs');

const fakeHold = () => ({ on: true, tick: async () => ({ ok: true }), blocksLanding: async () => ({ held: false }), skip: async () => ({ ok: true }), repullNeeded: async () => false, repulled: async () => ({ ok: true }) });
const steps2 = [['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']];
const two = () => repo({ 'claude/b-s1': { 'src/a.mjs': 'a\n' }, 'claude/b-s2': { 'src/b.mjs': 'b\n' } });
/** A console that answers ui-review@1 state from `states` (branch → state) and records each query. */
function fakeConsole(states) {
  const asked = [];
  const f = async (url) => {
    const q = new URL(url).searchParams; asked.push({ branch: q.get('branch'), pr: q.get('pr') });
    const st = states[q.get('branch')] ?? 'none';
    if (st === 'down') return { ok: false, json: async () => ({}) };
    return { ok: true, json: async () => ({ $axf: 'ui-review@1', state: st }) };
  };
  f.asked = asked;
  return f;
}
const target = () => ({ base: 'https://console.test', token: 't' });

test('rule: read from the gate rule set; no file or no rule = on, with the default states', () => {
  assert.deepEqual(U.uiReviewRuleFrom(null), { enabled: true, holdOn: ['waiting', 'changes', 'rejected', 'unknown'] });
  assert.equal(U.uiReviewRuleFrom({ rules: [{ id: 'ui-review', enabled: false, settings: { holdOn: ['waiting'] } }] }).enabled, false);
  assert.deepEqual(U.uiReviewRuleFrom({ rules: [{ id: 'ui-review', enabled: true, settings: { holdOn: ['waiting'] } }] }).holdOn, ['waiting']);
  const dir = mkdtempSync(join(tmpdir(), 'axf-ui-hold-')); mkdirSync(join(dir, 'gate'));
  writeFileSync(join(dir, 'gate', 'rules.json'), JSON.stringify({ rules: [{ id: 'ui-review', enabled: false, settings: {} }] }));
  assert.equal(U.readUiReviewRule({ dataDir: join(dir, 'lander') }, { env: { AXF_GATE_DIR: join(dir, 'gate') } }).enabled, false);
  assert.equal(U.readUiReviewRule({ dataDir: join(dir, 'nowhere', 'lander') }, { env: {} }).enabled, true, 'nothing to read = the default rule');
});

test('verdict: on holds waiting, changes, rejected and unknown; off never holds', () => {
  const on = { enabled: true, holdOn: ['waiting', 'changes', 'rejected', 'unknown'] };
  for (const st of ['waiting', 'changes', 'rejected', 'unknown']) assert.equal(U.uiHoldVerdict(on, st).hold, true, st);
  for (const st of ['none', 'approved']) assert.equal(U.uiHoldVerdict(on, st).hold, false, st);
  for (const st of ['waiting', 'unknown', 'rejected']) assert.equal(U.uiHoldVerdict({ ...on, enabled: false }, st).hold, false, st);
  assert.equal(U.uiHoldVerdict({ enabled: true, holdOn: ['waiting'] }, 'unknown').hold, false, 'only the states the rule names hold');
  assert.equal(U.worstState(['approved', 'waiting', 'none']), 'waiting');
  assert.equal(U.worstState(['approved', 'odd']), 'unknown');
  assert.equal(U.worstState([]), 'none');
});

test('check: the PR and every step branch are asked; a console that cannot be read is unknown', async () => {
  const f = fakeConsole({ 'claude/b-s2': 'waiting' });
  const h = U.makeUiHold({ s: {}, consoleTarget: target, fetch: f, env: {}, readRule: () => ({ enabled: true, holdOn: ['waiting', 'unknown'] }) });
  const r = await h.check({ pr: 5, branch: 'lander/b', steps: [{ branch: 'claude/b-s1' }, { branch: 'claude/b-s2' }] });
  assert.equal(r.hold, true); assert.equal(r.state, 'waiting');
  assert.deepEqual(f.asked, [{ branch: 'lander/b', pr: '5' }, { branch: 'claude/b-s1', pr: '' }, { branch: 'claude/b-s2', pr: '' }]);
  const down = U.makeUiHold({ s: {}, consoleTarget: target, fetch: fakeConsole({ 'lander/b': 'down' }), env: {}, readRule: () => U.uiReviewRuleFrom(null) });
  assert.equal((await down.check({ pr: 5, branch: 'lander/b' })).state, 'unknown');
  const off = U.makeUiHold({ s: {}, consoleTarget: target, fetch: fakeConsole({ 'lander/b': 'waiting' }), env: {}, readRule: () => ({ enabled: false, holdOn: [] }) });
  assert.equal((await off.check({ pr: 5, branch: 'lander/b' })).hold, false, 'off: lands without asking');
  assert.equal(U.makeUiHold({ s: {}, consoleTarget: target, env: { AXF_LANDER_UI_HOLD: 'off' } }), null);
});

test('tick: switch on and items waiting = the build waits (no failure); approved = it lands', async () => {
  const r = two(); const gh = github(r); const now = clock(); const store = memoryStore([build(steps2)], { now });
  const states = { 'claude/b-s1': 'waiting' };
  let rule = { enabled: true, holdOn: ['waiting', 'changes', 'rejected', 'unknown'] };
  const uiHold = U.makeUiHold({ s: r.s, consoleTarget: target, fetch: fakeConsole(states), env: {}, readRule: () => rule });
  const out = await tick(base(r, gh, store, now, { hold: fakeHold(), ciSkip: null, uiHold }));
  const b = store.list[0];
  assert.notEqual(b.status, 'landed'); assert.notEqual(b.status, 'failed');
  assert.match(out.waiting, /UI Review/);
  assert.equal(b.landing.uiHold.state, 'waiting');
  assert.ok(!onMain(r, 'src/a.mjs'));
  states['claude/b-s1'] = 'approved';
  await tick(base(r, gh, store, now, { hold: fakeHold(), ciSkip: null, uiHold }));
  assert.equal(store.list[0].status, 'landed'); assert.ok(onMain(r, 'src/a.mjs'));
  assert.equal(store.list[0].landing.uiHold, null);
});

test('tick: switch off = a PR with UI waiting lands without waiting', async () => {
  const r = two(); const gh = github(r); const now = clock(); const store = memoryStore([build(steps2)], { now });
  const uiHold = U.makeUiHold({ s: r.s, consoleTarget: target, fetch: fakeConsole({ 'claude/b-s1': 'waiting' }), env: {}, readRule: () => ({ enabled: false, holdOn: ['waiting'] }) });
  await tick(base(r, gh, store, now, { hold: fakeHold(), ciSkip: null, uiHold }));
  assert.equal(store.list[0].status, 'landed'); assert.ok(onMain(r, 'src/b.mjs'));
});
