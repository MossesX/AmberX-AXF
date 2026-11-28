// pipeline-step-exit.sh: the record under the lock, the spool when the lock stays busy, the detached exit-post.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SH = join(dirname(fileURLToPath(import.meta.url)), 'pipeline-step-exit.sh');
const hasFlock = spawnSync('flock', ['-V']).status === 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A stand-in dispatcher: appends one JSON line per call (command, args, whether it ran inside the lock). */
function rig({ recordExit = 0, recordMs = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axf-step-exit-'));
  const calls = join(dir, 'calls.jsonl');
  const js = join(dir, 'pipeline.mjs');
  writeFileSync(js, `import { appendFileSync } from 'node:fs';
const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'exit-record' && ${recordMs}) await new Promise((r) => setTimeout(r, ${recordMs}));
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ cmd, args, locked: process.env.AXF_PIPELINE_LOCKED === '1', at: Date.now() }) + '\\n');
console.log('ran ' + cmd);
process.exit(cmd === 'exit-record' ? ${recordExit} : 7);
`);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME || dir, AXF_PIPELINE_JS: js, AXF_PIPELINE_LOCK: join(dir, 'axf-pipeline.lock'),
    AXF_PIPELINE_EXIT_LOG: join(dir, 'exit.log'), AXF_STEP_LOG: join(dir, 'step.log'), AXF_EXIT_BACKOFF_MS: '20' };
  const read = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(25); } return false; };
  return { dir, env, read, until, spool: join(dir, 'axf-pipeline-exits'), waiting: join(dir, 'axf-pipeline.tick-waiting') };
}
const run = (env, args) => new Promise((res) => { const p = spawn('bash', [SH, ...args], { env, stdio: 'ignore' }); p.on('close', (code) => res(code)); });
const ARGS = (build, step) => [build, '--session', `axf-${build}--${step}`, '--exit', '0', '--kind', 'phase-done', '--step', step, '--by', 'headless'];

test('records inside the lock, then runs exit-post outside it and ignores its exit code', { skip: !hasFlock }, async () => {
  const r = rig();
  assert.equal(await run(r.env, ARGS('demo', 's1')), 0);
  assert.ok(await r.until(() => r.read().length === 2));
  const [rec, post] = r.read();
  assert.deepEqual([rec.cmd, rec.locked, rec.args], ['exit-record', true, ARGS('demo', 's1')]);
  assert.deepEqual([post.cmd, post.locked, post.args], ['exit-post', false, ARGS('demo', 's1')]);
  assert.match(readFileSync(r.env.AXF_STEP_LOG, 'utf8'), /ran exit-post/);
  assert.equal(existsSync(r.spool), false);
});

test('a busy lock never fails the step: the exit is spooled, the script exits 0 and exit-post still runs', { skip: !hasFlock }, async () => {
  const r = rig();
  const holder = spawn('flock', [r.env.AXF_PIPELINE_LOCK, 'sleep', '30'], { stdio: 'ignore' });
  await sleep(300);
  try {
    assert.equal(await run({ ...r.env, AXF_EXIT_LOCK_WAIT: '0', AXF_EXIT_LOCK_TRIES: '3' }, ARGS('demo', 's2')), 0);
  } finally { holder.kill(); }
  const files = readdirSync(r.spool);
  assert.equal(files.length, 1);
  assert.match(files[0], /^demo-s2-\d+\.json$/);
  const rec = JSON.parse(readFileSync(join(r.spool, files[0]), 'utf8'));
  assert.deepEqual(rec.args, ARGS('demo', 's2'));
  assert.deepEqual([rec.build, rec.step, rec.exit, rec.kind, rec.session, rec.why], ['demo', 's2', 0, 'phase-done', 'axf-demo--s2', 'lock busy']);
  assert.ok(await r.until(() => r.read().some((c) => c.cmd === 'exit-post')));
  assert.equal(r.read().some((c) => c.cmd === 'exit-record'), false);
  assert.equal((readFileSync(r.env.AXF_PIPELINE_EXIT_LOG, 'utf8').match(/lock busy after/g) || []).length, 3);
});

test('a failed record is spooled too, and still exits 0', { skip: !hasFlock }, async () => {
  const r = rig({ recordExit: 1 });
  assert.equal(await run(r.env, ARGS('demo', 's3')), 0);
  const files = readdirSync(r.spool);
  assert.equal(files.length, 1);
  assert.match(JSON.parse(readFileSync(join(r.spool, files[0]), 'utf8')).why, /exit-record failed \(exit 1\)/);
  assert.equal(r.read().filter((c) => c.cmd === 'exit-record').length, 1);
});

test('a fresh tick-waiting marker makes the exit stand back 1-3 s; a stale one does not', { skip: !hasFlock }, async () => {
  const r = rig();
  writeFileSync(r.waiting, '');
  let t = Date.now();
  assert.equal(await run(r.env, ARGS('demo', 's4')), 0);
  assert.ok(Date.now() - t >= 1000, 'waited for the tick');
  t = Date.now();
  assert.equal(await run({ ...r.env, AXF_EXIT_TICK_FRESH: '0' }, ARGS('demo', 's5')), 0);
  assert.ok(Date.now() - t < 1000, 'a stale marker is ignored');
});

test('10 exits at once all record, one at a time, none spooled', { skip: !hasFlock }, async () => {
  const r = rig({ recordMs: 100 });
  const t = Date.now();
  const codes = await Promise.all(Array.from({ length: 10 }, (_, i) => run(r.env, ARGS('demo', `s${i + 1}`))));
  assert.deepEqual(codes, Array(10).fill(0));
  assert.ok(Date.now() - t < 60000);
  assert.equal(r.read().filter((c) => c.cmd === 'exit-record').length, 10);
  assert.equal(existsSync(r.spool), false);
  assert.ok(await r.until(() => r.read().filter((c) => c.cmd === 'exit-post').length === 10));
});
