// node --test deploy/pipeline-status/service-act.test.mjs — a pipeline service's switch: on, off, run now. A fake
// systemctl, temp cron and systemd folders, temp lander and check-in settings: the real host is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as A from './service-act.mjs';
import * as S from './services.mjs';

const CLI = fileURLToPath(new URL('./service-act.mjs', import.meta.url));
const CRON = '# the reaper\nSHELL=/bin/bash\n*/10 * * * * root cd /opt/axf && node framework/cli/reaper.mjs run >> /var/log/axf-reaper.log 2>&1\n';

function host({ isHost = true, fail = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axf-service-act-'));
  const sd = join(dir, 'systemd'); const cronDir = join(dir, 'cron.d'); const status = join(dir, 'status');
  for (const d of [sd, cronDir, status]) mkdirSync(d, { recursive: true });
  for (const u of ['axf-gate-drill', 'axf-pipeline-status', 'axf-something-new', 'claude-loop']) writeFileSync(join(sd, `${u}.timer`), '[Timer]\n');
  writeFileSync(join(cronDir, 'axf-reaper'), CRON);
  const sc = join(dir, 'systemctl');
  writeFileSync(sc, `#!/bin/sh\necho "$*" >> ${join(dir, 'calls')}\n${fail ? 'echo "Unit not found." >&2; exit 5' : 'exit 0'}\n`); chmodSync(sc, 0o755);
  const env = { ...process.env, AXF_SYSTEMCTL: sc, AXF_SYSTEMD_DIR: sd, AXF_CRON_DIR: cronDir, AXF_PIPELINE_STATUS_DIR: status, AXF_PIPELINE_STATUS_HOST: isHost ? '1' : '0', AXF_SERVICE_ACT_SPAWN: 'off',
    AXF_LANDER_DIR: join(dir, 'lander'), AXF_LOOP_DATA: join(dir, 'loop'), AXF_LOOP_SHARED: join(dir, 'loop'), AXF_LOOP_HOST: '0', AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: '0', AXF_BUILDS_EXPORT: '0', AXF_DATA_URL: 'off' };
  const calls = () => { try { return readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  return { dir, env, calls, cron: () => readFileSync(join(cronDir, 'axf-reaper'), 'utf8'), status };
}
const refused = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

test('a target is one of the pipeline\'s own services, by id or by unit name; anything else is refused', () => {
  assert.deepEqual(A.target('gate-drill'), { id: 'gate-drill', label: 'Gate drill', kind: 'timer', name: 'axf-gate-drill' });
  assert.equal(A.target('axf-gate-drill.timer').id, 'gate-drill'); assert.equal(A.target('cron:axf-reaper').kind, 'cron');
  assert.equal(A.target('lander').kind, 'own'); assert.equal(A.target('check-in').kind, 'own');
  assert.deepEqual(A.target('axf-something-new'), { id: 'axf-something-new', label: 'axf-something-new', kind: '', name: 'axf-something-new' });
  for (const bad of ['ssh', 'docker.service', 'nope', '', '../etc/passwd', 'axf-x; rm']) assert.throws(() => A.target(bad), (e) => e.code === 'not_found', bad);
});

test('a timer on the host: on enables it, off disables it (with confirm), run starts its service', async () => {
  const h = host();
  const on = await A.act('gate-drill', 'on', { by: 'Brett', env: h.env });
  assert.deepEqual([on.ok, on.id, on.action], [true, 'gate-drill', 'on']); assert.match(on.say, /Gate drill is on/);
  const e = await refused(() => A.act('gate-drill', 'off', { env: h.env }));
  assert.equal(e?.code, 'confirm', 'off asks first'); assert.match(e.message, /say confirm/);
  await A.act('gate-drill', 'off', { confirm: true, env: h.env });
  const run = await A.act('axf-gate-drill', 'run', { env: h.env }); assert.match(run.say, /started now/);
  assert.deepEqual(h.calls(), ['enable --now axf-gate-drill.timer', 'disable --now axf-gate-drill.timer', 'start --no-block axf-gate-drill.service']);
  await A.act('axf-something-new', 'run', { env: h.env });
  assert.equal(h.calls().at(-1), 'start --no-block axf-something-new.service', 'a timer the list does not name is found by its unit file');
  assert.deepEqual(A.recent(h.env).map((x) => [x.id, x.action, x.by]), [['gate-drill', 'on', 'Brett'], ['gate-drill', 'off', 'cli'], ['gate-drill', 'run', 'cli'], ['axf-something-new', 'run', 'cli']], 'every switch is one line in the journal');
  assert.equal((await refused(() => A.act('gate-drill', 'explode', { env: h.env })))?.code, 'invalid');
});

test('systemctl refusing is a failure with its words, and nothing is recorded as done', async () => {
  const h = host({ fail: true });
  const e = await refused(() => A.act('gate-drill', 'on', { env: h.env }));
  assert.equal(e?.code, 'failed'); assert.match(e.message, /systemctl enable --now axf-gate-drill\.timer failed: Unit not found\./);
  assert.deepEqual(A.recent(h.env), []);
});

test('a cron job: off comments its job line out, on puts it back, run starts its own command', async () => {
  const h = host();
  assert.deepEqual(A.cronSwitch(CRON, false), { text: CRON.replace('*/10', '#off# */10'), changed: 1 });
  assert.deepEqual(A.cronSwitch(A.cronSwitch(CRON, false).text, true), { text: CRON, changed: 1 }, 'on undoes off exactly; comments and variables are left alone');
  assert.match((await A.act('reaper', 'off', { confirm: true, env: h.env })).say, /commented out/);
  assert.match(h.cron(), /^#off# \*\/10 \* \* \* \* root /m); assert.match(h.cron(), /^SHELL=\/bin\/bash$/m);
  const seen = (await S.servicesNow(h.env)).find((x) => x.id === 'reaper');
  assert.deepEqual([seen.state, seen.enabled], ['off', false], 'the services list reads it as off');
  assert.match((await A.act('reaper', 'off', { confirm: true, env: h.env })).say, /was off already/);
  assert.match((await A.act('reaper', 'run', { env: h.env })).say, /started now/, 'run now works while it is off');
  await A.act('reaper', 'on', { env: h.env });
  assert.equal(h.cron(), CRON);
  assert.equal((await S.servicesNow(h.env)).find((x) => x.id === 'reaper').state, 'on');
  assert.equal((await refused(() => A.act('watchdog-l2', 'on', { env: h.env })))?.code, 'not_found', 'a cron job that is not installed says so');
  assert.deepEqual(h.calls().filter((c) => /^(enable|disable|start)/.test(c)), [], 'systemctl is not asked to switch a cron job');
});

test('the lander and the check-in are switched by their own settings, from either side', async () => {
  for (const isHost of [true, false]) {
    const h = host({ isHost });
    const LS = await import('../lander/settings.mjs'); const L = await import('../claude-loop/loop.mjs');
    assert.match((await A.act('lander', 'off', { confirm: true, by: 'Brett', env: h.env })).say, /lander is off/);
    assert.equal(LS.load(h.env).settings.enabled, false, 'the lander\'s own enabled setting');
    await A.act('lander', 'on', { env: h.env }); assert.equal(LS.load(h.env).settings.enabled, true);
    await A.act('check-in', 'on', { env: h.env }); assert.equal(L.load(h.env).checkinOn, true);
    await A.act('check-in', 'off', { confirm: true, env: h.env }); assert.equal(L.load(h.env).checkinOn, false);
    assert.ok(!existsSync(join(h.status, 'service-requests')), 'no request is filed for a setting');
    assert.deepEqual(h.calls().filter((c) => /enable|disable/.test(c)), [], 'and no unit is enabled or disabled');
  }
});

test('the console\'s container files a request; the host does it and records it', async () => {
  const c = host({ isHost: false });
  const r = await A.act('gate-drill', 'run', { by: 'console:brett', env: c.env });
  assert.ok(r.requested); assert.match(r.say, /Asked the VPS to run Gate drill now/); assert.deepEqual(c.calls(), [], 'nothing is run in the container');
  await A.act('reaper', 'off', { confirm: true, by: 'console:brett', env: c.env });
  assert.equal((await refused(() => A.act('reaper', 'off', { env: c.env })))?.code, 'confirm', 'off asks first there too');
  assert.equal(readdirSync(join(c.status, 'service-requests')).length, 2);
  // the host: the same shared folder
  const done = await A.runRequests({ ...c.env, AXF_PIPELINE_STATUS_HOST: '1' });
  assert.deepEqual(done.map((d) => [d.id, d.action, d.ok]), [['gate-drill', 'run', true], ['reaper', 'off', true]]);
  assert.deepEqual(c.calls(), ['start --no-block axf-gate-drill.service']); assert.match(c.cron(), /^#off# /m);
  assert.deepEqual(readdirSync(join(c.status, 'service-requests')), [], 'a request is done once');
  assert.deepEqual(A.recent(c.env).map((x) => [x.id, x.action, x.by]), [['gate-drill', 'run', 'console:brett'], ['reaper', 'off', 'console:brett']]);
  // a request nobody can do is recorded as failed and removed, so it is not tried forever
  writeFileSync(join(c.status, 'service-requests', '1-bad.json'), JSON.stringify({ id: 'ssh', action: 'off', by: 'x' }));
  writeFileSync(join(c.status, 'service-requests', '2-junk.json'), 'not json');
  const bad = await A.runRequests({ ...c.env, AXF_PIPELINE_STATUS_HOST: '1' });
  assert.deepEqual(bad.map((d) => [d.id, d.ok]), [['ssh', false]]); assert.deepEqual(readdirSync(join(c.status, 'service-requests')), []);
  assert.match(A.recent(c.env).at(-1).failed, /no pipeline service "ssh"/);
});

test('a request the host never picks up is said on the snapshot, not left silent', async () => {
  const c = host({ isHost: false });
  const P = await import('./paths.mjs'); const ST = await import('./status.mjs');
  await A.act('gate-drill', 'run', { env: c.env });
  assert.deepEqual(P.waitingSwitches(c.env), [], 'a fresh request is not late');
  const later = Date.now() + 5 * 60e3;
  assert.equal(P.waitingSwitches(c.env, later).length, 1);
  assert.match(P.waitingSwitchesNote(c.env, later), /^1 service switch asked for on the console has not been done: the VPS is not picking them up \(axf-pipeline-service-request\.path/);
  const s = await ST.snapshot(c.env, later);
  assert.ok(s.missing.some((m) => /service switch asked for/.test(m)), 'the snapshot carries it in missing');
  await A.runRequests({ ...c.env, AXF_PIPELINE_STATUS_HOST: '1' });
  assert.equal(P.waitingSwitchesNote(c.env, later), '');
});

test('the CLI: <id> on|off|run, --yes for off, exit 2 for a refusal', () => {
  const h = host();
  const cli = (...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { env: h.env, encoding: 'utf8', timeout: 60e3 }); return { code: r.status, out: r.stdout.trim(), err: r.stderr }; };
  const on = cli('gate-drill', 'on', '--by', 'Brett', '--json'); assert.equal(on.code, 0, on.err); assert.equal(JSON.parse(on.out).say.startsWith('Gate drill is on'), true);
  const no = cli('gate-drill', 'off', '--json'); assert.equal(no.code, 2); assert.equal(JSON.parse(no.out).code, 'confirm');
  assert.equal(cli('gate-drill', 'off', '--yes').code, 0); assert.equal(cli('nope', 'on').code, 2); assert.equal(cli().code, 2);
  assert.deepEqual(h.calls(), ['enable --now axf-gate-drill.timer', 'disable --now axf-gate-drill.timer']);
  assert.match(cli('requests').out, /nothing was asked for/);
});
