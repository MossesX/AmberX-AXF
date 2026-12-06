#!/usr/bin/env node
/**
 * Step exits and the dispatcher's lock (build fix-step-exit-lock-jam), against the contract of that build:
 *
 *   - `pipeline.mjs exit-record <args>` is ONE small idempotent store write, run under the dispatcher's lock
 *     (/run/axf-pipeline.lock); `pipeline.mjs exit-post <args>` runs with no lock and never changes the recorded result.
 *   - deploy/pipeline-step-exit.sh takes the lock with `flock -w 20`, retries, and on a timeout spools the exit to
 *     /run/axf-pipeline-exits/ and exits 0: a busy lock never fails a finished step.
 *   - The full tick raises /run/axf-pipeline.tick-waiting while it waits for the lock; step exits stand back for it.
 *
 * Everything runs on a scratch store (AXF_BUILDS_STORE), a scratch lock (AXF_PIPELINE_LOCK) and a scratch spool, in
 * child processes, with the real pipeline.mjs and the real launcher. A tree that lacks one of the build's parts (the
 * steps land separately) skips the tests that need it and names the missing part.
 *
 *   node --test apps/console-web/plugins/build-orchestrator/step-exit-lock.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');
const PIPE_JS = join(HERE, 'pipeline.mjs');
const ORCH_JS = join(HERE, 'orchestrator.mjs');
const LAUNCHER = join(ROOT, 'deploy/pipeline-step-exit.sh');
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const pipeSrc = read(PIPE_JS);
const orchSrc = read(ORCH_JS);
const launcherSrc = read(LAUNCHER);

// what this tree has: each test that needs a missing part is skipped with the part's name
const hasFlock = spawnSync('flock', ['-V']).status === 0;
const hasRecord = /cmd === 'exit-record'/.test(pipeSrc);
const hasPost = /cmd === 'exit-post'/.test(pipeSrc);
const hasLauncher = !!launcherSrc;
const hasIngest = /export function ingestExitSpool\b/.test(pipeSrc);
const hasTickFlag = /tick-waiting/.test(orchSrc);
const BUILD = 'fix-step-exit-lock-jam';
const missing = (...needs) => {
  const why = [];
  for (const n of needs) {
    if (n === 'flock' && !hasFlock) why.push('no `flock` on this host');
    if (n === 'exit-record' && !hasRecord) why.push(`pipeline.mjs has no \`exit-record\` command here (step s1 of ${BUILD} is not in this tree)`);
    if (n === 'exit-post' && !hasPost) why.push(`pipeline.mjs has no \`exit-post\` command here (step s1 of ${BUILD} is not in this tree)`);
    if (n === 'ingest' && !hasIngest) why.push(`pipeline.mjs has no spool ingest (ingestExitSpool) here (step s1 of ${BUILD} is not in this tree)`);
    if (n === 'launcher' && !hasLauncher) why.push(`deploy/pipeline-step-exit.sh is missing here (step s2 of ${BUILD} is not in this tree)`);
    if (n === 'tick-flag' && !hasTickFlag) why.push(`orchestrator.mjs tick has no tick-waiting flag here (step s3 of ${BUILD} is not in this tree)`);
  }
  return why.length ? why.join('; ') : false;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(50); } return !!fn(); };

/** A scratch dispatcher home: store, lock, spool, tick-waiting flag, logs. Nothing outside `dir` is touched. */
function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'axf-exit-lock-'));
  const lock = join(dir, 'axf-pipeline.lock');
  const spool = join(dir, 'axf-pipeline-exits');
  const waiting = join(dir, 'axf-pipeline.tick-waiting');
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME || dir,
    AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
    AXF_PIPELINE_DIR: join(dir, 'pipe'), AXF_DISPATCH_DIR: join(dir, 'pipe'), AXF_SLOTS_DIR: join(dir, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off',
    AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off', AXF_HEADLESS_DIR: join(dir, 'headless'),
    AXF_PIPELINE_LOCK: lock, AXF_PIPELINE_EXITS: spool, AXF_PIPELINE_EXIT_SPOOL: spool, AXF_PIPELINE_TICK_WAITING: waiting, AXF_TICK_WAITING_FILE: waiting,
    AXF_PIPELINE_EXIT_LOG: join(dir, 'exit.log'), AXF_STEP_LOG: join(dir, 'step.log'), AXF_EXIT_BACKOFF_MS: '50',
  };
  return { dir, lock, spool, waiting, env };
}

/** Run a module snippet in a child (the scratch env), with `H` = helpers; → its JSON output. */
function inChild(r, body, arg = {}) {
  const src = `
const u = (p) => import(${JSON.stringify(pathToFileURL(ROOT).href + '/')} + p);
const arg = ${JSON.stringify(arg)};
const BS = await u('framework/cli/builds-store.mjs');
const core = await u('framework/plan/builds-store-core.mjs');
const P2 = await u('framework/core/pipeline-status.mjs');
const out = (v) => process.stdout.write('\\n@@' + JSON.stringify(v ?? null) + '\\n');
${body}
`;
  const c = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: ROOT, env: r.env, encoding: 'utf8', timeout: 120e3 });
  const line = (c.stdout || '').split('\n').filter((l) => l.startsWith('@@')).pop();
  if (c.status !== 0 || !line) throw new Error(`child failed (exit ${c.status}): ${(c.stderr || c.stdout || '').slice(-1500)}`);
  return JSON.parse(line.slice(2));
}

const sessionOf = (id, step) => `axf-${id}--${step}`;
/**
 * Seed one Pipeline 2.0 build that is `building`, its steps walked to `building` through the status contract.
 * steps: [{ id, failed?: true (the pass failed it in its slot), worktree?, branch? }]
 */
function seed(r, id, steps) {
  return inChild(r, `
const walk = (rec, path, kind) => { for (const to of path) { const t = P2.transition(rec, to, { kind, by: 'test', why: 'seed' }); if (!t.ok) throw new Error(kind + ' → ' + to + ': ' + t.why); rec = t.rec; } return rec; };
const steps = arg.steps.map((x) => {
  let s = walk({ id: x.id, text: 'Step ' + x.id, model: 'Opus', estimate: '5 min', files: ['x/' + x.id] }, ['pending', 'pulling-main', 'ready', 'sending', 'building'], 'step');
  s = { ...s, tmux: 'axf-' + arg.id + '--' + x.id, account: 'a', ...(x.worktree ? { worktree: x.worktree } : {}), ...(x.branch ? { branch: x.branch } : {}), ...(x.preflight ? { preflight: x.preflight } : {}) };
  if (x.failed) s = { ...walk(s, ['failed'], 'step') };
  return s;
});
const b = walk({ id: arg.id, title: arg.id, flow: P2.FLOW, steps }, ['pending', 'splitting', 'split', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building'], 'build');
BS.withStore((s) => { s.builds.push(core.normBuild(b)); return s; }, { by: 'test' });
out(BS.loadStore().builds.find((x) => x.id === arg.id).steps.map((s) => [s.id, s.status, s.failedFrom || '']));
`, { id, steps });
}
/** The build's steps as the store holds them now. */
const stepsOf = (r, id) => inChild(r, `
const b = BS.loadStore().builds.find((x) => x.id === arg.id);
out({ status: b.status, steps: b.steps.map((s) => ({ id: s.id, status: s.status, rev: s.rev ?? 0, completedAt: (s.statusLog || []).filter((l) => l.status === 'completed').map((l) => l.at), log: (s.statusLog || []).map((l) => l.status) })) });
`, { id });
/** The tick's first job: record every spooled exit (no exit-post started). */
const ingest = (r) => inChild(r, `
const PL = await u('apps/console-web/plugins/build-orchestrator/pipeline.mjs');
out(PL.ingestExitSpool({ post: false }));
`);

const ARGS = (id, step, { exit = 0 } = {}) => [id, '--session', sessionOf(id, step), '--exit', String(exit), '--kind', exit === 0 ? 'phase-done' : 'crash', '--step', step, '--by', 'headless'];
const run = (cmd, args, env) => new Promise((res) => {
  let o = ''; const p = spawn(cmd, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
  p.on('error', (e) => res({ code: -1, out: String(e) })); p.on('close', (code) => res({ code, out: o }));
});
/** One step exit as claude-headless.sh sends it: the launcher (record under the lock, spool on a busy lock, exit-post detached). */
const stepExit = (r, id, step, env = {}, opts) => run('bash', [LAUNCHER, ...ARGS(id, step, opts)], { ...r.env, ...env });
/** `pipeline.mjs exit-record … --json`, no launcher and no lock (it is safe either way). */
const record = async (r, id, step, opts) => { const x = await run(process.execPath, [PIPE_JS, 'exit-record', ...ARGS(id, step, opts), '--json'], r.env); let json = null; try { json = JSON.parse(x.out.slice(x.out.indexOf('{'))); } catch { /* not JSON */ } return { ...x, json }; };
const spooled = (r) => { try { return readdirSync(r.spool).filter((n) => n.endsWith('.json')); } catch { return []; } };
const holdLock = async (r, seconds) => { mkdirSync(dirname(r.lock), { recursive: true }); const h = spawn('flock', [r.lock, 'sleep', String(seconds)], { stdio: 'ignore' }); await sleep(300); return h; };

test('the contract paths: the lock, the spool and the tick-waiting flag line up across the launcher, pipeline.mjs and the tick', { skip: missing('exit-record', 'launcher', 'tick-flag') }, () => {
  // the launcher's defaults, read from the script
  assert.match(launcherSrc, /AXF_PIPELINE_LOCK:-\/run\/axf-pipeline\.lock/, 'the launcher locks /run/axf-pipeline.lock');
  assert.match(launcherSrc, /AXF_EXIT_LOCK_WAIT:-20\b/, 'the launcher waits 20 s for the lock (flock -w 20)');
  assert.match(launcherSrc, /flock [^\n]*-w "\$wait_s"[^\n]*exit-record/, 'only exit-record runs under the lock');
  assert.doesNotMatch(launcherSrc, /flock[^\n]*exit-post/, 'exit-post never runs under the lock');
  assert.match(launcherSrc, /^exit 0$/m, 'the launcher ends with exit 0');
  // the same three paths from the code of the other two parts, with no override set
  const r = rig();
  const bare = { ...r.env }; for (const k of ['AXF_PIPELINE_LOCK', 'AXF_PIPELINE_EXITS', 'AXF_PIPELINE_EXIT_SPOOL', 'AXF_PIPELINE_TICK_WAITING', 'AXF_TICK_WAITING_FILE', 'AXF_BUILDS_STORE']) delete bare[k];
  const got = inChild({ env: { ...r.env } }, `
const PL = await u('apps/console-web/plugins/build-orchestrator/pipeline.mjs');
const OR = await u('apps/console-web/plugins/build-orchestrator/orchestrator.mjs');
const bare = arg.bare;
out({ lock: PL.pipelineLock(bare), spool: PL.exitSpoolDir(bare), waiting: OR.tickWaitingFile(PL.pipelineLock(bare), bare) });
`, { bare });
  assert.deepEqual(got, { lock: '/run/axf-pipeline.lock', spool: '/run/axf-pipeline-exits', waiting: '/run/axf-pipeline.tick-waiting' });
  // the launcher derives its spool and flag from the lock: the same two paths
  const sh = spawnSync('bash', ['-c', 'lock=/run/axf-pipeline.lock; echo "${lock%.lock}-exits ${lock%.lock}.tick-waiting"'], { encoding: 'utf8' }).stdout.trim();
  assert.match(launcherSrc, /spool="\$\{AXF_PIPELINE_EXIT_SPOOL:-\$\{lock%\.lock\}-exits\}"/);
  assert.match(launcherSrc, /waiting="\$\{AXF_PIPELINE_TICK_WAITING:-\$\{lock%\.lock\}\.tick-waiting\}"/);
  assert.equal(sh, `${got.spool} ${got.waiting}`);
});

test('(1) 10 concurrent step exits all record within 60 s: 10 results in the store, none failed', { skip: missing('flock', 'exit-record', 'launcher'), timeout: 120e3 }, async () => {
  const r = rig(); const id = 'ten-exits';
  const ids = Array.from({ length: 10 }, (_, i) => `s${i + 1}`);
  seed(r, id, ids.map((s) => ({ id: s })));
  const t0 = Date.now();
  const res = await Promise.all(ids.map((s) => stepExit(r, id, s)));
  const took = Date.now() - t0;
  assert.deepEqual(res.map((x) => x.code), Array(10).fill(0), 'every launcher exits 0');
  const now = stepsOf(r, id);
  const recordedIn = Date.now() - t0;
  assert.deepEqual(now.steps.map((s) => s.status), Array(10).fill('completed'), 'all 10 results are in the store');
  assert.equal(now.steps.filter((s) => s.status === 'failed' || s.log.includes('failed')).length, 0, 'none failed');
  assert.ok(now.steps.every((s) => s.completedAt.length === 1), 'each result written once');
  assert.ok(recordedIn < 60e3, `recorded within 60 s (took ${recordedIn} ms)`);
  assert.deepEqual(spooled(r), [], 'nothing had to be spooled');
  assert.equal((read(r.env.AXF_PIPELINE_EXIT_LOG).match(/recorded \(try \d+\)/g) || []).length, 10, 'the launcher logged 10 records');
  console.log(`    10 concurrent exits: launchers back in ${took} ms, all 10 read back from the store at ${recordedIn} ms`);
});

test('(2) a lock held longer than every retry: exit code 0 and a spooled result, never a failed step; the tick ingests it', { skip: missing('flock', 'exit-record', 'ingest', 'launcher'), timeout: 120e3 }, async () => {
  const r = rig(); const id = 'held-lock';
  seed(r, id, [{ id: 's1' }]);
  const holder = await holdLock(r, 60);
  let x;
  try { x = await stepExit(r, id, 's1', { AXF_EXIT_LOCK_WAIT: '1', AXF_EXIT_LOCK_TRIES: '3' }); }
  finally { holder.kill(); }
  assert.equal(x.code, 0, 'a lock timeout exits 0');
  assert.equal((read(r.env.AXF_PIPELINE_EXIT_LOG).match(/lock busy after 1s/g) || []).length, 3, 'every retry was used');
  const files = spooled(r);
  assert.equal(files.length, 1, 'one spooled result');
  assert.match(files[0], /^held-lock-s1-\d+\.json$/);
  const rec = JSON.parse(read(join(r.spool, files[0])));
  assert.deepEqual(rec.args, ARGS(id, 's1'), 'the spool file holds the exit-record args');
  await sleep(300); // the detached exit-post (it has nothing to do before the record)
  let now = stepsOf(r, id);
  assert.equal(now.steps[0].status, 'building', 'the step is not failed (and not relaunched): it waits for the tick');
  assert.ok(!now.steps[0].log.includes('failed'), 'no failed entry in its log');
  // the lock is free again: the tick's ingest records the spooled exit and deletes the file
  await until(() => spawnSync('flock', ['-n', r.lock, 'true']).status === 0, 5000);
  const got = ingest(r);
  assert.deepEqual(got.map((g) => [g.id, g.step, g.recorded, g.status]), [[id, 's1', true, 'completed']]);
  now = stepsOf(r, id);
  assert.equal(now.steps[0].status, 'completed', 'the spooled exit is recorded as completed');
  assert.deepEqual(spooled(r), [], 'the spool file is deleted once recorded');
  assert.deepEqual(ingest(r), [], 'a second ingest has nothing to do');
});

test('(3) a clean exit counts as done even when exit-post fails', { skip: missing('flock', 'exit-record', 'launcher'), timeout: 120e3 }, async () => {
  const r = rig(); const id = 'post-fails';
  seed(r, id, [{ id: 's1' }, { id: 's2' }]);
  // a dispatcher whose exit-record is the real one and whose exit-post always dies
  const wrap = join(r.dir, 'pipeline-post-fails.mjs');
  const mark = join(r.dir, 'post-ran');
  writeFileSync(wrap, `import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'exit-post') { appendFileSync(${JSON.stringify(mark)}, args.join(' ') + '\\n'); console.error('exit-post: the console is down'); process.exit(1); }
const c = spawnSync(process.execPath, [${JSON.stringify(PIPE_JS)}, cmd, ...args], { stdio: 'inherit' });
process.exit(c.status ?? 1);
`);
  const x = await stepExit(r, id, 's1', { AXF_PIPELINE_JS: wrap });
  assert.equal(x.code, 0, 'the launcher ignores exit-post');
  assert.ok(await until(() => existsSync(mark)), 'exit-post ran (and failed)');
  await sleep(200);
  const now = stepsOf(r, id);
  assert.deepEqual(now.steps.map((s) => s.status), ['completed', 'building'], 's1 is done; s2 untouched');
  assert.ok(!now.steps[0].log.includes('failed'), 'the failed exit-post left no failed entry');
  assert.match(read(r.env.AXF_STEP_LOG), /exit-post: the console is down/, 'the failure is in the step log');
  assert.deepEqual(spooled(r), [], 'a recorded exit is not spooled');
});

test('(3b) the real exit-post exits 0 and leaves the recorded result alone, with the console unreachable', { skip: missing('exit-record', 'exit-post'), timeout: 120e3 }, async () => {
  const r = rig(); const id = 'post-real';
  seed(r, id, [{ id: 's1' }, { id: 's2' }]);
  assert.equal((await record(r, id, 's1')).code, 0);
  const before = stepsOf(r, id).steps[0];
  // a console that refuses every call and a pipeline folder that can't be written
  writeFileSync(join(r.dir, 'not-a-dir'), '');
  const p = await run(process.execPath, [PIPE_JS, 'exit-post', ...ARGS(id, 's1'), '--json'], { ...r.env, AXF_PIPELINE_CONSOLE: 'http://127.0.0.1:9', AXF_PIPELINE_DIR: join(r.dir, 'not-a-dir', 'pipe'), AXF_DISPATCH_DIR: join(r.dir, 'not-a-dir', 'pipe') });
  assert.equal(p.code, 0, `exit-post exits 0 whatever fails inside it: ${p.out.slice(-400)}`);
  const after = stepsOf(r, id).steps[0];
  assert.deepEqual([after.status, after.completedAt], [before.status, before.completedAt], 'the recorded result stands');
  assert.equal(before.status, 'completed');
});

test('(3c) the done rule: a step failed in its slot is completed by its late clean exit when its commit is pushed, and only then', { skip: missing('exit-record'), timeout: 120e3 }, async () => {
  const r = rig(); const id = 'late-exit';
  // two step worktrees: s1's branch is pushed with a commit main lacks, s2's has nothing pushed
  const git = (dir, ...a) => { const c = spawnSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }); if (c.status !== 0) throw new Error(`git ${a.join(' ')}: ${c.stderr}`); return c.stdout.trim(); };
  const tree = (name, pushed) => {
    const dir = join(r.dir, name); mkdirSync(dir);
    git(dir, 'init', '-q'); writeFileSync(join(dir, 'a.txt'), 'main\n'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'main');
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(dir, 'a.txt'), 'step\n'); git(dir, 'commit', '-q', '-am', 'the step');
    if (pushed) git(dir, 'update-ref', `refs/remotes/origin/claude/${id}--${name}`, 'HEAD');
    return dir;
  };
  // preflight@1: a step is completed only on a green pre-flight of its branch's head; s1 ran its pre-flight, s4 pushed without one
  const green = (dir) => ({ state: 'green', at: new Date().toISOString(), head: git(dir, 'rev-parse', 'HEAD'), changed: 1, checks: [], generators: [] });
  const t1 = tree('s1', true); const t4 = tree('s4', true);
  const seeded = seed(r, id, [
    { id: 's1', failed: true, worktree: t1, branch: `claude/${id}--s1`, preflight: green(t1) },
    { id: 's2', failed: true, worktree: tree('s2', false), branch: `claude/${id}--s2` },
    { id: 's3' },
    { id: 's4', failed: true, worktree: t4, branch: `claude/${id}--s4` },
  ]);
  assert.deepEqual(seeded, [['s1', 'failed', 'building'], ['s2', 'failed', 'building'], ['s3', 'building', ''], ['s4', 'failed', 'building']]);
  const d = await record(r, id, 's4');
  assert.equal(d.code, 0, d.out.slice(-400));
  assert.deepEqual([d.json?.recorded, d.json?.status, d.json?.preflight], [false, 'failed', 'no green pre-flight'], 'pushed, but no green pre-flight: the failure stands');
  const a = await record(r, id, 's1');
  assert.equal(a.code, 0, a.out.slice(-400));
  assert.deepEqual([a.json?.recorded, a.json?.status, !!a.json?.corrected], [true, 'completed', true], 'pushed commit + clean exit = done, though it was recorded failed');
  const b = await record(r, id, 's2');
  assert.equal(b.code, 0, b.out.slice(-400));
  assert.deepEqual([b.json?.recorded, b.json?.status], [false, 'failed'], 'nothing pushed: the failure stands');
  const c = await record(r, id, 's3', { exit: 1 });
  assert.equal(c.code, 0, c.out.slice(-400));
  assert.deepEqual([c.json?.recorded, c.json?.status], [true, 'failed'], 'a session that exits 1 is still a failed step');
  assert.deepEqual(stepsOf(r, id).steps.map((s) => s.status), ['completed', 'failed', 'failed', 'failed']);
});

test('(4) with the tick-waiting flag present, the tick gets the lock before the queued exits', { skip: missing('flock', 'exit-record', 'launcher'), timeout: 120e3 }, async () => {
  const r = rig(); const id = 'tick-first';
  const ids = ['s1', 's2', 's3', 's4', 's5'];
  seed(r, id, ids.map((s) => ({ id: s })));
  const tickAt = join(r.dir, 'tick-at');
  // the lock is busy; the tick raises its flag and waits (the tick launcher's contract: flag up, flock -w 300, flag down inside the lock)
  const holder = spawn('flock', [r.lock, 'sleep', '0.5'], { stdio: 'ignore' });
  await sleep(150);
  writeFileSync(r.waiting, `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`);
  const tick = run('flock', ['-w', '300', r.lock, 'bash', '-c', `rm -f "${r.waiting}"; date +%s%3N > "${tickAt}"`], r.env);
  // five exits arrive while the tick is still waiting
  const t0 = Date.now();
  const exits = ids.map((s) => stepExit(r, id, s));
  const [t, ...res] = await Promise.all([tick, ...exits]);
  holder.kill();
  assert.equal(t.code, 0, 'the tick got the lock');
  assert.deepEqual(res.map((x) => x.code), Array(5).fill(0));
  const tickMs = Number(read(tickAt).trim());
  const now = stepsOf(r, id);
  assert.deepEqual(now.steps.map((s) => s.status), Array(5).fill('completed'), 'every exit still records, after the tick');
  const first = Math.min(...now.steps.map((s) => Date.parse(s.completedAt[0])));
  assert.ok(tickMs <= first, `the tick held the lock at ${tickMs}, before the first exit recorded at ${first}`);
  assert.ok(first - t0 >= 1000, `the exits stood back at least 1 s for the tick (${first - t0} ms)`);
  assert.equal(existsSync(r.waiting), false, 'the flag is gone once the tick holds the lock');
  // a stale flag (older than the launcher's freshness window) holds nobody back
  const r2 = rig(); seed(r2, 'stale-flag', [{ id: 's1' }]);
  writeFileSync(r2.waiting, '');
  const t1 = Date.now();
  assert.equal((await stepExit(r2, 'stale-flag', 's1', { AXF_EXIT_TICK_FRESH: '0' })).code, 0);
  assert.equal(stepsOf(r2, 'stale-flag').steps[0].status, 'completed');
  console.log(`    tick-first: the exits waited ${first - t0} ms; a stale flag cost ${Date.now() - t1} ms in all`);
});

test('(4b) the real full tick raises the flag before it waits for the lock and drops it on a timeout', { skip: missing('flock', 'tick-flag'), timeout: 120e3 }, async () => {
  const r = rig();
  const holder = await holdLock(r, 30);
  try {
    const p = run(process.execPath, [ORCH_JS, 'tick'], { ...r.env, AXF_TICK_LOCK_WAIT: '2', AXF_TICK_WAITING_FILE: '' });
    assert.ok(await until(() => existsSync(r.waiting), 10000), 'the flag is up while the tick waits');
    const x = await p;
    assert.notEqual(x.code, 0, 'a lock timeout exits non-zero so the next run retries');
    assert.match(x.out, /not acquired within 2 s/, 'and says so in one line');
    assert.equal(existsSync(r.waiting), false, 'the flag is dropped on the way out');
  } finally { holder.kill(); }
});

test('(5) exit-record run twice writes one result', { skip: missing('exit-record'), timeout: 120e3 }, async () => {
  const r = rig(); const id = 'twice';
  seed(r, id, [{ id: 's1' }, { id: 's2' }]);
  const a = await record(r, id, 's1');
  const mid = stepsOf(r, id).steps[0];
  const b = await record(r, id, 's1');
  assert.deepEqual([a.code, b.code], [0, 0], 'both runs exit 0');
  assert.deepEqual([a.json?.recorded, a.json?.already, a.json?.status], [true, false, 'completed']);
  assert.deepEqual([b.json?.recorded, b.json?.already, b.json?.status], [false, true, 'completed'], 'the second run finds it recorded');
  const end = stepsOf(r, id).steps[0];
  assert.equal(end.completedAt.length, 1, 'one completed entry in the step log');
  assert.deepEqual([end.rev, end.completedAt], [mid.rev, mid.completedAt], 'the second run wrote nothing');
  // a late non-clean exit for the same session can't undo it either
  const c = await record(r, id, 's1', { exit: 1 });
  assert.deepEqual([c.code, c.json?.recorded, stepsOf(r, id).steps[0].status], [0, false, 'completed']);
  // two at the same moment, no lock held: still one result
  const both = await Promise.all([record(r, id, 's2'), record(r, id, 's2')]);
  assert.deepEqual(both.map((x) => x.code), [0, 0]);
  assert.equal(both.filter((x) => x.json?.recorded).length, 1, 'exactly one of the two wrote it');
  assert.equal(stepsOf(r, id).steps[1].completedAt.length, 1);
});

// The cron's tick is `orchestrator.mjs tick`, which calls pipeline.mjs tick() in-process: tick() itself ingests the
// spool first (build fix-tick-ingest-exit-spool), so the cron, `pipeline.mjs tick` and a fill round all do.

/** The rig, safe for a whole dispatcher round: no real Claude logins, a launcher and a splitter that do nothing, scratch worktrees. */
function tickRig() {
  const r = rig();
  const stub = join(r.dir, 'noop.sh'); writeFileSync(stub, '#!/usr/bin/env bash\ncat > /dev/null\nexit 0\n'); chmodSync(stub, 0o755);
  for (const d of ['accounts', 'workers', 'claude-home', 'worktrees']) mkdirSync(join(r.dir, d), { recursive: true });
  writeFileSync(join(r.dir, 'claude.json'), '{}');
  Object.assign(r.env, {
    AXF_CLAUDE_ACCOUNTS: join(r.dir, 'accounts'), AXF_CLAUDE_WORKERS: join(r.dir, 'workers'), AXF_CLAUDE_SEEN: join(r.dir, 'workers', 'seen.json'), AXF_CLAUDE_HOME: join(r.dir, 'claude-home'), AXF_CLAUDE_GLOBAL: join(r.dir, 'claude.json'),
    AXF_PIPELINE_LAUNCHER: stub, AXF_PIPELINE_SPLITTER: stub, AXF_PIPELINE_WORKTREES: join(r.dir, 'worktrees'), AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_HEALTH: 'off', AXF_P2_DRAFT_PR: 'off',
    AXF_PIPELINE_SETTINGS: JSON.stringify({ parallelPerAccount: 1, idleAfterMin: 0 }), AXF_BUILD_PROFILE: 'all', AXF_SLOTS_MEM_GB: '8', AXF_TICK_LOCK_WAIT: '60',
  });
  return r;
}
/** The cron's command, as the cron runs it: `orchestrator.mjs tick` (under the lock where flock exists) → { code, out, json }. */
const cronTick = async (r) => {
  const x = await run(process.execPath, [ORCH_JS, 'tick', '--json'], r.env);
  // the tick's JSON is one line; the overrun check prints its own line after it
  let json = null;
  for (const line of x.out.split('\n').filter((l) => l.startsWith('{')).reverse()) { try { json = JSON.parse(line); break; } catch { /* not the answer */ } }
  return { ...x, json };
};
/** One exit in the spool, as the launcher leaves it. */
const spoolFile = (r, id, step, name = `${id}--${step}-${Date.now()}-1.json`) => { mkdirSync(r.spool, { recursive: true }); const f = join(r.spool, name); writeFileSync(f, `${JSON.stringify({ args: ARGS(id, step), at: new Date().toISOString() })}\n`); return f; };

test('the tick the cron runs (orchestrator.mjs tick) ingests a spooled exit, deletes its file and completes the step; a second tick is a no-op', { skip: missing('exit-record', 'ingest'), timeout: 240e3 }, async () => {
  const r = tickRig(); const id = 'cron-spool';
  seed(r, id, [{ id: 's1' }]);
  const file = spoolFile(r, id, 's1');
  assert.deepEqual(spooled(r).length, 1, 'one exit waits in the spool');
  assert.equal(stepsOf(r, id).steps[0].status, 'building');

  const a = await cronTick(r);
  assert.equal(a.code, 0, `the cron tick exits 0:\n${a.out.slice(-1500)}`);
  assert.ok(a.json?.ok && a.json.tick, `the tick answers in JSON:\n${a.out.slice(-1500)}`);
  const mine = (a.json.tick.exits ?? []).filter((x) => x.id === id);
  assert.deepEqual(mine.map((x) => [x.step, x.recorded, x.already, x.status]), [['s1', true, false, 'completed']], 'the tick reports the exit it ingested');
  assert.equal(existsSync(file), false, 'the spool file is deleted');
  assert.deepEqual(readdirSync(r.spool), [], 'nothing is left in the spool');
  const one = stepsOf(r, id);
  assert.equal(one.steps[0].status, 'completed', 'the step is completed');
  assert.equal(one.steps[0].completedAt.length, 1, 'one completed entry in the step log');
  assert.ok(!one.steps[0].log.includes('failed'), 'ingested before the pass looked at the step: it was never failed as "session gone"');
  // exit-post (detached) and the pass both move a build whose every step is completed on; whichever got there first
  assert.ok(await until(() => stepsOf(r, id).status !== 'building', 20000), 'the build left `building`');

  const b = await cronTick(r);
  assert.equal(b.code, 0, `the second tick exits 0:\n${b.out.slice(-1500)}`);
  assert.deepEqual(b.json?.tick?.exits, [], 'the second tick finds nothing to ingest');
  const two = stepsOf(r, id);
  assert.deepEqual([two.steps[0].status, two.steps[0].rev, two.steps[0].completedAt], [one.steps[0].status, one.steps[0].rev, one.steps[0].completedAt], 'and writes nothing to the step');
  assert.deepEqual(spooled(r), []);
});

test('the same exit spooled twice is recorded once (ingest is idempotent across ticks)', { skip: missing('exit-record', 'ingest'), timeout: 240e3 }, async () => {
  const r = tickRig(); const id = 'cron-twice';
  seed(r, id, [{ id: 's1' }]);
  spoolFile(r, id, 's1', `${id}--s1-1-1.json`);
  const a = await cronTick(r);
  assert.equal(a.code, 0, a.out.slice(-1500));
  const one = stepsOf(r, id).steps[0];
  assert.equal(one.status, 'completed');
  // the launcher retried and spooled the same exit again after the first was ingested
  spoolFile(r, id, 's1', `${id}--s1-2-1.json`);
  const b = await cronTick(r);
  assert.equal(b.code, 0, b.out.slice(-1500));
  assert.deepEqual((b.json?.tick?.exits ?? []).map((x) => [x.id, x.step, x.recorded, x.already]), [[id, 's1', false, true]], 'the second copy is found already recorded');
  const two = stepsOf(r, id).steps[0];
  assert.deepEqual([two.status, two.rev, two.completedAt], [one.status, one.rev, one.completedAt], 'nothing written twice');
  assert.deepEqual(readdirSync(r.spool), [], 'both files are gone');
});

test('a spool that is missing or holds a malformed file never aborts the cron tick', { skip: missing('exit-record', 'ingest'), timeout: 240e3 }, async () => {
  // no spool directory at all
  const r0 = tickRig();
  assert.equal(existsSync(r0.spool), false);
  const none = await cronTick(r0);
  assert.equal(none.code, 0, `no spool directory: the tick runs:\n${none.out.slice(-1500)}`);
  assert.deepEqual(none.json?.tick?.exits, []);
  // the spool path is not a directory
  const r1 = tickRig(); writeFileSync(r1.spool, 'not a directory');
  const notDir = await cronTick(r1);
  assert.equal(notDir.code, 0, `the spool path is a file: the tick runs:\n${notDir.out.slice(-1500)}`);
  assert.deepEqual(notDir.json?.tick?.exits, []);
  // malformed files beside a good one: the good one is recorded, an old bad one is set aside, a fresh bad one waits
  const r = tickRig(); const id = 'cron-bad';
  seed(r, id, [{ id: 's1' }]);
  mkdirSync(r.spool, { recursive: true });
  const old = join(r.spool, 'old-bad.json'); writeFileSync(old, '{not json'); const past = new Date(Date.now() - 10 * 60e3); utimesSync(old, past, past);
  const fresh = join(r.spool, 'fresh-bad.json'); writeFileSync(fresh, '{"args":');
  const ghost = join(r.spool, 'no-such-build--s1-1-1.json'); writeFileSync(ghost, `${JSON.stringify({ args: ARGS('no-such-build', 's1') })}\n`);
  spoolFile(r, id, 's1');
  const x = await cronTick(r);
  assert.equal(x.code, 0, `the tick runs to its end:\n${x.out.slice(-1500)}`);
  const exits = x.json?.tick?.exits ?? [];
  assert.deepEqual(exits.filter((e) => e.id === id).map((e) => [e.step, e.recorded, e.status]), [['s1', true, 'completed']], 'the good exit is recorded');
  assert.deepEqual(exits.filter((e) => e.rejected).map((e) => e.file).sort(), ['no-such-build--s1-1-1.json', 'old-bad.json'], 'the unusable ones are set aside');
  assert.equal(stepsOf(r, id).steps[0].status, 'completed');
  assert.deepEqual(readdirSync(r.spool).sort(), ['fresh-bad.json', 'no-such-build--s1-1-1.json.rejected', 'old-bad.json.rejected'], 'a fresh bad file waits (its writer may be mid-write); the rest are renamed .rejected');
  const again = await cronTick(r);
  assert.equal(again.code, 0);
  assert.deepEqual(again.json?.tick?.exits, [], 'the next tick has nothing to record');
});

test('tick() is the one call site of the spool ingest', { skip: missing('ingest') }, () => {
  const body = (pipeSrc.match(/\nexport function tick\([\s\S]*?\n}\n/) || [''])[0];
  assert.match(body, /ingestExitSpool\(\{ env \}\)/, 'pipeline.mjs tick() calls ingestExitSpool');
  assert.ok(body.indexOf('ingestExitSpool(') < body.indexOf('loadState('), 'before the state is read');
  assert.equal((pipeSrc.match(/ingestExitSpool\(/g) || []).length, 2, 'pipeline.mjs: the definition and the one call in tick()');
  assert.doesNotMatch(orchSrc, /ingestExitSpool\(/, 'orchestrator.mjs leaves it to tick()');
});
