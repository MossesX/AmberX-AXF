// Self-test of the three standing checks behind "nothing dead may hold the line":
//   node apps/console-web/plugins/pipeline-autofixer/probes.test.mjs      (test.mjs runs it too.)
// Each case is planted as the facts the probes read (the dispatcher's tick log, the slots, the Queue, the build
// records, the tmux sessions, the processes, the recovery watchdog's status); nothing on the host is asked or changed.
//   a. dispatcher-idle: launched 0 for more than N ticks with free slots and work in the Queue fails and names the
//      active build that blocks it (B-0007, failed at Running CI, Dec 4-5 2026); a working or landing holder passes
//   b. stuck-building: a step marked building with no tmux session and no claude process past the grace fails, even
//      while another step of the same build runs (B-0003 s8, exit 129)
//   c. recovery-watchdog: a last host pass older than two periods fails, even while its cron still beats
// Every failure names the Watchdog's dead-line stage as the fixer and carries no fix of its own.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-probes-test-'));
const tickLog = join(tmp, 'tick.log');
process.env.AXF_PROBE_TICK_LOG = tickLog;
process.env.AXF_PROBE_DATA = join(tmp, 'data');
for (const k of ['AXF_PROBE_IDLE_TICKS', 'AXF_PROBE_GHOST_MIN', 'AXF_PROBE_RECOVERY_PERIODS']) delete process.env[k];
const P = await import('./probes.mjs');

const NOW = Date.parse('2026-12-05T21:28:00.000Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const B7 = 'watchdog-fix-unknown-started-axf-13';
const B3 = 'vps-fixes-the-pipeline-end-to-end-dec-4';
let n = 0;
const t = async (name, fn) => { await fn(); n += 1; console.log(`ok ${n} ${name}`); };

/** `count` tick lines, one a minute, the newest one minute before NOW. `launched(i)`: i = 0 is the oldest. */
const ticks = (count, { active = B7, launched = () => 0 } = {}) => Array.from({ length: count }, (_, i) => `overrun-check: 1 building step(s), 0 overrun(s), 0 newly flagged\ntick ${ago(count - i)} · launched 0 · pipeline 2.0: active ${active || 'none'}, launched ${launched(i)}`).join('\n');
const json = (v) => ({ code: 0, out: JSON.stringify(v), err: '', ms: 1, json: v });
/** A context whose readers answer with the planted facts. */
function ctxOf({ log = ticks(12), free = 6, queue = ['next-build-one', 'next-build-two'], building = [], records = [], tmux = [], procs = [], slotsQueue = [], recovery = null } = {}) {
  writeFileSync(tickLog, `${log}\n`);
  const ctx = P.makeContext();
  ctx.now = NOW;
  ctx.slots = async () => json({ used: 6 - free, cap: 6, free, queued: slotsQueue.length, queue: slotsQueue, running: [] });
  ctx.builds = async (statuses) => json({ items: statuses.includes('split') ? queue.map((id, i) => ({ id, number: `B-00${20 + i}`, status: 'split', statusAt: ago(600), heldAt: '' })) : building });
  ctx.records = async (ids) => ({ ok: true, why: '', builds: records.filter((b) => ids.includes(b.id)) });
  ctx.tmux = async () => (tmux === null ? null : tmux.map((name) => ({ name, created: NOW - 3600000, dead: false, panePid: 1, cmd: 'bash' })));
  ctx.procs = async () => procs;
  ctx.recovery = async () => json(recovery);
  return ctx;
}
const run = (id, facts) => P.runOne(id, ctxOf(facts));
const pointsAtDeadLine = (r, rule) => {
  assert.equal(r.data.fixer.stage, 'dead-line', 'the fixer is the dead-line stage');
  assert.equal(r.data.fixer.rule, rule);
  assert.match(r.suggestedFix, /^Fixer: the Watchdog's dead-line stage/);
  assert.match(r.suggestedFix, /Do not clear it by hand/);
};

try {
  await t('the tick log is read as the dispatcher writes it', () => {
    const parsed = P.parseTicks(`noise\ntick 2026-12-06T02:13:19.803Z · launched 0 · pipeline 2.0: active ${B7}, launched 0\ntick 2026-12-06T02:14:50.149Z · launched 1 · launch failed 2 · pipeline 2.0: active ${B7}, launched 2\ntick 2026-12-06T02:15:50.000Z · launched 0 · pipeline 2.0 failed: boom\ntick 2026-12-06T02:16:50.000Z · launched 0 · pipeline 2.0: active none, launched 0`);
    assert.deepEqual(parsed.map((x) => [x.launched, x.active, x.error]), [[0, B7, ''], [3, B7, ''], [0, '', 'boom'], [0, '', '']]);
    assert.deepEqual(P.idleRun(parsed), { count: 2, since: '2026-12-06T02:15:50.000Z', active: '', lastAt: '2026-12-06T02:16:50.000Z', error: '' });
    assert.equal(P.idleRun([]).count, 0);
  });

  // ------------------------------------------------------------------------------------------- a. dispatcher-idle
  const failed = { id: B7, number: 'B-0007', status: 'failed', statusAt: ago(1440), heldAt: '', aside: null, steps: [] };
  await t('a. a failed build holding the active place with slots free and a Queue: failing, and it is named', async () => {
    const r = await run('dispatcher-idle', { records: [failed] });
    assert.equal(r.ok, false);
    assert.equal(r.severity, 'critical');
    assert.match(r.evidence, /launched 0 for 12 tick\(s\) in a row/);
    assert.match(r.evidence, new RegExp(`blocked by the active build ${B7} \\(B-0007\\): it has been failed for`));
    assert.match(r.evidence, /6 slot\(s\) free, 2 build\(s\) in the Queue/);
    assert.match(r.evidence, /next-build-one/);
    assert.equal(r.data.blockedBy, B7);
    assert.equal(r.data.holder.status, 'failed');
    pointsAtDeadLine(r, 'dead-holder');
  });
  await t('a. a holder marked building with nothing running for it is a dead holder too (on hold or not)', async () => {
    const r = await run('dispatcher-idle', { log: ticks(30, { active: B3 }), records: [{ id: B3, number: 'B-0003', status: 'building', statusAt: ago(300), heldAt: ago(20), aside: null, steps: [] }] });
    assert.equal(r.ok, false);
    assert.match(r.evidence, new RegExp(`blocked by the active build ${B3} \\(B-0003\\): it is building and on hold with no tmux session and no claude process`));
    pointsAtDeadLine(r, 'dead-holder');
  });
  await t('a. no build holds the active place and still nothing launches: failing', async () => {
    const r = await run('dispatcher-idle', { log: ticks(12, { active: '' }) });
    assert.equal(r.ok, false);
    assert.match(r.evidence, /no build holds the active place/);
    pointsAtDeadLine(r, 'dead-holder');
  });
  await t('a. not failing: under the tick limit, a launch in the run, no free slot, an empty Queue', async () => {
    assert.equal((await run('dispatcher-idle', { log: ticks(10), records: [failed] })).ok, true, '10 ticks is the limit, not past it');
    assert.equal((await run('dispatcher-idle', { log: ticks(11), records: [failed] })).ok, false, '11 ticks is past it');
    assert.equal((await run('dispatcher-idle', { log: ticks(30, { launched: (i) => (i === 25 ? 1 : 0) }), records: [failed] })).ok, true, 'a launch 4 ticks ago');
    assert.equal((await run('dispatcher-idle', { free: 0, records: [failed] })).ok, true);
    assert.equal((await run('dispatcher-idle', { queue: [], records: [failed] })).ok, true);
  });
  await t('a. not failing: the holder works, is with the lander, or has stepped aside', async () => {
    const working = await run('dispatcher-idle', { records: [{ ...failed, status: 'building', statusAt: ago(90) }], tmux: [`axf-${B7}--s2--earl`] });
    assert.equal(working.ok, true);
    assert.match(working.evidence, /wait their turn behind the active build .*it is working/);
    const landing = await run('dispatcher-idle', { records: [{ ...failed, status: 'running-ci', statusAt: ago(40) }] });
    assert.equal(landing.ok, true);
    assert.match(landing.evidence, /with the lander \(running-ci/);
    assert.equal((await run('dispatcher-idle', { records: [{ ...failed, aside: { at: ago(5), by: 'watchdog', why: 'failed' } }] })).ok, true);
  });
  await t('a. a tick log that is not there is a failure, never a pass', async () => {
    const ctx = ctxOf({ records: [failed] });
    rmSync(tickLog);
    const r = await P.runOne('dispatcher-idle', ctx);
    assert.equal(r.ok, false);
    assert.equal(r.severity, 'low');
  });

  // -------------------------------------------------------------------------------------------- b. stuck-building
  const step = (id, min, extra = {}) => ({ id, status: 'building', tmux: `axf-${B3}--${id}--sully`, worktree: `/root/axf-builds/${B3}--${id}`, statusAt: ago(min), statusLog: [{ status: 'sending', at: ago(min + 1) }, { status: 'building', at: ago(min) }], ...extra });
  const b3 = (steps) => ({ building: [{ id: B3, number: 'B-0003', status: 'building', statusAt: ago(1600), heldAt: '' }], records: [{ id: B3, number: 'B-0003', status: 'building', statusAt: ago(1600), heldAt: '', aside: null, steps: [...steps, { id: 's1', status: 'completed', tmux: '', worktree: '', statusAt: ago(2000), statusLog: [] }] }] });
  await t('b. a building step with no tmux session and no claude process past the grace: failing, while another step of the build runs', async () => {
    const r = await run('stuck-building', { ...b3([step('s8', 1748), step('s9', 30)]), tmux: [`axf-${B3}--s9--sully`, 'keepalive'], procs: [{ pid: 9, ppid: 1, etimes: 60, comm: 'claude', args: `claude -p --settings /tmp/x/axf-${B3}--s9.settings.json`, cwd: `/root/axf-builds/${B3}--s9` }] });
    assert.equal(r.ok, false);
    assert.equal(r.severity, 'high');
    assert.match(r.evidence, /1 of 2 building step\(s\) have no tmux session and no claude process past the 5 min grace/);
    assert.match(r.evidence, new RegExp(`${B3} \\(B-0003\\) s8 \\[axf-${B3}--s8--sully\\] building for 29\\.1 h`));
    assert.deepEqual(r.data.ghosts.map((g) => [g.build, g.step, g.tmux, g.claude]), [[B3, 's8', false, false]]);
    pointsAtDeadLine(r, 'ghost-step');
  });
  await t('b. the grace: a step that turned building a moment ago, or whose launch still waits for a slot, is not a ghost', async () => {
    assert.equal((await run('stuck-building', b3([step('s8', 4)]))).ok, true, 'inside the 5 min grace');
    assert.equal((await run('stuck-building', b3([step('s8', 6)]))).ok, false, 'past it');
    assert.equal((await run('stuck-building', { ...b3([step('s8', 6)]), slotsQueue: [{ id: 'q1', name: `${B3}--s8`, build: B3, state: 'waiting' }] })).ok, true, 'waiting for a slot');
  });
  await t('b. alive: the recorded session, the dispatcher-named session, or a claude process of the step (by name or worktree)', async () => {
    assert.equal((await run('stuck-building', { ...b3([step('s8', 60)]), tmux: [`axf-${B3}--s8--sully`] })).ok, true);
    assert.equal((await run('stuck-building', { ...b3([step('s8', 60, { tmux: '' })]), tmux: [`axf-${B3}--s8`] })).ok, true);
    assert.equal((await run('stuck-building', { ...b3([step('s8', 60)]), procs: [{ pid: 7, ppid: 1, etimes: 9, comm: 'claude', args: 'claude -p', cwd: `/root/axf-builds/${B3}--s8` }] })).ok, true);
    assert.equal((await run('stuck-building', { ...b3([step('s8', 60)]), procs: [{ pid: 7, ppid: 1, etimes: 9, comm: 'claude', args: `claude -p --settings /tmp/axf-${B3}--s8.settings.json`, cwd: '/' }] })).ok, true);
    // a shell left over from the step is not a claude process, and s80's session is not s8's
    const r = await run('stuck-building', { ...b3([step('s8', 60)]), tmux: [`axf-${B3}--s80--sully`], procs: [{ pid: 7, ppid: 1, etimes: 9, comm: 'bash', args: `bash claude-headless.sh --name ${B3}--s8`, cwd: `/root/axf-builds/${B3}--s8` }, { pid: 8, ppid: 1, etimes: 9, comm: 'claude', args: `claude -p --settings /tmp/axf-${B3}--s80.settings.json`, cwd: '/' }] });
    assert.equal(r.ok, false);
  });
  await t('b. where tmux cannot be asked the steps are not judged: a low failure, not a pass and not a ghost', async () => {
    const r = await run('stuck-building', { ...b3([step('s8', 60)]), tmux: null });
    assert.equal(r.ok, false);
    assert.equal(r.severity, 'low');
    assert.equal(r.data, undefined);
  });

  // ----------------------------------------------------------------------------------------- c. recovery-watchdog
  const status = ({ sessionsRun = ago(1), sessionsOn = true, enabled = true, lastTick = ago(0.5), interval = 1 } = {}) => ({
    $axf: 'watchdogs-status@1', ok: true, enabled, cron: { installed: true }, lastTick, lastPass: sessionsRun,
    watches: [{ id: 'sessions', hostOnly: true, enabled: sessionsOn, intervalMin: interval, lastRun: sessionsRun, lastError: '' }, { id: 'rows', hostOnly: false, enabled: true, intervalMin: 5, lastRun: ago(0.2), lastError: '' }],
  });
  await t('c. a last host pass older than two periods: failing, even though the cron still beats and another watch just ran', async () => {
    const r = await run('recovery-watchdog', { recovery: status({ sessionsRun: ago(8000), sessionsOn: false }) });
    assert.equal(r.ok, false);
    assert.match(r.evidence, /its last host pass was 6 d ago .* over 2 periods of 1 min/);
    assert.match(r.evidence, /switched off: its sessions watch/);
    assert.match(r.evidence, /its cron still beats, so it runs and does nothing/);
    assert.equal(r.data.limitMin, 2);
    pointsAtDeadLine(r, 'recovery-pass');
  });
  await t('c. two periods is the line: a pass inside it is fine, one past it is not; the period is the watch\'s own', async () => {
    assert.equal((await run('recovery-watchdog', { recovery: status({ sessionsRun: ago(1.9) }) })).ok, true);
    assert.equal((await run('recovery-watchdog', { recovery: status({ sessionsRun: ago(2.5) }) })).ok, false);
    assert.equal((await run('recovery-watchdog', { recovery: status({ sessionsRun: ago(9), interval: 5 }) })).ok, true);
    assert.equal((await run('recovery-watchdog', { recovery: status({ sessionsRun: ago(11), interval: 5 }) })).ok, false);
  });
  await t('c. never passed, switched off, or no status at all: failing', async () => {
    assert.match((await run('recovery-watchdog', { recovery: status({ sessionsRun: '' }) })).evidence, /never made a host pass/);
    const off = await run('recovery-watchdog', { recovery: status({ enabled: false }) });
    assert.equal(off.ok, false);
    assert.match(off.evidence, /switched off: the watchdog/);
    assert.equal((await run('recovery-watchdog', { recovery: null })).ok, false);
  });

  await t('the three checks are in the registry and a full run ranks a dead holder first', async () => {
    for (const id of ['dispatcher-idle', 'stuck-building', 'recovery-watchdog']) assert.ok(P.PROBES.some((p) => p.id === id), id);
    const ctx = ctxOf({ records: [failed, ...b3([step('s8', 1748)]).records], building: b3([]).building, recovery: status({ sessionsRun: ago(8000), sessionsOn: false }) });
    const results = await P.runAll({ only: ['recovery-watchdog', 'stuck-building', 'dispatcher-idle'], ctx });
    assert.deepEqual(results.map((r) => [r.id, r.ok]), [['dispatcher-idle', false], ['stuck-building', false], ['recovery-watchdog', false]]);
    for (const r of results) assert.equal(r.data.fixer.stage, 'dead-line');
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`probes self-test: ${n} tests passed`);
