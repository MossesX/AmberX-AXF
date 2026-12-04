/**
 * Landing line (landing-line@1). Brett, Nov 14 2026: "We gotta get rid of that merge tier and start landing them one
 * at a time." The merge queue's stacks and batches go; what replaces them is one ordered line of finished builds / PRs,
 * landed one after the other, each on the main it will actually sit on. Pure: no IO, no git, no model. The host runner
 * (push-banner's lander), the console view, the CLI and the voice side all read these rules and nothing else.
 *
 * One entry at a time:
 *   waiting → merging-main → regenerating → checking → landing → landed
 *                 │               │             │          └→ merging-main   (main moved under it: once more)
 *                 └→ fix-filed    └→ fix-filed  ├→ checking (cancelled / superseded / stale run: not a result, re-run)
 *                                                └→ fix-filed (failure / timed_out: red)
 *   any live state → paused (by hand) → waiting (resume);  any live state → skipped (by hand, out of the line)
 *   fix-filed → waiting when the fix lands on the branch (new head)
 * Exactly one entry is in flight (merging-main, regenerating, checking, landing, landing-on-fix, merged-after-fix,
 * smoke-running, smoke-passed); nothing is stacked on it. When an entry goes red a fix build is filed for it and the
 * line moves on to the next one at once.
 *
 * Red CI: the fix goes out as its own PR (Brett, Nov 30 2026: "a fix session makes the fix as its own small PR (its own
 * branch off main, only the fix), runs CI once on that, and merges it by itself. Then the original build lands on top
 * without another full rerun of the failing cycle. A fix PR that fails gets another fix session, same way, until it
 * works; never a hand fix, never a skip."). Spec: framework/spec/LANDING-LINE.md.
 *   original:   checking ─red→ fix-pending ─(fix entry added, ahead of it)→ fix-open ─(fix landed)→ fix-landed
 *               ─start→ landing-on-fix ─(merged, no second CI run)→ merged-after-fix → smoke-running
 *               ─┬ passed → smoke-passed → landed
 *                └ failed → fix-merge-failed (the merge is reverted on main; a Fable fix; rejoin on a new head → waiting)
 *   fix entry:  waiting → … → checking ─green→ landing → landed      (the original: fix-landed)
 *                                      └red→ ci-red (history)         (the original: fix-pending, attempt n + 1)
 *   CI never runs again on a red head, and nothing pushed onto the branch by hand moves a red entry on (no rejoin).
 *   A code conflict is not this flow: it stays fix-filed and is resolved on the branch.
 *
 * Merged right after its fix (Brett, Dec 2 2026: "when a build's CI fix PR merges green, merge the original PR right
 * away. No second CI run on it. Only if something else landed on main in between, check for a clash first. Right after
 * that merge, run a quick smoke test on main. If it fails: revert the merge on main, give the build a new status
 * 'fix-merge-failed', hand it to a Fable fix"). The green fix PR is the verdict: `afterFixMerge` says whether a clash
 * check is owed (only when main is no longer the fix's merge commit), `check` is refused in landing-on-fix, and the
 * smoke test on main (SMOKE_CHECKS) is what stands between the merge and `landed`.
 *
 * A stopped build never blocks the line (Brett, Dec 4 2026: a stopped build finished, kept first place, and nothing
 * behind it landed). An entry that carries a `hold` (the stop's reason in plain words) is never first among the entries
 * that can land: it joins behind them, an `add` that says it is stopped takes it out of the slot and puts it there, and
 * the same `add` without the hold (the stop was lifted) releases it back to its place by age. `waitReason` says in
 * one word and one line why each entry is not landing right now (WAIT_CODES).
 *
 * A cancelled, superseded or stale CI run is never a verdict: a result is only success (green) or failure / timed_out
 * (red). Everything else re-runs on the same head and is logged as a retry on the attempt, never as a failure.
 */
import { fixBranchName } from './fix-pr.mjs';

export const LINE_FRAME = 'landing-line@1';
export const ENTRY_FRAME = 'landing-entry@1';
export const ATTEMPT_FRAME = 'landing-attempt@1';

/** Every state an entry can be in, in line order. */
export const STATES = Object.freeze(['waiting', 'merging-main', 'regenerating', 'checking', 'landing', 'landed', 'fix-filed', 'skipped', 'paused', 'ci-red', 'fix-pending', 'fix-open', 'fix-landed', 'landing-on-fix', 'merged-after-fix', 'smoke-running', 'smoke-passed', 'fix-merge-failed']);
/** The states that hold the one slot: while one entry is in any of them no other entry starts. */
export const IN_FLIGHT = Object.freeze(['merging-main', 'regenerating', 'checking', 'landing', 'landing-on-fix', 'merged-after-fix', 'smoke-running', 'smoke-passed']);
/** States an entry leaves the line from (kept in history, never started again). */
export const TERMINAL = Object.freeze(['landed', 'skipped', 'ci-red']);
/** States an entry can still be moved, paused or skipped from. */
export const LIVE = Object.freeze(['waiting', 'merging-main', 'regenerating', 'checking', 'landing', 'paused', 'fix-filed', 'fix-pending', 'fix-open', 'fix-landed', 'landing-on-fix', 'merged-after-fix', 'smoke-running', 'smoke-passed', 'fix-merge-failed']);
/** The states of the fix-PR flow (red CI is fixed by its own PR off main), in order. */
export const FIX_FLOW = Object.freeze(['ci-red', 'fix-pending', 'fix-open', 'fix-landed', 'landing-on-fix']);
/** The states an original waits in while its fix is on the way: the slot is free, and nothing but the fix moves it on. */
export const FIX_WAIT = Object.freeze(['fix-pending', 'fix-open', 'fix-landed']);
/** The states one fix link ({ n, build, branch, pr, state, … } in an original's `fixes`) passes through. */
export const FIX_LINK_STATES = Object.freeze(['fix-pending', 'fix-open', 'ci-red', 'fix-landed']);
/** The states of an original merged right after its fix, in order: on main, the smoke test decides. Then landed, or fix-merge-failed. */
export const AFTER_FIX_FLOW = Object.freeze(['merged-after-fix', 'smoke-running', 'smoke-passed', 'fix-merge-failed']);
/** The entry's merge is on main: it holds the slot and no hand pauses, skips or removes it. Only the smoke test moves it on. */
export const ON_MAIN = Object.freeze(['merged-after-fix', 'smoke-running', 'smoke-passed']);
/** What the quick smoke test on main runs right after the merge (the default `smoke.checks`): three test sets and the console's health. */
export const SMOKE_CHECKS = Object.freeze(['lander', 'pipeline', 'account-switch', 'console-health']);
/** How a smoke test stands on an entry (`smoke.state`). */
export const SMOKE_STATES = Object.freeze(['running', 'passed', 'failed']);
/** The model a fix-merge-failed entry's fix is handed to. */
export const SMOKE_FIX_MODEL = 'Fable';
/** From this fix attempt on the chain is said out loud (`needsLook`: a systems check banner item). It has no cap. */
export const FIX_BANNER_AFTER = 3;
/** The word a landing on top of a fix carries (`ci.by`), and the gate's verdict for it (gate-rules@1). */
export const FIXED_BY_PR = 'fixed-by-pr';
export const STATE_LABEL = Object.freeze({
  waiting: 'Waiting', 'merging-main': 'Merging main in', regenerating: 'Regenerating', checking: 'Checking', landing: 'Landing',
  landed: 'Landed', 'fix-filed': 'Fix filed', skipped: 'Skipped', paused: 'Paused',
  'ci-red': 'CI red', 'fix-pending': 'Fix pending', 'fix-open': 'Fix PR open', 'fix-landed': 'Fix landed', 'landing-on-fix': 'Landing on the fix',
  'merged-after-fix': 'Merged after its fix', 'smoke-running': 'Smoke test running', 'smoke-passed': 'Smoke test passed', 'fix-merge-failed': 'Fix merge failed',
});
export const STATE_TONE = Object.freeze({
  waiting: 'muted', 'merging-main': 'info', regenerating: 'info', checking: 'info', landing: 'accent',
  landed: 'ok', 'fix-filed': 'danger', skipped: 'muted', paused: 'warn',
  'ci-red': 'danger', 'fix-pending': 'warn', 'fix-open': 'info', 'fix-landed': 'ok', 'landing-on-fix': 'accent',
  'merged-after-fix': 'accent', 'smoke-running': 'info', 'smoke-passed': 'ok', 'fix-merge-failed': 'danger',
});

/**
 * Why an entry is not landing right now, one word (`waitReason`):
 *   held       it is stopped / not ready (`hold`): passed over, behind the ones that can land, until it is released
 *   stopped    paused by hand: it keeps its place and is passed over until it is resumed
 *   ci         its CI run on the head has no verdict yet
 *   main-hold  nothing new starts: the line is off, or the host says main is held (main-hold@1)
 *   fix-pr     its fix is on the way (a fix PR off main, a conflict fix on the branch, a fix after a failed fix merge)
 *   behind     it waits for the entry ahead of it
 *   next       nothing is ahead of it: it is the next one the runner starts
 * '' for an entry that is landing (it waits for nothing).
 */
export const WAIT_CODES = Object.freeze(['held', 'stopped', 'ci', 'main-hold', 'fix-pr', 'behind', 'next']);

/** How one attempt ended. */
export const ATTEMPT_RESULTS = Object.freeze(['landed', 'retry', 'red', 'conflict', 'aborted', 'reverted']);

/**
 * Events the runner and the hands (console, CLI, MCP, voice) send. `by` on a hand event says who (Brett, an agent).
 *   add            a finished build / PR joins at the back        { entry }   (an entry with `fixFor` is a fix build: it
 *                  goes in right ahead of its original, which is fix-open from then on). A stopped one (`entry.hold`,
 *                  the reason) joins held, behind every entry that can land. For an entry already in the line only
 *                  the stop is read: with a hold it is held (out of the slot, behind the ones that can land); without
 *                  one a held entry is released and returns to its place by age
 *   start          the first waiting entry takes the slot          (the runner)
 *   merged-main    main merged into the branch                     { sha }
 *   conflict       merging main hit a code conflict → fix-filed    { files }
 *   regenerated    fixtures / locks regenerated, pushed            { head }
 *   check          a CI run on the head was seen                   { run } | { runs }  (classifyCheckRun decides)
 *                  red on an original → fix-pending (a fix build off main; never a re-run on the branch); red on a fix
 *                  entry → it leaves as ci-red and its original gets the next attempt; refused in landing-on-fix (no
 *                  second CI run after a green fix)
 *   main-moved     main changed in code while it was checking      { mainSha }  → merging-main again (landing-on-fix:
 *                  it stays, and a clash check is owed before the merge)
 *   land           CI green → merging the PR                       (the runner)
 *   landed         the PR is on main                               { sha }   (a fix entry: its original is fix-landed)
 *   land-rejected  GitHub refused the merge (main moved)           { why }  → merging-main again (landing-on-fix: once more)
 *   merged-after-fix   the original's PR is on main, right after its fix, no CI run   { sha, mainSha?, clash? }
 *                  landing-on-fix → merged-after-fix. `sha` is the merge commit. When main is no longer the fix's merge
 *                  commit the event needs `clash: 'clean'` (the clash check ran); a clash found is `conflict`
 *   smoke-running  the smoke test started on main                  { checks? }  (default SMOKE_CHECKS)
 *   smoke-passed   every smoke check passed                        → smoke-passed; `landed` retires it (install as usual)
 *   fix-merge-failed   the smoke test failed and the merge was reverted on main   { failedChecks, revertSha, why? }
 *                  smoke-running → fix-merge-failed: the slot is free, `fixMerge` keeps merge sha, revert sha and the
 *                  failed checks, `fix` is the request for a Fable fix, `needsLook` raises the alert
 *   pause          by hand                                         { why, by }
 *   resume         by hand                                         { by }  → waiting
 *   skip           by hand, out of the line                        { why, by }
 *   move           by hand, to an index among the live entries     { to, by }  (0 = front; the in-flight entry stays ahead)
 *   rejoin         a conflict fix landed on the branch             { head }  fix-filed → waiting (never from a red CI);
 *                  fix-merge-failed → waiting the same way (the fix for the smoke failure is on the branch: a new head)
 *   remove         the PR closed or the build was cancelled        { why }
 *   on / off       the whole line runs or holds                    { by }
 */
export const EVENTS = Object.freeze(['add', 'start', 'merged-main', 'conflict', 'regenerated', 'check', 'main-moved', 'land', 'landed', 'land-rejected', 'pause', 'resume', 'skip', 'move', 'rejoin', 'remove', 'on', 'off', 'merged-after-fix', 'smoke-running', 'smoke-passed', 'fix-merge-failed']);

const HISTORY_MAX = 200;
const ATTEMPTS_MAX = 30;
const NOTE_MAX = 600;
const FIXES_MAX = 100;
const str = (v, n = 300) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const num = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
const sha = (v) => (/^[0-9a-f]{7,64}$/i.test(String(v || '')) ? String(v).toLowerCase() : '');
const list = (v, n = 20) => (Array.isArray(v) ? v.map((x) => str(x, 160)).filter(Boolean).slice(0, n) : []);

// ------------------------------------------------------------------ records

/** An empty line. */
export function emptyLine(at = new Date().toISOString()) {
  return { $axf: LINE_FRAME, rev: 0, at, on: true, mainSha: '', entries: [], history: [] };
}

/** The id an entry is known by everywhere: its PR number when it has one, else its build id. */
export const entryId = (e) => (num(e?.pr) ? `pr-${e.pr}` : e?.build ? `build-${str(e.build, 80)}` : '');

/** One well-formed entry from whatever the caller knows (PR, build, branch, title). Starts waiting. */
export function normEntry(e, at = new Date().toISOString()) {
  const pr = num(e?.pr) || num(Number(String(e?.pr || '').replace(/^#/, '')));
  const out = {
    $axf: ENTRY_FRAME, id: str(e?.id, 100) || entryId({ ...e, pr }), pr, build: str(e?.build, 80), branch: str(e?.branch, 200), title: str(e?.title, 300),
    url: str(e?.url, 300), agent: str(e?.agent, 80), priority: /^P[0-3]$/.test(str(e?.priority)) ? e.priority : '', head: sha(e?.head),
    state: STATES.includes(e?.state) ? e.state : 'waiting', since: str(e?.since, 40) || at, addedAt: str(e?.addedAt, 40) || at,
    attempts: Array.isArray(e?.attempts) ? e.attempts.slice(-ATTEMPTS_MAX) : [],
  };
  if (!out.id) throw new Error('an entry needs a PR number or a build id');
  if (e?.note) out.note = str(e.note, NOTE_MAX);
  if (e?.outcome && typeof e.outcome === 'object') out.outcome = { ...e.outcome };
  if (e?.hold) out.hold = str(e.hold, 200);
  const fixFor = normFixFor(e?.fixFor);
  if (fixFor) out.fixFor = fixFor;
  if (Array.isArray(e?.fixes) && e.fixes.length) out.fixes = e.fixes.map(normFixLink).filter(Boolean).slice(-FIXES_MAX);
  if (e?.needsLook === true) out.needsLook = true;
  const fixMerge = normFixMerge(e?.fixMerge);
  if (fixMerge) out.fixMerge = fixMerge;
  return out;
}

/** `fixFor` on a fix entry: { entry, build, attempt, failedHead, failedChecks }, or null. */
export function normFixFor(f) {
  if (!f || typeof f !== 'object') return null;
  const entry = str(f.entry, 100); const build = str(f.build, 80); const attempt = num(f.attempt);
  if ((!entry && !build) || !attempt) return null;
  return { entry, build, attempt, failedHead: sha(f.failedHead), failedChecks: list(f.failedChecks, 20) };
}

/** One fix link on an original: { n, build, branch, pr, state, at, failedHead, failedChecks, runUrl, sha? }, or null. */
export function normFixLink(f) {
  if (!f || typeof f !== 'object' || !num(f.n)) return null;
  return {
    n: f.n, build: str(f.build, 80), branch: str(f.branch, 200), pr: num(f.pr), state: FIX_LINK_STATES.includes(f.state) ? f.state : 'fix-pending', at: str(f.at, 40),
    failedHead: sha(f.failedHead), failedChecks: list(f.failedChecks, 20), runUrl: str(f.runUrl, 300), ...(sha(f.sha) ? { sha: sha(f.sha) } : {}),
  };
}

/**
 * `fixMerge` on an entry whose merge after its fix broke the smoke test and was reverted:
 * { mergeSha, revertSha, failedChecks, at, fix, pr, head }, or null. `fix` / `pr` name the fix attempt and its PR the
 * entry was merged on top of, `head` the branch head that was merged (a rejoin needs another one).
 */
export function normFixMerge(f) {
  if (!f || typeof f !== 'object' || !sha(f.mergeSha) || !sha(f.revertSha)) return null;
  const failedChecks = list(f.failedChecks, 20);
  if (!failedChecks.length) return null;
  return { mergeSha: sha(f.mergeSha), revertSha: sha(f.revertSha), failedChecks, at: str(f.at, 40), fix: num(f.fix), pr: num(f.pr), head: sha(f.head) };
}

/** The newest fix link of an entry, or null. */
export const lastFix = (e) => (Array.isArray(e?.fixes) && e.fixes.length ? e.fixes[e.fixes.length - 1] : null);
/** Is this entry a fix build's (it carries `fixFor`)? */
export const isFixEntry = (e) => !!e?.fixFor;

const openAttempt = (e) => e.attempts.find((a) => !a.endedAt) || null;

function newAttempt(e, at, head) {
  const n = e.attempts.length + 1;
  return { $axf: ATTEMPT_FRAME, n, startedAt: at, head: head || e.head, steps: ['merging-main'] };
}

function closeAttempt(e, at, result, extra = {}) {
  const a = openAttempt(e);
  if (!a) return e;
  const done = { ...a, endedAt: at, result, ...extra };
  return { ...e, attempts: e.attempts.map((x) => (x === a ? done : x)).slice(-ATTEMPTS_MAX) };
}

function noteStep(e, state) {
  const a = openAttempt(e);
  if (!a) return e;
  const steps = a.steps.includes(state) ? a.steps : [...a.steps, state];
  return { ...e, attempts: e.attempts.map((x) => (x === a ? { ...x, steps } : x)) };
}

function setState(e, state, at, extra = {}) {
  return noteStep({ ...e, ...extra, state, since: at }, state);
}

// ------------------------------------------------------------------ check runs

/**
 * What one GitHub Actions check run means for the head under test:
 *   green    completed, success (or neutral: it did not fail)
 *   red      completed, failure | timed_out | action_required | startup_failure
 *   running  queued / in progress
 *   retry    not a result: cancelled, stale, or the run is for another head (superseded): run CI again on the same head
 *   ignore   not CI: a skipped job, or a check from another app (CodeRabbit)
 * Returns { verdict, reason, name }. `reason` is the word for the view: cancelled | stale | superseded | skipped | not-ours | success | failure | …
 */
export function classifyCheckRun(run, { head = '' } = {}) {
  const name = str(run?.name, 120);
  const app = run?.app?.slug || 'github-actions';
  if (app !== 'github-actions') return { verdict: 'ignore', reason: 'not-ours', name };
  const runHead = sha(run?.head_sha || run?.headSha || run?.head);
  if (head && runHead && runHead !== sha(head)) return { verdict: 'retry', reason: 'superseded', name };
  if (run?.status && run.status !== 'completed') return { verdict: 'running', reason: str(run.status, 40) || 'running', name };
  const c = str(run?.conclusion, 40);
  if (c === 'skipped') return { verdict: 'ignore', reason: 'skipped', name };
  if (c === 'success' || c === 'neutral') return { verdict: 'green', reason: c, name };
  if (['failure', 'timed_out', 'action_required', 'startup_failure'].includes(c)) return { verdict: 'red', reason: c, name };
  if (c === 'cancelled' || c === 'stale' || c === '') return { verdict: 'retry', reason: c || 'no-conclusion', name };
  return { verdict: 'retry', reason: c, name };
}

/**
 * All the runs on a head together: red if any is red; else running if any still runs; else retry if any was cancelled /
 * superseded / stale; else green when at least one is green; else none. `failing` names the red jobs, `retry` the ones
 * to run again.
 */
export function classifyCheckRuns(runs, { head = '' } = {}) {
  const cs = (Array.isArray(runs) ? runs : []).map((r) => classifyCheckRun(r, { head })).filter((c) => c.verdict !== 'ignore');
  const of = (v) => cs.filter((c) => c.verdict === v);
  if (of('red').length) return { verdict: 'red', failing: of('red').map((c) => c.name).filter(Boolean).slice(0, 10), retry: [] };
  if (of('running').length) return { verdict: 'running', failing: [], retry: [] };
  if (of('retry').length) return { verdict: 'retry', failing: [], retry: of('retry').map((c) => `${c.name || 'run'}: ${c.reason}`).slice(0, 10) };
  if (of('green').length) return { verdict: 'green', failing: [], retry: [] };
  return { verdict: 'none', failing: [], retry: [] };
}

// ------------------------------------------------------------------ reading the line

export const inFlight = (line) => (line?.entries || []).find((e) => IN_FLIGHT.includes(e.state)) || null;
export const liveEntries = (line) => (line?.entries || []).filter((e) => LIVE.includes(e.state));
export const findEntry = (line, id) => (line?.entries || []).find((e) => e.id === id || (num(Number(id)) && e.pr === Number(id)) || e.build === id) || null;

/**
 * The entry the runner should start now, or null: the first waiting one, only when the line is on and nothing is in
 * flight. An entry with a `hold` (not ready: UI Review, draft, red PR checks) is passed over; the next waiting one goes.
 */
export function next(line) {
  if (!line || line.on === false) return null;
  if (inFlight(line)) return null;
  return (line.entries || []).find((e) => (e.state === 'waiting' || e.state === 'fix-landed') && !e.hold) || null;
}

/** Is the entry held (stopped, not ready): it carries a reason and nothing starts it until the reason is gone? */
export const isHeld = (e) => !!e?.hold;
/** The short name an entry goes by in a sentence: "#701", else its build id. */
export const entryName = (e) => (e?.pr ? `#${e.pr}` : e?.build || e?.id || '');

/**
 * Why entry `e` is not landing right now → { code, text }: one of WAIT_CODES and one plain line. Pure. `mainHold` is
 * the host's word that main is held (main-hold@1: its reason, '' when main is free); the line being off reads the same.
 * { code: '', text: '' } for an entry that is landing.
 */
export function waitReason(line, e, { mainHold = '' } = {}) {
  if (!e) return { code: '', text: '' };
  const fix = lastFix(e);
  if (e.hold && !IN_FLIGHT.includes(e.state)) return { code: 'held', text: `held: ${e.hold}. It returns to the line when it is released.` };
  if (e.state === 'paused') return { code: 'stopped', text: `stopped: ${e.outcome?.text || 'paused by hand'}. It keeps its place and goes on when it is resumed.` };
  if (e.state === 'fix-pending') return { code: 'fix-pr', text: `waiting for its fix PR: attempt ${fix?.n || 1} is being made off main` };
  if (e.state === 'fix-open') return { code: 'fix-pr', text: `waiting for its fix PR${fix?.pr ? ` #${fix.pr}` : fix?.build ? ` ${fix.build}` : ''} (attempt ${fix?.n || 1})` };
  if (e.state === 'fix-filed') return { code: 'fix-pr', text: `waiting for a fix on its branch${e.fix?.id ? ` (${e.fix.id})` : ''}` };
  if (e.state === 'fix-merge-failed') return { code: 'fix-pr', text: `waiting for a fix: its merge broke the smoke test on main and was reverted${e.fix?.id ? ` (${e.fix.id})` : ''}` };
  if (e.state === 'checking' && e.ci?.verdict !== 'green') return { code: 'ci', text: e.ci?.verdict === 'retry' ? 'waiting on CI: the run was cancelled or stale, it runs again on the same head' : 'waiting on CI' };
  if (e.state !== 'waiting' && e.state !== 'fix-landed') return { code: '', text: '' };
  const busy = inFlight(line);
  const ahead = busy && busy.id !== e.id ? busy : (line?.entries || []).find((x) => (x.state === 'waiting' || x.state === 'fix-landed') && !x.hold);
  if (line?.on === false || mainHold) return { code: 'main-hold', text: str(mainHold, 300) || 'the line is off: nothing new starts until it is on again' };
  if (ahead && ahead.id !== e.id) return { code: 'behind', text: `behind ${ahead.build ? `build ${ahead.build}` : entryName(ahead)}${ahead.pr && ahead.build ? ` (#${ahead.pr})` : ''}` };
  return { code: 'next', text: 'next to land' };
}

/**
 * How an original lands once its fix PR merged green (Brett, Dec 2 2026): right away, with no second CI run. Pure.
 *   → { ok, ci: false, clashCheck, why }
 * `ok` only when the entry's newest fix is on main. `ci` is always false: the green fix PR is the verdict. `clashCheck`
 * is true only when main moved in between: `mainSha` (main right now) is not the fix's merge commit, or one of the two
 * is not known (then the check runs: it costs a trial merge, a missed clash costs main).
 */
export function afterFixMerge(e, { mainSha = '' } = {}) {
  const fix = lastFix(e);
  if (!fix || fix.state !== 'fix-landed') return { ok: false, ci: false, clashCheck: false, why: fix ? `fix attempt ${fix.n} is ${fix.state}: nothing merges before a fix is on main` : 'no fix is on main for it' };
  const main = sha(mainSha);
  const who = `fix ${fix.pr ? `#${fix.pr}` : fix.build || fix.n}`;
  if (fix.sha && main && main === fix.sha) return { ok: true, ci: false, clashCheck: false, why: `main is still ${who} (${fix.sha.slice(0, 8)}): merge right away, no second CI run, no clash check` };
  return { ok: true, ci: false, clashCheck: true, why: fix.sha && main ? `main moved to ${main.slice(0, 8)} since ${who} landed (${fix.sha.slice(0, 8)}): check for a clash, then merge with no second CI run` : `main since ${who} landed is not known: check for a clash, then merge with no second CI run` };
}

/**
 * May CI run on `head` of this entry (the rule of PR 1042: no CI re-run on a real failure without a fix)? → { ok, why }.
 * Yes for a head with no red verdict on it yet. For an entry whose one run was red: never again. Once its fix is on
 * main it merges with no second CI run (`afterFixMerge`). The one way back to a CI run is a new head after a failed
 * fix merge (fix-merge-failed → rejoin): that head has had no verdict, so it gets its one run. No hand, flag or event
 * overrides it.
 */
export function mayCheck(e, head = '') {
  const h = sha(head) || sha(e?.head);
  const reds = (Array.isArray(e?.attempts) ? e.attempts : []).filter((a) => a.result === 'red');
  const fix = lastFix(e);
  if (!reds.length && !fix) return { ok: true, why: '' };
  if (h && (reds.some((a) => a.head === h) || (e.fixes || []).some((f) => f.failedHead === h))) return { ok: false, why: `CI was red on ${h.slice(0, 8)}: it is not run again on that head` };
  if (!fix || fix.state !== 'fix-landed') return { ok: false, why: `CI was red on ${(fix?.failedHead || reds.at(-1)?.head || '').slice(0, 8) || 'its head'}: no re-run without a landed fix${fix ? ` (fix attempt ${fix.n} is ${fix.state})` : ''}` };
  const failed = normFixMerge(e?.fixMerge);
  if (failed && failed.fix === fix.n && e.state !== 'fix-merge-failed' && h && h !== failed.head) return { ok: true, why: '' };
  return { ok: false, why: `fix ${fix.pr ? `#${fix.pr}` : fix.n} is on main: it merges with no second CI run; the smoke test on main is the check` };
}

/** The plain-words outcome of a red run, for the fix build, the PR comment and the alert. */
export function redReason(e, { failing = [], runUrl = '', onto = '' } = {}) {
  const jobs = list(failing, 4);
  const who = e.pr ? `#${e.pr}` : e.build || e.id;
  return `${who} broke CI when landed on main${onto ? ` ${onto.slice(0, 8)}` : ''}${jobs.length ? ` (failed: ${jobs.join(', ')})` : ''}.${runUrl ? ` Run: ${runUrl}` : ''}`.slice(0, NOTE_MAX);
}

/**
 * The fix build the runner files for a red or conflicting entry: pure data, the host creates the build. One per
 * (entry, head): the id carries the head so a second red on the same head never files twice.
 */
export function fixRequest(e, { why = '', files = [], failing = [], runUrl = '', attempt = 0, onBranch = false } = {}) {
  const base = e.build || (e.pr ? `pr-${e.pr}` : e.id);
  const slug = String(base).replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
  const kind = files.length ? 'conflict' : 'ci';
  const text = why || (kind === 'conflict'
    ? `Merging main into ${e.branch || base} conflicts in code (${list(files, 4).join(', ')}). Resolve the conflicts, keep both sides' intent, push.`
    : redReason(e, { failing, runUrl }));
  // red CI: the fix is its own build on its own branch off main, one per attempt (fix/<build>-<n>); it never touches e.branch.
  // `id` names the request. The fix BUILD's id is not made here (build-id@1): the host asks the one maker with the words
  // in `ask`, which usually gives this same name; the fix entry that joins the line carries the id the maker gave
  // (`onBranch`: a kick-out migrated from merge-queue@1, filed on the branch before this rule; its record stays as it was)
  if (kind === 'ci' && !onBranch) {
    const n = num(attempt) || (lastFix(e)?.n || 0) + 1;
    return {
      id: `fix-${slug.slice(0, 34 - String(n).length)}-${n}`, title: `Fix CI: ${e.title || base}`.slice(0, 120), kind, for: e.id, pr: e.pr || 0,
      ask: `Fix ${base} ${n}`.slice(0, 120), branch: fixBranchName(slug, n), base: 'main', attempt: n, head: e.head, text, failing: list(failing, 10), files: [], runUrl: str(runUrl, 300), priority: 'P0',
    };
  }
  return {
    id: `fix-${slug}-${(e.head || 'nohead').slice(0, 7)}`.slice(0, 40),
    title: `Fix landing: ${e.title || base}`.slice(0, 120), kind, for: e.id, pr: e.pr || 0, branch: e.branch, head: e.head,
    text, failing: list(failing, 10), files: list(files, 20), runUrl: str(runUrl, 300), priority: 'P1',
  };
}

/** The plain words of a failed fix merge, for the fix build, the status and the phone alert: what broke and what was done. */
export function fixMergeReason(e, { failedChecks = [], mergeSha = '', revertSha = '' } = {}) {
  const who = e.pr ? `#${e.pr}` : e.build || e.id;
  const fix = lastFix(e);
  const checks = list(failedChecks, 6);
  return `${who} broke the smoke test on main right after it merged${fix ? ` on top of fix ${fix.pr ? `#${fix.pr}` : fix.build || fix.n}` : ''}${checks.length ? ` (failed: ${checks.join(', ')})` : ''}. The merge ${sha(mergeSha).slice(0, 8) || '(unknown)'} was reverted on main${sha(revertSha) ? ` as ${sha(revertSha).slice(0, 8)}` : ''}; a ${SMOKE_FIX_MODEL} fix has it.`.slice(0, NOTE_MAX);
}

/**
 * The fix build the runner files for a fix-merge-failed entry: pure data, the host creates the build. It goes to
 * Fable, on the build's own branch (the entry is off main again: there is nothing on main to fix). One per merge: the
 * id carries the merge commit.
 */
export function smokeFixRequest(e, { failedChecks = [], mergeSha = '', revertSha = '', why = '' } = {}) {
  const base = e.build || (e.pr ? `pr-${e.pr}` : e.id);
  const slug = String(base).replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
  const m = sha(mergeSha);
  return {
    id: `fix-${slug.slice(0, 22)}-smoke-${(m || 'nomerge').slice(0, 7)}`, title: `Fix smoke test: ${e.title || base}`.slice(0, 120), kind: 'smoke', for: e.id, pr: e.pr || 0,
    ask: `Fix ${base} smoke`.slice(0, 120), branch: e.branch, head: e.head, text: str(why, NOTE_MAX) || fixMergeReason(e, { failedChecks, mergeSha, revertSha }),
    failing: list(failedChecks, 10), files: [], runUrl: '', priority: 'P0', model: SMOKE_FIX_MODEL, mergeSha: m, revertSha: sha(revertSha),
  };
}

// ------------------------------------------------------------------ transitions

const illegal = (e, ev) => new Error(`${e.id}: ${ev} is not allowed from ${e.state}`);

/**
 * Apply one event to the line. Returns a new line (the input is never changed); throws on an event that isn't allowed
 * from the entry's state, or when a second entry would take the slot. `ev` = { type, id?, at?, by?, …data }.
 */
export function transition(line, ev) {
  const at = str(ev?.at, 40) || new Date().toISOString();
  const type = str(ev?.type, 40);
  if (!EVENTS.includes(type)) throw new Error(`unknown event ${type || '(none)'}`);
  const L = { ...(line || emptyLine(at)), entries: [...(line?.entries || [])], history: [...(line?.history || [])] };
  const bump = (l) => ({ ...l, rev: (l.rev || 0) + 1, at });

  if (type === 'on' || type === 'off') return bump({ ...L, on: type === 'on', onBy: str(ev.by, 80), onAt: at });

  if (type === 'add') {
    const e = normEntry(ev.entry || ev, at);
    const at0 = L.entries.findIndex((x) => x.id === e.id);
    if (at0 >= 0) {
      // already in the line: only its stop is read. Stopped → held, out of the slot and behind the ones that can land;
      // the stop lifted → released, back to its place by age. Anything else: nothing changes
      const was = L.entries[at0];
      if (e.hold && e.hold !== was.hold && !ON_MAIN.includes(was.state) && !isFixEntry(was)) {
        let held = { ...was, hold: e.hold, since: at };
        if (IN_FLIGHT.includes(was.state)) held = { ...closeAttempt(held, at, 'aborted', { why: `stopped while ${was.state}: ${e.hold}`.slice(0, 300) }), state: was.state === 'landing-on-fix' ? 'fix-landed' : 'waiting' };
        if (held.state === 'waiting') { delete held.ci; delete held.mainMoved; }
        L.entries.splice(at0, 1);
        L.entries.splice(heldPlace(L.entries, held), 0, held);
        return bump(L);
      }
      if (!e.hold && was.hold) {
        const free = { ...was, since: at }; delete free.hold;
        L.entries.splice(at0, 1);
        L.entries.splice(agePlace(L.entries, free), 0, free);
        return bump(L);
      }
      return L;
    }
    const done = L.history.find((x) => x.id === e.id && x.state === 'landed' && x.head && x.head === e.head);
    if (done) return L; // this head already landed
    if (e.fixFor) {
      // a fix build: right ahead of its original (never ahead of the one in flight), and the original is fix-open
      const k = L.entries.findIndex((x) => x.id === e.fixFor.entry || (e.fixFor.build && x.build === e.fixFor.build));
      const orig = k >= 0 ? L.entries[k] : null;
      if (!orig || !['fix-pending', 'fix-open'].includes(orig.state) || lastFix(orig)?.n !== e.fixFor.attempt) throw new Error(`${e.id}: no entry waits for fix attempt ${e.fixFor.attempt} of ${e.fixFor.entry || e.fixFor.build}`);
      const fixes = orig.fixes.map((f) => (f.n === e.fixFor.attempt ? { ...f, build: e.build || f.build, branch: e.branch || f.branch, pr: e.pr || f.pr, state: 'fix-open', at } : f));
      L.entries[k] = { ...orig, fixes, state: 'fix-open', since: at };
      const fixEntry = { ...e, fixFor: { ...e.fixFor, entry: orig.id, build: orig.build || e.fixFor.build } };
      L.entries.splice(k, 0, fixEntry);
      return bump(L);
    }
    // at the back of the ones that can land: a held entry (stopped, not ready) never stands ahead of one that can go
    L.entries.splice(e.hold ? heldPlace(L.entries, e) : backPlace(L.entries), 0, e);
    return bump(L);
  }

  const i = L.entries.findIndex((x) => x.id === ev.id || (num(Number(ev.id)) && x.pr === Number(ev.id)) || (ev.id && x.build === ev.id));
  if (i < 0) throw new Error(`no entry ${ev.id} in the line`);
  let e = L.entries[i];
  const put = (ne) => { L.entries[i] = ne; return bump(L); };
  const retire = (ne) => { L.entries.splice(i, 1); L.history = [...L.history, ne].slice(-HISTORY_MAX); return bump(L); };
  const red = (extra, why) => {
    const fix = fixRequest(e, { why, ...extra });
    e = setState(e, 'fix-filed', at, { outcome: { kind: fix.kind, text: fix.text, at, fix: fix.id, runUrl: fix.runUrl }, fix });
    return put(closeAttempt(e, at, extra.files?.length ? 'conflict' : 'red', { failing: list(extra.failing, 10), files: list(extra.files, 20), runUrl: str(extra.runUrl, 300), fix: fix.id }));
  };
  /** `x` (an original) with the next fix attempt filed: link n + 1 (fix-pending) and the request the host files. Pure. */
  const fileFix = (x, { failing = [], runUrl = '', failedHead = '', text = '' } = {}) => {
    const n = (lastFix(x)?.n || 0) + 1;
    const fix = fixRequest(x, { failing, runUrl, attempt: n, why: text });
    const link = normFixLink({ n, build: fix.id, branch: fix.branch, pr: 0, state: 'fix-pending', at, failedHead: failedHead || x.head, failedChecks: failing, runUrl });
    const out = { ...x, state: 'fix-pending', since: at, fixes: [...(x.fixes || []), link].slice(-FIXES_MAX), fix, outcome: { kind: 'ci', text: fix.text, at, fix: fix.id, runUrl: fix.runUrl } };
    if (n >= FIX_BANNER_AFTER) out.needsLook = true;
    return out;
  };
  /** Red CI on an original (in `checking`): the attempt closes red with step ci-red, the fix is filed off main. */
  const redCi = ({ failing, runUrl }) => {
    const failedHead = e.head;
    e = closeAttempt(noteStep(e, 'ci-red'), at, 'red', { failing: list(failing, 10), files: [], runUrl: str(runUrl, 300) });
    e = fileFix(e, { failing, runUrl, failedHead });
    delete e.ci;
    const a = e.attempts[e.attempts.length - 1];
    return put({ ...e, attempts: e.attempts.map((x) => (x === a ? { ...x, fix: e.fix.id } : x)) });
  };
  /** A paused original stays paused while its fix moves: only what `resume` goes back to changes. */
  const keepPause = (was, now) => (was.state === 'paused' ? { ...now, state: 'paused', since: was.since, pausedFrom: now.state, outcome: was.outcome } : now);
  /** A fix entry taken out by hand (or its PR closed): the same attempt is pending again; nothing is skipped. */
  const fixGone = (fx) => {
    const [k, orig] = originalOf(fx);
    if (!orig || lastFix(orig)?.n !== fx.fixFor.attempt || lastFix(orig).state !== 'fix-open') return;
    L.entries[k] = keepPause(orig, { ...orig, state: 'fix-pending', since: at, fixes: orig.fixes.map((f) => (f.n === fx.fixFor.attempt ? { ...f, state: 'fix-pending', pr: 0, at } : f)) });
  };
  /** An entry landing on a fix whose merge was refused goes round again the same way: a new attempt, never a CI run. */
  const againOnFix = (x) => setState({ ...x, attempts: [...x.attempts, { ...newAttempt(x, at, x.head), steps: [], onFix: lastFix(x)?.n || 0 }] }, 'landing-on-fix', at, { ci: { verdict: 'none', at } });
  /** Refuse a hand on an entry whose merge is on main: only the smoke test moves it on. */
  const onMain = (verb) => { if (ON_MAIN.includes(e.state)) throw new Error(`${e.id}: its merge is on main (${e.state}); it cannot be ${verb}, the smoke test decides`); };
  /** The original a fix entry is for, as [index, entry] ([-1, null] when it left the line). */
  const originalOf = (fx) => { const k = L.entries.findIndex((x) => x.id === fx.fixFor?.entry); return [k, k >= 0 ? L.entries[k] : null]; };

  switch (type) {
    case 'start': {
      if (e.state === 'fix-landed') {
        // on top of its fix: the slot and a new attempt; it merges right away, never a CI run (afterFixMerge)
        if (L.on === false) throw new Error('the line is off');
        const busy = inFlight(L);
        if (busy) throw new Error(`${busy.id} is already in flight; one at a time`);
        if (e.hold) throw new Error(`${e.id} is held: ${e.hold}`);
        const fix = lastFix(e);
        e = { ...e, mainSha: sha(ev.mainSha) || L.mainSha, attempts: [...e.attempts, { ...newAttempt(e, at, e.head), steps: [], onFix: fix.n }] };
        delete e.outcome; delete e.fix; delete e.mainMoved;
        return put(setState(e, 'landing-on-fix', at, { ci: { verdict: 'none', at } }));
      }
      if (e.state !== 'waiting') throw illegal(e, type);
      if (L.on === false) throw new Error('the line is off');
      const busy = inFlight(L);
      if (busy && busy.id !== e.id) throw new Error(`${busy.id} is already in flight; one at a time`);
      if (e.hold) throw new Error(`${e.id} is held: ${e.hold}`);
      const head = sha(ev.head) || e.head;
      e = { ...e, head, attempts: [...e.attempts, newAttempt(e, at, head)], mainSha: sha(ev.mainSha) || L.mainSha };
      delete e.outcome; delete e.fix;
      return put(setState(e, 'merging-main', at));
    }
    case 'merged-main': {
      if (e.state === 'landing-on-fix') {
        const head = sha(ev.sha) || e.head;
        const a = openAttempt(e);
        return put({ ...e, head, ci: { verdict: 'none', at }, attempts: e.attempts.map((x) => (x === a ? { ...x, mergeSha: head } : x)) });
      }
      if (e.state !== 'merging-main') throw illegal(e, type);
      const head = sha(ev.sha) || e.head;
      e = { ...e, head };
      const a = openAttempt(e); if (a) e = { ...e, attempts: e.attempts.map((x) => (x === a ? { ...x, mergeSha: head } : x)) };
      return put(setState(e, 'regenerating', at));
    }
    case 'conflict': {
      if (!['merging-main', 'regenerating', 'landing-on-fix'].includes(e.state)) throw illegal(e, type);
      return red({ files: list(ev.files, 20) }, str(ev.why, NOTE_MAX));
    }
    case 'regenerated': {
      if (e.state !== 'regenerating') throw illegal(e, type);
      e = { ...e, head: sha(ev.head) || e.head };
      return put(setState(e, 'checking', at, { ci: { verdict: 'none', at } }));
    }
    case 'check': {
      // on top of a green fix there is no second CI run: nothing a run says there is read
      if (e.state === 'landing-on-fix') throw new Error(`${e.id}: no second CI run after a green fix (${lastFix(e)?.pr ? `#${lastFix(e).pr}` : 'its fix'} is on main); it merges right away and the smoke test on main is the check`);
      if (e.state !== 'checking') throw illegal(e, type);
      const runs = Array.isArray(ev.runs) ? ev.runs : ev.run ? [ev.run] : [];
      const c = classifyCheckRuns(runs, { head: e.head });
      const runUrl = str(ev.runUrl || runs.find((r) => r?.html_url)?.html_url, 300);
      if (c.verdict === 'red' && isFixEntry(e)) {
        // a fix whose one run is red leaves the line (ci-red); its original gets the next attempt, again off main
        const [k, orig] = originalOf(e);
        const gone = closeAttempt(setState(e, 'ci-red', at, { outcome: { kind: 'ci', text: redReason(e, { failing: c.failing, runUrl }), at, runUrl } }), at, 'red', { failing: list(c.failing, 10), files: [], runUrl });
        if (orig && lastFix(orig)?.n === e.fixFor.attempt) {
          const marked = { ...orig, fixes: orig.fixes.map((f) => (f.n === e.fixFor.attempt ? { ...f, state: 'ci-red', at, runUrl } : f)) };
          const prev = marked.fixes.find((f) => f.n === e.fixFor.attempt);
          L.entries[k] = keepPause(orig, fileFix(marked, { failing: prev?.failedChecks || e.fixFor.failedChecks, runUrl: prev?.runUrl || '', failedHead: prev?.failedHead || e.fixFor.failedHead, text: `Fix attempt ${e.fixFor.attempt} for ${orig.pr ? `#${orig.pr}` : orig.build || orig.id} was red (${list(c.failing, 4).join(', ') || 'checks failed'}): attempt ${e.fixFor.attempt + 1}, again off main.${runUrl ? ` Run: ${runUrl}` : ''}`.slice(0, NOTE_MAX) }));
        }
        return retire(gone);
      }
      if (c.verdict === 'red') return redCi({ failing: c.failing, runUrl });
      if (c.verdict === 'green') {
        e = { ...e, ci: { verdict: 'green', at, runUrl } };
        return put(setState(e, 'landing', at));
      }
      if (c.verdict === 'retry') {
        const a = openAttempt(e);
        const retries = [...(a?.retries || []), { at, why: c.retry }].slice(-10);
        if (a) e = { ...e, attempts: e.attempts.map((x) => (x === a ? { ...x, retries } : x)) };
        return put({ ...e, ci: { verdict: 'retry', at, why: c.retry, runUrl } }); // still checking: the re-run is on the attempt, the clock stays
      }
      return put({ ...e, ci: { verdict: c.verdict, at, runUrl } }); // running | none: same state, no new `since`
    }
    case 'main-moved': {
      if (!['checking', 'landing', 'landing-on-fix'].includes(e.state)) throw illegal(e, type);
      // landing on a fix: no cycle to go round again; main is noted and the merge owes a clash check (afterFixMerge)
      if (e.state === 'landing-on-fix') return put({ ...e, mainSha: sha(ev.mainSha) || e.mainSha, mainMoved: true });
      e = closeAttempt(e, at, 'retry', { why: `main moved to ${sha(ev.mainSha).slice(0, 8) || 'a new commit'} while it was ${e.state}` });
      e = { ...e, mainSha: sha(ev.mainSha) || e.mainSha, attempts: [...e.attempts, newAttempt(e, at, e.head)] };
      return put(setState(e, 'merging-main', at));
    }
    case 'land': {
      if (e.state !== 'checking' && e.state !== 'landing') throw illegal(e, type);
      if (e.state === 'checking' && e.ci?.verdict !== 'green') throw new Error(`${e.id}: CI is not green on ${e.head.slice(0, 8)}`);
      return put(setState(e, 'landing', at));
    }
    case 'landed': {
      if (e.state !== 'landing' && e.state !== 'smoke-passed') throw illegal(e, type);
      // merged after its fix: the merge commit has been on main since `merged-after-fix`; the smoke test passed on it
      const landedSha = e.state === 'smoke-passed' ? e.afterFix.mergeSha : sha(ev.sha);
      if (isFixEntry(e)) {
        // the fix is on main: its original is fix-landed and takes the slot next
        const [k, orig] = originalOf(e);
        if (orig && lastFix(orig)?.n === e.fixFor.attempt) {
          const o = { ...orig, state: 'fix-landed', since: at, fixes: orig.fixes.map((f) => (f.n === e.fixFor.attempt ? { ...f, state: 'fix-landed', at, pr: e.pr || f.pr, ...(landedSha ? { sha: landedSha } : {}) } : f)) };
          delete o.fix; delete o.needsLook;
          L.entries[k] = keepPause(orig, o);
        }
      }
      e = setState(e, 'landed', at, { landedAt: at, landedSha, outcome: { kind: 'landed', text: `landed on main as ${landedSha.slice(0, 8) || 'a merge commit'}${e.ci?.by === FIXED_BY_PR ? `${` on top of fix ${e.ci.fix ? `#${e.ci.fix}` : lastFix(e)?.build || ''}`.trimEnd()}, no second CI run; the smoke test passed` : ''}`, at } });
      return retire(closeAttempt(e, at, 'landed', { landedSha }));
    }
    case 'land-rejected': {
      if (e.state !== 'landing' && e.state !== 'landing-on-fix') throw illegal(e, type);
      const fixed = e.state === 'landing-on-fix';
      e = closeAttempt(e, at, 'retry', { why: str(ev.why, 300) || 'the merge was rejected' });
      if (fixed) return put(againOnFix({ ...e, mainMoved: true })); // refused: main is taken as moved, so the clash check runs
      e = { ...e, attempts: [...e.attempts, newAttempt(e, at, e.head)] };
      return put(setState(e, 'merging-main', at));
    }
    case 'pause': {
      if (!LIVE.includes(e.state) || e.state === 'paused') throw illegal(e, type);
      onMain('paused');
      const from = e.state;
      e = setState(e, 'paused', at, { pausedFrom: from, outcome: { kind: 'paused', text: str(ev.why, NOTE_MAX) || 'paused by hand', at, by: str(ev.by, 80) } });
      return put(IN_FLIGHT.includes(from) ? closeAttempt(e, at, 'aborted', { why: `paused while ${from}` }) : e);
    }
    case 'resume': {
      if (e.state !== 'paused') throw illegal(e, type);
      // an entry paused while its fix was on the way goes back to where its newest fix stands, never to waiting
      const fix = lastFix(e);
      // … and one paused while its failed fix merge waits for its fix goes back there, with the words it had
      if (e.pausedFrom === 'fix-merge-failed' && e.fix?.kind === 'smoke') {
        e = { ...e, outcome: { kind: 'smoke', text: e.fix.text, at: e.fixMerge.at, fix: e.fix.id } }; delete e.pausedFrom;
        return put(setState(e, 'fix-merge-failed', at));
      }
      const back = fix && (FIX_WAIT.includes(e.pausedFrom) || e.pausedFrom === 'landing-on-fix') ? (fix.state === 'ci-red' ? 'fix-pending' : fix.state) : 'waiting';
      e = { ...e }; delete e.pausedFrom; delete e.outcome;
      return put(setState(e, back, at));
    }
    case 'skip': {
      if (!LIVE.includes(e.state)) throw illegal(e, type);
      onMain('skipped');
      const from = e.state;
      if (isFixEntry(e)) fixGone(e);
      e = setState(e, 'skipped', at, { outcome: { kind: 'skipped', text: str(ev.why, NOTE_MAX) || 'skipped by hand', at, by: str(ev.by, 80) } });
      return retire(IN_FLIGHT.includes(from) ? closeAttempt(e, at, 'aborted', { why: `skipped while ${from}` }) : e);
    }
    case 'remove': {
      if (!LIVE.includes(e.state)) throw illegal(e, type);
      onMain('removed');
      const from = e.state;
      if (isFixEntry(e)) fixGone(e);
      e = setState(e, 'skipped', at, { outcome: { kind: 'removed', text: str(ev.why, NOTE_MAX) || 'its PR closed or its build was cancelled', at } });
      return retire(IN_FLIGHT.includes(from) ? closeAttempt(e, at, 'aborted', { why: str(ev.why, 300) || 'removed' }) : e);
    }
    case 'rejoin': {
      // only a fix filed on the branch rejoins (a conflict, or a kick-out migrated from merge-queue@1): a red CI is
      // fix-pending, and a push onto its branch never moves it on (no hand fix)
      // … and a failed fix merge the same way: its merge is off main again, the fix for the smoke failure is a new head
      if (e.state !== 'fix-filed' && e.state !== 'fix-merge-failed') throw illegal(e, type);
      const head = sha(ev.head);
      if (!head || head === e.head) throw new Error(`${e.id}: a rejoin needs a new head`);
      e = { ...e, head }; delete e.outcome; delete e.fix;
      if (e.state === 'fix-merge-failed') { delete e.needsLook; delete e.smoke; }
      return put(setState(e, 'waiting', at));
    }
    case 'merged-after-fix': {
      if (e.state !== 'landing-on-fix') throw illegal(e, type);
      const mergeSha = sha(ev.sha);
      if (!mergeSha) throw new Error(`${e.id}: merged-after-fix needs the merge commit (sha)`);
      const fix = lastFix(e);
      const mainSha = sha(ev.mainSha) || e.mainSha || '';
      // the rule: no second CI run; a clash check only when main moved since the fix landed
      const plan = afterFixMerge(e, { mainSha: e.mainMoved && !sha(ev.mainSha) ? '' : mainSha });
      if (!plan.ok) throw new Error(`${e.id}: ${plan.why}`);
      if (plan.clashCheck && ev.clash !== 'clean') throw new Error(`${e.id}: ${plan.why.replace(/, then merge.*$/, '')} first`);
      e = { ...e, mainSha, afterFix: { fix: fix.n, pr: fix.pr, fixSha: fix.sha || '', mainSha, mainMoved: plan.clashCheck, clash: plan.clashCheck ? 'clean' : 'not-needed', mergeSha, at }, ci: { verdict: 'green', at, by: FIXED_BY_PR, fix: fix.pr, checks: [...fix.failedChecks], rerun: false } };
      delete e.mainMoved;
      const a = openAttempt(e);
      return put(setState({ ...e, attempts: e.attempts.map((x) => (x === a ? { ...x, mergeSha } : x)) }, 'merged-after-fix', at));
    }
    case 'smoke-running': {
      if (e.state !== 'merged-after-fix') throw illegal(e, type);
      const checks = list(ev.checks, 20);
      return put(setState(e, 'smoke-running', at, { smoke: { state: 'running', checks: checks.length ? checks : [...SMOKE_CHECKS], on: e.afterFix.mergeSha, startedAt: at } }));
    }
    case 'smoke-passed': {
      if (e.state !== 'smoke-running') throw illegal(e, type);
      return put(setState(e, 'smoke-passed', at, { smoke: { ...e.smoke, state: 'passed', endedAt: at } }));
    }
    case 'fix-merge-failed': {
      if (e.state !== 'smoke-running') throw illegal(e, type);
      const failedChecks = list(ev.failedChecks, 20);
      const revertSha = sha(ev.revertSha);
      if (!failedChecks.length) throw new Error(`${e.id}: fix-merge-failed needs the smoke checks that failed (failedChecks)`);
      if (!revertSha) throw new Error(`${e.id}: fix-merge-failed needs the revert commit on main (revertSha)`);
      const { mergeSha, fix: n, pr } = e.afterFix;
      const fix = smokeFixRequest(e, { failedChecks, mergeSha, revertSha, why: str(ev.why, NOTE_MAX) });
      const fixMerge = normFixMerge({ mergeSha, revertSha, failedChecks, at, fix: n, pr, head: e.head });
      e = { ...e, fixMerge, fix, needsLook: true, smoke: { ...e.smoke, state: 'failed', failed: failedChecks, endedAt: at }, outcome: { kind: 'smoke', text: fix.text, at, fix: fix.id } };
      delete e.ci; delete e.afterFix;
      // the merge is off main again: the slot is free and the line moves on
      return put(closeAttempt(setState(e, 'fix-merge-failed', at), at, 'reverted', { failing: failedChecks.slice(0, 10), files: [], mergeSha, revertSha, fix: fix.id }));
    }
    case 'move': {
      if (!LIVE.includes(e.state)) throw illegal(e, type);
      return bump(moveEntry(L, e.id, ev.to, { by: str(ev.by, 80), at }));
    }
    default: throw new Error(`unknown event ${type}`);
  }
}

/** A held entry that waits (it is passed over; nothing starts it). */
const heldWaiting = (e) => !!e.hold && !IN_FLIGHT.includes(e.state);
/** Where the held entries at the back of the line begin (entries.length when the last entry is not held). */
function backPlace(entries) {
  let k = entries.length;
  while (k > 0 && heldWaiting(entries[k - 1])) k -= 1;
  return k;
}
/** Where a held entry goes: behind every entry that is not held, among the held ones by age (oldest first). */
function heldPlace(entries, e) {
  let k = entries.length;
  while (k > 0 && heldWaiting(entries[k - 1]) && String(entries[k - 1].addedAt || '') > String(e.addedAt || '')) k -= 1;
  return k;
}
/** Where a released entry returns to: ahead of the first waiting entry that joined when it did or later, never ahead of the one in flight, else the back of the ones that can land. */
function agePlace(entries, e) {
  const floor = entries.findIndex((x) => IN_FLIGHT.includes(x.state)) + 1;
  const back = backPlace(entries);
  for (let k = floor; k < back; k++) if (entries[k].state === 'waiting' && !entries[k].hold && !isFixEntry(entries[k]) && String(entries[k].addedAt || '') >= String(e.addedAt || '')) return k;
  return Math.max(floor, back);
}

/**
 * Put entry `id` at index `to` among the line's entries (0 = front). The in-flight entry, if any, keeps the front: no
 * move puts anything ahead of what is being landed right now. Pure.
 */
export function moveEntry(line, id, to, { by = '', at = '' } = {}) {
  const i = Number(to);
  if (!Number.isInteger(i) || i < 0) throw new Error('to is the new index (0 = front)');
  const entries = [...(line.entries || [])];
  const k = entries.findIndex((e) => e.id === id);
  if (k < 0) throw new Error(`no entry ${id} in the line`);
  const [e] = entries.splice(k, 1);
  const busy = entries.findIndex((x) => IN_FLIGHT.includes(x.state));
  const floor = IN_FLIGHT.includes(e.state) ? 0 : busy + 1;
  entries.splice(Math.min(Math.max(i, floor), entries.length), 0, { ...e, moved: { at, by } });
  return { ...line, entries };
}

/** Move an entry one place up (ahead of the one before it), never past the in-flight one. */
export const moveUp = (line, id, opts = {}) => {
  const k = (line.entries || []).findIndex((e) => e.id === id);
  if (k < 0) throw new Error(`no entry ${id} in the line`);
  return moveEntry(line, id, Math.max(0, k - 1), opts);
};

/**
 * Make sure the line is well-formed. Returns { ok, errors: [field words] }: one slot, states known, ids unique,
 * attempts in order, history terminal only.
 */
export function validateLine(line) {
  const errors = [];
  if (line?.$axf !== LINE_FRAME) errors.push('$axf');
  const entries = Array.isArray(line?.entries) ? line.entries : (errors.push('entries'), []);
  const ids = new Set();
  let flying = 0;
  for (const e of entries) {
    if (!e?.id) errors.push('entry.id');
    else if (ids.has(e.id)) errors.push(`entry.id duplicate ${e.id}`);
    ids.add(e?.id);
    if (!STATES.includes(e?.state)) errors.push(`entry.state ${e?.id}`);
    if (TERMINAL.includes(e?.state)) errors.push(`entry.state terminal in line ${e?.id}`);
    if (IN_FLIGHT.includes(e?.state)) flying += 1;
    if (!num(e?.pr) && !e?.build) errors.push(`entry.pr|build ${e?.id}`);
    if (!Array.isArray(e?.attempts)) errors.push(`entry.attempts ${e?.id}`);
    else if (e.attempts.filter((a) => !a.endedAt).length > 1) errors.push(`entry.attempts open ${e.id}`);
    else if (e.attempts.some((a, k) => a.n !== k + 1)) errors.push(`entry.attempts order ${e.id}`);
    else if (!IN_FLIGHT.includes(e?.state) && e.attempts.some((a) => !a.endedAt)) errors.push(`entry.attempts open while ${e.state} ${e.id}`);
    // the fix-PR flow: a state of it needs its link, and the link says the same thing
    const fix = lastFix(e);
    if ((FIX_WAIT.includes(e?.state) || e?.state === 'landing-on-fix') && !fix) errors.push(`entry.fixes missing while ${e.state} ${e.id}`);
    else if (FIX_WAIT.includes(e?.state) && fix.state !== e.state) errors.push(`entry.fixes ${fix.state} while ${e.state} ${e.id}`);
    else if (e?.state === 'landing-on-fix' && fix.state !== 'fix-landed') errors.push(`entry.fixes ${fix.state} while landing-on-fix ${e.id}`);
    // merged after its fix: on main it carries the merge commit; a failed one carries merge sha, revert sha and the failed checks
    if (ON_MAIN.includes(e?.state) && (!fix || fix.state !== 'fix-landed' || !sha(e.afterFix?.mergeSha))) errors.push(`entry.afterFix missing while ${e.state} ${e.id}`);
    if ((e?.state === 'smoke-running' || e?.state === 'smoke-passed') && e.smoke?.state !== (e.state === 'smoke-running' ? 'running' : 'passed')) errors.push(`entry.smoke ${e.smoke?.state || 'missing'} while ${e.state} ${e.id}`);
    if (e?.state === 'fix-merge-failed' && !normFixMerge(e.fixMerge)) errors.push(`entry.fixMerge missing while fix-merge-failed ${e.id}`);
    if (Array.isArray(e?.fixes) && e.fixes.some((f, k) => f.n !== k + 1 || !FIX_LINK_STATES.includes(f.state))) errors.push(`entry.fixes order ${e.id}`);
    if (e?.fixFor && e.fixes?.length) errors.push(`entry.fixFor with fixes ${e.id}`);
  }
  if (flying > 1) errors.push('one at a time');
  for (const h of Array.isArray(line?.history) ? line.history : (errors.push('history'), [])) {
    if (!TERMINAL.includes(h?.state)) errors.push(`history.state ${h?.id}`);
    else if (h.state === 'ci-red' && !h.fixFor) errors.push(`history.state ci-red on an entry that is not a fix ${h?.id}`);
  }
  return { ok: !errors.length, errors };
}

// ------------------------------------------------------------------ views

/** The entries as a view shows them: position, label, tone, attempt count, the last word on each. */
export function view(line) {
  const items = (line?.entries || []).map((e, i) => ({
    i, id: e.id, pr: e.pr, build: e.build, title: e.title, url: e.url, branch: e.branch, agent: e.agent, priority: e.priority, head: e.head,
    state: e.state, label: STATE_LABEL[e.state], tone: STATE_TONE[e.state], since: e.since, attempts: e.attempts.length,
    retries: e.attempts.reduce((n, a) => n + (a.retries?.length || 0), 0),
    why: e.hold ? `not ready: ${e.hold}` : e.outcome?.text || e.ci?.why?.join('; ') || '', fix: e.fix?.id || '', runUrl: e.ci?.runUrl || e.outcome?.runUrl || '',
    // the fix chain under an original (oldest attempt first), and the original a fix entry is for
    ...(e.fixes?.length ? { fixes: e.fixes.map((f) => ({ n: f.n, build: f.build, branch: f.branch, pr: f.pr, state: f.state, label: STATE_LABEL[f.state], tone: STATE_TONE[f.state], at: f.at })), fixAttempt: lastFix(e).n } : {}),
    ...(e.fixFor ? { fixFor: { entry: e.fixFor.entry, build: e.fixFor.build, attempt: e.fixFor.attempt } } : {}),
    ...(e.needsLook ? { needsLook: true } : {}), ...(e.ci?.by ? { verdict: e.ci.by } : {}),
    // why it is not landing right now (WAIT_CODES): one word and one plain line
    wait: waitReason(line, e), ...(e.hold ? { held: true } : {}),
    // merged after its fix: the merge on main, how the smoke test stands, and what a failed one cost
    ...(e.afterFix ? { afterFix: { fix: e.afterFix.fix, pr: e.afterFix.pr, mergeSha: e.afterFix.mergeSha, clash: e.afterFix.clash } } : {}),
    ...(e.smoke ? { smoke: { state: e.smoke.state, checks: [...e.smoke.checks], ...(e.smoke.failed ? { failed: [...e.smoke.failed] } : {}) } } : {}),
    ...(e.fixMerge ? { fixMerge: { mergeSha: e.fixMerge.mergeSha, revertSha: e.fixMerge.revertSha, failedChecks: [...e.fixMerge.failedChecks], at: e.fixMerge.at } } : {}),
  }));
  const landed = (line?.history || []).filter((h) => h.state === 'landed');
  return { on: line?.on !== false, mainSha: line?.mainSha || '', inFlight: inFlight(line)?.id || '', items, landed: landed.slice(-20).reverse(), skipped: (line?.history || []).filter((h) => h.state === 'skipped').slice(-20).reverse(), redFixes: (line?.history || []).filter((h) => h.state === 'ci-red').slice(-20).reverse() };
}

/** The banner chip: "Landing: N" with the colour of the worst state. */
export function chip(line) {
  const live = liveEntries(line);
  const n = live.length;
  const fixes = live.filter((e) => e.state === 'fix-filed' || e.state === 'fix-merge-failed' || FIX_WAIT.includes(e.state)).length;
  const flying = inFlight(line);
  return { label: `Landing: ${n}`, count: n, inFlight: flying?.id || '', fixes, fixMergeFailed: live.filter((e) => e.state === 'fix-merge-failed').map((e) => e.id), needsLook: live.filter((e) => e.needsLook).map((e) => e.id), paused: line?.on === false, tone: line?.on === false ? 'warning' : fixes ? 'warning' : flying ? 'info' : n ? 'muted' : 'muted' };
}

// ------------------------------------------------------------------ migration from merge-queue@1

const LEGACY_FRAME = 'merge-queue@1';
const LEGACY_QUEUE_PREFIX = 'queue/pr-';
const LEGACY_BATCH_BRANCH = 'queue/batch';
/** Stack / batch fields of a merge-queue@1 item that have no place in the line (one at a time, nothing stacked). */
export const LEGACY_STACK_FIELDS = Object.freeze(['queueBranch', 'queueSha', 'ahead', 'inBatch', 'etaMin', 'ci', 'prCi', 'state', 'why', 'runUrl']);

/**
 * Convert the merge queue (merge-queue@1 state + merge-queue-control@1) into a landing-line@1. Pure; the runner writes
 * the result and deletes what `drop` names. Order is kept: the queue's `items` (stack / batch members first, then the
 * ones behind them) become the line in that order; then PRs the queue held back (kicked → fix-filed with the kick's
 * words; removed by hand → paused; anything else → waiting with a hold). Merged PRs become landed history, kick-outs
 * stay on the entry as its outcome and one red attempt. A run in progress on a stack or batch is logged as an aborted
 * attempt: nothing it tested is reused, every entry gets its own run on the main it lands on.
 *   queue:   { items, stack, batch, waiting, kicked, merged, mainSha, lastLanded }
 *   control: { order, removed: { pr: { why, head, at } }, kicked: { pr: { why, head, at } }, added }
 * Returns { line, drop: { branches, files, fields }, notes }.
 */
export function migrateMergeQueue(queue, control = {}, { at = new Date().toISOString(), on = true } = {}) {
  const q = queue && typeof queue === 'object' ? queue : {};
  const ctl = control && typeof control === 'object' ? control : {};
  const notes = [];
  const line = { ...emptyLine(at), on: on !== false, mainSha: sha(q.mainSha) };
  const seen = new Set();
  const legacyOf = (it) => {
    const keep = {};
    for (const k of ['state', 'why', 'ci', 'queueBranch', 'queueSha', 'ahead', 'inBatch', 'runUrl']) if (it[k] !== undefined && it[k] !== '' && !(Array.isArray(it[k]) && !it[k].length)) keep[k] = it[k];
    return Object.keys(keep).length ? keep : undefined;
  };
  const base = (it) => {
    const e = normEntry({ pr: it.pr, build: it.build, branch: it.branch, title: it.title, url: it.url, agent: it.agent, priority: it.priority, head: it.head, addedAt: str(it.addedAt, 40) || at, since: at }, at);
    const legacy = legacyOf(it);
    return legacy ? { ...e, legacy } : e;
  };
  const stackOf = new Map((q.stack || []).map((s) => [s.pr, s]));
  const batchMember = (pr) => (q.batch?.members || []).some((m) => m.pr === pr);
  const removed = ctl.removed && typeof ctl.removed === 'object' ? ctl.removed : {};
  const kickedCtl = ctl.kicked && typeof ctl.kicked === 'object' ? ctl.kicked : {};
  const kickedList = Array.isArray(q.kicked) ? q.kicked : [];

  // 1. the line itself, in the queue's order
  for (const it of Array.isArray(q.items) ? q.items : []) {
    if (!num(it?.pr) && !it?.build) continue;
    let e = base(it);
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const s = stackOf.get(it.pr);
    const tested = s || batchMember(it.pr) || ['testing', 'passed', 'merging'].includes(it.state);
    if (tested) {
      const on = s ? `${LEGACY_QUEUE_PREFIX}${it.pr}` : LEGACY_BATCH_BRANCH;
      const startedAt = str(s?.startedAt || s?.builtAt || q.batch?.startedAt || q.batch?.builtAt, 40) || at;
      e = { ...e, attempts: [{ $axf: ATTEMPT_FRAME, n: 1, startedAt, endedAt: at, head: e.head, steps: ['checking'], result: 'aborted', why: `merge queue retired: its run on ${on}${s?.sha || q.batch?.sha ? ` (${(s?.sha || q.batch.sha).slice(0, 8)})` : ''} is not reused; it gets its own run on main`.slice(0, 300), ...(s?.runUrl || q.batch?.runUrl ? { runUrl: str(s?.runUrl || q.batch.runUrl, 300) } : {}) }] };
    }
    if (it.why && !tested) e = { ...e, note: str(it.why, NOTE_MAX) };
    line.entries.push(e);
  }

  // 2. what the queue held back: kicked → fix-filed, removed by hand → paused, else waiting with a hold
  for (const it of Array.isArray(q.waiting) ? q.waiting : []) {
    if (!num(it?.pr) && !it?.build) continue;
    let e = base(it);
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const k = kickedList.find((x) => x.pr === it.pr) || (kickedCtl[it.pr] ? { ...kickedCtl[it.pr], pr: it.pr } : null);
    const rm = removed[it.pr];
    if (k && (it.state === 'kicked' || str(it.why).startsWith('kicked out'))) {
      const why = str(k.why, NOTE_MAX) || str(it.why, NOTE_MAX).replace(/^kicked out:\s*/, '');
      const conflict = /conflicts? (with main )?in code/i.test(why);
      const kAt = str(k.at, 40) || at;
      const head = sha(k.head) || e.head;
      const fix = fixRequest({ ...e, head }, { why, failing: list(k.failing, 10), runUrl: str(k.runUrl, 300), files: conflict ? list(k.files, 20) : [], onBranch: true });
      e = {
        ...e, head, state: 'fix-filed', since: kAt,
        attempts: [{ $axf: ATTEMPT_FRAME, n: 1, startedAt: kAt, endedAt: kAt, head, steps: ['checking'], result: conflict ? 'conflict' : 'red', failing: list(k.failing, 10), files: conflict ? list(k.files, 20) : [], runUrl: str(k.runUrl, 300), fix: fix.id, note: 'kicked out of the merge queue' }],
        outcome: { kind: conflict ? 'conflict' : 'ci', text: why, at: kAt, fix: fix.id, runUrl: str(k.runUrl, 300) }, fix,
      };
    } else if (rm) {
      const rAt = str(rm.at, 40) || at;
      e = { ...e, state: 'paused', since: rAt, pausedFrom: 'waiting', outcome: { kind: 'paused', text: str(rm.why, NOTE_MAX) || 'taken out of the merge queue by hand', at: rAt, by: 'hand' } };
    } else {
      e = { ...e, hold: str(it.why, 200) || 'not ready' };
    }
    line.entries.push(e);
  }

  // 3. kicked PRs the queue state no longer lists (closed meanwhile) are history, not the line: nothing to land
  // 4. merged PRs → landed history, oldest first
  const merged = (Array.isArray(q.merged) ? q.merged : []).filter((m) => num(m?.pr)).sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  for (const m of merged) {
    const id = entryId({ pr: m.pr });
    if (line.history.some((h) => h.id === id && h.landedSha === sha(m.sha))) continue;
    const mAt = str(m.at, 40) || at;
    const e = normEntry({ pr: m.pr, title: m.title, agent: m.agent, branch: str(m.prBranch, 200), head: sha(m.head), addedAt: mAt, since: mAt, state: 'landed' }, at);
    line.history.push({
      ...e, landedAt: mAt, landedSha: sha(m.sha),
      attempts: [{ $axf: ATTEMPT_FRAME, n: 1, startedAt: mAt, endedAt: mAt, head: e.head, steps: ['checking', 'landing', 'landed'], result: 'landed', landedSha: sha(m.sha), note: `landed by the merge queue${m.branch ? ` from ${str(m.branch, 60)}` : ''}${Array.isArray(m.batch) && m.batch.length > 1 ? ` in a batch of ${m.batch.length}` : ''}` }],
      outcome: { kind: 'landed', text: `landed on main as ${sha(m.sha).slice(0, 8) || 'a merge commit'} (merge queue)`, at: mAt },
      legacy: { queueSha: str(m.queueSha, 64), branch: str(m.branch, 60), ...(m.batch ? { batch: m.batch } : {}) },
    });
  }
  line.history = line.history.slice(-HISTORY_MAX);

  // what goes: every queue/pr-* ref and the batch branch, the two queue files, the stack fields
  const branches = [...new Set([
    ...(q.stack || []).map((s) => `${LEGACY_QUEUE_PREFIX}${s.pr}`),
    ...(q.items || []).map((it) => it.queueBranch).filter((b) => typeof b === 'string' && b.startsWith(LEGACY_QUEUE_PREFIX)),
    ...(q.batch?.members?.length || (q.items || []).some((it) => it.queueBranch === LEGACY_BATCH_BRANCH) ? [LEGACY_BATCH_BRANCH] : []),
  ])];
  if ((ctl.order || []).length) notes.push(`the manual order (${(ctl.order || []).length} PRs) is already the line's order; the control document goes`);
  if ((ctl.added || []).length) notes.push(`${(ctl.added || []).length} "add back" marks dropped: an entry is in the line or it is not`);
  if (q.split?.length) notes.push(`a batch bisection over ${q.split.length} PRs is dropped: each lands alone now`);
  line.migratedFrom = { frame: LEGACY_FRAME, at, entries: line.entries.length, landed: line.history.length };
  line.rev = 1;
  return { line, drop: { branches, files: ['merge-queue.json', 'merge-queue-control.json'], fields: [...LEGACY_STACK_FIELDS] }, notes };
}

/** The commands, declared once: the CLI, the REST routes, MCP (plugin-commands@1) and voice say the same words. */
export const LINE_COMMANDS = Object.freeze([
  { id: 'landing-list', method: 'GET', path: '/landing', cli: 'list', title: 'Landing line: the line', description: 'Every finished build / PR in the landing line in order: title, agent, why it waits (held, stopped, waiting on CI, main hold, fix PR, behind another build), state (waiting, merging main in, regenerating, checking, landing, fix filed, fix pending, fix PR open, fix landed, landing on the fix, merged after its fix, smoke test running, smoke test passed, fix merge failed, paused), attempts, why, and under each build its fix PRs.', effect: 'read' },
  { id: 'landing-add', method: 'POST', path: '/landing/add', cli: 'add', title: 'Landing line: add', description: 'Put a PR (or a finished build) at the back of the landing line.', effect: 'write', input: { pr: 'PR number', build: 'build id (when there is no PR yet)' } },
  { id: 'landing-pause', method: 'POST', path: '/landing/pause', cli: 'pause', title: 'Landing line: pause one', description: 'Pause one entry: it keeps its place but is passed over until it is resumed.', effect: 'write', input: { pr: 'PR number or build id', why: 'optional reason' } },
  { id: 'landing-resume', method: 'POST', path: '/landing/resume', cli: 'resume', title: 'Landing line: resume one', description: 'Resume a paused entry: it waits in its place again.', effect: 'write', input: { pr: 'PR number or build id' } },
  { id: 'landing-skip', method: 'POST', path: '/landing/skip', cli: 'skip', title: 'Landing line: skip one', description: 'Take an entry out of the landing line. It rejoins when it is added again.', effect: 'write', input: { pr: 'PR number or build id', why: 'optional reason' } },
  { id: 'landing-move', method: 'POST', path: '/landing/move', cli: 'move', title: 'Landing line: move one', description: 'Move an entry to a place in the line (0 = front). Nothing moves ahead of the one being landed right now.', effect: 'write', input: { pr: 'PR number or build id', to: 'new index, 0 = front' } },
  { id: 'landing-move-up', method: 'POST', path: '/landing/move-up', cli: 'up', title: 'Landing line: move one up', description: 'Move an entry one place up the line.', effect: 'write', input: { pr: 'PR number or build id' } },
  { id: 'landing-on', method: 'POST', path: '/landing/on', cli: 'on', title: 'Landing line: on / off', description: "Run the line, or hold it (the entry in flight finishes; nothing new starts). Off is Brett's own click.", effect: 'write', input: { on: 'true | false' } },
]);
