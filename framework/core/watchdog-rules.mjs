/**
 * watchdog-rules@1 — the six rules every watcher follows, as one pure core. IO-free, no clock: time comes in as `now`.
 *
 * Brett, Dec 7 2026 (voice, the Tighten Up Watchdog review, rules 1 to 6, all "keep"):
 *   1 real-state        the watchdog checks what is really running (slots and live sessions), not labels
 *   2 no-progress       stuck means no progress, not a clock running out
 *   3 watch-the-watcher something watches the watchdog: a heartbeat check alerts when one dies or stalls
 *   4 no-junk-fixes     no junk fix builds: log and alert instead; a fix goes to Pending only when the same problem repeats
 *   5 reason-to-spend   no spending without a reason: every retry, relaunch, account switch or fix session needs a
 *                       checked reason, logged first
 *   6 logged-and-pushed every watchdog action is logged and pushed to the phone (FYIs batched, what needs Brett at once)
 *
 * "There are several watchers by name ... Rules 1 to 6 have to cover all of them" (review, rule 76): `WATCHERS` names
 * them and every rule judges every one of them the same way. This module decides; it does nothing. A watcher asks
 * `gate()` before it acts, writes what it did with `evidence()` attached, and anything (a cron, CI, the console) can
 * replay `evaluate()` over what happened. Spec: framework/spec/WATCHDOG-RULES.md; golden cases:
 * framework/spec/fixtures/watchdog-rules.json (framework/spec/check-watchdog-rules.mjs, `--write` regenerates).
 *
 * The world (`normWorld`), four lists and a clock:
 *   sessions  { id, build, step, label, known, pid, tmux, startedAt, lastOutputAt, lastSeenAt, limit, stoppedBy, stoppedAt }
 *             pid / tmux: true | false | null (null = not probed). label = what a store or a row SAYS (never decides).
 *             known = it belongs to an open build (false = an unknown session). limit: usage | auth | ''.
 *   slots     { id, session, build, pid, lastSeenAt }            an agent slot and who holds it
 *   logs      three kinds of entry:
 *             { kind: 'session', session, lastLineAt }           a session's own log: when it last wrote a line
 *             { kind: 'heartbeat', watcher, at }                 a watcher's beat, one per pass
 *             { kind: 'action', id, watcher, at, action, target: { session, build, slot, watcher }, problem, to,
 *               attempt, reason: { cause, text, measure }, checked, push: { mode, at, batch, delivered } }
 *   builds    { id, status, kind, filedBy, queuedBy, problem, lastProgressAt }
 *
 * `checked` on an action is the evidence the watcher looked at before it acted (`evidence()` builds it): { slot, log,
 * pid, tmux, startedAt, lastOutputAt, lastSeenAt, known, limit }. `slot` and `log` are null when it looked and found
 * none, and absent when it never looked: that difference is rule 1.
 *
 * A verdict: { rule, n, ok, findings: [{ rule, level, code, watcher, action, target, text }] }. Levels:
 *   breach  a watcher broke the rule (ok = false)
 *   due     the rule says someone owes an action now (a ghost to clear, an alert to send); ok stays true
 *   noted   seen and already handled (a watcher is down and Brett was told)
 */

export const SCHEMA = 'watchdog-rules@1';

/** Every watcher by name. `beat` = minutes between passes (rule 3 allows `beatMisses` missed passes). */
export const WATCHERS = [
  { id: 'build-watchdog', beat: 1, what: 'The build orchestrator\'s watchdog: build sessions, stuck statuses, left-over rows (build-watchdog@1).' },
  { id: 'expected-state', beat: 1, what: 'The expected-state watchdog: what runs on the VPS against the one build ID; the one doer that clears stale slot holders.' },
  { id: 'expected-state-guard', beat: 1, what: 'The expected-state guard and server watch.' },
  { id: 'build-id', beat: 1, what: 'The build-ID watchdog: nothing runs without a build ID.' },
  { id: 'pipeline', beat: 1, what: 'The Pipeline 2.0 watchdog pass, layer 2 (stuck statuses, dead sessions, usage limits).' },
  { id: 'pipeline-layer-3', beat: 5, what: 'Pipeline 2.0 layer 3: watches the orchestrator tick and layer 2.' },
  { id: 'audits', beat: 30, what: 'The store audits (builds store verify, model gate, build origin).' },
  { id: 'overnight-check-in', beat: 60, what: 'The overnight check-in.' },
];
export const WATCHER_IDS = WATCHERS.map((w) => w.id);
/** Who may write an action without being a watcher: the rule 3 heartbeat check (a cron watches nothing else). */
export const HEARTBEAT_CHECK = 'heartbeat-check';

/**
 * Every action a watcher can take. spend = it costs Claude usage (rule 5); urgent = it needs Brett, pushed at once
 * (rule 6; the rest are FYIs, batched); stops = it ends or clears something that may be alive (rules 1 and 2).
 */
export const ACTIONS = {
  'stop-session': { stops: true }, 'clear-slot': { stops: true }, 'reset-row': { stops: true },
  retry: { spend: true }, relaunch: { spend: true }, 'switch-account': { spend: true }, 'fix-session': { spend: true },
  'file-fix': {}, alert: {},
  'give-up': { urgent: true }, 'fix-failed': { urgent: true }, 'line-stopped': { urgent: true }, 'watcher-down': { urgent: true },
};
export const ACTION_IDS = Object.keys(ACTIONS);
export const SPEND_ACTIONS = ACTION_IDS.filter((a) => ACTIONS[a].spend);
export const URGENT_ACTIONS = ACTION_IDS.filter((a) => ACTIONS[a].urgent);
export const STOP_ACTIONS = ACTION_IDS.filter((a) => ACTIONS[a].stops);

/** Why a watcher acts. dead = nothing is alive; stuck = alive with no progress; account = the account, not the build. */
export const CAUSES = {
  dead: ['session-dead', 'exit-killed', 'exit-oom', 'exit-failed', 'exit-clean', 'pid-gone', 'tmux-missing', 'crash'],
  stuck: ['no-progress', 'hung'],
  account: ['usage-limit', 'auth-failed'],
  unknown: ['unknown-session'],
  own: ['step-failed', 'ci-red', 'tests-failed'],
  other: ['stale-slot', 'stale-row', 'repeat-problem', 'watcher-down'],
};
export const CAUSE_IDS = Object.values(CAUSES).flat();
/** A retry is only for a session that died for an outside reason (review, rule 79). */
export const OUTSIDE_CAUSES = [...CAUSES.dead, ...CAUSES.stuck, ...CAUSES.account];
/** Rule 2: these are clocks on a label, never a measure of progress ("last-changed is info only"). */
export const CLOCK_MEASURES = ['updatedAt', 'statusAt', 'last-changed', 'timeout', 'deadline', 'age'];
export const PROGRESS_MEASURES = ['output', 'last-seen-alive', 'log', 'step-ticked'];
export const RUNNING_STATUSES = ['running', 'building', 'waiting', 'fixing'];
export const LEVELS = ['breach', 'due', 'noted'];

/** The watchdog settings rules 1 to 6 read (review, rules 77 to 83); values Brett kept. */
export const DEFAULTS = {
  staleMin: 20, // rule 2's measure: minutes with no output
  graceMin: 3, // a session that just started is left alone
  maxRetries: 3, // the one retry number
  cooldownMin: 5, // a recovered build is left alone
  beatMisses: 5, // rule 3: a watcher is down after this many missed passes
  fixRepeat: 2, // rule 4: a fix is filed when the same problem was seen this many times ...
  fixWindowMin: 1440, // ... inside this window
  urgentMaxMin: 2, // rule 6: what needs Brett is on the phone within this
  batchMaxMin: 15, // rule 6: an FYI waits for its batch no longer than this
  accountsMode: 'multi', // one | multi (review, rules 33 and 82)
  slotClearer: 'expected-state', // review, rule 71 merged into 1: one doer clears stale slot holders
};

const str = (v) => (typeof v === 'string' ? v : '');
const tri = (v) => (v === true || v === false ? v : null);
const posInt = (v, d) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : d);
const ms = (iso) => { const t = Date.parse(str(iso)); return Number.isFinite(t) ? t : null; };
/** Whole minutes from `a` to `b`; null when either is missing. */
export const minutesBetween = (a, b) => { const x = ms(a); const y = ms(b); return x == null || y == null ? null : Math.floor((y - x) / 60000); };
const newest = (...isos) => isos.filter((i) => ms(i) != null).sort((a, b) => ms(a) - ms(b)).pop() ?? '';

export function normSettings(s = {}) {
  const o = s && typeof s === 'object' ? s : {};
  return {
    staleMin: posInt(o.staleMin, DEFAULTS.staleMin), graceMin: posInt(o.graceMin, DEFAULTS.graceMin),
    maxRetries: posInt(o.maxRetries, DEFAULTS.maxRetries), cooldownMin: posInt(o.cooldownMin, DEFAULTS.cooldownMin),
    beatMisses: posInt(o.beatMisses, DEFAULTS.beatMisses), fixRepeat: posInt(o.fixRepeat, DEFAULTS.fixRepeat),
    fixWindowMin: posInt(o.fixWindowMin, DEFAULTS.fixWindowMin), urgentMaxMin: posInt(o.urgentMaxMin, DEFAULTS.urgentMaxMin),
    batchMaxMin: posInt(o.batchMaxMin, DEFAULTS.batchMaxMin), accountsMode: o.accountsMode === 'one' ? 'one' : 'multi',
    slotClearer: WATCHER_IDS.includes(o.slotClearer) ? o.slotClearer : DEFAULTS.slotClearer,
  };
}

const normSession = (s = {}) => ({
  id: str(s.id), build: str(s.build), step: str(s.step), label: str(s.label), known: s.known !== false,
  pid: tri(s.pid), tmux: tri(s.tmux), startedAt: str(s.startedAt), lastOutputAt: str(s.lastOutputAt), lastSeenAt: str(s.lastSeenAt),
  limit: s.limit === 'usage' || s.limit === 'auth' ? s.limit : '', stoppedBy: str(s.stoppedBy), stoppedAt: str(s.stoppedAt),
});
const normSlot = (s = {}) => ({ id: str(s.id), session: str(s.session), build: str(s.build), pid: tri(s.pid), lastSeenAt: str(s.lastSeenAt) });
const normBuild = (b = {}) => ({
  id: str(b.id), status: str(b.status), kind: str(b.kind) || 'build', filedBy: str(b.filedBy), queuedBy: str(b.queuedBy),
  problem: str(b.problem), lastProgressAt: str(b.lastProgressAt),
});
function normChecked(c) {
  if (!c || typeof c !== 'object') return null;
  const out = {};
  if ('slot' in c) out.slot = c.slot ? { id: str(c.slot.id), pid: tri(c.slot.pid), lastSeenAt: str(c.slot.lastSeenAt) } : null;
  if ('log' in c) out.log = c.log ? { lastLineAt: str(c.log.lastLineAt) } : null;
  return {
    ...out, pid: tri(c.pid), tmux: tri(c.tmux), startedAt: str(c.startedAt), lastOutputAt: str(c.lastOutputAt), lastSeenAt: str(c.lastSeenAt),
    progressAt: str(c.progressAt), known: c.known !== false, limit: c.limit === 'usage' || c.limit === 'auth' ? c.limit : '',
  };
}
function normLog(l = {}, i = 0) {
  if (l.kind === 'session') return { kind: 'session', session: str(l.session), lastLineAt: str(l.lastLineAt) };
  if (l.kind === 'heartbeat') return { kind: 'heartbeat', watcher: str(l.watcher), at: str(l.at) };
  const t = l.target && typeof l.target === 'object' ? l.target : {};
  const r = l.reason && typeof l.reason === 'object' ? l.reason : {};
  const p = l.push && typeof l.push === 'object' ? l.push : {};
  return {
    kind: 'action', id: str(l.id) || `a${i + 1}`, watcher: str(l.watcher), at: str(l.at), action: str(l.action),
    target: { session: str(t.session), build: str(t.build), slot: str(t.slot), watcher: str(t.watcher) },
    problem: str(l.problem), to: str(l.to), attempt: Number.isInteger(l.attempt) ? l.attempt : null,
    reason: { cause: str(r.cause), text: str(r.text), measure: str(r.measure) }, checked: normChecked(l.checked),
    push: { mode: p.mode === 'now' || p.mode === 'batch' ? p.mode : '', at: str(p.at), batch: str(p.batch), delivered: tri(p.delivered) },
  };
}

/** The world every rule reads, with every field present. Unknown fields are dropped; nothing is invented. */
export function normWorld(w = {}) {
  const arr = (v) => (Array.isArray(v) ? v : []);
  return {
    now: str(w.now), sessions: arr(w.sessions).map(normSession), slots: arr(w.slots).map(normSlot),
    logs: arr(w.logs).map(normLog), builds: arr(w.builds).map(normBuild),
  };
}

const actionsOf = (w) => w.logs.filter((l) => l.kind === 'action').sort((a, b) => (ms(a.at) ?? 0) - (ms(b.at) ?? 0));
const targetOf = (a) => (a.target.session ? `session:${a.target.session}` : a.target.slot ? `slot:${a.target.slot}` : a.target.build ? `build:${a.target.build}` : a.target.watcher ? `watcher:${a.target.watcher}` : '');
const finding = (rule, level, code, text, extra = {}) => ({ rule, level, code, watcher: '', action: '', target: '', ...extra, text });
const onAction = (rule, level, code, a, text) => finding(rule, level, code, text, { watcher: a.watcher, action: a.id, target: targetOf(a) });

/**
 * What a watcher has to look at before it touches a session: its agent slot, its log and its process, from the world as
 * it is now. Stored on the action as `checked`. slot / log are null when there is none (looked, found nothing).
 */
export function evidence(sessionId, world) {
  const w = normWorld(world);
  const s = w.sessions.find((x) => x.id === sessionId) ?? normSession({ id: sessionId, known: false });
  const slot = w.slots.find((x) => x.session === sessionId) ?? null;
  const log = w.logs.find((x) => x.kind === 'session' && x.session === sessionId) ?? null;
  const build = w.builds.find((b) => b.id === s.build);
  return {
    slot: slot ? { id: slot.id, pid: slot.pid, lastSeenAt: slot.lastSeenAt } : null, log: log ? { lastLineAt: log.lastLineAt } : null,
    pid: s.pid, tmux: s.tmux, startedAt: s.startedAt, lastOutputAt: s.lastOutputAt, lastSeenAt: s.lastSeenAt,
    progressAt: build ? build.lastProgressAt : '', known: s.known, limit: s.limit,
  };
}

/** Rule 2's measure: the newest sign of progress (output, a log line, the last-seen-alive stamp, a step ticked). */
export const progressAt = (c) => (c ? newest(c.lastOutputAt, c.log?.lastLineAt, c.lastSeenAt, c.progressAt) : '');
/** Signs of life from the slot and the log only (what rule 1 makes a watcher check): fresh inside staleMin at `at`. */
function slotLogLife(c, at, st) {
  const fresh = (iso) => { const m = minutesBetween(iso, at); return m != null && m < st.staleMin; };
  return Boolean(c && ((c.slot && (c.slot.pid === true || fresh(c.slot.lastSeenAt))) || (c.log && fresh(c.log.lastLineAt))));
}
/** Alive by any real signal at `at`: a process, a tmux session, a fresh slot beat, log line, output or last-seen stamp. */
export function isAlive(c, at, settings) {
  const st = normSettings(settings);
  if (!c) return false;
  const fresh = (iso) => { const m = minutesBetween(iso, at); return m != null && m < st.staleMin; };
  return c.pid === true || c.tmux === true || slotLogLife(c, at, st) || fresh(c.lastOutputAt) || fresh(c.lastSeenAt);
}
const sessionEvidence = (w, s) => {
  const slot = w.slots.find((x) => x.session === s.id) ?? null;
  const log = w.logs.find((x) => x.kind === 'session' && x.session === s.id) ?? null;
  const build = w.builds.find((b) => b.id === s.build);
  return { ...s, slot, log, progressAt: build ? build.lastProgressAt : '' };
};

// ---------------------------------------------------------------- rule 1
function realState(w, st) {
  const R = 'real-state'; const out = [];
  for (const a of actionsOf(w).filter((x) => ACTIONS[x.action]?.stops)) {
    const c = a.checked;
    if (a.action === 'clear-slot' && a.watcher !== st.slotClearer) out.push(onAction(R, 'breach', 'not-the-slot-clearer', a, `${a.watcher || 'someone'} cleared a slot: only ${st.slotClearer} clears stale slot holders.`));
    if (!c || !('slot' in c) || !('log' in c)) { out.push(onAction(R, 'breach', 'stop-unchecked', a, `${a.action} without checking the agent slot and the log first.`)); continue; }
    if (CAUSES.stuck.includes(a.reason.cause)) continue; // alive but hung: rule 2 judges it
    const live = CAUSES.unknown.includes(a.reason.cause) ? slotLogLife(c, a.at, st) : isAlive(c, a.at, st);
    if (live) out.push(onAction(R, 'breach', a.action === 'clear-slot' ? 'cleared-live-slot' : 'stopped-live-session', a, `${a.action} on something its slot or log showed alive (cause given: ${a.reason.cause || 'none'}).`));
  }
  const sessions = w.sessions.filter((s) => !s.stoppedAt).map((s) => sessionEvidence(w, s));
  for (const b of w.builds.filter((x) => RUNNING_STATUSES.includes(x.status))) {
    if (!sessions.some((s) => s.build === b.id && isAlive(s, w.now, st))) out.push(finding(R, 'due', 'ghost-running', `Build ${b.id} says ${b.status} and nothing is alive for it.`, { target: `build:${b.id}` }));
  }
  for (const sl of w.slots) {
    const s = sessions.find((x) => x.id === sl.session);
    const fresh = (minutesBetween(sl.lastSeenAt, w.now) ?? Infinity) < st.staleMin;
    if (sl.pid !== true && !fresh && !(s && isAlive(s, w.now, st))) out.push(finding(R, 'due', 'stale-slot', `Slot ${sl.id} is held by ${sl.session || 'nobody'} and nothing is alive behind it: ${st.slotClearer} clears it.`, { watcher: st.slotClearer, target: `slot:${sl.id}` }));
  }
  for (const s of sessions) {
    if (['ended', 'dead', 'stopped', 'failed', 'done'].includes(s.label) && isAlive(s, w.now, st)) out.push(finding(R, 'due', 'label-says-dead-but-alive', `Session ${s.id} is labelled ${s.label} and is alive: the label is wrong, the session is left alone.`, { target: `session:${s.id}` }));
  }
  return out;
}

// ---------------------------------------------------------------- rule 2
function noProgress(w, st) {
  const R = 'no-progress'; const out = [];
  for (const a of actionsOf(w).filter((x) => ACTIONS[x.action]?.stops || ACTIONS[x.action]?.spend)) {
    const c = a.checked;
    const started = c ? minutesBetween(c.startedAt, a.at) : null;
    if (started != null && started < st.graceMin) out.push(onAction(R, 'breach', 'inside-grace', a, `${a.action} ${started} min after the session started: it is left alone for ${st.graceMin} min.`));
    if (CLOCK_MEASURES.includes(a.reason.measure)) { out.push(onAction(R, 'breach', 'stuck-by-clock', a, `${a.action} because a clock ran out (${a.reason.measure}): stuck means no progress.`)); continue; }
    if (!CAUSES.stuck.includes(a.reason.cause)) continue;
    const last = progressAt(c);
    if (!last) { out.push(onAction(R, 'breach', 'stuck-unmeasured', a, `${a.action} for ${a.reason.cause} with no progress measured (no output, log line or last-seen stamp).`)); continue; }
    const quiet = minutesBetween(last, a.at);
    if (quiet < st.staleMin) out.push(onAction(R, 'breach', 'stuck-with-progress', a, `${a.action} for ${a.reason.cause}, but it made progress ${quiet} min before (stuck starts at ${st.staleMin} min).`));
  }
  for (const s of w.sessions.filter((x) => !x.stoppedAt).map((x) => sessionEvidence(w, x))) {
    if (s.pid !== true && s.tmux !== true) continue; // nothing running: rule 1's ghost, not a hung session
    const last = progressAt(s) || s.startedAt;
    const quiet = minutesBetween(last, w.now);
    const age = minutesBetween(s.startedAt, w.now);
    if (quiet != null && quiet >= st.staleMin && (age == null || age >= st.graceMin)) out.push(finding(R, 'due', 'hung-session', `Session ${s.id} is running and has made no progress for ${quiet} min.`, { target: `session:${s.id}` }));
  }
  return out;
}

// ---------------------------------------------------------------- rule 3
/** One row per watcher: its last beat, how old it is, whether it is down, and whether Brett was told since. */
export function heartbeats(world, settings, watchers = WATCHER_IDS) {
  const w = normWorld(world); const st = normSettings(settings);
  return watchers.map((id) => {
    const reg = WATCHERS.find((x) => x.id === id);
    const last = newest(...w.logs.filter((l) => l.kind === 'heartbeat' && l.watcher === id).map((l) => l.at));
    const ageMin = last ? minutesBetween(last, w.now) : null;
    const limitMin = (reg?.beat ?? 1) * st.beatMisses;
    const down = ageMin == null || ageMin > limitMin;
    const alerted = down && actionsOf(w).some((a) => a.action === 'watcher-down' && a.target.watcher === id && (!last || ms(a.at) >= ms(last)));
    return { watcher: id, lastBeat: last, ageMin, limitMin, down, alerted };
  });
}
function watchTheWatcher(w, st, opts) {
  const R = 'watch-the-watcher';
  return heartbeats(w, st, opts.watchers ?? WATCHER_IDS).filter((h) => h.down).map((h) => {
    const since = h.lastBeat ? `has not beaten for ${h.ageMin} min (limit ${h.limitMin})` : 'has never beaten';
    return h.alerted
      ? finding(R, 'noted', 'watcher-down', `Watcher ${h.watcher} ${since}; Brett was told.`, { watcher: h.watcher, target: `watcher:${h.watcher}` })
      : finding(R, 'due', 'alert-watcher-down', `Watcher ${h.watcher} ${since}: alert Brett at once.`, { watcher: HEARTBEAT_CHECK, target: `watcher:${h.watcher}` });
  });
}

// ---------------------------------------------------------------- rule 4
const openBuild = (b) => !['landed', 'done', 'removed', 'archived', 'deleted'].includes(b.status);
/** How many times `problem` was seen up to `at` inside the window (every logged action that names it, but the filing). */
export function occurrences(world, problem, at, settings) {
  const w = normWorld(world); const st = normSettings(settings);
  return actionsOf(w).filter((a) => a.problem === problem && a.action !== 'file-fix')
    .filter((a) => { const m = minutesBetween(a.at, at); return m != null && m >= 0 && m <= st.fixWindowMin; }).length;
}
function noJunkFixes(w, st) {
  const R = 'no-junk-fixes'; const out = []; const acts = actionsOf(w);
  const filings = acts.filter((a) => a.action === 'file-fix');
  for (const a of filings) {
    if (CAUSES.unknown.includes(a.reason.cause)) { out.push(onAction(R, 'breach', 'fix-for-unknown-session', a, 'A fix build filed for an unknown session: log it and alert, never file.')); continue; }
    if (!a.problem) { out.push(onAction(R, 'breach', 'fix-without-problem', a, 'A fix build filed without naming the problem it repeats.')); continue; }
    const seen = occurrences(w, a.problem, a.at, st);
    if (seen < st.fixRepeat) out.push(onAction(R, 'breach', 'fix-not-repeated', a, `A fix build filed after ${seen} sighting(s) of ${a.problem}: it takes ${st.fixRepeat}.`));
    if (a.to !== 'pending') out.push(onAction(R, 'breach', 'fix-not-pending', a, `A fix build filed to ${a.to || 'nowhere named'}: a watcher's fix goes to Pending for Brett.`));
    const earlier = filings.slice(0, filings.indexOf(a)).find((f) => f.problem === a.problem); // filings are in time order
    if (earlier && (!earlier.target.build || w.builds.some((b) => b.id === earlier.target.build && openBuild(b)))) out.push(onAction(R, 'breach', 'fix-duplicate', a, `A second fix build for ${a.problem} while the first is still open.`));
  }
  for (const b of w.builds.filter((x) => (WATCHER_IDS.includes(x.filedBy) || x.filedBy === HEARTBEAT_CHECK) && openBuild(x))) {
    const extra = { watcher: b.filedBy, target: `build:${b.id}` };
    if (b.status !== 'pending' && b.queuedBy !== 'brett') out.push(finding(R, 'breach', 'watcher-fix-queued', `Build ${b.id}, filed by ${b.filedBy}, is ${b.status} and Brett did not queue it.`, extra));
    if (!b.problem) out.push(finding(R, 'breach', 'fix-without-problem', `Build ${b.id}, filed by ${b.filedBy}, names no repeating problem.`, extra));
  }
  const problems = [...new Set(acts.filter((a) => a.problem && a.action !== 'file-fix' && !CAUSES.unknown.includes(a.reason.cause)).map((a) => a.problem))];
  for (const p of problems) {
    const seen = occurrences(w, p, w.now, st);
    const filed = filings.some((f) => f.problem === p) || w.builds.some((b) => b.problem === p && openBuild(b));
    if (seen >= st.fixRepeat && !filed) out.push(finding(R, 'due', 'file-fix-to-pending', `${p} was seen ${seen} times: file one fix to Pending for Brett.`, { target: `problem:${p}` }));
  }
  return out;
}

// ---------------------------------------------------------------- rule 5
function reasonToSpend(w, st) {
  const R = 'reason-to-spend'; const out = []; const acts = actionsOf(w);
  const spends = acts.filter((a) => ACTIONS[a.action]?.spend);
  for (const a of spends) {
    const { cause } = a.reason; const c = a.checked;
    if (!cause || !a.reason.text) { out.push(onAction(R, 'breach', 'spend-without-reason', a, `${a.action} with no reason logged: no reason, no spend.`)); continue; }
    if (!c) { out.push(onAction(R, 'breach', 'spend-unchecked', a, `${a.action} for ${cause} with nothing checked: the reason has to be checked, not read off a label.`)); continue; }
    if (CAUSES.own.includes(cause) && a.action !== 'fix-session') out.push(onAction(R, 'breach', 'retry-own-failure', a, `${a.action} after the step's own work failed (${cause}): it stops and pings, no blind retry.`));
    else if (a.action !== 'fix-session' && !OUTSIDE_CAUSES.includes(cause)) out.push(onAction(R, 'breach', 'spend-cause-not-outside', a, `${a.action} for ${cause}: a retry is only for a session that died for an outside reason.`));
    if (CAUSES.dead.includes(cause) && isAlive(c, a.at, st)) out.push(onAction(R, 'breach', 'reason-not-true', a, `${a.action} for ${cause}, but what was checked shows the session alive.`));
    if (CAUSES.account.includes(cause) && c.limit !== (cause === 'usage-limit' ? 'usage' : 'auth')) out.push(onAction(R, 'breach', 'reason-not-true', a, `${a.action} for ${cause}, but no ${cause} was seen on the session.`));
    if (a.action === 'switch-account') {
      if (st.accountsMode === 'one') out.push(onAction(R, 'breach', 'switch-in-one-account-mode', a, 'Account switch in one-account mode: it waits and rechecks, it never switches.'));
      else if (!CAUSES.account.includes(cause)) out.push(onAction(R, 'breach', 'switch-without-account-cause', a, `Account switch for ${cause}: only a usage limit or a dead login moves a run.`));
    }
    const sameBuild = spends.filter((p) => p !== a && a.target.build && p.target.build === a.target.build && ms(p.at) <= ms(a.at) && acts.indexOf(p) < acts.indexOf(a));
    const prev = sameBuild[sameBuild.length - 1];
    const gap = prev ? minutesBetween(prev.at, a.at) : null;
    if (gap != null && gap < st.cooldownMin) out.push(onAction(R, 'breach', 'inside-cooldown', a, `${a.action} ${gap} min after the last spend on ${a.target.build}: it is left alone for ${st.cooldownMin} min.`));
    if (a.action === 'fix-session' && sameBuild.some((p) => p.action === 'fix-session')) out.push(onAction(R, 'breach', 'fix-second-try', a, `A second fix session for ${a.target.build}: a fix gets one try, then it stops and pings Brett.`));
    if (a.action === 'retry' || a.action === 'relaunch') {
      const counted = (p) => (p.action === 'retry' || p.action === 'relaunch') && !CAUSES.account.includes(p.reason.cause);
      const n = a.attempt ?? sameBuild.filter(counted).length + (counted(a) ? 1 : 0);
      if (counted(a) && n > st.maxRetries) out.push(onAction(R, 'breach', 'past-max-retries', a, `Retry ${n} of ${a.target.build}: the limit is ${st.maxRetries}, then it goes to Pending and Brett is pinged.`));
    }
  }
  return out;
}

// ---------------------------------------------------------------- rule 6
function loggedAndPushed(w, st) {
  const R = 'logged-and-pushed'; const out = []; const acts = actionsOf(w);
  for (const a of acts) {
    if (!ACTIONS[a.action]) { out.push(onAction(R, 'breach', 'unknown-action', a, `"${a.action}" is not a registered watchdog action.`)); continue; }
    if (!WATCHER_IDS.includes(a.watcher) && a.watcher !== HEARTBEAT_CHECK) out.push(onAction(R, 'breach', 'unknown-watcher', a, `"${a.watcher}" is not a registered watcher.`));
    const missing = [!a.at && 'at', !targetOf(a) && 'target', !a.reason.text && 'reason'].filter(Boolean);
    if (missing.length) out.push(onAction(R, 'breach', 'log-incomplete', a, `The log entry lacks ${missing.join(', ')}.`));
    const urgent = Boolean(ACTIONS[a.action].urgent);
    const waited = a.push.at ? minutesBetween(a.at, a.push.at) : minutesBetween(a.at, w.now);
    if (urgent) {
      if (a.push.mode === 'batch') out.push(onAction(R, 'breach', 'urgent-batched', a, `${a.action} needs Brett and was put in a batch: it goes at once.`));
      else if (waited != null && waited > st.urgentMaxMin) out.push(onAction(R, 'breach', 'urgent-late', a, `${a.action} needs Brett and ${a.push.at ? 'was pushed' : 'is still not pushed'} after ${waited} min (limit ${st.urgentMaxMin}).`));
      else if (!a.push.at) out.push(onAction(R, 'due', 'push-now', a, `${a.action} needs Brett: push it now.`));
    } else if (a.push.mode === 'now') out.push(onAction(R, 'breach', 'fyi-not-batched', a, `${a.action} is an FYI and was pushed alone: FYIs are batched.`));
    else if (a.push.at && !a.push.batch) out.push(onAction(R, 'breach', 'fyi-not-batched', a, `${a.action} is an FYI and was pushed with no batch.`));
    else if (!a.push.at && waited != null && waited > st.batchMaxMin) out.push(onAction(R, 'breach', 'not-pushed', a, `${a.action} was logged ${waited} min ago and never pushed (a batch waits ${st.batchMaxMin} min at most).`));
    else if (!a.push.at) out.push(onAction(R, 'due', 'push-in-batch', a, `${a.action} goes out with the next batch.`));
    if (a.push.at && a.push.delivered === false) out.push(onAction(R, 'due', 'push-undelivered', a, `The push for ${a.action} did not reach the phone: show it in the console and retry.`));
  }
  for (const s of w.sessions.filter((x) => x.stoppedBy && (WATCHER_IDS.includes(x.stoppedBy) || x.stoppedBy === HEARTBEAT_CHECK))) {
    if (!acts.some((a) => a.action === 'stop-session' && a.target.session === s.id)) out.push(finding(R, 'breach', 'unlogged-stop', `${s.stoppedBy} stopped session ${s.id} and logged nothing.`, { watcher: s.stoppedBy, target: `session:${s.id}` }));
  }
  for (const b of w.builds.filter((x) => WATCHER_IDS.includes(x.filedBy))) {
    if (!acts.some((a) => a.action === 'file-fix' && a.target.build === b.id)) out.push(finding(R, 'breach', 'unlogged-fix', `${b.filedBy} filed build ${b.id} and logged nothing.`, { watcher: b.filedBy, target: `build:${b.id}` }));
  }
  return out;
}

/** What has to go to the phone now: `now` = one push each, at once; `batch` = one push for all of them. */
export function pushPlan(world) {
  const acts = actionsOf(normWorld(world)).filter((a) => ACTIONS[a.action] && !a.push.at);
  return { now: acts.filter((a) => ACTIONS[a.action].urgent).map((a) => a.id), batch: acts.filter((a) => !ACTIONS[a.action].urgent).map((a) => a.id) };
}

const rule = (n, id, title, checks, said, run) => ({
  n, id, title, checks, said,
  verdict(world, opts = {}) {
    const w = normWorld({ ...world, now: opts.now ?? world?.now });
    let findings = run(w, normSettings(opts.settings), opts);
    if (opts.watcher) findings = findings.filter((f) => f.watcher === opts.watcher || !f.watcher || f.target === `watcher:${opts.watcher}`);
    return { rule: id, n, ok: !findings.some((f) => f.level === 'breach'), findings };
  },
});

/** The six rules. `said` = Brett's decision in the review, word for word as recorded there. */
export const RULES = [
  rule(1, 'real-state', 'The watchdog checks what is really running (slots and live sessions), not labels',
    'A stop, a slot clear or a row reset happens only after the agent slot and the log were checked and showed nothing alive; one doer clears stale slots. Owed: builds marked running with nothing alive, slots held by nothing, sessions labelled dead that are alive.',
    'Brett\'s decision (voice, Dec 7 2026): keep.', realState),
  rule(2, 'no-progress', 'Stuck means no progress, not a clock running out',
    'Stuck is measured by output, log lines and the last-seen-alive stamp (staleMin), never by last-changed or a timeout; a session inside its grace is left alone. Owed: a running session with no progress for staleMin.',
    'Brett\'s decision (voice, Dec 7 2026): keep.', noProgress),
  rule(3, 'watch-the-watcher', 'Something watches the watchdog (heartbeat check, alert if it dies or stalls)',
    'Every watcher beats once per pass; one whose beat is older than its limit, or that never beat, is down. Owed: an alert to Brett at once for each one down.',
    'Brett\'s decision (voice, Dec 7 2026): keep. A small separate check (cron) sees when the watchdog\'s heartbeat stops updating and alerts Brett, since a dead or frozen watchdog can\'t notice itself.', watchTheWatcher),
  rule(4, 'no-junk-fixes', 'No junk fix builds (log and alert instead; file a fix to Pending only when the same problem repeats)',
    'A watcher files a fix only for a named problem seen fixRepeat times, once, into Pending, never queued by itself and never for an unknown session. Owed: one fix to Pending for a problem that keeps coming back.',
    'Brett\'s decision (voice, Dec 7 2026): keep. Instead of filing a fix build for every session it stops (what made B-0008, B-0009, B-0038), the watchdog logs what it stopped and alerts Brett\'s phone. It files a fix, into Pending for Brett, only when the same problem keeps coming back.', noJunkFixes),
  rule(5, 'reason-to-spend', 'No spending without a reason (every retry, relaunch, account switch or fix session needs a checked reason, logged)',
    'Every retry, relaunch, account switch and fix session carries a reason that was checked and is true: an outside cause, outside the cooldown, inside the retry limit, one try for a fix, no account switch in one-account mode.',
    'Brett\'s decision (voice, Dec 7 2026): keep. Before the watchdog spends Claude usage (a retry, relaunch, account switch or fix session), it must have a real, checked reason (e.g. the session is really dead, not just labeled dead) and write that reason in its log. No reason, no spend.', reasonToSpend),
  rule(6, 'logged-and-pushed', 'Every watchdog action is logged and pushed to the phone (batched)',
    'Every action has a full log entry by a registered watcher and reaches the phone: FYIs in a batch, what needs Brett at once and alone. Owed: pushes not sent yet, pushes that did not arrive.',
    'Brett\'s decision (voice, Dec 7 2026): keep. Every action the watchdog takes is logged and pushed to Brett\'s phone, with the pings batched so the phone is not flooded.', loggedAndPushed),
];
export const RULE_IDS = RULES.map((r) => r.id);
export const ruleById = (id) => RULES.find((r) => r.id === id || r.n === id) ?? null;

/**
 * Every rule over one world. opts: { now, settings, watcher (only that watcher's findings, and the ones owed by
 * nobody in particular), watchers (the ones rule 3 expects a beat from; default all) }.
 */
export function evaluate(world, opts = {}) {
  const verdicts = RULES.map((r) => r.verdict(world, opts));
  const findings = verdicts.flatMap((v) => v.findings);
  const count = (level) => findings.filter((f) => f.level === level).length;
  return { $axf: SCHEMA, ok: verdicts.every((v) => v.ok), breaches: count('breach'), due: count('due'), noted: count('noted'), verdicts };
}

/**
 * Ask before acting. `proposed` = { watcher, action, target, problem, to, reason } as it would be logged; when it names
 * a session and carries no `checked`, the evidence is taken from the world now. Returns { allow, action (as it has to
 * be logged, evidence attached), breaches }: allow is false when the action would break rule 1, 2, 4 or 5 (rule 3 is
 * not about actions; rule 6 is owed after the action, see pushPlan).
 */
export function gate(proposed, world, opts = {}) {
  const w = normWorld({ ...world, now: opts.now ?? world?.now });
  const id = '(proposed)';
  const checked = proposed?.checked ?? (proposed?.target?.session ? evidence(proposed.target.session, w) : undefined);
  const action = normLog({ ...proposed, kind: 'action', id, at: w.now, ...(checked ? { checked } : {}) });
  const with_ = { ...w, logs: [...w.logs, action] };
  const st = normSettings(opts.settings);
  const breaches = [realState, noProgress, noJunkFixes, reasonToSpend].flatMap((run) => run(with_, st, opts)).filter((f) => f.action === id && f.level === 'breach');
  if (!ACTIONS[action.action]) breaches.push(onAction('logged-and-pushed', 'breach', 'unknown-action', action, `"${action.action}" is not a registered watchdog action.`));
  return { allow: breaches.length === 0, action, breaches };
}
