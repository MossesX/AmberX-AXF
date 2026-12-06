// node deploy/watchdog/test-lander-stall.mjs — the watchdog's lander stall rule (lander-stall@1, lander-stall.mjs).
// (CI runs it through lander-stall.test.mjs, which the `deploy/watchdog/*.test.mjs` line picks up.)
//
// The case: Dec 5 2026, X Gallery. From 8:16 PM ET the lander said "fix attempt 1 is on main, and main is not merged
// into the build yet: CI runs on the merged head only" every minute; the build kept the active place and nothing
// noticed. The pure rule first, then the runner on a plain JSON store, a lander log in a temp folder and the alert sink.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from './lander-stall.mjs';
import * as L2 from './layer2.mjs';

const BUILD = 'x-gallery-photo-video-gallery-app-2';
const LINE = 'fix attempt 1 is on main, and main is not merged into the build yet: CI runs on the merged head only';
const HEAD = '60d0a8f2b'.padEnd(40, '0'); const T0 = Date.parse('2026-12-06T01:16:00.000Z'); // 8:16 PM ET, Dec 5
const at = (i) => new Date(T0 + i * 60000).toISOString();
const passes = (k, more = {}, from = 0) => Array.from({ length: k }, (_, i) => ({ at: at(from + i), line: LINE, status: 'running-ci', pr: '1105', head: HEAD, ...more }));

test('the same line n passes in a row with no change of head, PR or status is a stall', () => {
  assert.equal(S.detectStall(passes(4)), null, '4 passes: not yet');
  const s = S.detectStall(passes(5));
  assert.deepEqual([s.line, s.passes, s.since, s.lastSeenAt, s.status, s.pr, s.head], [LINE, 5, at(0), at(4), 'running-ci', '1105', HEAD]);
  assert.equal(S.detectStall(passes(12)).passes, 12, 'it keeps counting');
  assert.equal(S.detectStall(passes(3), { n: 3 }).passes, 3, 'n is a setting');
  assert.equal(S.detectStall([]), null); assert.equal(S.detectStall(null), null);
});

test('a change in between resets the count: another line, a new head, another PR, another status', () => {
  const mid = (change) => [...passes(3), { ...passes(1, {}, 3)[0], ...change }, ...passes(3, {}, 4)];
  assert.equal(S.detectStall(mid({ line: 'main merged into PR #1105 (60d0a8f2b)' })), null, 'another line in between');
  // the line came back with something changed underneath it: the lander did do something
  assert.equal(S.detectStall([...passes(3), ...passes(3, { head: 'a'.repeat(40) }, 3)]), null, 'a new head');
  assert.equal(S.detectStall([...passes(3), ...passes(3, { pr: '1106' }, 3)]), null, 'another PR');
  assert.equal(S.detectStall([...passes(3), ...passes(3, { status: 'failed' }, 3)]), null, 'another status');
  // and the count starts at the change
  const s = S.detectStall([...passes(3), ...passes(6, { head: 'a'.repeat(40) }, 3)]);
  assert.deepEqual([s.passes, s.since, s.head], [6, at(3), 'a'.repeat(40)]);
  // the last pass is what counts: a stall that ended is no stall
  assert.equal(S.detectStall([...passes(9), { at: at(9), line: 'CI is running', status: 'running-ci', pr: '1105', head: HEAD }]), null);
});

test('work under way is not a stall at n, a stopped build never is, and a cleared stall re-arms', () => {
  const ci = (k) => passes(k, { line: 'CI is running' });
  assert.equal(S.detectStall(ci(60)), null, 'an hour of CI is a CI run');
  assert.equal(S.detectStall(ci(90)).passes, 90, 'an hour and a half of the same line is a stall');
  assert.equal(S.detectStall(ci(8), { workingPasses: 8 }).passes, 8);
  assert.equal(S.limitFor('fix session 2 (axf-fix--joey) works on lander/b'), 90);
  assert.equal(S.limitFor('fix session 1 (s) waits for an account with fable (limit); the fix budget is not charged'), 90);
  assert.equal(S.detectStall(passes(500, { line: 'stopped, needs Brett (attempt 5 of 5): CI is red on abc' })), null, 'it already has its own alert');
  assert.equal(S.limitFor(LINE), 5);
  // cleared by hand at pass 7: only what came after counts
  assert.equal(S.detectStall(passes(10), { after: at(7) }), null);
  assert.deepEqual([S.detectStall(passes(13), { after: at(7) }).passes, S.detectStall(passes(13), { after: at(7) }).since], [5, at(8)]);
  // per build
  assert.deepEqual(S.detectStalls({ a: passes(5), b: passes(4), c: passes(9) }, { after: { c: at(6) } }).map((x) => [x.build, x.passes]), [['a', 5]]);
});

test('the lander\'s log is read as passes: one summary line a tick, per build, with its error', () => {
  const log = [
    `${at(0)} ${BUILD} running-ci main merged into PR #1105 (60d0a8f2b) · PR #1103: fetch failed`,
    `[lander] ${BUILD}: ${LINE}`,
    `${at(1)} ${BUILD} running-ci ${LINE}`,
    `${at(2)} - nothing to land`,
    'builds-store: refused b failed → merging-main: another build holds the active place',
    `${at(3)} other-build failed 3 commit(s) landed on main ERROR store: the builds store did not keep: status merging-main`,
    `${at(4)} ${BUILD} running-ci ${LINE}`,
  ].join('\n');
  const p = S.parsePasses(log);
  assert.deepEqual(p.map((x) => [x.at, x.build, x.status]), [[at(0), BUILD, 'running-ci'], [at(1), BUILD, 'running-ci'], [at(3), 'other-build', 'failed'], [at(4), BUILD, 'running-ci']]);
  assert.equal(p[1].line, LINE); assert.match(p[2].line, /ERROR store: /);
  assert.deepEqual(S.servicePass({ at: at(1), build: BUILD, status: 'running-ci', waiting: LINE, error: '' }), { at: at(1), build: BUILD, status: 'running-ci', line: LINE });
  assert.equal(S.servicePass({ at: at(1), build: '', waiting: 'nothing to land' }), null);
  // remembered passes keep the head they were seen with; new ones take the build's head now
  const m1 = S.mergePasses({}, p, { [BUILD]: { pr: '1105', head: HEAD } });
  const m2 = S.mergePasses(m1, [...p, { at: at(5), build: BUILD, status: 'running-ci', line: LINE }], { [BUILD]: { pr: '1105', head: 'b'.repeat(40) } });
  assert.deepEqual(m2[BUILD].map((x) => x.head), [HEAD, HEAD, HEAD, 'b'.repeat(40)]);
});

test('what the row does: open on a new stall, follow while it lasts, clear when the lander moves on', () => {
  const stall = S.detectStall(passes(5));
  const open = S.decide(null, stall, { now: at(5), build: BUILD });
  assert.equal(open.op, 'open');
  assert.deepEqual(open.row, { $axf: 'lander-stall@1', id: BUILD, build: BUILD, line: LINE, passes: 5, since: at(0), lastSeenAt: at(4), state: 'stalled', action: null, alertedAt: null, clearedBy: null, clearedAt: null });
  const acted = { ...open.row, action: 'lander-tick', alertedAt: at(5) };
  assert.equal(S.decide(acted, stall, { now: at(5), build: BUILD }).op, 'none', 'the same pass seen twice changes nothing');
  const follow = S.decide(acted, S.detectStall(passes(8)), { now: at(8), build: BUILD });
  assert.deepEqual([follow.op, follow.row.passes, follow.row.lastSeenAt, follow.row.alertedAt, follow.row.action], ['follow', 8, at(7), at(5), 'lander-tick']);
  const clear = S.decide(follow.row, null, { now: at(9), build: BUILD });
  assert.deepEqual([clear.op, clear.row.state, clear.row.clearedBy, clearedAtOf(clear)], ['clear', 'cleared', 'watchdog', at(9)]);
  assert.equal(S.decide(clear.row, null, { build: BUILD }).op, 'none');
  assert.equal(S.decide(clear.row, S.detectStall(passes(5, {}, 20)), { build: BUILD }).op, 'open', 'a stall after a cleared one is a new stall');
});
const clearedAtOf = (d) => d.row.clearedAt;

// ------------------------------------------------------------------ the runner, through the watchdog's pass

/** A watchdog in a temp folder: a plain JSON builds store, the lander's log, the rows' folder, the alert sink. */
function scene() {
  const d = mkdtempSync(join(tmpdir(), 'axf-lander-stall-'));
  const env = {
    AXF_WATCHDOG2_DIR: join(d, 'wd'), AXF_WATCHDOG2_STORE: join(d, 'store.json'), AXF_WATCHDOG2_DRY_EXEC: '1', AXF_WATCHDOG2_PROBES: '{}', AXF_WATCHDOG2_ACCOUNTS: '[]', AXF_WATCHDOG2_SWITCHES: '[]',
    AXF_WATCHDOG_NOTIFY_LOG: join(d, 'alerts.jsonl'), AXF_LANDER_LOG: join(d, 'axf-lander.log'), AXF_LANDER_STALLS_DIR: join(d, 'stalls'), AXF_LANDER_STALL_NO_GIT: '1',
    AXF_HEADLESS_DIR: join(d, 'headless'), AXF_PIPELINE_DIR: join(d, 'pipeline'),
  };
  const build = { id: BUILD, title: 'X Gallery: photo and video gallery app', flow: 'pipeline-2', status: 'running-ci', statusAt: at(0), pr: '1105', branch: `lander/${BUILD}-4`, landing: { mainPull: { head: HEAD, at: at(0) } }, steps: [], notes: [] };
  writeFileSync(env.AXF_WATCHDOG2_STORE, JSON.stringify({ builds: [build] }));
  const x = { d, env, lines: [] };
  x.say = (i, line = LINE, status = 'running-ci') => { x.lines.push(`${at(i)} ${BUILD} ${status} ${line}`, `[lander] ${BUILD}: ${line}`); writeFileSync(env.AXF_LANDER_LOG, `${x.lines.join('\n')}\n`); };
  x.store = () => JSON.parse(readFileSync(env.AXF_WATCHDOG2_STORE, 'utf8'));
  x.setBuild = (patch) => { const s = x.store(); Object.assign(s.builds[0], patch); writeFileSync(env.AXF_WATCHDOG2_STORE, JSON.stringify(s)); };
  x.row = () => { const f = join(env.AXF_LANDER_STALLS_DIR, `${BUILD}.json`); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; };
  x.alerts = () => (existsSync(env.AXF_WATCHDOG_NOTIFY_LOG) ? readFileSync(env.AXF_WATCHDOG_NOTIFY_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  /** One watchdog pass, a little after lander pass `i`. → its lander-stall actions. */
  x.run = async (i) => (await L2.run({ env, now: T0 + i * 60000 + 20000 })).actions.filter((a) => String(a.action).startsWith('lander-stall'));
  return x;
}

test('the runner: a stall is recorded, acted on and sent to the phone once; then followed, then cleared when the lander moves on', async () => {
  const x = scene();
  for (let i = 0; i < 4; i++) { x.say(i); assert.deepEqual(await x.run(i), [], `pass ${i + 1}: not a stall yet`); }
  assert.equal(x.row(), null); assert.equal(x.alerts().length, 0);

  x.say(4);
  const a = await x.run(4);
  assert.equal(a.length, 1); assert.equal(a[0].action, 'lander-stall'); assert.equal(a[0].build, BUILD);
  const row = x.row();
  assert.deepEqual(Object.keys(row), ['$axf', 'id', 'build', 'line', 'passes', 'since', 'lastSeenAt', 'state', 'action', 'alertedAt', 'clearedBy', 'clearedAt']);
  assert.deepEqual([row.build, row.line, row.passes, row.since, row.lastSeenAt, row.state, row.clearedBy, row.clearedAt], [BUILD, LINE, 5, at(0), at(4), 'stalled', null, null]);
  assert.match(row.action, /^lander-tick/, 'the action: one lander pass for the build (a dry run here)');
  assert.ok(row.alertedAt);
  const alerts = x.alerts();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].source, 'watchdog'); assert.equal(alerts[0].key, `watchdog:lander-stall:${BUILD}:${at(0)}`); assert.equal(alerts[0].severity, 'error');
  assert.match(alerts[0].title, /X Gallery/); assert.match(alerts[0].body, /5 passes in a row/); assert.match(alerts[0].body, /main is not merged into the build yet/); assert.match(alerts[0].body, /Dec 5, 8:16 PM ET/); assert.match(alerts[0].body, /no other build can start/);
  assert.match(x.store().builds[0].notes.at(-1).text, /^Watchdog: the lander is stalled on /); assert.equal(x.store().builds[0].notes.at(-1).by, 'watchdog');

  // it goes on: the row follows, nothing is sent again
  for (let i = 5; i < 8; i++) { x.say(i); assert.deepEqual(await x.run(i), []); }
  assert.deepEqual([x.row().passes, x.row().lastSeenAt, x.row().state], [8, at(7), 'stalled']);
  assert.equal(x.alerts().length, 1, 'one alert per stall');
  assert.equal(x.store().builds[0].notes.length, 1);

  // the lander merges main: another line, a new head
  x.setBuild({ landing: { mainPull: { head: 'c'.repeat(40), at: at(8) } } });
  x.say(8, 'main merged into PR #1105 (ccccccccc): main (abc123def) was not in 60d0a8f2b');
  const c = await x.run(8);
  assert.deepEqual(c.map((q) => q.action), ['lander-stall-cleared']);
  assert.deepEqual([x.row().state, x.row().clearedBy, x.row().line], ['cleared', 'watchdog', LINE]);
  assert.equal(x.alerts().length, 1);
  assert.deepEqual(readdirSync(x.env.AXF_LANDER_STALLS_DIR), [`${BUILD}.json`], 'one row per build');
});

test('the runner: a new head under the same line is no stall; a row cleared by hand re-arms and the next stall alerts again', async () => {
  const x = scene();
  // the same line, and the head moves every third pass: the lander is doing something
  for (let i = 0; i < 9; i++) { if (i % 3 === 0) x.setBuild({ landing: { mainPull: { head: String(i).repeat(40), at: at(i) } } }); x.say(i); assert.deepEqual(await x.run(i), [], `pass ${i + 1}`); }
  assert.equal(x.row(), null);
  // now it sits: passes 6, 7, 8 share a head, two more make five
  x.say(9); assert.deepEqual(await x.run(9), []);
  x.say(10); assert.deepEqual((await x.run(10)).map((q) => q.action), ['lander-stall']);
  assert.deepEqual([x.row().passes, x.row().since], [5, at(6)]);
  // someone clears it (the console's panel, the CLI, the systems check's auto fix): the same record, state cleared
  writeFileSync(join(x.env.AXF_LANDER_STALLS_DIR, `${BUILD}.json`), JSON.stringify({ ...x.row(), state: 'cleared', clearedBy: 'brett', clearedAt: at(10.5) }));
  for (let i = 11; i < 15; i++) { x.say(i); assert.deepEqual(await x.run(i), [], 'cleared: counted from the clearing on'); }
  assert.equal(x.row().state, 'cleared'); assert.equal(x.row().clearedBy, 'brett');
  x.say(15);
  assert.deepEqual((await x.run(15)).map((q) => q.action), ['lander-stall'], 'five passes after the clearing: stalled again');
  assert.deepEqual([x.row().state, x.row().passes, x.row().since, x.row().clearedBy], ['stalled', 5, at(11), null]);
  assert.equal(x.alerts().length, 2, 'a new stall, a new alert');
  assert.notEqual(x.alerts()[0].key, x.alerts()[1].key);
});

test('the runner: switched off it does nothing; a landed build\'s stall is cleared; a watchdog with no lander log named is left alone', async () => {
  const x = scene();
  L2.saveSettings({ landerStall: false }, x.env);
  for (let i = 0; i < 6; i++) x.say(i);
  assert.deepEqual(await x.run(5), []); assert.equal(x.row(), null);
  L2.saveSettings({ landerStall: true, landerStallPasses: 6 }, x.env);
  assert.deepEqual((await x.run(5)).map((q) => q.action), ['lander-stall'], 'on again, with n from the settings');
  assert.equal(x.row().passes, 6);
  x.setBuild({ status: 'landed' });
  assert.deepEqual((await x.run(6)).map((q) => q.action), ['lander-stall-cleared']);
  assert.equal(x.row().state, 'cleared');
  const { AXF_LANDER_LOG: _log, ...bare } = x.env;
  assert.deepEqual(await S.pass({ env: bare, api: { loadStore: () => x.store(), withStore: () => {} }, dir: bare.AXF_WATCHDOG2_DIR }), []);
});

test('a lander that went quiet is not judged on old passes', async () => {
  const x = scene();
  for (let i = 0; i < 6; i++) x.say(i);
  assert.deepEqual(await x.run(40), [], 'its last pass is 35 min old: whatever stopped the lander is another rule\'s catch');
  assert.equal(x.row(), null);
});
