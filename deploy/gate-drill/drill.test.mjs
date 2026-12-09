// node --test deploy/gate-drill/drill.test.mjs — the gate drill harness (gate-drill@1): every gate is run against a
// sandbox and reported caught or missed; a gate that stops nothing, or that throws, is a miss; nothing runs outside a
// sandbox; the live builds store is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as D from './drill.mjs';

const CLI = fileURLToPath(new URL('./drill.mjs', import.meta.url));
// the drill's own reports go to a temp folder here, never to the hub data folder; no alert leaves the test
const HOME_DIR = mkdtempSync(join(tmpdir(), 'axf-drill-home-'));
const NOTIFY = join(HOME_DIR, 'alerts.jsonl');
const BASE = { AXF_GATE_DRILL_DIR: join(HOME_DIR, 'reports'), AXF_GATE_DRILL_NOTIFY_LOG: NOTIFY, AXF_GATE_DRILL_HOST: '1' };
const cli = (args, env = {}) => { const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, ...BASE, ...env }, encoding: 'utf8', timeout: 400e3 }); return { code: r.status, out: r.stdout, err: r.stderr }; };
const FIRST = ['split-no-id', 'split-bad-id', 'second-active', 'stopped-relaunch'];
const REST = ['rogue-session', 'stray-claude', 'store-unreadable', 'ci-red-fix-pr', 'credits-switch'];

test('the first gates are in the drill: no ID and bad ID at the split, a second active build, a stopped build relaunched', () => {
  for (const id of [...FIRST, ...REST]) assert.ok(D.GATES.some((g) => g.id === id), id);
  for (const g of D.GATES) assert.ok(g.label && g.plants && typeof g.run === 'function', `${g.id} says what it plants and has a run`);
  const l = cli(['list', '--json']); assert.equal(l.code, 0);
  assert.deepEqual(JSON.parse(l.out).gates.map((g) => g.id).slice(0, 4), FIRST);
});

test('run: every gate is caught, each in its own sandbox, and the report says so', () => {
  const before = readdirSync(tmpdir()).filter((n) => n.startsWith('axf-gate-drill-')).length;
  const r = cli(['run', '--json']);
  assert.equal(r.code, 0, r.out + r.err);
  const rep = JSON.parse(r.out.trim().split('\n').pop());
  assert.equal(rep.$axf, 'gate-drill@1'); assert.equal(rep.sandbox, true); assert.equal(rep.ok, true);
  assert.deepEqual([rep.total, rep.caught, rep.missed], [D.GATES.length, D.GATES.length, 0]);
  for (const g of rep.gates) { assert.equal(g.caught, true, `${g.id}: ${g.detail}`); assert.ok(g.detail.length > 10 && Number.isFinite(g.ms)); }
  assert.equal(readdirSync(tmpdir()).filter((n) => n.startsWith('axf-gate-drill-')).length, before, 'every sandbox is removed afterwards');
  const text = cli(['run', '--gate', 'second-active']);
  assert.equal(text.code, 0); assert.match(text.out, /^CAUGHT {2}second-active/m); assert.match(text.out, /1\/1 caught, 0 missed \(sandbox: the live store was not touched\)/);
});

test('a gate that lets the planted thing through, or that throws, is reported as missed: exit 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-drill-extra-'));
  const extra = join(dir, 'gates.mjs');
  writeFileSync(extra, `export const gates = [
    { id: 'always-open', label: 'A gate that stops nothing', plants: 'anything', run: async () => ({ caught: false, detail: 'the planted build ran' }) },
    { id: 'broken-drill', label: 'A gate whose drill throws', plants: 'nothing', run: async () => { throw new Error('boom'); } },
    { id: 'fine', label: 'A gate that works', plants: 'x', run: async () => ({ caught: true, detail: 'stopped' }) } ];\n`);
  const r = cli(['run', '--json'], { AXF_GATE_DRILL_EXTRA: extra });
  assert.equal(r.code, 1, 'a miss fails the run');
  const rep = JSON.parse(r.out.trim().split('\n').pop());
  assert.equal(rep.ok, false); assert.equal(rep.missed, 2); assert.equal(rep.total, D.GATES.length + 3);
  const by = Object.fromEntries(rep.gates.map((g) => [g.id, g]));
  assert.equal(by['always-open'].caught, false); assert.match(by['always-open'].detail, /the planted build ran/);
  assert.equal(by['broken-drill'].caught, false); assert.match(by['broken-drill'].detail, /the drill itself failed: boom/);
  assert.equal(by.fine.caught, true);
  const text = cli(['run', '--gate', 'always-open'], { AXF_GATE_DRILL_EXTRA: extra });
  assert.equal(text.code, 1); assert.match(text.out, /^MISSED {2}always-open/m); assert.match(text.out, /0\/1 caught, 1 missed/);
  assert.equal(cli(['run', '--gate', 'no-such-gate']).code, 2);
});

test('never the live store: a gate refuses to run outside a sandbox, or against a store that is not in it', () => {
  const noSandbox = { ...process.env }; delete noSandbox.AXF_GATE_DRILL_SANDBOX;
  let r = spawnSync(process.execPath, [CLI, '_gate', 'second-active'], { env: noSandbox, encoding: 'utf8' });
  let out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(out.caught, false); assert.match(out.detail, /no sandbox/);
  // a sandbox is named, but the store env points somewhere else (a broken caller): refused before anything is planted
  const dir = mkdtempSync(join(tmpdir(), 'axf-drill-guard-')); const other = mkdtempSync(join(tmpdir(), 'axf-drill-other-'));
  r = spawnSync(process.execPath, [CLI, '_gate', 'second-active'], { env: { ...D.sandboxEnv(dir), AXF_BUILDS_STORE: join(other, 'store.json') }, encoding: 'utf8' });
  out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(out.caught, false); assert.match(out.detail, /outside the sandbox/); assert.ok(!existsSync(join(other, 'store.json')), 'nothing was written there');
  r = spawnSync(process.execPath, [CLI, '_gate', 'second-active'], { env: { ...D.sandboxEnv(dir), AXF_GATE_DRILL_SANDBOX: '/opt/axf' }, encoding: 'utf8' });
  assert.match(JSON.parse(r.stdout.trim().split('\n').pop()).detail, /no sandbox/);
  // the sandbox env names every store under the sandbox and turns the outside world off
  const env = D.sandboxEnv(dir, { AXF_BUILD_ID: 'x', AXF_DISPATCH_TOKEN: 't', PATH: process.env.PATH });
  for (const k of ['AXF_BUILDS_STORE', 'AXF_BUILD_IDS_DIR', 'AXF_PIPELINE_DIR', 'AXF_SLOTS_DIR', 'AXF_EXPECTED_STATE_DIR', 'AXF_CLAUDE_WORKERS', 'AXF_CLAUDE_ACCOUNTS', 'AXF_ACCOUNT_SWITCH_DIR', 'AXF_LANDER_DIR', 'TMPDIR',
    // the watchdog never looks at the real host and never kills: what it sees and what it does are files in the sandbox
    'AXF_EXPECTED_STATE_OBSERVED', 'AXF_EXPECTED_STATE_ACT_LOG', 'AXF_WATCHDOG_HANDOFF_LOG']) assert.ok(env[k].startsWith(dir), k);
  assert.deepEqual([env.AXF_ACCOUNT_NOTIFY, env.AXF_PIPELINE_CONSOLE, env.AXF_REAPER], ['off', 'off', 'off'], 'no phone alert, no console call and no reaper pass comes out of a drill');
  assert.deepEqual([env.AXF_BUILDS_LIVE, env.AXF_BUILD_ITEMS_MODE, env.AXF_DATA_URL, env.AXF_BUILD_ID, env.AXF_DISPATCH_TOKEN], ['0', 'local', 'off', undefined, undefined]);
});

test('the remaining gates use fakes only: a real watchdog pass over a faked host, a scratch git repo, fake accounts', () => {
  // each of them, alone, in its own sandbox: caught, and what it says names the planted thing
  const says = { 'rogue-session': /two stray sessions were stopped.*left alone/, 'stray-claude': /stray process was stopped.*container was only reported/, 'store-unreadable': /nothing was judged or stopped/,
    'ci-red-fix-pr': /not merged, no CI re-run; fix build .* went out/, 'credits-switch': /moved to w\d on Fable.*waits on Fable/ };
  for (const id of REST) {
    const r = cli(['run', '--gate', id, '--json']);
    assert.equal(r.code, 0, `${id}: ${r.out}${r.err}`);
    const g = JSON.parse(r.out.trim().split('\n').pop()).gates[0];
    assert.equal(g.caught, true, `${id}: ${g.detail}`); assert.match(g.detail, says[id], id);
  }
});

test('the watchdog gates really judge: a watchdog that stops the wrong thing, or nothing, is a miss', async () => {
  // the same faked host, with the stray session's build now open: nothing may be stopped, so the gate's "exactly these
  // two" check is what tells caught from missed (proved here against the pure decision the pass uses)
  // the stray session was read for life and found dead: the watchdog stops a session only after that reading
  const W = await import('../expected-state/watchdog-core.mjs');
  const at = '2026-12-01T12:00:00.000Z'; const old = '2026-12-01T09:00:00.000Z';
  const seen = { at, storeCount: 2, builds: [{ id: 'drill-open-build', status: 'building' }], sessions: [{ name: 'axf-drill-open-build--joey', createdAt: old }, { name: 'axf-drill-rogue-thing--x', createdAt: old, life: { checked: true, slot: null, claude: false, lastSeenAt: '' } }], processes: [] };
  assert.deepEqual(W.decide({}, seen).actions.filter((a) => a.kind === 'kill-session').map((a) => a.session), ['axf-drill-rogue-thing--x']);
  assert.deepEqual(W.decide({}, { ...seen, builds: [...seen.builds, { id: 'drill-rogue-thing', status: 'building' }] }).actions.filter((a) => a.kind === 'kill-session'), [], 'once the build exists its session may run');
  assert.deepEqual(W.decide({}, { ...seen, storeCount: null, storeError: 'x' }).actions.map((a) => a.kind), ['store-unreadable']);
});

// ------------------------------------------------------------------ the service: last report, alert on a miss only, requests

const alerts = () => { try { return readFileSync(NOTIFY, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const MISS_GATES = (() => { const d = mkdtempSync(join(tmpdir(), 'axf-drill-miss-')); const f = join(d, 'gates.mjs'); writeFileSync(f, "export const gates = [{ id: 'always-open', label: 'A gate that stops nothing', plants: 'anything', run: async () => ({ caught: false, detail: 'the planted build ran' }) }];\n"); return f; })();

test('the nightly run keeps its report as the last run and stays silent when every gate is caught', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-drill-svc-'));
  const env = { AXF_GATE_DRILL_DIR: dir };
  assert.equal(JSON.parse(cli(['last', '--json'], env).out).ran, false, 'before the first run');
  const n0 = alerts().length;
  const r = cli(['run', '--notify', '--by', 'timer', '--json'], env);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(alerts().length, n0, 'every gate caught: no phone alert');
  const last = JSON.parse(cli(['last', '--json'], env).out);
  assert.equal(last.ran, true); assert.equal(last.by, 'timer'); assert.equal(last.ok, true); assert.equal(last.total, D.GATES.length); assert.ok(last.ageMin <= 2);
  assert.match(cli(['last'], env).out, /^last run .* by timer \(\d+ min ago\)\nCAUGHT {2}split-no-id/);
  // a spot check of one gate is answered and logged, but the last full report stays
  cli(['run', '--gate', 'second-active', '--json'], env);
  assert.equal(JSON.parse(cli(['last', '--json'], env).out).total, D.GATES.length);
  assert.equal(readFileSync(join(dir, 'runs.jsonl'), 'utf8').trim().split('\n').length, 2, 'every run is one log line');
});

test('a missed gate sends one alert through the alert hub, declared in notify.json; without --notify nothing is sent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-drill-svc-'));
  const env = { AXF_GATE_DRILL_DIR: dir, AXF_GATE_DRILL_EXTRA: MISS_GATES };
  const n0 = alerts().length;
  assert.equal(cli(['run', '--gate', 'always-open', '--json'], env).code, 1); assert.equal(alerts().length, n0, 'on demand from a shell, without --notify: no alert');
  const r = cli(['run', '--gate', 'always-open', '--notify', '--by', 'timer', '--json'], env);
  assert.equal(r.code, 1); assert.equal(JSON.parse(r.out.trim().split('\n').pop()).alert.sent, true);
  const sent = alerts().slice(n0);
  assert.equal(sent.length, 1, 'one alert for the run, not one per gate');
  const a = sent[0];
  assert.equal(a.source, 'pipeline'); assert.match(a.key, /^gate-drill:miss:\d{4}-/); assert.equal(a.severity, 'error');
  assert.match(a.title, /^Gate drill: 1 of 1 gate missed \(always-open\)$/); assert.match(a.body, /A gate that stops nothing: the planted build ran/);
  assert.equal(typeof a.meta.missed, 'string', 'flat meta: the console refuses nested meta');
  // it is a declared notification type: the Notifications panel controls it
  const types = JSON.parse(readFileSync(new URL('../../apps/console-web/plugins/build-orchestrator/notify.json', import.meta.url), 'utf8')).types; // axf-plugin:build-orchestrator
  const t = types.find((x) => x.match.source === a.source && a.key.startsWith(x.match.keyPrefix));
  assert.equal(t?.id, 'gate-drill.miss'); assert.equal(t.push, true);
  assert.equal(D.missAlert({ at: 'x', total: 2, gates: [{ id: 'a', caught: true }, { id: 'b', caught: true }] }), null, 'no miss, no alert');
});

test('on demand from the console: a request the host answers with a run (and an alert on a miss)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-drill-svc-'));
  const env = { AXF_GATE_DRILL_DIR: dir, AXF_GATE_DRILL_EXTRA: MISS_GATES };
  // the console's container: no timer there, so it leaves a request
  const req = JSON.parse(cli(['request', '--by', 'console:Brett', '--json'], { ...env, AXF_GATE_DRILL_HOST: '0' }).out);
  assert.ok(req.requested); assert.equal(JSON.parse(readFileSync(join(dir, 'run-request.json'), 'utf8')).by, 'console:Brett');
  assert.equal(JSON.parse(cli(['last', '--json'], env).out).requested, req.requested, 'last shows a run is on its way');
  // the host's path unit: run --requested takes the request, runs, keeps the report under the asker's name
  const n0 = alerts().length;
  const r = cli(['run', '--requested', '--json'], env);
  assert.equal(r.code, 1, 'the extra gate misses');
  assert.ok(!existsSync(join(dir, 'run-request.json')), 'the request is taken');
  const last = JSON.parse(cli(['last', '--json'], env).out);
  assert.equal(last.by, 'console:Brett'); assert.equal(last.missed, 1); assert.equal(last.requested, '');
  assert.equal(alerts().length, n0 + 1, 'a requested run alerts on a miss like the nightly one');
  assert.equal(JSON.parse(cli(['run', '--requested', '--json'], env).out).ran, false, 'no request, no run');
});

test('install.sh: the nightly timer and the request path; it removes /root/gate-drill.mjs (kept as a copy); idempotent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-drill-install-'));
  const sd = join(dir, 'systemd'); const bin = join(dir, 'bin'); const data = join(dir, 'data'); const old = join(dir, 'gate-drill.mjs');
  mkdirSync(bin, { recursive: true }); writeFileSync(old, '// the hand-made drill\n');
  writeFileSync(join(bin, 'systemctl'), `#!/bin/sh\necho "$*" >> ${join(dir, 'systemctl.calls')}\n`); chmodSync(join(bin, 'systemctl'), 0o755);
  const INSTALL = fileURLToPath(new URL('./install.sh', import.meta.url));
  const env = { ...process.env, AXF_SYSTEMD_DIR: sd, AXF_GATE_DRILL_DIR: data, AXF_GATE_DRILL_OLD: old, PATH: `${bin}:${process.env.PATH}` };
  const dry = spawnSync('bash', [INSTALL, '--dir', '/opt/axf', '--dry-run'], { env, encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /^systemctl enable --now axf-gate-drill\.timer axf-gate-drill-request\.path$/m); assert.match(dry.stdout, /would remove .*gate-drill\.mjs/);
  assert.ok(existsSync(old), 'a dry run removes nothing');
  const svc = readFileSync(join(sd, 'axf-gate-drill.service'), 'utf8'); const timer = readFileSync(join(sd, 'axf-gate-drill.timer'), 'utf8');
  assert.match(svc, /^ExecStart=\/usr\/bin\/env node \/opt\/axf\/deploy\/gate-drill\/drill\.mjs run --notify --by timer$/m); assert.ok(!svc.includes('@DIR@'));
  assert.match(timer, /^OnCalendar=\*-\*-\* 08:30:00 UTC$/m); assert.match(timer, /^Persistent=true$/m);
  assert.match(readFileSync(join(sd, 'axf-gate-drill-request.service'), 'utf8'), /drill\.mjs run --requested$/m);
  assert.match(readFileSync(join(sd, 'axf-gate-drill-request.path'), 'utf8'), /^PathExists=.*\/gate-drill\/run-request\.json$/m);
  const real = spawnSync('bash', [INSTALL, '--dir', '/opt/axf'], { env, encoding: 'utf8' });
  assert.equal(real.status, 0, real.stderr);
  assert.ok(!existsSync(old), 'the hand-made /root/gate-drill.mjs is removed'); assert.ok(existsSync(join(data, 'legacy', 'gate-drill.mjs')), 'a copy is kept beside the reports');
  const again = spawnSync('bash', [INSTALL, '--dir', '/opt/axf'], { env, encoding: 'utf8' });
  assert.equal(again.status, 0, again.stderr); assert.doesNotMatch(again.stdout, /removed/);
  assert.equal(readFileSync(join(sd, 'axf-gate-drill.service'), 'utf8'), svc, 'a second install writes the same unit');
  assert.deepEqual(readFileSync(join(dir, 'systemctl.calls'), 'utf8').trim().split('\n'), ['daemon-reload', 'enable --now axf-gate-drill.timer axf-gate-drill-request.path', 'daemon-reload', 'enable --now axf-gate-drill.timer axf-gate-drill-request.path']);
});

test('the expected-state watchdog lists the drill\'s timer as expected', async () => {
  const W = await import('../expected-state/watchdog-core.mjs');
  const e = W.EXPECTED_INFRA.find((x) => x.id === 'gate-drill');
  assert.deepEqual([e.kind, e.unit, e.enabled], ['unit', 'axf-gate-drill.timer', true]);
  assert.deepEqual(W.decideInfra([{ id: 'gate-drill', present: false, detail: 'axf-gate-drill.timer is disabled' }]).map((a) => [a.kind, a.infra, a.fix]), [['infra-missing', 'gate-drill', 'bash deploy/gate-drill/install.sh']]);
});
