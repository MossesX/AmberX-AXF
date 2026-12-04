// node --test deploy/pipeline-autofixer/checks.test.mjs — the Pipeline Autofixer's standing checks (autofix-checks@1)
// with mocked GitHub and site answers: a fake world for runChecks, and the real checksWorld against a loopback fake
// GitHub API (GITHUB_API_URL) for the GitHub reads. No real GitHub, no real site, no build is filed; the record is
// written through data-files to a scratch plugin data folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from './checks.mjs';
import { decide, tick } from './watchdog.mjs';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const SITE = { target: 'site', label: 'Demo site', workflow: 'deploy.yml', branch: 'site', url: 'https://axf.amberxai.com' };
const run = (o = {}) => ({ id: 101, status: 'completed', conclusion: 'success', head_sha: 'abcdef1234567890', html_url: 'https://github.com/o/r/actions/runs/101', run_started_at: ago(30), updated_at: ago(25), ...o });

/** A fake world: GitHub, the builds store, the sites, the stop state, the launcher and the record, all in memory. */
function fakeWorld(o = {}) {
  const calls = { fixes: [], pr: [], writes: 0 };
  let doc = o.doc ?? null;
  const w = {
    slug: 'o/r',
    stop: async () => o.stop ?? { stopped: false, why: '' },
    hold: async () => o.hold ?? { held: false, reason: '' },
    landerPrs: async () => { if (o.landerError) throw new Error(o.landerError); return o.landerPrs ?? []; },
    pr: async (n) => { calls.pr.push(n); const s = o.prs?.[n]; if (!s) throw new Error(`no PR ${n}`); return s; },
    activeBuilds: async () => o.builds ?? [],
    openBuilds: async () => o.open ?? [],
    targets: async () => o.targets ?? [SITE],
    runs: async (wf) => o.runs?.[wf] ?? [],
    branch: async (b) => (o.branches && b in o.branches ? o.branches[b] : null),
    failedJobs: async () => o.jobs ?? [{ job: 'build-publish', step: 'Build' }],
    site: async (url) => o.sites?.[url] ?? { ok: true, status: 200 },
    startFix: async (brief) => { if (o.fixError) throw new Error(o.fixError); calls.fixes.push(brief); return { id: `fix-the-demo-site-publish-workflow-${calls.fixes.length}` }; },
    read: async () => doc,
    write: async (d) => { calls.writes += 1; doc = JSON.parse(JSON.stringify(d)); },
  };
  return { w, calls, doc: () => doc };
}
const pass = (o) => C.runChecks({ w: o.w, now: o.now ?? NOW, dry: !!o.dry, env: {} });

// ---------------------------------------------------------------- lander PRs mergeable but stalled

test('lander-pr-stalled: a clean, mergeable lander PR is remembered and flagged once it passes the limit', async () => {
  const pr = { number: 1097, head: 'lander/b', sha: 'aaa111', draft: false, mergeable: true, mergeableState: 'clean', url: 'u', title: 'B' };
  const f = fakeWorld({ landerPrs: [pr] });
  let d = await pass(f);
  assert.equal(d.checks['lander-pr-stalled'].state, 'pass', 'first seen: not stalled yet');
  assert.equal(d.memory.seen[1097].since, new Date(NOW).toISOString());
  d = await C.runChecks({ w: f.w, now: NOW + 16 * 60000, env: {} });
  const r = d.checks['lander-pr-stalled'];
  assert.equal(r.state, 'fail');
  assert.match(r.why, /#1097/);
  assert.equal(r.items[0].stalled, true);
  assert.equal(r.items[0].minutes, 16);
});

test('lander-pr-stalled: a new head restarts the clock; blocked, unknown and draft PRs are not stalled', () => {
  const seen = { 5: { sha: 'old', since: ago(60) } };
  const prs = [
    { number: 5, sha: 'new', mergeable: true, mergeableState: 'clean' },
    { number: 6, sha: 'x', mergeable: true, mergeableState: 'blocked' },
    { number: 7, sha: 'y', mergeable: null, mergeableState: 'unknown' },
    { number: 8, sha: 'z', draft: true, mergeable: true, mergeableState: 'clean' },
  ];
  const { result, seen: next } = C.evalLanderPrs({ prs, seen, now: NOW, stallMin: 15 });
  assert.equal(result.state, 'pass');
  assert.deepEqual(Object.keys(next), ['5']);
  assert.equal(next[5].since, new Date(NOW).toISOString());
});

test('lander-pr-stalled: a GitHub failure is an error result, the other checks still run', async () => {
  const f = fakeWorld({ landerError: 'GitHub 502: bad gateway' });
  const d = await pass(f);
  assert.equal(d.checks['lander-pr-stalled'].state, 'error');
  assert.match(d.checks['lander-pr-stalled'].why, /502/);
  assert.equal(d.checks['post-landing-deploy'].state, 'pass');
});

// ---------------------------------------------------------------- builds still active after all their PRs merged

test('build-active-after-merge: an active build whose PR, step and fix PRs all merged past the grace is flagged', async () => {
  const builds = [
    { id: 'b-stuck', title: 'Stuck', status: 'landing', pr: 10, steps: [{ id: 's1', prNumber: 11 }], fixPrs: [{ pr: 12 }] },
    { id: 'b-open', status: 'landing', pr: 20, steps: [{ id: 's1', prNumber: 21 }] },
    { id: 'b-fresh', status: 'running', pr: 30 },
    { id: 'b-done', status: 'complete', pr: 40 },
    { id: 'b-nopr', status: 'building', pr: '' },
  ];
  const prs = {
    10: { merged: true, mergedAt: ago(40) }, 11: { merged: true, mergedAt: ago(90) }, 12: { merged: true, mergedAt: ago(60) },
    20: { merged: false, mergedAt: '', state: 'open' }, 21: { merged: true, mergedAt: ago(90) },
    30: { merged: true, mergedAt: ago(3) }, 40: { merged: true, mergedAt: ago(500) },
  };
  const f = fakeWorld({ builds, prs });
  const d = await pass(f);
  const r = d.checks['build-active-after-merge'];
  assert.equal(r.state, 'fail');
  assert.deepEqual(r.items.map((x) => x.build), ['b-stuck']);
  assert.deepEqual(r.items[0].prs, [10, 11, 12]);
  assert.equal(r.items[0].minutes, 40, 'measured from the last merge');
  assert.ok(!f.calls.pr.includes(40), 'a finished build is not asked about');
  // a merged PR is remembered: the next pass does not ask GitHub again
  f.calls.pr.length = 0;
  await pass(f);
  assert.ok(!f.calls.pr.includes(10) && f.calls.pr.includes(20), `asked again: ${f.calls.pr}`);
});

test('build-active-after-merge: a PR GitHub did not answer for leaves its build unjudged', () => {
  const r = C.evalBuildsAfterMerge({ builds: [{ id: 'b', status: 'landing', pr: 1, steps: [{ prNumber: 2 }] }], prState: { 1: { merged: true, mergedAt: ago(99) } }, now: NOW });
  assert.equal(r.state, 'pass');
  assert.match(r.why, /1 not read/);
});

// ---------------------------------------------------------------- post-landing deploys

test('post-landing-deploy: green run, branch holds its build, site answers over HTTPS: pass', async () => {
  const f = fakeWorld({ runs: { 'deploy.yml': [run()] }, branches: { site: { sha: 's', message: 'Site build from abcdef1', date: ago(24) } } });
  const d = await pass(f);
  const r = d.checks['post-landing-deploy'];
  assert.equal(r.state, 'pass', r.why);
  assert.equal(r.items[0].parts.branch.ok, true);
  assert.equal(r.items[0].parts.site.ok, true);
  assert.equal(f.calls.fixes.length, 0);
});

test('post-landing-deploy: the site branch was not pushed by the green run: fail, no fix build', async () => {
  const f = fakeWorld({ runs: { 'deploy.yml': [run()] }, branches: { site: { sha: 's', message: 'Site build from 0000000', date: ago(300) } } });
  const r = (await pass(f)).checks['post-landing-deploy'];
  assert.equal(r.state, 'fail');
  assert.match(r.why, /older build/);
  assert.equal(f.calls.fixes.length, 0, 'only a red publish run files a fix build');
});

test('post-landing-deploy: the site does not answer over HTTPS: fail', async () => {
  const f = fakeWorld({ runs: { 'deploy.yml': [run()] }, branches: { site: { sha: 's', message: 'Site build from abcdef1', date: ago(24) } }, sites: { 'https://axf.amberxai.com': { ok: false, status: 0, error: 'ECONNREFUSED' } } });
  const r = (await pass(f)).checks['post-landing-deploy'];
  assert.equal(r.state, 'fail');
  assert.match(r.why, /does not answer: ECONNREFUSED/);
  const r2 = C.evalDeploy({ target: SITE, runs: [run()], branch: { message: 'abcdef1' }, site: { ok: false, status: 502 } });
  assert.match(r2.why, /answers 502/);
});

test('post-landing-deploy: a red publish run gets one fix build at once, through the ID maker and the launcher', async () => {
  const f = fakeWorld({ runs: { 'deploy.yml': [run({ conclusion: 'failure' })] } });
  const d = await pass(f);
  const r = d.checks['post-landing-deploy'];
  assert.equal(r.state, 'fail');
  assert.equal(f.calls.fixes.length, 1);
  assert.match(f.calls.fixes[0].title, /Fix the Demo site publish workflow \(run 101\)/);
  assert.match(f.calls.fixes[0].detail, /deploy\.yml ended failure on main at abcdef1/);
  assert.match(f.calls.fixes[0].detail, /build-publish › Build/);
  assert.deepEqual(r.actions.map((a) => [a.started, a.build]), [[true, 'fix-the-demo-site-publish-workflow-1']]);
  assert.equal(d.memory.fixes.site.build, 'fix-the-demo-site-publish-workflow-1');
  // still red on the next pass (even on a newer red run): no second fix build for the same streak
  f.w.runs = async () => [run({ id: 102, conclusion: 'failure' })];
  await pass(f);
  assert.equal(f.calls.fixes.length, 1);
  // green again ends the streak; the next red run gets a new fix build
  f.w.runs = async () => [run({ id: 103 })];
  f.w.branch = async () => ({ sha: 's', message: 'Site build from abcdef1', date: ago(1) });
  const g = await pass(f);
  assert.equal(g.checks['post-landing-deploy'].state, 'pass');
  assert.equal(g.memory.fixes.site, undefined);
  f.w.runs = async () => [run({ id: 104, conclusion: 'failure' })];
  await pass(f);
  assert.equal(f.calls.fixes.length, 2);
});

test('post-landing-deploy: an open build already on the workflow is adopted, not filed twice', async () => {
  const open = [{ id: 'fix-x-gallery-mockup-publish-workflow', title: 'Fix the X Gallery mockup publish workflow', status: 'queued' }, { id: 'other', title: 'Demo site colours', status: 'building' }];
  const XG = { target: 'xgallery-mockup', label: 'X Gallery mockup', workflow: 'xgallery-mockup.yml', branch: 'xgallery-mockup-site', url: 'https://demo.amberxai.com' };
  const f = fakeWorld({ targets: [XG], open, runs: { 'xgallery-mockup.yml': [run({ conclusion: 'failure' })] } });
  const d = await pass(f);
  assert.equal(f.calls.fixes.length, 0);
  assert.equal(d.memory.fixes['xgallery-mockup'].build, 'fix-x-gallery-mockup-publish-workflow');
  assert.match(d.checks['post-landing-deploy'].actions[0].why, /already open/);
  assert.equal(C.findOpenFix([{ ...open[0], status: 'complete' }], { ...XG, run: {} }), null, 'a finished one is not adopted');
});

test('post-landing-deploy: a failed launch is recorded and retried on the next pass', async () => {
  const f = fakeWorld({ runs: { 'deploy.yml': [run({ conclusion: 'failure' })] }, fixError: 'the console made no build ID' });
  const d = await pass(f);
  assert.equal(d.checks['post-landing-deploy'].actions[0].started, false);
  assert.match(d.checks['post-landing-deploy'].actions[0].error, /no build ID/);
  assert.equal(d.memory.fixes.site, undefined);
});

test('post-landing-deploy: a target GitHub did not answer for makes the check an error, never a pass', async () => {
  const f = fakeWorld();
  f.w.runs = async () => { throw new Error('GitHub 503'); };
  const r = (await pass(f)).checks['post-landing-deploy'];
  assert.equal(r.state, 'error');
  assert.equal(f.calls.fixes.length, 0);
});

test('post-landing-deploy: cancelled runs are skipped, a run still going is pending, not red', () => {
  const t = C.evalDeploy({ target: SITE, runs: [run({ id: 2, status: 'in_progress', conclusion: null }), run({ id: 1, conclusion: 'failure' })], site: { ok: true, status: 200 } });
  assert.equal(t.red, false); assert.equal(t.state, 'pending');
  const u = C.evalDeploy({ target: SITE, runs: [run({ id: 3, conclusion: 'cancelled' }), run({ id: 1 })], branch: { message: 'abcdef1' }, site: { ok: true, status: 200 } });
  assert.equal(u.run.id, 1); assert.equal(u.state, 'pass');
});

test('publishTargets: read from the workflow files, site address from deploy-log@1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-af-wf-'));
  try {
    writeFileSync(join(dir, 'deploy.yml'), 'jobs:\n  x:\n    steps:\n      - run: |\n          git init -q -b site\n          git push -f "https://x/r.git" site\n');
    writeFileSync(join(dir, 'xgallery-mockup.yml'), 'run: |\n  git init -q -b xgallery-mockup-site\n  git push -f "https://x/r.git" xgallery-mockup-site\n');
    writeFileSync(join(dir, 'android.yml'), 'run: npm test\n');
    const t = C.publishTargets({ dir, targets: { site: { label: 'Demo site', url: 'https://axf.amberxai.com' }, 'xgallery-mockup': { label: 'X Gallery mockup', url: 'https://demo.amberxai.com' } } });
    assert.deepEqual(t.map((x) => [x.workflow, x.target, x.branch, x.url]), [['deploy.yml', 'site', 'site', 'https://axf.amberxai.com'], ['xgallery-mockup.yml', 'xgallery-mockup', 'xgallery-mockup-site', 'https://demo.amberxai.com']]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // and this checkout's own workflows
  const real = C.publishTargets({ targets: { site: { url: 'https://axf.amberxai.com' }, 'xgallery-mockup': { url: 'https://demo.amberxai.com' } } });
  assert.ok(real.some((x) => x.workflow === 'deploy.yml' && x.branch === 'site'), JSON.stringify(real));
});

// ---------------------------------------------------------------- stop / hold first

test('stopped pipeline: the checks still look and record, nothing is started', async () => {
  const f = fakeWorld({ stop: { stopped: true, why: 'Dispatcher is off (switched off by Brett)' }, runs: { 'deploy.yml': [run({ conclusion: 'failure' })] } });
  const d = await pass(f);
  assert.equal(f.calls.fixes.length, 0);
  assert.equal(d.stop.stopped, true);
  assert.match(d.halted, /stopped/);
  assert.match(d.checks['post-landing-deploy'].actions[0].why, /not started: the pipeline is stopped/);
  assert.equal(d.memory.fixes.site, undefined, 'started on the first pass after the stop ends');
  f.w.stop = async () => ({ stopped: false });
  await pass(f);
  assert.equal(f.calls.fixes.length, 1);
});

test('main held: no fix build either', async () => {
  const f = fakeWorld({ hold: { held: true, reason: 'main is red after a CI skip' }, runs: { 'deploy.yml': [run({ conclusion: 'failure' })] } });
  const d = await pass(f);
  assert.equal(f.calls.fixes.length, 0);
  assert.match(d.halted, /main is held/);
});

test('an unreadable stop state counts as stopped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-af-stop-'));
  try {
    const w = C.checksWorld({ AXF_AUTOFIX_STOP_FILE: join(dir, 'missing.json') });
    assert.equal((await w.stop()).stopped, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the watchdog loop reads the stop first: held, nothing launched; a dry tick runs the checks dry', async () => {
  assert.equal(decide({ stop: { stopped: true, why: 'x' }, status: { run: {} }, now: NOW }).action, 'held');
  assert.equal(decide({ stop: { stopped: false }, status: { run: {} }, now: NOW }).action, 'launch');
  const f = fakeWorld({ runs: { 'deploy.yml': [run({ conclusion: 'failure' })] } });
  let launched = 0;
  const w = {
    p: { state: join(tmpdir(), `axf-af-none-${process.pid}.json`) }, checks: f.w, stop: async () => ({ stopped: true, why: 'Lander is off (the lander is paused)' }),
    status: () => ({ run: {} }), sessions: () => [], taskDue: () => false, follower: () => null, launch: () => { launched += 1; return { code: 0, out: '' }; }, af: () => ({ code: 0, out: '' }),
  };
  const res = await tick({ env: { AXF_AUTOFIX_NOW: new Date(NOW).toISOString() }, w, dry: true });
  assert.equal(res.action, 'held');
  assert.equal(launched, 0);
  assert.equal(res.checks.ran, true);
  assert.equal(f.calls.fixes.length, 0);
  assert.equal(f.calls.writes, 0, 'a dry tick writes nothing');
});

// ---------------------------------------------------------------- the record: data-store@1 and `checks --json`

test('the record goes through data-files (plugin data) and `checks --json` prints it without the memory', async () => {
  const data = mkdtempSync(join(tmpdir(), 'axf-af-data-'));
  const gh = await fakeGitHub();
  const env = { ...process.env, AXF_PLUGINS_DATA_DIR: data, AXF_DATA_URL: 'off', GITHUB_API_URL: gh.url, GITHUB_TOKEN: 'test-token', AXF_LAND_REPO_SLUG: 'o/r', AXF_AUTOFIX_STOP_FILE: join(data, 'stop.json'), AXF_AUTOFIX_HOLD_FILE: join(data, 'hold.json') };
  writeFileSync(env.AXF_AUTOFIX_STOP_FILE, '{"stopped":false}'); writeFileSync(env.AXF_AUTOFIX_HOLD_FILE, '{"held":false}');
  try {
    const w = { ...C.checksWorld(env, { folder: 'pipeline-autofixer' }), activeBuilds: async () => [{ id: 'b', status: 'landing', pr: 7 }], targets: async () => [SITE], site: async () => ({ ok: true, status: 200 }) };
    const doc = await C.runChecks({ env, w, now: NOW });
    assert.equal(doc.checks['lander-pr-stalled'].items[0].pr, 1097, 'lander PRs read from the fake GitHub');
    assert.equal(doc.checks['build-active-after-merge'].state, 'fail', 'PR 7 merged an hour ago on the fake GitHub');
    assert.equal(doc.checks['post-landing-deploy'].state, 'pass', doc.checks['post-landing-deploy'].why);
    assert.ok(gh.paths.some((p) => p.startsWith('/repos/o/r/actions/workflows/deploy.yml/runs')), gh.paths.join(' '));
    const file = JSON.parse(readFileSync(join(data, 'pipeline-autofixer', 'checks.json'), 'utf8'));
    assert.equal(file.$axf, 'autofix-checks@1');
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync(process.execPath, [new URL('./watchdog.mjs', import.meta.url).pathname, 'checks', '--json'], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(out.checks).sort(), C.CHECKS.map((c) => c.id).sort());
    assert.equal(out.memory, undefined);
    const t = spawnSync(process.execPath, [new URL('./watchdog.mjs', import.meta.url).pathname, 'checks'], { env, encoding: 'utf8' });
    assert.match(t.stdout, /fail\s+build-active-after-merge: b \(landing\)/);
  } finally { await gh.close(); rmSync(data, { recursive: true, force: true }); }
});

test('the launcher is found by what it is: the plugin with orchestrator.mjs and pipeline.mjs', () => {
  assert.match(C.launcherCli(), /\/pipeline\.mjs$/);
  assert.equal(C.launcherCli(join(tmpdir(), 'axf-no-such-root')), '');
});

test('the tick runs the checks at most every EVERY_MIN minutes', () => {
  assert.equal(C.due(null, NOW), true);
  assert.equal(C.due({ at: ago(1) }, NOW), false);
  assert.equal(C.due({ at: ago(4) }, NOW), true);
});

/** A loopback GitHub API: open lander PRs, PR details, workflow runs, the site branch. */
async function fakeGitHub() {
  const paths = [];
  const answers = {
    '/repos/o/r/pulls': [{ number: 1097, head: { ref: 'lander/b' } }, { number: 900, head: { ref: 'claude/x' } }],
    '/repos/o/r/pulls/1097': { number: 1097, head: { ref: 'lander/b', sha: 'aaa' }, draft: false, mergeable: true, mergeable_state: 'clean', html_url: 'u', title: 'B' },
    '/repos/o/r/pulls/7': { number: 7, state: 'closed', merged_at: ago(60) },
    '/repos/o/r/actions/workflows/deploy.yml/runs': { workflow_runs: [run()] },
    '/repos/o/r/branches/site': { commit: { sha: 's', commit: { message: 'Site build from abcdef1', committer: { date: ago(24) } } } },
  };
  const srv = createServer((req, res) => {
    const path = req.url.split('?')[0]; paths.push(req.url);
    if (req.headers.authorization !== 'Bearer test-token') { res.writeHead(401); res.end('{}'); return; }
    if (!(path in answers)) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"message":"Not Found"}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answers[path]));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, paths, close: () => new Promise((r) => srv.close(r)) };
}
