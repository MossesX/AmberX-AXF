// node --test deploy/lander/test/fix-rule.test.mjs — fix-rule@1 (Tighten Up Watchdog review, Dec 7 2026): a fix gets
// one try. One fail: the build stops, the line is held and the phone is told. And the build merged with its fix goes
// through CI before it lands: nothing merges first and is tested after.
// Real git (a bare origin), a fake GitHub, an in-memory builds store, a faked fix session and a faked phone.
// (The red fix PR, the archived fix build and the fix session on the PR branch are in fix-pr.test.mjs and repair.test.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sh, repo, github, check, clock, onMain, base, one, byId, fixSessionFake } from './helpers.mjs';

const RUN = await import('../run.mjs');
const { tick, FIX_TRIES, FIX_STOPPED, isFixStop, lineStopper, fixFailedAlert, defaultPing } = RUN;
const { memoryStore } = await import('../store.mjs');
const L = await import('../lander-core.mjs');
const G = await import('../git.mjs');
const ALERT = await import('../fix-merge-alert.mjs');
const STALL = await import('../../watchdog/lander-stall.mjs');

const headOf = (r, br) => sh(r.work, 'rev-parse', `origin/${br}`);
const has = (r, head, f) => sh(r.work, 'ls-tree', '-r', '--name-only', head).split('\n').includes(f);
async function run(opts, now, done, { max = 14, step = 2 } = {}) {
  const outs = [];
  for (let i = 0; i < max && !done(); i++) { outs.push(await tick(opts)); now.add(step); }
  return outs;
}
const phone = (answer = () => ({ sent: true })) => { const sent = []; const fn = async (a) => { sent.push(a); return answer(sent.length); }; fn.sent = sent; return fn; };
const stopNote = (r) => G.readJson(join(r.s.dataDir, 'fix-rule.json'), {});

/**
 * Build `b` (red on its own head) and build `c` behind it. The fix PR is green on its own run. `onTop(n)` says what CI
 * answers on the head that holds both the build and fix attempt n (the build merged with its fix).
 */
function scene({ onTop = () => 'green', more = {} } = {}) {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' }, 'claude/c': { 'c.txt': 'c\n' } });
  const first = headOf(r, 'claude/b');
  const attemptOn = (head) => { try { return Number(/attempt (\d+)/.exec(sh(r.work, 'show', `${head}:fix.txt`))?.[1]) || 0; } catch { return 0; } };
  const ci = (head) => {
    if (head === first) return [check('tests', 'failure', { id: 7 }), check('lint', 'success', { id: 8 })];
    const n = attemptOn(head);
    if (n && has(r, head, 'b.txt')) {
      const a = onTop(n);
      if (Array.isArray(a)) return a;
      return [check('tests', 'success', { id: 7 }), check('lint', a === 'green' ? 'success' : 'failure', { id: 8 })];
    }
    return [check('tests', 'success', { id: 7 }), check('lint', 'success', { id: 8 })];
  };
  const gh = github(r, ci); gh.logs[7] = 'FAIL tests: expected 1, got 2'; gh.logs[8] = 'FAIL lint: unused variable';
  const now = clock();
  const store = memoryStore([one('b', 'claude/b', { completedAt: '2026-11-19T11:00:00.000Z' }), one('c', 'claude/c', { completedAt: '2026-11-19T11:30:00.000Z' })], { now });
  const fixPr = fixSessionFake(r, store, { files: (job) => ({ 'fix.txt': `attempt ${job.n}\n` }) });
  const ping = phone(); const said = [];
  const opts = base(r, gh, store, now, { fixPr, ping, say: (ev, text) => said.push([ev, text]), ...more });
  return { r, gh, now, store, fixPr, ping, said, opts, first };
}

// ------------------------------------------------------------------ the rule's own words

test('a fix gets one try, and the stop is told apart by how `failure.stopped` starts', () => {
  assert.equal(FIX_TRIES, 1);
  assert.equal(FIX_STOPPED, 'the fix failed (one try)');
  const stopped = (text, extra = {}) => ({ id: 'x', status: 'failed', failure: { kind: 'ci-red', retry: 'hold', needsBrett: true, stopped: text }, ...extra });
  assert.ok(isFixStop(stopped(`${FIX_STOPPED}: fix attempt 1 (fix-x-1, PR #2) did not land`)));
  assert.ok(isFixStop(stopped(`${FIX_STOPPED}: 1 fix session did not get it through`)));
  assert.ok(!isFixStop(stopped('attempt 5 of 5')), 'the attempt ceiling is not a failed fix');
  assert.ok(!isFixStop(stopped('the PR was closed without merging')));
  assert.ok(!isFixStop(stopped(`${FIX_STOPPED}: x`, { deleted: true })));
  assert.ok(!isFixStop({ id: 'x', status: 'archived', failure: { retry: 'hold', stopped: `${FIX_STOPPED}: x` } }), 'archived: it holds nothing');
  assert.ok(!isFixStop({ id: 'x', status: 'failed', failure: { retry: 'fix-pr', stopped: '' } }));
  assert.ok(!isFixStop(null));
  const line = [{ id: 'a', status: 'build-complete' }, stopped('attempt 5 of 5', { id: 'p' }), stopped(`${FIX_STOPPED}: y`, { id: 'q' })];
  assert.equal(lineStopper(line).id, 'q'); assert.equal(lineStopper(line.slice(0, 2)), null); assert.equal(lineStopper(undefined), null);
});

test('the phone alert says what broke and what was done, under the lander\'s declared alert type, one key per stop', () => {
  const a = fixFailedAlert({ build: { id: 'skins', title: 'Skins for the console' }, why: 'CI is red on abc123def (tests).', attempt: 1, pr: 1068, fixBuild: 'fix-skins-1', at: '2026-12-08T21:45:41.000Z' });
  assert.equal(a.source, ALERT.ALERT_SOURCE); assert.equal(a.severity, 'error'); assert.equal(a.link, 'row:skins');
  assert.ok(a.key.startsWith(ALERT.KEY_PREFIX), 'the notify registry routes this key prefix to the phone');
  assert.equal(a.key, `${ALERT.KEY_PREFIX}skins:fix-failed:20261208214541`);
  assert.equal(a.title, 'Fix failed, the line is held: Skins for the console');
  assert.match(a.body, /^What broke: fix attempt 1 \(fix-skins-1, PR #1068\) did not get it through\. CI is red on abc123def \(tests\)\.\nWhat was done: the build is stopped \(a fix gets one try, no second one goes out\) and the line is held: nothing else lands until it is re-sent or archived; an emergency build still lands\. Start it again: node deploy\/lander\/run\.mjs retry skins$/);
  assert.deepEqual(a.meta, { kind: ALERT.NOTIFY_TYPE, build: 'skins', target: 'row:skins', status: 'failed', stopped: FIX_STOPPED, attempt: 1, fixBuild: 'fix-skins-1' });
  const s = fixFailedAlert({ build: 'b', at: '2026-12-08T21:45:41.000Z' });
  assert.equal(s.title, 'Fix failed, the line is held: b'); assert.match(s.body, /^What broke: its fix session did not get it through\./);
  assert.notEqual(fixFailedAlert({ build: 'b', at: '2026-12-08T21:46:00.000Z' }).key, s.key, 'a later stop of the same build is its own alert');
  assert.ok(ALERT.hubPayload(a).link.startsWith('view:'), 'the console\'s alert route takes it'); assert.equal(ALERT.hubPayload(a).meta.target, 'row:skins');
});

test('defaultPing sends through the sender it is given, says why nothing was sent, and never throws', async () => {
  const s = { dataDir: '/nonexistent/lander', repo: '/nonexistent' };
  const got = [];
  assert.deepEqual(await defaultPing(s, { send: async (a) => { got.push(a); return true; } })({ key: 'k' }), { sent: true, why: '' });
  assert.deepEqual(got, [{ key: 'k' }]);
  assert.deepEqual(await defaultPing(s, { send: async () => false })({ key: 'k' }), { sent: false, why: 'the console did not take it' });
  assert.deepEqual(await defaultPing(s, { send: async () => { throw new Error('console down'); } })({ key: 'k' }), { sent: false, why: 'console down' });
  assert.deepEqual(await defaultPing(s, { env: { AXF_LANDER_NOTIFY: 'off' } })({ key: 'k' }), { sent: false, why: 'notify is off' });
});

// ------------------------------------------------------------------ CI before landing, on the build merged with its fix

test('the fix lands, then CI runs on the build merged with it and every check is read: green there, it lands; nothing merges first', async () => {
  const x = scene();
  const merges = () => x.gh.calls.filter((c) => /^PUT .*\/merge$/.test(c));
  const outs = await run(x.opts, x.now, () => byId(x.store, 'b').status === 'landed');
  const b = byId(x.store, 'b');
  assert.equal(b.status, 'landed', outs.map((o) => o.error || o.waiting).join(' | '));
  const head = b.landing.lastMerge.head;
  assert.ok(has(x.r, head, 'b.txt') && has(x.r, head, 'fix.txt'), 'what merged is the build with main (and the fix) merged in');
  assert.notEqual(head, x.first, 'never the head that was red');
  assert.equal(b.landing.lastMerge.verdict, 'fixed-by-pr'); assert.deepEqual(b.landing.lastMerge.checks, []);
  assert.deepEqual(merges(), ['PUT /pulls/2/merge', 'PUT /pulls/1/merge'], 'the fix PR, then the build: each merged once, after its CI');
  assert.ok(outs.some((o) => o.actions.some((a) => /^CI green on [0-9a-f]{9}, build rules pass$/.test(a))), 'the whole run was read on the merged head');
  assert.equal(b.landing.afterFix, undefined, 'no merge-first record'); assert.ok(!b.notes.some((n) => /smoke/i.test(n.text)), 'and no smoke test after the merge');
  assert.equal(x.ping.sent.length, 0); assert.ok(!existsSync(join(x.r.s.dataDir, 'fix-rule.json')), 'nothing stopped: nothing noted');
});

test('CI is red on the build merged with its fix (a check that was green before): not merged; the build stops, the line is held, the phone is told once', async () => {
  const x = scene({ onTop: () => 'lint-red' });
  const outs = await run(x.opts, x.now, () => L.isHeld(byId(x.store, 'b')));
  let b = byId(x.store, 'b');
  assert.ok(isFixStop(b), outs.map((o) => o.error || o.waiting).join(' | '));
  assert.equal(byId(x.store, 'fix-b-1').status, 'landed', 'the fix itself landed');
  assert.ok(onMain(x.r, 'fix.txt') && !onMain(x.r, 'b.txt'), 'the build did not: red on the merged head, nothing merged');
  assert.equal(b.failure.kind, 'ci-red'); assert.equal(b.failure.retry, 'hold'); assert.equal(b.failure.needsBrett, true); assert.equal(b.failure.resume, 'fix-pr');
  assert.equal(b.failure.stopped, `${FIX_STOPPED}: CI is red on the build merged with fix attempt 1 (PR #2)`);
  assert.deepEqual(b.failure.failing, ['lint'], 'the check that is red now, though it was not the one red before');
  assert.match(b.failure.why, /^CI is red on [0-9a-f]{9} \(lint\) on top of fix PR #2$/);
  assert.deepEqual(outs.at(-1).fixStop, { build: 'b', attempt: 1 });
  assert.ok(b.notes.some((n) => /A fix gets one try: no second fix goes out, and the line is held until then\. Start it again: node deploy\/lander\/run\.mjs retry b/.test(n.text)));
  assert.equal(x.ping.sent.length, 1); assert.match(x.ping.sent[0].body, /fix attempt 1 \(fix-b-1, PR #2\) did not get it through\. CI is red on/);
  assert.equal(x.said.filter(([ev, t]) => ev === 'failed' && /^b: stopped, the fix failed \(one try\)/.test(t)).length, 1);
  const note = stopNote(x.r).b;
  assert.equal(note.attempt, 1); assert.equal(note.fixBuild, 'fix-b-1'); assert.equal(note.alert.sent, true); assert.equal(note.alert.n, 1);
  // the line is held: c waits, no second fix, nothing is sent again
  for (let i = 0; i < 5; i++) {
    x.now.add(15); const out = await tick(x.opts);
    assert.deepEqual(out.lineHeld, { build: 'b', why: b.failure.stopped }); assert.equal(out.status, 'build-complete'); assert.equal(out.build, 'c');
    assert.ok(STALL.STOPPED.some((re) => re.test(out.waiting)) , 'the watchdog\'s lander-stall rule reads the line as a build that already stopped for Brett: no stall alert on top');
    assert.match(out.waiting, /^the line is held: b stopped, needs Brett \(the fix failed \(one try\): CI is red on the build merged with fix attempt 1 \(PR #2\)\)\. Nothing lands until it is re-sent \(node deploy\/lander\/run\.mjs retry b\) or archived; an emergency build still lands$/);
  }
  assert.equal(byId(x.store, 'c').status, 'build-complete'); assert.ok(!onMain(x.r, 'c.txt'));
  assert.equal(x.fixPr.jobs.length, 1, 'no second fix'); assert.equal(byId(x.store, 'b').fixPrs.length, 1); assert.equal(x.ping.sent.length, 1);
  assert.ok(!x.gh.calls.some((c) => /rerun-failed-jobs/.test(c)), 'and no re-run of the red run');
});

test('re-sent by Brett after that stop: the new landing run has its own one try (fix attempt 2), and the line moves again', async () => {
  // red on the build merged with fix 1; green once fix 2 is in as well
  const x = scene({ onTop: (n) => (n >= 2 ? 'green' : 'lint-red') });
  await run(x.opts, x.now, () => L.isHeld(byId(x.store, 'b')));
  assert.ok(isFixStop(byId(x.store, 'b')));
  x.store.write('b', L.releaseHold(byId(x.store, 'b'), { at: x.now(), by: 'brett' }));
  const outs = await run(x.opts, x.now, () => ['b', 'c'].every((id) => byId(x.store, id).status === 'landed'), { max: 24, step: 3 });
  const b = byId(x.store, 'b');
  assert.equal(b.status, 'landed', outs.map((o) => o.error || o.waiting).join(' | '));
  assert.deepEqual(b.fixPrs.map((l) => [l.attempt, l.state]), [[1, 'fix-landed'], [2, 'fix-landed']]);
  assert.deepEqual(x.fixPr.jobs.map((j) => j.n), [1, 2]);
  assert.equal(byId(x.store, 'c').status, 'landed'); assert.ok(onMain(x.r, 'b.txt') && onMain(x.r, 'c.txt'));
  assert.ok(outs.every((o) => !o.lineHeld), 'the line was free from the re-send on');
  assert.equal(x.ping.sent.length, 1, 'one alert, for the one stop');
});

test('re-sent, and the second try fails too: it stops again, with its own alert; never a third fix by itself', async () => {
  const x = scene({ onTop: () => 'lint-red' });
  await run(x.opts, x.now, () => L.isHeld(byId(x.store, 'b')));
  x.now.add(5); x.store.write('b', L.releaseHold(byId(x.store, 'b'), { at: x.now(), by: 'brett' }));
  const outs = await run(x.opts, x.now, () => L.isHeld(byId(x.store, 'b')), { max: 24, step: 3 });
  const b = byId(x.store, 'b');
  assert.ok(isFixStop(b), outs.map((o) => o.error || o.waiting).join(' | '));
  assert.equal(b.failure.stopped, `${FIX_STOPPED}: CI is red on the build merged with fix attempt 2 (PR #${b.fixPrs[1].pr})`);
  assert.deepEqual(x.fixPr.jobs.map((j) => j.n), [1, 2]);
  assert.equal(x.ping.sent.length, 2); assert.notEqual(x.ping.sent[0].key, x.ping.sent[1].key); assert.equal(stopNote(x.r).b.attempt, 2);
  for (let i = 0; i < 4; i++) { x.now.add(30); await tick(x.opts); }
  assert.equal(x.fixPr.jobs.length, 2); assert.equal(x.ping.sent.length, 2);
});

// ------------------------------------------------------------------ hold the line

test('the held line lets an emergency build through, and nothing else; archiving the stopped build frees it', async () => {
  const x = scene({ onTop: () => 'lint-red' });
  await run(x.opts, x.now, () => L.isHeld(byId(x.store, 'b')));
  // an emergency build arrives (only Brett sends one): it lands, at the front
  sh(x.r.work, 'checkout', '-q', '-B', 'claude/e', 'origin/main'); sh(x.r.work, 'commit', '-q', '--allow-empty', '-m', 'e');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(x.r.work, 'e.txt'), 'e\n'); sh(x.r.work, 'add', '-A'); sh(x.r.work, 'commit', '-q', '-m', 'e work'); sh(x.r.work, 'push', '-q', 'origin', 'HEAD:claude/e'); sh(x.r.work, 'checkout', '-q', '--detach', 'origin/main');
  x.store.list.push(one('e', 'claude/e', { completedAt: x.now(), statusAt: x.now(), emergency: { at: x.now(), by: 'brett' } }));
  const outs = await run(x.opts, x.now, () => byId(x.store, 'e').status === 'landed', { max: 6 });
  assert.equal(byId(x.store, 'e').status, 'landed', outs.map((o) => o.error || o.waiting).join(' | '));
  assert.ok(onMain(x.r, 'e.txt')); assert.ok(outs.every((o) => !o.lineHeld), 'the emergency build is not held');
  // with it landed the line is held again for everything else
  let out = await tick(x.opts); x.now.add(2);
  assert.equal(out.lineHeld.build, 'b'); assert.equal(byId(x.store, 'c').status, 'build-complete');
  // Brett archives the stopped build: nothing holds the line any more
  const b = byId(x.store, 'b'); b.status = 'archived'; b.archivedFrom = 'failed';
  const after = await run(x.opts, x.now, () => byId(x.store, 'c').status === 'landed', { max: 6 });
  assert.equal(byId(x.store, 'c').status, 'landed', after.map((o) => o.error || o.waiting).join(' | '));
  assert.ok(after.every((o) => !o.lineHeld));
});

test('a build that stopped for another reason (its PR was closed) does not hold the line', async () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' }, 'claude/c': { 'c.txt': 'c\n' } });
  let state = 'running'; const gh = github(r, () => state); const now = clock(); const ping = phone();
  const store = memoryStore([one('b', 'claude/b', { completedAt: '2026-11-19T11:00:00.000Z' }), one('c', 'claude/c', { completedAt: '2026-11-19T11:30:00.000Z' })], { now });
  const opts = base(r, gh, store, now, { ping });
  await tick(opts); now.add(1);
  gh.prs.get(1).state = 'closed'; state = 'success';
  const outs = await run(opts, now, () => byId(store, 'c').status === 'landed', { max: 8 });
  assert.ok(L.isHeld(byId(store, 'b'))); assert.ok(!isFixStop(byId(store, 'b')));
  assert.equal(byId(store, 'c').status, 'landed', 'the line moves on past it');
  assert.ok(outs.every((o) => !o.lineHeld)); assert.equal(ping.sent.length, 0, 'and it is no fix-rule alert');
});

// ------------------------------------------------------------------ ping the phone

test('an alert the console did not take is sent again on the next ticks, a few times, then left; once taken it is never sent twice', async () => {
  let up = false;
  const ping = phone(() => (up ? { sent: true } : { sent: false, why: 'the console did not take it' }));
  const x = scene({ onTop: () => 'lint-red', more: { ping } });
  const outs = await run(x.opts, x.now, () => L.isHeld(byId(x.store, 'b')));
  assert.equal(ping.sent.length, 1);
  assert.ok(outs.at(-1).actions.includes('b: phone alert not sent (the console did not take it): again on the next tick'));
  assert.equal(stopNote(x.r).b.alert.sent, false);
  let out = await tick(x.opts); x.now.add(1);
  assert.equal(ping.sent.length, 2, 'sent again while the line is held'); assert.equal(ping.sent[1].key, ping.sent[0].key, 'the same alert, the same key');
  up = true; out = await tick(x.opts); x.now.add(1);
  assert.equal(ping.sent.length, 3); assert.ok(out.actions.includes('b: phone alert sent')); assert.equal(stopNote(x.r).b.alert.sent, true);
  for (let i = 0; i < 4; i++) { await tick(x.opts); x.now.add(1); }
  assert.equal(ping.sent.length, 3, 'taken: never sent twice');
  // a console that never answers: five tries in all, then the lander stops trying (the systems check still shows the build)
  const never = phone(() => ({ sent: false, why: 'down' }));
  const y = scene({ onTop: () => 'lint-red', more: { ping: never } });
  await run(y.opts, y.now, () => L.isHeld(byId(y.store, 'b')));
  for (let i = 0; i < 10; i++) { await tick(y.opts); y.now.add(1); }
  assert.equal(never.sent.length, 5); assert.equal(stopNote(y.r).b.alert.n, 5);
});

test('with no phone wired (a test run, ping: null) the stop and the hold still happen, and the tick says no alert went out', async () => {
  const x = scene({ onTop: () => 'lint-red', more: { ping: null } });
  const outs = await run(x.opts, x.now, () => L.isHeld(byId(x.store, 'b')));
  assert.ok(isFixStop(byId(x.store, 'b')));
  assert.ok(outs.at(-1).actions.some((a) => /^b: phone alert not sent \(no phone alert is wired\)/.test(a)));
  assert.equal((await tick(x.opts)).lineHeld.build, 'b');
});

// ------------------------------------------------------------------ a chain opened before the rule

test('a build still waiting on a fix chain from before the rule (its last fix PR red, the next attempt due): it stops instead of opening attempt 2', async () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' } });
  const head = headOf(r, 'claude/b');
  const gh = github(r, () => [check('tests', 'failure', { id: 7 })]); const now = clock(); const ping = phone();
  const store = memoryStore([one('b', 'claude/b', {
    status: 'failed', statusAt: '2026-11-19T11:00:00.000Z',
    failure: { kind: 'ci-red', status: 'running-ci', why: 'CI is red', head, pr: 0, at: '2026-11-19T11:00:00.000Z', attempt: 1, retry: 'fix-pr', notBefore: '2026-11-19T11:10:00.000Z', failing: ['tests'] },
    fixPrs: [{ build: 'fix-b-1', pr: 2, branch: 'fix/b-1', attempt: 1, state: 'ci-red', at: '2026-11-19T11:05:00.000Z' }],
  }), { id: 'fix-b-1', title: 'Fix b 1', status: 'archived', archivedFrom: 'failed', fixFor: { build: 'b', attempt: 1 }, steps: [] }], { now });
  const fixPr = fixSessionFake(r, store);
  const out = await tick(base(r, gh, store, now, { fixPr, ping }));
  const b = byId(store, 'b');
  assert.ok(isFixStop(b), out.error || out.waiting);
  assert.equal(b.failure.stopped, `${FIX_STOPPED}: fix attempt 1 (fix-b-1, PR #2) did not land`);
  assert.equal(fixPr.jobs.length, 0, 'attempt 2 never goes out'); assert.equal(b.fixPrs.length, 1); assert.equal(ping.sent.length, 1);
  assert.equal(sh(r.work, 'ls-remote', 'origin', 'refs/heads/fix/b-2'), '', 'no branch was cut for it');
});

test('a dry run stops nothing, notes nothing and tells no phone', async () => {
  // CI still runs on the build merged with its fix; then it goes red, and only a dry run looks
  let red = false;
  const x = scene({ onTop: () => (red ? 'lint-red' : [check('tests', 'success', { id: 7 }), check('lint', null, { id: 8 })]) });
  await run(x.opts, x.now, () => byId(x.store, 'b').status === 'running-ci' && !!byId(x.store, 'b').landing?.onFix?.head);
  for (let i = 0; i < 2; i++) { await tick(x.opts); x.now.add(1); }
  assert.equal(byId(x.store, 'b').status, 'running-ci');
  red = true;
  const before = JSON.stringify(byId(x.store, 'b'));
  // (a dry run works on a copy of the store, as `run.mjs tick --dry-run` does)
  const out = await tick({ ...x.opts, store: memoryStore(JSON.parse(JSON.stringify(x.store.list)), { now: x.now }), dry: true });
  assert.equal(JSON.stringify(byId(x.store, 'b')), before); assert.equal(out.fixStop, undefined);
  assert.equal(x.ping.sent.length, 0); assert.ok(!existsSync(join(x.r.s.dataDir, 'fix-rule.json')));
  // the real tick after it does stop
  await tick(x.opts);
  assert.ok(isFixStop(byId(x.store, 'b'))); assert.equal(x.ping.sent.length, 1);
});
