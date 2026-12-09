/**
 * completely-landed@1 — a build is done when it is merged AND installed (pure, IO-free).
 *
 * Rules 68 and 70 of the Tighten Up Watchdog review (Brett, Dec 7 2026): a merge is not the end of a build. After the
 * merge the install check (deploy/lander/hooks/install-check.mjs) looks at the live console / service and writes what
 * it found on the build's store record:
 *
 *   landed.mergedAt     when the build's PR merged (the merge evidence, done-means-merged@1)
 *   landed.installedAt  when the install check ran after that merge
 *   landed.installOk    true: what the build needs is installed; false: the install failed (the build goes to the fix
 *                       rule); absent: the check has not run yet
 *
 *   completelyLanded(build)   merged and installed: the one answer the dispatcher's land gate, the watchdog and every
 *                             screen read
 *   landedState(build)        the same, spelled out: { state, merged, installed, checked, complete, mergedAt,
 *                             installedAt, sha, pr, why }, state = not-merged | merged | install-failed | complete
 *   mergeOf(build)            the merge on record: { merged, mergedAt, sha, pr }
 *   installVerdict(checks)    the install check's checks → { ok, failing: [name], why }
 *   installPatch(build, …)    the `landed` fields the install check writes
 *
 * An install result is only worth something after the merge it belongs to: one recorded before the merge on record (an
 * older merge that was reverted, then merged again) does not count as installed.
 */

export const SCHEMA = 'completely-landed@1';
export const VERSION = 1;
/** The review rules this answers. */
export const RULES = Object.freeze([68, 70]);
export const STATES = Object.freeze(['not-merged', 'merged', 'install-failed', 'complete']);
export const STATE_LABEL = Object.freeze({
  'not-merged': 'Not merged',
  merged: 'Merged, install not checked',
  'install-failed': 'Merged, install failed',
  complete: 'Completely landed',
});

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, n);
const time = (v) => { const t = Date.parse(str(v, 40)); return Number.isFinite(t) ? t : NaN; };
const iso = (v) => (Number.isFinite(time(v)) ? str(v, 40) : '');
const sha = (v) => { const s = str(v, 64).toLowerCase(); return /^[0-9a-f]{7,64}$/.test(s) ? s : ''; };
const prNumber = (v) => { const m = /(\d+)\s*$/.exec(str(v, 300)); return m ? Number(m[1]) : 0; };

/**
 * The merge on a build's record: the `landed` evidence first, then the build's own `mergedAt`, then the lander's last
 * merge (`landing.lastMerge`). → { merged, mergedAt, sha, pr }. Merged = a merge time is on record.
 */
export function mergeOf(build) {
  const b = isObj(build) ? build : {};
  const l = isObj(b.landed) ? b.landed : {};
  const m = isObj(b.landing?.lastMerge) ? b.landing.lastMerge : {};
  const mergedAt = iso(l.mergedAt) || iso(b.mergedAt) || iso(m.at);
  return { merged: !!mergedAt, mergedAt, sha: sha(l.sha) || sha(m.sha), pr: Number(l.pr) || Number(m.pr) || prNumber(b.pr) };
}

/** The install check's result on a build's record: { checked, ok, installedAt }. */
export function installOf(build) {
  const l = isObj(build?.landed) ? build.landed : {};
  const checked = typeof l.installOk === 'boolean';
  return { checked, ok: l.installOk === true, installedAt: iso(l.installedAt) };
}

/** Where a build stands between its merge and its install, with the reason in one line. */
export function landedState(build) {
  const m = mergeOf(build);
  const i = installOf(build);
  // an install result older than the merge on record belongs to an earlier merge of this build
  const stale = i.checked && !!i.installedAt && !!m.mergedAt && time(i.installedAt) < time(m.mergedAt);
  const checked = m.merged && i.checked && !stale;
  const installed = checked && i.ok;
  const state = !m.merged ? 'not-merged' : !checked ? 'merged' : installed ? 'complete' : 'install-failed';
  const why = state === 'not-merged' ? 'its merge is not on record'
    : state === 'merged' ? (stale ? 'its install was checked before this merge' : 'its install is not checked yet')
      : state === 'install-failed' ? 'its install failed' : '';
  return { state, label: STATE_LABEL[state], merged: m.merged, installed, checked, complete: state === 'complete', mergedAt: m.mergedAt, installedAt: checked ? i.installedAt : '', sha: m.sha, pr: m.pr, why };
}

/** A build has completely landed when it is merged and installed. Merged alone is landed, not done. */
export const completelyLanded = (build) => landedState(build).complete;

/**
 * The install check's checks → its verdict. `checks` = [{ name, ok, output }]; no check at all is a fail (nothing was
 * looked at, so nothing is known to be installed). → { ok, failing: [name], why }
 */
export function installVerdict(checks) {
  const list = (Array.isArray(checks) ? checks : []).filter(isObj).map((c, n) => ({ name: str(c.name, 80) || `check ${n + 1}`, ok: c.ok === true, output: str(c.output, 600) }));
  if (!list.length) return { ok: false, failing: [], why: 'no install check ran' };
  const bad = list.filter((c) => !c.ok);
  return { ok: !bad.length, failing: bad.map((c) => c.name), why: bad.map((c) => `${c.name}: ${c.output.replace(/\s+/g, ' ') || 'failed'}`).join('; ').slice(0, 900) };
}

/**
 * What the install check writes on the record: { landed: { mergedAt, installedAt, installOk } }. null when the build
 * has no merge on record (there is nothing to have installed) or `at` is not a time.
 */
export function installPatch(build, { ok, at } = {}) {
  const m = mergeOf(build);
  if (!m.merged || !iso(at) || typeof ok !== 'boolean') return null;
  return { landed: { mergedAt: m.mergedAt, installedAt: iso(at), installOk: ok } };
}
