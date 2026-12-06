/**
 * The verified fetch of main (lander@1). Every merge of main into a landing branch starts here: a fetch that failed is
 * never taken as done, and "fetched" is never believed without proof.
 *
 *   fetchMain({ cwd, remote = 'origin', retries = 3, backoffMs }) → { ok, sha, attempts, error }
 *
 * It fetches main from the remote and answers `ok` only when the local `<remote>/main` is the commit the remote itself
 * names for `refs/heads/main` (`git ls-remote`), read after the fetch. A failed fetch, a remote that can't be read or a
 * main that moved in between is tried again with a backoff, `retries` times in all. `sha` is the verified commit ('' when
 * not ok), `attempts` how many fetches were made, `error` the last reason ('' when ok).
 *
 * Dec 5 2026: a fetch failed, the lander merged the main it had (37 commits old) into a PR, recorded "main merged" and
 * never merged it again. Nothing here records anything: the caller merges only on `ok`.
 *
 * Options beyond the contract (tests, and callers that already hold a git runner): `base` (the branch, default main),
 * `git` (a runner as git.mjs makeGit returns), `sleep` (ms → Promise), `timeoutMs` (one fetch).
 * `backoffMs`: a number (the first wait; doubled each try) or a function (try number, from 1) → ms.
 * Environment: AXF_LANDER_FETCH_BACKOFF_MS (the first wait when `backoffMs` is not given; default 2000).
 */
import { spawnSync } from 'node:child_process';

export const FETCH_RETRIES = 3;
export const FETCH_BACKOFF_MS = 2000;

const runner = (cwd) => (args, o = {}) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: o.timeout || 120000, maxBuffer: 16 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return { code: r.status ?? 1, out: (r.stdout || '').replace(/\s+$/, ''), err: (r.stderr || r.error?.message || '').trim() };
};
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
const SHA = /^[0-9a-f]{40,64}$/;

/** The wait before try `n + 1` (n = tries made so far, from 1). */
export function backoffFor(backoffMs, n) {
  if (typeof backoffMs === 'function') return Math.max(0, Number(backoffMs(n)) || 0);
  const given = backoffMs === undefined || backoffMs === null || backoffMs === '' ? NaN : Number(backoffMs);
  const set = process.env.AXF_LANDER_FETCH_BACKOFF_MS;
  const env = set === undefined || set === '' ? NaN : Number(set);
  const first = Number.isFinite(given) ? given : Number.isFinite(env) ? env : FETCH_BACKOFF_MS;
  return Math.max(0, first) * 2 ** (n - 1);
}

/** What the remote itself says main is, right now. → { sha } | { error }. */
export function remoteMain({ git, remote = 'origin', base = 'main', timeoutMs = 60000 }) {
  const r = git(['ls-remote', remote, `refs/heads/${base}`], { timeout: timeoutMs });
  if (r.code) return { sha: '', error: `ls-remote ${remote} ${base}: ${(r.err || 'failed').slice(-200)}` };
  const sha = (r.out.split('\n').find((l) => l.split(/\s+/)[1] === `refs/heads/${base}`) || '').split(/\s+/)[0] || '';
  return SHA.test(sha) ? { sha, error: '' } : { sha: '', error: `${remote} has no ${base}` };
}

export async function fetchMain({ cwd = process.cwd(), remote = 'origin', retries = FETCH_RETRIES, backoffMs, base = 'main', git = runner(cwd), sleep = wait, timeoutMs = 180000 } = {}) {
  const tries = Math.max(1, Math.floor(Number(retries)) || 1);
  const local = `refs/remotes/${remote}/${base}`;
  let error = '';
  for (let n = 1; n <= tries; n++) {
    if (n > 1) await sleep(backoffFor(backoffMs, n - 1));
    const f = git(['fetch', '-q', remote, `+refs/heads/${base}:${local}`], { timeout: timeoutMs });
    if (f.code) { error = `fetch ${remote} ${base}: ${(f.err || 'failed').slice(-200)}`; continue; }
    // proof, not the exit code: the remote's own main, read after the fetch, is what the local ref must be
    const want = remoteMain({ git, remote, base });
    if (!want.sha) { error = want.error; continue; }
    const have = git(['rev-parse', '-q', '--verify', local]).out;
    if (have === want.sha) return { ok: true, sha: have, attempts: n, error: '' };
    error = `${remote}/${base} is ${have.slice(0, 9) || 'missing'} after the fetch, and ${remote} has ${want.sha.slice(0, 9)}`;
  }
  return { ok: false, sha: '', attempts: tries, error: error || 'fetch failed' };
}
