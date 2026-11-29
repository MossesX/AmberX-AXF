/**
 * Landing fallback, part two: the fresh PR (lander@1). When the regular path could not land a finished build, the
 * lander combines the step branches on land/<build> (lander-fallback-combine.mjs) and this module lands that branch:
 *   1. push    land/<build> goes to origin with --force-with-lease pinned to what origin holds right now (the branch
 *              is the fallback's own). A branch on origin that already holds the very same tree is kept as it is, so
 *              the CI run and any skip decision on that head still count on the next attempt.
 *   2. PR      the open PR of the branch is reused, else a new one is opened against main.
 *   3. CI      green on the head already: nothing runs. Otherwise the CI skip gate is asked (ci-skip.mjs, imported,
 *              never decided here); when it does not let the head through, CI runs once: the workflow is started only
 *              when no run exists on the head, then waited for. A red run is never re-run. Red is put to the gate once
 *              more (the last-step rule reads a finished run).
 *   4. merge   only when CI passed or the gate let the head through, pinned to that head, and never while main is
 *              held (main-hold@1). After a merge without CI the hold starts and the skip record is closed.
 *
 * GitHub goes through the lander's own client (git.mjs makeGitHub), CI is read with the lander's own reading
 * (lander-core.mjs ciOf / lightOnly). Nothing here writes the builds store: the caller records the attempt from what
 * comes back.
 *
 * → { ok, prNumber, prUrl, ci: 'passed' | 'skipped' | 'failed' | '', merged, error?, head, mergeSha, pushed,
 *     reused, ciSkip, skipRecord, holdStarted, actions }
 *   ci ''        CI was never reached (push rejected, no PR, main held before the start)
 *   ciSkip       '' | 'ci-skip' (merged without CI) | 'ci-skip-ask' (a rule matches and a person has not answered:
 *                call again once they have)
 *   actions      what was done, in order, one line each (for the attempt log)
 * It never throws.
 */
import { existsSync } from 'node:fs';
import * as L from './lander-core.mjs';
import { makeGit, makeGitHub } from './git.mjs';
import { ASK_STATE, SKIP_STATE, defaultHold, makeCiSkip } from './ci-skip.mjs';

const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const tail = (r, n = 200) => (r.err || r.out || 'failed').slice(-n);
const BUILD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const SHA = /^[0-9a-f]{40,64}$/;

/** The branch the fallback lands a build through (the one lander-fallback-combine.mjs cuts). */
export const landBranch = (buildId) => `land/${buildId}`;

/**
 * Land a combined branch through a PR of its own.
 *
 *   buildId   the build
 *   branch    the branch to land (default land/<buildId>)
 *   worktree  the checkout whose HEAD is the combined branch (what lander-fallback-combine.mjs hands back)
 *   title     the PR title (default "Land <buildId> (lander fallback)")
 *   build     the build record, when the caller has it: its steps are what the CI skip gate reads
 *
 * Injectable (tests, and the lander's own tick): s (the lander's settings), cfg (its config), git, gh, ciSkip (null =
 * no gate), hold, sleep, now, pollMs, log.
 */
export async function landViaFreshPr(args = {}) {
  const out = { ok: false, prNumber: 0, prUrl: '', ci: '', merged: false, head: '', mergeSha: '', pushed: false, reused: false, ciSkip: '', skipRecord: '', holdStarted: null, actions: [] };
  try { return await land(args, out); } catch (e) { return { ...out, ok: false, merged: out.merged, error: str(e?.message || e, 400) || 'failed' }; }
}

async function land({ buildId, branch, worktree, title, build, s, cfg, git, gh, ciSkip, hold, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => new Date().toISOString(), pollMs = 30000, log = () => {} }, out) {
  const fail = (error) => ({ ...out, ok: false, error });
  const act = (text) => { out.actions.push(text); log(`${buildId}: ${text}`); };

  if (!buildId || !BUILD_ID.test(String(buildId))) return fail('no valid build id');
  branch = str(branch || landBranch(buildId), 200);
  if (!BRANCH.test(branch) || branch.includes('..')) return fail(`not a branch name: ${branch}`);
  if (!worktree || !existsSync(worktree)) return fail('no worktree to push from');

  if (!s || !cfg) { const run = await import('./run.mjs'); s ??= run.settings(); cfg ??= run.readConfig(s); }
  cfg = L.normConfig(cfg);
  if (branch === s.base) return fail(`${branch} is the base branch: the fallback never pushes it`);
  git ??= makeGit(worktree);
  gh ??= makeGitHub(s);
  if (ciSkip === undefined) ciSkip = makeCiSkip({ s, log });
  hold ??= defaultHold(s, { log });
  const b = { ...(build && typeof build === 'object' ? build : {}), id: buildId };
  const steps = L.landSteps(b);

  // the main hold: while main is not green nothing merges, so nothing is pushed or run for a merge that cannot happen
  const held = async () => { const a = await hold.blocksLanding(buildId); return a?.held ? str(a.why, 300) || 'main is not green' : ''; };
  let why = await held();
  if (why) return fail(`main is held (${why}): nothing lands until it is green again`);

  // ---- 1. push
  const local = git(['rev-parse', '-q', '--verify', 'HEAD^{commit}'], { cwd: worktree }).out;
  if (!SHA.test(local)) return fail('the worktree has no commit to push');
  const ls = git(['ls-remote', s.remote, `refs/heads/${branch}`], { cwd: worktree, timeout: 90000 });
  if (ls.code) return fail(`${branch} could not be read on ${s.remote}: ${tail(ls)}`);
  const remote = ls.out.split(/\s+/)[0] || '';
  let head = local;
  if (remote && remote !== local) {
    const f = git(['fetch', '-q', s.remote, `+refs/heads/${branch}:refs/remotes/${s.remote}/${branch}`], { cwd: worktree, timeout: 180000 });
    const tree = (ref) => git(['rev-parse', '-q', '--verify', `${ref}^{tree}`], { cwd: worktree }).out;
    if (!f.code && tree(remote) && tree(remote) === tree(local)) { head = remote; act(`${branch} on ${s.remote} already holds this code (${remote.slice(0, 9)}): kept as it is`); }
  }
  if (head === local && remote !== local) {
    const p = git(['push', `--force-with-lease=refs/heads/${branch}:${remote}`, s.remote, `${local}:refs/heads/${branch}`], { cwd: worktree, timeout: 180000 });
    if (p.code) return fail(`push of ${branch} was rejected: ${tail(p, 300)}`);
    out.pushed = true;
    act(`pushed ${branch} (${local.slice(0, 9)})`);
  }
  // the remote-tracking ref the gate's diff reads (a push updates it; a kept or unchanged branch is fetched)
  if (!out.pushed && head === local) git(['fetch', '-q', s.remote, `+refs/heads/${branch}:refs/remotes/${s.remote}/${branch}`], { cwd: worktree, timeout: 180000 });
  out.head = head;

  // ---- 2. the PR
  let pr = null;
  try {
    const open = await gh('GET', `/repos/${s.slug}/pulls?state=open&head=${encodeURIComponent(`${s.slug.split('/')[0]}:${branch}`)}`);
    pr = Array.isArray(open) ? open.find((p) => p && p.state !== 'closed' && (!p.base?.ref || p.base.ref === s.base)) || null : null;
    if (pr) { out.reused = true; act(`PR #${pr.number} of ${branch} is open: reused`); } else {
      const body = [`Build \`${buildId}\`: the regular landing did not go through, so the lander combined the build's step branches on \`${branch}\` and lands them through this PR (landing fallback, deploy/lander/lander-fallback-pr.mjs). CI runs once and the lander merges by itself.`, '', ...steps.map((x) => `- ${x.id}: ${str(x.title || x.text, 120)}`)].join('\n').trim();
      pr = await gh('POST', `/repos/${s.slug}/pulls`, { title: str(title, 250) || `Land ${buildId} (lander fallback)`, head: branch, base: s.base, body });
      act(`opened PR #${pr?.number}`);
    }
  } catch (e) { return fail(`the PR of ${branch} could not be opened: ${str(e?.message || e, 300)}`); }
  const n = Number(pr?.number) || 0;
  if (!n) return fail(`GitHub gave no PR number for ${branch}`);
  out.prNumber = n;
  out.prUrl = str(pr.html_url, 300) || `https://github.com/${s.slug}/pull/${n}`;

  // ---- 3. CI, once
  const checksOf = async () => {
    const runs = [];
    for (let page = 1; page <= 50; page++) {
      const r = await gh('GET', `/repos/${s.slug}/commits/${head}/check-runs?per_page=100&page=${page}`);
      const list = Array.isArray(r?.check_runs) ? r.check_runs : [];
      runs.push(...list);
      if (list.length < 100 || runs.length >= (Number(r?.total_count) || Infinity)) break;
    }
    return runs;
  };
  const logOf = async (jobIds) => {
    const parts = [];
    for (const id of (jobIds || []).slice(0, 2)) { const t = gh.text ? await gh.text(`/repos/${s.slug}/actions/jobs/${id}/logs`, L.LOG_TAIL) : ''; if (t) parts.push(t); }
    return parts.join('\n').slice(-L.LOG_TAIL);
  };
  /** CI on the head as the lander reads it; light PR checks alone are not the full run. */
  const read = async () => {
    const runs = await checksOf();
    const light = L.lightOnly(runs);
    const ci = L.ciOf(runs, { required: cfg.requiredChecks });
    return { runs, light, ci, state: light ? 'running' : ci.ci };
  };
  /** The gate's word on the head in this CI state. Never decided here; a gate that cannot answer = CI decides. */
  let known = null;
  const ask = async (c) => {
    if (!ciSkip) return null;
    let d = null;
    try { d = await ciSkip.decide({ git, b, pr: n, branch, head, steps, runs: c.runs, ci: c.state, logOf, at: now(), known }); } catch (e) { act(`CI skip gate: ${str(e?.message || e, 200)}: CI decides`); return null; }
    if (d) { known = { head, ci: c.state, verdict: d.verdict, rule: d.rule, reasons: d.reasons }; out.skipRecord = str(d.record, 120); }
    return d;
  };
  const asking = (d) => d?.verdict === 'ask' && d.decision !== 'declined' && !d.go;

  let c;
  try { c = await read(); } catch (e) { return fail(`CI could not be read on ${head.slice(0, 9)}: ${str(e?.message || e, 200)}`); }
  let skip = null; let pending = null;
  if (c.state !== 'success') {
    const d = await ask(c);
    if (d?.go) skip = d; else if (asking(d)) pending = d;
  }
  if (!skip && c.state !== 'success' && c.state !== 'failure') {
    // start the one run, only when nothing has run on this head (light PR checks are not the full run)
    if (c.state === 'none' || c.light) {
      let there = 0;
      try { const r = await gh('GET', `/repos/${s.slug}/actions/workflows/${cfg.workflow}/runs?head_sha=${head}&event=workflow_dispatch&per_page=1`); there = Number(r?.total_count) || (Array.isArray(r?.workflow_runs) ? r.workflow_runs.length : 0); }
      catch (e) { return fail(`the CI runs on ${head.slice(0, 9)} could not be read, so none is started: ${str(e?.message || e, 200)}`); }
      if (there) act(`a CI run on ${head.slice(0, 9)} is there already: waiting for it`);
      else {
        try { await gh('POST', `/repos/${s.slug}/actions/workflows/${cfg.workflow}/dispatches`, { ref: branch }); } catch (e) { return fail(`CI could not be started on ${branch}: ${str(e?.message || e, 200)}`); }
        act(`started CI on ${head.slice(0, 9)}`);
      }
    } else act(`CI is ${c.state} on ${head.slice(0, 9)}: waiting for it`);
    const since = Date.parse(now()); const limit = cfg.ciTimeoutMin * 60e3;
    for (;;) {
      await sleep(pollMs);
      try { c = await read(); } catch (e) { log(`${buildId}: CI read: ${str(e?.message || e, 200)}`); }
      if (c.state === 'success' || c.state === 'failure') break;
      if (Date.parse(now()) - since >= limit) {
        out.ci = 'failed';
        if (pending) { out.ciSkip = ASK_STATE; }
        return fail(`CI did not finish on ${head.slice(0, 9)} in ${cfg.ciTimeoutMin} min (${c.state === 'missing' ? `no report from ${c.ci.missing.slice(0, 3).join(', ')}` : c.state === 'none' ? 'it never started' : 'still running'})`);
      }
    }
    // red: the gate reads the finished run once (the last-step rule); the run itself is never repeated
    if (c.state === 'failure') { pending = null; const d = await ask(c); if (d?.go) skip = d; else if (asking(d)) pending = d; }
  }

  if (skip) {
    out.ci = 'skipped'; out.ciSkip = SKIP_STATE;
    const by = skip.verdict === 'skip' ? 'the rule decides by itself' : `approved${skip.by ? ` by ${skip.by}` : ''}`;
    act(`CI skip on ${head.slice(0, 9)} (${skip.rule}; ${by}): merging without waiting for CI (CI is ${c.state})`);
  } else if (c.state === 'success') {
    out.ci = 'passed';
    act(`CI green on ${head.slice(0, 9)}`);
  } else {
    out.ci = 'failed';
    const red = `CI is red on ${head.slice(0, 9)} (${c.ci.failing.slice(0, 3).join(', ') || 'checks failed'})`;
    if (pending) {
      out.ciSkip = ASK_STATE;
      return fail(`${red}; ${pending.rule} matches and a person has not answered yet (skip record ${pending.record}): no merge until then`);
    }
    return fail(`${red}: not merged, and the run is not repeated`);
  }

  // ---- 4. the merge, pinned to the head CI or the gate let through
  why = await held();
  if (why) return fail(`main is held (${why}): PR #${n} is not merged until it is green again`);
  try {
    const m = await gh('PUT', `/repos/${s.slug}/pulls/${n}/merge`, { merge_method: cfg.mergeMethod, sha: head, commit_title: `Merge pull request #${n} from ${branch} (lander fallback: ${buildId})`.slice(0, 250) });
    out.mergeSha = str(m?.sha, 64) || head;
  } catch (e) { return fail(`merging PR #${n} was refused: ${str(e?.message || e, 300)}`); }
  out.merged = true; out.ok = true;
  act(`PR #${n} merged into ${s.base}${skip ? ' without CI (CI skip)' : ''}`);

  if (skip) {
    // the hold starts with the merge: tried twice, then said in the result (main is unguarded until someone starts it)
    let started = { ok: false, why: '' };
    for (let i = 0; i < 2 && started.ok === false; i++) { try { started = (await hold.skip(buildId, { pr: n, sha: out.mergeSha, head })) || { ok: true }; } catch (e) { started = { ok: false, why: str(e?.message || e, 200) }; } }
    out.holdStarted = started.ok !== false;
    try { ciSkip?.landed({ b, head, mergeSha: out.mergeSha, at: now() }); } catch (e) { log(`${buildId}: skip record: ${str(e?.message || e, 200)}`); }
    act(out.holdStarted ? `main is held until it is green again (CI skip of PR #${n})` : `the main hold did not start (${started.why || 'no answer'}). Start it: node framework/cli/main-hold.mjs skip ${buildId} --pr ${n} --sha ${out.mergeSha}`);
  }
  const del = git(['push', '-q', s.remote, '--delete', branch], { cwd: worktree, timeout: 90000 });
  if (del.code) log(`${buildId}: ${branch} stays on ${s.remote} (${tail(del, 120)})`);
  return { ...out };
}
