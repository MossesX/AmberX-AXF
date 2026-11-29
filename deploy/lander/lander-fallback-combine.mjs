/**
 * Landing fallback, part one: combine (lander@1). When the regular path could not land a finished build, the lander
 * cuts land/<build> from the current origin/main and merges every step branch claude/<build>--sN into it, in step
 * order, each with its own merge commit. A merge that stops on conflicts is handed to `onConflict` (the caller starts
 * a fix session in the worktree); an unresolved one is aborted and the combine stops there.
 *
 * Nothing here pushes, opens a PR or touches main: the caller does that with the branch and worktree it gets back.
 * The worktree is left in place on every outcome that made one, so the caller can push from it or read what stopped;
 * `removeCombineWorktree` takes it away again.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REMOTE = 'origin';
const BASE = 'main';

function makeGit(cwd) {
  return (args, o = {}) => {
    const r = spawnSync('git', args, { cwd: o.cwd || cwd, encoding: 'utf8', timeout: o.timeout || 120000, maxBuffer: 64 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' } });
    return { code: r.status ?? 1, out: (r.stdout || '').replace(/\s+$/, ''), err: (r.stderr || r.error?.message || '').trim() };
  };
}

const tail = (r, n = 200) => (r.err || r.out || 'failed').slice(-n);
const lines = (t) => String(t || '').split('\n').map((l) => l.trim()).filter(Boolean);

/** The branch the fallback lands a build through. */
export const landBranch = (buildId) => `land/${buildId}`;

/** Step number of a step branch of `buildId` (claude/<build>--sN → N), or 0 when it is not one. */
export function stepNumber(buildId, branch) {
  const head = `claude/${buildId}--s`;
  const name = String(branch || '');
  if (!name.startsWith(head)) return 0;
  const n = name.slice(head.length);
  return /^[1-9]\d*$/.test(n) ? Number(n) : 0;
}

/** Step order: by step number; a name that is not a step branch of the build keeps its place after them. */
export function inStepOrder(buildId, branches) {
  const seen = new Set();
  const named = [];
  for (const b of branches || []) {
    const name = String(b || '').trim().replace(/^refs\/heads\//, '').replace(new RegExp(`^(refs/remotes/)?${REMOTE}/`), '');
    if (name && !seen.has(name)) { seen.add(name); named.push(name); }
  }
  return named
    .map((name, at) => ({ name, at, n: stepNumber(buildId, name) || Infinity }))
    .sort((a, b) => (a.n - b.n) || (a.at - b.at))
    .map((x) => x.name);
}

/** The build's step branches on origin, in step order. → { ok, branches } | { ok: false, error } */
export function listStepBranches({ buildId, repoDir, git = makeGit(repoDir) }) {
  const r = git(['ls-remote', '--heads', REMOTE, `claude/${buildId}--s*`], { timeout: 90000 });
  if (r.code) return { ok: false, error: `ls-remote: ${tail(r)}` };
  const found = lines(r.out).map((l) => l.split(/\s+/)[1] || '').map((ref) => ref.replace(/^refs\/heads\//, '')).filter((b) => stepNumber(buildId, b));
  return { ok: true, branches: inStepOrder(buildId, found) };
}

/** Files a stopped merge left unmerged in `worktree`. */
export function unmergedFiles(worktree) {
  return lines(makeGit(worktree)(['diff', '--name-only', '--diff-filter=U']).out);
}

/** Remove a combine worktree (and its folder). The land branch itself stays. */
export function removeCombineWorktree({ repoDir, worktree }) {
  if (!worktree) return;
  const git = makeGit(repoDir);
  git(['worktree', 'remove', '--force', worktree]);
  try { rmSync(worktree, { recursive: true, force: true }); } catch { /* already gone */ }
  git(['worktree', 'prune']);
}

/** A stale local land/<build>: any worktree that still holds it is removed, then the branch is deleted. */
function dropStale({ git, branch }) {
  if (git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]).code) return { ok: true };
  const top = git(['rev-parse', '--show-toplevel']).out;
  let path = '';
  for (const line of lines(git(['worktree', 'list', '--porcelain']).out)) {
    if (line.startsWith('worktree ')) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}` && path) {
      if (path === top) return { ok: false, error: `${branch} is checked out in ${top}: switch it to another branch first` };
      git(['worktree', 'remove', '--force', path]);
      try { rmSync(path, { recursive: true, force: true }); } catch { /* already gone */ }
    }
  }
  git(['worktree', 'prune']);
  const d = git(['branch', '-D', branch]);
  return d.code ? { ok: false, error: `stale ${branch} could not be deleted: ${tail(d)}` } : { ok: true };
}

/**
 * Combine a build's step branches on a fresh land/<buildId> cut from the current origin/main.
 *
 *   buildId       the build
 *   repoDir       a checkout of the repo (its `origin` is fetched; the worktree is made beside the system temp folder)
 *   stepBranches  the branches to merge; left out, they are listed from origin by claude/<buildId>--s*
 *   onConflict    async ({ buildId, worktree, branch, stepBranch, files }) → { resolved, sessionId? }; called with the
 *                 merge stopped in `worktree`. Resolved means the files are fixed there: staged or already committed.
 *
 * → { ok, branch, worktree, merged: [stepBranch], skipped: [stepBranch], conflicts: [{ stepBranch, files, resolved,
 *     sessionId }], error? }. `skipped` are step branches with no commit that land/<buildId> lacked.
 */
export async function combineStepBranches({ buildId, repoDir, stepBranches, onConflict } = {}) {
  const branch = landBranch(buildId);
  const out = { ok: false, branch, worktree: '', merged: [], skipped: [], conflicts: [] };
  const fail = (error) => ({ ...out, ok: false, error });
  if (!buildId || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(buildId))) return fail('no valid build id');
  if (!repoDir || !existsSync(repoDir)) return fail('no repo folder');
  const git = makeGit(repoDir);

  let list;
  if (Array.isArray(stepBranches) && stepBranches.length) list = inStepOrder(buildId, stepBranches);
  else { const l = listStepBranches({ buildId, repoDir, git }); if (!l.ok) return fail(l.error); list = l.branches; }
  if (!list.length) return fail(`no step branches (claude/${buildId}--s*) on ${REMOTE}`);

  const f = git(['fetch', '-q', REMOTE, `+refs/heads/${BASE}:refs/remotes/${REMOTE}/${BASE}`, ...list.map((b) => `+refs/heads/${b}:refs/remotes/${REMOTE}/${b}`)], { timeout: 180000 });
  if (f.code) return fail(`fetch: ${tail(f)}`);

  const stale = dropStale({ git, branch });
  if (!stale.ok) return fail(stale.error);

  const worktree = join(mkdtempSync(join(tmpdir(), 'lander-fallback-')), 'wt');
  const add = git(['worktree', 'add', '-q', '-b', branch, worktree, `${REMOTE}/${BASE}`]);
  if (add.code) { try { rmSync(join(worktree, '..'), { recursive: true, force: true }); } catch { /* nothing made */ } return fail(`worktree: ${tail(add)}`); }
  out.worktree = worktree;
  const g = makeGit(worktree);
  const merging = () => g(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).code === 0;
  const holds = (ref) => g(['merge-base', '--is-ancestor', ref, 'HEAD']).code === 0;

  for (const stepBranch of list) {
    const ref = `${REMOTE}/${stepBranch}`;
    if (holds(ref)) { out.skipped.push(stepBranch); continue; }
    const m = g(['merge', '--no-ff', '--no-edit', '-m', `Merge ${stepBranch} into ${branch} (lander fallback)`, ref], { timeout: 180000 });
    if (!m.code) { out.merged.push(stepBranch); continue; }

    const files = unmergedFiles(worktree);
    if (!merging() || !files.length) { if (merging()) g(['merge', '--abort']); return fail(`merge ${stepBranch}: ${tail(m)}`); }

    const conflict = { stepBranch, files, resolved: false, sessionId: '' };
    out.conflicts.push(conflict);
    let answer = null; let threw = '';
    if (typeof onConflict === 'function') {
      try { answer = await onConflict({ buildId, worktree, branch, stepBranch, files }); } catch (e) { threw = String(e?.message || e); }
    }
    if (answer?.sessionId) conflict.sessionId = String(answer.sessionId);

    let why = threw ? `the conflict handler failed: ${threw.slice(0, 200)}` : (answer?.resolved === true ? '' : 'not resolved');
    if (!why) {
      // the handler says resolved: hold it to that before the merge is sealed
      const left = unmergedFiles(worktree);
      if (left.length) why = `still unmerged: ${left.slice(0, 5).join(', ')}`;
      else if (merging()) { const c = g(['commit', '-q', '--no-edit']); if (c.code) why = `the merge could not be committed: ${tail(c)}`; }
      if (!why && !holds(ref)) why = 'the merge was dropped, not resolved';
    }
    if (why) {
      if (merging()) g(['merge', '--abort']);
      return fail(`conflict merging ${stepBranch} (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}): ${why}`);
    }
    conflict.resolved = true;
    out.merged.push(stepBranch);
  }

  if (!out.merged.length) return fail(`no step branch holds a commit that ${BASE} lacks: nothing to land`);
  return { ...out, ok: true };
}
