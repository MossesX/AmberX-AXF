// Tests for the build pod's step runner (runpod-step-runner@1). No real RunPod and no real Claude: the runner runs
// locally on a made-up step (AXF_STEP_CMD) against a bare repo in a temp folder that stands in for GitHub.
//   node services/runpod-build-pod/runner.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRunner, markedPids, redactor, podsFor, pickModel, readPolicy, slotsFor, podMachine, createTally, IDLE_STOP_MS, SLOTS_PER_POD, MAX_SLOTS, HIDDEN } from './runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KEY = 'sk-ant-madeup-' + 'Zq81xVv0pLr7TnW3';
const GH = 'ghs_' + 'MadeUpInstallationToken0123456789';
const POD = 'pod-token-' + 'made-up-42';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'axf-pod-test-'));
const origin = path.join(tmp, 'origin.git');
const sh = (cmd, cwd = tmp) => { const r = spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`); return r.stdout.trim(); };
sh(`git init -q --bare -b main ${origin} && git clone -q ${origin} seed && cd seed && git config user.email t@t && git config user.name t && echo hi > README.md && git add . && git commit -qm base && git push -q origin main`);

// The made-up step: says its keys out loud every way a log could, leaves processes behind (a background job, one that
// left the group with setsid, one under nohup), writes a file and exits 0.
const FAKE_STEP = [
  'brief="$(cat)"',
  'echo "brief: $brief"',
  'echo "claude key $CLAUDE_CODE_OAUTH_TOKEN and git $GITHUB_TOKEN"',
  'echo "Authorization: Bearer $GITHUB_TOKEN"',
  'printf "%s" "$CLAUDE_CODE_OAUTH_TOKEN" | base64',
  'echo "https://x:$GITHUB_TOKEN@github.com/a/b" >&2',
  'echo "$brief" > pod-made.txt',
  'if [ "${FAKE_LONG:-}" = 1 ]; then (sleep 3101 &); setsid sleep 3102 & sleep 3103; fi',
  '(sleep 3104 &); setsid sleep 3105 & nohup sleep 3106 >/dev/null 2>&1 &',
  'exit "${FAKE_EXIT:-0}"',
].join('\n');

function stepProcs() {
  const out = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try { const c = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8'); if (/sleep\u000031\d\d/.test(c)) out.push(Number(d)); } catch { /* gone */ }
  }
  return out;
}
function keyAnywhere(dir, needles) {
  const hits = [];
  const walk = (p) => {
    let st; try { st = fs.lstatSync(p); } catch { return; }
    if (st.isDirectory()) { for (const n of fs.readdirSync(p)) walk(path.join(p, n)); return; }
    if (!st.isFile()) return;
    const b = fs.readFileSync(p);
    for (const n of needles) if (b.includes(n)) hits.push(`${p}: ${n.slice(0, 6)}…`);
  };
  walk(dir);
  return hits;
}
function envWithKey(needles) {
  const out = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try { const e = fs.readFileSync(`/proc/${d}/environ`); if (needles.some((n) => e.includes(n))) out.push(Number(d)); } catch { /* not ours or gone */ }
  }
  return out;
}

async function listen(r) {
  const server = http.createServer((q, s) => r.handle(q, s));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, token = POD) => {
    const res = await fetch(base + p, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  return { server, call };
}

const waitEnd = async (call, id, ms = 30000) => {
  const until = Date.now() + ms;
  for (;;) {
    const { body } = await call('GET', `/steps/${id}`);
    if (body.ended) return body;
    if (Date.now() > until) throw new Error(`step ${id} did not end: ${JSON.stringify(body)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

const startBody = (id, extra = {}) => ({ id, repo: origin, branch: `claude/pv1-test-${id}`, base: 'main', step: `Make the file for ${id}.`, model: 'opus', secrets: { CLAUDE_CODE_OAUTH_TOKEN: KEY, GITHUB_TOKEN: GH }, ...extra });

test('a step runs and comes back as a branch, with no process, key or folder left behind', async () => {
  const work = path.join(tmp, 'work1');
  const r = createRunner({ work, token: POD, stepCmd: FAKE_STEP, allowLocalRepo: true, graceMs: 500, slotUsers: [] });
  const { server, call } = await listen(r);
  try {
    const started = await call('POST', '/steps', startBody('s1', { commitMessage: 'Step s1: the made-up step' }));
    assert.equal(started.status, 202, JSON.stringify(started.body));
    assert.equal(started.body.modelId, 'claude-opus-5-5');
    const v = await waitEnd(call, 's1');
    assert.equal(v.state, 'done', JSON.stringify(v));
    assert.equal(v.pushed, true);
    assert.equal(v.branchWas, 'new');
    assert.equal(sh(`git -C ${origin} log -1 --format=%s claude/pv1-test-s1`), 'Step s1: the made-up step');
    assert.equal(sh(`git -C ${origin} show claude/pv1-test-s1:pod-made.txt`), 'Make the file for s1.');
    assert.equal(sh(`git -C ${origin} rev-parse claude/pv1-test-s1`), v.commit);

    // No process left: the background job, the setsid one and the nohup one are all gone.
    assert.deepEqual(markedPids('s1'), []);
    assert.deepEqual(stepProcs(), []);
    assert.equal(v.left, 0);

    // No key in the log, in any form.
    const { body: log } = await call('GET', '/steps/s1/log?from=0');
    const text = log.lines.join('\n');
    for (const n of [KEY, GH, Buffer.from(KEY).toString('base64').replace(/=+$/, ''), POD]) assert.ok(!text.includes(n), `the log holds ${n.slice(0, 6)}…`);
    assert.ok(text.includes(HIDDEN), 'the keys were blacked out');
    assert.ok(text.includes('Make the file for s1.'), 'the log still says what the step did');

    // The key is gone after its step: not in the runner's memory, not in a file, not in a process.
    assert.equal(r._raw('s1').secrets, null);
    assert.equal(fs.existsSync(path.join(work, 'steps', 's1')), false, 'the step folder is removed');
    assert.deepEqual(keyAnywhere(work, [KEY, GH]), []);
    assert.deepEqual(envWithKey([KEY, GH]), []);
    assert.ok(!JSON.stringify((await call('GET', '/steps')).body).includes(KEY));

    // Run again on the same branch: the branch is found, the mirror only fetches.
    const again = await call('POST', '/steps', startBody('s1b', { branch: 'claude/pv1-test-s1', step: 'Second pass.' }));
    assert.equal(again.status, 202);
    const v2 = await waitEnd(call, 's1b');
    assert.equal(v2.state, 'done');
    assert.equal(v2.branchWas, 'existing');
    assert.equal(sh(`git -C ${origin} show claude/pv1-test-s1:pod-made.txt`), 'Second pass.');
  } finally { server.close(); await r.shutdown(); }
});

test('a stopped step, a failed step and a timed-out step leave no process behind', async () => {
  const work = path.join(tmp, 'work2');
  const r = createRunner({ work, token: POD, stepCmd: FAKE_STEP, allowLocalRepo: true, graceMs: 300, slotUsers: [] });
  const { server, call } = await listen(r);
  try {
    // Stop: a long step with processes in and out of its group.
    assert.equal((await call('POST', '/steps', startBody('long', { secrets: { CLAUDE_CODE_OAUTH_TOKEN: KEY, FAKE_LONG: '1' } }))).status, 202);
    for (let i = 0; i < 100 && stepProcs().length < 2; i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.ok(stepProcs().length >= 2, 'the long step is running its processes');
    const stopped = await call('POST', '/steps/long/stop');
    assert.equal(stopped.body.state, 'stopped');
    assert.deepEqual(markedPids('long'), []);
    assert.deepEqual(stepProcs(), []);
    assert.equal(fs.existsSync(path.join(work, 'steps', 'long')), false);

    // Failed: the run exits 3; its leftovers are ended all the same and nothing is pushed.
    await call('POST', '/steps', startBody('bad', { secrets: { CLAUDE_CODE_OAUTH_TOKEN: KEY, FAKE_EXIT: '3' } }));
    const bad = await waitEnd(call, 'bad');
    assert.equal(bad.state, 'failed');
    assert.equal(bad.exitCode, 3);
    assert.equal(spawnSync('git', ['-C', origin, 'rev-parse', '-q', '--verify', 'claude/pv1-test-bad']).status, 1, 'a failed step pushes nothing');
    assert.deepEqual(stepProcs(), []);

    // Timeout.
    await call('POST', '/steps', startBody('slow', { timeoutMs: 1500, secrets: { CLAUDE_CODE_OAUTH_TOKEN: KEY, FAKE_LONG: '1' } }));
    const slow = await waitEnd(call, 'slow');
    assert.equal(slow.state, 'timeout');
    assert.deepEqual(markedPids('slow'), []);
    assert.deepEqual(stepProcs(), []);
    assert.deepEqual(keyAnywhere(work, [KEY]), []);
  } finally { server.close(); await r.shutdown(); }
});

test('slots, idle, the pod token and the model policy', async () => {
  let t = 1_000_000;
  const work = path.join(tmp, 'work3');
  const r = createRunner({ work, token: POD, stepCmd: 'sleep 3107', allowLocalRepo: true, graceMs: 200, slots: 2, slotUsers: [], clock: () => t });
  const { server, call } = await listen(r);
  try {
    assert.equal((await call('GET', '/idle', null, 'wrong')).status, 401);
    assert.equal((await call('GET', '/idle', null, '')).status, 401);
    let idle = (await call('GET', '/idle')).body;
    assert.equal(idle.idle, true);
    assert.equal(idle.stopNow, false);
    t += IDLE_STOP_MS;
    assert.equal((await call('GET', '/idle')).body.stopNow, true, 'ten minutes with nothing to do: the pipeline may stop the pod');

    assert.equal((await call('POST', '/steps', startBody('a'))).status, 202);
    assert.equal((await call('POST', '/steps', startBody('b'))).status, 202);
    const full = await call('POST', '/steps', startBody('c'));
    assert.equal(full.status, 429);
    assert.equal(full.body.error, 'full');
    assert.equal((await call('POST', '/steps', startBody('a'))).status, 409);
    idle = (await call('GET', '/idle')).body;
    assert.equal(idle.idle, false);
    assert.equal(idle.running, 2);
    assert.equal(idle.stopNow, false);

    const refused = await call('POST', '/steps', startBody('d', { model: 'sonnet' }));
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, 'model_refused');
    assert.equal((await call('POST', '/steps', startBody('e', { repo: 'https://user:pw@github.com/MossesX/x' }))).status, 400);
    assert.equal((await call('POST', '/steps', startBody('f', { secrets: { PATH: 'x' } }))).status, 400);

    await call('POST', '/steps/a/stop');
    await call('POST', '/steps/b/stop');
    idle = (await call('GET', '/idle')).body;
    assert.equal(idle.idle, true);
    assert.equal(idle.idleForMs, 0, 'the idle clock starts again when the last step ends');
    assert.equal((await call('DELETE', '/steps/a')).status, 200);
    assert.equal((await call('GET', '/steps/a')).status, 404);
    assert.deepEqual(stepProcs(), []);
  } finally { server.close(); await r.shutdown(); }

  assert.equal(SLOTS_PER_POD, slotsFor({ cores: 8, memGb: 16 }), 'the default pod (cpu5c, 8 vCPU / 16 GB) gives SLOTS_PER_POD');
  assert.equal(podsFor(0), 0);
  assert.equal(podsFor(6), 1);
  assert.equal(podsFor(7), 2);
  assert.equal(podsFor(13), 3);
  const pol = readPolicy();
  assert.equal(pickModel('fable', pol).modelId, pol.ids.fable);
  assert.equal(pickModel(pol.ids.opus, pol).model, 'opus');
  assert.throws(() => pickModel('haiku', pol));
});

test('slots come from the pod\'s power, not a fixed number', () => {
  assert.equal(slotsFor({ cores: 8, memGb: 16 }), 6);
  assert.equal(slotsFor({ cores: 4, memGb: 8 }), 3);
  assert.equal(slotsFor({ cores: 16, memGb: 32 }), 12);
  assert.equal(slotsFor({ cores: 32, memGb: 8 }), 3, 'memory holds it back');
  assert.equal(slotsFor({ cores: 2, memGb: 64 }), 1, 'cores hold it back');
  assert.equal(slotsFor({ cores: 1, memGb: 1 }), 1, 'never less than one');
  assert.equal(slotsFor({ cores: 128, memGb: 512 }), MAX_SLOTS, 'never more than the image has slot users for');
  assert.equal(slotsFor(null), 1);
  // the runner takes its number from the size it is handed (or finds), unless it is told one
  const work = path.join(tmp, 'work-power');
  assert.equal(createRunner({ work, token: POD, slotUsers: [], machine: { cores: 4, memGb: 8 } }).slots, 3);
  assert.equal(createRunner({ work, token: POD, slotUsers: [], machine: { cores: 16, memGb: 32 } }).slots, 12);
  assert.equal(createRunner({ work, token: POD, slotUsers: [], machine: { cores: 16, memGb: 32 }, slots: 2 }).slots, 2);
  assert.equal(createRunner({ work, token: POD, slotUsers: [{ name: 'axf-slot1', uid: 1, gid: 1 }, { name: 'axf-slot2', uid: 2, gid: 2 }], machine: { cores: 16, memGb: 32 } }).slots, 2, 'no more slots than slot users');
  // the pod's size: RunPod's own numbers, else the container's cgroup limits, else the machine
  assert.deepEqual(podMachine({ RUNPOD_CPU_COUNT: '8', RUNPOD_MEM_GB: '16' }, path.join(tmp, 'no-cgroup')), { cores: 8, memGb: 16 });
  assert.deepEqual(podMachine({ AXF_POD_CORES: '4', AXF_POD_MEM_GB: '8', RUNPOD_CPU_COUNT: '8' }, path.join(tmp, 'no-cgroup')), { cores: 4, memGb: 8 });
  const cg = path.join(tmp, 'cgroup'); fs.mkdirSync(cg, { recursive: true });
  fs.writeFileSync(path.join(cg, 'cpu.max'), '400000 100000\n');
  fs.writeFileSync(path.join(cg, 'memory.max'), String(2 * 1024 ** 3) + '\n');
  assert.deepEqual(podMachine({}, cg), { cores: 4, memGb: 2 });
  const bare = podMachine({}, path.join(tmp, 'no-cgroup'));
  assert.ok(bare.cores >= 1 && bare.memGb > 0, JSON.stringify(bare));
});

test('the usage report: cpuCores, cpuPeak, memGb, seconds and machine, the shape measure.ts reads', async () => {
  const t = createTally();
  t.add(0, 100 * 1024 ** 2, 0);
  t.add(4, 300 * 1024 ** 2, 1000);   // 4 CPU seconds in one second: 4 cores at once
  t.add(6, 200 * 1024 ** 2, 3000);
  const sum = t.sum(6, { cores: 8, memGb: 16 });
  assert.equal(sum.cpuCores, 1, '6 CPU seconds over 6 seconds = 1 core on average');
  assert.equal(sum.cpuPeak, 4);
  assert.equal(sum.memGb, Math.round((300 / 1024) * 1000) / 1000);
  assert.equal(sum.seconds, 6);
  assert.deepEqual(sum.machine, { cores: 8, memGb: 16 });

  // A real step that burns CPU and holds memory, some of it in a process that left its group.
  const BURN = [
    'cat >/dev/null',
    "burn='const a=Buffer.alloc(96*1024*1024,1);const e=Date.now()+1800;let x=0;while(Date.now()<e)x+=Math.sqrt(x+a[x%a.length]);'",
    `"${process.execPath}" -e "$burn" & setsid "${process.execPath}" -e "$burn" & wait`,
    'echo burnt > pod-made.txt',
  ].join('\n');
  const work = path.join(tmp, 'work-usage');
  const machine = { cores: 8, memGb: 16 };
  const r = createRunner({ work, token: POD, stepCmd: BURN, allowLocalRepo: true, graceMs: 300, slotUsers: [], machine, sampleMs: 200, firstSampleMs: 100 });
  const { server, call } = await listen(r);
  try {
    assert.equal((await call('GET', '/health', null, '')).body.machine.cores, 8, '/health says the pod\'s size');
    assert.equal((await call('POST', '/steps', startBody('use'))).status, 202);
    let live = null;
    for (let i = 0; i < 50 && !live; i++) { await new Promise((ok) => setTimeout(ok, 100)); live = (await call('GET', '/steps/use')).body.usage; }
    assert.ok(live, 'usage so far while the step runs');
    const v = await waitEnd(call, 'use');
    assert.equal(v.state, 'done', JSON.stringify(v));
    const u = v.usage;
    assert.ok(u && typeof u === 'object', 'the ended step carries usage');
    for (const k of ['cpuCores', 'cpuPeak', 'memGb', 'seconds']) assert.equal(typeof u[k], 'number', k);
    assert.ok(u.cpuCores > 0.3, `cpuCores ${u.cpuCores}`);
    assert.ok(u.cpuPeak >= u.cpuCores, 'the peak is at least the average');
    assert.ok(u.cpuPeak > 1.2, `two busy processes at once: cpuPeak ${u.cpuPeak}`);
    assert.ok(u.memGb >= 0.15, `both processes' memory: memGb ${u.memGb}`);
    assert.ok(u.seconds >= 1.5 && u.seconds < 30, `seconds ${u.seconds}`);
    assert.equal(u.gpu, false);
    assert.deepEqual(u.machine, machine);
    // measure.ts's usageOfRunner takes it as it is: non-zero cpuCores and memGb, cpuPeak >= cpuCores, machine with cores + memGb
    assert.ok(u.cpuCores && u.memGb && u.machine.cores && u.machine.memGb);
    // what is reported stays once the step ended
    assert.deepEqual((await call('GET', '/steps/use')).body.usage, u);
    assert.deepEqual(stepProcs(), []);
  } finally { server.close(); await r.shutdown(); }
});

test('a pod that dies in the middle comes back knowing no step, with a new bootId', async () => {
  const work = path.join(tmp, 'work4');
  const port = 20000 + Math.floor(Math.random() * 20000);
  const env = { ...process.env, AXF_POD_WORK: work, AXF_POD_TOKEN: POD, AXF_POD_PORT: String(port), AXF_POD_HOST: '127.0.0.1', AXF_STEP_CMD: 'sleep 3108', AXF_POD_ALLOW_LOCAL_REPO: '1' };
  const boot = async () => {
    const p = spawn(process.execPath, [path.join(HERE, 'runner.mjs'), 'serve'], { env, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) { try { const res = await fetch(`http://127.0.0.1:${port}/health`); if (res.ok) return { p, health: await res.json() }; } catch { /* not up yet */ } await new Promise((ok) => setTimeout(ok, 100)); }
    throw new Error('the runner did not start');
  };
  const call = async (method, p, body) => { const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { authorization: `Bearer ${POD}` }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json() }; };
  const one = await boot();
  assert.equal((await call('POST', '/steps', startBody('mid'))).status, 202);
  one.p.kill('SIGKILL');
  await new Promise((ok) => one.p.once('exit', ok));
  // On RunPod the container goes with it; here its step's processes are ended by their marker, as a new pod would be clean.
  for (const pid of markedPids('mid')) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  const two = await boot();
  try {
    assert.notEqual(two.health.bootId, one.health.bootId);
    const lost = await call('GET', '/steps/mid');
    assert.equal(lost.status, 404);
    assert.equal(lost.body.error, 'unknown');
    assert.equal(lost.body.bootId, two.health.bootId);
    assert.equal((await call('GET', '/idle')).body.idle, true);
  } finally {
    two.p.kill('SIGTERM');
    await new Promise((ok) => two.p.once('exit', ok));
  }
});

test('nothing of a key is in the image', () => {
  const docker = fs.readFileSync(path.join(HERE, 'Dockerfile'), 'utf8');
  const ignore = fs.readFileSync(path.join(HERE, 'Dockerfile.dockerignore'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  assert.equal(ignore[0], '*', 'the build context lets in nothing by default');
  const allowed = ignore.slice(1).map((l) => { assert.ok(l.startsWith('!'), `only allow lines after *: ${l}`); return l.slice(1); });
  for (const a of allowed) assert.ok(!/(^|\/)\.env|secret|credential|\.claude|token|key/i.test(a), `the context lets in ${a}`);
  // No key is declared, defaulted or written in the image.
  for (const line of docker.split('\n').filter((l) => /^\s*(ARG|ENV)\b/.test(l))) assert.ok(!/TOKEN|KEY|SECRET|PASS|OAUTH|AUTH|CRED/i.test(line), `the image declares ${line.trim()}`);
  assert.ok(!/\b(gh[pousr]_|github_pat_|sk-ant-|rpa_)/.test(docker));
  // Every COPY brings in only what the context allows, and none of those files holds a key.
  for (const m of docker.matchAll(/^COPY\s+(.+)$/gm)) {
    const srcs = m[1].trim().split(/\s+/).slice(0, -1);
    for (const s of srcs) assert.ok(allowed.includes(s), `COPY ${s} is not in the allowed context`);
  }
  const redact = redactor([]);
  const root = path.resolve(HERE, '../..');
  for (const a of allowed) { const text = fs.readFileSync(path.join(root, a), 'utf8'); assert.equal(redact(text), text, `${a} holds something shaped like a key`); }
  // When docker is here and asked for (AXF_POD_DOCKER_TEST=1), build the image and look inside it too.
  if (process.env.AXF_POD_DOCKER_TEST === '1' && spawnSync('docker', ['version'], { stdio: 'ignore' }).status === 0) {
    const tag = `axf-build-pod-test:${process.pid}`;
    const b = spawnSync('docker', ['build', '-q', '-f', path.join(HERE, 'Dockerfile'), '--build-arg', 'WITH_BROWSER=0', '-t', tag, root], { encoding: 'utf8' });
    assert.equal(b.status, 0, b.stderr);
    try {
      const envOut = spawnSync('docker', ['image', 'inspect', tag, '--format', '{{json .Config.Env}}'], { encoding: 'utf8' }).stdout;
      assert.ok(!/TOKEN|SECRET|OAUTH|API_KEY/i.test(envOut), envOut);
      const files = spawnSync('docker', ['run', '--rm', '--entrypoint', 'sh', tag, '-c', 'ls -A /root /home/*/ /work/mirrors /work/steps 2>/dev/null; grep -rlE "gh[pousr]_[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]{10,}" /opt/axf-pod /root /home /work 2>/dev/null || true'], { encoding: 'utf8' }).stdout;
      assert.ok(!/\.claude|\.credentials|\.git-credentials|hosts\.yml|\.env\b/.test(files), files);
    } finally { spawnSync('docker', ['rmi', '-f', tag], { stdio: 'ignore' }); }
  }
});

test.after(() => { for (const p of stepProcs()) try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } fs.rmSync(tmp, { recursive: true, force: true }); });
