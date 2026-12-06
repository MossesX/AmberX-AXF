/**
 * Watchdog rule: nothing dead may hold the active place.
 *
 * Pure decision core, no I/O. Given the build holding the active place, when it
 * took that place, how many files its branch differs from main by and the clock,
 * decide whether it must give the place up:
 *   - branch has no diff against main  -> 'close-landed' (nothing left to merge;
 *     closed as already landed). Checked before failed: an empty failed build is
 *     landed, not broken.
 *   - status failed                    -> 'step-aside' (the next build runs while
 *     this one is fixed).
 * Either only fires once the build has held the place for settings.deadHolderMinutes
 * (default 5). Anything unreadable answers 'none' with a reason, never a guess.
 */

export const DEFAULT_DEAD_HOLDER_MINUTES = 5;

function toMs(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function thresholdMinutes(settings) {
  const raw = settings && typeof settings === 'object' ? settings.deadHolderMinutes : undefined;
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : DEFAULT_DEAD_HOLDER_MINUTES;
}

/**
 * @param {object} input
 * @param {{id?: string, status?: string}} input.build  build holding the active place
 * @param {string|number|Date} input.activeSince          when it took the active place
 * @param {number|null|undefined} input.diffFilesAgainstMain  files changed vs main (0 = empty branch)
 * @param {string|number|Date} input.now                  current time
 * @param {{deadHolderMinutes?: number}} [input.settings]
 * @returns {{action: 'none'|'close-landed'|'step-aside', reason: string, afterMinutes: number}}
 */
export function checkDeadHolder({ build, activeSince, diffFilesAgainstMain, now, settings } = {}) {
  const afterMinutes = thresholdMinutes(settings);
  const none = (reason) => ({ action: 'none', reason, afterMinutes });

  if (!build || typeof build !== 'object') return none('no active build to read');
  const id = typeof build.id === 'string' && build.id ? build.id : null;
  if (!id) return none('active build has no id');

  const nowMs = toMs(now);
  if (nowMs === null) return none(`${id}: current time unreadable`);
  const sinceMs = toMs(activeSince);
  if (sinceMs === null) return none(`${id}: active-since time unreadable`);
  if (sinceMs > nowMs) return none(`${id}: active-since is in the future`);

  const status = typeof build.status === 'string' ? build.status.trim().toLowerCase() : '';
  const diffKnown = typeof diffFilesAgainstMain === 'number' && Number.isFinite(diffFilesAgainstMain) && diffFilesAgainstMain >= 0;
  const empty = diffKnown && diffFilesAgainstMain === 0;
  const failed = status === 'failed';

  if (!empty && !failed) {
    if (!status) return none(`${id}: status unreadable`);
    if (!diffKnown) return none(`${id}: diff against main unreadable`);
    return none(`${id}: healthy (${status}, ${diffFilesAgainstMain} file(s) differ from main)`);
  }

  const heldMinutes = (nowMs - sinceMs) / 60000;
  const what = empty ? 'has no diff against main' : 'is failed';
  if (heldMinutes < afterMinutes) {
    const left = Math.ceil((afterMinutes - heldMinutes) * 10) / 10;
    return none(`${id} ${what}; gives up the active place in ${left} min`);
  }
  const held = Math.floor(heldMinutes);
  if (empty) {
    return {
      action: 'close-landed',
      reason: `${id} has no diff against main after holding the active place ${held} min: closed as already landed`,
      afterMinutes,
    };
  }
  return {
    action: 'step-aside',
    reason: `${id} failed and held the active place ${held} min: steps aside so the next build runs while it is fixed`,
    afterMinutes,
  };
}

export default checkDeadHolder;
