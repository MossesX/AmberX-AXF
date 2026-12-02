// node --test deploy/lander/test/fix-alive.test.mjs — the lander checks, on every pass, that each fix build's session is
// alive in tmux (Dec 1 2026): a dead one is marked ended and started again once; it never counts as busy and a live one
// never gets a second session. Real git (a bare origin), a fake GitHub, an in-memory store, a fake tmux binary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sh, repo, github, check, clock, base, one, byId, fixSessionFake } from './helpers.mjs';

const { tick } = await import('../run.mjs');
const { memoryStore } = await import('../store.mjs');
const L = await import('../lander-core.mjs');
const FS = await import('../fix-session.mjs');

const headOf = (r, br) => sh(r.work, 'rev-parse', `origin/${br}`);
/** A fake tmux: `list-sessions` prints the names in a file; mode `down` = no server, `broken` = an error nobody knows. */
function fakeTmux() {
  const dir = mkdtempSync(join(tmpdir(), 'axf-faketmux-'));
  const list = join(dir, 'sessions'); const mode = join(dir, 'mode'); const bin = join(dir, 'tmux');
  writeFileSync(list, ''); writeFileSync(mode, 'up');
  writeFileSync(bin, `#!/bin/sh\ncase "$(cat ${mode})" in\n  down) echo "no server running on /tmp/tmux-0/default" >&2; exit 1;;\n  broken) echo "tmux: unknown failure" >&2; exit 2;;\nesac\n[ "$1" = list-sessions ] && cat ${list}\nexit 0\n`);
  chmodSync(bin, 0o755);
  return { bin, set: (names) => writeFileSync(list, names.map((n) => `${n}\n`).join('')), mode: (m) => writeFileSync(mode, m) };
}
/** Build `b` red on its head; the fix session starts (record: building) and stays out unless `finish`. */
function scene() {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' } });
  const red = new Set([headOf(r, 'claude/b')]);
  const gh = github(r, (head) => [check('tests', red.has(head) ? 'failure' : 'success', { id: 7 }), check('lint', 'success', { id: 8 })]); gh.logs[7] = 'FAIL tests';
  const now = clock(); const store = memoryStore([one('b', 'claude/b')], { now });
  const tmux = fakeTmux();
  const jobs = [];
  const fake = fixSessionFake(r, store, { finish: false, files: () => ({ 'fix.txt': `try ${jobs.length}\n` }) });
  let finish = false;
  const fixPr = (job) => {
    jobs.push(job.n);
    const f = store.list.find((q) => q.id === job.fix.id); f.status = 'building'; f.steps[0].status = 'building'; // the hand-build hook: the session runs
    const out = fake(job);
    tmux.set([out.session]);
    if (finish) fake.finish(job.fix.id);
    return out;
  };
  const opts = base(r, gh, store, now, { fixPr, fixAlive: FS.defaultFixAlive(r.s, { env: { ...process.env, AXF_TMUX: tmux.bin } }) });
  return { r, gh, now, store, tmux, jobs, opts, done: () => { finish = true; } };
}

test('fixSessionIn: the recorded session, or any session of the fix build, counts; nothing else does', () => {
  assert.equal(FS.fixSessionIn(['axf-fix-b-1--joey', 'main'], 'axf-fix-b-1--joey', 'fix-b-1'), true);
  assert.equal(FS.fixSessionIn(['axf-fix-b-1--rachel'], 'axf-fix-b-1--joey', 'fix-b-1'), true, 'another agent on the same fix build is still its session');
  assert.equal(FS.fixSessionIn(['axf-fix-b-10--joey', 'axf-fix-b--joey'], 'axf-fix-b-1--joey', 'fix-b-1'), false, 'a longer or shorter id is another build');
  assert.equal(FS.fixSessionIn([], 'axf-fix-b-1--joey', 'fix-b-1'), false); assert.equal(FS.fixSessionIn(['x'], '', ''), false);
});

test('a live fix session is busy and is never given a second session, pass after pass', async () => {
  const x = scene();
  await tick(x.opts);
  assert.equal(x.jobs.length, 1); assert.equal(byId(x.store, 'fix-b-1').status, 'building');
  for (let i = 0; i < 4; i++) { x.now.add(10); const out = await tick(x.opts); assert.match(out.waiting, /fix attempt 1 \(fix-b-1, axf-fix-b-1--joey\) works on fix\/b-1/); }
  assert.equal(x.jobs.length, 1, 'one session only'); assert.equal(byId(x.store, 'b').failure.fix.dead, undefined);
});

test('a dead fix session is marked ended, never counts as busy, and is started again once, at once', async () => {
  const x = scene();
  await tick(x.opts);
  assert.equal(x.jobs.length, 1);
  // inside the launch grace a missing session is not called dead (tmux may not list it yet)
  x.tmux.set([]);
  let out = await tick(x.opts);
  assert.equal(x.jobs.length, 1); assert.match(out.waiting, /works on/);
  x.now.add(5);
  out = await tick(x.opts);
  const b = byId(x.store, 'b'); const fix = byId(x.store, 'fix-b-1');
  assert.equal(x.jobs.length, 2, 'started again in the same pass, without waiting for the backoff');
  assert.equal(b.failure.fix.dead, 1); assert.equal(b.failure.fix.launches, 2); assert.equal(b.failure.fix.session, 'axf-fix-b-1--joey');
  assert.ok(fix.notes.some((n) => /is gone from tmux: marked ended/.test(n.text)), 'the fix build says its session ended');
  assert.ok(fix.statusLog.some((l) => l.status === 'failed'), 'marked ended in its status log'); assert.equal(fix.status, 'building', 'and running again');
  assert.ok(out.actions.some((a) => /is gone from tmux; marked ended, started again now/.test(a)));
  assert.doesNotMatch(out.actions.join('\n'), /works on/);
  assert.equal(byId(x.store, 'b').fixPrs.length, 1, 'the same attempt, never a new one');
  // alive again: busy, no duplicate
  x.now.add(5); out = await tick(x.opts);
  assert.equal(x.jobs.length, 2); assert.match(out.waiting, /works on/);
});

test('a session that dies a second time waits for the backoff: once at once, never a hot loop', async () => {
  const x = scene();
  await tick(x.opts);
  x.now.add(5); x.tmux.set([]); await tick(x.opts);
  assert.equal(x.jobs.length, 2);
  x.now.add(3); x.tmux.set([]); // past the launch grace (2 min), inside the backoff of the second launch (4 min)
  let out = await tick(x.opts);
  assert.equal(x.jobs.length, 2, 'not started a third time at once'); assert.equal(byId(x.store, 'b').failure.fix.dead, 2);
  assert.equal(byId(x.store, 'fix-b-1').status, 'failed'); assert.match(out.waiting, /fix attempt 1 is started again at .* \(backoff\)/);
  x.now.add(0.5); out = await tick(x.opts);
  assert.equal(x.jobs.length, 2, 'and not marked again while it waits'); assert.equal(byId(x.store, 'b').failure.fix.dead, 2);
  x.now.add(L.backoffMinutes(2) + 1); x.done();
  await tick(x.opts);
  assert.equal(x.jobs.length, 3, 'started again after the backoff');
});

test('the record says ended but tmux still has a session of the fix build: no duplicate is started', async () => {
  const x = scene();
  await tick(x.opts);
  // the fix build's record lost its session (a crash report, a hand edit), and its backoff is over; the session lives on
  const b = byId(x.store, 'b'); b.failure.fix.session = ''; b.failure.notBefore = ''; byId(x.store, 'fix-b-1').status = 'failed';
  x.tmux.set(['axf-fix-b-1--rachel']);
  x.now.add(30);
  const out = await tick(x.opts);
  assert.equal(x.jobs.length, 1); assert.match(out.waiting, /has a live session in tmux: no second one is started/);
});

test('tmux down means every session is gone; tmux that cannot answer concludes nothing', async () => {
  const x = scene();
  await tick(x.opts);
  x.now.add(5); x.tmux.mode('broken');
  let out = await tick(x.opts);
  assert.equal(x.jobs.length, 1); assert.match(out.waiting, /works on/, 'no answer from tmux: the record stands');
  x.tmux.mode('down');
  out = await tick(x.opts);
  assert.equal(x.jobs.length, 2, 'no tmux server: the session is dead, started again'); assert.equal(byId(x.store, 'b').failure.fix.dead, 1);
});
