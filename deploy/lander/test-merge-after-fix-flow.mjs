// node deploy/lander/test-merge-after-fix-flow.mjs — merge the original right after its fix lands, end to end.
//
// Brett, Dec 2 2026 (voice): when a build's CI fix PR merges green, the original PR merges right away, with no second
// CI run (PR 1064 sat waiting for one after fix PR 1068 had landed). Only when something else landed on main in between
// is it checked for a clash first. Right after the merge a smoke test runs on main; when it fails the merge is reverted
// on main, the build goes to `fix-merge-failed`, a Fable fix build is filed and one alert goes to the phone.
//
// This test drives the modules of that flow by their agreed exports, in the order the lander calls them:
//   decideMergeAfterFix, clashCheck        deploy/lander/merge-after-fix.mjs
//   runPostMergeSmoke                      deploy/lander/post-merge-smoke.mjs
//   revertMergeOnMain, handToFableFix      deploy/lander/revert-merge.mjs
//   alertFixMergeFailed                    deploy/lander/fix-merge-alert.mjs
//   fixMergeMove                           framework/core/build-pipeline.mjs (the status rule the builds store enforces)
// Real git in a temp folder (a bare origin, the lander's checkout). GitHub, the builds store, the smoke runner's
// commands, the console's health, the build ID maker's `taken` list and the alert sender are fakes. `tick()` below is
// the test's own small driver: it holds no logic of its own beyond the order of the calls and the record of each stage
// (`landing.afterFix`), which is what lets a second tick repeat nothing. run.mjs's own tick is covered by its own tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decideMergeAfterFix, clashCheck } from './merge-after-fix.mjs';
import { runPostMergeSmoke } from './post-merge-smoke.mjs';
import { revertMergeOnMain, handToFableFix } from './revert-merge.mjs';
import { alertFixMergeFailed } from './fix-merge-alert.mjs';
import { fixMergeMove } from '../../framework/core/build-pipeline.mjs';
import { makeBuildId } from '../../framework/core/build-id.mjs';

const STATUS = 'fix-merge-failed';
const BUILD = 'skins'; const ORIGINAL_PR = 1064; const FIX_PR = 1068; const FIX_BUILD = 'fix-skins-1';
const AT = '2026-12-02T05:00:00.000Z';
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const sh = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: ENV }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
/** The lander's git runner (deploy/lander/git.mjs makeGit), with every call kept. */
const makeGit = (cwd, calls) => (args, o = {}) => {
  calls.push(args);
  const r = spawnSync('git', args, { cwd: o.cwd || cwd, encoding: 'utf8', env: ENV });
  return { code: r.status ?? 1, out: (r.stdout || '').replace(/\s+$/, ''), err: (r.stderr || '').trim() };
};
const put = (cwd, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), t); } };
const commit = (cwd, files, msg) => { put(cwd, files); sh(cwd, 'add', '-A'); sh(cwd, 'commit', '-q', '-m', msg); return sh(cwd, 'rev-parse', 'HEAD'); };

/** The file whose presence on main breaks the fake smoke test's pipeline check. */
const BREAK = 'breaks-pipeline.txt';

/**
 * The night of Dec 2 2026 in a temp folder: main, the original's branch (PR 1064, its one CI run red), the fix branch
 * (PR 1068, CI green, merged by the lander), and whatever `between` lands on main after the fix.
 *   breaks    the original carries a change that breaks the smoke test once it is on main
 *   between   null · 'apart' (another PR, other files) · 'clash' (another PR, the original's own lines)
 */
function world(t, { breaks = false, between = null, fixMerged = true, fixGreen = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axf-merge-after-fix-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, 'origin.git'); const work = join(dir, 'work'); const hub = join(dir, 'github');
  sh(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  sh(dir, 'clone', '-q', origin, work);
  sh(work, 'checkout', '-q', '-b', 'main');
  commit(work, {
    'app.txt': 'one\ntwo\nthree\n',
    // what the smoke test looks for in the checkout (post-merge-smoke.mjs testChecks)
    'deploy/lander/test/lander.test.mjs': '// lander\n', 'deploy/pipeline-status/status.test.mjs': '// pipeline\n', 'deploy/account-switch.test.mjs': '// account switch\n',
  }, 'base');
  sh(work, 'push', '-q', 'origin', 'main');
  const fixBase = sh(work, 'rev-parse', 'HEAD');
  sh(work, 'checkout', '-q', '-b', 'lander/skins');
  const originalHead = commit(work, { 'feature.txt': 'the build\n', 'app.txt': 'one\nTWO\nthree\n', ...(breaks ? { [BREAK]: 'breaks the pipeline test\n' } : {}) }, 'the build');
  sh(work, 'push', '-q', 'origin', 'lander/skins');
  sh(work, 'checkout', '-q', '-b', 'fix/skins-ci-1', fixBase);
  const fixHead = commit(work, { 'ci-fix.txt': 'what CI needed\n' }, 'the CI fix');
  sh(work, 'push', '-q', 'origin', 'fix/skins-ci-1');
  sh(work, 'checkout', '-q', '--detach', fixBase);
  sh(dir, 'clone', '-q', origin, hub); // GitHub's side: where the fake merges PRs

  const gitCalls = []; const git = makeGit(work, gitCalls);
  const onMain = (f) => spawnSync('git', ['cat-file', '-e', `main:${f}`], { cwd: origin }).status === 0;
  const main = () => sh(origin, 'rev-parse', 'main');

  // ── fake GitHub: PRs, CI runs, merges done in git, sha pinned ──
  const prs = new Map([
    [ORIGINAL_PR, { pr: ORIGINAL_PR, state: 'open', merged: false, branch: 'lander/skins', headSha: originalHead, ci: 'red' }],
    [FIX_PR, { pr: FIX_PR, state: 'open', merged: false, branch: 'fix/skins-ci-1', headSha: fixHead, ci: fixGreen ? 'green' : 'red', ciGreen: fixGreen }],
  ]);
  const gh = {
    ciRuns: [], merges: [],
    pr: (n) => ({ ...prs.get(n) }),
    /** Start a CI run (the checked way's workflow_dispatch). The direct merge must never get here. */
    startCi(n, head) { gh.ciRuns.push({ pr: n, head }); },
    merge(n, sha) {
      const p = prs.get(n);
      assert.equal(p.state, 'open', `PR ${n} is merged once`);
      assert.equal(sha, p.headSha, 'the merge is pinned to the head');
      sh(hub, 'fetch', '-q', 'origin'); sh(hub, 'checkout', '-q', '--detach', 'origin/main');
      const m = spawnSync('git', ['merge', '-q', '--no-ff', '-m', `Merge pull request #${n} from ${p.branch}`, `origin/${p.branch}`], { cwd: hub, encoding: 'utf8', env: ENV });
      if (m.status) { spawnSync('git', ['merge', '--abort'], { cwd: hub, env: ENV }); throw Object.assign(new Error('GitHub 405: Pull Request is not mergeable'), { status: 405 }); }
      sh(hub, 'push', '-q', 'origin', 'HEAD:main');
      Object.assign(p, { state: 'merged', merged: true, mergedAt: AT, mergeSha: sh(hub, 'rev-parse', 'HEAD') });
      gh.merges.push({ pr: n, sha: p.mergeSha });
      return p.mergeSha;
    },
    /** Another PR lands on main behind the lander's back. */
    land(files, n) { sh(hub, 'fetch', '-q', 'origin'); sh(hub, 'checkout', '-q', '--detach', 'origin/main'); const sha = commit(hub, files, `Merge pull request #${n}`); sh(hub, 'push', '-q', 'origin', 'HEAD:main'); return sha; },
  };
  if (fixMerged) gh.merge(FIX_PR, fixHead);
  gh.merges.length = 0; // the fix's own merge is the night's history, not this flow's doing
  if (between === 'apart') gh.land({ 'elsewhere.txt': 'another build\n' }, 1080);
  if (between === 'clash') gh.land({ 'app.txt': 'one\ntwo, changed on main\nthree\n' }, 1080);

  // ── fake builds store: in memory, with the real status rule on the way into fix-merge-failed ──
  const builds = [{ id: BUILD, title: 'Skins', flow: 'pipeline-2', status: 'merging-pr', pr: `#${ORIGINAL_PR}`, branch: 'lander/skins', steps: [], notes: [], landing: {} }];
  const store = {
    builds, refused: [], created: [],
    get: (id) => builds.find((b) => b.id === id),
    read: () => builds.map((b) => structuredClone(b)),
    create(rec) { if (builds.some((b) => b.id === rec.id)) return { ok: false, why: `${rec.id} is there already` }; builds.push(structuredClone(rec)); store.created.push(rec.id); return { ok: true, build: structuredClone(rec) }; },
    write(id, change) {
      const b = store.get(id); if (!b) return { ok: false, why: `no build ${id}` };
      const { note, landing, ...rest } = structuredClone(change);
      const next = { ...b, ...rest, landing: { ...b.landing, ...(landing || {}) } };
      const move = fixMergeMove(b, next, { builds });
      if (!move.ok) { store.refused.push({ id, why: move.why }); return { ok: false, why: move.why }; }
      Object.assign(b, next); if (note) b.notes.push({ text: note, at: AT });
      return { ok: true, build: structuredClone(b) };
    },
  };

  // ── the one build ID maker, asked the way the lander asks it: the pure maker over the ids the store holds ──
  const asked = [];
  const makeId = async ({ title, body }) => { asked.push({ title, body }); return makeBuildId({ title, taken: new Set(builds.map((b) => b.id)), via: 'cli', by: 'lander' }).id; };
  const briefs = [];
  const writeBrief = ({ id, text }) => { briefs.push({ id, text }); return join(dir, `${id}.brief.md`); };

  // ── fake smoke commands: the pipeline check is red while the breaking file is in the checkout ──
  const smokeRuns = [];
  const run = async ({ args, cwd }) => {
    const name = String(args[args.indexOf('--label') + 1] || '').replace(/^post-merge-smoke /, '');
    smokeRuns.push(name);
    return name === 'pipeline' && existsSync(join(cwd, BREAK))
      ? { code: 1, output: 'not ok 3 - the line reads the store\nAssertionError: expected the queue, got nothing', timedOut: false }
      : { code: 0, output: `# pass ${name}`, timedOut: false };
  };
  const health = { ok: true, status: 200, body: '{"ok":true}' };
  const fetchHealth = async () => health;

  // ── fake sender (the console's alert hub) and the install that follows a landed build ──
  const alerts = []; const send = async (alert) => { alerts.push(alert); return true; };
  const installs = []; const install = (sha) => { installs.push(sha); };

  return { dir, origin, work, git, gitCalls, gh, store, asked, briefs, smokeRuns, health, alerts, installs, fixBase, originalHead, onMain, main, deps: { run, fetchHealth, send, install, makeId, writeBrief } };
}

/**
 * One lander tick over the build, in the agreed order. Every stage is on the record (`landing.afterFix`) before the
 * next one starts, and a tick starts from the record. → what this tick did.
 */
async function tick(w) {
  const { git, gh, store, deps } = w;
  const b = () => store.get(BUILD);
  const keep = (more, extra = {}) => { const r = store.write(BUILD, { ...extra, landing: { afterFix: { ...(b().landing.afterFix || {}), ...more } } }); assert.ok(r.ok, r.why); };
  const did = [];

  if (!b().landing.afterFix) {
    git(['fetch', '-q', 'origin']);
    const original = gh.pr(ORIGINAL_PR); const fixPr = gh.pr(FIX_PR);
    const log = git(['log', '--first-parent', '--format=%H %s', `${w.fixBase}..origin/main`]);
    const mainCommitsSinceFixBase = log.code ? null : log.out.split('\n').filter(Boolean).map((l) => ({ sha: l.slice(0, 40), subject: l.slice(41), pr: Number(/#(\d+)/.exec(l)?.[1]) || 0 }));
    const d = decideMergeAfterFix({ original, fixPr, mainCommitsSinceFixBase });
    did.push(d.action);
    if (d.action === 'wait') return { did, reason: d.reason };
    if (d.action === 'clash-check') {
      const c = clashCheck({ git, originalHead: original.headSha, mainHead: git(['rev-parse', 'origin/main']).out });
      if (c.clash) {
        // the conflict path: nothing merges; the original goes the checked way (main pulled in, one CI run on the result)
        keep({ state: 'clash', files: c.files, ...(c.error ? { error: c.error } : {}) }, { status: 'pr-pulling-main', note: `Lander: PR #${ORIGINAL_PR} clashes with main (${c.files.join(', ')}): not merged on the fix, main is pulled in first.` });
        did.push('conflict');
        return { did, files: c.files, reason: d.reason };
      }
      did.push('no-clash');
    }
    keep({ state: 'merging', pr: ORIGINAL_PR, head: original.headSha, fixPr: FIX_PR });
    const mergeSha = gh.merge(ORIGINAL_PR, original.headSha);
    keep({ state: 'smoke-running', mergeSha });
    did.push('merged');
  }

  if (b().landing.afterFix.state === 'smoke-running') {
    const { mergeSha } = b().landing.afterFix;
    git(['fetch', '-q', 'origin']); git(['checkout', '-q', '--detach', mergeSha]); // the smoke test runs on the merge
    const smoke = await runPostMergeSmoke({ cwd: w.work, run: deps.run, fetchHealth: deps.fetchHealth, env: {} });
    did.push(smoke.ok ? 'smoke-passed' : 'smoke-failed');
    if (smoke.ok) {
      keep({ state: 'smoke-passed' }, { status: 'landed', mergedAt: AT });
      deps.install(mergeSha); did.push('install');
      return { did, smoke };
    }
    const failed = smoke.checks.filter((c) => !c.ok);
    keep({ state: 'smoke-failed', failed: failed.map((c) => c.name) });
    const { revertSha } = revertMergeOnMain({ git, mergeSha, build: b(), reason: failed.map((c) => `smoke: ${c.name}`).join(', '), tmp: () => mkdtempSync(join(w.dir, 'wt-')) });
    keep({ state: 'reverted', revertSha }); did.push('reverted');
    const fixBuild = await handToFableFix({ build: BUILD, smoke, mergeSha, revertSha, deps: { makeId: deps.makeId, store, writeBrief: deps.writeBrief, now: () => AT, pr: ORIGINAL_PR } });
    keep({ state: 'handed', fixBuild }); did.push('handed');
    keep({ state: STATUS }, { status: STATUS, fixMergeFailure: { at: AT, mergeSha, revertSha, failed: failed.map((c) => c.name), fixBuild } });
    did.push(STATUS);
    const a = await alertFixMergeFailed({ build: b(), failedChecks: failed.map((c) => ({ name: c.name, why: c.output.split('\n').at(-1) })), revertSha, fixBuild, send: deps.send });
    keep({ alert: { at: AT, key: a.key, sent: a.sent } }); did.push('alerted');
    return { did, smoke, revertSha, fixBuild };
  }
  return { did };
}

const pushes = (calls) => calls.filter((a) => a.includes('push'));

test('fix PR 1068 merged green, nothing in between: PR 1064 merges at once with zero CI runs, smoke passes, install runs', async (t) => {
  const w = world(t);
  const out = await tick(w);
  assert.deepEqual(out.did, ['merge-now', 'merged', 'smoke-passed', 'install']);
  assert.equal(w.gh.ciRuns.length, 0, 'no second CI run on the original');
  assert.deepEqual(w.gh.merges.map((m) => m.pr), [ORIGINAL_PR]);
  assert.ok(!w.gitCalls.some((a) => a[0] === 'merge-tree'), 'nothing landed in between: no clash check either');
  assert.equal(w.main(), w.gh.pr(ORIGINAL_PR).mergeSha, 'main is the merge of the original');
  assert.ok(w.onMain('feature.txt') && w.onMain('ci-fix.txt'), 'the fix and the original are both on main');
  assert.deepEqual(w.smokeRuns, ['lander', 'pipeline', 'account-switch'], 'the smoke test ran its three test checks (console health is the fourth)');
  assert.deepEqual(out.smoke.checks.map((c) => [c.name, c.ok]), [['lander', true], ['pipeline', true], ['account-switch', true], ['console-health', true]]);
  assert.deepEqual(w.installs, [w.gh.pr(ORIGINAL_PR).mergeSha], 'install continues, on the merge');
  assert.equal(w.store.get(BUILD).status, 'landed');
  assert.equal(w.alerts.length, 0); assert.equal(w.asked.length, 0); assert.equal(pushes(w.gitCalls).length, 0, 'nothing is reverted');
});

test('main moved after the fix, no clash: one in-memory clash check, then the original merges with zero CI runs', async (t) => {
  const w = world(t, { between: 'apart' });
  const before = w.main();
  const out = await tick(w);
  assert.deepEqual(out.did, ['clash-check', 'no-clash', 'merged', 'smoke-passed', 'install']);
  assert.equal(w.gitCalls.filter((a) => a[0] === 'merge-tree').length, 1);
  assert.equal(w.gh.ciRuns.length, 0);
  assert.equal(sh(w.origin, 'rev-parse', 'main^1'), before, 'the merge sits on top of the commit that landed in between');
  assert.ok(w.onMain('feature.txt') && w.onMain('elsewhere.txt'));
  assert.equal(w.installs.length, 1); assert.equal(w.store.get(BUILD).status, 'landed');
});

test('main moved after the fix with a clash: the conflict path, nothing merges, the smoke test never runs', async (t) => {
  const w = world(t, { between: 'clash' });
  const before = w.main();
  const out = await tick(w);
  assert.deepEqual(out.did, ['clash-check', 'conflict']);
  assert.deepEqual(out.files, ['app.txt'], 'the clash names the file');
  assert.equal(w.main(), before, 'main is untouched');
  assert.deepEqual(w.gh.merges, []); assert.equal(w.gh.pr(ORIGINAL_PR).state, 'open');
  assert.equal(sh(w.work, 'status', '--porcelain'), '', 'the clash check wrote nothing to the checkout');
  assert.deepEqual(w.smokeRuns, []); assert.deepEqual(w.installs, []); assert.equal(w.alerts.length, 0);
  const b = w.store.get(BUILD);
  assert.equal(b.status, 'pr-pulling-main', 'the original goes the checked way: main is pulled in first');
  assert.deepEqual(b.landing.afterFix, { state: 'clash', files: ['app.txt'] });
  // a second tick: the clash is on the record, nothing is tried again
  w.gitCalls.length = 0;
  assert.deepEqual((await tick(w)).did, []);
  assert.deepEqual(w.gh.merges, []); assert.equal(w.gitCalls.length, 0);
});

test('the fix PR not merged yet, or merged without green CI: the original waits, nothing merges', async (t) => {
  const open = world(t, { fixMerged: false });
  const a = await tick(open);
  assert.deepEqual(a.did, ['wait']); assert.match(a.reason, /fix PR 1068 has not merged yet/);
  const red = world(t, { fixGreen: false });
  const b = await tick(red);
  assert.deepEqual(b.did, ['wait']); assert.match(b.reason, /fix PR 1068 merged without green CI/);
  for (const w of [open, red]) { assert.deepEqual(w.gh.merges, []); assert.deepEqual(w.smokeRuns, []); assert.equal(w.store.get(BUILD).landing.afterFix, undefined); }
});

test('smoke fails after the merge: reverted on main, status fix-merge-failed, one Fable fix build from the ID maker, one alert', async (t) => {
  const w = world(t, { breaks: true });
  const out = await tick(w);
  assert.deepEqual(out.did, ['merge-now', 'merged', 'smoke-failed', 'reverted', 'handed', STATUS, 'alerted']);
  assert.equal(w.gh.ciRuns.length, 0);
  assert.deepEqual(out.smoke.checks.filter((c) => !c.ok).map((c) => c.name), ['pipeline']);
  const mergeSha = w.gh.pr(ORIGINAL_PR).mergeSha;

  // the merge is reverted on main: history kept, the build's files gone, the fix PR's file still there
  assert.equal(w.main(), out.revertSha);
  assert.equal(sh(w.origin, 'rev-parse', 'main^'), mergeSha, 'the revert sits on top of the merge');
  assert.ok(sh(w.origin, 'log', '-1', '--format=%B', 'main').includes(`This reverts commit ${mergeSha}.`));
  assert.ok(!w.onMain('feature.txt') && !w.onMain(BREAK), 'the original is off main');
  assert.ok(w.onMain('ci-fix.txt'), 'the fix PR stays on main');
  assert.equal(sh(w.origin, 'show', 'main:app.txt'), 'one\ntwo\nthree');
  assert.equal(pushes(w.gitCalls).length, 1);
  for (const a of pushes(w.gitCalls)) assert.ok(!a.some((x) => /^(-f|--force.*)$/.test(x) || /^\+/.test(x)), 'main is never force-pushed');
  // main works again: the same smoke test on the revert passes
  sh(w.work, 'fetch', '-q', 'origin'); sh(w.work, 'checkout', '-q', '--detach', 'origin/main');
  assert.equal((await runPostMergeSmoke({ cwd: w.work, run: w.deps.run, fetchHealth: w.deps.fetchHealth, env: {} })).ok, true, 'the smoke test passes on the reverted main');

  // the status and its record, through the store's own rule
  const b = w.store.get(BUILD);
  assert.equal(b.status, STATUS); assert.deepEqual(w.store.refused, []);
  assert.deepEqual(b.fixMergeFailure, { at: AT, mergeSha, revertSha: out.revertSha, failed: ['pipeline'], fixBuild: FIX_BUILD });

  // the Fable fix build: its id is the maker's answer, asked once
  assert.deepEqual(w.asked.map((a) => a.title), ['Fix skins 1']);
  assert.equal(out.fixBuild, FIX_BUILD); assert.deepEqual(w.store.created, [FIX_BUILD]);
  const fix = w.store.get(FIX_BUILD);
  assert.deepEqual(fix.fixFor, { build: BUILD, attempt: 1, failedHead: mergeSha, failedChecks: ['smoke: pipeline'] });
  assert.deepEqual(fix.steps.map((s) => s.model), ['Fable']); assert.equal(fix.status, 'building');
  assert.deepEqual(b.fixPrs.map((l) => [l.build, l.state]), [[FIX_BUILD, 'fix-pending']], 'the fix build is linked on the original');
  assert.equal(w.briefs.length, 1); assert.equal(w.briefs[0].id, FIX_BUILD);
  assert.ok(w.briefs[0].text.includes(mergeSha) && w.briefs[0].text.includes(out.revertSha) && w.briefs[0].text.includes('AssertionError: expected the queue, got nothing'), 'the brief names the merge, the revert and the failing output');

  // one alert: what broke and what was done
  assert.equal(w.alerts.length, 1);
  const [alert] = w.alerts;
  assert.equal(alert.key, `lander:fix-merge-failed:${BUILD}:${out.revertSha.slice(0, 12)}`);
  assert.equal(alert.severity, 'error'); assert.equal(alert.link, `row:${BUILD}`);
  assert.match(alert.title, /^Fix merge failed, reverted: Skins$/);
  assert.match(alert.body, /What broke: the smoke test on main failed right after the merge:\n• pipeline: AssertionError: expected the queue, got nothing/);
  assert.match(alert.body, new RegExp(`What was done: the merge is reverted on main \\(${out.revertSha.slice(0, 10)}\\); the build's status is fix-merge-failed; it is handed to Fable fix build ${FIX_BUILD}\\.`));
  assert.deepEqual(w.installs, [], 'nothing is installed from a reverted merge');

  // ── a second tick repeats nothing ──
  const mainBefore = w.main(); const builds = JSON.stringify(w.store.builds);
  w.gitCalls.length = 0; w.smokeRuns.length = 0;
  const again = await tick(w);
  assert.deepEqual(again.did, []);
  assert.equal(w.main(), mainBefore, 'no second revert'); assert.equal(pushes(w.gitCalls).length, 0);
  assert.deepEqual(w.gh.merges.map((m) => m.pr), [ORIGINAL_PR], 'no second merge'); assert.equal(w.gh.ciRuns.length, 0);
  assert.deepEqual(w.smokeRuns, [], 'no second smoke test');
  assert.equal(w.asked.length, 1, 'no second id'); assert.deepEqual(w.store.created, [FIX_BUILD]); assert.equal(w.briefs.length, 1);
  assert.equal(w.alerts.length, 1, 'no second alert');
  assert.equal(JSON.stringify(w.store.builds), builds, 'the store is as it was');
});

test('a tick that died after the merge runs the stages again without repeating one: same revert, same fix build, same alert key', async (t) => {
  const w = world(t, { breaks: true });
  const first = await tick(w);
  const mainBefore = w.main();
  // the lander died before it could record anything past the merge: the record is back at smoke-running
  const b = w.store.get(BUILD);
  b.status = 'merging-pr'; delete b.fixMergeFailure;
  b.landing.afterFix = { state: 'smoke-running', pr: ORIGINAL_PR, mergeSha: w.gh.pr(ORIGINAL_PR).mergeSha };
  w.gitCalls.length = 0;
  const again = await tick(w);
  assert.deepEqual(again.did, ['smoke-failed', 'reverted', 'handed', STATUS, 'alerted']);
  assert.equal(again.revertSha, first.revertSha, 'the revert on main is found, not made again');
  assert.equal(w.main(), mainBefore); assert.equal(pushes(w.gitCalls).length, 0);
  assert.equal(again.fixBuild, first.fixBuild, 'the fix build filed for this merge is taken');
  assert.equal(w.asked.length, 1, 'the maker is not asked twice'); assert.deepEqual(w.store.created, [FIX_BUILD]);
  assert.deepEqual(w.gh.merges.map((m) => m.pr), [ORIGINAL_PR]);
  assert.equal(new Set(w.alerts.map((a) => a.key)).size, 1, 'the alert carries the same key: the hub shows one');
  assert.equal(w.store.get(BUILD).status, STATUS);
  assert.deepEqual(w.store.get(BUILD).fixPrs.map((l) => l.build), [FIX_BUILD], 'one link on the original');
});

test('the status rule: fix-merge-failed is refused without the merge and its revert on record', (t) => {
  const w = world(t);
  const r = w.store.write(BUILD, { status: STATUS });
  assert.equal(r.ok, false); assert.match(r.why, /needs fixMergeFailure/);
  assert.equal(w.store.get(BUILD).status, 'merging-pr');
});

test('console health down after the merge is a smoke failure too: reverted and alerted with the health line', async (t) => {
  const w = world(t);
  Object.assign(w.health, { ok: false, status: 502, body: 'bad gateway' });
  const out = await tick(w);
  assert.deepEqual(out.did, ['merge-now', 'merged', 'smoke-failed', 'reverted', 'handed', STATUS, 'alerted']);
  assert.deepEqual(w.store.get(BUILD).fixMergeFailure.failed, ['console-health']);
  assert.ok(!w.onMain('feature.txt'));
  assert.equal(w.alerts.length, 1); assert.match(w.alerts[0].body, /• console-health: HTTP 502 bad gateway/);
});
