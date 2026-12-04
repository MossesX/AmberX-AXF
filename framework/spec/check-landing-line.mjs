#!/usr/bin/env node
/**
 * landing-line@1 conformance: one line, one entry at a time, cancelled runs are never a verdict, red CI is fixed by its
 * own PR off main (never a re-run or a fix on the branch) and the line moves on, the original merges right after its green fix
 * with no second CI run (a clash check only when main moved), a smoke test on main decides and a failed one is reverted
 * (fix-merge-failed), hands can pause / skip / move, a stopped build never keeps first place (held behind the ones that
 * can land, back by age when released, a `why` on every waiting entry), and the merge queue migrates in its old order.
 *   node framework/spec/check-landing-line.mjs           check
 *   node framework/spec/check-landing-line.mjs --write   regenerate the expected output of fixtures/landing-line-migrate.json
 *                                                        fixtures/landing-line-fix-pr.json,
 *                                                        fixtures/landing-line-merge-after-fix.json and
 *                                                        fixtures/landing-line-stopped.json
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../core/landing-line.mjs';
import { fixBranchName, isFixBranch, FIX_BRANCH_PREFIX } from '../core/fix-pr.mjs';
import * as CLI from '../cli/landing-line.mjs';
import { clashBounceStep } from '../../apps/console-web/plugins/build-orchestrator/pipeline-core.mjs'; // land-clash bounce: the dispatcher's side of a conflict (axf-plugin:build-orchestrator)

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FIX = join(ROOT, 'framework/spec/fixtures/landing-line-migrate.json');
const FIX_PR = join(ROOT, 'framework/spec/fixtures/landing-line-fix-pr.json');
const AFTER_FIX = join(ROOT, 'framework/spec/fixtures/landing-line-merge-after-fix.json');
const STOPPED = join(ROOT, 'framework/spec/fixtures/landing-line-stopped.json');
const SCHEMA = JSON.parse(readFileSync(join(ROOT, 'framework/schemas/landing-line.json'), 'utf8'));
const WRITE = process.argv.includes('--write');
let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const AT = '2026-11-14T22:15:48Z';
const T = (k) => `2026-11-14T22:${String(16 + k).padStart(2, '0')}:00Z`;

// ------------------------------------------------------------------ the migration fixture (before → after)

/** A merge queue as the runner left it on Nov 14 2026: a batch of two under test, two more behind, one kicked, one removed by hand, one held by UI Review, three merged. */
const QUEUE_IN = {
  $axf: 'merge-queue@1', at: '2026-11-14T22:10:00Z', on: true, mode: 'batch', mainSha: 'e4cd99aa8000000000000000000000000000000a', expect: 'e4cd99aa8000000000000000000000000000000a', avgMin: 14,
  history: [13, 15, 14],
  batch: { members: [{ pr: 540, head: 'a540a540a540a540a540a540a540a540a540a540' }, { pr: 541, head: 'b541b541b541b541b541b541b541b541b541b541' }], sha: 'ba7c4ba7c4ba7c4ba7c4ba7c4ba7c4ba7c4ba7c4', base: 'e4cd99aa8000000000000000000000000000000a', builtAt: '2026-11-14T22:01:00Z', startedAt: '2026-11-14T22:02:00Z', ci: 'running', failing: [], runUrl: 'https://github.com/MossesX/AmberX-AXF/actions/runs/9001', bisect: false },
  split: [],
  stack: [],
  items: [
    { pr: 540, title: 'Skins: hot-swap tokens', url: 'https://github.com/MossesX/AmberX-AXF/pull/540', branch: 'claude/skins-hot-swap', head: 'a540a540a540a540a540a540a540a540a540a540', build: 'skins-hot-swap', agent: 'Opus', priority: 'P1', state: 'testing', ci: 'running', queueBranch: 'queue/batch', queueSha: 'ba7c4ba7c4ba7c4ba7c4ba7c4ba7c4ba7c4ba7c4', ahead: [], inBatch: true, runUrl: 'https://github.com/MossesX/AmberX-AXF/actions/runs/9001', why: '', etaMin: 9, prCi: 'success' },
    { pr: 541, title: 'Help: coverage gate', url: 'https://github.com/MossesX/AmberX-AXF/pull/541', branch: 'claude/help-coverage', head: 'b541b541b541b541b541b541b541b541b541b541', build: 'help-coverage-gate', agent: 'Fable', priority: 'P2', state: 'testing', ci: 'running', queueBranch: 'queue/batch', queueSha: 'ba7c4ba7c4ba7c4ba7c4ba7c4ba7c4ba7c4ba7c4', ahead: [], inBatch: true, runUrl: 'https://github.com/MossesX/AmberX-AXF/actions/runs/9001', why: '', etaMin: 9, prCi: 'none' },
    { pr: 543, title: 'Notes: nested lists', url: 'https://github.com/MossesX/AmberX-AXF/pull/543', branch: 'claude/notes-nested', head: 'c543c543c543c543c543c543c543c543c543c543', build: 'notes-nested-lists', agent: 'Opus', priority: 'P2', state: 'waiting', ci: '', why: 'conflicts in code with #540; goes in the next batch', etaMin: 28, prCi: 'success' },
    { pr: 539, title: 'Push banner: quiet hours', url: 'https://github.com/MossesX/AmberX-AXF/pull/539', branch: 'claude/quiet-hours', head: 'd539d539d539d539d539d539d539d539d539d539', build: 'push-quiet-hours', agent: 'Opus', priority: 'P3', state: 'waiting', ci: '', why: '', etaMin: 28, prCi: 'success' },
  ],
  waiting: [
    { pr: 537, title: 'Voice: wake word', url: 'https://github.com/MossesX/AmberX-AXF/pull/537', branch: 'claude/wake-word', head: 'e537e537e537e537e537e537e537e537e537e537', build: 'voice-wake-word', agent: 'Opus', state: 'kicked', why: 'kicked out: #537 broke CI when tested on top of main (failed: android / conformance). Run: https://github.com/MossesX/AmberX-AXF/actions/runs/8990 Push a fix and it rejoins by itself.', prCi: 'success' },
    { pr: 535, title: 'Console: dock sizes', url: 'https://github.com/MossesX/AmberX-AXF/pull/535', branch: 'claude/dock-sizes', head: 'f535f535f535f535f535f535f535f535f535f535', build: 'console-dock-sizes', agent: 'Opus', state: 'held', why: 'taken out of the queue by hand (waiting for the skins build)', prCi: 'success' },
    { pr: 544, title: 'UI Review: phone shots', url: 'https://github.com/MossesX/AmberX-AXF/pull/544', branch: 'claude/phone-shots', head: 'a544a544a544a544a544a544a544a544a544a544', build: 'ui-review-phone-shots', agent: 'Opus', state: 'held', why: 'its screenshots wait for Brett in UI Review', prCi: 'success' },
    { pr: 545, title: 'Draft: nothing yet', url: 'https://github.com/MossesX/AmberX-AXF/pull/545', branch: 'claude/draft', head: 'b545b545b545b545b545b545b545b545b545b545', build: '', agent: '', state: 'held', why: 'it is a draft', prCi: 'none' },
  ],
  kicked: [
    { pr: 537, title: 'Voice: wake word', head: 'e537e537e537e537e537e537e537e537e537e537', why: '#537 broke CI when tested on top of main (failed: android / conformance). Run: https://github.com/MossesX/AmberX-AXF/actions/runs/8990', at: '2026-11-14T21:40:00Z', runUrl: 'https://github.com/MossesX/AmberX-AXF/actions/runs/8990' },
    { pr: 530, title: 'Closed meanwhile', head: '0530053005300530053005300530053005300530', why: '#530 conflicts with main in code (framework/ui/axf.css). Merge main in and fix them.', at: '2026-11-14T20:00:00Z' },
  ],
  merged: [
    { pr: 538, title: 'Builds: live clear backlog', sha: 'e4cd99aa8000000000000000000000000000000a', queueSha: '1111111111111111111111111111111111111111', at: '2026-11-14T21:55:00Z', retested: false, branch: 'queue/batch', agent: 'Opus', batch: [538, 536] },
    { pr: 536, title: 'Land: skin builds', sha: 'e4cd99aa8000000000000000000000000000000a', queueSha: '1111111111111111111111111111111111111111', at: '2026-11-14T21:55:00Z', retested: false, branch: 'queue/batch', agent: 'Fable', batch: [538, 536] },
    { pr: 533, title: 'Stack mode leftover', sha: '2222222222222222222222222222222222222222', queueSha: '3333333333333333333333333333333333333333', at: '2026-11-14T19:30:00Z', retested: false, branch: 'queue/pr-533', agent: 'Opus' },
  ],
  lastLanded: ['claude/live-clear-backlog', 'claude/land-skin-builds'],
  enlisted: [],
};
const CONTROL_IN = {
  $axf: 'merge-queue-control@1', updatedAt: '2026-11-14T22:05:00Z',
  order: [540, 541],
  removed: { 535: { why: 'waiting for the skins build', head: 'f535f535f535f535f535f535f535f535f535f535', at: '2026-11-14T21:50:00Z' } },
  kicked: { 537: { why: '#537 broke CI when tested on top of main (failed: android / conformance). Run: https://github.com/MossesX/AmberX-AXF/actions/runs/8990', head: 'e537e537e537e537e537e537e537e537e537e537', at: '2026-11-14T21:40:00Z' } },
  added: [543],
};
/** A stack-mode queue (the Nov 4 shape): two queue/pr-* refs, the second built on the first. */
const STACK_IN = {
  $axf: 'merge-queue@1', mode: 'stack', mainSha: 'abcabcabcabcabcabcabcabcabcabcabcabcabca',
  stack: [
    { pr: 600, head: 'a600a600a600a600a600a600a600a600a600a600', ahead: [], sha: '6000600060006000600060006000600060006000', base: 'abcabcabcabcabcabcabcabcabcabcabcabcabca', builtAt: '2026-11-14T21:00:00Z', startedAt: '2026-11-14T21:01:00Z', ci: 'success', failing: [], runUrl: 'https://x/run/600' },
    { pr: 601, head: 'a601a601a601a601a601a601a601a601a601a601', ahead: [600], sha: '6010601060106010601060106010601060106010', base: '6000600060006000600060006000600060006000', builtAt: '2026-11-14T21:00:00Z', ci: 'running', failing: [] },
  ],
  items: [
    { pr: 600, title: 'First', branch: 'claude/first', head: 'a600a600a600a600a600a600a600a600a600a600', build: 'first', state: 'passed', ci: 'success', queueBranch: 'queue/pr-600', queueSha: '6000600060006000600060006000600060006000', ahead: [], etaMin: 1 },
    { pr: 601, title: 'Second', branch: 'claude/second', head: 'a601a601a601a601a601a601a601a601a601a601', build: 'second', state: 'testing', ci: 'running', queueBranch: 'queue/pr-601', queueSha: '6010601060106010601060106010601060106010', ahead: [600], etaMin: 7 },
    { pr: 602, title: 'Third', branch: 'claude/third', head: 'a602a602a602a602a602a602a602a602a602a602', build: 'third', state: 'waiting', ci: '', etaMin: 21 },
  ],
  waiting: [], kicked: [], merged: [],
};
const IN = { batch: { queue: QUEUE_IN, control: CONTROL_IN, at: AT }, stack: { queue: STACK_IN, control: {}, at: AT }, empty: { queue: {}, control: {}, at: AT } };
const actual = Object.fromEntries(Object.entries(IN).map(([k, c]) => [k, L.migrateMergeQueue(c.queue, c.control, { at: c.at })]));
if (WRITE) { writeFileSync(FIX, `${JSON.stringify({ $axf: 'landing-line-migrate@1', note: 'Generated by framework/spec/check-landing-line.mjs --write; every port replays `in` (merge-queue@1 state + control) and must answer `out` (landing-line@1 + what to drop).', in: IN, out: actual }, null, 1)}\n`); console.log(`wrote ${FIX}`); }
const fx = JSON.parse(readFileSync(FIX, 'utf8'));
t('fixture inputs are the ones in this file', () => assert.ok(same(fx.in, IN), 'inputs drifted: run with --write'));
for (const k of Object.keys(fx.out)) t(`fixture replay: ${k}`, () => assert.deepEqual(actual[k], fx.out[k]));

// ------------------------------------------------------------------ a small schema check (no ajv on the host)

/** Enough of JSON Schema for this record: type, const, enum, required, properties, items, pattern, anyOf, $ref into $defs. */
function validate(schema, v, path = '$', errs = []) {
  const s = schema.$ref ? SCHEMA.$defs[schema.$ref.split('/').pop()] : schema;
  const type = Array.isArray(v) ? 'array' : v === null ? 'null' : Number.isInteger(v) ? 'integer' : typeof v;
  if (s.const !== undefined && v !== s.const) errs.push(`${path}: not ${s.const}`);
  if (s.type && !(s.type === type || (s.type === 'number' && type === 'integer'))) errs.push(`${path}: ${type}, want ${s.type}`);
  if (s.enum && !s.enum.includes(v)) errs.push(`${path}: ${JSON.stringify(v)} not in enum`);
  if (s.pattern && typeof v === 'string' && !new RegExp(s.pattern).test(v)) errs.push(`${path}: ${v} fails ${s.pattern}`);
  if (s.maxLength && typeof v === 'string' && v.length > s.maxLength) errs.push(`${path}: too long`);
  if (s.minimum !== undefined && typeof v === 'number' && v < s.minimum) errs.push(`${path}: below ${s.minimum}`);
  if (s.maxItems && Array.isArray(v) && v.length > s.maxItems) errs.push(`${path}: over ${s.maxItems} items`);
  if (s.anyOf && !s.anyOf.some((o) => !validate(o, v, path, []).length)) errs.push(`${path}: matches none of anyOf`);
  if (type === 'object' && v) {
    for (const r of s.required || []) if (!(r in v)) errs.push(`${path}.${r}: missing`);
    for (const [k, sub] of Object.entries(s.properties || {})) if (k in v) validate(sub, v[k], `${path}.${k}`, errs);
  }
  if (Array.isArray(v) && s.items) v.forEach((x, i) => validate(s.items, x, `${path}[${i}]`, errs));
  return errs;
}
const schemaOk = (line, name) => { const errs = validate(SCHEMA, line); assert.deepEqual(errs, [], `${name} fails the schema`); assert.deepEqual(L.validateLine(line), { ok: true, errors: [] }, `${name} fails validateLine`); };

t('schema and engine agree on the vocabularies', () => {
  assert.deepEqual(SCHEMA.$defs.state.enum, [...L.STATES]);
  assert.deepEqual(SCHEMA.$defs.inFlight.enum, [...L.IN_FLIGHT]);
  assert.deepEqual(SCHEMA.$defs.terminal.enum, [...L.TERMINAL]);
  assert.deepEqual(SCHEMA.$defs.attemptResult.enum, [...L.ATTEMPT_RESULTS]);
  assert.deepEqual(SCHEMA.$defs.fixLinkState.enum, [...L.FIX_LINK_STATES]);
  assert.deepEqual(SCHEMA.$defs.onMain.enum, [...L.ON_MAIN]);
  assert.deepEqual(SCHEMA.$defs.smokeState.enum, [...L.SMOKE_STATES]);
  for (const st of L.AFTER_FIX_FLOW) assert.ok(L.STATES.includes(st) && L.EVENTS.includes(st), st);
  for (const st of L.ON_MAIN) assert.ok(L.IN_FLIGHT.includes(st) && L.LIVE.includes(st), st);
  assert.ok(L.LIVE.includes('fix-merge-failed') && !L.IN_FLIGHT.includes('fix-merge-failed'), 'a failed fix merge is off main: the slot is free');
  for (const st of L.FIX_FLOW) assert.ok(L.STATES.includes(st), st);
  assert.deepEqual(SCHEMA.$defs.event.enum, [...L.EVENTS]);
  assert.equal(SCHEMA.properties.$axf.const, L.LINE_FRAME);
  assert.equal(SCHEMA.$defs.entry.properties.$axf.const, L.ENTRY_FRAME);
  assert.equal(SCHEMA.$defs.attempt.properties.$axf.const, L.ATTEMPT_FRAME);
  for (const s of L.STATES) { assert.ok(L.STATE_LABEL[s], `label ${s}`); assert.ok(L.STATE_TONE[s], `tone ${s}`); }
});
for (const k of Object.keys(actual)) t(`migrated line fits the schema: ${k}`, () => schemaOk(actual[k].line, k));

// ------------------------------------------------------------------ migration: order kept, history kept, stack fields gone

t('migration: the queue order is the line order, held PRs behind, nothing in flight', () => {
  const { line, drop, notes } = actual.batch;
  assert.deepEqual(line.entries.map((e) => e.id), ['pr-540', 'pr-541', 'pr-543', 'pr-539', 'pr-537', 'pr-535', 'pr-544', 'pr-545']);
  assert.deepEqual(line.entries.map((e) => e.state), ['waiting', 'waiting', 'waiting', 'waiting', 'fix-filed', 'paused', 'waiting', 'waiting']);
  assert.equal(L.inFlight(line), null);
  assert.equal(L.next(line).id, 'pr-540'); // the runner starts the front one; its batch run is not reused
  assert.equal(line.entries[0].attempts[0].result, 'aborted');
  assert.match(line.entries[0].attempts[0].why, /queue\/batch/);
  assert.equal(line.entries[2].note, 'conflicts in code with #540; goes in the next batch');
  assert.equal(line.entries[2].attempts.length, 0);
  assert.equal(line.entries[6].hold, 'its screenshots wait for Brett in UI Review');
  assert.equal(line.entries[7].hold, 'it is a draft');
  assert.equal(line.mainSha, QUEUE_IN.mainSha);
  assert.deepEqual(line.migratedFrom, { frame: 'merge-queue@1', at: AT, entries: 8, landed: 3 });
  assert.deepEqual(drop.branches, ['queue/batch']);
  assert.deepEqual(drop.files, ['merge-queue.json', 'merge-queue-control.json']);
  assert.ok(notes.some((x) => /manual order/.test(x)) && notes.some((x) => /add back/.test(x)));
});
t('migration: a kick-out is a fix-filed entry with its words and one red attempt; a hand removal is paused', () => {
  const { line } = actual.batch;
  const k = line.entries.find((e) => e.id === 'pr-537');
  assert.equal(k.state, 'fix-filed');
  assert.equal(k.since, '2026-11-14T21:40:00Z');
  assert.equal(k.outcome.kind, 'ci');
  assert.match(k.outcome.text, /#537 broke CI/);
  assert.equal(k.attempts.length, 1);
  assert.equal(k.attempts[0].result, 'red');
  assert.equal(k.attempts[0].runUrl, 'https://github.com/MossesX/AmberX-AXF/actions/runs/8990');
  assert.equal(k.fix.id, 'fix-voice-wake-word-e537e53');
  assert.equal(k.fix.kind, 'ci');
  const p = line.entries.find((e) => e.id === 'pr-535');
  assert.equal(p.state, 'paused');
  assert.equal(p.outcome.text, 'waiting for the skins build');
  assert.equal(p.pausedFrom, 'waiting');
  assert.ok(!line.entries.some((e) => e.pr === 530), 'a kicked PR that is no longer open is not in the line');
});
t('migration: merged PRs are landed history, oldest first, with the queue commit kept as legacy', () => {
  const { line } = actual.batch;
  assert.deepEqual(line.history.map((h) => h.id), ['pr-533', 'pr-538', 'pr-536']);
  assert.ok(line.history.every((h) => h.state === 'landed' && h.attempts[0].result === 'landed'));
  assert.equal(line.history[1].landedSha, QUEUE_IN.mainSha);
  assert.deepEqual(line.history[1].legacy.batch, [538, 536]);
  assert.match(line.history[1].attempts[0].note, /batch of 2/);
  assert.equal(line.history[0].legacy.branch, 'queue/pr-533');
});
t('migration: stack fields are gone from every entry; what the old record said stays under legacy', () => {
  for (const e of [...actual.batch.line.entries, ...actual.stack.line.entries]) {
    for (const f of L.LEGACY_STACK_FIELDS) assert.ok(!(f in e) || f === 'state', `${e.id} still has ${f}`);
    assert.ok(!('etaMin' in e) && !('ahead' in e) && !('queueSha' in e));
  }
  const s = actual.stack;
  assert.deepEqual(s.line.entries.map((e) => e.id), ['pr-600', 'pr-601', 'pr-602']);
  assert.deepEqual(s.line.entries.map((e) => e.state), ['waiting', 'waiting', 'waiting']);
  assert.deepEqual(s.line.entries[1].legacy.ahead, [600]);
  assert.deepEqual(s.drop.branches, ['queue/pr-600', 'queue/pr-601']);
  assert.equal(s.line.entries[0].attempts[0].result, 'aborted'); // a green stack run is not a landing: it lands on its own run
  assert.match(s.line.entries[0].attempts[0].why, /queue\/pr-600 \(60006000\)/);
  assert.equal(s.line.entries[2].attempts.length, 0);
});
t('migration: an empty or missing queue is an empty line; running it twice adds nothing', () => {
  assert.deepEqual(actual.empty.line.entries, []);
  assert.deepEqual(actual.empty.line.history, []);
  assert.deepEqual(actual.empty.drop.branches, []);
  const again = L.migrateMergeQueue(QUEUE_IN, CONTROL_IN, { at: AT });
  assert.deepEqual(again.line, actual.batch.line);
});

// ------------------------------------------------------------------ the state machine

const sha = (c, k = 0) => `${c}${String(k)}`.padEnd(40, c);
const add = (line, pr, k, extra = {}) => L.transition(line, { type: 'add', at: T(0), entry: { pr, build: `b${pr}`, branch: `claude/b${pr}`, title: `Build ${pr}`, head: sha(k), ...extra } });
const run = (conclusion, head, name = 'ci', status = 'completed', extra = {}) => ({ name, status, conclusion, head_sha: head, html_url: `https://x/run/${name}`, ...extra });
const fresh = () => { let l = L.emptyLine(T(0)); l = add(l, 701, '1'); l = add(l, 702, '2'); l = add(l, 703, '3'); return l; };
const fly = (l, id, k) => {
  l = L.transition(l, { type: 'start', id, at: T(k), mainSha: sha('f', k) });
  l = L.transition(l, { type: 'merged-main', id, at: T(k + 1), sha: sha('a', k) });
  l = L.transition(l, { type: 'regenerated', id, at: T(k + 2), head: sha('b', k) });
  return l;
};

t('transitions: the happy path, one attempt, the entry retires into history', () => {
  let l = fresh();
  assert.equal(L.next(l).id, 'pr-701');
  l = fly(l, 'pr-701', 1);
  assert.equal(l.entries[0].state, 'checking');
  assert.equal(l.entries[0].head, sha('b', 1));
  assert.equal(L.next(l), null, 'nothing starts while one is in flight');
  assert.throws(() => L.transition(l, { type: 'start', id: 'pr-702', at: T(4) }), /one at a time/);
  l = L.transition(l, { type: 'check', id: 'pr-701', at: T(4), runs: [run('success', sha('b', 1))] });
  assert.equal(l.entries[0].state, 'landing');
  l = L.transition(l, { type: 'landed', id: 'pr-701', at: T(5), sha: sha('f', 2) });
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-702', 'pr-703']);
  assert.equal(l.history[0].state, 'landed');
  assert.equal(l.history[0].landedSha, sha('f', 2));
  assert.deepEqual(l.history[0].attempts.map((a) => [a.n, a.result, a.steps]), [[1, 'landed', ['merging-main', 'regenerating', 'checking', 'landing', 'landed']]]);
  assert.equal(L.next(l).id, 'pr-702');
  schemaOk(l, 'happy path');
  // adding the landed head again is a no-op; a new head is a new entry
  assert.equal(add(l, 701, '1', { head: sha('b', 1) }).entries.length, 2);
  assert.equal(add(l, 701, '9').entries.length, 3);
});
t('transitions: the engine never mutates its input', () => {
  const l = fresh(); const snap = JSON.stringify(l);
  fly(l, 'pr-701', 1);
  assert.equal(JSON.stringify(l), snap);
});
t('transitions: every illegal move throws with the state named', () => {
  let l = fresh();
  for (const type of ['merged-main', 'regenerated', 'check', 'land', 'landed', 'land-rejected', 'resume', 'rejoin', 'main-moved', 'merged-after-fix', 'smoke-running', 'smoke-passed', 'fix-merge-failed']) assert.throws(() => L.transition(l, { type, id: 'pr-701', at: T(1) }), /not allowed from waiting/, type);
  assert.throws(() => L.transition(l, { type: 'nope', id: 'pr-701' }), /unknown event/);
  assert.throws(() => L.transition(l, { type: 'start', id: 'pr-999', at: T(1) }), /no entry/);
  l = fly(l, 'pr-701', 1);
  assert.throws(() => L.transition(l, { type: 'start', id: 'pr-701', at: T(4) }), /not allowed from checking/);
  assert.throws(() => L.transition(l, { type: 'land', id: 'pr-701', at: T(4) }), /not green/);
  assert.throws(() => L.transition(l, { type: 'conflict', id: 'pr-701', at: T(4) }), /not allowed from checking/);
});
t('transitions: the line off holds new starts; the one in flight finishes', () => {
  let l = fly(fresh(), 'pr-701', 1);
  l = L.transition(l, { type: 'off', at: T(4), by: 'Brett' });
  assert.equal(L.next(l), null);
  l = L.transition(l, { type: 'check', id: 'pr-701', at: T(5), runs: [run('success', sha('b', 1))] });
  l = L.transition(l, { type: 'landed', id: 'pr-701', at: T(6), sha: sha('f', 2) });
  assert.equal(L.next(l), null, 'off: nothing new starts');
  assert.throws(() => L.transition(l, { type: 'start', id: 'pr-702', at: T(7) }), /line is off/);
  l = L.transition(l, { type: 'on', at: T(8), by: 'Brett' });
  assert.equal(L.next(l).id, 'pr-702');
  assert.equal(L.chip(L.transition(l, { type: 'off', at: T(9) })).paused, true);
});

// ------------------------------------------------------------------ check runs: cancelled / superseded / stale re-run, failure / timed_out are red

t('classifyCheckRun: only success is green and only failure / timed_out are red', () => {
  const h = sha('b', 1);
  const v = (r) => L.classifyCheckRun(r, { head: h });
  assert.deepEqual(v(run('success', h)), { verdict: 'green', reason: 'success', name: 'ci' });
  assert.equal(v(run('neutral', h)).verdict, 'green');
  assert.deepEqual(v(run('failure', h, 'android')), { verdict: 'red', reason: 'failure', name: 'android' });
  assert.equal(v(run('timed_out', h)).verdict, 'red');
  assert.equal(v(run('action_required', h)).verdict, 'red');
  assert.equal(v(run('startup_failure', h)).verdict, 'red');
  assert.deepEqual(v(run('cancelled', h)), { verdict: 'retry', reason: 'cancelled', name: 'ci' });
  assert.deepEqual(v(run('stale', h)), { verdict: 'retry', reason: 'stale', name: 'ci' });
  assert.deepEqual(v(run('success', sha('b', 0))), { verdict: 'retry', reason: 'superseded', name: 'ci' }, 'a run on another head is superseded, even a green one');
  assert.equal(v(run('failure', sha('b', 0))).verdict, 'retry', 'a red run on an old head is not this head\'s failure');
  assert.equal(v(run(null, h, 'ci', 'in_progress')).verdict, 'running');
  assert.equal(v(run(null, h, 'ci', 'queued')).verdict, 'running');
  assert.deepEqual(v(run('skipped', h)), { verdict: 'ignore', reason: 'skipped', name: 'ci' });
  assert.deepEqual(v(run('failure', h, 'CodeRabbit', 'completed', { app: { slug: 'coderabbitai' } })), { verdict: 'ignore', reason: 'not-ours', name: 'CodeRabbit' });
  assert.equal(v(run('', h)).verdict, 'retry', 'completed with no conclusion is not a result');
  assert.equal(L.classifyCheckRun(run('success', h)).verdict, 'green', 'no head to compare: the run counts');
});
t('classifyCheckRuns: red beats running beats retry beats green; nothing ours is none', () => {
  const h = sha('b', 1);
  const c = (runs) => L.classifyCheckRuns(runs, { head: h });
  assert.deepEqual(c([run('success', h, 'a'), run('failure', h, 'b'), run('cancelled', h, 'c')]), { verdict: 'red', failing: ['b'], retry: [] });
  assert.equal(c([run('success', h, 'a'), run(null, h, 'b', 'in_progress'), run('cancelled', h, 'c')]).verdict, 'running');
  assert.deepEqual(c([run('success', h, 'a'), run('cancelled', h, 'c'), run('success', sha('b', 0), 'd')]), { verdict: 'retry', failing: [], retry: ['c: cancelled', 'd: superseded'] });
  assert.equal(c([run('success', h, 'a'), run('skipped', h, 'b')]).verdict, 'green');
  assert.equal(c([run('skipped', h, 'b'), run('failure', h, 'cr', 'completed', { app: { slug: 'coderabbitai' } })]).verdict, 'none');
  assert.equal(c([]).verdict, 'none');
});
t('checking: a cancelled run keeps the entry checking, logs a retry on the attempt, never a failure', () => {
  let l = fly(fresh(), 'pr-701', 1);
  const h = sha('b', 1);
  l = L.transition(l, { type: 'check', id: 'pr-701', at: T(4), runs: [run('cancelled', h)] });
  assert.equal(l.entries[0].state, 'checking');
  assert.equal(l.entries[0].ci.verdict, 'retry');
  l = L.transition(l, { type: 'check', id: 'pr-701', at: T(5), runs: [run('success', sha('b', 0))] }); // superseded (old head)
  l = L.transition(l, { type: 'check', id: 'pr-701', at: T(6), runs: [run('stale', h)] });
  l = L.transition(l, { type: 'check', id: 'pr-701', at: T(7), runs: [run(null, h, 'ci', 'in_progress')] });
  assert.equal(l.entries[0].ci.verdict, 'running');
  assert.equal(l.entries[0].since, T(3), 'running / none do not restart the clock');
  assert.equal(l.entries[0].attempts.length, 1, 'one attempt: re-runs are not new attempts');
  assert.deepEqual(l.entries[0].attempts[0].retries.map((r) => r.why), [['ci: cancelled'], ['ci: superseded'], ['ci: stale']]);
  assert.equal(L.view(l).items[0].retries, 3);
  l = L.transition(l, { type: 'check', id: 'pr-701', at: T(8), runs: [run('success', h)] });
  assert.equal(l.entries[0].state, 'landing');
  assert.ok(!l.entries[0].fix && !l.entries[0].outcome, 'no fix was filed for the cancelled runs');
  schemaOk(l, 'after retries');
});

// ------------------------------------------------------------------ red → fix filed, the line advances

// The fix-PR scenario every port replays (fixtures/landing-line-fix-pr.json): 701 goes red, fix attempt 1 goes red too,
// fix attempt 2 lands, 701 merges right after it with no second CI run (main has not moved: no clash check), the smoke
// test on main passes and it is landed; 702 lands in between (the line moves on).
const H1 = sha('b', 1);
const fixEntry = (n, pr) => ({ pr, build: `fix-b701-${n}`, branch: fixBranchName('b701', n), title: 'Fix CI: Build 701', head: sha('d', n), fixFor: { entry: 'pr-701', build: 'b701', attempt: n, failedHead: H1, failedChecks: ['android', 'conformance'] } });
const FIX_EVENTS = [
  { type: 'start', id: 'pr-701', at: T(1), mainSha: sha('f', 1) },
  { type: 'merged-main', id: 'pr-701', at: T(2), sha: sha('a', 1) },
  { type: 'regenerated', id: 'pr-701', at: T(3), head: H1 },
  { type: 'check', id: 'pr-701', at: T(4), runs: [run('success', H1, 'web'), run('timed_out', H1, 'android'), run('failure', H1, 'conformance')] },
  { type: 'add', at: T(5), entry: fixEntry(1, 801) },
  { type: 'start', id: 'pr-801', at: T(6), mainSha: sha('f', 1) },
  { type: 'merged-main', id: 'pr-801', at: T(7), sha: sha('d', 1) },
  { type: 'regenerated', id: 'pr-801', at: T(8), head: sha('d', 1) },
  { type: 'check', id: 'pr-801', at: T(9), runs: [run('failure', sha('d', 1), 'conformance')] },
  { type: 'start', id: 'pr-702', at: T(10), mainSha: sha('f', 1) },
  { type: 'merged-main', id: 'pr-702', at: T(11), sha: sha('a', 2) },
  { type: 'regenerated', id: 'pr-702', at: T(12), head: sha('b', 2) },
  { type: 'check', id: 'pr-702', at: T(13), runs: [run('success', sha('b', 2))] },
  { type: 'landed', id: 'pr-702', at: T(14), sha: sha('e', 2) },
  { type: 'add', at: T(15), entry: fixEntry(2, 802) },
  { type: 'start', id: 'pr-802', at: T(16), mainSha: sha('e', 2) },
  { type: 'merged-main', id: 'pr-802', at: T(17), sha: sha('d', 2) },
  { type: 'regenerated', id: 'pr-802', at: T(18), head: sha('d', 2) },
  { type: 'check', id: 'pr-802', at: T(19), runs: [run('success', sha('d', 2), 'android'), run('success', sha('d', 2), 'conformance'), run('success', sha('d', 2), 'web')] },
  { type: 'landed', id: 'pr-802', at: T(20), sha: sha('e', 8) },
  { type: 'start', id: 'pr-701', at: T(21), mainSha: sha('e', 8) },
  { type: 'merged-after-fix', id: 'pr-701', at: T(22), sha: sha('e', 1), mainSha: sha('e', 8) },
  { type: 'smoke-running', id: 'pr-701', at: T(23) },
  { type: 'smoke-passed', id: 'pr-701', at: T(24) },
  { type: 'landed', id: 'pr-701', at: T(25) },
];
const FIX_IN = { line: fresh(), events: FIX_EVENTS };
const replay = (line, events, upTo = events.length) => events.slice(0, upTo).reduce((l, ev) => L.transition(l, ev), line);
const fixActual = { line: replay(FIX_IN.line, FIX_EVENTS), states: FIX_EVENTS.map((_, k) => { const l = replay(FIX_IN.line, FIX_EVENTS, k + 1); return Object.fromEntries([...l.entries, ...l.history].map((e) => [e.id, e.state])); }) };
if (WRITE) { writeFileSync(FIX_PR, `${JSON.stringify({ $axf: 'landing-line-fix-pr@1', note: 'Generated by framework/spec/check-landing-line.mjs --write; every port applies `in.events` to `in.line` in order and must answer `out.line`, with `out.states[k]` (entry id → state) after event k. Red CI is fixed by its own PR off main: framework/spec/LANDING-LINE.md.', in: FIX_IN, out: fixActual }, null, 1)}\n`); console.log(`wrote ${FIX_PR}`); }
const fxFix = JSON.parse(readFileSync(FIX_PR, 'utf8'));
t('fix PR fixture: inputs are the ones in this file', () => assert.ok(same(fxFix.in, FIX_IN), 'inputs drifted: run with --write'));
t('fix PR fixture replay: the line and every state on the way', () => { assert.deepEqual(fixActual.line, fxFix.out.line); assert.deepEqual(fixActual.states, fxFix.out.states); });
t('fix PR fixture: every line on the way fits the schema', () => { for (let k = 1; k <= FIX_EVENTS.length; k++) schemaOk(replay(FIX_IN.line, FIX_EVENTS, k), `after event ${k}`); });

t('red CI: the entry is fix-pending with fix attempt 1 off main; nothing is filed on its branch; the line moves on', () => {
  const l = replay(fresh(), FIX_EVENTS, 4);
  const e = l.entries[0];
  assert.equal(e.state, 'fix-pending');
  assert.equal(e.outcome.kind, 'ci');
  assert.match(e.outcome.text, /#701 broke CI when landed on main \(failed: android, conformance\)\. Run: https:\/\/x\/run\/web/);
  assert.deepEqual({ id: e.fix.id, branch: e.fix.branch, base: e.fix.base, attempt: e.fix.attempt, priority: e.fix.priority, kind: e.fix.kind }, { id: 'fix-b701-1', branch: 'fix/b701-1', base: 'main', attempt: 1, priority: 'P0', kind: 'ci' });
  assert.notEqual(e.fix.branch, e.branch, 'the fix never goes onto the build\'s own branch');
  assert.deepEqual(e.fixes, [{ n: 1, build: 'fix-b701-1', branch: 'fix/b701-1', pr: 0, state: 'fix-pending', at: T(4), failedHead: H1, failedChecks: ['android', 'conformance'], runUrl: 'https://x/run/web' }]);
  assert.equal(e.attempts[0].result, 'red');
  assert.deepEqual(e.attempts[0].steps.slice(-2), ['checking', 'ci-red']);
  assert.equal(e.attempts[0].fix, 'fix-b701-1');
  assert.equal(L.inFlight(l), null);
  assert.equal(L.next(l).id, 'pr-702', 'the line moves on; the red one keeps its place');
  assert.equal(L.chip(l).fixes, 1); assert.equal(L.chip(l).tone, 'warning');
});
t('red CI: no re-run on the branch and no hand fix: check, rejoin, land and start are refused while the fix is on its way', () => {
  const l = replay(fresh(), FIX_EVENTS, 4);
  for (const ev of [{ type: 'check', runs: [run('success', H1)] }, { type: 'rejoin', head: sha('c', 9) }, { type: 'land' }, { type: 'start' }, { type: 'regenerated', head: sha('c', 9) }, { type: 'merged-main', sha: sha('c', 9) }]) assert.throws(() => L.transition(l, { ...ev, id: 'pr-701', at: T(5) }), /not allowed from fix-pending/, ev.type);
  assert.deepEqual(L.mayCheck(l.entries[0], H1).ok, false);
  assert.match(L.mayCheck(l.entries[0], sha('c', 9)).why, /no re-run without a landed fix \(fix attempt 1 is fix-pending\)/);
  assert.equal(L.mayCheck(fresh().entries[0]).ok, true, 'a head with no verdict yet runs CI once');
});
t('fix build: it goes in right ahead of its original, which is fix-open; a fix for nobody is refused', () => {
  const l = replay(fresh(), FIX_EVENTS, 5);
  assert.deepEqual(l.entries.map((x) => `${x.id}:${x.state}`), ['pr-801:waiting', 'pr-701:fix-open', 'pr-702:waiting', 'pr-703:waiting']);
  assert.deepEqual(l.entries[1].fixes.map((f) => [f.n, f.pr, f.state]), [[1, 801, 'fix-open']]);
  assert.equal(L.next(l).id, 'pr-801', 'the fix is up before anything behind its original');
  assert.throws(() => L.transition(fresh(), { type: 'add', at: T(5), entry: fixEntry(1, 801) }), /no entry waits for fix attempt 1/);
  assert.throws(() => L.transition(l, { type: 'add', at: T(6), entry: fixEntry(2, 802) }), /no entry waits for fix attempt 2/);
  // behind the one in flight: 702 took the slot while the fix was being built
  let busy = fly(replay(fresh(), FIX_EVENTS, 4), 'pr-702', 5);
  busy = L.transition(busy, { type: 'add', at: T(9), entry: fixEntry(1, 801) });
  assert.deepEqual(busy.entries.map((x) => x.id), ['pr-801', 'pr-701', 'pr-702', 'pr-703']);
  assert.equal(L.next(busy), null, 'one at a time: the fix waits for the slot');
});
t('fix red: the fix leaves as ci-red, attempt 2 is filed off main, never a fix on the fix; from attempt 3 it is said out loud', () => {
  let l = replay(fresh(), FIX_EVENTS, 9);
  const gone = l.history.at(-1);
  assert.equal(gone.id, 'pr-801'); assert.equal(gone.state, 'ci-red'); assert.equal(gone.attempts[0].result, 'red'); assert.ok(!gone.fix && !gone.fixes);
  const e = L.findEntry(l, 'pr-701');
  assert.equal(e.state, 'fix-pending');
  assert.deepEqual(e.fixes.map((f) => [f.n, f.build, f.branch, f.state]), [[1, 'fix-b701-1', 'fix/b701-1', 'ci-red'], [2, 'fix-b701-2', 'fix/b701-2', 'fix-pending']]);
  assert.deepEqual(e.fixes[1].failedChecks, ['android', 'conformance'], 'attempt 2 is still for the original red checks');
  assert.equal(e.fixes[1].failedHead, H1);
  assert.equal(e.fix.id, 'fix-b701-2'); assert.match(e.fix.text, /Fix attempt 1 for #701 was red \(conformance\): attempt 2, again off main/);
  assert.ok(!e.needsLook);
  assert.equal(L.inFlight(l), null); assert.equal(L.next(l).id, 'pr-702');
  // attempts 2 and 3 red as well: the chain has no cap, and attempt 3 raises the banner flag
  for (const n of [2, 3]) {
    l = L.transition(l, { type: 'add', at: T(20 + n), entry: fixEntry(n, 800 + n) });
    l = fly(l, `pr-${800 + n}`, 30 + n * 3);
    l = L.transition(l, { type: 'check', id: `pr-${800 + n}`, at: T(40 + n), runs: [run('failure', sha('b', 30 + n * 3), 'conformance')] });
  }
  const e3 = L.findEntry(l, 'pr-701');
  assert.deepEqual(e3.fixes.map((f) => f.state), ['ci-red', 'ci-red', 'ci-red', 'fix-pending']);
  assert.equal(e3.needsLook, true); assert.deepEqual(L.chip(l).needsLook, ['pr-701']);
  assert.equal(L.view(l).items.find((x) => x.id === 'pr-701').fixAttempt, 4);
  assert.equal(L.view(l).redFixes.length, 3);
  schemaOk(l, 'after three red fixes');
});
// The merge-after-fix scenarios every port replays (fixtures/landing-line-merge-after-fix.json). Both start where the
// fix-PR fixture stands after event 20 (fix #802 landed as e8, 701 is fix-landed).
//   mainMoved:    something else landed on main in between: the merge needs the clash check, then smoke passes, landed.
//   smokeFailed:  the smoke test fails: the merge is reverted, 701 is fix-merge-failed, the line moves on (703 lands),
//                 the Fable fix lands on the branch (a new head), 701 rejoins and gets its one CI run on that head.
const AFTER_FIX_BASE = replay(fresh(), FIX_EVENTS, 20);
const MERGE = sha('e', 1); const REVERT = sha('e', 5);
const AFTER_FIX_CASES = {
  mainMoved: [
    { type: 'start', id: 'pr-701', at: T(21), mainSha: sha('e', 8) },
    { type: 'main-moved', id: 'pr-701', at: T(22), mainSha: sha('e', 9) },
    { type: 'merged-after-fix', id: 'pr-701', at: T(23), sha: MERGE, clash: 'clean' },
    { type: 'smoke-running', id: 'pr-701', at: T(24), checks: ['lander', 'pipeline', 'account-switch', 'console-health'] },
    { type: 'smoke-passed', id: 'pr-701', at: T(25) },
    { type: 'landed', id: 'pr-701', at: T(26) },
  ],
  smokeFailed: [
    { type: 'start', id: 'pr-701', at: T(21), mainSha: sha('e', 8) },
    { type: 'merged-after-fix', id: 'pr-701', at: T(22), sha: MERGE, mainSha: sha('e', 8) },
    { type: 'smoke-running', id: 'pr-701', at: T(23) },
    { type: 'fix-merge-failed', id: 'pr-701', at: T(24), failedChecks: ['lander', 'console-health'], revertSha: REVERT },
    { type: 'start', id: 'pr-703', at: T(25), mainSha: REVERT },
    { type: 'merged-main', id: 'pr-703', at: T(26), sha: sha('a', 3) },
    { type: 'regenerated', id: 'pr-703', at: T(27), head: sha('b', 3) },
    { type: 'check', id: 'pr-703', at: T(28), runs: [run('success', sha('b', 3))] },
    { type: 'landed', id: 'pr-703', at: T(29), sha: sha('e', 3) },
    { type: 'rejoin', id: 'pr-701', at: T(30), head: sha('c', 7) },
    { type: 'start', id: 'pr-701', at: T(31), mainSha: sha('e', 3) },
    { type: 'merged-main', id: 'pr-701', at: T(32), sha: sha('a', 7) },
    { type: 'regenerated', id: 'pr-701', at: T(33), head: sha('b', 7) },
    { type: 'check', id: 'pr-701', at: T(34), runs: [run('success', sha('b', 7), 'android'), run('success', sha('b', 7), 'conformance'), run('success', sha('b', 7), 'web')] },
    { type: 'landed', id: 'pr-701', at: T(35), sha: sha('e', 7) },
  ],
};
const statesOf = (l) => Object.fromEntries([...l.entries, ...l.history].map((e) => [e.id, e.state]));
const AFTER_FIX_IN = Object.fromEntries(Object.entries(AFTER_FIX_CASES).map(([k, events]) => [k, { line: AFTER_FIX_BASE, events }]));
const afterFixActual = Object.fromEntries(Object.entries(AFTER_FIX_IN).map(([k, c]) => [k, { line: replay(c.line, c.events), states: c.events.map((_, i) => statesOf(replay(c.line, c.events, i + 1))) }]));
if (WRITE) { writeFileSync(AFTER_FIX, `${JSON.stringify({ $axf: 'landing-line-merge-after-fix@1', note: 'Generated by framework/spec/check-landing-line.mjs --write; for every case a port applies `in.<case>.events` to `in.<case>.line` in order and must answer `out.<case>.line`, with `out.<case>.states[k]` (entry id → state) after event k. The original merges right after its green fix with no second CI run, a smoke test on main decides: framework/spec/LANDING-LINE.md.', in: AFTER_FIX_IN, out: afterFixActual }, null, 1)}\n`); console.log(`wrote ${AFTER_FIX}`); }
const fxAfter = JSON.parse(readFileSync(AFTER_FIX, 'utf8'));
t('merge-after-fix fixture: inputs are the ones in this file', () => assert.ok(same(fxAfter.in, AFTER_FIX_IN), 'inputs drifted: run with --write'));
for (const k of Object.keys(AFTER_FIX_CASES)) {
  t(`merge-after-fix fixture replay: ${k}, the line and every state on the way`, () => { assert.deepEqual(afterFixActual[k].line, fxAfter.out[k].line); assert.deepEqual(afterFixActual[k].states, fxAfter.out[k].states); });
  t(`merge-after-fix fixture: every line on the way fits the schema: ${k}`, () => { for (let i = 1; i <= AFTER_FIX_CASES[k].length; i++) schemaOk(replay(AFTER_FIX_BASE, AFTER_FIX_CASES[k], i), `${k} after event ${i}`); });
}

t('fix landed: the original is fix-landed, takes the slot next, and merges right away with no second CI run', () => {
  let l = replay(fresh(), FIX_EVENTS, 20);
  const e = L.findEntry(l, 'pr-701');
  assert.equal(e.state, 'fix-landed');
  assert.deepEqual(e.fixes.map((f) => [f.n, f.pr, f.state, f.sha || '']), [[1, 801, 'ci-red', ''], [2, 802, 'fix-landed', sha('e', 8)]]);
  assert.ok(!e.fix && !e.needsLook);
  assert.equal(L.next(l).id, 'pr-701', 'ahead of 703, which joined the line before the fix landed');
  l = L.transition(l, FIX_EVENTS[20]);
  assert.equal(L.findEntry(l, 'pr-701').state, 'landing-on-fix'); assert.equal(L.inFlight(l).id, 'pr-701');
  assert.equal(L.findEntry(l, 'pr-701').attempts.at(-1).onFix, 2);
  // no second CI run: a check is refused whatever it says, on the red head or any other, and mayCheck says no
  for (const runs of [[run('success', H1, 'android')], [run('success', sha('c', 1), 'android'), run('success', sha('c', 1), 'conformance')], [run('failure', sha('c', 1), 'web')]]) assert.throws(() => L.transition(l, { type: 'check', id: 'pr-701', at: T(22), runs }), /no second CI run after a green fix \(#802 is on main\)/);
  assert.equal(L.mayCheck(L.findEntry(l, 'pr-701')).ok, false); assert.match(L.mayCheck(L.findEntry(l, 'pr-701'), sha('c', 1)).why, /fix #802 is on main: it merges with no second CI run/);
  assert.equal(L.mayCheck(L.findEntry(l, 'pr-701'), H1).ok, false);
  assert.throws(() => L.transition(l, { type: 'land', id: 'pr-701', at: T(22) }), /not allowed from landing-on-fix/);
  // main has not moved since the fix landed: no clash check, merged right away
  assert.deepEqual(L.afterFixMerge(L.findEntry(l, 'pr-701'), { mainSha: sha('e', 8) }), { ok: true, ci: false, clashCheck: false, why: 'main is still fix #802 (e8eeeeee): merge right away, no second CI run, no clash check' });
  assert.throws(() => L.transition(l, { type: 'merged-after-fix', id: 'pr-701', at: T(22) }), /needs the merge commit/);
  l = L.transition(l, FIX_EVENTS[21]);
  const g = L.findEntry(l, 'pr-701');
  assert.equal(g.state, 'merged-after-fix'); assert.equal(L.inFlight(l).id, 'pr-701', 'on main, it still holds the slot: the smoke test is not done');
  assert.deepEqual(g.afterFix, { fix: 2, pr: 802, fixSha: sha('e', 8), mainSha: sha('e', 8), mainMoved: false, clash: 'not-needed', mergeSha: sha('e', 1), at: T(22) });
  assert.deepEqual(g.ci, { verdict: 'green', at: T(22), by: 'fixed-by-pr', fix: 802, checks: ['android', 'conformance'], rerun: false });
  assert.equal(L.view(l).items.find((x) => x.id === 'pr-701').verdict, 'fixed-by-pr');
  assert.equal(L.next(l), null);
  // its merge is on main: no hand takes it out, and nothing but the smoke test moves it on
  for (const type of ['pause', 'skip', 'remove']) assert.throws(() => L.transition(l, { type, id: 'pr-701', at: T(23) }), /its merge is on main \(merged-after-fix\)/, type);
  for (const type of ['landed', 'smoke-passed', 'fix-merge-failed', 'check', 'rejoin', 'main-moved']) assert.throws(() => L.transition(l, { type, id: 'pr-701', at: T(23), sha: sha('e', 1), failedChecks: ['lander'], revertSha: REVERT, head: sha('c', 9) }), /not allowed from merged-after-fix/, type);
  l = L.transition(l, FIX_EVENTS[22]);
  assert.equal(L.findEntry(l, 'pr-701').state, 'smoke-running');
  assert.deepEqual(L.findEntry(l, 'pr-701').smoke, { state: 'running', checks: ['lander', 'pipeline', 'account-switch', 'console-health'], on: sha('e', 1), startedAt: T(23) });
  assert.deepEqual([...L.SMOKE_CHECKS], ['lander', 'pipeline', 'account-switch', 'console-health']);
  assert.throws(() => L.transition(l, { type: 'landed', id: 'pr-701', at: T(24) }), /not allowed from smoke-running/, 'never landed before the smoke test passed');
  l = L.transition(l, FIX_EVENTS[23]);
  assert.equal(L.findEntry(l, 'pr-701').state, 'smoke-passed'); assert.equal(L.findEntry(l, 'pr-701').smoke.state, 'passed'); assert.equal(L.inFlight(l).id, 'pr-701');
  assert.deepEqual(L.view(l).items.find((x) => x.id === 'pr-701').smoke, { state: 'passed', checks: ['lander', 'pipeline', 'account-switch', 'console-health'] });
  l = L.transition(l, FIX_EVENTS[24]);
  const done = l.history.at(-1);
  assert.equal(done.state, 'landed'); assert.equal(done.landedSha, sha('e', 1), 'the merge commit of merged-after-fix');
  assert.equal(done.outcome.text, 'landed on main as e1eeeeee on top of fix #802, no second CI run; the smoke test passed');
  assert.deepEqual(done.attempts.map((a) => a.result), ['red', 'landed']);
  assert.deepEqual(done.attempts[1].steps, ['landing-on-fix', 'merged-after-fix', 'smoke-running', 'smoke-passed', 'landed']);
  assert.equal(done.attempts[1].mergeSha, sha('e', 1));
  assert.equal(L.next(l).id, 'pr-703');
});
t('main moved in between: the merge needs the clash check first, and only then; a clash is a conflict fix on the branch', () => {
  // main is no longer the fix's merge commit when the slot is taken
  let l = L.transition(AFTER_FIX_BASE, { type: 'start', id: 'pr-701', at: T(21), mainSha: sha('e', 9) });
  const plan = L.afterFixMerge(L.findEntry(l, 'pr-701'), { mainSha: sha('e', 9) });
  assert.deepEqual({ ok: plan.ok, ci: plan.ci, clashCheck: plan.clashCheck }, { ok: true, ci: false, clashCheck: true });
  assert.equal(plan.why, 'main moved to e9eeeeee since fix #802 landed (e8eeeeee): check for a clash, then merge with no second CI run');
  assert.throws(() => L.transition(l, { type: 'merged-after-fix', id: 'pr-701', at: T(22), sha: MERGE }), /main moved to e9eeeeee since fix #802 landed \(e8eeeeee\): check for a clash first/);
  const ok = L.transition(l, { type: 'merged-after-fix', id: 'pr-701', at: T(22), sha: MERGE, clash: 'clean' });
  assert.deepEqual([L.findEntry(ok, 'pr-701').afterFix.clash, L.findEntry(ok, 'pr-701').afterFix.mainMoved, L.findEntry(ok, 'pr-701').ci.rerun], ['clean', true, false], 'a clash check, still no CI run');
  // main moves while it holds the slot: it stays in the same attempt, and the clash check is owed
  l = replay(AFTER_FIX_BASE, AFTER_FIX_CASES.mainMoved, 2);
  assert.equal(L.findEntry(l, 'pr-701').state, 'landing-on-fix'); assert.equal(L.findEntry(l, 'pr-701').attempts.length, 2, 'no new attempt: there is no cycle to go round again');
  assert.throws(() => L.transition(l, { type: 'merged-after-fix', id: 'pr-701', at: T(23), sha: MERGE }), /check for a clash first/);
  const clash = L.transition(l, { type: 'conflict', id: 'pr-701', at: T(23), files: ['framework/core/x.mjs'] });
  assert.equal(L.findEntry(clash, 'pr-701').state, 'fix-filed'); assert.equal(L.findEntry(clash, 'pr-701').fix.kind, 'conflict');
  assert.equal(L.findEntry(clash, 'pr-701').fix.branch, 'claude/b701', 'a clash is resolved on the branch');
  schemaOk(clash, 'a clash with what landed in between');
  // GitHub refused the merge: once more on the fix, main taken as moved (the clash check runs), never a CI run
  l = L.transition(replay(AFTER_FIX_BASE, AFTER_FIX_CASES.smokeFailed, 1), { type: 'land-rejected', id: 'pr-701', at: T(22), why: 'not mergeable' });
  assert.equal(L.findEntry(l, 'pr-701').state, 'landing-on-fix'); assert.equal(L.findEntry(l, 'pr-701').attempts.at(-1).onFix, 2); assert.equal(L.findEntry(l, 'pr-701').attempts.at(-2).result, 'retry');
  assert.throws(() => L.transition(l, { type: 'merged-after-fix', id: 'pr-701', at: T(23), sha: MERGE }), /is not known: check for a clash first/);
  assert.equal(L.findEntry(L.transition(l, { type: 'merged-after-fix', id: 'pr-701', at: T(23), sha: MERGE, mainSha: sha('e', 8) }), 'pr-701').afterFix.clash, 'not-needed', 'main read again and it is still the fix');
  schemaOk(l, 'merge refused on a fix');
  // unknown is not "has not moved": no fix sha or no main sha means the check runs; no landed fix means no merge at all
  assert.equal(L.afterFixMerge(L.findEntry(AFTER_FIX_BASE, 'pr-701')).clashCheck, true);
  assert.deepEqual(L.afterFixMerge(replay(fresh(), FIX_EVENTS, 5).entries[1], { mainSha: sha('e', 8) }), { ok: false, ci: false, clashCheck: false, why: 'fix attempt 1 is fix-open: nothing merges before a fix is on main' });
  assert.equal(L.afterFixMerge(fresh().entries[0]).ok, false);
});
t('smoke test failed: the merge is reverted, the entry is fix-merge-failed with merge sha, revert sha and failed checks, a Fable fix has it', () => {
  let l = replay(AFTER_FIX_BASE, AFTER_FIX_CASES.smokeFailed, 3);
  assert.throws(() => L.transition(l, { type: 'fix-merge-failed', id: 'pr-701', at: T(24), revertSha: REVERT }), /needs the smoke checks that failed/);
  assert.throws(() => L.transition(l, { type: 'fix-merge-failed', id: 'pr-701', at: T(24), failedChecks: ['lander'] }), /needs the revert commit on main/);
  l = L.transition(l, AFTER_FIX_CASES.smokeFailed[3]);
  const e = L.findEntry(l, 'pr-701');
  assert.equal(e.state, 'fix-merge-failed');
  assert.deepEqual(e.fixMerge, { mergeSha: MERGE, revertSha: REVERT, failedChecks: ['lander', 'console-health'], at: T(24), fix: 2, pr: 802, head: H1 });
  assert.deepEqual(e.smoke, { state: 'failed', checks: ['lander', 'pipeline', 'account-switch', 'console-health'], on: MERGE, startedAt: T(23), failed: ['lander', 'console-health'], endedAt: T(24) });
  assert.equal(e.outcome.kind, 'smoke');
  assert.equal(e.outcome.text, '#701 broke the smoke test on main right after it merged on top of fix #802 (failed: lander, console-health). The merge e1eeeeee was reverted on main as e5eeeeee; a Fable fix has it.');
  assert.deepEqual({ id: e.fix.id, kind: e.fix.kind, model: e.fix.model, branch: e.fix.branch, priority: e.fix.priority, failing: e.fix.failing, mergeSha: e.fix.mergeSha, revertSha: e.fix.revertSha, ask: e.fix.ask },
    { id: 'fix-b701-smoke-e1eeeee', kind: 'smoke', model: 'Fable', branch: 'claude/b701', priority: 'P0', failing: ['lander', 'console-health'], mergeSha: MERGE, revertSha: REVERT, ask: 'Fix b701 smoke' });
  assert.equal(e.needsLook, true, 'said out loud: the host alerts');
  assert.ok(!e.ci && !e.afterFix, 'it is off main again: no verdict and no merge stand');
  const a = e.attempts.at(-1);
  assert.deepEqual([a.result, a.mergeSha, a.revertSha, a.failing, a.fix, a.steps], ['reverted', MERGE, REVERT, ['lander', 'console-health'], 'fix-b701-smoke-e1eeeee', ['landing-on-fix', 'merged-after-fix', 'smoke-running', 'fix-merge-failed']]);
  assert.equal(L.inFlight(l), null); assert.equal(L.next(l).id, 'pr-703', 'the revert is on main: the line moves on');
  const v = L.view(l).items.find((x) => x.id === 'pr-701');
  assert.deepEqual([v.label, v.tone, v.fix], ['Fix merge failed', 'danger', 'fix-b701-smoke-e1eeeee']);
  assert.deepEqual(v.fixMerge, { mergeSha: MERGE, revertSha: REVERT, failedChecks: ['lander', 'console-health'], at: T(24) });
  assert.deepEqual(L.chip(l).fixMergeFailed, ['pr-701']); assert.equal(L.chip(l).tone, 'warning'); assert.deepEqual(L.chip(l).needsLook, ['pr-701']);
  // nothing but its fix moves it on: no CI on the head that was merged, no start, no second merge
  for (const ev of [{ type: 'start' }, { type: 'check', runs: [run('success', H1)] }, { type: 'merged-after-fix', sha: MERGE, clash: 'clean' }, { type: 'smoke-running' }, { type: 'land' }, { type: 'landed', sha: MERGE }]) assert.throws(() => L.transition(l, { ...ev, id: 'pr-701', at: T(25) }), /not allowed from fix-merge-failed/, ev.type);
  assert.equal(L.mayCheck(e, sha('c', 7)).ok, false, 'no CI run while the fix is on its way');
  assert.throws(() => L.transition(l, { type: 'rejoin', id: 'pr-701', at: T(25), head: H1 }), /new head/);
  // a pause keeps the place and resumes to fix-merge-failed with its words; a skip by hand stays possible
  let p = L.transition(l, { type: 'pause', id: 'pr-701', at: T(25), by: 'Brett' });
  p = L.transition(p, { type: 'resume', id: 'pr-701', at: T(26), by: 'Brett' });
  assert.equal(L.findEntry(p, 'pr-701').state, 'fix-merge-failed'); assert.equal(L.findEntry(p, 'pr-701').outcome.kind, 'smoke'); schemaOk(p, 'resumed onto a failed fix merge');
  assert.equal(L.transition(l, { type: 'skip', id: 'pr-701', at: T(25), by: 'Brett' }).history.at(-1).state, 'skipped');
  // the fix lands on the branch: it rejoins on the new head and gets its one CI run there, the full cycle
  l = replay(AFTER_FIX_BASE, AFTER_FIX_CASES.smokeFailed, 10);
  const r = L.findEntry(l, 'pr-701');
  assert.equal(r.state, 'waiting'); assert.equal(r.head, sha('c', 7)); assert.ok(!r.fix && !r.outcome && !r.needsLook && !r.smoke);
  assert.equal(r.fixMerge.revertSha, REVERT, 'what the failed merge cost stays on the entry');
  assert.equal(L.mayCheck(r).ok, true); assert.equal(L.mayCheck(r, H1).ok, false, 'never again on the head that was red');
  l = replay(AFTER_FIX_BASE, AFTER_FIX_CASES.smokeFailed);
  const done = l.history.at(-1);
  assert.equal(done.id, 'pr-701'); assert.equal(done.state, 'landed'); assert.equal(done.outcome.text, 'landed on main as e7eeeeee');
  assert.deepEqual(done.attempts.map((x) => x.result), ['red', 'reverted', 'landed']);
  assert.deepEqual(l.history.map((h) => `${h.id}:${h.state}`), ['pr-801:ci-red', 'pr-702:landed', 'pr-802:landed', 'pr-703:landed', 'pr-701:landed']);
});
t('validateLine: an entry on main needs its merge commit, a smoke state its smoke record, fix-merge-failed its record', () => {
  const onMain = replay(AFTER_FIX_BASE, AFTER_FIX_CASES.smokeFailed, 3);
  const strip = (l, f) => ({ ...l, entries: l.entries.map((e) => { const x = { ...e }; if (e.id === 'pr-701') delete x[f]; return x; }) });
  assert.ok(L.validateLine(strip(onMain, 'afterFix')).errors.includes('entry.afterFix missing while smoke-running pr-701'));
  assert.ok(L.validateLine(strip(onMain, 'smoke')).errors.includes('entry.smoke missing while smoke-running pr-701'));
  const failed = replay(AFTER_FIX_BASE, AFTER_FIX_CASES.smokeFailed, 4);
  assert.ok(L.validateLine(strip(failed, 'fixMerge')).errors.includes('entry.fixMerge missing while fix-merge-failed pr-701'));
  assert.equal(L.normFixMerge({ mergeSha: MERGE, revertSha: REVERT, failedChecks: [] }), null); assert.equal(L.normFixMerge({ mergeSha: MERGE, failedChecks: ['lander'] }), null);
  assert.deepEqual(L.normEntry(L.findEntry(failed, 'pr-701')).fixMerge, L.findEntry(failed, 'pr-701').fixMerge, 'normEntry keeps the record');
});
t('hands in the fix flow: pause keeps the place and resumes to where the fix stands; a fix taken out by hand is pending again', () => {
  let l = replay(fresh(), FIX_EVENTS, 5);
  l = L.transition(l, { type: 'pause', id: 'pr-701', at: T(6), by: 'Brett' });
  l = fly(l, 'pr-801', 7);
  l = L.transition(l, { type: 'check', id: 'pr-801', at: T(10), runs: [run('success', sha('b', 7))] });
  l = L.transition(l, { type: 'landed', id: 'pr-801', at: T(11), sha: sha('e', 7) });
  assert.equal(L.findEntry(l, 'pr-701').state, 'paused'); assert.equal(L.findEntry(l, 'pr-701').fixes[0].state, 'fix-landed');
  assert.equal(L.next(l).id, 'pr-702', 'a paused original is passed over');
  l = L.transition(l, { type: 'resume', id: 'pr-701', at: T(12), by: 'Brett' });
  assert.equal(L.findEntry(l, 'pr-701').state, 'fix-landed'); assert.equal(L.next(l).id, 'pr-701');
  schemaOk(l, 'resumed onto a landed fix');
  let g = replay(fresh(), FIX_EVENTS, 5);
  g = L.transition(g, { type: 'remove', id: 'pr-801', at: T(6), why: 'its PR was closed' });
  assert.equal(L.findEntry(g, 'pr-701').state, 'fix-pending'); assert.deepEqual(L.findEntry(g, 'pr-701').fixes.map((f) => [f.n, f.pr, f.state]), [[1, 0, 'fix-pending']]);
  g = L.transition(g, { type: 'add', at: T(7), entry: { ...fixEntry(1, 811), head: sha('d', 5) } });
  assert.equal(L.findEntry(g, 'pr-701').state, 'fix-open'); assert.equal(L.findEntry(g, 'pr-701').fixes[0].pr, 811);
  schemaOk(g, 'the same attempt re-opened');
});
t('red: a code conflict while merging main files a conflict fix with the files', () => {
  let l = L.transition(fresh(), { type: 'start', id: 'pr-701', at: T(1) });
  l = L.transition(l, { type: 'conflict', id: 'pr-701', at: T(2), files: ['framework/ui/axf.css', 'apps/console-web/src/x.tsx'] });
  const e = l.entries[0];
  assert.equal(e.state, 'fix-filed');
  assert.equal(e.outcome.kind, 'conflict');
  assert.equal(e.fix.kind, 'conflict');
  assert.deepEqual(e.fix.files, ['framework/ui/axf.css', 'apps/console-web/src/x.tsx']);
  assert.match(e.fix.text, /conflicts in code \(framework\/ui\/axf.css, apps\/console-web\/src\/x.tsx\)/);
  assert.equal(e.attempts[0].result, 'conflict');
  assert.equal(e.fix.id, 'fix-b701-1011111'); assert.equal(e.fix.priority, 'P1'); assert.equal(e.fix.branch, 'claude/b701');
  assert.equal(L.next(l).id, 'pr-702');
  // the conflict fix lands on the branch: it rejoins, waiting, with a new head and a second attempt when started
  assert.throws(() => L.transition(l, { type: 'rejoin', id: 'pr-701', at: T(5), head: e.head }), /new head/);
  l = L.transition(l, { type: 'rejoin', id: 'pr-701', at: T(5), head: sha('c', 1) });
  assert.equal(l.entries[0].state, 'waiting');
  assert.ok(!l.entries[0].fix && !l.entries[0].outcome);
  l = fly(l, 'pr-701', 6);
  assert.equal(l.entries[0].attempts.length, 2);
  assert.equal(l.entries[0].attempts[1].n, 2);
  assert.equal(l.entries[0].attempts[1].head, sha('c', 1));
  schemaOk(l, 'after rejoin');
});
t('land-clash bounce: a conflict fix\'s files and head give a done build one merge-main step, once per head', () => {
  let l = L.transition(fresh(), { type: 'start', id: 'pr-701', at: T(1), head: 'abc1234abc1234abc1234abc1234abc1234abc12' });
  l = L.transition(l, { type: 'conflict', id: 'pr-701', at: T(2), files: ['framework/spec/check-ci-scope.mjs'] });
  const fix = l.entries[0].fix;
  const steps = Array.from({ length: 27 }, (_, i) => ({ id: `s${i + 1}`, text: `step ${i + 1}`, done: true }));
  const b = { id: 'phone-connect', branch: 'claude/phone-connect', steps };
  const st = clashBounceStep(b, { files: fix.files, head: fix.head });
  assert.equal(st.model, 'Opus');
  assert.match(st.text, /^Merge main into claude\/phone-connect and resolve conflicts in framework\/spec\/check-ci-scope\.mjs \(clash at abc1234\)/);
  assert.equal(clashBounceStep({ ...b, steps: [...steps, { id: 's28', ...st, done: true }] }, { files: fix.files, head: fix.head }), null, 'the same clash never adds a second step');
  assert.equal(clashBounceStep({ ...b, steps: [...steps, { id: 's28', ...st }] }, { files: fix.files, head: 'fff0000fff' }), null, 'steps open: no bounce');
});
t('main moved / merge rejected: the same entry goes round again, a new attempt, nothing else starts', () => {
  let l = fly(fresh(), 'pr-701', 1);
  l = L.transition(l, { type: 'main-moved', id: 'pr-701', at: T(4), mainSha: sha('f', 9) });
  assert.equal(l.entries[0].state, 'merging-main');
  assert.equal(l.entries[0].attempts.length, 2);
  assert.equal(l.entries[0].attempts[0].result, 'retry');
  assert.match(l.entries[0].attempts[0].why, /main moved/);
  assert.equal(L.next(l), null);
  l = L.transition(l, { type: 'merged-main', id: 'pr-701', at: T(5), sha: sha('a', 9) });
  l = L.transition(l, { type: 'regenerated', id: 'pr-701', at: T(6), head: sha('b', 9) });
  l = L.transition(l, { type: 'check', id: 'pr-701', at: T(7), runs: [run('success', sha('b', 9))] });
  l = L.transition(l, { type: 'land-rejected', id: 'pr-701', at: T(8), why: 'main moved' });
  assert.equal(l.entries[0].state, 'merging-main');
  assert.equal(l.entries[0].attempts.length, 3);
  assert.equal(l.entries[0].attempts[1].result, 'retry');
  schemaOk(l, 'after rejections');
});

// ------------------------------------------------------------------ hands: pause / skip / move / remove

t('pause: keeps its place, is passed over, resumes to waiting; pausing the one in flight frees the slot', () => {
  let l = fresh();
  l = L.transition(l, { type: 'pause', id: 'pr-701', at: T(1), why: 'wait for the skins build', by: 'Brett' });
  assert.equal(l.entries[0].state, 'paused');
  assert.equal(l.entries[0].pausedFrom, 'waiting');
  assert.equal(L.next(l).id, 'pr-702', 'a paused entry is passed over');
  assert.throws(() => L.transition(l, { type: 'pause', id: 'pr-701', at: T(2) }), /not allowed from paused/);
  l = L.transition(l, { type: 'resume', id: 'pr-701', at: T(2), by: 'Brett' });
  assert.equal(l.entries[0].state, 'waiting');
  assert.ok(!l.entries[0].pausedFrom && !l.entries[0].outcome);
  assert.equal(L.next(l).id, 'pr-701');
  l = fly(l, 'pr-701', 3);
  l = L.transition(l, { type: 'pause', id: 'pr-701', at: T(6), by: 'Brett' });
  assert.equal(l.entries[0].pausedFrom, 'checking');
  assert.equal(l.entries[0].attempts[0].result, 'aborted');
  assert.equal(L.inFlight(l), null);
  assert.equal(L.next(l).id, 'pr-702');
  schemaOk(l, 'paused in flight');
});
t('skip / remove: out of the line into history; the one in flight aborts its attempt', () => {
  let l = fly(fresh(), 'pr-701', 1);
  l = L.transition(l, { type: 'skip', id: 'pr-701', at: T(4), why: 'superseded by #703', by: 'Brett' });
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-702', 'pr-703']);
  assert.equal(l.history[0].state, 'skipped');
  assert.equal(l.history[0].outcome.text, 'superseded by #703');
  assert.equal(l.history[0].attempts[0].result, 'aborted');
  assert.equal(L.next(l).id, 'pr-702');
  l = L.transition(l, { type: 'remove', id: 'pr-703', at: T(5), why: 'PR closed' });
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-702']);
  assert.equal(l.history[1].outcome.kind, 'removed');
  assert.equal(L.view(l).skipped.length, 2);
  schemaOk(l, 'after skip / remove');
  // a skipped PR comes back when added again
  l = add(l, 701, '1');
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-702', 'pr-701']);
});
t('move / move up: to an index, never ahead of the one in flight', () => {
  let l = fresh();
  l = L.transition(l, { type: 'move', id: 'pr-703', at: T(1), to: 0, by: 'Brett' });
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-703', 'pr-701', 'pr-702']);
  assert.deepEqual(l.entries[0].moved, { at: T(1), by: 'Brett' });
  l = L.transition(l, { type: 'move', id: 'pr-703', at: T(2), to: 99 });
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-701', 'pr-702', 'pr-703']);
  assert.throws(() => L.transition(l, { type: 'move', id: 'pr-703', at: T(2), to: -1 }), /0 = front/);
  l = fly(l, 'pr-701', 3);
  l = L.transition(l, { type: 'move', id: 'pr-703', at: T(6), to: 0 });
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-701', 'pr-703', 'pr-702'], 'the in-flight entry keeps the front');
  l = L.moveUp(l, 'pr-702', { at: T(7), by: 'Brett' });
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-701', 'pr-702', 'pr-703']);
  assert.deepEqual(L.moveUp(l, 'pr-702').entries.map((e) => e.id), ['pr-701', 'pr-702', 'pr-703'], 'cannot pass the one in flight');
  assert.throws(() => L.moveUp(l, 'pr-999'), /no entry/);
  assert.equal(L.next(l), null);
  schemaOk(l, 'after moves');
});
t('holds: a not-ready entry is passed over, never started by force', () => {
  let l = fresh();
  l = { ...l, entries: l.entries.map((e, i) => (i === 0 ? { ...e, hold: 'its screenshots wait for Brett in UI Review' } : e)) };
  assert.equal(L.next(l).id, 'pr-702');
  assert.throws(() => L.transition(l, { type: 'start', id: 'pr-701', at: T(1) }), /held/);
  assert.equal(L.view(l).items[0].why, 'not ready: its screenshots wait for Brett in UI Review');
});
// ------------------------------------------------------------------ a stopped build never blocks the line

// The stopped-build scenario every port replays (fixtures/landing-line-stopped.json). 704 finished while it was stopped
// and joins held; 705 joins after it and still stands ahead; 701 is stopped at the front and gives the place up; 702 is
// stopped while its CI runs and gives the slot up; 703 and 705 land; 701 is released, returns to the front and lands.
const STOP_WHY = 'stopped by Brett: it waits for the skins build';
const stopEntry = (pr, k, hold) => ({ pr, build: `b${pr}`, branch: `claude/b${pr}`, title: `Build ${pr}`, head: sha(k), ...(hold ? { hold } : {}) });
const landIt = (pr, k, t0, main) => [
  { type: 'start', id: `pr-${pr}`, at: T(t0), mainSha: sha('f', main) },
  { type: 'merged-main', id: `pr-${pr}`, at: T(t0 + 1), sha: sha('a', k) },
  { type: 'regenerated', id: `pr-${pr}`, at: T(t0 + 2), head: sha('b', k) },
  { type: 'check', id: `pr-${pr}`, at: T(t0 + 3), runs: [run('success', sha('b', k))] },
  { type: 'landed', id: `pr-${pr}`, at: T(t0 + 4), sha: sha('e', k) },
];
const STOP_EVENTS = [
  { type: 'add', at: T(1), entry: stopEntry(704, '4', STOP_WHY) },
  { type: 'add', at: T(2), entry: stopEntry(705, '5') },
  { type: 'add', at: T(3), entry: stopEntry(701, '1', 'stopped by Brett') },
  { type: 'start', id: 'pr-702', at: T(4), mainSha: sha('f', 1) },
  { type: 'merged-main', id: 'pr-702', at: T(5), sha: sha('a', 2) },
  { type: 'regenerated', id: 'pr-702', at: T(6), head: sha('b', 2) },
  { type: 'check', id: 'pr-702', at: T(7), runs: [run('', sha('b', 2), 'ci', 'in_progress')] },
  { type: 'add', at: T(8), entry: stopEntry(702, '2', 'stopped: its plan changed') },
  ...landIt(703, 3, 9, 1),
  ...landIt(705, 5, 14, 3),
  { type: 'add', at: T(19), entry: stopEntry(701, '1') },
  ...landIt(701, 1, 20, 5),
  { type: 'add', at: T(25), entry: stopEntry(704, '4') },
  { type: 'add', at: T(26), entry: stopEntry(702, '2') },
];
const STOP_IN = { line: fresh(), events: STOP_EVENTS };
const stopStep = (k) => { const l = replay(STOP_IN.line, STOP_EVENTS, k + 1); return { order: l.entries.map((e) => e.id), next: L.next(l)?.id || '', states: Object.fromEntries([...l.entries, ...l.history].map((e) => [e.id, e.state])), why: Object.fromEntries(l.entries.map((e) => [e.id, L.waitReason(l, e)])) }; };
const stopActual = { line: replay(STOP_IN.line, STOP_EVENTS), steps: STOP_EVENTS.map((_, k) => stopStep(k)) };
if (WRITE) { writeFileSync(STOPPED, `${JSON.stringify({ $axf: 'landing-line-stopped@1', note: 'Generated by framework/spec/check-landing-line.mjs --write; every port applies `in.events` to `in.line` in order and must answer `out.line`, with `out.steps[k]` after event k: the line order, the entry the runner starts next, every state, and why each entry waits (waitReason: { code, text }). A stopped build never keeps first place: an `add` with a hold holds it behind the ones that can land, the same `add` without one releases it.', in: STOP_IN, out: stopActual }, null, 1)}\n`); console.log(`wrote ${STOPPED}`); }
const fxStop = JSON.parse(readFileSync(STOPPED, 'utf8'));
t('stopped fixture: inputs are the ones in this file', () => assert.ok(same(fxStop.in, STOP_IN), 'inputs drifted: run with --write'));
t('stopped fixture replay: the line, and the order, next entry, states and reasons on the way', () => { assert.deepEqual(stopActual.line, fxStop.out.line); assert.deepEqual(stopActual.steps, fxStop.out.steps); });
t('stopped fixture: every line on the way fits the schema', () => { for (let k = 1; k <= STOP_EVENTS.length; k++) schemaOk(replay(STOP_IN.line, STOP_EVENTS, k), `after event ${k}`); });
t('stopped: a build that finished while stopped joins held, behind every entry that can land, and later builds stand ahead of it', () => {
  const s = stopActual.steps;
  assert.deepEqual(s[0].order, ['pr-701', 'pr-702', 'pr-703', 'pr-704']);
  assert.deepEqual(s[0].why['pr-704'], { code: 'held', text: `held: ${STOP_WHY}. It returns to the line when it is released.` });
  assert.deepEqual(s[1].order, ['pr-701', 'pr-702', 'pr-703', 'pr-705', 'pr-704'], '705 joined after the held one and still stands ahead of it');
  // alone in the line a held entry is first by place only: nothing is started, and the next one to join goes ahead
  let l = L.transition(L.emptyLine(T(0)), { type: 'add', at: T(1), entry: stopEntry(704, '4', STOP_WHY) });
  assert.equal(L.next(l), null);
  l = L.transition(l, { type: 'add', at: T(2), entry: stopEntry(705, '5') });
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-705', 'pr-704']); assert.equal(L.next(l).id, 'pr-705');
});
t('stopped: the first entry, stopped, gives first place up at once and the next one lands', () => {
  const s = stopActual.steps;
  assert.equal(fresh().entries[0].id, 'pr-701');
  assert.deepEqual(s[2].order, ['pr-702', 'pr-703', 'pr-705', 'pr-701', 'pr-704'], 'held ones behind, oldest first');
  assert.equal(s[2].next, 'pr-702'); assert.equal(s[2].why['pr-701'].code, 'held'); assert.equal(s[2].states['pr-701'], 'waiting');
  assert.deepEqual(s[2].why['pr-702'], { code: 'next', text: 'next to land' });
  assert.deepEqual(s[2].why['pr-703'], { code: 'behind', text: 'behind build b702 (#702)' });
  const l = replay(STOP_IN.line, STOP_EVENTS, 3);
  assert.throws(() => L.transition(l, { type: 'start', id: 'pr-701', at: T(4) }), /held: stopped by Brett/);
  assert.deepEqual(L.transition(l, { type: 'add', at: T(4), entry: stopEntry(701, '1', 'stopped by Brett') }), l, 'the same stop again changes nothing');
});
t('stopped: an entry stopped while it is in flight gives the slot up (attempt aborted, never a failure) and the line moves on', () => {
  const s = stopActual.steps;
  assert.deepEqual(s[6].why['pr-702'], { code: 'ci', text: 'waiting on CI' }); assert.equal(s[6].why['pr-703'].text, 'behind build b702 (#702)');
  assert.deepEqual(s[7].order, ['pr-703', 'pr-705', 'pr-701', 'pr-702', 'pr-704']); assert.equal(s[7].next, 'pr-703'); assert.equal(s[7].states['pr-702'], 'waiting');
  const e = L.findEntry(replay(STOP_IN.line, STOP_EVENTS, 8), 'pr-702');
  assert.equal(e.attempts[0].result, 'aborted'); assert.match(e.attempts[0].why, /^stopped while checking: stopped: its plan changed/); assert.ok(!e.ci && !e.fixes, 'no verdict, no fix: it was stopped, it did not fail');
  assert.deepEqual(s[12].states, { 'pr-705': 'waiting', 'pr-701': 'waiting', 'pr-702': 'waiting', 'pr-704': 'waiting', 'pr-703': 'landed' });
  assert.equal(s[17].states['pr-705'], 'landed'); assert.equal(s[17].next, '', 'only held entries are left: nothing starts, nothing is blocked');
});
t('stopped: released, it returns to the line at its place by age and lands; a release never passes the one in flight', () => {
  const s = stopActual.steps;
  assert.deepEqual(s[18].order, ['pr-701', 'pr-702', 'pr-704']); assert.equal(s[18].next, 'pr-701'); assert.deepEqual(s[18].why['pr-701'], { code: 'next', text: 'next to land' });
  assert.equal(s[23].states['pr-701'], 'landed');
  assert.deepEqual(s[25].order, ['pr-702', 'pr-704'], 'both released: back in the order they joined'); assert.equal(s[25].next, 'pr-702');
  assert.ok(!stopActual.line.entries.some((e) => e.hold));
  // 701 is released while 702 is in flight and 703 (younger) waits: it goes ahead of 703, behind 702
  let l = L.transition(fresh(), { type: 'add', at: T(1), entry: stopEntry(701, '1', 'stopped by Brett') });
  l = fly(l, 'pr-702', 2);
  l = L.transition(l, { type: 'add', at: T(6), entry: stopEntry(701, '1') });
  assert.deepEqual(l.entries.map((e) => e.id), ['pr-702', 'pr-701', 'pr-703']); assert.equal(L.inFlight(l).id, 'pr-702');
  assert.deepEqual(L.waitReason(l, L.findEntry(l, 'pr-701')), { code: 'behind', text: 'behind build b702 (#702)' });
  schemaOk(l, 'released behind the one in flight');
});
t('stopped: an entry whose merge is on main and a fix entry are never held; a held original keeps its fix chain', () => {
  let l = replay(FIX_IN.line, FIX_EVENTS, 22); // 701 merged-after-fix: on main
  assert.deepEqual(L.transition(l, { type: 'add', at: T(30), entry: stopEntry(701, '1', 'stopped by Brett') }), l, 'on main: the smoke test decides');
  l = replay(FIX_IN.line, FIX_EVENTS, 5); // fix #801 waits ahead of 701 (fix-open)
  assert.deepEqual(L.transition(l, { type: 'add', at: T(30), entry: { ...fixEntry(1, 801), hold: 'stopped' } }), l, 'a fix entry is not a stopped build');
  l = L.transition(l, { type: 'add', at: T(30), entry: stopEntry(701, '1', 'stopped by Brett') });
  assert.deepEqual(l.entries.map((e) => [e.id, e.state]), [['pr-801', 'waiting'], ['pr-702', 'waiting'], ['pr-703', 'waiting'], ['pr-701', 'fix-open']]);
  assert.equal(L.waitReason(l, L.findEntry(l, 'pr-701')).code, 'held'); schemaOk(l, 'a held original');
  l = replay(FIX_IN.line, FIX_EVENTS, 21); // 701 landing-on-fix: in flight, nothing on main yet
  l = L.transition(l, { type: 'add', at: T(30), entry: stopEntry(701, '1', 'stopped by Brett') });
  assert.equal(L.findEntry(l, 'pr-701').state, 'fix-landed'); assert.equal(L.inFlight(l), null); assert.equal(L.next(l).id, 'pr-703', 'the slot is free: the next one lands'); schemaOk(l, 'stopped while landing on its fix');
  l = L.transition(l, { type: 'add', at: T(31), entry: stopEntry(701, '1') });
  assert.equal(L.next(l).id, 'pr-701', 'released: it lands on its fix again');
});
t('why: every waiting entry says why in one word and one line (held, stopped, waiting on CI, main hold, fix PR, behind)', () => {
  assert.deepEqual(L.WAIT_CODES, ['held', 'stopped', 'ci', 'main-hold', 'fix-pr', 'behind', 'next']);
  const why = (l, id, o) => L.waitReason(l, L.findEntry(l, id), o);
  let l = fresh();
  assert.deepEqual(why(l, 'pr-701'), { code: 'next', text: 'next to land' });
  assert.deepEqual(why(l, 'pr-702'), { code: 'behind', text: 'behind build b701 (#701)' });
  assert.deepEqual(why(l, 'pr-702', { mainHold: 'Main is red: a fix-forward session is wanted.' }), { code: 'main-hold', text: 'Main is red: a fix-forward session is wanted.' });
  assert.deepEqual(why(L.transition(l, { type: 'off', at: T(1) }), 'pr-701'), { code: 'main-hold', text: 'the line is off: nothing new starts until it is on again' });
  l = L.transition(l, { type: 'pause', id: 'pr-701', at: T(1), why: 'wait for the skins build', by: 'Brett' });
  assert.deepEqual(why(l, 'pr-701'), { code: 'stopped', text: 'stopped: wait for the skins build. It keeps its place and goes on when it is resumed.' });
  assert.deepEqual(why(l, 'pr-702'), { code: 'next', text: 'next to land' }, 'a paused entry ahead is not what it waits for');
  l = L.transition(l, { type: 'start', id: 'pr-702', at: T(2) });
  assert.deepEqual(why(l, 'pr-702'), { code: '', text: '' }, 'landing: it waits for nothing');
  assert.deepEqual(why(l, 'pr-703'), { code: 'behind', text: 'behind build b702 (#702)' });
  // the fix-PR flow
  l = replay(FIX_IN.line, FIX_EVENTS, 4);
  assert.deepEqual(why(l, 'pr-701'), { code: 'fix-pr', text: 'waiting for its fix PR: attempt 1 is being made off main' });
  l = replay(FIX_IN.line, FIX_EVENTS, 5);
  assert.deepEqual(why(l, 'pr-701'), { code: 'fix-pr', text: 'waiting for its fix PR #801 (attempt 1)' });
  l = replay(FIX_IN.line, FIX_EVENTS, 20);
  assert.deepEqual(why(l, 'pr-701'), { code: 'next', text: 'next to land' });
  // the view carries it, and every code is one of the vocabulary
  const v = L.view(replay(STOP_IN.line, STOP_EVENTS, 8));
  assert.deepEqual(v.items.map((x) => [x.id, x.wait.code, !!x.held]), [['pr-703', 'next', false], ['pr-705', 'behind', false], ['pr-701', 'held', true], ['pr-702', 'held', true], ['pr-704', 'held', true]]);
  for (const st of stopActual.steps) for (const w of Object.values(st.why)) assert.ok(w.code === '' ? w.text === '' : L.WAIT_CODES.includes(w.code) && w.text, JSON.stringify(w));
});
t('status CLI: a stopped build that finished has no place and the next build is first; every row says why (landing-line status --json)', () => {
  const at = (h) => `2026-12-04T${h}:00:00.000Z`;
  const done = (id, h, extra = {}) => ({ id, title: id, status: 'build-complete', completedAt: at(h), steps: [{ id: 's1', status: 'completed', branch: `claude/${id}` }], ...extra });
  const stoppedDone = done('stopped-one', '09', { number: 40, pipeline: { heldAt: at('08'), heldBy: 'Brett', heldWhy: 'wait for the skins build' } });
  const builds = [
    stoppedDone,
    done('first', '10', { number: 41 }), done('second', '11', { number: 42 }),
    { id: 'skins', title: 'Skins', status: 'failed', failedFrom: 'running-ci', completedAt: at('07'), failure: { kind: 'ci-red', status: 'running-ci', retry: 'fix-pr', head: 'a'.repeat(40), pr: 1050 }, steps: [{ id: 's1', status: 'in-pr', prNumber: 1050 }], fixPrs: [{ build: 'fix-skins-1', pr: 1051, branch: 'fix/skins-1', attempt: 1, state: 'fix-open', at: at('08') }] },
    { id: 'gave-up', title: 'Gave up', status: 'failed', failedFrom: 'running-ci', completedAt: at('06'), failure: { kind: 'merge', status: 'merging-main', retry: 'hold', needsBrett: true, stopped: 'attempt 3 of 3' }, steps: [{ id: 's1', status: 'in-pr', prNumber: 1040 }] },
    { id: 'held-early', title: 'Held early', status: 'building', pipeline: { heldAt: at('05') } },
  ];
  const s = CLI.lineStatus(builds, at('12'));
  assert.deepEqual(s.line.map((r) => [r.build, r.position, r.whyCode]), [['first', 1, 'next'], ['second', 2, 'behind'], ['skins', 3, 'fix-pr'], ['gave-up', 0, 'stopped'], ['stopped-one', 0, 'held']]);
  const row = (id) => s.line.find((r) => r.build === id);
  assert.equal(row('first').waitingFor, null, 'the stopped build is not what the first one waits for');
  assert.equal(row('second').why, 'behind build 41');
  assert.equal(row('skins').why, 'waiting for its fix PR: fix-skins-1 #1051 (attempt 1)');
  assert.match(row('gave-up').why, /^stopped, needs Brett: attempt 3 of 3\. It has no place until it is re-sent \(lander retry gave-up\)\.$/);
  assert.deepEqual([row('stopped-one').state, row('stopped-one').held, row('stopped-one').text], ['held', true, '']);
  assert.equal(row('stopped-one').why, 'held: stopped by Brett (wait for the skins build) and finished while stopped. It is out of the merge line; release it and it returns.');
  assert.ok(!s.line.some((r) => r.build === 'held-early'), 'a build held before it finished is not the line\'s');
  for (const r of s.line) assert.ok(typeof r.why === 'string' && (r.whyCode === '' || CLI.WHY_CODES.includes(r.whyCode)), r.build);
  assert.match(CLI.statusText(s), /^ 1\. first \(build 41\) · waiting-to-merge\n 2\. second \(build 42\) · waiting-to-merge · 2nd to merge, waiting for build 41\n/);
  assert.match(CLI.statusText(s), / -\. stopped-one \(build 40\) · held · held: stopped by Brett/);
  // the stop is lifted: it is released to land, at its place by age (it finished first)
  const freed = CLI.lineStatus(builds.map((b) => (b.id === 'stopped-one' ? { ...b, pipeline: { heldAt: '' } } : b)), at('12'));
  assert.deepEqual(freed.line.slice(0, 3).map((r) => [r.build, r.position, r.whyCode]), [['stopped-one', 1, 'next'], ['first', 2, 'behind'], ['second', 3, 'behind']]);
  // waiting on CI, and the main hold: nothing lands but the fix-forward
  const ci = [{ ...done('in-ci', '09'), status: 'running-ci' }, done('after', '10')];
  assert.deepEqual(CLI.lineStatus(ci, at('12')).line.map((r) => [r.build, r.whyCode, r.why]), [['in-ci', 'ci', 'waiting on CI'], ['after', 'behind', 'behind in-ci']]);
  assert.equal(CLI.lineStatus(ci, at('12')).landing, 'in-ci');
  const hold = { state: 'red', skip: { build: 'x', pr: 9, sha: 'c'.repeat(40) } };
  const held = CLI.lineStatus([done('a-build', '09'), done('b-build', '10')], at('12'), { mainHold: hold });
  assert.deepEqual(held.line.map((r) => r.whyCode), ['main-hold', 'main-hold']); assert.match(held.line[0].why, /^main hold: Main is red/);
  assert.deepEqual(CLI.lineStatus([done('a-build', '09')], at('12'), { mainHold: { state: 'clear' } }).line.map((r) => r.whyCode), ['next']);
});
t('entries by PR number, id or build; normEntry needs one of them', () => {
  const l = fresh();
  assert.equal(L.findEntry(l, 702).id, 'pr-702');
  assert.equal(L.findEntry(l, '702').id, 'pr-702');
  assert.equal(L.findEntry(l, 'b703').id, 'pr-703');
  assert.equal(L.findEntry(l, 'pr-701').id, 'pr-701');
  assert.equal(L.transition(l, { type: 'pause', id: 702, at: T(1) }).entries[1].state, 'paused');
  assert.equal(L.normEntry({ build: 'only-a-build' }).id, 'build-only-a-build');
  assert.equal(L.normEntry({ pr: '#44' }).pr, 44);
  assert.throws(() => L.normEntry({ title: 'nothing' }), /PR number or a build id/);
});
t('validateLine catches two in flight, a terminal entry in the line, a non-terminal one in history', () => {
  const l = fresh();
  const two = { ...l, entries: l.entries.map((e, i) => (i < 2 ? { ...e, state: 'checking' } : e)) };
  assert.ok(L.validateLine(two).errors.includes('one at a time'));
  const term = { ...l, entries: [{ ...l.entries[0], state: 'landed' }] };
  assert.ok(L.validateLine(term).errors.some((x) => x.startsWith('entry.state terminal')));
  const hist = { ...l, history: [{ ...l.entries[0], state: 'waiting' }] };
  assert.ok(L.validateLine(hist).errors.some((x) => x.startsWith('history.state')));
  assert.equal(L.validateLine({ $axf: 'nope' }).ok, false);
});
t('sequences: any run of events either applies cleanly or throws; the line is never left corrupt', () => {
  // a small deterministic generator (LCG) over the whole event vocabulary, 400 steps x 12 seeds
  const ids = ['pr-701', 'pr-702', 'pr-703', 'pr-704', 'pr-999'];
  const conclusions = ['success', 'failure', 'cancelled', 'stale', 'timed_out', 'neutral', 'skipped'];
  let applied = 0; let refused = 0;
  for (let seed = 1; seed <= 12; seed++) {
    let r = seed * 2654435761 % 4294967296;
    const rnd = (k) => { r = (r * 1664525 + 1013904223) % 4294967296; return r % k; };
    let l = fresh(); let k = 0;
    for (let step = 0; step < 400; step++) {
      const type = L.EVENTS[rnd(L.EVENTS.length)]; const id = ids[rnd(ids.length)]; k += 1;
      const at = `2026-11-15T${String(Math.floor(k / 60) % 24).padStart(2, '0')}:${String(k % 60).padStart(2, '0')}:00Z`;
      const head = sha('b', rnd(10));
      const ev = { type, id, at, by: 'fuzz', why: 'fuzz', to: rnd(5), head, sha: head, mainSha: sha('f', rnd(10)), files: rnd(2) ? ['a.css'] : [], ...(rnd(2) ? { clash: 'clean' } : {}), failedChecks: rnd(4) ? ['lander'] : [], revertSha: sha('e', rnd(10)),
        entry: { pr: 700 + rnd(12), build: `b${rnd(6)}`, head, title: 'Fuzz', ...(rnd(4) === 0 ? { hold: 'stopped by fuzz' } : {}), ...(rnd(3) === 0 ? { fixFor: { entry: ids[rnd(4)], attempt: 1 + rnd(3) } } : {}) }, runs: [run(conclusions[rnd(conclusions.length)], rnd(3) ? (L.findEntry(l, id)?.head || head) : sha('z'))] };
      let next;
      try { next = L.transition(l, ev); applied += 1; } catch (e) { refused += 1; assert.ok(e instanceof Error && e.message, 'a refusal is an Error with words'); continue; }
      const v = L.validateLine(next);
      assert.deepEqual(v.errors, [], `seed ${seed} step ${step} ${type} ${id}: ${v.errors.join('; ')}`);
      assert.ok(L.liveEntries(next).length === next.entries.length, 'the line holds live entries only');
      assert.ok(!(L.next(next) && L.inFlight(next)), 'next is null while one is in flight');
      assert.ok(!L.next(next)?.hold && !L.inFlight(next)?.hold, 'a held entry is never started and never holds the slot');
      for (const x of next.entries) { const w = L.waitReason(next, x); assert.ok(w.code === '' ? L.IN_FLIGHT.includes(x.state) : L.WAIT_CODES.includes(w.code) && w.text, `${x.id} ${x.state}: ${JSON.stringify(w)}`); }
      l = next;
    }
  }
  assert.ok(applied > 500 && refused > 500, `the generator reached both outcomes (${applied} applied, ${refused} refused)`);
});
t('commands: every hand action the line offers is declared once, with a REST path and a CLI word', () => {
  const ids = L.LINE_COMMANDS.map((c) => c.id);
  assert.deepEqual(ids, ['landing-list', 'landing-add', 'landing-pause', 'landing-resume', 'landing-skip', 'landing-move', 'landing-move-up', 'landing-on']);
  for (const c of L.LINE_COMMANDS) { assert.ok(c.path.startsWith('/landing') && c.cli && c.title && c.description && ['read', 'write'].includes(c.effect), c.id); }
});

// ------------------------------------------------------------------ fix-branch@1: one maker of a fix build's branch

/**
 * Where a fix branch name could be made: the lander, the launcher, the framework's engines and CLIs, the orchestrator,
 * the console's build server and scripts. Tests pin the literal on purpose; baked framework copies (src/axf) follow the
 * framework at the next re-bake. A line that carries `fix-branch@1: not a branch` (a route, a label) is left alone.
 */
const FIX_BRANCH_SCOPE = ['deploy', 'framework/core', 'framework/cli', 'framework/plan', 'framework/spec', 'apps/console-web/plugins/build-orchestrator', 'apps/console-web/server', 'apps/console-web/scripts']; // the orchestrator is in the guard's scope (axf-plugin:build-orchestrator)
const FIX_BRANCH_MAKERS = ['framework/core/fix-pr.mjs', 'deploy/lander/fix-pr.mjs'];
/** A fix branch literal: a lander copy of a fix branch, or the fix prefix with a name put after it in code or shell. */
const FIX_BRANCH_LITERALS = [/(^|[^\w./-])lander\/fix-/, /['"`]fix\/\$\{/, /['"`]fix\/['"`]\s*\+/, /(^|[^\w./-])fix\/\$[A-Za-z_{(]/];
export function fixBranchLiterals(files, read) {
  const out = [];
  for (const f of files) {
    if (!/\.(mjs|js|cjs|ts|tsx|sh|py)$/.test(f) || FIX_BRANCH_MAKERS.includes(f) || f === 'framework/spec/check-landing-line.mjs') continue;
    if (/(^|\/)(test|tests|fixtures|node_modules)\//.test(f) || /(\.test\.|(^|\/)test[.-][^/]*$)/.test(f) || f.includes('/src/axf/')) continue;
    let text = ''; try { text = read(f); } catch { continue; }
    text.split('\n').forEach((line, i) => { if (!line.includes('fix-branch@1: not a branch') && FIX_BRANCH_LITERALS.some((re) => re.test(line))) out.push(`${f}:${i + 1}  ${line.trim().slice(0, 140)}`); });
  }
  return out;
}
t('fix-branch@1: fixBranchName is the one maker of a fix build\'s branch, from the original and the attempt or from the fix build\'s id', () => {
  assert.equal(fixBranchName('skins', 2), `${FIX_BRANCH_PREFIX}skins-2`); assert.equal(fixBranchName('fix-skins-2'), fixBranchName('skins', 2));
  assert.equal(fixBranchName('other-id'), `${FIX_BRANCH_PREFIX}other-id`); assert.equal(fixBranchName(''), ''); assert.equal(fixBranchName(null, 1), '');
  assert.ok(isFixBranch(fixBranchName('skins', 1)) && !isFixBranch('lander/skins') && !isFixBranch(FIX_BRANCH_PREFIX));
  // the line's own fix request names its branch with it
  assert.equal(L.fixRequest({ id: 'pr-9', pr: 9, build: 'skins', head: sha('a', 1), branch: 'claude/skins' }, { failing: ['tests'], attempt: 3 }).branch, fixBranchName('skins', 3));
});
t('fix-branch@1: the guard finds a fix branch literal and leaves routes, comments on other branches and the makers alone', () => {
  const src = { 'deploy/x.mjs': 'const br = `fix/${build}-${n}`;', 'deploy/y.sh': 'git push origin "HEAD:fix/$name"', 'deploy/z.mjs': "const head = 'lander/fix-' + id;", 'deploy/q.mjs': "const br = 'fix/' + id;",
    'deploy/ok.mjs': "const a = `lander/${id}`; const url = `/api/fix/${id}`; // fix/<build>-<n>", 'deploy/route.mjs': 'call(`fix/${id}`); // fix-branch@1: not a branch', 'deploy/lander/fix-pr.mjs': 'export const x = `fix/${id}`;', 'deploy/lander/test/a.test.mjs': "'lander/fix-b-1'" };
  assert.deepEqual(fixBranchLiterals(Object.keys(src), (f) => src[f]).map((x) => x.split(':')[0]), ['deploy/x.mjs', 'deploy/y.sh', 'deploy/z.mjs', 'deploy/q.mjs']);
});
t('fix-branch@1: no file but fix-pr.mjs builds a fix branch string (opener, session and lander read one name)', () => {
  const ls = spawnSync('git', ['ls-files', '--', ...FIX_BRANCH_SCOPE], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(ls.status, 0, 'git ls-files');
  const found = fixBranchLiterals(ls.stdout.split('\n').filter(Boolean), (f) => readFileSync(join(ROOT, f), 'utf8'));
  assert.deepEqual(found, [], `a fix branch name is built outside fix-pr.mjs (use fixBranchName, or the branch on the fix build's record):\n${found.join('\n')}`);
});

console.log(`check-landing-line: ${n} checks passed`);
