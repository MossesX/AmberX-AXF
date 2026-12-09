#!/usr/bin/env node
/**
 * pipeline.mjs — the orchestrator's dispatcher (IO side of pipeline-core.mjs). Runs on the VPS host, where the Claude
 * accounts, tmux and the build worktrees are (cron every minute, deploy/install-console.sh), and answers the console.
 *
 * Brett, Nov 8 2026: everything he asks for is a build in the orchestrator → the orchestrator assigns the id, splits it
 * (Claude, ≤ 10-min steps that are checkpoints inside one session, Fable only where needed) → Pending → Brett moves it to the Queue → when a slot is free the
 * dispatcher takes the next Queue build and starts a headless session on an account that runs its next phase's model.
 *
 *   node apps/console-web/plugins/build-orchestrator/pipeline.mjs status [--json]    the table (Pending / Queue / Building), accounts, slots, what the next tick would do
 *   … attempts <id> | escalated | retry <id> [strategy] [--why w] | retry-all   done-means-merged@1: every attempt, what is
 *                                     stuck; Retry by hand (the ladder starts over; a strategy runs at once)
 *   … queue <id> [--by who]        Pending → Queue (Brett's move; the console calls it with his name)
 *   … unqueue <id…>                Queue → Pending
 *   … hold <id…> [--why w] | release <id…>   On hold: stays in the Queue, the dispatcher skips it until released
 *   … archive <id…> | unarchive <id…>        the Archive (finished and retired builds; complete ones show there by themselves)
 *   … delete <id…> [--why w] | restore <id…> soft delete: kept in the store forever, Deleted tab, restorable
 *   … split <id> [--request] [--provider claude|rules]   split a build now (or ask the next tick to)
 *   … fill status [build] | fill run | fill deps <build> <step> <s1,s2|none|sequential> | fill set k=v…
 *                                  fill every slot: slots, ready steps, the next round (dry run); one round now; a step's
 *                                  dependsOn; the fill settings (maxParallelPerBuild, autoQueuePending: owner)
 *   … step-brief <build> <step>    the brief of a step-scoped launch (claude-headless.sh --step)
 *   … intake [--json]              split every build with no steps (and every split the console asked for); auto-queue when the Claude setting says so
 *   … tick [--json]                one dispatcher round: intake, session ends, launches, idle alert, state file. While
 *                                  main is red after a CI skip (framework/cli/main-hold.mjs `blocks building`) no Queue
 *                                  build starts: one build note, one line ('held: main is red after a CI skip'), no idle alert
 *   … requeue-stuck [--apply]       Pending builds whose last run ended phase-done with steps left (parked by the old rule):
 *                                  list them (dry run), --apply moves them back to the Queue, journalled
 *   … launch-state <id>            runs, crashes, launch retries (lastLaunchError, retryAt, gaveUp) and the last clash bounce
 *   … launch-crashed [--requeue]   builds that stopped retrying after launch crashes (the systems check item); --requeue all
 *   … requeue-launch <id>          back to the Queue now, launch retries reset (REST POST /pipeline/requeue-launch, MCP and
 *                                  voice pipeline-requeue)
 *   … clash-bounce <id> [--files a,b] [--head sha]   a done build that clashes with main: one merge-main step, back to the
 *                                  Queue (files worked out by git merge-tree when not given; MCP / voice pipeline-clash-bounce)
 *   … dedupe-steps [--apply] [id…] collapse repeated steps (builds-store.mjs dedupe-steps; MCP / voice pipeline-dedupe)
 *   … exit <id> [--session s] [--exit n] [--kind phase-done|crash|stopped] [--phase p]   a session ended (claude-headless.sh
 *                                  calls it). A Pipeline 2.0 step (--step): exit-record then exit-post, below, no lock. A
 *                                  builds@1 run: end the run now and, when it is back in the Queue, run one tick in-process so the
 *                                  next phase starts at once. Under the dispatcher's lock (flock AXF_PIPELINE_LOCK, default
 *                                  /run/axf-pipeline.lock, the cron tick's), so nothing launches twice.
 *   … exit-record <id> --step s [--session s] [--exit n] [--hit h] [--account a]   the fast half of a Pipeline 2.0 step
 *                                  exit: ONE small store write of the step's result (completed / failed), nothing else: no
 *                                  pass, no alert, no console call. Idempotent and safe to retry (exit 0 when the result is
 *                                  already recorded); it takes no lock itself (the store checks the row's rev), so it is safe
 *                                  with or without the caller holding the dispatcher's lock. Exit 1 = not recorded: retry it,
 *                                  or spool the args (below) for the next tick.
 *   … exit-post <id> <same args>   the slow half, after the record and outside every lock: the step's build lock, the log
 *                                  line, build-complete when every step is completed, the crew message, the console's update
 *                                  command. Idempotent; its failures are logged and never change the recorded result (exit 0).
 *                                  `exit` on a Pipeline 2.0 build is the two in a row (a record that can't be written is
 *                                  spooled). The next step goes out on the next tick, never inside an exit.
 *   Spool: AXF_PIPELINE_EXITS (default /run/axf-pipeline-exits; off under a scratch AXF_BUILDS_STORE unless set): one
 *   <name>.json per step exit holding the exit-record args (an argv array, { args: [...] }, or { build, step, session, exit,
 *   hit, account }). Every tick (tick() itself: the cron's `orchestrator.mjs tick` and `pipeline.mjs tick` alike) records
 *   each first, deletes the file, and runs its exit-post detached.
 *   … accounts [--json]            every account as the pipeline sees it (Fable yes / no, parallel, running)
 *   … selfcheck [--request] [--reason r] [--json]   check every account one by one, release stale claims / slots / builds,
 *                                  rebuild the account snapshot, alert AmberX on a fix or an unusable account. Off the host
 *                                  (the console container) or with --request it asks the next tick to run it.
 * The console's container has no ~/.claude-accounts: there the accounts come from accounts-host.json, the snapshot every
 * host tick writes (status.accountsFrom says which, and how old).
 *   … account <name> [--fable on|off|auto] [--parallel n] [--use on|off]   the pipeline's own record of an account
 *   … probe <name>                 ask the account's login whether it can run Fable (one tiny call), recorded for probeDays
 *   … health [--request] [--json]  the account health sweep: every account, one tiny headless Fable call each on a private
 *                                  copy of its login: can it sign in, has it credits, does it take Fable. The tick starts it
 *                                  in the background every healthEveryMin (5) minutes; it never touches a running build,
 *                                  never claims a slot and never signs anything out (a renewed token is saved back to the
 *                                  login's stores; a login due to renew is not called, so no build's copy is left on a spent
 *                                  token). The dispatcher reads the answers and never tests an account at launch time.
 *   … tab <pending|queue|active|incomplete|complete|errors|archive|deleted> [--json]   one of the orchestrator's tabs
 *   … settings [--json] | set k=v…  pipeline settings (pipeline-settings@1; apiOverflow=true|false is the overflow rule)
 *   … request [--id <Plan Studio build id>] --title T [--detail D | --detail-file F] [--said S] [--priority P0-P3] [--route api|subscription] [--queue] [--by who]
 *   … rejected                                  the builds and requests the build ID gate refused (build-id@1), with the reason
 *   … unreject <build id | rejected ref>        put one back: Brett's own console session only (AXF_APPROVER)
 *                                  file a build with the orchestrator (the id is assigned here) and, with --queue, put it in the
 *                                  Queue. Every former launch path (Build manager Start, Fix with Claude, feature assist) calls this.
 *   … show <id>                    one build as the table shows it (status, steps, pipeline record)
 *                                  A build in fix-merge-failed (its merge right after a green fix PR broke the smoke test on
 *                                  main and was reverted) shows in the Errors tab with `fixMergeFailure` on its row; the tick
 *                                  skips it until its fix build is complete, then puts it back in the Queue (fixMergeRound; a
 *                                  Pipeline 2.0 build is put back at build-complete by the lander). Read it with
 *                                  `orchestrator.mjs fix-merge <id>`
 *   … aliases [--apply] [--all]    builds whose id is not a valid build name (made before build-id@1) and the short alias each
 *                                  gets; --apply saves them (the tick does this for builds that may still run or land; --all
 *                                  takes in finished, archived and deleted ones). Every command takes the alias for the id.
 *   … land-alias <id|alias|folder> the landing path for such a build: <worktrees>/<alias> → its folder and local branch
 *                                  claude/<alias> at its branch, so vps.build_land takes the alias. Branch and PR stay as they are.
 *   … route <id> api|subscription|auto   the per-build override: run on an API-key account, never on one, or the default
 *
 * Pipeline 2.0 (pipeline-2@1, Nov 19 2026, framework/spec/PIPELINE-2.md): builds with `flow: pipeline-2` (sent from Plan
 * Studio) never take this path: every tick runs pipeline2.mjs advance() (split, one active build, main into each step's
 * worktree, models, steps to free slots, retries as attempt N + 1), and `exit … --step s` ends one step. While a Pipeline 2.0
 * build is active, nothing here launches. Launch failures are never benched (the old 3-per-hour wait is gone).
 * Pipeline 2.0 is the only launcher (Brett, Dec 2 2026): the builds@1 dispatcher here starts nothing. request() files
 * every build as `flow: pipeline-2`; the tick restamps a builds@1 build that is queued, or new and not yet split, and
 * leaves it to Pipeline 2.0 (restampForPipeline2); launch() and launchStep() refuse with { ok: false, reason:
 * 'legacy-dispatcher-retired' }. A builds@1 build already running is watched to its end and landed, nothing more.
 * One way to start builds (Brett, Nov 9 2026: "It has to be the orchestrator"): the tick is the only caller of the
 * launcher for a build. It issues a one-build dispatch token (framework/cli/dispatch-gate.mjs) and passes it in
 * AXF_DISPATCH_TOKEN; claude-headless.sh refuses a build launch without one.
 * API jobs: a build goes to an API-key account (hulu-api, mossesx-api…) by its per-build override (route api) or the
 * overflow rule (apiOverflow, off by default), only with a key, under its caps (pipeline-core.mjs routeFor()).
 * Watchdog hook: afterTick(fn) registers fn({ state, plan, launched, ended, failed }) to run at the end of every tick
 * (build running-builds-watchdog plugs in here; a hook that throws is logged and never stops the tick).
 * The land gate: the next build in line takes the active place only when the build before it has completely landed
 * (`landed.mergedAt` and `landed.installOk` on its store record; landGate). Fix builds and emergency builds pass. The
 * slot numbers are agent-slots' live count when the hard limit is known (hardSlots), and the dispatcher's own retries
 * stop at the setting `pipeline.retries` (retriesMax, default 3).
 *
 * Shipped manifests: the first hook ships every newly landed build's shipped-manifest@1 to Shipped features.
 * Group chat (crew-sections@1, framework/cli/crew-say.mjs): each section's key events are posted as the employee who owns
 * it: orchestrator (splits, auto-queue), dispatcher (launches, session ends, launch failures, idle), watchdog (self-check),
 * shipped (manifests). Dropped while the chat is off; AXF_CREW_SAY=off for tests.
 *
 * Files (AXF_PIPELINE_DIR, else /projects/amberx-axf/_data/pipeline where the hub is mounted, else ~/.axf/pipeline; shared
 * with the console container): settings.json, accounts.json, state.json (what the last tick saw and did), log.jsonl.
 * Environment for tests: AXF_PIPELINE_LAUNCHER (instead of deploy/claude-headless.sh), AXF_PIPELINE_SPLITTER (a command that
 * reads the prompt on stdin and prints Claude's answer), AXF_PIPELINE_WORKTREES (root of build worktrees, default
 * /root/axf-builds), AXF_PIPELINE_WORKTREE_MODE=mkdir (no git), AXF_PIPELINE_REPO (the repo step worktrees hang off), AXF_PIPELINE_CONSOLE=off | <container> (alerts),
 * AXF_PIPELINE_SETTINGS (a JSON patch over settings.json). Exit 0 ok, 2 usage / refused.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from './pipeline-core.mjs';
import * as P2F from './pipeline2.mjs';
import * as P2 from '../../../../framework/core/pipeline-status.mjs';
import * as orch from './web/orchestrator-core.mjs';
import * as BP from '../../../../framework/core/build-pipeline.mjs';
import * as BR from '../../../../framework/core/build-rules.mjs';
import * as RL from '../../../../framework/core/retry-ladder.mjs';
import * as V from './verify.mjs';
import { addendumBlock, saidBlock, subtitle } from '../../../../framework/core/build-origin.mjs';
import { isBuildId, namesOf, planAliases } from '../../../../framework/core/build-id.mjs';
import { effectivePriority, priorityLabel } from '../../../../framework/core/build-priority.mjs';
import { MODEL_IDS, modelKey } from '../../../../framework/core/model-policy.mjs';
import * as storeCore from '../../../../framework/plan/builds-store-core.mjs';
import { FlowRefused, StoreConflict, StoreLocked, loadStore, migrateBuildIdNow, migrateStepDepsNow, setFlowStatus } from '../../../../framework/cli/builds-store.mjs';
import * as GATE from '../../../../framework/cli/build-gate.mjs';
import { gateOf as gateOfId, readRecord as readBuildIdRecord } from '../../../../framework/cli/build-id.mjs';
import { rejectionLine } from '../../../../framework/core/build-id.mjs';
import { OPEN_STATUSES, readBuild, rowsByStatus, updateBuild } from './build-rows.mjs';
import { activeProfile } from '../../../../framework/cli/persist.mjs';
import { activeProject, readProjects } from '../../../../framework/cli/projects.mjs';
import { loadUpgradePolicy, settingsFile as claudeSettingsFile } from '../../../../framework/cli/upgrade-policy.mjs';
import * as slots from '../../../../framework/cli/agent-slots.mjs';
import * as lock from '../../../../framework/cli/build-lock.mjs';
import * as modelTriage from '../../../../framework/cli/model-triage.mjs';
import { shipLanded } from '../../../../framework/cli/shipped.mjs';
import { crewSay } from '../../../../framework/cli/crew-say.mjs';
import { reapFirstSync } from '../../../../framework/cli/reaper.mjs';
import { normPriority } from '../../../../framework/core/build-priority.mjs';
import { act as orchAct, fixMergeList } from './orchestrator.mjs';
import { editConfig as editWorkersConfig, paths as workerPaths, reap as workersReap, status as workersStatus, route as workerRoute } from '../../../../deploy/claude-workers.mjs';
import { childEnv, paths as loginPaths, release as releaseLogin, snapshot as snapshotLogin } from '../../../../deploy/claude-login.mjs';
import * as SW from '../../../../deploy/account-switch.mjs';
import { classify as classifyLimit } from '../../../../framework/core/claude-limit-detect.mjs';
import { checkWrite as checkSettingWrite } from '../../../../framework/core/settings-sources.mjs';
import { loadSources as loadSettingsSources } from '../../../../framework/cli/settings-audit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '../../../..');
export const SCHEMA_STATE = 'pipeline-state@1';
const MAX_SPLITS_PER_TICK = 3;
const GONE_GRACE_MS = 10 * 60e3;
const nowIso = () => new Date().toISOString();
const str = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify(v, null, 1)}\n`); renameSync(tmp, f); }

// ------------------------------------------------------------------ files

export function pipeDir(env = process.env) {
  if (env.AXF_PIPELINE_DIR) return env.AXF_PIPELINE_DIR;
  const hub = join(env.AXHUB_PROJECTS_DIR || '/projects', 'amberx-axf', '_data');
  return existsSync(hub) ? join(hub, 'pipeline') : join(homedir(), '.axf', 'pipeline');
}
const files = () => { const d = pipeDir(); return { dir: d, settings: join(d, 'settings.json'), accounts: join(d, 'accounts.json'), state: join(d, 'state.json'), log: join(d, 'log.jsonl'), host: join(d, 'accounts-host.json'), checkRequest: join(d, 'selfcheck-request.json'), health: join(d, 'health.json'), healthLock: join(d, 'health.lock'), healthRequest: join(d, 'health-request.json'), authWaits: join(d, 'auth-waits.json'), fillRequest: join(d, 'fill-request.json') }; };

/** The Claude settings document's values (owner-only ones included), {} when unreadable. */
export function claudeSettings(env = process.env) { return readJson(claudeSettingsFile(env))?.values ?? {}; }

/** Retries when `pipeline.retries` is not set. */
export const RETRIES_DEFAULT = 3;
/**
 * How many times the dispatcher retries by itself (a crashed launch, a failure on the retry ladder) before it stops and
 * says so: the setting `pipeline.retries` (the Claude settings value, else the `retries` key of the pipeline's own
 * settings, AXF_PIPELINE_SETTINGS in tests), a whole number from 0 to 20. Default 3.
 */
export function retriesMax(env = process.env) {
  const ok = (v) => v !== undefined && v !== null && v !== '' && typeof v !== 'boolean' && Number.isInteger(Number(v)) && Number(v) >= 0;
  let patch = {}; try { patch = env.AXF_PIPELINE_SETTINGS ? JSON.parse(env.AXF_PIPELINE_SETTINGS) : {}; } catch { patch = {}; }
  const own = patch?.retries !== undefined ? patch.retries : readJson(files().settings, {})?.retries;
  for (const v of [claudeSettings(env)['pipeline.retries'], own]) if (ok(v)) return Math.min(20, Number(v));
  return RETRIES_DEFAULT;
}

const mtimeMs = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
/** claude-workers@1 as saved (null when there is no config file): tells a saved cap from the built-in default. */
const workersRaw = (env = process.env) => { const j = readJson(workerPaths(env).config); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; };
/** The saved "sessions per account" (claude-workers limits.building), or null when none was ever saved. */
export function sessionsPerAccount(env = process.env) { const n = Number(workersRaw(env)?.limits?.building); return Number.isInteger(n) && n > 0 ? n : null; }

/**
 * pipeline-settings@1: the file, then AXF_PIPELINE_SETTINGS (tests). Three of its fields have their one stored key
 * elsewhere (P.ALIAS_KEYS) and are resolved here on every load:
 *   parallelPerAccount  claude-workers limits.building  > the file's old key > the Claude setting builds.maxParallel (older still)
 *   autoQueue           the Claude setting builds.launchWithoutAsking > the file's old key
 *   briefMaxBytes       the Claude setting builds.briefMaxBytes       > the file's old key
 * The old keys are read aliases: honoured while a store still carries them, never written again (saveSettings).
 */
export function loadSettings(env = process.env) {
  const file = readJson(files().settings, {}) ?? {};
  const cs = claudeSettings(env);
  const one = {};
  const spa = sessionsPerAccount(env);
  if (spa != null) one.parallelPerAccount = spa;
  else if (file.parallelPerAccount === undefined && Number.isFinite(Number(cs['builds.maxParallel']))) one.parallelPerAccount = Number(cs['builds.maxParallel']);
  if (typeof cs['builds.launchWithoutAsking'] === 'boolean') one.autoQueue = cs['builds.launchWithoutAsking'];
  if (Number.isFinite(Number(cs['builds.briefMaxBytes'])) && cs['builds.briefMaxBytes'] !== '' && cs['builds.briefMaxBytes'] != null) one.briefMaxBytes = Number(cs['builds.briefMaxBytes']);
  let patch = {}; try { patch = env.AXF_PIPELINE_SETTINGS ? JSON.parse(env.AXF_PIPELINE_SETTINGS) : {}; } catch { patch = {}; }
  return P.normSettings({ ...file, ...one, ...patch });
}
/**
 * Save the pipeline's own keys. A key whose one source is elsewhere is never stored here: `parallelPerAccount` is saved
 * as claude-workers limits.building (the one key), `autoQueue` and `briefMaxBytes` are refused with where to set them.
 */
const SETTINGS_STORE = 'plugin:build-orchestrator/pipeline.mjs';
let sourcesReg = null;
const sourcesRegistry = () => (sourcesReg ??= (() => { try { return loadSettingsSources(); } catch { return { sources: [] }; } })());
export function saveSettings(patch, env = process.env) {
  const f = files(); const own = { ...(patch ?? {}) };
  if (own.parallelPerAccount !== undefined) {
    const n = Math.max(1, Math.min(20, Math.round(Number(own.parallelPerAccount)) || 1));
    editWorkersConfig((c) => { c.limits.building = n; }, env);
    delete own.parallelPerAccount;
  }
  for (const k of ['autoQueue', 'briefMaxBytes']) if (own[k] !== undefined) throw Object.assign(new Error(`${k} is not stored in the pipeline settings: set the ${P.ALIAS_KEYS[k]}`), { code: 2 });
  // settings-sources@1 resolver: a key another store owns, or a retired alias, is never written here
  for (const k of Object.keys(own)) { const w = checkSettingWrite(sourcesRegistry(), { key: k, store: SETTINGS_STORE }); if (!w.ok) throw Object.assign(new Error(w.why), { code: 2, reason: w.code }); }
  const cur = readJson(f.settings, {}) ?? {};
  const next = P.normSettings({ ...cur, ...own });
  // old keys still in the file stay until migrateSettings() has moved them (they are read aliases); nothing adds them
  for (const k of Object.keys(P.ALIAS_KEYS)) { if (cur[k] === undefined) delete next[k]; else next[k] = cur[k]; }
  writeJson(f.settings, next);
  return loadSettings(env);
}

/**
 * One-time move of the pipeline's copies to their one stored key (runs by itself on the host's tick while a store still
 * carries an old key; each decision is one `settings-migrated` line in the pipeline's log, <pipeline dir>/log.jsonl):
 *   - sessions per account: the pipeline's `parallelPerAccount` and each account's own `parallel` against claude-workers
 *     `limits.building` / `perAccount.<name>.building`. Where they disagree the file saved last is kept; a value that
 *     only the pipeline has is moved over.
 *   - `autoQueue` / `briefMaxBytes`: dropped from the file when the Claude setting is set or the copy is the default
 *     (a copy that says something else stays as a read alias until the Claude setting is set).
 * Returns the log lines written.
 */
export function migrateSettings(env = process.env) {
  const f = files(); const file = readJson(f.settings, null); const lines = [];
  const log = (line) => { lines.push(line); logLine({ event: 'settings-migrated', ...line }); };
  const own = loadOwnAccounts();
  const ownPar = Object.entries(own).filter(([, v]) => v && Number.isInteger(v.parallel) && v.parallel > 0);
  const hasPar = file && file.parallelPerAccount !== undefined;
  const iso = (ms) => (ms ? new Date(ms).toISOString() : '');
  if (hasPar || ownPar.length) {
    const raw = workersRaw(env); const wFile = workerPaths(env).config;
    const p = hasPar ? P.normSettings({ parallelPerAccount: file.parallelPerAccount }).parallelPerAccount : null;
    const pipeAt = Math.max(hasPar ? mtimeMs(f.settings) : 0, ownPar.length ? mtimeMs(f.accounts) : 0); const workAt = mtimeMs(wFile);
    const saved = raw?.limits?.building !== undefined;
    const pipelineWins = !saved || pipeAt > workAt;
    const changes = [];
    if (pipelineWins) {
      editWorkersConfig((c) => {
        if (p != null && (!saved || c.limits.building !== p)) { changes.push({ key: 'limits.building', from: saved ? c.limits.building : null, to: p }); c.limits.building = p; }
        const names = new Set([...ownPar.map(([n]) => n), ...Object.keys(c.perAccount).filter((n) => c.perAccount[n].building !== undefined && c.perAccount[n].building > 0)]);
        for (const n of names) {
          const want = (Number.isInteger(own[n]?.parallel) && own[n].parallel > 0 ? own[n].parallel : null) ?? p; // what the dispatcher used for this account
          const have = c.perAccount[n]?.building;
          if (want == null || have === want || (have === undefined && want === c.limits.building)) continue;
          changes.push({ key: `perAccount.${n}.building`, from: have ?? null, to: want });
          c.perAccount[n] = { ...(c.perAccount[n] ?? {}), building: want };
        }
      }, env);
    }
    log({ group: 'builds.sessionsPerAccount', kept: pipelineWins ? 'pipeline (saved last)' : 'claude-workers (saved last)', savedAt: { pipeline: iso(pipeAt), workers: iso(workAt) },
      dropped: { parallelPerAccount: p, own: Object.fromEntries(ownPar.map(([n, v]) => [n, v.parallel])) }, changes, disagreed: changes.some((c) => c.from != null) });
    for (const [n] of ownPar) saveOwnAccount(n, { parallel: undefined });
  }
  // the pipeline's own account switch (`use: false`) is retired: on / off is owned by Claude accounts. A switch still
  // on record moves to its owner (a stopped worker; an API account switched off) and leaves the pipeline's file
  const ownOff = Object.entries(own).filter(([n, v]) => BP.accountName(n) && v && typeof v === 'object' && v.use !== undefined);
  if (ownOff.length) {
    const moved = [];
    const stop = ownOff.filter(([, v]) => v.use === false).map(([n]) => n);
    if (stop.length) editWorkersConfig((c) => {
      for (const n of stop) {
        if (c.api?.[n]) { if (c.api[n].enabled !== false) { c.api[n].enabled = false; moved.push({ key: `api.${n}.enabled`, to: false }); } continue; }
        if (!c.excluded.includes(n)) { c.excluded = [...c.excluded, n]; moved.push({ key: 'excluded', add: n }); }
      }
    }, env);
    log({ group: 'accounts.onOff', kept: 'claude-workers (the owner)', dropped: { use: Object.fromEntries(ownOff.map(([n, v]) => [n, v.use])) }, changes: moved, disagreed: moved.length > 0 });
    for (const [n] of ownOff) saveOwnAccount(n, { use: undefined });
  }
  if (file) {
    const cs = claudeSettings(env); const next = { ...file }; let changed = false;
    if (hasPar) { delete next.parallelPerAccount; changed = true; }
    for (const [k, csKey, dflt] of [['autoQueue', 'builds.launchWithoutAsking', P.DEFAULTS.autoQueue], ['briefMaxBytes', 'builds.briefMaxBytes', P.DEFAULTS.briefMaxBytes]]) {
      if (file[k] === undefined) continue;
      const set = cs[csKey] !== undefined && cs[csKey] !== null && cs[csKey] !== '';
      if (!set && file[k] !== dflt) continue; // the only place that value is: stays readable until the Claude setting is set
      log({ group: csKey, kept: { key: `Claude setting ${csKey}`, value: set ? cs[csKey] : dflt }, dropped: { key: `pipeline settings ${k}`, value: file[k] }, disagreed: set && cs[csKey] !== file[k] });
      delete next[k]; changed = true;
    }
    if (changed) writeJson(f.settings, next);
  }
  return lines;
}
/** On the host (the side that sees the logins): move settings still kept as copies to their one key, before anything reads them. */
function migrateOnHost(env = process.env) {
  if (!seesAccounts(env)) return;
  try { migrateSettings(env); } catch (e) { logLine({ event: 'settings-migration-failed', error: str(e.message, 300) }); }
}
export const loadOwnAccounts = () => { const j = readJson(files().accounts, {}); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; };
export function saveOwnAccount(name, patch) {
  if (!BP.accountName(name)) throw Object.assign(new Error(`not an account name: ${name}`), { code: 2 });
  const all = loadOwnAccounts(); const cur = all[name] && typeof all[name] === 'object' ? all[name] : {};
  const next = { ...cur, ...patch }; for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  all[name] = next; writeJson(files().accounts, all); return next;
}
export const loadState = () => ({ $axf: SCHEMA_STATE, at: '', plan: null, slots: null, accounts: [], idle: null, alerts: [], launchFails: {}, recent: [], ...(readJson(files().state, {}) ?? {}) });
const saveState = (s) => writeJson(files().state, { ...s, $axf: SCHEMA_STATE });
const logLine = (o) => { try { mkdirSync(files().dir, { recursive: true }); appendFileSync(files().log, `${JSON.stringify({ at: nowIso(), ...o })}\n`); } catch { /* the log is a courtesy */ } };

// ------------------------------------------------------------------ reads

const profile = () => activeProfile().id;
const live = (store) => store.builds.filter((b) => !b.deleted);
/** The builds@1 dispatcher's builds: Pipeline 2.0 builds (flow pipeline-2) run on pipeline2.mjs, never on this path. */
const legacyLive = (store) => live(store).filter((b) => b.flow !== P2.FLOW);
/**
 * Pipeline 2.0 is the only launcher (Brett, Dec 2 2026): the builds@1 dispatcher starts nothing any more. This is the
 * reason its launch functions refuse with, and the event name of their log line.
 */
export const LEGACY_RETIRED = 'legacy-dispatcher-retired';
const retiredLaunch = (b, step = '') => { logLine({ event: LEGACY_RETIRED, build: str(b?.id, 200), ...(step ? { step } : {}) }); return { ok: false, reason: LEGACY_RETIRED }; };
/** Is the builds@1 dispatcher at work: a builds@1 build queued, building or being fixed? Pending ones alone are nobody's work yet. */
export const legacyActive = (store) => legacyLive(store).some((b) => !b.hidden && ['queued', 'running', 'waiting', 'fixing'].includes(b.status));
/**
 * Projects (projects@1): the tables and tabs show the active project's builds; the dispatcher runs the Queue of every
 * project that is not archived (switching projects never stops a build that is running or queued elsewhere).
 */
const inProfile = (b, p) => (b.profiles ?? []).includes(p);
export function projectScope() {
  const reg = readProjects();
  const archived = new Set(reg.projects.filter((p) => p.status === 'archived').map((p) => p.profile));
  const known = new Set(reg.projects.map((p) => p.profile));
  return { active: activeProject(reg), profile: profile(), archived, known, projects: reg.projects };
}
/** Builds the dispatcher may run: not deleted, not in fix-merge-failed (it waits for its fix build), and in at least one project that is listed and not archived. */
export const runnable = (store, scope = projectScope()) => legacyLive(store).filter((b) => b.status !== BP.FIX_MERGE_FAILED).filter((b) => !(b.profiles ?? []).length || (b.profiles ?? []).some((p) => !scope.archived.has(p) && (scope.known.has(p) || p === scope.profile)));
const rulesOf = (store) => storeCore.projectOrchestrator(store, profile()).rules;

/**
 * The slot view the dispatcher plans with: agent-slots' status, its numbers replaced by the hard limit's live count when
 * that count is known (`hard` { max, live, free }). Without one (no build limit on this host, or the count failed) the
 * slot store's own numbers stand. Pure.
 */
export function hardSlots(sum) {
  const h = sum?.hard; const num = (v) => Number.isFinite(Number(v)) && v !== null && v !== '';
  if (!h || !num(h.max) || !num(h.live)) return sum;
  const max = Math.max(0, Number(h.max)); const live = Math.max(0, Number(h.live));
  const free = num(h.free) ? Math.max(0, Number(h.free)) : Math.max(0, max - live);
  return { ...sum, soft: { used: sum.used, cap: sum.cap, free: sum.free }, used: live, cap: max, free };
}
/** Agent slots as agent-slots.mjs status shows them (finished sessions pruned), or a quiet default without a store. */
export function slotsNow() {
  // the hard limit is agent-slots' live count (what really runs on the host, build-limit@1): when it is known, used /
  // cap / free are that count, never the slot store's own books (`soft` keeps those for the status views)
  try { return hardSlots(slots.status()); }
  catch { return { used: 0, cap: 1, free: 1, running: [], queue: [], unavailable: true }; }
}

/** Does this process see the saved Claude logins? The VPS host does; the console container does not (no ~/.claude-accounts). */
export const seesAccounts = (env = process.env) => { try { return statSync(loginPaths(env).accounts).isDirectory(); } catch { return false; } };

/** The host's claude-workers rows as the last tick on the host wrote them (no credential: names, roles, limits, counts). */
export const SCHEMA_HOST = 'pipeline-host-accounts@1';
export function writeHostAccounts(rows, at = nowIso()) { writeJson(files().host, { $axf: SCHEMA_HOST, at, rows }); }
export function readHostAccounts() { const j = readJson(files().host); return j && Array.isArray(j.rows) ? { at: str(j.at, 40), rows: j.rows } : null; }

/**
 * claude-workers rows and where they came from: { rows, source: host | snapshot | none, at, why }. The console runs in a
 * container that has no ~/.claude-accounts, so there claude-workers sees no account at all ("no Claude account is signed in
 * on the VPS" while the host had several). There the host's last snapshot (written every tick) stands in.
 */
export function workerRows(env = process.env) {
  if (seesAccounts(env)) {
    try { const s = workersStatus(env); return { rows: s.accounts, source: 'host', at: s.at, why: '' }; }
    catch (e) { return { rows: [], source: 'none', at: '', why: `claude-workers failed: ${str(e.message, 200)}` }; }
  }
  const snap = readHostAccounts();
  if (snap) return { rows: snap.rows, source: 'snapshot', at: snap.at, why: '' };
  return { rows: [], source: 'none', at: '', why: 'this process can\'t see the Claude logins and the dispatcher on the host has not written its account snapshot yet' };
}

/** Accounts as the pipeline sees them, with where they came from: { accounts, source, at, why }. */
export function accountsRead(store, settings = loadSettings(), env = process.env) {
  const w = workerRows(env);
  const rows = w.rows.map((r) => ({ ...r }));
  const running = live(store).filter((b) => (b.status === 'running' || b.status === 'waiting' || (b.status === 'fixing' && b.pipeline?.session)) && b.pipeline?.account);
  for (const r of rows) {
    const mine = running.filter((b) => b.pipeline.account === r.name).map((b) => b.pipeline.session || `build:${b.id}`);
    r.running = [...new Set([...(r.running ?? []), ...mine])];
  }
  return { accounts: P.accountViews(rows, loadOwnAccounts(), { settings }), rows: w.rows, source: w.source, at: w.at, why: w.why };
}

/** Accounts as the pipeline sees them: claude-workers rows + what the store says runs on each + the pipeline's own records. */
export function accountsNow(store, settings = loadSettings()) { return accountsRead(store, settings).accounts; }

/**
 * Why a queued build is back in the Queue after a finished phase: { reason, phase, next, at } (lastRun.reason phase-done),
 * else null. The Pipeline view shows "Next phase: <model>, waiting for slot/account"; REST / MCP read it on the row.
 */
export function requeueOf(b) {
  const lr = b?.pipeline?.lastRun;
  if (b?.status !== 'queued' || !lr || lr.reason !== 'phase-done') return null;
  return { reason: 'phase-done', phase: lr.phase || '', next: BP.nextModel(b), at: lr.at || '' };
}

const row = (b) => {
  const p = orch.progress(b); const nx = orch.nextUp(b);
  return { id: b.id, alias: b.alias ?? '', title: b.title, status: b.status, priority: priorityLabel(effectivePriority(b)), steps: { done: p.done, total: p.total, left: p.total - p.done - p.skipped }, minutesLeft: p.minutesLeft,
    nextModel: BP.nextModel(b), nextStep: nx.step ? `${nx.step.id} ${nx.step.text}`.slice(0, 200) : '', needsApproval: nx.needsApproval, needsSplit: P.needsSplit(b), pipeline: b.pipeline ?? null, said: subtitle(b.origin, 160), branch: b.branch, pr: b.pr, createdAt: b.createdAt, updatedAt: b.updatedAt,
    tab: BP.tabOf(b), held: BP.isHeld(b), actions: BP.actionsFor(b), deleted: !!b.deleted, deletedAt: b.deletedAt ?? '', builtAt: b.builtAt ?? '', demo: b.demo === true, requeue: requeueOf(b), stuck: P.stuckAfterPhase(b), stepList: (b.steps ?? []).slice(0, 40).map((x) => ({ id: x.id, text: str(x.text, 160), model: x.model, estimate: x.estimate ?? '', done: !!x.done, skip: !!x.skip })),
    // fix-merge-failed: the store's record of the reverted merge ({ at, mergeSha, revertSha, failed, fixBuild }), null on every other build
    fixMergeFailure: BP.normFixMergeFailure(b.fixMergeFailure),
    ...attemptsView(b) };
};
/** done-means-merged@1 on a row: every attempt, the open failure, the merge + verify evidence, the escalation, what the ladder tries next. */
export function attemptsView(b) {
  const failure = BP.normFailure(b.failure);
  const attempts = BP.normAttempts(b.attempts);
  const next = failure && b.status === 'fixing' ? RL.nextStrategy(attempts, failure, retryPolicy(), { pinnedModel: BP.nextModel(b) || b.pipeline?.model || 'Opus', model: b.pipeline?.model || '', account: b.pipeline?.account || '' }) : null;
  return { attempts, failure, landed: BP.normLanded(b.landed), escalation: BP.normEscalation(b.escalation), ladder: failure ? RL.ladderFor(failure.kind, retryPolicy()) : [], next: next ? { strategy: next.strategy, fixStrategy: next.fixStrategy, model: next.model, account: next.account, notBefore: next.notBefore, inFlight: next.inFlight, reason: next.reason } : null };
}

/** The whole picture for the console and the CLI. */
export function status() {
  loadUpgradePolicy();
  const store = loadStore(); const settings = loadSettings(); const read = accountsRead(store, settings); const accounts = read.accounts; const sl = slotsNow();
  const scope = projectScope();
  const builds = live(store).filter((b) => inProfile(b, scope.profile));
  const ageMin = read.at ? Math.max(0, Math.round((Date.now() - Date.parse(read.at)) / 60e3)) : null;
  const accountsFrom = { source: read.source, at: read.at, ageMin, why: read.why || (read.source === 'snapshot' && ageMin > 5 ? `the host's account snapshot is ${ageMin} min old: the dispatcher cron may be stopped` : '') };
  const plan = P.plan({ builds: runnable(store, scope), accounts, slots: sl, settings, rules: rulesOf(store) });
  const byTable = { pending: [], queued: [], building: [] };
  for (const b of builds) { const t = BP.tableOf(b); if (t && !b.hidden) byTable[t].push(row(b)); }
  byTable.queued.sort((a, b) => plan.queue.indexOf(a.id) - plan.queue.indexOf(b.id));
  byTable.pending.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  byTable.building.sort((a, b) => str(b.pipeline?.launchedAt).localeCompare(str(a.pipeline?.launchedAt)));
  const tabs = Object.fromEntries(BP.TABS.map((t) => [t, []]));
  for (const b of store.builds) { if (!inProfile(b, scope.profile)) continue; const t = BP.tabOf(b); if (t) tabs[t].push(row(b)); } // every record of the project: the Deleted tab shows soft-deleted builds
  tabs.queue.sort((a, b) => plan.queue.indexOf(a.id) - plan.queue.indexOf(b.id));
  tabs.active.sort((a, b) => str(b.pipeline?.launchedAt).localeCompare(str(a.pipeline?.launchedAt)));
  for (const t of ['pending', 'incomplete', 'errors']) tabs[t].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const t of ['complete', 'archive']) tabs[t].sort((a, b) => str(b.builtAt || b.updatedAt).localeCompare(str(a.builtAt || a.updatedAt)));
  tabs.deleted.sort((a, b) => str(b.deletedAt).localeCompare(str(a.deletedAt)));
  const st = loadState();
  const elsewhere = live(store).filter((b) => !inProfile(b, scope.profile) && ['running', 'waiting'].includes(b.status)).length;
  const project = { id: scope.active.id, name: scope.active.name, profile: scope.profile, runningElsewhere: elsewhere };
  return { ok: true, $axf: 'pipeline-status@1', at: nowIso(), project, table: byTable, tabs, accounts, accountsFrom, health: loadHealth(), slots: { used: sl.used, cap: sl.cap, free: sl.free, queued: sl.queued ?? 0, unavailable: !!sl.unavailable, ...(sl.hard?.max ? { hard: { max: sl.hard.max, live: sl.hard.live, free: sl.hard.free } } : {}) }, plan, settings,
    state: { at: st.at, idle: st.idle, alerts: st.alerts, recent: st.recent.slice(-20), launchFails: st.launchFails, selfCheck: st.selfCheck ?? null, selfCheckRequested: readJson(files().checkRequest)?.at || '', authWaits: loadAuthWaits() } };
}

// ------------------------------------------------------------------ store writes

/**
 * One change to a build's pipeline record (and status / note) under the store lock. `mutate(b, now)` (optional) changes
 * the same record in the same write (the watchdog appends its recovery and resets the step this way).
 */
export function setPipeline(id, patch, { status = '', note = '', by = 'pipeline', action = 'pipeline', mutate = null } = {}) {
  let out = null;
  updateBuild(id, (b) => {
    if (!b) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
    const now = nowIso();
    b.pipeline = BP.normPipeline({ ...(b.pipeline ?? {}), ...patch }) ?? undefined;
    if (!b.pipeline) delete b.pipeline;
    if (status) { if (!storeCore.STATUSES.includes(status)) throw new Error(`unknown status ${status}`); b.status = status; b.builtAt = storeCore.FINISHED.includes(status) ? (b.builtAt || now) : ''; }
    // a note the build already ends with is not written again (a launch failing every minute left 42 copies of one line)
    if (note && b.notes.at(-1)?.text !== str(note, 2000)) b.notes.push({ text: str(note, 2000), at: now });
    if (typeof mutate === 'function') mutate(b, now);
    b.updatedAt = now; out = b;
  }, { by, action, note: id });
  return out;
}

export function queue(id, { by = process.env.AXF_ACTOR || 'console' } = {}) {
  const b = readBuild(id); if (!b) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
  // a Pipeline 2.0 build has no Queue of its own: its split moves it on by itself, and Queue gives that a push now
  // (split it, give it the active place when it is next) instead of refusing a build that shows as Pending
  if (b.flow === P2.FLOW && !b.deleted) { const r = P2F.actBuild(b.id, 'queue', { by }); return { ...readBuild(b.id), say: r.say }; }
  if (!BP.canQueue(b)) throw Object.assign(new Error(`${b.id} is ${b.status}${b.hidden ? ' (hidden)' : ''}: only a Pending build can be queued`), { code: 2 });
  const now = nowIso();
  const r = setPipeline(b.id, { queuedAt: now, queuedBy: str(by, 80), note: b.steps.length ? '' : 'waiting for the split before it can start' }, { status: 'queued', note: `Queued by ${by}.`, by, action: 'pipeline:queue' });
  logLine({ event: 'queued', build: b.id, by });
  return r;
}
/**
 * Repair builds the old exit rule parked: every Pending build whose last run ended phase-done with steps left
 * (pipeline-core stuckAfterPhase()) goes back to the Queue, keeping its place (queuedAt) when it had one, with a
 * journalled note. Dry run unless apply. Returns { apply, found: [{ id, phase, next, why }], moved: [ids] }.
 * The same function behind the CLI (requeue-stuck), REST, MCP and voice, and builds-reconcile.mjs --apply.
 */
export function requeueStuck({ apply = false, by = process.env.AXF_ACTOR || 'cli' } = {}) {
  const found = rowsByStatus(['pending']).builds.map((b) => P.stuckAfterPhase(b)).filter(Boolean);
  const moved = [];
  if (apply) {
    for (const f of found) {
      const b = readBuild(f.id);
      if (!P.stuckAfterPhase(b)) continue; // changed meanwhile
      const lr = b.pipeline?.lastRun ?? {};
      const note = `phase ${f.phase || '?'} done, requeued for ${f.next || '?'}: back in the Queue (requeue-stuck by ${by}; ${f.why}).`;
      setPipeline(b.id, { queuedAt: b.pipeline?.queuedAt || nowIso(), queuedBy: b.pipeline?.queuedBy || str(by, 80), note: `requeued after ${f.phase ? `phase ${f.phase}` : 'its phase'}: next phase ${f.next || '?'} waits for a slot and an account`, lastRun: { ...lr, outcome: 'requeued', reason: 'phase-done' } },
        { status: 'queued', note, by, action: 'pipeline:requeue-stuck' });
      logLine({ event: 'requeued-stuck', build: b.id, phase: f.phase, next: f.next, by });
      moved.push(b.id);
    }
    if (moved.length) crewSay('dispatcher', 'done', `Moved ${moved.length} build(s) parked in Pending after a finished phase back to the Queue: ${moved.join(', ')}.`);
  }
  return { apply, found, moved };
}

export function unqueue(id, { by = process.env.AXF_ACTOR || 'console' } = {}) {
  const b = readBuild(id); if (!b) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
  if (!BP.canUnqueue(b)) throw Object.assign(new Error(`${b.id} is ${b.status}: only a queued build goes back to Pending`), { code: 2 });
  const r = setPipeline(b.id, { queuedAt: '', queuedBy: '', note: '', heldAt: '', heldBy: '', heldWhy: '' }, { status: 'pending', note: `Back to Pending (${by}).`, by, action: 'pipeline:unqueue' });
  logLine({ event: 'unqueued', build: b.id, by });
  return r;
}

/**
 * The Queue / Archive / Deleted actions (Brett, Nov 10 2026: "Anything in the queue you can send back to pending, leave in
 * queue on hold, move to the archive, or delete … A deleted tab where all deleted builds stay saved forever"):
 *   unqueue    Queue → Pending                         hold / release   stays in the Queue, the dispatcher skips it / not
 *   archive    any build without a live session → Archive (status archived; the Queue fields are cleared); a Pipeline 2.0
 *              build is archived from any status and its step sessions are stopped with it
 *   unarchive  Archive → built / complete when every step is done, else Pending
 *   delete     soft delete: the record stays in the store forever (Deleted tab); a queued build leaves the Queue first
 *   restore    Deleted → back where it was (a build that was queued comes back in Pending)
 * Many ids at once (bulk select). Each id is checked on its own: one refused build never stops the others.
 * Returns { action, done: [{ id, status, tab }], refused: [{ id, error }] }.
 */
export function buildAction(action, ids, { by = process.env.AXF_ACTOR || 'console', why = '' } = {}) {
  if (!BP.BUILD_ACTIONS.includes(action)) throw Object.assign(new Error(`action is one of ${BP.BUILD_ACTIONS.join(', ')}`), { code: 2 });
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map((x) => str(x, 120).trim()).filter(Boolean))];
  if (!list.length) throw Object.assign(new Error('no build id given'), { code: 2 });
  const done = []; const refused = [];
  const reason = str(why, 300).trim(); const tail = reason ? `: ${reason}` : '';
  for (const id of list) {
    try {
      if (action === 'unqueue') { const b = unqueue(id, { by }); done.push({ id: b.id, status: b.status, tab: BP.tabOf(b) }); continue; }
      let out = null;
      updateBuild(id, (b) => {
        if (!b) throw new Error(`no build "${id}"`);
        const now = nowIso();
        const pipe = (patch) => { b.pipeline = BP.normPipeline({ ...(b.pipeline ?? {}), ...patch }) ?? undefined; if (!b.pipeline) delete b.pipeline; };
        const unq = { queuedAt: '', queuedBy: '', heldAt: '', heldBy: '', heldWhy: '' };
        let note = '';
        if (action === 'hold') {
          if (!BP.canHold(b)) throw new Error(BP.isHeld(b) ? `${b.id} is on hold already` : `${b.id} is ${b.deleted ? 'deleted' : b.status}: only a queued build can be put on hold`);
          pipe({ heldAt: now, heldBy: str(by, 80), heldWhy: reason }); note = `On hold (${by})${tail}. It keeps its place in the Queue; the dispatcher skips it until released.`;
        } else if (action === 'release') {
          if (!BP.isHeld(b)) throw new Error(`${b.id} is not on hold`);
          pipe({ heldAt: '', heldBy: '', heldWhy: '' }); note = `Released from hold (${by}): the dispatcher may start it.`;
        } else if (action === 'archive') {
          if (!BP.canArchive(b)) throw new Error(b.deleted ? `${b.id} is deleted: restore it first` : BP.isLive(b) ? `${b.id} is ${b.status}: a build with a live session is not archived under it` : `${b.id} is archived already`);
          const was = b.status; if (was === 'queued') pipe(unq); b.status = 'archived'; b.builtAt = ''; note = `Moved to the Archive from ${was} (${by})${tail}.`;
        } else if (action === 'unarchive') {
          if (b.deleted || b.status !== 'archived') throw new Error(`${b.id} is not in the Archive`);
          b.status = BP.unarchivedStatus(b); b.builtAt = storeCore.FINISHED.includes(b.status) ? (b.builtAt || now) : ''; note = `Back from the Archive as ${b.status} (${by}).`;
        } else if (action === 'delete') {
          if (!BP.canDelete(b)) throw new Error(b.deleted ? `${b.id} is deleted already` : `${b.id} is ${b.status}: a build with a live session is not deleted under it`);
          if (b.status === 'queued') { pipe(unq); b.status = 'pending'; }
          b.deleted = true; b.deletedAt = now; note = `Deleted (${by})${tail}. Kept in the builds store for good: Deleted tab, restorable.`;
        } else if (action === 'restore') {
          if (!b.deleted) throw new Error(`${b.id} is not deleted`);
          b.deleted = false; b.deletedAt = ''; note = `Restored from Deleted (${by}): back in ${BP.TAB_LABEL[BP.tabOf(b)] || b.status}.`;
        }
        b.notes.push({ text: note, at: now }); b.updatedAt = now; out = b;
      }, { by, action: `pipeline:${action}`, note: id });
      logLine({ event: action, build: out.id, by });
      // a Pipeline 2.0 build can be archived or deleted while its steps are in their slots: a session runs only for an
      // open build, so the ones the dispatcher started for it are ended now (on the host; elsewhere its next pass does it)
      if ((action === 'archive' || action === 'delete') && out.flow === P2.FLOW) { try { P2F.stopClosedSessions({ build: out.id, by }); } catch (e) { logLine({ event: 'closed-sweep-failed', build: out.id, error: str(e.message, 300) }); } }
      done.push({ id: out.id, status: out.status, tab: BP.tabOf(out) });
    } catch (e) { refused.push({ id, error: e.message }); }
  }
  return { action, done, refused };
}

// ------------------------------------------------------------------ the split

/**
 * The one-shot split call. No tools at all: no built-in ones (--tools '') and no MCP servers from the repo or the login
 * (--strict-mcp-config): a tool call ends the one turn without an answer (stop_reason tool_use, claude exit 1). No hooks
 * (disableAllHooks): the repo's SessionEnd hook held the process past the answer until the timeout killed it (Nov 20 2026).
 */
export const SPLIT_ARGS = (modelId) => ['-p', '--model', modelId, '--output-format', 'json', '--max-turns', '1', '--tools', '', '--strict-mcp-config', '--settings', JSON.stringify({ disableAllHooks: true })];
/** Fable thinking through a big plan took 172 s (Nov 20 2026); the tick itself is allowed 600 s. */
export const SPLIT_TIMEOUT_MS = 420e3;
/**
 * Run the configured splitter on a prompt: { text, provider, error, wait? }. `model` = the policy key it runs on
 * (opus | fable), `build` = the build being split. A call that ends on an account limit moves to the next account with
 * the SAME model and asks again (account-switch@1, framework/spec/ACCOUNT-SWITCH.md; the same switchJob behind
 * `claude-workers.mjs switch`), at most once per saved account; no account with the model left = `wait` is set and the
 * build is parked (its waiting record says until when), never split on another model.
 */
export function askSplitter(prompt, settings, env = process.env, { model = 'opus', build = '' } = {}) {
  if (env.AXF_PIPELINE_SPLITTER) {
    const r = spawnSync('bash', ['-c', env.AXF_PIPELINE_SPLITTER], { input: prompt, encoding: 'utf8', timeout: 180e3, env });
    return r.status === 0 ? { text: r.stdout, provider: 'claude', error: '' } : { text: '', provider: 'claude', error: `splitter exit ${r.status}: ${str((r.stderr || r.stdout || '').trim(), 300)}` };
  }
  if (settings.splitProvider !== 'claude') return { text: '', provider: settings.splitProvider, error: `split provider is ${settings.splitProvider}` };
  // build-id@1: a Claude call runs only for an open build, inside that build's own session. No build, a build that is
  // complete, or a store that cannot say = no call at all
  const may = maySplit(build, env);
  if (!may.ok) { logLine({ event: 'split-refused', build, session: may.session, why: may.why }); return { text: '', provider: 'claude', error: `no split call: ${may.why}` }; }
  const job = `split-${build}`;
  // parked earlier and its account is not back yet: no call, the wait stands
  const parked = splitWaiting(job, env);
  if (parked) return { text: '', provider: 'claude', error: `waiting for an account with ${parked.model}: ${parked.waitReason}${parked.retryAt ? ` until ${parked.retryAt}` : ''}`, wait: { reason: parked.waitReason, retryAt: parked.retryAt, detail: parked.waitDetail || '' } };
  // a one-shot Claude call on a login copy (SPLIT_ARGS): a worker account when one is free, else the active one
  let account = 'active'; try { account = workerRoute() || 'active'; } catch { account = 'active'; }
  const tried = []; let cap = 3;
  try { cap = Math.max(1, workersStatus().accounts.length); } catch { /* the default cap */ }
  for (let round = 0; ; round++) {
    const r = splitOnce(prompt, account, model, env, may.session);
    if (!r.limit) return r.out;
    const lim = r.limit;
    if (round >= cap) return { ...r.out, error: `${r.out.error} (${lim.kind}; ${round} account switch${round === 1 ? '' : 'es'} tried)` };
    let sw;
    try { sw = SW.switchJob({ job, jobKind: 'split', build, from: account, model, why: lim.kind, text: r.text, exclude: tried, by: 'pipeline' }, env); }
    catch (e) { return { ...r.out, error: `${r.out.error} (account switch failed: ${str(e.message, 200)})` }; }
    logLine({ event: 'split-account-switch', build, from: sw.record.from, to: sw.to || '', model, why: lim.kind, wait: sw.wait?.reason || '' });
    if (sw.to) { tried.push(sw.record.from); account = sw.to; continue; }
    return { text: '', provider: 'claude', error: `waiting for an account with ${model}: ${sw.wait.reason}${sw.wait.retryAt ? ` until ${sw.wait.retryAt}` : ''}`, wait: sw.wait };
  }
}
/** The open waiting-for-account record of a split job whose retry time has not come yet, or null. */
function splitWaiting(job, env = process.env, now = Date.now()) {
  try {
    const w = SW.waitingOf(SW.readSwitches(env)).find((x) => x.job === job && x.jobKind === 'split');
    return w && (!w.retryAt || Date.parse(w.retryAt) > now) ? w : null;
  } catch { return null; }
}
/**
 * The tmux session a build's split call runs in: axf-<build>-split--splitter. The expected-state watchdog judges every
 * `claude -p` by its session (deploy/expected-state/watchdog-core.mjs ownerOf: axf-<build id>-<step>--<agent> belongs to
 * that build), so the call is the build's for as long as the build is open. Until Dec 3 2026 the call ran as a bare
 * child of the dispatcher, outside every session: the watchdog could not tell whose it was and stopped it mid-split.
 */
export const splitSession = (build) => `axf-${build}-split--splitter`;
const EXPECTED_STATE_CLI = join(REPO_ROOT, 'deploy', 'expected-state', 'expected-state.mjs');
/**
 * May a split call run for this build? → { ok, session, why }. Asked of the expected-state check (`check session
 * <name>`: exit 0 = it belongs to a build with an ID that is not complete, 3 = it does not). A call with no build
 * named, and a check that cannot answer, are refused: nothing is started that might belong to no open build.
 */
export function maySplit(build, env = process.env) {
  if (typeof build !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(build)) return { ok: false, session: '', why: build ? `"${str(build, 80)}" is not a build ID` : 'it names no build (a split call runs only for an open build)' };
  const session = splitSession(build);
  const r = spawnSync(process.execPath, [EXPECTED_STATE_CLI, 'check', 'session', session], { encoding: 'utf8', timeout: 60e3, env });
  if (r.status === 0) return { ok: true, session, why: '' };
  if (r.status === 3) return { ok: false, session, why: str((r.stdout || '').trim(), 300) || `session ${session} may not run` };
  return { ok: false, session, why: `the expected-state check could not answer for ${session} (${str((r.error?.message || r.stderr || r.stdout || `exit ${r.status}`).trim(), 200)})` };
}
const SPLIT_RUNNER = join(HERE, 'split-run.mjs');
const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
/** Who is starting the session, as the watchdog's cause tracking reads it (@axf_launcher). */
const splitLauncher = (env) => str(env.AXF_LAUNCHER) || `dispatcher:${basename(process.argv[1] || 'pipeline.mjs')}${process.argv[2] ? ` ${process.argv[2]}` : ''}`;
/**
 * Run the split call inside `session` and wait for it. → what spawnSync would have given: { status, stdout, stderr, error }.
 * The call's environment (the login copy) goes through a 0600 job file in the caller's private folder, never the tmux
 * command line. The session holds no agent slot (@axf_slots=off) and is closed when the call ends, answers or not.
 */
function runInSession(session, { args, input, env, timeoutMs }, dir) {
  const tmux = (a) => spawnSync('tmux', a, { encoding: 'utf8', timeout: 15e3, env });
  const result = join(dir, 'result.json');
  rmSync(result, { force: true });
  writeFileSync(join(dir, 'job.json'), JSON.stringify({ args, input, env, cwd: REPO_ROOT, timeoutMs }), { mode: 0o600 }); // axf-data: not data (a one-call hand-off to the split session in the caller's private temp folder, deleted when the call starts)
  tmux(['kill-session', '-t', `=${session}`]); // one splitter per build (the split claim): a session still there is a dead pass's
  const started = tmux(['new-session', '-d', '-s', session, '-x', '160', '-y', '40', '-c', REPO_ROOT, process.execPath, SPLIT_RUNNER, dir]);
  if (started.status !== 0) { rmSync(join(dir, 'job.json'), { force: true }); return { status: null, stdout: '', stderr: '', error: new Error(`could not start ${session}: ${str((started.error?.message || started.stderr || 'tmux is missing').trim(), 200)}`) }; }
  try {
    for (const [k, v] of [['@axf_kind', 'split'], ['@axf_slots', 'off'], ['@axf_launcher', splitLauncher(env)]]) tmux(['set-option', '-t', session, k, v]);
    const until = Date.now() + timeoutMs + 30e3;
    while (!existsSync(result) && Date.now() < until && tmux(['has-session', '-t', `=${session}`]).status === 0) sleepSync(500);
    if (!existsSync(result)) return { status: null, stdout: '', stderr: '', error: new Error(Date.now() >= until ? `no answer from ${session} in ${Math.round(timeoutMs / 1000)} s` : `${session} ended without an answer (stopped from outside)`) };
    const r = JSON.parse(readFileSync(result, 'utf8'));
    return { status: r.status ?? null, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? ''), error: r.error ? new Error(String(r.error)) : null };
  } catch (e) {
    return { status: null, stdout: '', stderr: '', error: e };
  } finally {
    tmux(['kill-session', '-t', `=${session}`]);
    rmSync(join(dir, 'job.json'), { force: true });
  }
}
/** One split call on one account, in the build's split session. → { out: askSplitter's answer, limit: classify() result when it ended on a limit, text } */
function splitOnce(prompt, account, model, env, session) {
  const dir = join(tmpdir(), `axf-split-${process.pid}`); mkdirSync(dir, { recursive: true, mode: 0o700 });
  let snap = null;
  try {
    try { snap = snapshotLogin({ dir, session: 'split', account }); } catch { snap = null; }
    const e = snap ? childEnv(snap, env) : { ...env };
    e.PATH = `${join(homedir(), '.local', 'bin')}:${e.PATH || ''}`;
    const r = runInSession(session, { args: SPLIT_ARGS(MODEL_IDS[modelKey(model)] || MODEL_IDS.opus), input: prompt, env: e, timeoutMs: SPLIT_TIMEOUT_MS }, dir);
    // the answer is the one JSON result line; a late exit after it (killed at the timeout) does not lose it
    const done = (() => { try { const j = JSON.parse(String(r.stdout || '').trim()); return j?.subtype === 'success' && !j.is_error && typeof j.result === 'string' ? j.result : null; } catch { return null; } })();
    if (done !== null) return { out: { text: done, provider: 'claude', error: '' } };
    if (r.error) return { out: { text: '', provider: 'claude', error: `claude not available: ${r.error.message}` } };
    const text = `${r.stdout || ''}\n${r.stderr || ''}`;
    const lim = classifyLimit(r.status ?? 1, String(r.stdout || ''), String(r.stderr || ''));
    if (lim.kind !== 'none') return { out: { text: '', provider: 'claude', error: `claude exit ${r.status}: ${str(text.trim(), 300)}` }, limit: lim, text: str(text, 4000) };
    if (r.status !== 0) return { out: { text: '', provider: 'claude', error: `claude exit ${r.status}: ${str((r.stderr || r.stdout || '').trim(), 300)}` } };
    let t = r.stdout; try { const j = JSON.parse(r.stdout); t = typeof j?.result === 'string' ? j.result : r.stdout; } catch { /* plain text */ }
    return { out: { text: t, provider: 'claude', error: '' } };
  } finally {
    if (snap) { try { releaseLogin({ dir, session: 'split' }); } catch { /* best effort */ } }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ }
  }
}

/** Split one build: Claude first, rules when Claude can't answer; writes the steps and the split record. */
export function splitBuild(id, { provider = '', by = 'orchestrator' } = {}) {
  const store = loadStore(); const settings = loadSettings(); const rules = rulesOf(store);
  const b = storeCore.findBuild(store, id); if (!b) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
  if (['built', 'landing', 'landed', 'complete', 'archived'].includes(b.status)) throw Object.assign(new Error(`${b.id} is ${b.status}: nothing to split`), { code: 2 });
  let steps = []; let used = 'rules'; let note = ''; let error = '';
  if (provider !== 'rules') {
    const a = askSplitter(P.splitPrompt(b, rules), settings, process.env, { build: b.id });
    // account-switch@1: no account with the splitter's model left. The build waits for one (no rules split, no other
    // model); a later intake round asks again once the waiting record's retry time has passed
    if (a.wait) { logLine({ event: 'split-waiting', build: b.id, reason: a.wait.reason, retryAt: a.wait.retryAt || '' }); throw Object.assign(new Error(a.error), { code: SW.WAIT_EXIT, wait: a.wait }); }
    if (!a.error) { const p = P.parseSplit(a.text, rules); if (!p.error && p.steps.length) { steps = p.steps; used = 'claude'; } else error = p.error || 'empty answer'; } else error = a.error;
  }
  if (!steps.length) { steps = P.rulesSplit(b, rules); used = 'rules'; note = `Split by rules${error ? ` (Claude: ${str(error, 200)})` : ''}: one step per line of the request, review the steps.`; }
  else { const par = steps.filter((s, i) => i > 0 && Array.isArray(s.dependsOn) && !(s.dependsOn.length === 1 && s.dependsOn[0] === `s${i}`)).length; note = `Split by Claude into ${steps.length} steps (${steps.filter((s) => s.model === 'Fable').length} Fable${par ? `, ${par} can run beside earlier steps` : ''}).`; }
  // the model of every step is the VPS triage gate's (model-triage@1): the splitter's model is a suggestion it reads
  let gated = null;
  try { gated = modelTriage.triageSteps(b, steps.map((st, i) => ({ ...st, id: st.id || `s${i + 1}` })), { lane: 'orchestrator' }); steps = gated.steps.map((st) => ({ ...st, why: st.why || (st.model === 'Fable' ? str(st.triage?.why, 300) : '') })); note = note.replace(/\((\d+) Fable/, `(${steps.filter((x) => x.model === 'Fable').length} Fable`); }
  catch (e) { logLine({ event: 'triage-failed', build: b.id, error: str(e.message, 200) }); }
  const done = new Map(b.steps.filter((s) => s.done).map((s) => [s.text.trim().toLowerCase(), s]));
  let out = null;
  updateBuild(b.id, (rec) => {
    const now = nowIso();
    const next = steps.map((st, i) => { const old = done.get(st.text.trim().toLowerCase()); return storeCore.normStep({ ...st, id: `s${i + 1}`, done: !!old, doneAt: old?.doneAt ?? '', uid: old?.uid }, i, { now }); });
    // a done step the new split dropped is kept at the top so nothing done is lost
    const kept = rec.steps.filter((x) => x.done && !next.some((n) => n.uid === x.uid)).map((x, i) => ({ ...x, id: `d${i + 1}` }));
    // renumber s1… with the kept done steps first; the split's dependency ids move with their steps
    const ren = new Map(next.map((x, i) => [x.id, `s${kept.length + i + 1}`]));
    for (const x of next) if (Array.isArray(x.after)) x.after = x.after.map((d) => ren.get(d)).filter(Boolean);
    rec.steps = [...kept, ...next]; rec.steps.forEach((x, i) => { x.id = `s${i + 1}`; });
    if (!rec.rearranged) { rec.defaultSteps = rec.steps.map((x) => ({ ...x })); rec.defaultAt = now; }
    rec.pipeline = BP.normPipeline({ ...(rec.pipeline ?? {}), split: { at: now, by, provider: used, steps: rec.steps.length, note: str(note, 400) }, splitRequested: '', note: used === 'rules' ? 'steps made by rules: review them' : '' });
    rec.notes.push({ text: note, at: now }); rec.updatedAt = now; out = rec;
  }, { by, action: 'pipeline:split', note: b.id });
  if (gated) modelTriage.logSteps(b, gated.decisions);
  logLine({ event: 'split', build: b.id, provider: used, steps: out.steps.length, error });
  return { id: b.id, provider: used, steps: out.steps.length, error, note };
}

/** Every build that needs the orchestrator's split gets one (a few per round); auto-queue when the Claude setting says so. */
/**
 * The build ID gate (build-id@1, framework/spec/BUILD-ID.md): every build waiting for the split is checked against its
 * Plan Studio record before anything is split or queued. A refused build is parked as Rejected with the reason and
 * one alert goes to Brett's phone; it never runs again until a person un-rejects it. → { checked, rejected, error }.
 * A gate that cannot read its records fails closed: `error` is set and the caller splits and queues nothing this pass.
 */
export function gateIntake({ alert = () => {}, by = GATE.GATE_BY } = {}) {
  let r;
  try { r = GATE.runGate({ by }); } catch (e) { const error = str(e?.message || e, 300); logLine({ event: 'gate-failed', error }); alert('gate-failed', { error }); return { checked: 0, rejected: [], error }; }
  for (const x of r.rejected) {
    const line = rejectionLine(x);
    logLine({ event: 'rejected', build: x.id, reason: x.reason, detail: x.detail });
    alert('rejected', { id: x.id, title: x.title, at: x.at, reason: x.reason, detail: x.detail, line });
    crewSay('orchestrator', 'waiting', `Rejected ${x.id}: ${line.replace(/^Rejected: /, '')} It will not run until Brett un-rejects it.`, { ref: x.id });
  }
  return r;
}

export function intake({ max = MAX_SPLITS_PER_TICK, alert = () => {} } = {}) {
  loadUpgradePolicy();
  const out = { split: [], queued: [], skipped: [], rejected: [] };
  // build-id@1: the gate first. Nothing is split or queued that it refused, or that it could not check
  const gate = gateIntake({ alert });
  out.rejected = gate.rejected.map((x) => ({ id: x.id, reason: x.reason }));
  if (gate.error) { out.skipped.push({ id: '*', error: `the build ID gate could not run: ${gate.error}` }); return out; }
  const store = rowsByStatus(['pending', 'queued']); const settings = loadSettings(); const rules = rulesOf(store);
  if (settings.splitProvider !== 'off' || process.env.AXF_PIPELINE_SPLITTER) {
    // only a build with no steps at all is split by itself: steps someone wrote by hand (even with a missing estimate) are
    // never replaced unless the console asked for a split (splitRequested); the table flags them as "needs split"
    const want = legacyLive(store).filter((b) => (b.status === 'pending' || b.status === 'queued') && !b.hidden && (b.pipeline?.splitRequested || !b.steps.length));
    for (const b of want.slice(0, max)) {
      try {
        const r = splitBuild(b.id); out.split.push(r); alert('split', { id: b.id, title: b.title, steps: r.steps, error: r.provider === 'rules' ? r.note : '', note: r.note });
        if (r.provider === 'rules') crewSay('orchestrator', 'waiting', `Split ${b.id} by rules into ${r.steps} steps (Claude couldn't). Brett, check the steps before it runs.`, { ref: b.id });
        else crewSay('orchestrator', 'done', `Split ${b.id} into ${r.steps} steps.`, { ref: b.id });
      }
      catch (e) { out.skipped.push({ id: b.id, error: e.message }); }
    }
    for (const b of want.slice(max)) out.skipped.push({ id: b.id, error: 'next round' });
  }
  if (settings.autoQueue) {
    const fresh = rowsByStatus(['pending']);
    for (const b of legacyLive(fresh)) {
      // Launch builds without asking is ON: a split build with every step still open goes to the Queue by itself; one a session
      // handed back to Pending (returned) waits for Brett
      if (b.status !== 'pending' || b.hidden || !b.steps.length || P.needsSplit(b, rules) || b.pipeline?.lastRun?.outcome === 'returned') continue;
      try { queue(b.id, { by: 'auto (Launch builds without asking)' }); out.queued.push(b.id); crewSay('orchestrator', 'start', `Queued ${b.id} by itself (Launch builds without asking is on).`, { ref: b.id }); } catch (e) { out.skipped.push({ id: b.id, error: e.message }); }
    }
  }
  return out;
}

// ------------------------------------------------------------------ launches

const worktreesRoot = (env = process.env) => env.AXF_PIPELINE_WORKTREES || '/root/axf-builds';
// tests that switch tmux off for agent slots (AXF_SLOTS_TMUX=off) switch it off for the build lock too
const lockEnv = (env) => (env.AXF_SLOTS_TMUX === 'off' && env.AXF_BUILD_LOCK_TMUX == null ? { ...env, AXF_BUILD_LOCK_TMUX: 'off' } : env);
function git(cwd, ...a) { return spawnSync('git', a, { cwd, encoding: 'utf8', timeout: 180e3 }); }

/** The build's worktree (made when missing): its own branch claude/<id> from origin/main, node_modules linked from the main checkout. */
export function ensureWorktree(id, env = process.env) {
  const dir = join(worktreesRoot(env), id);
  if (existsSync(dir)) return { dir, made: false };
  if ((env.AXF_PIPELINE_WORKTREE_MODE || 'git') === 'mkdir') { mkdirSync(dir, { recursive: true }); return { dir, made: true }; }
  mkdirSync(worktreesRoot(env), { recursive: true });
  // the repo the worktrees hang off: AXF_PIPELINE_REPO (a test's scratch repo) or this checkout, the same as step worktrees
  const repo = repoRoot(env);
  git(repo, 'fetch', '-q', 'origin', 'main');
  const base = git(repo, 'rev-parse', '--verify', '-q', 'origin/main').status === 0 ? 'origin/main' : 'HEAD';
  let r = git(repo, 'worktree', 'add', '-B', `claude/${id}`, dir, base);
  if (r.status !== 0 && /already checked out|already exists/.test(r.stderr)) r = git(repo, 'worktree', 'add', '--detach', dir, base);
  if (r.status !== 0) throw new Error(`worktree for ${id}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
  linkModules(dir);
  return { dir, made: true };
}

/** Installed packages come from the main checkout: no install per build or step worktree. */
function linkModules(dir) {
  for (const rel of ['node_modules', 'apps/console-web/node_modules', 'apps/demo/node_modules', 'apps/expenses/node_modules', 'apps/axhub-web/node_modules', 'apps/molly/node_modules']) {
    const src = join(REPO_ROOT, rel); const dst = join(dir, rel);
    if (existsSync(src) && !existsSync(dst)) { try { mkdirSync(dirname(dst), { recursive: true }); symlinkSync(src, dst); } catch { /* optional */ } }
  }
}

// ------------------------------------------------------------------ parallel step worktrees (BUILD-PARALLEL §4)

/** The repo the worktrees hang off (AXF_PIPELINE_REPO for tests: a scratch git repo with an origin). */
const repoRoot = (env = process.env) => env.AXF_PIPELINE_REPO || REPO_ROOT;
const gitMode = (env = process.env) => (env.AXF_PIPELINE_WORKTREE_MODE || 'git') !== 'mkdir';
/** Where a parallel step works: /root/axf-builds/<build>--<stepId>. */
export const stepWorktreeDir = (b, stepId, env = process.env) => join(worktreesRoot(env), `${b.id}--${stepId}`);

/**
 * A parallel step's worktree and branch `<build-branch>--<stepId>`, made from the build branch (origin's copy when it
 * is there, so the step starts from everything already pushed). An existing step worktree is kept (a retry reads it).
 * → { dir, branch, base, made }
 */
export function ensureStepWorktree(b, stepId, env = process.env) {
  const step = (b.steps ?? []).find((x) => x.id === stepId);
  if (!step) throw new Error(`${b.id} has no step ${stepId}`);
  const dir = stepWorktreeDir(b, stepId, env);
  const branch = BP.stepBranch(b, step, { parallel: true }); const buildBranch = BP.stepBranch(b, step);
  if (existsSync(dir)) return { dir, branch, base: buildBranch, made: false };
  if (!gitMode(env)) { mkdirSync(dir, { recursive: true }); return { dir, branch, base: buildBranch, made: true }; }
  const root = repoRoot(env);
  mkdirSync(worktreesRoot(env), { recursive: true });
  git(root, 'fetch', '-q', 'origin', buildBranch);
  const base = git(root, 'rev-parse', '--verify', '-q', `origin/${buildBranch}`).status === 0 ? `origin/${buildBranch}`
    : git(root, 'rev-parse', '--verify', '-q', buildBranch).status === 0 ? buildBranch : '';
  if (!base) throw new Error(`step worktree for ${b.id}/${stepId}: the build branch ${buildBranch} does not exist yet`);
  // a kept branch (a retry after a conflict) is reused; otherwise a new one from the build branch
  const keep = git(root, 'rev-parse', '--verify', '-q', branch).status === 0;
  const r = keep ? git(root, 'worktree', 'add', dir, branch) : git(root, 'worktree', 'add', '-b', branch, dir, base);
  if (r.status !== 0) throw new Error(`step worktree for ${b.id}/${stepId}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
  if (root === REPO_ROOT) linkModules(dir);
  return { dir, branch, base, made: true };
}

/** Remove a merged step's worktree and branch (local and on origin). Best effort. */
export function dropStepWorktree(b, stepId, env = process.env) {
  const dir = stepWorktreeDir(b, stepId, env); const step = (b.steps ?? []).find((x) => x.id === stepId) ?? { id: stepId };
  const branch = BP.stepBranch(b, step, { parallel: true });
  if (!gitMode(env)) { rmSync(dir, { recursive: true, force: true }); return { dir, branch }; }
  const root = repoRoot(env);
  git(root, 'worktree', 'remove', '--force', dir);
  git(root, 'branch', '-D', branch);
  git(root, 'push', '-q', 'origin', '--delete', branch);
  return { dir, branch };
}

/**
 * Merge a finished parallel step back into the build branch, under the store lock (one merge at a time, and the store
 * change lands with it). The merge runs in the build's own worktree (`git merge --no-ff`, then push; never main), and
 * only when that worktree has no uncommitted tracked changes (else `deferred`: the next tick tries again).
 * Merged: the step branch and worktree go. Conflict: the merge is aborted, the step goes back open as `blocked` with a
 * note (conflictBack) and re-runs after the steps it clashed with; the branch is kept, never force-pushed or deleted.
 * → { ok, merged, deferred, conflict, files, why }
 */
export function mergeStepBack(id, stepId, { env = process.env, by = 'dispatcher' } = {}) {
  let out = { ok: false, merged: false, deferred: false, conflict: false, files: [], why: '' };
  updateBuild(id, (rec) => {
    const step = rec?.steps.find((x) => x.id === stepId);
    if (!rec || !step) { out.why = `no step ${id}/${stepId}`; return; }
    const branch = BP.stepBranch(rec, step, { parallel: true }); const buildBranch = BP.stepBranch(rec, step);
    if (gitMode(env)) {
      const wt = join(worktreesRoot(env), rec.id);
      if (!existsSync(wt)) { out.why = `no build worktree ${wt}`; out.deferred = true; return; }
      if (git(wt, 'status', '--porcelain', '-uno').stdout.trim()) { out = { ...out, deferred: true, why: 'the build worktree has uncommitted changes: merge on a later tick' }; return; }
      git(wt, 'fetch', '-q', 'origin', branch);
      const src = git(wt, 'rev-parse', '--verify', '-q', `origin/${branch}`).status === 0 ? `origin/${branch}` : branch;
      const m = git(wt, 'merge', '--no-ff', '--no-edit', '-m', `Merge ${branch} (${rec.id} ${stepId}) into ${buildBranch}`, src);
      if (m.status !== 0) {
        const files = git(wt, 'diff', '--name-only', '--diff-filter=U').stdout.split('\n').map((x) => x.trim()).filter(Boolean);
        git(wt, 'merge', '--abort');
        const c = P.conflictBack(rec, stepId, { files, branch });
        if (c.ok) { Object.assign(rec, c.build); rec.notes.push({ text: `${stepId}: ${c.note}`, at: nowIso() }); }
        out = { ...out, ok: true, conflict: true, files, why: c.ok ? c.note : c.why };
        return;
      }
      git(wt, 'push', '-q', 'origin', `HEAD:${buildBranch}`);
    }
    // merged: the claim goes and the step's merge is recorded on the build
    const now = nowIso(); delete step.claim; step.updatedAt = now;
    rec.notes.push({ text: `${stepId}: ${branch} merged into ${buildBranch}`, at: now }); rec.updatedAt = now;
    out = { ...out, ok: true, merged: true };
  }, { by, action: 'pipeline:step-merge', note: `${id}/${stepId}` });
  if (out.merged) { try { dropStepWorktree(readBuild(id), stepId, env); } catch { /* best effort */ } }
  logLine({ event: 'step-merge', build: id, step: stepId, merged: out.merged, conflict: out.conflict, deferred: out.deferred, files: out.files, why: out.why });
  return out;
}

// ------------------------------------------------------------------ build names (build-id@1)

/**
 * Give every build whose id is longer than a valid build name (made before ids were capped at 40 characters) a short
 * alias. The id, folder and branch stay as they are (a branch with an open PR is not renamed); the alias is one more
 * name the store answers to. `apply: false` only lists what it would set; `only` = one build id.
 */
export function assignAliases({ apply = true, all = false, only = '', by = process.env.AXF_ACTOR || 'pipeline' } = {}) {
  const builds = loadStore().builds;
  // by default only builds that may still run or land; `all` takes in finished, archived and deleted ones too
  const want = (b) => (only ? b.id === only : b.kind !== 'epic' && (all || (!b.deleted && !['landed', 'archived'].includes(b.status))));
  const plan = planAliases(builds).filter((x) => want(builds.find((b) => b.id === x.id)));
  if (!apply || !plan.length) return plan;
  for (const { id, alias } of plan) updateBuild(id, (rec) => { if (rec && rec.id === id && !isBuildId(rec.alias ?? '')) rec.alias = alias; }, { by, action: 'pipeline:alias', note: `${id} → ${alias}` });
  for (const x of plan) logLine({ event: 'aliased', build: x.id, alias: x.alias });
  return plan;
}

/**
 * The landing path for a build with a long id: `ref` is its id, its alias or its worktree folder. Makes sure it has an
 * alias, then points <worktrees>/<alias> at its folder (a symlink) and sets the local branch claude/<alias> to the head
 * of claude/<id>, so vps.build_land / build_stop / build_clean can be called with the alias. The original branch and its
 * PR are left alone. Run it again right before landing: it moves claude/<alias> to the branch's latest commit.
 */
export function landAlias(ref, { env = process.env, by = process.env.AXF_ACTOR || 'cli' } = {}) {
  const name = basename(String(ref || '').replace(/\/+$/, ''));
  if (!name) throw Object.assign(new Error('give a build id, alias or worktree folder'), { code: 2 });
  let b = readBuild(name);
  if (!b) throw Object.assign(new Error(`no build "${name}"`), { code: 2 });
  if (isBuildId(b.id)) return { id: b.id, alias: b.id, name: b.id, dir: join(worktreesRoot(env), b.id), branch: `claude/${b.id}`, linked: false, note: 'its id is a valid build name already' };
  if (!isBuildId(b.alias ?? '')) { assignAliases({ by, only: b.id }); b = readBuild(b.id); }
  const alias = b.alias; const root = worktreesRoot(env);
  const dir = join(root, b.id); const link = join(root, alias);
  let linked = false;
  if (existsSync(dir) && !existsSync(link)) { symlinkSync(dir, link); linked = true; }
  const from = b.branch || `claude/${b.id}`;
  let branch = '';
  if (git(REPO_ROOT, 'rev-parse', '--verify', '-q', from).status === 0) {
    const r = git(REPO_ROOT, 'branch', '-f', `claude/${alias}`, from);
    if (r.status === 0) branch = `claude/${alias}`;
  }
  logLine({ event: 'land-alias', build: b.id, alias, linked, branch });
  return { id: b.id, alias, name: alias, dir: existsSync(link) ? link : '', branch, from, linked,
    note: `land it with vps.build_land name=${alias}${branch ? ` (claude/${alias} is at ${from})` : ` (no local ${from} to point claude/${alias} at)`}` };
}

// ------------------------------------------------------------------ build rules (build-rules@1, the VPS's share)

/** The plugin that provides service:axf.build-rules@1 (found by capability, never by folder name): { dir, runner } or null. */
export function buildRulesProvider(root = REPO_ROOT) {
  const base = join(root, 'apps/console-web/plugins');
  let dirs = []; try { dirs = readdirSync(base).sort(); } catch { return null; }
  for (const d of dirs) {
    const m = readJson(join(base, d, 'plugin.json'));
    if (m && Array.isArray(m.provides) && m.provides.includes('service:axf.build-rules@1')) { const runner = join(base, d, 'build-rules-runner.mjs'); return existsSync(runner) ? { dir: join(base, d), runner } : null; }
  }
  return null;
}

/** The session's share of the build rules for one build (brief-blocks@1), from the store; null when it can't be read. */
export function storeBlocks(b) {
  try { return BR.briefBlocks(BR.load().store, { id: b.id, title: b.title, text: b.detail || '' }); } catch { return null; }
}

/**
 * Run the VPS's build rules for one phase (before | after) without holding the dispatcher: the provider's runner in the
 * background; its results land in the rule history and the gate's History. AXF_BUILD_RULES=off skips it, and so does a
 * test builds store (AXF_BUILDS_STORE) unless AXF_BUILD_RULES=on.
 */
export function runBuildRules(id, phase, { env = process.env, by = 'dispatcher' } = {}) {
  if (env.AXF_BUILD_RULES === 'off' || (env.AXF_BUILDS_STORE && env.AXF_BUILD_RULES !== 'on')) return { skipped: 'off' };
  const p = buildRulesProvider();
  if (!p) return { skipped: 'no build-rules provider' };
  try {
    // in the build's worktree, so a fixer's files (home card, help stub, THREADS row) are committed on its branch
    const wt = worktreeOf(id, env);
    const at = existsSync(wt) ? ['--root', wt, '--commit'] : [];
    const child = spawn(process.execPath, [p.runner, 'run', '--build', id, '--phase', phase, '--by', by, ...at], { cwd: REPO_ROOT, detached: true, stdio: 'ignore', env });
    child.unref();
    logLine({ event: 'build-rules', build: id, phase, pid: child.pid });
    return { started: true, pid: child.pid };
  } catch (e) { return { skipped: str(e.message, 200) }; }
}

/** The brief file: what Brett said first (build-origin@1 blocks), then the orchestrator's phase brief, then the rules. */
export function briefFor(b, rules, opts, more = {}) { return fitBriefFor(b, rules, opts, more).text; }

const bytes = (t) => Buffer.byteLength(t, 'utf8');
/** `t` cut to at most `max` bytes on a character boundary. */
const cutBytes = (t, max) => { if (bytes(t) <= max) return t; let s = Buffer.from(t, 'utf8').subarray(0, Math.max(0, max)).toString('utf8'); if (s.endsWith('�')) s = s.slice(0, -1); return s; };

/**
 * The brief and how it was fitted under the byte cap (opts.maxBytes, default settings briefMaxBytes): { text, bytes,
 * maxBytes, trimmed: [what was cut] }. Trimmed in this order until it fits: fewer steps listed (40 → 20 → 10 → 5), the
 * rules block, then the end of the phase brief. "Brett said (verbatim)", the addenda, the header and the Pipeline
 * paragraph are never cut.
 */
export function fitBriefFor(b, rules, { account, model, kind = '', retry = '', maxBytes = 0 }, { blocks = storeBlocks(b) } = {}) {
  const cap = maxBytes > 0 ? maxBytes : P.DEFAULTS.briefMaxBytes;
  const o = b.origin ?? {};
  const addenda = (o.addenda ?? []).map((a, i) => addendumBlock(i + 1, a));
  const head = [`# Build: ${b.id}`, '', saidBlock(o), ...(addenda.length ? ['', ...addenda] : []), '', '## What to build'].join('\n');
  const pipeline = ['', '## Pipeline',
    `Parallel steps: steps with a dependsOn list may run in step sessions beside you (Fill every slot). Before you start a step, run \`node apps/console-web/plugins/build-orchestrator/pipeline.mjs fill status ${b.id}\`: skip any step it shows running elsewhere and every step waiting on one, and leave their files alone; their branches merge into yours by themselves.`,
    `This session was started by the orchestrator's dispatcher on Claude account ${account}${kind === 'api' ? ' (an API key: billed per token, keep it lean)' : ''} for the ${model} phase. Work through every step of the phase in this one session: they are checkpoints, not separate tasks. As each step finishes, commit it on your branch, push, and tick it (orchestrator.mjs act step ${b.id} <stepId> done), then go straight on to the next; nothing is lost if the session dies, the next one starts at the first open step on the same branch. When this phase's steps are done, stop: the dispatcher starts the next phase on the right account. If you must stop early with steps left, say why in a build note (orchestrator.mjs act note ${b.id} "…"); the build goes back to Pending for Brett.`].join('\n');
  // the session's rules from the Build rules tab; with this block the launcher appends no second one
  let rulesText = blocks?.blocks?.rules ? `\n\n${blocks.blocks.rules}` : '';
  // done-means-merged@1: a relaunch by the retry runner says what failed, what was tried and what to do differently
  const retryText = retry ? `\n\n${retry}` : '';
  const compose = (body) => `${head}\n${body}\n${pipeline}${rulesText}${retryText}`;
  const trimmed = [];
  let body = orch.brief(b, rules, { blocks });
  let text = compose(body);
  for (const lim of [20, 10, 5]) {
    if (bytes(text) <= cap) break;
    body = orch.brief(b, rules, { blocks, stepLimit: lim }); text = compose(body); trimmed.push(`step list to ${lim} open steps`);
  }
  if (bytes(text) > cap && rulesText) {
    const room = cap - bytes(compose(body)) + bytes(rulesText);
    const note = '\n… (rules block trimmed to fit the brief size cap, builds.briefMaxBytes)';
    rulesText = room > bytes(note) + 200 ? `${cutBytes(rulesText, room - bytes(note))}${note}` : '';
    text = compose(body); trimmed.push('rules block');
  }
  if (bytes(text) > cap) {
    const note = '\n… (phase brief trimmed to fit the brief size cap, builds.briefMaxBytes)';
    const room = cap - bytes(compose('')) - bytes(note);
    body = `${cutBytes(body, Math.max(0, room))}${note}`; text = compose(body); trimmed.push('phase brief');
  }
  return { text, bytes: bytes(text), maxBytes: cap, trimmed };
}

/**
 * The brief of a step-scoped launch (a parallel step, `claude-headless.sh --step`): only that step, what each of its
 * dependsOn steps produced (text, files, note, done) and the files it touches, plus the standing rules. The session works
 * in its step worktree on `<build-branch>--<step>`, ticks that one step and stops; the dispatcher merges it back.
 */
export function stepBriefFor(b, stepId, rules, { account = '', model = '' } = {}) {
  const st = (b.steps ?? []).find((x) => x.id === stepId);
  if (!st) throw Object.assign(new Error(`${b.id} has no step ${stepId}`), { code: 2 });
  const deps = BP.dependsOn(b, st).map((id) => b.steps.find((x) => x.id === id)).filter(Boolean);
  const branch = BP.stepBranch(b, st, { parallel: true }); const buildBranch = BP.stepBranch(b, st);
  const o = b.origin ?? {};
  const files = BP.stepFiles(st);
  return [
    `# Build: ${b.id} · step ${st.id} only`, '',
    saidBlock(o), '',
    '## What to build',
    `Continue build "${b.title}" (${b.id}) — one step only: ${st.id}, model ${st.model}. Other steps of this build run in other sessions at the same time; do only this one.`,
    `Rules: stay in this one session; no sub-agents; ≤ ${Math.min(10, Number(rules?.maxStepMinutes) || 10)} min; read only the files listed; stop when this step is done.`,
    `Look: ${orch.ASSET_RULE}`,
    `API: ${orch.API_RULE}`,
    '', `## Your step`,
    `[ ] ${st.id}${st.estimate ? ` (~${st.estimate})` : ''} ${st.text}`,
    files.length ? `Files it touches: ${files.join(', ')}. Change nothing else unless the step cannot be done without it; then say which file in a step note.` : 'Files it touches: not listed. Keep the change small and say which files you changed in a step note.',
    st.checks?.length ? `Checks: ${st.checks.join(' · ')}` : '',
    '', `## What it builds on (dependsOn)`,
    ...(deps.length ? deps.map((d) => `- ${d.id} ${d.done ? 'done' : d.skip ? 'skipped' : 'OPEN'}: ${d.text}${BP.stepFiles(d).length ? ` · files: ${BP.stepFiles(d).join(', ')}` : ''}${d.note ? ` · note: ${str(d.note, 400).replace(/\n/g, ' / ')}` : ''}`) : ['- nothing: this step starts from the build branch as it is']),
    `Their work is merged into ${buildBranch}, which this branch was made from.`,
    '', `## Pipeline`,
    `This step session was started by the orchestrator's dispatcher${account ? ` on Claude account ${account}` : ''}${model ? ` (${model})` : ''} in its own worktree on branch ${branch}. Commit on that branch and push it; never merge it into ${buildBranch} or main yourself: the dispatcher merges it back. When the step is done, tick it (node apps/console-web/plugins/build-orchestrator/orchestrator.mjs act step ${b.id} ${st.id} done) and stop. If you cannot finish, say why in a step note (orchestrator.mjs act note ${b.id} "${st.id}: …") and stop: the step goes back to ready.`,
  ].filter((l) => l !== '').join('\n').replace(/\n(## )/g, '\n\n$1');
}

/**
 * Retired (Dec 2 2026): the builds@1 dispatcher no longer starts a session or a worktree. Every caller gets the same
 * refusal, without a throw, and one log line; Pipeline 2.0 (pipeline2.mjs) is the only launcher.
 * → { ok: false, reason: 'legacy-dispatcher-retired' }
 */
export function launch(b) { return retiredLaunch(b); }

// ------------------------------------------------------------------ session ends

/** Statuses a build already holds when its last step was ticked before the session ended (done-means-merged@1: landing / landed; built / complete legacy). */
const SETTLED = ['built', 'landing', 'landed', 'complete'];
const headlessDir = (env = process.env) => env.AXF_HEADLESS_DIR || '/var/tmp/axf-headless';
function readEvents(env = process.env) {
  let t = ''; try { t = readFileSync(join(headlessDir(env), 'events.jsonl'), 'utf8'); } catch { return []; }
  return t.split('\n').flatMap((l) => { if (!l.trim()) return []; try { return [JSON.parse(l)]; } catch { return []; } });
}
function tmuxHas(name) {
  if (process.env.AXF_SLOTS_TMUX === 'off') return null;
  const r = spawnSync('tmux', ['has-session', '-t', `=${name}`], { encoding: 'utf8' });
  return r.error ? null : r.status === 0;
}

/**
 * One run's end, written through the builds store (journalled): the exit transition (build-pipeline@1 nextStatusOnExit()
 * via pipeline-core endOutcome()) decides the status. A phase done with steps left goes back to the Queue at its place
 * with the note "phase <n> done, requeued for <model>"; Pending only when Brett is needed. `kind` is what the headless
 * wrapper reported (phase-done | crash | stopped, '' when only the exit code is known): a crash report is a crash
 * whatever the exit code says. A run that stopped on a Claude sign-in failure is held in Pending until the account
 * signs in again (authWaitsTick). `log` is the run's log file (for the failure reason), `vanished` = no end event at all.
 * Returns { id, outcome, status, reason, exit, phase, next, auth? }.
 */
/**
 * launch-retry: did this run die at launch (pipeline-core launchCrashOf)? Reads the run log's tail and whether the run's
 * stream file got any output since the launch (the launcher truncates it as claude starts). → { why } or null.
 */
export function launchCrashFor(b, { exit, kind = '', log = '', env = process.env } = {}) {
  const wt = worktreeOf(b.id, env);
  const logFile = log ? (log.startsWith('/') ? log : join(wt, log)) : join(wt, `${b.id}.log`);
  let streamBytes = -1;
  try {
    const st = statSync(join(wt, `${b.id}.jsonl`));
    // the launcher truncates it as claude starts: written since this launch and still empty = no first output;
    // older than this launch or missing = unknown (the run may not have reached the launcher at all)
    streamBytes = st.mtimeMs >= Date.parse(b.pipeline?.launchedAt || 0) - 5000 ? st.size : -1;
  } catch { streamBytes = -1; }
  return P.launchCrashOf({ exit, kind, tail: tailOf(logFile), streamBytes });
}

/**
 * A launch crash goes back to the Queue by itself after a backoff (1, 4, 16 min), outside the maxRuns cap, the reason
 * on the build. After `pipeline.retries` (retriesMax, default 3) in a row it stops retrying: the record says gaveUp, a banner alert says why, and
 * the run is ended the normal way (returns null). Returns the endRun result when requeued.
 */
export function requeueLaunchCrash(b, why, { alert = () => {}, env = process.env, now = Date.now() } = {}) {
  const count = (b.pipeline?.launchRetry?.count ?? 0) + 1;
  const at = new Date(now).toISOString(); const max = retriesMax(env);
  if (count > max) {
    setPipeline(b.id, { launchRetry: { count: count - 1, lastError: why, at, retryAt: '', gaveUp: true } }, { note: `Launch crashed again (${why}): ${count - 1} launch retries used, no more by itself. Retry by hand once the launcher error is fixed.`, action: 'pipeline:launch-retry' });
    alert('launch-crash', { id: b.id, title: b.title, count: count - 1, why, account: b.pipeline?.account });
    logLine({ event: 'launch-crash', build: b.id, count: count - 1, why, gaveUp: true });
    return null;
  }
  const mins = P.launchBackoffMin(count);
  const retryAt = new Date(now + mins * 60e3).toISOString();
  const runs = Math.max(0, (b.pipeline?.runs ?? 1) - 1); // a launch crash is not a run: it never counts towards maxRuns
  setPipeline(b.id, { session: '', slot: '', runs, launchRetry: { count, lastError: why, at, retryAt, gaveUp: false }, note: `launch crashed: retry ${count}/${max} at ${retryAt}` },
    { status: 'queued', note: `Launch crashed (${why}). Back in the Queue: retry ${count} of ${max} in ${mins} min (not counted as a run).`, action: 'pipeline:launch-retry' });
  lock.release(b.id, { dir: worktreeOf(b.id, env) });
  logLine({ event: 'launch-crash', build: b.id, count, why, retryAt });
  return { id: b.id, outcome: 'requeued', status: 'queued', reason: 'launch-crash', exit: null, phase: b.pipeline?.phase ?? '', next: BP.nextModel(b), launchRetry: { count, why, retryAt } };
}

export function endRun(b, { exit, kind = '', phase = '', log = '', vanished = false, alert = () => {}, settings = loadSettings(), env = process.env } = {}) {
  const settled = SETTLED.includes(b.status);
  // launch-retry: a run that died at launch is requeued with a backoff, separate from the maxRuns session cap
  let gaveUp = null;
  if (!settled) {
    const lc = launchCrashFor(b, { exit, kind, log, env });
    if (lc) { const rq = requeueLaunchCrash(b, lc.why, { alert, env }); if (rq) return rq; b = readBuild(b.id) ?? b; gaveUp = b.pipeline?.launchRetry ?? null; }
  }
  // the wrapper's kind wins over the bare code: a crash is never a clean end; phase-done / stopped are clean ends whose
  // phase the store still has to confirm (a phase-done claim with its phase's steps open lands as 'stopped' in Pending)
  const code = kind === 'crash' ? (exit || 1) : kind === 'phase-done' || kind === 'stopped' ? 0 : exit;
  const r = P.endOutcome(phase && !b.pipeline?.phase ? { ...b, pipeline: { ...b.pipeline, phase } } : b, { exit: code, account: b.pipeline.account, session: b.pipeline.session }, settings);
  // a run that stopped on a Claude sign-in failure: held in Pending (a relaunch would hit the same login) until the
  // account signs in again, then re-queued once (authWaitsTick)
  const auth = !settled && r.outcome !== 'finished' && r.reason !== 'phase-done' ? P.authFailureOf(tailOf(log)) : '';
  if (auth) {
    r.status = 'pending';
    r.note = `${r.note} It stopped on a Claude login failure on ${b.pipeline.account || 'its account'}: ${auth}. Held in Pending: it goes back to the Queue by itself once the login works.`;
  }
  if (settled) { r.outcome = 'finished'; r.status = b.status; r.reason = 'all-done'; r.run = { ...r.run, outcome: 'finished', reason: 'all-done' }; r.note = `Session ${b.pipeline.session} on ${b.pipeline.account || '?'} ended (exit ${exit}); the build was already ${b.status}.`; }
  const next = BP.nextModel(b);
  const journal = r.reason === 'phase-done' && !auth ? `phase ${r.run.phase || '?'} done, requeued for ${next || '?'}: ${r.note}` : r.note;
  // a run cut off by the login is not the build's fault: it does not count towards maxRuns
  setPipeline(b.id, { ...r.patch, lastRun: r.run, note: r.outcome === 'finished' ? '' : r.note, launchRetry: gaveUp, ...(auth ? { runs: Math.max(0, (b.pipeline.runs || 1) - 1) } : {}) }, { status: r.status, note: journal, action: r.reason === 'phase-done' && !auth ? 'pipeline:requeue' : 'pipeline:end' });
  lock.release(b.id, { dir: worktreeOf(b.id, env) });
  // done-means-merged@1: a retry run that got its phase (or the whole build) done closes its attempt ok and the failure;
  // a run that failed again is closed as failed by the detector in the same tick (recordFailure)
  if (!auth && (r.reason === 'phase-done' || r.reason === 'all-done') && (b.attempts ?? []).some((a) => a.result === 'started')) closeAttempt(b.id, 'ok', r.note);
  // the build's end hook: the VPS's 'after' rules (home card, help stub, PR + link, THREADS, …) once a run ends
  if (!auth) runBuildRules(b.id, 'after', { env });
  if (auth) {
    authWait(b.id, { account: b.pipeline.account, error: auth, session: b.pipeline.session });
    alert('oauth', { id: b.id, title: b.title, account: b.pipeline.account, error: auth, everyMin: settings.healthEveryMin });
  } else {
    // a run that did not finish: the exact reason is the last error the run printed (a crash, a refused gate, a launcher error)
    const why = r.outcome === 'finished' ? '' : P.lastReasonOf(tailOf(log));
    alert(r.outcome === 'failed' ? 'failed' : 'ended', { id: b.id, title: b.title, outcome: r.outcome, note: why ? `${r.note}\nWhy: ${why}` : !vanished ? r.note : `${r.note}\nWhy: its session vanished without an end event (killed, or the VPS restarted).`, account: b.pipeline.account });
  }
  logLine({ event: 'ended', build: b.id, outcome: r.outcome, reason: r.reason, kind, exit, phase: r.run.phase, next, account: b.pipeline.account, session: b.pipeline.session, ...(auth ? { auth } : {}) });
  if (r.outcome === 'failed') crewSay('dispatcher', 'failed', `${b.id} failed: ${r.note}`, { ref: b.id });
  else if (r.outcome === 'returned' || auth) crewSay('dispatcher', 'waiting', `${b.id} stopped with steps left and is back in Pending. Brett, it needs you: ${r.note}`, { ref: b.id });
  else crewSay('dispatcher', 'done', `${b.id}: ${r.note}`, { ref: b.id });
  return { id: b.id, outcome: r.outcome, status: r.status, reason: r.reason, exit, phase: r.run.phase, next, ...(auth ? { auth } : {}) };
}

/** The build's worktree folder (where its lock lives). */
export const worktreeOf = (id, env = process.env) => join(worktreesRoot(env), id);
/** Anything alive for this build (build-lock@1: tmux axf-<id>*, claude pids in its worktree, a fresh lock). */
export function buildLive(id, { env = process.env, useLock = true } = {}) {
  return lock.liveness(id, { dir: worktreeOf(id, env), useLock, env: lockEnv(env) });
}

/** Running builds whose session ended: { id, outcome, status, reason, exit, auth? }. */
export function checkEnds({ alert = () => {}, env = process.env } = {}) {
  const store = rowsByStatus(['running', 'waiting', 'fixing', ...SETTLED]); const settings = loadSettings();
  const events = readEvents(env);
  const out = [];
  for (const b of live(store)) {
    // a build whose last step was ticked is already landing / landed when its session ends: close the run record, keep the status
    const settled = SETTLED.includes(b.status);
    if (!b.pipeline?.session || !(b.status === 'running' || b.status === 'waiting' || b.status === 'fixing' || settled)) continue;
    const since = Date.parse(b.pipeline.launchedAt || 0) - 5000;
    // an end already handled never ends the next run: session names repeat (axf-<build>--<agent>) and a retry may
    // relaunch within seconds of the last end (done-means-merged@1)
    const handled = Date.parse(b.pipeline.lastRun?.at || 0) || 0;
    const end = events.filter((e) => e.event === 'session-end' && e.session === b.pipeline.session && Date.parse(e.at || 0) >= since && Date.parse(e.at || 0) > handled).pop();
    let exit = null;
    if (end) exit = Number.isInteger(end.exit) ? end.exit : Number(end.exit) || 0;
    else {
      // no end event: the session may have died with tmux (a reboot, a kill). After a grace period, gone = a crash.
      const alive = tmuxHas(b.pipeline.session);
      if (alive !== false || Date.now() - Date.parse(b.pipeline.launchedAt || 0) < GONE_GRACE_MS) {
        if (alive) lock.beat(b.id, { dir: worktreeOf(b.id, env), session: b.pipeline.session });
        continue;
      }
      // its own tmux name is gone: dead only when no other session (a renamed duplicate) or claude pid is alive either
      const l = buildLive(b.id, { env, useLock: false });
      if (l.live) { logLine({ event: 'still-alive', build: b.id, session: b.pipeline.session, sessions: l.sessions, pids: l.pids }); continue; }
      exit = 1;
    }
    // its own session ended while parallel step sessions still work: the build stays in Building until they are done
    const stepLive = b.steps.filter((x) => !x.done && !x.skip && BP.claimLive(x.claim) && !str(x.claim.runId).startsWith('main:'));
    if (!settled && exit === 0 && stepLive.length) {
      const note = `Session ${b.pipeline.session} ended; ${stepLive.length} step${stepLive.length === 1 ? '' : 's'} still run${stepLive.length === 1 ? 's' : ''} in parallel (${stepLive.map((x) => x.id).join(', ')}): the build stays in Building and goes back to the Queue if steps are left when they finish.`;
      setPipeline(b.id, { session: '', slot: '', note: 'waiting on parallel steps' }, { status: b.status, note, action: 'pipeline:end' });
      logLine({ event: 'ended', build: b.id, outcome: 'parallel', exit, session: b.pipeline.session });
      out.push({ id: b.id, outcome: 'parallel', status: b.status, exit });
      continue;
    }
    out.push(endRun(b, { exit, kind: end?.kind || '', phase: end?.phase || '', log: end?.log || '', vanished: !end, alert, settings, env }));
  }
  return out;
}

// ------------------------------------------------------------------ fill every slot: parallel step sessions (BUILD-PARALLEL)

/**
 * The Claude settings the fill round follows (claude-settings registry, owner flags there): autoQueuePending (default
 * off, Brett's click only), maxParallelPerBuild (default 3). Missing keys = defaults. The round itself has no switch:
 * the hard limit (agent-slots' live count) is what stops a launch.
 */
export function fillSettings(env = process.env) {
  const v = claudeSettings(env);
  const n = Number(v['builds.maxParallelPerBuild']);
  return { autoQueuePending: v['builds.autoQueuePending'] === true, maxParallelPerBuild: Number.isInteger(n) && n >= 1 ? Math.min(12, n) : BP.FILL_DEFAULTS.maxParallelPerBuild };
}

/**
 * Fill every slot, read-only (the one handler behind REST GET /pipeline/fill, the plugin command pipeline-fill-status,
 * `pipeline.mjs fill status`, the voice action and agent-slots' `fill` view): the slots (one row per slot: which build
 * and step runs there, or free), the ready steps, what planFill would launch next (dry run), the settings and, with
 * `build`, that build's steps with their dependency state.
 */
export function fillStatus({ env = process.env, build = '', now = Date.now() } = {}) {
  const store = rowsByStatus(OPEN_STATUSES); const state = loadState(); const fill = fillSettings(env); const sl = slotsNow();
  const inputs = fillInputs({ store, state, env, fill, sl, now });
  const plan = BP.planFill(inputs);
  plan.waits.push(...P.clashWaits(inputs.running, now));
  const sessions = stepRecs(state);
  const rows = (sl.running ?? []).map((r, i) => {
    const rec = Object.values(sessions).find((x) => (r.session && x.session === r.session) || (r.build && x.id === r.build && r.step && x.step === r.step));
    return { n: i + 1, id: r.id, name: r.name, build: r.build || rec?.id || '', step: r.step || rec?.step || '', state: r.state, session: r.session || '', since: r.startedAt || '', main: !(r.step || rec) };
  });
  const cap = Number(sl.cap) || rows.length;
  for (let i = rows.length; i < cap; i++) rows.push({ n: i + 1, id: '', name: '', build: '', step: '', state: 'free', session: '', since: '', main: false });
  const slotOf = (ri) => rows.find((r) => (ri.slot && r.id === ri.slot) || (ri.session && r.session === ri.session))?.n ?? 0;
  const ready = inputs.running.flatMap((b) => BP.readySteps(b, { now }).map((st) => ({ id: b.id, step: st.id, text: str(st.text, 200), model: st.model, parallel: BP.isParallelStep(st), files: BP.stepFiles(st) })));
  const parallelOf = (b) => b.steps.filter((x) => !x.done && !x.skip && BP.claimLive(x.claim, now) && !str(x.claim.runId).startsWith('main:')).length;
  const builds = inputs.running.map((b) => ({ id: b.id, title: str(b.title, 160), parallel: parallelOf(b), cap: b.pipeline?.maxParallel > 0 ? b.pipeline.maxParallel : fill.maxParallelPerBuild }));
  const one = build ? storeCore.findBuild(store, build) : null;
  if (build && !one) throw Object.assign(new Error(`no build "${build}"`), { code: 2 });
  return {
    ok: true, at: new Date(now).toISOString(), settings: fill,
    slots: { cap, used: Number(sl.used) || 0, free: Number(sl.free) || 0, ...(sl.hard?.max ? { hard: { max: sl.hard.max, live: sl.hard.live, free: sl.hard.free } } : {}), rows },
    ready, builds, plan: { launches: plan.launches, waits: plan.waits, free: plan.free, blocked: plan.blocked }, sessions: Object.entries(sessions).map(([runId, r]) => ({ runId, ...r })),
    ...(one ? { build: { id: one.id, title: one.title, status: one.status, branch: BP.stepBranch(one, null), steps: P.stepStates(P.withMainClaim(one, now), { now, root: worktreesRoot(env), sessions, slotOf }) } } : {}),
  };
}

/**
 * One dispatcher round now (REST POST /pipeline/fill/run, pipeline-fill-run, `pipeline.mjs fill run`, voice). On the VPS
 * host (it sees the Claude logins) the tick runs at once and its fill part is returned; elsewhere (the console's
 * container) the request is filed and the host's dispatcher runs it on its next minute. → { ok, ran, requested, fill }
 */
export function fillRun({ env = process.env, by = process.env.AXF_ACTOR || 'console' } = {}) {
  if (!seesAccounts(env) && !env.AXF_PIPELINE_FILL_RUN_HERE) {
    const r = { at: nowIso(), by: str(by, 80) }; writeJson(files().fillRequest, r);
    return { ok: true, ran: false, requested: r.at, note: "filed: the dispatcher on the VPS runs a round within a minute" };
  }
  const t = tick({ env });
  try { rmSync(files().fillRequest, { force: true }); } catch { /* none */ }
  return { ok: true, ran: true, at: t.at, launched: t.launched.map((l) => ({ id: l.id, account: l.account, model: l.model })), fill: { launched: t.fill.launched.map((l) => ({ id: l.id, step: l.step, account: l.account, session: l.session })), ended: t.fill.ended, autoQueued: t.fill.autoQueued ?? [], plan: t.fill.plan ? { launches: t.fill.plan.launches, waits: t.fill.plan.waits, free: t.fill.plan.free, blocked: t.fill.plan.blocked } : null } };
}

/**
 * Set one step's dependsOn (REST POST /builds/:id/steps/:step/deps, pipeline-step-deps, `pipeline.mjs fill deps`,
 * voice). `deps` = step ids of the same build ([] = independent), or null / 'sequential' = no list (it waits for the
 * step before it, as before). Refused: an unknown id, the step itself, a settled step's list (unless that list names a
 * step the build does not have: then it may be repaired), or a cycle.
 */
export function setStepDeps(id, stepId, deps, { by = process.env.AXF_ACTOR || 'console' } = {}) {
  let out = null;
  updateBuild(id, (rec) => {
    if (!rec) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
    const st = rec.steps.find((x) => x.id === stepId); if (!st) throw Object.assign(new Error(`${id} has no step ${stepId}`), { code: 2 });
    // a settled step's list no longer matters, except to repair one that names a step the build does not have (the
    // store check reports that as an error, so it must stay fixable)
    const dangling = Array.isArray(st.after) && st.after.some((x) => !rec.steps.some((y) => y.id === x));
    if ((st.done || st.skip) && !dangling) throw Object.assign(new Error(`${id} ${stepId} is ${st.done ? 'done' : 'skipped'}: its dependencies no longer matter`), { code: 2 });
    const seq = deps == null || deps === 'sequential';
    const list = seq ? null : (Array.isArray(deps) ? deps : String(deps).split(/[\s,]+/)).map((x) => str(x, 40).trim()).filter(Boolean);
    if (list) {
      if (list.includes(stepId)) throw Object.assign(new Error(`${stepId} cannot wait on itself`), { code: 2 });
      const bad = list.filter((x) => !rec.steps.some((y) => y.id === x)); if (bad.length) throw Object.assign(new Error(`${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} not a step of ${id}`), { code: 2 });
    }
    const before = BP.dependsOn(rec, st);
    if (seq) delete st.after; else st.after = [...new Set(list)].slice(0, 20);
    const cyc = storeCore.dependencyCycles(rec);
    if (cyc.length) throw Object.assign(new Error(`that makes a dependency cycle: ${cyc[0].join(' → ')}`), { code: 2 });
    const now = nowIso(); st.updatedAt = now; rec.updatedAt = now;
    const after = BP.dependsOn(rec, st);
    rec.notes.push({ text: `${stepId} dependencies set by ${str(by, 80)}: ${seq ? `sequential (after ${after.join(', ') || 'nothing'})` : after.length ? `after ${after.join(', ')}` : 'independent'} (was ${before.join(', ') || 'none'})`, at: now });
    out = { ok: true, id: rec.id, step: stepId, dependsOn: after, explicit: seq ? null : st.after, parallel: BP.isParallelStep(st) };
  }, { by, action: 'pipeline:step-deps', note: `${id}/${stepId}` });
  return out;
}

/** One line per slot and per planned launch, for the CLI and agent-slots' `fill` view. */
export function fillLines(f) {
  const L = [`slots ${f.slots.used}/${f.slots.cap} · ${f.slots.free} free · max ${f.settings.maxParallelPerBuild} parallel steps per build · auto-queue pending ${f.settings.autoQueuePending ? 'on' : 'off'}`];
  for (const r of f.slots.rows) L.push(`  slot ${r.n}: ${r.state === 'free' ? 'free' : `${r.build || r.name}${r.step ? ` ${r.step}` : ''} (${r.state})`}`);
  L.push(f.plan.launches.length ? 'next (dry run):' : `next (dry run): nothing${f.plan.blocked ? ` (${f.plan.blocked})` : ''}`);
  for (const l of f.plan.launches) L.push(`  ${l.kind} ${l.id}${l.step ? ` ${l.step}` : ''} on ${l.account} (${l.model}): ${l.why}`);
  for (const w of f.plan.waits.slice(0, 12)) L.push(`  waits ${w.id}${w.step ? ` ${w.step}` : ''}: ${w.why}`);
  if (f.build) for (const st of f.build.steps) L.push(`  ${f.build.id} ${st.id} ${st.state}${st.why ? ` (${st.why})` : ''}${st.dependsOn.length ? ` after ${st.dependsOn.join(', ')}` : ''}`);
  return L.join('\n');
}

/** The step sessions the dispatcher started and still watches: state.steps = { <runId>: { id, step, session, slot, account, model, dir, branch, launchedAt, merging } }. */
const stepRecs = (state) => (state.steps && typeof state.steps === 'object' ? state.steps : (state.steps = {}));
const runKey = (id, step) => `${id}/${step}`;

/** The planner's inputs from the store, the slots, the accounts and the step sessions running now. */
export function fillInputs({ store, state, env = process.env, settings = loadSettings(env), fill = fillSettings(env), sl = slotsNow(), launchedNow = 0, now = Date.now() } = {}) {
  const builds = runnable(store);
  const running = builds.filter((b) => b.status === 'running' || b.status === 'waiting').map((b) => P.withMainClaim(b, now));
  const accounts = accountsRead(store, settings, env).accounts.map((a) => ({ ...a }));
  // step sessions are not in pipeline.account: count them on their accounts
  for (const r of Object.values(stepRecs(state))) { const a = accounts.find((x) => x.name === r.account); if (a && !r.merging) { a.running += 1; a.free = Math.max(0, a.free - 1); } }
  const slotsView = { ...sl, free: Math.max(0, (Number(sl.free) || 0) - launchedNow) };
  return { slots: slotsView, accounts, running, queue: [], pending: [], settings: { maxParallelPerBuild: fill.maxParallelPerBuild, autoQueuePending: false, apiOverflow: settings.apiOverflow !== false }, now };
}

/**
 * Retired (Dec 2 2026, see launch()): refuses like launch(), nothing is claimed or started. It used to
 * start one parallel step session (a planFill `step` launch): claim the step on the build (builds-live carries it to
 * main at once), make its step worktree off the build branch, write the step-scoped brief and start
 * `claude-headless.sh --step` there, which books its own agent slot and passes the per-step model gate. A launch that
 * fails gives the claim back. → { runId, session, slot, dir, branch }
 */
export function launchStep(b, item) { return retiredLaunch(b, str(item?.step, 80)); }

/**
 * Step sessions that ended (an end event, or tmux gone past the grace period): a ticked step is merged back
 * (mergeStepBack; deferred = tried again next tick); an unticked one is a crash: its claim goes, the step is ready again,
 * and after STEP_MAX_RUNS runs it is left to the build's own session (parallel: never) with a note. Live sessions get
 * their claim renewed (a step may outlive the 45-minute TTL). → [{ id, step, outcome }]
 */
export function checkStepEnds({ state, env = process.env, alert = () => {}, now = Date.now() } = {}) {
  const recs = stepRecs(state); const events = readEvents(env); const out = [];
  state.stepRuns = state.stepRuns && typeof state.stepRuns === 'object' ? state.stepRuns : {};
  for (const [runId, r] of Object.entries(recs)) {
    const b = readBuild(r.id); const st = b?.steps.find((x) => x.id === r.step);
    if (!b || !st || b.deleted) { delete recs[runId]; continue; }
    if (r.merging || (st.done && !r.session)) {
      const m = mergeStepBack(r.id, r.step, { env });
      if (!m.deferred) { delete recs[runId]; out.push({ id: r.id, step: r.step, outcome: m.merged ? 'merged' : 'conflict', why: m.why }); if (m.conflict) alert('step-conflict', { id: r.id, step: r.step, note: m.why }); }
      continue;
    }
    const since = Date.parse(r.launchedAt || 0) - 5000;
    const end = events.filter((e) => e.event === 'session-end' && Date.parse(e.at || 0) >= since && (e.session === r.session || (e.step === r.step && str(e.name).startsWith(r.id)))).pop();
    let exit = null;
    if (end) exit = Number.isInteger(end.exit) ? end.exit : Number(end.exit) || 0;
    else {
      const alive = r.session ? tmuxHas(r.session) : null;
      if (alive !== false || now - Date.parse(r.launchedAt || 0) < GONE_GRACE_MS) {
        // still working: keep its claim alive past the TTL
        if (!st.done) updateBuild(r.id, (rec) => { const c = rec && BP.claimStep(rec, r.step, { runId, slot: r.slot, account: r.account, branch: r.branch, model: r.model, now }); if (c?.ok) Object.assign(rec, c.build); }, { by: 'dispatcher', action: 'pipeline:step-renew', note: `${r.id}/${r.step}` });
        continue;
      }
      exit = 1;
    }
    if (st.done) { r.merging = true; r.session = ''; const m = mergeStepBack(r.id, r.step, { env }); if (!m.deferred) delete recs[runId]; out.push({ id: r.id, step: r.step, outcome: m.deferred ? 'merge-deferred' : m.merged ? 'merged' : 'conflict', why: m.why }); if (m.conflict) alert('step-conflict', { id: r.id, step: r.step, note: m.why }); continue; }
    const k = runKey(r.id, r.step); const runs = (state.stepRuns[k] ?? 0);
    const last = runs >= P.STEP_MAX_RUNS;
    const note = last ? `step session ${r.session || runId} ended (exit ${exit}) without ticking ${r.step}: ${runs} runs, left to the build's own session` : `step session ${r.session || runId} ended (exit ${exit}) without ticking ${r.step}: ready again (run ${runs} of ${P.STEP_MAX_RUNS})`;
    updateBuild(r.id, (rec) => {
      if (!rec) return;
      const rel = BP.releaseStep(rec, r.step, { runId, note }); if (rel.ok) Object.assign(rec, rel.build);
      if (last) { const x = rec.steps.find((y) => y.id === r.step); if (x) x.parallel = 'never'; }
      rec.notes.push({ text: `${r.step}: ${note}`, at: nowIso() }); rec.updatedAt = nowIso();
    }, { by: 'dispatcher', action: 'pipeline:step-end', note: `${r.id}/${r.step}` });
    delete recs[runId];
    if (last) delete state.stepRuns[k];
    out.push({ id: r.id, step: r.step, outcome: last ? 'gave-up' : 'requeued', exit });
    logLine({ event: 'step-ended', build: r.id, step: r.step, exit, runs, last });
  }
  return out;
}

// ------------------------------------------------------------------ failure detector (done-means-merged@1, s7)

/** The retry policy: the done-means-merged build rule's settings when it has them, else the defaults (retry-policy@1). */
export function retryPolicy() {
  // vps-never-gives-up: the caps never cut the ladder short; only a ladder with no rung left gives up
  const ceil = { maxAttempts: RL.MAX_ATTEMPTS_RANGE[1], maxTotal: RL.MAX_TOTAL_RANGE[1] };
  try { const r = BR.load().store.rules.find((x) => x.id === 'done-means-merged'); return P.exhaustPolicy(RL.normPolicy(r?.settings ?? {}), r?.settings ?? {}, ceil); } catch { return P.exhaustPolicy(RL.normPolicy({}), {}, ceil); }
}
/** The auto-lander's land.json items by build id (the merge-queue provider's data; found by capability, never by folder). */
export function landItems(env = process.env) {
  let dir = env.AXF_PUSH_BANNER_DIR || '';
  if (!dir) {
    const plugins = join(REPO_ROOT, 'apps/console-web/plugins');
    try {
      for (const d of readdirSync(plugins).sort()) {
        const m = readJson(join(plugins, d, 'plugin.json'));
        if (m && Array.isArray(m.provides) && m.provides.includes('service:axf.merge-queue@1') && m.lifecycle?.dataDir) { dir = join(env.AXF_CONSOLE_ROOT || REPO_ROOT, m.lifecycle.dataDir); break; }
      }
    } catch { /* no plugins folder: no lander */ }
  }
  const items = dir ? readJson(join(dir, 'land.json'), {})?.items : [];
  return new Map((Array.isArray(items) ? items : []).filter((x) => x?.id).map((x) => [x.id, x]));
}
/**
 * The newest sign of life of a build's run: a store write, its launch, its run log / stream file. Not the build lock's
 * heartbeat: checkEnds beats it whenever the tmux session exists, so a hung session would look alive for ever.
 */
export function beatOf(b, env = process.env) {
  const ts = [b.updatedAt, b.pipeline?.launchedAt];
  const wt = worktreeOf(b.id, env);
  for (const f of [join(wt, `${b.id}.log`), join(wt, `${b.id}.jsonl`)]) { try { ts.push(statSync(f).mtime.toISOString()); } catch { /* none */ } }
  return ts.filter((t) => t && Number.isFinite(Date.parse(t))).sort().pop() || '';
}

/**
 * land-clash bounce (pipeline-core clashBounceStep): append the merge-main step (Opus, deduped by its text) to a build
 * with every step done, move it back to the Queue (runs reset, the open failure cleared) and record pipeline.bounce
 * { at, why, head, files, step, count }. Returns { id, step, status } or null when there is nothing to add.
 */
export function bounceClash(id, { files = [], head = '', why = '', now = Date.now(), by = 'pipeline' } = {}) {
  const b = readBuild(id); if (!b) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
  const st = P.clashBounceStep(b, { files, head });
  if (!st) return null;
  const at = new Date(now).toISOString();
  let added = null;
  updateBuild(id, (r) => {
    if (!r) return;
    const again = P.clashBounceStep(r, { files, head }); if (!again) return; // a writer got there first
    const taken = new Set(r.steps.map((x) => x.id)); let k = r.steps.length + 1; while (taken.has(`s${k}`)) k += 1;
    added = storeCore.normStep({ ...again, id: `s${k}`, createdAt: at }, r.steps.length, { now: at });
    r.steps.push(added);
    r.status = 'queued'; r.builtAt = ''; delete r.failure;
    r.pipeline = BP.normPipeline({ ...(r.pipeline ?? {}), queuedAt: r.pipeline?.queuedAt || at, session: '', slot: '', runs: 0, crashes: 0, note: `clash with main: ${added.id} merges main in`,
      bounce: { at, why: str(why || `merging main in conflicts in ${files.join(', ') || 'code'}`, 300), head, files, step: added.id, count: (r.pipeline?.bounce?.count ?? 0) + 1 } }) ?? r.pipeline;
    r.notes.push({ text: `Clashes with main${files.length ? ` in ${files.slice(0, 6).join(', ')}` : ''}: added ${added.id} (merge main in, resolve, push) and moved it back to the Queue.`, at });
    r.updatedAt = at;
  }, { by, action: 'pipeline:clash-bounce', note: id });
  if (!added) return null;
  logLine({ event: 'clash-bounce', build: id, step: added.id, head, files });
  crewSay('dispatcher', 'start', `${id} clashes with main: added "${str(added.text, 120)}" and put it back in the Queue.`, { ref: id });
  return { id, step: added.id, text: added.text, status: 'queued' };
}

/**
 * The clash a build's branch has with main right now, worked out by git itself (merge-tree, nothing checked out):
 * { files, head, clash } (clash false = it merges clean). Fetches main and the branch first.
 */
export function clashOf(b, { cwd = REPO_ROOT } = {}) {
  const branch = str(b.branch, 200) || `claude/${b.id}`;
  spawnSync('git', ['fetch', '-q', 'origin', 'main', branch], { cwd, encoding: 'utf8', timeout: 120e3 });
  const head = (spawnSync('git', ['rev-parse', `origin/${branch}`], { cwd, encoding: 'utf8' }).stdout || '').trim();
  if (!head) throw Object.assign(new Error(`${b.id}: no branch origin/${branch}`), { code: 2 });
  const r = spawnSync('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', 'origin/main', `origin/${branch}`], { cwd, encoding: 'utf8', timeout: 120e3 });
  if (r.status !== 0 && r.status !== 1) throw new Error(`git merge-tree failed: ${str(r.stderr, 300)}`);
  const files = r.status === 1 ? r.stdout.split('\n').slice(1).map((x) => x.trim()).filter(Boolean) : [];
  return { files, head, clash: r.status === 1 };
}

/** Clear a build's launch-retry record (a given-up one too) and put it back in the Queue now: the hand's Retry. */
export function requeueLaunch(id, { by = 'cli' } = {}) {
  const b = readBuild(id); if (!b) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
  if (SETTLED.includes(b.status) || ['running', 'archived'].includes(b.status)) throw Object.assign(new Error(`${b.id} is ${b.status}: nothing to requeue`), { code: 2 });
  setPipeline(b.id, { launchRetry: null, session: '', slot: '', queuedAt: b.pipeline?.queuedAt || nowIso() }, { status: 'queued', note: `Requeued by ${by}: launch retries reset${b.pipeline?.launchRetry?.lastError ? ` (last launch error: ${b.pipeline.launchRetry.lastError})` : ''}.`, by, action: 'pipeline:requeue-launch' });
  return { id: b.id, status: 'queued' };
}

/** What the dispatcher knows about a build's launches, crashes and bounces (readable through REST / MCP / CLI / voice). */
export function launchState(b) {
  const p = b.pipeline ?? {};
  return { id: b.id, status: b.status, runs: p.runs ?? 0, crashes: p.crashes ?? 0, lastRun: p.lastRun ?? null, launchRetry: p.launchRetry ?? null,
    lastLaunchError: p.launchRetry?.lastError ?? '', retries: p.launchRetry?.count ?? 0, retryAt: p.launchRetry?.retryAt ?? '', gaveUp: p.launchRetry?.gaveUp === true,
    bounce: p.bounce ?? null, bounceReason: p.bounce?.why ?? '' };
}

/**
 * Classify every build the server still owes work on (pipeline-core classifyFailure): a crash, red CI, a clash, a push
 * that failed, a stalled run, a build that fell back to Pending. Each one found is written on its build in its own journalled
 * store write (failure, status fixing, the open attempt closed, a note) and logged. → [{ id, failure }]
 */
export function detectFailures({ ended = [], env = process.env, now = Date.now(), policy = retryPolicy(), land = landItems(env) } = {}) {
  const store = rowsByStatus([...P.WATCHED, 'pending']); // every status classifyFailure looks at
  const endedBy = new Map(ended.map((e) => [e.id, e]));
  const found = [];
  for (const b of store.builds) {
    if (b.deleted) continue;
    const f = P.classifyFailure(b, { ended: endedBy.get(b.id) ?? null, land: land.get(b.id) ?? null, beatAt: beatOf(b, env), now, stalledAfterMin: policy.stalledAfterMin });
    if (!f) continue;
    // land-clash bounce: a done build that clashes with main gets a merge-main step and goes back to the Queue (the
    // dispatcher runs it) instead of sitting in fixing; only a live lander fix agent on this very head is waited for
    if (f.kind === 'clash') {
      const li = land.get(b.id) ?? null;
      const open = b.pipeline?.bounce?.step && b.steps.some((x) => x.id === b.pipeline.bounce.step && !x.done && !x.skip);
      if (open) continue; // already bounced: its merge-main step is queued or running
      if (P.landerAgentLive(li, { now, attemptTimeoutMin: policy.attemptTimeoutMin })) continue;
      const bounced = bounceClash(b.id, { files: li?.reason?.files ?? [], head: li?.head || f.head || '', why: f.why, now });
      if (bounced) continue;
    }
    found.push({ id: b.id, failure: f });
  }
  if (!found.length) return [];
  const at = new Date(now).toISOString();
  for (const { id, failure } of found) updateBuild(id, (b) => { if (b) { P.recordFailure(b, failure, { at }); b.updatedAt = at; } }, { by: 'pipeline', action: 'pipeline:failure', note: `${id}:${failure.kind}` });
  for (const { id, failure } of found) {
    logLine({ event: 'failure', build: id, kind: failure.kind, why: failure.why, step: failure.step, head: failure.head });
    crewSay('dispatcher', 'blocked', `${id}: ${failure.kind} (${str(failure.why, 160)}). Fixing it.`, { ref: id });
  }
  return found;
}

// ------------------------------------------------------------------ retry runner (done-means-merged@1, s8)

/**
 * Answer every fixing build with the retry ladder (framework/core/retry-ladder.mjs): the next strategy, then a relaunch
 * through deploy/claude-headless.sh with the strategy in the brief (retry, a fix addendum, a fresh session, another
 * model at or under the step's pin, another account). Each relaunch opens an attempt@1 (result started) on the build;
 * the run's end closes it (endRun: ok; the detector: failed). A PR-side failure the auto-lander still owns, an attempt
 * in flight and a backoff are waits; a ladder that ran out escalates (status escalated + the escalation record).
 * → [{ id, action: launched | wait | lander | escalated | failed, strategy?, account?, model?, why? }]
 */
export function retryFixing({ env = process.env, accounts = [], settings = loadSettings(), rules = rulesOf(rowsByStatus(['fixing'])), policy = retryPolicy(), land = landItems(env), now = Date.now(), alert = () => {}, only = '', force = '' } = {}) {
  const store = rowsByStatus(['fixing']); const at = new Date(now).toISOString();
  const out = [];
  for (const b of store.builds) {
    if (b.deleted || b.status !== 'fixing' || (only && b.id !== only)) continue;
    const f = BP.normFailure(b.failure);
    if (!f) continue;
    if (!force && P.landerOwns(b, f, land.get(b.id), { now, attemptTimeoutMin: policy.attemptTimeoutMin })) { out.push({ id: b.id, action: 'lander', why: 'the auto-lander is fixing it on the PR' }); continue; }
    const pinned = BP.nextModel(b) || b.pipeline?.model || 'Opus';
    const usable = accounts.filter((a) => a.usable !== false).map((a) => a.name);
    let d = RL.nextStrategy(b.attempts, f, policy, { at, pinnedModel: pinned, model: b.pipeline?.model || pinned, account: b.pipeline?.account || '', accounts: usable });
    if (force) {
      // a rung picked by hand (retryBuild): runs now, never above the step's pin
      const [st, fx = ''] = force.split(':');
      d = { ...d, strategy: st, fixStrategy: st === 'fix' ? fx || 'targeted' : '', rung: force, inFlight: false, escalate: false, notBefore: '', model: st === 'switch-model' ? (d.model && d.strategy === 'switch-model' ? d.model : pinned) : (b.pipeline?.model && RL.REGISTRY.modelRank[b.pipeline.model] <= RL.REGISTRY.modelRank[pinned] ? b.pipeline.model : pinned), account: st === 'switch-account' ? usable.find((a) => a !== b.pipeline?.account) || '' : '', reason: `Picked by hand: ${force}.` };
    }
    if (d.inFlight) { out.push({ id: b.id, action: 'wait', why: d.reason }); continue; }
    if (d.escalate) { out.push({ id: b.id, action: 'escalated', why: d.reason, ...escalateBuild(b.id, f, { at, policy, alert }) }); continue; }
    if (d.notBefore && Date.parse(d.notBefore) > now) { out.push({ id: b.id, action: 'wait', why: `backoff until ${d.notBefore}` }); continue; }
    const model = d.model || pinned;
    const options = d.strategy === 'switch-account' && d.account
      ? [{ account: d.account, kind: 'subscription' }]
      : [...(d.account ? [{ account: d.account, kind: 'subscription' }] : []), ...P.routeOptions(b, accounts, model, settings)].filter((o, i, arr) => arr.findIndex((x) => x.account === o.account) === i);
    if (!options.length) { out.push({ id: b.id, action: 'wait', why: `no account can take ${model} now` }); continue; }
    const retry = P.retryAddendum(d, f, b.attempts);
    let r = null; let used = null; let lastErr = null;
    for (const o of options.slice(0, MAX_PICK_TRIES)) {
      try { r = launch(b, { account: o.account, model, kind: o.kind, phase: b.pipeline?.phase || '', retry }, { rules, env }); used = o; break; }
      catch (e) { lastErr = e; if (e.code === 'live') break; }
    }
    // the retired launcher starts no fix session: the build goes to Brett once (escalated) instead of waiting unseen
    if (r?.ok === false) {
      updateBuild(b.id, (rec) => { if (rec) { rec.notes.push({ text: `No relaunch: the builds@1 dispatcher is retired (${r.reason}). Pipeline 2.0 is the only launcher; this build needs a person.`, at }); rec.updatedAt = at; } }, { by: 'pipeline', action: 'pipeline:retired', note: b.id });
      out.push({ id: b.id, action: 'escalated', why: r.reason, ...escalateBuild(b.id, f, { at, policy, alert }) });
      continue;
    }
    if (!r) {
      out.push({ id: b.id, action: lastErr?.code === 'live' ? 'wait' : 'failed', why: str(lastErr?.message || 'no account accepted the relaunch', 300) });
      logLine({ event: 'retry-launch-failed', build: b.id, strategy: d.strategy, error: str(lastErr?.message, 300) });
      continue;
    }
    const attempt = P.attemptOf(d, f, { at, account: used.account, model, session: r.session, pr: Number(String(b.pr || '').replace(/\D/g, '')) || 0 });
    updateBuild(b.id, (rec) => {
      if (!rec) return;
      rec.attempts = BP.normAttempts([...(rec.attempts ?? []), attempt]);
      const n = rec.attempts.length;
      rec.pipeline = BP.normPipeline({ ...(rec.pipeline ?? {}), account: used.account, session: r.session, slot: r.slot, model, launchedAt: at, dispatchedAt: at, runs: (rec.pipeline?.runs ?? 0) + 1, note: `attempt ${n}: ${d.strategy}${d.fixStrategy ? ` (${d.fixStrategy})` : ''}` }) ?? rec.pipeline;
      rec.notes.push({ text: `Attempt ${n}: ${d.strategy}${d.fixStrategy ? ` (${d.fixStrategy})` : ''} on ${used.account} (${model}): ${r.session || 'queued in agent slots'}. ${d.reason}`, at });
      rec.updatedAt = at;
    }, { by: 'pipeline', action: 'pipeline:retry', note: `${b.id} ${d.strategy}` });
    logLine({ event: 'retry', build: b.id, kind: f.kind, strategy: d.strategy, fixStrategy: d.fixStrategy, account: used.account, model, session: r.session, n: d.n });
    try {
      const lad = RL.ladderFor(f.kind, policy); const cur = d.strategy === 'fix' ? `fix:${d.fixStrategy || 'targeted'}` : d.strategy;
      const left = lad.slice(lad.indexOf(cur) + 1).filter((x) => x !== 'escalate');
      alert('attempt', { id: b.id, title: b.title, n: d.n, kind: f.kind, why: f.why, step: f.step, strategy: d.strategy, fixStrategy: d.fixStrategy, account: used.account, model, left });
    } catch (e) { logLine({ event: 'attempt-alert-failed', build: b.id, error: str(e.message, 300) }); }
    crewSay('dispatcher', 'start', `${b.id}: attempt ${d.n} (${d.strategy}${d.fixStrategy ? `: ${d.fixStrategy}` : ''}) on ${used.account}, ${model}.`, { ref: b.id });
    out.push({ id: b.id, action: 'launched', strategy: d.strategy, fixStrategy: d.fixStrategy, account: used.account, model, session: r.session });
  }
  return out;
}

/** Close a build's open attempt (result ok clears the open failure too). */
export function closeAttempt(id, result, note = '', { at = nowIso(), by = 'pipeline' } = {}) {
  updateBuild(id, (b) => {
    if (!b) return;
    const list = BP.normAttempts(b.attempts); const a = list.find((x) => x.result === 'started');
    if (!a) return;
    a.result = result; a.endedAt = at; a.note = str(`${a.note ? `${a.note} ` : ''}${result === 'ok' ? 'Ok' : 'Ended'}: ${note}`, 600);
    b.attempts = list;
    if (result === 'ok') { b.failure = null; b.notes.push({ text: `Attempt ${a.n} (${a.strategy}) worked: ${str(note, 300)}`, at }); }
    b.updatedAt = at;
  }, { by, action: 'pipeline:attempt', note: `${id} ${result}` });
}

/** The systems check item escalated builds show on (health@1, registered by the plugin's server). */
export const ESCALATION_BANNER = 'builds-escalated';

/**
 * The ladder ran out: status escalated with the escalation record, the systems check item (health@1 `builds-escalated`,
 * red while any build is escalated, with Retry) and ONE phone push for this escalation (alert pipeline:escalated:<id>:<at>,
 * notify type pipeline.escalated). pushedAt on the record means it went: the same escalation is never pushed again.
 */
export function escalateBuild(id, f, { at = nowIso(), policy = retryPolicy(), by = 'pipeline', alert = () => {} } = {}) {
  let esc = null; let fresh = false; let title = id; let since = '';
  updateBuild(id, (b) => {
    if (!b) return;
    title = b.title || id;
    if (b.status === 'escalated' && b.escalation) { esc = b.escalation; return; }
    esc = { ...RL.escalationOf(b.attempts, f, { at, policy, head: f.head }), bannerId: ESCALATION_BANNER };
    since = BP.normAttempts(b.attempts).find((a) => a.kind === esc.kind && a.result !== 'skipped')?.startedAt || BP.normFailure(b.failure)?.at || at;
    b.escalation = esc; b.status = 'escalated'; b.updatedAt = at; fresh = true;
    b.notes.push({ text: `Failed: every option was used up (${esc.tried.join(', ') || 'nothing left to try'}). ${esc.why} It is on the systems check banner with Retry; one push went to the phone.`, at });
  }, { by, action: 'pipeline:escalate', note: id });
  if (fresh && esc && !esc.pushedAt) {
    // exactly one push per escalation: the first escalated build turns the systems check item red, and that red episode
    // is the push (health@1 pushes once per episode); while it is already red, a new escalation pushes on its own
    const others = escalated().filter((x) => x.id !== id);
    if (others.length) alert('escalated', { id, title, at: esc.at, why: esc.why, tried: esc.tried, since });
    updateBuild(id, (b) => { if (b?.escalation && b.escalation.at === esc.at) { b.escalation = { ...b.escalation, pushedAt: nowIso() }; } }, { by, action: 'pipeline:escalate-pushed', note: id });
    crewSay('dispatcher', 'failed', `${id} failed: every option used up after ${esc.attempts} tries (${esc.tried.join(', ')}). Brett, it's on the systems check banner with Retry.`, { ref: id });
  }
  logLine({ event: 'escalated', build: id, kind: esc?.kind, attempts: esc?.attempts, tried: esc?.tried, pushed: fresh ? 'once' : 'already' });
  return { escalation: esc };
}

/** Every escalated build, for the systems check item and the API: [{ id, title, kind, why, tried, attempts, since, pushedAt }]. */
export function escalated(store = rowsByStatus(['escalated'])) {
  return store.builds.filter((b) => !b.deleted && b.status === 'escalated').map((b) => ({ id: b.id, title: b.title, kind: b.escalation?.kind || b.failure?.kind || '', why: b.escalation?.why || '', tried: b.escalation?.tried ?? [], attempts: BP.normAttempts(b.attempts).length, since: b.escalation?.at || b.updatedAt, pushedAt: b.escalation?.pushedAt || '' }));
}

/**
 * Retry a build by hand (the banner's Retry, the Attempts tab, REST / MCP / CLI / voice): the open kind's counted
 * attempts are marked skipped (the ladder starts over, as auto-lander resetEscalation does), the escalation is cleared and
 * the build is fixing again, so the next tick relaunches it. `strategy` (optional) forces the first rung of the new try.
 * A build with no open failure is queued again instead. → { id, status, strategy }
 */
export function retryBuild(id, { strategy = '', by = process.env.AXF_ACTOR || 'console', why = '', noLaunch = false } = {}) {
  // pipeline-2@1: a Pipeline 2.0 build has no ladder: its retry is the contract's reset (pipeline2.mjs retryBuild)
  { const p2 = readBuild(id); if (p2?.flow === P2.FLOW) return P2F.retryBuild(p2.id, { by, why }); }
  if (strategy && !(RL.isRung(strategy) && strategy !== 'escalate')) throw Object.assign(new Error(`strategy is one of ${[...BP.STRATEGIES.filter((x) => x !== 'escalate' && x !== 'fix'), ...BP.FIX_STRATEGIES.map((x) => `fix:${x}`)].join(', ')}`), { code: 2 });
  let out = null;
  updateBuild(id, (b) => {
    if (!b) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
    if (BP.isLive(b) && b.pipeline?.session) throw Object.assign(new Error(`${b.id} has a session running (${b.pipeline.session}): it is already being worked on`), { code: 2 });
    const at = nowIso();
    const f = BP.normFailure(b.failure) ?? (b.escalation ? BP.normFailure({ kind: b.escalation.kind, at, why: b.escalation.why, head: b.escalation.head }) : null);
    const list = BP.normAttempts(b.attempts);
    if (f) for (const a of list) if (a.kind === f.kind && a.result !== 'started') a.result = 'skipped';
    b.attempts = list; b.escalation = null;
    // no open failure and every step done: there is nothing to build again, the retry hands it to the lander
    const done = !f && finishedWork(b);
    b.status = f ? 'fixing' : done ? 'landing' : 'queued'; b.failure = f; b.builtAt = ''; b.updatedAt = at;
    if (!f && !done && b.pipeline) b.pipeline = BP.normPipeline({ ...b.pipeline, queuedAt: b.pipeline.queuedAt || at, queuedBy: by }) ?? b.pipeline;
    b.notes.push({ text: `Retry by ${by}${strategy ? ` (${strategy})` : ''}${why ? `: ${why}` : ''}. The ladder starts over${f ? ` for ${f.kind}` : ''}.`, at });
    out = { id: b.id, status: b.status, strategy };
  }, { by, action: 'pipeline:retry-hand', note: id });
  logLine({ event: 'retry-hand', build: id, by, strategy });
  // a strategy picked by hand runs now (not on the ladder's first rung at the next tick)
  if (strategy && out.status === 'fixing' && !noLaunch) {
    const store = rowsByStatus(OPEN_STATUSES); const settings = loadSettings();
    out.launch = retryFixing({ only: id, force: strategy, accounts: accountsNow(store, settings), settings, rules: rulesOf(store) })[0] ?? null;
  }
  return out;
}

/**
 * One fill round (every tick, after the build launches): planFill over the running builds, then every `step` launch it
 * returns is started until the slots or accounts run out.
 * → { launched, failed, plan, ended, settings }
 */
export function fillRound({ state, env = process.env, alert = () => {}, rules, launchedNow = 0, now = Date.now() } = {}) {
  const fill = fillSettings(env);
  const ended = checkStepEnds({ state, env, alert, now });
  const store = rowsByStatus(OPEN_STATUSES);
  const inputs = fillInputs({ store, state, env, fill, launchedNow, now });
  const plan = BP.planFill(inputs);
  plan.waits.push(...P.clashWaits(inputs.running, now));
  const launched = []; const failed = [];
  state.stepRuns = state.stepRuns && typeof state.stepRuns === 'object' ? state.stepRuns : {};
  // retired (Dec 2 2026): a builds@1 build that is still running gets no further step session. Its sessions are
  // watched to their end above and it is finished and landed below; the step launches of the plan are dropped
  plan.retired = plan.launches.filter((l) => l.kind === 'step').map((l) => ({ id: l.id, step: l.step, why: LEGACY_RETIRED }));
  plan.launches = plan.launches.filter((l) => l.kind !== 'step');
  requeueAfterParallel({ now });
  const autoQueued = fill.autoQueuePending ? autoQueuePending({ state, env, alert, fill, launchedNow: launchedNow + launched.length, now }) : [];
  return { launched, failed, plan, ended, settings: fill, autoQueued };
}

/**
 * Auto-queue pending builds (Claude setting builds.autoQueuePending, owner-only, off by default): when agent slots are
 * still free after every ready step started and no Queue build waits for one, split Pending builds that clash with
 * nothing running move to the Queue in priority order (planFill's Pending rule: split, no file clash, accounts free),
 * each with the build note `auto-queued: slots free`, and one alert lists them. A build a session handed back to
 * Pending, or one whose steps still need a split, keeps waiting for Brett. The next tick launches them.
 */
export function autoQueuePending({ state, env = process.env, alert = () => {}, fill = fillSettings(env), launchedNow = 0, now = Date.now() } = {}) {
  if (!fill.autoQueuePending) return [];
  const store = rowsByStatus(OPEN_STATUSES); const rules = rulesOf(store);
  const builds = runnable(store);
  const queueWaits = builds.filter((b) => b.status === 'queued' && !BP.isHeld(b) && BP.openSteps(b).length);
  if (queueWaits.length) return [];
  const pending = builds.filter((b) => b.status === 'pending' && !b.hidden && b.steps.length && !P.needsSplit(b, rules) && b.pipeline?.lastRun?.outcome !== 'returned');
  if (!pending.length) return [];
  const inputs = fillInputs({ store, state, env, fill, launchedNow, now });
  // ready steps first: what they would take is not left for Pending builds
  const plan = BP.planFill({ ...inputs, pending, settings: { ...inputs.settings, autoQueuePending: true }, priorityOf: (b) => effectivePriority(b) });
  const take = plan.launches.filter((l) => l.kind === 'pending');
  const moved = [];
  for (const l of take) {
    try {
      queue(l.id, { by: 'auto-queue (slots free)' });
      updateBuild(l.id, (rec) => { if (rec) { rec.notes.push({ text: 'auto-queued: slots free', at: nowIso() }); rec.updatedAt = nowIso(); } }, { by: 'dispatcher', action: 'pipeline:auto-queue', note: l.id });
      moved.push(l.id);
    } catch (e) { logLine({ event: 'auto-queue-failed', build: l.id, error: str(e.message, 300) }); }
  }
  if (moved.length) {
    const byId = new Map(builds.map((b) => [b.id, b]));
    alert('autoqueue', { ids: moved, builds: moved.map((id) => ({ id, title: str(byId.get(id)?.title, 120), priority: priorityLabel(effectivePriority(byId.get(id))) })) });
    logLine({ event: 'auto-queued', builds: moved });
    crewSay('orchestrator', 'start', `Slots were free: auto-queued ${moved.join(', ')}.`, { ref: moved[0] });
  }
  return moved;
}

/**
 * A running build whose own session ended while step sessions worked (`waiting on parallel steps`): once no step
 * session is left, it goes back to the Queue when steps are left (its own session picks them up), else it is built.
 */
export function requeueAfterParallel({ now = Date.now() } = {}) {
  const out = [];
  for (const b of rowsByStatus(['running']).builds) {
    if (b.status !== 'running' || b.pipeline?.session || b.pipeline?.note !== 'waiting on parallel steps') continue;
    if (b.steps.some((x) => !x.done && !x.skip && BP.claimLive(x.claim, now))) continue;
    const left = BP.openSteps(b).length;
    if (left) { setPipeline(b.id, { note: '', queuedAt: nowIso(), queuedBy: 'dispatcher' }, { status: 'queued', note: `Parallel steps finished; ${left} step${left === 1 ? '' : 's'} left: back in the Queue for its own session.`, action: 'pipeline:requeue' }); out.push({ id: b.id, status: 'queued' }); }
    else { setPipeline(b.id, { note: '' }, { status: 'landing', note: 'Parallel steps finished: every step is done; the auto-lander lands it (done-means-merged@1).', action: 'pipeline:end' }); out.push({ id: b.id, status: 'landing' }); }
  }
  return out;
}

/**
 * A builds@1 build whose every step is done and whose work is on a branch or a PR: it is the lander's, not the Queue's.
 * A deleted, archived or hidden row is nobody's (the store's rows by status still carry deleted ones).
 */
export const finishedWork = (b) => !!b && !b.deleted && !b.archived && !b.hidden && b.flow !== P2.FLOW && (b.steps?.length ?? 0) > 0 && !BP.openSteps(b).length && !!(b.pr || b.branch);

/**
 * A builds@1 build in the Queue with every step done (a hand retry of a finished build, Nov 30 2026: B-3438 sat there
 * with PR 1035 open while the dispatcher said "every step is done: nothing to run") goes to `landing`, the auto-lander
 * lands it (done-means-merged@1). A build on hold stays where it is. → [{ id, status }]
 */
export function landFinishedQueued() {
  const out = [];
  for (const b of rowsByStatus(['queued']).builds) {
    if (b.status !== 'queued' || b.pipeline?.heldAt || b.heldAt || !finishedWork(b)) continue;
    setPipeline(b.id, { note: '' }, { status: 'landing', note: `Every step is done (${b.pr || b.branch}): nothing to run in the Queue, the auto-lander lands it (done-means-merged@1).`, action: 'pipeline:end' });
    logLine({ event: 'queued-finished-to-landing', build: b.id, pr: b.pr || '', branch: b.branch || '' });
    out.push({ id: b.id, status: 'landing' });
  }
  return out;
}

/**
 * A builds@1 build at `landing` (every step done, its work on a branch or a PR) is handed to the lander (lander@1). The
 * auto-lander that landed builds@1 builds was retired on Nov 19 2026 in favour of the lander, which only takes Pipeline
 * 2.0 builds from `build-complete`; since then such a build waited at `landing` with nothing to land it (the full
 * pipeline test's canary, Nov 30 2026). The handover makes it a Pipeline 2.0 build at `build-complete` with its done
 * steps `completed`: the lander then lands it on its own branch and open PR, like a hand build. → [{ id, status }]
 */
export function handLandingToLander() {
  const out = [];
  for (const b of rowsByStatus(['landing']).builds) {
    if (b.status !== 'landing' || !finishedWork(b)) continue;
    const at = nowIso();
    updateBuild(b.id, (rec) => {
      if (!rec || rec.status !== 'landing' || !finishedWork(rec)) return;
      // tagged as a hand build (pipeline-2@1 `hand`): built outside the Pipeline 2.0 line, it lands beside it and never
      // takes the one active place (the next Queue build is not held back while it lands)
      rec.flow = P2.FLOW; rec.hand = rec.hand || { at, by: 'dispatcher' }; rec.status = 'build-complete'; rec.statusAt = at; rec.statusBy = 'dispatcher';
      rec.statusLog = [...(Array.isArray(rec.statusLog) ? rec.statusLog : []), { status: 'build-complete', at, by: 'dispatcher', why: 'builds@1 build finished: handed to the lander' }].slice(-50);
      for (const s of rec.steps ?? []) if (s.done && !s.skip) s.status = 'completed';
      rec.notes.push({ text: `Every step is done (${rec.pr || rec.branch}): handed to the lander at build-complete; it lands the build on its own branch and PR.`, at });
      rec.updatedAt = at;
    }, { by: 'dispatcher', action: 'pipeline:hand-to-lander', note: b.id });
    logLine({ event: 'handed-to-lander', build: b.id, pr: b.pr || '', branch: b.branch || '' });
    out.push({ id: b.id, status: 'build-complete' });
  }
  return out;
}

/**
 * fix-merge-failed (Brett, Dec 2 2026: merge the original right after its fix lands, smoke test, revert on break). A
 * build in this status is nobody's to start: the dispatcher skips it until the Fable fix build named in its record
 * (`fixMergeFailure.fixBuild`) is complete, then puts it back in the Queue. → { waits: [{ id, why, fixBuild }], returned: [{ id, status, fixBuild }] }
 *   waits     one line per build still waiting (no fix build filed, it has not landed, or the lander has it), as the
 *             plan's waits read
 *   returned  the builds@1 builds put back in the Queue (`queued`)
 * A Pipeline 2.0 build is put back by the lander, never here: its way back is `build-complete`, the status the lander
 * takes builds from, and the lander starts the new landing run in that same write (the reverted PR and its fix chain
 * are closed, deploy/lander/run.mjs). Put back from here it would land on the record of the run that was reverted.
 * The store checks every move (the fix build must have landed), so a second pass changes nothing.
 */
export function fixMergeRound({ by = 'dispatcher' } = {}) {
  const waits = []; const returned = [];
  for (const row of fixMergeList().builds) {
    const fixId = row.fixBuild?.id || '';
    if (!fixId) { waits.push({ id: row.build, fixBuild: '', why: `${BP.FIX_MERGE_FAILED}: its merge was reverted on main; no fix build is filed yet` }); continue; }
    if (!row.fixBuild.landed) { waits.push({ id: row.build, fixBuild: fixId, why: `${BP.FIX_MERGE_FAILED}: waits for fix build ${fixId} (${row.fixBuild.status || 'not in the store'})` }); continue; }
    const b = readBuild(row.build);
    if (!b || b.status !== BP.FIX_MERGE_FAILED) continue;
    if (b.flow === P2.FLOW) { waits.push({ id: b.id, fixBuild: fixId, why: `${BP.FIX_MERGE_FAILED}: fix build ${fixId} landed; the lander puts it back at build-complete on its next pass` }); continue; }
    try {
      const at = nowIso(); let to = '';
      const w = updateBuild(b.id, (rec) => {
        if (!rec || rec.status !== BP.FIX_MERGE_FAILED || rec.flow === P2.FLOW) return;
        to = BP.fixMergeReturn(rec);
        rec.status = to; rec.builtAt = '';
        rec.pipeline = BP.normPipeline({ ...(rec.pipeline ?? {}), note: '', queuedAt: at, queuedBy: by }) ?? undefined;
        rec.notes.push({ text: `Fix build ${fixId} landed: back in the Queue after its merge was reverted on main (${str(rec.fixMergeFailure?.revertSha, 9) || 'revert'}).`, at, by });
        rec.updatedAt = at;
      }, { by, action: 'pipeline:fix-merge-return', note: b.id });
      const now = readBuild(b.id);
      if (!to || !now || now.status === BP.FIX_MERGE_FAILED) { waits.push({ id: b.id, fixBuild: fixId, why: `${BP.FIX_MERGE_FAILED}: not put back yet (${(w?.refused ?? []).filter((x) => x.id === b.id).map((x) => x.why).join('; ') || 'the store kept it'})` }); continue; }
      logLine({ event: 'fix-merge-returned', build: b.id, fixBuild: fixId, status: now.status });
      returned.push({ id: b.id, status: now.status, fixBuild: fixId });
    } catch (e) { logLine({ event: 'fix-merge-return-failed', build: b.id, error: str(e?.message, 300) }); waits.push({ id: b.id, fixBuild: fixId, why: `${BP.FIX_MERGE_FAILED}: not put back yet (${str(e?.message, 200)})` }); }
  }
  return { waits, returned };
}

/** The kinds of session end the headless wrapper reports (claude-headless.sh → pipeline.mjs exit --kind). */
/**
 * Pipeline 2.0 is the only launcher (Brett, Dec 2 2026): every builds@1 build that waits to be started is restamped
 * `flow: pipeline-2` and left for Pipeline 2.0; nothing is spawned here. Two kinds are taken: a build in the Queue (it
 * enters the flow at `pending`, the status Pipeline 2.0 takes its next build from, steps already done kept), and a new
 * build nothing has split yet (Pending, no steps). A Pending build that is already split stays parked as it was (it
 * waited for a person before; queueing it brings it here). Hidden and deleted rows are nobody's. A build that is
 * running, waiting, being fixed or landing is not touched: it finishes where it is. → [{ id, from }]
 */
export function restampForPipeline2({ by = 'dispatcher' } = {}) {
  const takes = (b) => !!b && !b.deleted && !b.hidden && b.flow !== P2.FLOW && (b.status === 'queued' || (b.status === 'pending' && !(b.steps?.length ?? 0)));
  const out = [];
  for (const b of rowsByStatus(['pending', 'queued']).builds) {
    if (!takes(b)) continue;
    const at = nowIso(); let from = '';
    try {
      updateBuild(b.id, (rec) => {
        if (!takes(rec)) return;
        from = rec.status; rec.flow = P2.FLOW;
        if (from === 'queued') {
          rec.status = 'pending'; rec.statusAt = at; rec.statusBy = by;
          rec.statusLog = [...(Array.isArray(rec.statusLog) ? rec.statusLog : []), { status: 'pending', at, by, why: 'builds@1 Queue build: handed to Pipeline 2.0' }].slice(-50);
          for (const s of rec.steps ?? []) if (s.done && !s.skip) s.status = 'completed';
          rec.notes.push({ text: 'The builds@1 dispatcher is retired: this Queue build is now a Pipeline 2.0 build (flow pipeline-2) and waits its turn there.', at });
        }
        rec.updatedAt = at;
      }, { by, action: 'pipeline:restamp', note: b.id });
    } catch (e) { logLine({ event: 'restamp-failed', build: b.id, error: str(e?.message, 300) }); continue; }
    if (!from) continue;
    logLine({ event: 'restamped', build: b.id, flow: P2.FLOW, from });
    out.push({ id: b.id, from });
  }
  return out;
}

export const EXIT_KINDS = ['phase-done', 'crash', 'stopped'];
/** The dispatcher's lock: the cron tick holds it (deploy/install-console.sh: flock -n /run/axf-pipeline.lock). */
export const pipelineLock = (env = process.env) => env.AXF_PIPELINE_LOCK || '/run/axf-pipeline.lock';

/**
 * A session ended (the headless wrapper calls this on exit, after its agent slot is free): end the run at once, and when
 * it went back to the Queue, run one dispatcher tick in-process so the next phase starts on a free slot and an account
 * with its model now, not on the next 1-minute cron. Runs under the pipeline lock (main() re-execs under flock), so it
 * never launches twice next to the cron tick; a run already ended (session cleared, another session) is left alone and
 * no tick runs for it. Returns { ok, id, ended, tick }.
 */
export function onExit(id, { session = '', exit = 0, kind = '', phase = '', step = '', hit = '', account = '', env = process.env, runTick = true } = {}) {
  if (kind && !EXIT_KINDS.includes(kind)) throw Object.assign(new Error(`kind is one of ${EXIT_KINDS.join(', ')}`), { code: 2 });
  const b = readBuild(id);
  if (!b) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
  // pipeline-2@1: a step's session ended: written to the store now, then one pass (the retry or the next step goes out at once)
  if (b.flow === P2.FLOW) {
    const ended = step ? P2F.stepExit(id, step, { exit, hit, account, session, env }) : { ok: false, why: 'no --step: a Pipeline 2.0 build runs by step' };
    let t = null;
    if (runTick) { try { const r = P2F.advance({ env }); t = { launched: r.launched, waits: r.waits.filter((w) => w.id === id) }; } catch (e) { t = { error: str(e.message, 300) }; } }
    return { ok: true, id, ended: null, step: ended, tick: null, p2: t, why: ended.why || `${id}/${step}: ${ended.status}` };
  }
  const p = b.pipeline ?? {};
  const open = p.session && (b.status === 'running' || b.status === 'waiting' || b.status === 'fixing' || SETTLED.includes(b.status));
  if (!open || (session && p.session !== session)) return { ok: true, id, ended: null, tick: null, why: 'this run was already ended (or another session holds the build)' };
  const ended = endRun(b, { exit: Number.isInteger(exit) ? exit : Number(exit) || 0, kind, phase, settings: loadSettings(env), env });
  let t = null;
  if (runTick && ended.status === 'queued') {
    try { const r = tick({ env }); t = { at: r.at, launched: r.launched.map((l) => ({ id: l.id, account: l.account, model: l.model, phase: l.phase || '' })), waits: r.plan.waits.filter((w) => w.id === id) }; }
    catch (e) { logLine({ event: 'exit-tick-failed', build: id, error: str(e.message, 300) }); t = { error: str(e.message, 300) }; }
  }
  return { ok: true, id, ended, tick: t };
}

// ------------------------------------------------------------------ step exit in two halves (record, then post)

/** Where step exits are spooled when their record could not be written ('' = no spool: a scratch store without AXF_PIPELINE_EXITS). */
export const exitSpoolDir = (env = process.env) => env.AXF_PIPELINE_EXITS ?? (env.AXF_BUILDS_STORE ? '' : '/run/axf-pipeline-exits');
/** How long exit-record keeps retrying a store that is locked or moved under it (AXF_EXIT_RECORD_WAIT_MS). */
const EXIT_RECORD_WAIT_MS = 45e3;
const EXIT_FLAGS = ['session', 'exit', 'kind', 'phase', 'step', 'hit', 'account', 'by'];
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The exit args as one object: from an argv array (`<id> --step s --exit 0 …`), { args | argv: [...] }, or an object of the same fields. */
export function exitArgsOf(v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.args ?? v.argv)) v = v.args ?? v.argv;
  const o = {};
  if (Array.isArray(v)) {
    const a = v.map((x) => String(x)).filter((x) => x !== '--json');
    while (a.length && (/^(exit|exit-record|exit-post)$/.test(a[0]) || /pipeline\.mjs$/.test(a[0]) || /(^|\/)node$/.test(a[0]))) a.shift();
    o.id = a[0] && !a[0].startsWith('--') ? a[0] : '';
    for (const k of EXIT_FLAGS) { const i = a.indexOf(`--${k}`); if (i >= 0 && a[i + 1] !== undefined && !a[i + 1].startsWith('--')) o[k] = a[i + 1]; }
  } else if (v && typeof v === 'object') {
    o.id = v.id ?? v.build ?? '';
    for (const k of EXIT_FLAGS) if (v[k] != null) o[k] = v[k];
  }
  const exit = Number(o.exit ?? 0);
  return { id: str(o.id, 200), session: str(o.session, 200), exit: Number.isFinite(exit) ? exit : 1, kind: str(o.kind, 40), phase: str(o.phase, 80), step: str(o.step, 80), hit: str(o.hit, 40), account: str(o.account, 80), by: str(o.by, 80) || 'headless' };
}
const exitArgv = (a) => [a.id, ...EXIT_FLAGS.flatMap((k) => (k !== 'by' && a[k] !== '' && a[k] != null ? [`--${k}`, String(a[k])] : []))];

/**
 * Has the step a pushed commit on its branch: the remote-tracking ref of its branch holds a commit main has not (local
 * refs only, no network). true / false, or null when it can't be told (no git worktree).
 */
export function stepPushed(b, s) {
  try {
    const dir = str(s?.worktree, 400); if (!dir || !existsSync(join(dir, '.git'))) return null;
    const ref = `refs/remotes/origin/${str(s.branch, 200) || `claude/${P2F.stepName(b, s)}`}`;
    const g = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8', timeout: 20e3 });
    if (g('rev-parse', '--verify', '-q', ref).status !== 0) return false;
    const n = g('rev-list', '--count', ref, '--not', 'refs/remotes/origin/main');
    return n.status === 0 ? Number(n.stdout.trim()) > 0 : null;
  } catch { return null; }
}

/**
 * What an exit does to a step as the store holds it now (pure): { to, why } to write, or { to: '', why } when there is
 * nothing to write. The done rule: a session that ended cleanly (exit 0, no limit hit) is `completed`; anything else is
 * `failed`. A result is written once: a step no longer in its slot (sending / building) keeps what it has, with one
 * exception: a step failed in its slot for this same session (the pass found the session gone before the exit arrived,
 * or the exit was spooled behind a lock wait) whose branch has a pushed commit is completed by its late clean exit, as
 * long as it has not been sent out again.
 */
export function exitDecision(s, { exit = 0, hit = '', account = '', session = '' } = {}, { pushed = () => null } = {}) {
  const clean = Number(exit) === 0 && !hit;
  const other = !!(session && s.tmux && s.tmux !== session);
  if (['sending', 'building'].includes(s.status)) {
    if (other) return { to: '', why: `${s.status} on another session (${s.tmux}): nothing to end` };
    return { to: clean ? 'completed' : P2.FAILED, why: clean ? 'session ended cleanly' : hit ? `${account || s.account} hit its ${hit === 'auth' ? 'login' : 'usage'} limit` : `session exit ${exit}` };
  }
  if (s.status === P2.FAILED && clean && session && s.tmux === session && ['sending', 'building'].includes(s.failedFrom) && pushed() === true) {
    return { to: 'completed', why: 'session ended cleanly with its commit pushed (the exit arrived after the step was failed)', corrected: true };
  }
  return { to: '', why: `already ${s.status || 'not started'}` };
}

/**
 * exit-record: the fast half of a step exit. ONE store write (the step's result, decided inside the write from the row
 * as it is then, so two callers never write it twice and a retry is free), and nothing else. A locked store or a row
 * that moved under the write is retried for up to `waitMs`; past that it throws (the caller retries or spools: the
 * step is never failed for it). A move the flow contract refuses is final: logged, answered `refused`, not thrown. builds@1 builds have no step record to write here: their session-end event is the
 * record and the tick ends the run. → { ok, id, step, recorded, already, status, why, rev? }
 */
export function recordExit(id, { step = '', exit = 0, hit = '', account = '', session = '', by = 'headless', env = process.env, pushed = stepPushed, waitMs = Number(env.AXF_EXIT_RECORD_WAIT_MS) || EXIT_RECORD_WAIT_MS } = {}) {
  const t0 = Date.now();
  const again = (e) => (e instanceof StoreConflict || e instanceof StoreLocked) && Date.now() - t0 < waitMs;
  const retrying = (fn) => { for (let i = 0; ; i += 1) { try { return fn(); } catch (e) { if (!again(e)) throw e; sleepMs(Math.min(2000, 100 * (i + 1)) + Math.floor(Math.random() * 200)); } } };
  const b = retrying(() => readBuild(id));
  if (!b) throw Object.assign(new Error(`no build "${id}"`), { code: 2 });
  if (b.flow !== P2.FLOW) return { ok: true, id: b.id, step, recorded: false, already: false, legacy: true, status: b.status, why: 'not a Pipeline 2.0 build: its session-end event is the record, the tick ends the run' };
  if (!step) throw Object.assign(new Error('exit-record needs --step: a Pipeline 2.0 build runs by step'), { code: 2 });
  const find = (rec) => rec.steps.findIndex((x) => x.id === step || x.uid === step);
  if (find(b) < 0) throw Object.assign(new Error(`no step "${step}" in ${b.id}`), { code: 2 });
  let seen; const pushedOnce = (s) => () => (seen === undefined ? (seen = pushed(b, s)) : seen);
  const res = { exit, hit, account, session };
  // nothing to write (already recorded, or another session holds the step): answered from the read, no write at all
  { const s = b.steps[find(b)]; const d = exitDecision(s, res, { pushed: pushedOnce(s) }); if (!d.to) return { ok: true, id: b.id, step: s.id, recorded: false, already: true, status: s.status, why: d.why }; }
  let did = null; let refused = '';
  const r = retrying(() => {
    did = null; refused = '';
    return updateBuild(b.id, (rec) => {
      const i = rec ? find(rec) : -1; if (i < 0) return;
      const cur = rec.steps[i]; const d = exitDecision(cur, res, { pushed: pushedOnce(cur) });
      if (!d.to) { did = { to: '', status: cur.status, why: d.why }; return; }
      const at = nowIso();
      const t = P2.transition(cur, d.to, { at, by, why: d.why, kind: 'step', reset: !!d.corrected && P2.gaveUp(cur, P2F.attemptCap(env)) });
      if (!t.ok) { refused = t.why; return; }
      rec.steps[i] = { ...t.rec, ...(t.rec.done && !cur.doneAt ? { doneAt: at } : {}), updatedAt: at, rev: (cur.rev ?? 1) + 1 };
      rec.updatedAt = at;
      did = { to: d.to, status: d.to, why: d.why, corrected: !!d.corrected };
    }, { by, action: 'flow-status', note: `${b.id}/${step} exit ${exit}${hit ? ` (${hit})` : ''}` });
  });
  const no = (r?.flowRefused ?? []).filter((x) => x.id === b.id);
  const sid = b.steps[find(b)].id;
  // the contract refused the move (an archived build, a step past its slot): final, a retry would hear the same
  if (refused || no.length) { const why = `the contract refused it: ${refused || no.map((x) => x.why).join('; ')}`; logLine({ event: 'exit-record-refused', build: b.id, step: sid, exit, hit, why }); return { ok: true, id: b.id, step: sid, recorded: false, already: false, refused: true, status: b.steps[find(b)].status, why }; }
  if (!did?.to) return { ok: true, id: b.id, step: sid, recorded: false, already: true, status: did?.status ?? '', why: did?.why ?? 'already recorded' };
  return { ok: true, id: b.id, step: sid, recorded: true, already: false, status: did.status, why: did.why, rev: r.rev, ...(did.corrected ? { corrected: true } : {}) };
}

/**
 * exit-post: the slow half, after the record and outside every lock. Each part stands alone, is safe to run again, and
 * a part that fails is logged and reported in `errors` without touching the recorded result: the step's build lock is
 * released (once the step left its slot), the result goes to the log, a build whose every step is completed moves to
 * build-complete (the crew hears it once, from whoever made the move), and the console gets its update command.
 * Nothing is launched here: the next step goes out on the next tick. → { ok, id, step, status, did, errors }
 */
export function postExit(id, { step = '', exit = 0, hit = '', account = '', by = 'headless', rev = 0, env = process.env } = {}) {
  const did = []; const errors = [];
  const part = (name, fn) => { try { if (fn() !== false) did.push(name); } catch (e) { errors.push({ part: name, error: str(e?.message, 300) }); logLine({ event: 'exit-post-failed', build: id, step, part: name, error: str(e?.message, 300) }); } };
  let b = null; let s = null;
  part('read', () => { b = readBuild(id) ?? null; s = b?.steps.find((x) => x.id === step || x.uid === step) ?? null; return !!b; });
  if (!b || b.flow !== P2.FLOW || !s) return { ok: true, id, step, status: s?.status ?? '', did, errors, why: !b ? 'the build could not be read' : b.flow !== P2.FLOW ? 'not a Pipeline 2.0 build: the tick ends its run' : `no step "${step}"` };
  const settled = !['sending', 'building'].includes(s.status);
  part('build-lock', () => (settled ? lock.release(P2F.stepName(b, s), { dir: s.worktree }) : false));
  part('log', () => { if (!settled) return false; logLine({ flow: P2.FLOW, event: s.status === 'completed' || s.done ? 'step-completed' : 'step-failed', build: b.id, step: s.id, exit, hit, account: account || s.account }); return true; });
  part('build-complete', () => {
    if (!['building', 'sending'].includes(b.status) || !P2.everyStep(b, 'completed')) return false;
    try { const m = setFlowStatus(b.id, 'build-complete', { by, why: 'every step completed' }); b = m.build ?? b; rev = m.rev; }
    catch (e) { if (e instanceof FlowRefused) return false; throw e; } // another caller made the move, or the pass will
    try { crewSay('dispatcher', 'done', `${b.id}: every step completed. Over to the lander.`, { ref: b.id }); } catch { /* the chat is a courtesy */ }
    return true;
  });
  part('console', () => !!P2F.notifyUpdated(b, Number(rev) || Number(b.rev) || 0, { step: s.id, env }));
  return { ok: true, id: b.id, step: s.id, status: s.status, did, errors };
}

/** Spool one exit (its exit-record args) for the next tick: → the file, or '' when there is no spool here. */
export function spoolExit(args, { env = process.env } = {}) {
  const dir = exitSpoolDir(env); if (!dir) return '';
  const a = exitArgsOf(args);
  const file = join(dir, `${`${a.id}--${a.step || 'run'}`.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 120)}-${Date.now()}-${process.pid}.json`);
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp`; writeFileSync(tmp, `${JSON.stringify({ args: exitArgv(a), at: nowIso() })}\n`); renameSync(tmp, file); // axf-data: not data (a transient exit spool file: the next tick reads it and deletes it)
  return file;
}

/** A spooled file nobody can use is set aside after this long (a writer may still be mid-write before it). */
const SPOOL_BAD_AFTER_MS = 2 * 60e3;
/**
 * The start of the tick: every spooled step exit (<spool>/*.json, oldest first) is recorded as exit-record would, its
 * file deleted, and its exit-post started detached (no lock, never waited for). A file whose record can't be written
 * now (the store is busy or down) stays for the next tick; one that can never be used (not JSON after two minutes, an
 * unknown build or step) is renamed <file>.rejected and logged. → [{ file, id, step, recorded, already, status, why }]
 */
export function ingestExitSpool({ env = process.env, post = true, now = Date.now() } = {}) {
  const dir = exitSpoolDir(env); if (!dir) return [];
  let names = []; try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  const rows = names.map((n) => { const file = join(dir, n); try { return { n, file, mtime: statSync(file).mtimeMs }; } catch { return null; } }).filter(Boolean).sort((x, y) => x.mtime - y.mtime || (x.n < y.n ? -1 : 1));
  const out = [];
  const reject = (row, why) => { try { renameSync(row.file, `${row.file}.rejected`); } catch { /* gone */ } logLine({ event: 'exit-spool-rejected', file: row.n, why }); out.push({ file: row.n, rejected: true, why }); };
  for (const row of rows) {
    let a = null;
    try { a = exitArgsOf(JSON.parse(readFileSync(row.file, 'utf8'))); } catch { a = null; }
    if (!a?.id) { if (now - row.mtime > SPOOL_BAD_AFTER_MS) reject(row, 'not a step exit (no build id, or not JSON)'); continue; }
    let r;
    try { r = recordExit(a.id, { ...a, by: a.by || 'headless', env, waitMs: 5000 }); }
    catch (e) {
      if (e?.code === 2) { reject(row, str(e.message, 300)); continue; }
      // the store is busy or down, or the contract refused the move: the file stays, the next tick tries again
      logLine({ event: 'exit-spool-deferred', file: row.n, build: a.id, step: a.step, error: str(e?.message, 300) });
      out.push({ file: row.n, id: a.id, step: a.step, deferred: true, why: str(e?.message, 300) });
      continue;
    }
    try { rmSync(row.file, { force: true }); } catch { /* recorded: a second pass finds it already recorded */ }
    logLine({ event: 'exit-spool-recorded', file: row.n, build: r.id, step: r.step, recorded: r.recorded, status: r.status });
    out.push({ file: row.n, id: r.id, step: r.step, recorded: r.recorded, already: !!r.already, status: r.status, why: r.why });
    if (post && !r.legacy) {
      try { const c = spawn(process.execPath, [fileURLToPath(import.meta.url), 'exit-post', ...exitArgv(a), '--by', a.by || 'headless'], { detached: true, stdio: 'ignore', env: { ...env } }); c.on('error', () => {}); c.unref(); }
      catch (e) { logLine({ event: 'exit-post-failed', build: a.id, step: a.step, part: 'spawn', error: str(e?.message, 300) }); }
    }
  }
  return out;
}

/** The last 64 KB of a run's log ('' when it is gone). */
function tailOf(file) {
  if (!file) return '';
  try { const buf = readFileSync(file); return buf.subarray(Math.max(0, buf.length - 65536)).toString('utf8'); } catch { return ''; }
}

// ------------------------------------------------------------------ builds held on a Claude login failure

export const SCHEMA_AUTH_WAITS = 'pipeline-auth-waits@1';
/** Builds held after a sign-in failure: { [build id]: { account, at, error, session, requeued, requeuedAt } }. */
export const loadAuthWaits = () => { const j = readJson(files().authWaits); return j?.$axf === SCHEMA_AUTH_WAITS && j.builds && typeof j.builds === 'object' ? j.builds : {}; };
const saveAuthWaits = (builds) => writeJson(files().authWaits, { $axf: SCHEMA_AUTH_WAITS, at: nowIso(), builds });

/** Hold a build on its account's login and ask for a health sweep, so the recovery is noticed without waiting a full round. */
export function authWait(id, { account = '', error = '', session = '' } = {}) {
  const all = loadAuthWaits();
  all[id] = { account: str(account, 40), at: nowIso(), error: str(error, 200), session: str(session, 120), requeued: false, requeuedAt: '' };
  saveAuthWaits(all);
  try { requestHealth({ by: `login failure: ${id}` }); } catch { /* the regular sweep notices it */ }
  return all[id];
}

/**
 * Every tick: a held build whose account signs in again (a health answer newer than the failure) goes back to the
 * Queue, once, and the phone hears so. A build that left Pending meanwhile (queued by hand, deleted) is dropped.
 * Returns the builds re-queued.
 */
export function authWaitsTick({ alert = () => {}, by = 'dispatcher' } = {}) {
  const all = loadAuthWaits(); const ids = Object.keys(all);
  if (!ids.length) return [];
  const own = loadOwnAccounts();
  const done = []; let changed = false;
  for (const id of ids) {
    const w = all[id]; const b = readBuild(id);
    if (!b || b.deleted || (b.status !== 'pending' && !w.requeued)) { delete all[id]; changed = true; continue; }
    if (w.requeued) { if (Date.now() - Date.parse(w.requeuedAt || 0) > 7 * 86400e3) { delete all[id]; changed = true; } continue; }
    if (!P.authRecovered(w, own[w.account]?.health)) continue;
    try {
      queue(id, { by: `${by} (login works again on ${w.account})` });
      all[id] = { ...w, requeued: true, requeuedAt: nowIso() }; changed = true;
      alert('oauth-ok', { id, title: b.title, account: w.account });
      logLine({ event: 'auth-requeued', build: id, account: w.account });
      crewSay('dispatcher', 'start', `${w.account} signs in again: ${id} is back in the Queue.`, { ref: id });
      done.push(id);
    } catch (e) { logLine({ event: 'auth-requeue-failed', build: id, error: str(e.message, 300) }); }
  }
  if (changed) saveAuthWaits(all);
  return done;
}

// ------------------------------------------------------------------ alerts (the console's alerts API, from the host)

export function makeConsole(env = process.env) {
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  if (name === 'off') return () => null;
  return (method, path, body) => {
    const cmd = `curl -s -m 20 -X ${method} -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" ${body ? '--data-binary @-' : ''} "http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}${path}"`;
    const r = spawnSync('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: body ? JSON.stringify(body) : undefined, encoding: 'utf8', timeout: 30e3 });
    if (r.error || r.status !== 0) return null;
    try { return JSON.parse(r.stdout); } catch { return null; }
  };
}

// ------------------------------------------------------------------ self-check and stale reaper

/**
 * Builds the store calls running on an account that hold nothing on the VPS: no session, and their agent slot is neither
 * running nor queued (a launch that never started, a slot that was cleared). After the grace period they go back to the
 * Queue (the dispatcher starts them again) and their account count drops. Builds with a session are checkEnds()'s.
 */
export function reapBuilds({ sl = slotsNow(), now = Date.now(), env = process.env } = {}) {
  if (sl.unavailable) return [];
  const held = new Set([...(sl.running ?? []), ...(sl.queue ?? [])].flatMap((x) => [x.id, x.session].filter(Boolean)));
  const out = [];
  for (const b of rowsByStatus(['running', 'waiting']).builds) {
    const p = b.pipeline;
    if (!(b.status === 'running' || b.status === 'waiting') || !p?.account || p.session) continue;
    if ((p.slot && held.has(p.slot)) || now - Date.parse(p.launchedAt || p.dispatchedAt || b.updatedAt || 0) < GONE_GRACE_MS) continue;
    // confirm it is really dead (tmux + claude pids, not the lock: a lock with no session behind it is what we reap)
    const l = buildLive(b.id, { env, useLock: false });
    if (l.live) {
      if (l.sessions[0]) setPipeline(b.id, { session: l.sessions[0] }, { note: `Self-check: ${b.id} had no session on record but ${l.sessions[0]} is alive: kept running and tracking it.`, action: 'pipeline:adopt' });
      logLine({ event: 'reap-skipped-alive', build: b.id, sessions: l.sessions, pids: l.pids });
      continue;
    }
    lock.release(b.id, { dir: worktreeOf(b.id, env) });
    const note = `Self-check: ${b.id} was marked running on ${p.account} with no session${p.slot ? ` and agent slot ${p.slot} gone` : ''}: released and back in the Queue.`;
    setPipeline(b.id, { account: '', slot: '', session: '', note: 'released by the self-check (nothing ran): back in the Queue' }, { status: 'queued', note, action: 'pipeline:reap' });
    logLine({ event: 'reaped', build: b.id, account: p.account, slot: p.slot || '' });
    out.push({ id: b.id, account: p.account, slot: p.slot || '' });
  }
  return out;
}

/** Ask the host for a self-check (the console and voice: the next tick runs it, within a minute). */
export function requestSelfCheck({ by = process.env.AXF_ACTOR || 'console', reason = 'on demand' } = {}) {
  const r = { at: nowIso(), by: str(by, 80), reason: str(reason, 80) };
  writeJson(files().checkRequest, r);
  logLine({ event: 'self-check-requested', ...r });
  return r;
}

/**
 * The orchestrator's self-check (Brett, Nov 9 2026: the dispatcher said no account was signed in while several were).
 * On the host only: reap dead worker claims and expired limits, reap builds that hold nothing, then check every saved
 * account one by one (subscription: signed in, limited, free slots; API key: saved, not rejected, caps, free slots),
 * write the account snapshot the console reads, log it, keep it as state.selfCheck, and alert when it fixed something or
 * an account it can't use turned up. Returns the result.
 */
export function selfCheck({ reason = 'on demand', by = 'pipeline', env = process.env, alert = null } = {}) {
  if (!seesAccounts(env)) {
    const r = requestSelfCheck({ by, reason });
    return { ran: false, requested: r.at, why: 'the Claude logins live on the VPS host: the dispatcher runs the self-check on its next tick (within a minute)' };
  }
  const fixes = [];
  try {
    const r = workersReap(env);
    for (const c of r.claims) fixes.push(`released ${c.account || '?'} slot held by ended session ${c.session}`);
    for (const n of r.limits) fixes.push(`cleared ${n}'s expired limit`);
  } catch (e) { logLine({ event: 'self-check-reap-failed', error: str(e.message, 300) }); }
  for (const b of reapBuilds({ env })) fixes.push(`requeued ${b.id} (marked running on ${b.account}, nothing ran)`);
  migrateOnHost(env);
  const store = rowsByStatus(OPEN_STATUSES); const settings = loadSettings();
  const read = accountsRead(store, settings, env);
  if (read.source === 'host') writeHostAccounts(read.rows, read.at || nowIso());
  const findings = read.accounts.map((v) => P.checkAccount(v, read.rows.find((r) => r.name === v.name)));
  const sum = P.checkSummary(findings, fixes);
  const prev = loadState().selfCheck;
  const result = { at: nowIso(), reason: str(reason, 80), by: str(by, 80), ran: true, line: sum.line, fixes, problems: sum.problems, signature: sum.signature, findings, notified: false };
  if (P.checkNotify(result, prev)) {
    try { result.notified = !!(alert ?? ((kind, d) => makeConsole(env)('POST', '/api/alerts', P.alertFor(kind, d))))('selfcheck', { fixes, problems: sum.problems, line: sum.line }); }
    catch (e) { logLine({ event: 'self-check-alert-failed', error: str(e.message, 300) }); }
    if (fixes.length) crewSay('watchdog', 'done', `Self-check fixed ${fixes.length}: ${str(fixes.join('; '), 220)}.`);
    if (sum.problems.length) crewSay('watchdog', 'blocked', `Accounts I can't use: ${str(sum.problems.join('; '), 220)}. ${sum.line}.`, { dedupeMin: 360 });
  }
  // the state file is the tick's too: re-read it so this never undoes what the tick wrote
  saveState({ ...loadState(), selfCheck: result });
  try { rmSync(files().checkRequest, { force: true }); } catch { /* gone */ }
  logLine({ event: 'self-check', reason: result.reason, by: result.by, line: sum.line, fixes, problems: sum.problems, accounts: findings.map((f) => `${f.name}:${f.state}`) });
  return result;
}

// ------------------------------------------------------------------ the tick

// ------------------------------------------------------------------ a failed build steps aside

/**
 * Nothing dead may hold the line (Brett, Dec 5 2026: a build that failed at Running CI held the active place for a day;
 * every tick answered "active <it>, launched 0" with every slot free). The contract counted a build that failed while
 * active as still holding the one active place, for as long as it stayed failed, so the next Queue build never started.
 * Now a failed holder steps aside: it keeps its failed status, the status it failed at and its fix flow (the lander's
 * retries, its fix build, Brett's Retry), and carries `aside: { at, by, why }` (pipeline-status.mjs isAside), which
 * gives the place up. Its retry forward takes the place again when no other build holds it.
 *
 * When: once it has been failed for ASIDE_AFTER_MIN minutes (AXF_PIPELINE_ASIDE_AFTER_MIN; a failure the next pass
 * retries is over well before that and never loses its place), or at once when its attempts are used up (nothing but
 * a reset moves it). A build on hold, an emergency build and a hand build hold no place and are left alone. Statuses
 * outside the active run (landed, archived, rejected, complete) never held it.
 */
export const ASIDE_AFTER_MIN = 5;
export function asideAfterMs(env = process.env) {
  const raw = str(env.AXF_PIPELINE_ASIDE_AFTER_MIN, 20).trim(); const n = Number(raw);
  return (raw && Number.isFinite(n) && n >= 0 ? n : ASIDE_AFTER_MIN) * 60e3;
}
/** The line the tick, the log and the build's note carry: "stepped aside: failed since <when> (at Running CI)". */
export const asideLine = (b) => `stepped aside: failed since ${str(b?.statusAt, 40) || 'an unknown time'}${b?.failedFrom ? ` (at ${P2.labelOf(b.failedFrom)})` : ''}`;
/** Does this build hold the active place while failed (the one case that steps aside)? */
export const failedHolder = (b) => P2.holdsPlace(b) && !P2.besideLine(b) && b.status === P2.FAILED;
/**
 * One failed holder gives the active place up, now (the tick's round below, and the watchdog's dead-holder rule).
 * → { ok, id, since, failedFrom, line } or { ok: false, id, why } when the build does not hold the place while failed.
 */
export function stepAside(id, { by = 'dispatcher', why = '' } = {}) {
  let res = { ok: false, id, why: 'no such build' };
  updateBuild(id, (rec) => {
    if (!rec) return;
    if (!failedHolder(rec)) { res = { ok: false, id: rec.id, why: `${rec.id} does not hold the active place while failed (${P2.labelOf(rec.status, rec.attempt)})` }; return; }
    const line = asideLine(rec); const at = nowIso();
    rec.aside = { at, by: str(by, 80), why: str(why, 300) || line };
    rec.notes.push({ text: `Dispatcher: ${line}. It keeps its failed status and its fix flow and gives up the active place, so the next build in line starts. Its retry takes the place again when no other build holds it.${why ? ` (${str(why, 300)})` : ''}`, at, by: str(by, 80) });
    rec.updatedAt = at;
    res = { ok: true, id: rec.id, since: str(rec.statusAt, 40), failedFrom: str(rec.failedFrom, 40), line };
  }, { by, action: 'pipeline:step-aside', note: id });
  if (res.ok) logLine({ event: 'stepped-aside', build: res.id, since: res.since, failedFrom: res.failedFrom, by, line: res.line });
  return res;
}
/** The tick's round: every failed holder that is due (see above) steps aside. → [{ id, since, failedFrom, line }] */
export function stepAsideRound({ env = process.env, now = Date.now(), by = 'dispatcher' } = {}) {
  const after = asideAfterMs(env); const out = [];
  for (const b of loadStore().builds.filter(failedHolder)) {
    const since = Date.parse(b.statusAt || 0);
    if (!P2.gaveUp(b) && !(Number.isFinite(since) && now - since >= after)) continue;
    try { const r = stepAside(b.id, { by }); if (r.ok) out.push({ id: r.id, since: r.since, failedFrom: r.failedFrom, line: r.line }); }
    catch (e) { logLine({ event: 'step-aside-failed', build: b.id, error: str(e.message, 300) }); }
  }
  return out;
}

// ------------------------------------------------------------------ the hold on main (main-hold@1)

/** The line a held start carries: its wait, its build note and the tick's output (Brett, Nov 28 2026: "After a CI skip, nothing new builds or lands until main is green again."). */
export const MAIN_HOLD_LINE = 'held: main is red after a CI skip';
/** Exit code of `main-hold.mjs blocks` when main is held (0 = free). */
export const MAIN_HOLD_EXIT = 4;
/** The main-hold CLI this dispatcher asks: AXF_PIPELINE_MAIN_HOLD names another file (tests) or `off`; '' = no check. */
export function mainHoldCli(env = process.env) {
  const v = str(env.AXF_PIPELINE_MAIN_HOLD, 1000).trim();
  if (v === 'off') return '';
  return v ? resolve(v) : join(REPO_ROOT, 'framework', 'cli', 'main-hold.mjs');
}
/**
 * May a build start now? Asks `main-hold.mjs blocks building [--build <id>]` (exit 0 = free, 4 = held; the fix-forward
 * build is let through there). The tick is synchronous and the check reads its state through the data store, so the
 * command is run instead of the function being awaited. A missing file, a check that fails or one that times out
 * means not held: a broken gate never stops every build (the failure is logged). → { held, reason }
 * `what: 'pulling'` asks before main is merged into a step's worktree (`blocks pulling`; `sha` = the main commit fetched):
 * main is checked before anything pulls it (Brett, Dec 6 2026), so a main whose head is not green is not merged.
 */
export function mainHold(build = '', { env = process.env, what = 'building', sha = '' } = {}) {
  const free = { held: false, reason: '' };
  try {
    const cli = mainHoldCli(env);
    if (!cli || !existsSync(cli)) return free;
    const r = spawnSync(process.execPath, [cli, 'blocks', what === 'pulling' ? 'pulling' : 'building', ...(build ? ['--build', String(build)] : []), ...(sha ? ['--sha', String(sha)] : []), '--json'], { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 20e3 });
    if (r.status !== MAIN_HOLD_EXIT) {
      if (r.status !== 0) logLine({ event: 'main-hold-check-failed', build: str(build, 200), exit: r.status ?? -1, error: str(r.stderr || r.error?.message, 300) });
      return free;
    }
    let reason = '';
    try { reason = str(JSON.parse(String(r.stdout).trim().split('\n').pop())?.reason, 300); } catch { reason = str(String(r.stdout).trim().split('\n').pop(), 300); }
    return { held: true, reason };
  } catch (e) { logLine({ event: 'main-hold-check-failed', build: str(build, 200), error: str(e.message, 300) }); return free; }
}
/** A held start's wait: the fixed line, then what the hold says about itself. */
export const mainHoldWhy = (reason = '') => (reason && reason !== MAIN_HOLD_LINE ? `${MAIN_HOLD_LINE} (${str(reason, 300)})` : MAIN_HOLD_LINE);

// ------------------------------------------------------------------ the previous build has completely landed

/** The line a start carries while the build before it is merged but not installed. */
export const LAND_GATE_LINE = 'waits: the previous build has not completely landed';
/** Is the land gate on? AXF_PIPELINE_LAND_GATE=off switches it off (tests of other parts of the flow). */
export const landGateOn = (env = process.env) => str(env.AXF_PIPELINE_LAND_GATE, 20).trim() !== 'off';
/** A build has completely landed when its store record says it is merged and installed: `landed.mergedAt` and `landed.installOk`. */
export const completelyLanded = (b) => !!str(b?.landed?.mergedAt, 40) && b?.landed?.installOk === true;
const mergedAtOf = (b) => str(b?.landed?.mergedAt, 40) || str(b?.mergedAt, 40) || str(b?.landedAt, 40) || str(b?.statusAt, 40);
/**
 * The build that went through the line last: the Pipeline 2.0 build merged most recently (status `landed`), other than
 * `forId`. Emergency and hand builds run beside the line and are never it; a build still on its way to main holds the
 * active place and keeps the next one out by that rule already. Pure → the build, or null.
 */
export function previousBuild(builds = [], forId = '') {
  return (builds || []).filter((b) => b && b.flow === P2.FLOW && !b.deleted && b.status === 'landed' && b.id !== forId && !P2.isEmergency(b) && !P2.isHand?.(b))
    .sort((a, b) => mergedAtOf(b).localeCompare(mergedAtOf(a)) || str(b.id).localeCompare(str(a.id)))[0] ?? null;
}
/**
 * May the queued build `b` start? Only when the previous build has completely landed (completelyLanded). A fix build
 * and an emergency build pass: they are what repairs a landing that went wrong. A previous build merged before the
 * gate existed on this host (`since`) with no `installOk` on record passes too: nothing ever wrote one for it, and
 * the line would wait on it for ever. Pure → { held, reason, previous }.
 */
export function landGate(b, builds = [], { since = '' } = {}) {
  const free = { held: false, reason: '', previous: '' };
  if (!b || P2.isEmergency(b) || P2F.isFixBuild(b)) return free;
  const prev = previousBuild(builds, b.id);
  if (!prev || completelyLanded(prev)) return { ...free, previous: prev?.id ?? '' };
  const merged = str(prev.landed?.mergedAt, 40);
  if (prev.landed?.installOk === undefined && since && mergedAtOf(prev) < since) return { ...free, previous: prev.id };
  const why = !merged ? 'its merge is not on record' : prev.landed?.installOk === false ? 'its install failed' : 'its install is not confirmed yet';
  return { held: true, reason: `${LAND_GATE_LINE}: ${prev.id} (${why})`, previous: prev.id };
}
/** When the gate was first seen on this host (the pipeline's state file); stamped on first use. */
export function landGateSince(now = Date.now()) {
  const st = loadState();
  if (str(st.landGate?.since, 40)) return str(st.landGate.since, 40);
  const since = new Date(now).toISOString();
  try { saveState({ ...st, landGate: { since } }); } catch (e) { logLine({ event: 'land-gate-stamp-failed', error: str(e.message, 300) }); }
  return since;
}
/**
 * Does the builds store keep `landed.installOk` on a record? A store that drops the field can never show a build as
 * installed, so the gate has nothing to read there and lets every start through instead of stopping the line
 * for good.
 */
export const storeRecordsInstall = () => { try { return BP.normLanded({ mergedAt: '2026-01-01T00:00:00.000Z', installOk: true })?.installOk === true; } catch { return false; } };
/**
 * The gate for one queued build id. → { held, reason, previous }. `builds` = the records to read (default: the store,
 * and then only when the store keeps `landed.installOk`).
 */
export function landGateFor(id, { env = process.env, builds = null, since = '' } = {}) {
  const free = { held: false, reason: '', previous: '' };
  if (!landGateOn(env)) return free;
  if (!builds && !storeRecordsInstall()) return free;
  const rows = builds ?? loadStore().builds; const b = rows.find((x) => x.id === id);
  return landGate(b, rows, { since: since || landGateSince() });
}
const isLandGate = (reason) => str(reason, 400).startsWith(LAND_GATE_LINE);
/**
 * The check the Pipeline 2.0 pass asks before the next build in line takes the active place: the hold on main first,
 * then the land gate. Pulling main for a build that already started (`what: 'pulling'`) is the hold on main alone.
 */
export function startHold(build = '', opts = {}) {
  const h = mainHold(build, opts);
  if (h.held || opts.what === 'pulling' || !build) return h;
  try { const g = landGateFor(build, { env: opts.env ?? process.env }); if (g.held) return { held: true, reason: g.reason }; }
  catch (e) { logLine({ event: 'land-gate-failed', build: str(build, 200), error: str(e.message, 300) }); }
  return h;
}
/** The wait line of a held start: the land gate's own line, else the hold on main's. */
export const startHoldWhy = (reason = '') => (isLandGate(reason) ? str(reason, 400) : mainHoldWhy(reason));

export function tick({ env = process.env } = {}) {
  // step exits spooled while their record could not be written come first, before anything is read or decided: the
  // pass below then sees them. Every caller of tick() gets this (the cron's `orchestrator.mjs tick`, `pipeline.mjs
  // tick`, a fill round). Safe to repeat (a recorded exit is recorded once, its file is gone); a failure here is
  // logged and the tick carries on.
  let exits = [];
  try { exits = ingestExitSpool({ env }); } catch (e) { logLine({ event: 'exit-spool-failed', error: str(e?.message, 300) }); }
  // vps-reaper@1: the orchestrator runs the same check as the VPS cron before it decides anything (throttled)
  const reaped = reapFirstSync('dispatcher', { env });
  if (reaped?.ran && reaped.actions?.length) logLine({ event: 'reaped-ghosts', by: 'dispatcher', title: reaped.summary?.title ?? '', actions: reaped.actions.map((a) => `${a.type} ${a.what}: ${a.why}`).slice(0, 40) });
  loadUpgradePolicy();
  const consoleApi = makeConsole(env);
  if (landGateOn(env)) landGateSince(); // stamped before the state is read: the tick's own save below keeps it
  const state = loadState();
  const sent = [];
  const alert = (kind, d) => { const a = P.alertFor(kind, d); consoleApi('POST', '/api/alerts', a); sent.push({ key: a.key, kind, at: nowIso(), title: a.title }); };
  const started = nowIso();
  // the one-id migration (build-id@1): once, journalled; every build that exists then gets its legacy record
  // (a scratch store, AXF_BUILDS_STORE, is stamped only by the run that asks for it: the gate has no off switch, it
  // starts with the stamp)
  try { if ((!env.AXF_BUILDS_STORE || env.AXF_BUILD_ID_MIGRATE === '1') && !storeCore.buildIdSince(loadStore())) { const m = migrateBuildIdNow('dispatcher'); logLine({ event: 'migrate-build-id', ...m.report }); } } catch (e) { logLine({ event: 'migrate-build-id-failed', error: str(e.message, 300) }); }
  // Pipeline 2.0 is the only launcher: a builds@1 build that waits to be started (queued, or new and not yet split) is
  // restamped flow pipeline-2 before the intake reads the store, and left for the Pipeline 2.0 pass below
  let restamped = [];
  try { restamped = restampForPipeline2(); } catch (e) { logLine({ event: 'restamp-failed', error: str(e?.message, 300) }); }
  const inta = intake({ alert });
  try { assignAliases({ by: 'pipeline' }); } catch (e) { logLine({ event: 'alias-failed', error: str(e.message, 300) }); }
  const ended = checkEnds({ alert, env });
  // done-means-merged@1: every failure is classified and recorded (status fixing); the retry runner answers it below
  let failures = [];
  try { failures = detectFailures({ ended, env }); } catch (e) { logLine({ event: 'detect-failed', error: str(e.message, 300) }); }
  let authRequeued = [];
  try { authRequeued = authWaitsTick({ alert }); } catch (e) { logLine({ event: 'auth-waits-failed', error: str(e.message, 300) }); }
  migrateOnHost(env);
  // the tick plans over the rows that wait or run (by status), never the settled history
  let store = rowsByStatus(OPEN_STATUSES); const settings = loadSettings(); const rules = rulesOf(store);
  // the step-dependency migration (BUILD-PARALLEL §1): once, journalled; older builds keep no dependsOn
  if (!store.meta?.versions?.stepDeps) { try { migrateStepDepsNow('dispatcher'); store = rowsByStatus(OPEN_STATUSES); } catch (e) { logLine({ event: 'migrate-step-deps-failed', error: str(e.message, 300) }); } }
  const read = accountsRead(store, settings, env); const accounts = read.accounts; const sl = slotsNow();
  // the console (in its container) can't see the logins: it reads what the host saw here
  if (read.source === 'host') { try { writeHostAccounts(read.rows, read.at || nowIso()); } catch (e) { logLine({ event: 'snapshot-failed', error: str(e.message, 300) }); } }
  // done-means-merged@1: every fixing build gets the ladder's next strategy (a relaunch, a wait, or escalation)
  let retries = [];
  try { retries = retryFixing({ env, accounts, settings, rules, alert }); } catch (e) { logLine({ event: 'retry-failed', error: str(e.message, 300) }); }
  // fix-merge-failed: such a build is skipped until its fix build is complete, then it is back in the Queue (before the
  // passes below, so a build put back with every step done goes on to the lander in this same tick)
  let fixMerge = { waits: [], returned: [] };
  try { fixMerge = fixMergeRound(); if (fixMerge.returned.length) store = rowsByStatus(OPEN_STATUSES); } catch (e) { logLine({ event: 'fix-merge-round-failed', error: str(e.message, 300) }); }
  // a Queue build with every step done has nothing to run and would wait there for ever: it goes to the lander
  try { if (landFinishedQueued().length) store = rowsByStatus(OPEN_STATUSES); } catch (e) { logLine({ event: 'land-finished-failed', error: str(e.message, 300) }); }
  // a builds@1 build at landing has no auto-lander any more: the lander takes it from build-complete
  try { if (handLandingToLander().length) store = rowsByStatus(OPEN_STATUSES); } catch (e) { logLine({ event: 'hand-to-lander-failed', error: str(e.message, 300) }); }
  // a failed build never holds the active place: it steps aside here, before the pass below looks for the active
  // build, so the next Queue build starts on this same tick
  let aside = [];
  try { aside = stepAsideRound({ env }); } catch (e) { logLine({ event: 'step-aside-round-failed', error: str(e.message, 300) }); }
  for (const a of aside) crewSay('dispatcher', 'blocked', `${a.id} ${a.line}: the next build in line starts while it is fixed.`, { dedupeMin: 360 });
  // pipeline-2@1: the Pipeline 2.0 flow (split, one active build, main into each step, models, steps to free slots)
  let p2 = null;
  try { p2 = P2F.advance({ env }); } catch (e) { logLine({ event: 'p2-advance-failed', error: str(e.message, 300) }); p2 = { error: str(e.message, 300) }; }
  for (const x of p2?.rejected ?? []) alert('rejected', { ...x, line: rejectionLine(x) }); // build-id@1: refused at the Pipeline 2.0 split
  // build-budget@1: one alert per pass that stopped something (the stops themselves are on the builds' records)
  if (p2?.budget?.alert) { const a = { ...P.alertFor('budget', { id: p2.budget.stopped.map((x) => x.id).join(',').slice(0, 200) }), ...p2.budget.alert }; consoleApi('POST', '/api/alerts', a); sent.push({ key: a.key, kind: 'budget', at: nowIso(), title: a.title }); }
  const plan = P.plan({ builds: runnable(store), accounts, slots: sl, settings, rules });
  for (const w of fixMerge.waits) plan.waits.push(w);
  // retired: this dispatcher launches nothing. A launch the builds@1 plan still holds (a build the restamp above could
  // not write) waits for the next tick's restamp
  for (const l of plan.launches) plan.waits.push({ id: l.id, why: `${LEGACY_RETIRED}: Pipeline 2.0 is the only launcher` });
  plan.launches = [];
  // one active build at a time (Brett, Nov 19 2026): while a Pipeline 2.0 build is active nothing else starts (a start
  // pulls main into its worktree); builds@1 builds already running carry on
  { const act = P2.activeBuild(rowsByStatus(OPEN_STATUSES).builds).active;
    if (act && plan.launches.length) { for (const l of plan.launches) plan.waits.push({ id: l.id, why: `one active build at a time: ${act.id} is ${P2.labelOf(act.status, act.attempt)}` }); plan.launches = []; } }
  // the builds@1 planner runs only while a builds@1 build is in the Queue or being built (with none it planned, and
  // logged, builds this dispatcher will never start)
  if (legacyActive(store)) planAhead(store, accounts, settings);
  // main-hold@1: while main is red after a CI skip no Queue build starts (the fix-forward build is let through by the
  // check itself). Builds already running carry on. The Pipeline 2.0 pass above asked the same check before its start.
  const heldIds = []; let holdReason = '';
  // a start the land gate keeps out (the previous build is merged, not installed) is a wait of its own, not a hold on main
  const landWaits = (p2?.held ?? []).filter((w) => isLandGate(w.reason));
  for (const w of landWaits) { plan.waits.push({ id: w.id, why: w.reason, landGate: true }); logLine({ event: 'land-gate', build: w.id, reason: w.reason }); }
  for (const w of (p2?.held ?? []).filter((w) => !isLandGate(w.reason))) { heldIds.push(w.id); holdReason ||= w.reason; }
  if (plan.launches.length) {
    const free = [];
    for (const l of plan.launches) {
      const h = mainHold(l.id, { env });
      if (!h.held) { free.push(l); continue; }
      heldIds.push(l.id); holdReason ||= h.reason;
      plan.waits.push({ id: l.id, why: mainHoldWhy(h.reason), mainHold: true });
    }
    plan.launches = free;
  }
  // a Queue that waits with nothing running is not stuck while main holds it: one more look before the idle alert
  let holding = heldIds.length > 0;
  if (!holding && plan.idle?.kind === 'stuck') { const h = mainHold('', { env }); holding = h.held; holdReason ||= h.reason; }
  // one note per build per hold (the state file remembers who has theirs), one log line per tick
  let hold = null;
  if (holding) {
    const before = state.mainHold?.noted ?? []; const noted = before.filter((id) => heldIds.includes(id));
    for (const id of heldIds.filter((x) => !noted.includes(x))) {
      try { updateBuild(id, (rec) => { if (rec) { rec.notes.push({ text: `${mainHoldWhy(holdReason)}. It starts by itself when main is green again.`, at: nowIso(), by: 'dispatcher' }); rec.updatedAt = nowIso(); } }, { by: 'dispatcher', action: 'pipeline:main-hold', note: id }); noted.push(id); }
      catch (e) { logLine({ event: 'main-hold-note-failed', build: id, error: str(e.message, 300) }); }
    }
    hold = { held: true, line: MAIN_HOLD_LINE, reason: holdReason, since: state.mainHold?.since || started, builds: [...new Set(heldIds)], noted };
    logLine({ event: 'main-hold', builds: hold.builds, reason: holdReason });
    if (!state.mainHold) crewSay('dispatcher', 'blocked', `Main is red after a CI skip: nothing new starts until it is green again.${holdReason ? ` ${holdReason}` : ''}`, { dedupeMin: 360 });
  }
  const launched = []; const failed = [];
  // builds@1 builds still running: their step sessions are watched to the end, nothing new is started
  let fill = { launched: [], failed: [], plan: null, ended: [], settings: null };
  try { fill = fillRound({ state, env, alert, rules, launchedNow: launched.length }); } catch (e) { logLine({ event: 'fill-failed', error: str(e.message, 300) }); }
  // idle: nothing running while work waits. Recorded at once; the phone hears about it after idleAfterMin, once per idle spell.
  let idle = null;
  // during a hold on main the waiting Queue is meant: no "nothing running while the Queue has work" alert (free slots
  // beside ready steps of a running build are still told)
  const idleSeen = (plan.idle && !launched.length && !fill.launched.length) ? plan.idle : P.fillIdle(fill.plan, launched.length + fill.launched.length);
  const idleNow = hold && idleSeen?.kind !== 'slots' ? null : idleSeen;
  if (idleNow) {
    const since = state.idle?.kind === idleNow.kind ? state.idle.since : started;
    idle = { ...idleNow, since };
    const dueAt = Date.parse(since) + settings.idleAfterMin * 60e3;
    const already = state.alerts.find((a) => a.key === 'pipeline:idle');
    if (!already && Date.now() >= dueAt) {
      alert('idle', { kind: idleNow.kind, reason: idleNow.reason });
      if (idleNow.kind === 'empty') crewSay('dispatcher', 'waiting', `Nothing to run. ${idleNow.reason}.`, { dedupeMin: 360 });
      else crewSay('dispatcher', 'blocked', `Stuck: ${idleNow.reason}.`, { dedupeMin: 360 });
    }
  } else if (state.alerts.some((a) => a.key === 'pipeline:idle')) {
    consoleApi('POST', '/api/alerts/resolve', { keys: ['pipeline:idle'] });
    state.alerts = state.alerts.filter((a) => a.key !== 'pipeline:idle');
  }
  const alerts = [...state.alerts.filter((a) => a.key !== 'pipeline:idle' || idle), ...sent.filter((a) => a.kind === 'idle')].filter((a, i, arr) => arr.findIndex((x) => x.key === a.key) === i);
  const next = { ...state, at: nowIso(), plan: { launches: plan.launches, waits: plan.waits, queue: plan.queue, running: plan.running, pending: plan.pending }, fill: fill.plan ? { at: nowIso(), launches: fill.plan.launches, waits: fill.plan.waits, free: fill.plan.free, blocked: fill.plan.blocked, launched: fill.launched.map((l) => ({ id: l.id, step: l.step, account: l.account, session: l.session })), ended: fill.ended } : { at: nowIso(), ended: fill.ended }, slots: { used: sl.used, cap: sl.cap, free: sl.free, ...(sl.hard?.max ? { hard: { max: sl.hard.max, live: sl.hard.live, free: sl.hard.free } } : {}) }, accounts: accounts.map((a) => ({ name: a.name, fable: a.fable, parallel: a.parallel, running: a.running, usable: a.usable, why: a.why })), idle, alerts, mainHold: hold ? { since: hold.since, reason: hold.reason, builds: hold.builds, noted: hold.noted } : null,
    recent: [...state.recent, ...launched.map((l) => ({ at: nowIso(), event: 'launched', id: l.id, account: l.account, model: l.model })), ...ended.map((e) => ({ at: nowIso(), event: e.outcome, id: e.id })), ...failed.map((f) => ({ at: nowIso(), event: 'launch-failed', id: f.id, error: f.error })), ...aside.map((a) => ({ at: nowIso(), event: 'stepped-aside', id: a.id, why: a.line }))].slice(-50) };
  saveState(next);
  // self-check: asked for (console load, voice, API), or queued work waits and this tick started nothing
  try { if (existsSync(files().fillRequest)) { logLine({ event: 'fill-run', request: readJson(files().fillRequest) }); rmSync(files().fillRequest, { force: true }); } } catch { /* a courtesy */ }
  const asked = readJson(files().checkRequest);
  let check = null;
  if (asked || (!hold && plan.queue.length && !launched.length && plan.waits.length)) {
    try { check = selfCheck({ reason: asked ? asked.reason || 'on demand' : 'queued builds wait, nothing launched', by: asked?.by || 'dispatcher', env, alert: (kind, d) => consoleApi('POST', '/api/alerts', P.alertFor(kind, d)) }); }
    catch (e) { logLine({ event: 'self-check-failed', error: str(e.message, 300) }); }
  }
  // done-means-merged@1: a landed build's feature verify runs in the background (one at a time): pass = complete, fail = fixing
  let verify = null;
  try { verify = kickVerify({ env }); } catch (e) { logLine({ event: 'verify-kick-failed', error: str(e.message, 300) }); }
  // account health: every healthEveryMin minutes, in the background, so the tick never waits on it
  let health = null;
  try { health = kickHealth({ env, settings }); } catch (e) { logLine({ event: 'health-kick-failed', error: str(e.message, 300) }); }
  for (const fn of TICK_HOOKS) {
    try { fn({ state: next, plan, launched, ended, failed, env }); } catch (e) { logLine({ event: 'hook-failed', error: str(e.message, 300) }); }
  }
  return { ok: true, at: next.at, intake: inta, ended, failures, retries, authRequeued, launched, failed, restamped, fixMerge, aside, plan, fill, idle, mainHold: hold, alertsSent: sent, selfCheck: check, health, verify, p2, exits };
}

const MAX_PICK_TRIES = 4;

/**
 * The orchestrator's plan for every split build that waits (Pending, Queue): its next model and the account it expects
 * to take it (pipeline.planned). Written only when it changed: one row update per build.
 */
export function planAhead(store, accounts, settings = loadSettings()) {
  const want = new Map();
  for (const b of legacyLive(store)) {
    if ((b.status !== 'pending' && b.status !== 'queued') || b.hidden || !BP.openSteps(b).length) continue;
    const p = P.planFor(b, accounts, settings);
    const cur = b.pipeline?.planned;
    if (!p || (cur && cur.model === p.model && cur.account === p.account && cur.kind === p.kind)) continue;
    want.set(b.id, p);
  }
  if (!want.size) return [];
  for (const [id, p] of want) updateBuild(id, (rec) => { if (rec) rec.pipeline = BP.normPipeline({ ...(rec.pipeline ?? {}), planned: p }) ?? undefined; }, { by: 'pipeline', action: 'pipeline:plan', note: id });
  for (const [id, p] of want) logLine({ event: 'planned', build: id, model: p.model, account: p.account, kind: p.kind });
  return [...want.keys()];
}

/** Run `fn` at the end of every tick (the running-builds watchdog's way in). Returns a function that removes it. */
const TICK_HOOKS = [];
export function afterTick(fn) { if (typeof fn === 'function') TICK_HOOKS.push(fn); return () => { const i = TICK_HOOKS.indexOf(fn); if (i >= 0) TICK_HOOKS.splice(i, 1); }; }

/**
 * shipped-manifest@1 (Brett, Nov 9 2026: "The orchestrator should send a manifest with the information on the shipped
 * feature"): after every tick, builds that landed in the last few days and have no manifest get one, gathered and sent
 * to Shipped features through the builds store (framework/cli/shipped.mjs). A few per tick; AXF_SHIPPED=off = none.
 */
afterTick(({ env }) => {
  const r = shipLanded({ env });
  for (const s of r.shipped ?? []) {
    logLine(s.error ? { event: 'ship-failed', build: s.id, error: str(s.error, 300) } : { event: 'shipped', build: s.id, manifest: s.manifest, rev: s.rev });
    if (s.error) crewSay('shipped', 'failed', `Couldn't send the shipped manifest for ${s.id}: ${str(s.error, 160)}`, { ref: s.id, dedupeMin: 360 });
    else crewSay('shipped', 'done', `${s.id} landed: shipped manifest sent to Shipped features.`, { ref: s.id });
  }
});

// ------------------------------------------------------------------ the one way in: request a build, route it


/**
 * File a build with the orchestrator. build-id@1 (framework/spec/BUILD-ID.md): the build needs a Plan Studio build ID.
 * `id` is the id of the plan it is for; without one the request makes the plan in Plan Studio and takes the id the one
 * maker on the VPS gives it (orchestrator.mjs act → framework/cli/build-id.mjs). Nothing here names a build from its
 * title. The next tick runs the intake gate and splits it, and with `queue` it goes straight to the Queue. Returns the build. This replaces every direct launch (Build manager Start,
 * Fix with Claude, feature assist): they all end here and the dispatcher starts the build.
 */
export function request({ id: planId = '', title, detail = '', said = '', priority = '', route = '', queue: toQueue = false, by = process.env.AXF_ACTOR || 'console', source = '', via = '' } = {}) {
  const t = str(title, 300).trim(); if (!t) throw Object.assign(new Error('a build needs a title'), { code: 2 });
  if (route && !BP.ROUTES.includes(route)) throw Object.assign(new Error(`route is api, subscription or auto, not ${route}`), { code: 2 });
  // an id the caller names goes through the gate now: a bad one, one Plan Studio never made or one that was already
  // built is refused, parked as a rejected request (the alert goes out with it) and never repaired
  if (planId) {
    const have = storeCore.buildById(loadStore(), planId);
    const g = gateOfId(planId, { build: have });
    if (!g.ok && storeCore.buildIdSince(loadStore())) {
      const entry = GATE.rejectRequest({ id: planId, title: t, reason: g.reason, detail: g.detail, source: str(source || by, 60), by: GATE.GATE_BY });
      if (!entry.again) { try { const a = P.alertFor('rejected', { id: planId, ref: entry.ref, title: t, at: entry.at, reason: g.reason, detail: g.detail, line: rejectionLine(entry) }); makeConsole(process.env)('POST', '/api/alerts', a); } catch (e) { logLine({ event: 'alert-failed', error: str(e?.message, 200) }); } }
      logLine({ event: 'rejected-request', build: planId, reason: g.reason, by });
      throw Object.assign(new Error(`${rejectionLine(entry)} The request is parked as Rejected (${entry.ref}); nothing was filed.`), { code: 2, rejected: entry });
    }
    if (!isBuildId(planId)) throw Object.assign(new Error(`"${str(planId, 80)}" is not a build ID: give the id of the Plan Studio plan, or none to have the plan made`), { code: 2 });
  }
  // the id names the folder, the branch claude/<id> and the tmux session; the title is the display name, kept whole
  const id = orchAct({ action: 'add', ...(planId ? { id: planId } : {}), title: t, detail: str(detail, 8000), ...(said ? { said: str(said, 6000) } : {}), source: str(source || by, 60), via: via || (/claude|session|agent/i.test(`${by} ${source}`) ? 'claude' : 'cli') }, by).build.id;
  const p = normPriority(priority);
  // Pipeline 2.0 is the only launcher: every build filed here is flow pipeline-2, whatever the add gave it
  updateBuild(id, (rec) => { if (rec) { rec.flow = P2.FLOW; if (p) rec.priority = p; if (route) rec.pipeline = BP.normPipeline({ ...(rec.pipeline ?? {}), route }) ?? undefined; rec.updatedAt = nowIso(); } }, { by, action: 'pipeline:request', note: id });
  logLine({ event: 'requested', build: id, by, queue: !!toQueue, route });
  return toQueue ? queue(id, { by }) : readBuild(id);
}

/** The rejected builds and requests (build-id@1), newest first, each with its reason and plain line. */
export function rejectedList() { return GATE.listRejected(); }
/**
 * Un-reject (a person only; `by` is who, checked by the caller: the console route takes it from Brett's own signed-in
 * session, the CLI from AXF_APPROVER). A build goes back to where it was; a request that had no usable id is filed
 * under the new plan and build ID the one maker gives it.
 */
export async function unrejectBuild(key, { by = '' } = {}) {
  const r = await GATE.unreject(key, { by });
  if (r.kind === 'request' && r.made?.id && !storeCore.buildById(loadStore(), r.made.id)) orchAct({ action: 'add', id: r.made.id, title: r.title || r.made.id, source: `un-rejected by ${by}` }, by);
  logLine({ event: 'unrejected', key, id: r.id, by });
  return { ...r, build: r.id ? readBuild(r.id) : null };
}

/** The per-build override: api (API-key accounts only), subscription (never API), auto ('' = the default rules). */
export function setRoute(id, route, { by = process.env.AXF_ACTOR || 'console' } = {}) {
  const r = route === 'auto' ? '' : route;
  if (!BP.ROUTES.includes(r)) throw Object.assign(new Error('route is api, subscription or auto'), { code: 2 });
  const out = setPipeline(id, { route: r }, { note: `Runs on ${r === 'api' ? 'API-key accounts only (billed per token, under their caps)' : r === 'subscription' ? 'subscription accounts only' : 'the default accounts (subscriptions; API only by the overflow rule)'} (${by}).`, by, action: 'pipeline:route' });
  logLine({ event: 'route', build: id, route: r || 'auto', by });
  return out;
}

// ------------------------------------------------------------------ probe

/** A login that renews within this window is not called: a renewal would leave a running build's copy on a spent token. */
const RENEW_GUARD_MS = 15 * 60e3;

/**
 * One tiny headless call on a private copy of an account's login (claude -p, Fable, one turn, no tools), in a temp
 * folder: no build, no slot, no worker claim. The copy is released with save-back, so a renewed token reaches the
 * login's stores. A subscription login without a saved long-lived token whose access token is about to renew is not
 * called ({ skipped }): renewing it here would spend the refresh token a running build's copy still holds.
 */
export function callAccount(name, env = process.env, { session = 'probe' } = {}) {
  if (!BP.accountName(name)) throw Object.assign(new Error(`not an account name: ${name}`), { code: 2 });
  const dir = join(tmpdir(), `axf-${session}-${process.pid}-${name}`); mkdirSync(dir, { recursive: true, mode: 0o700 });
  let snap = null;
  try {
    snap = snapshotLogin({ dir, session, account: name });
    if (snap.kind !== 'api' && !snap.token) {
      const exp = Number(readJson(join(snap.config || snap.dir, '.credentials.json'))?.claudeAiOauth?.expiresAt) || 0;
      if (exp && exp - Date.now() < RENEW_GUARD_MS) return { skipped: true, status: null, out: '', error: 'its login renews soon: not called, so no running build is left on a spent token' };
    }
    const e = childEnv(snap, env); e.PATH = `${join(homedir(), '.local', 'bin')}:${e.PATH || ''}`;
    const r = spawnSync('claude', ['-p', '--model', MODEL_IDS.fable, '--output-format', 'json', '--max-turns', '1', '--tools', '', '--strict-mcp-config'], { input: 'Reply with the single word ok.', encoding: 'utf8', timeout: 120e3, env: e, cwd: tmpdir() });
    return { skipped: false, status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, error: r.error?.message || '' };
  } catch (e) { return { skipped: false, status: null, out: '', error: str(e.message, 200) }; }
  finally { if (snap) { try { releaseLogin({ dir, session }); } catch { /* best effort */ } } try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } }
}

/** Ask an account's login whether it can run Fable: one tiny call; the answer is recorded on the account for probeDays. */
export function probe(name, env = process.env) {
  const r = callAccount(name, env, { session: 'probe' });
  const h = P.healthOf(r);
  const rec = { fable: h.fable === true, at: nowIso(), error: h.fable ? '' : str(r.error || h.error || 'no answer', 200) };
  if (!r.skipped) saveOwnAccount(name, { probe: rec });
  return rec;
}

// ------------------------------------------------------------------ account health (every 5 minutes, in the background)

export const SCHEMA_HEALTH = 'pipeline-health@1';
export const loadHealth = () => { const j = readJson(files().health); return j && typeof j === 'object' ? j : null; };
const HEALTH_LOCK_MS = 15 * 60e3;
const healthLocked = () => { try { return Date.now() - statSync(files().healthLock).mtimeMs < HEALTH_LOCK_MS; } catch { return false; } };

/** Ask for a sweep now (the console, voice, MCP): the next tick starts it. */
export function requestHealth({ by = process.env.AXF_ACTOR || 'console' } = {}) {
  const r = { at: nowIso(), by: str(by, 80) };
  writeJson(files().healthRequest, r);
  logLine({ event: 'health-requested', ...r });
  return r;
}

/**
 * Start a sweep in the background when one is due (or asked for) and none runs. Host only (the logins live there).
 * Off with healthEveryMin 0, AXF_PIPELINE_HEALTH=off, or a test launcher (AXF_PIPELINE_LAUNCHER) without AXF_PIPELINE_HEALTH=on.
 */
export function kickHealth({ env = process.env, settings = loadSettings(env), now = Date.now() } = {}) {
  if (env.AXF_PIPELINE_HEALTH === 'off' || (env.AXF_PIPELINE_LAUNCHER && env.AXF_PIPELINE_HEALTH !== 'on')) return null;
  if (!seesAccounts(env)) return null;
  const asked = readJson(files().healthRequest);
  if (!asked && !P.healthDue(loadHealth()?.startedAt, settings, now)) return null;
  if (healthLocked()) return { started: false, why: 'a sweep is running' };
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'health', '--by', asked?.by || 'dispatcher'], { cwd: REPO_ROOT, env, detached: true, stdio: 'ignore' });
  child.unref();
  return { started: true, pid: child.pid };
}

/** Start verify.mjs run in the background when a landed build waits for its verify and none runs (AXF_PIPELINE_VERIFY=off skips). */
export function kickVerify({ env = process.env } = {}) {
  if (env.AXF_PIPELINE_VERIFY === 'off' || (env.AXF_PIPELINE_LAUNCHER && env.AXF_PIPELINE_VERIFY !== 'on')) return null;
  const waiting = V.waiting(rowsByStatus(['landed', 'built']).builds);
  if (!waiting.length) return null;
  if (V.locked(env)) return { started: false, why: 'a verify is running', waiting: waiting.map((b) => b.id) };
  const child = spawn(process.execPath, [join(HERE, 'verify.mjs'), 'run'], { cwd: REPO_ROOT, env, detached: true, stdio: 'ignore' });
  child.unref();
  logLine({ event: 'verify-started', builds: waiting.map((b) => b.id), pid: child.pid });
  return { started: true, pid: child.pid, waiting: waiting.map((b) => b.id) };
}

/**
 * The sweep: every saved account, one by one, one tiny call each (callAccount). Each answer is kept on the account
 * (accounts.json: health { at, signedIn, credits, fable, error }) and the sweep in health.json; accountView() reads them.
 * Never touches the builds store, a running build, a slot or a worker claim.
 */
export function health({ env = process.env, by = 'dispatcher' } = {}) {
  if (!seesAccounts(env)) return { ran: false, requested: requestHealth({ by }).at, why: 'the Claude logins live on the VPS host: the dispatcher runs the sweep on its next tick (within a minute)' };
  if (healthLocked()) return { ran: false, why: 'a sweep is already running' };
  mkdirSync(files().dir, { recursive: true }); writeFileSync(files().healthLock, `${process.pid}\n`);
  const startedAt = nowIso();
  try {
    try { rmSync(files().healthRequest, { force: true }); } catch { /* gone */ }
    const rows = workerRows(env).rows;
    const out = [];
    for (const row of rows) {
      const name = BP.accountName(row?.name); if (!name) continue;
      const r = callAccount(name, env, { session: 'health' });
      const prev = loadOwnAccounts()[name]?.health;
      // a skipped call keeps what the last sweep knew, marked as such
      const h = r.skipped ? { ...(prev ?? { signedIn: null, credits: null, fable: null }), at: prev?.at || nowIso(), error: r.error, skipped: true } : { ...P.healthOf(r), at: nowIso() };
      saveOwnAccount(name, { health: h, ...(typeof h.fable === 'boolean' && !r.skipped ? { probe: { fable: h.fable, at: h.at, error: h.fable ? '' : h.error } } : {}) });
      // one credit checker: a credit or usage-limit answer is handed to account-switch (it reads the text itself, marks
      // the limit record for the model the message names, and nothing when it is not a limit); the sweep benches nothing
      if (!r.skipped && h.credits === false) { try { const seen = SW.limitSeen({ account: name, text: `${r.out || ''}\n${r.error || ''}`, by: 'health-sweep' }, env); logLine({ event: 'health-limit', account: name, kind: seen.kind, marked: seen.marked, model: seen.model, until: seen.limit?.until || '' }); } catch (e) { logLine({ event: 'health-limit-failed', account: name, error: str(e.message, 200) }); } }
      out.push({ name, kind: row?.kind === 'api' || /^api/.test(str(row?.role, 20)) ? 'api' : 'subscription', ...h });
      writeFileSync(files().healthLock, `${process.pid}\n`);
    }
    const sum = P.healthSummary(out);
    const rec = { $axf: SCHEMA_HEALTH, startedAt, at: nowIso(), by: str(by, 80), line: sum.line, problems: sum.problems, accounts: out };
    writeJson(files().health, rec);
    logLine({ event: 'health', line: sum.line, problems: sum.problems });
    return { ran: true, ...rec };
  } finally { try { rmSync(files().healthLock, { force: true }); } catch { /* gone */ } }
}

// ------------------------------------------------------------------ CLI

// pipeline2.mjs uses these (bound here: it is imported by this file, so it can't import them at load time)
P2F.bindPipeline({ pipeDir, slotsNow, accountsRead, loadSettings, ensureWorktree, pipelineLock, seesAccounts, askSplitter, mainHold: startHold, mainHoldWhy: startHoldWhy });

async function main(argv) {
  const json = argv.includes('--json'); const args = argv.filter((a) => a !== '--json' && a !== '--expect-fail');
  const flag = (n, d = '') => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
  const has = (n) => args.includes(`--${n}`);
  const out = (o, text) => console.log(json ? JSON.stringify(o) : text);
  const [cmd = 'status', ...rest] = args;
  const by = flag('by', process.env.AXF_ACTOR || 'cli');
  if (cmd === 'status') {
    const s = status();
    const line = (r) => `  ${r.id.padEnd(40)} ${r.priority.padEnd(7)} ${String(r.steps.done).padStart(2)}/${r.steps.total} · next ${r.nextModel || '—'}${r.pipeline?.account ? ` · ${r.pipeline.account}` : ''}${r.needsSplit ? ' · needs split' : ''}${r.pipeline?.note ? ` · ${r.pipeline.note}` : ''}`;
    return out(s, [
      `Pipeline · ${s.at} · slots ${s.slots.used}/${s.slots.cap} (${s.slots.free} free)${s.slots.hard ? ` · builds at once ${s.slots.hard.live ?? '?'}/${s.slots.hard.max}` : ''}${s.slots.unavailable ? ' (no slots store here)' : ''}`,
      `Accounts: ${s.accounts.map((a) => `${a.name}${a.kind === 'api' ? ' [API]' : ''} ${a.fable ? 'Fable' : 'Opus'} ${a.running}/${a.parallel}${a.kind === 'api' ? (a.api?.usable ? '' : ` (${a.api?.why})`) : a.usable ? '' : ` (${a.why})`}`).join(' · ') || 'none'}`,
      `API overflow: ${s.settings.apiOverflow ? 'on' : 'off'}`,
      `Pending (${s.table.pending.length})`, ...s.table.pending.map(line),
      `Queue (${s.table.queued.length})`, ...s.table.queued.map(line),
      `Building (${s.table.building.length})`, ...s.table.building.map(line),
      s.plan.launches.length ? `Next tick starts: ${s.plan.launches.map((l) => `${l.id} on ${l.account} (${l.model})`).join(', ')}` : 'Next tick starts nothing.',
      ...s.plan.waits.map((w) => `  waits: ${w.id}: ${w.why}`),
      `Archive ${s.tabs.archive.length} · Deleted ${s.tabs.deleted.length} (kept forever)`,
      s.plan.idle ? `IDLE: ${s.plan.idle.reason}` : '',
    ].filter(Boolean).join('\n'));
  }
  if (cmd === 'auth-waits') {   // builds held on a Claude login failure (also in status → state.authWaits)
    const w = loadAuthWaits();
    return out({ ok: true, authWaits: w }, Object.entries(w).map(([id, x]) => `${id} · ${x.account} · ${x.requeued ? `re-queued ${x.requeuedAt}` : `held since ${x.at}`} · ${x.error}`).join('\n') || 'no build is held on a login failure');
  }
  if (cmd === 'queue') { const b = queue(rest[0], { by }); return out({ ok: true, id: b.id, status: b.status, pipeline: b.pipeline, ...(b.say ? { say: b.say } : {}) }, b.say || `${b.id} → Queue (by ${by})`); }
  if (BP.BUILD_ACTIONS.includes(cmd)) {
    const ids = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--by', '--why'].includes(rest[i - 1])));
    const r = buildAction(cmd, ids, { by, why: flag('why') });
    if (!r.done.length) throw Object.assign(new Error(r.refused.map((x) => x.error).join('; ')), { code: 2 });
    const one = r.done.length === 1 ? { id: r.done[0].id, status: r.done[0].status } : {};
    return out({ ok: true, ...one, ...r }, [...r.done.map((d) => `${d.id} → ${BP.TAB_LABEL[d.tab] || d.status}${cmd === 'hold' ? ' (on hold)' : ''}`), ...r.refused.map((x) => `refused ${x.id}: ${x.error}`)].join('\n'));
  }
  if (cmd === 'fill' && (rest[0] ?? 'status') === 'status') { const f = fillStatus({ build: rest[1] ?? '' }); return out(f, fillLines(f)); }
  if (cmd === 'fill' && rest[0] === 'run') { const r = fillRun({ by }); return out(r, r.ran ? `ran a round: ${r.launched.length} build(s), ${r.fill.launched.length} parallel step(s) started${r.fill.autoQueued.length ? `, auto-queued ${r.fill.autoQueued.join(', ')}` : ''}` : r.note); }
  if (cmd === 'fill' && rest[0] === 'set') {
    // fill set maxParallelPerBuild=2 autoQueuePending=true: through the console's route, which owns the owner rules
    const body = Object.fromEntries(rest.slice(1).filter((a) => a.includes('=')).map((a) => { const [k, v] = a.split('='); return [k, v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) ? Number(v) : v]; }));
    if (!Object.keys(body).length) throw Object.assign(new Error('usage: fill set maxParallelPerBuild=<1-12> autoQueuePending=true|false'), { code: 2 });
    const r = makeConsole()('POST', '/api/plugins/build-orchestrator/pipeline/fill/settings', body); // axf-plugin:build-orchestrator
    if (!r) throw new Error('the console did not answer (the fill settings change through its API: Settings → Plugins → Build orchestrator)');
    if (r.ok === false || r.detail) throw Object.assign(new Error(str(r.detail || r.error || 'refused', 300)), { code: 2 });
    return out({ ok: true, ...r }, (r.changed ?? []).map((c) => `${c.key}: ${c.from} → ${c.to}`).join('\n') || 'nothing changed');
  }
  if (cmd === 'fill' && rest[0] === 'deps') {
    // fill deps <build> <step> <s1,s2 | none | sequential>   (none = independent: [])
    const raw = rest[3] ?? ''; const deps = raw === 'sequential' ? null : raw === 'none' || raw === '[]' ? [] : raw.startsWith('[') ? JSON.parse(raw) : raw;
    const r = setStepDeps(rest[1], rest[2], deps, { by });
    return out(r, `${r.id} ${r.step}: ${r.explicit === null ? 'sequential' : r.dependsOn.length ? `after ${r.dependsOn.join(', ')}` : 'independent'}${r.parallel ? ' (may run in parallel)' : ''}`);
  }
  if (cmd === 'step-brief') { // step-brief <build> <step>: the brief of a step-scoped launch (claude-headless.sh --step)
    const store = loadStore(); const b = storeCore.findBuild(store, rest[0]);
    if (!b) throw Object.assign(new Error(`no build "${rest[0]}"`), { code: 2 });
    const text = stepBriefFor(b, rest[1], rulesOf(store), { account: flag('account'), model: flag('model') });
    return out({ ok: true, id: b.id, step: rest[1], brief: text }, text);
  }
  if (cmd === 'split') {
    if (has('request')) { const b = setPipeline(rest[0], { splitRequested: nowIso() }, { note: `Split asked for by ${by}.`, by, action: 'pipeline:split-request' }); return out({ ok: true, id: b.id, requested: b.pipeline.splitRequested }, `${b.id}: split on the next tick`); }
    const r = splitBuild(rest[0], { provider: flag('provider'), by }); return out({ ok: true, ...r }, `${r.id}: ${r.note}`);
  }
  if (cmd === 'rejected') { const l = rejectedList(); return out({ ok: true, rejected: l }, l.map((r) => `${r.key}  ${r.reason}  ${str(r.at, 16)}  ${r.title || ''}\n    ${r.line}`).join('\n') || 'Nothing is rejected.'); }
  if (cmd === 'unreject') {
    // a person only: AXF_APPROVER is set by the console server after it checked the click is Brett's own signed-in session
    const who = str(process.env.AXF_APPROVER, 80).trim();
    if (!rest[0]) throw Object.assign(new Error('unreject <build id | rejected ref>'), { code: 2 });
    if (!who) throw Object.assign(new Error('un-reject is Brett\'s own decision, from his signed-in console session: a session, an agent or the console token cannot do it'), { code: 3 });
    const r = await unrejectBuild(rest[0], { by: who });
    return out({ ok: true, ...r }, `${r.id || rest[0]}: un-rejected by ${who}${r.to ? ` (back to ${r.to})` : ''}${r.made ? ` (new plan and build ID ${r.made.id})` : ''}`);
  }
  if (cmd === 'request') {
    const df = flag('detail-file'); const detail = df ? readFileSync(df, 'utf8') : flag('detail');
    const b = request({ id: flag('id'), title: flag('title'), detail, said: flag('said'), priority: flag('priority'), route: flag('route') === 'auto' ? '' : flag('route'), queue: has('queue'), by, source: flag('source') });
    return out({ ok: true, id: b.id, status: b.status, build: { id: b.id, title: b.title, status: b.status } }, `${b.id} filed${b.status === 'queued' ? ' and queued: the dispatcher starts it' : ' in Pending'}`);
  }
  if (cmd === 'aliases') { const r = assignAliases({ apply: has('apply'), all: has('all'), by }); return out({ ok: true, applied: has('apply'), aliases: r }, r.map((x) => `${x.id} → ${x.alias}`).join('\n') || 'every build id is a valid build name'); }
  if (cmd === 'land-alias') { const r = landAlias(rest[0], { by }); return out({ ok: true, ...r }, `${r.id} → ${r.alias}${r.dir ? `\nfolder ${r.dir}` : ''}${r.branch ? `\nbranch ${r.branch}` : ''}\n${r.note}`); }
  // done-means-merged@1: what is stuck, and the hand's Retry (the banner, the Attempts tab, REST / MCP / voice reach the same)
  if (cmd === 'attempts') {
    const b = readBuild(rest[0] || ''); if (!b) throw Object.assign(new Error(`no build "${rest[0] || ''}"`), { code: 2 });
    const v = attemptsView(b);
    return out({ ok: true, id: b.id, status: b.status, ...v }, [`${b.id}: ${b.status}${v.failure ? ` · fixing ${v.failure.kind}${v.failure.step ? ` on ${v.failure.step}` : ''}: ${v.failure.why}` : ''}${v.escalation ? ` · escalated: ${v.escalation.why}` : ''}`,
      ...v.attempts.map((a) => `  ${String(a.n).padStart(2)} ${a.kind.padEnd(15)} ${(a.strategy + (a.fixStrategy ? `:${a.fixStrategy}` : '')).padEnd(18)} ${(a.model || '-').padEnd(5)} ${(a.account || a.source).padEnd(12)} ${a.result.padEnd(8)} ${a.startedAt} ${a.note.slice(0, 80)}`),
      v.next ? `  next: ${v.next.strategy}${v.next.fixStrategy ? `:${v.next.fixStrategy}` : ''}${v.next.model ? ` on ${v.next.model}` : ''}${v.next.notBefore ? ` not before ${v.next.notBefore}` : ''}` : '',
      v.landed ? `  landed: merged ${v.landed.mergedAt || '-'} sha ${v.landed.sha || '-'} CI ${v.landed.ci} verify ${v.landed.verifiedAt ? `${v.landed.verifyHow} ${v.landed.verifiedAt}` : 'not yet'}` : ''].filter(Boolean).join('\n'));
  }
  if (cmd === 'escalated') { const e = escalated(); return out({ ok: true, escalated: e }, e.map((x) => `${x.id}: ${x.kind} since ${x.since} after ${x.attempts} attempt(s): ${x.why}`).join('\n') || 'nothing escalated'); }
  if (cmd === 'retry') {
    if (!rest[0] || rest[0].startsWith('--')) throw Object.assign(new Error('retry <build> [strategy] [--why "…"]'), { code: 2 });
    const st = rest[1] && !rest[1].startsWith('--') ? rest[1] : flag('strategy');
    const r = retryBuild(rest[0], { strategy: st, by, why: flag('why') });
    return out({ ok: true, ...r }, `${r.id}: ${r.status}${r.strategy ? ` (${r.strategy})` : ''}${r.launch ? ` · ${r.launch.action}${r.launch.account ? ` on ${r.launch.account}` : ''}${r.launch.why ? `: ${r.launch.why}` : ''}` : ' · the next tick relaunches it'}`);
  }
  // launch-retry / land-clash bounce / step-dedupe: the same calls as REST, MCP and voice (pipeline-requeue, pipeline-dedupe)
  if (cmd === 'launch-state') {
    const b = readBuild(rest[0] || ''); if (!b) throw Object.assign(new Error(`launch-state <build>: no build "${rest[0] || ''}"`), { code: 2 });
    const v = launchState(b);
    return out({ ok: true, ...v }, `${v.id}: ${v.status} · run ${v.runs} · launch retries ${v.retries}${v.gaveUp ? ' (gave up)' : ''}${v.lastLaunchError ? ` · last launch error: ${v.lastLaunchError}` : ''}${v.retryAt ? ` · next try ${v.retryAt}` : ''}${v.bounce ? ` · bounced ${v.bounce.count}× (${v.bounce.step}): ${v.bounceReason}` : ''}`);
  }
  if (cmd === 'launch-crashed') { // builds that stopped retrying after launch crashes (the systems check item)
    const rows = loadStore().builds.filter((b) => !b.deleted && b.pipeline?.launchRetry?.gaveUp && !['archived', ...SETTLED].includes(b.status)).map(launchState);
    if (has('requeue')) { const done = rows.map((r) => requeueLaunch(r.id, { by })); return out({ ok: true, requeued: done }, done.map((x) => `${x.id}: queued`).join('\n') || 'nothing to requeue'); }
    return out({ ok: true, crashed: rows }, rows.map((r) => `${r.id}: ${r.retries} launch crashes · ${r.lastLaunchError}`).join('\n') || 'no build is stuck crashing at launch');
  }
  if (cmd === 'requeue-launch') {
    if (!rest[0] || rest[0].startsWith('--')) throw Object.assign(new Error('requeue-launch <build>'), { code: 2 });
    const r = requeueLaunch(rest[0], { by }); return out({ ok: true, ...r }, `${r.id}: back in the Queue, launch retries reset`);
  }
  if (cmd === 'clash-bounce') {
    if (!rest[0] || rest[0].startsWith('--')) throw Object.assign(new Error('clash-bounce <build> [--files a,b] [--head sha]'), { code: 2 });
    const b = readBuild(rest[0]); if (!b) throw Object.assign(new Error(`no build "${rest[0]}"`), { code: 2 });
    const given = flag('files') ? flag('files').split(',').map((x) => x.trim()).filter(Boolean) : null;
    const c = given ? { files: given, head: flag('head') || '', clash: true } : clashOf(b);
    if (!c.clash) return out({ ok: true, id: b.id, bounced: null, clash: false }, `${b.id}: merges clean with main, nothing to bounce`);
    const r = bounceClash(b.id, { files: c.files, head: flag('head') || c.head, why: flag('why') || `merging main in conflicts in ${c.files.join(', ')}`, by });
    return out({ ok: true, id: b.id, bounced: r, files: c.files, head: c.head }, r ? `${b.id}: ${r.step} added (${str(r.text, 140)}); back in the Queue` : `${b.id}: not bounced (steps still open, or this clash already has its step)`);
  }
  if (cmd === 'dedupe-steps') {
    const S = await import('../../../../framework/cli/builds-store.mjs');
    const ids = rest.filter((a, i) => !a.startsWith('--') && !['--by', '--why'].includes(rest[i - 1]));
    const r = S.dedupeStepsNow({ apply: has('apply'), ids, by });
    return out({ ok: true, ...r }, `${r.apply ? 'deduped' : 'dry run (--apply writes)'}: ${r.builds.length} build(s), ${r.total.before} → ${r.total.after} steps`);
  }
  if (cmd === 'retry-all') { const done = escalated().map((x) => retryBuild(x.id, { by, why: flag('why') || 'Retry from the systems check' })); return out({ ok: true, retried: done }, done.map((x) => `${x.id}: ${x.status}`).join('\n') || 'nothing escalated'); }
  if (cmd === 'show') { const b = readBuild(rest[0]); if (!b) throw Object.assign(new Error(`no build "${rest[0]}"`), { code: 2 }); const r = row(b); return out({ ok: true, build: r }, `${r.id} ${r.status} ${r.steps.done}/${r.steps.total}${r.pipeline?.account ? ` on ${r.pipeline.account}` : ''}`); }
  if (cmd === 'route') { const b = setRoute(rest[0], rest[1], { by }); return out({ ok: true, id: b.id, route: b.pipeline?.route || 'auto' }, `${b.id}: route ${b.pipeline?.route || 'auto'}`); }
  if (cmd === 'intake') { const r = intake(); return out({ ok: true, ...r }, [`split: ${r.split.map((x) => `${x.id} (${x.provider}, ${x.steps})`).join(', ') || 'nothing'}`, `queued: ${r.queued.join(', ') || 'nothing'}`, ...r.skipped.map((x) => `skipped ${x.id}: ${x.error}`)].join('\n')); }
  if (cmd === 'requeue-stuck') {
    const r = requeueStuck({ apply: has('apply'), by });
    return out({ ok: true, ...r }, r.found.length ? [...r.found.map((f) => `${r.apply ? (r.moved.includes(f.id) ? 'requeued' : 'left') : 'would requeue'} ${f.id}: ${f.why}, next ${f.next || '?'}`), r.apply ? '' : '(dry run: --apply moves them)'].filter(Boolean).join('\n') : 'no Pending build is parked after a finished phase');
  }
  if (cmd === 'exit-record') {
    const a = exitArgsOf(args);
    const r = recordExit(a.id, a);
    return out(r, `${r.id}${r.step ? `/${r.step}` : ''}: ${r.recorded ? `recorded ${r.status}` : r.already ? `already recorded (${r.status || 'nothing to end'})` : r.refused ? 'not recorded' : 'nothing to record'}${r.why ? `: ${r.why}` : ''}`);
  }
  if (cmd === 'exit-post') {
    const a = exitArgsOf(args);
    let r; try { r = postExit(a.id, a); } catch (e) { r = { ok: true, id: a.id, step: a.step, status: '', did: [], errors: [{ part: 'post', error: str(e?.message, 300) }] }; }
    return out(r, `${r.id}${r.step ? `/${r.step}` : ''}: post ${r.did.join(', ') || 'nothing to do'}${r.errors.length ? ` · failed (the recorded result stands): ${r.errors.map((e) => `${e.part}: ${e.error}`).join('; ')}` : ''}${r.why ? ` · ${r.why}` : ''}`);
  }
  if (cmd === 'exit') {
    // a Pipeline 2.0 step: record (one store write), then post, with no dispatcher lock held and no pass run here. A
    // record that can't be written is spooled for the next tick and never fails the step.
    { const a = exitArgsOf(args);
      let p2 = !!a.step; let known = false;
      try { const b = readBuild(a.id); if (b) { known = true; p2 = b.flow === P2.FLOW; } else p2 = false; } catch { /* the store can't be read: a step exit is spooled below */ }
      if (p2) {
        let rec = null; let spooled = '';
        try { rec = recordExit(a.id, a); }
        catch (e) {
          if (e?.code === 2 && known) throw e;
          try { spooled = spoolExit(a); } catch { spooled = ''; }
          logLine({ event: 'exit-record-failed', build: a.id, step: a.step, error: str(e?.message, 300), spooled });
          if (!spooled) throw e;
          return out({ ok: true, id: a.id, step: a.step, recorded: false, spooled, why: str(e?.message, 300) }, `${a.id}/${a.step}: not recorded now (${str(e?.message, 200)}): spooled for the next tick (${spooled})`);
        }
        let post; try { post = postExit(a.id, { ...a, rev: rec.rev }); } catch (e) { post = { did: [], errors: [{ part: 'post', error: str(e?.message, 300) }] }; }
        return out({ ok: true, id: rec.id, ended: null, step: rec, post, tick: null, why: `${rec.id}/${rec.step}: ${rec.status}` }, `${rec.id}/${rec.step}: ${rec.recorded ? `recorded ${rec.status}` : rec.refused ? `not recorded (${rec.why})` : `already recorded (${rec.status || 'nothing to end'})`} · post ${post.did.join(', ') || 'nothing to do'}${post.errors.length ? ` · post failed (the result stands): ${post.errors.map((e) => `${e.part}: ${e.error}`).join('; ')}` : ''}`);
      }
    }
    // a builds@1 run: the dispatcher's lock first: re-exec under flock (the cron tick's lock) unless already inside it or no flock here
    const lock = pipelineLock();
    if (process.env.AXF_PIPELINE_LOCKED !== '1' && spawnSync('flock', ['-V'], { encoding: 'utf8' }).status === 0) {
      try { mkdirSync(dirname(lock), { recursive: true }); } catch { /* flock reports it */ }
      // a step's exit must be recorded: the call is detached, so it waits out a long tick instead of giving up after two
      // minutes (Nov 23 2026: a clean exit was lost that way and the finished step was failed as "session gone")
      const r = spawnSync('flock', ['-w', flag('wait', '900'), lock, process.execPath, fileURLToPath(import.meta.url), ...argv], { stdio: 'inherit', env: { ...process.env, AXF_PIPELINE_LOCKED: '1' } });
      process.exitCode = r.status ?? 1; return undefined;
    }
    const r = onExit(rest[0], { session: flag('session'), exit: Number(flag('exit', '0')), kind: flag('kind'), phase: flag('phase'), step: flag('step'), hit: flag('hit'), account: flag('account') });
    const e = r.ended;
    return out(r, !e ? `${r.id}: ${r.why}` : [`${r.id}: ${e.outcome} → ${e.status}${e.reason ? ` (${e.reason})` : ''}${e.phase ? `, phase ${e.phase}` : ''}${e.next ? `, next ${e.next}` : ''}`,
      r.tick ? (r.tick.error ? `tick failed: ${r.tick.error}` : `tick: launched ${r.tick.launched.map((l) => `${l.id} on ${l.account} (${l.model})`).join(', ') || 'nothing'}${r.tick.waits.map((w) => ` · ${w.id} waits: ${w.why}`).join('')}`) : ''].filter(Boolean).join('\n'));
  }
  if (cmd === 'tick') {
    // tick() ingests the spooled step exits first and returns them as `exits`
    const r = tick(); const exits = r.exits ?? [];
    return out(r, [`tick ${r.at}`, exits.length ? `spooled exits: ${exits.map((x) => `${x.id ?? x.file}${x.step ? `/${x.step}` : ''} ${x.rejected ? 'rejected' : x.deferred ? 'deferred' : x.recorded ? x.status : 'already recorded'}`).join(', ')}` : '', `split ${r.intake.split.length} · ended ${r.ended.map((e) => `${e.id} ${e.outcome}`).join(', ') || 'none'} · launched ${r.launched.map((l) => `${l.id} on ${l.account} (${l.model})`).join(', ') || 'none'}${r.failed.length ? ` · launch failed ${r.failed.map((f) => `${f.id}: ${f.error}`).join('; ')}` : ''}`,
      r.mainHold ? `${r.mainHold.line}${r.mainHold.builds.length ? ` · not started: ${r.mainHold.builds.join(', ')}` : ''}${r.mainHold.reason ? ` · ${r.mainHold.reason}` : ''}` : '',
      ...r.aside.map((a) => `  ${a.id} ${a.line}`),
      ...r.plan.waits.filter((w) => !w.mainHold).map((w) => `  waits: ${w.id}: ${w.why}`), r.idle ? `IDLE since ${r.idle.since}: ${r.idle.reason}` : '', r.selfCheck ? `self-check: ${r.selfCheck.line}` : ''].filter(Boolean).join('\n'));
  }
  if (cmd === 'selfcheck') {
    const reason = flag('reason', 'on demand');
    if (has('request')) { const r = requestSelfCheck({ by, reason }); return out({ ok: true, ran: false, requested: r.at, last: loadState().selfCheck ?? null }, `self-check asked for: the next tick runs it (last: ${loadState().selfCheck?.line || 'none yet'})`); }
    const r = selfCheck({ reason, by });
    if (!r.ran) return out({ ok: true, ...r, last: loadState().selfCheck ?? null }, r.why);
    return out({ ok: true, ...r }, [`self-check ${r.at}: ${r.line}`, ...r.fixes.map((f) => `  fixed: ${f}`), ...r.findings.map((f) => `  ${f.name.padEnd(16)} ${f.kind.padEnd(12)} ${f.state.padEnd(8)} ${f.running}/${f.parallel} · ${f.note}`), r.notified ? '  (AmberX told)' : ''].filter(Boolean).join('\n'));
  }
  if (cmd === 'accounts') { const a = accountsNow(rowsByStatus(OPEN_STATUSES)); return out({ ok: true, accounts: a }, a.map((x) => `${x.name.padEnd(16)} ${x.role.padEnd(11)} ${x.fable ? 'Fable' : 'Opus '} (${x.fableFrom}) · ${x.running}/${x.parallel}${x.usable ? '' : ` · ${x.why}`}`).join('\n') || 'no accounts'); }
  if (cmd === 'account') {
    const patch = {};
    if (has('fable')) patch.fable = flag('fable') === 'auto' ? undefined : flag('fable') === 'on';
    // on / off is owned by Claude accounts (claude-workers@1): the pipeline keeps no switch of its own
    if (has('use')) throw Object.assign(new Error(`${rest[0]}: an account is switched on or off in Claude accounts, not here (node deploy/claude-workers.mjs worker on|off ${rest[0]}; an API account: api on|off ${rest[0]})`), { code: 2 });
    let building;
    if (has('parallel')) { // sessions per account is one stored key: this account's cap in claude-workers@1 (perAccount.<name>.building)
      if (!BP.accountName(rest[0])) throw Object.assign(new Error(`not an account name: ${rest[0]}`), { code: 2 });
      building = Math.max(1, Math.min(20, Number(flag('parallel')) || 1));
      editWorkersConfig((c) => { c.perAccount[rest[0]] = { ...(c.perAccount[rest[0]] ?? {}), building }; });
      patch.parallel = undefined; // the old copy, if this account still had one
    }
    const r = saveOwnAccount(rest[0], patch); return out({ ok: true, name: rest[0], record: r, ...(building ? { building } : {}) }, `${rest[0]}: ${JSON.stringify(r)}${building ? ` · ${building} sessions at once` : ''}`);
  }
  if (cmd === 'health') {
    if (has('request')) { const r = requestHealth({ by }); return out({ ok: true, ran: false, requested: r.at, last: loadHealth() }, `health sweep asked for: the next tick starts it (last: ${loadHealth()?.line || 'none yet'})`); }
    const r = health({ by });
    if (!r.ran) return out({ ok: true, ...r, last: loadHealth() }, r.why);
    return out({ ok: true, ...r }, [`health ${r.at}: ${r.line}`, ...r.accounts.map((a) => `  ${a.name.padEnd(16)} sign-in ${a.signedIn == null ? '?' : a.signedIn ? 'yes' : 'NO'} · credits ${a.credits == null ? '?' : a.credits ? 'yes' : 'NO'} · Fable ${a.fable == null ? '?' : a.fable ? 'yes' : 'NO'}${a.error ? ` · ${a.error}` : ''}`)].join('\n'));
  }
  if (cmd === 'tab') {
    const t = rest[0]; if (!BP.TABS.includes(t)) throw Object.assign(new Error(`tab is one of ${BP.TABS.join(', ')}`), { code: 2 });
    const rows = status().tabs[t];
    return out({ ok: true, tab: t, rows }, [`${BP.TAB_LABEL[t]} (${rows.length})`, ...rows.map((r) => `  ${r.id.padEnd(40)} ${r.status.padEnd(9)} ${r.steps.done}/${r.steps.total}${r.pipeline?.planned ? ` · planned ${r.pipeline.planned.model} on ${r.pipeline.planned.account || '—'}` : ''}${r.pipeline?.account ? ` · took ${r.pipeline.account}` : ''}`)].join('\n'));
  }
  if (cmd === 'probe') { const r = probe(rest[0]); return out({ ok: true, name: rest[0], probe: r }, `${rest[0]}: Fable ${r.fable ? 'yes' : 'no'}${r.error ? ` (${r.error})` : ''}`); }
  if (cmd === 'settings') { const s = loadSettings(); return out({ ok: true, settings: s }, Object.entries(s).filter(([k]) => k !== '$axf').map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join('\n')); }
  if (cmd === 'set') {
    const patch = {}; for (const a of rest) { const i = a.indexOf('='); if (i < 1) throw Object.assign(new Error('usage: set key=value …'), { code: 2 }); const v = a.slice(i + 1); patch[a.slice(0, i)] = v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) ? Number(v) : v.includes(',') ? v.split(',') : v; }
    const s = saveSettings(patch); return out({ ok: true, settings: s }, 'saved');
  }
  throw Object.assign(new Error('usage: pipeline.mjs status | queue <id> [--by who] | unqueue|hold|release|archive|unarchive|delete|restore <id…> [--why w] | split <id> [--request] [--provider claude|rules] | intake | tick | requeue-stuck [--apply] | exit <id> [--session s] [--exit n] [--kind phase-done|crash|stopped] [--phase p] | accounts | account <name> [--fable on|off|auto] [--parallel n] [--use on|off] | probe <name> | health [--request] | tab <name> | selfcheck [--request] [--reason r] | settings | set k=v… | request --title T [--detail D] [--queue] [--route api|subscription] | route <id> api|subscription|auto | attempts <id> | escalated | retry <id> [strategy] [--why w] | retry-all [--json] | launch-state <id> | launch-crashed [--requeue] | requeue-launch <id> | clash-bounce <id> [--files a,b] [--head sha] | dedupe-steps [--apply] [id…]'), { code: 2 });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error(`pipeline: ${e.message}`);
    process.exit(e.code === 2 ? 2 : 1);
  });
}
