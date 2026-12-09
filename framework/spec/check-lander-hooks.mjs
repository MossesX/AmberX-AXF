#!/usr/bin/env node
/*
 * The two lander hooks of the Tighten Up Watchdog review and their pure core:
 *   rule 64  framework/core/step-groups.mjs + deploy/lander/hooks/step-groups.mjs  (pre-land: hold a PR with unmerged step groups; the splitter's free-slot line)
 *   rule 65  deploy/lander/hooks/main-moved.mjs                                    (tick: main moved under an open PR → the phone)
 * Everything runs on scratch git repos and scratch state: no builds store, no console, no network.
 *   node framework/spec/check-lander-hooks.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as G from '../core/step-groups.mjs';
import * as SG from '../../deploy/lander/hooks/step-groups.mjs';
import * as MM from '../../deploy/lander/hooks/main-moved.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'check-lander-hooks-'));
let n = 0; const fails = [];
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { fails.push(`${name}: ${e.message}`); } };

/* ------------------------------------------------------------------ scratch git */
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'Pat Example', GIT_AUTHOR_EMAIL: 'pat@example.test', GIT_COMMITTER_NAME: 'Pat Example', GIT_COMMITTER_EMAIL: 'pat@example.test', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
function scratchRepo(name) {
  const dir = join(tmp, name); mkdirSync(dir, { recursive: true });
  const git = (...args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: GIT_ENV }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const commit = (file, text, msg, env = {}) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text);
    const r1 = spawnSync('git', ['add', '-A'], { cwd: dir, env: GIT_ENV }); assert.equal(r1.status, 0);
    const r = spawnSync('git', ['commit', '-q', '-m', msg], { cwd: dir, encoding: 'utf8', env: { ...GIT_ENV, ...env } }); if (r.status !== 0) throw new Error(r.stderr);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main'); commit('README.md', 'x\n', 'start');
  return { dir, git, commit };
}
const node = (args, env = {}) => { const r = spawnSync(process.execPath, args, { cwd: REPO, encoding: 'utf8', env: { ...process.env, AXF_LANDER_NOTIFY: 'off', ...env } }); return { code: r.status, out: r.stdout, err: r.stderr }; };

/* ------------------------------------------------------------------ rule 64: the core */
const step = (id, status, extra = {}) => ({ id, status, branch: `claude/b--${id}`, ...extra });
const build = (steps, extra = {}) => ({ id: 'b', number: 'B-0001', title: 'A build', pr: '7', branch: 'lander/b', status: 'running-ci', steps, ...extra });

await t('core: steps group by label, then branch, then step', () => {
  const g = G.stepGroups({ steps: [{ id: 's1', group: 'a' }, { id: 's2', group: 'a', branch: 'x' }, { id: 's3', branch: 'y' }, { id: 's4', branch: 'y' }, { id: 's5' }, { nope: 1 }] });
  assert.deepEqual(g.map((x) => [x.key, x.by, x.steps.map((s) => s.id)]), [['group:a', 'group', ['s1', 's2']], ['branch:y', 'branch', ['s3', 's4']], ['step:s5', 'step', ['s5']]]);
  assert.deepEqual(G.stepGroups(null), []);
});

await t('core: every group in the PR → no hold; a build with no steps is never held', () => {
  const v = G.holdVerdict({ build: build([step('s1', 'in-pr', { prNumber: 7 }), step('s2', 'in-pr', { prNumber: 7 })]) });
  assert.equal(v.hold, false); assert.equal(v.reason, ''); assert.equal(v.merged, 2); assert.equal(v.total, 2); assert.equal(v.pr, 7); assert.equal(v.rule, 64);
  assert.equal(G.holdVerdict({ build: build([]) }).hold, false);
  assert.equal(G.holdVerdict({}).hold, false);
});

await t('core: unfinished, failed and finished-outside-the-PR groups hold, and the reason names the steps', () => {
  const v = G.holdVerdict({ build: build([step('s1', 'in-pr', { prNumber: 7 }), step('s2', 'building'), step('s3', 'failed'), step('s4', 'completed'), step('s5', 'ready'), step('s6', 'completed', { skip: true })]) });
  assert.equal(v.hold, true); assert.equal(v.total, 5); assert.equal(v.merged, 1);
  assert.deepEqual(v.unmerged.map((g) => [g.steps[0], g.state]), [['s2', 'unfinished'], ['s3', 'failed'], ['s4', 'waiting'], ['s5', 'unfinished']]);
  assert.match(v.reason, /^4 step groups of 5 are not merged into PR #7 \(2 not finished, 1 failed, 1 finished and not in the PR\): s2, s3, s4, s5$/);
  assert.equal(v.groups.find((g) => g.steps[0] === 's6').state, 'skipped');
  const one = G.holdVerdict({ build: build([step('s1', 'in-pr', { prNumber: 7 }), step('s2', 'building')]) });
  assert.match(one.reason, /^1 step group of 2 is not merged into PR #7/);
});

await t('core: git decides over the label', () => {
  const b = build([step('s1', 'in-pr', { prNumber: 7 }), step('s2', 'completed'), step('s3', 'building')]);
  // the label says in-pr, git says the branch is not in the head
  const a = G.holdVerdict({ build: b, inHead: { 'claude/b--s1': false, 'claude/b--s2': true, 'claude/b--s3': true } });
  assert.deepEqual(a.unmerged.map((g) => [g.steps[0], g.state]), [['s1', 'waiting'], ['s3', 'unfinished']]);
  assert.match(a.unmerged[0].why, /says in-pr but its branch is not in the PR's head/);
  // finished with its branch in the head is merged before the label catches up; a building step never is
  assert.equal(a.groups[1].state, 'merged');
  // git not asked for a branch: the label stands, for this PR only
  assert.equal(G.holdVerdict({ build: build([step('s1', 'in-pr', { prNumber: 7 })]) }).hold, false);
  assert.equal(G.holdVerdict({ build: build([step('s1', 'in-pr', { prNumber: 8 })]) }).hold, true);
});

await t('core: a group is one unit; an earlier merged PR and a later planned PR do not hold', () => {
  const shared = build([{ id: 's1', status: 'in-pr', prNumber: 7, branch: 'one' }, { id: 's2', status: 'building', branch: 'one' }]);
  const v = G.holdVerdict({ build: shared });
  assert.equal(v.total, 1); assert.deepEqual(v.unmerged[0].open, ['s2']);
  // size cap: s1 landed in PR 6, s2 is in PR 7, s3 is finished and goes into the next PR
  const capped = build([step('s1', 'in-pr', { prNumber: 6 }), step('s2', 'in-pr', { prNumber: 7 }), step('s3', 'completed')], { landing: { merged: [6] } });
  assert.equal(G.holdVerdict({ build: capped }).hold, true);
  const later = G.holdVerdict({ build: capped, laterPrs: true });
  assert.equal(later.hold, false); assert.deepEqual(later.groups.map((g) => g.state), ['merged', 'merged', 'later']);
  assert.equal(G.holdVerdict({ build: capped, later: ['s3'] }).hold, false);
  // a cap never excuses a step that is not finished, nor a label git contradicts
  assert.equal(G.holdVerdict({ build: build([step('s1', 'in-pr', { prNumber: 7 }), step('s2', 'building')]), laterPrs: true }).hold, true);
  assert.equal(G.holdVerdict({ build: build([step('s1', 'in-pr', { prNumber: 7 })]), laterPrs: true, inHead: { 'claude/b--s1': false } }).hold, true);
});

await t('core: the splitter\'s free-slot line', () => {
  assert.equal(G.FREE_SLOT_LINE, 'The splitter cuts a build into as many step groups as there are free slots; no two groups share a file.');
  assert.deepEqual([[5, 3], [2, 6], [4, 0], [0, 3], [3, -1]].map(([s, f]) => G.groupCount(s, f)), [3, 2, 1, 0, 1]);
  const b = build([step('s1', 'completed'), step('s2', 'ready'), step('s3', 'pending'), step('s4', 'building')]);
  const two = G.slotLine({ build: b, freeSlots: 1 });
  assert.equal(two.line, `${G.FREE_SLOT_LINE} 1 slot free: 1 step group of the 2 waiting can go out now.`);
  assert.deepEqual([two.groups, two.waiting, two.freeSlots, two.cut], [4, 2, 1, 1]);
  assert.match(G.slotLine({ build: b, freeSlots: 0 }).line, /No slot is free: 2 step groups wait for one\.$/);
  assert.equal(G.slotLine({ build: b }).line, G.FREE_SLOT_LINE);
  assert.match(G.slotLine({ build: build([step('s1', 'completed')]), freeSlots: 3 }).line, /3 slots free, no step group waits for one\.$/);
});

await t('core: groups that share a file are named', () => {
  const b = build([step('s1', 'ready', { files: ['deploy/lander/'] }), step('s2', 'ready', { files: ['deploy/lander/run.mjs'] }), step('s3', 'ready', { files: ['framework/core/x.mjs'] })]);
  assert.deepEqual(G.sharedFiles(b), [{ a: 'branch:claude/b--s1', b: 'branch:claude/b--s2', file: 'deploy/lander' }]);
  assert.deepEqual(G.sharedFiles(build([step('s1', 'ready', { files: ['a'] }), step('s2', 'ready', { files: ['b'] })])), []);
});

/* ------------------------------------------------------------------ the hook contract */
await t('contract: each hook exports { id, stage, run } and the same as default', () => {
  for (const [m, hookId, hookStage] of [[SG, 'step-groups', 'pre-land'], [MM, 'main-moved', 'tick']]) {
    assert.equal(m.id, hookId); assert.equal(m.stage, hookStage); assert.equal(typeof m.run, 'function');
    assert.deepEqual(Object.keys(m.default).sort(), ['id', 'run', 'stage']); assert.equal(m.default.run, m.run);
  }
  assert.ok(existsSync(join(REPO, 'deploy', 'lander', 'hooks', 'step-groups.mjs')) && existsSync(join(REPO, 'deploy', 'lander', 'hooks', 'main-moved.mjs')));
});

/* ------------------------------------------------------------------ rule 64: the hook on a real repo */
const r64 = scratchRepo('groups');
for (const s of ['s1', 's2', 's3']) { r64.git('checkout', '-q', '-b', `claude/b--${s}`, 'main'); r64.commit(`${s}.txt`, `${s}\n`, `step ${s}`); }
r64.git('checkout', '-q', '-b', 'lander/b', 'main'); r64.git('merge', '-q', '--no-ff', '-m', 'combine s1', 'claude/b--s1'); r64.git('merge', '-q', '--no-ff', '-m', 'combine s2', 'claude/b--s2');
const quiet = { freeSlots: 2, sizeCapLines: 0 };

await t('step-groups hook: a step branch that is not in the PR head holds the PR', async () => {
  const b = build([step('s1', 'in-pr', { prNumber: 7 }), step('s2', 'in-pr', { prNumber: 7 }), step('s3', 'in-pr', { prNumber: 7 })]);
  const r = await SG.run({ build: b, repo: r64.dir, ...quiet });
  assert.equal(r.ok, true); assert.equal(r.hold, true); assert.equal(r.result, 'hold'); assert.equal(r.evidence, 'git'); assert.equal(r.id, 'step-groups'); assert.equal(r.stage, 'pre-land');
  assert.match(r.reason, /^1 step group of 3 is not merged into PR #7 \(1 finished and not in the PR\): s3$/);
  assert.equal(r.slots.rule, G.FREE_SLOT_LINE);
});

await t('step-groups hook: once every branch is in the head it passes; a new commit on a step branch holds again', async () => {
  r64.git('checkout', '-q', 'lander/b'); r64.git('merge', '-q', '--no-ff', '-m', 'combine s3', 'claude/b--s3');
  const b = build([step('s1', 'in-pr', { prNumber: 7 }), step('s2', 'in-pr', { prNumber: 7 }), step('s3', 'completed')]);
  const r = await SG.run({ build: b, repo: r64.dir, ...quiet });
  assert.equal(r.hold, false); assert.equal(r.result, 'pass'); assert.equal(r.reason, ''); assert.equal(r.verdict.merged, 3);
  r64.git('checkout', '-q', 'claude/b--s2'); r64.commit('s2.txt', 'more\n', 'step s2, more');
  const again = await SG.run({ build: b, repo: r64.dir, ...quiet });
  assert.equal(again.hold, true); assert.deepEqual(again.verdict.unmerged.map((g) => g.steps[0]), ['s2']);
});

await t('step-groups hook: reads the build by id, never holds on what it cannot read, never throws', async () => {
  const b = build([step('s1', 'building')]);
  const r = await SG.run({ build: 'b', readBuild: async () => b, repo: r64.dir, ...quiet });
  assert.equal(r.hold, true); assert.equal(r.build, 'b');
  const none = await SG.run({ build: 'nope', readBuild: async () => null, repo: r64.dir, ...quiet });
  assert.deepEqual([none.ok, none.hold, none.result], [false, false, 'pass']); assert.match(none.reason, /no build nope/);
  const boom = await SG.run({ build: 'b', readBuild: async () => { throw new Error('store down'); } });
  assert.deepEqual([boom.ok, boom.hold], [false, false]); assert.match(boom.reason, /store down/);
  assert.equal((await SG.run({})).hold, false);
  // no PR branch in the checkout: the store's labels are what is left
  const noGit = await SG.run({ build: build([step('s1', 'in-pr', { prNumber: 7 })], { branch: 'lander/elsewhere' }), repo: r64.dir, ...quiet });
  assert.deepEqual([noGit.hold, noGit.evidence], [false, 'store']);
});

await t('step-groups hook: a size cap lets a finished group wait for the next PR', async () => {
  const b = build([step('s1', 'in-pr', { prNumber: 7 }), step('s9', 'completed')]);
  assert.equal((await SG.run({ build: b, repo: r64.dir, freeSlots: 0, sizeCapLines: 0 })).hold, true);
  assert.equal((await SG.run({ build: b, repo: r64.dir, freeSlots: 0, sizeCapLines: 4000 })).hold, false);
});

await t('step-groups CLI: check <build> exits 1 held, 0 may land, 2 on bad use', () => {
  const file = join(tmp, 'build-64.json');
  writeFileSync(file, JSON.stringify(build([step('s1', 'in-pr', { prNumber: 7 }), step('s2', 'in-pr', { prNumber: 7 }), step('s3', 'in-pr', { prNumber: 7 })])));
  const hook = join(REPO, 'deploy', 'lander', 'hooks', 'step-groups.mjs');
  const held = node([hook, 'check', 'b', '--build-file', file, '--repo', r64.dir, '--slots', '1']);
  assert.equal(held.code, 1, held.out + held.err); assert.match(held.out, /b · PR #7: HELD · 2 of 3 step group\(s\) merged/); assert.match(held.out, /The splitter cuts a build into as many step groups as there are free slots/);
  r64.git('checkout', '-q', 'lander/b'); r64.git('merge', '-q', '--no-ff', '-m', 'combine s2 again', 'claude/b--s2');
  const ok = node([hook, 'check', 'b', '--build-file', file, '--repo', r64.dir, '--slots', '1', '--json']);
  assert.equal(ok.code, 0, ok.out + ok.err); assert.equal(JSON.parse(ok.out).hold, false);
  assert.equal(node([hook, 'check']).code, 2); assert.equal(node([hook]).code, 2);
});

/* ------------------------------------------------------------------ rule 65: pure */
const landed = { id: 'other', number: 'B-0002', title: 'Other build', pr: '12', status: 'landed', landing: { merged: [12], lastMerge: { pr: 12, sha: 'f'.repeat(40) } } };
const open = { id: 'b', number: 'B-0001', title: 'A build', pr: '7', branch: 'lander/b', status: 'running-ci' };

await t('main-moved: the open PRs of the store', () => {
  const prs = MM.openPrs([open, landed, { id: 'x', pr: '', status: 'building' }, { id: 'gone', pr: '3', status: 'building', deleted: true }, { id: 'arch', pr: '4', status: 'archived' }, { id: 'm', pr: '5', status: 'merging-pr', landing: { merged: [5] } }, { id: 'c', pr: '6', status: 'failed', landing: { closed: [6] } }, { id: 'bld', pr: '#9', status: 'building' }]);
  assert.deepEqual(prs.map((p) => [p.build, p.pr]), [['b', 7], ['bld', 9]]);
  assert.deepEqual(MM.openPrs(null), []);
});

await t('main-moved: the log is parsed with its files', () => {
  const text = `\x1e${'a'.repeat(40)}\x1fPat Example\x1fGitHub\x1f2026-12-08T10:00:00+00:00\x1fFix the thing (#12)\x1fbody line\n\x1d\n\nsrc/a.mjs\nsrc/b.mjs\n\x1e${'b'.repeat(40)}\x1fx\x1fx\x1f2026-12-08T09:00:00+00:00\x1fBuilds live: 1 build change(s): b [skip ci]\x1f\x1d\n_claude/builds/origins.json\n`;
  const c = MM.parseLog(text);
  assert.equal(c.length, 2); assert.deepEqual(c[0].files, ['src/a.mjs', 'src/b.mjs']); assert.equal(c[0].author, 'Pat Example'); assert.equal(c[0].body, 'body line');
  assert.deepEqual([MM.prOfCommit(c[0]), MM.prOfCommit(c[1]), MM.prOfCommit({ subject: 'Merge pull request #44 from lander/x (lander: x)' })], [12, 0, 44]);
  assert.deepEqual(MM.parseLog(''), []);
});

await t('main-moved: who moved main: a build, a process or a person', () => {
  const c = (subject, extra = {}) => ({ sha: '1'.repeat(40), author: 'Pat Example', committer: 'GitHub', subject, body: '', files: [], ...extra });
  const viaLander = MM.whoMoved(c('Merge pull request #12 from lander/other (lander: other)'), [open, landed]);
  assert.deepEqual([viaLander.kind, viaLander.build, viaLander.pr], ['build', 'other', 12]); assert.equal(viaLander.line, 'build B-0002 Other build (PR #12), merged by the lander');
  assert.equal(MM.whoMoved(c('Other build (#12)', { sha: 'f'.repeat(40) }), [landed]).line, 'build B-0002 Other build (PR #12), merged by the lander');
  const hand = MM.whoMoved(c('Other build (#12)'), [{ ...landed, landing: { merged: [12], lastMerge: { pr: 12, sha: '1'.repeat(40), byHand: true } } }]);
  assert.equal(hand.line, 'build B-0002 Other build (PR #12), merged by hand');
  assert.equal(MM.whoMoved(c('Other build (#12)'), [{ ...landed, landing: { merged: [12] } }]).line, 'build B-0002 Other build (PR #12), merged by Pat Example');
  const proc = MM.whoMoved(c('Builds live: 3 build change(s): a, b, c [skip ci]', { author: 'x' }), [landed]);
  assert.deepEqual([proc.kind, proc.name], ['process', 'builds-live']);
  assert.equal(MM.whoMoved(c('Bump deps', { author: 'dependabot[bot]' }), []).kind, 'process');
  const pr = MM.whoMoved(c('CI: a change (#99)'), [landed]);
  assert.deepEqual([pr.kind, pr.name, pr.line], ['person', 'Pat Example', 'Pat Example, PR #99 (no build in the store has it)']);
  assert.equal(MM.whoMoved(c('quick fix'), []).line, 'Pat Example, pushed straight to main (no PR)');
});

await t('main-moved: the files decide what a status publish is, never the message', () => {
  const c = (subject, files) => ({ sha: '1'.repeat(40), author: 'x', committer: 'x', subject, body: '', files });
  assert.equal(MM.quietCommit(c('Builds live: 1 build change(s): b [skip ci]', ['_claude/THREADS.md', '_claude/builds/origins.json', '_claude/builds/shipped/b.json'])), true);
  assert.equal(MM.quietCommit(c('Builds live: 1 build change(s): b [skip ci]', ['_claude/builds/origins.json', 'deploy/lander/run.mjs'])), false);
  assert.equal(MM.quietCommit(c('anything', ['framework/plan/pending.json'])), true);
  assert.equal(MM.quietCommit(c('anything', [])), false);
  assert.equal(MM.quietCommit(c('Builds live: 1 build change(s): b [skip ci]', [])), true);
});

await t('main-moved: a move is read into what, why and who; a PR\'s own merge is not a move under it', () => {
  const commits = [
    { sha: '3'.repeat(40), author: 'x', committer: 'x', at: '', subject: 'Builds live: 1 build change(s): b [skip ci]', body: '', files: ['_claude/builds/origins.json'] },
    { sha: '2'.repeat(40), author: 'Pat Example', committer: 'GitHub', at: '', subject: 'Merge pull request #12 from lander/other (lander: other)', body: '', files: ['deploy/lander/run.mjs', 'framework/core/a.mjs', '_claude/builds/origins.json'] },
    { sha: '1'.repeat(40), author: 'Pat Example', committer: 'Pat Example', at: '', subject: 'hot fix', body: '', files: ['deploy/lander/git.mjs'] },
  ];
  const move = MM.readMove({ from: '0'.repeat(40), to: '3'.repeat(40), commits, builds: [open, landed], prs: [{ ...open, pr: 7, build: 'b', files: ['deploy/lander/run.mjs', 'x.mjs'] }, { build: 'other', pr: 12, number: 'B-0002', title: 'Other build', files: [] }] });
  assert.equal(move.quiet, false); assert.equal(move.commits.length, 2); assert.equal(move.statusCommits, 1);
  assert.deepEqual(move.files, ['deploy/lander/git.mjs', 'deploy/lander/run.mjs', 'framework/core/a.mjs']);
  assert.deepEqual(move.prs.map((p) => [p.pr, p.overlap]), [[7, ['deploy/lander/run.mjs']]]);
  const a = MM.movedAlert(move);
  assert.equal(a.title, 'Main moved under PR #7 (B-0001)'); assert.equal(a.key, `lander:main-moved:${'3'.repeat(12)}`); assert.equal(a.severity, 'error'); assert.equal(a.source, 'pipeline'); assert.equal(a.link, 'row:b');
  assert.match(a.body, /^What moved: main 000000000 → 333333333, 2 commits\. Under: PR #7 \(B-0001 A build\)\.\nWhat changed: 3 files: deploy\/lander \(2\), framework\/core \(1\)\.\nPR #7 changes 1 file main just changed: deploy\/lander\/run\.mjs\.\nWhy and who:\n/);
  assert.match(a.body, /• 222222222 Merge pull request #12 from lander\/other \(lander: other\)\. By: build B-0002 Other build \(PR #12\), merged by the lander\.\n• 111111111 hot fix\. By: Pat Example, pushed straight to main \(no PR\)\.$/);
  assert.deepEqual([a.meta.kind, a.meta.rule, a.meta.urgent, a.meta.prs, a.meta.by], ['lander.main-moved', 65, true, [7], ['build:other', 'person:Pat Example']]);
  assert.equal(a.body.includes('@'), false, 'no e-mail address goes to the phone');
  const hub = MM.hubPayload(a); assert.equal(hub.link, 'view:build-orchestrator'); assert.equal(hub.meta.target, 'row:b');
  // only status files moved, or only the PR's own merge: quiet
  assert.equal(MM.readMove({ from: 'a', to: 'b', commits: [commits[0]], builds: [open], prs: [{ ...open, build: 'b', pr: 7 }] }).quiet, true);
  assert.equal(MM.readMove({ from: 'a', to: 'b', commits: [commits[1]], builds: [open, landed], prs: [{ build: 'other', pr: 12 }] }).quiet, true);
  // no overlap is a warning; a rewritten main is always said
  assert.equal(MM.movedAlert(MM.readMove({ from: 'a', to: 'b', commits: [commits[2]], builds: [], prs: [{ build: 'b', pr: 7, files: [] }] })).severity, 'warning');
  const rewritten = MM.readMove({ from: 'a', to: 'b', commits: [], builds: [], prs: [{ build: 'b', pr: 7 }], rewritten: true });
  assert.equal(rewritten.quiet, false); assert.match(MM.movedAlert(rewritten).body, /Main was REWRITTEN/);
});

/* ------------------------------------------------------------------ rule 65: the hook on a real repo */
const r65 = scratchRepo('moved');
r65.git('checkout', '-q', '-b', 'lander/b', 'main'); r65.commit('deploy/lander/run.mjs', 'pr\n', 'the PR'); r65.git('checkout', '-q', 'main');
const stateFile = join(tmp, 'state', 'hooks', 'main-moved.json');
const sent = []; const send = async (a) => { sent.push(a); return true; };
const tick = (extra = {}) => MM.run({ repo: r65.dir, builds: [open, landed], stateFile, send, now: '2026-12-08T12:00:00.000Z', ...extra });
const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));

await t('main-moved hook: the first look only notes where main is', async () => {
  const r = await tick();
  assert.deepEqual([r.ok, r.hold, r.result, r.open, r.moved.length, sent.length], [true, false, 'pass', 1, 0, 0]);
  assert.equal(state().prs.b.main, r65.git('rev-parse', 'main')); assert.equal(state().prs.b.pr, 7);
  assert.equal((await tick()).moved.length, 0);
});

await t('main-moved hook: a status publish moves main without an alert', async () => {
  const sha = r65.commit('_claude/builds/origins.json', '{}\n', 'Builds live: 1 build change(s): b [skip ci]');
  const r = await tick();
  assert.equal(r.moved.length, 1); assert.equal(r.moved[0].quiet, true); assert.equal(sent.length, 0); assert.equal(state().prs.b.main, sha);
});

await t('main-moved hook: code on main under the open PR → one alert, at once, with what, why and who', async () => {
  const from = r65.git('rev-parse', 'main');
  r65.commit('deploy/lander/run.mjs', 'main\n', 'Lander: change the run loop (#12)');
  const to = r65.commit('framework/core/a.mjs', 'a\n', 'quick fix', { GIT_AUTHOR_NAME: 'Sam Sample' });
  const r = await tick();
  assert.equal(sent.length, 1); assert.equal(r.alerts.length, 1); assert.equal(r.alerts[0].sent, true);
  const a = sent[0];
  assert.equal(a.title, 'Main moved under PR #7 (B-0001)'); assert.equal(a.key, `lander:main-moved:${to.slice(0, 12)}`);
  assert.ok(a.body.startsWith(`What moved: main ${from.slice(0, 9)} → ${to.slice(0, 9)}, 2 commits. Under: PR #7 (B-0001 A build).`), a.body);
  assert.match(a.body, /What changed: 2 files: deploy\/lander \(1\), framework\/core \(1\)\./);
  assert.match(a.body, /PR #7 changes 1 file main just changed: deploy\/lander\/run\.mjs\./);
  assert.match(a.body, /quick fix\. By: Sam Sample, pushed straight to main \(no PR\)\./);
  assert.match(a.body, /Lander: change the run loop \(#12\)\. By: build B-0002 Other build \(PR #12\), merged by Pat Example\./);
  assert.equal(a.severity, 'error');
  assert.deepEqual(r.moved[0].prs, [7]); assert.equal(state().prs.b.main, to);
  assert.equal((await tick()).alerts.length, 0, 'the same move is said once');
  assert.equal(sent.length, 1);
});

await t('main-moved hook: an alert the console did not take is sent again, five times at most; dry runs write nothing', async () => {
  const before = r65.git('rev-parse', 'main');
  const to = r65.commit('framework/core/b.mjs', 'b\n', 'another fix');
  const dry = await tick({ dry: true });
  assert.equal(dry.alerts[0].why, 'dry run'); assert.equal(state().prs.b.main, before);
  let tries = 0; const down = async () => { tries++; return false; };
  for (let i = 1; i < MM.MAX_TRIES; i++) { const r = await tick({ send: down }); assert.equal(r.alerts[0].sent, false); assert.equal(state().prs.b.main, before, `try ${i} keeps the base`); assert.equal(state().prs.b.tries, i); }
  const last = await tick({ send: async () => { throw new Error('console down'); } });
  assert.equal(last.alerts[0].why, 'console down'); assert.equal(state().prs.b.main, to, 'after the last try the state moves on');
  assert.equal(tries, MM.MAX_TRIES - 1); assert.equal(sent.length, 1);
});

await t('main-moved hook: a PR that is no longer open is forgotten; one build can be asked alone; no main, no throw', async () => {
  r65.commit('framework/core/c.mjs', 'c\n', 'a third fix');
  const one = await tick({ build: 'other' });
  assert.deepEqual([one.open, one.moved.length], [0, 0]); assert.ok(state().prs.b, 'asking for one build leaves the others');
  const r = await tick({ builds: [{ ...open, status: 'landed' }, landed] });
  assert.deepEqual([r.open, r.moved.length], [0, 0]); assert.deepEqual(state().prs, {});
  const none = await MM.run({ repo: tmp, builds: [open], stateFile, send, git: () => ({ code: 1, out: '', err: 'not a repo' }) });
  assert.deepEqual([none.ok, none.hold], [false, false]); assert.match(none.reason, /no origin\/main/);
  const boom = await MM.run({ repo: r65.dir, store: { read: async () => { throw new Error('store down'); } }, stateFile, send });
  assert.deepEqual([boom.ok, boom.hold], [false, false]); assert.match(boom.reason, /store down/);
  assert.equal(sent.length, 1);
});

await t('main-moved hook: a rewritten main is always an alert', async () => {
  await tick(); // notes main for PR 7 again
  r65.git('reset', '-q', '--hard', 'HEAD~2'); const to = r65.commit('framework/core/z.mjs', 'z\n', 'rewrite');
  const r = await tick();
  assert.equal(r.moved[0].rewritten, true); assert.equal(sent.length, 2); assert.match(sent[1].body, /Main was REWRITTEN/); assert.equal(sent[1].severity, 'error'); assert.equal(state().prs.b.main, to);
});

await t('main-moved CLI: check <build> exits 1 moved, 0 not moved or status only, 2 when it cannot run', () => {
  const hook = join(REPO, 'deploy', 'lander', 'hooks', 'main-moved.mjs');
  const file = join(tmp, 'build-65.json'); writeFileSync(file, JSON.stringify(open));
  const env = { AXF_LANDER_DIR: join(tmp, 'cli-state') };
  const head = r65.git('rev-parse', 'main');
  const moved = node([hook, 'check', 'b', '--build-file', file, '--repo', r65.dir], env);
  assert.equal(moved.code, 1, moved.out + moved.err); assert.match(moved.out, /b · PR #7: MAIN MOVED \(compared with where the PR branch was cut\)/); assert.match(moved.out, /Why and who:/); assert.match(moved.out, /not sent \(check reads only; --send sends it\)/);
  assert.equal(existsSync(join(tmp, 'cli-state')), false, 'check writes no state');
  const same = node([hook, 'check', 'b', '--build-file', file, '--repo', r65.dir, '--from', head], env);
  assert.equal(same.code, 0, same.out + same.err); assert.match(same.out, /main did not move/);
  r65.commit('_claude/THREADS.md', 't\n', 'Builds live: 1 build change(s): b [skip ci]');
  const status = node([hook, 'check', 'b', '--build-file', file, '--repo', r65.dir, '--from', head, '--json'], env);
  assert.equal(status.code, 0, status.out + status.err); const j = JSON.parse(status.out); assert.deepEqual([j.moved, j.quiet, j.base], [true, true, '--from']);
  const off = node([hook, 'check', 'b', '--build-file', file, '--repo', r65.dir, '--send'], env);
  assert.equal(off.code, 1); assert.match(off.out, /not sent: notify is off/);
  const noPr = join(tmp, 'build-nopr.json'); writeFileSync(noPr, JSON.stringify({ id: 'b', status: 'building' }));
  assert.equal(node([hook, 'check', 'b', '--build-file', noPr, '--repo', r65.dir], env).code, 2);
  assert.equal(node([hook, 'check', 'b', '--build-file', file, '--repo', r65.dir, '--from', 'nope'], env).code, 2);
  assert.equal(node([hook, 'check'], env).code, 2);
});

rmSync(tmp, { recursive: true, force: true });
if (fails.length) { console.error(`check-lander-hooks: ${fails.length} failed, ${n} passed`); for (const f of fails) console.error(`  ✗ ${f}`); process.exit(1); }
console.log(`check-lander-hooks: ok (${n} checks: step-groups@1 core, hooks step-groups and main-moved)`);
