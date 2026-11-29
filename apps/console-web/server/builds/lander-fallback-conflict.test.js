import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conflictBrief, conflictName, resolveConflict, verifyMerge, waitForSession } from './lander-fallback-conflict.js';

const BUILD = 'demo-build';
const STEP = 'claude/demo-build--s2';
const LAND = 'land/demo-build';

function sh(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '').trim() };
}

/** A repo with land/demo-build mid-merge of claude/demo-build--s2, conflicting in a.txt. */
function conflicted() {
  const dir = mkdtempSync(join(tmpdir(), 'lfc-'));
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@example.com'); sh(dir, 'config', 'user.name', 'T'); sh(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.txt'), 'base\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-qm', 'base');
  sh(dir, 'checkout', '-qb', STEP); writeFileSync(join(dir, 'a.txt'), 'step two\n'); sh(dir, 'commit', '-qam', 's2');
  sh(dir, 'checkout', '-qb', LAND, 'main'); writeFileSync(join(dir, 'a.txt'), 'step one\n'); sh(dir, 'commit', '-qam', 's1');
  assert.notEqual(sh(dir, 'merge', '-q', '--no-edit', STEP).code, 0, 'the fixture merge conflicts');
  return dir;
}

const resolveIn = (dir, text = 'step one\nstep two\n') => { writeFileSync(join(dir, 'a.txt'), text); sh(dir, 'add', 'a.txt'); sh(dir, 'commit', '-q', '--no-edit'); };
const args = (dir) => ({ buildId: BUILD, worktree: dir, branch: LAND, stepBranch: STEP, files: ['a.txt'] });
const started = { ok: true, session: 'axf-lander-conflict-demo-build-1', name: conflictName(BUILD) };

test('resolved: the session finishes the merge and it verifies', async () => {
  const dir = conflicted();
  try {
    let briefArgs;
    const r = await resolveConflict(args(dir), {
      launch: (a) => { briefArgs = a; resolveIn(dir); return started; },
      wait: async () => ({ done: true, exit: 0, kind: 'phase-done' }),
    });
    assert.deepEqual(r, { resolved: true, sessionId: started.session });
    assert.deepEqual(briefArgs.files, ['a.txt']);
    assert.equal(briefArgs.stepBranch, STEP);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('session fails: a non-zero exit is not resolved', async () => {
  const dir = conflicted();
  try {
    const r = await resolveConflict(args(dir), { launch: () => started, wait: async () => ({ done: true, exit: 1, kind: 'crash' }) });
    assert.equal(r.resolved, false); assert.equal(r.sessionId, started.session); assert.match(r.error, /failed \(exit 1, crash\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('session does not start: the launcher refusal is the error', async () => {
  const dir = conflicted();
  try {
    const r = await resolveConflict(args(dir), { launch: () => ({ ok: false, why: 'model gate refused' }) });
    assert.equal(r.resolved, false); assert.match(r.error, /did not start: model gate refused/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('timeout: the session never ends within the limit', async () => {
  const dir = conflicted();
  const hdir = mkdtempSync(join(tmpdir(), 'lfc-ev-'));
  try {
    let t = 0;
    const r = await resolveConflict(args(dir), {
      env: { AXF_HEADLESS_DIR: hdir }, timeoutMs: 60e3, now: () => t, sleep: async (ms) => { t += ms; },
      launch: () => started,
    });
    assert.equal(r.resolved, false); assert.equal(r.sessionId, started.session); assert.match(r.error, /timed out after 1 min/);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(hdir, { recursive: true, force: true }); }
});

test('markers left behind: committed markers are caught', async () => {
  const dir = conflicted();
  try {
    const r = await resolveConflict(args(dir), {
      launch: () => { resolveIn(dir, '<<<<<<< HEAD\nstep one\n=======\nstep two\n>>>>>>> s2\n'); return started; },
      wait: async () => ({ done: true, exit: 0 }),
    });
    assert.equal(r.resolved, false); assert.match(r.error, /conflict markers left in a\.txt/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('unmerged paths left: the session exited without resolving', async () => {
  const dir = conflicted();
  try {
    const r = await resolveConflict(args(dir), { launch: () => started, wait: async () => ({ done: true, exit: 0 }) });
    assert.equal(r.resolved, false); assert.match(r.error, /unmerged paths left: a\.txt/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('resolved but not committed: no merge commit yet', async () => {
  const dir = conflicted();
  try {
    writeFileSync(join(dir, 'a.txt'), 'both\n'); sh(dir, 'add', 'a.txt');
    const v = verifyMerge({ worktree: dir, stepBranch: STEP, files: ['a.txt'] });
    assert.equal(v.ok, false); assert.match(v.why, /still in progress/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('never throws: a launcher that throws and bad input both come back as errors', async () => {
  const dir = conflicted();
  try {
    const r = await resolveConflict(args(dir), { launch: () => { throw new Error('boom'); } });
    assert.equal(r.resolved, false); assert.match(r.error, /boom/);
    const bad = await resolveConflict(undefined);
    assert.equal(bad.resolved, false); assert.match(bad.error, /required/);
    const gone = await resolveConflict({ ...args(dir), worktree: join(dir, 'nope') });
    assert.match(gone.error, /does not exist/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('waitForSession reads the session-end event for the session name', async () => {
  const hdir = mkdtempSync(join(tmpdir(), 'lfc-ev-'));
  try {
    mkdirSync(hdir, { recursive: true });
    const name = conflictName(BUILD);
    const file = join(hdir, 'events.jsonl');
    appendFileSync(file, `${JSON.stringify({ event: 'session-end', name, at: '2020-01-01T00:00:00Z', exit: 0 })}\n`); // older run: ignored
    appendFileSync(file, `${JSON.stringify({ event: 'session-start', name, at: '2030-01-01T00:00:00Z' })}\n`);
    let t = Date.parse('2029-01-01T00:00:00Z'); const since = t;
    let polls = 0;
    const r = await waitForSession({ name, since, timeoutMs: 600e3, pollMs: 1000 }, {
      env: { AXF_HEADLESS_DIR: hdir }, now: () => t,
      sleep: async (ms) => { t += ms; if (++polls === 2) appendFileSync(file, `${JSON.stringify({ event: 'session-end', name, at: '2030-01-01T00:05:00Z', exit: 0, kind: 'phase-done' })}\n`); },
    });
    assert.deepEqual(r, { done: true, exit: 0, kind: 'phase-done' });
  } finally { rmSync(hdir, { recursive: true, force: true }); }
});

test('the brief names the files, both steps\' intent, the merge commit and no push', () => {
  const b = conflictBrief({ ...args('/w'), files: ['a.txt', 'b/c.js'] });
  assert.match(b, /`a\.txt`/); assert.match(b, /`b\/c\.js`/);
  assert.match(b, /Keep both steps' intent/); assert.match(b, /git commit --no-edit/); assert.match(b, /Do not push/);
  assert.doesNotMatch(conflictName(BUILD), /--/);
});
