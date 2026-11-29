/**
 * Landing fallback, the attempt log (lander@1). Every attempt of the fallback (lander-fallback-combine.mjs,
 * lander-fallback-pr.mjs) is recorded twice:
 *   - on the build's own record in the builds store, under `landerFallback`:
 *       { attempts: [attempt, …], lastAt, landed }
 *     written through the store's build update (framework/cli/builds-store.mjs withBuild: one lock, every guard,
 *     journalled). builds@1 does not name the field; the store keeps a field it does not know on its record, so there
 *     is no schema change and no table of its own. The list holds the latest MAX_ATTEMPTS.
 *   - as one line in the pipeline log (<pipeline dir>/log.jsonl, the dispatcher's event log), event `lander-fallback`.
 *
 * An attempt:
 *   { n, at, reason, stage, ok, branch, prNumber?, prUrl?, ci?, conflicts?, error? }
 *   n          its number on this build, from 1; the log gives it (the caller's is not read) and it keeps counting
 *              after the list is cut to the latest MAX_ATTEMPTS
 *   at         ISO time (the caller's when it is one, else now)
 *   reason     why the regular path gave up: empty-lander-pr | main-gate-refused | stuck-finished
 *   stage      how far this attempt got: combine | conflict | push | pr | ci | merge | landed
 *   ok         did that stage go through
 *   branch     the branch it landed through (land/<build>)
 *   prNumber, prUrl, ci ('passed' | 'skipped' | 'failed'), conflicts ([file]), error: only when there is one
 * `landed` turns true with the first attempt that is { stage: 'landed', ok: true } and stays true.
 *
 * Neither call throws: recordAttempt → { ok, attempt, landerFallback, logged, why? }, listAttempts → [attempt].
 */
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const REASONS = Object.freeze(['empty-lander-pr', 'main-gate-refused', 'stuck-finished']);
export const STAGES = Object.freeze(['combine', 'conflict', 'push', 'pr', 'ci', 'merge', 'landed']);
export const MAX_ATTEMPTS = 50;
export const FIELD = 'landerFallback';
export const LOG_EVENT = 'lander-fallback';
const FLOW = 'pipeline-2';
const MAX_CONFLICTS = 100;

const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const clone = (v) => JSON.parse(JSON.stringify(v));
const isIso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));

/** Where the pipeline keeps its files (the same answer as the dispatcher's pipeDir). */
export function pipelineDir(env = process.env) {
  if (env.AXF_PIPELINE_DIR) return env.AXF_PIPELINE_DIR;
  const hub = join(env.AXHUB_PROJECTS_DIR || '/projects', 'amberx-axf', '_data');
  return existsSync(hub) ? join(hub, 'pipeline') : join(homedir(), '.axf', 'pipeline');
}
/** The pipeline log. */
export const pipelineLog = (env = process.env) => join(pipelineDir(env), 'log.jsonl');

/** What is wrong with an attempt as the caller hands it over → [why] (empty: it can be recorded). */
export function attemptProblems(attempt) {
  if (!attempt || typeof attempt !== 'object' || Array.isArray(attempt)) return ['no attempt'];
  const out = [];
  if (!REASONS.includes(attempt.reason)) out.push(`reason is not one of ${REASONS.join(' | ')}`);
  if (!STAGES.includes(attempt.stage)) out.push(`stage is not one of ${STAGES.join(' | ')}`);
  if (typeof attempt.ok !== 'boolean') out.push('ok is not true or false');
  return out;
}

/** An attempt in the recorded shape: the named fields only, optional ones only when they hold something. */
export function shapeAttempt(attempt, { n, at }) {
  const a = { n, at: isIso(attempt.at) ? attempt.at : at, reason: attempt.reason, stage: attempt.stage, ok: attempt.ok === true, branch: str(attempt.branch, 200) };
  const pr = Number(attempt.prNumber);
  if (Number.isInteger(pr) && pr > 0) a.prNumber = pr;
  if (str(attempt.prUrl, 500)) a.prUrl = str(attempt.prUrl, 500);
  if (str(attempt.ci, 40)) a.ci = str(attempt.ci, 40);
  const conflicts = (Array.isArray(attempt.conflicts) ? attempt.conflicts : []).map((f) => str(f, 300)).filter(Boolean).slice(0, MAX_CONFLICTS);
  if (conflicts.length) a.conflicts = conflicts;
  if (str(attempt.error, 1000)) a.error = str(attempt.error, 1000);
  return a;
}

/** The stored record, read forgivingly (a build that never fell back has none). */
export function readRecord(build) {
  const r = build?.[FIELD];
  const attempts = (Array.isArray(r?.attempts) ? r.attempts : []).filter((a) => a && typeof a === 'object' && !Array.isArray(a));
  return { attempts: clone(attempts), lastAt: str(r?.lastAt, 40), landed: r?.landed === true };
}

/** The record with one more attempt (pure). → { record, attempt } */
export function appendAttempt(record, attempt, { at = new Date().toISOString() } = {}) {
  const was = readRecord({ [FIELD]: record });
  const n = was.attempts.reduce((m, a) => Math.max(m, Number.isInteger(a.n) ? a.n : 0), 0) + 1;
  const shaped = shapeAttempt(attempt, { n, at });
  return {
    attempt: shaped,
    record: { attempts: [...was.attempts, shaped].slice(-MAX_ATTEMPTS), lastAt: shaped.at, landed: was.landed || (shaped.stage === 'landed' && shaped.ok) },
  };
}

/** One attempt as a line of the pipeline log. */
export const logEntry = (buildId, attempt, { at = new Date().toISOString() } = {}) => {
  const { at: attemptAt, n, ...rest } = attempt;
  return { at, flow: FLOW, event: LOG_EVENT, build: buildId, attempt: n, attemptAt, ...rest };
};

function writeLogLine(file, entry) {
  // axf-data: not data (the pipeline's host-local event log, a courtesy; the attempts are on the build in the builds store)
  try { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, `${JSON.stringify(entry)}\n`); return true; } catch { return false; }
}

/**
 * The builds store behind the log: read(id) → build | null, update(id, fn) → the build after the write | null when
 * there is no such build (fn(build) changes the record in place).
 */
export async function makeStore({ by = 'lander', repo } = {}) {
  const base = repo ? new URL(`file://${repo.replace(/\/?$/, '/')}`) : new URL('../../', import.meta.url);
  const S = await import(new URL('framework/cli/builds-store.mjs', base).href);
  return {
    read: (id) => S.readBuild(id),
    update(id, fn, note = '') {
      try { return S.withBuild(id, (b) => { fn(b); }, { by, action: 'lander-fallback', note: note || id, strict: false }).build; } catch (e) { if (e?.code === 'not_found') return null; throw e; }
    },
  };
}

/**
 * Record one attempt of the fallback on a build.
 *
 *   buildId   the build
 *   attempt   { reason, stage, ok, branch, at?, prNumber?, prUrl?, ci?, conflicts?, error? }
 *
 * Injectable (tests, and the lander's own tick): store (see makeStore), logFile (the pipeline log; false = no line),
 * now, by, repo.
 * → { ok, attempt, landerFallback, logged, why? }: ok false and nothing written when the build is unknown, the
 * attempt is not valid or the store did not keep the write. `logged` is whether the pipeline log took its line (the
 * log is a courtesy: a line that could not be written does not fail the record).
 */
export async function recordAttempt(buildId, attempt, { store, logFile, now = () => new Date().toISOString(), by = 'lander', repo, env = process.env } = {}) {
  const fail = (why) => ({ ok: false, attempt: null, landerFallback: null, logged: false, why });
  try {
    const id = str(buildId, 200);
    if (!id) return fail('no build id');
    const problems = attemptProblems(attempt);
    if (problems.length) return fail(`not an attempt: ${problems.join('; ')}`);
    store ??= await makeStore({ by, repo });
    const at = now();
    let made = null;
    const after = await store.update(id, (b) => { made = appendAttempt(b[FIELD], attempt, { at }); b[FIELD] = made.record; }, `${id}: fallback attempt (${attempt.stage}${attempt.ok ? '' : ' failed'})`);
    if (!after || !made) return fail(`no build ${id}`);
    const kept = readRecord(after);
    if (!kept.attempts.some((a) => a.n === made.attempt.n && a.at === made.attempt.at)) return fail(`the builds store did not keep ${FIELD} on ${id}`);
    const logged = logFile === false ? false : writeLogLine(logFile || pipelineLog(env), logEntry(id, made.attempt, { at }));
    return { ok: true, attempt: made.attempt, landerFallback: kept, logged };
  } catch (e) { return fail(`store write failed: ${str(e?.message || e, 300) || 'failed'}`); }
}

/** The recorded attempts of a build, oldest first ([] for a build that never fell back, or one that does not exist). */
export async function listAttempts(buildId, { store, by = 'lander', repo } = {}) {
  try {
    const id = str(buildId, 200);
    if (!id) return [];
    store ??= await makeStore({ by, repo });
    return readRecord(await store.read(id)).attempts;
  } catch { return []; }
}

/** The whole record of a build ({ attempts, lastAt, landed }), or null when there is no such build. */
export async function readFallback(buildId, { store, by = 'lander', repo } = {}) {
  try {
    const id = str(buildId, 200);
    if (!id) return null;
    store ??= await makeStore({ by, repo });
    const b = await store.read(id);
    return b ? readRecord(b) : null;
  } catch { return null; }
}
