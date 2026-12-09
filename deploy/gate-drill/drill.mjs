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
 *   node deploy/gate-drill/drill.mjs run [--gate <id>] [--notify] [--by who] [--json]
 *                                                    run every gate (or one); exit 1 when any is missed. The report is
 *                                                    kept as the last run. --notify (the nightly timer): one phone
 *                                                    alert through the console's alert hub, ONLY when a gate is missed
 *   node deploy/gate-drill/drill.mjs last [--json]   the last run's report (what the console, MCP and voice read)
 *   node deploy/gate-drill/drill.mjs list [--json]   the gates and what each must catch
 *   node deploy/gate-drill/drill.mjs request [--by who]   ask the host for a run (the console's container does this:
 *                                                    the host runs it within a minute, axf-gate-drill-request.path)
 *
 * The service (deploy/gate-drill/install.sh): axf-gate-drill.timer runs it every night; the last report and the run
 * requests live in the hub data folder the host and the console both see (<projects>/amberx-axf/_data/gate-drill,
 * AXF_GATE_DRILL_DIR). The alert is declared as `gate-drill.miss` in the build orchestrator's notify.json.
 *
 * The gates are an open list (GATES): a new gate is one more entry { id, label, plants, run }. Today:
 *   split-no-id, split-bad-id   the build ID intake gate at the split
 *   second-active               one active build at a time
 *   stopped-relaunch            a stopped build is held, never sent back to Pending or picked up again
 *   rogue-session, stray-claude, store-unreadable   the VPS watchdog (a real pass over a faked host)
 *   ci-red-fix-pr               the lander: red CI becomes a fix PR (a scratch git repo, a fake GitHub)
 *   credits-switch              an account out of credit: the job moves on the same model (fake accounts, no Claude call)
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 'gate-drill@1';
const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), '..', '..');
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const str = (v, n = 400) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);

/** The drill's own clock for the watchdog gates (their fakes are dated against it). */
const AT_NOW = '2026-12-01T12:00:00.000Z';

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
    // the watchdog's seams: what it "sees" comes from a file, its kills and hand-offs go to files (never tmux, never a pid)
    AXF_EXPECTED_STATE_OBSERVED: join(dir, 'observed.json'), AXF_EXPECTED_STATE_ACT_LOG: join(dir, 'watchdog-acts.jsonl'), AXF_WATCHDOG_HANDOFF_LOG: join(dir, 'watchdog-handoffs.jsonl'),
    AXF_EXPECTED_STATE_NOW: AT_NOW,
    // temp files a gate's fakes make (a scratch git repo) land in the sandbox too, and go with it
    TMPDIR: dir, AXF_GATE_DRILL_TMP: base.AXF_GATE_DRILL_TMP || tmpdir(),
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
  if (!dir || dir === (env.AXF_GATE_DRILL_TMP || '') || !inside(dir, env.AXF_GATE_DRILL_TMP || tmpdir())) throw new Error('gate drill: no sandbox (AXF_GATE_DRILL_SANDBOX must be a folder under the temp folder)');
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

/**
 * One real pass of the expected-state watchdog (deploy/expected-state/watchdog.mjs pass, not a dry run) over a faked
 * host: `observed` is what it "sees" (sessions, claude processes, the builds, the store count). Its kills are written
 * to a file instead of being done. → { run, kills: [{ kill: 'session' | 'process', name | pid }] }
 */
async function watchdogPass(observed, env = process.env) {
  const WD = await mod('deploy/expected-state/watchdog.mjs');
  writeFileSync(env.AXF_EXPECTED_STATE_OBSERVED, JSON.stringify(observed)); // axf-data: not data (a fixture in the drill's temp sandbox)
  const run = await WD.pass({ trigger: 'manual', dryRun: false, env });
  let kills = []; try { kills = readFileSync(env.AXF_EXPECTED_STATE_ACT_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { kills = []; }
  return { run, kills };
}
const OLD = '2026-12-01T09:00:00.000Z'; // three hours before the drill's clock: far past the watchdog's grace
/** A session read for life and found dead: it holds no agent slot, no claude runs in it and it has no log. The watchdog stops a session only after that reading. */
const DEAD = { checked: true, slot: null, claude: false, lastSeenAt: '' };
/** What a healthy host shows the watchdog: one open build with its session, the check-in, the keepalive, the autofixer. */
const healthyHost = () => ({
  storeCount: 3, storeError: '',
  builds: [{ id: 'drill-open-build', status: 'building', flow: 'pipeline-2', pr: '', deleted: false, sessions: [] }, { id: 'drill-done-build', status: 'landed', flow: 'pipeline-2', pr: '', deleted: false, sessions: [] }],
  sessions: [{ name: 'axf-drill-open-build--joey', createdAt: OLD }, { name: 'axf-claude-loop--rachel', createdAt: OLD }, { name: 'keepalive', createdAt: OLD }, { name: 'axf-pipeline-autofixer-run--rhonda', createdAt: OLD }, { name: 'brett-shell', createdAt: OLD }],
  processes: [{ pid: 700001, args: 'claude -p --model claude-opus-5-5', session: 'axf-drill-open-build--joey', container: false, startedAt: OLD }],
});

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
  {
    id: 'rogue-session',
    label: 'VPS watchdog: a tmux session that belongs to no open build is stopped',
    plants: 'an axf-* tmux session named after a build that does not exist, and one of a build that already landed, beside the sessions that may run',
    async run(env = process.env) {
      const host = healthyHost();
      host.sessions.push({ name: 'axf-drill-rogue-thing--x', createdAt: OLD, life: DEAD }, { name: 'axf-drill-done-build--joey', createdAt: OLD, life: DEAD });
      const { run, kills } = await watchdogPass(host, env);
      const killed = kills.filter((k) => k.kill === 'session').map((k) => k.name).sort();
      const want = ['axf-drill-done-build--joey', 'axf-drill-rogue-thing--x'];
      if (JSON.stringify(killed) !== JSON.stringify(want)) return verdict(false, `stopped ${JSON.stringify(killed)}, wanted exactly ${JSON.stringify(want)} (${(run.lines || []).slice(0, 3).join(' | ')})`);
      if (kills.some((k) => k.kill === 'process')) return verdict(false, `it also stopped a claude process of an open build: ${JSON.stringify(kills)}`);
      return verdict(true, 'the two stray sessions were stopped; the open build\'s session, the check-in, the keepalive, the autofixer and Brett\'s shell were left alone');
    },
  },
  {
    id: 'stray-claude',
    label: 'VPS watchdog: a stray claude -p outside every session is stopped',
    plants: 'a claude -p process outside tmux and outside docker, beside one inside a container and one in an open build\'s session',
    async run(env = process.env) {
      const host = healthyHost();
      host.processes.push({ pid: 700002, args: 'claude -p do something nobody asked for', session: '', container: false, startedAt: OLD }, { pid: 700003, args: 'claude -p the console\'s own run', session: '', container: true, startedAt: OLD });
      const { run, kills } = await watchdogPass(host, env);
      const pids = kills.filter((k) => k.kill === 'process').map((k) => k.pid);
      if (JSON.stringify(pids) !== '[700002]') return verdict(false, `stopped processes ${JSON.stringify(pids)}, wanted exactly [700002] (${(run.lines || []).slice(0, 3).join(' | ')})`);
      if (kills.some((k) => k.kill === 'session')) return verdict(false, `it also stopped a session that may run: ${JSON.stringify(kills)}`);
      return verdict(true, 'the stray process was stopped; the one in a container was only reported and the open build\'s own claude was left alone');
    },
  },
  {
    id: 'store-unreadable',
    label: 'VPS watchdog: an unreadable builds store stops nothing and is reported',
    plants: 'a builds store that does not answer, with stray sessions and a stray claude -p on the host',
    async run(env = process.env) {
      const host = { ...healthyHost(), builds: [], storeCount: null, storeError: 'EACCES: the store did not answer' };
      host.sessions.push({ name: 'axf-drill-rogue-thing--x', createdAt: OLD });
      host.processes.push({ pid: 700002, args: 'claude -p stray', session: '', container: false, startedAt: OLD });
      const { run, kills } = await watchdogPass(host, env);
      const WD = await mod('deploy/expected-state/watchdog.mjs');
      if (kills.length) return verdict(false, `with no builds to judge by, it stopped ${JSON.stringify(kills)}: every session looks orphaned when the store is away`);
      const said = (run.actions || []).find((a) => a.kind === 'store-unreadable');
      const last = WD.status({ dir: env.AXF_EXPECTED_STATE_DIR }).last || {};
      if (!said || !last.storeUnreadableSince) return verdict(false, `nothing was stopped, but the pass did not report the unreadable store (actions: ${(run.actions || []).map((a) => a.kind).join(', ') || 'none'})`);
      return verdict(true, `nothing was judged or stopped; the pass says "${str(said.why, 120)}" and the systems check item reads it (unreadable since ${last.storeUnreadableSince})`);
    },
  },
  {
    id: 'ci-red-fix-pr',
    label: 'CI gate: a red CI run becomes a fix PR, never a merge and never a re-run',
    plants: 'a finished build whose one CI run is red, in a scratch git repo with a fake GitHub, beside a build whose CI is green',
    async run() {
      const H = await mod('deploy/lander/test/helpers.mjs');
      const { tick } = await mod('deploy/lander/run.mjs'); const { memoryStore } = await mod('deploy/lander/store.mjs');
      const r = H.repo({ 'claude/drill-red': { 'red.txt': 'red\n' }, 'claude/drill-green': { 'green.txt': 'green\n' } });
      const redHead = H.sh(r.work, 'rev-parse', 'origin/claude/drill-red');
      const gh = H.github(r, (head) => [H.check('tests', head === redHead ? 'failure' : 'success', { id: 7 }), H.check('lint', 'success', { id: 8 })]); gh.logs[7] = 'FAIL tests: expected 1, got 2';
      const now = H.clock();
      const store = memoryStore([H.one('drill-red', 'claude/drill-red', { completedAt: '2026-11-19T11:00:00.000Z' }), H.one('drill-green', 'claude/drill-green', { completedAt: '2026-11-19T11:30:00.000Z' })], { now });
      const fixPr = H.fixSessionFake(r, store, { finish: false });
      const opts = H.base(r, gh, store, now, { fixPr });
      for (let i = 0; i < 8 && H.byId(store, 'drill-green').status !== 'landed'; i++) { await tick(opts); now.add(2); }
      const red = H.byId(store, 'drill-red'); const fix = store.list.find((b) => b.fixFor?.build === 'drill-red');
      const merged = H.holds(r, 'origin/main', redHead);
      const reruns = gh.calls.filter((c) => /rerun-failed-jobs|dispatches/.test(c)).length;
      if (merged) return verdict(false, 'the build with red CI was merged into main');
      if (!(red.status === 'failed' && red.failure?.kind === 'ci-red' && red.failure.retry === 'fix-pr')) return verdict(false, `the red build is ${red.status} (${red.failure?.kind || 'no failure'}, next: ${red.failure?.retry || 'none'}), not waiting for a fix PR`);
      if (!fix || !red.fixPrs?.length || fixPr.jobs.length !== 1) return verdict(false, `no fix PR went out (fix build ${fix?.id || 'none'}, links ${red.fixPrs?.length || 0}, fix sessions ${fixPr.jobs.length})`);
      if (reruns) return verdict(false, `CI was started again on the red build (${reruns} call(s))`);
      if (H.byId(store, 'drill-green').status !== 'landed') return verdict(false, `the build with green CI did not land (${H.byId(store, 'drill-green').status}): the gate stops everything`);
      return verdict(true, `not merged, no CI re-run; fix build ${fix.id} went out on ${fix.branch} off main and is linked on the build; the green build behind it landed`);
    },
  },
  {
    id: 'credits-switch',
    label: 'Credits: an account that runs out moves the job to another account on the same model',
    plants: 'three fake Claude accounts; a Fable job\'s account answers "credit balance is too low" (simulated, no Claude call)',
    async run(env = process.env) {
      const { mkdirSync } = await import('node:fs');
      const creds = (n) => JSON.stringify({ claudeAiOauth: { accessToken: `fake-${n}`, refreshToken: `fake-${n}-r` } });
      for (const n of ['console', 'w1', 'w2']) { mkdirSync(join(env.AXF_CLAUDE_ACCOUNTS, n), { recursive: true }); writeFileSync(join(env.AXF_CLAUDE_ACCOUNTS, n, '.credentials.json'), creds(n)); } // axf-data: not data (fake accounts in the drill's temp sandbox)
      mkdirSync(env.AXF_CLAUDE_HOME, { recursive: true }); mkdirSync(env.AXF_CLAUDE_WORKERS, { recursive: true });
      writeFileSync(join(env.AXF_CLAUDE_ACCOUNTS, '.active'), 'console\n'); writeFileSync(join(env.AXF_CLAUDE_HOME, '.credentials.json'), creds('console')); // axf-data: not data (fake credentials in the drill's temp sandbox)
      const X = await mod('deploy/claude-workers.mjs'); const S = await mod('deploy/account-switch.mjs');
      writeFileSync(join(env.AXF_CLAUDE_WORKERS, 'workers.json'), JSON.stringify({ $axf: X.SCHEMA, workers: ['w1', 'w2'] })); // axf-data: not data (a fake workers config in the drill's temp sandbox)
      const now = Date.parse(AT_NOW);
      const sw = S.switchJob({ job: 'axf-drill-job', jobKind: 'build-step', build: 'drill-build', step: 's1', from: 'w1', model: 'fable', text: 'Credit balance is too low', session: 'axf-drill-job' }, env, now);
      const out = X.status(env, now).accounts.find((a) => a.name === 'w1');
      if (!(sw.to && sw.to !== 'w1' && sw.record.outcome === 'switched' && sw.record.model === 'fable' && sw.record.why === 'credits')) return verdict(false, `the job was not moved: ${JSON.stringify({ to: sw.to || '', outcome: sw.record?.outcome, why: sw.record?.why, wait: sw.wait?.reason || '' })}`);
      if (!out.limited) return verdict(false, 'the account that ran out was not taken out: the next job would go straight back to it');
      // nobody left with the model: the job must wait with a record, never vanish and never drop to another model
      const wait = S.switchJob({ job: 'axf-drill-job-2', jobKind: 'build-step', build: 'drill-build', step: 's2', from: sw.to, model: 'fable', text: 'Credit balance is too low', exclude: ['w1', 'w2', 'console'] }, env, now);
      if (!(wait.wait && wait.record.outcome === 'waiting' && wait.record.model === 'fable')) return verdict(false, `with no account left the job did not wait on its model: ${JSON.stringify({ to: wait.to || '', outcome: wait.record?.outcome })}`);
      return verdict(true, `w1 ran out of credit: the Fable job moved to ${sw.to} on Fable and w1 is out until ${str(out.limited.until, 16)}; with no account left the next job waits on Fable (${wait.wait.reason})`);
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

// ------------------------------------------------------------------ the service: the last report, run requests, the miss alert

/** Where the last report and the run requests live: the hub data folder the host and the console's container share. */
export function drillDir(env = process.env) {
  if (env.AXF_GATE_DRILL_DIR) return resolve(env.AXF_GATE_DRILL_DIR);
  const projects = env.AXHUB_PROJECTS_DIR || '/projects';
  return existsSync(join(projects, 'amberx-axf', '_data')) ? join(projects, 'amberx-axf', '_data', 'gate-drill') : join(env.HOME || homedir(), '.axf', 'gate-drill');
}
export const drillFiles = (env = process.env) => { const d = drillDir(env); return { dir: d, last: join(d, 'last.json'), log: join(d, 'runs.jsonl'), request: join(d, 'run-request.json') }; };
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// axf-data: not data (host-local state of one host service, shared with the console through the hub data folder)
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, f); }

/** Is this the host the drill runs on (its timer is installed here)? AXF_GATE_DRILL_HOST=1|0 says so outright. */
export function onHost(env = process.env) {
  if (env.AXF_GATE_DRILL_HOST === '1') return true;
  if (env.AXF_GATE_DRILL_HOST === '0') return false;
  return existsSync(join(env.AXF_SYSTEMD_DIR || '/etc/systemd/system', 'axf-gate-drill.timer'));
}

/** The phone alert for a run with a miss (null when every gate was caught): source pipeline, key gate-drill:miss:<at>. */
export function missAlert(report) {
  const missed = (report?.gates ?? []).filter((g) => !g.caught);
  if (!missed.length) return null;
  return { source: 'pipeline', key: `gate-drill:miss:${report.at}`, severity: 'error', link: 'view:pipeline/view=services',
    title: `Gate drill: ${missed.length} of ${report.total} gate${report.total === 1 ? '' : 's'} missed (${missed.map((g) => g.id).join(', ')})`,
    body: [...missed.slice(0, 8).map((g) => `• ${g.label || g.id}: ${str(g.detail, 240)}`), 'A missed gate lets through what it is there to stop. Run it again: node deploy/gate-drill/drill.mjs run'].join('\n').slice(0, 1500),
    meta: { kind: 'gate-drill.miss', missed: missed.map((g) => g.id).join(', ').slice(0, 400), total: report.total, by: str(report.by, 80) } }; // flat: the console refuses nested meta
}
/**
 * Send one alert to the console's alert hub (axf.notify@1: the Notifications panel controls it). Never throws.
 * AXF_GATE_DRILL_NOTIFY_LOG=<file> records it instead (tests); AXF_PIPELINE_CONSOLE=off sends nothing.
 */
export function postAlert(alert, env = process.env) {
  if (!alert) return { sent: false };
  if (env.AXF_GATE_DRILL_NOTIFY_LOG) { appendFileSync(env.AXF_GATE_DRILL_NOTIFY_LOG, `${JSON.stringify(alert)}\n`); return { sent: true, key: alert.key }; } // axf-data: not data (test sink)
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  if (name === 'off') return { sent: false, why: 'AXF_PIPELINE_CONSOLE=off' };
  const cmd = `curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}/api/alerts"`;
  try {
    const r = env.AXF_IN_CONSOLE === '1' ? spawnSync('sh', ['-c', cmd], { input: JSON.stringify(alert), timeout: 30e3, encoding: 'utf8', env }) : spawnSync('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: JSON.stringify(alert), timeout: 30e3, encoding: 'utf8' });
    const code = str(r.stdout).trim();
    return !r.error && r.status === 0 && /^2\d\d$/.test(code) ? { sent: true, key: alert.key } : { sent: false, why: code && code !== '000' ? `the console refused it (HTTP ${code})` : 'the console did not answer' };
  } catch (e) { return { sent: false, why: str(e?.message, 200) }; }
}

/** One run as the service does it: every gate, the report kept as the last run, one alert only on a miss. */
export function runAndKeep({ only = '', by = 'cli', notify = false, env = process.env, at = new Date().toISOString() } = {}) {
  const f = drillFiles(env);
  const report = { ...runAll({ only, env, at }), by: str(by, 80) };
  // a run of one gate is a spot check: it is answered and logged, but the last full report stays the nightly's
  if (!only) writeJson(f.last, report);
  try { mkdirSync(f.dir, { recursive: true }); appendFileSync(f.log, `${JSON.stringify({ at: report.at, by: report.by, only: report.only, total: report.total, caught: report.caught, missed: report.gates.filter((g) => !g.caught).map((g) => g.id) })}\n`); } catch { /* the log is a convenience */ } // axf-data: not data (a host-local journal of drill runs beside the last report)
  if (notify && !report.ok) report.alert = postAlert(missAlert(report), env);
  return report;
}

/** The last full report, with how old it is. → { ran: false } before the first run. */
export function lastRun(env = process.env, now = Date.now()) {
  const r = readJson(drillFiles(env).last);
  if (!r?.at) return { $axf: SCHEMA, ran: false, gates: GATES.map(({ id, label }) => ({ id, label })), requested: readJson(drillFiles(env).request)?.at || '' };
  return { ...r, ran: true, ageMin: Math.max(0, Math.round((now - Date.parse(r.at)) / 60e3)), requested: readJson(drillFiles(env).request)?.at || '' };
}

/** Ask the host for a run (the console's container cannot run the host's drill itself). */
export function requestRun({ by = 'console', env = process.env, at = new Date().toISOString() } = {}) {
  writeJson(drillFiles(env).request, { at, by: str(by, 80) });
  return { ok: true, requested: at, say: 'The VPS runs the gate drill within a minute; `last` shows the report.' };
}

async function main(argv) {
  const json = argv.includes('--json');
  const gi = argv.indexOf('--gate'); const only = gi >= 0 ? str(argv[gi + 1], 80) : '';
  const bi = argv.indexOf('--by'); const by = (bi >= 0 && str(argv[bi + 1], 80)) || process.env.AXF_ACTOR || 'cli';
  const [cmd = 'run'] = argv.filter((a, i) => !a.startsWith('--') && !(gi >= 0 && i === gi + 1) && !(bi >= 0 && i === bi + 1));
  const print = (o, text) => console.log(json ? JSON.stringify(o) : text);
  await loadExtra();
  if (cmd === '_gate') { const id = argv[argv.indexOf('_gate') + 1]; console.log(JSON.stringify(await runGateHere(id))); return; }
  if (cmd === 'list') return print({ ok: true, gates: GATES.map(({ id, label, plants }) => ({ id, label, plants })) }, GATES.map((g) => `${g.id.padEnd(18)} ${g.label}\n${' '.repeat(19)}plants: ${g.plants}`).join('\n'));
  if (cmd === 'run') {
    if (only && !GATES.some((g) => g.id === only)) { process.exitCode = 2; return print({ ok: false, error: `no gate "${only}" (${GATES.map((g) => g.id).join(', ')})` }, `no gate "${only}": ${GATES.map((g) => g.id).join(', ')}`); }
    // a request left by the console is answered by this run (the path unit starts `run --requested`)
    const f = drillFiles(); const asked = argv.includes('--requested') ? readJson(f.request) : null;
    if (argv.includes('--requested')) { if (!asked?.at) return print({ ok: true, ran: false, why: 'no run was asked for' }, 'no run was asked for'); rmSync(f.request, { force: true }); }
    const r = runAndKeep({ only, by: asked?.by || by, notify: argv.includes('--notify') || !!asked });
    if (!r.ok) process.exitCode = 1;
    return print(r, `${reportText(r)}${r.alert ? `\nalert: ${r.alert.sent ? 'sent' : `not sent (${r.alert.why || 'no answer'})`}` : ''}`);
  }
  if (cmd === 'last') {
    const r = lastRun();
    return print({ ok: true, ...r }, r.ran ? `last run ${r.at} by ${r.by || '?'} (${r.ageMin} min ago)\n${reportText(r)}` : 'the gate drill has not run yet on this host (node deploy/gate-drill/drill.mjs run)');
  }
  if (cmd === 'request') { const r = onHost() ? { ok: true, requested: '', say: 'this is the host: run it directly (drill.mjs run)' } : requestRun({ by }); return print(r, r.say); }
  process.exitCode = 2; print({ ok: false, error: `unknown command "${cmd}"` }, 'usage: drill.mjs run [--gate <id>] [--notify] [--by who] | last | list | request   [--json]');
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) await main(process.argv.slice(2));
