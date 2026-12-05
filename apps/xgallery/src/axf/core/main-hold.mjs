/**
 * Main hold (main-hold@1). Build ci-skip-gate, Brett Nov 28 2026: "Main has to pass CI before anything else gets built
 * or merged. After a CI skip, nothing new builds or lands until main is green again." and "Once main is patched, every
 * open build and branch re-pulls (merges) main before it continues building or lands."
 *
 * One record says whether main is trusted. A build that lands without CI (a CI skip) starts the hold; CI on main ends
 * it. If main comes back red, a Fable fix-forward session is wanted, and it is the only work allowed through the hold.
 * Once the fix is green on main, main is `patched`: every build and branch that was open merges main before it goes on.
 *
 * Pure: no I/O, no clock, no git. Every function returns a new record; time comes in as `at`. The dispatcher, the
 * lander and the watchdog own the reads and writes. Spec: framework/spec/MAIN-HOLD.md; fixture
 * framework/spec/fixtures/main-hold.json (framework/spec/check-main-hold.mjs).
 *
 *   state     means                                                  builds / lands   fix-forward wanted
 *   clear     main is green, nothing owed                            yes              no
 *   watching  a CI skip merged, CI on main has not answered yet      no               no
 *   red       CI on main failed                                      no               yes (until the attempts run out)
 *   fixing    a fix-forward session is on it                         no               no
 *   patched   main is green again after red; the re-pull is owed     yes, after the   no
 *                                                                    build merged main
 */

export const SCHEMA = 'main-hold@1';
export const VERSION = 1;

export const STATES = Object.freeze(['clear', 'watching', 'red', 'fixing', 'patched']);
/** States in which nothing new builds or lands (the fix-forward build excepted). */
export const HOLDING = Object.freeze(['watching', 'red', 'fixing']);
/** What a CI conclusion on main counts as. Anything else (pending, cancelled, skipped, neutral) is no verdict. */
export const GREEN = Object.freeze(['success', 'green', 'passed']);
export const RED = Object.freeze(['failure', 'red', 'failed', 'timed_out', 'startup_failure']);
/** How a fix-forward session ended, as told to `onFixEnded`. Main going green is told through `onMainCi`, not here. */
export const FIX_RESULTS = Object.freeze(['failed', 'crashed', 'timeout', 'gave-up', 'pushed']);
/** Build statuses that no longer have a branch to re-pull. */
export const CLOSED_STATUSES = Object.freeze(['landed', 'built', 'complete', 'archived', 'deleted']);
/** Build statuses that have not cut a branch yet: they will be cut from the patched main. */
export const UNSTARTED_STATUSES = Object.freeze(['pending', 'queued']);

export const DEFAULTS = Object.freeze({
  /** The fix-forward runs on Fable (Brett: "fix forward with a Fable session"). */
  fixModel: 'Fable',
  /** Fix-forward sessions started before the hold asks for a hand instead of another session. */
  maxFixAttempts: 3,
});
export const DONE_MAX = 500;

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const int = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
const prOf = (v) => str(v, 40).replace(/^#/, '');

/** The record with nothing held and nothing owed. */
export function initial() {
  return {
    $axf: SCHEMA,
    state: 'clear',
    since: '',
    skip: null,
    redSha: '',
    fix: { session: '', build: '', startedAt: '', attempts: 0 },
    patchedSha: '',
    repull: { requiredSince: '', done: [] },
  };
}

function normSkip(o) {
  if (!o || typeof o !== 'object') return null;
  const skip = { build: str(o.build), pr: prOf(o.pr), mergeSha: str(o.mergeSha, 64) };
  return skip.build || skip.pr || skip.mergeSha ? skip : null;
}

/** Any input (a stored record, an older shape, nothing) as a valid main-hold@1 record. Idempotent. */
export function norm(o) {
  const base = initial();
  if (!o || typeof o !== 'object') return base;
  const state = STATES.includes(o.state) ? o.state : 'clear';
  const done = [];
  for (const id of Array.isArray(o.repull?.done) ? o.repull.done : []) {
    const s = str(id);
    if (s && !done.includes(s)) done.push(s);
  }
  const out = {
    $axf: SCHEMA,
    state,
    since: str(o.since, 40),
    skip: normSkip(o.skip),
    redSha: str(o.redSha, 64),
    fix: { session: str(o.fix?.session), build: str(o.fix?.build), startedAt: str(o.fix?.startedAt, 40), attempts: int(o.fix?.attempts) },
    patchedSha: str(o.patchedSha, 64),
    repull: { requiredSince: str(o.repull?.requiredSince, 40), done: done.slice(-DONE_MAX) },
  };
  // A record that contradicts itself falls to the safe side: a hold is never dropped, an unowed re-pull never invented.
  if (out.state === 'patched' && !out.repull.requiredSince) out.state = 'clear';
  if (out.state === 'clear' && out.repull.requiredSince) out.state = 'patched';
  if (out.state === 'fixing' && !out.fix.session) out.state = 'red';
  if (!out.repull.requiredSince) out.repull.done = [];
  if (out.state === 'clear') { out.skip = null; out.redSha = ''; out.fix = { ...base.fix }; out.patchedSha = ''; }
  return out;
}

/** What a CI conclusion on main counts as: 'green', 'red' or '' (no verdict yet). */
export function verdictOf(conclusion) {
  const c = str(conclusion, 40).toLowerCase();
  return GREEN.includes(c) ? 'green' : RED.includes(c) ? 'red' : '';
}

/**
 * A CI skip merged: the hold starts. `skip` is { build, pr, mergeSha, at }.
 * From clear or patched the record goes to watching (an owed re-pull stays owed). A second skip while watching keeps
 * the hold's start and remembers the newest merge, the one CI on main has to answer for. While main is red or being
 * fixed nothing changes: the hold is already on and the first skip stays the one on record.
 */
export function afterSkip(state, skip, { at } = {}) {
  const s = norm(state);
  const rec = normSkip(skip);
  if (!rec) return s;
  const when = str(at ?? skip?.at, 40);
  if (s.state === 'red' || s.state === 'fixing') return s.skip ? s : { ...s, skip: rec };
  if (s.state === 'watching') return { ...s, skip: rec };
  return { ...s, state: 'watching', since: when, skip: rec };
}

/**
 * CI answered on main: `{ sha, conclusion, at, covers }`.
 *   green  watching → clear (patched when a re-pull is still owed from an earlier patch)
 *          red / fixing → patched: `patchedSha` is the green commit, every open build re-pulls from now. A green
 *          re-run of the very commit that was red patched nothing, so it clears without a re-pull.
 *   red    any state → red, a fix-forward is wanted. While a fix session runs, a red on the commit already known red
 *          changes nothing; a red on a newer commit means its push did not fix main, so the hold is red again.
 * `covers: false` says the run's commit does not contain the skip merge (or the fix): a stale run proves nothing and is
 * ignored. A conclusion that is no verdict (pending, cancelled, skipped) is ignored as well.
 */
export function onMainCi(state, run, { at } = {}) {
  const s = norm(state);
  const verdict = verdictOf(run?.conclusion);
  if (!verdict || run?.covers === false) return s;
  const sha = str(run?.sha, 64);
  const when = str(at ?? run?.at, 40);

  if (verdict === 'green') {
    if (s.state === 'clear' || s.state === 'patched') return s;
    const wasRed = s.state === 'red' || s.state === 'fixing';
    const rerun = wasRed && !!sha && sha === s.redSha;
    const base = { ...s, skip: null, redSha: '', fix: initial().fix };
    if (wasRed && !rerun) return { ...base, state: 'patched', since: when, patchedSha: sha, repull: { requiredSince: when, done: [] } };
    return s.repull.requiredSince ? { ...base, state: 'patched', since: s.repull.requiredSince } : { ...initial(), since: when };
  }

  if (s.state === 'fixing' && (!sha || sha === s.redSha)) return s;
  if (s.state === 'red') return sha && sha !== s.redSha ? { ...s, redSha: sha } : s;
  return { ...s, state: 'red', since: s.state === 'fixing' ? s.since : when, redSha: sha, fix: { ...s.fix, session: '', build: '', startedAt: '' } };
}

/** The attempts ran out: no further fix-forward session is started, the hold stays and a hand is needed. */
export function needsHand(state, policy = {}) {
  const s = norm(state);
  const max = int(policy?.maxFixAttempts) || DEFAULTS.maxFixAttempts;
  return s.state === 'red' && s.fix.attempts >= max;
}

/** True when a fix-forward session should be started now: main is red, none is on it, attempts are left. */
export function wantsFixForward(state, policy = {}) {
  const s = norm(state);
  return s.state === 'red' && !needsHand(s, policy);
}

/** What to start when `wantsFixForward` says so: the model, the red commit, the skip that led here, the attempt number. */
export function fixForwardPlan(state, policy = {}) {
  const s = norm(state);
  if (!wantsFixForward(s, policy)) return null;
  return { model: str(policy?.fixModel) || DEFAULTS.fixModel, sha: s.redSha, skip: s.skip, attempt: s.fix.attempts + 1 };
}

/**
 * A fix-forward session started: red → fixing, one more attempt. `session` is its id or { session, build, at }.
 * Only a red main takes a fix session; in any other state (also a second start while fixing) nothing changes.
 */
export function onFixStarted(state, session, { at } = {}) {
  const s = norm(state);
  const id = str(typeof session === 'object' && session ? session.session ?? session.id : session);
  if (s.state !== 'red' || !id) return s;
  const when = str(at ?? session?.at ?? session?.startedAt, 40);
  return { ...s, state: 'fixing', fix: { session: id, build: str(session?.build), startedAt: when, attempts: s.fix.attempts + 1 } };
}

/**
 * The fix-forward session ended without main going green: `{ session, result }`, result one of FIX_RESULTS.
 * `pushed` means its fix is on main and CI has not answered: the hold stays fixing until `onMainCi` does. Anything else
 * puts the hold back to red so the next attempt is wanted. An end from a session that is not the one on record is ignored.
 */
export function onFixEnded(state, end) {
  const s = norm(state);
  if (s.state !== 'fixing') return s;
  const id = str(typeof end === 'object' && end ? end.session ?? end.id : end);
  if (id && id !== s.fix.session) return s;
  if (str(end?.result, 40) === 'pushed') return s;
  return { ...s, state: 'red', fix: { ...s.fix, session: '', build: '', startedAt: '' } };
}

/**
 * The fix-forward build is the one thing that builds and lands through the hold. A build is the fix-forward when it
 * says so itself (`fixForward: true` or `kind: 'fix-forward'`), or when the record names it (its id or its session).
 */
export function isFixForward(build, state) {
  if (!build || typeof build !== 'object') return false;
  if (build.fixForward === true || build.kind === 'fix-forward') return true;
  if (!state) return false;
  const s = norm(state);
  if (s.state !== 'fixing') return false;
  const id = str(build.id);
  const session = str(build.session);
  return (!!s.fix.build && id === s.fix.build) || (!!s.fix.session && session === s.fix.session);
}

const held = (state, build) => {
  const s = norm(state);
  return HOLDING.includes(s.state) && !isFixForward(build, s);
};

/** True until main is green: no new build and no next step is started. Pass the build to exempt the fix-forward. */
export function blocksBuilding(state, build) { return held(state, build); }

/** True until main is green: no PR lands. Pass the build to exempt the fix-forward. */
export function blocksLanding(state, build) { return held(state, build); }

/**
 * Once main is patched, a build or branch that was open then merges main before it continues or lands.
 * Not owed by: the fix-forward itself, a build already marked (`markRepulled`), a build whose `mainSha` (the main
 * commit it last merged) is the patched one, a closed build, a build that has not cut a branch yet, and a build whose
 * branch was cut (`branchedAt`) after the patch. A bare branch is passed as `{ id: '<branch name>' }`.
 */
export function needsRepull(state, build) {
  const s = norm(state);
  if (!s.repull.requiredSince) return false;
  const id = str(typeof build === 'string' ? build : build?.id);
  if (!id) return false;
  const b = typeof build === 'object' && build ? build : {};
  if (isFixForward(b, s)) return false;
  if (s.repull.done.includes(id)) return false;
  if (s.patchedSha && str(b.mainSha, 64) === s.patchedSha) return false;
  const status = str(b.status, 40);
  if (CLOSED_STATUSES.includes(status)) return false;
  if (UNSTARTED_STATUSES.includes(status) && !str(b.branch)) return false;
  const branchedAt = str(b.branchedAt, 40);
  if (branchedAt && branchedAt >= s.repull.requiredSince) return false;
  return true;
}

/** The build (or branch) merged the patched main. Recorded once; a no-op when no re-pull is owed. */
export function markRepulled(state, buildId) {
  const s = norm(state);
  const id = str(buildId);
  if (!s.repull.requiredSince || !id || s.repull.done.includes(id)) return s;
  return { ...s, repull: { ...s.repull, done: [...s.repull.done, id].slice(-DONE_MAX) } };
}

/**
 * Close the re-pull: given every open build and branch, patched → clear once none of them still owes the merge.
 * In any holding state the debt is only carried, never closed (main is not trusted yet).
 */
export function settle(state, openBuilds = [], { at } = {}) {
  const s = norm(state);
  if (s.state !== 'patched') return s;
  if ((Array.isArray(openBuilds) ? openBuilds : []).some((b) => needsRepull(s, b))) return s;
  return { ...initial(), since: str(at, 40) };
}

const line = (s) => {
  const skip = s.skip ? `${s.skip.build || 'a build'}${s.skip.pr ? ` (PR ${s.skip.pr})` : ''}` : '';
  if (s.state === 'watching') return `Main is on hold: ${skip} landed without CI and CI on main has not passed yet.`;
  if (s.state === 'red') return needsHand(s)
    ? `Main is red and ${s.fix.attempts} fix-forward session(s) did not fix it: it needs a hand.`
    : `Main is red${skip ? ` after ${skip} landed without CI` : ''}: a fix-forward session is wanted.`;
  if (s.state === 'fixing') return `Main is red: fix-forward session ${s.fix.session} is on it (attempt ${s.fix.attempts}).`;
  if (s.state === 'patched') return 'Main is patched: every open build merges main before it continues or lands.';
  return 'Main is green.';
};

/** The record in one plain line, for the console, the CLI and voice. */
export function describe(state) { return line(norm(state)); }

const gate = (state, build, what) => {
  const s = norm(state);
  if (held(s, build)) return { ok: false, action: 'wait', why: line(s) };
  if (needsRepull(s, build)) return { ok: false, action: 'repull', why: `Main was patched (${s.patchedSha.slice(0, 9) || 'new commit'}): merge main into this branch before it ${what}.` };
  return { ok: true, action: '', why: '' };
};

/** May this build start or take its next step? `{ ok, action: '' | 'wait' | 'repull', why }`. */
export function mayBuild(state, build) { return gate(state, build, 'continues'); }

/** May this build's PR land? `{ ok, action: '' | 'wait' | 'repull', why }`. */
export function mayLand(state, build) { return gate(state, build, 'lands'); }

export const EVENTS = Object.freeze(['skip', 'main-ci', 'fix-started', 'fix-ended', 'repulled', 'settle']);

/** One reducer over every event, for a journal replay and the fixture: `{ type, at, ... }`. Unknown types change nothing. */
export function apply(state, event) {
  const e = event && typeof event === 'object' ? event : {};
  const opt = { at: e.at };
  switch (e.type) {
    case 'skip': return afterSkip(state, e.skip ?? e, opt);
    case 'main-ci': return onMainCi(state, e, opt);
    case 'fix-started': return onFixStarted(state, { session: e.session, build: e.build }, opt);
    case 'fix-ended': return onFixEnded(state, e);
    case 'repulled': return markRepulled(state, e.build);
    case 'settle': return settle(state, e.open, opt);
    default: return norm(state);
  }
}

/** Structural check of a stored record: `{ ok, errors }`. `norm` repairs; this says what was wrong. */
export function validate(o) {
  const errors = [];
  const err = (path, msg) => errors.push(`${path} ${msg}`);
  if (!o || typeof o !== 'object') return { ok: false, errors: ['record is not an object'] };
  if (o.$axf !== SCHEMA) err('$axf', `must be ${SCHEMA}`);
  if (!STATES.includes(o.state)) err('state', `must be one of ${STATES.join(' | ')}`);
  if (typeof o.since !== 'string') err('since', 'must be a string');
  if (o.skip !== null && (typeof o.skip !== 'object' || ['build', 'pr', 'mergeSha'].some((k) => typeof o.skip[k] !== 'string'))) err('skip', 'must be null or { build, pr, mergeSha }');
  if (typeof o.redSha !== 'string') err('redSha', 'must be a string');
  if (!o.fix || typeof o.fix.session !== 'string' || typeof o.fix.build !== 'string' || typeof o.fix.startedAt !== 'string' || !Number.isInteger(o.fix.attempts) || o.fix.attempts < 0) err('fix', 'must be { session, build, startedAt, attempts }');
  if (typeof o.patchedSha !== 'string') err('patchedSha', 'must be a string');
  if (!o.repull || typeof o.repull.requiredSince !== 'string' || !Array.isArray(o.repull.done) || o.repull.done.some((x) => typeof x !== 'string' || !x)) err('repull', 'must be { requiredSince, done: [buildIds] }');
  if (errors.length) return { ok: false, errors };
  if (o.state === 'fixing' && !o.fix.session) err('fix.session', 'is required while fixing');
  if (o.state === 'patched' && !o.repull.requiredSince) err('repull.requiredSince', 'is required while patched');
  if (o.state === 'clear' && (o.skip || o.fix.session || o.redSha || o.patchedSha || o.repull.requiredSince)) err('state', 'clear carries no skip, red commit, fix session, patched commit or owed re-pull');
  if (!o.repull.requiredSince && o.repull.done.length) err('repull.done', 'is empty when no re-pull is owed');
  if (new Set(o.repull.done).size !== o.repull.done.length) err('repull.done', 'has a build twice');
  return { ok: errors.length === 0, errors };
}
