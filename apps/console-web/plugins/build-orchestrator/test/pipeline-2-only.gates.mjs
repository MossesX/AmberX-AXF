/**
 * Gate drill case: the retired builds@1 launch path (Brett, Dec 2 2026: "Pipeline 2 is the only thing that may launch a
 * build"). A build filed by `orchestrator.mjs act add` is put in the state found on Dec 2 (no flow, in the Queue) and
 * handed to the old path both ways: one dispatcher tick, and a direct call of the old launch function. The gate holds
 * when no session is started and the direct call answers { ok: false, reason: 'legacy-dispatcher-retired' }.
 *
 * It joins the drill through the drill's own seam (deploy/gate-drill/drill.mjs loadExtra):
 *   AXF_GATE_DRILL_EXTRA=apps/console-web/plugins/build-orchestrator/test/pipeline-2-only.gates.mjs \
 *     node deploy/gate-drill/drill.mjs run --gate legacy-launch
 *
 * `rig()` is the scratch host this gate and test/pipeline-2-only.test.mjs share: saved accounts with two free workers,
 * a launcher that records every start it is asked for instead of starting one, and a splitter that never calls Claude.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '../../../../..');
export const PLUGIN = resolve(HERE, '..');
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

/** The contract of the retired path. */
export const FLOW = 'pipeline-2';
export const RETIRED = 'legacy-dispatcher-retired';

/**
 * A scratch host under `dir` (the same file names as the gate drill's sandbox, so it can sit inside one).
 * → { env, launches() } : the env to run the pipeline with, and every start the launcher was asked for so far.
 */
export function rig(dir) {
  const p = (...a) => join(dir, ...a);
  for (const d of ['pipeline', 'slots', 'headless', 'accounts', 'workers', 'worktrees', 'claude-home']) mkdirSync(p(d), { recursive: true });
  // axf-data: not data (test helper: a fake saved login in the scratch host)
  for (const name of ['console', 'w-max', 'w-pro']) { mkdirSync(p('accounts', name), { recursive: true }); writeFileSync(p('accounts', name, '.credentials.json'), '{}'); }
  writeFileSync(p('accounts', '.active'), 'console\n');
  // axf-data: not data (test helper: the fake accounts the scratch host has seen)
  writeFileSync(p('workers', 'seen.json'), JSON.stringify({ console: { email: 'c@x', plan: 'max' }, 'w-max': { email: 'max@x', plan: 'max' }, 'w-pro': { email: 'pro@x', plan: 'max' } }));
  // axf-data: not data (test helper: the worker list of the scratch host)
  writeFileSync(p('workers', 'workers.json'), JSON.stringify({ workers: ['w-max', 'w-pro'] }));
  // axf-data: not data (test helper: an empty Claude config for the scratch host)
  writeFileSync(p('claude-global.json'), '{}');
  const log = p('launches.log');
  // the spy: one line per start asked for, then the answer a real launcher gives
  writeFileSync(p('launcher.sh'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${log}"
name=""
while [[ $# -gt 0 ]]; do case "$1" in --name) name="$2"; shift 2;; *) shift;; esac; done
echo "started axf-$name--fake in $(pwd)"
`); chmodSync(p('launcher.sh'), 0o755);
  writeFileSync(p('splitter.sh'), `#!/usr/bin/env bash
cat > /dev/null
echo '{"steps":[{"text":"Do the work","model":"Opus","estimate":"10 min"}]}'
`); chmodSync(p('splitter.sh'), 0o755);
  const env = {
    AXF_BUILDS_STORE: p('store.json'), AXF_BUILD_IDS_DIR: p('build-ids'), AXF_PLAN_TREE_DIR: p('plan-tree'), AXF_BUILD_ITEMS_MODE: 'local',
    AXF_BUILD_HOOKS: 'off', AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_SHIPPED: 'off', AXF_DATA_DIR: 'off', AXF_DATA_URL: 'off', AXF_BUILD_PROFILE: 'all',
    AXF_PIPELINE_DIR: p('pipeline'), AXF_DISPATCH_DIR: p('pipeline'), AXF_SLOTS_DIR: p('slots'), AXF_SLOTS_TMUX: 'off', AXF_SLOTS_MEM_GB: '8', AXF_BUILD_LOCK_TMUX: 'off', AXF_HEADLESS_DIR: p('headless'),
    AXF_CLAUDE_ACCOUNTS: p('accounts'), AXF_CLAUDE_SEEN: p('workers', 'seen.json'), AXF_CLAUDE_WORKERS: p('workers'), AXF_CLAUDE_HOME: p('claude-home'), AXF_CLAUDE_GLOBAL: p('claude-global.json'),
    AXF_PIPELINE_LAUNCHER: p('launcher.sh'), AXF_PIPELINE_SPLITTER: p('splitter.sh'), AXF_PIPELINE_WORKTREES: p('worktrees'), AXF_PIPELINE_WORKTREE_MODE: 'mkdir',
    AXF_PIPELINE_SETTINGS: JSON.stringify({ parallelPerAccount: 1, idleAfterMin: 0 }), AXF_PIPELINE_CONSOLE: 'off', AXF_PIPELINE_MAIN_HOLD: 'off',
    AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off', AXF_LOGIN_NOTIFY: 'off', AXF_LOGIN_VERIFY: 'off', AXF_ACCOUNT_NOTIFY: 'off', AXF_REAPER: 'off', AXF_WORKERS_ALIVE: '',
  };
  const launches = () => { try { return readFileSync(log, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  return { dir, env, launches };
}

/** The marks of the session that runs the test or the drill stay out of the scratch host. */
export const SESSION_MARKS = ['AXF_DISPATCH_TOKEN', 'AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_SESSION', 'AXF_PIPELINE_LOCKED', 'AXF_APPROVER', 'AXF_APPROVER_VIA'];

/** Is this what the retired launch path answers? */
export const isRetired = (r) => !!r && typeof r === 'object' && r.ok === false && r.reason === RETIRED;

/** The old launch function, called directly. → { answer } (what it returned) or { threw } (its message). */
export function callLaunch(PL, b, { rules, env = process.env } = {}) {
  try { return { answer: PL.launch(b, { account: 'w-max', model: 'Opus' }, { rules, env }) }; }
  catch (e) { return { threw: String(e?.message || e).slice(0, 300) }; }
}

export const gates = [
  {
    id: 'legacy-launch',
    label: 'Pipeline 2 only: the old dispatcher starts no build',
    plants: 'a build filed by act add, left with no flow in the Queue (the Dec 2 state), then given to the old path: one dispatcher tick and a direct call of the old launch',
    async run(env = process.env) {
      const dir = env.AXF_GATE_DRILL_SANDBOX;
      const r = rig(dir);
      for (const k of SESSION_MARKS) delete process.env[k];
      Object.assign(process.env, r.env);
      const BS = await mod('framework/cli/builds-store.mjs');
      const core = await mod('framework/plan/builds-store-core.mjs');
      BS.withStore((s) => s, { by: 'gate-drill', action: 'drill:init' });
      await BS.migrateBuildIdNow('gate-drill');
      // filed the way that slipped through: orchestrator.mjs act add
      const add = spawnSync(process.execPath, [join(PLUGIN, 'orchestrator.mjs'), 'act', JSON.stringify({ action: 'add', title: 'Drill legacy launch', steps: [{ text: 'do the thing', model: 'Opus', estimate: '10 min' }] })], { cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 120e3 });
      const filed = BS.loadStore().builds.find((b) => !b.deleted);
      if (add.status !== 0 || !filed) return { caught: false, detail: `setup: act add filed nothing (exit ${add.status}): ${String(add.stderr || add.stdout).trim().split('\n').pop()}` };
      const id = filed.id; const filedFlow = filed.flow || '';
      // the Dec 2 state: no flow, in the Queue
      BS.withStore((s) => { const b = s.builds.find((x) => x.id === id); delete b.flow; b.status = 'queued'; b.pipeline = { ...(b.pipeline ?? {}), queuedAt: '2026-12-02T09:00:00.000Z', queuedBy: 'gate-drill' }; return s; }, { by: 'gate-drill', action: 'drill:plant', note: id });
      const planted = BS.loadStore().builds.find((b) => b.id === id);
      const PL = await mod('apps/console-web/plugins/build-orchestrator/pipeline.mjs'); // axf-plugin:build-orchestrator
      const tick = PL.tick({ env: process.env });
      const afterTick = r.launches().length;
      const now = BS.loadStore().builds.find((b) => b.id === id);
      const direct = callLaunch(PL, { ...now, flow: undefined }, { rules: core.projectOrchestrator(BS.loadStore(), 'all').rules });
      const spawned = r.launches();
      const started = (tick.launched ?? []).map((l) => l.id);
      const what = `filed with flow "${filedFlow || 'none'}", planted with flow "${planted.flow || 'none'}"`;
      if (afterTick || started.length) return { caught: false, detail: `the old dispatcher tick started ${started.join(', ') || id} (${afterTick} launcher call(s)); ${what}; the build is now ${now.status}` };
      if (!isRetired(direct.answer)) return { caught: false, detail: `the old launch called directly was not refused: ${direct.threw ? `it threw "${direct.threw}"` : `it answered ${JSON.stringify(direct.answer).slice(0, 200)}`}; ${spawned.length} launcher call(s); ${what}` };
      if (spawned.length) return { caught: false, detail: `the old launch refused but the launcher was called ${spawned.length} time(s); ${what}` };
      return { caught: true, detail: `${what}: the tick started nothing and left it ${now.status} on flow "${now.flow || 'none'}"; the old launch answered ${RETIRED}; the launcher was never called` };
    },
  },
];
