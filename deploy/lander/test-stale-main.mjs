// node deploy/lander/test-stale-main.mjs — the lander never merges a main it did not fetch, and merges main the pass it
// finds it missing.
//
// Dec 5 2026, 8:14 to 8:28 PM ET, X Gallery (B-0006): fix PR #1104 landed, the lander opened PR #1105 for the last two
// steps and logged "main merged into PR #1105", while the same pass logged "PR #1103: fetch failed". The merge had used
// the main the checkout still had. From then on every pass said "fix attempt 1 is on main, and main is not merged into
// the build yet: CI runs on the merged head only" and merged nothing: the branch stayed 4 ahead and 37 behind.
//
// Real git in a temp folder: a bare origin, the lander's checkout (its origin/main is the old one: the fetch failed),
// and a second clone that plays GitHub (where main moves). A `git` first on PATH fails `git fetch` as many times as the
// test asks, then runs the real one: that is the failed fetch, for every caller, whatever runner it holds.
// What is driven, by its agreed exports:
//   fetchMain({ cwd, remote, retries, backoffMs }) → { ok, sha, attempts, error }   deploy/lander/fetch-main.mjs
//   pullMain                                       the lander's own merge of main    deploy/lander/git.mjs
//   mayRunCi                                       the rule whose line was repeated  deploy/lander/lander-core.mjs
// `pass()` below is the test's own small driver: the order of the calls the lander makes in the branch that printed
// the line (fetch main verified → is main in the head, by git → merge and push when it is not → record the head).
// run.mjs's own tick is covered by its tests in deploy/lander/test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as G from './git.mjs';
import * as L from './lander-core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// the module comes with the same build (its lander step); a checkout without it has nothing to test here
const HAS = existsSync(join(HERE, 'fetch-main.mjs'));
const { fetchMain } = HAS ? await import('./fetch-main.mjs') : { fetchMain: null };
const skip = HAS ? false : 'deploy/lander/fetch-main.mjs is not in this checkout';

const BUILD = 'x-gallery-photo-video-gallery-app-2'; const BRANCH = `lander/${BUILD}-4`; const PR = 1105; const FIX_PR = 1104;
const NOT_MERGED = /fix attempt 1 is on main, and main is not merged into the build yet: CI runs on the merged head only/;
const AHEAD = 4; const BEHIND = 37;
const AT = '2026-12-06T01:16:00.000Z';
const IDENT = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
Object.assign(process.env, IDENT);
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
const REAL_PATH = process.env.PATH;
const real = (cwd, ...args) => { const r = spawnSync(REAL_GIT, args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const commit = (cwd, files, msg) => {
  for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), t); }
  real(cwd, 'add', '-A'); real(cwd, 'commit', '-q', '-m', msg); return real(cwd, 'rev-parse', 'HEAD');
};

/**
 * The evening of Dec 5 2026 in a temp folder. The lander's checkout (`work`) saw main before the 37 commits landed; its
 * every `git fetch` fails `fails` times (w.failFetch(n) sets it again).
 */
function world(t, { fails = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axf-stale-main-'));
  const origin = join(dir, 'origin.git'); const work = join(dir, 'work'); const hub = join(dir, 'github'); const bin = join(dir, 'bin');
  real(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  real(dir, 'clone', '-q', origin, work);
  real(work, 'checkout', '-q', '-b', 'main');
  commit(work, { 'app.txt': 'one\ntwo\nthree\n' }, 'base');
  real(work, 'push', '-q', 'origin', 'main');
  // the build's branch: the last two steps (s21, s22), 4 commits
  real(work, 'checkout', '-q', '-b', BRANCH);
  for (let i = 1; i <= AHEAD; i++) commit(work, { [`gallery/step-${i}.txt`]: `step work ${i}\n` }, `X Gallery s2${i <= 2 ? 1 : 2}: part ${i}`);
  real(work, 'push', '-q', 'origin', BRANCH);
  real(work, 'checkout', '-q', '--detach', 'origin/main');
  const staleMain = real(work, 'rev-parse', 'origin/main');
  // GitHub's side: 37 commits land on main, the fix PR among them. The lander's checkout does not have them
  real(dir, 'clone', '-q', origin, hub);
  let fixSha = '';
  for (let i = 1; i <= BEHIND; i++) {
    const sha = i === 30 ? commit(hub, { 'ci-fix.txt': 'what CI needed\n' }, `Merge pull request #${FIX_PR} (the CI fix)`) : commit(hub, { [`main/landed-${i}.txt`]: `${i}\n` }, `other work lands (${i})`);
    if (i === 30) fixSha = sha;
  }
  real(hub, 'push', '-q', 'origin', 'HEAD:main');
  const freshMain = real(origin, 'rev-parse', 'main');

  // the failing fetch: a `git` first on PATH. `git fetch` fails while the counter file holds a number above 0
  const counter = join(dir, 'fail-fetch');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" fetch "*)\n  n=$(cat "${counter}" 2>/dev/null || echo 0)\n  if [ "$n" -gt 0 ]; then echo $((n - 1)) > "${counter}"; echo "fatal: unable to access '${origin}': Could not resolve host: github.com" >&2; exit 128; fi;;\nesac\nexec "${REAL_GIT}" "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  const failFetch = (n) => writeFileSync(counter, `${n}\n`);
  failFetch(fails);
  process.env.PATH = `${bin}:${REAL_PATH}`;
  t.after(() => { process.env.PATH = REAL_PATH; rmSync(dir, { recursive: true, force: true }); });

  const s = { repo: work, remote: 'origin', base: 'main' };
  const git = G.makeGit(work);
  // the build as the store had it: its one CI run was red, fix attempt 1 landed on main (PR #1104), nothing says yet
  // which head main was merged into
  const build = { id: BUILD, status: 'running-ci', pr: String(PR), branch: BRANCH, fixPrs: [{ build: `fix-${BUILD}`, pr: FIX_PR, branch: `fix/${BUILD}-1`, attempt: 1, state: 'fix-landed', at: AT }], landing: {}, notes: [] };
  const w = { dir, origin, work, hub, s, git, build, staleMain, freshMain, fixSha, failFetch, fetchFails: 0, log: [] };
  w.remoteHead = () => real(origin, 'rev-parse', BRANCH);
  w.count = (range) => Number(real(origin, 'rev-list', '--count', range));
  w.has = (ref, f) => spawnSync(REAL_GIT, ['cat-file', '-e', `${ref}:${f}`], { cwd: origin }).status === 0;
  return w;
}

/**
 * One lander pass over the build, in the branch that printed the line. → { actions: [text], waiting: text }
 * Nothing is believed from the record: main is fetched and proven, and whether it is in the build's head is read from git.
 */
async function pass(w, { retries = 3 } = {}) {
  const out = { actions: [], waiting: '' };
  const b = w.build;
  const head = w.remoteHead();
  const may = L.mayRunCi(b, head);
  if (may.ok) { out.actions.push(`CI runs on ${head.slice(0, 9)}`); return out; }
  const f = await fetchMain({ cwd: w.work, remote: 'origin', retries, backoffMs: 0 });
  if (!f.ok) {
    // never treated as done: nothing merged, nothing recorded, the next pass fetches again
    w.fetchFails += 1;
    out.waiting = `fetch failed, attempt ${w.fetchFails} (${f.error}): main is merged on the next pass`;
    return out;
  }
  w.fetchFails = 0;
  w.log.push({ fetched: f.sha, attempts: f.attempts });
  const link = b.fixPrs.at(-1);
  if (w.git(['merge-base', '--is-ancestor', f.sha, head]).code === 0) {
    b.landing = { ...b.landing, onFix: { attempt: link.attempt, pr: link.pr, head, at: AT } };
    out.actions.push(`main (${f.sha.slice(0, 9)}) is in PR #${PR} at ${head.slice(0, 9)}: CI runs on it`);
    return out;
  }
  const r = G.pullMain({ s: w.s, git: w.git, branch: BRANCH, force: true, theirsFor: G.filesOfCommit({ git: w.git, sha: w.fixSha }) });
  if (!r.ok) { out.waiting = r.conflicts ? `merging main conflicts in code (${r.conflicts.join(', ')})` : r.error; return out; }
  b.landing = { ...b.landing, mainPull: { head: r.sha, at: AT }, onFix: { attempt: link.attempt, pr: link.pr, head: r.sha, at: AT } };
  out.actions.push(`main merged into PR #${PR} (${r.sha.slice(0, 9)})`);
  return out;
}

test('the scene is the Dec 5 2026 case: PR branch 4 ahead and 37 behind, the checkout\'s own main is the old one, and the rule only repeats its line', { skip }, (t) => {
  const w = world(t);
  assert.equal(w.count(`main..${BRANCH}`), AHEAD); assert.equal(w.count(`${BRANCH}..main`), BEHIND);
  assert.equal(real(w.work, 'rev-parse', 'origin/main'), w.staleMain, 'the lander\'s checkout still has the main from before');
  assert.notEqual(w.staleMain, w.freshMain);
  // what went wrong: judged by the main it had, the branch "has main" (nothing to merge); judged by the real main it does not
  assert.equal(w.git(['merge-base', '--is-ancestor', 'origin/main', `origin/${BRANCH}`]).code, 0, 'the old main is in the branch');
  assert.equal(spawnSync(REAL_GIT, ['merge-base', '--is-ancestor', 'main', BRANCH], { cwd: w.origin }).status, 1, 'the real main is not');
  assert.equal(G.pullMain({ s: w.s, git: w.git, branch: BRANCH }).merged, false, 'a merge from the old main merges nothing, and says done');
  // and the rule itself can only say so, pass after pass: nothing in it merges
  for (let i = 0; i < 3; i++) { const may = L.mayRunCi(w.build, w.remoteHead()); assert.equal(may.ok, false); assert.match(may.why, NOT_MERGED); }
});

test('a fetch that fails once and then works is retried, and the merge uses the fresh main', { skip }, async (t) => {
  const w = world(t, { fails: 1 });
  const before = w.remoteHead();
  const out = await pass(w);
  assert.deepEqual(w.log, [{ fetched: w.freshMain, attempts: 2 }], 'the second try fetched it, and it is the main GitHub has');
  assert.equal(real(w.work, 'rev-parse', 'origin/main'), w.freshMain);
  assert.equal(out.waiting, ''); assert.equal(out.actions.length, 1); assert.match(out.actions[0], new RegExp(`^main merged into PR #${PR} \\(`));
  const head = w.remoteHead();
  assert.notEqual(head, before, 'the merge is pushed');
  assert.equal(w.count(`${BRANCH}..main`), 0, 'nothing of main is missing: the merge used the fresh main, not the one from before');
  assert.ok(w.has(BRANCH, 'ci-fix.txt') && w.has(BRANCH, `main/landed-${BEHIND}.txt`), 'the fix and the newest commit of main are in the branch');
  for (let i = 1; i <= AHEAD; i++) assert.ok(w.has(BRANCH, `gallery/step-${i}.txt`), 'the build\'s own work is kept');
});

test('a fetch that keeps failing records no "main merged": nothing is merged or written, and the next pass tries again', { skip }, async (t) => {
  const w = world(t, { fails: 99 });
  const before = w.remoteHead();
  const direct = await fetchMain({ cwd: w.work, remote: 'origin', retries: 3, backoffMs: 0 });
  assert.equal(direct.ok, false); assert.equal(direct.sha, ''); assert.equal(direct.attempts, 3); assert.match(direct.error, /fetch|resolve host/i);
  const first = await pass(w);
  assert.deepEqual(first.actions, [], 'no "main merged" line');
  assert.match(first.waiting, /^fetch failed, attempt 1 /);
  assert.equal(w.remoteHead(), before, 'nothing was pushed');
  assert.equal(real(w.work, 'rev-parse', 'origin/main'), w.staleMain, 'the old main was not taken for the new one');
  assert.deepEqual(w.build.landing, {}, 'no merge of main, and no head main was merged into, is on the record');
  const second = await pass(w);
  assert.deepEqual(second.actions, []); assert.match(second.waiting, /^fetch failed, attempt 2 /);
  assert.equal(w.remoteHead(), before);
  // the network is back: the very next pass fetches, merges and says so
  w.failFetch(0);
  const third = await pass(w);
  assert.equal(third.waiting, ''); assert.match(third.actions[0], /^main merged into PR #1105 \(/);
  assert.equal(w.count(`${BRANCH}..main`), 0);
  assert.equal(w.build.landing.onFix.head, w.remoteHead());
});

test('a build behind main with its fix already on main gets main merged on that pass, not only the "main is not merged into the build yet" line', { skip }, async (t) => {
  const w = world(t);
  assert.match(L.mayRunCi(w.build, w.remoteHead()).why, NOT_MERGED, 'before: the line');
  const out = await pass(w);
  assert.equal(out.waiting, '', 'the pass does not end on the line');
  assert.match(out.actions[0], /^main merged into PR #1105 \(/);
  const head = w.remoteHead();
  assert.equal(w.count(`${BRANCH}..main`), 0, '37 behind → 0 behind');
  assert.equal(w.count(`main..${BRANCH}`), AHEAD + 1, 'its 4 commits and the merge of main');
  assert.equal(spawnSync(REAL_GIT, ['merge-base', '--is-ancestor', 'main', BRANCH], { cwd: w.origin }).status, 0, 'main is in the build, by git');
  assert.match(real(w.origin, 'log', '-1', '--format=%s', BRANCH), /^Merge main into lander\/x-gallery-photo-video-gallery-app-2-4 \(lander: /, 'the lander\'s own merge routine made it');
  // the rule now lets CI run, on the merged head only
  assert.deepEqual(L.mayRunCi(w.build, head), { ok: true, why: '' });
  assert.equal(L.mayRunCi(w.build, 'f'.repeat(40)).ok, false);
  // and the pass after says nothing about main: the loop is gone
  const next = await pass(w);
  assert.equal(next.waiting, ''); assert.doesNotMatch(next.actions.join(' '), /main merged|not merged/);
  assert.equal(w.remoteHead(), head, 'no second merge');
});

test('a head that already holds the fetched main is not merged again: its head is recorded and CI runs on it', { skip }, async (t) => {
  const w = world(t);
  await pass(w);
  const head = w.remoteHead();
  w.build.landing = {}; // the record lost it (a refused write): git still knows
  const out = await pass(w);
  assert.match(out.actions[0], /^main \([0-9a-f]{9}\) is in PR #1105 at /);
  assert.equal(w.remoteHead(), head); assert.equal(w.build.landing.onFix.head, head);
});
