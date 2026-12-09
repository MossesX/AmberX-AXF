#!/usr/bin/env node
/**
 * emergency-builds@1 conformance (framework/core/emergency-builds.mjs): what an emergency build is in the store, the
 * 2 emergency slots (never more), the line it holds like a fix build, and the stop and ping of a failed one. A twin
 * replays the fixture.
 *   node framework/spec/check-emergency-builds.mjs           check
 *   node framework/spec/check-emergency-builds.mjs --write   regenerate framework/spec/fixtures/emergency-builds.json from the engine
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from '../core/emergency-builds.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FIX = join(ROOT, 'framework/spec/fixtures/emergency-builds.json');
const AT = '2026-12-08T12:00:00.000Z';
let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };

// ------------------------------------------------------------------ inputs

const step = (id, status, more = {}) => ({ id, status, ...more });
const build = (id, status, more = {}) => ({ id, title: `Build ${id}`, flow: 'pipeline-2', kind: 'build', status, createdAt: '2026-12-08T09:00:00.000Z', steps: [], ...more });
const rush = (id, status, at, more = {}) => build(id, status, { kind: 'emergency', emergency: { at, by: 'Brett' }, ...more });
const T1 = '2026-12-08T10:00:00.000Z'; const T2 = '2026-12-08T10:30:00.000Z'; const T3 = '2026-12-08T11:00:00.000Z';
const stopped = { heldAt: '2026-12-08T11:30:00.000Z', heldBy: E.STOPPED_BY, heldWhy: 'emergency build failed: it failed at building' };

const WORLDS = [
  { name: 'no emergency build', builds: [build('alpha', 'building', { steps: [step('s1', 'building')] }), build('beta', 'split')] },
  { name: 'one emergency build, one step out and one ready', builds: [
    build('alpha', 'building', { steps: [step('s1', 'building')] }), build('beta', 'split'),
    rush('rush', 'building', T1, { steps: [step('s1', 'building'), step('s2', 'ready'), step('s3', 'ready', { dependsOn: ['s1'] })] })] },
  { name: 'four ready steps, two slots', builds: [rush('rush', 'ready', T1, { steps: [step('s1', 'ready'), step('s2', 'ready'), step('s3', 'ready'), step('s4', 'ready')] })] },
  { name: 'two emergency builds share the two slots, oldest first', builds: [
    rush('later', 'ready', T2, { steps: [step('s1', 'ready'), step('s2', 'ready')] }),
    rush('first', 'ready', T1, { steps: [step('s1', 'ready')] }),
    rush('third', 'ready', T3, { steps: [step('s1', 'ready')] })] },
  { name: 'the tag alone, on an older record', builds: [build('old', 'split', { emergency: { at: T1, by: 'Brett' } }), build('beta', 'split')] },
  { name: 'a failed emergency build, not stopped yet', builds: [
    rush('rush', 'failed', T1, { failedFrom: 'building', attempt: 1, steps: [step('s1', 'failed'), step('s2', 'ready')] }), build('beta', 'split')] },
  { name: 'a failed emergency build, stopped', builds: [
    rush('rush', 'failed', T1, { failedFrom: 'building', attempt: 1, pipeline: stopped, steps: [step('s1', 'failed'), step('s2', 'ready')] }), build('beta', 'split')] },
  { name: 'a failed emergency build with a session still out', builds: [
    rush('rush', 'failed', T1, { failedFrom: 'ci', attempt: 2, failure: { reason: 'CI is red' }, steps: [step('s1', 'building')] })] },
  { name: 'the first one failed, the second holds the line', builds: [
    rush('first', 'failed', T1, { failedFrom: 'building', pipeline: stopped }), rush('second', 'pulling-main', T2), build('beta', 'split')] },
  { name: 'an emergency build on hold gives the line up', builds: [
    rush('rush', 'split', T1, { pipeline: { heldAt: T2, heldBy: 'Brett', heldWhy: '' } }), build('beta', 'split')] },
  { name: 'landed and archived emergency builds are over', builds: [rush('done', 'landed', T1), rush('gone', 'archived', T2), build('beta', 'split')] },
  { name: 'three sessions out: over the slots', builds: [rush('rush', 'building', T1, { steps: [step('s1', 'building'), step('s2', 'building'), step('s3', 'sending')] })] },
  { name: 'the live list replaces the count', builds: [rush('rush', 'building', T1, { steps: [step('s1', 'building'), step('s2', 'ready')] })],
    opts: { running: [{ build: 'rush', step: 's1' }, { build: 'rush', step: 's9' }] } },
  { name: 'a lower setting is followed', builds: [rush('rush', 'ready', T1, { steps: [step('s1', 'ready'), step('s2', 'ready')] })], opts: { cap: 1 } },
  { name: 'a higher setting is not', builds: [rush('rush', 'ready', T1, { steps: [step('s1', 'ready'), step('s2', 'ready'), step('s3', 'ready')] })], opts: { cap: 8 } },
  { name: 'the pool switched off', builds: [rush('rush', 'ready', T1, { steps: [step('s1', 'ready')] })], opts: { cap: 0 } },
  { name: 'not a Pipeline 2.0 build', builds: [rush('legacy', 'queued', T1, { flow: '' })] },
];

const CAPS = [undefined, null, '', 2, 1, 0, 3, 8, 64, -1, 1.5, '1', '9', 'two', true, false];

const LINE = (() => {
  const live = rush('rush', 'building', T1); const failed = rush('rush', 'failed', T1, { failedFrom: 'building' });
  const beta = build('beta', 'split');
  return [
    { name: 'the next build waits behind a live emergency build', b: beta, builds: [live, beta] },
    { name: 'a build that already has the place carries on', b: build('alpha', 'building'), builds: [live], opts: { started: true } },
    { name: 'a fix build passes', b: build('fix-alpha-1', 'split', { fixFor: { build: 'alpha', attempt: 1 } }), builds: [live] },
    { name: 'another emergency build passes', b: rush('second', 'split', T2), builds: [live] },
    { name: 'a failed emergency build holds nothing', b: beta, builds: [failed, beta] },
    { name: 'no emergency build, no hold', b: beta, builds: [build('alpha', 'landed'), beta] },
    { name: 'the oldest emergency build is named', b: beta, builds: [rush('later', 'split', T2), rush('first', 'split', T1), beta] },
    { name: 'not yet split, it holds the line already', b: beta, builds: [rush('rush', 'pending', T1), beta] },
  ];
})();

const FAILURES = [
  { name: 'failed while building', b: rush('rush', 'failed', T1, { failedFrom: 'building', attempt: 1 }) },
  { name: 'failed in CI, with the reason on record', b: rush('rush', 'failed', T1, { failedFrom: 'ci', attempt: 2, failure: { reason: 'CI is red: unit tests' } }) },
  { name: 'the caller says why', b: rush('rush', 'failed', T1, { failedFrom: 'merging-pr' }), opts: { why: 'the merge was refused' } },
  { name: 'already stopped: no second ping', b: rush('rush', 'failed', T1, { failedFrom: 'building', pipeline: stopped }) },
  { name: 'held by Brett and failed: still stopped by the rule', b: rush('rush', 'failed', T1, { failedFrom: 'building', pipeline: { heldAt: T2, heldBy: 'Brett', heldWhy: '' } }) },
  { name: 'not failed', b: rush('rush', 'building', T1) },
  { name: 'an ordinary build that failed', b: build('alpha', 'failed', { failedFrom: 'building' }) },
  { name: 'failed and archived', b: rush('rush', 'archived', T1) },
];

const REFUSALS = [null, build('gone', 'split', { deleted: true }), build('legacy', 'queued', { flow: '' }), build('done', 'landed'), build('out', 'archived'), build('ok', 'pending'), build('again', 'failed')];

// ------------------------------------------------------------------ the fixture

const compute = () => ({
  $axf: 'emergency-builds-fixture@1',
  schema: E.SCHEMA, kind: E.KIND, slots: E.SLOTS,
  caps: CAPS.map((v) => ({ in: v === undefined ? '(unset)' : v, out: E.slotCap(v) })),
  mark: { in: { by: 'Brett', at: AT }, out: E.mark({ by: 'Brett', at: AT }) },
  refusals: REFUSALS.map((b) => ({ in: b, out: E.refusal(b) })),
  worlds: WORLDS.map((w) => ({ name: w.name, builds: w.builds, opts: w.opts ?? {}, out: E.status(w.builds, w.opts ?? {}) })),
  line: LINE.map((c) => ({ name: c.name, b: c.b, builds: c.builds, opts: c.opts ?? {}, out: E.lineHold(c.b, c.builds, c.opts ?? {}) })),
  failures: FAILURES.map((c) => ({ name: c.name, b: c.b, opts: { at: AT, ...(c.opts ?? {}) }, out: E.onFailure(c.b, { at: AT, ...(c.opts ?? {}) }) })),
});

if (process.argv.includes('--write')) {
  writeFileSync(FIX, `${JSON.stringify(compute(), null, 1)}\n`);
  console.log(`wrote ${FIX}`);
  process.exit(0);
}

const world = (name) => { const w = WORLDS.find((x) => x.name === name); return E.status(w.builds, w.opts ?? {}); };
const line = (name) => { const c = LINE.find((x) => x.name === name); return E.lineHold(c.b, c.builds, c.opts ?? {}); };
const failure = (name) => { const c = FAILURES.find((x) => x.name === name); return E.onFailure(c.b, { at: AT, ...(c.opts ?? {}) }); };

// ------------------------------------------------------------------ kind: emergency in the store

t('an emergency build is kind: emergency, with who and when', () => {
  assert.equal(E.KIND, 'emergency');
  assert.deepEqual(E.mark({ by: 'Brett', at: AT }), { kind: 'emergency', emergency: { at: AT, by: 'Brett' } });
  assert.ok(E.isEmergency({ kind: 'emergency' }));
  assert.ok(E.isEmergency({ kind: 'build', emergency: { at: AT, by: 'Brett' } }), 'the tag alone, on an older record');
  for (const b of [null, {}, { kind: 'build' }, { kind: 'epic' }, { emergency: {} }, { emergency: { by: 'Brett' } }, { emergency: true }]) assert.ok(!E.isEmergency(b), JSON.stringify(b));
});
t('a record with the tag and no kind is owed the kind', () => {
  assert.deepEqual(world('the tag alone, on an older record').verdict.due.map((d) => d.code), ['kind-missing']);
  assert.deepEqual(world('one emergency build, one step out and one ready').verdict.due, []);
});
t('only an open Pipeline 2.0 build goes to emergency', () => {
  assert.deepEqual(REFUSALS.map((b) => !E.refusal(b)), [false, false, false, false, false, true, true]);
});

// ------------------------------------------------------------------ 2 slots, never more

t('the emergency slots are 2 and no setting raises them', () => {
  assert.equal(E.SLOTS, 2);
  for (const v of CAPS) assert.ok(E.slotCap(v) <= 2 && E.slotCap(v) >= 0, String(v));
  assert.deepEqual([undefined, 2, 1, 0, 3, 8, 64].map(E.slotCap), [2, 2, 1, 0, 2, 2, 2]);
  assert.deepEqual([-1, 1.5, 'two', true, false, '', null].map(E.slotCap), [2, 2, 2, 2, 2, 2, 2]);
});
t('an emergency build never gets more than the 2 slots, however many steps are ready', () => {
  const s = world('four ready steps, two slots').slots;
  assert.deepEqual([s.cap, s.used, s.launches.length, s.waits.length], [2, 0, 2, 2]);
  assert.equal(world('a higher setting is not').slots.launches.length, 2);
  for (const w of WORLDS) { const p = E.slotPlan(w.builds, w.opts ?? {}); assert.ok(p.used + p.launches.length <= Math.max(p.cap, p.used), w.name); assert.ok(p.cap <= 2, w.name); }
});
t('a session out takes its slot; a step waits for the steps it depends on', () => {
  const s = world('one emergency build, one step out and one ready').slots;
  assert.deepEqual([s.used, s.free], [1, 1]);
  assert.deepEqual(s.launches, [{ build: 'rush', step: 's2' }]);
  assert.deepEqual(s.waits, [], 's3 depends on s1, which is still building: it is not ready to go out');
});
t('two emergency builds share the 2 slots, the oldest first', () => {
  const s = world('two emergency builds share the two slots, oldest first').slots;
  assert.deepEqual(s.launches, [{ build: 'first', step: 's1' }, { build: 'later', step: 's1' }]);
  assert.deepEqual(s.waits.map((w) => `${w.build}/${w.step}`), ['later/s2', 'third/s1']);
});
t('a lower setting is followed, and 0 switches the pool off', () => {
  assert.equal(world('a lower setting is followed').slots.launches.length, 1);
  assert.deepEqual(world('the pool switched off').slots.launches, []);
});
t('more sessions out than slots is a breach', () => {
  const v = world('three sessions out: over the slots');
  assert.equal(v.slots.over, 1); assert.equal(v.verdict.ok, false);
  assert.deepEqual(v.verdict.breaches.map((b) => b.code), ['over-slots']);
  assert.equal(world('the live list replaces the count').slots.used, 2);
});
t('an emergency session counts in the emergency pool, an ordinary one never does', () => {
  assert.equal(E.poolOf({ kind: 'emergency' }), 'emergency');
  assert.equal(E.poolOf({ kind: 'build' }), 'builds');
  assert.equal(world('no emergency build').slots.used, 0, 'the ordinary build\'s session is not an emergency session');
});

// ------------------------------------------------------------------ holds the line like a fix

t('the next build in line waits while an emergency build is live', () => {
  const h = line('the next build waits behind a live emergency build');
  assert.deepEqual(h, { held: true, reason: `${E.LINE_HOLD}: rush`, by: 'rush' });
  assert.equal(line('not yet split, it holds the line already').held, true);
  assert.equal(line('the oldest emergency build is named').by, 'first');
});
t('a fix build, another emergency build and a build already working pass', () => {
  for (const name of ['a fix build passes', 'another emergency build passes', 'a build that already has the place carries on', 'no emergency build, no hold']) assert.equal(line(name).held, false, name);
});
t('one that has landed, is archived, is on hold or has failed holds nothing', () => {
  assert.equal(world('landed and archived emergency builds are over').holder, '');
  assert.equal(world('an emergency build on hold gives the line up').holder, '');
  assert.equal(world('a failed emergency build, not stopped yet').holder, '');
  assert.equal(world('the first one failed, the second holds the line').holder, 'second');
  assert.equal(line('a failed emergency build holds nothing').held, false);
  assert.equal(world('not a Pipeline 2.0 build').holder, '');
});

// ------------------------------------------------------------------ a failed one stops and pings Brett

t('a failed emergency build stops: on hold, no retry, no fix session', () => {
  const f = failure('failed while building');
  assert.deepEqual([f.stop, f.retry, f.fix], [true, false, false]);
  assert.deepEqual(f.hold, { heldAt: AT, heldBy: E.STOPPED_BY, heldWhy: 'emergency build failed: it failed at building' });
  assert.equal(f.note.by, E.STOPPED_BY);
});
t('Brett is pinged once, with what broke', () => {
  const f = failure('failed in CI, with the reason on record');
  assert.equal(f.ping.source, 'pipeline'); assert.equal(f.ping.severity, 'error');
  assert.equal(f.ping.key, 'pipeline:escalated:emergency:rush:2');
  assert.match(f.ping.body, /CI is red: unit tests/);
  assert.match(failure('the caller says why').ping.body, /the merge was refused/);
  assert.equal(failure('already stopped: no second ping'), null);
});
t('a hold by someone else does not count as the stop', () => {
  assert.ok(failure('held by Brett and failed: still stopped by the rule'));
});
t('nothing for a build that did not fail, is not an emergency build, or is over', () => {
  for (const name of ['not failed', 'an ordinary build that failed', 'failed and archived']) assert.equal(failure(name), null, name);
});
t('a failed one gets no slot and is owed the stop until it is on record', () => {
  const open = world('a failed emergency build, not stopped yet');
  assert.deepEqual(open.slots.launches, []);
  assert.deepEqual(open.verdict.due.map((d) => d.code), ['stop-and-ping']);
  const done = world('a failed emergency build, stopped');
  assert.deepEqual(done.verdict.due, []);
  assert.deepEqual(done.live.map((b) => [b.failed, b.stopped, b.holdsLine]), [[true, true, false]]);
});
t('a failed one with a session still out is a breach', () => {
  assert.deepEqual(world('a failed emergency build with a session still out').verdict.breaches.map((b) => b.code), ['runs-while-failed']);
});

// ------------------------------------------------------------------ the fixture

t('the fixture is what the engine says', () => {
  let saved; try { saved = JSON.parse(readFileSync(FIX, 'utf8')); } catch { assert.fail(`no fixture: run node framework/spec/check-emergency-builds.mjs --write`); }
  assert.deepEqual(saved, JSON.parse(JSON.stringify(compute())), 'fixture out of date: run node framework/spec/check-emergency-builds.mjs --write');
});
t('the engine is pure: the inputs are left as they were', () => {
  const before = JSON.stringify([WORLDS, LINE, FAILURES]); compute();
  assert.equal(JSON.stringify([WORLDS, LINE, FAILURES]), before);
});

console.log(`emergency-builds@1: ${n} checks passed`);
