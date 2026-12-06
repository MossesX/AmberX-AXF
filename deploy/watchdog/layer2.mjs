#!/usr/bin/env node
/**
 * Pipeline 2.0 watchdog, layer 2 (pipeline-watchdog@2): its own cron, its own code, every minute. Layer 1 (the
 * orchestrator tick) does the normal work; this pass finds what did not move and fixes it with no human:
 *
 *   stuck status (past its time budget)   → re-run the transition (the orchestrator tick for that build), then failed
 *   `building` step with no tmux session   → failed, then relaunched as attempt N+1 (through `ready`)
 *   `building` step whose log hit a limit  → (the launcher did not switch it) account-switch@1: switchJob, same model,
 *                                          the step fails as a limit pinned to the new account, or waits; else the
 *                                          old path: account marked out (deploy/account-switch.mjs limitSeen), session killed,
 *                                            failed, relaunched on another account with usage left as attempt N+1
 *   hung `building` step (over budget, silent log) → session killed, failed, relaunched
 *   failed build / step                    → retried forward at the status it failed in, attempt N+1
 *   attempts used up                       → stays failed, ONE alert to Brett (the only page from this layer)
 *   build whose step branches are all in origin/main → landed, with the merging PR (the rule "keep landed":
 *                                            framework/cli/watchdog-keep-landed.mjs)
 *   the line (LINE_PASS, every pass)       → every open build is read and the active place itself is checked: a
 *                                            failed, dead or stale build in it is an issue (a failed one steps aside),
 *                                            and so is every build stuck waiting behind it; each one alerts Brett
 *                                            once, the first time it is seen (the alert hub keeps the key)
 *
 * The decisions are deploy/watchdog/core.mjs (pure). Every action is a note on the build in the builds store
 * (`by: watchdog`) and a line in <dir>/actions.jsonl. The pass writes <dir>/heartbeat.json for layer 3.
 *
 *   node deploy/watchdog/layer2.mjs scan [--json]          dry run: every issue and the planned action, nothing changes
 *   node deploy/watchdog/layer2.mjs run [--json]           one pass (the cron line runs this)
 *   node deploy/watchdog/layer2.mjs status [--json]        last pass, its age, recent actions
 *   node deploy/watchdog/layer2.mjs settings [--json] · set key=value…
 *
 * <dir> = AXF_WATCHDOG2_DIR, else <pipeline dir>/watchdog2 (the hub data store's pipeline folder, else ~/.axf/pipeline).
 * Layer 1 command: AXF_WATCHDOG2_TICK (default DEFAULT_TICK: the build orchestrator's `orchestrator.mjs tick`),
 * run with `--build <id>` appended for a nudge. Tests: AXF_WATCHDOG2_PROBES (JSON map "<build>/<step>" → probe),
 * AXF_WATCHDOG2_ACCOUNTS (JSON list of { name, usable, left }), AXF_WATCHDOG2_DRY_EXEC=1 (no tmux kill, no tick, no
 * markLimit: logged only), AXF_WATCHDOG_NOTIFY_LOG (alerts to a file), AXF_WATCHDOG2_STORE (a plain JSON store file).
 */
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './core.mjs';
import { LOCK_FILE, release as releaseBuildLock } from '../../framework/cli/build-lock.mjs';

const SELF = fileURLToPath(import.meta.url);
export const REPO = resolve(dirname(SELF), '../..');

export function pipeDir(env = process.env) {
  if (env.AXF_PIPELINE_DIR) return env.AXF_PIPELINE_DIR;
  const hub = join(env.AXHUB_PROJECTS_DIR || '/projects', 'amberx-axf', '_data');
  return existsSync(hub) ? join(hub, 'pipeline') : join(homedir(), '.axf', 'pipeline');
}
export const dirOf = (env = process.env) => env.AXF_WATCHDOG2_DIR || join(pipeDir(env), 'watchdog2');
export const files = (env = process.env) => { const d = dirOf(env); return { dir: d, heartbeat: join(d, 'heartbeat.json'), memory: join(d, 'memory.json'), settings: join(d, 'settings.json'), actions: join(d, 'actions.jsonl') }; };
export const worktreesRoot = (env = process.env) => env.AXF_PIPELINE_WORKTREES || '/root/axf-builds';
// layer 1's command; the marked line goes with the build-orchestrator plugin (then a nudge has nothing to run)
let orchTickCmd = '';
orchTickCmd = 'node apps/console-web/plugins/build-orchestrator/orchestrator.mjs tick'; // axf-plugin:build-orchestrator
export const DEFAULT_TICK = orchTickCmd;
/** The hand retry of a given-up build (the orchestrator's CLI, next to its tick): the one way on once the attempts are used up. */
export const retryCommand = (build) => (DEFAULT_TICK ? `${DEFAULT_TICK.replace(/ tick$/, '')} retry ${build}` : '');
/**
 * The line pass (every open build and the active place itself; a failed holder steps aside, each issue alerts once).
 * The marked line goes with the build-orchestrator plugin: then there is no line to watch.
 */
let linePass = '';
linePass = '../../apps/console-web/plugins/build-orchestrator/pipeline-watchdog.mjs'; // axf-plugin:build-orchestrator
export const LINE_PASS = linePass;
const NO_LINE = Object.freeze({ scanned: 0, byStatus: {}, holder: null, issues: [], actions: [] });
/** Run it: `dry` = the scan only (nothing written, nothing sent). A pass that throws is an action line, never a stopped watchdog. */
export async function linePassRun({ env = process.env, api, now = Date.now(), settings, probes, prevOpen = null, dry: scanOnly = false } = {}) {
  if (!LINE_PASS) return NO_LINE;
  try { return await (await import(LINE_PASS)).pass({ env, api, now, settings, probes, prevOpen, dry: scanOnly }); }
  catch (e) { return { ...NO_LINE, actions: [{ action: 'line-pass-failed', note: `Watchdog: the line pass failed: ${String(e?.message || e).slice(0, 300)}` }] }; }
}
/** The lander's statuses are nudged with one lander tick for that build (deploy/lander/run.mjs, under its own lock). */
export const DEFAULT_LANDER_TICK = 'node deploy/lander/run.mjs tick';

export const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
export function writeJson(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, f); } // axf-data: not data (the watchdog's host-local heartbeat, memory and settings; build state goes through the builds store)
export function logAction(env, a) { const f = files(env).actions; mkdirSync(dirname(f), { recursive: true }); appendFileSync(f, `${JSON.stringify({ at: new Date().toISOString(), by: C.BY, ...a })}\n`); } // axf-data: not data (the watchdog's host-local action log)

export const loadSettings = (env = process.env) => C.normSettings(readJson(files(env).settings, {}) ?? {});
export function saveSettings(patch, env = process.env) { const f = files(env).settings; const cur = readJson(f, {}) ?? {}; const next = { ...cur, ...patch }; writeJson(f, next); return C.normSettings(next); }

function tail(file, bytes = 16384) {
  try {
    const st = statSync(file); const n = Math.min(bytes, st.size); const buf = Buffer.alloc(n);
    const fd = openSync(file, 'r'); try { readSync(fd, buf, 0, n, st.size - n); } finally { closeSync(fd); }
    return { text: buf.toString('utf8'), ageMin: (Date.now() - st.mtimeMs) / 60000 };
  } catch { return null; }
}
export function tmuxHas(name) {
  if (!name) return null;
  const r = spawnSync('tmux', ['has-session', '-t', `=${name}`], { encoding: 'utf8', timeout: 10000 });
  if (r.error) return null; // no tmux here: unknown, never "dead"
  return r.status === 0;
}

/** Where a step runs: the step's own fields first (tmux, worktree, log), then the build-id naming the launcher uses. */
export function placeOf(b, s, env = process.env) {
  // the dispatcher names a step <build>--<step> (pipeline2.mjs stepName): worktree, branch claude/<name>, tmux axf-<name>[--agent]
  const name = s.worktree || (s.branch ? String(s.branch).replace(/^claude\//, '') : '') || `${b.id}--${s.id}`;
  const wt = name.startsWith('/') ? name : join(worktreesRoot(env), name);
  const base = wt.split('/').pop();
  // pipeline-2@1 keeps the tmux session name in `tmux` (`session` is the builds@1 same/new field); without it the
  // session is found by its prefix (guessed: never a reason on its own to call the step dead)
  return { session: s.tmux || '', prefix: `axf-${base}`, worktree: wt, log: s.log || join(wt, `${base}.log`), jsonl: join(wt, `${base}.jsonl`) };
}
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** tmux sessions named <prefix>, <prefix>--<agent>, either with the launcher's -HHMMSS suffix; null without tmux. */
export function tmuxByPrefix(prefix) {
  const r = spawnSync('tmux', ['ls', '-F', '#S'], { encoding: 'utf8', timeout: 10000 });
  if (r.error) return null;
  if (r.status !== 0) return /no server running|error connecting/.test(r.stderr || '') ? [] : null;
  const re = new RegExp(`^${escRe(prefix)}(--[A-Za-z0-9._:-]+?)?(-\\d{6})?$`);
  return r.stdout.split('\n').filter((n) => re.test(n));
}

/** How a session that is gone ended, from the launcher's events file: { exit, kind } or null (no session-end line). */
export function endedOf(session, env = process.env) {
  if (!session) return null;
  try {
    const t = spawnSync('tail', ['-n', '4000', join(env.AXF_HEADLESS_DIR || '/var/tmp/axf-headless', 'events.jsonl')], { encoding: 'utf8', timeout: 10000 }).stdout || '';
    const line = t.split('\n').filter((l) => l.includes(`"session":"${session}"`) && l.includes('session-end')).pop();
    if (!line) return null;
    const e = JSON.parse(line);
    return { exit: Number(e.exit) || 0, kind: String(e.kind || '').slice(0, 20) };
  } catch { return null; }
}

/** What is alive for every `building` step: tmux, the log tail (limit text), how long the log has been silent. */
export function probe(store, env = process.env) {
  if (env.AXF_WATCHDOG2_PROBES) return JSON.parse(env.AXF_WATCHDOG2_PROBES);
  const out = {};
  for (const b of store.builds ?? []) for (const s of b.steps ?? []) {
    if (s.status !== 'building') continue;
    const p = placeOf(b, s, env);
    const log = tail(p.log); const js = tail(p.jsonl, 8192);
    const ages = [log?.ageMin, js?.ageMin].filter((x) => x != null);
    let session = p.session; let tmux = session ? tmuxHas(session) : null;
    if (!session) { const found = tmuxByPrefix(p.prefix); if (found?.length) { session = found[0]; tmux = true; } else if (found) { session = p.prefix; tmux = false; } }
    out[`${b.id}/${s.id}`] = { session, tmux, logTail: `${log?.text ?? ''}\n${js?.text ?? ''}`, logAgeMin: ages.length ? Math.min(...ages) : null, ...(tmux === false ? { ended: endedOf(session, env) } : {}) };
  }
  return out;
}

/** Claude accounts a relaunch may use: subscription logins that take jobs and are not out; fewest running jobs first. */
export async function accounts(env = process.env) {
  if (env.AXF_WATCHDOG2_ACCOUNTS) return JSON.parse(env.AXF_WATCHDOG2_ACCOUNTS);
  try {
    const { status } = await import('../claude-workers.mjs');
    return status(env).accounts.map((a) => ({ name: a.name, usable: a.kind === 'subscription' && !!a.takesJobs && !a.limited, left: Math.max(0.01, 1 - (a.running?.length ?? 0) * 0.1) }));
  } catch { return []; }
}

const dry = (env) => env.AXF_WATCHDOG2_DRY_EXEC === '1';
function sh(cmd, env, timeout = 300000) {
  if (dry(env)) return { ok: true, dry: true, cmd };
  const r = spawnSync('bash', ['-c', cmd], { cwd: REPO, env: { ...env, AXF_ACTOR: C.BY }, encoding: 'utf8', timeout });
  return { ok: r.status === 0, code: r.status, out: String(r.stdout || '').slice(-400), err: String(r.stderr || r.error?.message || '').slice(-400) };
}
export function nudge(build, env = process.env, { lander = false } = {}) {
  if (lander) return sh(`${env.AXF_WATCHDOG2_LANDER_TICK || DEFAULT_LANDER_TICK} --only ${JSON.stringify(build)}`, env, 600000);
  const tick = env.AXF_WATCHDOG2_TICK || DEFAULT_TICK;
  if (!tick) return { ok: false, code: 'no-orchestrator', out: '', err: 'no orchestrator tick here (the build orchestrator plugin is not installed)' };
  return sh(`${tick} --build ${JSON.stringify(build)}`, env, 600000);
}
const acting0 = (decisions) => decisions.some(({ d }) => ['fail-dead', 'fail-limit', 'complete'].includes(d.action));
/** Remove the build lock a step's ended session left in its worktree (framework/cli/build-lock.mjs). */
function releaseLock(store, issue, env) {
  if (dry(env)) return;
  const b = (store?.builds ?? []).find((x) => x.id === issue.build); const s = (b?.steps ?? []).find((x) => x.id === issue.step);
  if (!b || !s) return;
  const p = placeOf(b, s, env);
  try { if (existsSync(join(p.worktree, LOCK_FILE))) releaseBuildLock(`${b.id}--${s.id}`, { dir: p.worktree }); } catch { /* the lock expires by itself */ }
}
function kill(session, env) { if (!session || dry(env)) return; spawnSync('tmux', ['kill-session', '-t', `=${session}`], { timeout: 10000 }); }
async function outAccount(name, text, env) {
  if (!name || dry(env)) return;
  // the one credit checker (account-switch.mjs limitSeen): the watchdog saw the limit in the step's log itself
  try { const { limitSeen } = await import('../account-switch.mjs'); limitSeen({ account: name, text, why: 'usage-limit', by: 'watchdog' }, env); } catch { /* the relaunch still excludes it (tried) */ }
}

/** The account-switch@1 records (accounts/switches). AXF_WATCHDOG2_SWITCHES = a JSON list (tests). */
export async function switchRecords(env = process.env) {
  if (env.AXF_WATCHDOG2_SWITCHES) return JSON.parse(env.AXF_WATCHDOG2_SWITCHES);
  try { return (await import('../account-switch.mjs')).readSwitches(env); } catch { return []; }
}

/**
 * The account-limit rule (account-switch@1): a step the launcher did not switch (its session killed mid-run, or gone)
 * gets the same switch the launcher makes: the next account with the job's SAME model, the limit recorded, the switch
 * record written (by: watchdog). → { to } | { wait } | null (no switch could run: the old mark-out path).
 */
export async function switchLimit(issue, env = process.env, now = Date.now()) {
  if (dry(env) && !env.AXF_WATCHDOG2_SWITCH_LIVE) return null;
  try {
    const SW = await import('../account-switch.mjs');
    const model = (await import('../../framework/core/account-switch.mjs')).normModel(issue.model || 'opus') || 'opus';
    const r = SW.switchJob({ job: issue.session || `${issue.build}--${issue.step}`, jobKind: 'build-step', build: issue.build, step: issue.step, from: issue.account, model, text: issue.logTail || issue.evidence || '', by: 'watchdog', session: issue.session || '' }, env, now);
    return r.to ? { to: r.to, model, record: r.record } : { wait: r.wait, model, record: r.record };
  } catch { return null; }
}

/** The retry pass (account-switch@1): deploy/account-switch.mjs resumeWaiting, one action line per resumed job. */
export async function retryWaiting(env = process.env, now = Date.now()) {
  let SW;
  try { SW = await import('../account-switch.mjs'); } catch { return []; }
  return SW.resumeWaiting(env, now, { dry: dry(env) }).map((x) => ({ ...x, note: `Watchdog: ${x.note}` }));
}

/** One alert to the console (axf.notify@1 pushes it to Brett's phone). Only give-ups use it. */
export function sendAlert(alert, env = process.env) {
  if (env.AXF_WATCHDOG_NOTIFY_LOG) { appendFileSync(env.AXF_WATCHDOG_NOTIFY_LOG, `${JSON.stringify(alert)}\n`); return true; } // axf-data: not data (test sink for alerts)
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  if (name === 'off') return false;
  const cmd = `curl -s -m 20 -X POST -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${env.AXF_CONSOLE_PORT || 7090}/api/alerts"`;
  const r = spawnSync('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: JSON.stringify(alert), encoding: 'utf8', timeout: 30000 });
  return !r.error && r.status === 0;
}

/**
 * The builds store: framework/cli/builds-store.mjs (Postgres on axf-data in cutover mode). AXF_WATCHDOG2_STORE=<file>
 * = a plain JSON file read and written as is (tests, and checking the pass before the store knows the 2.0 statuses).
 */
async function storeApi(env = process.env) {
  const f = env.AXF_WATCHDOG2_STORE;
  if (!f) return import('../../framework/cli/builds-store.mjs');
  return { loadStore: () => readJson(f, { builds: [] }), withStore: (fn) => { const s = readJson(f, { builds: [] }); const r = fn(s); writeJson(f, r?.builds ? r : s); return r; } };
}

/** Issues + decisions, nothing changed. */
export async function scan({ env = process.env, store = null, now = Date.now(), withLine = false } = {}) {
  const S = loadSettings(env);
  const st = store ?? (await storeApi(env)).loadStore();
  const probes = probe(st, env);
  const accts = await accounts(env);
  const memory = readJson(files(env).memory, {}) ?? {};
  const switches = await switchRecords(env);
  const issues = C.findIssues(st, { probes, now, settings: S, switches });
  const decisions = issues.map((i) => ({ issue: i, d: C.plan(i, { memory, settings: S, now, accounts: accts, store: st }) }));
  const line = withLine ? await linePassRun({ env, api: { loadStore: () => st }, now, settings: S, probes, dry: true }) : null;
  return { settings: S, issues, decisions, probes, memory, ...(line ? { line } : {}) };
}

/** One pass: apply every decision (one store write for all of them), run the side effects, beat the heartbeat. */
export async function run({ env = process.env, now = Date.now() } = {}) {
  const f = files(env);
  const started = new Date().toISOString();
  const S = loadSettings(env);
  if (!S.enabled) { writeJson(f.heartbeat, { $axf: C.SCHEMA, at: started, ok: true, off: true }); return { off: true, actions: [] }; }
  const api = await storeApi(env);
  const { issues, decisions, memory, probes } = await scan({ env, now });
  const st0 = acting0(decisions) ? api.loadStore() : null;
  const acting = decisions.filter((x) => x.d.action !== 'wait');
  const actions = [];
  // side effects that must happen before the status change: the account out, the dead or hung session gone
  for (const { issue, d } of acting) {
    if (d.action === 'fail-limit') {
      // account-switch@1: the launcher's switch, made here; the step fails as a limit (no attempt charged) pinned to
      // the new account, or parked waiting for one. No switch could run: the account is marked out the old way
      const sw = issue.session && C.NEVER_TOUCH_SESSION.test(issue.session) ? null : await switchLimit(issue, env, now);
      if (sw?.to) { d.switchTo = sw.to; d.why = `${issue.account || 'its account'} hit its usage limit`; actions.push({ build: issue.build, step: issue.step, action: 'account-switch', note: `Watchdog: step ${issue.step} of ${issue.build}: ${issue.account || 'its account'} hit its limit and the launcher did not switch: moved to ${sw.to}, same model (${sw.model}).` }); }
      else if (sw?.wait) { d.why = `${issue.account || 'its account'} hit its usage limit`; actions.push({ build: issue.build, step: issue.step, action: 'account-wait', note: `Watchdog: step ${issue.step} of ${issue.build} waits for an account with ${sw.model} (${sw.wait.reason}).` }); }
      else await outAccount(issue.account, issue.evidence, env);
      kill(probes[`${issue.build}/${issue.step}`]?.session, env);
    }
    if (d.action === 'fail-dead' && d.kill) kill(probes[`${issue.build}/${issue.step}`]?.session, env);
    // the session is gone for good: its build lock goes with it, or the relaunch is refused as "already has a live
    // session" for as long as the lock's last heartbeat stays fresh
    if (['fail-dead', 'fail-limit', 'complete'].includes(d.action) && issue.step) releaseLock(st0, issue, env);
  }
  const writes = acting.filter(({ d }) => d.action !== 'nudge');
  if (writes.length) {
    try {
      const planned = [];
      const w = api.withStore((store) => {
        planned.length = 0; // the store may run this again on a conflict: only the last run counts
        for (const { issue, d } of writes) { const note = C.applyDecision(store, issue, d, { now }); if (note) planned.push({ build: issue.build, step: issue.step || '', kind: issue.kind, action: d.action, note }); }
        return store;
      }, { by: C.BY, action: 'watchdog-heal', note: `${writes.length} fix(es)` });
      // a fix the store's guard refused was not kept (nothing of it, for that build): logged as refused, never as done
      const refused = new Set((w?.flowRefused ?? []).map((x) => x.id));
      for (const a of planned) actions.push(refused.has(a.build) ? { ...a, action: 'store-refused', note: `Watchdog: the store refused its fix for ${a.build}${a.step ? ` / ${a.step}` : ''} (${a.action}); nothing was changed.` } : a);
    } catch (e) { actions.push({ action: 'store-write-failed', note: String(e.message || e).slice(0, 300) }); }
  }
  // account-switch@1: the retry pass for jobs waiting for an account (resumed jobs go out on the next pass / tick)
  try { actions.push(...await retryWaiting(env, now)); } catch (e) { actions.push({ action: 'retry-waiting-failed', note: String(e?.message || e).slice(0, 300) }); }
  // re-run stuck transitions (layer 1 for that build), each one note on the build
  const nudged = [];
  for (const { issue, d } of acting.filter(({ d }) => d.action === 'nudge')) {
    const r = nudge(issue.build, env, { lander: d.lander === true });
    const note = `Watchdog: ${issue.step ? `step ${issue.step}` : 'build'} stuck at ${issue.status} (${issue.minutes} min past budget): re-ran the transition (${d.n})${r.ok ? '' : `, the tick exited ${r.code}`}.`;
    nudged.push({ build: issue.build, note });
    actions.push({ build: issue.build, step: issue.step || '', kind: issue.kind, action: 'nudge', note, ok: r.ok });
  }
  if (nudged.length) {
    try {
      api.withStore((store) => { const at = new Date(now).toISOString(); for (const n of nudged) { const b = store.builds.find((x) => x.id === n.build); if (b) b.notes = [...(b.notes ?? []), { text: n.note, at, by: C.BY }]; } return store; }, { by: C.BY, action: 'watchdog-nudge' });
    } catch { /* the action log keeps it */ }
  }
  // the one page: attempts used up
  for (const a of actions.filter((x) => x.action === 'give-up')) {
    sendAlert({ source: C.BY, key: `watchdog:gave-up:${a.build}:${a.step}`, severity: 'error', title: `Watchdog could not heal ${a.build}${a.step ? ` / ${a.step}` : ''}`, body: `${a.note}\nIt stays failed until you retry it: the attempts are used up and the status contract refuses every other move.\nFix: read the build's notes for why it failed, then ${retryCommand(a.build) ? `\`${retryCommand(a.build)}\` (or Retry in the console)` : 'retry it'}: the build and its failed steps start again with fresh attempt counts. \`node deploy/watchdog/layer2.mjs scan\` shows what the watchdog sees.`, link: 'view:build-orchestrator', meta: { build: a.build, step: a.step || '' } }, env); // the alerts API takes http(s)://, view: and settings: links only and refuses the alert otherwise
  }
  // the watchers watch each other: a layer-3 heartbeat older than 10 min restarts its timer
  const l3 = readJson(join(f.dir, 'l3-heartbeat.json'), null);
  const l3Age = l3 ? (now - Date.parse(l3.at)) / 60000 : null;
  if (l3 && l3Age > 10 && !dry(env)) {
    const r = spawnSync('systemctl', ['restart', 'axf-watchdog-l3.timer'], { encoding: 'utf8', timeout: 30000 });
    actions.push({ action: 'l3-restart', ok: r.status === 0, note: `Watchdog: layer 3 last ran ${Math.round(l3Age)} min ago: restarted its timer${r.status === 0 ? '' : ' (failed)'}.` });
  }
  try { actions.push(...await (await import('../../framework/cli/watchdog-keep-landed.mjs')).pass({ env, api, now, dir: f.dir })); } catch (e) { actions.push({ action: 'keep-landed-failed', note: String(e?.message || e).slice(0, 300) }); } // rule: a build whose step branches are all in main is landed
  // the line: every open build and the active place itself, whatever holds it (the last pass's count tells it whether the hub has anything of its to resolve)
  const prevLine = readJson(f.heartbeat, null)?.line;
  const line = await linePassRun({ env, api, now, settings: S, probes, prevOpen: Number.isInteger(prevLine) ? prevLine : null });
  actions.push(...line.actions);
  for (const a of actions) logAction(env, a);
  writeJson(f.memory, C.nextMemory(memory, issues, decisions.map((x) => x.d), now));
  writeJson(f.heartbeat, { $axf: C.SCHEMA, at: new Date().toISOString(), started, ok: true, pid: process.pid, issues: issues.length + line.issues.length, actions: actions.length, scanned: line.scanned, line: line.issues.length });
  return { issues: [...issues, ...line.issues], actions, scanned: line.scanned, byStatus: line.byStatus, holder: line.holder };
}

export function status(env = process.env, now = Date.now()) {
  const f = files(env);
  const hb = readJson(f.heartbeat, null);
  let recent = [];
  try { recent = readFileSync(f.actions, 'utf8').trim().split('\n').slice(-10).map((l) => JSON.parse(l)); } catch { /* none yet */ }
  const ageMin = hb ? (now - Date.parse(hb.at)) / 60000 : null;
  return { $axf: C.SCHEMA, dir: f.dir, lastPass: hb?.at || '', ageMin: ageMin == null ? null : +ageMin.toFixed(1), stale: ageMin == null || ageMin > 3, settings: loadSettings(env), recent };
}

async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0] || 'status'; const json = argv.includes('--json');
  const out = (v, text) => console.log(json ? JSON.stringify(v, null, 1) : text);
  if (cmd === 'scan') {
    const r = await scan({ withLine: true });
    const lines = [...r.decisions.map(({ issue: i, d }) => `${i.build}${i.step ? `/${i.step}` : ''} ${i.status} ${i.kind} → ${d.action}: ${d.why}`), ...(r.line?.issues ?? []).map((i) => `${i.build} ${i.status} ${i.kind}: ${i.why}`)];
    return out({ scanned: r.line?.scanned ?? 0, holder: r.line?.holder ?? null, issues: [...r.issues, ...(r.line?.issues ?? [])], decisions: r.decisions.map((x) => ({ ...x.issue, ...x.d })) }, `${r.line?.scanned ?? 0} build(s) scanned\n${lines.length ? lines.join('\n') : 'nothing stuck'}`);
  }
  if (cmd === 'run') { const r = await run(); return out(r, r.off ? 'watchdog off' : `${new Date().toISOString()} ${r.scanned} build(s) scanned, ${r.issues.length} issue(s), ${r.actions.length} action(s)${r.actions.map((a) => `\n  ${a.note}`).join('')}`); }
  if (cmd === 'status') { const s = status(); return out(s, `layer 2: last pass ${s.lastPass || 'never'}${s.ageMin != null ? ` (${s.ageMin} min ago)` : ''}${s.stale ? ' STALE' : ''}\n${s.recent.map((a) => `  ${a.at} ${a.note}`).join('\n')}`); }
  if (cmd === 'settings') return out(loadSettings(), JSON.stringify(loadSettings(), null, 1));
  if (cmd === 'set') {
    const patch = {}; for (const kv of argv.slice(1).filter((a) => a.includes('='))) { const [k, v] = kv.split('='); patch[k] = v === 'true' ? true : v === 'false' ? false : Number.isFinite(Number(v)) ? Number(v) : v; }
    return out(saveSettings(patch), JSON.stringify(saveSettings(patch), null, 1));
  }
  console.error('usage: layer2.mjs scan|run|status|settings|set key=value… [--json]'); process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) main().catch((e) => { console.error(`watchdog layer 2: ${e.message || e}`); process.exitCode = 1; });
