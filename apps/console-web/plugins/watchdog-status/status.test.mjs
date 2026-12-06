/**
 * watchdog-status@1: the readers on fixture logs.
 *
 *   node --test apps/console-web/plugins/watchdog-status/status.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as S from './status.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-05T21:37:00.000Z');
const at = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
const DAY = 1440;
const watcher = (doc, id) => doc.watchers.find((w) => w.id === id);

/** A fixture place: logs, cron folder, snapshot folder, session watchdog folder, builds, sessions; no systemd. */
function place({ logs = {}, cron = Object.keys(logs), unit = null, session = null, builds = [], sessions = null, snapshot = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-status-'));
  for (const d of ['log', 'cron', 'snap', 'es', 'loop']) mkdirSync(join(dir, d));
  for (const [name, text] of Object.entries(logs)) writeFileSync(join(dir, 'log', `${name}.log`), Array.isArray(text) ? `${text.join('\n')}\n` : text);
  for (const name of cron) writeFileSync(join(dir, 'cron', name), `* * * * * root true\n`);
  if (session) writeFileSync(join(dir, 'es', 'watchdog-last.json'), JSON.stringify(session));
  if (snapshot) writeFileSync(join(dir, 'snap', 'snapshot.json'), JSON.stringify(snapshot));
  writeFileSync(join(dir, 'builds.json'), JSON.stringify({ builds }));
  const env = {
    PATH: process.env.PATH, HOME: dir, AXF_WATCHDOG_STATUS_NOW: new Date(NOW).toISOString(),
    AXF_WATCHDOG_STATUS_LOG_DIR: join(dir, 'log'), AXF_WATCHDOG_STATUS_CRON_DIR: join(dir, 'cron'), AXF_PIPELINE_STATUS_DIR: join(dir, 'snap'),
    AXF_EXPECTED_STATE_DIR: join(dir, 'es'), AXF_LOOP_SHARED: join(dir, 'loop'), AXF_LOOP_DATA: join(dir, 'loop'), AXHUB_PROJECTS_DIR: join(dir, 'no-projects'), AXF_WATCHDOG_STATUS_BUILDS: join(dir, 'builds.json'),
    AXF_SYSTEMCTL: 'off', AXF_JOURNALCTL: 'off',
  };
  if (sessions) { writeFileSync(join(dir, 'sessions.json'), JSON.stringify(sessions)); env.AXF_WATCHDOG_STATUS_SESSIONS = join(dir, 'sessions.json'); }
  if (unit) {
    // a systemctl / journalctl that answer the fixture
    const sc = join(dir, 'systemctl'); writeFileSync(sc, `#!/bin/sh\ncat <<'EOF'\n${unit.show}\nEOF\n`); chmodSync(sc, 0o755);
    const jc = join(dir, 'journalctl'); writeFileSync(jc, `#!/bin/sh\ncat <<'EOF'\n${(unit.journal ?? []).join('\n')}\nEOF\n`); chmodSync(jc, 0o755);
    env.AXF_SYSTEMCTL = sc; env.AXF_JOURNALCTL = jc;
  }
  return { dir, env };
}

test('a log with no pass for 5 days is stale', async () => {
  const { env } = place({ logs: {
    'axf-build-watchdog': [`watchdog pass ${at(5 * DAY)} · 1 watch(es) ran · 0 caught`, '  ✓ stale: 0 caught of 3 watched · 12 ms'],
    'axf-watchdog-l2': [`${at(5 * DAY)} 0 issue(s), 0 action(s)`],
  } });
  const doc = await S.statusNow(env);
  const rec = watcher(doc, 'recovery'); const l2 = watcher(doc, 'pipeline-layer2');
  assert.equal(rec.stale, true);
  assert.equal(rec.lastResult, 'ok');
  assert.equal(rec.lastPassAt, at(5 * DAY));
  assert.equal(l2.stale, true);
  assert.equal(l2.staleAfterMin, 5);
});

test('"verify:exit 1" is failed, and fresh', async () => {
  const { env } = place({ logs: { 'axf-watchdog-audits': [
    `${at(90)} ran verify:ok model-gate:ok build-origin:ok`,
    `${at(20)} ran verify:exit 1 model-gate:ok build-origin:ok`,
  ] } });
  const a = watcher(await S.statusNow(env), 'audit');
  assert.equal(a.lastResult, 'failed');
  assert.equal(a.stale, false);
  assert.equal(a.issues, 1);
  assert.match(a.lastLine, /verify:exit 1/);
  assert.equal(a.lastPassAt, at(20));
});

test('audits: a run that skipped everything is no pass; a clean run is ok', () => {
  const skipped = S.parseAudit([`${at(200)} ran verify:ok model-gate:ok build-origin:ok`, `${at(20)} ran none · skipped verify,model-gate,build-origin (load 9.1 on 8 cores)`]);
  assert.equal(skipped.lastPassAt, at(200));
  assert.equal(skipped.lastResult, 'ok');
  assert.match(skipped.lastLine, /ran none/);
  const part = S.parseAudit([`${at(20)} ran verify:exit 1 · skipped model-gate,build-origin (2 heavy step(s) running)`]);
  assert.deepEqual([part.lastResult, part.issues], ['failed', 1]);
  const all = S.parseAudit([`${at(20)} ran verify:exit 1 model-gate:exit 2 build-origin:exit 1`]);
  assert.equal(all.issues, 3);
  assert.equal(S.parseAudit([`${at(20)} ran verify:ok model-gate:ok build-origin:ok`, 'audits: ENOSPC: no space left on device, write']).lastResult, 'failed');
});

test('layer 2: the last pass line, its counts, and a crash after it', () => {
  const ok = S.parseLayer2([`${at(2)} 0 issue(s), 0 action(s)`, `${at(1)} 2 issue(s), 1 action(s) · 14 build(s) scanned`, '  Watchdog: step s6 retried at ready, attempt 2.']);
  assert.deepEqual([ok.lastResult, ok.lastPassAt, ok.issues, ok.actions], ['ok', at(1), 2, 1]);
  const crashed = S.parseLayer2([`${at(3)} 0 issue(s), 0 action(s)`, 'watchdog layer 2: UniqueViolation: duplicate key value', 'DETAIL:  Key (section)=(builds) already exists.']);
  assert.equal(crashed.lastResult, 'failed');
  assert.match(crashed.lastLine, /UniqueViolation/);
  assert.equal(crashed.lastPassAt, at(3));
  assert.equal(S.parseLayer2([]).lastResult, 'never');
});

test('recovery: a pass with every watch off is no pass (Nov 30 – Dec 5)', () => {
  const r = S.parseRecovery([`watchdog pass ${at(5 * DAY)} · 1 watch(es) ran · 2 caught`, `watchdog pass ${at(1)} · 0 watch(es) ran · 0 caught`, '  – rows: this watch is off']);
  assert.deepEqual([r.lastPassAt, r.issues, r.lastResult], [at(5 * DAY), 2, 'ok']);
});

test('a watcher whose source cannot be read is never and stale, not an error', async () => {
  const { env } = place({ cron: ['axf-watchdog-l2', 'axf-watchdog-audits', 'axf-build-watchdog'] });
  const doc = await S.statusNow(env);
  assert.equal(doc.$axf, 'watchdog-status@1');
  assert.deepEqual(doc.watchers.map((w) => w.id), ['pipeline-layer2', 'session-watchdog', 'audit', 'recovery', 'claude-loop']);
  for (const w of doc.watchers) {
    assert.deepEqual([w.id, w.lastResult, w.stale, w.lastPassAt], [w.id, 'never', true, '']);
    assert.deepEqual(Object.keys(w), ['id', 'label', 'every', 'lastPassAt', 'lastResult', 'lastLine', 'issues', 'actions', 'stale', 'staleAfterMin', 'state', 'source']);
  }
  assert.deepEqual(doc.stuck, []);
  assert.ok(Array.isArray(doc.standingSessions));
});

test('a missing schedule: the recovery watchdog is retired, layer 2 is missing and stale', async () => {
  const { env } = place({ logs: { 'axf-watchdog-l2': [`${at(1)} 0 issue(s), 0 action(s)`], 'axf-build-watchdog': [`watchdog pass ${at(9 * DAY)} · 1 watch(es) ran · 0 caught`] }, cron: [] });
  const doc = await S.statusNow(env);
  assert.deepEqual([watcher(doc, 'recovery').state, watcher(doc, 'recovery').stale], ['retired', false]);
  assert.deepEqual([watcher(doc, 'pipeline-layer2').state, watcher(doc, 'pipeline-layer2').stale], ['missing', true]);
});

test('the check-in: a failed unit is failed with the launcher\'s reason', async () => {
  const refusal = 'run.sh: the launcher exited 3: refused: session axf-claude-loop--paulie: may NOT run (no build has the ID "claude-loop").';
  const { env } = place({ unit: {
    show: ['LoadState=loaded', 'ActiveState=failed', 'Result=exit-code', 'ExecMainStatus=1', 'ExecMainStartTimestamp=Sat 2026-12-05 21:27:52 UTC', 'ExecMainExitTimestamp=Sat 2026-12-05 21:28:00 UTC'].join('\n'),
    journal: ['Starting claude-loop.service - AXF overnight check-in (Claude, headless)...', refusal, 'claude-loop.service: Main process exited, code=exited, status=1/FAILURE', "claude-loop.service: Failed with result 'exit-code'.", 'Failed to start claude-loop.service - AXF overnight check-in (Claude, headless).'],
  } });
  const c = watcher(await S.statusNow(env), 'claude-loop');
  assert.deepEqual([c.lastResult, c.lastPassAt, c.stale, c.source], ['failed', '2026-12-05T21:28:00.000Z', false, 'systemd']);
  assert.equal(c.lastLine, refusal);
  const clean = S.parseUnit('LoadState=loaded\nActiveState=inactive\nResult=success\nExecMainStatus=0\nExecMainExitTimestamp=Sat 2026-12-05 21:28:00 UTC', []);
  assert.equal(clean.lastResult, 'ok');
  assert.equal(S.parseUnit('LoadState=not-found\nActiveState=inactive', []).lastResult, 'never');
});

test('the session watchdog: its own last-pass record', async () => {
  const { env } = place({ session: { at: at(12), trigger: 'timer', found: 1, lines: ['stopped session axf-x: no build has that ID'] } });
  const s = watcher(await S.statusNow(env), 'session-watchdog');
  assert.deepEqual([s.lastResult, s.lastPassAt, s.issues, s.stale, s.source], ['ok', at(12), 1, false, 'file']);
  const old = place({ session: { at: at(5 * DAY), trigger: 'timer', found: 0, lines: [] } });
  assert.equal(watcher(await S.statusNow(old.env), 'session-watchdog').stale, true);
});

test('in the console\'s container the pipeline snapshot is the source', async () => {
  const { env } = place({ cron: [], snapshot: { services: [
    { id: 'watchdog-l2', state: 'on', log: { lines: [`${at(1)} 3 issue(s), 2 action(s)`, '  Watchdog: step s1 retried.'] } },
    { id: 'watchdog-audits', state: 'on', log: { lines: [`${at(20)} ran verify:exit 1 model-gate:ok build-origin:ok`] } },
    { id: 'check-in', state: 'failed', lastRun: { at: at(9), result: 'failed', exit: 1 }, log: { lines: ['run.sh: the launcher exited 3: refused', "claude-loop.service: Failed with result 'exit-code'."] } },
  ] } });
  env.AXF_WATCHDOG_STATUS_CRON_DIR = join(env.HOME, 'no-cron-here');
  const doc = await S.statusNow(env);
  assert.deepEqual([watcher(doc, 'pipeline-layer2').source, watcher(doc, 'pipeline-layer2').issues, watcher(doc, 'pipeline-layer2').stale], ['snapshot', 3, false]);
  assert.equal(watcher(doc, 'audit').lastResult, 'failed');
  assert.deepEqual([watcher(doc, 'claude-loop').lastResult, watcher(doc, 'claude-loop').lastLine], ['failed', 'run.sh: the launcher exited 3: refused']);
  assert.deepEqual([watcher(doc, 'recovery').lastResult, watcher(doc, 'recovery').stale], ['never', true]);
});

test('stuck: a failed build holding the place and everything waiting behind it (Dec 5)', async () => {
  const b = (id, status, minAgo, more = {}) => ({ id, status, statusAt: at(minAgo), flow: 'pipeline-2', ...more });
  const builds = [
    b('b-0007', 'failed', 1500, { failedFrom: 'building' }),
    b('w1', 'split', 1448), b('w2', 'split', 900), b('w3', 'split', 800), b('w4', 'split', 700), b('w5', 'split', 633),
    b('new', 'split', 5), b('onhold', 'split', 2000, { pipeline: { heldAt: at(1999) } }), b('done', 'landed', 3000), b('gone', 'archived', 3000),
  ];
  const doc = await S.statusNow(place({ builds }).env);
  assert.deepEqual(doc.stuck.map((s) => s.build), ['b-0007', 'w1', 'w2', 'w3', 'w4', 'w5']);
  assert.deepEqual(doc.stuck[1], { build: 'w1', status: 'split', minutes: 1448, why: 'waiting its turn while no build that is moving holds the active place' });
  // behind a build that is moving, waiting is not stuck; a build past its time is
  const moving = S.stuckBuilds([b('act', 'building', 20), b('w1', 'split', 1448), b('slow', 'running-ci', 200)], NOW, { budgets: { 'running-ci': 60, building: 300 } });
  assert.deepEqual(moving.map((s) => [s.build, s.minutes]), [['slow', 200]]);
});

test('standing sessions: running is told from the session names; unknown stays null', () => {
  const entries = [{ id: 'claude-loop', pattern: 'axf-claude-loop--<agent>' }, { id: 'pipeline-autofixer', pattern: 'axf-pipeline-autofixer*' }];
  assert.deepEqual(S.standingRows(entries, ['axf-claude-loop--paulie-072752', 'axf-some-build--s1--earl']), [
    { id: 'claude-loop', pattern: 'axf-claude-loop--<agent>', running: true }, { id: 'pipeline-autofixer', pattern: 'axf-pipeline-autofixer*', running: false }]);
  assert.equal(S.standingRows(entries, null)[0].running, null);
  assert.equal(S.patternTest('axf-claude-loop--<agent>')('axf-claude-loop-evil'), false);
});

test('the CLI prints the document; run needs --yes and a known watcher', () => {
  const { env } = place({ logs: { 'axf-watchdog-audits': [`${at(20)} ran verify:exit 1 model-gate:ok build-origin:ok`] } });
  const cli = (...a) => spawnSync(process.execPath, [join(HERE, 'status.mjs'), ...a], { env, encoding: 'utf8' });
  const doc = JSON.parse(cli('--json').stdout);
  assert.equal(doc.at, new Date(NOW).toISOString());
  assert.equal(watcher(doc, 'audit').lastResult, 'failed');
  assert.match(cli().stdout, /x Watchdog audits\s+failed/);
  assert.equal(cli('run', 'audit', '--json').status, 3);
  assert.equal(cli('run', 'nope', '--yes', '--json').status, 2);
});
