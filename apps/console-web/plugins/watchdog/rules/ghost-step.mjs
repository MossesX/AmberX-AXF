/**
 * ghost-step — the Watchdog rule for a step that says `building` with nothing running it (pure, no I/O).
 *
 * Seen Dec 4 2026: B-0003 step s8's session ended at 4:20 PM ET (exit 129, hangup) and the step stayed `building`
 * for about a day. The overrun check only judges a step against its time estimate while its log is still being
 * written, so it kept answering "1 building step(s), 0 overrun(s)". A step with no live session is not running
 * late: it is not running at all.
 *
 * Rule: a step marked `building` with no live session — no tmux session and no `claude` process for that build and
 * step — for more than `settings.ghostStepMinutes` (default 5) is a ghost. It is reset and relaunched, and it counts
 * as stale whatever its time estimate says (the estimate is never consulted).
 *
 *   findGhostSteps({ builds, tmuxSessions, claudeProcesses, now, settings })
 *     builds           [{ id, status, deleted, steps: [{ id, status, tmux, statusAt, statusLog: [{ status, at }],
 *                        lastSeenAt?, endedAt?, exitCode? }] }]
 *     tmuxSessions     [name | { name }]                      every live tmux session (null / not a list = unreadable)
 *     claudeProcesses  [{ pid, session, build, step, args }]  every live claude process; build/step from the process's
 *                                                             AXF_BUILD_ID / AXF_BUILD_STEP (null / not a list = unreadable)
 *     now              epoch ms, ISO string or Date (default Date.now())
 *     settings         { ghostStepMinutes }
 *   → [{ buildId, stepId, session, lastSeenAt, minutesDead, action: 'reset-relaunch', reason }]
 *     The list always carries `unreadable` (boolean) and `why` (string, when unreadable). When the builds, the tmux
 *     sessions or the claude processes cannot be read the list is empty: with no session list every step would look
 *     dead, so nothing is judged that pass and the caller raises the flag instead.
 *
 * The Pipeline Autofixer is never returned: its builds (autofix-*), its sessions (axf-autofix-*) and anything naming
 * pipeline-autofixer are skipped whatever else is true.
 */

export const RULE = 'ghost-step';
export const ACTION = 'reset-relaunch';
export const DEFAULT_GHOST_STEP_MINUTES = 5;

const MIN = 60e3;
const CLOSED = new Set(['landed', 'complete', 'completed', 'built', 'archived', 'rejected', 'cancelled', 'canceled']);
const AUTOFIXER_NAME = /pipeline-autofixer/i;
const AUTOFIX_SESSION = /^axf-autofix-/i;
const AUTOFIX_BUILD = /^autofix-/i;

const str = (v) => (v == null ? '' : String(v));
const ms = (t) => {
  if (t instanceof Date) return t.getTime();
  if (typeof t === 'number') return Number.isFinite(t) ? t : NaN;
  const n = Date.parse(str(t));
  return Number.isFinite(n) ? n : NaN;
};

/** Is this build, session or step the Pipeline Autofixer's? */
export function isAutofixer(b, s) {
  const id = str(b?.id);
  if (AUTOFIX_BUILD.test(id) || AUTOFIXER_NAME.test(id) || AUTOFIXER_NAME.test(str(b?.alias)) || AUTOFIXER_NAME.test(str(b?.source))) return true;
  const t = str(s?.tmux);
  return AUTOFIX_SESSION.test(t) || AUTOFIXER_NAME.test(t);
}

/** The session names a step's run may live under: the one its record carries, and the dispatcher's axf-<build>--<step>[--<agent>]. */
export function sessionMatches(b, s, name) {
  const n = str(name);
  if (!n) return false;
  if (s?.tmux && n === str(s.tmux)) return true;
  const base = `${b.id}--${s.id}`;
  return n === base || n === `axf-${base}` || n.startsWith(`axf-${base}--`);
}

/** Does this claude process run this build's step? */
function processMatches(b, s, p) {
  if (!p) return false;
  if (str(p.build) === b.id && str(p.step) === s.id) return true;
  if (p.session && sessionMatches(b, s, p.session)) return true;
  const args = Array.isArray(p.args) ? p.args.join(' ') : str(p.args);
  const base = `${b.id}--${s.id}`;
  return args ? new RegExp(`(^|\\s)--name\\s+(axf-)?${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|--|$)`).test(args) : false;
}

/** When the step's current run started building: its last `building` line in the status log, else statusAt. */
function startedAtOf(s) {
  const log = (Array.isArray(s?.statusLog) ? s.statusLog : []).filter((l) => l?.status === 'building');
  return log.length ? log[log.length - 1].at : s?.statusAt;
}

/** The last moment the step's run was known to be alive: the latest of its heartbeat, its recorded end and its start. */
export function lastSeenOf(s) {
  const times = [s?.lastSeenAt, s?.beatAt, s?.heartbeatAt, s?.endedAt, s?.exitAt, s?.sessionEndedAt, startedAtOf(s)].map(ms).filter(Number.isFinite);
  return times.length ? Math.max(...times) : NaN;
}

const result = (list, unreadable, why = '') => Object.assign(list, { unreadable, ...(why ? { why } : {}) });

export function findGhostSteps({ builds, tmuxSessions, claudeProcesses, now = Date.now(), settings = {} } = {}) {
  const unread = [];
  if (!Array.isArray(builds)) unread.push('builds');
  if (!Array.isArray(tmuxSessions)) unread.push('tmux sessions');
  if (!Array.isArray(claudeProcesses)) unread.push('claude processes');
  if (unread.length) return result([], true, `could not read the ${unread.join(', the ')}: nothing judged this pass`);

  const t = ms(now);
  if (!Number.isFinite(t)) return result([], true, 'no usable clock: nothing judged this pass');
  const g = Number(settings?.ghostStepMinutes);
  const graceMin = Number.isFinite(g) && g >= 0 ? g : DEFAULT_GHOST_STEP_MINUTES;

  const names = tmuxSessions.map((x) => (x && typeof x === 'object' ? str(x.name) : str(x))).filter(Boolean);
  const out = [];
  for (const b of builds) {
    if (!b || typeof b.id !== 'string' || !b.id || b.deleted || CLOSED.has(str(b.status))) continue;
    for (const s of Array.isArray(b.steps) ? b.steps : []) {
      if (!s || s.status !== 'building' || !s.id) continue;
      if (isAutofixer(b, s)) continue;
      if (names.some((n) => sessionMatches(b, s, n))) continue;
      if (claudeProcesses.some((p) => processMatches(b, s, p))) continue;
      const seen = lastSeenOf(s);
      // no time at all on a building step: it cannot be shown to be inside the grace window, so it is past it
      const deadMs = Number.isFinite(seen) ? t - seen : Infinity;
      if (!(deadMs > graceMin * MIN)) continue;
      const minutesDead = Number.isFinite(deadMs) ? Math.floor(deadMs / MIN) : null;
      const session = str(s.tmux) || `axf-${b.id}--${s.id}`;
      const lastSeenAt = Number.isFinite(seen) ? new Date(seen).toISOString() : null;
      const exit = s.exitCode != null ? `, exit ${s.exitCode}` : '';
      out.push({
        buildId: b.id, stepId: s.id, session, lastSeenAt, minutesDead, action: ACTION,
        reason: `${b.id} ${s.id} is marked building but has no live session (no tmux session, no claude process) `
          + `${minutesDead == null ? 'and no recorded time' : `for ${minutesDead} min`} (${session}${exit}`
          + `${lastSeenAt ? `, last seen ${lastSeenAt}` : ''}), past the ${graceMin} min grace: `
          + 'a ghost step, stale whatever its estimate says; reset and relaunch',
      });
    }
  }
  return result(out, false);
}
