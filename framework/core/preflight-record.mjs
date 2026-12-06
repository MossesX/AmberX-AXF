/**
 * preflight@1 on the builds store: the record of a step's pre-flight (rules-first, Dec 5 2026; Brett: "you want to
 * know the rules before you do the build").
 *
 * A step runs its pre-flight before it may finish: the CI checks picked by the files it touched and the generators
 * whose output it must commit. What that run found is kept on the step itself, as the optional `preflight` of a
 * builds@1 step record:
 *
 *   { state: 'green' | 'red', at, head, changed: <n>,
 *     checks:     [{ id, command, ok, ms, output? }],
 *     generators: [{ command, ok, dirty: [paths] }] }
 *
 * The shape and its rules live with the store (framework/plan/builds-store-core.mjs: normPreflight, validateStore);
 * this module is the one way in and out. A write goes through the store's own writer (withBuild → withStore): under
 * the store lock, on data-store@1 in whatever mode the store's keys are in, versioned and journalled like any step
 * write, so `history` shows it and `restore` puts it back. Nothing here writes a file of its own.
 *
 * A later pre-flight replaces the step's record whole. Merges keep the one that ran last (builds-merge-core.mjs).
 */
import { PREFLIGHT, PREFLIGHT_STATES, normPreflight, preflightClean } from '../plan/builds-store-core.mjs';
import { readBuild, withBuild } from '../cli/builds-store.mjs';

export { PREFLIGHT, PREFLIGHT_STATES, normPreflight, preflightClean };

export class PreflightError extends Error { constructor(code, message) { super(message); this.name = 'PreflightError'; this.code = code; } }

const stepOf = (build, stepId) => (build?.steps ?? []).find((s) => s.id === stepId) ?? (build?.steps ?? []).find((s) => s.uid === stepId) ?? null;

/**
 * Record a step's pre-flight on the builds store. `result` is the record above; `at` defaults to now. A result that
 * says green over a failed check, a failed generator or uncommitted generator output is stored red.
 * Throws PreflightError: `invalid` (no state), `not_found` (no such build or step), `refused` (the store kept the
 * record as it was, e.g. a step write on a landed build). Other store errors (locked, conflict) pass through.
 * → { build, step, preflight, rev }
 */
export function recordPreflight(buildId, stepId, result, { by = 'preflight', now = new Date().toISOString() } = {}) {
  const record = normPreflight({ ...(result && typeof result === 'object' ? result : {}), at: (typeof result?.at === 'string' && result.at) || now });
  if (!record) throw new PreflightError('invalid', `a pre-flight result needs state ${PREFLIGHT_STATES.join(' or ')}`);
  if (typeof stepId !== 'string' || !stepId) throw new PreflightError('not_found', 'a pre-flight is recorded on a step: no step id given');
  let step = '';
  let r;
  try {
    r = withBuild(buildId, (b) => {
      const s = stepOf(b, stepId);
      if (!s) throw new PreflightError('not_found', `no step "${stepId}" in build "${b.id}"`);
      step = s.id;
      s.preflight = record;
    }, { by, action: 'preflight', note: `${buildId} ${stepId}: pre-flight ${record.state}` });
  } catch (e) {
    if (e?.code === 'not_found' && !(e instanceof PreflightError)) throw new PreflightError('not_found', e.message);
    throw e;
  }
  const stored = normPreflight(stepOf(r.build, step)?.preflight);
  if (!stored || stored.at !== record.at || stored.state !== record.state) throw new PreflightError('refused', `the builds store did not take the pre-flight of ${buildId} ${stepId}${r.refused?.length ? `: ${r.refused.map((x) => x.why ?? x.message ?? x.id ?? '').filter(Boolean).join('; ')}` : ''}`);
  return { build: r.build.id, step, preflight: stored, rev: r.rev };
}

/** A step's recorded pre-flight, or null (no such build or step, or none has run). */
export function readPreflight(buildId, stepId) {
  if (typeof buildId !== 'string' || !buildId || typeof stepId !== 'string' || !stepId) return null;
  return normPreflight(stepOf(readBuild(buildId), stepId)?.preflight);
}

/** Has the step a recorded green pre-flight? (What the dispatcher asks before it marks a step done.) */
export const preflightGreen = (buildId, stepId) => readPreflight(buildId, stepId)?.state === 'green';
