#!/usr/bin/env node
/**
 * watchdog-status — every watcher of the pipeline in one read (watchdog-status@1).
 *
 * Why (Dec 5 2026): the layer 2 watchdog logged "0 issue(s), 0 action(s)" for a day behind a failed build, the
 * overnight check-in was refused on every run, the audits failed on every run and the recovery watchdog passed
 * nothing for five days, and none of it was visible anywhere. This reads each watcher's own trace and says when it
 * last passed, how that pass went, and whether it has gone quiet.
 *
 *   node status.mjs [status] [--json]      the document below (plain lines without --json)
 *   node status.mjs run <watcher> --yes [--by who] [--json]    one pass of a watcher now (the run route ends here)
 *   node status.mjs watchers [--json]      the watcher table (ids, schedules, when each counts as stale)
 *
 *   { $axf: 'watchdog-status@1', at,
 *     watchers: [{ id: 'pipeline-layer2' | 'session-watchdog' | 'audit' | 'recovery' | 'claude-loop', label, every,
 *                  lastPassAt, lastResult: 'ok' | 'failed' | 'never', lastLine, issues, actions, stale, staleAfterMin,
 *                  state: 'on' | 'off' | 'retired' | 'missing' | 'unknown', source }],
 *     standingSessions: [{ id, pattern, running }],
 *     stuck: [{ build, status, minutes, why }] }
 *
 * Read-only: log tails, `systemctl show` / `journalctl`, the cron folder, the expected-state watchdog's last-pass
 * file and the builds store are read; nothing is written and no watcher is touched. A watcher whose source cannot
 * be read is `lastResult: 'never', stale: true`, never an error: the document is always answered.
 *
 * Where each watcher is read from:
 *   pipeline-layer2   /var/log/axf-watchdog-l2.log       "<time> N issue(s), N action(s)" is a pass; an unindented
 *                                                        line after it is a pass that crashed
 *   session-watchdog  <expected-state>/watchdog-last.json the 20 minute watchdog's own record of its last pass
 *   audit             /var/log/axf-watchdog-audits.log   "<time> ran verify:ok …" is a pass; any audit that is not
 *                                                        `ok` ("verify:exit 1") makes it failed; "ran none" is no pass
 *   recovery          /var/log/axf-build-watchdog.log    "watchdog pass <time> · N watch(es) ran · N caught"; a
 *                                                        line with 0 watches is no pass
 *   claude-loop       systemctl show claude-loop.service  `failed` (what `systemctl is-failed` answers) or a non-zero
 *                                                        exit is failed; the reason is the last journal line
 * The console runs in a container that has no /var/log, cron or systemd: there each watcher is read from the
 * pipeline snapshot the VPS writes every minute (its `services` section carries the same log tails and unit state).
 *
 * `issues` and `actions` are numbers where the watcher's trace says them and null where it does not.
 * `state`: `off` = switched off on purpose and `retired` = an optional watcher that is not installed (the recovery
 * watchdog); neither is stale. `missing` = a watcher that must be there and is not installed: always stale.
 *
 * `stuck` is this plugin's own reading of the builds store, so it does not depend on any watcher being right:
 *   - a failed build nobody moved for 30 minutes;
 *   - a build past its time in a status where something should be moving (the layer 2 budgets);
 *   - a build waiting its turn (`split`) for 30 minutes while nothing healthy holds the active place. Waiting behind
 *     a build that is moving is never stuck, however long.
 * Builds on hold, landed, archived or deleted are left out.
 *
 * Test seams: AXF_WATCHDOG_STATUS_LOG_DIR (default /var/log), AXF_WATCHDOG_STATUS_CRON_DIR (default /etc/cron.d),
 * AXF_WATCHDOG_STATUS_BUILDS=<json file> (a plain builds store), AXF_WATCHDOG_STATUS_SESSIONS=<json file> (the tmux
 * session names), AXF_WATCHDOG_STATUS_NOW (the clock), AXF_SYSTEMCTL / AXF_JOURNALCTL (the binaries; `off` = none
 * here), AXF_PIPELINE_STATUS_DIR (the snapshot's folder), AXF_EXPECTED_STATE_DIR (the session watchdog's folder).
 * Exit codes: 0 ok · 1 failed · 2 usage · 3 confirmation required.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 'watchdog-status@1';
const SELF = fileURLToPath(import.meta.url);
export const ROOT = resolve(process.env.AXF_ROOT || join(dirname(SELF), '../../../..'));
const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const str = (v, n = 400) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const list = (v) => (Array.isArray(v) ? v : []);
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const iso = (v) => { const t = typeof v === 'number' ? v : Date.parse(str(v, 60)); return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : ''; };
const TAIL_BYTES = 64 * 1024;

/**
 * The watchers. `service` is the watcher's id in the pipeline snapshot (and for the run-now switch); `optional` = a
 * watcher that may be retired: not installed is then `retired`, not `missing`.
 */
export const WATCHERS = Object.freeze([
  { id: 'pipeline-layer2', label: 'Pipeline watchdog (layer 2)', every: 'every minute', staleAfterMin: 5, kind: 'layer2', log: 'axf-watchdog-l2.log', cron: 'axf-watchdog-l2', service: 'watchdog-l2' },
  { id: 'session-watchdog', label: 'Session watchdog', every: 'every 20 minutes', staleAfterMin: 45, kind: 'session', service: 'expected-state-watchdog' },
  { id: 'audit', label: 'Watchdog audits', every: 'at :17 and :47 every hour', staleAfterMin: 45, kind: 'audit', log: 'axf-watchdog-audits.log', cron: 'axf-watchdog-audits', service: 'watchdog-audits' },
  { id: 'recovery', label: 'Recovery watchdog', every: 'every minute', staleAfterMin: 10, kind: 'recovery', log: 'axf-build-watchdog.log', cron: 'axf-build-watchdog', service: 'build-watchdog', optional: true },
  { id: 'claude-loop', label: 'Overnight check-in', every: 'every 30 minutes', staleAfterMin: 45, kind: 'unit', unit: 'claude-loop', service: 'check-in' },
].map((w) => Object.freeze(w)));
export const WATCHER_IDS = Object.freeze(WATCHERS.map((w) => w.id));
export const watcherOf = (id) => WATCHERS.find((w) => w.id === id) ?? null;

/** Minutes a failed build may stand, and a waiting build may wait with nothing healthy ahead of it, before it is listed. */
export const FAILED_STUCK_MIN = 30;
export const WAITING_STUCK_MIN = 30;
/** A status with no budget of its own. */
export const DEFAULT_BUDGET_MIN = 60;

// ------------------------------------------------------------------ pure: one watcher's trace → its last pass

const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(.*)$/;
const indented = (l) => /^\s/.test(l);
const clean = (lines) => list(lines).map((l) => str(l, 2000).replace(/\s+$/, '')).filter((l) => l.trim());
/** A result with nothing read. */
export const never = (lastLine = '') => ({ lastPassAt: '', lastResult: 'never', lastLine: str(lastLine), issues: null, actions: null });

/**
 * A crash after the last pass: the watchers print one unindented line without a time ("watchdog layer 2: ENOSPC…",
 * "audits: …") when a pass dies. → that line, or ''.
 */
function crashAfter(lines, from, isPass) {
  for (let i = lines.length - 1; i > from; i--) if (!indented(lines[i]) && !isPass(lines[i]) && !/^DETAIL:/.test(lines[i])) return lines[i];
  return '';
}

/** Layer 2: "<time> N issue(s), N action(s)". */
export function parseLayer2(rawLines) {
  const lines = clean(rawLines);
  const pass = (l) => { const m = STAMP.exec(l); const c = m && /^(\d+) issue\(s\), (\d+) action\(s\)/.exec(m[2]); return c ? { at: m[1], issues: Number(c[1]), actions: Number(c[2]) } : null; };
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (pass(lines[i])) { at = i; break; }
  const crash = crashAfter(lines, at, (l) => !!pass(l));
  if (at < 0) return crash ? { ...never(crash), lastResult: 'failed' } : never(lines.at(-1) ?? '');
  const p = pass(lines[at]);
  return { lastPassAt: iso(p.at), lastResult: crash ? 'failed' : 'ok', lastLine: str(crash || lines[at]), issues: p.issues, actions: p.actions };
}

/** One audit line → { at, ran: [{ id, result }], skipped } or null. "ran none · skipped a,b (why)" has ran = []. */
export function auditLine(l) {
  const m = STAMP.exec(str(l, 2000));
  const r = m && /^ran\s+(.*)$/.exec(m[2]);
  if (!r) return null;
  const [did, ...rest] = r[1].split(' · ');
  const ran = [...did.matchAll(/([\w-]+):(.+?)(?=\s+[\w-]+:|$)/g)].map((x) => ({ id: x[1], result: x[2].trim() }));
  return { at: m[1], ran, skipped: rest.join(' · ') };
}

/** The audits: a pass ran at least one audit; it failed when any of them is not `ok` ("verify:exit 1"). */
export function parseAudit(rawLines) {
  const lines = clean(rawLines);
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) { const a = auditLine(lines[i]); if (a && a.ran.length) { at = i; break; } }
  const crash = crashAfter(lines, at, (l) => !!auditLine(l));
  const newest = [...lines].reverse().find((l) => !indented(l)) ?? '';
  if (at < 0) return crash ? { ...never(crash), lastResult: 'failed' } : never(newest);
  const a = auditLine(lines[at]);
  const bad = a.ran.filter((x) => x.result !== 'ok');
  // the newest line is shown when it is a later run that skipped everything: it says why no audit ran since
  const later = auditLine(newest);
  return { lastPassAt: iso(a.at), lastResult: crash || bad.length ? 'failed' : 'ok', lastLine: str(crash || (later && later.at !== a.at && !bad.length ? newest : lines[at])), issues: bad.length, actions: null };
}

/** The recovery watchdog: "watchdog pass <time> · N watch(es) ran · N caught", then one indented line per watch. */
export function parseRecovery(rawLines) {
  const lines = clean(rawLines);
  const pass = (l) => { const m = /^watchdog pass (\S+Z) · (\d+) watch\(es\) ran · (\d+) caught/.exec(l); return m ? { at: m[1], ran: Number(m[2]), caught: Number(m[3]) } : null; };
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) { const p = pass(lines[i]); if (p && p.ran > 0) { at = i; break; } }
  const crash = crashAfter(lines, at, (l) => !!pass(l));
  if (at < 0) return crash ? { ...never(crash), lastResult: 'failed' } : never([...lines].reverse().find((l) => !indented(l)) ?? '');
  const p = pass(lines[at]);
  let failedWatch = '';
  for (let i = at + 1; i < lines.length && indented(lines[i]); i++) if (/^\s*[✗✘x!]\s/.test(lines[i])) { failedWatch = lines[i].trim(); break; }
  return { lastPassAt: iso(p.at), lastResult: crash || failedWatch ? 'failed' : 'ok', lastLine: str(crash || failedWatch || lines[at]), issues: p.caught, actions: null };
}

/** The 20 minute session watchdog's own last-pass record (expected-state-watchdog-run@1). */
export function parseSessionRun(last) {
  if (!last || typeof last !== 'object' || !iso(last.at)) return never();
  const err = str(last.error || last.storeError);
  const found = Number.isFinite(Number(last.found)) ? Number(last.found) : list(last.lines).length;
  const line = err || str(list(last.lines)[0]) || `pass (${str(last.trigger, 20) || 'timer'}): nothing found`;
  return { lastPassAt: iso(last.at), lastResult: err ? 'failed' : 'ok', lastLine: line, issues: found, actions: Array.isArray(last.actions) ? last.actions.length : null };
}

/** "Sun 2026-12-06 07:28:00 UTC" (systemd) → ISO, '' when empty or "n/a". */
export function systemdTime(text) {
  const m = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)? ?(UTC|GMT)?/.exec(str(text, 80));
  return m ? iso(`${m[1]}T${m[2]}Z`) : '';
}
/** The line of a unit's journal that says why: the runner's own words before systemd's. */
export function reasonLine(lines) {
  const ls = clean(lines).map((l) => l.trim());
  const own = ls.filter((l) => !/^(Starting |Started |Finished |Failed to start |Stopped |Deactivated |\S+\.service: )/.test(l));
  return str((own.length ? own : ls).at(-1) ?? '');
}
/**
 * A oneshot unit from `systemctl show` (Key=Value) and its journal tail. `failed` is what `systemctl is-failed`
 * answers; a non-zero exit of the last run is failed too.
 */
export function parseUnit(show, journal = []) {
  const kv = typeof show === 'string' ? Object.fromEntries(show.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()])) : (show ?? {});
  if (!Object.keys(kv).length || kv.LoadState === 'not-found') return never();
  const at = systemdTime(kv.ExecMainExitTimestamp) || systemdTime(kv.ExecMainStartTimestamp) || systemdTime(kv.InactiveEnterTimestamp);
  const failed = kv.ActiveState === 'failed' || (kv.Result && kv.Result !== 'success') || (kv.ExecMainStatus !== undefined && kv.ExecMainStatus !== '' && kv.ExecMainStatus !== '0');
  const why = reasonLine(journal);
  if (!at && !failed) return never(why);
  return { lastPassAt: at, lastResult: failed ? 'failed' : 'ok', lastLine: why || (failed ? `the unit is failed (${kv.Result || `exit ${kv.ExecMainStatus}`})` : 'last run ended cleanly'), issues: null, actions: null };
}

/** One watcher from its entry in the pipeline snapshot's `services` (the console's container reads it this way). */
export function fromService(def, svc) {
  if (!svc || typeof svc !== 'object') return { ...never(), state: 'unknown' };
  const lines = list(svc.log?.lines);
  const state = svc.state === 'missing' ? 'missing' : svc.state === 'off' || svc.extra?.switch === 'off' || svc.enabled === false ? 'off' : 'on';
  if (def.kind === 'layer2') return { ...parseLayer2(lines), state };
  if (def.kind === 'audit') return { ...parseAudit(lines), state };
  if (def.kind === 'recovery') return { ...parseRecovery(lines), state };
  const at = iso(svc.lastRun?.at);
  const failed = svc.state === 'failed' || svc.lastRun?.result === 'failed';
  if (!at && !failed) return { ...never(reasonLine(lines)), state };
  return { lastPassAt: at, lastResult: failed ? 'failed' : 'ok', lastLine: reasonLine(lines) || (failed ? `last run failed${svc.lastRun?.exit != null ? ` (exit ${svc.lastRun.exit})` : ''}` : 'last run ended cleanly'), issues: null, actions: null, state };
}

/**
 * The row of the document: what was read + the watcher's table entry + whether it has gone quiet.
 * `state`: on · off (switched off on purpose) · retired (optional and not installed) · missing · unknown.
 */
export function judge(def, read, now = Date.now()) {
  const r = { ...never(), ...(read ?? {}) };
  let state = ['on', 'off', 'missing', 'unknown'].includes(r.state) ? r.state : 'unknown';
  if (state === 'missing' && def.optional) state = 'retired';
  const staleAfterMin = Number(r.staleAfterMin) > 0 ? Number(r.staleAfterMin) : def.staleAfterMin;
  const t = Date.parse(r.lastPassAt || '');
  const quiet = !Number.isFinite(t) || now - t > staleAfterMin * 60000;
  const stale = state === 'off' || state === 'retired' ? false : state === 'missing' ? true : quiet;
  const note = state === 'retired' ? 'Not installed (retired).' : state === 'missing' ? 'Not installed: its schedule is missing.' : state === 'off' ? 'Switched off.' : '';
  return {
    id: def.id, label: def.label, every: str(r.every || def.every, 80),
    lastPassAt: r.lastResult === 'never' ? '' : str(r.lastPassAt, 40), lastResult: ['ok', 'failed', 'never'].includes(r.lastResult) ? r.lastResult : 'never',
    lastLine: str([note, r.lastLine].filter(Boolean).join(' '), 400), issues: Number.isFinite(r.issues) ? r.issues : null, actions: Number.isFinite(r.actions) ? r.actions : null,
    stale, staleAfterMin, state, source: str(r.source || 'none', 40),
  };
}

/** A standing session's name pattern ("axf-claude-loop--<agent>", "axf-x-*") as a test of a tmux session name. */
export function patternTest(pattern) {
  const p = str(pattern, 200).trim();
  if (!p) return () => false;
  const body = p.split(/(<[^>]*>|\*)/).map((part) => (/^<[^>]*>$/.test(part) ? '[A-Za-z0-9._:-]+' : part === '*' ? '.*' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  const re = new RegExp(`^${body}(-\\d{6})?$`); // the launcher may add -HHMMSS
  return (name) => re.test(str(name, 300));
}
/** [{ id, pattern, running }] from the one list of standing sessions and the session names seen (null = not seen). */
export function standingRows(entries, sessions) {
  return list(entries).filter((e) => e && typeof e === 'object' && str(e.id)).map((e) => {
    const pattern = str(e.pattern || e.session || e.name, 200);
    const test = patternTest(pattern);
    return { id: str(e.id, 80), pattern, running: sessions == null ? null : list(sessions).some((n) => test(n)) };
  });
}

/** When a build's status was set. */
const sinceOf = (b) => { const last = list(b?.statusLog).at(-1); const t = Date.parse(b?.statusAt || (last && last.status === b?.status ? last.at : '') || b?.updatedAt || b?.createdAt || ''); return Number.isFinite(t) ? t : 0; };
const held = (b) => !!str(b?.pipeline?.heldAt || b?.heldAt, 40);

/**
 * The builds that stand still (the module text has the rule). `rules` = { budgets: { status: min }, active: [status],
 * waiting: [status], done: [status] } from the pipeline contract; the defaults are the contract's own words.
 */
export function stuckBuilds(builds, now = Date.now(), rules = {}) {
  const budgets = rules.budgets ?? {};
  const active = rules.active ?? ['pulling-main', 'assigning-models', 'ready', 'sending', 'building', 'build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main'];
  const waiting = rules.waiting ?? ['split'];
  const done = rules.done ?? ['landed', 'archived', 'deleted', 'complete', 'built'];
  const open = list(builds).filter((b) => b && typeof b === 'object' && str(b.id) && !b.deleted && !done.includes(b.status));
  const moving = open.some((b) => active.includes(b.status) && !held(b));
  const out = [];
  for (const b of open) {
    if (held(b)) continue;
    const since = sinceOf(b);
    if (!since) continue;
    const minutes = Math.max(0, Math.floor((now - since) / 60000));
    const st = str(b.status, 40);
    let why = '';
    if (st === 'failed') { if (minutes >= FAILED_STUCK_MIN) why = `failed${b.failedFrom ? ` at ${str(b.failedFrom, 40)}` : ''} and nothing moved it`; }
    else if (waiting.includes(st)) { if (!moving && minutes >= WAITING_STUCK_MIN) why = 'waiting its turn while no build that is moving holds the active place'; }
    else { const budget = Number(budgets[st]) > 0 ? Number(budgets[st]) : DEFAULT_BUDGET_MIN; if (minutes >= budget) why = `${minutes - budget} min past its time at ${st} (${budget} min)`; }
    if (why) out.push({ build: str(b.id, 200), status: st, minutes, why });
  }
  return out.sort((a, b) => b.minutes - a.minutes || a.build.localeCompare(b.build));
}

/** The whole document from what was read. Pure. */
export function compose({ now = Date.now(), reads = {}, standing = [], sessions = null, builds = [], rules = {} } = {}) {
  return {
    $axf: SCHEMA, at: new Date(now).toISOString(),
    watchers: WATCHERS.map((w) => judge(w, reads[w.id], now)),
    standingSessions: standingRows(standing, sessions),
    stuck: stuckBuilds(builds, now, rules),
  };
}

// ------------------------------------------------------------------ the reads (every outside read in one place)

export const logDir = (env = process.env) => env.AXF_WATCHDOG_STATUS_LOG_DIR || '/var/log';
export const cronDir = (env = process.env) => env.AXF_WATCHDOG_STATUS_CRON_DIR || '/etc/cron.d';
const nowOf = (env) => { const t = Date.parse(env.AXF_WATCHDOG_STATUS_NOW || ''); return Number.isFinite(t) ? t : Date.now(); };

/** The last lines of a file, or null when it cannot be read. */
export function tail(file, bytes = TAIL_BYTES) {
  try {
    const st = statSync(file); const n = Math.min(st.size, bytes); const buf = Buffer.alloc(n);
    const fd = openSync(file, 'r'); try { readSync(fd, buf, 0, n, st.size - n); } finally { closeSync(fd); }
    const lines = buf.toString('utf8').split('\n');
    if (st.size > n) lines.shift(); // the first line is cut
    return lines;
  } catch { return null; }
}
/** Is the watcher's cron job there: true / false, null when this place has no cron folder (the container). */
function cronState(def, env) {
  const d = cronDir(env);
  if (!def.cron || !existsSync(d)) return null;
  const f = join(d, def.cron);
  if (!existsSync(f)) return 'missing';
  try { return readFileSync(f, 'utf8').split('\n').some((l) => l.trim() && !l.trim().startsWith('#')) ? 'on' : 'off'; } catch { return 'unknown'; }
}
function bin(env, name, key) { const v = env[key]; return v === 'off' ? '' : v || name; }
function sh(cmd, args) {
  if (!cmd) return null;
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000 });
  return r.error ? null : r;
}
/** The pipeline snapshot's services by id, {} when there is none. */
async function snapshotServices(env) {
  try {
    const { statusDir } = await mod('deploy/pipeline-status/paths.mjs');
    const snap = readJson(join(statusDir(env), 'snapshot.json'));
    return Object.fromEntries(list(snap?.services).filter((s) => s && s.id).map((s) => [s.id, s]));
  } catch { return {}; }
}
const PARSERS = { layer2: parseLayer2, audit: parseAudit, recovery: parseRecovery };

async function readLogWatcher(def, env, services) {
  const lines = tail(join(logDir(env), def.log));
  const cron = cronState(def, env);
  if (lines) return { ...PARSERS[def.kind](lines), state: cron ?? 'on', source: 'log' };
  if (cron === 'missing') return { ...never(), state: 'missing', source: 'cron' };
  const svc = (await services())[def.service];
  return svc ? { ...fromService(def, svc), source: 'snapshot' } : { ...never(), state: cron ?? 'unknown', source: 'none' };
}

async function readSessionWatcher(def, env, services) {
  try {
    const { storeDir } = await mod('deploy/expected-state/expected-state.mjs');
    const dir = storeDir(env);
    const last = readJson(join(dir, 'watchdog-last.json'));
    if (last) {
      const settings = readJson(join(dir, 'watchdog-settings.json')) ?? {};
      const every = Number(settings.intervalMin) > 0 ? { every: `every ${Number(settings.intervalMin)} minutes` } : {};
      return { ...parseSessionRun(last), ...every, state: settings.enabled === false ? 'off' : 'on', source: 'file' };
    }
  } catch { /* the snapshot below */ }
  const svc = (await services())[def.service];
  return svc ? { ...fromService(def, svc), source: 'snapshot' } : { ...never(), state: 'unknown', source: 'none' };
}

async function readUnitWatcher(def, env, services) {
  // the check-in's own switch and interval (a setting, readable on both sides)
  let extra = {}; let off = false;
  try {
    const s = (await mod('deploy/claude-loop/loop.mjs')).load(env);
    off = s.checkinOn === false;
    if (Number(s.everyMin) > 0) extra = { every: `every ${s.everyMin} minutes`, staleAfterMin: Math.max(def.staleAfterMin, Math.round(s.everyMin * 1.5)) };
  } catch { /* the table's schedule */ }
  const show = sh(bin(env, 'systemctl', 'AXF_SYSTEMCTL'), ['show', `${def.unit}.service`, '-p', 'LoadState,ActiveState,Result,ExecMainStatus,ExecMainStartTimestamp,ExecMainExitTimestamp,InactiveEnterTimestamp']);
  if (show && show.status === 0 && show.stdout.includes('=')) {
    const j = sh(bin(env, 'journalctl', 'AXF_JOURNALCTL'), ['-u', `${def.unit}.service`, '-n', '25', '-o', 'cat', '--no-pager']);
    const read = parseUnit(show.stdout, j && j.status === 0 ? j.stdout.split('\n') : []);
    const missing = /LoadState=not-found/.test(show.stdout);
    return { ...read, ...extra, state: missing ? 'missing' : off ? 'off' : 'on', source: 'systemd' };
  }
  const svc = (await services())[def.service];
  if (svc) { const r = fromService(def, svc); return { ...r, ...extra, state: off ? 'off' : r.state, source: 'snapshot' }; }
  return { ...never(), ...extra, state: off ? 'off' : 'unknown', source: 'none' };
}

/** tmux session names here, or null when they cannot be seen (no tmux, or the console's container). */
async function sessionNames(env) {
  if (env.AXF_WATCHDOG_STATUS_SESSIONS) { const v = readJson(env.AXF_WATCHDOG_STATUS_SESSIONS); return Array.isArray(v) ? v.map((x) => str(x?.name ?? x, 300)) : null; }
  const onHost = existsSync(cronDir(env)) && existsSync('/run/systemd/system');
  if (onHost) {
    const r = sh('tmux', ['ls', '-F', '#{session_name}']);
    if (r && r.status === 0) return r.stdout.split('\n').filter(Boolean);
    if (r && /no server running|error connecting/.test(r.stderr || '')) return [];
  }
  // the container: the sessions the session watchdog saw on its last pass
  try {
    const { storeDir } = await mod('deploy/expected-state/expected-state.mjs');
    const seen = readJson(join(storeDir(env), 'watchdog-last.json'))?.seen?.sessions;
    return Array.isArray(seen) ? seen.map((s) => str(s?.name ?? s, 300)) : null;
  } catch { return null; }
}

/** The one list of standing sessions (standing-sessions@1, framework/core/standing-sessions.mjs); [] until it is there. */
async function standingList() {
  try {
    const m = await mod('framework/core/standing-sessions.mjs');
    const v = typeof m.list === 'function' ? await m.list() : null;
    return list(Array.isArray(v) ? v : v?.sessions ?? v?.entries ?? v?.items);
  } catch { return []; }
}

async function readBuilds(env) {
  if (env.AXF_WATCHDOG_STATUS_BUILDS) return list(readJson(env.AXF_WATCHDOG_STATUS_BUILDS)?.builds);
  try { return list((await mod('framework/cli/builds-store.mjs')).loadStore()?.builds); } catch { return []; }
}
/** Budgets and status groups from the pipeline contract and the layer 2 table; {} (the defaults) when unreadable. */
async function contractRules() {
  const rules = {};
  try { const C = await mod('deploy/watchdog/core.mjs'); rules.budgets = { ...C.BUILD_BUDGET_MIN }; } catch { /* defaults */ }
  try { const P = await mod('framework/core/pipeline-status.mjs'); if (Array.isArray(P.ACTIVE)) rules.active = [...P.ACTIVE]; if (Array.isArray(P.WAITING)) rules.waiting = [...P.WAITING]; } catch { /* defaults */ }
  return rules;
}

/** The document, read now. Never throws: what cannot be read is `never` / empty. */
export async function statusNow(env = process.env) {
  const now = nowOf(env);
  let cache = null;
  const services = async () => (cache ??= await snapshotServices(env));
  const part = async (fn, fallback) => { try { return await fn(); } catch { return fallback; } };
  const reads = {};
  for (const w of WATCHERS) {
    reads[w.id] = await part(() => (w.kind === 'session' ? readSessionWatcher(w, env, services) : w.kind === 'unit' ? readUnitWatcher(w, env, services) : readLogWatcher(w, env, services)), { ...never(), state: 'unknown', source: 'none' });
  }
  return compose({
    now, reads,
    standing: await part(standingList, []), sessions: await part(() => sessionNames(env), null),
    builds: await part(() => readBuilds(env), []), rules: await part(contractRules, {}),
  });
}

// ------------------------------------------------------------------ run one pass now

/**
 * One pass of a watcher now, through the pipeline's own service switch (deploy/pipeline-status/service-act.mjs run):
 * on the VPS it starts the unit or the cron job's own command; in the console's container it files the request the
 * VPS picks up within seconds. Needs `confirm`. → { ok, watcher, service, say, requested? } | { ok: false, code, why }.
 */
export async function runWatcher(id, { confirm = false, by = 'cli', env = process.env } = {}) {
  const def = watcherOf(id);
  if (!def) return { ok: false, code: 'not_found', why: `no watcher is called "${str(id, 60)}" (${WATCHER_IDS.join(', ')})` };
  if (confirm !== true) return { ok: false, code: 'confirm', why: `running ${def.label} now needs confirm` };
  try {
    const A = await mod('deploy/pipeline-status/service-act.mjs');
    const out = await A.act(def.service, 'run', { by: str(by, 80) || 'cli', confirm: true, env });
    return { ...out, ok: out?.ok !== false, watcher: def.id, service: def.service };
  } catch (e) {
    return { ok: false, code: ['not_found', 'invalid', 'confirm'].includes(e?.code) ? e.code : 'failed', why: str(e?.message || e, 300), watcher: def.id, service: def.service };
  }
}

// ------------------------------------------------------------------ CLI

const ago = (isoAt, now) => { const t = Date.parse(isoAt || ''); if (!Number.isFinite(t)) return 'never'; const m = Math.max(0, Math.round((now - t) / 60000)); return m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
export function lines(doc) {
  const now = Date.parse(doc.at);
  const out = doc.watchers.map((w) => `${w.stale ? '!' : w.lastResult === 'failed' ? 'x' : ' '} ${w.label.padEnd(30)} ${w.lastResult.padEnd(6)} ${ago(w.lastPassAt, now).padEnd(11)} ${w.stale ? `STALE (over ${w.staleAfterMin} min) ` : ''}${w.lastLine}`.trimEnd());
  out.push(doc.standingSessions.length ? `Standing sessions: ${doc.standingSessions.map((s) => `${s.id} ${s.running == null ? '(not seen from here)' : s.running ? 'running' : 'not running'}`).join(' · ')}` : 'Standing sessions: none listed');
  out.push(doc.stuck.length ? `Stuck: ${doc.stuck.map((s) => `${s.build} at ${s.status} for ${s.minutes} min`).join(' · ')}` : 'Stuck: nothing');
  return out;
}

async function main(argv) {
  const json = argv.includes('--json');
  const flag = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : ''; };
  const pos = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--by');
  const cmd = pos[0] || 'status';
  if (cmd === 'status') {
    const doc = await statusNow();
    console.log(json ? JSON.stringify(doc) : lines(doc).join('\n'));
    return 0;
  }
  if (cmd === 'watchers') {
    console.log(json ? JSON.stringify({ ok: true, watchers: WATCHERS }) : WATCHERS.map((w) => `${w.id.padEnd(18)} ${w.every.padEnd(28)} stale after ${w.staleAfterMin} min`).join('\n'));
    return 0;
  }
  if (cmd === 'run') {
    const out = await runWatcher(pos[1], { confirm: argv.includes('--yes'), by: flag('by') || 'cli' });
    console.log(json ? JSON.stringify(out) : out.ok ? out.say || `${out.watcher}: a pass was started` : `refused: ${out.why}`);
    return out.ok ? 0 : out.code === 'confirm' ? 3 : out.code === 'not_found' || out.code === 'invalid' ? 2 : 1;
  }
  console.error('usage: status.mjs [status] [--json] | run <watcher> --yes [--by who] [--json] | watchers [--json]');
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`watchdog-status: ${e?.message || e}`); process.exitCode = 1; });
}
