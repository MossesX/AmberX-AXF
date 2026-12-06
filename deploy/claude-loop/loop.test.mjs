// node --test deploy/claude-loop/loop.test.mjs — the overnight check-in's settings (claude-loop@1): one true source,
// validated, read by run.sh, applied to the timer, a run request from the console. Temp folders, a fake systemctl.
// And Brett's orders: a build is queued only on a tagged order of his, through fake pipeline commands (no pipeline runs).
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

// ------------------------------------------------------------------ Brett's orders (fake pipeline commands)
/** A fake Pipeline 2: a builds map, every command recorded. The split finishes on the first wait (sleep). */
function pipeline(x, { memory = null, builds = {} } = {}) {
  const file = join(x.env.AXF_LOOP_DATA, 'memory.md');
  if (memory !== null) { mkdirSync(x.env.AXF_LOOP_DATA, { recursive: true }); writeFileSync(file, memory); }
  const store = structuredClone(builds); const calls = []; const pushes = []; const sleeps = [];
  const run = (name, fn) => (id) => { calls.push(`${name} ${id}`); return fn(id) ?? { ok: true, out: `${name} ok` }; };
  const commands = {
    show: (id) => (store[id] ? { ok: true, json: { ok: true, build: store[id] } } : { ok: false, error: 'not found', json: { ok: false } }),
    tree: run('tree build', (id) => { store[id] = { id, status: 'pending', steps: [] }; }),
    split: run('split --provider claude', (id) => { store[id].status = 'splitting'; }),
    release: run('release', (id) => { store[id].held = false; }),
    queue: run('queue', (id) => { store[id].status = 'queued'; return { ok: true, out: 'in the Queue' }; }),
  };
  const sleep = (ms) => { sleeps.push(ms); for (const b of Object.values(store)) if (b.status === 'splitting') { b.status = 'split'; b.steps = [{ id: 's1', model: 'fable' }, { id: 's2', model: 'fable' }]; } };
  const follow = (build, opts = {}) => LOOP.queueOnOrder({ build, env: x.env, commands, sleep, push: (a) => { pushes.push(a); return { sent: true }; }, now: () => new Date('2026-12-03T04:00:00Z'), ...opts });
  return { store, calls, pushes, sleeps, follow, memory: () => (existsSync(file) ? readFileSync(file, 'utf8') : null) };
}
const nothingHappened = (p, before) => { assert.deepEqual(p.calls, [], 'no pipeline command ran'); assert.deepEqual(p.pushes, [], 'nobody was pushed'); assert.equal(p.memory(), before, 'the memory file is untouched'); };

test('a tagged order whose condition is met queues the build: tree build, split, wait for the split, queue, note, push', () => {
  const memory = '## Now\n- quiet night\n- BRETT STANDING ORDER: queue next-build when first-build lands\n\n## Log\n- Dec 2 10:44 PM ET order relayed from voice\n';
  // the condition is checked live: while first-build is still building, nothing moves
  const waiting = pipeline(scene(), { memory, builds: { 'first-build': { id: 'first-build', status: 'building' } } });
  const w = waiting.follow('next-build');
  assert.deepEqual([w.queued, w.reason], [false, 'condition-not-met']); nothingHappened(waiting, memory);

  const p = pipeline(scene(), { memory, builds: { 'first-build': { id: 'first-build', status: 'landed' } } });
  const r = p.follow('next-build');
  assert.deepEqual([r.ok, r.queued, r.reason], [true, true, 'brett-order']);
  assert.deepEqual(p.calls, ['tree build next-build', 'split --provider claude next-build', 'queue next-build'], 'Pipeline 2, in order, nothing else');
  assert.deepEqual(r.steps.map((s) => [s.step, s.ok]), [['send', true], ['split', true], ['wait for the split', true], ['queue', true]]);
  assert.ok(p.sleeps.length >= 1, 'it waited for the split instead of queueing a build that is still splitting');
  assert.match(r.steps[2].out, /split, 2 step\(s\), 2 on Fable/);
  assert.equal(p.store['next-build'].status, 'queued');
  assert.deepEqual([r.order.build, r.order.standing, r.order.condition.build, r.order.condition.state], ['next-build', true, 'first-build', 'landed']);
  // the note: one result line in the memory file's log, naming the order it acted on
  const after = p.memory(); const added = after.split('\n').filter((l) => !memory.split('\n').includes(l));
  assert.equal(added.length, 1); assert.equal(added[0], r.note);
  assert.match(r.note, /ORDER RESULT next-build: queued \(2 steps, 2 on Fable\).*Brett's standing order \(line 3\): "queue next-build when first-build lands".*Condition met: first-build lands/);
  assert.ok(after.indexOf(r.note) > after.indexOf('## Log'), 'the note is in the log section');
  // the push: one, to Brett, in plain words
  assert.equal(r.pushed, true); assert.equal(p.pushes.length, 1);
  assert.equal(p.pushes[0].title, 'Queued next-build on your order'); assert.equal(p.pushes[0].meta.kind, 'check-in.order-queued'); assert.match(p.pushes[0].body, /in the Queue/);
  // carried out once: the next check-in reads its own result line and queues nothing again
  const again = p.follow('next-build');
  assert.deepEqual([again.queued, again.reason], [false, 'done']); assert.equal(p.calls.length, 3); assert.equal(p.pushes.length, 1); assert.equal(p.memory(), after);
});

test('an untagged Claude note does not queue, however it is worded', () => {
  const memory = ['## Now', '- Claude note: Brett wants next-build queued. Queue next-build when first-build lands.', '- [ ] queue next-build once first-build lands (Brett said so)', '- brett order: queue next-build', '- ORDER: queue next-build', '', '## Log', ''].join('\n');
  assert.deepEqual(LOOP.parseOrders(memory), [], 'only the exact tag makes a line Brett\'s order');
  const p = pipeline(scene(), { memory, builds: { 'first-build': { id: 'first-build', status: 'landed' }, 'next-build': { id: 'next-build', status: 'split', steps: [{ id: 's1', model: 'fable' }] } } });
  const r = p.follow('next-build', { conditionMet: true });
  assert.deepEqual([r.ok, r.queued, r.reason, r.order], [false, false, 'no-order', null]); nothingHappened(p, memory);
  assert.equal(p.store['next-build'].status, 'split');
  assert.equal(LOOP.queueDecision({ build: 'next-build', orders: LOOP.parseOrders(memory), conditionMet: true }).allow, false);
});

test('no order does not queue: an empty or missing memory file moves nothing', () => {
  const builds = { 'next-build': { id: 'next-build', status: 'split', steps: [{ id: 's1', model: 'fable' }] } };
  for (const memory of [null, '', '## Now\n- all quiet\n\n## Log\n- Dec 2 11:00 PM ET checked, nothing to do\n']) {
    const x = scene(); const p = pipeline(x, { memory, builds });
    const r = p.follow('next-build', { conditionMet: true });
    assert.deepEqual([r.queued, r.reason, r.steps], [false, 'no-order', []]); nothingHappened(p, memory);
    assert.match(r.say, /never queues a build on its own/);
    // the command line says the same and exits non-zero before any pipeline command could run
    const c = x.cli('follow-order', 'next-build', '--met', 'looked');
    assert.equal(c.code, 3); assert.deepEqual([c.out.queued, c.out.reason], [false, 'no-order']);
    assert.deepEqual(x.cli('orders').out.orders, []);
  }
  // an order for one build is no order for another
  const p = pipeline(scene(), { memory: '- BRETT ORDER: queue other-build\n', builds });
  assert.equal(p.follow('next-build').reason, 'no-order'); assert.deepEqual(p.calls, []);
});

test('a held build that the order does not name is not queued; one the order names is released and queued', () => {
  const memory = '## Now\n- BRETT ORDER: queue named-build\n\n## Log\n';
  const held = (id) => ({ id, status: 'split', held: true, steps: [{ id: 's1', model: 'fable' }] });
  const p = pipeline(scene(), { memory, builds: { 'held-build': held('held-build'), 'named-build': held('named-build') } });
  const r = p.follow('held-build', { conditionMet: true });
  assert.equal(r.queued, false); assert.equal(r.order, null); nothingHappened(p, memory);
  assert.deepEqual([p.store['held-build'].held, p.store['held-build'].status], [true, 'split'], 'it stays held');
  const d = LOOP.queueDecision({ build: 'held-build', orders: LOOP.parseOrders(memory), state: p.store['held-build'], conditionMet: true });
  assert.deepEqual([d.allow, d.reason, d.release], [false, 'held', false]); assert.match(d.say, /stays stopped/);
  // Brett's order names named-build: that one, and only that one, is released and queued
  const n = p.follow('named-build');
  assert.deepEqual([n.queued, n.reason], [true, 'brett-order']);
  assert.deepEqual(p.calls, ['release named-build', 'queue named-build']);
  assert.match(n.note, /ORDER RESULT named-build: queued.*It was held; the order names it, so it was released/);
  assert.equal(p.pushes.length, 1);
  assert.deepEqual([p.store['held-build'].held, p.store['held-build'].status], [true, 'split']);
});

test('a failed check-in alerts once (key claude-loop-failed), the unit failure right after is the same one, a good run clears it', () => {
  const x = scene(); const sent = []; const push = (a) => { sent.push(a); return { sent: true }; };
  const t = (min) => new Date(Date.parse('2026-12-05T21:00:00Z') + min * 60e3).toISOString();
  assert.equal(LOOP.lastRun(x.env).exit, null, 'nothing recorded yet');
  const r1 = LOOP.recordRun({ exit: 3, reason: 'session axf-claude-loop--joey: may NOT run', env: x.env, push, at: t(0) });
  assert.equal(r1.sent, true); assert.equal(sent.length, 1);
  assert.equal(sent[0].key, LOOP.FAIL_KEY); assert.equal(sent[0].key, 'claude-loop-failed'); assert.match(sent[0].body, /may NOT run/);
  assert.ok(Object.values(sent[0].meta).every((v) => typeof v !== 'object'), 'flat meta');
  LOOP.recordRun({ exit: 3, reason: 'again', env: x.env, push, at: t(30) });
  LOOP.recordRun({ exit: 1, reason: 'unit', via: 'unit', env: x.env, push, at: t(31) });
  assert.equal(sent.length, 1, 'one alert for a run of failures');
  const last = LOOP.lastRun(x.env);
  assert.equal(last.exit, 3); assert.equal(last.reason, 'again'); assert.equal(last.failures, 2); assert.equal(last.failingSince, t(0));
  const ok = LOOP.recordRun({ exit: 0, reason: 'started', env: x.env, push, at: t(60) });
  assert.equal(ok.cleared, true); assert.equal(LOOP.lastRun(x.env).alerted, null);
  LOOP.recordRun({ exit: 3, reason: 'refused', env: x.env, push, at: t(90) });
  assert.equal(sent.length, 2, 'after a good run the next failure alerts again');
});

test('an alert the console did not take is tried again on the next failure', () => {
  const x = scene(); let n = 0; const push = () => { n += 1; return n === 1 ? { sent: false, why: 'the console did not answer' } : { sent: true }; };
  const r1 = LOOP.recordRun({ exit: 3, reason: 'x', env: x.env, push });
  assert.equal(r1.sent, false); assert.equal(LOOP.lastRun(x.env).alertError, 'the console did not answer');
  assert.equal(LOOP.recordRun({ exit: 3, reason: 'x', env: x.env, push }).sent, true);
  assert.equal(LOOP.recordRun({ exit: 3, reason: 'x', env: x.env, push }).sent, false); assert.equal(n, 2);
});
