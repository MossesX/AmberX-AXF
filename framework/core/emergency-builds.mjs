/**
 * emergency-builds@1 — the emergency build rule (build rule 74; Brett, Tighten Up Watchdog review, Dec 7 2026).
 *
 * An emergency build is a build Brett rams through by hand. Under one build at a time and the fix rule it is:
 *
 *   1. `kind: 'emergency'` on its store record (KIND). The tag `emergency: { at, by }` says when and who; a record that
 *      carries only the tag (written before this contract) is read as an emergency build too.
 *   2. In the emergency slots: SLOTS (2) places, never more. The old wording "takes every free slot" is settled
 *      against "2 emergency slots" as: 2 slots. A setting may lower the number, nothing raises it (slotCap), and an
 *      emergency session never takes an ordinary slot, nor an ordinary session an emergency one.
 *   3. The line holder, like a fix build: while it is live, the next build in line does not take the active place
 *      (lineHold). Emergency builds and fix builds pass each other; a build already working carries on.
 *   4. Stopped when it fails: no retry, no fix session, no next attempt. It is put on hold, it gives the line up, and
 *      Brett is pinged once (onFailure). Only Brett releases or archives it.
 *
 * Pure: no I/O, no clock (time comes in as `at`). The orchestrator's emergency module does the reading and writing.
 * Fixture: framework/spec/fixtures/emergency-builds.json (node framework/spec/check-emergency-builds.mjs).
 */

export const SCHEMA = 'emergency-builds@1';
/** The store record's `kind` of an emergency build. */
export const KIND = 'emergency';
/** The emergency slots: 2, never more. */
export const SLOTS = 2;
/** Who put a failed emergency build on hold (`pipeline.heldBy`). */
export const STOPPED_BY = 'emergency-builds';
/** The line a held start carries. */
export const LINE_HOLD = 'waits: an emergency build holds the line';
/** The alert source and key prefix of the ping (the build orchestrator's "needs Brett" push type). */
export const PING_SOURCE = 'pipeline';
export const PING_KEY = 'pipeline:escalated:emergency:';

const FLOW = 'pipeline-2';
const FAILED = 'failed';
const OVER = ['landed', 'archived'];
const OUT = ['sending', 'building'];
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

/** The tag as stored: { at, by } or null. */
export const normTag = (e) => (obj(e) && str(e.at, 40) ? { at: str(e.at, 40), by: str(e.by, 80) } : null);
/** Is this an emergency build? `kind: 'emergency'`, or the tag alone on an older record. */
export const isEmergency = (b) => !!obj(b) && (b.kind === KIND || !!normTag(b.emergency));
/** When it was sent to emergency (its place among emergency builds): the tag's time, else when it was created. */
export const sentAt = (b) => normTag(b?.emergency)?.at || str(b?.createdAt, 40) || str(b?.statusAt, 40);
/** A fix build (fix-pr@1): it carries `fixFor`. */
export const isFix = (b) => !!obj(b?.fixFor) && !!str(b.fixFor.build, 200);

/**
 * The number of emergency slots: SLOTS, or a lower whole number when a setting says so. Never more than SLOTS,
 * whatever is asked for; anything that is no whole number from 0 up is SLOTS.
 */
export function slotCap(setting) {
  const n = typeof setting === 'boolean' || setting === '' || setting == null ? NaN : Number(setting);
  return Number.isInteger(n) && n >= 0 ? Math.min(SLOTS, n) : SLOTS;
}

/** May this build go to emergency? → '' or the reason it may not. */
export function refusal(b) {
  if (!obj(b) || b.deleted) return 'no such build';
  if (b.flow !== FLOW) return `${b.id} is not a Pipeline 2.0 build: only a build sent from Plan Studio 2.0 can go to emergency`;
  if (OVER.includes(b.status)) return `${b.id} is ${b.status}: nothing left to build`;
  return '';
}

/** What sending a build to emergency writes on its record. */
export const mark = ({ by = '', at = '' } = {}) => ({ kind: KIND, emergency: { at: str(at, 40), by: str(by || 'Brett', 80) } });

/** Still on its way: an emergency build that has not landed and is not archived or deleted. */
export const isLive = (b) => isEmergency(b) && b.flow === FLOW && !b.deleted && !OVER.includes(b.status);
/** On hold (by anyone). */
export const isHeld = (b) => !!str(obj(b?.pipeline)?.heldAt, 40);
/** Failed, whether or not the stop is on record yet. */
export const hasFailed = (b) => isEmergency(b) && b.status === FAILED;
/** Stopped by this rule: failed and on hold by STOPPED_BY. */
export const isStopped = (b) => hasFailed(b) && isHeld(b) && str(b.pipeline.heldBy, 80) === STOPPED_BY;
/**
 * Does it hold the line? Live, not failed and not on hold. A failed emergency build stops and gives the line up at
 * once (nothing dead holds the line), and so does one on hold.
 */
export const holdsLine = (b) => isLive(b) && !hasFailed(b) && !isHeld(b);

const bySent = (a, b) => sentAt(a).localeCompare(sentAt(b)) || str(a.id).localeCompare(str(b.id));
/** The live emergency builds, oldest first. */
export const liveBuilds = (builds = []) => (builds || []).filter(isLive).sort(bySent);
/** The emergency build that holds the line (the oldest one that does), or null. */
export const lineHolder = (builds = []) => (builds || []).filter(holdsLine).sort(bySent)[0] ?? null;

/**
 * May `b` take the active place? Not while an emergency build holds the line. An emergency build and a fix build pass
 * (they are what holds it), and so does a build that already has the place (`started`): nothing running is stopped.
 * → { held, reason, by }.
 */
export function lineHold(b, builds = [], { started = false } = {}) {
  const free = { held: false, reason: '', by: '' };
  if (!obj(b) || started || isEmergency(b) || isFix(b)) return free;
  const h = lineHolder((builds || []).filter((x) => x?.id !== b.id));
  return h ? { held: true, reason: `${LINE_HOLD}: ${h.id}`, by: h.id } : free;
}

/** The pool a build's sessions count in. */
export const poolOf = (b) => (isEmergency(b) ? 'emergency' : 'builds');
/** The steps of a build whose session is out. */
export const stepsOut = (b) => (Array.isArray(b?.steps) ? b.steps : []).filter((s) => OUT.includes(s?.status));
/** The steps of a build that could go out now: ready, and every step they depend on is completed. */
export function stepsReady(b) {
  const steps = Array.isArray(b?.steps) ? b.steps : [];
  const done = new Set(steps.filter((s) => s?.status === 'completed').map((s) => s.id));
  return steps.filter((s) => s?.status === 'ready' && (Array.isArray(s.dependsOn) ? s.dependsOn : []).every((d) => done.has(d)));
}

/**
 * The emergency slots right now and who gets the free ones. Sessions out are counted from the builds' own steps
 * (`running` = [{ build, step }] replaces that count when the caller has the live list). Free slots go to the ready
 * steps of the emergency builds that hold the line, oldest build first; a failed or held build gets none.
 * → { cap, used, free, over, running: [{ build, step }], launches: [{ build, step }], waits: [{ build, step, why }] }
 */
export function slotPlan(builds = [], { cap, running = null } = {}) {
  const max = slotCap(cap);
  const live = liveBuilds(builds);
  const out = Array.isArray(running)
    ? running.filter((r) => obj(r) && str(r.build, 200)).map((r) => ({ build: str(r.build, 200), step: str(r.step, 80) }))
    : live.flatMap((b) => stepsOut(b).map((s) => ({ build: b.id, step: str(s.id, 80) })));
  let free = Math.max(0, max - out.length);
  const launches = []; const waits = [];
  for (const b of live) {
    for (const s of stepsReady(b)) {
      const at = { build: b.id, step: str(s.id, 80) };
      if (hasFailed(b)) waits.push({ ...at, why: 'the build failed: it is stopped until Brett releases it' });
      else if (isHeld(b)) waits.push({ ...at, why: 'the build is on hold' });
      else if (free > 0) { launches.push(at); free -= 1; }
      else waits.push({ ...at, why: `no free emergency slot (${max} of ${max} taken)` });
    }
  }
  return { cap: max, used: out.length, free: Math.max(0, max - out.length), over: Math.max(0, out.length - max), running: out, launches, waits };
}

/**
 * What a failed emergency build gets: it stops and Brett is pinged. No retry, no fix session. → null when `b` is not a
 * failed emergency build or the stop is already on record (the ping goes out once), else
 * { id, stop, retry, fix, hold: { heldAt, heldBy, heldWhy }, note: { text, at, by }, ping: { source, key, severity,
 * title, body, meta } }.
 */
export function onFailure(b, { at = '', why = '' } = {}) {
  if (!hasFailed(b) || !isLive(b) || isStopped(b)) return null;
  const when = str(at, 40);
  const from = str(b.failedFrom, 40);
  const cause = str(why, 200) || str(obj(b.failure)?.reason, 200) || str(obj(b.failure)?.why, 200) || (from ? `it failed at ${from}` : 'it failed');
  const attempt = Math.max(1, Number(b.attempt) || 1);
  const title = `Emergency build stopped: ${str(b.title || b.id, 120)}`;
  const body = `${b.id} failed (${cause}). It is an emergency build, so nothing retries it and no fix session is started: it is on hold, it no longer holds the line, and the next build in line takes its turn. Release it to try again, or archive it.`;
  return {
    id: b.id, stop: true, retry: false, fix: false,
    hold: { heldAt: when, heldBy: STOPPED_BY, heldWhy: str(`emergency build failed: ${cause}`, 300) },
    note: { text: `Emergency build failed (${cause}): stopped and Brett pinged. No retry, no fix session; it gave the line up.`, at: when, by: STOPPED_BY },
    ping: { source: PING_SOURCE, key: `${PING_KEY}${b.id}:${attempt}`, severity: 'error', title, body: str(body, 1500), meta: { type: 'emergency-build-stopped', build: b.id, attempt, failedFrom: from, at: when } },
  };
}

/**
 * Does the world follow the rule? → { ok, breaches: [{ code, build, text }], due: [{ code, build, text }] }.
 *  breach  over-slots        more emergency sessions out than the slots
 *  breach  runs-while-failed a failed emergency build with a session still out
 *  due     stop-and-ping     a failed emergency build whose stop is not on record yet
 *  due     kind-missing      an emergency build whose record carries the tag but not `kind: 'emergency'`
 */
export function verdict(builds = [], opts = {}) {
  const plan = slotPlan(builds, opts);
  const breaches = []; const due = [];
  if (plan.over > 0) breaches.push({ code: 'over-slots', build: '', text: `${plan.used} emergency sessions are out, the emergency slots are ${plan.cap}` });
  for (const b of liveBuilds(builds)) {
    if (hasFailed(b) && plan.running.some((r) => r.build === b.id)) breaches.push({ code: 'runs-while-failed', build: b.id, text: `${b.id} failed and still has a session out` });
    if (hasFailed(b) && !isStopped(b)) due.push({ code: 'stop-and-ping', build: b.id, text: `${b.id} failed: stop it and ping Brett` });
    if (b.kind !== KIND) due.push({ code: 'kind-missing', build: b.id, text: `${b.id} is tagged emergency and its record does not say kind: ${KIND}` });
  }
  return { ok: breaches.length === 0, breaches, due };
}

/** Everything about the rule in one read: { $axf, slots, holder, live, stopped, verdict }. */
export function status(builds = [], opts = {}) {
  const live = liveBuilds(builds);
  return {
    $axf: SCHEMA,
    slots: slotPlan(builds, opts),
    holder: lineHolder(builds)?.id ?? '',
    live: live.map((b) => ({ id: b.id, status: str(b.status, 40), sentAt: sentAt(b), holdsLine: holdsLine(b), failed: hasFailed(b), stopped: isStopped(b), held: isHeld(b) })),
    verdict: verdict(builds, opts),
  };
}
