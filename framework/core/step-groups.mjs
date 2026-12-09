/**
 * step-groups@1 — which step groups of a build are in its PR, and whether the PR may land. Pure: no IO, no git, no
 * clock. The lander hook deploy/lander/hooks/step-groups.mjs (stage pre-land) reads the store and git and asks here.
 *
 * Brett, Dec 7 2026 (voice, the Tighten Up Watchdog review):
 *   rule 64  "build the missing gate check that holds a PR with unmerged step groups; the splitter's free-slot line
 *            moves here from 74"
 *
 * A step group is the unit of a build that is built and merged as one: the steps that share a `group` label, else the
 * steps that share a branch (one branch cannot be in two PRs), else the step by itself. A group is in the PR when
 * every step of it is finished and its work is in the PR's head. What decides, in order:
 *   1. the step is finished: `completed` or `in-pr` (a step still building may push more, whatever git says today)
 *   2. git, when the caller looked: `inHead[branch]` true / false = the branch's tip is (not) in the PR's head
 *   3. only when git was not asked: the store's label, `in-pr` with this PR's number
 * A label never overrules git (review, rule 1: real state, not labels): `in-pr` on a branch whose tip is not in the
 * head is unmerged.
 *
 * The hold (holdVerdict): a PR is held while any group that belongs in it is not merged into it.
 *   unfinished a step of the group is not finished (pending … building)             → holds
 *   failed     a step of the group failed                                           → holds
 *   waiting    finished, not in the PR                                              → holds, unless it lands later
 *   later      finished and planned into a later PR of the build (`later` step ids, or `laterPrs: true` when a size
 *              cap is in force): never holds, the next PR carries it
 *   merged     in this PR's head, or in a PR of the build that already merged       → fine
 *   skipped    every step of the group is skipped                                   → not counted
 *
 * The splitter's free-slot line (moved here from rule 74, FREE_SLOT_LINE): the splitter cuts a build into as many
 * step groups as there are free slots, and no two groups share a file. `slotLine()` says it for one build with the
 * numbers in force; `groupCount()` is the number. The emergency slot pool is rule 74's own and is not counted here.
 *
 * Spec twin: none (Android port on hold; the Kotlin twin is a deferred gap for framework/spec/PORTING.md).
 * Check: framework/spec/check-lander-hooks.mjs.
 */

export const SCHEMA = 'step-groups@1';
export const RULE = 64;

/** The splitter's free-slot line, as the rule says it. */
export const FREE_SLOT_LINE = 'The splitter cuts a build into as many step groups as there are free slots; no two groups share a file.';

/** Step statuses that mean the step's own work is over. */
export const DONE_STATUSES = Object.freeze(['completed', 'in-pr']);
export const GROUP_STATES = Object.freeze(['merged', 'later', 'waiting', 'unfinished', 'failed', 'skipped']);
/** The states that hold the PR. */
export const HOLDING = Object.freeze(['waiting', 'unfinished', 'failed']);

const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => { const x = Number(String(v ?? '').replace(/^#/, '')); return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0; };
const list = (v) => (Array.isArray(v) ? v : []);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One step, as this module reads it. */
export function normStep(s = {}) {
  const o = s && typeof s === 'object' ? s : {};
  return {
    id: str(o.id, 80), status: str(o.status, 40), group: str(o.group, 80), branch: str(o.branch, 200),
    pr: num(o.prNumber ?? o.pr), skip: o.skip === true, files: list(o.files).map((f) => str(f, 300)).filter(Boolean),
  };
}

/**
 * A build's step groups, in step order: [{ key, by, branch, steps: [normStep] }]. `by` says what joined the steps:
 * 'group' (the label), 'branch' or 'step'.
 */
export function stepGroups(build) {
  const groups = [];
  for (const raw of list(build?.steps)) {
    const s = normStep(raw);
    if (!s.id) continue;
    const by = s.group ? 'group' : s.branch ? 'branch' : 'step';
    const key = `${by}:${s.group || s.branch || s.id}`;
    const g = groups.find((x) => x.key === key);
    if (g) { g.steps.push(s); if (!g.branches.includes(s.branch) && s.branch) g.branches.push(s.branch); } else groups.push({ key, by, name: s.group || '', branches: s.branch ? [s.branch] : [], steps: [s] });
  }
  return groups;
}

/** The build's PR number in flight: the `pr` asked for, else the build's own. */
export const prOf = (build, pr) => num(pr) || num(build?.pr) || num(build?.landing?.pr);

/**
 * Where one group stands against PR `pr`. → { state, why, steps: [id], open: [id] } (`open` = the steps that keep it
 * from being merged).
 *   inHead    { [branch]: true | false }   git: is the branch's tip in the PR's head (absent = not asked)
 *   mergedPrs [n]                          PRs of the build that already merged into main
 *   later     [stepId]                     steps planned into a later PR of the build
 *   laterPrs  boolean                      a size cap is in force: finished steps outside this PR land in a later one
 */
export function groupState(group, { pr = 0, inHead = {}, mergedPrs = [], later = [], laterPrs = false } = {}) {
  const steps = list(group?.steps); const ids = steps.map((s) => s.id);
  const live = steps.filter((s) => !s.skip);
  if (!live.length) return { state: 'skipped', why: 'every step is skipped', steps: ids, open: [] };
  const failed = live.filter((s) => s.status === 'failed');
  if (failed.length) return { state: 'failed', why: `${failed.map((s) => s.id).join(', ')} failed`, steps: ids, open: failed.map((s) => s.id) };
  const unfinished = live.filter((s) => !DONE_STATUSES.includes(s.status));
  if (unfinished.length) return { state: 'unfinished', why: unfinished.map((s) => `${s.id} is ${s.status || 'not started'}`).join(', '), steps: ids, open: unfinished.map((s) => s.id) };
  const landedBefore = new Set(list(mergedPrs).map(num).filter(Boolean)); landedBefore.delete(num(pr));
  const out = [];
  for (const s of live) {
    if (s.status === 'in-pr' && s.pr && landedBefore.has(s.pr)) continue; // on main already, by an earlier PR of the build
    const seen = s.branch && Object.hasOwn(inHead || {}, s.branch) ? inHead[s.branch] : null;
    if (seen === true) continue;
    if (seen === false) { out.push({ s, why: s.status === 'in-pr' ? `${s.id} says in-pr but its branch is not in the PR's head` : `${s.id} is finished and not in the PR's head` }); continue; }
    if (s.status === 'in-pr' && s.pr && s.pr === num(pr)) continue; // git not asked: the store's label stands
    out.push({ s, why: `${s.id} is finished and not in the PR` });
  }
  if (!out.length) return { state: 'merged', why: '', steps: ids, open: [] };
  const planned = new Set(list(later).map((x) => str(x, 80)));
  if (out.every(({ s }) => planned.has(s.id) || (laterPrs && inHead?.[s.branch] !== true && s.pr !== num(pr)))) {
    return { state: 'later', why: 'lands in a later PR of the build', steps: ids, open: out.map(({ s }) => s.id) };
  }
  return { state: 'waiting', why: out.map((x) => x.why).join(', '), steps: ids, open: out.map(({ s }) => s.id) };
}

/**
 * The gate check: may PR `pr` of `build` land? → { schema, rule, build, pr, hold, reason, total, merged, unmerged:
 * [{ key, state, steps, open, why }], groups: [{ key, by, state, steps, open, why }] }. `hold` true = the lander
 * holds the PR and says `reason`. A build with no steps (a hand build's own PR) is never held.
 */
export function holdVerdict({ build, pr = 0, inHead = {}, mergedPrs, later = [], laterPrs = false } = {}) {
  const n = prOf(build, pr);
  const done = mergedPrs ?? list(build?.landing?.merged);
  const groups = stepGroups(build).map((g) => ({ key: g.key, by: g.by, branches: g.branches, ...groupState(g, { pr: n, inHead, mergedPrs: done, later, laterPrs }) }));
  const counted = groups.filter((g) => g.state !== 'skipped');
  const unmerged = counted.filter((g) => HOLDING.includes(g.state));
  const merged = counted.filter((g) => g.state === 'merged').length;
  const hold = unmerged.length > 0;
  const steps = unmerged.flatMap((g) => g.open);
  const shown = steps.slice(0, 12).join(', ') + (steps.length > 12 ? ` and ${steps.length - 12} more` : '');
  const by = (state) => unmerged.filter((g) => g.state === state).length;
  const parts = [by('unfinished') && `${by('unfinished')} not finished`, by('failed') && `${by('failed')} failed`, by('waiting') && `${by('waiting')} finished and not in the PR`].filter(Boolean);
  const reason = hold
    ? `${plural(unmerged.length, 'step group')} of ${counted.length} ${unmerged.length === 1 ? 'is' : 'are'} not merged into ${n ? `PR #${n}` : 'the PR'} (${parts.join(', ')}): ${shown}`
    : '';
  return { schema: SCHEMA, rule: RULE, build: str(build?.id, 120), pr: n, hold, reason, total: counted.length, merged, unmerged: unmerged.map(({ key, state, steps: s, open, why }) => ({ key, state, steps: s, open, why })), groups };
}

/** How many step groups the splitter cuts `steps` steps into with `freeSlots` free slots: one per slot, never more groups than steps, at least one. */
export function groupCount(steps, freeSlots) {
  const n = Math.max(0, Math.floor(Number(steps) || 0)); const f = Math.max(0, Math.floor(Number(freeSlots) || 0));
  return n ? Math.max(1, Math.min(n, f || 1)) : 0;
}

/**
 * The free-slot line for one build, with the numbers in force. `freeSlots` null / absent = not known (the rule's own
 * line only). → { line, rule, groups, steps, freeSlots }
 */
export function slotLine({ build, freeSlots = null } = {}) {
  const groups = stepGroups(build).filter((g) => g.steps.some((s) => !s.skip));
  const unsent = groups.filter((g) => g.steps.some((s) => !s.skip && ['', 'pending', 'pulling-main', 'ready'].includes(s.status))).length;
  const known = freeSlots != null && Number.isFinite(Number(freeSlots));
  const free = known ? Math.max(0, Math.floor(Number(freeSlots))) : null;
  const now = !known ? '' : !unsent ? ` ${plural(free, 'slot')} free, no step group waits for one.` : free ? ` ${plural(free, 'slot')} free: ${plural(Math.min(free, unsent), 'step group')} of the ${unsent} waiting can go out now.` : ` No slot is free: ${plural(unsent, 'step group')} wait${unsent === 1 ? 's' : ''} for one.`;
  return { rule: FREE_SLOT_LINE, line: `${FREE_SLOT_LINE}${now}`, groups: groups.length, waiting: unsent, freeSlots: free, cut: known ? groupCount(groups.length, free) : null };
}

/**
 * Do any two groups share a file (one path equal to, or inside, the other)? The second half of the free-slot line.
 * → [{ a, b, file }] (empty = none share).
 */
export function sharedFiles(build) {
  const norm = (p) => str(p, 300).replace(/\*.*$/, '').replace(/\/+$/, '');
  const groups = stepGroups(build).map((g) => ({ key: g.key, files: [...new Set(g.steps.filter((s) => !s.skip).flatMap((s) => s.files).map(norm).filter(Boolean))] }));
  const out = [];
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const hit = groups[i].files.find((x) => groups[j].files.some((y) => x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)));
    if (hit) out.push({ a: groups[i].key, b: groups[j].key, file: hit });
  }
  return out;
}
