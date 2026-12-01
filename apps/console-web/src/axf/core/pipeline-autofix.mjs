/**
 * autofix@1 — the Pipeline Autofixer's records: one headless run on the VPS that fixes the pipeline by itself, the task
 * memory it keeps, every activity it runs, and the things it is truly missing. Pure, IO-free.
 *
 * Brett, Nov 28 2026: "a headless session on the VPS that does everything needed to fix the pipeline with zero human
 * intervention, and a live UI screen to watch it."
 *
 * This module is the contract. The runner (the headless session's wrapper), the store, the REST / MCP / CLI surfaces and
 * the Autofixer screen all read and write these shapes through the functions here, so every surface shows the same run,
 * the same badges and the same totals; the golden cases are framework/spec/fixtures/pipeline-autofix.json
 * (framework/spec/check-pipeline-autofix.mjs). Spec: framework/spec/PIPELINE-AUTOFIX.md.
 *
 * Records (every `norm*` returns the full shape in a fixed key order and is a fixed point; every `validate*` returns
 * `{ ok, errors[] }` on the raw record, before defaults hide a mistake):
 *   run       { id, state, startedAt, lastSeenAt, session, model, costUsd, lastTaskReadAt }
 *   task      { doing, done[], next[], notes, updatedAt, rereadDueAt }
 *   activity  { id, runId, kind, title, state, startedAt, endedAt, durationMs, costUsd, details }
 *             details { commands[], output, errors[], files[], prs[], ciRuns[] }
 *   missing   { id, what, kind, why, at, notified }
 *   state     { $axf: 'autofix@1', run, task, activities[], missing[] }   the whole document a store keeps
 *
 * Run states (`RUN_STATES`) and the moves between them (`RUN_MOVES`, `canMove`):
 *   starting         the session was launched, nothing heard from it yet
 *   running          it is working
 *   stuck            no heartbeat for `stuckMin` minutes, or it said it is stuck: the task memory is re-read at once
 *   restarting       the runner is replacing a stuck or dead session
 *   waiting-missing  every open job needs something only Brett can supply (a token, a key, a third-party tool)
 *   passed           the full pipeline test passed: the run is over (terminal)
 *   stopped          the run was ended without passing; it can be started again
 *
 * The 20-minute rule (`REREAD_MIN`): the session re-reads its task memory when `rereadDue(task, now, { run })` says so,
 * which is when `rereadDueAt` has passed, when the memory was never read, or at any time while the run is stuck.
 * Reading it (`readTask`, event `task-read`) stamps `run.lastTaskReadAt` and moves `task.rereadDueAt` 20 minutes on.
 *
 * Times are ISO strings ('' = not set). Costs are USD numbers rounded to 4 places. Nothing here reads a clock: every
 * function that needs "now" takes it.
 */

export const CONTRACT = 'autofix@1';

export const RUN_STATES = ['starting', 'running', 'stuck', 'restarting', 'waiting-missing', 'passed', 'stopped'];
export const ACTIVITY_KINDS = ['action', 'check', 'test', 'fix', 'ci', 'merge', 'restart'];
export const ACTIVITY_STATES = ['running', 'pass', 'fail', 'skipped'];
export const MISSING_KINDS = ['token', 'key', 'tool', 'other'];
/** States a PR in an activity's details may carry. */
export const PR_STATES = ['open', 'merged', 'closed', ''];

/** Run states where a session is expected to be alive. */
export const LIVE_STATES = ['starting', 'running', 'stuck', 'restarting', 'waiting-missing'];
/** Run states that end a run. */
export const END_STATES = ['passed', 'stopped'];

/** Minutes between two reads of the task memory. */
export const REREAD_MIN = 20;
/** Minutes without a heartbeat before a live run counts as stuck. */
export const STUCK_MIN = 10;

/** The legal moves: from → the states it may go to. `passed` is terminal; `stopped` can only be started again. */
export const RUN_MOVES = {
  starting: ['running', 'stuck', 'restarting', 'waiting-missing', 'stopped'],
  running: ['stuck', 'restarting', 'waiting-missing', 'passed', 'stopped'],
  stuck: ['running', 'restarting', 'waiting-missing', 'stopped'],
  restarting: ['starting', 'running', 'stuck', 'stopped'],
  'waiting-missing': ['running', 'restarting', 'stopped'],
  passed: [],
  stopped: ['starting'],
};

/** Caps, so one runaway session cannot grow a record without bound. Lists keep their newest entries. */
export const LIMITS = {
  title: 200, item: 300, notes: 4000, output: 20000, line: 2000,
  list: 200, done: 500, activities: 1000, missing: 100,
};

/** The events `reduce` understands. */
export const EVENTS = [
  'run-start', 'heartbeat', 'stuck', 'resume', 'restart', 'pass', 'stop',
  'task-set', 'task-read', 'task-start', 'task-done', 'task-next', 'task-note',
  'activity-start', 'activity-detail', 'activity-end',
  'missing', 'missing-notified', 'missing-resolved',
];

// ---------------------------------------------------------------- small pure helpers

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => {
  const s = typeof v === 'string' ? v.trim() : (typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
  return max && s.length > max ? s.slice(0, max) : s;
};
/** An ISO time, or '' when the value is not a time. */
export const iso = (v) => {
  if (v == null || v === '' || typeof v === 'boolean') return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
};
const ms = (v) => { const t = iso(v); return t ? Date.parse(t) : NaN; };
const isIso = (v) => typeof v === 'string' && v !== '' && iso(v) === v;
/** A USD amount: finite, never negative, 4 decimal places. */
export const usd = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1e4) / 1e4 : 0;
};
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
/** Trimmed, non-empty strings, each clipped; the newest `max` are kept. */
const strList = (v, { max = LIMITS.list, len = LIMITS.line, unique = false } = {}) => {
  const out = [];
  for (const x of Array.isArray(v) ? v : (v == null || v === '' ? [] : [v])) {
    const s = str(x, len);
    if (s && !(unique && out.includes(s))) out.push(s);
  }
  return out.length > max ? out.slice(out.length - max) : out;
};
/** Long output keeps its tail: the end of a log is where the failure is. */
const tail = (v, max) => {
  const s = typeof v === 'string' ? v : '';
  return s.length > max ? s.slice(s.length - max) : s;
};
const addMin = (at, min) => { const t = ms(at); return Number.isNaN(t) ? '' : new Date(t + min * 60000).toISOString(); };
const result = (errors) => ({ ok: errors.length === 0, errors });

// ---------------------------------------------------------------- (a) run

export function emptyRun() {
  return { id: '', state: 'starting', startedAt: '', lastSeenAt: '', session: '', model: '', costUsd: 0, lastTaskReadAt: '' };
}

/** The full run record. An unknown state becomes `starting`; `lastSeenAt` is never before `startedAt`. */
export function normRun(raw) {
  const r = isObj(raw) ? raw : {};
  const startedAt = iso(r.startedAt);
  let lastSeenAt = iso(r.lastSeenAt);
  if (startedAt && (!lastSeenAt || lastSeenAt < startedAt)) lastSeenAt = startedAt;
  return {
    id: str(r.id, LIMITS.title),
    state: oneOf(r.state, RUN_STATES, 'starting'),
    startedAt,
    lastSeenAt,
    session: str(r.session, LIMITS.title),
    model: str(r.model, LIMITS.title),
    costUsd: usd(r.costUsd),
    lastTaskReadAt: iso(r.lastTaskReadAt),
  };
}

export function validateRun(raw) {
  const e = [];
  if (!isObj(raw)) return result(['run: not an object']);
  if (!str(raw.id)) e.push('run.id: required');
  if (!RUN_STATES.includes(raw.state)) e.push(`run.state: "${raw.state}" is not one of ${RUN_STATES.join(' | ')}`);
  if (!isIso(raw.startedAt)) e.push('run.startedAt: an ISO time is required');
  for (const k of ['lastSeenAt', 'lastTaskReadAt']) if (raw[k] != null && raw[k] !== '' && !isIso(raw[k])) e.push(`run.${k}: not an ISO time`);
  if (isIso(raw.startedAt) && isIso(raw.lastSeenAt) && raw.lastSeenAt < raw.startedAt) e.push('run.lastSeenAt: before startedAt');
  for (const k of ['session', 'model']) if (raw[k] != null && typeof raw[k] !== 'string') e.push(`run.${k}: not a string`);
  if (raw.costUsd != null && !(typeof raw.costUsd === 'number' && Number.isFinite(raw.costUsd) && raw.costUsd >= 0)) e.push('run.costUsd: a number of 0 or more');
  return result(e);
}

export const canMove = (from, to) => (RUN_MOVES[from] ?? []).includes(to);
export const isLive = (run) => LIVE_STATES.includes(run?.state);
export const isEnded = (run) => END_STATES.includes(run?.state);

/**
 * A live run nobody has heard from for `stuckMin` minutes. A run that already ended, is being restarted, or is waiting
 * for a missing thing is not stale: there is nothing for it to say.
 */
export function isStale(run, now, { stuckMin = STUCK_MIN } = {}) {
  const r = normRun(run);
  if (!['starting', 'running', 'stuck'].includes(r.state)) return false;
  const seen = ms(r.lastSeenAt || r.startedAt);
  const t = ms(now);
  if (Number.isNaN(seen) || Number.isNaN(t)) return false;
  return t - seen >= stuckMin * 60000;
}

// ---------------------------------------------------------------- (b) task memory

export function emptyTask() {
  return { doing: '', done: [], next: [], notes: '', updatedAt: '', rereadDueAt: '' };
}

/**
 * The full task memory. One job is in exactly one place: an item in `doing` or `done` is dropped from `next`. `done`
 * keeps its order (oldest first) and, past the cap, its newest entries.
 */
export function normTask(raw) {
  const t = isObj(raw) ? raw : {};
  const doing = str(t.doing, LIMITS.item);
  const done = strList(t.done, { max: LIMITS.done, len: LIMITS.item, unique: true });
  const next = strList(t.next, { len: LIMITS.item, unique: true }).filter((x) => x !== doing && !done.includes(x));
  return {
    doing: done.includes(doing) ? '' : doing,
    done,
    next,
    notes: tail(typeof t.notes === 'string' ? t.notes.trim() : '', LIMITS.notes),
    updatedAt: iso(t.updatedAt),
    rereadDueAt: iso(t.rereadDueAt),
  };
}

export function validateTask(raw) {
  const e = [];
  if (!isObj(raw)) return result(['task: not an object']);
  if (raw.doing != null && typeof raw.doing !== 'string') e.push('task.doing: not a string');
  for (const k of ['done', 'next']) {
    if (raw[k] == null) continue;
    if (!Array.isArray(raw[k])) e.push(`task.${k}: not a list`);
    else if (raw[k].some((x) => typeof x !== 'string' || !x.trim())) e.push(`task.${k}: every item is a non-empty string`);
  }
  if (raw.notes != null && typeof raw.notes !== 'string') e.push('task.notes: not a string');
  for (const k of ['updatedAt', 'rereadDueAt']) if (raw[k] != null && raw[k] !== '' && !isIso(raw[k])) e.push(`task.${k}: not an ISO time`);
  if (Array.isArray(raw.done) && Array.isArray(raw.next)) {
    const both = raw.next.filter((x) => raw.done.includes(x));
    if (both.length) e.push(`task.next: already done: ${both.join(', ')}`);
    if (typeof raw.doing === 'string' && raw.doing && raw.done.includes(raw.doing)) e.push('task.doing: already done');
  }
  return result(e);
}

/** When a memory read at `at` has to be read again. */
export const rereadDueAt = (at, { rereadMin = REREAD_MIN } = {}) => addMin(at, rereadMin);

/**
 * The 20-minute rule. Due when the memory was never read, when `rereadDueAt` has passed, and at any time while the run
 * is stuck (`opts.stuck`, or `opts.run` in the `stuck` state).
 */
export function rereadDue(task, now, { stuck = false, run = null } = {}) {
  if (stuck || run?.state === 'stuck') return true;
  const due = ms(normTask(task).rereadDueAt);
  if (Number.isNaN(due)) return true;
  const t = ms(now);
  return Number.isNaN(t) ? true : t >= due;
}

/** Minutes until the next read is due (0 when it is due now). */
export function rereadInMin(task, now, opts = {}) {
  if (rereadDue(task, now, opts)) return 0;
  return Math.ceil((ms(normTask(task).rereadDueAt) - ms(now)) / 60000);
}

/** The session read its memory at `now`: the run remembers when, the task says when it is due again. */
export function readTask(run, task, now, opts = {}) {
  const at = iso(now);
  return {
    run: { ...normRun(run), lastTaskReadAt: at },
    task: { ...normTask(task), rereadDueAt: rereadDueAt(at, opts) },
  };
}

/** Task memory moves. Each returns a new, normalised task stamped `updatedAt: now`; none touches `rereadDueAt`. */
export const taskOps = {
  /** Replace what the session wrote (the file was rewritten). The read clock is kept. */
  set(task, patch, now) {
    const t = normTask(task); const p = isObj(patch) ? patch : {};
    return normTask({
      doing: 'doing' in p ? p.doing : t.doing, done: 'done' in p ? p.done : t.done, next: 'next' in p ? p.next : t.next,
      notes: 'notes' in p ? p.notes : t.notes, updatedAt: iso(now), rereadDueAt: t.rereadDueAt,
    });
  },
  /** Start a job: `item`, or the first of `next`. A job left in `doing` goes back to the front of `next`. */
  start(task, item, now) {
    const t = normTask(task);
    const pick = str(item, LIMITS.item) || t.next[0] || '';
    if (!pick || pick === t.doing) return t;
    const done = t.done.filter((x) => x !== pick);
    const next = [...(t.doing ? [t.doing] : []), ...t.next.filter((x) => x !== pick)];
    return normTask({ ...t, doing: pick, done, next, updatedAt: iso(now) });
  },
  /** Finish a job: `item`, or what is in `doing`. */
  done(task, item, now) {
    const t = normTask(task);
    const pick = str(item, LIMITS.item) || t.doing;
    if (!pick || t.done.includes(pick)) return t;
    return normTask({ ...t, doing: t.doing === pick ? '' : t.doing, done: [...t.done, pick], next: t.next.filter((x) => x !== pick), updatedAt: iso(now) });
  },
  /** Queue jobs at the end of `next`, or at the front with `{ front: true }` (come back to it first). */
  next(task, items, now, { front = false } = {}) {
    const t = normTask(task);
    const add = strList(items, { len: LIMITS.item, unique: true }).filter((x) => x !== t.doing && !t.done.includes(x));
    if (!add.length) return t;
    // at the front, a job already queued moves up; at the end, it keeps its place
    const next = front ? [...add, ...t.next.filter((x) => !add.includes(x))] : [...t.next, ...add.filter((x) => !t.next.includes(x))];
    return normTask({ ...t, next, updatedAt: iso(now) });
  },
  /** Set the notes (`{ append: true }` adds a line). */
  note(task, text, now, { append = false } = {}) {
    const t = normTask(task);
    const s = typeof text === 'string' ? text.trim() : '';
    return normTask({ ...t, notes: append && t.notes && s ? `${t.notes}\n${s}` : (append && !s ? t.notes : s), updatedAt: iso(now) });
  },
};

// ---------------------------------------------------------------- (c) activity

export function emptyDetails() {
  return { commands: [], output: '', errors: [], files: [], prs: [], ciRuns: [] };
}

/** A PR in an activity: `{ number, url, title, state }`. A bare number or URL is accepted. */
export function normPr(raw) {
  const p = isObj(raw) ? raw : (typeof raw === 'number' ? { number: raw } : { url: str(raw) });
  const url = str(p.url, LIMITS.line);
  const fromUrl = /\/pull\/(\d+)/.exec(url)?.[1] ?? (/^#?(\d+)$/.exec(url)?.[1]);
  const number = Number.isInteger(p.number) && p.number > 0 ? p.number : (fromUrl ? Number(fromUrl) : 0);
  return { number, url: /^#?\d+$/.test(url) ? '' : url, title: str(p.title, LIMITS.title), state: oneOf(p.state, PR_STATES, '') };
}

/** A CI run in an activity: `{ id, name, url, state }` with an activity state as its badge. */
export function normCiRun(raw) {
  const c = isObj(raw) ? raw : { id: raw };
  return { id: str(c.id, LIMITS.title), name: str(c.name, LIMITS.title), url: str(c.url, LIMITS.line), state: oneOf(c.state, ACTIVITY_STATES, 'running') };
}

const byKey = (list, key) => {
  const out = [];
  for (const x of list) {
    const k = key(x);
    if (!k) continue;
    const i = out.findIndex((y) => key(y) === k);
    if (i < 0) out.push(x); else out[i] = { ...out[i], ...Object.fromEntries(Object.entries(x).filter(([, v]) => v !== '' && v !== 0)) };
  }
  return out.length > LIMITS.list ? out.slice(out.length - LIMITS.list) : out;
};
const prKey = (p) => (p.number ? `#${p.number}` : p.url);
const ciKey = (c) => c.id || c.url;

export function normDetails(raw) {
  const d = isObj(raw) ? raw : {};
  return {
    commands: strList(d.commands),
    output: tail(d.output, LIMITS.output),
    errors: strList(d.errors),
    files: strList(d.files, { unique: true }),
    prs: byKey((Array.isArray(d.prs) ? d.prs : []).map(normPr), prKey),
    ciRuns: byKey((Array.isArray(d.ciRuns) ? d.ciRuns : []).map(normCiRun), ciKey),
  };
}

/** Add to an activity's details: lists append, output appends, a PR or CI run already listed is updated in place. */
export function mergeDetails(base, more) {
  const a = normDetails(base); const m = isObj(more) ? more : {};
  const b = normDetails(m);
  return normDetails({
    commands: [...a.commands, ...b.commands],
    output: a.output && b.output ? `${a.output}${a.output.endsWith('\n') ? '' : '\n'}${b.output}` : a.output || b.output,
    errors: [...a.errors, ...b.errors],
    files: [...a.files, ...b.files],
    prs: [...a.prs, ...b.prs],
    ciRuns: [...a.ciRuns, ...b.ciRuns],
  });
}

/**
 * The full activity record. A running activity has no end and no duration; a finished one always has both
 * (`durationMs` is `endedAt - startedAt`, never negative, whatever the raw record said).
 */
export function normActivity(raw) {
  const a = isObj(raw) ? raw : {};
  const state = oneOf(a.state, ACTIVITY_STATES, 'running');
  const startedAt = iso(a.startedAt);
  let endedAt = state === 'running' ? '' : iso(a.endedAt);
  if (state !== 'running' && startedAt && (!endedAt || endedAt < startedAt)) endedAt = startedAt;
  return {
    id: str(a.id, LIMITS.title),
    runId: str(a.runId, LIMITS.title),
    kind: oneOf(a.kind, ACTIVITY_KINDS, 'action'),
    title: str(a.title, LIMITS.title),
    state,
    startedAt,
    endedAt,
    durationMs: startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : 0,
    costUsd: usd(a.costUsd),
    details: normDetails(a.details),
  };
}

export function validateActivity(raw) {
  const e = [];
  if (!isObj(raw)) return result(['activity: not an object']);
  for (const k of ['id', 'runId', 'title']) if (!str(raw[k])) e.push(`activity.${k}: required`);
  if (!ACTIVITY_KINDS.includes(raw.kind)) e.push(`activity.kind: "${raw.kind}" is not one of ${ACTIVITY_KINDS.join(' | ')}`);
  if (!ACTIVITY_STATES.includes(raw.state)) e.push(`activity.state: "${raw.state}" is not one of ${ACTIVITY_STATES.join(' | ')}`);
  if (!isIso(raw.startedAt)) e.push('activity.startedAt: an ISO time is required');
  const ended = raw.endedAt != null && raw.endedAt !== '';
  if (ended && !isIso(raw.endedAt)) e.push('activity.endedAt: not an ISO time');
  if (raw.state === 'running' && ended) e.push('activity.endedAt: a running activity has no end');
  if (ACTIVITY_STATES.includes(raw.state) && raw.state !== 'running' && !ended) e.push('activity.endedAt: a finished activity has an end');
  if (isIso(raw.startedAt) && isIso(raw.endedAt)) {
    if (raw.endedAt < raw.startedAt) e.push('activity.endedAt: before startedAt');
    else if (raw.durationMs != null && raw.durationMs !== Date.parse(raw.endedAt) - Date.parse(raw.startedAt)) e.push('activity.durationMs: is not endedAt - startedAt');
  }
  if (raw.costUsd != null && !(typeof raw.costUsd === 'number' && Number.isFinite(raw.costUsd) && raw.costUsd >= 0)) e.push('activity.costUsd: a number of 0 or more');
  if (raw.details != null) {
    if (!isObj(raw.details)) e.push('activity.details: not an object');
    else {
      for (const k of ['commands', 'errors', 'files', 'prs', 'ciRuns']) if (raw.details[k] != null && !Array.isArray(raw.details[k])) e.push(`activity.details.${k}: not a list`);
      if (raw.details.output != null && typeof raw.details.output !== 'string') e.push('activity.details.output: not a string');
      for (const c of Array.isArray(raw.details.ciRuns) ? raw.details.ciRuns : []) if (isObj(c) && c.state != null && !ACTIVITY_STATES.includes(c.state)) e.push(`activity.details.ciRuns: "${c.state}" is not a state`);
      for (const p of Array.isArray(raw.details.prs) ? raw.details.prs : []) if (isObj(p) && p.state != null && !PR_STATES.includes(p.state)) e.push(`activity.details.prs: "${p.state}" is not a PR state`);
    }
  }
  return result(e);
}

/** How long an activity has taken: its `durationMs` once finished, the time since it started while it runs. */
export function activityDuration(activity, now) {
  const a = normActivity(activity);
  if (a.state !== 'running') return a.durationMs;
  const s = ms(a.startedAt); const t = ms(now);
  return Number.isNaN(s) || Number.isNaN(t) ? 0 : Math.max(0, t - s);
}

/** Open an activity: running, started at `now`. */
export function startActivity(raw, now) {
  return normActivity({ ...(isObj(raw) ? raw : {}), state: 'running', startedAt: iso(raw?.startedAt) || iso(now), endedAt: '' });
}

/** Close an activity with `pass`, `fail` or `skipped`. Closing a closed activity changes nothing. */
export function endActivity(activity, { state = 'pass', costUsd, details } = {}, now) {
  const a = normActivity(activity);
  if (a.state !== 'running') return a;
  const end = oneOf(state, ACTIVITY_STATES.filter((s) => s !== 'running'), 'fail');
  return normActivity({
    ...a, state: end, endedAt: iso(now) || a.startedAt,
    costUsd: costUsd == null ? a.costUsd : usd(costUsd),
    details: details == null ? a.details : mergeDetails(a.details, details),
  });
}

// ---------------------------------------------------------------- (d) missing

/**
 * Something the session cannot get by itself. `notified` is the ISO time Brett was told, '' until then: each missing
 * thing is told once.
 */
export function normMissing(raw) {
  const m = isObj(raw) ? raw : {};
  return {
    id: str(m.id, LIMITS.title),
    what: str(m.what, LIMITS.title),
    kind: oneOf(m.kind, MISSING_KINDS, 'other'),
    why: str(m.why, LIMITS.line),
    at: iso(m.at),
    notified: m.notified === true ? iso(m.at) : iso(m.notified),
  };
}

export function validateMissing(raw) {
  const e = [];
  if (!isObj(raw)) return result(['missing: not an object']);
  for (const k of ['id', 'what', 'why']) if (!str(raw[k])) e.push(`missing.${k}: required`);
  if (!MISSING_KINDS.includes(raw.kind)) e.push(`missing.kind: "${raw.kind}" is not one of ${MISSING_KINDS.join(' | ')}`);
  if (!isIso(raw.at)) e.push('missing.at: an ISO time is required');
  if (raw.notified != null && raw.notified !== '' && !isIso(raw.notified)) e.push('missing.notified: an ISO time, or empty until Brett is told');
  if (isIso(raw.at) && isIso(raw.notified) && raw.notified < raw.at) e.push('missing.notified: before at');
  return result(e);
}

/** A stable id for a missing thing, so the same gap reported twice is one record. */
export const missingId = (kind, what) => `${oneOf(kind, MISSING_KINDS, 'other')}-${str(what).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'unnamed'}`;

/** The missing things Brett has not been told about yet. */
export const toNotify = (missing) => (Array.isArray(missing) ? missing : []).map(normMissing).filter((m) => !m.notified);

// ---------------------------------------------------------------- the whole document

export function emptyState() {
  return { $axf: CONTRACT, run: emptyRun(), task: emptyTask(), activities: [], missing: [] };
}

/** The full document: activities oldest first, one per id (the newest record wins), missing one per id. */
export function normState(raw) {
  const s = isObj(raw) ? raw : {};
  const acts = [];
  for (const a of (Array.isArray(s.activities) ? s.activities : []).map(normActivity)) {
    if (!a.id) continue;
    const i = acts.findIndex((x) => x.id === a.id);
    if (i < 0) acts.push(a); else acts[i] = a;
  }
  const missing = [];
  for (const m of (Array.isArray(s.missing) ? s.missing : []).map(normMissing)) {
    if (!m.id) continue;
    const i = missing.findIndex((x) => x.id === m.id);
    if (i < 0) missing.push(m); else missing[i] = m;
  }
  return {
    $axf: CONTRACT,
    run: normRun(s.run),
    task: normTask(s.task),
    activities: acts.length > LIMITS.activities ? acts.slice(acts.length - LIMITS.activities) : acts,
    missing: missing.length > LIMITS.missing ? missing.slice(missing.length - LIMITS.missing) : missing,
  };
}

export function validateState(raw) {
  if (!isObj(raw)) return result(['state: not an object']);
  const e = [];
  if (raw.$axf !== CONTRACT) e.push(`state.$axf: "${raw.$axf}" is not ${CONTRACT}`);
  e.push(...validateRun(raw.run).errors, ...validateTask(raw.task ?? {}).errors);
  const ids = new Set();
  for (const [i, a] of (Array.isArray(raw.activities) ? raw.activities : []).entries()) {
    e.push(...validateActivity(a).errors.map((x) => `activities[${i}] ${x}`));
    if (isObj(a) && a.id) { if (ids.has(a.id)) e.push(`activities[${i}] activity.id: "${a.id}" is used twice`); ids.add(a.id); }
    if (isObj(a) && isObj(raw.run) && a.runId && raw.run.id && a.runId !== raw.run.id) e.push(`activities[${i}] activity.runId: "${a.runId}" is not this run`);
  }
  if (raw.activities != null && !Array.isArray(raw.activities)) e.push('state.activities: not a list');
  const mids = new Set();
  for (const [i, m] of (Array.isArray(raw.missing) ? raw.missing : []).entries()) {
    e.push(...validateMissing(m).errors.map((x) => `missing[${i}] ${x}`));
    if (isObj(m) && m.id) { if (mids.has(m.id)) e.push(`missing[${i}] missing.id: "${m.id}" is used twice`); mids.add(m.id); }
  }
  if (raw.missing != null && !Array.isArray(raw.missing)) e.push('state.missing: not a list');
  if (isObj(raw.run) && raw.run.state === 'waiting-missing' && !(Array.isArray(raw.missing) && raw.missing.length)) e.push('run.state: waiting-missing with nothing missing');
  return result(e);
}

// ---------------------------------------------------------------- the reducer

const nextActivityId = (state) => {
  let n = state.activities.length + 1;
  const has = (id) => state.activities.some((a) => a.id === id);
  while (has(`a${n}`)) n++;
  return `a${n}`;
};
const seen = (run, at) => ({ ...run, lastSeenAt: at && at > run.lastSeenAt ? at : run.lastSeenAt });
const move = (run, to) => (run.state === to ? run : (canMove(run.state, to) ? { ...run, state: to } : null));

/**
 * One event on the document: `{ type, at, ... }` → `{ state, ok, error }`. Total: an unknown event, an illegal move or
 * an event for a record that is not there returns the state unchanged with `ok: false` and the reason. Every accepted
 * event from the session is also a heartbeat (`lastSeenAt` moves to `at`), and one from a stuck session puts the run
 * back to `running`: it spoke, so it is not stuck.
 *
 *   run-start         { id, session, model }   start: the same id from `stopped` or `restarting` keeps its history; a new id
 *                                              replaces an ended run and clears its activities (the task memory stays)
 *   heartbeat         { costUsd? }             alive; the session's cost so far
 *   stuck             { }                      no heartbeat, or the session said so: the task memory is due at once
 *   resume            { }                      back to work from stuck / waiting-missing / restarting
 *   restart           { session? }             the runner replaces the session; running activities end as `fail`
 *   pass              { }                      the full pipeline test passed
 *   stop              { }                      ended without passing; running activities end as `skipped`
 *   task-set          { task }                 the memory file was rewritten (doing / done / next / notes)
 *   task-read         { }                      the 20-minute read: stamps the run, moves `rereadDueAt` on
 *   task-start        { item? }                start a job (default: the first of `next`)
 *   task-done         { item? }                finish a job (default: `doing`)
 *   task-next         { items, front? }        queue jobs
 *   task-note         { text, append? }        notes
 *   activity-start    { activity }             open an activity (id made up when absent)
 *   activity-detail   { id, details, costUsd? } add commands / output / errors / files / PRs / CI runs to a running activity
 *   activity-end      { id, state, costUsd?, details? }
 *   missing           { missing, blocking? }   log a missing thing; `blocking` moves the run to waiting-missing
 *   missing-notified  { id }                   Brett was told
 *   missing-resolved  { id }                   it is here now: the record goes, and a waiting run with nothing left resumes
 */
export function step(state, event) {
  const s = normState(state);
  const ev = isObj(event) ? event : {};
  const at = iso(ev.at);
  const no = (error) => ({ state: s, ok: false, error });
  const yes = (next) => ({ state: normState(next), ok: true, error: '' });
  if (!EVENTS.includes(ev.type)) return no(`unknown event "${ev.type}"`);
  if (!at) return no(`${ev.type}: an ISO time \`at\` is required`);

  if (ev.type === 'run-start') {
    const id = str(ev.id, LIMITS.title) || s.run.id;
    if (!id) return no('run-start: an id is required');
    const fresh = !s.run.id || !s.run.startedAt;
    const sameRun = !fresh && id === s.run.id;
    // the same run starts again only from stopped or restarting; a new id replaces a run that ended
    if (sameRun && !canMove(s.run.state, 'starting')) return no(`run-start: a ${s.run.state} run cannot be started`);
    if (!fresh && !sameRun && !isEnded(s.run)) return no(`run-start: run "${s.run.id}" is still ${s.run.state}`);
    const run = normRun({
      id, state: 'starting', startedAt: sameRun ? s.run.startedAt : at, lastSeenAt: at,
      session: str(ev.session) || (sameRun ? s.run.session : ''), model: str(ev.model) || (sameRun ? s.run.model : ''),
      costUsd: sameRun ? s.run.costUsd : 0, lastTaskReadAt: sameRun ? s.run.lastTaskReadAt : '',
    });
    // the task memory outlives a run: a new run picks up where the last one stopped, and reads it first
    return yes({ ...s, run, task: sameRun ? s.task : { ...s.task, rereadDueAt: '' }, activities: sameRun ? s.activities : [] });
  }

  if (!s.run.id) return no(`${ev.type}: no run`);
  if (isEnded(s.run)) return no(`${ev.type}: the run is ${s.run.state}`);

  // runner events: they say something about the session, they are not the session speaking
  if (ev.type === 'stuck') {
    const run = move(s.run, 'stuck');
    return run ? yes({ ...s, run }) : no(`stuck: a ${s.run.state} run cannot be stuck`);
  }
  if (ev.type === 'restart') {
    const run = move(s.run, 'restarting');
    if (!run) return no(`restart: a ${s.run.state} run cannot be restarted`);
    const activities = s.activities.map((a) => (a.state === 'running' ? endActivity(a, { state: 'fail', details: { errors: ['The session was restarted before this finished.'] } }, at) : a));
    return yes({ ...s, run: { ...run, session: str(ev.session) || run.session }, activities, task: { ...s.task, rereadDueAt: '' } });
  }
  if (ev.type === 'stop') {
    const run = move(s.run, 'stopped');
    if (!run) return no(`stop: a ${s.run.state} run cannot be stopped`);
    return yes({ ...s, run, activities: s.activities.map((a) => (a.state === 'running' ? endActivity(a, { state: 'skipped' }, at) : a)) });
  }
  if (ev.type === 'missing-notified' || ev.type === 'missing-resolved') {
    const id = str(ev.id);
    if (!s.missing.some((m) => m.id === id)) return no(`${ev.type}: no missing record "${id}"`);
    if (ev.type === 'missing-notified') return yes({ ...s, missing: s.missing.map((m) => (m.id === id && !m.notified ? { ...m, notified: at } : m)) });
    const missing = s.missing.filter((m) => m.id !== id);
    const run = s.run.state === 'waiting-missing' && !missing.length ? { ...s.run, state: 'running' } : s.run;
    return yes({ ...s, run, missing });
  }

  // session events: each one is a heartbeat, and a stuck or starting session that speaks is running
  let run = seen(s.run, at);
  if (run.state === 'starting' || run.state === 'stuck') run = { ...run, state: 'running' };
  const base = { ...s, run };

  switch (ev.type) {
    case 'heartbeat':
      return yes({ ...base, run: { ...run, costUsd: ev.costUsd == null ? run.costUsd : Math.max(run.costUsd, usd(ev.costUsd)) } });
    case 'resume': {
      const r = move(run, 'running');
      return r ? yes({ ...base, run: r }) : no(`resume: a ${s.run.state} run cannot resume`);
    }
    case 'pass': {
      const r = move(run, 'passed');
      if (!r) return no(`pass: a ${s.run.state} run cannot pass`);
      if (s.activities.some((a) => a.state === 'running')) return no('pass: an activity is still running');
      return yes({ ...base, run: r });
    }
    case 'task-set':
      return yes({ ...base, task: taskOps.set(s.task, ev.task, at) });
    case 'task-read': {
      const read = readTask(run, s.task, at);
      return yes({ ...base, run: read.run, task: read.task });
    }
    case 'task-start':
      return yes({ ...base, task: taskOps.start(s.task, ev.item, at) });
    case 'task-done':
      return yes({ ...base, task: taskOps.done(s.task, ev.item, at) });
    case 'task-next':
      return yes({ ...base, task: taskOps.next(s.task, ev.items, at, { front: ev.front === true }) });
    case 'task-note':
      return yes({ ...base, task: taskOps.note(s.task, ev.text, at, { append: ev.append === true }) });
    case 'activity-start': {
      const raw = isObj(ev.activity) ? ev.activity : {};
      const id = str(raw.id) || nextActivityId(s);
      if (s.activities.some((a) => a.id === id)) return no(`activity-start: "${id}" already exists`);
      if (!str(raw.title)) return no('activity-start: a title is required');
      if (raw.kind != null && !ACTIVITY_KINDS.includes(raw.kind)) return no(`activity-start: "${raw.kind}" is not an activity kind`);
      return yes({ ...base, activities: [...s.activities, startActivity({ ...raw, id, runId: run.id, startedAt: at }, at)] });
    }
    case 'activity-detail':
    case 'activity-end': {
      const id = str(ev.id);
      const a = s.activities.find((x) => x.id === id);
      if (!a) return no(`${ev.type}: no activity "${id}"`);
      if (a.state !== 'running') return no(`${ev.type}: "${id}" already ended (${a.state})`);
      let b;
      if (ev.type === 'activity-detail') b = normActivity({ ...a, costUsd: ev.costUsd == null ? a.costUsd : usd(ev.costUsd), details: mergeDetails(a.details, ev.details) });
      else {
        if (!ACTIVITY_STATES.includes(ev.state) || ev.state === 'running') return no(`activity-end: "${ev.state}" is not pass | fail | skipped`);
        b = endActivity(a, { state: ev.state, costUsd: ev.costUsd, details: ev.details }, at);
      }
      return yes({ ...base, activities: s.activities.map((x) => (x.id === id ? b : x)) });
    }
    case 'missing': {
      const raw = isObj(ev.missing) ? ev.missing : {};
      if (!str(raw.what)) return no('missing: `what` is required');
      if (raw.kind != null && !MISSING_KINDS.includes(raw.kind)) return no(`missing: "${raw.kind}" is not a missing kind`);
      const id = str(raw.id) || missingId(raw.kind, raw.what);
      const old = s.missing.find((m) => m.id === id);
      // the same gap again keeps its first time and its notified stamp: Brett is told once
      const rec = normMissing({ ...raw, id, at: old?.at || at, notified: old?.notified || '' });
      const missing = old ? s.missing.map((m) => (m.id === id ? rec : m)) : [...s.missing, rec];
      let r = run;
      if (ev.blocking === true) { r = move(run, 'waiting-missing'); if (!r) return no(`missing: a ${s.run.state} run cannot wait`); }
      return yes({ ...base, run: r, missing });
    }
    default:
      return no(`unknown event "${ev.type}"`);
  }
}

/** `step` as a plain reducer: the next state, unchanged when the event was refused. */
export const reduce = (state, event) => step(state, event).state;
/** A whole log of events, in order. Returns the state and the events that were refused. */
export function replay(events, state = emptyState()) {
  let s = normState(state); const refused = [];
  for (const [i, ev] of (Array.isArray(events) ? events : []).entries()) {
    const r = step(s, ev);
    if (r.ok) s = r.state; else refused.push({ index: i, type: str(ev?.type), error: r.error });
  }
  return { state: s, refused };
}

/**
 * The runner's clock tick: what the watcher should send for this state at `now`, as events for `step`. A live run with
 * no heartbeat for `stuckMin` goes `stuck`; a run already stuck for another `stuckMin` is restarted. The re-read itself
 * is the session's job: `rereadDue` tells it when.
 */
export function tick(state, now, { stuckMin = STUCK_MIN } = {}) {
  const s = normState(state); const at = iso(now);
  if (!at || !s.run.id || isEnded(s.run)) return [];
  if (s.run.state === 'stuck') return isStale(s.run, at, { stuckMin: stuckMin * 2 }) ? [{ type: 'restart', at }] : [];
  return isStale(s.run, at, { stuckMin }) ? [{ type: 'stuck', at }] : [];
}

// ---------------------------------------------------------------- (e) totals

/**
 * What the screen's totals strip shows.
 *   progressPct  jobs done out of every job in the task memory (done + doing + next), a whole number 0..100. A passed
 *                run is 100; a run that has not passed never shows 100 (99 at most), because only the full pipeline
 *                test says it is finished.
 *   pass / fail / running   activity counts by badge (skipped is counted in none)
 *   costUsd      the session's cost so far: the run's own figure, or the sum of its activities when that is larger
 *   next         the first job in `next`, '' when the list is empty
 */
export function totals(run, activities, task) {
  const r = normRun(run);
  const t = normTask(task);
  const acts = (Array.isArray(activities) ? activities : []).map(normActivity).filter((a) => !a.runId || !r.id || a.runId === r.id);
  const count = (st) => acts.filter((a) => a.state === st).length;
  const jobs = t.done.length + (t.doing ? 1 : 0) + t.next.length;
  let progressPct = jobs ? Math.floor((t.done.length / jobs) * 100) : 0;
  if (r.state === 'passed') progressPct = 100; else if (progressPct > 99) progressPct = 99;
  const sum = acts.reduce((n, a) => n + a.costUsd, 0);
  return {
    progressPct,
    pass: count('pass'),
    fail: count('fail'),
    running: count('running'),
    costUsd: usd(Math.max(r.costUsd, sum)),
    next: t.next[0] ?? '',
  };
}

/** `totals` for a whole document. */
export const totalsOf = (state) => { const s = normState(state); return totals(s.run, s.activities, s.task); };

/** The registry snapshot: the vocabulary other surfaces list. */
export const REGISTRY = {
  $axf: CONTRACT,
  runStates: RUN_STATES, liveStates: LIVE_STATES, endStates: END_STATES, moves: RUN_MOVES,
  activityKinds: ACTIVITY_KINDS, activityStates: ACTIVITY_STATES, missingKinds: MISSING_KINDS, prStates: PR_STATES,
  events: EVENTS, rereadMin: REREAD_MIN, stuckMin: STUCK_MIN, limits: LIMITS,
};
