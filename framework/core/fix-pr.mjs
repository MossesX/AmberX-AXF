/**
 * Fix PRs (fix-pr@1). Brett, Nov 30 2026: "a build runs CI once. If that CI fails, the lander does NOT push fixes onto
 * the build own branch and rerun CI there. Instead a fix session makes the fix as its own small PR (its own branch off
 * main, only the fix), runs CI once on that, and merges it by itself. Then the original build lands on top without
 * another full rerun of the failing cycle. A fix PR that fails gets another fix session, same way, until it works;
 * never a hand fix, never a skip."
 *
 * Pure: the two records the builds store carries for it, the names, and the one view every transport answers with.
 *   fixFor    on the fix build:       { build, attempt, failedHead, failedChecks }
 *   fixPrs[]  on the original build:  [{ build, pr, branch, attempt, state, at }], oldest first
 * Both are optional: a build that never had a red CI run carries neither, so older records load unchanged.
 * Contract: framework/spec/LANDING-LINE.md ("Red CI: the fix goes out as its own PR").
 */

export const FIX_PRS_FRAME = 'fix-prs@1';
/** The states a fix link passes through, in order; `ci-red` = that attempt's one CI run was red (the next is chained). */
export const FIX_LINK_STATES = Object.freeze(['fix-pending', 'fix-open', 'ci-red', 'fix-landed']);
/** The states the original build is in while a fix is on its way, and while it lands on top of one. */
export const FIX_FLOW_STATES = Object.freeze(['ci-red', 'fix-pending', 'fix-open', 'fix-landed', 'landing-on-fix']);
export const FIX_STATE_LABEL = Object.freeze({ 'ci-red': 'CI red', 'fix-pending': 'Fix pending', 'fix-open': 'Fix PR open', 'fix-landed': 'Fix landed', 'landing-on-fix': 'Landing on the fix' });
export const FIX_STATE_TONE = Object.freeze({ 'ci-red': 'danger', 'fix-pending': 'warn', 'fix-open': 'info', 'fix-landed': 'ok', 'landing-on-fix': 'accent' });
/** From this attempt on the chain is said out loud (a systems check banner item). The chain itself has no cap. */
export const FIX_BANNER_AFTER = 3;
/** The gate verdict an original build lands with once its fix is on main (GATE.md). */
export const FIXED_BY_PR = 'fixed-by-pr';
/** Brett's rule, verbatim: what a fix build's `said` carries. */
export const FIX_RULE_SAID = 'a build runs CI once. If that CI fails, the lander does NOT push fixes onto the build own branch and rerun CI there. Instead a fix session makes the fix as its own small PR (its own branch off main, only the fix), runs CI once on that, and merges it by itself. Then the original build lands on top without another full rerun of the failing cycle. A fix PR that fails gets another fix session, same way, until it works; never a hand fix, never a skip.';
export const FIX_RULE_AT = '2026-11-30';

/** What every fix build's branch starts with (only `fixBranchName` puts a name after it). */
export const FIX_BRANCH_PREFIX = 'fix/';

const LINKS_MAX = 200;
const CHECKS_MAX = 20;
const str = (v, n = 300) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const int = (v) => { const n = Number(String(v ?? '').replace(/^#/, '')); return Number.isInteger(n) && n > 0 ? n : 0; };
const sha = (v) => (/^[0-9a-f]{7,64}$/i.test(String(v || '')) ? String(v).toLowerCase() : '');
const checks = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => str(x, 160)).filter(Boolean))].slice(0, CHECKS_MAX);

/**
 * The words a fix build's ID is asked for with (build-id@1: the one maker on the VPS turns them into the id, usually
 * `fix-<build>-<n>`; nothing here makes an id). They are also the title of the fix build's plan in Plan Studio.
 */
export const fixBuildTitle = (build, n) => `Fix ${str(build, 80)} ${int(n) || 1}`;
/** Does `id` read like a fix build's (the maker's id for those words starts with `fix-`)? A hint, never a test of what a build is: `fixFor` is. */
export const isFixBuildId = (id) => /^fix-[a-z0-9]/.test(String(id || ''));
/**
 * The branch of a fix build: the ONE maker of that name (fix-branch@1). Nothing else builds the string; the opener
 * cuts this branch from main and stores it on the fix build's record (`branch`), the fix session works and pushes
 * there, and the lander opens the PR with this branch as its head, so all three hold the same name.
 *   fixBranchName(build, attempt)   the original build and the attempt number → `fix/<build>-<n>`
 *   fixBranchName(fixBuildId)       the fix build's own id, as the maker gave it → `fix/<build>-<n>` for
 *                                   `fix-<build>-<n>` (the branch and the build name each other), `fix/<id>` otherwise
 * Pure. '' when there is no build. A record that already carries a branch is read, never named again.
 */
export function fixBranchName(build, attempt) {
  const id = String(build ?? '').trim();
  if (!id) return '';
  const n = int(attempt);
  if (n) return `${FIX_BRANCH_PREFIX}${id}-${n}`;
  return `${FIX_BRANCH_PREFIX}${isFixBuildId(id) ? id.replace(/^fix-/, '') : id}`;
}
/** The older name of `fixBranchName(id)`: kept for callers that still import it; it makes no name of its own. */
export const fixBranchOfId = (id) => fixBranchName(id);
/** Is `branch` a fix build's branch (by its name: a hint; the record's `fixFor` is what makes a build a fix build)? */
export const isFixBranch = (branch) => String(branch ?? '').startsWith(FIX_BRANCH_PREFIX) && String(branch).length > FIX_BRANCH_PREFIX.length;

/**
 * A fix attempt's place in the console (console-control@1). The address is `row:<build>/step:fix-pr-<n>`: a row of the
 * build's own, like a step. The deep link everybody writes, `row:<build>/fix-pr:<n>`, is the same place:
 * `fixPrAddressOf` turns it into the address (and leaves every other address as it is).
 */
export const fixPrAddress = (build, n) => `row:${str(build, 80)}/step:fix-pr-${int(n) || 1}`;
export const fixPrTarget = (build, n) => `row:${str(build, 80)}/fix-pr:${int(n) || 1}`;
export const fixPrAddressOf = (address) => (typeof address === 'string' ? address.replace(/(^|\/)fix-pr:(\d+)$/i, '$1step:fix-pr-$2') : address);

/** `fixFor` in shape, or null (absent on every build that is not a fix build). */
export function normFixFor(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const build = str(v.build, 80); const attempt = int(v.attempt);
  if (!build || !attempt) return null;
  return { build, attempt, failedHead: sha(v.failedHead), failedChecks: checks(v.failedChecks) };
}

/** One fix link in shape, or null (no fix build named, no attempt number). */
export function normFixPr(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const build = str(v.build, 80); const attempt = int(v.attempt);
  if (!build || !attempt) return null;
  return { build, pr: int(v.pr), branch: str(v.branch, 200), attempt, state: FIX_LINK_STATES.includes(v.state) ? v.state : 'fix-pending', at: str(v.at, 40) };
}

/** `fixPrs` in shape: one link per attempt (the later copy of an attempt wins), oldest attempt first. [] when none. */
export function normFixPrs(v) {
  const by = new Map();
  for (const x of Array.isArray(v) ? v : []) { const l = normFixPr(x); if (l) by.set(l.attempt, l); }
  return [...by.values()].sort((a, b) => a.attempt - b.attempt).slice(-LINKS_MAX);
}

/** The newest link, or null. */
export const lastFixPr = (b) => normFixPrs(b?.fixPrs).at(-1) || null;
/** The attempt number the next fix gets. */
export const nextFixAttempt = (b) => (lastFixPr(b)?.attempt || 0) + 1;
/** Has the chain reached the point where it is said out loud? */
export const fixNeedsLook = (b) => (lastFixPr(b)?.attempt || 0) >= FIX_BANNER_AFTER && lastFixPr(b)?.state !== 'fix-landed';

/** `fixPrs` with one link added or changed (by attempt). Pure. */
export function withFixPr(list, link) {
  const l = normFixPr(link); if (!l) return normFixPrs(list);
  const old = normFixPrs(list).find((x) => x.attempt === l.attempt);
  return normFixPrs([...normFixPrs(list).filter((x) => x.attempt !== l.attempt), { ...old, ...l, pr: l.pr || old?.pr || 0, branch: l.branch || old?.branch || '', at: l.at || old?.at || '' }]);
}

/**
 * Where the original stands, in the flow's words ('' = no fix flow on this build): the newest link's state, or
 * `landing-on-fix` once that fix is on main and the build is being landed on top (`onFix` true).
 */
export function fixFlowState(b, { onFix = false } = {}) {
  const l = lastFixPr(b); if (!l) return '';
  if (l.state === 'fix-landed') return onFix ? 'landing-on-fix' : 'fix-landed';
  return l.state === 'ci-red' ? 'fix-pending' : l.state;
}

/**
 * The one answer every transport gives for a build (fix-prs@1): its own fix PRs when it is an original, the build it
 * fixes when it is a fix build, and the chain with labels and tones. `builds` (optional) fills in each fix build's
 * title and PR from its own record. `repoUrl` makes the PR links.
 */
export function fixPrsView(b, { builds = [], repoUrl = '' } = {}) {
  const by = new Map((Array.isArray(builds) ? builds : []).filter((x) => x?.id).map((x) => [x.id, x]));
  const fixFor = normFixFor(b?.fixFor);
  const url = (pr) => (pr && repoUrl ? `${String(repoUrl).replace(/\/+$/, '')}/pull/${pr}` : '');
  const chain = normFixPrs(b?.fixPrs).map((l) => {
    const f = by.get(l.build); const pr = l.pr || int(f?.pr);
    // the branch is the fix build's own (its record: what its session pushes to and its PR is on); the link's until then
    return { ...l, branch: str(f?.branch, 200) || l.branch || fixBranchName(l.build), pr, n: l.attempt, label: FIX_STATE_LABEL[l.state], tone: FIX_STATE_TONE[l.state], title: str(f?.title, 300), url: url(pr), target: fixPrTarget(b?.id, l.attempt), address: fixPrAddress(b?.id, l.attempt) };
  });
  const last = chain.at(-1) || null;
  return {
    $axf: FIX_PRS_FRAME, build: str(b?.id, 80), title: str(b?.title, 300),
    fixFor: fixFor ? { ...fixFor, title: str(by.get(fixFor.build)?.title, 300), target: `row:${fixFor.build}` } : null,
    fixPrs: chain, count: chain.length, state: fixFlowState(b), label: last ? `Fix PR${last.pr ? ` #${last.pr}` : ''} · attempt ${last.attempt} · ${FIX_STATE_LABEL[last.state]}` : '',
    tone: last ? FIX_STATE_TONE[last.state] : '', needsLook: fixNeedsLook(b),
  };
}
