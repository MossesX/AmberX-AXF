// Self-test: node apps/console-web/plugins/pipeline-autofixer/test.mjs
// The autofix@1 record shapes, the 20-minute re-read rule and the watchdog's decisions, on a temp data dir.
//   1. the engine (framework/core/pipeline-autofix.mjs): record shapes, fixed points, the re-read rule, totals
//   2. the state CLI (autofixer.mjs) as the headless session runs it: run, task due / reread, activity
//      open / log / close, totals, missing notifies once. Every call is a child process on a scratch data dir with a
//      pinned clock; axf-data and the console are never reached.
//   3. a dry run of the watchdog decisions: the engine's own clock (`tick`) and, when the launcher is in the tree,
//      deploy/pipeline-autofixer/watchdog.mjs `decide` (pure) and `tick --dry-run` (writes nothing).
//   4. the fix cycle's land path (fix-cycle.test.mjs): the autofixer merges its own fixes, retries a failed merge, undoes.
//   5. the standing checks behind "nothing dead may hold the line" (probes.test.mjs): an idle dispatcher behind a dead
//      holder, a building step with no session, a recovery watchdog that stopped passing.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The engine is another step's file. Without it nothing here can run: say so by name instead of a module error.
const ENGINE = new URL('../../../../framework/core/pipeline-autofix.mjs', import.meta.url);
if (!existsSync(fileURLToPath(ENGINE))) {
  console.log('skipped: everything (framework/core/pipeline-autofix.mjs is not in this tree)');
  console.log('pipeline-autofixer self-test: 0 tests passed, 1 part(s) skipped');
  process.exit(0);
}
const A = await import(ENGINE.href);

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const CLI = join(here, 'autofixer.mjs');
const WATCHDOG = join(repo, 'deploy', 'pipeline-autofixer', 'watchdog.mjs');

let n = 0; const skipped = [];
const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const keys = (o) => Object.keys(o);
const T0 = '2026-11-28T12:00:00.000Z';
const at = (min, sec = 0) => new Date(Date.parse(T0) + min * 60000 + sec * 1000).toISOString();

// ---------------------------------------------------------------- 1. the engine: record shapes

await t('contract, states and the two clocks', () => {
  assert.equal(A.CONTRACT, 'autofix@1');
  assert.deepEqual(A.RUN_STATES, ['starting', 'running', 'stuck', 'restarting', 'waiting-missing', 'passed', 'stopped']);
  assert.deepEqual(A.ACTIVITY_KINDS, ['action', 'check', 'test', 'fix', 'ci', 'merge', 'restart']);
  assert.deepEqual(A.ACTIVITY_STATES, ['running', 'pass', 'fail', 'skipped']);
  assert.deepEqual(A.MISSING_KINDS, ['token', 'key', 'tool', 'other']);
  assert.equal(A.REREAD_MIN, 20);
  assert.equal(A.STUCK_MIN, 10);
  assert.deepEqual(A.RUN_MOVES.passed, [], 'passed is terminal');
  assert.ok(A.canMove('running', 'passed') && !A.canMove('stuck', 'passed') && !A.canMove('starting', 'passed'), 'only a running run passes');
});

await t('record shapes: key order, fixed points, empty records validate', () => {
  assert.deepEqual(keys(A.emptyRun()), ['id', 'state', 'startedAt', 'lastSeenAt', 'session', 'model', 'costUsd', 'lastTaskReadAt']);
  assert.deepEqual(keys(A.emptyTask()), ['doing', 'done', 'next', 'notes', 'updatedAt', 'rereadDueAt']);
  assert.deepEqual(keys(A.normActivity({})), ['id', 'runId', 'kind', 'title', 'state', 'startedAt', 'endedAt', 'durationMs', 'costUsd', 'details']);
  assert.deepEqual(keys(A.emptyDetails()), ['commands', 'output', 'errors', 'files', 'prs', 'ciRuns']);
  assert.deepEqual(keys(A.normMissing({})), ['id', 'what', 'kind', 'why', 'at', 'notified']);
  assert.deepEqual(keys(A.emptyState()), ['$axf', 'run', 'task', 'activities', 'missing']);
  assert.equal(A.emptyState().$axf, 'autofix@1');
  const raw = {
    run: { id: 'r1', state: 'running', startedAt: T0, lastSeenAt: at(1), session: 's', model: 'fable', costUsd: 1.23456789 },
    task: { doing: 'b', done: ['a'], next: ['b', 'c', 'a'], notes: 'n', updatedAt: at(1) },
    activities: [{ id: 'a1', runId: 'r1', kind: 'ci', title: 'CI', state: 'pass', startedAt: T0, endedAt: at(2), durationMs: 5, costUsd: 0.5, details: { prs: ['#12'], ciRuns: [{ id: '9', state: 'pass' }] } }],
    missing: [{ id: 'token-npm-token', what: 'NPM token', kind: 'token', why: 'publish', at: T0, notified: true }],
  };
  const s = A.normState(raw);
  assert.deepEqual(A.normState(s), s, 'normState is a fixed point');
  assert.equal(A.validateState(s).ok, true, JSON.stringify(A.validateState(s).errors));
  assert.equal(s.run.costUsd, 1.2346, 'costs are rounded to 4 places');
  assert.deepEqual(s.task.next, ['c'], 'a job is in exactly one place');
  assert.equal(s.activities[0].durationMs, 120000, 'durationMs is endedAt - startedAt whatever the raw record said');
  assert.equal(s.activities[0].details.prs[0].number, 12);
  assert.equal(s.missing[0].notified, T0, 'notified true reads as told when logged');
  assert.equal(A.validateRun({ id: 'r', state: 'flying' }).ok, false);
  assert.equal(A.validateActivity({ id: 'a', kind: 'ci', title: 'x', state: 'pass', startedAt: T0 }).ok, false, 'a finished activity needs endedAt');
});

await t('activity round trip in the reducer: start, detail, end, never reopened', () => {
  let s = A.reduce(A.emptyState(), { type: 'run-start', at: T0, id: 'r1', session: 's', model: 'opus' });
  s = A.reduce(s, { type: 'activity-start', at: at(1), activity: { id: 'a1', kind: 'check', title: 'Probe the lander' } });
  assert.equal(s.run.state, 'running', 'a starting session that speaks is running');
  assert.deepEqual([s.activities[0].state, s.activities[0].endedAt, s.activities[0].durationMs], ['running', '', 0]);
  assert.equal(A.activityDuration(s.activities[0], at(3)), 120000, 'the live duration of a running row');
  s = A.reduce(s, { type: 'activity-detail', at: at(2), id: 'a1', details: { commands: ['node probes.mjs lander'], output: 'ok' }, costUsd: 0.2 });
  const refusedPass = A.step(s, { type: 'pass', at: at(2) });
  assert.equal(refusedPass.ok, false, 'a run never passes while an activity runs');
  s = A.reduce(s, { type: 'activity-end', at: at(4), id: 'a1', state: 'pass', details: { files: ['x.mjs'] } });
  const a = s.activities[0];
  assert.deepEqual([a.state, a.startedAt, a.endedAt, a.durationMs, a.costUsd], ['pass', at(1), at(4), 180000, 0.2]);
  assert.deepEqual([a.details.commands, a.details.output, a.details.files], [['node probes.mjs lander'], 'ok', ['x.mjs']]);
  const again = A.step(s, { type: 'activity-end', at: at(5), id: 'a1', state: 'fail' });
  assert.equal(again.ok, false); assert.deepEqual(again.state, s, 'a refused event changes nothing');
  assert.equal(A.step(s, { type: 'no-such-event', at: at(5) }).ok, false);
});

await t('the 20-minute rule (engine): never read, read, 19:59, 20:00, stuck, writing is not reading', () => {
  let s = A.reduce(A.emptyState(), { type: 'run-start', at: T0, id: 'r1' });
  s = A.reduce(s, { type: 'task-set', at: T0, task: { doing: 'one', next: ['two', 'three'] } });
  assert.equal(A.rereadDue(s.task, T0), true, 'never read: due');
  s = A.reduce(s, { type: 'task-read', at: T0 });
  assert.equal(s.run.lastTaskReadAt, T0);
  assert.equal(s.task.rereadDueAt, at(20));
  assert.equal(A.rereadDueAt(T0), at(20));
  assert.equal(A.rereadDue(s.task, at(19, 59)), false);
  assert.equal(A.rereadInMin(s.task, at(5)), 15);
  assert.equal(A.rereadDue(s.task, at(20)), true, 'due on the minute');
  assert.equal(A.rereadInMin(s.task, at(21)), 0);
  assert.equal(A.rereadDue(s.task, at(1), { stuck: true }), true, 'stuck: due however recently it was read');
  assert.equal(A.rereadDue(s.task, at(1), { run: { ...s.run, state: 'stuck' } }), true);
  assert.equal(A.rereadDue(s.task, 'not a time'), true, 'no usable clock: due');
  const written = A.reduce(s, { type: 'task-done', at: at(10) });
  assert.equal(written.task.rereadDueAt, at(20), 'writing the memory never moves the clock');
  assert.equal(written.task.updatedAt, at(10));
  const restarted = A.reduce(A.reduce(s, { type: 'restart', at: at(12) }), { type: 'run-start', at: at(13), id: 'r1' });
  assert.equal(A.rereadDue(restarted.task, at(13)), true, 'a restarted session reads the memory first');
  assert.deepEqual([restarted.task.doing, restarted.task.next], ['one', ['two', 'three']], 'and the memory itself survives the restart');
});

await t('totals (engine): progress on jobs, 99 until passed, cost is the larger figure, skipped counted nowhere', () => {
  const run = { id: 'r1', state: 'running', startedAt: T0, lastSeenAt: T0, costUsd: 1 };
  const act = (id, state, costUsd) => ({ id, runId: 'r1', kind: 'check', title: id, state, startedAt: T0, endedAt: state === 'running' ? '' : at(1), costUsd });
  const acts = [act('a', 'pass', 0.75), act('b', 'pass', 0.5), act('c', 'fail', 0.25), act('d', 'running', 0), act('e', 'skipped', 0), { ...act('z', 'pass', 9), runId: 'other' }];
  assert.deepEqual(A.totals(run, acts, { doing: 'c', done: ['a', 'b'], next: ['d'] }), { progressPct: 50, pass: 2, fail: 1, running: 1, costUsd: 1.5, next: 'd' });
  assert.equal(A.totals({ ...run, costUsd: 4 }, acts, {}).costUsd, 4, "the run's own figure when it is larger");
  assert.equal(A.totals(run, [], {}).progressPct, 0, 'no jobs yet');
  assert.equal(A.totals(run, [], { done: ['a'] }).progressPct, 99, 'only the full pipeline test says it is finished');
  assert.equal(A.totals({ ...run, state: 'passed' }, [], { done: ['a'], next: ['b'] }).progressPct, 100);
  assert.equal(A.totals(run, [], { done: ['a'], next: ['b', 'c'] }).progressPct, 33, 'rounded down');
  assert.equal(A.totals(run, [], { done: ['a'] }).next, '');
});

await t('missing (engine): one record per gap, told once, resolved leaves the document', () => {
  assert.equal(A.missingId('token', 'NPM publish token'), 'token-npm-publish-token');
  let s = A.reduce(A.emptyState(), { type: 'run-start', at: T0, id: 'r1' });
  const m = { id: A.missingId('key', 'Play key'), what: 'Play key', kind: 'key', why: 'upload' };
  s = A.reduce(s, { type: 'missing', at: at(1), missing: m });
  s = A.reduce(s, { type: 'missing', at: at(5), missing: m });
  assert.equal(s.missing.length, 1); assert.equal(s.missing[0].at, at(1), 'logged at its first time');
  assert.equal(A.toNotify(s.missing).length, 1);
  s = A.reduce(s, { type: 'missing-notified', at: at(2), id: m.id });
  s = A.reduce(s, { type: 'missing-notified', at: at(9), id: m.id });
  assert.equal(s.missing[0].notified, at(2), 'the first time is kept');
  assert.equal(A.toNotify(s.missing).length, 0);
  assert.notEqual(s.run.state, 'waiting-missing', 'a missing thing does not stop the run unless it blocks');
  const blocked = A.reduce(s, { type: 'missing', at: at(10), missing: { id: 'tool-x', what: 'x', kind: 'tool', why: 'y' }, blocking: true });
  assert.equal(blocked.run.state, 'waiting-missing');
  const back = A.reduce(A.reduce(blocked, { type: 'missing-resolved', at: at(11), id: 'tool-x' }), { type: 'missing-resolved', at: at(11), id: m.id });
  assert.deepEqual([back.missing.length, back.run.state], [0, 'running']);
});

// ---------------------------------------------------------------- 2. the state CLI on a temp data dir

const haveCli = existsSync(CLI);
if (!haveCli) skipped.push('state CLI (autofixer.mjs is not in this tree)');
const tmp = mkdtempSync(join(tmpdir(), 'autofix-test-'));
const dataDir = join(tmp, 'plugins');
const baseEnv = {
  PATH: process.env.PATH, HOME: tmp, AXF_PLUGINS_DATA_DIR: dataDir, AXF_STATE: join(tmp, 'state.json'), AXF_DATA_URL: 'off', AXF_DATA_DIR: join(tmp, 'axf-data'),
  AXF_AUTOFIX_NOTIFY: 'print', AXF_PIPELINE_CONSOLE: 'off', AXF_SLOTS: 'off',
};
/** One CLI call at minute `min` of the pinned clock. → { code, out, err, json } */
const cli = (min, args, env = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...baseEnv, AXF_AUTOFIX_NOW: typeof min === 'string' ? min : at(min), ...env }, timeout: 60000 });
  let json = null; try { json = JSON.parse(r.stdout); } catch { /* a plain line */ }
  return { code: r.status, out: String(r.stdout).trim(), err: String(r.stderr).trim(), json };
};
const ok = (r, what) => { assert.equal(r.code, 0, `${what}: exit ${r.code} ${r.err || r.out}`); return r; };
const alertsIn = (err) => err.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));

try {
  if (haveCli) {
    await t('CLI: nothing is written outside the temp data dir, an empty store reads as an empty document', () => {
      const st = ok(cli(0, ['status', '--json']), 'status').json;
      assert.equal(st.$axf, 'autofix@1'); assert.equal(st.run.id, '');
      assert.deepEqual(st.totals, { progressPct: 0, pass: 0, fail: 0, running: 0, costUsd: 0, next: '' });
      assert.equal(cli(0, []).code, 2, 'no command is a usage error');
      assert.equal(cli(0, ['activity', 'open', '--kind', 'dance', '--title', 'x']).code, 2);
    });

    await t('CLI: run start, task memory, and task due (never read → exit 4)', () => {
      const run = ok(cli(0, ['run', 'start', '--id', 'run-test', '--session', 'axf-test', '--model', 'fable', '--json']), 'run start').json;
      assert.deepEqual([run.id, run.state, run.model, run.session, run.startedAt], ['run-test', 'starting', 'fable', 'axf-test', T0]);
      ok(cli(0, ['task', 'set', '--doing', 'Probe the pipeline', '--next', 'Fix the lander', '--next', 'Run the full pipeline test', '--notes', 'Never leave main red']), 'task set');
      const due = cli(0, ['task', 'due', '--json']);
      assert.equal(due.code, 4, 'never read this run: due');
      assert.equal(due.json.due, true);
    });

    await t('CLI: the 20-minute re-read rule (reread moves the clock, 19 min not due, 20 min exit 4, writing is not reading)', () => {
      const read = ok(cli(1, ['task', 'reread', '--json']), 'task reread').json;
      assert.equal(read.lastTaskReadAt, at(1)); assert.equal(read.task.rereadDueAt, at(21)); assert.equal(read.rereadDue, false);
      assert.equal(read.task.doing, 'Probe the pipeline');
      assert.deepEqual(read.task.next, ['Fix the lander', 'Run the full pipeline test']);
      // the session keeps talking (a silent run is stuck, and a stuck run is due at once: next test)
      ok(cli(10, ['run', 'heartbeat']), 'heartbeat');
      ok(cli(15, ['task', 'note', 'the lander lock was stale', '--append']), 'task note');
      assert.equal(cli(20, ['task', 'due']).code, 0, '19 minutes after the read: not due');
      const d = cli(21, ['task', 'due', '--json']);
      assert.equal(d.code, 4, '20 minutes after the read: due, a note in between did not move the clock');
      assert.deepEqual([d.json.due, d.json.rereadDueAt, d.json.lastTaskReadAt], [true, at(21), at(1)]);
      const hb = ok(cli(21, ['run', 'heartbeat', '--cost', '0.4', '--json']), 'heartbeat').json;
      assert.equal(hb.rereadDue, true, 'the heartbeat tells the session it is due');
      const again = ok(cli(21, ['task', 'reread', '--json']), 'task reread 2').json;
      assert.equal(again.task.rereadDueAt, at(41));
      assert.equal(cli(22, ['task', 'due']).code, 0);
      assert.match(again.task.notes, /Never leave main red[\s\S]*the lander lock was stale/, 'nothing in the memory is lost');
    });

    await t('CLI: a stuck run is due at once, a run that speaks again is not', () => {
      ok(cli(22, ['run', 'state', 'stuck']), 'run state stuck');
      const d = cli(22, ['task', 'due', '--json']);
      assert.equal(d.code, 4); assert.equal(d.json.stuck, true);
      ok(cli(23, ['task', 'reread']), 'reread when stuck');
      const st = ok(cli(23, ['status', '--json']), 'status').json;
      assert.equal(st.run.state, 'running', 'a stuck session that speaks is running again');
      assert.equal(cli(24, ['task', 'due']).code, 0);
      // silent past STUCK_MIN: stale, so due, without anyone having marked it stuck
      const silent = cli(40, ['task', 'due', '--json']);
      assert.equal(silent.code, 4); assert.equal(silent.json.stuck, true);
      ok(cli(40, ['run', 'heartbeat']), 'heartbeat');
    });

    let passId; let failId;
    await t('CLI: activity open / log / close round trip (id, badge, times, duration, cost, details)', () => {
      const opened = ok(cli(41, ['activity', 'open', '--kind', 'ci', '--title', 'CI on the lander fix', '--cmd', 'gh pr checks 950']), 'activity open');
      passId = opened.out;
      assert.match(passId, /^a-\d{4}$/, 'open prints the new id and nothing else');
      let list = ok(cli(42, ['activity', 'list', '--json']), 'list').json;
      assert.deepEqual([list.length, list[0].id, list[0].state, list[0].kind, list[0].startedAt, list[0].endedAt, list[0].durationMs], [1, passId, 'running', 'ci', at(41), '', 0]);
      ok(cli(43, ['activity', 'log', passId, '--cmd', 'gh run watch 777', '--output', 'build ok', '--file', 'deploy/lander.mjs', '--pr', '950', '--pr-state', 'open',
        '--ci', 'https://github.com/o/r/actions/runs/777', '--ci-name', 'ci', '--ci-state', 'running', '--cost', '0.3']), 'activity log');
      ok(cli(44, ['activity', 'log', passId, '--output', 'tests ok', '--pr', '950', '--pr-state', 'merged', '--ci', '777', '--ci-state', 'pass']), 'activity log 2');
      const closed = ok(cli(46, ['activity', 'close', passId, '--state', 'pass', '--cost', '0.55', '--json']), 'activity close').json;
      assert.deepEqual(Object.keys(closed), ['id', 'runId', 'kind', 'title', 'state', 'startedAt', 'endedAt', 'durationMs', 'costUsd', 'details']);
      assert.deepEqual([closed.runId, closed.state, closed.startedAt, closed.endedAt, closed.durationMs, closed.costUsd], ['run-test', 'pass', at(41), at(46), 300000, 0.55]);
      assert.deepEqual(closed.details.commands, ['gh pr checks 950', 'gh run watch 777']);
      assert.match(closed.details.output, /build ok[\s\S]*tests ok/);
      assert.deepEqual(closed.details.files, ['deploy/lander.mjs']);
      assert.equal(closed.details.prs.length, 1, 'a PR already listed is updated in place');
      assert.deepEqual([closed.details.prs[0].number, closed.details.prs[0].state], [950, 'merged']);
      assert.equal(closed.details.ciRuns.length, 1, 'a CI run already listed is updated in place');
      assert.deepEqual([closed.details.ciRuns[0].id, closed.details.ciRuns[0].name, closed.details.ciRuns[0].state], ['777', 'ci', 'pass']);
      assert.equal(A.validateActivity(closed).ok, true);

      const reopen = cli(47, ['activity', 'close', passId, '--state', 'fail']);
      assert.equal(reopen.code, 1, 'a closed activity is never reopened'); assert.match(reopen.err, /autofixer:/);
      assert.equal(cli(47, ['activity', 'log', passId, '--output', 'late']).code, 1);
      assert.equal(cli(47, ['activity', 'close', 'a-9999', '--state', 'pass']).code, 1, 'an activity that is not there');
      assert.equal(cli(47, ['activity', 'close', passId]).code, 2, 'close needs a state');

      failId = ok(cli(47, ['activity', 'open', '--kind', 'test', '--title', 'Planted failure is caught']), 'open 2').out;
      assert.notEqual(failId, passId);
      const failed = ok(cli(48, ['activity', 'close', failId, '--state', 'fail', '--error', 'exit 1: check red', '--cost', '0.2', '--json']), 'close fail').json;
      assert.deepEqual([failed.state, failed.durationMs, failed.details.errors], ['fail', 60000, ['exit 1: check red']]);
      list = ok(cli(48, ['activity', 'list', '--json']), 'list').json;
      assert.deepEqual(list.map((a) => [a.id, a.state]), [[passId, 'pass'], [failId, 'fail']], 'oldest first');
      // one row per activity in the temp data dir
      const rows = readdirSync(join(dataDir, 'pipeline-autofixer', 'activities', 'run-test')).filter((f) => f.endsWith('.json')).sort();
      assert.deepEqual(rows, [`${passId}.json`, `${failId}.json`]);
      assert.deepEqual(A.normActivity(JSON.parse(readFileSync(join(dataDir, 'pipeline-autofixer', 'activities', 'run-test', `${passId}.json`), 'utf8'))), closed, 'the stored row is the contract record');
    });

    await t('CLI: totals (progress, badges, cost so far, what is next)', () => {
      const running = ok(cli(49, ['activity', 'open', '--kind', 'fix', '--title', 'Fix the planted failure']), 'open 3').out;
      let tot = ok(cli(49, ['totals', '--json']), 'totals').json;
      assert.deepEqual(tot, { progressPct: 0, pass: 1, fail: 1, running: 1, costUsd: 0.75, next: 'Fix the lander' }, 'cost: the activities add up to more than the run reported (0.4)');
      ok(cli(50, ['run', 'heartbeat', '--cost', '2.5']), 'heartbeat');
      ok(cli(50, ['task', 'done']), 'task done');
      ok(cli(50, ['task', 'start']), 'task start');
      tot = ok(cli(50, ['totals', '--json']), 'totals 2').json;
      assert.deepEqual(tot, { progressPct: 33, pass: 1, fail: 1, running: 1, costUsd: 2.5, next: 'Run the full pipeline test' });
      ok(cli(50, ['task', 'next', 'Come back to the flaky slot test']), 'task next');
      assert.equal(ok(cli(50, ['totals', '--json']), 'totals 3').json.progressPct, 25, 'queueing a job is an honest drop');
      const st = ok(cli(50, ['status', '--json']), 'status').json;
      assert.deepEqual(st.totals, ok(cli(50, ['totals', '--json']), 'totals 4').json, 'status carries the same totals');
      assert.deepEqual([st.task.doing, st.task.done], ['Fix the lander', ['Probe the pipeline']]);
      assert.equal(A.validateState({ $axf: st.$axf, run: st.run, task: st.task, activities: st.activities, missing: st.missing }).ok, true);
      assert.match(ok(cli(50, ['totals']), 'totals line').out, /Run run-test running: 25% · 1 pass, 1 fail, 1 running · \$2\.50 · next: Run the full pipeline test/);
      const refused = cli(51, ['run', 'state', 'passed']);
      assert.equal(refused.code, 1, 'a run never passes while an activity runs');
      ok(cli(52, ['activity', 'close', running, '--state', 'skipped']), 'close skipped');
      tot = ok(cli(52, ['totals', '--json']), 'totals 5').json;
      assert.deepEqual([tot.pass, tot.fail, tot.running], [1, 1, 0], 'skipped is counted in none');
    });

    await t('CLI: a missing thing notifies once (logged once, one alert, never sent again, retried only when it did not go out)', () => {
      const args = ['missing', 'add', '--what', 'NPM publish token', '--kind', 'token', '--why', 'the registry rejects the publish step', '--json'];
      const first = ok(cli(53, args), 'missing add');
      const alerts = alertsIn(first.err);
      assert.equal(alerts.length, 1, 'one alert');
      assert.deepEqual([alerts[0].source, alerts[0].key, alerts[0].meta.type], ['autofix', 'autofix:missing:token-npm-publish-token', 'autofix.missing']);
      assert.deepEqual([first.json.sent, first.json.missing.id, first.json.missing.notified, first.json.missing.at], [true, 'token-npm-publish-token', at(53), at(53)]);
      const second = ok(cli(58, args), 'missing add again');
      assert.equal(alertsIn(second.err).length, 0, 'the same gap reported again sends nothing');
      assert.deepEqual([second.json.sent, second.json.missing.notified, second.json.missing.at], [false, at(53), at(53)], 'logged and told at the first time');
      const list = ok(cli(58, ['missing', 'list', '--json']), 'missing list').json;
      assert.equal(list.length, 1);
      assert.equal(ok(cli(58, ['status', '--json']), 'status').json.run.state, 'running', 'the run keeps working meanwhile');

      // the notification could not go out: the record stays un-notified and the next add tries again, once
      const tool = ['missing', 'add', '--what', 'Maestro CLI', '--kind', 'tool', '--why', 'not installed and no installer reachable', '--json'];
      const dark = ok(cli(59, tool, { AXF_AUTOFIX_NOTIFY: 'off' }), 'missing add (notify off)');
      assert.deepEqual([dark.json.sent, dark.json.missing.notified, alertsIn(dark.err).length], [false, '', 0]);
      const retry = ok(cli(60, tool), 'missing add retry');
      assert.deepEqual([retry.json.sent, retry.json.missing.notified, retry.json.missing.at, alertsIn(retry.err).length], [true, at(60), at(59), 1]);
      assert.equal(alertsIn(ok(cli(61, tool), 'missing add 3').err).length, 0);
      assert.equal(cli(61, ['missing', 'add', '--what', 'x', '--kind', 'wish', '--why', 'y']).code, 2, 'only token | key | tool');

      ok(cli(62, ['missing', 'resolve', 'tool-maestro-cli']), 'resolve');
      assert.deepEqual(ok(cli(62, ['missing', 'list', '--json']), 'list').json.map((m) => m.id), ['token-npm-publish-token'], 'a resolved thing leaves the list');
      assert.equal(existsSync(join(dataDir, 'pipeline-autofixer', 'missing', 'tool-maestro-cli.json')), false);
      assert.equal(cli(62, ['missing', 'resolve', 'tool-maestro-cli']).code, 1);
    });

    await t('CLI: restart keeps the memory and makes it due; pass ends the run at 100%', () => {
      const open = ok(cli(63, ['activity', 'open', '--kind', 'action', '--title', 'Half done when the session died']), 'open').out;
      ok(cli(64, ['run', 'state', 'restarting']), 'restarting');
      const st = ok(cli(64, ['status', '--json']), 'status').json;
      assert.equal(st.activities.find((a) => a.id === open).state, 'fail', 'rows still running end as fail on a restart');
      ok(cli(65, ['run', 'start', '--session', 'axf-test-2']), 'run start (same run)');
      const after = ok(cli(65, ['status', '--json']), 'status').json;
      assert.deepEqual([after.run.id, after.run.startedAt, after.run.session], ['run-test', T0, 'axf-test-2'], 'the same run, its history kept');
      assert.equal(after.activities.length, st.activities.length);
      assert.equal(after.task.doing, 'Fix the lander');
      assert.equal(cli(65, ['task', 'due']).code, 4, 'a fresh session reads the memory first');
      ok(cli(65, ['task', 'reread']), 'reread');
      ok(cli(66, ['task', 'set', '--doing', '', '--next', '--done', 'Probe the pipeline', '--done', 'Fix the lander', '--done', 'Run the full pipeline test']), 'task set');
      assert.equal(ok(cli(66, ['totals', '--json']), 'totals').json.progressPct, 99, '99 until the full pipeline test says so');
      ok(cli(67, ['run', 'state', 'passed']), 'passed');
      const end = ok(cli(67, ['status', '--json']), 'status').json;
      assert.deepEqual([end.run.state, end.totals.progressPct, end.live], ['passed', 100, false]);
      assert.equal(cli(68, ['run', 'state', 'running']).code, 1, 'passed is terminal');
      const runs = JSON.parse(readFileSync(join(dataDir, 'pipeline-autofixer', 'runs.json'), 'utf8'));
      assert.deepEqual([runs.$axf, runs.current, runs.runs.length, runs.runs[0].state, runs.runs[0].endedAt], ['autofix-runs@1', 'run-test', 1, 'passed', at(67)]);
      const task = JSON.parse(readFileSync(join(dataDir, 'pipeline-autofixer', 'task.json'), 'utf8'));
      assert.equal(task.$axf, 'autofix-task@1'); assert.equal(task.done.length, 3);
      assert.ok(task.done.every((r) => r.id && r.text && r.doneAt), 'task rows carry id, text and doneAt');
    });
  }

  // ---------------------------------------------------------------- 3. the watchdog's decisions, dry

  await t("watchdog (engine clock): silent 10 min → stuck, stuck 20 min → restart, ended / waiting runs left alone", () => {
    let s = A.reduce(A.emptyState(), { type: 'run-start', at: T0, id: 'r1' });
    s = A.reduce(s, { type: 'heartbeat', at: at(1) });
    assert.deepEqual(A.tick(A.emptyState(), at(99)), [], 'no run: nothing');
    assert.deepEqual(A.tick(s, at(10)), [], '9 minutes silent: alive');
    assert.equal(A.isStale(s.run, at(10)), false);
    assert.deepEqual(A.tick(s, at(11)), [{ type: 'stuck', at: at(11) }]);
    const stuck = A.reduce(s, A.tick(s, at(11))[0]);
    assert.equal(stuck.run.state, 'stuck');
    assert.deepEqual(A.tick(stuck, at(15)), [], 'stuck, not yet twice the limit');
    const restart = A.tick(stuck, at(31));
    assert.deepEqual(restart.map((e) => e.type), ['restart']);
    assert.equal(A.reduce(stuck, restart[0]).run.state, 'restarting');
    assert.deepEqual(A.tick(A.reduce(stuck, restart[0]), at(99)), [], 'restarting: the runner is on it');
    const waiting = A.reduce(s, { type: 'missing', at: at(2), missing: { id: 'key-x', what: 'x', kind: 'key', why: 'y' }, blocking: true });
    assert.deepEqual(A.tick(waiting, at(99)), [], 'waiting for a missing thing: left alone');
    assert.deepEqual(A.tick(A.reduce(s, { type: 'stop', at: at(2) }), at(99)), [], 'stopped: left alone');
    assert.deepEqual(A.tick(A.reduce(s, { type: 'pass', at: at(2) }), at(99)), [], 'passed: left alone');
    assert.deepEqual(A.tick(A.reduce(s, { type: 'heartbeat', at: at(30) }), at(31)), [], 'a heartbeat keeps it alive');
  });

  if (!existsSync(WATCHDOG)) skipped.push('launcher watchdog decide / tick --dry-run (deploy/pipeline-autofixer/watchdog.mjs is not in this tree)');
  else {
    const W = await import(pathToFileURL(WATCHDOG).href);
    const now = Date.parse(at(60));
    const run = (o = {}) => ({ run: { id: 'r1', state: 'running', startedAt: T0, lastSeenAt: at(58), lastTaskReadAt: at(50), ...o } });
    const sess = [{ name: 'axf-pipeline-autofixer-run', createdAt: Date.parse(T0) }];
    const up = { pid: 1, runId: 'r1', alive: true };
    const d = (o) => W.decide({ status: run(), sessions: sess, follower: up, now, ...o });

    await t('watchdog decide (dry): the decision table', () => {
      assert.equal(W.STALE_MIN, A.STUCK_MIN, 'the launcher and the contract agree on 10 minutes');
      assert.equal(d({}).action, 'none');
      assert.equal(d({ status: null }).action, 'error');
      assert.equal(d({ status: { error: 'boom' } }).action, 'error');
      assert.equal(d({ status: { run: {} }, sessions: [] }).action, 'launch', 'no run yet: start one');
      assert.equal(d({ status: run({ state: 'passed' }), sessions: [] }).action, 'passed', 'passed: stop relaunching');
      assert.equal(d({ status: run({ state: 'passed' }), sessions: [] }).stopFollower, true, 'and the leftover follower is stopped');
      assert.equal(d({ status: run({ state: 'passed' }) }).stopFollower, false, 'not while the session is still there');
      assert.equal(d({ status: run({ state: 'stopped' }), sessions: [] }).action, 'stopped', 'stopped on purpose: not relaunched');
      assert.equal(d({ sessions: [], queued: 'q-7' }).action, 'restart', 'it runs outside the build slots: no session is a dead session, never a wait for a slot');
      assert.equal(d({ sessions: [] }).action, 'restart', 'session dead: restart');
      const stale = d({ status: run({ lastSeenAt: at(49) }) });
      assert.deepEqual([stale.action, stale.ageMin], ['restart', 11], 'heartbeat older than 10 minutes: restart');
      assert.equal(d({ status: run({ lastSeenAt: at(51) }) }).action, 'none', '9 minutes: alive');
      assert.equal(d({ status: run({ lastSeenAt: at(49) }), launch: { at: at(55) } }).action, 'none', 'just launched after waiting for a slot: not restarted for the wait');
      assert.equal(d({ follower: { pid: 0, runId: '', alive: false } }).action, 'follower', 'a dead transcript follower is restarted');
    });

    await t('watchdog decide (dry): the re-read nudge, one per re-read', () => {
      assert.equal(d({ due: true }).action, 'nudge', 'task due (exit 4): nudge the session');
      assert.equal(d({ due: true, nudge: { at: at(55), run: 'r1' } }).action, 'none', 'already nudged since the last read: not again');
      assert.equal(d({ due: true, nudge: { at: at(45), run: 'r1' } }).action, 'nudge', 'it re-read since that nudge: the next one may go');
      assert.equal(d({ due: true, nudge: { at: at(55), run: 'old-run' } }).action, 'nudge', "another run's nudge does not count");
      assert.equal(d({ due: true, sessions: [] }).action, 'restart', 'a dead session is restarted, not nudged');
      assert.equal(d({ due: false }).action, 'none');
    });

    await t('watchdog decide (dry): restarts back off at the hourly cap', () => {
      const six = [5, 15, 25, 35, 45, 55].map((m) => at(m));
      const capped = d({ sessions: [], restarts: six });
      assert.equal(capped.action, 'backoff'); assert.match(capped.why, /6 restarts in the last hour/);
      assert.equal(d({ sessions: [], restarts: six.slice(1) }).action, 'restart');
      assert.equal(d({ sessions: [], restarts: [at(-30), ...six.slice(1)] }).action, 'restart', 'restarts older than an hour do not count');
      assert.equal(d({ sessions: [], restarts: six, maxRestarts: 7 }).action, 'restart');
    });

    if (haveCli) {
      await t('watchdog tick --dry-run on the temp store: decides, launches nothing, writes nothing', () => {
        const home = join(tmp, 'watchdog-home');
        const dry = (minute, extra = {}) => {
          const r = spawnSync(process.execPath, [WATCHDOG, 'tick', '--dry-run', '--json'], {
            encoding: 'utf8', timeout: 60000,
            env: { ...baseEnv, AXF_AUTOFIX_NOW: at(minute), AXF_AUTOFIX_HOME: home, AXF_AUTOFIX_REPO: repo, AXF_AUTOFIX_PLUGIN: here, AXF_AUTOFIX_NAME: `autofix-selftest-${process.pid}`, AXF_AUTOFIX_RUN_SH: join(tmp, 'never-run.sh'), ...extra },
          });
          assert.equal(r.status, 0, `tick --dry-run: exit ${r.status} ${r.stderr}`);
          return JSON.parse(r.stdout);
        };
        // the store from part 2: run-test passed
        const passed = dry(70);
        assert.deepEqual([passed.action, passed.run, passed.state, passed.dry], ['passed', 'run-test', 'passed', true]);
        // a second store with a live run whose session is gone
        const other = { AXF_PLUGINS_DATA_DIR: join(tmp, 'plugins-2') };
        assert.equal(dry(70, other).action, 'launch', 'an empty store: no run yet');
        ok(cli(70, ['run', 'start', '--id', 'run-dead'], other), 'run start');
        ok(cli(71, ['run', 'heartbeat'], other), 'heartbeat');
        const dead = dry(72, other);
        assert.deepEqual([dead.action, dead.run, dead.sessions], ['restart', 'run-dead', []]);
        const before = ok(cli(73, ['status', '--json'], other), 'status').json;
        assert.deepEqual([before.run.state, before.activities.length], ['running', 0], 'a dry run records no restart');
        assert.equal(existsSync(home), false, 'and leaves no watchdog state, log or nudge behind');
      });
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

await t('fix-cycle judges CI like the lander: a required check the CI scope skipped has reported', async () => {
  const { judgeChecks } = await import(new URL('./fix-cycle.mjs', import.meta.url).href);
  const run = (name, conclusion, status = 'completed') => ({ name, status, conclusion, started_at: T0 });
  const req = ['Gradle', 'Web'];
  assert.equal(judgeChecks([run('Gradle', 'success'), run('Web', 'skipped')], req).state, 'green', 'scope-skipped required check');
  assert.equal(judgeChecks([run('Gradle', 'success'), run('Web', 'failure')], req).state, 'red');
  assert.equal(judgeChecks([run('Gradle', 'success'), run('Web', 'cancelled')], req).state, 'red', 'a cancelled required check is not green');
  assert.equal(judgeChecks([run('Gradle', 'success')], req).state, 'pending', 'a required check that never reported');
  assert.equal(judgeChecks([run('Gradle', 'success'), run('Web', null, 'in_progress')], req).state, 'pending');
});

await t('verify: a cancelled main run is judged by the earliest later run that finished', async () => {
  const { judgingRun } = await import(new URL('./fix-cycle.mjs', import.meta.url).href);
  const r = (id, min, status, conclusion = null) => ({ id, head_branch: 'main', created_at: new Date(Date.parse(T0) + min * 60e3).toISOString(), status, conclusion });
  const own = r(1, 0, 'completed', 'cancelled');
  const busy = [own, r(2, 5, 'completed', 'cancelled'), r(3, 10, 'completed', 'success'), r(4, 20, 'completed', 'cancelled'), r(5, 30, 'queued')];
  assert.equal(judgingRun(busy, own).id, 3, 'the green run after it judges, not the newest (still queued) one');
  assert.equal(judgingRun([own, r(2, 5, 'completed', 'cancelled'), r(3, 10, 'in_progress')], own).id, 3, 'none finished yet: the earliest still going');
  assert.equal(judgingRun([own, r(3, 10, 'completed', 'failure')], own).conclusion, 'failure', 'a red later run judges too');
  assert.equal(judgingRun([r(0, -5, 'completed', 'success'), own], own), null, 'an older run never judges');
});

await t('fix cycle: the land path self-test (self-merge on green, failed merge, undo, guard) passes', () => {
  const r = spawnSync(process.execPath, [join(here, 'fix-cycle.test.mjs')], { encoding: 'utf8', timeout: 600000 });
  assert.equal(r.status, 0, `fix-cycle.test.mjs exit ${r.status}:\n${String(r.stdout).slice(-1500)}\n${String(r.stderr).slice(-3000)}`);
  console.log(String(r.stdout).trim());
});

await t('probes: the dead-line checks self-test (idle dispatcher, ghost step, recovery watchdog not passing) passes', () => {
  const r = spawnSync(process.execPath, [join(here, 'probes.test.mjs')], { encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, `probes.test.mjs exit ${r.status}:\n${String(r.stdout).slice(-1500)}\n${String(r.stderr).slice(-3000)}`);
  console.log(String(r.stdout).trim().split('\n').pop());
});

for (const s of skipped) console.log(`skipped: ${s}`);
console.log(`pipeline-autofixer self-test: ${n} tests passed${skipped.length ? `, ${skipped.length} part(s) skipped` : ''}`);
