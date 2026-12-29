/**
 * Pipeline 2.0 status table (status-table@1): the pure rules behind the one builds table. No IO, no React.
 *
 * The build orchestrator shows ONE table, driven only by status (Brett, Nov 18-19 2026): builds as rows, expandable to
 * their steps; filters on the toolbar (status, account, model, date), never tabs or locations. The merge queue is the
 * same table filtered to MERGE_QUEUE. The statuses are the Pipeline 2.0 shared contract (forward-only):
 *
 *   build: pending → splitting → split ("Pending") → pulling-main → assigning-models → ready → sending → building →
 *          build-complete → merging-pr → pr-pulling-main → running-ci → merging-main → landed, plus failed (attempt N)
 *   step:  pending → pulling-main → ready → sending → building → completed → in-pr (prNumber), plus failed (attempt N)
 *
 * A record written before Pipeline 2.0 carries an older status (running, built, landing, fixing, complete …): it is
 * read as the contract status it stands for (LEGACY_BUILD), so the table is never empty while the store migrates.
 * Every change records `at` and `by`; the timers tick client-side from the current status's `at` (statusSince).
 *
 * Used by web/StatusTable.tsx (the console) and status-table.mjs (the CLI the server's GET /table runs).
 */

export const BUILD_STATUSES = Object.freeze(['pending', 'splitting', 'split', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building', 'build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main', 'landed', 'failed']);
/**
 * Beside the contract: a build the intake gate refused (build-id@1) stays on the table as Rejected, with its reason,
 * until a person un-rejects it. A build whose merge right after its green fix PR broke the smoke test on main
 * (builds@1 `fix-merge-failed`, Dec 2 2026) stays as Fix merge failed: the merge was reverted and a Fable fix build is
 * on it; it goes back to Build complete once that fix build lands.
 */
export const FIX_MERGE_FAILED = 'fix-merge-failed';
export const PARKED_STATUSES = Object.freeze(['rejected', FIX_MERGE_FAILED]);
/** Every status a row of the table can show: the contract's, then the parked ones. */
export const TABLE_STATUSES = Object.freeze([...BUILD_STATUSES, ...PARKED_STATUSES]);
export const STEP_STATUSES = Object.freeze(['pending', 'pulling-main', 'ready', 'sending', 'building', 'completed', 'in-pr', 'failed']);

const LABEL = Object.freeze({
  pending: 'Pending', splitting: 'Splitting', split: 'Pending', 'pulling-main': 'Pulling main', 'assigning-models': 'Assigning models',
  ready: 'Ready for build', sending: 'Sending', building: 'Building', 'build-complete': 'Build complete', 'merging-pr': 'Merging to one PR',
  'pr-pulling-main': 'PR pulling main', 'running-ci': 'Running CI', 'merging-main': 'Merging into main', landed: 'Landed',
  completed: 'Completed', 'in-pr': 'In PR', failed: 'Failed', rejected: 'Rejected', [FIX_MERGE_FAILED]: 'Fix merge failed',
});

/** The merge queue: a read-only view of the same rows, from merging-pr through merging-main. */
export const MERGE_QUEUE = Object.freeze(['merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main']);
/**
 * What the read-only merge queue view lists: the merge queue, a build that waits for its fix PR (fix-pr@1: `failed` at
 * running CI until the fix is on main) and a build whose merge after its fix was reverted (fix-merge-failed).
 */
export const QUEUE_VIEW = Object.freeze([...MERGE_QUEUE, 'failed', FIX_MERGE_FAILED]);
/** Statuses whose clock stops: total time is frozen at the moment the build got there. */
export const TERMINAL = Object.freeze(['landed']);

/** An older record's status → the contract status it stands for (null = not on the table: archived / deleted). */
export const LEGACY_BUILD = Object.freeze({ running: 'building', waiting: 'building', queued: 'ready', built: 'build-complete', landing: 'merging-pr', fixing: 'failed', blocked: 'failed', escalated: 'failed', complete: 'landed', archived: null });

import { buildNumber, normSplit, splitLabel, stepSplitLabel, viewOf } from './pipeline-view-core.mjs';
import { FIX_STATE_LABEL, FIX_STATE_TONE, fixFlowState, fixPrsView, normFixFor, normFixPrs } from '../../../../../framework/core/fix-pr.mjs';

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

/** Sent to emergency by Brett (pipeline-2@1 `emergency: { at, by }`): the row carries the Emergency badge. */
export const isEmergency = (b) => !!b && !!b.emergency && typeof b.emergency === 'object' && !!str(b.emergency.at);
/** May this row still be sent to emergency: a Pipeline 2.0 build that has not landed and is not one already. */
export const canSendEmergency = (r) => !!r && r.flow === 'pipeline-2' && !r.emergency && r.status !== 'landed';

/** A status's label; failed carries its attempt ("failed, attempt 2"). */
export function statusLabel(status, attempt = 0) {
  if (status === 'failed') return num(attempt) ? `failed, attempt ${num(attempt)}` : 'failed';
  return LABEL[status] ?? status;
}

/** A build's contract status (null when the build is not on the table: archived, deleted). */
export function buildStatus(b) {
  if (!b || b.deleted) return null;
  const s = str(b.status);
  if (BUILD_STATUSES.includes(s) || PARKED_STATUSES.includes(s)) return s;
  if (s in LEGACY_BUILD) return LEGACY_BUILD[s];
  return 'pending';
}

/** The attempt a failed build or step is on: `attempt`, else the number of recorded attempts, else 1. */
export function attemptOf(x) {
  return num(x?.attempt) || (Array.isArray(x?.attempts) ? x.attempts.length : 0) || 1;
}

/** The time the build or step entered its current status: `statusAt`, the last matching history entry, else the newest stamp. */
export function statusSince(x) {
  const hist = Array.isArray(x?.statusLog) ? x.statusLog : Array.isArray(x?.history) ? x.history : [];
  const last = [...hist].reverse().find((h) => h && str(h.status) === str(x.status) && str(h.at));
  return str(x?.statusAt) || str(x?.at) || str(last?.at) || str(x?.updatedAt) || str(x?.createdAt);
}
/** Who made the current status (contract `by`). */
export function statusBy(x) {
  const hist = Array.isArray(x?.statusLog) ? x.statusLog : Array.isArray(x?.history) ? x.history : [];
  const last = [...hist].reverse().find((h) => h && str(h.status) === str(x.status));
  return str(x?.statusBy) || str(x?.by) || str(last?.by);
}

/** A step's contract status, from its own `status` or (older records) its done tick and the build's place. */
export function stepStatus(s, build) {
  const own = str(s?.status);
  if (STEP_STATUSES.includes(own)) return own;
  if (own === 'done' || s?.done) return MERGE_QUEUE.includes(build) || build === 'landed' ? 'in-pr' : 'completed';
  if (build === 'building' && s?.current) return 'building';
  if (build === 'failed' && s?.failed) return 'failed';
  return 'pending';
}

/** One step as the table shows it. */
export function stepRow(s, build, b = {}) {
  const status = stepStatus(s, build);
  return {
    id: str(s.id), title: (str(s.title) || str(s.text).split('\n')[0]).slice(0, 100), status, attempt: status === 'failed' ? attemptOf(s) : 0,
    model: str(s.model), account: str(s.account), slot: str(s.slot), prNumber: num(s.prNumber) || (status === 'in-pr' ? prNumber(b) : 0),
    at: statusSince(s) || str(s.doneAt), by: statusBy(s),
    // pipeline-status@1: the step's own unique id, who split it and who gave it its model (the triage gate)
    uid: str(s.uid), splitBy: str(s.splitBy), split: stepSplitLabel(s.splitBy, normSplit(b.split)), modelBy: str(s.modelBy),
  };
}

/** The PR number of a build (`prNumber`, or the number in `pr`: a bare number, the number after a hash sign, or a pull URL). */
export function prNumber(b) {
  if (num(b?.prNumber)) return num(b.prNumber);
  const m = /(?:^#?|\/pull\/)(\d+)\b/.exec(str(b?.pr));
  return m ? Number(m[1]) : 0;
}

/** The one value of a field across steps: 'Fable' / 'Opus' when they agree, 'mixed' when not, '' when none is set. */
function common(values) {
  const set = [...new Set(values.filter(Boolean))];
  return set.length === 1 ? set[0] : set.length > 1 ? 'mixed' : '';
}

/**
 * One build as the table shows it (compact: what the toolbar filters and the columns draw, plus its steps). `all` is
 * every build read with it: the view names the build that holds the active place and the one ahead in the merge line.
 */
/**
 * The clash a build carries (build-clash@1), as the row draws it, or null. A clash never blocks: the pipeline answers
 * it itself (`auto`), and Run all / Defer stay open (`canAnswer`) until a person answers.
 * → { reason, answer, answeredBy, auto, canAnswer, runAllLabel, deferLabel, deferLine }
 */
export function clashOf(b) {
  const c = b?.clash && typeof b.clash === 'object' ? b.clash : null;
  if (!c || !str(c.reason)) return null;
  const answer = ['run-all', 'defer'].includes(c.answer) ? c.answer : '';
  const auto = !answer || c.auto === true;
  const opt = (id) => (Array.isArray(c.options) ? c.options : []).find((o) => o && o.id === id) ?? {};
  const over = ['landed', 'archived', 'complete', 'built'].includes(str(b.status));
  return { reason: str(c.reason).replace(/^Rejected: /, 'Clash: '), answer, answeredBy: str(c.answeredBy), auto, canAnswer: auto && !over,
    runAllLabel: 'Run all', deferLabel: 'Defer', runAllLine: str(opt('run-all').line), deferLine: str(opt('defer').line) };
}

/**
 * The fix PRs of a build (fix-pr@1: red CI is fixed by its own PR off main), as the row draws them, or null:
 *   on the original   chain: every fix attempt, oldest first ({ attempt, build, pr, branch, state, label, tone, url,
 *                     title, target: row:<build>/fix-pr:<n>, address: the same place as a console-control@1 address }); state / label / tone: where the newest stands
 *                     (`landing-on-fix` once the build lands on top of it); needsLook from the third attempt on
 *   on a fix build    fixFor: { build, attempt, title, target: row:<build> }, the build it fixes ("Fixes <build>")
 * `all` is every build read with it (the fix builds' titles and PRs); the repo URL comes from any PR link among them.
 */
export function fixOf(b, all = []) {
  const fixFor = normFixFor(b?.fixFor); const links = normFixPrs(b?.fixPrs);
  if (!fixFor && !links.length) return null;
  const list = Array.isArray(all) ? all : [];
  const repoUrl = [b, ...list].map((x) => /^(https?:\/\/[^\s]+?)\/pull\/\d+/.exec(str(x?.pr))?.[1]).find(Boolean) || '';
  const v = fixPrsView(b, { builds: list, repoUrl });
  const state = fixFlowState(b, { onFix: !!(b?.landing && typeof b.landing === 'object' && b.landing.onFix) && b.status !== 'failed' });
  return {
    fixFor: v.fixFor ? { build: v.fixFor.build, attempt: v.fixFor.attempt, title: v.fixFor.title || v.fixFor.build, target: v.fixFor.target, failedChecks: v.fixFor.failedChecks } : null,
    chain: v.fixPrs.map((l) => ({ attempt: l.attempt, build: l.build, pr: l.pr, branch: l.branch, state: l.state, label: l.label, tone: l.tone, url: l.url, title: l.title, at: l.at, target: l.target, address: l.address })),
    state, label: state ? FIX_STATE_LABEL[state] : '', tone: state ? FIX_STATE_TONE[state] : '', needsLook: v.needsLook,
  };
}

/**
 * The failed merge after a fix PR (builds@1 `fixMergeFailure` { at, mergeSha, revertSha, failed: [check names],
 * fixBuild }), as the row draws it, or null when the build is not fix-merge-failed. `all` is every build read with it:
 * it names the Fable fix build's title and where it stands. `line` is the one plain detail line.
 * → { at, mergeSha, revertSha, revertShort, failed, fixBuild, fixTitle, fixStatus, fixLanded, line, target }
 */
export function fixMergeOf(b, all = []) {
  if (str(b?.status) !== FIX_MERGE_FAILED) return null;
  const fm = b.fixMergeFailure && typeof b.fixMergeFailure === 'object' ? b.fixMergeFailure : {};
  const failed = (Array.isArray(fm.failed) ? fm.failed : []).map((x) => (typeof x === 'string' ? x : str(x?.name))).filter(Boolean).slice(0, 20);
  const fixBuild = str(fm.fixBuild) || str(fm.fixBuild?.id);
  const hit = fixBuild ? (Array.isArray(all) ? all : []).find((x) => x && str(x.id) === fixBuild) : null;
  const fixStatus = hit ? buildStatus(hit) ?? '' : '';
  const revertSha = str(fm.revertSha); const mergeSha = str(fm.mergeSha);
  const revertShort = revertSha.slice(0, 7);
  const checks = failed.length ? failed.join(', ') : 'the smoke test';
  const line = `Smoke test on main failed after the merge: ${checks}. Merge reverted${revertShort ? ` (${revertShort})` : ''}. `
    + (!fixBuild ? 'A Fable fix build is being filed.'
      : fixStatus === 'landed' ? `Fable fix build ${fixBuild} landed; it goes back to the lander.`
        : `Fable fix build ${fixBuild} is on it${fixStatus ? ` (${statusLabel(fixStatus, attemptOf(hit)).toLowerCase()})` : ''}; it goes back to the lander when that lands.`);
  return { at: str(fm.at), mergeSha, revertSha, revertShort, failed, fixBuild, fixTitle: str(hit?.title) || fixBuild, fixStatus, fixLanded: fixStatus === 'landed', line, target: `row:${str(b.id)}/panel:fix-merge` };
}

export function buildRow(b, all = []) {
  const status = buildStatus(b);
  if (!status) return null;
  const raw = (Array.isArray(b.steps) ? b.steps : []).filter((s) => !s.skip);
  // an older record names no step status: the first step not done is the one a building build is on
  const cur = raw.some((s) => STEP_STATUSES.includes(str(s.status))) ? -1 : raw.findIndex((s) => !s.done);
  const steps = raw.map((s, i) => stepRow(i === cur ? { ...s, current: true, failed: true } : s, status, b));
  const done = steps.filter((s) => s.status === 'completed' || s.status === 'in-pr').length;
  const pipe = b.pipeline && typeof b.pipeline === 'object' ? b.pipeline : {};
  return {
    id: str(b.id), title: str(b.title) || str(b.id), status, attempt: status === 'failed' ? attemptOf(b) : 0,
    flow: str(b.flow), emergency: isEmergency(b), emergencyBy: isEmergency(b) ? str(b.emergency.by) : '',
    steps, done, total: steps.length,
    model: common(steps.map((s) => s.model)) || str(pipe.model) || str(pipe.planned?.model),
    account: common(steps.map((s) => s.account)) || str(pipe.account) || str(pipe.planned?.account),
    slot: common(steps.map((s) => s.slot)) || str(pipe.slot),
    prNumber: prNumber(b), pr: /^https?:\/\//.test(str(b.pr)) ? str(b.pr) : '', branch: str(b.branch),
    at: statusSince(b), by: statusBy(b), createdAt: str(b.createdAt), updatedAt: str(b.updatedAt),
    // pipeline-status@1: the build number, what it is doing now (badge, line, waiting reason, merge line) and who split it
    number: buildNumber(b), view: viewOf(b, Array.isArray(all) ? all : []), split: normSplit(b.split), splitLabel: splitLabel(normSplit(b.split)),
    clash: clashOf(b),
    // fix-pr@1: its fix PRs (an original), or the build it fixes (a fix build); null on every other build
    fix: fixOf(b, all),
    // builds@1 fix-merge-failed: the smoke checks that failed, the revert and the Fable fix build; null on every other build
    fixMerge: fixMergeOf(b, all),
  };
}

/** Every table row of a store (builds@1 or orchestrator@1 state): emergency builds still in flight first, then newest change first. */
export function tableRows(store) {
  const builds = store?.builds ?? [];
  const rows = builds.map((b) => buildRow(b, builds)).filter(Boolean);
  const urgent = (r) => (r.emergency && r.status !== 'landed' ? 1 : 0);
  return rows.sort((a, c) => urgent(c) - urgent(a) || (c.updatedAt || c.at).localeCompare(a.updatedAt || a.at));
}

/**
 * Rows as the screen needs them, whoever made them: a row from a server older than the screen carries no view, number
 * or step ids, so they are worked out from the row itself (its status, attempt and steps). Rows that have them pass
 * through untouched.
 */
export function ensureViews(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return list.map((r) => {
    if (!r || (r.view && typeof r.view === 'object' && typeof r.number === 'string')) return r;
    const split = normSplit(r.split);
    return {
      ...r, number: buildNumber(r), view: r.view && typeof r.view === 'object' ? r.view : viewOf(r, list), split, splitLabel: str(r.splitLabel) || splitLabel(split),
      steps: (Array.isArray(r.steps) ? r.steps : []).map((s) => ({ ...s, uid: str(s.uid), splitBy: str(s.splitBy), split: str(s.split) || stepSplitLabel(s.splitBy, split), modelBy: str(s.modelBy) })),
    };
  });
}

/** The values each toolbar filter offers, from the rows (accounts and models as seen on builds and steps). */
export function filterOptions(rows) {
  const accounts = new Set(); const models = new Set(); const counts = Object.fromEntries(TABLE_STATUSES.map((s) => [s, 0]));
  for (const r of rows) {
    counts[r.status] += 1;
    for (const v of [r.account, ...r.steps.map((s) => s.account)]) if (v && v !== 'mixed') accounts.add(v);
    for (const v of [r.model, ...r.steps.map((s) => s.model)]) if (v && v !== 'mixed') models.add(v);
  }
  return { counts, accounts: [...accounts].sort(), models: [...models].sort() };
}

export const DATE_RANGES = Object.freeze({ '': 'Any time', today: 'Today', '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days' });
const DAY = 86_400_000;
function since(range, now) {
  if (range === 'today') { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); }
  return { '24h': now - DAY, '7d': now - 7 * DAY, '30d': now - 30 * DAY }[range] ?? 0;
}

/**
 * The rows a toolbar filter keeps. `status` is one status, a list, or '' (all but landed unless `landed`); `queue`
 * keeps only the merge queue; `account` / `model` match the build or any of its steps; `date` is a DATE_RANGES key
 * on the last change; `text` matches id, title or branch.
 */
export function filterRows(rows, f = {}, now = Date.now()) {
  const statuses = f.queue ? MERGE_QUEUE : Array.isArray(f.status) ? f.status : f.status ? [f.status] : null;
  const from = since(f.date ?? '', now);
  const text = str(f.text).trim().toLowerCase();
  return rows.filter((r) => {
    if (statuses ? !statuses.includes(r.status) : r.status === 'landed' && !f.landed) return false;
    if (f.account && r.account !== f.account && !r.steps.some((s) => s.account === f.account)) return false;
    if (f.model && r.model !== f.model && !r.steps.some((s) => s.model === f.model)) return false;
    if (from && Date.parse(r.updatedAt || r.at || '') < from) return false;
    if (text && !`${r.id} ${r.number ?? ''} ${r.title} ${r.branch}`.toLowerCase().includes(text)) return false;
    return true;
  });
}

/** "45s", "12m 05s", "3h 07m", "2d 4h". Negative or unknown = "—". */
export function formatElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.floor(ms / 1000); const m = Math.floor(s / 60); const h = Math.floor(m / 60); const d = Math.floor(h / 24);
  const p = (n) => String(n).padStart(2, '0');
  if (d) return `${d}d ${h % 24}h`;
  if (h) return `${h}h ${p(m % 60)}m`;
  if (m) return `${m}m ${p(s % 60)}s`;
  return `${s}s`;
}

/** The two clocks of a row: time in the current status and total time (stopped once landed). */
export function timers(r, now = Date.now()) {
  const at = Date.parse(r.at || ''); const start = Date.parse(r.createdAt || r.at || '');
  const end = TERMINAL.includes(r.status) && Number.isFinite(at) ? at : now;
  return {
    inStatus: TERMINAL.includes(r.status) ? null : Number.isFinite(at) ? now - at : null,
    total: Number.isFinite(start) ? end - start : null,
  };
}
