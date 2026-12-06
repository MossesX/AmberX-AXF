// node --test deploy/lander/test/fix-branch.test.mjs — fix-branch@1, end to end (Dec 2 2026): a fix build has ONE
// branch. The opener cuts it, the fix session pushes to it, and the PR's head is that same branch, so the fix the
// session pushed is what CI reads and what merges. (Before: the PR was opened on a lander/fix-… copy the session
// never pushed to.)
//
// Real: git (a bare origin and a clone), the lander's tick, the builds store (a file, through the store's own
// rules), the fix session's launch (deploy/lander/fix-session.mjs: worktree, brief), the launcher's hand-build hooks
// (framework/cli/hand-build.mjs start / exit) and the launcher's own branch check (deploy/claude-headless.sh).
// Faked: GitHub (it records each PR's head) and claude (a script in HOME/.local/bin that reads the brief on stdin,
// commits a fix and runs the push line the brief gives it). tmux is not used: the stand-in launcher runs the hooks
// and claude in the order deploy/claude-headless.sh does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TMP = mkdtempSync(join(tmpdir(), 'fix-branch-e2e-'));
process.on('exit', () => { try { rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ } });
// the builds store of this test: a file of its own, nothing published, no hooks (set before the store is loaded)
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(TMP, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_SHIPPED: 'off', AXF_DATA_DIR: 'off', AXF_CREW_SAY: 'off',
  AXF_PIPELINE_WORKTREES: join(TMP, 'worktrees'), AXF_MODEL_TRIAGE_DIR: join(TMP, 'triage'), AXF_LANDER_NOTIFY: 'off',
});
writeFileSync(process.env.AXF_BUILDS_STORE, '{"$axf":"builds@1","rev":1,"builds":[]}\n');

const { sh, repo, github, check, clock, base, onMain, holds } = await import('./helpers.mjs');
const { tick } = await import('../run.mjs');
const { makeStore } = await import('../store.mjs');
const FP = await import('../fix-pr.mjs');
const F = await import('../../../framework/core/fix-pr.mjs');
const { defaultFixPrSession } = await import('../fix-session.mjs');
const S = await import('../../../framework/cli/builds-store.mjs');
const core = await import('../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../framework/core/pipeline-status.mjs');
const hand = await import('../../../framework/cli/hand-build.mjs');
const pipeline2 = await import('../../../apps/console-web/plugins/build-orchestrator/pipeline2.mjs'); // axf-plugin:build-orchestrator

const headOf = (r, br) => { sh(r.work, 'fetch', '-q', 'origin'); return sh(r.work, 'rev-parse', `origin/${br}`); };
const show = (r, head, f) => { try { return sh(r.work, 'show', `${head}:${f}`); } catch { return ''; } };
const rec = (id) => S.readStoreNow().builds.find((b) => b.id === id);

/** A fake claude: the brief comes on stdin; it commits a fix in its worktree and runs the push line the brief names. */
const FAKE_CLAUDE = `#!/usr/bin/env bash
set -euo pipefail
brief="$(cat)"
push="$(grep -o 'git push [a-z]* HEAD:[A-Za-z0-9._/-]*' <<<"$brief" | head -1)"
[[ -n "$push" ]] || { echo "fake claude: the brief names no push line" >&2; exit 1; }
git rev-parse --abbrev-ref HEAD > "$FIX_E2E_OUT/session-branch.txt"
printf 'fixed by the fix session\\n' > fix.txt
git add fix.txt && git commit -q -m "Fix the red check (fake fix session)"
$push
printf '%s\\n' "\${push##*HEAD:}" > "$FIX_E2E_OUT/pushed-to.txt"
git rev-parse HEAD > "$FIX_E2E_OUT/fix-commit.txt"
echo '{"type":"result","subtype":"success","result":"done"}'
`;
/**
 * The launcher, without tmux: what deploy/claude-headless.sh does around a fix build's session, in its order. The
 * hand-build start hook, claude with the brief on stdin, the hand-build exit hook with claude's exit code.
 */
const STAND_IN_LAUNCHER = `#!/usr/bin/env bash
set -uo pipefail
name="" brief=""
while [[ $# -gt 0 ]]; do case "$1" in --name) name="$2"; shift 2 ;; --brief) brief="$2"; shift 2 ;; --) shift; break ;; *) shift ;; esac; done
[[ -n "\${AXF_FIX_BUILD:-}" && "$AXF_FIX_BUILD" == "$name" ]] || { echo "stand-in launcher: AXF_FIX_BUILD is not $name" >&2; exit 2; }
session="axf-$name--e2e"
node "${ROOT}framework/cli/hand-build.mjs" start --name "$name" --session "$session" --dir "$(pwd)" --brief "$brief" --model fable --by lander > "$FIX_E2E_OUT/hand-start.txt" 2>&1
"$HOME/.local/bin/claude" -p "$@" < "$brief" > "$FIX_E2E_OUT/claude.out" 2> "$FIX_E2E_OUT/claude.err"; st=$?
( cd "${ROOT}" && node framework/cli/hand-build.mjs exit --name "$name" --session "$session" --exit "$st" --by headless > "$FIX_E2E_OUT/hand-exit.txt" 2>&1 )
echo "started $session in $(pwd)"
`;

test('a fix build has one branch: the opener cuts it, the fix session pushes to it, and the PR the lander opens has it as its head', async () => {
  const r = repo({ 'claude/b': { 'b.txt': 'b\n' } });
  const out = join(TMP, 'out'); const home = join(TMP, 'home');
  mkdirSync(out, { recursive: true }); mkdirSync(join(home, '.local', 'bin'), { recursive: true }); mkdirSync(process.env.AXF_PIPELINE_WORKTREES, { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'claude'), FAKE_CLAUDE); chmodSync(join(home, '.local', 'bin', 'claude'), 0o755);
  const launcher = join(TMP, 'launcher.sh'); writeFileSync(launcher, STAND_IN_LAUNCHER); chmodSync(launcher, 0o755);

  // build `b`: a Pipeline 2.0 build at build-complete whose one CI run is red
  const now = clock();
  S.withStore((x) => { x.builds.push(core.normBuild({ id: 'b', title: 'Build B', flow: P2.FLOW, status: 'build-complete', statusAt: now(), statusBy: 'orchestrator', branch: 'claude/b', steps: [{ id: 's1', text: 's1', title: 's1', status: 'completed', branch: 'claude/b', statusAt: now() }] })); return x; }, { by: 'test', action: 'test:seed' });
  const failed = headOf(r, 'claude/b');
  const gh = github(r, (head) => [check('tests', head === failed ? 'failure' : 'success', { id: 7 })]); gh.logs[7] = 'FAIL tests: expected 1, got 2';
  const store = await makeStore({ repo: ROOT });
  const env = { ...process.env, HOME: home, FIX_E2E_OUT: out, GIT_CONFIG_GLOBAL: '/dev/null' };
  const launches = [];
  const real = defaultFixPrSession(r.s, { env, launcher });
  const fixPr = (job) => { launches.push({ branch: job.branch, fix: job.fix.id }); return real(job); };
  const opts = base(r, gh, store, now, { fixPr });
  const run = async () => { const o = await tick(opts); assert.equal(o.error, '', `the store refused nothing (${o.error})`); return o; };

  // ---- the lander: PR for b, CI red → the fix build is opened and its session runs
  for (let i = 0; i < 6 && !launches.length; i++) { await run(); now.add(2); }
  assert.equal(launches.length, 1, 'one fix session was launched');
  const b = rec('b'); const link = F.lastFixPr(b);
  assert.equal(b.failure?.retry, 'fix-pr'); assert.ok(link, 'the original carries the fix link');
  const fixId = link.build; const fix = rec(fixId);
  const branch = FP.fixBranchName('b', 1);

  // ---- one name, everywhere
  assert.equal(FP.fixBranchName(fixId), branch, 'the fix build\'s id and (build, attempt) name the same branch');
  assert.equal(link.branch, branch, 'the link on the original');
  assert.equal(launches[0].branch, branch, 'the branch the opener hands the session');
  assert.equal(FP.branchOf({ store, build: fixId }).branch, branch); assert.equal(FP.branchOf({ store, build: fixId }).from, 'record');
  assert.equal(FP.branchOf({ store, build: 'b', attempt: 1 }).branch, branch);
  assert.equal(hand.fixBranchOf(fixId).branch, branch, 'the launcher\'s hand-build hook reads the record');
  assert.equal(pipeline2.prBranch(fix), branch, 'the orchestrator\'s draft PR would be on it too');
  assert.equal(pipeline2.prBranch(b), 'lander/b', 'any other build keeps the lander\'s branch');
  // the CLI shell callers use prints the same value
  const cli = spawnSync(process.execPath, [join(ROOT, 'deploy/lander/fix-pr.mjs'), 'branch', fixId], { encoding: 'utf8', env });
  assert.equal(cli.status, 0, cli.stderr); assert.equal(cli.stdout.trim(), branch, '`fix-pr.mjs branch <fix build>`');
  const cli2 = spawnSync(process.execPath, [join(ROOT, 'deploy/lander/fix-pr.mjs'), 'branch', 'b', '--attempt', '1', '--json'], { encoding: 'utf8', env });
  assert.deepEqual(JSON.parse(cli2.stdout), { $axf: 'fix-branch@1', ok: true, build: fixId, branch, from: 'record' });

  // ---- the session: its worktree was on that branch and it pushed there, and only there
  assert.equal(readFileSync(join(out, 'session-branch.txt'), 'utf8').trim(), branch, `the session's worktree is on the fix branch (${readFileSync(join(out, 'claude.err'), 'utf8')})`);
  assert.equal(readFileSync(join(out, 'pushed-to.txt'), 'utf8').trim(), branch, 'the push line of the brief names the fix branch');
  const fixCommit = readFileSync(join(out, 'fix-commit.txt'), 'utf8').trim();
  assert.equal(headOf(r, branch), fixCommit, 'the fix branch on origin holds the session\'s commit');
  assert.match(readFileSync(join(r.s.dataDir, 'fix', `${fixId}.md`), 'utf8'), new RegExp(`Push only to \`${branch.replace(/[/.]/g, '\\$&')}\``), 'the brief says to push only there');
  const heads = sh(r.work, 'ls-remote', '--heads', 'origin').split('\n').map((l) => l.split('refs/heads/')[1]).sort();
  assert.deepEqual(heads, ['claude/b', branch, 'lander/b', 'main'].sort(), 'no other branch was made for the fix');
  // the hand-build hooks ran for the fix session: started on record, and a clean end handed it to the lander
  assert.match(readFileSync(join(out, 'hand-start.txt'), 'utf8'), new RegExp(`hand build ${fixId}`));
  assert.match(readFileSync(join(out, 'hand-exit.txt'), 'utf8'), /build-complete/);
  assert.equal(fix.status, 'build-complete', 'the session ended cleanly: over to the lander, nobody ticks it by hand');
  assert.equal(fix.branch, branch); assert.equal(fix.steps[0].branch, branch);

  // ---- the lander: the fix build's PR is opened on that branch, lands, and the original lands on top
  for (let i = 0; i < 30 && rec('b').status !== 'landed'; i++) { await run(); now.add(2); }
  const fixPrs = [...gh.prs.values()].filter((p) => p.head.ref !== 'lander/b');
  assert.equal(fixPrs.length, 1, `one PR for the fix (${[...gh.prs.values()].map((p) => p.head.ref).join(', ')})`);
  assert.equal(fixPrs[0].head.ref, branch, 'the PR\'s head is the branch the session pushed to');
  assert.ok(![...gh.prs.values()].some((p) => /^lander\/fix-/.test(p.head.ref)), 'no PR on a lander copy of the fix branch');
  // the head GitHub merged (the branch itself is deleted once it landed) holds the session's commit
  assert.ok(fixPrs[0].head.sha && holds(r, fixPrs[0].head.sha, fixCommit), 'the PR\'s head holds the fix commit');
  assert.equal(fixPrs[0].merged, true, 'the fix PR merged');
  assert.equal(rec(fixId).status, 'landed'); assert.equal(Number(rec(fixId).pr), fixPrs[0].number);
  assert.ok(holds(r, 'origin/main', fixCommit), 'main holds the session\'s commit');
  assert.equal(show(r, 'origin/main', 'fix.txt'), 'fixed by the fix session');
  assert.equal(rec('b').status, 'landed', 'the original landed on top of its fix'); assert.ok(onMain(r, 'b.txt'));
  assert.deepEqual(F.normFixPrs(rec('b').fixPrs).map((l) => [l.attempt, l.branch, l.pr, l.state]), [[1, branch, fixPrs[0].number, 'fix-landed']]);
  // every reader answers with that branch (fix-prs@1: REST, MCP, the CLI and voice read this record)
  assert.equal(FP.status({ store, build: 'b', slug: 'o/r' }).chain[0].branch, branch);
});

test('a fix session that pushes again after its PR is open reaches the PR: the head is the session\'s branch, not a copy', async () => {
  const r = repo({ 'claude/c': { 'c.txt': 'c\n' } });
  const now = clock();
  S.withStore((x) => { x.builds.push(core.normBuild({ id: 'c', title: 'Build C', flow: P2.FLOW, status: 'build-complete', statusAt: now(), statusBy: 'orchestrator', branch: 'claude/c', steps: [{ id: 's1', text: 's1', title: 's1', status: 'completed', branch: 'claude/c', statusAt: now() }] })); return x; }, { by: 'test', action: 'test:seed' });
  const failed = headOf(r, 'claude/c');
  // CI never finishes on the fix PR: it stays open while the session pushes a second time
  const gh = github(r, (head) => (head === failed ? [check('tests', 'failure', { id: 7 })] : 'running')); gh.logs[7] = 'FAIL tests';
  const store = await makeStore({ repo: ROOT });
  const push = (branch, f) => { sh(r.work, 'fetch', '-q', 'origin'); sh(r.work, 'checkout', '-q', '--detach', `origin/${branch}`); writeFileSync(join(r.work, f), `${f}\n`); sh(r.work, 'add', '-A'); sh(r.work, 'commit', '-q', '-m', `fix: ${f}`); sh(r.work, 'push', '-q', 'origin', `HEAD:${branch}`); const h = sh(r.work, 'rev-parse', 'HEAD'); sh(r.work, 'checkout', '-q', '--detach', 'origin/main'); return h; };
  let fixId = '';
  // a fix build opened before fix-branch@1: the orchestrator's draft PR sits on a lander copy that holds a start commit
  const oldCopy = async (id) => { sh(r.work, 'push', '-q', 'origin', `origin/main:refs/heads/lander/${id}`); return (await gh('POST', '/repos/o/r/pulls', { title: 'draft', head: `lander/${id}`, base: 'main', body: '' })).number; };
  let oldPr = 0;
  const fixPr = async (job) => { fixId = job.fix.id; oldPr = await oldCopy(fixId); push(job.branch, 'fix-1.txt'); S.setFlowStatus(fixId, 'completed', { step: 's1', by: 'headless', why: 'session ended cleanly' }); S.setFlowStatus(fixId, 'build-complete', { by: 'headless', why: 'the hand session ended cleanly' }); return { exit: 0, session: `axf-${job.fix.id}--e2e`, model: 'fable' }; };
  const opts = base(r, gh, store, now, { fixPr });
  const open = () => [...gh.prs.values()].find((p) => p.state === 'open' && p.head.ref !== 'lander/c' && p.number !== oldPr);
  for (let i = 0; i < 12 && !open(); i++) { const o = await tick(opts); assert.equal(o.error, ''); now.add(2); }
  const pr = open(); const branch = FP.fixBranchName('c', 1);
  assert.ok(pr, 'the fix PR is open'); assert.equal(pr.head.ref, branch);
  const second = push(branch, 'fix-2.txt');
  assert.equal(headOf(r, pr.head.ref), second, 'the second push is the PR\'s head: nothing sits between the session and its PR');
  assert.equal(rec(fixId).branch, pr.head.ref);
  // the PR on the old copy is closed and the copy is gone: one PR per fix build
  assert.equal(gh.prs.get(oldPr).state, 'closed', 'the PR on the lander copy was closed'); assert.equal(Number(rec(fixId).pr), pr.number);
  assert.equal(sh(r.work, 'ls-remote', '--heads', 'origin', `lander/${fixId}`), '', 'the lander copy of the fix branch is deleted');
});

test('the launcher starts a fix build\'s session only on the fix build\'s branch', () => {
  // deploy/claude-headless.sh, the real one: the branch check comes first, before a slot, tmux or claude is touched
  const r = repo({ 'claude/other': { 'o.txt': 'o\n' } });
  const dir = join(r.dir, 'wrong'); sh(r.work, 'worktree', 'add', '-q', '-B', 'claude/other-local', dir, 'origin/claude/other');
  writeFileSync(join(dir, 'brief.md'), '# Fix\n');
  const env = { ...process.env, HOME: join(TMP, 'home'), AXF_FIX_BUILD: 'fix-nobody-1', AXF_FIX_BRANCH: FP.fixBranchName('nobody', 1), AXF_SURFACE: 'lander', AXF_HAND_BUILDS: 'off', AXF_SLOTS: 'off' };
  // a tmux server of the test's own (TMUX dropped so a run from inside a session cannot reach that session's server):
  // if the launcher ever got past its branch check, its session must not land on the VPS's shared server
  env.TMUX_TMPDIR = join(TMP, 'tmux'); mkdirSync(env.TMUX_TMPDIR, { recursive: true, mode: 0o700 }); delete env.TMUX; delete env.TMUX_PANE;
  const out = spawnSync('bash', [join(ROOT, 'deploy/claude-headless.sh'), '--name', 'fix-nobody-1', '--brief', 'brief.md', '--log', 'run.log'], { cwd: dir, env, encoding: 'utf8', timeout: 120e3 });
  assert.equal(out.status, 2, `${out.stdout}${out.stderr}`);
  assert.match(out.stderr, /fix build fix-nobody-1 works on fix\/nobody-1 \(its PR's branch\); this worktree is on claude\/other-local: not started/);
  assert.ok(!existsSync(join(dir, 'run.log')), 'nothing was started');
});
