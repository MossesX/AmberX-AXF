// node --test deploy/pipeline-status/events.test.mjs — the pipeline's activity feed (pipeline-events@1): events from the
// builds journal, the lander log and the watchdog log, and the `since` cursor. A temp builds store (its local journal),
// a temp lander log and a temp watchdog log: nothing live.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as E from './events.mjs';

test('journal entries become events: a status change, a hold, a ticked step, a note, a new build', () => {
  const row = (seq, at, entry) => ({ month: '2026-12', seq, at, by: 'svc:orchestrator', entry: { at, ...entry } });
  const ev = (r) => E.journalEvents(r);
  let [e] = ev(row(5, '2026-12-01T10:00:00.000Z', { by: 'lander', action: 'lander', note: 'b → failed', builds: [{ id: 'b', op: 'change', diff: { set: { status: 'failed', failedFrom: 'running-ci' }, append: { notes: [{ text: 'Lander: failed in running-ci, attempt 1: CI is red on abc.' }] } } }] }));
  assert.deepEqual([e.id, e.source, e.service, e.build, e.kind, e.by], ['j:2026-12:5:0', 'builds', 'lander', 'b', 'failed', 'lander']); assert.equal(e.text, 'status → failed (at running-ci) · Lander: failed in running-ci, attempt 1: CI is red on abc.');
  [e] = ev(row(6, '2026-12-01T10:01:00.000Z', { by: 'reconciler', action: 'write', builds: [{ id: 'b', op: 'change', diff: { set: { pipeline: { heldAt: '2026-12-01T10:01:00.000Z', heldBy: 'reconciler', heldWhy: 'stopped: reconciler asked for pending' } } } }] }));
  assert.deepEqual([e.kind, e.text], ['hold', 'held by reconciler: stopped: reconciler asked for pending']);
  [e] = ev(row(7, '2026-12-01T10:02:00.000Z', { by: 'Brett', action: 'pipeline2:release', builds: [{ id: 'b', op: 'change', diff: { set: { pipeline: { heldAt: '' } } } }] }));
  assert.equal(e.text, 'released from hold');
  [e] = ev(row(8, '2026-12-01T10:03:00.000Z', { by: 'claude', action: 'orchestrator:step', builds: [{ id: 'b', op: 'change', diff: { steps: { set: [{ id: 's3', done: true, doneAt: '2026-12-01T10:02:58.000Z' }, { id: 's1', done: true, doneAt: '2026-11-30T09:00:00.000Z' }] } } }] }));
  assert.deepEqual([e.kind, e.text], ['step', 'step s3 done'], 'only the step ticked by this write, not the ones done long ago');
  [e] = ev(row(9, '2026-12-01T10:04:00.000Z', { by: 'console', action: 'orchestrator', builds: [{ id: 'new-one', op: 'add', after: { id: 'new-one', title: 'A new build', status: 'pending' } }] }));
  assert.deepEqual([e.kind, e.text], ['created', 'created: A new build']);
  const two = ev(row(10, '2026-12-01T10:05:00.000Z', { by: 'x', action: 'bulk', builds: [{ id: 'a', op: 'change', diff: { set: { status: 'landed' } } }, { id: 'c', op: 'change', diff: { set: { rev: 3 } } }] }));
  assert.deepEqual(two.map((x) => [x.id, x.build, x.kind, x.text]), [['j:2026-12:10:0', 'a', 'landed', 'status → landed'], ['j:2026-12:10:1', 'c', 'change', 'bulk']]);
  assert.deepEqual(ev(row(11, '2026-12-01T10:06:00.000Z', { by: 'x', action: 'absorb', note: 'took a foreign write', builds: [] })).map((x) => x.text), ['took a foreign write']);
});

test('the lander log: one event per line that did something; idle ticks are not events', () => {
  const text = ['2026-12-01T10:00:00.100Z -  nothing to land', '2026-12-01T10:01:00.200Z b failed in running-ci, attempt 1: CI is red on abc123 (tests)', '2026-12-01T10:02:00.300Z b fix attempt 1 started (fix-b-1, axf-fix-b-1--lenny)',
    '2026-12-01T10:03:00.400Z c \x1b[32mlanded (#77)\x1b[0m', 'not a log line', '2026-12-01T10:04:00.500Z - the lander is switched off (config enabled: false)', '2026-12-01T10:05:00.600Z -  merge together waits: c lands first', ''].join('\n');
  const ev = E.landerEvents(text);
  assert.deepEqual(ev.map((e) => [e.at, e.build, e.kind]), [['2026-12-01T10:01:00.200Z', 'b', 'failed'], ['2026-12-01T10:02:00.300Z', 'b', 'fix'], ['2026-12-01T10:03:00.400Z', 'c', 'landed'], ['2026-12-01T10:05:00.600Z', '', 'merge']]);
  assert.equal(ev[2].text, 'landed (#77)'); assert.ok(ev.every((e) => e.source === 'lander' && e.service === 'lander' && e.id.startsWith('l:')));
});

test('the watchdog log: one event per thing a pass found; a finding still there on the next pass is not said again', () => {
  const run = (at, actions, dryRun = false) => JSON.stringify({ $axf: 'expected-state-watchdog-run@1', at, dryRun, actions, lines: actions.map((a) => `${a.kind === 'kill-session' ? 'stopped' : 'flagged'} ${a.target}: ${a.why}`) });
  const jump = { kind: 'store-jump', target: 'store axf-data:builds/store.json', why: '1117 builds where the file expects 1086' };
  const text = [run('2026-12-01T10:00:00.000Z', [jump]), run('2026-12-01T10:01:00.000Z', [jump, { kind: 'kill-session', target: 'session axf-rogue--x', session: 'axf-rogue--x', build: 'rogue', why: 'no build has the ID "rogue"' }]),
    run('2026-12-01T10:02:00.000Z', [jump]), 'broken json', run('2026-12-01T10:03:00.000Z', [{ kind: 'skip', target: 'claude -p 5', why: 'in a container' }]), run('2026-12-01T10:04:00.000Z', [jump], true)].join('\n');
  const ev = E.watchdogEvents(text);
  assert.deepEqual(ev.map((e) => [e.at, e.kind, e.build]), [['2026-12-01T10:00:00.000Z', 'store-jump', ''], ['2026-12-01T10:01:00.000Z', 'kill-session', 'rogue'], ['2026-12-01T10:04:00.000Z', 'store-jump', '']], 'said once, and again only after a pass without it');
  assert.equal(ev[1].text, 'stopped session axf-rogue--x: no build has the ID "rogue"'); assert.match(ev[2].text, /^\(dry run\) /);
  assert.ok(ev.every((e) => e.source === 'watchdog' && e.service === 'expected-state-watchdog'));
});

test('the cursor is opaque text; a broken one is no cursor', () => {
  const c = { j: ['2026-12', 41], l: '2026-12-01T10:00:00.000Z', w: '' };
  assert.deepEqual(E.decodeCursor(E.encodeCursor(c)), c);
  for (const bad of ['', 'not-base64!', E.encodeCursor({ j: ['december', 1] }), E.encodeCursor({ j: ['2026-12', -1] }), E.encodeCursor('x')]) assert.equal(E.decodeCursor(bad), null);
});

// ------------------------------------------------------------------ the three sources together, with the since cursor

function scene() {
  const dir = mkdtempSync(join(tmpdir(), 'axf-events-'));
  mkdirSync(join(dir, 'es'), { recursive: true });
  const env = { ...process.env, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILD_IDS_DIR: join(dir, 'ids'), AXF_BUILD_ITEMS_MODE: 'local', AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: '0', AXF_DATA_URL: 'off',
    AXF_LANDER_LOG: join(dir, 'lander.log'), AXF_EXPECTED_STATE_DIR: join(dir, 'es'), AXF_PIPELINE_STATUS_DIR: join(dir, 'status'), AXF_SLOTS_DIR: join(dir, 'slots'), AXF_MAIN_HOLD_FILE: join(dir, 'hold.json'), AXF_MODEL_TRIAGE_DIR: join(dir, 'triage'), AXF_REAPER: 'off' };
  const io = fileURLToPath(new URL('../../framework/cli/builds-store.mjs', import.meta.url));
  const core = fileURLToPath(new URL('../../framework/plan/builds-store-core.mjs', import.meta.url));
  const store = (code) => { const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import * as io from ${JSON.stringify(io)}; import * as c from ${JSON.stringify(core)};\n${code}`], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const CLI = fileURLToPath(new URL('./status.mjs', import.meta.url));
  const feed = (...args) => { const r = spawnSync(process.execPath, [CLI, 'events', ...args, '--json'], { env, encoding: 'utf8', timeout: 60e3 }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').pop()); };
  const iso = (offsetSec) => new Date(Date.now() + offsetSec * 1000).toISOString();
  return { dir, env, store, feed, iso };
}

test('GET-shaped: the newest events from all three sources, oldest first; then only what happened since the cursor', () => {
  const x = scene();
  x.store(`const at = new Date().toISOString();
    io.withStore((s) => { for (const id of ['ev-a', 'ev-b']) s.builds.push(c.normBuild({ id, title: 'Build ' + id, flow: 'pipeline-2', status: 'pending', steps: [{ id: 's1', text: 'x', model: 'Opus' }], createdAt: at }, { now: at })); return s; }, { by: 'console', action: 'orchestrator' });
    io.setFlowStatus('ev-a', 'split', { by: 'orchestrator' });`);
  writeFileSync(x.env.AXF_LANDER_LOG, `${x.iso(-3600)} -  nothing to land\n${x.iso(-30)} ev-a failed in running-ci, attempt 1: CI is red\n`);
  writeFileSync(join(x.env.AXF_EXPECTED_STATE_DIR, 'watchdog.jsonl'), `${JSON.stringify({ at: x.iso(-20), dryRun: false, actions: [{ kind: 'kill-session', target: 'session axf-rogue--x', build: 'rogue', why: 'no build' }], lines: ['stopped session axf-rogue--x: no build'] })}\n`);
  const first = x.feed();
  assert.equal(first.$axf, 'pipeline-events@1'); assert.deepEqual(first.sources, { builds: 'ok', lander: 'ok', watchdog: 'ok' }); assert.ok(first.cursor && first.generatedAt);
  assert.deepEqual([...new Set(first.events.map((e) => e.source))].sort(), ['builds', 'lander', 'watchdog'], 'all three sources are in the feed');
  assert.deepEqual(first.events.map((e) => e.at), [...first.events.map((e) => e.at)].sort(), 'oldest first');
  assert.ok(first.events.some((e) => e.build === 'ev-a' && /status → split/.test(e.text))); assert.ok(first.events.some((e) => e.source === 'lander' && e.kind === 'failed'));
  assert.ok(!first.events.some((e) => /nothing to land/.test(e.text)));
  // nothing new: the same cursor comes back with no events
  const idle = x.feed('--since', first.cursor);
  assert.deepEqual(idle.events, []); assert.deepEqual(E.decodeCursor(idle.cursor), E.decodeCursor(first.cursor));
  // one new thing in each source: exactly those come back
  x.store(`io.setFlowStatus('ev-b', 'split', { by: 'orchestrator' });`);
  appendFileSync(x.env.AXF_LANDER_LOG, `${x.iso(5)} ev-a fix attempt 1 started\n${x.iso(6)} -  nothing to land\n`);
  appendFileSync(join(x.env.AXF_EXPECTED_STATE_DIR, 'watchdog.jsonl'), `${JSON.stringify({ at: x.iso(7), dryRun: false, actions: [{ kind: 'store-jump', target: 'store x', why: 'jumped' }], lines: ['flagged a jump in store x: jumped'] })}\n`);
  const next = x.feed('--since', first.cursor);
  assert.deepEqual(next.events.map((e) => [e.source, e.build, e.kind]).sort(), [['builds', 'ev-b', 'status'], ['lander', 'ev-a', 'fix'], ['watchdog', '', 'store-jump']].sort(), JSON.stringify(next.events));
  assert.notEqual(next.cursor, first.cursor);
  assert.deepEqual(x.feed('--since', next.cursor).events, [], 'and nothing twice');
  // filters, and the limit of a first read
  assert.ok(x.feed('--build', 'ev-a').events.every((e) => e.build === 'ev-a')); assert.ok(x.feed('--build', 'ev-a').events.length >= 3);
  assert.deepEqual([...new Set(x.feed('--service', 'lander').events.map((e) => e.service))], ['lander']);
  assert.equal(x.feed('--limit', '2').events.length, 2); assert.equal(x.feed('--limit', '2').events.at(-1).source, 'watchdog', 'the newest ones');
});

test('a source that cannot be read here is named; the others are still answered; the host keeps a copy of the lander log for the console', () => {
  const x = scene();
  x.store(`io.withStore((s) => { s.builds.push(c.normBuild({ id: 'only', title: 'Only', status: 'pending', steps: [] })); return s; }, { by: 't' });`);
  const r = x.feed();
  assert.equal(r.sources.builds, 'ok'); assert.match(r.sources.lander, /^not there yet/); assert.match(r.sources.watchdog, /^not there yet/); assert.ok(r.events.length >= 1);
  // the host's writer mirrors the lander log's tail (idle lines dropped) into the shared folder
  writeFileSync(x.env.AXF_LANDER_LOG, `${x.iso(-50)} -  nothing to land\n${x.iso(-40)} only landed (#5)\n${x.iso(-30)} -  nothing to land\n`);
  assert.equal(E.mirrorLanderLog(x.env), 1);
  const copy = readFileSync(join(x.env.AXF_PIPELINE_STATUS_DIR, 'lander-log.txt'), 'utf8');
  assert.match(copy, /only landed \(#5\)/); assert.doesNotMatch(copy, /nothing to land/);
  // a console that cannot see /var/log reads that copy
  const env = { ...x.env }; delete env.AXF_LANDER_LOG;
  assert.ok(E.landerLogFile({ ...env, AXF_LANDER_LOG: '' }).endsWith('axf-lander.log') || E.landerLogFile(env).endsWith('lander-log.txt'));
});
