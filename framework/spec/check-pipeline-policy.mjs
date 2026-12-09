#!/usr/bin/env node
/**
 * pipeline-policy@1 checks (framework/core/pipeline-policy.mjs): the one retry setting and the one alert setting.
 * Defaults when the document or a key is missing, the ranges, no 'off' for alerts, the old keys folded in (and never
 * raising what may be spent), a retry only with an outside cause and a reason, urgent alerts always at once.
 *   node framework/spec/check-pipeline-policy.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as P from '../core/pipeline-policy.mjs';

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`FAIL ${what}`); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

// the contract
eq(P.SCHEMA, 'pipeline-policy@1', 'schema');
eq(P.KEYS, { retries: 'pipeline.retries', alerts: 'pipeline.alerts' }, 'the two keys');
eq(P.DEFAULTS, { retries: 3, alerts: 'batched' }, 'defaults');
eq(P.ALERT_MODES, ['batched', 'each'], 'alert modes: there is no off');
ok(!P.ALERT_MODES.includes('off'), 'no off mode');

// defaults when missing
const dir = mkdtempSync(join(tmpdir(), 'axf-pipeline-policy-'));
try {
  const none = { file: join(dir, 'missing.json') };
  eq(P.retries(none), 3, 'no document: 3 retries');
  eq(P.alerts(none), 'batched', 'no document: batched alerts');
  eq(P.policy(none), { retries: 3, alerts: 'batched' }, 'no document: the default policy');

  const bad = join(dir, 'bad.json'); writeFileSync(bad, '{ not json');
  eq(P.policy({ file: bad }), { retries: 3, alerts: 'batched' }, 'a malformed document: defaults, no throw');
  const odd = join(dir, 'odd.json'); writeFileSync(odd, JSON.stringify({ values: [1, 2] }));
  eq(P.policy({ file: odd }), { retries: 3, alerts: 'batched' }, 'values that are not an object: defaults');
  const empty = join(dir, 'empty.json'); writeFileSync(empty, JSON.stringify({ $axf: 'claude-settings@1', values: {} }));
  eq(P.policy({ file: empty }), { retries: 3, alerts: 'batched' }, 'no keys saved: defaults');

  // stored values
  const f = join(dir, 'settings.json');
  writeFileSync(f, JSON.stringify({ $axf: 'claude-settings@1', values: { 'pipeline.retries': 1, 'pipeline.alerts': 'each' } }));
  eq(P.policy({ file: f }), { retries: 1, alerts: 'each' }, 'the stored values are read');
  eq(P.retries({ env: { AXF_CLAUDE_SETTINGS_FILE: f } }), 1, 'AXF_CLAUDE_SETTINGS_FILE names the document');
  eq(P.settingsFile({ AXHUB_PROJECTS_DIR: '/p' }), '/p/_shared/_data/claude/settings.json', "the hub's shared document");
  eq(P.settingsFile({}), '/projects/_shared/_data/claude/settings.json', 'the default hub mount');

  // the old keys in a stored document are folded in on read
  const old = join(dir, 'old.json');
  writeFileSync(old, JSON.stringify({ values: { 'build-watchdog.maxRetries': 2, 'recovery-watchdog.fyi': 'each', 'builds.fillSlots': false } }));
  eq(P.policy({ file: old }), { retries: 2, alerts: 'each' }, 'old keys in the document give the same answers');
} finally { rmSync(dir, { recursive: true, force: true }); }

// values in hand: nothing is read
eq(P.retries({ values: { 'pipeline.retries': 0 } }), 0, '0 = never retry');
eq(P.retries({ values: { 'pipeline.retries': 10 } }), 10, 'the top of the range');
eq(P.retries({ values: { 'pipeline.retries': '2' } }), 2, 'a number saved as text');
for (const v of [-1, 11, 2.5, NaN, null, 'many', true, {}, '']) eq(P.retries({ values: { 'pipeline.retries': v } }), 3, `retries ${JSON.stringify(v)}: the default`);
eq(P.alerts({ values: { 'pipeline.alerts': 'each' } }), 'each', 'each');
for (const v of ['off', false, 'none', '', null, 0, 'BATCHED']) eq(P.alerts({ values: { 'pipeline.alerts': v } }), 'batched', `alerts ${JSON.stringify(v)}: batched (never off)`);
eq(P.policyOf(null), { retries: 3, alerts: 'batched' }, 'policyOf(null): defaults');

// migration: old keys → the two settings
{
  const m = P.migrate({ 'build-watchdog.maxRetries': 5, 'watchdog-l2.maxAttempts': 3, 'recovery-watchdog.fyi': 'batch', 'builds.fillSlots': true, 'talking.tone': 4 });
  eq(m.values, { 'talking.tone': 4, 'pipeline.retries': 2, 'pipeline.alerts': 'batched' }, 'old keys folded in, other keys kept');
  eq(m.moved, [{ from: 'watchdog-l2.maxAttempts', to: 'pipeline.retries', value: 2 }, { from: 'recovery-watchdog.fyi', to: 'pipeline.alerts', value: 'batched' }], 'the lowest retry count wins (3 attempts = 2 retries)');
  eq([...m.dropped].sort(), ['build-watchdog.maxRetries', 'builds.fillSlots', 'recovery-watchdog.fyi', 'watchdog-l2.maxAttempts'], 'every old key is dropped');
  ok(m.changed === true, 'changed');
}
{
  const src = { 'pipeline.retries': 4, 'pipeline.alerts': 'each', 'build-watchdog.maxRetries': 1, 'recovery-watchdog.fyi': 'batch' };
  const m = P.migrate(src);
  eq(m.values, { 'pipeline.retries': 4, 'pipeline.alerts': 'each' }, 'a value saved under the new key wins');
  eq(m.moved, [], 'nothing moved over a saved value');
  ok(Object.hasOwn(src, 'build-watchdog.maxRetries'), 'the input is not changed');
}
eq(P.migrate({ 'expected-state.notify': false }).values, { 'pipeline.alerts': 'batched' }, "an old 'off' becomes batched: alerts never go off");
eq(P.migrate({ 'recovery-watchdog.fyi': 'each', 'expected-state.notify': true }).values, { 'pipeline.alerts': 'batched' }, 'each wins only when no old key said batched');
eq(P.migrate({ 'recovery-watchdog.fyi': 'each' }).values, { 'pipeline.alerts': 'each' }, 'each alone is kept');
eq(P.migrate({ 'build-watchdog.maxRetries': 99 }).values, {}, 'an old value out of range is dropped, not carried');
eq(P.migrate({ 'retry-ladder.maxAttempts': 1 }).values, { 'pipeline.retries': 0 }, 'one attempt = no retries');
eq(P.migrate({ 'builds.fillSlots': false }), { values: {}, moved: [], dropped: ['builds.fillSlots'], changed: true }, 'fillSlots is removed, nothing in its place');
eq(P.migrate({ 'talking.tone': 4 }), { values: { 'talking.tone': 4 }, moved: [], dropped: [], changed: false }, 'nothing old: nothing changes');
eq(P.migrate(null).values, {}, 'migrate(null)');
{ const once = P.migrate({ 'build-watchdog.maxRetries': 2, 'reaper.notify': true }).values; eq(P.migrate(once).values, once, 'migrating twice changes nothing more'); }
for (const k of P.LEGACY_KEYS) ok(P.isLegacyKey(k) && P.replacedBy(k) !== null, `${k} is an old key`);
ok(!P.isLegacyKey('pipeline.retries') && !P.isLegacyKey('pipeline.alerts') && P.replacedBy('talking.tone') === null, 'the new keys are not old keys');
eq([P.replacedBy('build-watchdog.maxRetries'), P.replacedBy('recovery-watchdog.fyi'), P.replacedBy('builds.fillSlots')], ['pipeline.retries', 'pipeline.alerts', ''], 'what replaced what');
ok(new Set(P.LEGACY_KEYS).size === P.LEGACY_KEYS.length, 'no old key is listed twice');

// a retry needs an outside cause, a reason and room (rule 5)
{
  const v = { values: { 'pipeline.retries': 2 } };
  const why = { cause: 'usage limit', reason: 'account hit its 5 h limit; next account' };
  eq(P.mayRetry({ attempt: 0, ...why }, v), { ok: true, why: '', left: 1 }, 'first retry');
  eq(P.mayRetry({ attempt: 1, ...why }, v), { ok: true, why: '', left: 0 }, 'last retry');
  ok(P.mayRetry({ attempt: 2, ...why }, v).ok === false && P.mayRetry({ attempt: 2, ...why }, v).left === 0, 'out of retries');
  ok(P.mayRetry({ attempt: 0, cause: '', reason: 'x' }, v).ok === false, 'no outside cause: no retry');
  ok(P.mayRetry({ attempt: 0, cause: '   ', reason: 'x' }, v).ok === false, 'a blank cause is no cause');
  ok(P.mayRetry({ attempt: 0, cause: 'crash', reason: '' }, v).ok === false, 'no reason to log: no retry');
  ok(P.mayRetry({ attempt: 0, ...why }, { values: { 'pipeline.retries': 0 } }).ok === false, 'retries 0: never');
  ok(P.mayRetry({ attempt: 2, ...why }, { values: {} }).ok === true && P.mayRetry({ attempt: 3, ...why }, { values: {} }).ok === false, 'the default allows 3');
  ok(P.mayRetry(undefined, v).ok === false, 'nothing given: no retry');
}

// alerts: FYIs batched, anything that needs Brett at once
for (const mode of P.ALERT_MODES) for (const k of P.URGENT_KINDS) eq(P.alertRoute(k, { values: { 'pipeline.alerts': mode } }), 'now', `${k} goes at once (${mode})`);
eq(P.alertRoute('fyi', { values: {} }), 'batch', 'an FYI is batched by default');
eq(P.alertRoute('fyi', { values: { 'pipeline.alerts': 'each' } }), 'now', 'each: an FYI is its own push');
eq(P.alertRoute('fyi', { values: { 'pipeline.alerts': 'off' } }), 'batch', "a saved 'off' still batches: nothing is silenced");
eq(P.alertRoute(undefined, { values: {} }), 'batch', 'an unnamed kind is an FYI');
ok(P.URGENT_KINDS.includes('needs-brett'), 'needs-brett is urgent');

if (failed) { console.error(`pipeline-policy: ${failed} of ${n} checks failed`); process.exit(1); }
console.log(`✓ pipeline-policy@1 — ${n} checks`);
