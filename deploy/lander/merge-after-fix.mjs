/**
 * Merge the original right after its fix lands (merge-after-fix@1): the decision core. Brett, Dec 2 2026 (voice): when a
 * build's CI fix PR merges green, the original PR merges right away, with no second CI run on it (PR 1064 sat waiting
 * for one after fix PR 1068 had landed). Only when something else landed on main in between is the original checked
 * for a clash first.
 *
 *   decideMergeAfterFix   what to do with the original now: 'merge-now', 'clash-check' or 'wait'. Pure.
 *   clashCheck            would the original's head merge into main's head cleanly? One `git merge-tree` through the
 *                         injected git runner: nothing is checked out, written to a branch or pushed.
 *
 * No network, no store, no clock: the caller (run.mjs) reads the PRs and main's commits and passes them in, and does
 * the merge itself.
 */

export const SCHEMA = 'merge-after-fix@1';
export const ACTIONS = Object.freeze(['merge-now', 'clash-check', 'wait']);

const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const num = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : 0; };
const GREEN = new Set(['green', 'success', 'passed', 'pass']);
const isGreen = (p) => p?.ciGreen === true || p?.green === true || GREEN.has(str(p?.ci ?? p?.conclusion).toLowerCase());
const isMerged = (p) => p?.merged === true || str(p?.state).toLowerCase() === 'merged' || !!str(p?.mergedAt ?? p?.merged_at);
const prLabel = (p, what) => (num(p?.pr ?? p?.number) ? `${what} PR ${num(p.pr ?? p.number)}` : `the ${what} PR`);
/** Same commit: equal shas, or one a prefix of the other (7+ chars) so short and full shas compare. */
const sameSha = (a, b) => { const x = str(a).toLowerCase(), y = str(b).toLowerCase(); return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x)); };

/**
 * Is this commit on main the fix PR's own? Its merge commit (`mergeSha`), one of its commits (`commits[]`, a rebase or
 * fast-forward merge), or a commit GitHub tied to the fix PR's number (`pr`).
 */
function isFixCommit(c, fixPr) {
  const sha = str(typeof c === 'string' ? c : c?.sha);
  const fixNo = num(fixPr?.pr ?? fixPr?.number);
  if (sha && sameSha(sha, fixPr?.mergeSha ?? fixPr?.merge_commit_sha)) return true;
  if (sha && Array.isArray(fixPr?.commits) && fixPr.commits.some((k) => sameSha(sha, typeof k === 'string' ? k : k?.sha))) return true;
  return typeof c === 'object' && !!fixNo && num(c?.pr) === fixNo;
}

/**
 * What to do with the original PR now that its fix PR has moved.
 *
 *   original   { pr, state: 'open' | 'closed' | 'merged', merged?, draft?, headSha? }
 *   fixPr      { pr, merged (or state 'merged' / mergedAt), ciGreen (or ci: 'green'), mergeSha?, commits?: [sha] }
 *   mainCommitsSinceFixBase   main's commits after the fix PR's base, the fix's own included: [{ sha, pr?, subject? }]
 *                             (or bare shas). Not an array = unknown.
 *
 * → { action, reason, others }
 *   'merge-now'    the fix merged green and only the fix's own commits are on main since its base: merge the original
 *                  as it stands, without a second CI run.
 *   'clash-check'  the fix merged green but other commits landed in between (or main's commits couldn't be read):
 *                  run `clashCheck` first.
 *   'wait'         nothing to do yet (the fix isn't merged, wasn't green, or isn't on the main we were shown) or ever
 *                  (the original is merged or closed). `reason` says which.
 *   `others`       the commits that are not the fix's ([] unless 'clash-check').
 */
export function decideMergeAfterFix({ original = null, fixPr = null, mainCommitsSinceFixBase = null } = {}) {
  const out = (action, reason, others = []) => ({ action, reason, others });
  const orig = prLabel(original, 'original'), fix = prLabel(fixPr, 'fix');
  if (!original) return out('wait', 'no original PR to merge');
  if (!fixPr) return out('wait', `no fix PR for ${orig}`);
  const state = str(original.state).toLowerCase();
  if (isMerged(original)) return out('wait', `${orig} is already merged`);
  if (state && state !== 'open') return out('wait', `${orig} is ${state}, not open`);
  if (original.draft === true) return out('wait', `${orig} is a draft`);
  if (!isMerged(fixPr)) return out('wait', `${fix} has not merged yet`);
  if (!isGreen(fixPr)) return out('wait', `${fix} merged without green CI`);
  if (!Array.isArray(mainCommitsSinceFixBase)) {
    return out('clash-check', `${fix} merged green; main's commits since its base are unknown, so ${orig} is checked for a clash first`);
  }
  const commits = mainCommitsSinceFixBase.filter((c) => str(typeof c === 'string' ? c : c?.sha) || num(c?.pr));
  const others = commits.filter((c) => !isFixCommit(c, fixPr));
  if (others.length) {
    const n = others.length;
    return out('clash-check', `${fix} merged green, but ${n} other commit${n === 1 ? '' : 's'} landed on main in between: ${orig} is checked for a clash first`, others);
  }
  if (!commits.length) return out('wait', `${fix} is merged but its commits are not on the main we see yet`);
  return out('merge-now', `${fix} merged green and nothing else landed on main in between: ${orig} merges now, no second CI run`);
}

/**
 * Would `originalHead` merge into `mainHead` cleanly? `git(args)` → { code, out, err } (deploy/lander/git.mjs makeGit).
 * Runs `git merge-tree --write-tree`, which merges in memory: exit 0 = clean, 1 = conflicts (the files are listed).
 * Anything else (an unknown commit, an old git) counts as a clash with `error` set, so an unreadable merge never
 * lands unchecked.
 * → { clash, files, error? }
 */
export function clashCheck({ git, originalHead, mainHead } = {}) {
  const ours = str(mainHead), theirs = str(originalHead);
  if (typeof git !== 'function') return { clash: true, files: [], error: 'no git runner' };
  if (!ours || !theirs) return { clash: true, files: [], error: 'originalHead and mainHead are both needed' };
  let r;
  try { r = git(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs]) || {}; }
  catch (e) { return { clash: true, files: [], error: str(e?.message) || 'git merge-tree failed' }; }
  if (r.code === 0) return { clash: false, files: [] };
  if (r.code !== 1) return { clash: true, files: [], error: str(r.err) || `git merge-tree exited ${r.code}` };
  // -z output: the merged tree's id, then each conflicted path, NUL separated.
  const files = [...new Set(String(r.out || '').split('\0').slice(1).map((f) => f.trim()).filter(Boolean))].sort();
  return { clash: true, files };
}
