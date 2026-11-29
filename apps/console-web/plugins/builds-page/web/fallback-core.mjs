/**
 * Landing fallback on the Builds page (lander@1): how the page reads and words a build's `landerFallback` record.
 *
 * The lander records every fallback attempt on the build (deploy/lander/lander-fallback-log.mjs):
 *   landerFallback: { attempts: [{ n, at, reason, stage, ok, branch, prNumber?, prUrl?, ci?, conflicts?, error? }], lastAt, landed }
 * The page shows a 'Landing fallback' section on the build detail (hidden when there are no attempts) and a badge on
 * the build row: 'landed by fallback' once an attempt landed it, 'fallback failed' when the latest attempt failed.
 * Pure: no React, no DOM; the plugin's test (fallback.test.mjs) runs it under node.
 */

export const REASON_TEXT = Object.freeze({
  'empty-lander-pr': 'lander PR was empty',
  'main-gate-refused': 'main gate refused the push',
  'stuck-finished': 'finished but never moved to landing',
});
export const STAGE_TEXT = Object.freeze({
  combine: 'combining step branches', conflict: 'resolving conflicts', push: 'pushing', pr: 'opening the PR', ci: 'running CI', merge: 'merging the PR', landed: 'landed',
});
export const CI_TEXT = Object.freeze({ passed: 'CI passed', skipped: 'CI skipped', failed: 'CI failed' });
export const CI_TONE = Object.freeze({ passed: 'success', skipped: 'warning', failed: 'danger' });

const str = (v, n = 1000) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const safeUrl = (u) => (/^https:\/\//i.test(u) ? u : '');

/** One attempt in the shape the page shows (forgiving: any missing field reads as empty). */
export function normAttempt(a, i = 0) {
  const pr = Number(a?.prNumber);
  // the recorded shape lists the files; an already-normalized attempt keeps them in conflictFiles
  const conflicts = (Array.isArray(a?.conflicts) ? a.conflicts : Array.isArray(a?.conflictFiles) ? a.conflictFiles : []).map((f) => str(f, 300)).filter(Boolean);
  const count = Array.isArray(a?.conflicts) ? conflicts.length : Number.isInteger(a?.conflicts) && a.conflicts > 0 ? a.conflicts : 0;
  return {
    n: Number.isInteger(a?.n) && a.n > 0 ? a.n : i + 1,
    at: str(a?.at, 40), reason: str(a?.reason, 60), stage: str(a?.stage, 40), ok: a?.ok === true, branch: str(a?.branch, 200),
    prNumber: Number.isInteger(pr) && pr > 0 ? pr : 0, prUrl: safeUrl(str(a?.prUrl, 500)), ci: str(a?.ci, 40),
    conflicts: count, conflictFiles: conflicts, error: str(a?.error, 1000),
  };
}

/** A build's landerFallback as the page shows it, or null when there is nothing to show (no record, no attempts). */
export function normFallback(r) {
  if (!isObj(r)) return null;
  const attempts = (Array.isArray(r.attempts) ? r.attempts : []).filter(isObj).map(normAttempt);
  if (!attempts.length) return null;
  const landed = r.landed === true || attempts.some((a) => a.stage === 'landed' && a.ok);
  return { attempts, lastAt: str(r.lastAt, 40) || attempts[attempts.length - 1].at, landed };
}

/** The row badge: 'landed by fallback', 'fallback failed' (latest attempt failed), or null (none / still going). */
export function fallbackBadge(r) {
  const f = normFallback(r);
  if (!f) return null;
  if (f.landed) return { tone: 'success', label: 'landed by fallback', icon: 'check' };
  const last = f.attempts[f.attempts.length - 1];
  if (!last.ok) return { tone: 'danger', label: 'fallback failed', icon: 'alert' };
  return null;
}

export const reasonText = (code) => REASON_TEXT[code] ?? (code ? code.replace(/-/g, ' ') : 'reason not recorded');
export const stageText = (code) => STAGE_TEXT[code] ?? (code ? code.replace(/-/g, ' ') : 'not recorded');
export const ciText = (code) => (code ? CI_TEXT[code] ?? `CI ${code}` : '');
export const ciTone = (code) => CI_TONE[code];

/** The time of an attempt for people ('' when not recorded). */
export function timeText(iso, locale) {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Date(t).toLocaleString(locale);
}

/** One attempt as the section lists it: every piece of text the row shows. */
export function attemptRow(a, locale) {
  const x = normAttempt(a);
  return {
    key: `${x.n}-${x.at}`, n: x.n, time: timeText(x.at, locale), reason: reasonText(x.reason), stage: stageText(x.stage),
    result: x.ok ? 'ok' : 'failed', tone: x.ok ? 'success' : 'danger',
    pr: x.prNumber ? `PR #${x.prNumber}` : x.prUrl ? 'PR' : '', prUrl: x.prUrl,
    ci: ciText(x.ci), ciTone: ciTone(x.ci),
    conflicts: x.conflicts ? `${x.conflicts} conflict${x.conflicts === 1 ? '' : 's'}` : '', conflictFiles: x.conflictFiles,
    branch: x.branch, error: x.error,
  };
}

/** The whole section, newest attempt first, or null when it is hidden (no attempts). */
export function fallbackSection(r, locale) {
  const f = normFallback(r);
  if (!f) return null;
  return {
    landed: f.landed, badge: fallbackBadge(r), lastAt: timeText(f.lastAt, locale),
    summary: `${f.attempts.length} attempt${f.attempts.length === 1 ? '' : 's'}${f.landed ? ' · landed by fallback' : ''}`,
    rows: f.attempts.map((a) => attemptRow(a, locale)).reverse(),
  };
}
