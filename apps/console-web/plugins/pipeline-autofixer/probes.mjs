#!/usr/bin/env node
/**
 * Pipeline probes (pipeline-probes@1): how the autofixer session decides what needs fixing. Every probe is a read-only
 * check of one part of the build pipeline; a run prints them ranked, broken and most severe first.
 *
 *   node apps/console-web/plugins/pipeline-autofixer/probes.mjs run [--json] [--only a,b] [--skip a,b]
 *   node apps/console-web/plugins/pipeline-autofixer/probes.mjs one <id> [--json]     re-run one probe
 *   node apps/console-web/plugins/pipeline-autofixer/probes.mjs list [--json]         the registry (id, title, severity)
 *
 * A result: { id, title, ok, severity, evidence, suggestedFix } plus `data` (the facts behind the evidence), `ms` and
 * `at`. severity is critical | high | medium | low: what a failure of this probe costs, so the list is the work order.
 * Exit 0 = every probe passed, 1 = at least one failed, 2 = usage.
 *
 * No writes anywhere: probes read files, ask the CLIs for their status (never an action; agent-slots with --no-sweep),
 * list processes and make GET calls to GitHub. A probe that cannot run (a CLI missing, a timeout) is a failure with
 * the reason as its evidence, never a pass.
 *
 * The registry is open: PROBES is a plain array, `register({ id, title, severity, run })` adds one. `run(ctx)` returns
 * { ok, evidence, suggestedFix?, severity?, data? }; ctx carries the shared readers below (each asked once per run).
 *
 * Environment (all optional): AXF_PROBE_ROOT the checkout whose CLIs are asked (default: this file's repo);
 * AXF_PROBE_DATA the hub data folder (/projects/amberx-axf/_data); AXF_PROBE_TICK_STALE_MIN (5), AXF_PROBE_LOCK_WAIT_SEC
 * (180), AXF_PROBE_QUEUED_MIN (15), AXF_PROBE_BUILDING_MIN (20), AXF_PROBE_BUILT_MIN (30), AXF_PROBE_FAILED_MIN (30),
 * AXF_PROBE_LANDING_MIN (180), AXF_PROBE_SESSION_MIN (10), AXF_PROBE_RECENT_DAYS (3), AXF_PROBE_DISK_GB (10),
 * AXF_PROBE_DISK_PCT (92), AXF_PROBE_MEM_GB (the agent-slots floor, else 2), AXF_PROBE_TIMEOUT_SEC (120);
 * AXF_PROBE_IDLE_TICKS (10: ticks in a row that launched nothing before dispatcher-idle looks for a dead holder),
 * AXF_PROBE_GHOST_MIN (5: how long a building step may have no session), AXF_PROBE_RECOVERY_PERIODS (2: the recovery
 * watchdog's host pass may be this many of its periods old), AXF_PROBE_TICK_LOG (/var/log/axf-orchestrator-tick.log).
 *
 * Nothing dead may hold the line (Dec 4-5 2026: a failed build held the active place and a step said building with no
 * session for a day, 6 slots free, "launched 0" every minute). Three checks see that and none of them fixes it here:
 * dispatcher-idle, stuck-building and recovery-watchdog each name the Watchdog's dead-line stage as the fixer
 * (`data.fixer`), so there is one place that clears a dead holder or a ghost step, with its alert.
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, statSync, statfsSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(process.env.AXF_PROBE_ROOT || join(dirname(SELF), '..', '..', '..', '..'));
const DATA = process.env.AXF_PROBE_DATA || '/projects/amberx-axf/_data';
const num = (name, dflt) => { const v = Number(process.env[name]); return Number.isFinite(v) && v >= 0 && process.env[name] !== '' && process.env[name] != null ? v : dflt; };
const T = {
  tickStaleMin: num('AXF_PROBE_TICK_STALE_MIN', 5),
  lockWaitSec: num('AXF_PROBE_LOCK_WAIT_SEC', 180),
  queuedMin: num('AXF_PROBE_QUEUED_MIN', 15),
  buildingMin: num('AXF_PROBE_BUILDING_MIN', 20),
  builtMin: num('AXF_PROBE_BUILT_MIN', 30),
  failedMin: num('AXF_PROBE_FAILED_MIN', 30),
  landingMin: num('AXF_PROBE_LANDING_MIN', 180),
  sessionMin: num('AXF_PROBE_SESSION_MIN', 10),
  recentDays: num('AXF_PROBE_RECENT_DAYS', 3),
  diskGb: num('AXF_PROBE_DISK_GB', 10),
  diskPct: num('AXF_PROBE_DISK_PCT', 92),
  timeoutSec: num('AXF_PROBE_TIMEOUT_SEC', 120),
  idleTicks: num('AXF_PROBE_IDLE_TICKS', 10),
  ghostMin: num('AXF_PROBE_GHOST_MIN', 5),
  recoveryPeriods: num('AXF_PROBE_RECOVERY_PERIODS', 2),
};
export const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const CLI = {
  store: 'framework/cli/builds-store.mjs',
  live: 'framework/cli/builds-live.mjs',
  slots: 'framework/cli/agent-slots.mjs',
  token: 'framework/cli/github-token.mjs',
  lander: 'deploy/lander/run.mjs',
  orchestrator: 'apps/console-web/plugins/build-orchestrator/orchestrator.mjs', // axf-plugin:build-orchestrator
  landingLine: 'framework/spec/check-landing-line.mjs',
  gateRules: 'framework/spec/check-gate-rules.mjs',
  recovery: 'apps/console-web/plugins/build-orchestrator/watchdog.mjs', // axf-plugin:build-orchestrator
};
const PIPELINE_LOCK = process.env.AXF_PIPELINE_LOCK || '/run/axf-pipeline.lock';
const TICK_LOG = process.env.AXF_PROBE_TICK_LOG || '/var/log/axf-orchestrator-tick.log';

/**
 * The one fixer of a dead holder, a ghost step and a recovery watchdog that stopped passing: the Watchdog's dead-line
 * stage. A failing check names it (suggestedFix and data.fixer) and changes nothing itself.
 */
export const DEAD_LINE_FIXER = Object.freeze({
  stage: 'dead-line', capability: 'watchdog.dead-line',
  cli: 'apps/console-web/plugins/watchdog/watchdog.mjs', // axf-plugin:watchdog
  api: 'POST /api/plugins/watchdog/dead-line/run', // axf-plugin:watchdog
});
const deadLineFix = (rule, what) => `Fixer: the Watchdog's dead-line stage (rule ${rule}): ${what} Do not clear it by hand and do not write a second fix here: run a watchdog pass (\`node ${DEAD_LINE_FIXER.cli} run\`, or ${DEAD_LINE_FIXER.api}) and re-run this probe. Still failing after a pass means the stage itself is broken or switched off (Settings → Plugins → Watchdog, watchdog.deadLine.enabled): fix the stage through the fix cycle, not the symptom.`;
const fixer = (rule) => ({ ...DEAD_LINE_FIXER, rule });

// ---------------------------------------------------------------------------------------------------------- helpers

const clip = (s, n = 600) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const ageMin = (iso, now = Date.now()) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? (now - t) / 60000 : null; };
const mins = (m) => (m == null ? 'unknown age' : m < 90 ? `${Math.round(m)} min` : m < 2880 ? `${(m / 60).toFixed(1)} h` : `${Math.round(m / 1440)} d`);
const list = (items, n = 8) => (items.length > n ? `${items.slice(0, n).join(', ')} +${items.length - n} more` : items.join(', '));
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/** Run a command, never a shell. → { code, out, err, ms, timedOut, missing }. Output is capped; nothing is thrown. */
export function sh(cmd, args = [], { timeoutSec = T.timeoutSec, cwd = ROOT, maxBytes = 8 * 1024 * 1024, env } = {}) {
  return new Promise((done) => {
    const t0 = Date.now(); let out = ''; let err = ''; let timedOut = false; let child;
    const finish = (code, extra = {}) => done({ code, out, err, ms: Date.now() - t0, timedOut, ...extra });
    try { child = spawn(cmd, args, { cwd: existsSync(cwd) ? cwd : undefined, env: env || process.env, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return finish(127, { missing: true, err: String(e?.message || e) }); }
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutSec * 1000);
    child.stdout.on('data', (d) => { if (out.length < maxBytes) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 65536) err += d; });
    child.on('error', (e) => { clearTimeout(timer); finish(127, { missing: e?.code === 'ENOENT', err: String(e?.message || e) }); });
    child.on('close', (code) => { clearTimeout(timer); finish(code ?? (timedOut ? 124 : 1)); });
  });
}
/** One of the repo's node CLIs. → sh() result plus `json` (parsed stdout, or null). */
async function cli(rel, args = [], opts = {}) {
  const file = join(ROOT, rel);
  if (!existsSync(file)) return { code: 127, out: '', err: `${rel} is not in ${ROOT}`, ms: 0, missing: true, json: null };
  const r = await sh(process.execPath, [file, ...args], opts);
  let json = null; try { json = JSON.parse(r.out); } catch { /* not JSON */ }
  return { ...r, json };
}
const cliWhy = (r, what) => (r.missing ? `${what}: ${clip(r.err, 200)}` : r.timedOut ? `${what} did not answer in ${Math.round(r.ms / 1000)} s` : `${what} exited ${r.code}: ${clip(r.err || r.out, 300)}`);
const memo = (fn) => { let p; return () => (p ??= fn()); };

/**
 * The dispatcher's tick lines, oldest first: "tick <iso> · launched N[ · launch failed K] · pipeline 2.0: active <id>,
 * launched M" (or "pipeline 2.0 failed: …"). → [{ at, launched (both counts), active, error }]
 */
export function parseTicks(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const m = /^tick (\S+) · launched (\d+)/.exec(line); if (!m) continue;
    const p2 = /pipeline 2\.0: active (\S+?), launched (\d+)/.exec(line); const bad = /pipeline 2\.0 failed: (.*)$/.exec(line);
    out.push({ at: m[1], launched: Number(m[2]) + (p2 ? Number(p2[2]) : 0), active: p2 && p2[1] !== 'none' ? p2[1] : '', error: bad ? clip(bad[1], 200) : '' });
  }
  return out;
}
/** The ticks at the end of the list that launched nothing: { count, since, active (the build the last tick named) }. */
export function idleRun(ticks) {
  let count = 0;
  for (let i = ticks.length - 1; i >= 0 && ticks[i].launched === 0; i -= 1) count += 1;
  const last = ticks[ticks.length - 1];
  return { count, since: count ? ticks[ticks.length - count].at : '', active: last?.active || '', lastAt: last?.at || '', error: last?.error || '' };
}
/** The end of a file as text (the tick log grows for ever; a probe only needs its last ticks). */
function tailText(file, bytes = 262144) {
  let fd;
  try {
    const size = statSync(file).size; const len = Math.min(size, bytes); const buf = Buffer.alloc(len);
    fd = openSync(file, 'r'); readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } catch { return null; } finally { if (fd !== undefined) { try { closeSync(fd); } catch { /* closed */ } } }
}
const isClaude = (p) => p.comm === 'claude' || /(^|\/)claude(\s|$)/.test(p.args || '');
const cwdOf = (p) => { if (p.cwd !== undefined) return p.cwd || ''; try { return readlinkSync(`/proc/${p.pid}/cwd`); } catch { return ''; } };
/**
 * What runs one step: its tmux session (the one the step recorded, or the dispatcher's axf-<build>--<step>[--<agent>])
 * and its claude processes (named for the step, or working in its worktree). `tm` and `procs` as ctx.tmux / ctx.procs.
 */
export function stepLiveness(build, step, tm, procs) {
  const key = `${build}--${step.id}`; const name = `axf-${key}`;
  const sessions = (tm || []).filter((t) => !t.dead && (t.name === step.tmux || t.name === name || t.name.startsWith(`${name}--`))).map((t) => t.name);
  const named = new RegExp(`(^|[^A-Za-z0-9-])(axf-)?${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`);
  const pids = (procs || []).filter((p) => isClaude(p) && (named.test(p.args || '') || (step.worktree && cwdOf(p) === step.worktree))).map((p) => p.pid);
  return { sessions, pids, live: sessions.length > 0 || pids.length > 0 };
}
/** When the step's current run started building: its last `building` line in the status log, else statusAt. */
const stepStarted = (s) => { const log = (Array.isArray(s.statusLog) ? s.statusLog : []).filter((l) => l?.status === 'building'); return log.length ? log[log.length - 1].at : s.statusAt || ''; };

/** The readers probes share; each runs at most once per context. */
export function makeContext() {
  const ctx = { root: ROOT, data: DATA, now: Date.now(), host: hostname(), thresholds: T };
  ctx.slots = memo(() => cli(CLI.slots, ['status', '--json', '--no-sweep'], { timeoutSec: 30 }));
  ctx.lander = memo(() => cli(CLI.lander, ['status', '--json'], { timeoutSec: 60 }));
  ctx.summary = memo(() => cli(CLI.store, ['summary', '--json'], { timeoutSec: 60 }));
  const pages = new Map();
  ctx.builds = (statuses) => { const k = statuses.join(','); if (!pages.has(k)) pages.set(k, cli(CLI.store, ['query', '--status', k, '--limit', '500', '--json'], { timeoutSec: 60 })); return pages.get(k); };
  /** Every process: [{ pid, ppid, etimes (seconds alive), comm, args }]. */
  ctx.procs = memo(async () => {
    const r = await sh('ps', ['-eo', 'pid=,ppid=,etimes=,comm=,args='], { timeoutSec: 15 });
    return r.out.split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
      .map((m) => ({ pid: +m[1], ppid: +m[2], etimes: +m[3], comm: m[4], args: m[5] }));
  });
  /** tmux sessions: null when there is no tmux server, else [{ name, created (ms), dead, panePid, cmd }]. */
  ctx.tmux = memo(async () => {
    const r = await sh('tmux', ['list-panes', '-a', '-F', '#{session_name}\t#{session_created}\t#{pane_dead}\t#{pane_pid}\t#{pane_current_command}'], { timeoutSec: 15 });
    if (r.missing) return null;
    if (r.code !== 0) return [];
    return r.out.split('\n').filter(Boolean).map((l) => { const [name, created, dead, panePid, cmd] = l.split('\t'); return { name, created: +created * 1000, dead: dead === '1', panePid: +panePid, cmd }; });
  });
  /** The dispatcher's last ticks from its log (parseTicks), or null when the log is not here. */
  ctx.ticks = memo(async () => { const text = tailText(TICK_LOG); return text == null ? null : parseTicks(text); });
  /**
   * Build records with their steps, read from the builds store in a child process (read-only): { ok, why, builds:
   * [{ id, number, status, statusAt, heldAt, aside, steps: [{ id, status, tmux, worktree, statusAt, statusLog }] }] }.
   * A build the store does not have is left out.
   */
  const records = new Map();
  ctx.records = (ids) => {
    const k = [...new Set(ids)].sort().join(',');
    if (!records.has(k)) {
      records.set(k, (async () => {
        const store = join(ROOT, CLI.store);
        if (!existsSync(store)) return { ok: false, why: `${CLI.store} is not in ${ROOT}`, builds: [] };
        const code = `const { readBuild } = await import(${JSON.stringify(pathToFileURL(store).href)}); const out = [];
for (const id of ${JSON.stringify(k ? k.split(',') : [])}) { let b = null; try { b = await readBuild(id); } catch { b = null; } if (!b) continue;
  out.push({ id: b.id, number: b.number || '', status: b.status || '', statusAt: b.statusAt || '', heldAt: b.heldAt || '', aside: b.aside || null,
    steps: (b.steps || []).map((s) => ({ id: s.id, status: s.status || '', tmux: s.tmux || '', worktree: s.worktree || '', statusAt: s.statusAt || '', statusLog: (s.statusLog || []).slice(-6) })) }); }
process.stdout.write(JSON.stringify(out));`;
        const r = await sh(process.execPath, ['--input-type=module', '-e', code], { timeoutSec: 90 });
        let builds = null; try { builds = JSON.parse(r.out); } catch { /* not JSON */ }
        return Array.isArray(builds) ? { ok: true, why: '', builds } : { ok: false, why: cliWhy(r, 'reading the builds store'), builds: [] };
      })());
    }
    return records.get(k);
  };
  /** The build recovery watchdog's own status (watchdogs-status@1): on / off, last pass, each watch's last run. */
  ctx.recovery = memo(() => cli(CLI.recovery, ['status', '--json'], { timeoutSec: 60 }));
  /** GitHub: { token, repo: 'owner/name', why }. The token never leaves this process except to api.github.com. */
  ctx.github = memo(async () => {
    const [tok, remote] = await Promise.all([cli(CLI.token, ['token'], { timeoutSec: 30 }), sh('git', ['-C', ROOT, 'remote', 'get-url', 'origin'], { timeoutSec: 10 })]);
    const repo = (remote.out.trim().match(/github\.com[:/]+([^/\s]+\/[^/\s]+?)(?:\.git)?$/) || [])[1] || process.env.GITHUB_REPOSITORY || '';
    const token = tok.code === 0 ? tok.out.trim() : '';
    return { token, repo, why: token ? '' : cliWhy(tok, 'github-token.mjs token') };
  });
  ctx.gh = async (path) => {
    const g = await ctx.github();
    if (!g.token) return { ok: false, status: 0, why: g.why, body: null };
    try {
      const res = await fetch(`https://api.github.com${path}`, { headers: { authorization: `Bearer ${g.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'axf-pipeline-probes' }, signal: AbortSignal.timeout(20000) });
      const body = await res.json().catch(() => null);
      return { ok: res.ok, status: res.status, why: res.ok ? '' : `GitHub answered ${res.status}${body?.message ? `: ${clip(body.message, 160)}` : ''}`, body, remaining: res.headers.get('x-ratelimit-remaining') };
    } catch (e) { return { ok: false, status: 0, why: `GitHub not reachable: ${clip(e?.message || e, 160)}`, body: null }; }
  };
  return ctx;
}

const pass = (evidence, data) => ({ ok: true, evidence, data });
const fail = (evidence, suggestedFix, extra = {}) => ({ ok: false, evidence, suggestedFix, ...extra });
const rowAge = (b, now) => ageMin(b.statusAt || b.queuedAt || b.updatedAt || b.createdAt, now);
// sweeps re-stamp updatedAt on old rows, so "recent" is when the status was set, else when the build was made
const isRecent = (b, now) => { const a = ageMin(b.statusAt || b.createdAt || b.updatedAt, now); return a != null && a <= T.recentDays * 1440; };
const label = (b, now) => `${b.id}${b.number ? ` (${b.number})` : ''} ${mins(rowAge(b, now))}`;

/** Shared shape of the "builds standing in a status" probes: recent ones decide the severity, old ones are counted. */
function standing(rows, now, { what, fix, severity }) {
  if (!rows.length) return null;
  const recent = rows.filter((b) => isRecent(b, now));
  const shown = (recent.length ? recent : rows).slice().sort((a, b) => (rowAge(a, now) ?? 0) - (rowAge(b, now) ?? 0));
  return fail(`${rows.length} ${what}${recent.length ? `, ${recent.length} from the last ${T.recentDays} d` : `, none from the last ${T.recentDays} d (old rows)`}: ${list(shown.map((b) => label(b, now)))}`, fix,
    { severity: recent.length ? severity : 'low', data: { total: rows.length, recent: recent.map((b) => b.id), builds: rows.slice(0, 100).map((b) => ({ id: b.id, number: b.number, status: b.status, pr: b.pr, statusAt: b.statusAt, updatedAt: b.updatedAt })) } });
}

// --------------------------------------------------------------------------------------------------------- registry

/** The open registry. Order here is only the tie-break of the ranked list. */
export const PROBES = [];
export function register(probe) {
  if (!probe || typeof probe.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(probe.id)) throw new Error('a probe needs an id (lowercase letters, digits, dashes)');
  if (typeof probe.run !== 'function') throw new Error(`probe ${probe.id}: run(ctx) is missing`);
  if (PROBES.some((p) => p.id === probe.id)) throw new Error(`probe ${probe.id} is already registered`);
  PROBES.push({ title: probe.id, severity: 'medium', ...probe, severity: SEVERITIES.includes(probe.severity) ? probe.severity : 'medium' });
  return probe;
}

register({
  id: 'store-verify', title: 'Builds store verifies', severity: 'critical',
  async run() {
    const r = await cli(CLI.store, ['verify', '--json'], { timeoutSec: Math.max(T.timeoutSec, 180) });
    const v = r.json;
    if (!v) return fail(cliWhy(r, 'builds-store.mjs verify'), `Run \`node ${CLI.store} verify\` and \`node ${CLI.store}\` (status); if the store is unreachable check the axf-data container (probe container-axf-data).`);
    if (v.ok) return pass(`${v.total ?? '?'} records checked, journal ok`, { total: v.total });
    const errors = (v.store?.errors || []).map((e) => `${e.path}: ${e.message}`);
    const missing = (v.deps?.missing || []).map((m) => `${m.build}/${m.step} depends on missing ${m.missing}`);
    const cycles = (v.deps?.cycles || []).map((c) => `cycle in ${c.build || JSON.stringify(c)}`);
    const lost = (v.failed || []).length; const journal = v.journal?.ok === false ? `journal: ${(v.journal.failed || []).length} bad part(s)` : '';
    const parts = [...new Set([...missing, ...cycles, ...(missing.length ? [] : errors)])];
    const depsOnly = !lost && !journal && errors.length <= missing.length + cycles.length;
    return fail(`verify failed: ${[lost ? `${lost} record(s) of the old files not in the store` : '', journal, list(parts, 6)].filter(Boolean).join('; ') || clip(r.out, 300)}`,
      depsOnly ? `A step points at a step that does not exist. For each: \`node apps/console-web/plugins/build-orchestrator/pipeline.mjs fill deps <build> <step> <existing steps|none>\`, then \`node ${CLI.store} verify\`.` // axf-plugin:build-orchestrator
        : `Read \`node ${CLI.store} verify\`; put a damaged build back with \`node ${CLI.store} history <id>\` + \`restore <id> <rev>\`; journal trouble: \`node ${CLI.store} journal verify\`.`,
      { severity: depsOnly ? 'medium' : 'critical', data: { errors: v.store?.errors || [], missing: v.deps?.missing || [], cycles: v.deps?.cycles || [], failed: v.failed || [], journal: v.journal } });
  },
});

register({
  id: 'builds-live-outbox', title: 'Builds-live outbox publishes (not stuck or poisoned)', severity: 'high',
  async run() {
    const r = await cli(CLI.live, ['status', '--json'], { timeoutSec: 30 });
    const s = r.json;
    if (!s) return fail(cliWhy(r, 'builds-live.mjs status'), `Run \`node ${CLI.live} status\` on the host and fix what it reports.`);
    // status.error is the last failure's message (cleared on a good publish); status.lastError is only when it happened.
    const failedLast = !!s.lastError && (!s.lastOk || s.lastOk < s.lastError);
    const error = failedLast ? (s.error || `publish failed at ${s.lastError}`) : '';
    const data = { queued: s.queued, due: s.due, stuck: s.stuck, lastPublish: s.lastOk || s.lastPublish || '', lastError: s.lastError || '', error: clip(error, 400), on: s.on };
    if (s.on === false) return pass('builds-live is switched off (AXF_BUILDS_LIVE=0): nothing to publish', data);
    if (s.stuck || s.ok === false) return fail(`outbox stuck: ${s.queued ?? '?'} change(s) queued${s.due ? `, due (${s.due})` : ''}${error ? `; last error: ${clip(error, 240)}` : ''}`,
      `\`node ${CLI.live} flush\` and read the error. A push refused by GitHub: check the token (probe github-token) and branch protection. The same line failing every time is a poisoned entry: find it in the outbox next to the store and repair that build (\`node ${CLI.store} history <id>\`).`, { data });
    if (error && s.queued > 0) return fail(`${s.queued} change(s) queued and the last publish failed: ${clip(error, 240)}`, `\`node ${CLI.live} flush\`; if it fails again read \`node ${CLI.live} status\`.`, { severity: 'medium', data });
    return pass(`${s.queued ?? 0} queued${s.due ? `, due: ${s.due}` : ''}, push ${s.push || '?'} to ${s.remote || 'origin'}/${s.branch || 'main'}`, data);
  },
});

register({
  id: 'dispatcher-tick', title: 'Dispatcher cron ticks (orchestrator tick → pipeline.mjs)', severity: 'critical',
  async run(ctx) {
    const crons = ['/etc/cron.d/axf-orchestrator-tick', '/etc/cron.d/axf-pipeline'].filter((f) => existsSync(f));
    const beatFile = join(DATA, 'pipeline', 'orchestrator-tick.json');
    const beat = readJson(beatFile); const stateAge = ageMin(readJson(join(DATA, 'pipeline', 'state.json'))?.at, ctx.now);
    const age = ageMin(beat?.at, ctx.now);
    const procs = await ctx.procs();
    const ticking = procs.filter((p) => /(orchestrator|pipeline)\.mjs tick\b/.test(p.args) && p.comm === 'node');
    const waiting = procs.filter((p) => p.comm === 'flock' && p.args.includes(PIPELINE_LOCK));
    const data = { crons, lastTick: beat?.at || '', ageMin: age == null ? null : Math.round(age), tickProcesses: ticking.map((p) => ({ pid: p.pid, sec: p.etimes })), lockWaiters: waiting.length, stateAgeMin: stateAge == null ? null : Math.round(stateAge) };
    if (!existsSync('/etc/cron.d')) return fail('no /etc/cron.d here: this is not the VPS host, the dispatcher cannot be judged', 'Run the probes on the VPS host.', { severity: 'low', data });
    if (!crons.length) return fail('no dispatcher cron installed (/etc/cron.d/axf-orchestrator-tick is missing)', 'Reinstall it: `node deploy/watchdog/cron.mjs install` (or `node apps/console-web/plugins/build-orchestrator/install.mjs`) on the host, from /opt/axf.', { data }); // axf-plugin:build-orchestrator
    if (age == null) return fail(`cron is installed but the tick has never written its heartbeat (${beatFile})`, `Run one tick by hand and read the error: \`cd /opt/axf && node ${CLI.orchestrator} tick\`; log: /var/log/axf-orchestrator-tick.log.`, { data });
    if (age > T.tickStaleMin) {
      return fail(`last finished tick ${mins(age)} ago (${beat.at}); ${ticking.length} tick process(es) running, ${waiting.length} process(es) waiting on ${PIPELINE_LOCK}`,
        waiting.length > 1 ? `Ticks are starved of the dispatcher lock: see probe pipeline-lock (who holds ${PIPELINE_LOCK}, the pile of waiters behind it). Clear the holder if it is hung, then watch /var/log/axf-orchestrator-tick.log for a new "tick" line.`
          : `Check cron is running (\`systemctl status cron\`), then run a tick by hand: \`cd /opt/axf && node ${CLI.orchestrator} tick\`; log: /var/log/axf-orchestrator-tick.log.`, { data });
    }
    return pass(`last tick ${mins(age)} ago, cron ${crons.map((c) => c.split('/').pop()).join(' + ')}`, data);
  },
});

register({
  id: 'pipeline-lock', title: 'Dispatcher lock is not jammed', severity: 'high',
  async run(ctx) {
    const procs = await ctx.procs();
    const waiters = procs.filter((p) => p.comm === 'flock' && p.args.includes(PIPELINE_LOCK)).sort((a, b) => b.etimes - a.etimes);
    const what = (p) => `${(p.args.match(/(\w[\w-]*\.mjs)\s+(\w[\w-]*)(?:\s+([\w-]+))?/) || []).slice(1).filter(Boolean).join(' ') || clip(p.args, 60)} (pid ${p.pid}, ${p.etimes} s)`;
    // children of a flock process hold the lock; a flock with no child is still waiting for it
    const holders = procs.filter((p) => waiters.some((w) => w.pid === p.ppid));
    const pending = waiters.filter((w) => !holders.some((h) => h.ppid === w.pid));
    const oldest = pending[0]?.etimes ?? 0;
    const data = { waiting: pending.map((p) => ({ pid: p.pid, sec: p.etimes, args: clip(p.args, 200) })), holders: holders.map((p) => ({ pid: p.pid, sec: p.etimes, args: clip(p.args, 200) })) };
    if (oldest > T.lockWaitSec || pending.length > 5) {
      return fail(`${pending.length} process(es) waiting on ${PIPELINE_LOCK}, the oldest for ${oldest} s: ${list(pending.map(what), 4)}${holders.length ? `; held by ${list(holders.map(what), 2)}` : '; no holder visible'}`,
        `Find what the holder is doing (\`ps -o pid,etimes,args -p <pid>\`, \`tail /var/log/axf-pipeline.log\`). A holder that is hung (no output, minutes old) may be killed: the waiters then drain one at a time. Session ends queued behind it (\`pipeline.mjs exit\`) are safe to let finish; if they pile up every minute the exit path is too slow and that is the bug to fix.`, { data });
    }
    return pass(pending.length ? `${pending.length} waiting, oldest ${oldest} s` : 'nobody waiting', data);
  },
});

// The statuses a build waits in for its turn (the Queue): `queued`, and `split` for a Pipeline 2.0 build. The older
// stuck-queued probe only asks for `queued`, so on Dec 4-5 2026 it answered "0 queued" with a full Pipeline 2.0 Queue.
const QUEUE_STATUSES = ['queued', 'split'];
// a holder in one of these is with the lander (CI, the merge): no session is expected, and lander-stuck judges it
const LANDING_STATUSES = ['build-complete', 'built', 'landing', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main'];
const DEAD_STATUSES = ['failed', 'escalated', 'blocked'];

/**
 * Is the build that holds the active place dead? → { dead, why }. Failed (and not stepped aside) is dead; a build with
 * the lander is not; anything else must have something running for it (a tmux session or a claude process naming it).
 */
function holderState(b, tm, procs, now) {
  if (!b) return { dead: true, why: 'it is not in the builds store' };
  const since = mins(ageMin(b.statusAt, now));
  if (DEAD_STATUSES.includes(b.status)) return b.aside ? { dead: false, why: `${b.status}, stepped aside` } : { dead: true, why: `it has been ${b.status} for ${since}` };
  if (LANDING_STATUSES.includes(b.status)) return { dead: false, why: `it is with the lander (${b.status}, ${since})` };
  const sessions = (tm || []).filter((t) => !t.dead && t.name.includes(b.id));
  const claude = (procs || []).filter((p) => isClaude(p) && (p.args || '').includes(b.id));
  if (sessions.length || claude.length) return { dead: false, why: `it is working (${b.status}, ${sessions.length} session(s), ${claude.length} claude process(es))` };
  if ((ageMin(b.statusAt, now) ?? 1e9) <= T.ghostMin) return { dead: false, why: `it turned ${b.status} ${since} ago` };
  return { dead: true, why: `it is ${b.status}${b.heldAt ? ' and on hold' : ''} with no tmux session and no claude process (${b.status} for ${since})` };
}

register({
  id: 'dispatcher-idle', title: 'Dispatcher launches when slots are free and the Queue has work', severity: 'critical',
  async run(ctx) {
    const [ticks, sl, q] = await Promise.all([ctx.ticks(), ctx.slots(), ctx.builds(QUEUE_STATUSES)]);
    if (ticks == null) return fail(`the dispatcher's tick log (${TICK_LOG}) is not here: launches cannot be judged`, 'Run the probes on the VPS host (AXF_PROBE_TICK_LOG names another log).', { severity: 'low' });
    if (!sl.json) return fail(cliWhy(sl, 'agent-slots.mjs status'), `Run \`node ${CLI.slots} status\` on the host.`);
    if (!q.json) return fail(cliWhy(q, 'builds-store.mjs query'), `Run \`node ${CLI.store} summary\`.`);
    const run = idleRun(ticks);
    const free = Math.min(sl.json.free ?? 0, sl.json.hard?.free ?? Infinity);
    const queue = (q.json.items || []).filter((b) => !b.heldAt);
    const data = { ticks: ticks.length, idleTicks: run.count, idleSince: run.since, lastTick: run.lastAt, active: run.active, free, queue: queue.slice(0, 50).map((b) => b.id), limit: T.idleTicks };
    if (!ticks.length) return pass(`no tick line in ${TICK_LOG} yet`, data);
    const line = `launched 0 for ${run.count} tick(s) in a row${run.since ? ` (since ${run.since})` : ''}, ${free} slot(s) free, ${queue.length} build(s) in the Queue`;
    if (run.count <= T.idleTicks) return pass(`${line}: under the ${T.idleTicks}-tick limit`, data);
    if (free <= 0) return pass(`${line}: every slot is taken`, data);
    if (!queue.length) return pass(`${line}: nothing waits`, data);
    const waiting = list(queue.map((b) => `${b.id}${b.number ? ` (${b.number})` : ''}`), 4);
    if (!run.active) {
      return fail(`${line}, and no build holds the active place: ${waiting} wait(s) for nothing${run.error ? `; the Pipeline 2.0 pass fails: ${run.error}` : ''}`,
        deadLineFix('dead-holder', 'nothing holds the active place, yet the Queue does not move.'), { data: { ...data, fixer: fixer('dead-holder') } });
    }
    const rec = await ctx.records([run.active]);
    if (!rec.ok) return fail(`${line}; the active build ${run.active} could not be read: ${rec.why}`, `Run \`node ${CLI.store} view ${run.active}\`; the store down explains it (probe container-axf-data).`, { data });
    const b = rec.builds.find((x) => x.id === run.active);
    const st = holderState(b, await ctx.tmux(), await ctx.procs(), ctx.now);
    const name = `${run.active}${b?.number ? ` (${b.number})` : ''}`;
    const holder = { id: run.active, number: b?.number || '', status: b?.status || '', statusAt: b?.statusAt || '', held: !!b?.heldAt, dead: st.dead, why: st.why };
    if (!st.dead) return pass(`${line}: they wait their turn behind the active build ${name}: ${st.why}`, { ...data, holder });
    return fail(`${line}: blocked by the active build ${name}: ${st.why}. Waiting behind it: ${waiting}`,
      deadLineFix('dead-holder', `${run.active} must give the active place up (no diff against main: closed as already landed; failed: it steps aside while it is fixed; no session: its step is reset and relaunched).`),
      { data: { ...data, holder, blockedBy: run.active, fixer: fixer('dead-holder') } });
  },
});

register({
  id: 'slots-holders', title: 'Agent slots: every holder is alive', severity: 'high',
  async run(ctx) {
    const r = await ctx.slots(); const s = r.json;
    if (!s) return fail(cliWhy(r, 'agent-slots.mjs status'), `Run \`node ${CLI.slots} status\` on the host; the store is ${join(DATA, 'agent-slots')}/state.json.`); // axf-plugin:agent-slots
    const tm = await ctx.tmux(); const procs = await ctx.procs(); const pids = new Set(procs.map((p) => p.pid)); const names = new Set((tm || []).map((t) => t.name));
    const mine = (s.running || []).filter((e) => !e.host || e.host === ctx.host);
    const dead = mine.filter((e) => (ageMin(e.startedAt, ctx.now) ?? 99) > 2 && !(e.pid && pids.has(e.pid)) && !(e.session && names.has(e.session)));
    const heavyDead = (s.heavy?.items || []).filter((h) => (!h.host || h.host === ctx.host) && h.pid && !pids.has(h.pid));
    const data = { used: s.used, cap: s.cap, free: s.free, hard: s.hard || null, dead: dead.map((e) => ({ id: e.id, name: e.name, build: e.build, pid: e.pid, session: e.session, startedAt: e.startedAt })), heavyDead };
    if (dead.length || heavyDead.length) {
      return fail(`${dead.length} slot(s) held by nothing (no pid, no tmux session): ${list(dead.map((e) => `${e.name} [${e.id}] since ${mins(ageMin(e.startedAt, ctx.now))}`)) || 'none'}${heavyDead.length ? `; ${heavyDead.length} heavy lock(s) with a dead owner` : ''}`,
        `Free them: \`node ${CLI.slots} reap --json\` (the reaper cron should do this every 2 minutes: if it did not, read /var/log/axf-reaper.log and run \`node framework/cli/reaper.mjs run --by autofixer\`).`, { data });
    }
    if (s.hard?.max && s.hard.live != null && s.used > s.hard.live + 1 && mine.length === (s.running || []).length) {
      return fail(`slots book ${s.used} running but only ${s.hard.live} build session(s) really run on the host`, `\`node ${CLI.slots} reap --json\`, then \`node ${CLI.slots} status\`.`, { severity: 'medium', data });
    }
    return pass(`${s.used}/${s.cap} slots used, all holders alive${s.heavy?.used ? `, heavy ${s.heavy.used}/${s.heavy.cap}` : ''}`, data);
  },
});

register({
  id: 'slots-queue', title: 'Agent slots: the queue drains', severity: 'high',
  async run(ctx) {
    const r = await ctx.slots(); const s = r.json;
    if (!s) return fail(cliWhy(r, 'agent-slots.mjs status'), `Run \`node ${CLI.slots} status\` on the host.`);
    const q = (s.queue || []).filter((e) => e.pool !== 'emergency'); const eq = (s.queue || []).filter((e) => e.pool === 'emergency');
    const old = (rows) => rows.filter((e) => (ageMin(e.enqueuedAt, ctx.now) ?? 0) > T.queuedMin);
    const lowMem = s.memory?.availGb != null && s.memory.floorGb > 0 && s.memory.availGb < s.memory.floorGb;
    const data = { queued: s.queued, free: s.free, emergency: s.emergency, memory: s.memory, queue: (s.queue || []).map((e) => ({ id: e.id, name: e.name, build: e.build, pool: e.pool, enqueuedAt: e.enqueuedAt, reason: e.reason })) };
    const stuck = [...(s.free > 0 ? old(q) : []), ...((s.emergency?.free ?? 0) > 0 ? old(eq) : [])];
    if (stuck.length) {
      return fail(`${stuck.length} entr${stuck.length === 1 ? 'y' : 'ies'} waiting over ${T.queuedMin} min with ${s.free} slot(s) free${lowMem ? ` (memory ${s.memory.availGb} GB is under the ${s.memory.floorGb} GB floor)` : ''}: ${list(stuck.map((e) => `${e.name} ${mins(ageMin(e.enqueuedAt, ctx.now))}`))}`,
        lowMem ? 'Memory is under the floor, so nothing starts: see probe memory-floor (free memory or stop a runaway process).'
          : `Each waiter starts itself (\`agent-slots.mjs wait\`); one with no waiting process is an orphan: \`node ${CLI.slots} cancel <id>\`, and the dispatcher re-launches the build. Then \`node ${CLI.slots} fill --json\` shows what would start.`, { data });
    }
    if (!q.length && !eq.length) return pass(`queue empty, ${s.free} of ${s.cap} free`, data);
    return pass(`${s.queued} waiting, ${s.free} free: nothing waited past ${T.queuedMin} min with a free slot`, data);
  },
});

register({
  id: 'lander-timer', title: 'Lander timer axf-lander is alive', severity: 'critical',
  async run(ctx) {
    const [timer, st] = await Promise.all([sh('systemctl', ['show', 'axf-lander.timer', '-p', 'ActiveState,UnitFileState,LoadState', '--no-pager'], { timeoutSec: 15 }), ctx.lander()]);
    const prop = (k) => (timer.out.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1] || '';
    const svc = st.json?.service || {}; const age = ageMin(svc.lastTick, ctx.now);
    const data = { timer: { active: prop('ActiveState'), enabled: prop('UnitFileState'), load: prop('LoadState') }, lastTick: svc.lastTick || '', ageMin: age == null ? null : Math.round(age), result: svc.result || '', error: clip(svc.error, 300), paused: !!svc.paused, pausedBy: svc.pausedBy || '' };
    if (timer.missing) return fail('systemctl is not here: this is not the VPS host, the lander timer cannot be judged', 'Run the probes on the VPS host.', { severity: 'low', data });
    const install = 'Reinstall and start it from /opt/axf: `bash deploy/install-console.sh` installs axf-lander.service + .timer (axf_lander_install); or `systemctl enable --now axf-lander.timer`.';
    if (prop('LoadState') !== 'loaded') return fail('axf-lander.timer is not installed', install, { data });
    if (prop('ActiveState') !== 'active') return fail(`axf-lander.timer is ${prop('ActiveState') || 'not active'} (${prop('UnitFileState') || 'unknown'})`, '`systemctl enable --now axf-lander.timer`, then `systemctl list-timers axf-lander.timer`.', { data });
    if (!st.json) return fail(cliWhy(st, 'lander status'), `Run \`node ${CLI.lander} status\` and read /var/log/axf-lander.log.`, { data });
    if (svc.paused) return fail(`the lander is paused${svc.pausedBy ? ` by ${svc.pausedBy}` : ''}${svc.pausedAt ? ` since ${svc.pausedAt}` : ''}: nothing new lands`, `If nobody meant it to stay paused: \`node ${CLI.lander} resume --by autofixer\`.`, { severity: 'high', data });
    // one landing tick may legitimately run for a long time (TimeoutStartSec 25 min); past that the service is stuck
    if (age == null || age > 30) return fail(`timer is active but the lander's last tick was ${mins(age)} ago`, '`systemctl status axf-lander.service` and `tail -50 /var/log/axf-lander.log`; a hung tick: `systemctl restart axf-lander.service`.', { data });
    if (svc.error) return fail(`last tick ${mins(age)} ago ended with an error: ${clip(svc.error, 240)}`, `\`tail -80 /var/log/axf-lander.log\`; one tick with output: \`node ${CLI.lander} tick --dry-run\`.`, { severity: 'high', data });
    return pass(`timer active, last tick ${mins(age)} ago (${svc.result || 'ok'})`, data);
  },
});

register({
  id: 'lander-stuck', title: 'Lander is not stuck on one build', severity: 'high',
  async run(ctx) {
    const st = await ctx.lander(); const s = st.json;
    if (!s) return fail(cliWhy(st, 'lander status'), `Run \`node ${CLI.lander} status\` and read /var/log/axf-lander.log.`);
    const cfg = readJson(join(ROOT, 'deploy', 'lander', 'config.json')) || {};
    const rows = s.builds || []; const cur = rows.find((b) => b.build === s.current);
    const landing = (b) => !['building', 'pending', 'queued', 'split', 'splitting', 'ready', 'landed'].includes(b.status);
    const slow = rows.filter((b) => landing(b) && !b.failure && (ageMin(b.statusAt, ctx.now) ?? 0) > T.landingMin);
    const stopped = rows.filter((b) => b.status === 'failed' && landing(b) && cfg.maxAttempts && (b.attempt ?? 0) >= cfg.maxAttempts);
    const data = { current: s.current || '', queue: s.queue || [], slow: slow.map((b) => ({ build: b.build, status: b.status, statusAt: b.statusAt, attempt: b.attempt, prs: b.prs })), stopped: stopped.map((b) => ({ build: b.build, attempt: b.attempt, failure: b.failure })) };
    if (slow.length) {
      const b = slow[0];
      return fail(`${b.build} has stood at ${b.status} for ${mins(ageMin(b.statusAt, ctx.now))} (attempt ${b.attempt ?? 1})${slow.length > 1 ? `, and ${slow.length - 1} more` : ''}; everything behind it waits`,
        `\`node ${CLI.lander} show ${b.build}\` says what it waits for. CI never reported: look at the PR's checks. Otherwise \`node ${CLI.lander} retry ${b.build}\`; a build that cannot land must not hold the line: fail it (\`node ${CLI.store} fail ${b.build} --kind landing --why "…"\`) so the next one lands.`, { data });
    }
    if (stopped.length) {
      const b = stopped[0];
      return fail(`${stopped.length} build(s) stopped at the top of the retry ladder (attempt ${b.attempt} of ${cfg.maxAttempts}): ${list(stopped.map((x) => x.build))}; ${b.build}: ${clip(typeof b.failure === 'string' ? b.failure : b.failure?.why || b.failure?.reason || JSON.stringify(b.failure), 200)}`,
        `Fix the failing check on the PR, then re-send: \`node ${CLI.lander} fix <build> --by autofixer\` (a new landing run, attempts start again).`, { data });
    }
    return pass(cur ? `landing ${cur.build} (${cur.status}, ${mins(ageMin(cur.statusAt, ctx.now))})` : `idle, ${(s.queue || []).length} build(s) in its view`, data);
  },
});

const specCheck = (id, title, rel) => register({
  id, title, severity: 'medium',
  async run() {
    const r = await cli(rel, [], { timeoutSec: 90 });
    if (r.code === 0) return pass(clip(r.out.trim().split('\n').pop(), 160) || 'passed');
    return fail(cliWhy(r, rel), `Run \`node ${rel}\` and fix the first failing check (the engine is framework/core/${rel.match(/check-(.+)\.mjs/)[1]}.mjs).`, { data: { exit: r.code, output: clip(r.err || r.out, 2000) } });
  },
});
specCheck('landing-line', 'Landing line contract checks pass', CLI.landingLine);
specCheck('gate-rules', 'Gate rules contract checks pass', CLI.gateRules);

register({
  id: 'stuck-queued', title: 'No build waits in the queue while slots are free', severity: 'high',
  async run(ctx) {
    const [q, sl] = await Promise.all([ctx.builds(['queued']), ctx.slots()]);
    if (!q.json) return fail(cliWhy(q, 'builds-store.mjs query'), `Run \`node ${CLI.store} summary\`.`);
    const free = sl.json?.free ?? null;
    let waiting = (q.json.items || []).filter((b) => !b.heldAt && (rowAge(b, ctx.now) ?? 0) > T.queuedMin);
    // one active build at a time (Pipeline 2.0, Brett Nov 19 2026): while a build holds the active place the dispatcher
    // starts nothing else, so a build it says waits for that is waiting its turn, not stuck (watchdog P1-01). A
    // "Builds at once" wait in the same round counts too when the round launched nothing: the slots it counted were
    // booked by launches the active place then held back. Only the dispatcher's own plan from its last few minutes says so.
    const st = readJson(join(DATA, 'pipeline', 'state.json'));
    const fresh = (ageMin(st?.at, ctx.now) ?? 1e9) <= 10;
    const waits = fresh && Array.isArray(st?.plan?.waits) ? st.plan.waits : [];
    const oneActive = waits.find((w) => /^one active build at a time/.test(String(w.why || '')));
    // the VPS hard build limit is full ("Builds at once reached (6/6 running on the VPS)": every slot runs a session, a
    // fix-ladder relaunch or a lander fix among them): the queue waits for one to end, which is its turn too
    const vpsFull = (w) => { const m = /^Builds at once reached \((\d+)\/(\d+) running on the VPS\)/.exec(String(w.why || '')); return !!m && Number(m[1]) >= Number(m[2]); };
    // every account that may run the build is at its parallel cap ("hulu 5/5: every Fable account is at its parallel
    // cap"): the build waits for one of that account's sessions to end, its turn as well. A count under its cap
    // (a leaked or stale running count) is not a turn and stays stuck.
    const capFull = (w) => {
      const m = /^(.+): every (?:Fable )?account is at its parallel cap/.exec(String(w.why || '')); if (!m) return false;
      const counts = [...m[1].matchAll(/(\d+)\/(\d+)/g)];
      return counts.length > 0 && counts.every((c) => Number(c[1]) >= Number(c[2]));
    };
    // the build account hit its usage limit and is out until its reset ("the one build account hulu is hit its limit
    // until 2026-11-30 05:35"): nothing can start on it before then, so the queue waits its turn. A reset time already
    // past (the account should be back) is not a turn and stays stuck. The time is the host's UTC, minutes only.
    const limitOut = (w) => {
      const m = /hit its (?:weekly )?limit until (\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)/.exec(String(w.why || '')); if (!m) return false;
      const until = Date.parse(`${m[1]}T${m[2]}:00Z`);
      return Number.isFinite(until) && until > ctx.now;
    };
    const full = waits.find(vpsFull) || waits.find(capFull) || waits.find(limitOut);
    const held = new Set(waits.filter((w) => vpsFull(w) || capFull(w) || limitOut(w) || (oneActive && (/^one active build at a time/.test(String(w.why || '')) || (!(st.plan.launches || []).length && /^Builds at once reached/.test(String(w.why || '')))))).map((w) => w.id));
    const turn = waiting.filter((b) => held.has(b.id));
    waiting = waiting.filter((b) => !held.has(b.id));
    if (!waiting.length && turn.length) return pass(`${turn.length} queued build(s) wait their turn: ${clip(String((oneActive || full).why), 160)}`, { queued: (q.json.items || []).map((b) => b.id), free, turn: turn.map((b) => b.id) });
    if (!waiting.length || free === 0) return pass(`${(q.json.items || []).length} queued, ${waiting.length} past ${T.queuedMin} min, ${free ?? '?'} slot(s) free`, { queued: (q.json.items || []).map((b) => b.id), free });
    return standing(waiting, ctx.now, { what: `queued build(s) waiting over ${T.queuedMin} min with ${free ?? '?'} slot(s) free`, severity: 'high',
      fix: 'Ask the dispatcher why: `node apps/console-web/plugins/build-orchestrator/pipeline.mjs fill status <build>` and `… launch-state <build>` (launch crashes, no account for its model, a hold). A dispatcher that is not ticking explains all of them at once: see probe dispatcher-tick.' }); // axf-plugin:build-orchestrator
  },
});

register({
  id: 'stuck-building', title: 'Every building step has a live session', severity: 'high',
  async run(ctx) {
    const q = await ctx.builds(['building', 'running']);
    if (!q.json) return fail(cliWhy(q, 'builds-store.mjs query'), `Run \`node ${CLI.store} summary\`.`);
    const rows = (q.json.items || []).slice(0, 30);
    // This check used to ask about the build as a whole (agent-slots alive <build>): any session of the build, or a
    // dispatcher lock beat, made the build "alive", so a step whose session had ended stayed unseen as long as another
    // step ran, and when it was seen the advice was to wait for the dispatcher, which believes the step is building.
    // Now every step marked building is judged by itself: its tmux session and its claude process, nothing else.
    const [rec, tm, procs, sl] = await Promise.all([ctx.records(rows.map((b) => b.id)), ctx.tmux(), ctx.procs(), ctx.slots()]);
    if (rows.length && !rec.ok) return fail(`the steps of ${rows.length} building build(s) could not be read: ${rec.why}`, `Run \`node ${CLI.store} view <build>\`; the store down explains it (probe container-axf-data).`);
    const byId = new Map(rec.builds.map((b) => [b.id, b]));
    const stepsOf = (b) => (byId.get(b.id)?.steps || []).filter((s) => s.status === 'building');
    const stepped = rows.filter((b) => stepsOf(b).length);
    if (stepped.length && tm === null) return fail('tmux is not here: this is not the VPS host, building steps cannot be judged', 'Run the probes on the VPS host.', { severity: 'low' });
    // a launch still waiting for its slot has no session yet: its place in the agent-slots line is its sign of life
    const queued = (sl.json?.queue || []).filter((e) => !e.state || e.state === 'waiting');
    const waitsForSlot = (b, s) => queued.some((e) => (e.build === b.id && e.step === s.id) || [e.name, e.session, e.id].some((n) => n && (n === s.tmux || n === `${b.id}--${s.id}` || String(n).startsWith(`axf-${b.id}--${s.id}`))));
    const ghosts = []; const steps = [];
    for (const b of stepped) {
      for (const s of stepsOf(b)) {
        const lv = stepLiveness(b.id, s, tm, procs); const age = ageMin(stepStarted(s), ctx.now);
        const fact = { build: b.id, number: b.number || '', step: s.id, session: s.tmux || '', tmux: lv.sessions.length > 0, claude: lv.pids.length > 0, buildingSince: stepStarted(s), held: !!b.heldAt };
        steps.push(fact);
        if (!lv.live && !waitsForSlot(b, s) && (age == null || age > T.ghostMin)) ghosts.push({ ...fact, age });
      }
    }
    // a build marked building / running with no step marked building (an older build, or one between steps) is still
    // judged as a whole, as before
    const whole = rows.filter((b) => !stepsOf(b).length);
    const lives = await Promise.all(whole.map((b) => cli(CLI.slots, ['alive', b.id, '--json'], { timeoutSec: 30 })));
    const dead = []; const facts = [];
    whole.forEach((b, i) => {
      const a = lives[i].json; if (!a) return;
      const seen = ageMin(a.lastSeenAt, ctx.now); const live = a.pid || a.tmux;
      facts.push({ id: b.id, pid: !!a.pid, tmux: !!a.tmux, lastSeenAt: a.lastSeenAt || '', exit: a.exit ?? null, exitKind: a.exitKind || '' });
      if (!live && (seen == null || seen > T.buildingMin) && (rowAge(b, ctx.now) ?? 0) > T.buildingMin) dead.push({ ...b, seen });
    });
    const data = { steps, builds: facts, ghosts: ghosts.map(({ age, ...g }) => ({ ...g, minutes: age == null ? null : Math.round(age) })), dead: dead.map((b) => b.id), graceMin: T.ghostMin };
    if (ghosts.length) {
      return fail(`${ghosts.length} of ${steps.length} building step(s) have no tmux session and no claude process past the ${T.ghostMin} min grace: ${list(ghosts.map((g) => `${g.build}${g.number ? ` (${g.number})` : ''} ${g.step}${g.session ? ` [${g.session}]` : ''} building for ${mins(g.age)}${g.held ? ', build on hold' : ''}`))}${dead.length ? `; and ${dead.length} building build(s) with no session at all: ${list(dead.map((b) => b.id))}` : ''}`,
        deadLineFix('ghost-step', 'each of these steps is reset and its build goes back to the Queue so the dispatcher relaunches it, whatever its time estimate says.'),
        { data: { ...data, fixer: fixer('ghost-step') } });
    }
    if (!dead.length) return pass(`${steps.length} building step(s), each with a tmux session or a claude process (or under ${T.ghostMin} min old)${whole.length ? `; ${whole.length} build(s) without a building step, each live or seen in the last ${T.buildingMin} min` : ''}`, data);
    return fail(`${dead.length} of ${rows.length} building build(s) have no session (no claude process, no tmux) and wrote nothing for over ${T.buildingMin} min: ${list(dead.map((b) => `${b.id} last seen ${b.seen == null ? 'never' : `${mins(b.seen)} ago`}`))}`,
      'The dispatcher should start the next ready step by itself: `node apps/console-web/plugins/build-orchestrator/pipeline.mjs fill status <build>` shows why it does not (failed step blocking the rest, launch crashes: `… launch-state <build>`, then `… requeue-launch <build>`). Not ticking at all: probe dispatcher-tick.', // axf-plugin:build-orchestrator
      { data });
  },
});

register({
  id: 'recovery-watchdog', title: 'Build recovery watchdog passes on the host', severity: 'high',
  async run(ctx) {
    const r = await ctx.recovery(); const s = r.json;
    if (!s || !Array.isArray(s.watches)) return fail(cliWhy(r, 'the recovery watchdog status'), `Run \`node ${CLI.recovery} status\` on the host and read /var/log/axf-build-watchdog.log.`);
    // its cron fires every minute, but a pass only happens when a watch is on: Nov 30 - Dec 5 2026 none was, the
    // heartbeat (lastTick) stayed fresh and nothing looked at the builds. So the pass is judged, never the heartbeat:
    // the newest run of a watch that only the host can do (it needs tmux), against that watch's own period.
    const host = s.watches.filter((w) => w.hostOnly);
    const newest = host.map((w) => w.lastRun).filter(Boolean).sort().pop() || '';
    const periods = (on) => host.filter((w) => !on || w.enabled !== false).map((w) => Number(w.intervalMin)).filter((n) => n > 0);
    const period = Math.min(...(periods(true).length ? periods(true) : periods(false).length ? periods(false) : [1]));
    const limit = T.recoveryPeriods * period; const age = ageMin(newest, ctx.now);
    const off = [...(s.enabled === false ? ['the watchdog'] : []), ...host.filter((w) => w.enabled === false).map((w) => `its ${w.id} watch`)];
    const data = { enabled: s.enabled !== false, lastHostPass: newest, ageMin: age == null ? null : Math.round(age), periodMin: period, limitMin: limit, lastTick: s.lastTick || '', cron: s.cron?.installed ?? null, off, watches: s.watches.map((w) => ({ id: w.id, hostOnly: !!w.hostOnly, enabled: w.enabled !== false, intervalMin: w.intervalMin, lastRun: w.lastRun || '', lastError: w.lastError || '' })) };
    if (!host.length) return fail('the recovery watchdog has no host watch (the one that looks for builds with no live session)', deadLineFix('recovery-pass', 'the pass that resets dead sessions is missing.'), { data: { ...data, fixer: fixer('recovery-pass') } });
    if (age != null && age <= limit && !off.length) return pass(`last host pass ${mins(age)} ago (period ${period} min, limit ${limit} min)`, data);
    const why = [age == null ? 'it has never made a host pass' : age > limit ? `its last host pass was ${mins(age)} ago (${newest}), over ${T.recoveryPeriods} periods of ${period} min` : '',
      off.length ? `switched off: ${off.join(' and ')}` : '', s.cron && s.cron.installed === false ? 'its cron (axf-build-watchdog) is not installed' : '',
      (ageMin(s.lastTick, ctx.now) ?? 1e9) <= 5 && (age == null || age > limit) ? 'its cron still beats, so it runs and does nothing' : ''].filter(Boolean).join('; ');
    return fail(`the build recovery watchdog is not passing: ${why}`,
      deadLineFix('recovery-pass', `the recovery watchdog's pass is turned back on by its installer (\`node deploy/watchdog/cron.mjs install\`; \`node deploy/watchdog/cron.mjs recovery\` says whether it is on).`),
      { data: { ...data, fixer: fixer('recovery-pass') } });
  },
});

register({
  id: 'stuck-built', title: 'Every finished build has a PR', severity: 'medium',
  async run(ctx) {
    const q = await ctx.builds(['build-complete', 'built', 'landing', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main']);
    if (!q.json) return fail(cliWhy(q, 'builds-store.mjs query'), `Run \`node ${CLI.store} summary\`.`);
    const rows = (q.json.items || []).filter((b) => !String(b.pr || '').replace(/\D/g, '') && (rowAge(b, ctx.now) ?? 0) > T.builtMin);
    return standing(rows, ctx.now, { what: `finished build(s) with no PR after ${T.builtMin} min`, severity: 'high',
      fix: `The lander opens the PR on its tick: \`node ${CLI.lander} show <build>\` and \`node ${CLI.lander} queue\` say why it has not (probe lander-timer first). A build with a PR opened by hand: \`node ${CLI.live} link <build> --branch <b> --pr <n>\`. Old rows with nothing to land belong in the archive: \`node apps/console-web/plugins/build-orchestrator/pipeline.mjs archive <id…>\`.` }) // axf-plugin:build-orchestrator
      || pass(`${q.json.total ?? (q.json.items || []).length} finished build(s) waiting to land, each with a PR or under ${T.builtMin} min old`);
  },
});

register({
  id: 'stuck-failed', title: 'No failed build is left without a retry', severity: 'medium',
  async run(ctx) {
    const q = await ctx.builds(['failed', 'fixing', 'escalated', 'blocked']);
    if (!q.json) return fail(cliWhy(q, 'builds-store.mjs query'), `Run \`node ${CLI.store} summary\`.`);
    // a retry touches the build (attempt, status log); a failed row nobody has written to since is waiting for no one
    // a fixing build whose retry-ladder session is up (its tmux session runs) has its retry: it is being worked on
    const tm = await ctx.tmux(); const live = new Set((tm || []).filter((t) => !t.dead).map((t) => t.name));
    const rows = (q.json.items || []).filter((b) => (ageMin(b.updatedAt || b.statusAt, ctx.now) ?? 1e9) > T.failedMin && !(b.status === 'fixing' && b.session && live.has(b.session)));
    return standing(rows, ctx.now, { what: `failed / fixing build(s) untouched for over ${T.failedMin} min`, severity: 'high',
      fix: 'See what failed: `node apps/console-web/plugins/build-orchestrator/pipeline.mjs attempts <id>` and `… escalated`. Retry: `… retry <id>` (or `… retry-all`); a landing failure: `node deploy/lander/run.mjs fix <id> --by autofixer`. Old rows that will never be built belong in the archive: `… archive <id…>`.' }) // axf-plugin:build-orchestrator
      || pass(`${(q.json.items || []).length} failed / fixing build(s), each touched in the last ${T.failedMin} min or with its retry session running`);
  },
});

register({
  id: 'dead-sessions', title: 'No dead tmux / headless sessions', severity: 'medium',
  async run(ctx) {
    const tm = await ctx.tmux();
    if (tm === null) return fail('tmux is not here: this is not the VPS host, sessions cannot be judged', 'Run the probes on the VPS host.', { severity: 'low' });
    const procs = await ctx.procs(); const kids = new Map();
    for (const p of procs) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(p); }
    const tree = (pid, acc = []) => { for (const k of kids.get(pid) || []) { acc.push(k); tree(k.pid, acc); } return acc; };
    const sessions = tm.filter((t) => t.name.startsWith('axf-'));
    const dead = []; const ending = [];
    for (const t of sessions) {
      const below = tree(t.panePid); const old = (ctx.now - t.created) / 60000 > T.sessionMin;
      const claude = below.some((p) => /(^|\/)claude(\s|$)/.test(p.args) || p.comm === 'claude');
      if (t.dead) dead.push({ ...t, why: 'pane is dead' });
      else if (!claude && old) {
        // a session whose claude has exited is ending its run (pipeline.mjs exit, run-end); only one with nothing left to do is dead
        const exiting = below.find((p) => /\.mjs (exit|run-end)\b/.test(p.args));
        if (exiting && exiting.etimes < 1200) ending.push(t.name); else dead.push({ ...t, why: below.length ? `no claude process, only ${list([...new Set(below.map((p) => p.comm))], 4)}` : 'no process under its shell' });
      }
    }
    const sl = (await ctx.slots()).json; const names = new Set(sessions.map((t) => t.name));
    const lost = (sl?.running || []).filter((e) => (!e.host || e.host === ctx.host) && e.session && !names.has(e.session) && (ageMin(e.startedAt, ctx.now) ?? 0) > 2);
    const data = { sessions: sessions.length, ending, dead: dead.map((t) => ({ session: t.name, why: t.why, created: new Date(t.created).toISOString() })), lost: lost.map((e) => ({ slot: e.id, session: e.session, build: e.build })) };
    if (dead.length || lost.length) {
      return fail([dead.length ? `${dead.length} dead session(s): ${list(dead.map((t) => `${t.name} (${t.why}, ${mins((ctx.now - t.created) / 60000)} old)`), 6)}` : '', lost.length ? `${lost.length} slot(s) name a tmux session that is gone: ${list(lost.map((e) => e.session), 6)}` : ''].filter(Boolean).join('; '),
        `The reaper clears these every 2 minutes: \`node framework/cli/reaper.mjs run --by autofixer\` (log /var/log/axf-reaper.log). By hand: \`tmux kill-session -t <name>\` and \`node ${CLI.slots} reap --json\`; the dispatcher re-launches the step.`, { data });
    }
    return pass(`${sessions.length} axf session(s), all working${ending.length ? ` (${ending.length} ending their run)` : ''}`, data);
  },
});

register({
  id: 'ci-main', title: 'CI on main is green', severity: 'critical',
  async run(ctx) {
    const g = await ctx.github();
    if (!g.repo) return fail('the GitHub repo could not be read from the origin remote', `\`git -C ${ROOT} remote get-url origin\` must be a github.com URL.`, { severity: 'medium' });
    const wf = (readJson(join(ROOT, 'deploy', 'lander', 'config.json')) || {}).workflow || '';
    const r = await ctx.gh(`/repos/${g.repo}/actions/${wf ? `workflows/${encodeURIComponent(wf)}/` : ''}runs?branch=main&per_page=30`);
    if (!r.ok) return fail(`CI on main could not be read: ${r.why}`, 'Fix the GitHub token first (probe github-token).', { severity: 'medium' });
    const runs = (r.body?.workflow_runs || []).filter((x) => x.event !== 'pull_request');
    const done = runs.find((x) => x.status === 'completed' && !['skipped', 'cancelled', 'neutral'].includes(x.conclusion));
    const running = runs.filter((x) => x.status !== 'completed').length;
    if (!done) return pass(`no finished ${wf || 'workflow'} run on main in the last ${runs.length} (${running} running)`, { running });
    const data = { workflow: wf, run: done.id, url: done.html_url, conclusion: done.conclusion, sha: done.head_sha, title: clip(done.display_title, 120), at: done.updated_at, running };
    if (done.conclusion === 'success') return pass(`${wf || done.name}: green at ${done.head_sha.slice(0, 9)} (${mins(ageMin(done.updated_at, ctx.now))} ago)${running ? `, ${running} running` : ''}`, data);
    return fail(`${wf || done.name} on main is ${done.conclusion} at ${done.head_sha.slice(0, 9)} "${clip(done.display_title, 80)}" (${mins(ageMin(done.updated_at, ctx.now))} ago): ${done.html_url}`,
      `Read the failing jobs (GET /repos/${g.repo}/actions/runs/${done.id}/jobs, and the open "CI build errors" issue), fix on a branch, land it through the pipeline. Nothing else can land green until main is.`, { data });
  },
});

register({
  id: 'ci-errors-issue', title: "No open 'CI build errors' issue", severity: 'medium',
  async run(ctx) {
    const g = await ctx.github();
    if (!g.repo) return fail('the GitHub repo could not be read from the origin remote', `\`git -C ${ROOT} remote get-url origin\` must be a github.com URL.`);
    const r = await ctx.gh(`/search/issues?q=${encodeURIComponent(`repo:${g.repo} is:issue is:open in:title "CI build errors"`)}&per_page=10`);
    if (!r.ok) return fail(`issues could not be read: ${r.why}`, 'Fix the GitHub token first (probe github-token).');
    const open = (r.body?.items || []).filter((i) => /CI build errors/i.test(i.title));
    if (!open.length) return pass('none open');
    const i = open[0];
    return fail(`#${i.number} "${i.title}" is open, ${i.comments} report(s), last updated ${mins(ageMin(i.updated_at, ctx.now))} ago: ${i.html_url}`,
      `Read the newest comment of #${i.number} (the compiler / test errors CI posted), fix them on a branch and land it. When main is green again (probe ci-main) close the issue.`,
      { severity: (ageMin(i.updated_at, ctx.now) ?? 0) < 1440 ? 'high' : 'low', data: { issues: open.map((x) => ({ number: x.number, url: x.html_url, comments: x.comments, updatedAt: x.updated_at })) } });
  },
});

register({
  id: 'github-token', title: 'GitHub token broker answers', severity: 'critical',
  async run(ctx) {
    const [st, g] = await Promise.all([cli(CLI.token, ['status', '--json'], { timeoutSec: 30 }), ctx.github()]);
    const s = st.json || {}; const source = s.configured ? 'GitHub App installation' : s.legacy?.set ? 'GITHUB_TOKEN (the app is not set up)' : 'none';
    const data = { configured: !!s.configured, legacy: !!s.legacy?.set, files: s.checks?.files || null, user: s.checks?.user?.state || '' };
    const needs = 'This needs Brett only if the app or its key is really gone: Settings → Plugins → GitHub sets the GitHub App up again (or GITHUB_TOKEN in the host environment).';
    if (!g.token) return fail(`the broker gave no token: ${g.why}`, `\`node ${CLI.token} status --live\` says which part is missing. ${needs}`, { data });
    const r = await ctx.gh(g.repo ? `/repos/${g.repo}` : '/rate_limit');
    if (!r.ok) return fail(`the broker's token (${source}) is refused: ${r.why}`, `\`node ${CLI.token} installation --force\` mints a new one when the app is set up. ${needs}`, { data });
    const push = r.body?.permissions ? r.body.permissions.push === true : null;
    if (push === false) return fail(`the token (${source}) can read ${g.repo} but not push to it`, `The lander cannot merge with it. ${needs}`, { data });
    if (s.checks?.files?.ok === false) return fail(`the token works, but the app's files have problems: ${list(s.checks.files.problems || [], 4)}`, `\`node ${CLI.token} status --live\`.`, { severity: 'low', data });
    return pass(`token from ${source} accepted by GitHub${g.repo ? ` for ${g.repo}` : ''}${r.remaining ? `, ${r.remaining} calls left this hour` : ''}`, { ...data, remaining: r.remaining });
  },
});

register({
  id: 'disk-floor', title: 'Disk space above the floor', severity: 'critical',
  async run() {
    const mounts = [...new Set(['/', '/root/axf-builds', '/opt/axf', DATA, '/var/lib/docker'].filter((p) => existsSync(p)))];
    const seen = new Map();
    for (const m of mounts) {
      try { const s = statfsSync(m); const key = `${s.blocks}:${s.bsize}:${s.bfree}`; if (!seen.has(key)) seen.set(key, { path: m, freeGb: +(s.bavail * s.bsize / 2 ** 30).toFixed(1), usedPct: Math.round((1 - s.bavail / s.blocks) * 100), inodesFreePct: s.files ? Math.round((s.ffree / s.files) * 100) : 100 }); } catch { /* not readable */ }
    }
    const disks = [...seen.values()]; const low = disks.filter((d) => d.freeGb < T.diskGb || d.usedPct > T.diskPct || d.inodesFreePct < 5);
    const line = disks.map((d) => `${d.path} ${d.freeGb} GB free (${d.usedPct}% used)`).join(', ');
    if (!disks.length) return fail('no filesystem could be read', 'Run `df -h` on the host.');
    if (low.length) return fail(`under the floor (${T.diskGb} GB free, ${T.diskPct}% used): ${low.map((d) => `${d.path} ${d.freeGb} GB free, ${d.usedPct}% used${d.inodesFreePct < 5 ? `, ${d.inodesFreePct}% inodes free` : ''}`).join(', ')}`,
      'Free space: `docker builder prune -af` and `docker image prune -af`; landed builds\' worktrees in /root/axf-builds (`git -C /opt/axf worktree prune`, remove folders of builds that are landed or archived); old /var/log/axf-*.log; `du -xh / --max-depth=2 | sort -h | tail -25` finds the rest.', { data: { disks } });
    return pass(line, { disks });
  },
});

register({
  id: 'memory-floor', title: 'Memory above the floor', severity: 'high',
  async run(ctx) {
    let info = ''; try { info = readFileSync('/proc/meminfo', 'utf8'); } catch { return fail('/proc/meminfo is not readable', 'Run `free -m` on the host.'); }
    const kb = (k) => Number((info.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')) || [])[1] || 0);
    const availGb = +(kb('MemAvailable') / 2 ** 20).toFixed(1); const totalGb = +(kb('MemTotal') / 2 ** 20).toFixed(1);
    const swapTotal = kb('SwapTotal'); const swapUsedPct = swapTotal ? Math.round(((swapTotal - kb('SwapFree')) / swapTotal) * 100) : 0;
    const slotsFloor = (await ctx.slots()).json?.memory?.floorGb;
    const floor = num('AXF_PROBE_MEM_GB', slotsFloor > 0 ? slotsFloor : 2);
    const data = { availGb, totalGb, floorGb: floor, swapUsedPct };
    const top = async () => (await ctx.procs().then(() => sh('ps', ['-eo', 'rss=,pid=,comm=', '--sort=-rss'], { timeoutSec: 10 }))).out.split('\n').slice(0, 5).map((l) => { const [rss, pid, comm] = l.trim().split(/\s+/); return `${comm} (pid ${pid}) ${(rss / 2 ** 20).toFixed(1)} GB`; }).join(', ');
    if (availGb < floor) return fail(`${availGb} GB available of ${totalGb} GB, under the ${floor} GB floor: no session can start. Biggest: ${await top()}`,
      'Stop what is not a running build: leftover test servers and `node` / `vite` / `gradle` processes of sessions that ended (`node framework/cli/reaper.mjs run --by autofixer`), stray docker test containers (`docker ps`). Never kill a build that is working.', { data });
    if (swapUsedPct > 85) return fail(`swap is ${swapUsedPct}% used (${availGb} GB memory available): the host is thrashing. Biggest: ${await top()}`, 'Same as a memory shortage: reap ended sessions and stray heavy processes; if it keeps coming back lower the build cap (`node framework/cli/agent-slots.mjs settings`).', { severity: 'medium', data });
    return pass(`${availGb} GB available of ${totalGb} GB (floor ${floor} GB), swap ${swapUsedPct}% used`, data);
  },
});

const containerProbe = (id, title, names, fix) => register({
  id, title, severity: 'critical',
  async run() {
    const r = await sh('docker', ['inspect', '-f', '{{.Name}}\t{{.State.Status}}\t{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}\t{{.RestartCount}}\t{{.State.StartedAt}}\t{{.State.ExitCode}}', ...names], { timeoutSec: 20 });
    if (r.missing) return fail('docker is not here: this is not the VPS host, containers cannot be judged', 'Run the probes on the VPS host.', { severity: 'low' });
    const rows = r.out.split('\n').filter(Boolean).map((l) => { const [name, status, health, restarts, startedAt, exit] = l.split('\t'); return { name: name.replace(/^\//, ''), status, health, restarts: +restarts, startedAt, exit: +exit }; });
    const missing = names.filter((n) => !rows.some((x) => x.name === n));
    const bad = rows.filter((x) => x.status !== 'running' || x.health === 'unhealthy');
    const flapping = rows.filter((x) => x.status === 'running' && x.restarts >= 3 && (ageMin(x.startedAt) ?? 99) < 10);
    const line = (x) => `${x.name} ${x.status}${x.health !== 'none' ? ` (${x.health})` : ''}${x.restarts ? `, ${x.restarts} restart(s)` : ''}`;
    if (missing.length || bad.length) return fail([missing.length ? `not found: ${missing.join(', ')}` : '', ...bad.map((x) => `${line(x)}${x.status !== 'running' ? `, exit ${x.exit}` : ''}`)].filter(Boolean).join('; '), fix, { data: { containers: rows, missing } });
    if (flapping.length) return fail(`restarting over and over: ${flapping.map(line).join(', ')}`, `\`docker logs --tail 80 ${flapping[0].name}\` shows why it dies; ${fix}`, { severity: 'high', data: { containers: rows } });
    return pass(rows.map((x) => `${line(x)}, up ${mins(ageMin(x.startedAt))}`).join('; '), { containers: rows });
  },
});
containerProbe('container-axf-data', 'axf-data containers healthy (the builds store lives there)', ['axf-data', 'axf-data-db'],
  '`docker logs --tail 80 axf-data` (and axf-data-db), then `docker start axf-data-db axf-data`; reinstall from /opt/axf with `bash deploy/install-data.sh`. Every builds-store call fails while it is down.');
containerProbe('container-console', 'Console container healthy', ['axf-console'],
  '`docker logs --tail 80 axf-console`, then `docker start axf-console`; `bash /opt/axf/deploy/console-doctor.sh` checks the rest; the updater (/usr/local/bin/axf-console-update, log /var/log/axf-console-update.log) rebuilds it.');

register({
  id: 'build-rule-checks', title: 'Every switched-on build rule has its check script on main', severity: 'high',
  async run() {
    // A build session may add a rule to the live store before the PR with its check script has landed (docs-readme,
    // Nov 29 2026): then ci-checks runs a script that is not there and fails every build in the pipeline.
    const file = join(DATA, 'build-rules', 'store.json');
    const store = readJson(file);
    if (!store) return pass(`${file} is not here or not readable: nothing to check`);
    const on = (store.rules || []).filter((r) => r && r.enabled !== false && String(r.check || '').trim());
    const scripts = (cmd) => String(cmd).split(/\s+/).filter((t) => /^[\w./-]+\.(?:mjs|cjs|js|sh)$/.test(t) && !t.startsWith('/'));
    const broken = on.map((r) => ({ id: r.id, check: r.check, missing: scripts(r.check).filter((p) => !existsSync(join(ROOT, p))), by: r.updatedBy || '' }))
      .filter((r) => r.missing.length);
    const data = { checked: on.map((r) => r.id), broken };
    if (!broken.length) return pass(`${on.length} switched-on rule(s) with a check, every script present`, data);
    return fail(`${broken.length} switched-on build rule(s) run a check script that is not on main, so their check fails every build: ${list(broken.map((r) => `${r.id} (${r.missing.join(', ')}${r.by ? `, last set by ${r.by}` : ''})`))}`,
      'Switch the rule off until the PR that adds its script has landed: Builds → VPS Configuration → Build rules (or the gate plugin\'s build_rules_toggle op). Switch it back on once the script is on main.', { data });
  },
});

register({
  id: 'state-litter', title: 'Pipeline state folder has no leftover temp files', severity: 'low',
  async run(ctx) {
    const dir = join(DATA, 'pipeline'); let names;
    try { names = readdirSync(dir); } catch { return pass(`${dir} is not here: nothing to check`); }
    const procs = new Set((await ctx.procs()).map((p) => p.pid));
    // <file>.<pid>[.<n>].tmp: an atomic write that never got renamed. A live pid may still be writing; a dead one was killed mid-write.
    const tmp = names.filter((n) => /\.\d+\.tmp$/.test(n)).filter((n) => !(n.match(/\d+/g) || []).some((d) => procs.has(Number(d))));
    if (tmp.length < 20) return pass(`${tmp.length} leftover temp file(s) in ${dir}`, { count: tmp.length });
    const by = {}; for (const n of tmp) { const k = n.replace(/(\.\d+)+\.tmp$/, ''); by[k] = (by[k] || 0) + 1; }
    return fail(`${tmp.length} temp files of writers that died mid-write in ${dir}: ${Object.entries(by).map(([k, n]) => `${k} ×${n}`).join(', ')}. Each is a tick killed while saving (timeouts, the lock jam)`,
      `Safe to delete (their pids are gone): \`find ${dir} -maxdepth 1 -name '*.tmp' -mmin +10 -delete\`. They keep coming while ticks are killed: fix probes dispatcher-tick / pipeline-lock first.`, { data: { count: tmp.length, by } });
  },
});

// ----------------------------------------------------------------------------------------------------------- runner

/** Run one probe. Never throws: a probe that throws or returns nothing is a failed result. */
export async function runProbe(probe, ctx = makeContext()) {
  const t0 = Date.now(); let r;
  try {
    r = await Promise.race([probe.run(ctx), new Promise((_, no) => { const t = setTimeout(() => no(new Error(`no answer in ${Math.max(T.timeoutSec, 180) + 60} s`)), (Math.max(T.timeoutSec, 180) + 60) * 1000); t.unref?.(); })]);
    if (!r || typeof r.ok !== 'boolean') throw new Error('the probe returned no result');
  } catch (e) {
    r = { ok: false, evidence: `the probe itself failed: ${clip(e?.message || e, 300)}`, suggestedFix: `Run \`node ${SELF.startsWith(ROOT) ? SELF.slice(ROOT.length + 1) : SELF} one ${probe.id}\` and fix the probe or what it reads.` };
  }
  const out = { id: probe.id, title: probe.title, ok: r.ok, severity: SEVERITIES.includes(r.severity) ? r.severity : probe.severity, evidence: clip(r.evidence, 1500), suggestedFix: r.ok ? '' : String(r.suggestedFix || ''), ms: Date.now() - t0, at: new Date().toISOString() };
  if (r.data !== undefined) out.data = r.data;
  return out;
}
/** Failed first, most severe first; registry order breaks ties. */
export function rank(results) {
  const order = new Map(PROBES.map((p, i) => [p.id, i]));
  return results.slice().sort((a, b) => (a.ok - b.ok) || (SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)) || ((order.get(a.id) ?? 1e6) - (order.get(b.id) ?? 1e6)));
}
/** Run every probe (or `only`, minus `skip`) side by side → the ranked list. */
export async function runAll({ only = [], skip = [], ctx = makeContext() } = {}) {
  const chosen = PROBES.filter((p) => (!only.length || only.includes(p.id)) && !skip.includes(p.id));
  return rank(await Promise.all(chosen.map((p) => runProbe(p, ctx))));
}
export async function runOne(id, ctx = makeContext()) {
  const probe = PROBES.find((p) => p.id === id);
  if (!probe) throw new Error(`no probe "${id}". Probes: ${PROBES.map((p) => p.id).join(', ')}`);
  return runProbe(probe, ctx);
}

function printResult(r) {
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.ok ? ' '.repeat(10) : `[${r.severity}]`.padEnd(10)} ${r.id.padEnd(20)} ${r.title}`);
  console.log(`     ${r.evidence}`);
  if (!r.ok && r.suggestedFix) console.log(`     fix: ${r.suggestedFix}`);
}

async function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean) : []; };
  const pos = argv.filter((a, i) => !a.startsWith('--') && !['--only', '--skip'].includes(argv[i - 1]));
  const json = flags.has('--json'); const [cmd, id] = pos;
  if (cmd === 'list') {
    const rows = PROBES.map(({ id: i, title, severity }) => ({ id: i, title, severity }));
    if (json) console.log(JSON.stringify(rows, null, 2)); else for (const p of rows) console.log(`${p.id.padEnd(20)} ${p.severity.padEnd(9)} ${p.title}`);
    return 0;
  }
  if (cmd === 'one') {
    if (!id) { console.error('usage: probes.mjs one <id> [--json]'); return 2; }
    if (!PROBES.some((p) => p.id === id)) { console.error(`no probe "${id}". Probes: ${PROBES.map((p) => p.id).join(', ')}`); return 2; }
    const r = await runOne(id);
    if (json) console.log(JSON.stringify(r, null, 2)); else printResult(r);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'run') {
    const unknown = [...opt('only'), ...opt('skip')].filter((x) => !PROBES.some((p) => p.id === x));
    if (unknown.length) { console.error(`no probe "${unknown.join('", "')}". Probes: ${PROBES.map((p) => p.id).join(', ')}`); return 2; }
    const results = await runAll({ only: opt('only'), skip: opt('skip') });
    const failed = results.filter((r) => !r.ok);
    if (json) console.log(JSON.stringify(results, null, 2));
    else {
      results.forEach(printResult);
      console.log(`\n${results.length} probes: ${results.length - failed.length} ok, ${failed.length} failed${failed.length ? ` (${SEVERITIES.map((s) => [s, failed.filter((r) => r.severity === s).length]).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(', ')})` : ''}`);
    }
    return failed.length ? 1 : 0;
  }
  console.error('usage: probes.mjs run [--json] [--only a,b] [--skip a,b] | one <id> [--json] | list [--json]');
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e?.stack || e?.message || e); process.exitCode = 1; });
}
