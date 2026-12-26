#!/usr/bin/env node
/**
 * The proof of the new console's pipeline (deploy/devconsole-prove.mjs, deploy/devconsole-prove.drill.mjs).
 *
 *   node deploy/devconsole-prove.test.mjs            both parts
 *   node deploy/devconsole-prove.test.mjs look       only the first (no docker needed)
 *
 * 1. The proof build's look (`tick`), against the real Pipeline and Build Studio plugins in the plugins' own test
 *    console (the store in memory), with the build moved the way a pipeline reports it. Fails when:
 *    - a look does anything with nothing asked, or makes the plan while this pipeline does not run the builds
 *    - the plan is made twice, is not the one the console handed out, or is not sent
 *    - a check is said that the build has not reached, or one it has reached is not said
 *    - a build that landed is called proven before its line is on main
 *    - a build that failed, went away or took too long does not fail the proof with the reason, or is touched
 *    - a look that cannot read something ends the proof (it must only try again)
 *    - the timer has no line for the look, or `status` does not say whether the port is proven
 * 2. The whole practice (the drill): the real host of the new console on a real Postgres, the real passes of the
 *    pipeline as their own processes, real git; a plan by a tap and one by voice, the pipeline killed in the middle
 *    of a step, a build broken on purpose and fixed, the proof build. Needs docker (a throwaway Postgres 16). Any
 *    check of the drill that fails fails this test.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cronText } from './devconsole-switch.mjs';
import { main, read, status, tick } from './devconsole-prove.mjs';
import { drill, stage } from './devconsole-prove.drill.mjs';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; let failed = 0;
const check = (name, ok, detail = '') => { if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`); } };
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...o });

/** The plugins' own test console (the real Pipeline and Build Studio, the store in memory). */
async function testConsole() {
  const proc = spawn('npx', ['-y', 'tsx', join(HERE, 'apps/devconsole/plugins/pipeline/pipeline.test.ts'), 'serve', '0'], { cwd: HERE, stdio: ['ignore', 'pipe', 'inherit'], detached: true });
  const url = await new Promise((done, fail) => {
    let out = '';
    proc.stdout.on('data', (d) => { out += d; const m = out.match(/http:\/\/127\.0\.0\.1:\d+/); if (m) done(m[0]); });
    proc.on('close', () => fail(new Error(`the test console did not start: ${out}`)));
  });
  const post = async (path, body) => (await fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();
  const run = (command, args = {}) => post('/api/shell/run', { command, args });
  return { url, run, post, close: () => { try { process.kill(-proc.pid, 'SIGTERM'); } catch { /* gone */ } } };
}

async function look() {
  const tmp = mkdtempSync(join(tmpdir(), 'axf-prove-look-'));
  const c = await testConsole();
  try {
    // a repo with an origin, for "its line is on main"
    const origin = join(tmp, 'origin.git'); const repo = join(tmp, 'repo');
    const git = (...a) => { const r = sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', repo, ...a]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    sh('git', ['init', '-q', '--bare', '-b', 'main', origin]); sh('git', ['clone', '-q', origin, repo]);
    writeFileSync(join(repo, 'README.md'), 'x\n'); git('add', '-A'); git('commit', '-qm', 'base'); git('push', '-q', 'origin', 'HEAD:main');
    const lines = [];
    const fails = { plan: false };
    const io = {
      t: { name: 'the test console' }, env: {}, repo, log: (l) => lines.push(l),
      run: async (command, args = {}) => { if (fails.plan && command === 'build-studio.plan') throw new Error('the console did not answer'); return c.run(command, args); },
      must: async (command, args = {}) => { const r = await c.run(command, args); if (r.ok === false) throw new Error(`${command}: ${r.message ?? r.code}`); return r; },
    };
    const proof = async () => (await c.run('pipeline.proof.status'));
    const ask = async () => { const r = await c.run('pipeline.proof', { confirm: true, by: 'test' }); if (!r.asked) throw new Error(`not asked: ${JSON.stringify(r).slice(0, 300)}`); return r.run; };
    /** Move a build the way a pipeline reports it. */
    let epoch = 0;
    const hello = async () => { const h = await c.run('build-studio.pipeline.hello', { adapter: 'pipeline', label: 'Pipeline', state: 'working', note: 'the test' }); epoch = h.driver?.epoch; return h; };
    const report = async (r) => { const out = await c.run('build-studio.pipeline.report', { report: { ...r, epoch }, by: 'pipeline' }); if (out.ok === false) throw new Error(`report refused: ${out.message}`); return out; };
    const onMain = (file, line) => { sh('mkdir', ['-p', dirname(join(repo, file))]); writeFileSync(join(repo, file), `# Proof builds of the new console's pipeline\n\n${line}\n`); git('add', '-A'); git('commit', '-qm', 'the proof line'); git('push', '-q', 'origin', 'HEAD:main'); };

    console.log('\nThe proof build\'s look (real Pipeline and Build Studio plugins, the build moved as a pipeline reports it)');
    check('nothing asked: a look does nothing', (await tick(io)) === 0 && (await c.run('build-studio.plans')).total === 0);
    await c.post('/test/hand-over');
    // asked while the pipeline is off (the driver here, the pipeline not yet on): made by hand, as a cut-off switch could leave it
    await c.run('pipeline.on', { confirm: true, by: 'test' });
    const r0 = await ask();
    await c.run('pipeline.off', { confirm: true, by: 'test' });
    const code0 = await tick(io);
    let st = await proof();
    check('asked, but this pipeline does not run the builds: nothing is made, and the proof fails saying so', code0 === 1 && st.run.id === r0.id && st.run.state === 'failed' && /does not run the builds/.test(st.run.note) && (await c.run('build-studio.plans')).total === 0, st.run);
    await c.run('pipeline.on', { confirm: true, by: 'test' });

    const r1 = await ask();
    await tick(io);
    st = await proof();
    const id = st.run.build?.id;
    let plan = (await c.run('build-studio.plan', { id })).plan;
    check('asked: the look makes the plan the console handed out and sends it', st.run.state === 'building' && plan.title === r1.plan.title && plan.status === 'queued' && plan.steps.length === 1 && plan.steps[0].files[0] === r1.plan.file && plan.steps[0].text.includes(r1.plan.line), plan);
    check('the first check is said done, the second is the one it is at', st.run.checks[0].state === 'done' && st.run.checks.slice(2).every((x) => x.state === 'todo'), st.run.checks.map((x) => `${x.id}:${x.state}`));
    await tick(io); await tick(io);
    st = await proof();
    check('more looks make no second plan and say nothing new', (await c.run('build-studio.plans')).total === 1 && st.run.checks.find((x) => x.id === 'taken').state === 'running' && /queue/.test(st.run.checks.find((x) => x.id === 'taken').note), st.run.checks);
    const states = (run) => run.checks.map((x) => `${x.id}:${x.state}`).join(' ');

    await hello();
    await report({ id, status: 'splitting' }); await report({ id, status: 'building', note: 'split' });
    await report({ id, steps: [{ id: plan.steps[0].id, status: 'running', result: 'try 1 of 3: started' }] });
    await tick(io);
    st = await proof();
    check('taken and split: said; its step running is "now"', /^made:done taken:done built:running pr:todo/.test(states(st.run)), states(st.run));
    await report({ id, steps: [{ id: plan.steps[0].id, status: 'done', result: 'changed 1 file' }] });
    await report({ id, status: 'testing', pr: { number: 1301, url: 'https://github.com/o/r/pull/1301', base: 'main' } });
    await tick(io);
    st = await proof();
    check('built, the pull request open, the checks running: each said', /^made:done taken:done built:done pr:done ci:running landed:todo/.test(states(st.run)) && st.run.build.pr === 1301 && /#1301/.test(st.run.checks.find((x) => x.id === 'pr').note), [states(st.run), st.run.build]);
    await report({ id, status: 'built', note: 'CI green' });
    await tick(io);
    st = await proof();
    check('the checks green: it waits for his approval in the sandbox, and says so', /ci:done landed:running main:todo$/.test(states(st.run)) && /approval in the sandbox/.test(st.run.checks.find((x) => x.id === 'landed').note) && st.run.state === 'building', states(st.run));
    fails.plan = true;
    const codeX = await tick(io);
    fails.plan = false;
    check('a look that cannot read the build ends nothing: it tries again', codeX === 1 && (await proof()).run.state === 'building' && lines.some((l) => /next one tries again/.test(l)));
    await report({ id, status: 'landing' }); await report({ id, status: 'landed', note: 'PR #1301 merged into main' });
    await tick(io);
    st = await proof();
    check('landed, but its line is not on main yet: not proven', st.run.state === 'building' && /landed:done main:running$/.test(states(st.run)) && st.done === false, states(st.run));
    onMain(r1.plan.file, r1.plan.line);
    const code1 = await tick(io);
    st = await proof();
    check('its line on main: the proof passes, the port is proven, and the result is said in one line', code1 === 0 && st.run.state === 'passed' && st.done === true && st.proven.build === id && st.proven.pr === 1301 && /went from the queue to main/.test(st.run.note) && /#1301/.test(st.run.note), st);
    check('`status` says it and answers 0 when the port is proven', (await status(io)) === 0 && lines.some((l) => /The port is proven/.test(l)));
    check('a look after the end does nothing', (await tick(io)) === 0 && (await proof()).run.state === 'passed');

    // a build that fails
    const r2 = await ask();
    await tick(io);
    const id2 = (await proof()).run.build.id;
    await report({ id: id2, status: 'splitting' }); await report({ id: id2, status: 'building' });
    await report({ id: id2, status: 'failed', note: 'given up: three tries and a fix run' });
    const code2 = await tick(io);
    st = await proof();
    check('a build that fails fails the proof with what Build Studio says of it; the earlier proof stays', code2 === 1 && st.run.id === r2.id && st.run.state === 'failed' && /three tries and a fix run/.test(st.run.note) && st.run.checks.some((x) => x.state === 'failed') && st.done === true, st.run);
    check('the failed build itself is left as it is', (await c.run('build-studio.plan', { id: id2 })).plan.status === 'failed');

    // a build that takes too long
    const r3 = await ask();
    await tick(io);
    const id3 = (await proof()).run.build.id;
    const late = await tick({ ...io, env: { AXF_PROVE_WAIT_HOURS: '0.0000001' } });
    st = await proof();
    check('a build that has not landed in time fails the proof, says where it stopped, and is left in the queue', late === 1 && st.run.id === r3.id && st.run.state === 'failed' && /Not landed after/.test(st.run.note) && /taken/.test(st.run.note) && (await c.run('build-studio.plan', { id: id3 })).plan.status === 'queued', st.run.note);

    // a build that goes away
    const r4 = await ask();
    await tick(io);
    const id4 = (await proof()).run.build.id;
    await c.run('build-studio.plan.remove', { id: id4, confirm: true, by: 'test' });
    const gone = await tick(io);
    st = await proof();
    check('a build that was removed fails the proof, saying it is gone', gone === 1 && st.run.id === r4.id && st.run.state === 'failed' && /gone/.test(st.run.note), st.run.note);

    // pure pieces
    const seen = read({ id: 'p1', status: 'fix-pr', steps: [{ status: 'done' }], build: { pr: { number: 9 }, pipeline: { note: 'CI red' } } }, { plan: { file: 'f' } }, false);
    check('a build in Fix PR reads as: the checks are not green yet, and the pipeline is fixing it', seen.checks.find((x) => x.id === 'ci').state === 'running' && /fixing/.test(seen.checks.find((x) => x.id === 'ci').note) && seen.checks.find((x) => x.id === 'landed').state === 'todo');
    const cron = cronText({ node: '/usr/bin/node', script: '/opt/axf/deploy/devconsole-switch.mjs', log: '/var/log/devconsole-switch.log', file: '/etc/cron.d/devconsole-switch' });
    check('the timer of the live console has the look of the proof build: every minute, one at a time, only when its script is there', cron.includes('* * * * * root if [ -f /opt/axf/deploy/devconsole-prove.mjs ]; then flock -n /run/devconsole-prove.lock timeout 600 /usr/bin/node /opt/axf/deploy/devconsole-prove.mjs tick --to live >> /var/log/devconsole-switch.log 2>&1; fi'), cron);
    const help = []; const code = await main([], {}, (l) => help.push(l));
    check('with no verb it says how it is used and changes nothing', code === 0 && /tick \| status/.test(help.join(' ')) && (await main(['nonsense'], {}, () => undefined)) === 2);
  } finally { c.close(); rmSync(tmp, { recursive: true, force: true }); }
}

async function practice() {
  console.log('\nThe whole practice (the real host on a real Postgres, real passes, real git; stand-ins: gh, the launcher)');
  let s;
  try { s = await stage({ log: (l) => console.log(`  ${l}`) }); } catch (e) { check('the stage is set up (docker for a throwaway Postgres 16, the console of this checkout)', false, e instanceof Error ? e.message : String(e)); return; }
  try {
    const out = await drill({ stage: s, log: (l) => { if (l.startsWith('FAILED')) console.log(`  ${l}`); } });
    for (const c of out.checks) check(c.name, c.ok, c.detail);
    check('the practice ran all of its road', out.checks.length >= 30, `${out.checks.length} checks`);
  } catch (e) { check('the drill ran to its end', false, e instanceof Error ? e.stack : String(e)); } finally { await s.close(); }
}

const only = process.argv[2];
(async () => {
  await look();
  if (only !== 'look') await practice();
  console.log(`devconsole-prove: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(`devconsole-prove: the test itself failed: ${e instanceof Error ? e.stack : e}`); process.exit(1); });
