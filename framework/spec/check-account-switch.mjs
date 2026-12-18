#!/usr/bin/env node
/**
 * account-switch@1 checks: the picker (framework/core/account-switch.mjs) and the limit detector
 * (framework/core/claude-limit-detect.mjs) against their fixture, so a port answers the same, and the two rules that
 * must never break (framework/spec/ACCOUNT-SWITCH.md):
 *   - a switch never changes the model: every picked account has the job's model;
 *   - an API account is only picked with the overflow setting on.
 *   node framework/spec/check-account-switch.mjs            check
 *   node framework/spec/check-account-switch.mjs --write    regenerate framework/spec/fixtures/account-switch.json
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as A from '../core/account-switch.mjs';
import * as D from '../core/claude-limit-detect.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FIX = join(ROOT, 'framework/spec/fixtures/account-switch.json');
let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`FAIL ${what}`); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

const NOW = '2026-11-30T10:00:00.000Z';
const LATER = '2026-11-30T15:00:00.000Z';
const TOMORROW = '2026-12-01T03:00:00.000Z';
const PAST = '2026-11-30T09:00:00.000Z';
const sub = (name, more = {}) => ({ name, kind: 'subscription', ...more });
const api = (name, more = {}) => ({ name, kind: 'api', ...more });
const lim = (until, models) => ({ until, ...(models ? { models } : {}) });

// The host's roster: subscription workers in order, the console's own account, then the API accounts.
const ROSTER = [sub('hulu'), sub('moses'), sub('console'), api('api-main')];

const PICKS = [
  { name: 'the next subscription in roster order', accounts: ROSTER, opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'accounts already tried are skipped', accounts: ROSTER, opts: { model: 'fable', exclude: ['hulu', 'moses'], now: NOW } },
  { name: 'an account on its limit is skipped', accounts: [sub('hulu'), sub('moses', { limited: lim(LATER) }), sub('console')], opts: { model: 'opus', exclude: ['hulu'], now: NOW } },
  { name: 'a limit that has ended no longer counts', accounts: [sub('hulu'), sub('moses', { limited: lim(PAST) })], opts: { model: 'opus', exclude: ['hulu'], now: NOW } },
  { name: 'a limit for another model does not block this one', accounts: [sub('hulu'), sub('moses', { limited: lim(LATER, ['opus']) })], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'a limit for this model blocks it', accounts: [sub('hulu'), sub('moses', { limited: lim(LATER, ['fable']) })], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'an account without the model is never offered', accounts: [sub('hulu'), sub('moses', { models: ['opus'] }), sub('console', { models: ['opus', 'fable'] })], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'only a different-model account is left: wait', accounts: [sub('hulu'), sub('moses', { models: ['opus'] })], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'model words are normalised (Claude Fable 5.2 = fable)', accounts: [sub('hulu'), sub('moses', { models: ['Fable'] })], opts: { model: 'claude-fable-5-2', exclude: ['hulu'], now: NOW } },
  { name: 'sonnet runs as opus', accounts: [sub('hulu'), sub('moses', { models: ['opus'] })], opts: { model: 'sonnet', exclude: ['hulu'], now: NOW } },
  { name: 'an API account is not offered with overflow off: wait', accounts: [sub('hulu'), api('api-main')], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'an API account is offered with overflow on', accounts: [sub('hulu'), api('api-main')], opts: { model: 'fable', exclude: ['hulu'], overflow: true, now: NOW } },
  { name: 'subscriptions go before API accounts even when listed after them', accounts: [api('api-main'), sub('hulu'), sub('moses')], opts: { model: 'fable', exclude: ['hulu'], overflow: true, now: NOW } },
  { name: 'overflow on, the API account lacks the model: wait', accounts: [sub('hulu'), api('api-main', { models: ['opus'] })], opts: { model: 'fable', exclude: ['hulu'], overflow: true, now: NOW } },
  { name: 'overflow on, the API account is over its cap: wait', accounts: [sub('hulu'), api('api-main', { capped: true })], opts: { model: 'fable', exclude: ['hulu'], overflow: true, now: NOW } },
  { name: 'overflow must be exactly true', accounts: [sub('hulu'), api('api-main')], opts: { model: 'fable', exclude: ['hulu'], overflow: 'on', now: NOW } },
  { name: 'an account Brett took out is never used', accounts: [sub('hulu'), sub('moses', { enabled: false })], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'every account on its limit: wait until the first reset', accounts: [sub('hulu', { limited: lim(TOMORROW) }), sub('moses', { limited: lim(LATER) }), sub('console', { limited: lim(TOMORROW) })], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'the retry time ignores an API account while overflow is off', accounts: [sub('hulu'), sub('moses', { limited: lim(TOMORROW) }), api('api-main', { limited: lim(LATER) })], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'the retry time counts an API account once overflow is on', accounts: [sub('hulu'), sub('moses', { limited: lim(TOMORROW) }), api('api-main', { limited: lim(LATER) })], opts: { model: 'fable', exclude: ['hulu'], overflow: true, now: NOW } },
  { name: 'every account already tried: wait', accounts: [sub('hulu'), sub('moses')], opts: { model: 'fable', exclude: ['hulu', 'moses'], now: NOW } },
  { name: 'one account only: wait', accounts: [sub('hulu')], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'no accounts: wait', accounts: [], opts: { model: 'fable', now: NOW } },
  { name: 'every account switched off: wait', accounts: [sub('hulu', { enabled: false }), api('api-main', { enabled: false })], opts: { model: 'fable', overflow: true, now: NOW } },
  { name: 'no model on the job: wait, never a guess', accounts: ROSTER, opts: { model: '', now: NOW } },
  { name: 'a limit without an end time counts until cleared', accounts: [sub('hulu'), sub('moses', { limited: { until: '' } })], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'a bad account name is dropped, a repeated one counts once', accounts: [sub('hulu'), sub('Not A Name'), sub('moses'), sub('moses', { enabled: false })], opts: { model: 'fable', exclude: ['hulu'], now: NOW } },
  { name: 'now as epoch ms', accounts: [sub('hulu'), sub('moses', { limited: lim(LATER) })], opts: { model: 'fable', exclude: ['hulu'], now: Date.parse(TOMORROW) } },
];

const RECORDS = [
  { name: 'a switch', input: { id: 'sw-20261130T101500-axf-demo-1a2b', jobKind: 'build-step', job: 'axf-demo', build: 'demo', step: 's3', from: 'hulu', to: 'moses', toKind: 'subscription', model: 'Fable', why: 'usage-limit', detail: "You've hit your weekly limit ∙ resets Dec 1, 3am (UTC)", at: '2026-11-30T10:15:00Z', resetAt: TOMORROW, by: 'launcher' } },
  { name: 'a wait', input: { jobKind: 'lander-fix', job: 'fix-demo-2', build: 'demo', from: 'hulu', to: '', model: 'fable', why: 'credits', at: '2026-11-30T10:16:00Z', outcome: 'waiting', waitReason: 'api-only', retryAt: LATER, by: 'lander' } },
  { name: 'a wait that names an account keeps no account', input: { id: 'sw-x', job: 'split-1', jobKind: 'split', from: 'hulu', to: 'moses', model: 'opus', why: 'usage-limit', at: NOW, outcome: 'waiting' } },
  { name: 'a resumed wait', input: { id: 'sw-y', job: 'autofix-run-9', jobKind: 'autofixer', from: 'hulu', model: 'fable', why: 'usage-limit', at: NOW, outcome: 'resumed', waitReason: 'all-limited', retryAt: LATER, resumedAt: LATER, resumedOn: 'moses', by: 'retry', overflow: true } },
  { name: 'unknown words fall back, extra fields are kept', input: { id: 'sw-z', job: 'axf-demo', jobKind: 'Not A Kind', from: 'hulu', to: 'moses', model: 'opus', why: '??', at: NOW, by: 42, note: 'kept' } },
  { name: 'an empty record', input: {} },
];

const LOG = [
  { id: 'sw-1', build: 'demo', from: 'hulu', to: 'moses', model: 'fable', outcome: 'switched', at: '2026-11-30T08:00:00.000Z' },
  { id: 'sw-2', build: 'demo', from: 'moses', to: '', model: 'fable', outcome: 'waiting', at: '2026-11-30T09:00:00.000Z', retryAt: TOMORROW },
  { id: 'sw-3', build: 'other', from: 'hulu', to: '', model: 'opus', outcome: 'waiting', at: '2026-11-30T09:30:00.000Z', retryAt: '' },
  { id: 'sw-4', build: 'third', from: 'hulu', to: '', model: 'fable', outcome: 'waiting', at: '2026-11-30T08:30:00.000Z', retryAt: LATER },
  { id: 'sw-5', build: 'other', from: 'console', to: '', model: 'opus', outcome: 'resumed', at: '2026-11-29T09:30:00.000Z', resumedOn: 'moses', resumedAt: NOW },
];
const FILTERS = [{}, { build: 'demo' }, { account: 'moses' }, { since: '2026-11-30T09:00:00.000Z' }, { since: String(Date.parse('2026-11-30T09:00:00.000Z')) }, { outcome: 'waiting', build: 'other' }, { account: 'nobody' }];

// The limit detector's cases: the Claude CLI's own out-of-credits and usage-limit messages, their reset-time hints, and
// what must not count. `stdout` / `stderr` are the tails a caller passes.
const j = (o) => JSON.stringify(o);
const DETECT_CASES = [
  { name: 'weekly limit with a dated reset', exit: 1, stdout: "You've hit your weekly limit ∙ resets Dec 1, 3am (UTC)", stderr: '' },
  { name: 'session limit, reset as a wall-clock time in a zone', exit: 1, stdout: "You've hit your session limit · resets 3pm (America/New_York)", stderr: '' },
  { name: '5-hour limit, curly apostrophe', exit: 1, stdout: 'You’ve hit your 5-hour limit ∙ resets in 4h 30m', stderr: '' },
  { name: 'plain limit, no reset time', exit: 1, stdout: "You've hit your limit", stderr: '' },
  { name: 'the old epoch form', exit: 1, stdout: 'Claude AI usage limit reached|1796100000', stderr: '' },
  { name: 'usage limit reached, reset on a weekday', exit: 1, stdout: 'Claude usage limit reached. Your limit resets Thursday at 9am (UTC).', stderr: '' },
  { name: 'limit reached with an ISO reset', exit: 1, stdout: '5-hour limit reached ∙ resets 2026-11-30T15:00:00Z', stderr: '' },
  { name: 'a limit for one model: Fable', exit: 1, stdout: "You've hit your Fable limit ∙ resets Dec 2, 9am (UTC)", stderr: '' },
  { name: 'a limit for one model: Opus weekly', exit: 1, stdout: "You've hit your Opus weekly limit ∙ resets Mon 9:30am (UTC)", stderr: '' },
  { name: 'a limit for one model: Sonnet counts as opus', exit: 1, stdout: 'Sonnet weekly limit reached ∙ resets in 2 days', stderr: '' },
  { name: 'out of extra usage', exit: 1, stdout: "You're out of extra usage · resets 3am (UTC)", stderr: '' },
  { name: 'a clean exit still counts', exit: 0, stdout: "You've hit your weekly limit ∙ resets Dec 1, 3am (UTC)", stderr: '' },
  { name: 'a killed session still shows its limit', exit: 143, stdout: "building…\nYou've hit your daily limit ∙ resets 11pm (UTC)", stderr: '' },
  { name: 'the newest message gives the reset time', exit: 1, stdout: "You've hit your session limit ∙ resets 11am (UTC)\nretrying\nYou've hit your session limit ∙ resets 1pm (UTC)", stderr: '' },
  { name: 'out of API credit', exit: 1, stdout: '', stderr: 'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}' },
  { name: 'credit balance is too low (short form)', exit: 1, stdout: 'Credit balance is too low', stderr: '' },
  { name: 'out of credits', exit: 1, stdout: '', stderr: 'Error: this organization is out of credits' },
  { name: 'billing_error', exit: 1, stdout: '', stderr: 'API Error: 402 {"type":"error","error":{"type":"billing_error","message":"Payment required"}}' },
  { name: 'credits win over a usage limit', exit: 1, stdout: "You've hit your weekly limit ∙ resets Dec 1, 3am (UTC)", stderr: 'Credit balance is too low' },
  { name: 'stream-json: the result line', exit: 1, stdout: j({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your weekly limit ∙ resets Dec 1, 3am (UTC)" }), stderr: '' },
  { name: 'stream-json: a synthetic assistant message', exit: 1, stdout: j({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'Claude AI usage limit reached|1796100000' }] } }), stderr: '' },
  { name: 'stream-json: a rejected rate_limit_event', exit: 1, stdout: j({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1796100000 } }), stderr: '' },
  { name: 'stream-json: a rejected rate_limit_event for one model', exit: 1, stdout: j({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day_fable', resetsAt: 1796100000 } }), stderr: '' },
  { name: 'stream-json: an allowed rate_limit_event is not a limit', exit: 0, stdout: j({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1796100000 } }), stderr: '' },
  { name: 'stream-json: the model writing the words is not a limit', exit: 0, stdout: j({ type: 'assistant', message: { model: 'claude-fable-5-2', content: [{ type: 'text', text: "The test prints You've hit your weekly limit." }] } }), stderr: '' },
  { name: 'stream-json: a clean run whose closing summary says the words is not a limit', exit: 0, stdout: [j({ type: 'assistant', message: { model: 'claude-fable-5-2', content: [{ type: 'text', text: 'Done: a run that is out of credit or says usage limit reached now waits.' }] } }), j({ type: 'result', subtype: 'success', is_error: false, result: 'Done: a run that is out of credit or says usage limit reached now waits.' })].join('\n'), stderr: '' },
  { name: 'stream-json: a limit that ended the turn after the model spoke is still a limit', exit: 0, stdout: [j({ type: 'assistant', message: { model: 'claude-fable-5-2', content: [{ type: 'text', text: 'Working on it.' }] } }), j({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your weekly limit ∙ resets Dec 1, 3am (UTC)" }] } }), j({ type: 'result', subtype: 'success', is_error: false, result: "You've hit your weekly limit ∙ resets Dec 1, 3am (UTC)" })].join('\n'), stderr: '' },
  { name: 'stream-json: a tool result with the words is not a limit', exit: 1, stdout: j({ type: 'user', message: { content: [{ type: 'tool_result', content: 'Credit balance is too low' }] } }), stderr: '' },
  { name: 'a dead login is not a limit', exit: 1, stdout: 'Invalid API key · Please run /login', stderr: '' },
  { name: 'an expired token is not a limit', exit: 1, stdout: '', stderr: 'OAuth token has expired' },
  { name: 'a short rate limit (429) is not a limit', exit: 1, stdout: '', stderr: 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your organization rate limit"}}' },
  { name: 'an overloaded API (529) is not a limit', exit: 1, stdout: '', stderr: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' },
  { name: 'a crash is not a limit', exit: 139, stdout: 'Segmentation fault', stderr: '' },
  { name: 'the build limit is not an account limit', exit: 3, stdout: 'Not started: the VPS hard build limit stayed full for a day.', stderr: '' },
  { name: 'a clean run', exit: 0, stdout: '■ done', stderr: '' },
  { name: 'nothing at all', exit: 1, stdout: '', stderr: '' },
];

const out = {
  $axf: A.SCHEMA,
  note: 'Generated by framework/spec/check-account-switch.mjs --write; every port answers the same picks, records, lists and limit classes.',
  lists: { jobKinds: A.JOB_KINDS, whys: A.WHYS, outcomes: A.OUTCOMES, waitReasons: A.WAIT_REASONS, deciders: A.DECIDERS, skips: A.SKIPS, waitExit: A.WAIT_EXIT },
  picks: PICKS.map((c) => ({ ...c, considered: A.considerAccounts(c.accounts, c.opts), result: A.pickNextAccount(c.accounts, c.opts) })),
  records: RECORDS.map((c) => ({ ...c, result: A.normSwitchRecord(c.input) })),
  ids: [[NOW, 'axf-Demo build', '1a2b'], ['', '', ''], [Date.parse(NOW), 'fix/demo#2', 'ZZ9!']].map((args) => ({ args, id: A.switchId(...args) })),
  waiting: { log: LOG, waitingOf: A.waitingOf(LOG).map((r) => r.id), byModel: A.waitingByModel(LOG) },
  filters: FILTERS.map((f) => ({ filter: f, ids: A.filterSwitches(LOG, f).map((r) => r.id) })),
  detect: DETECT_CASES.map((c) => ({ ...c, now: NOW, result: D.classify(c.exit, c.stdout, c.stderr, { now: Date.parse(NOW) }) })),
};

if (process.argv.includes('--write')) {
  writeFileSync(FIX, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`account-switch@1: fixture written (${out.picks.length} picks, ${out.records.length} records, ${out.detect.length} limit cases)`);
  process.exit(0);
}

ok(existsSync(FIX), 'fixtures/account-switch.json missing (run --write)');
const fx = existsSync(FIX) ? JSON.parse(readFileSync(FIX, 'utf8')) : {};
for (const k of Object.keys(out)) if (k !== 'note') eq(fx[k], JSON.parse(JSON.stringify(out[k])), `fixture.${k} drifted from the engine (run --write)`);

// ---------------------------------------------------------------- the rules, read off the fixture itself
const byName = (c) => Object.fromEntries(A.considerAccounts(c.accounts, c.opts).map((r) => [r.name, r]));
for (const c of fx.picks ?? []) {
  const r = c.result ?? {};
  const want = A.normModel(c.opts?.model);
  ok(('to' in r) !== (r.wait === true), `${c.name}: the answer is an account or a wait, never both or neither`);
  if (r.to) {
    const a = (c.accounts ?? []).map(A.normAccount).find((x) => x?.name === r.to);
    ok(!!a, `${c.name}: picked ${r.to}, which is not in the roster`);
    ok(!!a && !!want && A.hasModel(a, want), `${c.name}: MODEL RULE broken: ${r.to} does not have the job's model ${want}`);
    ok(!(a?.kind === 'api') || c.opts?.overflow === true, `${c.name}: OVERFLOW RULE broken: API account ${r.to} picked with overflow off`);
    ok(a?.enabled !== false, `${c.name}: picked ${r.to}, which is switched off`);
    ok(!(c.opts?.exclude ?? []).includes(r.to), `${c.name}: picked ${r.to}, which was already tried`);
    ok(!!a && !A.limitedFor(a, want, Date.parse(c.opts?.now) || Number(c.opts?.now) || 0), `${c.name}: picked ${r.to}, which is on its limit`);
    ok(r.kind === a?.kind, `${c.name}: the pick's kind is the account's kind`);
    if (a?.kind === 'api') ok(!Object.values(byName(c)).some((x) => x.ok && x.kind === 'subscription'), `${c.name}: an API account was picked while a subscription was free`);
  } else {
    ok(A.WAIT_REASONS.includes(r.reason), `${c.name}: wait reason ${r.reason} is not in the list`);
    ok(typeof r.detail === 'string' && r.detail.length > 0, `${c.name}: a wait says why in words`);
    ok(r.retryAt === '' || !Number.isNaN(Date.parse(r.retryAt)), `${c.name}: retryAt is an ISO time or empty`);
  }
}
ok((fx.picks ?? []).some((c) => c.result?.to && c.result.kind === 'api'), 'the fixture has an API pick (overflow on)');
ok((fx.picks ?? []).some((c) => c.result?.wait && c.result.reason === 'api-only'), 'the fixture has an api-only wait (overflow off)');
ok((fx.picks ?? []).some((c) => c.result?.wait && c.result.reason === 'model-unavailable'), 'the fixture has a model-unavailable wait');
for (const reason of A.WAIT_REASONS) ok((fx.picks ?? []).some((c) => c.result?.reason === reason), `the fixture covers wait reason ${reason}`);

// the same two rules against rosters the fixture does not list: every model × overflow × exclude combination
const POOL = [sub('a'), sub('b', { models: ['opus'] }), sub('c', { models: ['fable'], limited: lim(LATER, ['fable']) }), sub('d', { enabled: false }), api('k1'), api('k2', { models: ['opus'], capped: true }), api('k3', { models: ['fable'] })];
let sweeps = 0;
for (let mask = 0; mask < 2 ** POOL.length; mask++) {
  const roster = POOL.filter((_, i) => mask & (1 << i));
  for (const model of ['fable', 'opus', 'claude-opus-5-5', 'gpt', '']) for (const overflow of [false, true, 'true', 1]) for (const exclude of [[], ['a'], ['a', 'b', 'c']]) {
    const r = A.pickNextAccount(roster, { model, overflow, exclude, now: NOW });
    sweeps++;
    if (!r.to) continue;
    const a = A.normAccount(roster.find((x) => x.name === r.to));
    if (!A.hasModel(a, A.normModel(model)) || !A.normModel(model)) ok(false, `sweep: MODEL RULE broken (${r.to} for ${model})`);
    if (a.kind === 'api' && overflow !== true) ok(false, `sweep: OVERFLOW RULE broken (${r.to}, overflow ${JSON.stringify(overflow)})`);
    if (exclude.includes(r.to) || !a.enabled || a.capped || A.limitedFor(a, A.normModel(model), Date.parse(NOW))) ok(false, `sweep: picked an unusable account (${r.to})`);
  }
}
ok(sweeps > 1000, 'the sweep ran');

// the two rules as one judge, proven to fail: a picker that answered wrongly must be caught (the check checks itself)
const broken = (accounts, opts, result) => {
  const out = [];
  if (!result?.to) return out;
  const a = A.normAccount((accounts ?? []).find((x) => x?.name === result.to));
  const want = A.normModel(opts?.model);
  if (!a || !want || !A.hasModel(a, want)) out.push('model');
  if (a?.kind === 'api' && opts?.overflow !== true) out.push('overflow');
  return out;
};
for (const c of fx.picks ?? []) eq(broken(c.accounts, c.opts, c.result), [], `${c.name}: the rules hold`);
const TRAP = [sub('hulu'), sub('moses', { models: ['opus'] }), api('api-main')];
eq(broken(TRAP, { model: 'fable' }, { to: 'moses', kind: 'subscription' }), ['model'], 'self-test: a pick of an account without the job\'s model is caught');
eq(broken(TRAP, { model: 'fable' }, { to: 'api-main', kind: 'api' }), ['overflow'], 'self-test: an API pick with overflow off is caught');
eq(broken(TRAP, { model: 'fable', overflow: 'on' }, { to: 'api-main', kind: 'api' }), ['overflow'], 'self-test: overflow that is not exactly true is caught');
eq(broken(TRAP, { model: '' }, { to: 'hulu', kind: 'subscription' }), ['model'], 'self-test: a pick for a job without a model is caught');
eq(broken(TRAP, { model: 'fable', overflow: true }, { to: 'api-main', kind: 'api' }), [], 'self-test: a right pick passes');
// the engine itself, asked the trap questions
eq(A.pickNextAccount(TRAP, { model: 'fable', exclude: ['hulu'], now: NOW }).reason, 'api-only', 'the trap roster with overflow off: wait');
eq(A.pickNextAccount(TRAP, { model: 'fable', exclude: ['hulu'], overflow: true, now: NOW }).to, 'api-main', 'the trap roster with overflow on: the API account');
eq(A.pickNextAccount(TRAP.slice(0, 2), { model: 'fable', exclude: ['hulu'], overflow: true, now: NOW }).reason, 'model-unavailable', 'the trap roster without the API account: wait, never the opus-only account');

// records: the model is the job's model, a wait names no account, the id is stable
for (const c of fx.records ?? []) {
  const r = c.result ?? {};
  eq(r.$axf, A.SCHEMA, `${c.name}: the record frame`);
  eq(r.model, A.normModel(c.input?.model), `${c.name}: MODEL RULE broken: the record's model is not the job's`);
  ok(r.outcome === 'switched' ? !!r.to : r.to === '', `${c.name}: only a switched record names the account that took over`);
  ok(/^sw-[A-Za-z0-9][A-Za-z0-9._-]{0,115}$/.test(r.id ?? ''), `${c.name}: the id fits the schema`);
  eq(A.normSwitchRecord(r), r, `${c.name}: normalising twice changes nothing`);
}
const schema = JSON.parse(readFileSync(join(ROOT, 'framework/schemas/account-switch.json'), 'utf8'));
for (const c of fx.records ?? []) for (const k of schema.required) ok(k in (c.result ?? {}), `${c.name}: the record has the schema's required field ${k}`);
for (const k of Object.keys(A.normSwitchRecord({}))) ok(k in schema.properties, `the schema describes the record field ${k}`);
eq(schema.properties.outcome.enum, A.OUTCOMES, 'the schema lists the same outcomes as the engine');

// the detector: only the three kinds, a reset in the future, credits name no model, and what never counts
eq(D.KINDS, ['credits', 'usage-limit', 'none'], 'the detector answers credits | usage-limit | none');
for (const c of fx.detect ?? []) {
  const r = c.result ?? {};
  ok(D.KINDS.includes(r.kind), `${c.name}: kind ${r.kind}`);
  ok(r.resetAt === '' || Date.parse(r.resetAt) > Date.parse(c.now), `${c.name}: a reset time is in the future or empty`);
  ok(r.kind !== 'none' ? r.match.length > 0 && r.match.length <= 300 : r.match === '' && r.resetAt === '' && r.model === '', `${c.name}: the matched line is given for a limit and only then`);
  ok(r.model === '' || (r.kind === 'usage-limit' && ['fable', 'opus'].includes(r.model)), `${c.name}: a model is only named by a usage limit`);
  ok(/not a limit|clean run|nothing at all|is not an account limit/.test(c.name) === (r.kind === 'none'), `${c.name}: classified ${r.kind}`);
}
for (const kind of ['credits', 'usage-limit']) ok((fx.detect ?? []).filter((c) => c.result?.kind === kind).length >= 4, `the fixture covers ${kind}`);
ok((fx.detect ?? []).some((c) => c.result?.model === 'fable') && (fx.detect ?? []).some((c) => c.result?.model === 'opus'), 'the fixture covers a limit for one model');
eq(A.WHYS, D.KINDS.filter((k) => k !== 'none'), "the record's why words are the detector's kinds");

if (failed) { console.error(`account-switch@1: ${failed} of ${n} checks failed`); process.exit(1); }
console.log(`account-switch@1: ${n} checks ok`);
