// node --test deploy/gate-drill/drill.test.mjs — the gate drill harness (gate-drill@1): every gate is run against a
// sandbox and reported caught or missed; a gate that stops nothing, or that throws, is a miss; nothing runs outside a
// sandbox; the live builds store is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as D from './drill.mjs';

const CLI = fileURLToPath(new URL('./drill.mjs', import.meta.url));
const cli = (args, env = {}) => { const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 400e3 }); return { code: r.status, out: r.stdout, err: r.stderr }; };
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
  const W = await import('../expected-state/watchdog-core.mjs');
  const at = '2026-12-01T12:00:00.000Z'; const old = '2026-12-01T09:00:00.000Z';
  const seen = { at, storeCount: 2, builds: [{ id: 'drill-open-build', status: 'building' }], sessions: [{ name: 'axf-drill-open-build--joey', createdAt: old }, { name: 'axf-drill-rogue-thing--x', createdAt: old }], processes: [] };
  assert.deepEqual(W.decide({}, seen).actions.filter((a) => a.kind === 'kill-session').map((a) => a.session), ['axf-drill-rogue-thing--x']);
  assert.deepEqual(W.decide({}, { ...seen, builds: [...seen.builds, { id: 'drill-rogue-thing', status: 'building' }] }).actions.filter((a) => a.kind === 'kill-session'), [], 'once the build exists its session may run');
  assert.deepEqual(W.decide({}, { ...seen, storeCount: null, storeError: 'x' }).actions.map((a) => a.kind), ['store-unreadable']);
});
