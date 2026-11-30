// Self-test of the fix cycle's land path: node apps/console-web/plugins/pipeline-autofixer/fix-cycle.test.mjs
// (test.mjs runs it too.) The autofixer merges its own fixes: fix-cycle.mjs runs as the headless session runs it, as
// a child process, against a scratch git checkout with a bare `origin` and a fake GitHub API on localhost. GitHub,
// the real repo, the builds store, axf-data and the console are never reached.
//   1. self-merge on green: one squash commit on main, no lander hand-off, no build filed, rows on both screens
//   2. a failed merge: main is pulled in, CI runs once on the new head, the merge is tried again
//   3. a clash with main: the merge is left open in the worktree, resolved, and the next land finishes it
//   4. red CI: never merged and never re-run on the same head; with main moved it retries on the new head by itself
//   5. the undo path: a merged fix is reverted on main through its own cycle; an unmerged one is closed
//   6. the runaway guard still stops a cycle that keeps failing
//   7. main's hold: only a cycle that fixes main merges while main is held
//   8. sweep: an autofix-* build queued with the lander earlier leaves its line; its PR is merged by the autofixer
//   9. verify: a healthy main keeps the fix; a main the fix turned red gets it reverted, through a held main too
//  10. a failed merge whose pull of main clashes is left open to resolve; a merge loop trips the guard, and undo is
//      still the way out
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const FIX_CYCLE = join(here, 'fix-cycle.mjs');
const AF = join(here, 'autofixer.mjs');
const REQUIRED = (() => { try { return JSON.parse(readFileSync(join(repoRoot, 'deploy', 'lander', 'config.json'), 'utf8')).requiredChecks || []; } catch { return []; } })();

let n = 0;
const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

const tmp = mkdtempSync(join(tmpdir(), 'autofix-cycle-test-'));
const origin = join(tmp, 'origin.git');
const checkout = join(tmp, 'checkout');
const scratch = join(tmp, 'github-side');
const planLog = join(tmp, 'plan.jsonl');
const holdFile = join(tmp, 'main-hold.json');
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n\tname = Test\n\temail = test@example.invalid\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
};
const gitOk = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv }).status === 0;

// ------------------------------------------------------------------------------------------- the scratch repository
mkdirSync(origin); git(origin, 'init', '--quiet', '--bare', '--initial-branch=main');
git(tmp, 'clone', '--quiet', origin, checkout);
writeFileSync(join(checkout, 'pipeline.txt'), 'line one\nline two\nline three\n');
git(checkout, 'add', '-A'); git(checkout, 'commit', '--quiet', '-m', 'Start'); git(checkout, 'push', '--quiet', 'origin', 'HEAD:main');
git(tmp, 'clone', '--quiet', origin, scratch);
const originSha = (ref) => { const r = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`], { cwd: origin, encoding: 'utf8', env: gitEnv }); return r.status === 0 ? r.stdout.trim() : ''; };
const mainFile = (f) => { const r = spawnSync('git', ['show', `main:${f}`], { cwd: origin, encoding: 'utf8', env: gitEnv }); return r.status === 0 ? r.stdout : null; };
/** A commit on main that did not come from the autofixer (another build landed). */
function pushToMain(file, text, message = 'Another build landed') {
  git(scratch, 'fetch', '--quiet', 'origin'); git(scratch, 'checkout', '--quiet', '-B', 'main', 'origin/main');
  writeFileSync(join(scratch, file), text); git(scratch, 'add', '-A'); git(scratch, 'commit', '--quiet', '-m', message); git(scratch, 'push', '--quiet', 'origin', 'HEAD:main');
  return originSha('main');
}

// --------------------------------------------------------------------------------------------- the fake GitHub API
const gh = {
  prs: new Map(), nextPr: 100, runs: new Map(), nextRun: 5000, calls: [], dispatches: 0, comments: [],
  redNext: 0,          // the next N heads CI sees for the first time go red
  onFirstRun: null,    // (sha) => void, once: called when CI first sees a head
  failMerges: [],      // [{ status, message, before? }]: scripted answers of the next merge calls
  mainRed: new Set(),  // commits on main whose push run failed (what verify reads as main's health)
};
const prView = (p) => ({ number: p.number, title: p.title, state: p.state, merged: p.merged, merge_commit_sha: p.merge_commit_sha, merged_at: p.merged_at, merged_by: p.merged ? { login: 'someone' } : null, html_url: `http://github.invalid/pull/${p.number}`, base: { ref: 'main' }, head: { ref: p.ref, sha: originSha(p.ref) || p.lastHead } });
function runFor(sha) {
  if (!gh.runs.has(sha)) {
    const red = gh.redNext > 0; if (red) gh.redNext -= 1;
    gh.runs.set(sha, { id: (gh.nextRun += 1), conclusion: red ? 'failure' : 'success', asked: 0 });
    if (gh.onFirstRun) { const f = gh.onFirstRun; gh.onFirstRun = null; f(sha); }
  }
  const r = gh.runs.get(sha); r.asked += 1; return r;
}
const onMain = (sha) => /^[0-9a-f]{40}$/.test(sha || '') && gitOk(origin, 'merge-base', '--is-ancestor', sha, 'refs/heads/main');
/** GitHub's side of a squash merge, on the bare origin. → { sha } or { status, message } */
function squash(p, body) {
  const head = originSha(p.ref);
  if (body.sha && body.sha !== head) return { status: 409, message: 'Head branch was modified. Review and try the merge again.' };
  git(scratch, 'fetch', '--quiet', 'origin'); git(scratch, 'checkout', '--quiet', '-B', 'main', 'origin/main'); git(scratch, 'reset', '--quiet', '--hard', 'origin/main');
  if (!gitOk(scratch, 'merge', '--squash', '--quiet', head)) { git(scratch, 'reset', '--quiet', '--hard', 'origin/main'); return { status: 405, message: 'Pull Request is not mergeable' }; }
  git(scratch, 'commit', '--quiet', '--allow-empty', '-m', `${body.commit_title || p.title}\n\n${body.commit_message || ''}`); git(scratch, 'push', '--quiet', 'origin', 'HEAD:main');
  return { sha: originSha('main') };
}
const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x'); const path = url.pathname; const body = raw ? JSON.parse(raw) : {};
    const send = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(json === undefined ? '' : JSON.stringify(json)); };
    gh.calls.push(`${req.method} ${path}`);
    try {
      if (req.headers.authorization !== 'Bearer test-token') return send(401, { message: 'Bad credentials' });
      let m;
      if (req.method === 'GET' && path === '/repos/o/r/pulls') {
        const ref = (url.searchParams.get('head') || '').split(':')[1];
        return send(200, [...gh.prs.values()].filter((p) => p.state === 'open' && p.ref === ref).map(prView));
      }
      if (req.method === 'POST' && path === '/repos/o/r/pulls') {
        const p = { number: (gh.nextPr += 1), title: body.title, body: body.body, ref: body.head, state: 'open', merged: false, merge_commit_sha: null, merged_at: null, lastHead: originSha(body.head) };
        gh.prs.set(p.number, p); return send(201, prView(p));
      }
      if ((m = path.match(/^\/repos\/o\/r\/pulls\/(\d+)$/))) {
        const p = gh.prs.get(Number(m[1])); if (!p) return send(404, { message: 'Not Found' });
        if (req.method === 'PATCH' && body.state === 'closed' && !p.merged) p.state = 'closed';
        return send(200, prView(p));
      }
      if (req.method === 'PUT' && (m = path.match(/^\/repos\/o\/r\/pulls\/(\d+)\/merge$/))) {
        const p = gh.prs.get(Number(m[1])); if (!p || p.state !== 'open') return send(405, { message: 'Pull Request is not open' });
        gh.merges = [...(gh.merges || []), { pr: p.number, method: body.merge_method, sha: body.sha }];
        const scripted = gh.failMerges.shift();
        if (scripted) { scripted.before?.(); return send(scripted.status, { message: scripted.message }); }
        p.lastHead = originSha(p.ref);
        const r = squash(p, body); if (r.status) return send(r.status, { message: r.message });
        Object.assign(p, { state: 'closed', merged: true, merge_commit_sha: r.sha, merged_at: new Date().toISOString() });
        return send(200, { sha: r.sha, merged: true, message: 'Pull Request successfully merged' });
      }
      if (req.method === 'GET' && /\/actions\/workflows\/[^/]+\/runs$/.test(path)) {
        const sha = url.searchParams.get('head_sha');
        if (onMain(sha)) { // a commit of main: its push run, which is not a PR head's run and is never counted as one
          const red = gh.mainRed.has(sha);
          return send(200, { workflow_runs: [{ id: 900000 + parseInt(sha.slice(0, 5), 16), head_sha: sha, head_branch: 'main', status: 'completed', conclusion: red ? 'failure' : 'success', created_at: new Date().toISOString(), html_url: 'http://github.invalid/runs/main', event: 'push' }] });
        }
        const r = runFor(sha);
        return send(200, { workflow_runs: [{ id: r.id, head_sha: sha, status: 'completed', conclusion: r.conclusion, created_at: new Date().toISOString(), html_url: `http://github.invalid/runs/${r.id}`, event: 'pull_request' }] });
      }
      if (req.method === 'POST' && /\/actions\/workflows\/[^/]+\/dispatches$/.test(path)) { gh.dispatches += 1; return send(204); }
      if (req.method === 'GET' && (m = path.match(/^\/repos\/o\/r\/commits\/([0-9a-f]+)\/check-runs$/))) {
        const r = gh.runs.get(m[1]);
        return send(200, { check_runs: (REQUIRED.length ? REQUIRED : ['CI']).map((name) => ({ name, status: 'completed', conclusion: r?.conclusion || 'success', started_at: new Date().toISOString() })) });
      }
      if (req.method === 'POST' && /\/issues\/\d+\/comments$/.test(path)) { gh.comments.push(body.body); return send(201, {}); }
      if (req.method === 'DELETE' && (m = path.match(/^\/repos\/o\/r\/git\/refs\/heads\/(.+)$/))) {
        const ref = decodeURIComponent(m[1]); const p = [...gh.prs.values()].find((x) => x.ref === ref); if (p) p.lastHead = originSha(ref) || p.lastHead;
        spawnSync('git', ['update-ref', '-d', `refs/heads/${ref}`], { cwd: origin, env: gitEnv }); return send(204);
      }
      return send(404, { message: `the fake GitHub has no ${req.method} ${path}` });
    } catch (e) { return send(500, { message: e.message }); }
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

// ------------------------------------------------------------------------------------------------ running the CLI
const env = {
  ...gitEnv, HOME: tmp, AXF_PLUGINS_DATA_DIR: join(tmp, 'plugins'), AXF_STATE: join(tmp, 'state.json'), AXF_DATA_URL: 'off', AXF_DATA_DIR: join(tmp, 'axf-data'),
  AXF_AUTOFIX_NOTIFY: 'off', AXF_PIPELINE_CONSOLE: 'off', AXF_SLOTS: 'off', AXF_CODE_REFRESH: 'off',
  AXF_AUTOFIX_REPO: checkout, AXF_AUTOFIX_WORKTREES: join(tmp, 'worktrees'), AXF_AUTOFIX_PLAN_LOG: planLog, AXF_AUTOFIX_POLL_SEC: '1', AXF_AUTOFIX_GH_RETRY_MS: '50',
  AXF_LAND_REPO_SLUG: 'o/r', AXF_LAND_GITHUB_API: `http://127.0.0.1:${server.address().port}`,
  AXF_GITHUB_APP_DIR: join(tmp, 'gh', 'github-app'), GITHUB_TOKEN_PAT: 'test-token', AXF_MAIN_HOLD_FILE: holdFile,
};
for (const k of ['AXF_AUTOFIX_RECORD', 'AXF_AUTOFIX_HOLD', 'AXF_AUTOFIX_GUARD_MAX', 'AXF_AUTOFIX_GUARD_WINDOW_MIN', 'AXF_AUTOFIX_LAND_RETRIES', 'AXF_AUTOFIX_MERGE_METHOD', 'AXF_AUTOFIX_NAME', 'AXF_AUTOFIX_NOW', 'AXF_TOKEN']) delete env[k];
/** One fix-cycle command. → { code, lines (the phase lines), phase(name) (the last line of that phase), err } */
const fc = (args, extra = {}) => new Promise((done) => {
  const c = spawn(process.execPath, [FIX_CYCLE, ...args], { env: { ...env, ...extra } });
  let out = ''; let err = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
  c.on('close', (code) => {
    const ls = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    done({ code, lines: ls, err, phase: (p) => ls.filter((l) => l.phase === p).pop(), phases: ls.map((l) => `${l.phase}:${l.ok ? 'ok' : 'fail'}`) });
  });
});
const af = (...args) => { const r = spawnSync(process.execPath, [AF, ...args, '--json'], { encoding: 'utf8', env }); try { return JSON.parse(r.stdout); } catch { return null; } };
const rows = () => { const a = af('activity', 'list'); return Array.isArray(a) ? a : a?.activities || []; };
const plan = () => (existsSync(planLog) ? readFileSync(planLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const said = (r) => `exit ${r.code} ${r.phases.join(' ')} ${r.lines.filter((l) => !l.ok).map((l) => l.error).join(' | ')} ${r.err.slice(-600)}`;
/** begin a cycle and write one file in its worktree. → the worktree */
async function beginWith(slug, file, text, args = []) {
  const b = await fc(['begin', slug, ...args]); assert.equal(b.code, 0, said(b));
  const wt = b.phase('begin').worktree; writeFileSync(join(wt, file), text); return wt;
}
const ciRuns = () => [...gh.runs.values()];

try {
  af('run', 'start', '--id', 'run-cycle-test'); af('run', 'state', 'running');

  await t('self-merge on green: the autofixer merges its own PR, squashed, with no lander and no build', async () => {
    const before = originSha('main');
    await beginWith('add-probe', 'probe.txt', 'a new probe\n', ['--probe', 'store-verify']);
    const r = await fc(['land', 'add-probe', '--title', 'Add a probe']);
    assert.equal(r.code, 0, said(r));
    assert.deepEqual(r.phases, ['commit:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok'], 'no hand-off phase, no waiting on anyone');
    const m = r.phase('merge');
    assert.deepEqual([m.self, m.by, m.method, m.branchDeleted], [true, 'autofixer', 'squash', true]);
    assert.equal(m.sha, originSha('main'), 'the merge line names the commit on main');
    assert.equal(mainFile('probe.txt'), 'a new probe\n', 'the fix is on main');
    assert.equal(git(origin, 'rev-list', '--count', `${before}..main`), '1', 'one squash commit');
    assert.equal(git(origin, 'rev-list', '--parents', '-n', '1', 'main').split(' ').length, 2, 'a squash commit has one parent');
    assert.match(git(origin, 'log', '-1', '--format=%s', 'main'), /^Add a probe \(#\d+\)$/);
    assert.deepEqual(gh.merges.at(-1), { pr: m.pr, method: 'squash', sha: r.phase('ci').sha }, 'pinned to the head CI went green on');
    assert.equal(originSha('autofix/add-probe'), '', 'its branch is gone from origin');
    assert.equal(ciRuns().every((x) => x.conclusion === 'success'), true);
    assert.equal(gh.dispatches, 0, 'the pull_request run was there: nothing dispatched');
    const rec = (await fc(['show', 'add-probe'])).phase('show').cycle;
    assert.deepEqual([rec.phase, rec.buildId, rec.selfMerged.sha, rec.selfMerged.method], ['merged', null, m.sha, 'squash'], 'no orchestrator build was filed');
    assert.equal(existsSync(join(tmp, 'plugins', 'build-orchestrator')), false, 'the builds store was never touched');
    const row = rows().find((a) => a.kind === 'merge');
    assert.ok(row && row.state === 'pass' && /Merge add-probe: PR #\d+, squash/.test(row.title), 'the merge is a row in the activity list');
    const acts = plan().filter((e) => /^Merge add-probe/.test(e.title || ''));
    assert.equal(acts.length, 1, 'and an action in the plan log Fixer Watch reads');
    assert.ok(plan().some((e) => e.kind === 'action-end' && e.id === acts[0].id && e.status === 'passed'));
  });

  await t('failed merge: main is pulled in, CI runs once on the new head, the merge is tried again', async () => {
    await beginWith('fix-timer', 'timer.txt', 'tick every minute\n');
    gh.failMerges.push({ status: 405, message: 'Base branch was modified. Review and try the merge again.', before: () => pushToMain('other.txt', 'someone else\n') });
    const runsBefore = gh.runs.size;
    const r = await fc(['land', 'fix-timer', '--title', 'Fix the timer']);
    assert.equal(r.code, 0, said(r));
    assert.deepEqual(r.phases, ['commit:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:fail', 'retry:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok']);
    const retry = r.phase('retry');
    assert.deepEqual([retry.reason, retry.attempt, retry.of], ['merge-failed', 1, 2]);
    const heads = r.lines.filter((l) => l.phase === 'ci').map((l) => l.sha);
    assert.notEqual(heads[0], heads[1], 'main moved, so the retry is a new head');
    assert.equal(gh.runs.size - runsBefore, 2, 'CI ran once per head');
    assert.deepEqual([mainFile('timer.txt'), mainFile('other.txt')], ['tick every minute\n', 'someone else\n'], 'both changes are on main');
    const titles = rows().map((a) => `${a.kind} ${a.state} ${a.title}`);
    assert.ok(titles.some((x) => /^merge fail Merge fix-timer/.test(x)), 'the failed merge is a row');
    assert.ok(titles.some((x) => /^action pass Retry fix-timer: merge of PR #\d+ failed, pulling main in \(retry 1 of 2\)/.test(x)), 'the retry is a row');
    assert.ok(titles.some((x) => /^merge pass Merge fix-timer/.test(x)), 'and so is the merge that went through');
    assert.ok(plan().some((e) => e.kind === 'action-start' && /^Retry fix-timer/.test(e.title)), 'the retry is in the plan log');
  });

  await t('a merge that keeps failing stops after its retries, with the same head never run through CI twice', async () => {
    await beginWith('fix-queue', 'queue.txt', 'first in, first out\n');
    const refuse = { status: 405, message: 'Required status check is expected' };
    gh.failMerges.push(refuse, { ...refuse }, { ...refuse });
    const r = await fc(['land', 'fix-queue', '--title', 'Fix the queue']);
    assert.equal(r.code, 1, said(r));
    assert.equal(r.phases.filter((p) => p === 'merge:fail').length, 4, 'three tries, then the failure itself');
    assert.equal(r.phases.filter((p) => p === 'retry:ok').length, 2);
    const head = r.phase('ci').sha;
    assert.equal(gh.runs.get(head).conclusion, 'success');
    assert.equal(new Set(r.lines.filter((l) => l.phase === 'ci').map((l) => l.sha)).size, 1, 'main did not move: one head, one CI run');
    assert.match(r.lines.at(-1).error, /Try another approach.*undo/);
    assert.equal(mainFile('queue.txt'), null, 'nothing reached main');
    const again = await fc(['land', 'fix-queue', '--title', 'Fix the queue']);
    assert.equal(again.code, 0, `the next land merges it: ${said(again)}`);
    assert.equal(mainFile('queue.txt'), 'first in, first out\n');
  });

  await t('a clash with main: the merge is left open in the worktree, resolved there, and the next land finishes', async () => {
    const wt = await beginWith('edit-line', 'pipeline.txt', 'line one\nline two, fixed by the autofixer\nline three\n');
    pushToMain('pipeline.txt', 'line one\nline two, changed by a build\nline three\n');
    const r = await fc(['land', 'edit-line', '--title', 'Fix line two']);
    assert.equal(r.code, 1, said(r));
    const stop = r.lines.at(-1);
    assert.deepEqual([stop.phase, stop.files, stop.worktree], ['pull-main', ['pipeline.txt'], wt]);
    assert.match(stop.error, /left open in .*resolve every file there/);
    assert.ok(/^<{7} /m.test(readFileSync(join(wt, 'pipeline.txt'), 'utf8')), 'the conflict is in the worktree to resolve');
    assert.equal(gh.calls.filter((c) => c === 'POST /repos/o/r/pulls').length, 3, 'no PR for a branch that does not merge');
    const early = await fc(['land', 'edit-line', '--title', 'Fix line two']);
    assert.equal(early.code, 1, said(early));
    assert.deepEqual([early.lines.at(-1).phase, early.lines.at(-1).files], ['commit', ['pipeline.txt']], 'conflict markers are never committed');
    writeFileSync(join(wt, 'pipeline.txt'), 'line one\nline two, changed by a build and fixed by the autofixer\nline three\n');
    const done = await fc(['land', 'edit-line', '--title', 'Fix line two']);
    assert.equal(done.code, 0, said(done));
    assert.equal(done.phase('commit').resolved, 'merge');
    assert.equal(mainFile('pipeline.txt'), 'line one\nline two, changed by a build and fixed by the autofixer\nline three\n');
    assert.ok(rows().some((a) => /^Resolved the merge of main in edit-line/.test(a.title) && a.state === 'pass'), 'the resolution is a row');
  });

  await t('red CI: never merged, never re-run on the same head; a new commit gets its own run', async () => {
    const wt = await beginWith('bad-fix', 'bad.txt', 'broken\n');
    gh.redNext = 1;
    const r = await fc(['land', 'bad-fix', '--title', 'A fix that fails CI']);
    assert.equal(r.code, 1, said(r));
    assert.deepEqual(r.phases, ['commit:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'ci:fail']);
    assert.match(r.lines.at(-1).error, /CI is red.*never re-run/);
    const redHead = r.lines.at(-1).sha; const mergesBefore = gh.merges.length;
    const same = await fc(['land', 'bad-fix', '--title', 'A fix that fails CI']);
    assert.deepEqual([same.code, same.lines.at(-1).phase, same.lines.at(-1).sha], [1, 'ci', redHead], 'the same head stays red: no second run decides otherwise');
    assert.equal(gh.dispatches, 0, 'and CI is not started again for it');
    assert.equal(gh.merges.length, mergesBefore, 'a red head is never merged');
    writeFileSync(join(wt, 'bad.txt'), 'working\n');
    const fixed = await fc(['land', 'bad-fix', '--title', 'A fix that fails CI', '--message', 'Make it work']);
    assert.equal(fixed.code, 0, said(fixed));
    assert.equal(mainFile('bad.txt'), 'working\n');
  });

  await t('red CI with main moved: main is pulled in and CI runs once on the new head, in the same land', async () => {
    await beginWith('late-fix', 'late.txt', 'late\n');
    gh.redNext = 1; gh.onFirstRun = () => pushToMain('moved.txt', 'main moved\n');
    const r = await fc(['land', 'late-fix', '--title', 'A fix on a stale main']);
    assert.equal(r.code, 0, said(r));
    assert.deepEqual(r.phases, ['commit:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'retry:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok']);
    assert.equal(r.phase('retry').reason, 'ci-red');
    assert.ok(rows().some((a) => /^Retry late-fix: CI red on [0-9a-f]{9} and main moved/.test(a.title)), 'the retry is a row');
    assert.deepEqual([mainFile('late.txt'), mainFile('moved.txt')], ['late\n', 'main moved\n']);
  });

  await t('undo: a merged fix is reverted on main through its own cycle, merged by the autofixer', async () => {
    assert.equal(mainFile('probe.txt'), 'a new probe\n');
    const r = await fc(['undo', 'add-probe', '--why', 'it clashes with the next fix']);
    assert.equal(r.code, 0, said(r));
    assert.deepEqual(r.phases, ['begin:ok', 'revert:ok', 'commit:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok', 'undo:ok']);
    assert.equal(mainFile('probe.txt'), null, 'the change is off main');
    assert.equal(mainFile('timer.txt'), 'tick every minute\n', 'and nothing else was touched');
    assert.match(git(origin, 'log', '-1', '--format=%s', 'main'), /^Revert autofix add-probe \(PR #\d+\) \(#\d+\)$/);
    const u = r.phase('undo');
    assert.deepEqual([u.merged, u.revertSlug], [true, 'revert-add-probe']);
    const rec = (await fc(['show', 'add-probe'])).phase('show').cycle;
    assert.deepEqual([rec.phase, rec.revertedBy, !!rec.revertedAt], ['reverted', 'revert-add-probe', true]);
    const titles = rows().map((a) => `${a.kind} ${a.state} ${a.title}`);
    assert.ok(titles.some((x) => /^fix pass Undo add-probe: revert PR #\d+/.test(x)), 'the undo is a row');
    assert.ok(titles.some((x) => /^merge pass Merge revert-add-probe/.test(x)), 'and its merge is a row');
    assert.ok(plan().some((e) => e.kind === 'action-start' && /^Undo add-probe/.test(e.title)), 'the undo is in the plan log');
    const twice = await fc(['undo', 'add-probe']);
    assert.deepEqual([twice.code, twice.phases], [0, ['undo:ok']], 'an undone change is not undone twice');
    const not = await fc(['undo', 'revert-add-probe']);
    assert.equal(not.code, 2, 'a revert is not undone');
  });

  await t('undo: a revert that clashes is left open to resolve, then lands', async () => {
    assert.equal(mainFile('timer.txt'), 'tick every minute\n');
    pushToMain('timer.txt', 'tick every minute\nand log it\n');
    const r = await fc(['undo', 'fix-timer']);
    assert.equal(r.code, 1, said(r));
    const stop = r.phase('revert');
    assert.deepEqual([stop.ok, stop.files, stop.revertSlug], [false, ['timer.txt'], 'revert-fix-timer']);
    writeFileSync(join(stop.worktree, 'timer.txt'), 'and log it\n');
    const done = await fc(['land', 'revert-fix-timer', '--title', 'Revert autofix fix-timer']);
    assert.equal(done.code, 0, said(done));
    assert.equal(done.phase('commit').resolved, 'revert');
    assert.equal(mainFile('timer.txt'), 'and log it\n');
    const rec = (await fc(['show', 'fix-timer'])).phase('show').cycle;
    assert.deepEqual([rec.phase, rec.revertedBy, !!rec.revertedAt], ['reverted', 'revert-fix-timer', true], 'the fix is on record as undone');
  });

  await t('undo: a fix that never merged has its PR closed and its worktree dropped', async () => {
    const wt = await beginWith('half-done', 'half.txt', 'half\n');
    gh.redNext = 1;
    const red = await fc(['land', 'half-done', '--title', 'Half a fix']); assert.equal(red.code, 1, said(red));
    const pr = red.lines.at(-1).pr;
    const r = await fc(['undo', 'half-done', '--why', 'another approach']);
    assert.equal(r.code, 0, said(r));
    assert.deepEqual([r.phases, r.phase('undo').merged], [['abandon:ok', 'undo:ok'], false]);
    assert.deepEqual([gh.prs.get(pr).state, gh.prs.get(pr).merged, existsSync(wt)], ['closed', false, false]);
    assert.equal(mainFile('half.txt'), null);
  });

  await t('a merged fix calls the host code refresh hook', async () => {
    const fix = readFileSync(join(here, 'fix-cycle.mjs'), 'utf8');
    assert.match(fix, /emit\('merge', true, [^\n]+\n\s+codeRefresh\(\);\n\s+return EXIT\.ok;/);
    assert.match(fix, /\[hook, 'pull', '--detach', '--from', 'autofixer', '--json'\]/);
  });

  await t('the runaway guard still stops a cycle that keeps failing', async () => {
    const { guard } = await import(new URL('./fix-cycle.mjs', import.meta.url).href);
    const now = Date.parse('2026-11-29T12:00:00Z'); const ago = (min) => ({ at: new Date(now - min * 60e3).toISOString() });
    assert.deepEqual(guard({ attempts: [] }, now), { tripped: false, count: 0, max: 6, windowMin: 360, freeAt: '' });
    assert.equal(guard({ attempts: [ago(1), ago(2), ago(3), ago(4), ago(5)] }, now).tripped, false, 'five failures: still free');
    const six = guard({ attempts: [ago(300), ago(5), ago(4), ago(3), ago(2), ago(1)] }, now);
    assert.deepEqual([six.tripped, six.count, six.freeAt], [true, 6, new Date(now + 60 * 60e3).toISOString()], 'six in the window: stopped until the oldest leaves it');
    assert.equal(guard({ attempts: [ago(400), ago(5), ago(4), ago(3), ago(2), ago(1)] }, now).tripped, false, 'an old failure no longer counts');

    const wt = await beginWith('loop', 'loop.txt', 'try 1\n');
    const g = { AXF_AUTOFIX_GUARD_MAX: '2' };
    gh.redNext = 2;
    const one = await fc(['land', 'loop', '--title', 'A fix that loops'], g); assert.deepEqual([one.code, one.lines.at(-1).phase], [1, 'ci'], said(one));
    writeFileSync(join(wt, 'loop.txt'), 'try 2\n');
    const two = await fc(['land', 'loop', '--title', 'A fix that loops'], g); assert.deepEqual([two.code, two.lines.at(-1).phase], [1, 'ci'], said(two));
    writeFileSync(join(wt, 'loop.txt'), 'try 3\n');
    const calls = gh.calls.length;
    const three = await fc(['land', 'loop', '--title', 'A fix that loops'], g);
    assert.deepEqual([three.code, three.phases], [5, ['guard:fail']], said(three));
    assert.match(three.lines[0].error, /failed 2 time\(s\).*park it.*different approach/);
    assert.equal(gh.calls.length, calls, 'a stopped cycle pushes nothing, opens nothing and starts no CI');
    assert.equal((await fc(['show', 'loop'], g)).phase('show').guard.tripped, true);
    const later = await fc(['land', 'loop', '--title', 'A fix that loops'], { ...g, AXF_AUTOFIX_GUARD_WINDOW_MIN: '0.0001' });
    assert.equal(later.code, 0, `once the window has passed the cycle goes on: ${said(later)}`);
  });

  await t('main held: a green fix waits; only a cycle that fixes main merges', async () => {
    writeFileSync(holdFile, JSON.stringify({ $axf: 'main-hold@1', state: 'red', since: new Date().toISOString(), skip: null, redSha: originSha('main'), fix: { session: '', build: '', startedAt: '', attempts: 0 }, patchedSha: '', repull: { requiredSince: '', done: [] } }));
    await beginWith('side-fix', 'side.txt', 'side\n', ['--probe', 'state-litter']);
    const r = await fc(['land', 'side-fix', '--title', 'A fix beside a red main']);
    assert.deepEqual([r.code, r.lines.at(-1).phase], [4, 'hold'], said(r));
    assert.match(r.lines.at(-1).error, /main is held/);
    assert.equal(mainFile('side.txt'), null, 'nothing lands on a held main');
    await beginWith('main-fix', 'mainfix.txt', 'green again\n', ['--probe', 'ci-main']);
    const fix = await fc(['land', 'main-fix', '--title', 'Fix main']);
    assert.equal(fix.code, 0, `the fix of main is let through: ${said(fix)}`);
    assert.equal(mainFile('mainfix.txt'), 'green again\n');
    rmSync(holdFile);
    const after = await fc(['land', 'side-fix', '--title', 'A fix beside a red main']);
    assert.equal(after.code, 0, said(after));
    assert.equal(mainFile('side.txt'), 'side\n', 'and the waiting fix merges once main is free');
  });

  await t('sweep: a build queued with the lander earlier leaves its line, and its open PR is merged by the autofixer', async () => {
    const storeEnv = { AXF_BUILDS_STORE: join(tmp, 'builds', 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_SHIPPED: 'off', AXF_DATA_DIR: 'off', AXF_BUILD_PROFILE: 'all' };
    mkdirSync(join(tmp, 'builds'), { recursive: true });
    const wt = await beginWith('old-fix', 'old.txt', 'queued before\n');
    gh.redNext = 1; // an open PR without a merge: the state an earlier version left behind while the lander had it
    const red = await fc(['land', 'old-fix', '--title', 'An older fix']); assert.equal(red.code, 1, said(red));
    const pr = red.lines.at(-1).pr;
    const seed = `
      const store = await import(${JSON.stringify(new URL('../../../../framework/cli/builds-store.mjs', import.meta.url).href)});
      const core = await import(${JSON.stringify(new URL('../../../../framework/plan/builds-store-core.mjs', import.meta.url).href)});
      const P2 = await import(${JSON.stringify(new URL('../../../../framework/core/pipeline-status.mjs', import.meta.url).href)});
      const at = new Date().toISOString(); const by = 'autofixer';
      const mk = (id, branch, pr) => {
        let step = P2.transition({ id: 's1', text: id, phase: 1, model: 'Opus', branch }, 'building', { at, by, kind: 'step', why: 'test' });
        step = P2.transition(step.rec, 'completed', { at, by, kind: 'step', why: 'test' });
        let b = P2.transition({ id, title: id, source: 'hand', branch, pr, profiles: ['all'], createdAt: at, updatedAt: at, flow: P2.FLOW, hand: { at, by }, notes: [], steps: [step.rec] }, 'building', { at, by, why: 'test' });
        b = P2.transition(b.rec, 'build-complete', { at, by, why: 'test' });
        if (!b.ok) throw new Error(b.why);
        return core.normBuild(b.rec, { now: at, profile: 'all' });
      };
      store.withStore((s) => { s.builds.push(mk('autofix-old-fix', 'autofix/old-fix', ${pr}), mk('someone-elses-build', 'claude/someone-elses-build', 7)); return s; }, { by, action: 'test' });
      console.log(JSON.stringify(store.loadStore().builds.map((b) => [b.id, b.status])));`;
    const seeded = spawnSync(process.execPath, ['--input-type=module', '-e', seed], { encoding: 'utf8', env: { ...env, ...storeEnv }, cwd: repoRoot });
    assert.equal(seeded.status, 0, seeded.stderr);
    assert.deepEqual(JSON.parse(seeded.stdout.trim().split('\n').pop()), [['autofix-old-fix', 'build-complete'], ['someone-elses-build', 'build-complete']]);
    const status = () => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', `const s = await import(${JSON.stringify(new URL('../../../../framework/cli/builds-store.mjs', import.meta.url).href)}); console.log(JSON.stringify(Object.fromEntries(s.loadStore().builds.map((b) => [b.id, b.status]))));`], { encoding: 'utf8', env: { ...env, ...storeEnv }, cwd: repoRoot }).stdout.trim().split('\n').pop());

    const dry = await fc(['sweep', '--dry-run'], storeEnv);
    assert.equal(dry.code, 0, said(dry));
    assert.deepEqual(dry.phase('sweep').builds.map((b) => [b.build, b.slug, b.pr, b.prState, b.closed]), [['autofix-old-fix', 'old-fix', pr, 'open', false]]);
    assert.equal(status()['autofix-old-fix'], 'build-complete', 'a dry run changes nothing');
    const r = await fc(['sweep'], storeEnv);
    assert.equal(r.code, 0, said(r));
    assert.deepEqual([r.phase('sweep').toLand, r.phase('sweep').builds[0].closed], [['old-fix'], true]);
    assert.deepEqual(status(), { 'autofix-old-fix': 'archived', 'someone-elses-build': 'build-complete' }, 'only its own queued build leaves the line');
    assert.equal((await fc(['sweep'], storeEnv)).phase('sweep').builds.length, 0, 'a second sweep finds nothing');
    writeFileSync(join(wt, 'old.txt'), 'queued before, landed by the autofixer\n');
    const done = await fc(['land', 'old-fix', '--title', 'An older fix'], storeEnv);
    assert.equal(done.code, 0, said(done));
    assert.equal(done.phase('merge').self, true);
    assert.equal(mainFile('old.txt'), 'queued before, landed by the autofixer\n');
  });

  await t('verify: a fix that left main healthy stays, and nothing is undone', async () => {
    await beginWith('good-fix', 'good.txt', 'good\n');
    const l = await fc(['land', 'good-fix', '--title', 'A good fix']); assert.equal(l.code, 0, said(l));
    const prs = gh.prs.size;
    const r = await fc(['verify', 'good-fix']);
    assert.deepEqual([r.code, r.phases], [0, ['main-health:ok', 'verify:ok']], said(r));
    assert.equal(r.phase('main-health').sha, l.phase('merge').sha, "main's own run on the merge commit judges");
    assert.equal(gh.prs.size, prs, 'no revert PR');
    assert.equal(mainFile('good.txt'), 'good\n');
  });

  await t('verify: a fix that turned main red is reverted by the autofixer itself, through a held main', async () => {
    await beginWith('breaks-main', 'breaks.txt', 'this breaks main\n');
    const l = await fc(['land', 'breaks-main', '--title', 'A fix that breaks main']); assert.equal(l.code, 0, said(l));
    const merged = l.phase('merge').sha;
    gh.mainRed.add(merged); // main's CI fails on the merge commit, and a red main is held
    writeFileSync(holdFile, JSON.stringify({ $axf: 'main-hold@1', state: 'red', since: new Date().toISOString(), skip: null, redSha: merged, fix: { session: '', build: '', startedAt: '', attempts: 0 }, patchedSha: '', repull: { requiredSince: '', done: [] } }));
    try {
      const r = await fc(['verify', 'breaks-main']);
      assert.equal(r.code, 1, `the verify failed, whatever the undo did: ${said(r)}`);
      assert.deepEqual(r.phases, ['main-health:fail', 'verify:fail', 'begin:ok', 'revert:ok', 'commit:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok']);
      const m = r.phase('merge');
      assert.deepEqual([m.slug, m.self, m.method], ['revert-breaks-main', true, 'squash'], 'the revert is merged by the autofixer, not queued');
      assert.equal(mainFile('breaks.txt'), null, 'main no longer holds the change');
      assert.match(git(origin, 'log', '-1', '--format=%s', 'main'), /^Revert autofix breaks-main \(PR #\d+\) \(#\d+\)$/);
      const rec = (await fc(['show', 'breaks-main'])).phase('show').cycle;
      assert.deepEqual([rec.phase, rec.revertedBy, rec.verify.ok], ['reverted', 'revert-breaks-main', false]);
      const titles = rows().map((a) => `${a.kind} ${a.state} ${a.title}`);
      assert.ok(titles.some((x) => /^fix pass Undo breaks-main: revert PR #\d+/.test(x)), 'the undo is a row');
      assert.ok(titles.some((x) => /^merge pass Merge revert-breaks-main/.test(x)), 'and so is its merge');
    } finally { rmSync(holdFile, { force: true }); }
  });

  await t('failed merge, and the pull of main clashes: left open in the worktree, resolved, then merged', async () => {
    const base = mainFile('pipeline.txt');
    const wt = await beginWith('race', 'pipeline.txt', base.replace('line three', 'line three, fixed by the autofixer'));
    gh.failMerges.push({ status: 405, message: 'Base branch was modified. Review and try the merge again.', before: () => pushToMain('pipeline.txt', base.replace('line three', 'line three, changed by a build')) });
    const r = await fc(['land', 'race', '--title', 'Fix line three']);
    assert.equal(r.code, 1, said(r));
    assert.deepEqual(r.phases, ['commit:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:fail', 'retry:ok', 'pull-main:fail']);
    assert.deepEqual([r.lines.at(-1).files, r.lines.at(-1).worktree], [['pipeline.txt'], wt]);
    const greenHead = r.phase('ci').sha;
    writeFileSync(join(wt, 'pipeline.txt'), base.replace('line three', 'line three, changed by a build and fixed by the autofixer'));
    const done = await fc(['land', 'race', '--title', 'Fix line three']);
    assert.equal(done.code, 0, said(done));
    assert.deepEqual(done.phases, ['commit:ok', 'pull-main:ok', 'push:ok', 'pr:ok', 'ci:ok', 'merge:ok']);
    assert.equal(done.phase('commit').resolved, 'merge');
    assert.notEqual(done.phase('ci').sha, greenHead, 'the resolved head is a new head with its own CI run');
    assert.equal(done.phase('pr').pr, r.phase('pr').pr, 'the same PR carries it');
    assert.match(mainFile('pipeline.txt'), /line three, changed by a build and fixed by the autofixer/);
  });

  await t('the guard stops a merge loop too, and undo is still the way out', async () => {
    await beginWith('jam', 'jam.txt', 'jam\n');
    const g = { AXF_AUTOFIX_GUARD_MAX: '2' }; const refuse = { status: 405, message: 'Required status check is expected' };
    gh.failMerges.push(refuse, { ...refuse });
    for (const n of [1, 2]) {
      const r = await fc(['land', 'jam', '--title', 'A fix that never merges', '--retries', '0'], g);
      assert.deepEqual([r.code, r.lines.at(-1).phase, r.phases.includes('retry:ok')], [1, 'merge', false], `land ${n}: ${said(r)}`);
    }
    const merges = gh.merges.length; const runs = gh.runs.size;
    const stopped = await fc(['land', 'jam', '--title', 'A fix that never merges'], g);
    assert.deepEqual([stopped.code, stopped.phases], [5, ['guard:fail']], said(stopped));
    assert.deepEqual([gh.merges.length, gh.runs.size], [merges, runs], 'a stopped cycle tries no merge and starts no CI');
    assert.equal(gh.failMerges.length, 0);
    const pr = (await fc(['show', 'jam'], g)).phase('show').pr;
    const out = await fc(['undo', 'jam', '--why', 'another approach'], g);
    assert.deepEqual([out.code, gh.prs.get(pr).state, gh.prs.get(pr).merged], [0, 'closed', false], `the guard never blocks an undo: ${said(out)}`);
    await beginWith('jam-again', 'jam.txt', 'jam, another way\n');
    const other = await fc(['land', 'jam-again', '--title', 'The same fix another way'], g);
    assert.equal(other.code, 0, `another approach is its own cycle and lands: ${said(other)}`);
    assert.equal(mainFile('jam.txt'), 'jam, another way\n');
  });

  await t('nothing ever pushes to main, skips CI or leaves a row running', async () => {
    assert.equal(gh.merges.every((m) => m.method === 'squash' && gh.runs.get(m.sha)?.conclusion === 'success'), true, 'every merge call was a squash pinned to a head CI passed');
    assert.equal(ciRuns().length > 10 && gh.dispatches === 0, true);
    assert.deepEqual(rows().filter((a) => a.state === 'running').map((a) => a.title), [], 'every row is closed');
    const starts = plan().filter((e) => e.kind === 'action-start').map((e) => e.id); const ends = new Set(plan().filter((e) => e.kind === 'action-end').map((e) => e.id));
    assert.deepEqual(starts.filter((id) => !ends.has(id)), [], 'every plan-log action has ended');
    assert.equal(starts.every((id) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)), true, 'plan-log ids are fixer-run@1 ids');
  });
} finally {
  await new Promise((r) => server.close(r));
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`pipeline-autofixer fix-cycle self-test: ${n} tests passed`);
