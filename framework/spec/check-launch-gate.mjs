#!/usr/bin/env node
/**
 * The launch gate (framework/cli/model-gate.mjs `launch`, asked by deploy/claude-headless.sh before every session):
 * stop means stop, and no session without a build ID (Brett, Dec 4 2026).
 *   node framework/spec/check-launch-gate.mjs
 * First the pure gate (launchGate, pipelineStop), then the command on a scratch builds store, scratch build-id records
 * and a scratch main-hold file: the refusal line, exit 3 (what the launcher stops on) and each refusal's own exit code
 * with --exit-codes. No network, no model, nothing on the hub.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as H from '../core/main-hold.mjs';
import { CLOSED_STATUSES, LAUNCH_EXIT, hasRun, launchGate, namedId, pipelineStop } from '../cli/model-gate.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = join(ROOT, 'framework/cli/model-gate.mjs');
let n = 0;
const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };

// ------------------------------------------------------------------ the scenery
const T_OLD = '2026-12-04T09:00:00.000Z';   // made before the stop
const T_STOP = '2026-12-04T10:55:00.000Z';  // Brett's stop
const T_NEW = '2026-12-04T10:59:57.000Z';   // made after it
const step = (id, o = {}) => ({ id, title: `step ${id}`, model: 'Fable', status: 'pending', ...o });
const build = (id, o = {}) => ({ id, title: id, flow: 'pipeline-2', status: 'building', createdAt: T_OLD, notes: [], steps: [step('s1', { status: 'building' }), step('s2')], ...o });
const stoppedAt = (at = T_STOP, why = 'Brett ordered everything stopped') => ({ pipeline: { heldAt: at, heldBy: 'brett', heldWhy: why } });
const store = (...builds) => ({ $axf: 'builds@1', builds });
const record = (id, o = {}) => ({ $axf: 'build-id-record@1', id, title: id, origin: 'plan-studio', via: 'button', by: 'Brett', at: T_OLD, host: 'test', plan: id, ...o });
const records = (...list) => { const m = new Map(list.map((r) => [r.id, r])); return (id) => m.get(id) ?? null; };
const CLEAR = H.initial();
const RED = { ...H.initial(), state: 'red', since: T_STOP, redSha: 'b'.repeat(40) };
const fixing = (name) => H.onFixStarted(RED, { session: `starting:${name}`, build: name }, { at: T_STOP });
const gate = (o) => launchGate({ hold: CLEAR, recordOf: () => null, ...o });

// ------------------------------------------------------------------ the pure gate
t('a valid open build starts', () => {
  const r = gate({ store: store(build('open-build')), recordOf: records(record('open-build')), build: 'open-build', name: 'open-build--s1' });
  assert.equal(r.ok, true); assert.equal(r.id, 'open-build'); assert.equal(r.build.id, 'open-build');
  // found by the session name alone (a step session, an agent's session of a fix build), and by the brief's line
  assert.equal(gate({ store: store(build('open-build')), recordOf: records(record('open-build')), name: 'axf-open-build--s2' }).ok, true);
  assert.equal(gate({ store: store(build('open-build')), recordOf: records(record('open-build')), name: 'x', brief: 'Continue build "Open" (open-build)' }).ok, true);
  // legacy and approved records are records too (build-id@1 origins)
  assert.equal(gate({ store: store(build('old-one')), recordOf: records(record('old-one', { origin: 'legacy', via: 'migration' })), build: 'old-one' }).ok, true);
});

t('stopped: a stopped build starts nothing, and neither does one on hold', () => {
  const s = store(build('stopped-one', stoppedAt()), build('running-one'));
  const r = gate({ store: s, recordOf: records(record('stopped-one'), record('running-one')), build: 'stopped-one', name: 'stopped-one--s2' });
  assert.equal(r.ok, false); assert.equal(r.code, 'stopped'); assert.equal(r.build, 'stopped-one');
  assert.match(r.why, /stopped-one is stopped \(brett\): Brett ordered everything stopped/);
  const waiting = gate({ store: store(build('held-one', { status: 'split', ...stoppedAt(T_STOP, 'not yet') })), recordOf: records(record('held-one')), build: 'held-one' });
  assert.equal(waiting.code, 'stopped'); assert.match(waiting.why, /held-one is on hold/);
  // one build stopped while another runs is that build's stop: the line moves on, also for a build made later
  assert.equal(pipelineStop(s), null);
  assert.equal(gate({ store: s, recordOf: records(record('running-one')), build: 'running-one', name: 'running-one--s2' }).ok, true);
  const later = store(...s.builds, build('later-one', { createdAt: T_NEW, status: 'ready' }));
  assert.equal(gate({ store: later, recordOf: records(record('later-one')), build: 'later-one' }).ok, true);
});

t('stopped: everything stopped means nothing new starts (Dec 4: the watchdog build, the fix-forward session)', () => {
  const all = [build('b-3518', stoppedAt()), build('b-3519', { status: 'build-complete', ...stoppedAt('2026-12-04T10:55:30.000Z') })];
  const watchdog = build('watchdog-fix-unknown-started', { createdAt: T_NEW, status: 'sending', source: 'console', steps: [step('s1', { status: 'sending' })] });
  const s = store(...all, watchdog);
  assert.deepEqual(pipelineStop(s, { except: watchdog.id })?.stopped.map((b) => b.id), ['b-3518', 'b-3519']);
  assert.equal(pipelineStop(s, { except: watchdog.id }).since, '2026-12-04T10:55:30.000Z');
  // the build the watchdog made four minutes after the stop, ID record and all
  const w = gate({ store: s, recordOf: records(record(watchdog.id, { via: 'cli', by: 'orchestrator', at: T_NEW })), build: watchdog.id, name: `${watchdog.id}--s1` });
  assert.equal(w.ok, false); assert.equal(w.code, 'stopped');
  assert.match(w.why, /^the pipeline is stopped: b-3518, b-3519 are stopped .* watchdog-fix-unknown-started was made after that and has not run/);
  // the session nobody made a build for: the stop answers before the missing ID does
  // (the refused watchdog build sitting in the store at `sending` does not make the pipeline look running)
  assert.equal(pipelineStop(s)?.stopped.length, 2);
  const f = gate({ store: s, name: 'fix-forward-4ed51f192-1' });
  assert.equal(f.code, 'stopped'); assert.match(f.why, /"fix-forward-4ed51f192-1" is not a build that was waiting its turn/);
  // … also while main is red and the hold has that session on record: Brett's stop outranks the hold's let-through
  assert.equal(gate({ store: store(...all), hold: fixing('fix-forward-4ed51f192-1'), recordOf: records(record('fix-forward-4ed51f192-1')), name: 'fix-forward-4ed51f192-1' }).code, 'stopped');
  // autofixer, agent job, check-in: no build, nothing starts
  for (const name of ['pipeline-autofixer', 'agent-job-shots', 'checkin', '']) assert.equal(gate({ store: store(...all), name }).code, 'stopped', name);
  // a build that was waiting its turn before the stop takes it (a stopped build gives up the active place)
  const queued = build('was-waiting', { status: 'split', createdAt: T_OLD });
  assert.equal(gate({ store: store(...all, queued), recordOf: records(record('was-waiting')), build: 'was-waiting' }).ok, true);
  // a build made after a stop while another build still ran, in flight when that one landed: it goes on
  const inFlight = build('in-flight', { createdAt: T_NEW, steps: [step('s1', { status: 'completed', done: true }), step('s2', { status: 'ready' })] });
  assert.equal(gate({ store: store(...all, inFlight), recordOf: records(record('in-flight')), build: 'in-flight', name: 'in-flight--s2' }).ok, true);
  assert.equal(hasRun(inFlight), true); assert.equal(hasRun(watchdog), false);
  assert.equal(hasRun(build('x', { steps: [step('s1', { status: 'ready', statusLog: [{ status: 'building' }, { status: 'ready' }] })] })), true, 'a step that ran and went back for a retry');
  // released or archived, the stop is over
  const released = store(build('b-3518'), build('b-3519', { status: 'archived', ...stoppedAt() }), watchdog);
  assert.equal(pipelineStop(released, { except: watchdog.id }), null);
  assert.equal(gate({ store: released, recordOf: records(record(watchdog.id)), build: watchdog.id }).ok, true);
  // a deleted stopped build stops nothing
  assert.equal(pipelineStop(store(build('gone', { deleted: true, ...stoppedAt() }))), null);
});

t('held: main is not green, only the hold\'s own fix-forward runs', () => {
  const s = store(build('open-build'));
  const rec = records(record('open-build'), record('fix-forward-1092-1'));
  for (const hold of [RED, { ...H.initial(), state: 'watching', since: T_STOP }, fixing('fix-forward-1092-1')]) {
    const r = gate({ store: s, hold, recordOf: rec, build: 'open-build', name: 'open-build--s2' });
    assert.equal(r.ok, false, hold.state); assert.equal(r.code, 'held'); assert.match(r.why, /^the pipeline is held: /);
  }
  // the fix-forward the hold has on record, under an ID the maker made
  const ok = gate({ store: s, hold: fixing('fix-forward-1092-1'), recordOf: rec, name: 'fix-forward-1092-1' });
  assert.equal(ok.ok, true); assert.equal(ok.build, null); assert.equal(ok.id, 'fix-forward-1092-1');
  // the same session under an invented name (no ID record): refused
  const fake = gate({ store: s, hold: fixing('fix-forward-4ed51f192-1'), recordOf: rec, name: 'fix-forward-4ed51f192-1' });
  assert.equal(fake.ok, false); assert.equal(fake.code, 'no-build-id');
  // a session that only calls itself a fix-forward is held like anything else
  assert.equal(gate({ store: s, hold: fixing('fix-forward-1092-1'), recordOf: rec, name: 'fix-forward-1092-2' }).code, 'held');
  assert.equal(gate({ store: s, hold: RED, recordOf: rec, name: 'fix-forward-1092-1' }).code, 'held');
  // patched (main is green again, the re-pull is the launcher's own step) and clear hold nothing
  for (const state of ['patched', 'clear']) assert.equal(gate({ store: s, hold: { ...H.initial(), state }, recordOf: rec, build: 'open-build' }).ok, true, state);
});

t('no ID: a session that names no build is refused', () => {
  const s = store(build('open-build'));
  const none = gate({ store: s, recordOf: records(record('open-build')) });
  assert.equal(none.ok, false); assert.equal(none.code, 'no-build-id'); assert.match(none.why, /names no build ID/);
  for (const name of ['chat-with-amber', 'axf-walkthrough_17', 'fix-forward-4ed51f192-2', 'build:Whatever Thing']) {
    const r = gate({ store: s, recordOf: records(record('open-build')), name });
    assert.equal(r.code, 'no-build-id', name); assert.match(r.why, /its name is not a build ID/);
  }
  assert.equal(namedId({ name: 'axf-some-build--s3--paulie' }), 'some-build'); assert.equal(namedId({ build: 'x', name: 'y' }), 'x'); assert.equal(namedId({}), '');
});

t('unknown ID: an ID without a Plan Studio record, or without an open build', () => {
  const s = store(build('open-build'), build('no-record'));
  const rec = records(record('open-build'), record('record-only'));
  const made = gate({ store: s, recordOf: rec, build: 'made-up-id', name: 'made-up-id--s1' });
  assert.equal(made.ok, false); assert.equal(made.code, 'unknown-build-id'); assert.match(made.why, /"made-up-id" is not a build ID the VPS made/);
  // a row in the store whose ID the maker never made
  const row = gate({ store: s, recordOf: rec, build: 'no-record' });
  assert.equal(row.code, 'unknown-build-id'); assert.equal(row.build, 'no-record'); assert.match(row.why, /No Plan Studio record for "no-record"/);
  // a record that is not this ID's
  assert.equal(gate({ store: s, recordOf: () => record('other'), build: 'no-record' }).code, 'unknown-build-id');
  // an ID record with no build behind it
  const only = gate({ store: s, recordOf: rec, name: 'record-only' });
  assert.equal(only.code, 'unknown-build-id'); assert.match(only.why, /has a Plan Studio record but no open build/);
  // a deleted build is no build
  assert.equal(gate({ store: store(build('open-build', { deleted: true })), recordOf: rec, build: 'open-build' }).code, 'unknown-build-id');
});

t('complete build: nothing is launched for a build that is over', () => {
  for (const status of CLOSED_STATUSES.filter((x) => x !== 'deleted')) {
    const r = gate({ store: store(build('done-build', { status })), recordOf: records(record('done-build')), build: 'done-build', name: 'done-build--s1' });
    assert.equal(r.ok, false, status); assert.equal(r.code, 'closed-build'); assert.match(r.why, new RegExp(`done-build is ${status}: it is not an open build`));
  }
  // still landing is still open (the lander's fix sessions run for it)
  for (const status of ['build-complete', 'merging-pr', 'running-ci', 'failed']) assert.equal(gate({ store: store(build('open-build', { status })), recordOf: records(record('open-build')), build: 'open-build' }).ok, true, status);
});

t('every refusal code has its own exit code, none of them 0, 2 or 3', () => {
  const codes = Object.values(LAUNCH_EXIT);
  assert.deepEqual(Object.keys(LAUNCH_EXIT), ['stopped', 'held', 'no-build-id', 'unknown-build-id', 'closed-build', 'unreadable']);
  assert.equal(new Set(codes).size, codes.length); for (const c of codes) assert.ok(c > 3 && c < 126);
});

// ------------------------------------------------------------------ the command
const tmp = mkdtempSync(join(tmpdir(), 'axf-launch-gate-'));
try {
  const scene = (name, { builds = [], ids = [], hold = null, raw = null } = {}) => {
    const dir = join(tmp, name); mkdirSync(join(dir, 'build-ids'), { recursive: true });
    writeFileSync(join(dir, 'store.json'), raw ?? JSON.stringify({ $axf: 'builds@1', rev: 1, builds }));
    for (const id of ids) writeFileSync(join(dir, 'build-ids', `${id}.json`), JSON.stringify(record(id)));
    writeFileSync(join(dir, 'main-hold.json'), JSON.stringify(hold ?? H.initial()));
    const env = { ...process.env, AXF_DATA_DIR: 'off', AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILD_IDS_DIR: join(dir, 'build-ids'), AXF_MAIN_HOLD_FILE: join(dir, 'main-hold.json'), AXHUB_PROJECTS_DIR: join(dir, 'projects') };
    for (const k of ['AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_STEP_ID', 'AXF_MODEL', 'AXF_PIPELINE_SETTINGS']) delete env[k];
    return (args, extra = {}) => { const r = spawnSync(process.execPath, [CLI, 'launch', ...args], { encoding: 'utf8', timeout: 60e3, env: { ...env, ...extra } }); return { code: r.status, out: `${r.stdout}`.trim(), err: `${r.stderr}`.trim() }; };
  };
  const refused = (run, args, code, re) => {
    const plain = run(args);
    assert.equal(plain.code, 3, `${code}: the launcher stops on exit 3 (${plain.out} ${plain.err})`);
    assert.match(plain.out, new RegExp(`^refused \\(${code}\\): `)); assert.match(plain.out, re); assert.equal(plain.out.split('\n').length, 1, 'one plain line');
    assert.equal(run([...args, '--exit-codes']).code, LAUNCH_EXIT[code], `${code}: its own exit code`);
    const j = JSON.parse(run([...args, '--json']).out); assert.equal(j.ok, false); assert.equal(j.code, code);
  };
  const open = build('open-build');
  const model = ['--model', 'fable'];

  t('command: a valid open build starts (exit 0), by --build, by AXF_BUILD_ID and by its step session name', () => {
    const run = scene('valid', { builds: [open], ids: ['open-build'] });
    for (const r of [run([...model, '--build', 'open-build']), run([...model, '--name', 'open-build--s2']), run([...model, '--name', 'x'], { AXF_BUILD_ID: 'open-build' })]) { assert.equal(r.code, 0, `${r.out} ${r.err}`); assert.match(r.out, /^ok: /); }
    // the model check still runs behind it: an upgrade over the step's pin is refused as before (exit 3, no launch gate code)
    const up = scene('pin', { builds: [build('open-build', { steps: [step('s1', { model: 'Opus', status: 'building' })] })], ids: ['open-build'] })([...model, '--name', 'open-build--s1', '--exit-codes']);
    assert.equal(up.code, 3, up.out); assert.match(up.out, /^refused: .*model upgrade/);
  });
  t('command: stopped', () => {
    refused(scene('stopped', { builds: [build('open-build', stoppedAt())], ids: ['open-build'] }), [...model, '--build', 'open-build'], 'stopped', /open-build is stopped/);
    const all = scene('stopped-all', { builds: [build('old-build', stoppedAt()), build('new-build', { createdAt: T_NEW, status: 'sending', steps: [step('s1', { status: 'sending' })] })], ids: ['old-build', 'new-build'] });
    refused(all, [...model, '--build', 'new-build', '--name', 'new-build--s1'], 'stopped', /the pipeline is stopped: old-build is stopped/);
    refused(all, [...model, '--name', 'fix-forward-4ed51f192-1'], 'stopped', /the pipeline is stopped/);
  });
  t('command: held', () => {
    const run = scene('held', { builds: [open], ids: ['open-build', 'fix-forward-1092-1'], hold: fixing('fix-forward-1092-1') });
    refused(run, [...model, '--build', 'open-build'], 'held', /the pipeline is held: /);
    const fix = run([...model, '--name', 'fix-forward-1092-1']); assert.equal(fix.code, 0, `${fix.out} ${fix.err}`);
  });
  t('command: no ID, unknown ID, complete build', () => {
    const run = scene('ids', { builds: [open, build('done-build', { status: 'landed' }), build('no-record')], ids: ['open-build', 'done-build'] });
    refused(run, model, 'no-build-id', /names no build ID/);
    refused(run, [...model, '--name', 'fix-forward-4ed51f192-2'], 'no-build-id', /is for no build/);
    refused(run, [...model, '--build', 'made-up-id'], 'unknown-build-id', /"made-up-id" is not a build ID the VPS made/);
    refused(run, [...model, '--build', 'no-record'], 'unknown-build-id', /No Plan Studio record for "no-record"/);
    refused(run, [...model, '--build', 'done-build', '--name', 'done-build--s1'], 'closed-build', /done-build is landed/);
  });
  t('command: an unknown model is refused first, and off the VPS only the model is checked', () => {
    const run = scene('where', { builds: [open], ids: ['open-build'] });
    const bad = run(['--model', 'gpt-5', '--name', 'no-such-build', '--exit-codes']); assert.equal(bad.code, 3, bad.out); assert.match(bad.out, /^refused: .*not a Claude model/);
    // a CI runner or a desktop checkout: no pipeline, no ID records (build-id@1 onVps says so)
    const off = run([...model, '--name', 'no-such-build'], { AXF_BUILD_ID_MAKER: '0' }); assert.equal(off.code, 0, `${off.out} ${off.err}`);
    assert.equal(run(['--model', 'gpt-5', '--name', 'no-such-build'], { AXF_BUILD_ID_MAKER: '0' }).code, 3);
    refused(run, [...model, '--name', 'no-such-build'], 'no-build-id', /is for no build/);
  });
  t('command: what cannot be read is refused, never passed (the launcher reads any exit but 3 as a pass)', () => {
    refused(scene('broken', { raw: '{ "builds": [' }), [...model, '--build', 'open-build'], 'unreadable', /could not read the pipeline's state/);
  });
} finally { rmSync(tmp, { recursive: true, force: true }); }

console.log(`check-launch-gate: ${n} checks passed`);
