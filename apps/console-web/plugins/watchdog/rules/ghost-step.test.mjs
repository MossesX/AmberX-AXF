// Self-test of the ghost-step rule: node --test apps/console-web/plugins/watchdog/rules/ghost-step.test.mjs
//   1. B-0003 s8 (Dec 4 2026): session ended 4:20 PM ET with exit 129 (hangup), step still building, its estimate not
//      yet overrun -> a ghost, reset and relaunch
//   2. a live step (tmux session up, or only its claude process up) -> left alone
//   3. a step whose session ended inside the grace window -> left alone until the window passes
//   4. the Pipeline Autofixer is never returned; unreadable session lists return nothing plus the flag
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findGhostSteps, DEFAULT_GHOST_STEP_MINUTES } from './ghost-step.mjs';

const at = (iso) => Date.parse(iso);
const ENDED = '2026-12-04T21:20:00.000Z'; // Dec 4 2026 4:20 PM ET
const STARTED = '2026-12-04T20:50:00.000Z';

const b0003 = (step = {}) => ({
  id: 'B-0003', status: 'building', flow: 'pipeline-2',
  steps: [
    { id: 's7', status: 'done', tmux: 'axf-B-0003--s7--earl' },
    { id: 's8', status: 'building', estimate: '60 min', tmux: 'axf-B-0003--s8--earl', statusAt: STARTED,
      statusLog: [{ status: 'ready', at: '2026-12-04T20:40:00.000Z' }, { status: 'building', at: STARTED }],
      endedAt: ENDED, exitCode: 129, ...step },
  ],
});
const other = ['axf-console', 'axf-claude-loop--earl', 'brett-shell'];
const run = (o) => findGhostSteps({ tmuxSessions: other, claudeProcesses: [], settings: {}, ...o });

test('B-0003 s8: session hung up (exit 129), step still building, estimate not overrun -> ghost, reset and relaunch', () => {
  const now = at('2026-12-04T21:30:00.000Z'); // 40 min into a 60 min estimate, 10 min with no session
  const r = run({ builds: [b0003()], now });
  assert.equal(r.unreadable, false);
  assert.equal(r.length, 1);
  const [g] = r;
  assert.equal(g.buildId, 'B-0003');
  assert.equal(g.stepId, 's8');
  assert.equal(g.session, 'axf-B-0003--s8--earl');
  assert.equal(g.lastSeenAt, ENDED);
  assert.equal(g.minutesDead, 10);
  assert.equal(g.action, 'reset-relaunch');
  assert.match(g.reason, /no live session/);
  assert.match(g.reason, /exit 129/);
  assert.match(g.reason, /whatever its estimate says/);
  // a day later (what really happened) it is still caught
  const day = run({ builds: [b0003()], now: at('2026-12-05T21:28:00.000Z') });
  assert.equal(day.length, 1);
  assert.equal(day[0].minutesDead, 24 * 60 + 8);
});

test('a live step is left alone: its tmux session, or only its claude process, is up', () => {
  const now = at('2026-12-04T22:30:00.000Z');
  const live = { endedAt: undefined, exitCode: undefined };
  assert.deepEqual([...run({ builds: [b0003(live)], tmuxSessions: [...other, 'axf-B-0003--s8--earl'], now })], []);
  assert.deepEqual([...run({ builds: [b0003(live)], tmuxSessions: [...other, { name: 'axf-B-0003--s8--fran' }], now })], []);
  assert.deepEqual([...run({ builds: [b0003(live)], claudeProcesses: [{ pid: 4242, session: '', build: 'B-0003', step: 's8' }], now })], []);
  assert.deepEqual([...run({ builds: [b0003(live)], claudeProcesses: [{ pid: 4243, args: ['claude', '--name', 'axf-B-0003--s8--earl', '-p'] }], now })], []);
  // another step's session (s80, s7) does not keep s8 alive
  const r = run({ builds: [b0003(live)], tmuxSessions: [...other, 'axf-B-0003--s80--earl', 'axf-B-0003--s7--earl'], now });
  assert.equal(r.length, 1);
  assert.equal(r[0].stepId, 's8');
});

test('a step inside the grace window is left alone, then caught once the window passes', () => {
  assert.equal(DEFAULT_GHOST_STEP_MINUTES, 5);
  assert.equal(run({ builds: [b0003()], now: at('2026-12-04T21:23:00.000Z') }).length, 0); // 3 min
  assert.equal(run({ builds: [b0003()], now: at('2026-12-04T21:25:00.000Z') }).length, 0); // exactly 5: not more than
  assert.equal(run({ builds: [b0003()], now: at('2026-12-04T21:25:01.000Z') }).length, 1);
  // the setting moves the window
  assert.equal(run({ builds: [b0003()], now: at('2026-12-04T21:30:00.000Z'), settings: { ghostStepMinutes: 15 } }).length, 0);
  assert.equal(run({ builds: [b0003()], now: at('2026-12-04T21:36:00.000Z'), settings: { ghostStepMinutes: 15 } }).length, 1);
  // a step that just started building with no session yet (the launcher is still starting it) is inside the window too
  const fresh = b0003({ endedAt: undefined, exitCode: undefined, statusAt: '2026-12-04T21:29:00.000Z', statusLog: [{ status: 'building', at: '2026-12-04T21:29:00.000Z' }] });
  assert.equal(run({ builds: [fresh], now: at('2026-12-04T21:30:00.000Z') }).length, 0);
});

test('the Pipeline Autofixer is never returned, and closed builds are not judged', () => {
  const now = at('2026-12-05T12:00:00.000Z');
  const fix = { id: 'autofix-run-7', status: 'building', steps: [{ id: 's1', status: 'building', statusAt: STARTED }] };
  const fixSession = { ...b0003({ tmux: 'axf-autofix-cycle-3--earl' }), id: 'B-0009' };
  const landed = { ...b0003(), id: 'B-0001', status: 'landed' };
  const deleted = { ...b0003(), id: 'B-0002', deleted: true };
  assert.deepEqual([...run({ builds: [fix, fixSession, landed, deleted], now })], []);
});

test('unreadable session lists return nothing plus the unreadable flag', () => {
  const now = at('2026-12-05T12:00:00.000Z');
  for (const o of [{ tmuxSessions: null }, { claudeProcesses: undefined }, { tmuxSessions: { error: 'no server' } }, { builds: null }]) {
    const r = run({ builds: [b0003()], now, ...o });
    assert.equal(r.length, 0);
    assert.equal(r.unreadable, true);
    assert.match(r.why, /could not read/);
  }
});
