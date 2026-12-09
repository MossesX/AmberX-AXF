/**
 * expected-state-cause@1: what launched each thing the watchdog stops, the block on that launcher, the Fable fix
 * hand-off, repeat offenders escalated (cause-core.mjs), and one real enforcing pass + the launch gate (watchdog.mjs).
 *
 *   AXF_PIPELINE_CONSOLE=off node --test deploy/expected-state/cause.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as C from './expected-state-core.mjs';
import * as RC from './cause-core.mjs';
import * as W from './watchdog-core.mjs';
import * as S from './expected-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'watchdog.mjs');
const AT = '2026-11-30T12:00:00.000Z';
const OLD = '2026-11-30T11:00:00.000Z';
// read, and no life: no agent slot, no claude in it, no log (the watchdog stops a session only after that check)
const DEAD = { checked: true, slot: null, claude: false, lastSeenAt: '' };
const seeded = () => C.apply({}, { op: 'seed', seed: S.seedDoc(), why: 'first document', by: 'seed', source: 'seed' }, { at: OLD }).state;

test('attribute: the nearest meaningful launcher wins (dispatcher under cron), stamps first, then unit, session, statusBy', () => {
  const via = (e) => RC.attribute(e).key;
  assert.equal(via({ chain: ['bash deploy/claude-headless.sh --name x', 'node apps/console-web/plugins/build-orchestrator/orchestrator.mjs tick', '/usr/sbin/CRON -f'] }), 'dispatcher:orchestrator.mjs tick'); // axf-plugin:build-orchestrator
  assert.equal(via({ chain: ['/bin/sh -c node deploy/lander/lander.mjs run'], unit: 'axf-lander.service' }), 'lander:lander.mjs');
  assert.equal(via({ chain: ['/bin/sh -c /root/sweep.sh', '/usr/sbin/CRON -f'] }), 'cron');
  assert.equal(via({ chain: ['node /opt/axf/x.mjs'], unit: 'axf-agent-swarm.service' }), 'systemd:axf-agent-swarm.service');
  assert.equal(via({ chain: ['claude --model opus'], session: 'axf-hand--amy' }), 'session:axf-hand--amy');
  assert.equal(via({ hint: 'dispatcher:tick', chain: ['/usr/sbin/CRON -f'] }), 'dispatcher:tick');
  assert.equal(via({ by: 'axf-some-build--joey' }), 'session:axf-some-build--joey');
  assert.equal(via({ by: 'console:brett' }), 'console:brett');
  assert.equal(via({ by: 'pipeline' }), 'dispatcher:pipeline');
  assert.equal(via({ chain: ['-bash', 'mosh-server new'] }), 'shell:a login shell');
  assert.equal(via({}), 'unknown');
  assert.match(RC.attribute({}).via, /orphaned/);
});

test('the same thing again: a build, a session without its -HHMMSS, a command line without its numbers', () => {
  assert.equal(RC.thingOf({ build: 'b1', session: 'axf-b1--x' }), 'build:b1');
  assert.equal(RC.thingOf({ session: 'axf-loose-104512' }), 'session:axf-loose');
  assert.equal(RC.thingOf({ args: 'claude -p --resume 123456 brief' }), RC.thingOf({ args: 'claude -p --resume 999999 brief' }));
  assert.equal(RC.blockId('cron', 'build:b1'), RC.blockId('cron', 'build:b1'));
  assert.notEqual(RC.blockId('cron', 'build:b1'), RC.blockId('lander', 'build:b1'));
});

test('record → block, fix build pinned to Fable, again = no second fix, repeat offender escalated once per gap, clear', () => {
  const cron = RC.attribute({ chain: ['/usr/sbin/CRON -f'] });
  const c = { launcher: cron, thing: 'build:stale', target: 'build stale', action: 'park-build', why: 'not on the list' };
  let r = RC.record(RC.emptyBlocks(), [c, c], AT); // the same cause twice in one pass is one offense
  assert.equal(r.fresh.length, 1); assert.equal(r.repeats.length, 0);
  const b = r.fresh[0];
  assert.equal(b.count, 1);
  assert.ok(RC.blockOf(r.doc, 'cron', 'build:stale'));
  assert.equal(RC.blockOf(r.doc, 'cron', 'build:stale', { allowedNow: true }), null);
  assert.equal(RC.blockOf(r.doc, 'lander', 'build:stale'), null);

  const fix = RC.fixBuild(b);
  // build-id@1: the fix build carries no id (the orchestrator asks the one maker); its title makes the id read watchdog-fix-…
  assert.equal(fix.action, 'add'); assert.equal(fix.id, undefined); assert.ok(fix.ref.startsWith(RC.FIX_PREFIX)); assert.match(fix.title, /^Watchdog fix: /); assert.equal(fix.under, 'Fixes > Watchdog fixes', 'the fix plan is filed under Fixes, in the watchdog subgroup');
  assert.deepEqual(fix.steps.map((s) => s.model), ['Fable']);
  assert.match(fix.steps[0].text, /Never fix it by hand/); assert.match(fix.steps[0].text, new RegExp(`watchdog.mjs clear ${b.id}`));
  assert.equal(RC.fixBuild(b).ref, fix.ref); // stable
  let doc = RC.withFix(r.doc, b.id, fix.ref, AT);

  r = RC.record(doc, [c], '2026-11-30T12:05:00.000Z');
  assert.equal(r.fresh.length, 0); assert.equal(r.again.length, 1); assert.equal(r.again[0].count, 2);
  assert.equal(r.repeats.length, 1);
  const esc = RC.escalationOf(r.repeats[0]);
  assert.equal(esc.severity, 'critical'); assert.match(esc.key, /^expected-state:repeat:/); assert.match(esc.body, new RegExp(fix.ref));
  r = RC.record(r.doc, [c], '2026-11-30T12:10:00.000Z');
  assert.equal(r.repeats.length, 0, 'not escalated twice inside the gap');
  r = RC.record(r.doc, [c], '2026-11-30T19:00:00.000Z');
  assert.equal(r.repeats.length, 1, 'escalated again after the gap');

  assert.throws(() => RC.clear(r.doc, b.id, { by: 'x', why: '' }), /say why/);
  assert.throws(() => RC.clear(r.doc, 'lander', { by: 'x', why: 'fixed' }), /no open block/);
  const cl = RC.clear(r.doc, 'cron', { by: 'axf-fix--f', why: 'PR #1 landed', at: AT });
  assert.deepEqual(cl.cleared, [b.id]);
  assert.equal(RC.blockOf(cl.doc, 'cron', 'build:stale'), null);
  // hit again after a clear: a new block that remembers the history, so it is a repeat at once
  r = RC.record(cl.doc, [c], '2026-12-01T12:00:00.000Z');
  assert.equal(r.fresh.length, 1); assert.equal(r.fresh[0].count, 5); assert.equal(r.repeats.length, 1);
});

test('one launcher across many things is a repeat offender too', () => {
  const l = RC.attribute({ unit: 'axf-agent-swarm.service' });
  const r = RC.record(RC.emptyBlocks(), ['a', 'b', 'c'].map((x) => ({ launcher: l, thing: `build:${x}`, target: x, action: 'park-build', why: 'w' })), AT);
  assert.equal(r.fresh.length, 3); assert.equal(r.repeats.length, 3);
  assert.equal(r.repeats[0].launcherCount, 3);
});

test('decide: a blocked launcher that starts the same session again gets no grace', () => {
  const blocks = RC.record(RC.emptyBlocks(), [{ launcher: RC.attribute({ hint: 'cron' }), thing: 'build:again', target: 'x', action: 'kill-session', why: 'w' }], OLD).doc;
  const seen = { at: AT, sessions: [{ name: 'axf-again--x', createdAt: '2026-11-30T11:59:50.000Z', launcher: 'cron', life: DEAD }], processes: [], builds: [], storeCount: 1086 };
  assert.deepEqual(W.decide(seeded(), seen).actions.map((a) => a.kind), ['grace']);
  const r = W.decide(seeded(), seen, { blocks });
  assert.deepEqual(r.actions.map((a) => a.kind), ['kill-session']);
  assert.match(r.actions[0].why, /started again by cron/);
  // another launcher starting it is a new offender: grace as usual
  assert.deepEqual(W.decide(seeded(), { ...seen, sessions: [{ ...seen.sessions[0], launcher: 'lander' }] }, { blocks }).actions.map((a) => a.kind), ['grace']);
});

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'axf-es-cause-'));
  const env = { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_EXPECTED_STATE_NOW: AT, AXF_EXPECTED_STATE_OBSERVED: join(dir, 'observed.json'), AXF_EXPECTED_STATE_ACT_LOG: join(dir, 'acts.jsonl'), AXF_EXPECTED_STATE_BUILDS: join(dir, 'store.json'), AXF_WATCHDOG_NOTIFY_LOG: join(dir, 'fyi.jsonl'), AXF_WATCHDOG_HANDOFF_LOG: join(dir, 'handoff.jsonl'), AXF_EXPECTED_STATE_GATE_EVIDENCE: join(dir, 'gate.json'), AXF_CLAUDE_SETTINGS_FILE: join(dir, 'claude-settings.json'), AXF_SESSION: 'test' };
  writeFileSync(env.AXF_CLAUDE_SETTINGS_FILE, JSON.stringify({ values: { 'pipeline.alerts': 0 } })); // every FYI at once
  writeFileSync(join(dir, 'state.json'), JSON.stringify(seeded()));
  writeFileSync(join(dir, 'watchdog-settings.json'), JSON.stringify({ dryRun: false }));
  const builds = [{ id: 'stale', status: 'landed', statusBy: 'lander', notes: [] }]; // finished: nothing may run for it any more (build-id@1: only an open build owns a session)
  writeFileSync(env.AXF_EXPECTED_STATE_BUILDS, JSON.stringify({ builds }));
  writeFileSync(env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({
    sessions: [{ name: 'axf-stale--b', createdAt: OLD, launcher: 'dispatcher:orchestrator.mjs tick', life: DEAD }],
    processes: [{ pid: 999999, args: 'claude -p z', session: '', startedAt: OLD, chain: ['/bin/sh -c /root/x.sh', '/usr/sbin/CRON -f'], unit: 'cron.service' }],
    builds, storeCount: 1086,
  }));
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { env, encoding: 'utf8' });
  const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, env, run, lines };
}

test('a real pass: every stop names its launcher and blocks it; no fix build for a first stop; a repeat on a known build files one in Pending; the gate refuses; clear lifts it', () => {
  const t = scratch();
  const r = t.run('run', '--json');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const by = Object.fromEntries(W.acting(out.actions).map((a) => [a.target, a.cause.key]));
  assert.deepEqual(by, { 'session axf-stale--b': 'dispatcher:orchestrator.mjs tick', 'claude -p 999999': 'cron' });
  // no junk fix builds: the first stop is blocked and alerted, nothing is filed
  assert.ok(W.acting(out.actions).every((a) => /^blocked \(.+\), alerted; no fix build is filed for a first stop$/.test(a.handoff)));
  assert.deepEqual(t.lines(join(t.dir, 'handoff.jsonl')), []);
  const blocks = JSON.parse(t.run('blocks', '--json').stdout).blocks;
  assert.equal(blocks.length, 2);
  assert.ok(blocks.every((b) => b.fix === null));
  assert.match(t.lines(join(t.dir, 'fyi.jsonl'))[0].body, /launched by dispatcher:orchestrator.mjs tick/);

  // the gate: the dispatcher may not start build stale again; another build, or once allowed, it may
  writeFileSync(t.env.AXF_EXPECTED_STATE_GATE_EVIDENCE, JSON.stringify({ chain: ['node apps/console-web/plugins/build-orchestrator/orchestrator.mjs tick'] })); // axf-plugin:build-orchestrator
  const g = t.run('gate', '--session', 'axf-stale--b', '--build', 'stale');
  assert.equal(g.status, 3); assert.match(g.stdout, /refused: dispatcher:orchestrator.mjs tick may not start build:stale again/);
  const ok = t.run('gate', '--session', 'axf-other--b', '--build', 'other');
  assert.equal(ok.status, 0); assert.equal(ok.stdout.trim(), 'dispatcher:orchestrator.mjs tick');
  assert.equal(JSON.parse(t.run('blocks', '--json').stdout).blocks.find((b) => b.thing === 'build:stale' && b.launcher.kind === 'dispatcher').refused, 1);

  // started again by the same launcher (the same problem repeats): one fix build, pinned to Fable, filed and left in
  // Pending (never queued by the watchdog), and the repeat offender is pushed
  const builds = [{ id: 'stale', status: 'landed', statusBy: 'lander', notes: [] }];
  writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ sessions: [{ name: 'axf-stale--b-120500', createdAt: AT, launcher: 'dispatcher:orchestrator.mjs tick', life: DEAD }], processes: [], builds, storeCount: 1086 }));
  const r2 = JSON.parse(t.run('run', '--json').stdout);
  assert.deepEqual(W.acting(r2.actions).map((a) => a.kind), ['kill-session'], 'no grace for a blocked launcher');
  assert.match(W.acting(r2.actions)[0].handoff, /repeat offender: filed fix build watchdog-fix-\S+ in Pending/);
  const hand2 = t.lines(join(t.dir, 'handoff.jsonl'));
  assert.equal(hand2.length, 1); assert.equal(hand2[0].handoff.steps[0].model, 'Fable'); assert.equal(hand2[0].handoff.action, 'add');
  assert.ok(JSON.parse(t.run('blocks', '--json').stdout).blocks.find((b) => b.thing === 'build:stale').fix.build.startsWith('watchdog-fix-'));
  assert.equal(r2.escalations.length, 1);
  const esc = t.lines(join(t.dir, 'fyi.jsonl')).find((a) => a.key.startsWith('expected-state:repeat:'));
  assert.equal(esc.severity, 'critical');
  const notify = JSON.parse(readFileSync(join(HERE, '../../apps/console-web/plugins/build-orchestrator/notify.json'), 'utf8')); // axf-plugin:build-orchestrator
  assert.ok(notify.types.some((x) => x.id === 'expected-state.repeat' && x.match.keyPrefix === 'expected-state:repeat:' && x.push));

  // a third time: no second fix build, a note on the one it has
  writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ sessions: [{ name: 'axf-stale--b-120900', createdAt: AT, launcher: 'dispatcher:orchestrator.mjs tick', life: DEAD }], processes: [], builds, storeCount: 1086 }));
  assert.equal(t.run('run', '--json').status, 0);
  const hand3 = t.lines(join(t.dir, 'handoff.jsonl'));
  assert.equal(hand3.length, 2); assert.ok(hand3[1].note.startsWith('watchdog-fix-'));

  // the store no longer knows the build (a hand build gets its record after it starts): only the block stands in the way
  writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ sessions: [], processes: [], builds: [], storeCount: 1086 }));
  assert.equal(t.run('gate', '--session', 'axf-stale--b', '--build', 'stale').status, 3);
  assert.equal(t.run('clear', 'dispatcher:orchestrator.mjs tick').status, 2); // no why
  const c = t.run('clear', 'dispatcher:orchestrator.mjs tick', '--why', 'fix PR landed');
  assert.equal(c.status, 0, c.stderr);
  assert.equal(t.run('gate', '--session', 'axf-stale--b', '--build', 'stale').status, 0);
  assert.equal(t.run('clear', 'nothing-here', '--why', 'none').status, 3);
});

test('the gate starts no session for a build that is not open, block or no block', () => {
  const t = scratch();
  writeFileSync(t.env.AXF_EXPECTED_STATE_GATE_EVIDENCE, JSON.stringify({ chain: ['node apps/console-web/plugins/build-orchestrator/orchestrator.mjs tick'] })); // axf-plugin:build-orchestrator
  const seen = (builds) => writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ sessions: [], processes: [], builds, storeCount: 1086 }));
  // Dec 3 2026: archived from the CLI while the dispatcher was launching its step; no launcher was blocked yet
  seen([{ id: 'wizard', status: 'archived' }, { id: 'live', status: 'building' }, { id: 'done', status: 'landed' }, { id: 'binned', status: 'building', deleted: true }, { id: 'autofix-run-7', status: 'archived' }]);
  assert.deepEqual(JSON.parse(t.run('blocks', '--json').stdout).blocks, []);
  const g = t.run('gate', '--session', 'axf-wizard--s1--rhonda', '--build', 'wizard');
  assert.equal(g.status, 3);
  assert.match(g.stdout, /refused: session axf-wizard--s1--rhonda may not start: its build wizard is archived/);
  assert.deepEqual(JSON.parse(t.run('gate', '--session', 'axf-wizard--s1--rhonda', '--build', 'wizard', '--json').stdout).closed, { build: 'wizard', why: 'its build wizard is archived' });
  assert.equal(t.run('gate', '--session', 'axf-done--s1--a', '--build', 'done').status, 3);
  assert.match(t.run('gate', '--session', 'axf-binned--s1--a', '--build', 'binned').stdout, /its build binned is deleted/);
  // an open build, a build the store does not know yet (a hand build), a launch that names no build, and the Autofixer start
  const open = t.run('gate', '--session', 'axf-live--s1--a', '--build', 'live');
  assert.equal(open.status, 0); assert.equal(open.stdout.trim(), 'dispatcher:orchestrator.mjs tick');
  assert.equal(t.run('gate', '--session', 'axf-new--s1--a', '--build', 'new').status, 0);
  assert.equal(t.run('gate', '--session', 'axf-wizard--s1--a').status, 0);
  assert.equal(t.run('gate', '--session', 'axf-autofix-run-7--a', '--build', 'autofix-run-7').status, 0);
  // an unreadable store refuses nothing: the gate never stops a launch it cannot judge
  writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, 'not json');
  assert.equal(t.run('gate', '--session', 'axf-wizard--s1--rhonda', '--build', 'wizard').status, 0);
});

test('an unknown session never gets a fix build, however often it comes back: it is blocked, alerted and escalated', () => {
  const t = scratch();
  const seen = (name) => writeFileSync(t.env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify({ sessions: [{ name, createdAt: OLD, launcher: 'cron', life: DEAD }], processes: [], builds: [], storeCount: 1086 }));
  seen('axf-nobody-knows--z');
  const first = JSON.parse(t.run('run', '--json').stdout);
  assert.equal(W.acting(first.actions)[0].unknown, true);
  seen('axf-nobody-knows--z-120500');
  const again = JSON.parse(t.run('run', '--json').stdout);
  assert.match(W.acting(again.actions)[0].handoff, /unknown session: alerted, no fix build/);
  assert.equal(again.escalations.length, 1, 'the repeat is still pushed to Brett');
  assert.deepEqual(t.lines(join(t.dir, 'handoff.jsonl')), [], 'nothing was filed');
  assert.ok(JSON.parse(t.run('blocks', '--json').stdout).blocks.every((b) => b.fix === null));
});

test('dry run: causes reported, nothing blocked, nothing handed off', () => {
  const t = scratch();
  writeFileSync(join(t.dir, 'watchdog-settings.json'), JSON.stringify({ dryRun: true }));
  const out = JSON.parse(t.run('run', '--json').stdout);
  assert.ok(W.acting(out.actions).every((a) => a.cause?.key && /would block/.test(a.handoff)));
  assert.deepEqual(t.lines(join(t.dir, 'handoff.jsonl')), []);
  assert.equal(existsSync(join(t.dir, 'watchdog-blocks.json')), false);
});

test('claude-headless.sh asks the gate before every session and stamps the launcher', () => {
  const sh = readFileSync(join(HERE, '../claude-headless.sh'), 'utf8');
  assert.match(sh, /"\$WD_JS" gate --pid "\$\$"/);
  assert.match(sh, /@axf_launcher=\$launcher_key/);
  assert.ok(sh.indexOf(' gate --pid') < sh.indexOf('tmux new-session -d -s "$session"'));
});
