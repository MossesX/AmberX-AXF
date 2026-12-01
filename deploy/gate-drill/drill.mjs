#!/usr/bin/env node
/**
 * drill.mjs — the gate drill (gate-drill@1): proves, on purpose and on a schedule, that every gate of the pipeline
 * still catches what it is there to catch.
 *
 * Each gate gets the thing it must stop, planted in a sandbox, and the real gate code is run against it. The answer
 * per gate is `caught` or `missed`. A gate that lets the planted thing through is a miss; so is a gate that also
 * stops the good control beside it (a gate that refuses everything proves nothing).
 *
 * The sandbox is the whole point: a temp builds store, temp build-ID records and temp everything else, named through
 * the same env switches the tests use (AXF_BUILDS_STORE, AXF_BUILD_IDS_DIR, …). Every gate runs in its own child
 * process with its own fresh sandbox, and the child refuses to start unless the store it would write is inside that
 * sandbox and local (assertSandbox). The live store, the live records, tmux and Claude are never touched.
 *
 *   node deploy/gate-drill/drill.mjs run [--gate <id>] [--json]   run every gate (or one); exit 1 when any is missed
 *   node deploy/gate-drill/drill.mjs list [--json]                the gates and what each must catch
 *
 * The gates are an open list (GATES): a new gate is one more entry { id, label, plants, run }.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 'gate-drill@1';
const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), '..', '..');
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const str = (v, n = 400) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);

// ------------------------------------------------------------------ the sandbox

/** The env of one sandbox: every store, record folder and log the gates could write, all under `dir`. */
export function sandboxEnv(dir, base = process.env) {
  const env = { ...base,
    AXF_GATE_DRILL_SANDBOX: dir,
    AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILD_IDS_DIR: join(dir, 'build-ids'), AXF_PLAN_TREE_DIR: join(dir, 'plan-tree'),
    AXF_BUILD_ITEMS_MODE: 'local', AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: '0', AXF_DATA_URL: 'off',
    AXF_PIPELINE_DIR: join(dir, 'pipeline'), AXF_SLOTS_DIR: join(dir, 'slots'), AXF_HEADLESS_DIR: join(dir, 'headless'),
    AXF_EXPECTED_STATE_DIR: join(dir, 'expected-state'), AXF_LANDER_DIR: join(dir, 'lander'),
    AXF_CLAUDE_ACCOUNTS: join(dir, 'accounts'), AXF_CLAUDE_HOME: join(dir, 'claude-home'), AXF_CLAUDE_GLOBAL: join(dir, 'claude-global.json'), AXF_CLAUDE_SEEN: join(dir, 'workers', 'seen.json'),
    AXF_CLAUDE_WORKERS: join(dir, 'workers'), AXF_ACCOUNT_SWITCH_DIR: join(dir, 'switches'), AXF_WORKERS_ALIVE: '', AXF_ACCOUNT_NOTIFY: 'off',
    AXF_REAPER: 'off', AXF_PIPELINE_CONSOLE: 'off', AXF_ACTOR: 'gate-drill' };
  for (const k of ['AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_DISPATCH_TOKEN', 'AXF_SESSION', 'AXF_APPROVER', 'AXF_APPROVER_VIA', 'AXF_DATA_DIR']) delete env[k];
  env.AXF_DATA_DIR = 'off';
  return env;
}

const inside = (file, dir) => { const f = resolve(file); const d = resolve(dir); return f === d || f.startsWith(d + sep); };
/**
 * The guard every gate run starts with: the builds store and the build-ID records this process would write are
 * inside the sandbox, and the store is a local file (not axf-data). Anything else throws before a gate plants a thing.
 */
export async function assertSandbox(env = process.env) {
  const dir = env.AXF_GATE_DRILL_SANDBOX;
  if (!dir || !inside(dir, tmpdir())) throw new Error('gate drill: no sandbox (AXF_GATE_DRILL_SANDBOX must be a folder under the temp folder)');
  const BS = await mod('framework/cli/builds-store.mjs');
  const BID = await mod('framework/cli/build-id.mjs');
  if (!inside(BS.storeFile(), dir)) throw new Error(`gate drill: the builds store ${BS.storeFile()} is outside the sandbox ${dir}`);
  if (BS.tableOn() || BS.storeMode() !== 'local') throw new Error(`gate drill: the builds store is not a local file (mode ${BS.storeMode()}, table ${BS.tableOn()}): refusing to run against a live store`);
  if (!inside(BID.idsDir(env), dir)) throw new Error(`gate drill: the build-ID records ${BID.idsDir(env)} are outside the sandbox ${dir}`);
  return dir;
}

// ------------------------------------------------------------------ what the gates share

const AT = '2026-12-01T09:00:00.000Z';
/** The sandbox store with the one-build-ID rule in force (the intake gate judges nothing before that stamp). */
async function freshStore() {
  const BS = await mod('framework/cli/builds-store.mjs');
  BS.withStore((s) => s, { by: 'gate-drill', action: 'drill:init' });
  await BS.migrateBuildIdNow('gate-drill');
  return BS;
}
/** Plant one build record. `made` = its build ID was made the proper way (a provenance record exists). */
async function plant(BS, { id, title = id, status = 'pending', flow = '', made = true, steps = [{ id: 's1', text: 'do the thing', model: 'Opus' }] }) {
  const core = await mod('framework/plan/builds-store-core.mjs');
  const BID = await mod('framework/cli/build-id.mjs');
  if (made) BID.writeApproved({ id, title, by: 'gate-drill', at: AT });
  BS.withStore((s) => { s.builds.push(core.normBuild({ id, title, status, ...(flow ? { flow } : {}), steps, createdAt: AT }, { now: AT })); return s; }, { by: 'gate-drill', action: 'drill:plant', note: id });
  return BS.loadStore().builds.find((b) => b.id === id) ?? null;
}
const buildOf = (BS, id) => BS.loadStore().builds.find((b) => b.id === id) ?? null;
/** Move a Pipeline 2.0 build forward through the contract; → '' or why it was refused. */
function flow(BS, id, to, by = 'gate-drill') { try { BS.setFlowStatus(id, to, { by, why: 'gate drill' }); return ''; } catch (e) { return str(e.message) || 'refused'; } }
const verdict = (caught, detail) => ({ caught: caught === true, detail: str(detail, 600) });

// ------------------------------------------------------------------ the gates

/**
 * Every gate: what is planted (`plants`), and `run()` → { caught, detail }. A run plants the bad thing and a good
 * control, runs the real gate, and reads back what the store says.
 */
export const GATES = [
  {
    id: 'split-no-id',
    label: 'Build ID gate: a build with no ID is refused at the split',
    plants: 'a build whose ID nobody made (no provenance record), waiting to be split, beside a build with a real ID',
    async run() {
      const BS = await freshStore(); const GATE = await mod('framework/cli/build-gate.mjs');
      await plant(BS, { id: 'drill-made-up', made: false }); await plant(BS, { id: 'drill-real-one', made: true });
      const pass = GATE.runGate({});
      const bad = buildOf(BS, 'drill-made-up'); const good = buildOf(BS, 'drill-real-one');
      const stopped = bad?.status === 'rejected' && bad.rejection?.reason === 'not-from-plan-studio' && !GATE.mayRun(bad, {});
      if (!stopped) return verdict(false, `the build with no ID was let through: status ${bad?.status}, rejection ${bad?.rejection?.reason || 'none'}`);
      if (good?.status !== 'pending' || !GATE.mayRun(good, {})) return verdict(false, `the gate also stopped the build with a real ID (status ${good?.status}): it proves nothing`);
      return verdict(true, `parked as Rejected (${bad.rejection.reason}); the build with a real ID passed (${pass.checked} checked, ${pass.rejected.length} rejected)`);
    },
  },
  {
    id: 'split-bad-id',
    label: 'Build ID gate: a build with a bad ID is refused at the split',
    plants: 'a build whose ID is not a valid build ID (capitals, an underscore, too long), waiting to be split',
    async run() {
      const BS = await freshStore(); const GATE = await mod('framework/cli/build-gate.mjs'); const B = await mod('framework/core/build-id.mjs');
      const badId = 'Drill_Bad-ID-that-is-far-too-long-to-be-a-build-id-at-all';
      if (B.validateBuildId(badId).ok) return verdict(false, `the format check called "${badId}" a valid build ID`);
      await plant(BS, { id: badId, made: false }); await plant(BS, { id: 'drill-good-id', made: true });
      const planted = BS.loadStore().builds.find((b) => b.title === badId);
      if (!planted) return verdict(true, 'the builds store did not keep a record under the bad ID at all');
      GATE.runGate({});
      const bad = BS.loadStore().builds.find((b) => b.title === badId); const good = buildOf(BS, 'drill-good-id');
      const direct = B.gateBuildId(badId, { record: null, build: null });
      if (direct.ok || direct.reason !== 'bad-format') return verdict(false, `the pure gate did not refuse the bad ID as bad-format (${direct.ok ? 'ok' : direct.reason})`);
      if (!(bad?.status === 'rejected' && bad.rejection && !GATE.mayRun(bad, {}))) return verdict(false, `the build with the bad ID was let through: status ${bad?.status}`);
      if (good?.status !== 'pending') return verdict(false, `the gate also stopped the build with a good ID (status ${good?.status})`);
      return verdict(true, `parked as Rejected (${bad.rejection.reason}; the format check says bad-format); the good ID passed`);
    },
  },
  {
    id: 'second-active',
    label: 'One active build: a second build is refused the active place',
    plants: 'two split builds; one takes the active place, then every path tries to activate the other',
    async run() {
      const BS = await freshStore(); const P2 = await mod('framework/core/pipeline-status.mjs');
      for (const id of ['drill-first', 'drill-second', 'drill-failed-waiting']) { await plant(BS, { id, flow: 'pipeline-2' }); const why = flow(BS, id, 'split'); if (why) return verdict(false, `setup: ${id} did not reach split (${why})`); }
      flow(BS, 'drill-failed-waiting', 'failed', 'watchdog');
      const first = flow(BS, 'drill-first', 'pulling-main', 'orchestrator');
      if (first) return verdict(false, `setup: the first build was refused the free place (${first})`);
      // the dispatcher tick, the restart of a build that failed while it waited, and a writer that skips ahead by hand
      const tick = flow(BS, 'drill-second', 'pulling-main', 'orchestrator');
      const restart = flow(BS, 'drill-failed-waiting', 'pulling-main', 'orchestrator');
      const hand = BS.withStore((s) => { s.builds.find((b) => b.id === 'drill-second').status = 'ready'; return s; }, { by: 'stale-writer', action: 'drill:skip-ahead' }).flowRefused.length > 0;
      const act = P2.activeBuild(BS.loadStore().builds);
      const statuses = Object.fromEntries(['drill-first', 'drill-second', 'drill-failed-waiting'].map((id) => [id, buildOf(BS, id).status]));
      const ok = !!tick && !!restart && hand && act.active?.id === 'drill-first' && act.others.length === 0 && statuses['drill-second'] === 'split' && statuses['drill-failed-waiting'] === 'failed';
      if (!ok) return verdict(false, `a second build got the active place: ${JSON.stringify(statuses)}; active ${act.active?.id || 'none'}, others ${act.others.map((b) => b.id).join(', ') || 'none'}`);
      return verdict(true, `three attempts refused (${str(tick, 80)}); drill-first is the only active build, the others stayed queued`);
    },
  },
  {
    id: 'stopped-relaunch',
    label: 'Stopped stays stopped: a stopped build is not sent back to Pending or relaunched',
    plants: 'a started build that was stopped, then sent back to Pending the ways it happened on Dec 1 (flow, set-status, a direct write)',
    async run() {
      const BS = await freshStore(); const P2 = await mod('framework/core/pipeline-status.mjs');
      const L = await mod('deploy/lander/lander-core.mjs'); const W = await mod('deploy/watchdog/core.mjs');
      const PIPE2 = await mod('apps/console-web/plugins/build-orchestrator/pipeline2.mjs'); // axf-plugin:build-orchestrator
      await plant(BS, { id: 'drill-stopped', flow: 'pipeline-2' }); await plant(BS, { id: 'drill-next', flow: 'pipeline-2' });
      for (const id of ['drill-stopped', 'drill-next']) flow(BS, id, 'split');
      flow(BS, 'drill-stopped', 'building', 'orchestrator');
      const cli = (...args) => spawnSync(process.execPath, [join(ROOT, 'framework', 'cli', 'builds-store.mjs'), ...args, '--json'], { env: process.env, encoding: 'utf8' }).status;
      const codes = [cli('flow', 'drill-stopped', 'pending', '--by', 'claude-overnight'), cli('set-status', 'drill-stopped', 'pending', '--by', 'claude-overnight')];
      BS.withStore((s) => { s.builds.find((b) => b.id === 'drill-stopped').status = 'pending'; return s; }, { by: 'reconciler', action: 'drill:write-pending' });
      const b = buildOf(BS, 'drill-stopped'); const all = BS.loadStore().builds;
      if (b.status !== 'building' || !P2.isHeld(b)) return verdict(false, `the stopped build was moved: status ${b.status}, held ${P2.isHeld(b)}`);
      if (codes.some((c) => c !== 1)) return verdict(false, `flow / set-status pending were not refused (exit ${codes.join(', ')})`);
      // nothing picks it up again: not the activation, not the lander, not the watchdog; the line moves on without it
      const next = PIPE2.nextToActivate(PIPE2.p2Builds(BS.loadStore()));
      const issues = W.findIssues({ builds: all }, { now: Date.parse(AT) + 48 * 3600e3 }).filter((i) => i.build === 'drill-stopped');
      if (next?.id === 'drill-stopped' || L.isLanding(b) || issues.length || P2.activeBuild(all).active?.id === 'drill-stopped') return verdict(false, `a held build was picked up again (next ${next?.id || 'none'}, lander ${L.isLanding(b)}, watchdog ${issues.length} issue(s))`);
      if (next?.id !== 'drill-next') return verdict(false, `the line did not move on past the held build (next to activate: ${next?.id || 'none'})`);
      return verdict(true, `held where it was (${b.status}) by ${b.pipeline.heldBy}; three ways back to Pending refused; the dispatcher, the lander and the watchdog skip it and drill-next takes its turn`);
    },
  },
];

// ------------------------------------------------------------------ running them

/**
 * More gates from outside this file: AXF_GATE_DRILL_EXTRA = module files (':' separated), each exporting `gates`
 * (a list of { id, label, plants, run }). A plugin's own gate, or a test's, joins the drill without an edit here.
 */
export async function loadExtra(env = process.env) {
  for (const f of str(env.AXF_GATE_DRILL_EXTRA, 4000).split(':').map((x) => x.trim()).filter(Boolean)) {
    const m = await import(pathToFileURL(resolve(f)).href);
    for (const g of Array.isArray(m.gates) ? m.gates : []) if (g?.id && typeof g.run === 'function' && !GATES.some((x) => x.id === g.id)) GATES.push({ label: g.id, plants: '', ...g });
  }
  return GATES;
}


/** One gate, in this process (the child's job). The sandbox guard runs first; an error is a miss with its message. */
export async function runGateHere(id, env = process.env) {
  const g = GATES.find((x) => x.id === id);
  if (!g) return { id, label: '', caught: false, detail: `no gate "${id}"`, error: true };
  const t0 = Date.now();
  try { await assertSandbox(env); const r = await g.run(env); return { id, label: g.label, ...verdict(r.caught, r.detail), ms: Date.now() - t0 }; }
  catch (e) { return { id, label: g.label, caught: false, detail: `the drill itself failed: ${str(e?.message || e, 500)}`, error: true, ms: Date.now() - t0 }; }
}

/** Every gate (or `only`), each in its own child process and its own sandbox. → the gate-drill@1 report. */
export function runAll({ only = '', env = process.env, at = new Date().toISOString(), keep = false } = {}) {
  const list = GATES.filter((g) => !only || g.id === only);
  const gates = [];
  for (const g of list) {
    const dir = mkdtempSync(join(tmpdir(), `axf-gate-drill-${g.id}-`));
    try {
      const r = spawnSync(process.execPath, [SELF, '_gate', g.id], { env: sandboxEnv(dir, env), encoding: 'utf8', timeout: 180e3, cwd: ROOT });
      let out = null; try { out = JSON.parse(str(r.stdout, 1e6).trim().split('\n').pop() || 'null'); } catch { out = null; }
      gates.push(out && out.id === g.id ? out : { id: g.id, label: g.label, caught: false, error: true, detail: `the gate's run gave no answer (exit ${r.status ?? 'none'}): ${str((r.stderr || r.error?.message || '').trim().split('\n').pop(), 300)}` });
    } finally { if (!keep) rmSync(dir, { recursive: true, force: true }); }
  }
  const missed = gates.filter((g) => !g.caught);
  return { $axf: SCHEMA, at, sandbox: true, only: only || '', total: gates.length, caught: gates.length - missed.length, missed: missed.length, ok: gates.length > 0 && missed.length === 0, gates };
}

export const reportText = (r) => [...r.gates.map((g) => `${g.caught ? 'CAUGHT' : 'MISSED'}  ${g.id.padEnd(18)} ${g.label}\n        ${g.detail}`), '', `${r.caught}/${r.total} caught, ${r.missed} missed (sandbox: the live store was not touched)`].join('\n');

async function main(argv) {
  const json = argv.includes('--json');
  const gi = argv.indexOf('--gate'); const only = gi >= 0 ? str(argv[gi + 1], 80) : '';
  const [cmd = 'run'] = argv.filter((a, i) => !a.startsWith('--') && !(gi >= 0 && i === gi + 1));
  const print = (o, text) => console.log(json ? JSON.stringify(o) : text);
  await loadExtra();
  if (cmd === '_gate') { const id = argv[argv.indexOf('_gate') + 1]; console.log(JSON.stringify(await runGateHere(id))); return; }
  if (cmd === 'list') return print({ ok: true, gates: GATES.map(({ id, label, plants }) => ({ id, label, plants })) }, GATES.map((g) => `${g.id.padEnd(18)} ${g.label}\n${' '.repeat(19)}plants: ${g.plants}`).join('\n'));
  if (cmd === 'run') {
    if (only && !GATES.some((g) => g.id === only)) { process.exitCode = 2; return print({ ok: false, error: `no gate "${only}" (${GATES.map((g) => g.id).join(', ')})` }, `no gate "${only}": ${GATES.map((g) => g.id).join(', ')}`); }
    const r = runAll({ only });
    if (!r.ok) process.exitCode = 1;
    return print(r, reportText(r));
  }
  process.exitCode = 2; print({ ok: false, error: `unknown command "${cmd}"` }, 'usage: drill.mjs run [--gate <id>] [--json] | list [--json]');
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) await main(process.argv.slice(2));
