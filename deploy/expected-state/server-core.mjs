/**
 * The guard and the server watch (expected-state-guard@1): pure decisions, no I/O. The runner is guard.mjs (a systemd
 * timer every 2 minutes, axf-expected-state-guard.timer).
 *
 *   guardOf(facts, settings, prev)     the watchdog itself: units not active → re-enable them; no pass for too long →
 *                                      start one; down ↔ back up transitions → one phone alert each
 *   serverOf(facts, settings, prev)    the server: disk filling up (Docker build cache, old build folders, old backups:
 *                                      cleaned in that order), load above cores × loadFactor (kills only leftovers of
 *                                      builds that are not on the expected-state list), the console down (restarted on
 *                                      the second check in a row), and back up
 *   alertOfGuard(run)                  the phone alerts for one guard run (POST /api/alerts, source pipeline)
 *
 * Facts (gathered by guard.mjs):
 *   { at, watchdog: { timer, path: 'active'|'inactive'|…, lastAt }, disk: [{ mount, usePct, availGb }], load: [l1, l5, l15],
 *     cores, top: [{ pid, cpu, args, ageSec, cwd }], console: { up, why }, dockerCacheGb,
 *     buildDirs: [{ path, build, status, allowed, ageDays, inUse }], backups: [{ path, ageDays, sizeGb }] }
 * Previous state (guard-state.json): { watchdogDown: '' | iso, consoleDown: '' | iso, consoleMisses, loadHigh, diskHigh }.
 *
 * Never touched: anything with pipeline-autofixer in its command line or path (as the watchdog), anything on the
 * expected-state list, a build folder a tmux session or process still uses.
 */
export const SCHEMA = 'expected-state-guard@1';
export const RUN_FRAME = 'expected-state-guard-run@1';
export const NEVER_TOUCH = /pipeline-autofixer/i;
/** A pass is late after this many intervals (plus LATE_SLACK_MIN). */
export const LATE_INTERVALS = 2;
export const LATE_SLACK_MIN = 5;
/** Build folders of finished builds older than this are cleaned when the disk is high. */
export const OLD_BUILD_DAYS = 3;
export const FINISHED = Object.freeze(['landed', 'complete', 'completed', 'archived', 'deleted', 'failed', 'cancelled', 'missing']);
/** Backups: the newest BACKUP_KEEP always stay; older than BACKUP_DAYS go when the disk is high. */
export const BACKUP_KEEP = 3;
export const BACKUP_DAYS = 7;
/** A leftover process is killed for load only when it has burned CPU this long and this hard. */
export const HOG_MIN_SEC = 30 * 60;
export const HOG_CPU = 50;
/** The console is restarted on this many failed checks in a row. */
export const CONSOLE_MISSES = 2;
/** Reasons a phone alert goes out (notify types in the build orchestrator's notify.json). */
export const KEYS = Object.freeze({ health: 'expected-state:health:', server: 'expected-state:server:' });

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
const minutes = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60000));

/** The watchdog itself. → { actions, state, events } */
export function guardOf(facts, settings, prev = {}) {
  const f = obj(facts); const s = obj(settings); const p = obj(prev); const at = f.at || new Date().toISOString();
  const w = obj(f.watchdog);
  const actions = []; const events = [];
  const state = { ...p };
  if (s.enabled === false) { // switched off on purpose: not "down"
    if (p.watchdogDown) { state.watchdogDown = ''; events.push({ kind: 'watchdog-up', why: 'switched off on purpose', since: p.watchdogDown }); }
    return { actions, state, events };
  }
  const reasons = [];
  for (const u of ['timer', 'path']) if (w[u] && w[u] !== 'active') { reasons.push(`its ${u} unit is ${w[u]}`); actions.push({ kind: 'enable-unit', unit: u, why: `the watchdog's ${u} unit is ${w[u]}` }); }
  const lateMin = (Number(s.intervalMin) || 20) * LATE_INTERVALS + LATE_SLACK_MIN;
  const age = w.lastAt ? minutes(w.lastAt, at) : null;
  if (age === null || age > lateMin) { reasons.push(age === null ? 'it has never run a pass' : `no pass for ${age} min (late after ${lateMin})`); actions.push({ kind: 'start-pass', why: reasons.at(-1) }); }
  if (reasons.length && !p.watchdogDown) { state.watchdogDown = at; events.push({ kind: 'watchdog-down', why: reasons.join('; '), since: at }); }
  else if (!reasons.length && p.watchdogDown) { state.watchdogDown = ''; events.push({ kind: 'watchdog-up', why: `back after ${minutes(p.watchdogDown, at)} min`, since: p.watchdogDown }); }
  return { actions, state, events };
}

/** The server. → { actions, state, events, findings } */
export function serverOf(facts, settings, prev = {}) {
  const f = obj(facts); const s = obj(settings); const p = obj(prev); const at = f.at || new Date().toISOString();
  const actions = []; const events = []; const findings = [];
  const state = { ...p };
  if (s.serverWatch === false) return { actions, state, events, findings };
  const clean = s.cleanup !== false;

  // disk: the fullest watched mount over diskPct → clean in order of least harm
  const diskPct = Number(s.diskPct) || 85;
  const full = arr(f.disk).filter((d) => Number(d.usePct) >= diskPct).sort((a, b) => b.usePct - a.usePct);
  if (full.length) {
    const d = full[0];
    findings.push({ kind: 'disk', why: `${d.mount} is ${d.usePct}% full (${d.availGb ?? '?'} GB free; the line is ${diskPct}%)` });
    if (clean) {
      if (Number(f.dockerCacheGb) > 0.5) actions.push({ kind: 'docker-prune', why: `Docker build cache holds ${f.dockerCacheGb} GB` });
      for (const b of arr(f.buildDirs)) {
        if (NEVER_TOUCH.test(b.path) || b.allowed || b.inUse) continue;
        if (!FINISHED.includes(String(b.status || 'missing')) || Number(b.ageDays) < OLD_BUILD_DAYS) continue;
        actions.push({ kind: 'remove-build-dir', path: b.path, build: b.build, why: `build ${b.build || '?'} is ${b.status || 'not in the store'}, folder untouched ${b.ageDays} days` });
      }
      const backups = arr(f.backups).slice().sort((a, b) => a.ageDays - b.ageDays);
      for (const x of backups.slice(BACKUP_KEEP)) if (Number(x.ageDays) >= BACKUP_DAYS && !NEVER_TOUCH.test(x.path)) actions.push({ kind: 'remove-backup', path: x.path, why: `backup ${x.ageDays} days old (${x.sizeGb ?? '?'} GB); the newest ${BACKUP_KEEP} stay` });
    }
    if (!p.diskHigh) { state.diskHigh = at; events.push({ kind: 'disk-high', why: findings.at(-1).why }); }
  } else if (p.diskHigh) { state.diskHigh = ''; events.push({ kind: 'disk-ok', why: `disk back under ${diskPct}%`, since: p.diskHigh }); }

  // load: the 5-minute load over cores × loadFactor → kill only leftovers of builds that are not allowed
  const cores = Math.max(1, Number(f.cores) || 1); const factor = Number(s.loadFactor) || 2;
  const l5 = Number(arr(f.load)[1]);
  if (Number.isFinite(l5) && l5 > cores * factor) {
    const hogs = arr(f.top).filter((t) => Number(t.cpu) >= HOG_CPU).slice(0, 5);
    findings.push({ kind: 'load', why: `load ${l5.toFixed(1)} on ${cores} cores (the line is ${cores * factor}); busiest: ${hogs.map((t) => `${t.pid} ${String(t.args).slice(0, 60)} ${t.cpu}%`).join(', ') || 'none over ' + HOG_CPU + '%'}` });
    if (clean) {
      for (const t of hogs) {
        if (NEVER_TOUCH.test(`${t.args} ${t.cwd ?? ''}`) || Number(t.ageSec) < HOG_MIN_SEC) continue;
        const dir = arr(f.buildDirs).find((b) => b.path && (String(t.cwd ?? '').startsWith(b.path) || String(t.args).includes(b.path)));
        if (!dir || dir.allowed) continue; // only leftovers of builds not on the list: anything else is reported
        actions.push({ kind: 'kill-hog', pid: t.pid, build: dir.build, why: `${t.cpu}% CPU for ${Math.round(t.ageSec / 60)} min in the folder of build ${dir.build}, which is not on the expected-state list` });
      }
    }
    if (!p.loadHigh) { state.loadHigh = at; events.push({ kind: 'load-high', why: findings.at(-1).why }); }
  } else if (p.loadHigh && Number.isFinite(l5)) { state.loadHigh = ''; events.push({ kind: 'load-ok', why: `load ${l5.toFixed(1)} on ${cores} cores`, since: p.loadHigh }); }

  // the console
  const c = obj(f.console);
  if (c.up === false) {
    state.consoleMisses = (Number(p.consoleMisses) || 0) + 1;
    findings.push({ kind: 'console', why: `the console did not answer (${c.why || 'no answer'}), ${state.consoleMisses} check${state.consoleMisses === 1 ? '' : 's'} in a row` });
    if (!p.consoleDown) { state.consoleDown = at; events.push({ kind: 'console-down', why: findings.at(-1).why, since: at }); }
    if (clean && state.consoleMisses === CONSOLE_MISSES) actions.push({ kind: 'restart-console', why: `no answer ${CONSOLE_MISSES} checks in a row` });
  } else if (c.up === true) {
    state.consoleMisses = 0;
    if (p.consoleDown) { state.consoleDown = ''; events.push({ kind: 'console-up', why: `back after ${minutes(p.consoleDown, at)} min`, since: p.consoleDown }); }
  }
  return { actions, state, events, findings };
}

/** One plain line per guard action (the log and the alert). */
export function line(a) {
  const verb = { 'enable-unit': `re-enabled the watchdog's ${a.unit} unit`, 'start-pass': 'started a watchdog pass', 'docker-prune': 'cleared the Docker build cache',
    'remove-build-dir': `removed ${a.path}`, 'remove-backup': `removed ${a.path}`, 'kill-hog': `stopped process ${a.pid}`, 'restart-console': 'restarted the console' }[a.kind] ?? a.kind;
  return `${verb}: ${a.why}${a.ok === false ? ` · FAILED: ${a.error || 'no answer'}` : a.freedGb ? ` · freed ${a.freedGb} GB` : ''}`;
}

const TITLE = { 'watchdog-down': 'VPS watchdog is down', 'watchdog-up': 'VPS watchdog is back up', 'disk-high': 'VPS disk filling up', 'disk-ok': 'VPS disk back to normal',
  'load-high': 'VPS load is high', 'load-ok': 'VPS load back to normal', 'console-down': 'Console is down', 'console-up': 'Console is back up' };
const HEALTH = new Set(['watchdog-down', 'watchdog-up']);

/** The phone alerts for one guard run: one per event (down, back up, disk, load, console), plus one for cleanups done
 *  without an event this run. Source pipeline; key expected-state:health:<kind>:<since> or expected-state:server:… */
export function alertOfGuard(run) {
  const r = obj(run); const did = arr(r.actions).filter((a) => a.kind !== 'start-pass' || a.ok === false);
  const body = (why) => [why, ...did.map((a) => `• ${line(a)}`)].filter(Boolean).join('\n').slice(0, 1500);
  const out = arr(r.events).map((e) => ({
    source: 'pipeline', key: `${HEALTH.has(e.kind) ? KEYS.health : KEYS.server}${e.kind}:${e.since || r.at}`,
    severity: /-down$|-high$/.test(e.kind) ? (e.kind === 'console-down' || e.kind === 'watchdog-down' ? 'critical' : 'warning') : 'info',
    title: TITLE[e.kind] ?? e.kind, body: body(e.why), link: 'view:expected-state',
    meta: { kind: HEALTH.has(e.kind) ? 'expected-state.health' : 'expected-state.server', event: e.kind, actions: did.length }, // flat: the console refuses nested meta (422)
  }));
  if (!out.length && did.some((a) => a.kind !== 'start-pass')) {
    out.push({ source: 'pipeline', key: `${KEYS.server}cleanup:${r.at}`, severity: did.some((a) => a.ok === false) ? 'warning' : 'info', title: 'VPS cleaned up', body: body(''), link: 'view:expected-state', meta: { kind: 'expected-state.server', event: 'cleanup', actions: did.length } });
  }
  return out;
}
