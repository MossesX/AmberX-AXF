/**
 * builds-reconcile-core — match GitHub work (open and merged PRs, claude/* branches) to builds in the store, pure and
 * IO-free (framework/cli/builds-reconcile.mjs does the GitHub and git reads and the store write).
 *
 * Brett, Nov 3 2026 (orch-live-sync): builds finished on a branch showed "pending, 0 steps" because nobody linked the
 * branch or PR to the build. The reconciler runs at every session start and on a timer, and:
 *   - links a build to its branch and PR when they are blank (one clear match only);
 *   - ticks the steps a PR names for that build (title, body lines, commit subjects: "token-control s4-s14");
 *   - marks a build's PR merged (mergedAt), so `built` turns `complete`;
 *   - lists what it can't place: open PRs and recent claude/* branches that match no build (orphans), and matches it
 *     wasn't sure of (suggestions), for the report and the systems check banner item.
 *
 * Match strength (highest wins; a tie between builds is ambiguous and only suggested):
 *   100  the build's branch or PR field names it
 *    90  branch name (after its prefix) is the build id                     claude/theme-editor ↔ theme-editor
 *    70  branch name starts with the build id + "-"                         claude/token-control-opus ↔ token-control
 *    60  PR title/body names the build id as a word (ids of 6+ characters with a hyphen only, so common words never match)
 */

const str = (v) => (typeof v === 'string' ? v : '');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Lines that talk about steps still to do: their step ids are never ticked. */
const NOT_DONE = /\b(left|todo|to do|remaining|next|pending|not done|later|queued|waits?|waiting|parked|open steps?|still to|planned|plan)\b/i;
/** A PR body line only counts when it says the work is done (a plan PR lists every step without saying so). */
const DONE = /\b(done|built|complete|completed|finished|landed|shipped|ticked)\b|✓|✅|\[x\]/i;

export const prRef = (n) => `#${n}`;
/** A PR field ("#245", "245", a URL) → its number, else 0. */
export function prNumber(v) { const m = /^#?(\d+)$/.exec(str(v).trim()) || /\/pull\/(\d+)/.exec(str(v)); return m ? Number(m[1]) : 0; }
const tail = (branch) => str(branch).replace(/^.*\//, '');
const idWord = (id) => id.length >= 6 && id.includes('-');
const mentions = (text, id) => new RegExp(`(^|[^A-Za-z0-9-])${esc(id)}([^A-Za-z0-9-]|$)`).test(str(text));

/** How strongly a PR or branch belongs to a build (0 = not at all). */
export function score(b, { branch = '', number = 0, title = '', body = '' } = {}) {
  if ((b.branch && b.branch === branch) || (number && prNumber(b.pr) === number)) return 100;
  const t = tail(branch);
  if (t && t === b.id) return 90;
  if (t && t.startsWith(`${b.id}-`)) return 70;
  if (idWord(b.id) && (mentions(title, b.id) || mentions(body, b.id))) return 60;
  return 0;
}

/** Best builds for one PR/branch: [{ build, score }] (all at the top score), [] when none. */
export function matchesFor(builds, ref) {
  let best = 0; let out = [];
  for (const b of builds) {
    const s = score(b, ref);
    if (!s) continue;
    if (s > best) { best = s; out = [{ build: b, score: s }]; } else if (s === best) out.push({ build: b, score: s });
  }
  return out;
}

/**
 * Step ids a text says are done for build `b`: "s4-s14", "s1–s3", "s2, s5", "s7". Only lines that name the build (or
 * every line when `anyLine`, i.e. the PR's branch is the build's own) and don't talk about work still to do.
 */
export function stepRefs(b, lines, { anyLine = false, needDone = false } = {}) {
  const ids = new Set(b.steps.map((s) => s.id));
  const order = b.steps.map((s) => s.id);
  const out = new Set();
  for (const raw of lines) {
    const line = str(raw);
    if (!line.trim() || NOT_DONE.test(line) || (needDone && !DONE.test(line))) continue;
    if (!anyLine && !mentions(line, b.id)) continue;
    const re = /\bs(\d{1,3})(?:\s*(?:-|–|—|to|\.\.)\s*s?(\d{1,3}))?\b/g;
    let m;
    while ((m = re.exec(line))) {
      const a = Number(m[1]); const z = m[2] ? Number(m[2]) : a;
      if (z < a || z - a > 60) continue;
      for (let n = a; n <= z; n += 1) if (ids.has(`s${n}`)) out.add(`s${n}`);
    }
  }
  return order.filter((id) => out.has(id));
}

/**
 * Plan the changes. builds: store records (live ones); prs: [{ number, branch, title, body, state: 'open'|'merged'|
 * 'closed', mergedAt, updatedAt, commits: [subject] }]; branches: [{ name, ahead, updatedAt, pr }] (claude/* with
 * commits ahead of main). Returns { changes: [{ id, set: {branch?, pr?, mergedAt?}, steps: [ids], stepNotes: {id: note},
 * why: [..] }], suggestions: [...], orphans: { prs: [...], branches: [...] } }.
 */
export function plan(builds, prs, branches = [], { now = new Date().toISOString(), orphanDays = 30 } = {}) {
  const live = builds.filter((b) => !b.deleted && b.status !== 'archived');
  const changes = new Map();
  const change = (b) => { if (!changes.has(b.id)) changes.set(b.id, { id: b.id, set: {}, steps: [], stepNotes: {}, why: [] }); return changes.get(b.id); };
  const suggestions = [];
  const orphanPrs = [];
  const linked = new Set();
  // newest first, so the latest PR of a build is the one its fields point at
  const sorted = [...prs].sort((x, y) => (str(y.updatedAt) > str(x.updatedAt) ? 1 : -1));
  for (const pr of sorted) {
    if (pr.state === 'closed') continue; // closed without merging: not work that landed or is landing
    const ms = matchesFor(live, pr);
    if (!ms.length) { if (pr.state === 'open') orphanPrs.push({ number: pr.number, branch: pr.branch, title: pr.title }); continue; }
    const strong = ms.filter((m) => m.score >= 90);
    const take = strong.length ? strong : ms.length === 1 ? ms : [];
    if (!take.length) { if (pr.state === 'open') suggestions.push({ pr: pr.number, branch: pr.branch, builds: ms.map((m) => m.build.id), why: `PR #${pr.number} names several builds; not linked` }); continue; }
    for (const { build: b, score: s } of take) {
      linked.add(pr.branch);
      const c = change(b);
      // title and commit subjects name finished work; body lines only when they say so
      const refs = [...new Set([...stepRefs(b, [pr.title, ...(pr.commits ?? [])], { anyLine: s >= 90 }), ...stepRefs(b, str(pr.body).split('\n'), { anyLine: s >= 90, needDone: true })])];
      // blank fields are filled from the branch name or the build's own field, or a PR that names this build's steps;
      // a PR that only mentions the id is a suggestion
      const sure = s >= 70 || refs.length > 0;
      if (!sure) { if (pr.state === 'open') suggestions.push({ build: b.id, pr: pr.number, why: `PR #${pr.number} mentions ${b.id}; not linked (check it)` }); continue; }
      if (!b.branch && !c.set.branch) { c.set.branch = pr.branch; c.why.push(`branch ${pr.branch} (PR #${pr.number})`); }
      if (!b.pr && !c.set.pr) { c.set.pr = prRef(pr.number); c.why.push(`PR #${pr.number}`); }
      const own = prNumber(c.set.pr || b.pr) === pr.number;
      if (own && pr.state === 'merged' && !b.mergedAt) { c.set.mergedAt = pr.mergedAt || now; c.why.push(`PR #${pr.number} merged`); }
      for (const id of refs) {
        const st = b.steps.find((x) => x.id === id);
        if (st && !st.done && !c.steps.includes(id)) { c.steps.push(id); c.stepNotes[id] = `PR #${pr.number} (${pr.branch})`; }
      }
      if (refs.length) c.why.push(`PR #${pr.number} names ${refs.join(', ')} done`);
      if (pr.state === 'merged' && own) {
        const open = b.steps.filter((x) => !x.done && !x.skip && !c.steps.includes(x.id));
        if (open.length) suggestions.push({ build: b.id, pr: pr.number, why: `PR #${pr.number} merged but ${open.length} step(s) are open (${open.map((x) => x.id).join(', ')}): tick what it built` });
      }
    }
  }
  const cutoff = new Date(Date.parse(now) - orphanDays * 86400000).toISOString();
  const orphanBranches = [];
  for (const br of branches) {
    if (linked.has(br.name) || !(br.ahead > 0) || str(br.updatedAt) < cutoff) continue;
    const ms = matchesFor(live, { branch: br.name });
    if (ms.length === 1 && ms[0].score >= 70) {
      const b = ms[0].build; const c = change(b);
      if (!b.branch && !c.set.branch) { c.set.branch = br.name; c.why.push(`branch ${br.name} (no PR yet)`); }
      if (!b.pr && !br.pr) suggestions.push({ build: b.id, branch: br.name, why: `branch ${br.name} has ${br.ahead} commit(s) and no PR` });
      continue;
    }
    if (!br.pr) orphanBranches.push({ branch: br.name, ahead: br.ahead, updatedAt: br.updatedAt });
  }
  const list = [...changes.values()].filter((c) => Object.keys(c.set).length || c.steps.length);
  return { changes: list, suggestions, orphans: { prs: orphanPrs, branches: orphanBranches } };
}

/**
 * Running means something is running it (Brett, Nov 4 2026: the banner said 21 going while one build ran). A `running`
 * build whose id no live process names (`alive`: agent-slots holders, axf-<id> tmux sessions, build-log entries with a
 * fresh heartbeat) and that nobody touched in `graceMin` minutes is settled: PR merged -> complete; every step done ->
 * built (PR open) or complete; else -> pending, i.e. paused with its worktree kept (a tick or a relaunch makes it
 * running again). `alive` null = processes can't be seen from here, so nothing is touched. Zero tokens.
 */
export function idlePlan(builds, alive, { now = new Date().toISOString(), graceMin = 20, skip = [] } = {}) {
  if (!alive) return [];
  const t = Date.parse(now);
  const out = [];
  for (const b of builds) {
    // plan epics take their status from the plan (builds-store-core syncs it), so they are left to it
    if (b.deleted || b.status !== 'running' || skip.includes(b.id) || b.kind === 'epic' || str(b.planRef)) continue;
    const change = (status, why) => out.push({ id: b.id, set: { status }, steps: [], stepNotes: {}, why: [why] });
    if (str(b.mergedAt)) { change('landed', `PR ${prNumber(b.pr) ? prRef(prNumber(b.pr)) : b.pr} merged: landed (complete once verified)`); continue; }
    if (alive.has(b.id)) continue;
    const touched = Date.parse(str(b.updatedAt));
    if (Number.isFinite(touched) && t - touched < graceMin * 60000) continue;
    const steps = (b.steps ?? []).filter((x) => !x.skip);
    if (steps.length && steps.every((x) => x.done)) change('landing', 'no live process and every step done: the auto-lander lands it');
    else change('pending', 'paused: no live session or process runs it (worktree kept); was running');
  }
  return out;
}

/**
 * Build ids a live process works on. `sessions` = tmux session names (`axf-<id>--<agent>`, `axf-<id>`), `slots` =
 * agent-slots running entries ({ name }), `changes` = build-log entries ({ state, lastSeenAt, buildRef, branch }).
 */
export function aliveIds({ sessions = [], slots = [], changes = [], now = new Date().toISOString(), heartbeatMin = 15 } = {}) {
  const ids = new Set();
  for (const n of sessions) { const id = str(n).replace(/^axf-/, '').split('--')[0]; if (id) ids.add(id); }
  for (const r of slots) if (str(r?.name)) ids.add(r.name);
  const t = Date.parse(now);
  for (const e of changes) {
    if (!e || (e.status ?? e.state) !== 'running' || e.result) continue;
    const seen = Date.parse(str(e.lastSeenAt) || str(e.updatedAt));
    if (!Number.isFinite(seen) || t - seen > heartbeatMin * 60000) continue;
    if (str(e.buildRef?.id)) ids.add(e.buildRef.id);
    if (str(e.branch)) ids.add(tail(e.branch));
  }
  return ids;
}

// ------------------------------------------------------------------ build status follows its PRs (Pipeline 2.0)

/** GitHub's check rollup on a commit ('SUCCESS', 'PENDING', 'FAILURE'…) → success | running | failure | none. */
export function ciWord(state) {
  const s = str(state).toUpperCase();
  return s === 'SUCCESS' ? 'success' : s === 'PENDING' || s === 'EXPECTED' ? 'running' : s === 'FAILURE' || s === 'ERROR' ? 'failure' : 'none';
}
/** The best word of several CI readings: green anywhere is green, then running, then red. */
export function ciBest(words) {
  const w = (words ?? []).filter(Boolean);
  return w.includes('success') ? 'success' : w.includes('running') ? 'running' : w.includes('failure') ? 'failure' : 'none';
}

/** Landing phases of the Pipeline 2.0 flow: from build-complete on, every step's work is on the build's branch. */
const P2_LANDING = ['build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main'];
/** States of a merge-after-fix whose smoke test on main still has the word (the lander's, never settled here). */
const SMOKE_OWED = ['merging', 'smoke-running', 'smoke-failed', 'reverted', 'handed'];
const nums = (v) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);

/**
 * Build status follows its PRs (Brett, Dec 4 2026: builds stayed active after their PRs merged). The lander lands a
 * build only in a tick that works on it; a build it does not work on (main held, lander paused or busy, the build
 * stopped at the back of the line, a PR merged by hand before the landing run started) kept its landing status, the
 * one active place and its expected-state entry although all of its work was on main. This rule reads the same facts
 * the lander's `landed` write records and says which Pipeline 2.0 builds are landed by them. Pure.
 *
 * A build's PRs: the PR of every step that lands (`in-pr`, prNumber: one PR, or 2 or 3 parts), or, when no step is in
 * a PR yet and the build is built (build-complete or later), the build's own PR. A part still waiting for its PR means
 * not every PR is out yet: nothing is decided.
 *   every PR merged, CI green on the last merge     → land: the evidence of the `landed` write
 *   every PR merged, CI not green on the last merge → open (ci): not landed until it is green (the lander's hand-merge rule)
 *   a PR closed without merging                     → open (closed): the build stays open
 *   a PR open, or one GitHub's list does not show   → nothing
 * CI on a merge is green when the lander recorded it so (its own merge, or a hand merge it read green), or GitHub's
 * rollup is green on the merge commit or the merged head, or main is green on a commit made after the merge
 * (`mainCi: { state, at }`: the merge is in it).
 *
 * builds: store records · prs: [{ number, state, mergedAt, mergeSha, ci }] · → { land: [{ id, from, prs, byHand,
 * mergedAt, landed: { pr, sha, mergedAt, ci, ciAt }, why }], open: [{ id, kind: 'closed'|'ci'|'evidence', pr, why }] }
 */
export function mergedPlan(builds, prs, { mainCi = null, now = new Date().toISOString() } = {}) {
  const byNum = new Map((prs ?? []).map((p) => [Number(p.number), p]));
  const land = []; const open = [];
  for (const b of builds ?? []) {
    if (!b || b.deleted || b.flow !== 'pipeline-2') continue;
    const at = b.status === 'failed' ? str(b.failedFrom) || str(b.failure?.status) : str(b.status);
    if (!P2_LANDING.includes(at)) continue; // not built yet, parked, landed, or handed to its fix build
    const af = b.landing?.afterFix;
    if (af && SMOKE_OWED.includes(str(af.state))) continue;
    const steps = (b.steps ?? []).filter((s) => s && !s.skip && !s.removed);
    if (!steps.length) continue;
    const inPr = steps.filter((s) => s.status === 'in-pr' && Number(s.prNumber) > 0);
    let own = [];
    if (inPr.length === steps.length) own = [...new Set(inPr.map((s) => Number(s.prNumber)))];
    else if (!inPr.length && steps.every((s) => s.done || s.status === 'completed') && prNumber(b.pr)) own = [prNumber(b.pr)];
    if (!own.length) continue;
    const recorded = new Set(nums(b.landing?.merged));
    const stateOf = (n) => (byNum.get(n)?.state === 'merged' || (recorded.has(n) && byNum.get(n)?.state !== 'open') ? 'merged' : byNum.get(n)?.state ?? '');
    const closed = own.find((n) => stateOf(n) === 'closed');
    if (closed) { open.push({ id: b.id, kind: 'closed', pr: closed, why: `PR #${closed} was closed without merging: the build stays open` }); continue; }
    if (!own.every((n) => stateOf(n) === 'merged')) continue;
    // the last merge carries the evidence: the lander's record of it when it has one, else what GitHub shows
    const lm = b.landing?.lastMerge;
    const whenOf = (n) => (lm && Number(lm.pr) === n ? str(lm.at) : '') || str(byNum.get(n)?.mergedAt);
    const last = [...own].sort((x, y) => (whenOf(x) > whenOf(y) ? 1 : whenOf(x) < whenOf(y) ? -1 : x - y)).at(-1);
    const m = lm && Number(lm.pr) === last && str(lm.sha) ? lm : null;
    const g = byNum.get(last);
    const sha = str(m?.sha) || str(g?.mergeSha);
    const mergedAt = str(m?.at) || str(g?.mergedAt) || now;
    const byHand = m ? m.byHand === true : true; // no record of the lander's own merge: somebody else merged it
    const names = own.map(prRef).join(', ');
    if (!sha) { open.push({ id: b.id, kind: 'evidence', pr: last, why: `${names} merged, but the merge commit of PR #${last} is not known yet: read again on the next run` }); continue; }
    const mainGreen = mainCi && ciWord(mainCi.state) === 'success' && str(mainCi.at) >= mergedAt;
    const ci = m && !byHand ? 'success' : ciBest([str(m?.ci), str(g?.ci), mainGreen ? 'success' : '']);
    if (ci !== 'success') {
      open.push({ id: b.id, kind: 'ci', pr: last, why: `${names} merged, but CI on the merge of PR #${last} (${sha.slice(0, 9)}) is ${ci === 'failure' ? 'red' : ci === 'running' ? 'still running' : 'not there'}: not landed until it is green there, or on main with it in` });
      continue;
    }
    land.push({
      id: b.id, from: b.status, prs: own, byHand, mergedAt,
      landed: { pr: last, sha, mergedAt, ci: 'success', ciAt: mergedAt },
      why: `${own.length === 1 ? `PR ${names}` : `all ${own.length} PRs (${names})`} merged${byHand ? ' (by hand)' : ''}, CI green on the merge: landed`,
    });
  }
  return { land, open };
}
