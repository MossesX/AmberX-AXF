// node --test deploy/claude-loop/loop.test.mjs — the overnight check-in's settings (claude-loop@1): one true source,
// validated, read by run.sh, applied to the timer, a run request from the console. Temp folders, a fake systemctl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as LOOP from './loop.mjs';
import * as SS from '../../framework/core/settings-sources.mjs';
import { loadSources } from '../../framework/cli/settings-audit.mjs';
import * as W from '../watchdog/core.mjs';

const CLI = fileURLToPath(new URL('./loop.mjs', import.meta.url));
function scene({ host = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axf-loop-'));
  const sd = join(dir, 'systemd'); mkdirSync(sd, { recursive: true });
  const calls = join(dir, 'systemctl.calls'); writeFileSync(calls, '');
  const sc = join(dir, 'systemctl'); writeFileSync(sc, `#!/bin/sh\necho "$*" >> ${calls}\n[ "$1" = show ] && printf 'ActiveState=active\\nNextElapseUSecRealtime=Tue 2026-12-01 23:30:00 UTC\\nLastTriggerUSec=Tue 2026-12-01 23:00:00 UTC\\n'\nexit 0\n`); chmodSync(sc, 0o755);
  const tmux = join(dir, 'tmux'); writeFileSync(tmux, '#!/bin/sh\n[ "$1" = ls ] && printf "keepalive\\naxf-claude-loop--joey\\n"\nexit 0\n'); chmodSync(tmux, 0o755);
  if (host) writeFileSync(join(sd, 'claude-loop.timer'), '[Timer]\nOnUnitActiveSec=30min\n');
  const env = { ...process.env, AXF_LOOP_DATA: join(dir, 'data'), AXF_LOOP_SHARED: join(dir, 'shared'), AXF_SYSTEMD_DIR: sd, AXF_SYSTEMCTL: sc, AXF_TMUX: tmux, AXF_ACTOR: '' };
  delete env.AXF_LOOP_HOST;
  const cli = (...args) => { const r = spawnSync(process.execPath, [CLI, ...args, '--json'], { env, encoding: 'utf8' }); return { code: r.status, out: JSON.parse(r.stdout.trim().split('\n').pop() || '{}') }; };
  return { dir, sd, env, cli, calls: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean) };
}

test('defaults: on, every 30 minutes, Opus, the launcher picks the account, 25 minute limit', () => {
  const x = scene();
  assert.deepEqual(LOOP.load(x.env), { checkinOn: true, everyMin: 30, claudeModel: 'opus', claudeAccount: '', timeLimitMin: 25 });
  const r = x.cli('get');
  assert.equal(r.code, 0); assert.deepEqual(r.out.settings, LOOP.DEFAULTS); assert.equal(r.out.owner, 'deploy/claude-loop/loop.mjs');
  assert.deepEqual(Object.keys(r.out.labels), LOOP.KEYS);
});

test('set validates every value first: a bad one is refused (exit 2) and nothing is saved', () => {
  const x = scene();
  for (const bad of [['everyMin=2'], ['everyMin=1000'], ['everyMin=ten'], ['claudeModel=sonnet'], ['claudeModel=haiku'], ['claudeAccount=bad name!'], ['timeLimitMin=1'], ['checkinOn=maybe'], ['nope=1'], ['everyMin=60', 'claudeModel=sonnet'], []]) {
    const r = x.cli('set', ...bad);
    assert.equal(r.code, 2, bad.join(' ')); assert.equal(r.out.ok, false); assert.equal(r.out.code, 'invalid');
  }
  assert.ok(!existsSync(join(x.env.AXF_LOOP_SHARED, 'settings.json')), 'a refused set wrote nothing, not even its good half');
  assert.throws(() => LOOP.validate('claudeModel', 'sonnet'), /opus or fable \(never Sonnet or Haiku\)/);
});

test('set, on and off save to the one settings file, with who and when; the short names are input only', () => {
  const x = scene();
  let r = x.cli('set', 'interval=60', 'model=fable', 'account=worker2', 'timeout=40', '--by', 'brett');
  assert.equal(r.code, 0); assert.deepEqual(r.out.changed, ['everyMin', 'claudeModel', 'claudeAccount', 'timeLimitMin']);
  const doc = JSON.parse(readFileSync(join(x.env.AXF_LOOP_SHARED, 'settings.json'), 'utf8'));
  assert.deepEqual([doc.everyMin, doc.claudeModel, doc.claudeAccount, doc.timeLimitMin, doc.updatedBy], [60, 'fable', 'worker2', 40, 'brett']);
  assert.ok(!('interval' in doc) && !('model' in doc), 'a short name is never stored');
  assert.equal(x.cli('off').out.settings.checkinOn, false); assert.equal(LOOP.load(x.env).checkinOn, false);
  assert.deepEqual(x.cli('off').out.changed, [], 'already off: nothing to change');
  assert.equal(x.cli('on').out.settings.checkinOn, true);
  assert.equal(x.cli('get', 'interval').out.value, 60);
  const sh = spawnSync(process.execPath, [CLI, 'get', '--sh'], { env: x.env, encoding: 'utf8' }).stdout.trim().split('\n');
  assert.deepEqual(sh, ['checkinOn=on', 'everyMin=60', 'claudeModel=fable', 'claudeAccount=worker2', 'timeLimitMin=40'], 'what run.sh reads');
  assert.equal(readFileSync(join(x.env.AXF_LOOP_SHARED, 'settings.log.jsonl'), 'utf8').trim().split('\n').length, 3, 'every change is one history line');
});

test('a stored value that is no longer valid falls back to its default; unknown stored keys are ignored', () => {
  const x = scene();
  mkdirSync(x.env.AXF_LOOP_SHARED, { recursive: true });
  writeFileSync(join(x.env.AXF_LOOP_SHARED, 'settings.json'), JSON.stringify({ everyMin: 3, claudeModel: 'sonnet', claudeAccount: 'ok', other: 1 }));
  assert.deepEqual(LOOP.load(x.env), { ...LOOP.DEFAULTS, claudeAccount: 'ok' });
});

test('the timer reads the interval: apply writes the drop-in once, reloads and restarts the timer', () => {
  const x = scene({ host: true });
  assert.equal(LOOP.timerDropin(45).split('\n').slice(1).join('\n'), '[Timer]\nOnUnitActiveSec=\nOnUnitActiveSec=45min\n');
  let r = x.cli('set', 'everyMin=45');
  assert.equal(r.out.timer, 'every 45 min');
  const dropin = join(x.sd, 'claude-loop.timer.d', 'interval.conf');
  assert.match(readFileSync(dropin, 'utf8'), /^OnUnitActiveSec=45min$/m);
  assert.deepEqual(x.calls(), ['daemon-reload', 'restart claude-loop.timer']);
  r = x.cli('apply');
  assert.equal(r.out.timer, 'unchanged'); assert.equal(x.calls().length, 2, 'idempotent: the same interval restarts nothing');
  x.cli('set', 'claudeModel=fable');
  assert.equal(x.calls().length, 2, 'only the interval touches the timer');
});

test('off the host: apply does nothing, and run leaves a request the host picks up', () => {
  const x = scene();
  const a = x.cli('apply'); assert.equal(a.code, 1); assert.match(a.out.note, /not the check-in's host/);
  const r = x.cli('run', '--by', 'console:brett');
  assert.equal(r.code, 0); assert.equal(r.out.requested, true);
  assert.equal(JSON.parse(readFileSync(join(x.env.AXF_LOOP_SHARED, 'run-request.json'), 'utf8')).by, 'console:brett');
  assert.deepEqual(x.calls(), []);
});

test('status on the host: settings, the timer, the live check-in session; the console reads the same answer', () => {
  const x = scene({ host: true });
  mkdirSync(x.env.AXF_LOOP_DATA, { recursive: true });
  writeFileSync(join(x.env.AXF_LOOP_DATA, 'loop.log'), '=== 2026-12-01T22:00:00Z start (opus)\n=== 2026-12-01T22:00:02Z launcher exit 0: started axf-claude-loop--joey in /opt/axf\n');
  const st = x.cli('status').out;
  assert.equal(st.host, true); assert.equal(st.timer.state, 'active'); assert.equal(st.session, 'axf-claude-loop--joey'); assert.equal(st.lastRuns.length, 2);
  assert.match(st.files.memory, /data\/memory\.md$/);
  // the console's container: no timer there, it reads what the host last wrote to the shared folder
  const seen = JSON.parse(spawnSync(process.execPath, [CLI, 'status', '--json'], { env: { ...x.env, AXF_LOOP_HOST: '0' }, encoding: 'utf8' }).stdout.trim());
  assert.equal(seen.host, false); assert.equal(seen.session, 'axf-claude-loop--joey'); assert.equal(seen.timer.state, 'active'); assert.ok(seen.seenAt);
});

test('one true source: every check-in key is owned by loop.mjs in settings-sources, and no other store may write it', () => {
  const reg = loadSources();
  for (const k of LOOP.KEYS) {
    const src = reg.sources.find((s) => s.id === `checkin.${k}`);
    assert.ok(src, `checkin.${k} is registered`); assert.equal(src.store.module, LOOP.STORE); assert.equal(src.label, LOOP.LABELS[k]);
    assert.equal(SS.checkWrite(reg, { key: k, store: LOOP.STORE }).ok, true);
    assert.equal(SS.checkWrite(reg, { key: k, store: 'plugin:build-orchestrator/pipeline.mjs' }).code, 'not_owner');
  }
});

test('the build watchdog never touches the check-in session either', () => {
  assert.ok(W.NEVER_TOUCH_SESSION.test('axf-claude-loop--joey')); assert.ok(W.NEVER_TOUCH_SESSION.test('axf-pipeline-autofixer-run--x'));
  assert.ok(!W.NEVER_TOUCH_SESSION.test('axf-claude-loop-fix--joey')); assert.ok(!W.NEVER_TOUCH_SESSION.test('axf-some-build--s1'));
});
