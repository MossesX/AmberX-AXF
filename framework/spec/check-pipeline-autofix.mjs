#!/usr/bin/env node
/* axf-check@1 {"id":"pipeline-autofix","command":"node framework/spec/check-pipeline-autofix.mjs","applies":["framework/core/pipeline-autofix.mjs","framework/spec/fixtures/pipeline-autofix.json","framework/spec/check-pipeline-autofix.mjs"],"rules":[{"text":"The Pipeline Autofixer records (autofix@1: runs, tasks, activities, missing, the 20-minute re-read rule, the runner clock, totals) match framework/spec/fixtures/pipeline-autofix.json.","pattern":"framework/core/pipeline-autofix.mjs"},{"text":"Every norm* is a fixed point in a fixed key order, a normalised record validates, and the reducer handles every event.","pattern":"framework/core/pipeline-autofix.mjs"}],"generates":[{"command":"node framework/spec/check-pipeline-autofix.mjs --write","outputs":["framework/spec/fixtures/pipeline-autofix.json"]}]} */
/**
 * autofix@1 checks: the Pipeline Autofixer's records (framework/core/pipeline-autofix.mjs) against their golden cases in
 * fixtures/pipeline-autofix.json. `runs`, `tasks`, `activities` and `missing` replay norm* + validate*; `reread` replays
 * the 20-minute rule; `taskOps` and `details` replay the small reducers; `timeline` replays one whole run event by event
 * through step() (state, heartbeat, task memory, activities, missing, totals after every event); `ticks` replays the
 * runner's clock; `totals` replays totals(run, activities, task). On top of the cases, the invariants every surface
 * leans on: every norm* is a fixed point in a fixed key order, a normalised record validates, the reducer is total.
 *   node framework/spec/check-pipeline-autofix.mjs            compare the engine with the fixture
 *   node framework/spec/check-pipeline-autofix.mjs --write    regenerate the fixture's `out` blocks from the engine
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures/pipeline-autofix.json');
const WRITE = process.argv.includes('--write');

const A = await import('../core/pipeline-autofix.mjs');

let n = 0; let failed = 0;
const ok = (cond, what) => { n++; if (!cond) { failed++; console.error(`FAIL ${what}`); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const golden = (c, got, what) => { if (WRITE) c.out = got; else eq(got, c.out, what); };

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'));
eq(fixture.$axf, 'autofix-cases@1', 'fixture schema');
const NOW = fixture.now;

// ---------------- the vocabulary: the contract's words, in the contract's order
eq(A.CONTRACT, 'autofix@1', 'the contract id');
eq(A.RUN_STATES, ['starting', 'running', 'stuck', 'restarting', 'waiting-missing', 'passed', 'stopped'], 'run states');
eq(A.ACTIVITY_KINDS, ['action', 'check', 'test', 'fix', 'ci', 'merge', 'restart'], 'activity kinds');
eq(A.ACTIVITY_STATES, ['running', 'pass', 'fail', 'skipped'], 'activity states');
eq(A.MISSING_KINDS, ['token', 'key', 'tool', 'other'], 'missing kinds');
eq(A.REREAD_MIN, 20, 'the task memory is re-read every 20 minutes');
eq(Object.keys(A.RUN_MOVES), A.RUN_STATES, 'every run state has its moves');
ok(Object.values(A.RUN_MOVES).flat().every((s) => A.RUN_STATES.includes(s)), 'every move goes to a run state');
eq(A.RUN_MOVES.passed, [], 'passed is terminal');
eq(A.RUN_MOVES.stopped, ['starting'], 'a stopped run can only be started again');
ok(A.RUN_STATES.filter((s) => s !== 'passed' && s !== 'stopped').every((s) => A.canMove(s, 'stopped')), 'every live run can be stopped');
ok(A.RUN_STATES.filter((s) => s !== 'running').every((s) => !A.canMove(s, 'passed')), 'only a running run passes');
eq([...A.LIVE_STATES, ...A.END_STATES], A.RUN_STATES, 'live + ended = every run state');
eq(A.REGISTRY.$axf, A.CONTRACT, 'the registry names the contract');
golden(fixture.registry, JSON.parse(JSON.stringify(A.REGISTRY)), 'registry snapshot');

// ---------------- the shapes
eq(Object.keys(A.emptyRun()), ['id', 'state', 'startedAt', 'lastSeenAt', 'session', 'model', 'costUsd', 'lastTaskReadAt'], 'the run shape');
eq(Object.keys(A.emptyTask()), ['doing', 'done', 'next', 'notes', 'updatedAt', 'rereadDueAt'], 'the task memory shape');
eq(Object.keys(A.normActivity({})), ['id', 'runId', 'kind', 'title', 'state', 'startedAt', 'endedAt', 'durationMs', 'costUsd', 'details'], 'the activity shape');
eq(Object.keys(A.emptyDetails()), ['commands', 'output', 'errors', 'files', 'prs', 'ciRuns'], 'the details shape');
eq(Object.keys(A.normMissing({})), ['id', 'what', 'kind', 'why', 'at', 'notified'], 'the missing shape');
eq(Object.keys(A.emptyState()), ['$axf', 'run', 'task', 'activities', 'missing'], 'the document shape');
eq(Object.keys(A.totals({}, [], {})), ['progressPct', 'pass', 'fail', 'running', 'costUsd', 'next'], 'the totals shape');
for (const [name, norm, empty] of [['run', A.normRun, A.emptyRun()], ['task', A.normTask, A.emptyTask()], ['details', A.normDetails, A.emptyDetails()], ['state', A.normState, A.emptyState()]]) {
  for (const junk of [undefined, null, 7, 'x', [], {}]) eq(norm(junk), empty, `norm ${name} of ${JSON.stringify(junk)} is the empty ${name}`);
}

// ---------------- records: norm + validate
const records = [
  ['runs', A.normRun, A.validateRun],
  ['tasks', A.normTask, A.validateTask],
  ['activities', A.normActivity, A.validateActivity],
  ['missing', A.normMissing, A.validateMissing],
];
for (const [block, norm, validate] of records) {
  ok(fixture[block].length > 0, `${block}: has cases`);
  for (const c of fixture[block]) {
    const got = { norm: norm(c.in), errors: validate(c.in).errors };
    golden(c, got, `${block}: ${c.name}`);
    eq(norm(got.norm), got.norm, `${block}: ${c.name}: norm is a fixed point`);
    eq(validate(c.in).ok, got.errors.length === 0, `${block}: ${c.name}: ok exactly when there are no errors`);
    // defaults may hide a mistake in the raw record, never make one: what norm returns from a valid record is valid
    if (!got.errors.length) eq(validate(got.norm).errors, [], `${block}: ${c.name}: a valid record stays valid normalised`);
  }
}
for (const c of fixture.activities) {
  const a = A.normActivity(c.in);
  eq(a.state === 'running', a.endedAt === '' && a.durationMs === 0 || !a.startedAt && a.state === 'running', `activities: ${c.name}: running exactly when it has no end`);
  if (a.endedAt) eq(a.durationMs, Date.parse(a.endedAt) - Date.parse(a.startedAt), `activities: ${c.name}: durationMs = endedAt - startedAt`);
  ok(a.durationMs >= 0 && a.costUsd >= 0, `activities: ${c.name}: never a negative duration or cost`);
}
for (const c of fixture.tasks) {
  const t = A.normTask(c.in);
  ok(t.next.every((x) => x !== t.doing && !t.done.includes(x)) && !t.done.includes(t.doing), `tasks: ${c.name}: a job is in one place`);
}

// ---------------- the 20-minute rule
for (const c of fixture.reread) {
  const opts = { ...(c.stuck ? { stuck: true } : {}), ...(c.run ? { run: c.run } : {}) };
  golden(c, { due: A.rereadDue(c.task, c.now, opts), inMin: A.rereadInMin(c.task, c.now, opts) }, `reread: ${c.name}`);
}
{
  const read = A.readTask({ id: 'r', state: 'running', startedAt: NOW }, { doing: 'x' }, NOW);
  eq(read.run.lastTaskReadAt, NOW, 'reading stamps the run');
  eq(Date.parse(read.task.rereadDueAt) - Date.parse(NOW), 20 * 60000, 'reading makes the next read due 20 minutes on');
  eq(A.rereadDueAt(NOW), read.task.rereadDueAt, 'rereadDueAt(at) is the same clock');
  const at = (min) => new Date(Date.parse(NOW) + min * 60000).toISOString();
  eq([0, 1, 19, 19.99, 20, 21, 600].map((m) => A.rereadDue(read.task, at(m))), [false, false, false, false, true, true, true], 'due from the 20th minute on');
  eq([0, 19, 20].map((m) => A.rereadDue(read.task, at(m), { stuck: true })), [true, true, true], 'always due when stuck');
  eq(A.RUN_STATES.map((s) => A.rereadDue(read.task, at(1), { run: { state: s } })), A.RUN_STATES.map((s) => s === 'stuck'), 'the stuck run state alone makes it due early');
  eq(A.rereadDue({}, NOW), true, 'a memory never read is due');
  eq(A.rereadDue(read.task, 'not a time'), true, 'no clock: read it');
  eq(A.rereadInMin(read.task, at(5)), 15, '15 minutes left after 5');
  eq(A.readTask({}, {}, NOW, { rereadMin: 5 }).task.rereadDueAt, at(5), 'the interval is an option, 20 the default');
}

// ---------------- task memory moves
for (const c of fixture.taskOps) {
  const [op, ...args] = c.op;
  const got = op === 'set' ? A.taskOps.set(c.task, args[0], c.at ?? NOW)
    : op === 'next' ? A.taskOps.next(c.task, args[0], c.at ?? NOW, args[1] ?? {})
      : op === 'note' ? A.taskOps.note(c.task, args[0], c.at ?? NOW, args[1] ?? {})
        : A.taskOps[op](c.task, args[0], c.at ?? NOW);
  golden(c, got, `taskOps: ${c.name}`);
  eq(A.normTask(got), got, `taskOps: ${c.name}: the result is normalised`);
  eq(got.rereadDueAt, A.normTask(c.task).rereadDueAt, `taskOps: ${c.name}: writing the memory is not reading it`);
}

// ---------------- details
for (const c of fixture.details) {
  const got = A.mergeDetails(c.base, c.more);
  golden(c, got, `details: ${c.name}`);
  eq(A.normDetails(got), got, `details: ${c.name}: the result is normalised`);
}
eq(A.normDetails({ output: 'x'.repeat(A.LIMITS.output) + 'TAIL' }).output.endsWith('TAIL'), true, 'long output keeps its tail');
eq(A.normDetails({ output: 'x'.repeat(A.LIMITS.output + 50) }).output.length, A.LIMITS.output, 'long output is capped');
eq(A.normDetails({ commands: Array.from({ length: A.LIMITS.list + 5 }, (_, i) => `c${i}`) }).commands.at(-1), `c${A.LIMITS.list + 4}`, 'a long list keeps its newest entries');

// ---------------- one run, event by event
const pickStep = (r) => ({ ok: r.ok, error: r.error, run: r.state.run.state, lastSeenAt: r.state.run.lastSeenAt, doing: r.state.task.doing, activities: r.state.activities.map((a) => `${a.id}:${a.kind}:${a.state}`), missing: r.state.missing.map((m) => `${m.id}${m.notified ? ':told' : ''}`), totals: A.totalsOf(r.state) });
for (const tl of fixture.timelines) {
  let s = A.emptyState();
  const steps = [];
  for (const [i, ev] of tl.events.entries()) {
    const before = JSON.stringify(s);
    const r = A.step(s, ev);
    steps.push({ event: `${ev.type} @ ${String(ev.at).slice(11, 16)}`, ...pickStep(r) });
    const what = `timeline ${tl.name} #${i} ${ev.type}`;
    eq(JSON.stringify(s), before, `${what}: step never changes its input`);
    eq(r.ok, r.error === '', `${what}: ok exactly when there is no error`);
    if (!r.ok) eq(r.state, s, `${what}: a refused event leaves the state alone`);
    eq(A.reduce(s, ev), r.state, `${what}: reduce is step's state`);
    eq(A.normState(r.state), r.state, `${what}: the state is normalised`);
    if (r.state.run.id) eq(A.validateState(r.state).errors, [], `${what}: the state validates`);
    ok(r.state.run.state === s.run.state || !s.run.id || ev.type === 'run-start' || A.canMove(s.run.state, r.state.run.state) || (s.run.state !== 'running' && A.canMove(s.run.state, 'running') && A.canMove('running', r.state.run.state)), `${what}: ${s.run.state} → ${r.state.run.state} is a legal move`);
    ok(r.state.run.lastSeenAt >= s.run.lastSeenAt || ev.type === 'run-start', `${what}: the heartbeat never goes back`);
    ok(r.state.run.costUsd >= s.run.costUsd || ev.type === 'run-start', `${what}: the cost never goes down`);
    ok(r.state.activities.every((a) => a.runId === r.state.run.id), `${what}: every activity belongs to the run`);
    const t = A.totalsOf(r.state);
    ok(t.progressPct >= 0 && t.progressPct <= 100 && Number.isInteger(t.progressPct), `${what}: progress is a whole percent`);
    eq(t.progressPct === 100, r.state.run.state === 'passed', `${what}: 100% exactly when the run passed`);
    eq(t.pass + t.fail + t.running + r.state.activities.filter((a) => a.state === 'skipped').length, r.state.activities.length, `${what}: every activity has one badge`);
    s = r.state;
  }
  const got = { steps, state: s, refused: A.replay(tl.events).refused };
  golden(tl, got, `timeline: ${tl.name}`);
  eq(A.replay(tl.events).state, s, `timeline ${tl.name}: replay gives the same state`);
  eq(got.refused.map((r) => r.index), steps.map((x, i) => (x.ok ? -1 : i)).filter((i) => i >= 0), `timeline ${tl.name}: replay lists the refused events`);
}
// the reducer is total
for (const ev of [undefined, null, 7, 'x', [], {}, { type: 'nope', at: NOW }, { type: 'heartbeat' }, { type: 'heartbeat', at: 'yesterday' }, ...A.EVENTS.map((type) => ({ type, at: NOW }))]) {
  const r = A.step(undefined, ev);
  ok(r && typeof r.ok === 'boolean' && typeof r.error === 'string' && r.state.$axf === A.CONTRACT, `step never throws: ${JSON.stringify(ev)}`);
  if (ev?.type !== 'run-start') eq([r.ok, r.state], [false, A.emptyState()], `nothing happens without a run: ${JSON.stringify(ev)}`);
}
ok(A.EVENTS.every((type) => fixture.timelines.some((tl) => tl.events.some((ev) => ev.type === type))), 'the timelines use every event');
ok(A.RUN_STATES.every((st) => fixture.timelines.some((tl) => tl.out.steps.some((x) => x.run === st))), 'the timelines reach every run state');
ok(A.ACTIVITY_STATES.every((st) => fixture.timelines.some((tl) => tl.out.steps.some((x) => x.activities.some((a) => a.endsWith(`:${st}`))))), 'the timelines show every badge');

// ---------------- the runner's clock
for (const c of fixture.ticks) {
  golden(c, { stale: A.isStale(c.state.run, c.now), events: A.tick(c.state, c.now, c.options ?? {}) }, `tick: ${c.name}`);
  for (const ev of A.tick(c.state, c.now, c.options ?? {})) ok(A.step(c.state, ev).ok, `tick: ${c.name}: the event it asks for is accepted`);
}

// ---------------- totals
for (const c of fixture.totals) {
  const got = A.totals(c.run, c.activities, c.task);
  golden(c, got, `totals: ${c.name}`);
  eq(A.totalsOf({ run: c.run, activities: (c.activities ?? []).filter((a) => !a.runId || a.runId === c.run?.id), task: c.task }), got, `totals: ${c.name}: totalsOf agrees`);
}

if (WRITE) {
  writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`check-pipeline-autofix: fixture regenerated (${n} checks run while writing)`);
} else if (failed) {
  console.error(`check-pipeline-autofix: ${failed} of ${n} failed`);
  process.exit(1);
} else {
  console.log(`check-pipeline-autofix: ${n} checks passed`);
}
