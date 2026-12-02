// node --test deploy/pipeline-status/services.test.mjs — the services section of the pipeline status: the lander, the
// watchdogs, the orchestrator tick, the overnight check-in, the gate drill and every axf timer and cron job, each with
// state, last run and result, next run, a settings pointer and a log tail. A fake systemctl and journalctl, temp cron,
// log and systemd folders: the real host is never asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as S from './services.mjs';

const NOW = Date.parse('2026-12-01T12:00:30.000Z');

/** A host: `units` = { name: { timer: {…show props}, service: {…}, next: 'list-timers line', journal: [lines] } }. */
function host(units, { crons = {}, logs = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axf-services-'));
  const sd = join(dir, 'systemd'); const cronDir = join(dir, 'cron.d'); const logDir = join(dir, 'log'); const data = join(dir, 'units');
  for (const d of [sd, cronDir, logDir, data]) mkdirSync(d, { recursive: true });
  for (const [name, u] of Object.entries(units)) {
    writeFileSync(join(sd, `${name}.timer`), '[Timer]\n');
    writeFileSync(join(data, `${name}.timer.show`), Object.entries({ LoadState: 'loaded', ...u.timer }).map(([k, v]) => `${k}=${v}`).join('\n'));
    writeFileSync(join(data, `${name}.service.show`), Object.entries(u.service ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'));
    writeFileSync(join(data, `${name}.timer.next`), u.next ?? '');
    writeFileSync(join(data, `${name}.service.journal`), (u.journal ?? []).join('\n'));
  }
  for (const [name, text] of Object.entries(crons)) writeFileSync(join(cronDir, name), text);
  for (const [name, text] of Object.entries(logs)) writeFileSync(join(logDir, name), text);
  const sc = join(dir, 'systemctl');
  writeFileSync(sc, `#!/bin/sh\necho "$*" >> ${join(dir, 'systemctl.calls')}\ncase "$1" in\n  --version) echo "systemd 255";;\n  show) [ -f "${data}/$2.show" ] && cat "${data}/$2.show" || printf 'LoadState=not-found\\nActiveState=inactive\\n';;\n  list-timers) cat "${data}/$2.next" 2>/dev/null;;\n  *) exit 1;;\nesac\n`);
  const jc = join(dir, 'journalctl');
  writeFileSync(jc, `#!/bin/sh\ncat "${data}/$2.journal" 2>/dev/null\n`);
  chmodSync(sc, 0o755); chmodSync(jc, 0o755);
  const env = { ...process.env, AXF_SYSTEMCTL: sc, AXF_JOURNALCTL: jc, AXF_SYSTEMD_DIR: sd, AXF_CRON_DIR: cronDir, AXF_LOG_DIR: logDir,
    AXF_LANDER_DIR: join(dir, 'lander'), AXF_LOOP_DATA: join(dir, 'loop'), AXF_LOOP_SHARED: join(dir, 'loop'), AXF_GATE_DRILL_DIR: join(dir, 'drill') };
  return { dir, env, calls: join(dir, 'systemctl.calls') };
}
const T = (s) => `Tue 2026-12-01 ${s} UTC`;
const ok = { ActiveState: 'inactive', Result: 'success', ExecMainStatus: '0' };
const UNITS = {
  'axf-lander': { timer: { ActiveState: 'active', UnitFileState: 'enabled', LastTriggerUSec: T('11:59:51'), NextElapseUSecRealtime: '', Description: 'AXF lander tick, every minute' },
    service: { ...ok, ExecMainStartTimestamp: T('11:59:51'), ExecMainExitTimestamp: T('11:59:58') }, next: `${T('12:00:51')} 21s left ${T('11:59:51')} 39s ago axf-lander.timer axf-lander.service` },
  'axf-expected-state-watchdog': { timer: { ActiveState: 'active', UnitFileState: 'enabled', LastTriggerUSec: T('11:42:00'), NextElapseUSecRealtime: T('12:02:00'), Description: 'AXF expected-state watchdog, every 20 minutes' },
    service: { ...ok, ExecMainStartTimestamp: T('11:42:00') }, journal: ['pass: nothing to stop', 'store: 1117 builds'] },
  'axf-expected-state-guard': { timer: { ActiveState: 'active', UnitFileState: 'enabled', LastTriggerUSec: T('11:59:00'), Description: 'guard' }, service: { ActiveState: 'failed', Result: 'exit-code', ExecMainStatus: '1', ExecMainStartTimestamp: T('11:59:00') }, journal: ['guard: the console did not answer'] },
  'axf-watchdog-l3': { timer: { ActiveState: 'active', UnitFileState: 'enabled', LastTriggerUSec: T('12:00:20') }, service: { ActiveState: 'activating', Result: 'success', ExecMainStatus: '0', ExecMainStartTimestamp: T('12:00:20') } },
  'claude-loop': { timer: { ActiveState: 'active', UnitFileState: 'enabled', LastTriggerUSec: T('11:39:00'), Description: 'AXF overnight check-in every 30 minutes' }, service: { ...ok, ExecMainStartTimestamp: T('11:39:00') }, next: `${T('12:09:00')} 8min left` },
  'axf-gate-drill': { timer: { ActiveState: 'active', UnitFileState: 'enabled', LastTriggerUSec: 'Tue 2026-12-01 08:31:12 UTC', NextElapseUSecRealtime: 'Wed 2026-12-02 08:30:00 UTC', Description: 'AXF gate drill every night' }, service: { ...ok, ExecMainStartTimestamp: 'Tue 2026-12-01 08:31:12 UTC' } },
  'axf-pipeline-status': { timer: { ActiveState: 'inactive', UnitFileState: 'disabled', LastTriggerUSec: 'n/a' }, service: { ActiveState: 'inactive' } },
  'axf-something-new': { timer: { ActiveState: 'active', UnitFileState: 'enabled', LastTriggerUSec: T('11:00:00'), Description: 'A timer nobody listed' }, service: { ...ok, ExecMainStartTimestamp: T('11:00:00') }, journal: ['did its thing'] },
};
const CRONS = {
  'axf-orchestrator-tick': '* * * * * root S=/opt/axf/x/orchestrator.mjs; [ -f $S ] && cd /opt/axf && flock -n /run/x.lock timeout 600 node $S tick >> /var/log/axf-orchestrator-tick.log 2>&1\n',
  'axf-watchdog-l2': '* * * * * root node /opt/axf/deploy/watchdog/layer2.mjs run >> /var/log/axf-watchdog-l2.log 2>&1\n',
  'axf-watchdog-audits': '17,47 * * * * root node /opt/axf/deploy/watchdog/audits.mjs run >> /var/log/axf-watchdog-audits.log 2>&1\n',
  'axf-reaper': '# the reaper\nSHELL=/bin/sh\n*/2 * * * * root node /opt/axf/framework/cli/reaper.mjs run --by cron >> /var/log/axf-reaper.log 2>&1\n',
  'axf-data-backup': 'PATH=/usr/bin\n17 3 * * * root docker exec axf-data python backup.py run >> /root/backup.log 2>&1\n',
  'not-ours': '* * * * * root true\n',
};
const LOGS = { 'axf-lander.log': `${Array.from({ length: 12 }, (_, i) => `tick ${i + 1}: nothing to land`).join('\n')}\n`, 'axf-orchestrator-tick.log': 'tick ok\n\x1b[32mlaunched s3\x1b[0m\n' };

test('pure: systemd times, show output, cron schedules and their next run, the state of a timer', () => {
  assert.equal(S.parseSystemdTime('Tue 2026-12-01 23:39:51 UTC'), '2026-12-01T23:39:51.000Z'); assert.equal(S.parseSystemdTime('n/a'), ''); assert.equal(S.parseSystemdTime(''), '');
  assert.deepEqual(S.parseShow('ActiveState=active\nDescription=a=b\n\n'), { ActiveState: 'active', Description: 'a=b' });
  assert.equal(S.cronNext('* * * * *', NOW), '2026-12-01T12:01:00.000Z'); assert.equal(S.cronNext('*/10 * * * *', NOW), '2026-12-01T12:10:00.000Z');
  assert.equal(S.cronNext('17,47 * * * *', NOW), '2026-12-01T12:17:00.000Z'); assert.equal(S.cronNext('17 3 * * *', NOW), '2026-12-02T03:17:00.000Z');
  assert.equal(S.cronNext('0 0 1 * *', NOW), '', 'a schedule it cannot work out is not guessed'); assert.equal(S.cronNext('nonsense', NOW), '');
  assert.deepEqual(['* * * * *', '*/2 * * * *', '17,47 * * * *', '17 3 * * *', '0 0 1 * *'].map(S.scheduleWords), ['every minute', 'every 2 minutes', 'at :17 and :47 every hour', 'every day at 03:17 UTC', '0 0 1 * *']);
  assert.deepEqual(S.parseCron(CRONS['axf-reaper']), { schedule: '*/2 * * * *', command: 'node /opt/axf/framework/cli/reaper.mjs run --by cron >> /var/log/axf-reaper.log 2>&1', log: '/var/log/axf-reaper.log' });
  assert.equal(S.parseCron('# only a comment\nSHELL=/bin/sh\n'), null);
  assert.equal(S.timerState({ ActiveState: 'active', UnitFileState: 'enabled' }, { ActiveState: 'inactive', Result: 'success' }), 'on');
  assert.equal(S.timerState({ ActiveState: 'active', UnitFileState: 'enabled' }, { ActiveState: 'activating', Result: 'success' }), 'running');
  assert.equal(S.timerState({ ActiveState: 'active', UnitFileState: 'enabled' }, { ActiveState: 'failed', Result: 'exit-code' }), 'failed');
  assert.equal(S.timerState({ ActiveState: 'inactive', UnitFileState: 'disabled' }, { ActiveState: 'inactive' }), 'off');
  assert.equal(S.timerState({ LoadState: 'not-found', ActiveState: 'inactive' }, {}), 'missing');
});

test('every service: the lander, the watchdogs, the orchestrator tick, the check-in, the gate drill and every axf timer and cron job', async () => {
  const h = host(UNITS, { crons: CRONS, logs: LOGS });
  const list = await S.servicesNow(h.env, NOW);
  const by = Object.fromEntries(list.map((s) => [s.id, s]));
  // the pipeline's own, in the order the Services view shows them, then whatever else the host has
  assert.deepEqual(list.slice(0, S.KNOWN.length).map((s) => s.id), S.KNOWN.map((k) => k.id));
  for (const id of ['lander', 'orchestrator-tick', 'expected-state-watchdog', 'expected-state-guard', 'watchdog-l2', 'watchdog-l3', 'build-watchdog', 'watchdog-audits', 'check-in', 'gate-drill', 'pipeline-status', 'reaper', 'tmux-keepalive']) assert.ok(by[id]?.known, id);
  assert.deepEqual(list.slice(S.KNOWN.length).map((s) => [s.id, s.kind, s.known]), [['axf-something-new', 'timer', false], ['axf-data-backup', 'cron', false]], 'a timer or cron job nobody listed shows up by itself; a cron file that is not ours does not');
  for (const s of list) { assert.ok(['running', 'on', 'off', 'failed', 'missing', 'unknown'].includes(s.state), s.id); assert.ok(s.label && s.unit && s.log && Array.isArray(s.log.lines), s.id); assert.ok('lastRun' in s && 'nextRun' in s && 'settings' in s, s.id); }
});

test('state, last run and result, next run', async () => {
  const h = host(UNITS, { crons: CRONS, logs: LOGS });
  const by = Object.fromEntries((await S.servicesNow(h.env, NOW)).map((s) => [s.id, s]));
  assert.deepEqual([by.lander.state, by.lander.enabled, by.lander.lastRun, by.lander.nextRun, by.lander.schedule], ['on', true, { at: '2026-12-01T11:59:51.000Z', result: 'ok', exit: 0 }, '2026-12-01T12:00:51.000Z', 'AXF lander tick, every minute'], 'a timer that runs "every N after the last run" gets its next run from list-timers');
  assert.deepEqual([by['expected-state-watchdog'].state, by['expected-state-watchdog'].nextRun], ['on', '2026-12-01T12:02:00.000Z']);
  assert.deepEqual([by['expected-state-guard'].state, by['expected-state-guard'].lastRun.result, by['expected-state-guard'].lastRun.exit], ['failed', 'failed', 1], 'a last run that failed shows as failed');
  assert.deepEqual([by['watchdog-l3'].state, by['watchdog-l3'].lastRun.result], ['running', 'running']);
  assert.deepEqual([by['pipeline-status'].state, by['pipeline-status'].enabled, by['pipeline-status'].lastRun], ['off', false, null], 'a disabled timer that never ran');
  assert.deepEqual([by['tmux-keepalive'].state, by['tmux-keepalive'].enabled, by['tmux-keepalive'].lastRun, by['tmux-keepalive'].nextRun], ['missing', null, null, ''], 'a timer that is not installed is missing, not off');
  assert.deepEqual([by['gate-drill'].lastRun.at, by['gate-drill'].nextRun], ['2026-12-01T08:31:12.000Z', '2026-12-02T08:30:00.000Z']);
  // cron jobs: the schedule in words, the next run from it, the last run from the log's last write
  assert.deepEqual([by['orchestrator-tick'].kind, by['orchestrator-tick'].state, by['orchestrator-tick'].schedule, by['orchestrator-tick'].nextRun], ['cron', 'on', 'every minute', '2026-12-01T12:01:00.000Z']);
  assert.equal(by['orchestrator-tick'].lastRun.result, 'unknown'); assert.ok(Date.parse(by['orchestrator-tick'].lastRun.at) > 0);
  assert.deepEqual([by['watchdog-audits'].schedule, by['watchdog-audits'].nextRun], ['at :17 and :47 every hour', '2026-12-01T12:17:00.000Z']);
  assert.deepEqual([by.reaper.schedule, by.reaper.nextRun, by.reaper.lastRun], ['every 2 minutes', '2026-12-01T12:02:00.000Z', null], 'a cron job whose log is not there has no last run');
  assert.deepEqual([by['build-watchdog'].state, by['build-watchdog'].enabled], ['missing', null], 'a cron job whose file is not there is missing');
});

test('a settings pointer and a log tail for each', async () => {
  const h = host(UNITS, { crons: CRONS, logs: LOGS });
  const by = Object.fromEntries((await S.servicesNow(h.env, NOW)).map((s) => [s.id, s]));
  assert.deepEqual(by.lander.settings, { cli: 'node deploy/lander/settings.mjs get', address: 'view:pipeline/tab:pipeline.view=services/panel:service.lander', rest: 'GET /api/plugins/build-orchestrator/lander-settings' }); // axf-plugin:build-orchestrator
  assert.equal(by['check-in'].settings.cli, 'node deploy/claude-loop/loop.mjs get'); assert.equal(by['check-in'].settings.address, 'view:pipeline/tab:pipeline.view=services/panel:service.check-in');
  assert.match(by['gate-drill'].settings.cli, /drill\.mjs last/); assert.match(by['orchestrator-tick'].settings.cli, /pipeline\.mjs settings/); assert.equal(by['expected-state-watchdog'].settings.address, 'view:expected-state');
  assert.equal(by['axf-something-new'].settings, null, 'a service nobody listed has no settings pointer');
  // the lander has a log file: its last 8 lines; a unit without one: its journal; colour codes are stripped
  assert.equal(by.lander.log.source, join(h.env.AXF_LOG_DIR, 'axf-lander.log')); assert.equal(by.lander.log.lines.length, S.LOG_LINES); assert.equal(by.lander.log.lines.at(-1), 'tick 12: nothing to land'); assert.equal(by.lander.log.lines[0], 'tick 5: nothing to land');
  assert.deepEqual([by['expected-state-watchdog'].log.source, by['expected-state-watchdog'].log.lines], ['journalctl -u axf-expected-state-watchdog.service', ['pass: nothing to stop', 'store: 1117 builds']]);
  assert.deepEqual(by['orchestrator-tick'].log.lines, ['tick ok', 'launched s3']);
  assert.deepEqual(by['axf-something-new'].log.lines, ['did its thing']); assert.deepEqual(by.reaper.log.lines, []);
});

test('what only the service knows: the lander\'s switch and pause, the check-in\'s switch, the drill\'s last result', async () => {
  const h = host(UNITS, { crons: CRONS, logs: LOGS });
  let by = Object.fromEntries((await S.servicesNow(h.env, NOW)).map((s) => [s.id, s]));
  assert.deepEqual([by.lander.extra.switch, by.lander.extra.paused, by.lander.extra.sizeCapLines], ['on', false, 4000]);
  assert.deepEqual([by['check-in'].extra.switch, by['check-in'].extra.everyMin, by['check-in'].extra.model], ['on', 30, 'opus']); assert.equal(by['gate-drill'].extra.lastOk, null);
  // switched off, paused, a missed gate: the state says so whatever the timer says
  mkdirSync(h.env.AXF_LANDER_DIR, { recursive: true }); writeFileSync(join(h.env.AXF_LANDER_DIR, 'control.json'), JSON.stringify({ paused: true }));
  mkdirSync(h.env.AXF_LOOP_SHARED, { recursive: true }); writeFileSync(join(h.env.AXF_LOOP_SHARED, 'settings.json'), JSON.stringify({ checkinOn: false }));
  mkdirSync(h.env.AXF_GATE_DRILL_DIR, { recursive: true }); writeFileSync(join(h.env.AXF_GATE_DRILL_DIR, 'last.json'), JSON.stringify({ $axf: 'gate-drill@1', at: '2026-12-01T08:31:40.000Z', ok: false, total: 9, caught: 8, missed: 1, gates: [{ id: 'second-active', caught: false }, { id: 'split-no-id', caught: true }] }));
  by = Object.fromEntries((await S.servicesNow(h.env, NOW)).map((s) => [s.id, s]));
  assert.deepEqual([by.lander.state, by.lander.extra.paused], ['off', true], 'a paused lander is off');
  assert.deepEqual([by['check-in'].state, by['check-in'].extra.switch], ['off', 'off'], 'a check-in switched off is off though its timer ticks');
  assert.deepEqual([by['gate-drill'].state, by['gate-drill'].extra.lastOk, by['gate-drill'].extra.missed], ['failed', false, ['second-active']], 'a drill that missed a gate is failed');
});

test('read-only, and a host without systemd answers unknown instead of guessing', async () => {
  const h = host(UNITS, { crons: CRONS, logs: LOGS });
  await S.servicesNow(h.env, NOW);
  const { readFileSync } = await import('node:fs');
  const verbs = new Set(readFileSync(h.calls, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')[0]));
  assert.deepEqual([...verbs].sort(), ['--version', 'list-timers', 'show'], 'only reads: nothing is started, stopped, enabled or disabled');
  const none = Object.fromEntries((await S.servicesNow({ ...h.env, AXF_SYSTEMCTL: join(h.dir, 'no-such-binary') }, NOW)).map((s) => [s.id, s]));
  assert.deepEqual([none.lander.state, none.lander.enabled, none.lander.lastRun], ['unknown', null, null]); assert.equal(none['orchestrator-tick'].state, 'on', 'cron jobs are still read from their files');
});

test('the snapshot carries the services section; the CLI answers it alone too', () => {
  const h = host(UNITS, { crons: CRONS, logs: LOGS });
  const env = { ...h.env, AXF_BUILDS_STORE: join(h.dir, 'store.json'), AXF_BUILD_IDS_DIR: join(h.dir, 'ids'), AXF_BUILD_ITEMS_MODE: 'local', AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: '0', AXF_DATA_URL: 'off',
    AXF_SLOTS_DIR: join(h.dir, 'slots'), AXF_MAIN_HOLD_FILE: join(h.dir, 'main-hold.json'), AXF_MODEL_TRIAGE_DIR: join(h.dir, 'triage'), AXF_PIPELINE_STATUS_DIR: join(h.dir, 'status'), AXF_PIPELINE_STATUS_CHECKOUT: join(h.dir, 'none'), AXF_REAPER: 'off' };
  writeFileSync(env.AXF_BUILDS_STORE, JSON.stringify({ $axf: 'builds@1', rev: 1, builds: [] }));
  const CLI = fileURLToPath(new URL('./status.mjs', import.meta.url));
  const run = (...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { env, encoding: 'utf8', timeout: 120e3 }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const snap = JSON.parse(run('--json').out.trim().split('\n').pop()).snapshot;
  assert.ok(Array.isArray(snap.services) && snap.services.length >= S.KNOWN.length); assert.deepEqual(snap.missing, []);
  const lander = snap.services.find((s) => s.id === 'lander');
  assert.deepEqual([lander.state, lander.lastRun.result, lander.settings.cli], ['on', 'ok', 'node deploy/lander/settings.mjs get']); assert.equal(lander.log.lines.length, S.LOG_LINES);
  const alone = JSON.parse(run('services', '--json').out.trim().split('\n').pop());
  assert.equal(alone.services.length, snap.services.length); assert.ok(alone.generatedAt);
  const text = run('services').out;
  assert.match(text, /^Lander +on +last 12-01 11:59 ok · next 12-01 12:00 · AXF lander tick, every minute$/m); assert.match(text, /^VPS guard +failed /m);
  assert.match(run().out, /Services: \d+ \(.*VPS guard failed.*\)/);
});
