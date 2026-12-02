/**
 * The lander's one seam to the builds store (the single source of truth, Postgres axf-data through
 * framework/cli/builds-store.mjs). The lander keeps no build state of its own: every status it sets is written here as
 * it changes, with `at` and `by`, and read back so a refused write is never silent.
 *
 * Fields the lander writes (Pipeline 2.0 contract; the builds@1 schema itself belongs to p2-status-core):
 *   build  mergeLine { position, waitingFor: { buildId, id, number, title } | null } (its place in the merge line; also
 *          kept as landing.mergeLine), landing.state (waiting-to-merge | merging | running-ci | landed | failed),
 *          status, statusAt, statusBy, statusLog[{ status, at, by, attempt?, why?, reset? }], failure, pr,
 *          attempt (while landing: the landing run's count, because the contract's attempt ceiling reads this field),
 *          landing { attempt (this landing run's failures: the lander's own count, whatever the dispatcher counted
 *                    before the build was complete), split, merged[pr], closed[pr], reruns { head, n } (infra re-dispatches), rules { head, ok, failing | error },
 *                    ciKick { head, at }, fullKick { head, at }, mainPull { head, at } (main pulled again before the
 *                    merge), green { head, at } (the head CI and the rules passed on), fixes { pr, n } (fix sessions
 *                    this PR has had), lastMerge { pr, sha, head, at, byHand?, ci? } }
 *          fixPrs[{ build, pr, branch, attempt, state, at }] on a build whose CI run was red (fix-pr@1: the fix goes
 *          out as its own PR off main); the fix build itself is made with create() and carries fixFor
 *   step   status, prNumber, statusAt, statusBy, statusLog[…]
 *          mergedAt, landed { pr, sha, mergedAt, ci, ciAt } with `landed` (done-means-merged@1 evidence); failedFrom with `failed`
 * applyChange() is pure; makeStore() binds it to the real store, memoryStore() to a list (tests, dry runs).
 */
import * as L from './lander-core.mjs';
import { normFixPrs } from '../../framework/core/fix-pr.mjs';

const LOG_MAX = 200;
const STEP_LOG_MAX = 50;
const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const clone = (v) => JSON.parse(JSON.stringify(v));

/**
 * One change to a build → { build, refused: [why] }. `ch` = { status, group, reset, attempt, failure (null clears), landing
 * (merged into), mergeLine (null clears), fixPrs (the whole list; null clears), fixOnBranch (null clears), pr, note, steps: [{ id, status, prNumber }] }. A backward move is refused (forward-only), the rest of
 * the change still applies.
 */
export function applyChange(build, ch = {}, { at = new Date().toISOString(), by = 'lander' } = {}) {
  const b = clone(build || {}); const refused = [];
  const log = (list, entry, max) => [...(Array.isArray(list) ? list : []), entry].slice(-max);
  // every status change has its own moment: two changes in one millisecond (or one tick of a test clock) would carry
  // the same statusAt, which the store's guard reads as "not stamped" and stamps over (the attempt with it)
  const stamp = b.statusAt && at <= b.statusAt ? new Date(Date.parse(b.statusAt) + 1).toISOString() : at;
  if (ch.status && ch.status !== b.status) {
    if (L.canMove(b.status, ch.status, { group: ch.group === true })) {
      // pipeline-2@1: a failed build records the status it failed in (failedFrom), so it keeps the one active place and
      // the watchdog and the table see where; it is dropped once the build leaves failed
      if (ch.status === 'failed') b.failedFrom = b.status; else delete b.failedFrom;
      b.status = ch.status; b.statusAt = stamp; b.statusBy = by;
      // a marked reset (a stopped build goes on, with its reason): the one move the contract lets out of `failed` at the attempt ceiling
      b.statusLog = log(b.statusLog, { status: ch.status, at: stamp, by, ...(ch.status === 'failed' ? { attempt: ch.landing?.attempt ?? ch.attempt ?? b.landing?.attempt ?? 0 } : {}), ...(ch.note ? { why: str(ch.note, 300) } : {}), ...(ch.reset === true && ch.note ? { reset: true } : {}) }, LOG_MAX);
      if (ch.status === 'landed') b.landedAt = at;
    } else refused.push(`${b.id}: ${b.status} → ${ch.status} goes back`);
  } else if (ch.status && ch.group === true && ch.status === b.status) {
    b.statusAt = stamp; b.statusBy = by; b.statusLog = log(b.statusLog, { status: ch.status, at: stamp, by, why: str(ch.note || 'next PR', 300) }, LOG_MAX);
  }
  if (ch.attempt !== undefined) b.attempt = Math.max(0, Number(ch.attempt) || 0);
  if (ch.failure !== undefined) { if (ch.failure) b.failure = clone(ch.failure); else delete b.failure; }
  if (ch.landing) b.landing = { ...(b.landing || {}), ...clone(ch.landing) };
  if (ch.pr !== undefined) b.pr = str(ch.pr, 200);
  // the build's place in the merge line (null: it left the line)
  // (on the build, and in the landing record, where pipeline-status@1 keeps it: the store keeps whichever its contract names)
  if (ch.mergeLine !== undefined) {
    if (ch.mergeLine) { b.mergeLine = clone(ch.mergeLine); b.landing = { ...(b.landing || {}), mergeLine: clone(ch.mergeLine) }; }
    else { delete b.mergeLine; if (b.landing) delete b.landing.mergeLine; }
  }
  // fix-pr@1: the build's fix PRs, oldest attempt first (the whole list is written)
  if (ch.fixPrs !== undefined) { const links = normFixPrs(ch.fixPrs); if (links.length) b.fixPrs = links; else delete b.fixPrs; }
  // a red run fixed on the build's own branch (branch-only files): why there is no fix PR for it
  if (ch.fixOnBranch !== undefined) { if (ch.fixOnBranch) b.fixOnBranch = clone(ch.fixOnBranch); else delete b.fixOnBranch; }
  if (ch.mergedAt) b.mergedAt = str(ch.mergedAt, 40);
  if (ch.landed) b.landed = { ...(b.landed || {}), ...clone(ch.landed) };
  if (ch.note) b.notes = log(b.notes, { text: str(ch.note, 2000), at, by }, 500);
  for (const sc of ch.steps || []) {
    const s = (b.steps || []).find((x) => x.id === sc.id);
    if (!s) { refused.push(`${b.id}: no step ${sc.id}`); continue; }
    if (sc.status && sc.status !== s.status) {
      if (!L.canMoveStep(s.status || 'pending', sc.status)) { refused.push(`${b.id}/${s.id}: ${s.status} → ${sc.status} goes back`); continue; }
    }
    const moved = sc.status && (sc.status !== s.status || (sc.prNumber && Number(sc.prNumber) !== Number(s.prNumber)));
    if (sc.status) s.status = sc.status;
    if (sc.prNumber !== undefined) s.prNumber = Number(sc.prNumber) || null;
    if (moved) { s.statusAt = at; s.statusBy = by; s.statusLog = log(s.statusLog, { status: s.status, at, by, ...(s.prNumber ? { prNumber: s.prNumber } : {}) }, STEP_LOG_MAX); }
  }
  // pipeline-status@1: the landing state every screen shows, beside the status it is worked out from
  const state = L.landingState(b);
  if (state && (b.landing || ch.status)) b.landing = { ...(b.landing || {}), state };
  b.updatedAt = at;
  return { build: b, refused };
}

/** Did the store keep what was written? → [what it dropped]. */
export function lost(after, ch) {
  const out = [];
  if (!after) return ['the build is gone'];
  if (ch.status && after.status !== ch.status) out.push(`status ${ch.status} (store has ${after.status})`);
  if (ch.attempt !== undefined && Number(after.attempt || 0) !== Number(ch.attempt)) out.push('attempt');
  for (const sc of ch.steps || []) {
    const s = (after.steps || []).find((x) => x.id === sc.id);
    if (sc.status && s?.status !== sc.status) out.push(`step ${sc.id} status ${sc.status}`);
    if (sc.prNumber && Number(s?.prNumber) !== Number(sc.prNumber)) out.push(`step ${sc.id} prNumber`);
  }
  return out;
}

/** An in-memory store over a list of builds (tests, --dry-run). */
export function memoryStore(builds = [], { by = 'lander', now = () => new Date().toISOString() } = {}) {
  const list = clone(builds);
  return {
    list,
    read: () => clone(list.filter((b) => !b.deleted)),
    write(id, ch) {
      const i = list.findIndex((b) => b.id === id);
      if (i < 0) return { ok: false, why: `no build ${id}`, refused: [] };
      const r = applyChange(list[i], ch, { at: now(), by });
      list[i] = r.build;
      return { ok: !r.refused.length, build: clone(r.build), refused: r.refused, why: r.refused.join('; ') };
    },
    /** A closed fix build leaves the board (archived), as the real store does it. */
    close(id, why = '') {
      const i = list.findIndex((b) => b.id === id);
      if (i < 0) return { ok: false, why: `no build ${id}` };
      list[i] = { ...list[i], archivedFrom: list[i].failedFrom || list[i].status, status: 'archived', statusAt: now(), statusBy: by, notes: [...(list[i].notes || []), { text: str(why, 2000), at: now(), by }] };
      return { ok: true, build: clone(list[i]) };
    },
    /** A new build record (the lander's fix builds). An id that is taken is refused: nothing is overwritten. */
    create(rec) {
      if (!rec?.id) return { ok: false, why: 'a build needs an id' };
      if (list.some((b) => b.id === rec.id)) return { ok: false, why: `${rec.id} is there already` };
      list.push(clone(rec));
      return { ok: true, build: clone(rec) };
    },
  };
}

/**
 * Does the builds store's normalizer keep the merge line of a Pipeline 2.0 build (`mergeLine`, or `landing.mergeLine`)? (builds@1 names every field it keeps;
 * a checkout whose contract does not name the merge line yet drops it.) `core` = framework/plan/builds-store-core.mjs.
 * → true | false; undefined when it can't be told (the lander then simply tries).
 */
export function keepsMergeLine(core) {
  try {
    const line = { position: 2, waitingFor: { buildId: 'other', id: 'other', number: '', title: 'Other' } };
    const probe = { id: 'merge-line-probe', title: 'probe', flow: 'pipeline-2', status: 'build-complete', steps: [], mergeLine: line, landing: { mergeLine: line } };
    const b = (core.normalizeStore({ builds: [probe] }).builds || []).find((x) => x.id === probe.id);
    return b ? !!L.storedLine(b) : undefined;
  } catch { return undefined; }
}

/**
 * The real builds store (framework/cli/builds-store.mjs: readStoreNow / withStore, one lock, every write journaled and
 * published live). A write the store does not keep (a schema without the lander@1 fields) comes back { ok: false, lost }.
 */
export async function makeStore({ by = 'lander', repo } = {}) {
  const base = repo ? new URL(`file://${repo.replace(/\/?$/, '/')}`) : new URL('../../', import.meta.url);
  const S = await import(new URL('framework/cli/builds-store.mjs', base).href);
  const find = (store, id) => (store?.builds || []).find((b) => b.id === id) || null;
  let keeps; let core = null; try { core = await import(new URL('framework/plan/builds-store-core.mjs', base).href); keeps = keepsMergeLine(core); } catch { keeps = undefined; }
  return {
    /** What the store's contract keeps of the lander's optional fields (undefined: not known, try). */
    keeps: { mergeLine: keeps },
    read: () => (S.readStoreNow().builds || []).filter((b) => !b.deleted),
    /**
     * A new build record (the lander's fix builds: fix-pr.mjs), through the store's own normaliser, journaled like
     * every write. An id that is taken is refused; a record the store does not keep whole (no `fixFor`) is said.
     */
    create(rec) {
      if (!rec?.id) return { ok: false, why: 'a build needs an id' };
      let taken = false;
      try {
        S.withStore((x) => {
          if ((x?.builds || []).some((b) => b.id === rec.id)) { taken = true; return x; }
          x.builds.push(core ? core.normBuild(clone(rec), { profile: S.currentProfile?.() }) : clone(rec));
          return x;
        }, { by, action: 'lander:fix-build', note: rec.id });
      } catch (e) { return { ok: false, why: `store write failed: ${str(e.message, 300)}` }; }
      if (taken) return { ok: false, why: `${rec.id} is there already` };
      const after = find(S.readStoreNow(), rec.id);
      if (!after) return { ok: false, why: `the builds store did not keep ${rec.id}` };
      if (rec.fixFor && !after.fixFor) return { ok: false, build: after, why: 'the builds store does not keep `fixFor` (its builds@1 contract does not name it)' };
      return { ok: true, build: after };
    },
    /**
     * A fix build that is closed (its one CI run was red: fix-pr.mjs) leaves the board: archived, with its reason, the
     * way a stopped hand build is. Its record, its PR number and its failure stay to read.
     */
    close(id, why = '') {
      try { const r = S.setFlowStatus(id, 'archived', { by, why: str(why, 300) || 'closed by the lander' }); return { ok: r?.ok !== false, build: find(S.readStoreNow(), id), why: str(r?.why, 300) }; }
      catch (e) { return { ok: false, why: `store write failed: ${str(e.message, 300)}` }; }
    },
    write(id, ch) {
      let refused = []; let missing = false;
      try {
        S.withStore((x) => {
          const i = (x?.builds || []).findIndex((b) => b.id === id); if (i < 0) { missing = true; return x; }
          const r = applyChange(x.builds[i], ch, { by }); refused = r.refused;
          x.builds[i] = r.build; // whole record: a cleared field (failure: null, failedFrom) must go, not linger
          return x;
        }, { by, action: 'lander', note: `${id}${ch.status ? ` → ${ch.status}` : ''}${ch.landing?.attempt ? ` (landing attempt ${ch.landing.attempt})` : ''}` });
      } catch (e) { return { ok: false, why: `store write failed: ${str(e.message, 300)}`, refused }; }
      if (missing) return { ok: false, why: `no build ${id}`, refused };
      const after = find(S.readStoreNow(), id);
      const gone = lost(after, ch);
      return { ok: !refused.length && !gone.length, build: after, refused, lost: gone, why: [...refused, ...(gone.length ? [`the builds store did not keep: ${gone.join(', ')}`] : [])].join('; ') };
    },
  };
}
