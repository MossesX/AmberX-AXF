#!/usr/bin/env node
/**
 * Pipeline 2 only (Brett, Dec 2 2026: "Pipeline 2 is the only thing that may launch a build"). Found that day: a build
 * filed with `pipeline.mjs request` (orchestrator `act add`) got no flow and ran on the builds@1 dispatcher in
 * pipeline.mjs tick(), which has no one-at-a-time lock (its plan showed two launches at once).
 *
 * The contract this proves:
 *   1. a build filed through `pipeline.mjs request` or `orchestrator.mjs act add` gets flow "pipeline-2";
 *   2. two queued builds with no flow: the old dispatcher tick starts nothing (the launcher is never called, never two
 *      at once), and both end up flow "pipeline-2" and still queued;
 *   3. the old launch function called directly answers { ok: false, reason: "legacy-dispatcher-retired" };
 *   4. a builds@1 build that is already running is not ended or started again by tick();
 *   5. the gate drill case `legacy-launch` (test/pipeline-2-only.gates.mjs) is caught.
 *
 * Every case runs on its own scratch host (store, accounts, a launcher that only records). Every case runs even when
 * an earlier one fails; the exit code is 1 when any failed.
 *
 *   node apps/console-web/plugins/build-orchestrator/test/pipeline-2-only.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FLOW, PLUGIN, RETIRED, ROOT, SESSION_MARKS, callLaunch, isRetired, rig } from './pipeline-2-only.gates.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'axf-p2-only-'));
const base = { ...process.env }; for (const k of SESSION_MARKS) delete base[k];
const url = (rel) => pathToFileURL(join(ROOT, rel)).href;

let n = 0; let failed = 0;
const ok = (c, what) => { n += 1; if (!c) { failed += 1; console.log(`  ✗ ${what}`); } else console.log(`  ✓ ${what}`); return !!c; };
const eq = (a, b, what) => { const same = JSON.stringify(a) === JSON.stringify(b); return ok(same, `${what}${same ? '' : `: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`}`); };
/** One case: an error inside it is one failed check, and the next case still runs. */
const section = async (title, fn) => { console.log(title); try { await fn(); } catch (e) { ok(false, `the case itself broke: ${String(e?.message || e).split('\n').slice(0, 4).join(' | ').slice(0, 600)}`); } };

/** A scratch host of its own, with the CLIs bound to it. */
function host(name) {
  const r = rig(join(tmp, name));
  const env = { ...base, ...r.env };
  const run = (file, ...args) => { const x = spawnSync(process.execPath, [join(PLUGIN, file), ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 240e3 }); if (x.status !== 0) throw new Error(`${file} ${args[0]} failed (exit ${x.status}): ${String(x.stderr || x.stdout).trim().split('\n').slice(-3).join(' | ')}`); return x; };
  const json = (x) => JSON.parse(x.stdout.trim().split('\n').pop());
  const builds = () => JSON.parse(readFileSync(r.env.AXF_BUILDS_STORE, 'utf8')).builds;
  /** Plant build records as they are (through the builds store, in a process of this host). */
  const plant = (list) => {
    const code = `const BS = await import(${JSON.stringify(url('framework/cli/builds-store.mjs'))}); const core = await import(${JSON.stringify(url('framework/plan/builds-store-core.mjs'))});
BS.withStore((s) => { for (const b of JSON.parse(process.env.PLANT)) s.builds.push(core.normBuild(b)); return s; }, { by: 'test', action: 'test:plant' });`;
    const x = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: { ...env, PLANT: JSON.stringify(list) }, encoding: 'utf8', timeout: 60e3 });
    if (x.status !== 0) throw new Error(`plant failed: ${String(x.stderr).trim().split('\n').pop()}`);
  };
  return { ...r, env, builds, find: (id) => builds().find((b) => b.id === id), plant, json,
    pipe: (...a) => run('pipeline.mjs', ...a), orch: (...a) => run('orchestrator.mjs', ...a) };
}
const at = '2026-12-02T09:00:00.000Z';
const step = (text) => ({ id: 's1', text, model: 'Opus', estimate: '10 min' });
/** A builds@1 build as the store held them before this change: no flow. */
const legacy = (id, status, extra = {}) => ({ id, title: id, profiles: ['all'], status, steps: [step(`${id} work`)], createdAt: at, ...extra });
const names = (lines) => lines.map((l) => /--name (\S+)/.exec(l)?.[1] ?? l);

await section('1. a build filed through request / act add is a Pipeline 2.0 build', () => {
  const h = host('filed');
  const req = h.json(h.pipe('request', '--title', 'Filed by request', '--detail', 'A build asked for by a script.', '--by', 'test', '--json'));
  eq(h.find(req.id)?.flow ?? '', FLOW, `pipeline.mjs request: ${req.id} has flow "${FLOW}"`);
  const queued = h.json(h.pipe('request', '--title', 'Filed by request and queued', '--queue', '--by', 'test', '--json'));
  eq(h.find(queued.id)?.flow ?? '', FLOW, `pipeline.mjs request --queue: ${queued.id} has flow "${FLOW}"`);
  h.orch('act', JSON.stringify({ action: 'add', title: 'Filed by act add', detail: 'A build filed with the orchestrator.' }));
  const added = h.builds().find((b) => b.title === 'Filed by act add');
  eq(added?.flow ?? '', FLOW, `orchestrator.mjs act add: ${added?.id ?? 'the build'} has flow "${FLOW}"`);
  eq(h.builds().filter((b) => !b.deleted && b.flow !== FLOW).map((b) => b.id), [], 'no filed build is left without the flow');
});

await section('2. two queued builds with no flow: the old dispatcher tick starts nothing', () => {
  const h = host('queued');
  h.plant([legacy('old-one', 'queued', { pipeline: { queuedAt: at, queuedBy: 'test' } }), legacy('old-two', 'queued', { pipeline: { queuedAt: '2026-12-02T09:01:00.000Z', queuedBy: 'test' } })]);
  eq(h.builds().map((b) => [b.id, b.status, b.flow ?? '']), [['old-one', 'queued', ''], ['old-two', 'queued', '']], 'planted: two builds in the Queue with no flow, two free worker accounts');
  const t = h.json(h.pipe('tick', '--json'));
  const spawned = names(h.launches());
  eq(spawned, [], 'the launcher was never called (zero spawns)');
  ok(spawned.length < 2, `never two at once (${spawned.length} launcher call(s) in one tick)`);
  eq((t.launched ?? []).map((l) => l.id), [], 'the tick reports no launch');
  eq((t.plan?.launches ?? []).map((l) => l.id), [], 'the tick plans no launch');
  eq((t.fill?.launched ?? []).map((l) => l.id), [], 'the fill round starts no step session');
  for (const id of ['old-one', 'old-two']) eq([h.find(id)?.flow ?? '', h.find(id)?.status], [FLOW, 'queued'], `${id} is flow "${FLOW}" and still queued`);
  h.json(h.pipe('tick', '--json'));
  eq(names(h.launches()).filter((x) => !x.includes('--')), [], 'a second tick: the old path still starts no build session');
});

await section('3. the old launch function, called directly, refuses', async () => {
  const r = rig(join(tmp, 'direct'));
  for (const k of SESSION_MARKS) delete process.env[k];
  Object.assign(process.env, r.env);
  const BS = await import(url('framework/cli/builds-store.mjs'));
  const core = await import(url('framework/plan/builds-store-core.mjs'));
  const PL = await import('../pipeline.mjs');
  BS.withStore((s) => { s.builds.push(core.normBuild(legacy('direct', 'queued', { pipeline: { queuedAt: at, queuedBy: 'test' } }))); return s; }, { by: 'test', action: 'test:plant' });
  const b = BS.loadStore().builds.find((x) => x.id === 'direct');
  const res = callLaunch(PL, b, { rules: core.projectOrchestrator(BS.loadStore(), 'all').rules });
  ok(!res.threw, `launch() answers instead of throwing${res.threw ? `: it threw "${res.threw}"` : ''}`);
  eq(res.answer ? { ok: res.answer.ok, reason: res.answer.reason } : null, { ok: false, reason: RETIRED }, `launch() answers { ok: false, reason: "${RETIRED}" }`);
  ok(isRetired(res.answer) && !res.answer.session, 'the answer names no session');
  eq(names(r.launches()), [], 'the launcher was never called');
  eq(BS.loadStore().builds.find((x) => x.id === 'direct').status, 'queued', 'the build is still queued');
});

await section('4. a builds@1 build that is already running is left to finish', () => {
  const h = host('running');
  const launchedAt = new Date(Date.now() - 60e3).toISOString();
  const run = { account: 'w-max', session: 'axf-old-running--fake', model: 'Opus', launchedAt, dispatchedAt: launchedAt, runs: 1 };
  h.plant([legacy('old-running', 'running', { branch: 'claude/old-running', pipeline: run })]);
  const before = h.find('old-running');
  eq([before.status, before.flow ?? '', before.pipeline.session], ['running', '', run.session], 'planted: a running build with no flow and a live session');
  const t = h.json(h.pipe('tick', '--json'));
  const after = h.find('old-running');
  eq(after.status, 'running', 'it is still running after the tick');
  eq([after.pipeline?.session, after.pipeline?.account, after.pipeline?.runs, after.pipeline?.launchedAt], [run.session, run.account, 1, launchedAt], 'the same session, account, run count and launch time: not relaunched');
  eq((t.ended ?? []).map((e) => e.id), [], 'the tick ended no run');
  eq((t.failures ?? []).length + (t.retries ?? []).length, 0, 'no failure recorded, no retry started');
  eq((t.launched ?? []).map((l) => l.id), [], 'the tick reports no launch');
  eq(names(h.launches()).filter((x) => x === 'old-running'), [], 'the launcher was not asked to start it again');
  ok(!(after.notes ?? []).some((x) => /stopp|kill|retired/i.test(x.text ?? '')), 'no stop or kill note on its record');
  console.log(`     (after the tick: flow "${after.flow ?? ''}", status ${after.status}, launcher calls: ${JSON.stringify(names(h.launches()))})`);
});

await section('5. the gate drill case: a flowless build filed by act add is refused by the old path', () => {
  const dir = join(tmp, 'drill-reports');
  const x = spawnSync(process.execPath, [join(ROOT, 'deploy', 'gate-drill', 'drill.mjs'), 'run', '--gate', 'legacy-launch', '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 240e3,
    env: { ...base, AXF_GATE_DRILL_EXTRA: join(PLUGIN, 'test', 'pipeline-2-only.gates.mjs'), AXF_GATE_DRILL_DIR: dir, AXF_GATE_DRILL_NOTIFY_LOG: join(dir, 'alerts.jsonl') } });
  let rep = null; try { rep = JSON.parse(x.stdout.trim().split('\n').pop()); } catch { rep = null; }
  const g = rep?.gates?.find((y) => y.id === 'legacy-launch');
  ok(!!g, `the drill ran the gate legacy-launch${g ? '' : ` (exit ${x.status}: ${String(x.stderr || x.stdout).trim().split('\n').pop()})`}`);
  ok(g?.caught === true, `CAUGHT${g?.caught ? '' : `: MISSED: ${g?.detail ?? 'no answer'}`}`);
  if (g?.caught) console.log(`     (${g.detail})`);
  eq(x.status, 0, 'the drill exits 0');
});

rmSync(tmp, { recursive: true, force: true });
console.log(`${failed ? 'FAIL' : 'ok'} pipeline-2-only: ${n - failed}/${n}`);
process.exit(failed ? 1 : 0);
