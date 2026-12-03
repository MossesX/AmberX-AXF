// node --test deploy/lander/revert-merge.test.mjs — the revert of a failed merge and the hand-off to a Fable fix.
// The revert runs against a scratch origin and clone (real git, nothing outside the temp folder) and against a fake
// git runner; the hand-off runs with a fake maker, a fake store and a fake brief writer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIX_MERGE_BRIEF_TEMPLATE, FIX_MERGE_MODEL, fixMergeBrief, handToFableFix, revertMergeOnMain, revertMessage, smokeChecks } from './revert-merge.mjs';
import { makeBuildId } from '../../framework/core/build-id.mjs';

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const makeGit = (cwd, calls = []) => (args, o = {}) => {
  calls.push(args);
  const r = spawnSync('git', args, { cwd: o.cwd || cwd, encoding: 'utf8', env: ENV });
  return { code: r.status ?? 1, out: (r.stdout || '').replace(/\s+$/, ''), err: (r.stderr || '').trim() };
};
const sh = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: ENV }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const commit = (cwd, file, text, msg) => { writeFileSync(join(cwd, file), text); sh(cwd, 'add', '-A'); sh(cwd, 'commit', '-q', '-m', msg); return sh(cwd, 'rev-parse', 'HEAD'); };

/** A scratch origin with main, and a clone where a build branch is merged into main (a merge commit) and pushed. */
function repo(t, { squash = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axf-revert-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, 'origin.git'); const work = join(dir, 'work');
  sh(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  sh(dir, 'clone', '-q', origin, work);
  sh(work, 'checkout', '-q', '-b', 'main');
  commit(work, 'base.txt', 'one\ntwo\nthree\n', 'base');
  sh(work, 'push', '-q', 'origin', 'main');
  sh(work, 'checkout', '-q', '-b', 'build');
  commit(work, 'feature.txt', 'feature\n', 'the build');
  commit(work, 'base.txt', 'one\nTWO\nthree\n', 'the build changes base');
  sh(work, 'checkout', '-q', 'main');
  if (squash) { sh(work, 'merge', '-q', '--squash', 'build'); sh(work, 'commit', '-q', '-m', 'the build (squashed)'); } else sh(work, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #7 from build', 'build');
  const mergeSha = sh(work, 'rev-parse', 'HEAD');
  sh(work, 'push', '-q', 'origin', 'main');
  const calls = [];
  return { dir, origin, work, mergeSha, calls, git: makeGit(work, calls), tmp: () => mkdtempSync(join(dir, 'wt-')), onMain: (f) => spawnSync('git', ['cat-file', '-e', `main:${f}`], { cwd: origin }).status === 0, main: () => sh(origin, 'rev-parse', 'main') };
}
const pushes = (calls) => calls.filter((a) => a.includes('push'));
const neverForced = (calls) => { for (const a of pushes(calls)) assert.ok(!a.some((x) => /^(-f|--force.*)$/.test(x) || /^\+/.test(x)), `a push is never forced: git ${a.join(' ')}`); };

test('revertMergeOnMain: reverts the merge commit with -m 1 on main and pushes it', (t) => {
  const r = repo(t);
  const out = revertMergeOnMain({ git: r.git, mergeSha: r.mergeSha.slice(0, 10), build: { id: 'b' }, reason: 'smoke: lander failed', tmp: r.tmp });
  assert.equal(out.mergeSha, r.mergeSha); assert.equal(out.already, false);
  assert.equal(r.main(), out.revertSha, 'main on the remote is the revert');
  assert.equal(sh(r.origin, 'rev-parse', 'main^'), r.mergeSha, 'the revert sits on top of the merge: history is kept');
  assert.ok(!r.onMain('feature.txt'), 'the build\'s file is gone from main');
  assert.equal(sh(r.origin, 'show', 'main:base.txt'), 'one\ntwo\nthree');
  const msg = sh(r.origin, 'log', '-1', '--format=%B', 'main');
  assert.match(msg, /^Revert the merge of b \(/); assert.match(msg, /smoke: lander failed/); assert.ok(msg.includes(`This reverts commit ${r.mergeSha}.`));
  const rv = r.calls.find((a) => a.includes('revert') && !a.includes('--abort'));
  assert.deepEqual(rv.slice(rv.indexOf('revert')), ['revert', '--no-commit', '-m', '1', r.mergeSha]);
  assert.equal(pushes(r.calls).length, 1); neverForced(r.calls);
  assert.equal(sh(r.work, 'rev-parse', 'HEAD'), r.mergeSha, 'the lander\'s own checkout is not moved');
  assert.equal(sh(r.work, 'worktree', 'list').split('\n').length, 1, 'the temporary worktree is removed');
});

test('revertMergeOnMain: a merge already reverted on main is answered with that revert, with no second push', (t) => {
  const r = repo(t);
  const first = revertMergeOnMain({ git: r.git, mergeSha: r.mergeSha, build: 'b', tmp: r.tmp });
  r.calls.length = 0;
  const again = revertMergeOnMain({ git: r.git, mergeSha: r.mergeSha, build: 'b', tmp: r.tmp });
  assert.deepEqual(again, { revertSha: first.revertSha, mergeSha: r.mergeSha, already: true });
  assert.equal(pushes(r.calls).length, 0); assert.equal(r.main(), first.revertSha);
});

test('revertMergeOnMain: commits that landed on main after the merge are kept', (t) => {
  const r = repo(t);
  const other = join(r.dir, 'other'); sh(r.dir, 'clone', '-q', r.origin, other);
  commit(other, 'later.txt', 'later\n', 'something else landed'); sh(other, 'push', '-q', 'origin', 'main');
  const out = revertMergeOnMain({ git: r.git, mergeSha: r.mergeSha, build: 'b', tmp: r.tmp });
  assert.equal(r.main(), out.revertSha); assert.ok(r.onMain('later.txt')); assert.ok(!r.onMain('feature.txt'));
});

test('revertMergeOnMain: a revert that clashes with newer main raises and pushes nothing', (t) => {
  const r = repo(t);
  const other = join(r.dir, 'other'); sh(r.dir, 'clone', '-q', r.origin, other);
  commit(other, 'base.txt', 'one\nTWO again\nthree\n', 'main changes the same line'); sh(other, 'push', '-q', 'origin', 'main');
  const before = r.main();
  assert.throws(() => revertMergeOnMain({ git: r.git, mergeSha: r.mergeSha, build: 'b', tmp: r.tmp }), (e) => e.code === 'revert_failed' && /was not reverted on main/.test(e.message) && /base\.txt/.test(e.message));
  assert.equal(r.main(), before, 'main is untouched'); assert.equal(pushes(r.calls).length, 0); neverForced(r.calls);
  assert.equal(sh(r.work, 'worktree', 'list').split('\n').length, 1);
});

test('revertMergeOnMain: main moved under the push: the revert is made again on the newer main, never forced', (t) => {
  const r = repo(t);
  const other = join(r.dir, 'other'); sh(r.dir, 'clone', '-q', r.origin, other);
  let raced = false;
  const git = (args, o) => {
    if (args.includes('push') && !raced) { raced = true; commit(other, 'race.txt', 'race\n', 'landed in between'); sh(other, 'push', '-q', 'origin', 'main'); }
    return r.git(args, o);
  };
  const out = revertMergeOnMain({ git, mergeSha: r.mergeSha, build: 'b', tmp: r.tmp });
  assert.equal(pushes(r.calls).length, 2); neverForced(r.calls);
  assert.equal(r.main(), out.revertSha); assert.ok(r.onMain('race.txt'), 'the commit that landed in between is kept'); assert.ok(!r.onMain('feature.txt'));
});

test('revertMergeOnMain: a squash merge (one parent) is reverted without -m', (t) => {
  const r = repo(t, { squash: true });
  revertMergeOnMain({ git: r.git, mergeSha: r.mergeSha, build: 'b', tmp: r.tmp });
  assert.ok(!r.onMain('feature.txt'));
  assert.ok(!r.calls.find((a) => a.includes('revert')).includes('-m'));
});

test('revertMergeOnMain: bad input and a commit that is not on main raise', (t) => {
  const r = repo(t);
  assert.throws(() => revertMergeOnMain({ mergeSha: r.mergeSha }), /git runner/);
  assert.throws(() => revertMergeOnMain({ git: r.git, mergeSha: 'main; rm -rf /' }), /sha/);
  assert.throws(() => revertMergeOnMain({ git: r.git, mergeSha: 'abcdef1234', tmp: r.tmp }), /no such commit/);
  sh(r.work, 'checkout', '-q', '-b', 'side'); const side = commit(r.work, 'side.txt', 's\n', 'side'); sh(r.work, 'checkout', '-q', 'main');
  assert.throws(() => revertMergeOnMain({ git: r.git, mergeSha: side, tmp: r.tmp }), /not on origin\/main/);
  assert.equal(pushes(r.calls).length, 0);
});

test('revertMergeOnMain (fake git): a refused push raises after its tries and is never forced', () => {
  const M = 'a'.repeat(40); const calls = [];
  const git = (args) => {
    calls.push(args);
    if (args.includes('push')) return { code: 1, out: '', err: '! [remote rejected] main (protected branch hook declined)' };
    if (args[0] === 'rev-parse' && args.includes('--verify')) return { code: 0, out: M, err: '' };
    if (args.includes('rev-parse')) return { code: 0, out: 'b'.repeat(40), err: '' };
    if (args[0] === 'rev-list') return { code: 0, out: `${M} ${'c'.repeat(40)} ${'d'.repeat(40)}`, err: '' };
    return { code: 0, out: '', err: '' };
  };
  assert.throws(() => revertMergeOnMain({ git, mergeSha: M, build: 'b', tries: 2, tmp: () => join(tmpdir(), 'axf-revert-fake-none') }), /push to main was refused.*protected branch/);
  assert.equal(pushes(calls).length, 2); neverForced(calls);
  assert.equal(calls.filter((a) => a[0] === 'worktree' && a[1] === 'remove').length, 2, 'each try removes its worktree');
  // a failed fetch stops before anything else
  const none = []; assert.throws(() => revertMergeOnMain({ git: (a) => { none.push(a); return { code: 1, out: '', err: 'no network' }; }, mergeSha: M }), /fetch origin main: no network/);
  assert.equal(none.length, 1);
});

test('revertMessage: the build, the reason on one line, and git\'s own "This reverts commit" line', () => {
  const m = revertMessage({ mergeSha: 'a'.repeat(40), build: { id: 'skins' }, reason: 'lander\n  failed' });
  assert.deepEqual(m.split('\n'), [`Revert the merge of skins (${'a'.repeat(9)}): the post-merge smoke test failed`, '', 'lander failed', '', `This reverts commit ${'a'.repeat(40)}.`]);
});

// ── the hand-off ──────────────────────────────────────────────────────────────────────────────────────────────────────
const MERGE = '1'.repeat(40); const REVERT = '2'.repeat(40);
const SMOKE = { ok: false, checks: [
  { name: 'lander', ok: true, ms: 10, output: 'all passed' },
  { name: 'pipeline', ok: false, ms: 20, output: 'not ok 3 - the line\n  {{mergeSha}} ```js\nAssertionError: 1 !== 2' },
  { name: 'console-health', ok: false, ms: 5, output: 'HTTP 502 bad gateway' },
] };
function fakes(builds = [{ id: 'skins', title: 'Skins', status: 'landed', pr: '#1064', steps: [] }]) {
  const list = builds.map((b) => structuredClone(b));
  const asked = []; const briefs = []; const created = []; const writes = [];
  const store = {
    list, read: () => list.map((b) => structuredClone(b)),
    create(rec) { if (list.some((b) => b.id === rec.id)) return { ok: false, why: `${rec.id} is there already` }; list.push(structuredClone(rec)); created.push(rec); return { ok: true, build: structuredClone(rec) }; },
    write(id, ch) { const b = list.find((x) => x.id === id); if (!b) return { ok: false, why: `no build ${id}` }; writes.push([id, ch]); const { note, ...rest } = ch; Object.assign(b, structuredClone(rest)); return { ok: true, build: structuredClone(b) }; },
  };
  // the one maker, asked the way the lander asks it: the pure maker over the ids the store holds
  const makeId = async ({ title, body }) => { asked.push({ title, body }); return makeBuildId({ title, taken: new Set(list.map((b) => b.id)), via: 'cli', by: 'lander' }).id; };
  const writeBrief = ({ id, text }) => { briefs.push({ id, text }); return `/tmp/${id}.md`; };
  return { store, makeId, writeBrief, asked, briefs, created, writes, deps: { store, makeId, writeBrief, now: () => '2026-12-02T05:00:00.000Z', files: ['deploy/lander/run.mjs'] } };
}

test('handToFableFix: asks the maker for the id, files a Fable fix build with fixFor, links it, writes the brief', async () => {
  const f = fakes();
  const id = await handToFableFix({ build: 'skins', smoke: SMOKE, mergeSha: MERGE, revertSha: REVERT, deps: f.deps });
  assert.deepEqual(f.asked.map((a) => a.title), ['Fix skins 1'], 'the maker is asked once, with the fix build\'s words');
  assert.equal(id, makeBuildId({ title: 'Fix skins 1', taken: new Set(['skins']), via: 'cli', by: 'lander' }).id, 'the id is the maker\'s answer');
  const rec = f.store.list.find((b) => b.id === id);
  assert.deepEqual(rec.fixFor, { build: 'skins', attempt: 1, failedHead: MERGE, failedChecks: ['smoke: pipeline', 'smoke: console-health'] });
  assert.equal(rec.status, 'building'); assert.equal(rec.priority, 'P0'); assert.equal(rec.branch, 'fix/skins-1');
  assert.deepEqual(rec.steps.map((s) => [s.id, s.model, s.status, s.branch]), [['s1', FIX_MERGE_MODEL, 'building', 'fix/skins-1']]);
  assert.equal(FIX_MERGE_MODEL, 'Fable');
  assert.match(rec.detail, /reverted on main \(222222222\)/); assert.match(rec.title, /^Fix merge: Skins \(attempt 1\)$/);
  const orig = f.store.list.find((b) => b.id === 'skins');
  assert.deepEqual(orig.fixPrs, [{ build: id, pr: 0, branch: 'fix/skins-1', attempt: 1, state: 'fix-pending', at: '2026-12-02T05:00:00.000Z' }]);
  assert.equal(orig.status, 'landed', 'the original\'s status is the caller\'s to set');
  assert.equal(f.briefs.length, 1); assert.equal(f.briefs[0].id, id);
  const b = f.briefs[0].text;
  for (const want of [`Fix build \`${id}\` for build \`skins\` (PR #1064)`, `merge commit \`${MERGE}\``, `revert commit \`${REVERT}\``, '- `pipeline`: AssertionError: 1 !== 2', '- `console-health`: HTTP 502 bad gateway', 'The checks that passed: `lander`', '### pipeline', 'not ok 3 - the line', '- `deploy/lander/run.mjs`', 'Branch: `fix/skins-1`', 'Fix only the break', 'on Fable']) assert.ok(b.includes(want), `the brief says: ${want}`);
  assert.ok(b.includes('  {{mergeSha}} ```js'), 'output is never filled a second time');
  assert.ok(b.includes('````\nnot ok 3'), 'a fence the output cannot close');
  assert.ok(!/\{\{[a-zA-Z]+\}\}/.test(b.replace('{{mergeSha}} ```js', '')), 'no placeholder is left unfilled');
});

test('handToFableFix: a second call for the same merge takes the fix build that stands, with no second id', async () => {
  const f = fakes();
  const id = await handToFableFix({ build: 'skins', smoke: SMOKE, mergeSha: MERGE, revertSha: REVERT, deps: f.deps });
  const again = await handToFableFix({ build: f.store.read()[0], smoke: SMOKE, mergeSha: MERGE, revertSha: REVERT, deps: f.deps });
  assert.equal(again, id); assert.equal(f.asked.length, 1); assert.equal(f.created.length, 1); assert.equal(f.writes.length, 1); assert.equal(f.briefs.length, 2);
});

test('handToFableFix: after an earlier CI fix, the merge fix is the next attempt', async () => {
  const f = fakes([{ id: 'skins', title: 'Skins', status: 'landed', steps: [], fixPrs: [{ build: 'fix-skins-1', pr: 1068, branch: 'fix/skins-1', attempt: 1, state: 'fix-landed', at: '2026-12-02T04:00:00.000Z' }] }, { id: 'fix-skins-1', status: 'landed', fixFor: { build: 'skins', attempt: 1, failedHead: '9'.repeat(40), failedChecks: ['tests'] }, steps: [] }]);
  const id = await handToFableFix({ build: 'skins', smoke: SMOKE, mergeSha: MERGE, revertSha: REVERT, deps: f.deps });
  assert.equal(f.asked[0].title, 'Fix skins 2'); assert.notEqual(id, 'fix-skins-1');
  assert.equal(f.store.list.find((b) => b.id === id).fixFor.attempt, 2);
  assert.deepEqual(f.store.list[0].fixPrs.map((l) => [l.build, l.attempt, l.state]), [['fix-skins-1', 1, 'fix-landed'], [id, 2, 'fix-pending']]);
  assert.match(f.briefs[0].text, /fix attempt 2/);
});

test('handToFableFix: no maker, no id, a refused record or a missing revert raise; no id is ever invented', async () => {
  const f = fakes(); const args = { build: 'skins', smoke: SMOKE, mergeSha: MERGE, revertSha: REVERT };
  await assert.rejects(handToFableFix({ ...args, deps: { ...f.deps, makeId: undefined } }), /one maker/);
  await assert.rejects(handToFableFix({ ...args, deps: { ...f.deps, makeId: async () => '' } }), /gave no id/);
  await assert.rejects(handToFableFix({ ...args, deps: { ...f.deps, makeId: async () => { throw new Error('the maker is busy'); } } }), /the maker is busy/);
  await assert.rejects(handToFableFix({ ...args, revertSha: '', deps: f.deps }), /only after its merge is reverted/);
  await assert.rejects(handToFableFix({ ...args, build: 'nobody', deps: f.deps }), /no build nobody/);
  await assert.rejects(handToFableFix({ ...args, deps: { ...f.deps, writeBrief: undefined } }), /writeBrief/);
  await assert.rejects(handToFableFix({ ...args, deps: { ...f.deps, store: { ...f.store, create: () => ({ ok: false, why: 'the store is locked' }) } } }), /was not created: the store is locked/);
  assert.equal(f.created.length, 0); assert.equal(f.briefs.length, 0); assert.equal(f.store.list.length, 1);
  const g = fakes([{ id: 'fix-skins-1', fixFor: { build: 'skins', attempt: 1 }, steps: [] }]);
  await assert.rejects(handToFableFix({ ...args, build: 'fix-skins-1', deps: g.deps }), /is a fix build/);
});

test('fixMergeBrief and smokeChecks: a smoke result with no named check still makes a whole brief', () => {
  assert.deepEqual(smokeChecks(null), []);
  assert.deepEqual(smokeChecks({ checks: [{ name: 'lander', ok: false, output: ' x ' }, null] }), [{ name: 'lander', ok: false, output: 'x' }]);
  const b = fixMergeBrief({ build: { id: 'skins' }, fixId: 'fix-skins-1', mergeSha: MERGE, revertSha: REVERT });
  assert.ok(b.includes('not named')); assert.ok(b.includes('The checks that passed: none')); assert.ok(!/\{\{[a-zA-Z]+\}\}/.test(b));
  const long = fixMergeBrief({ build: { id: 'skins' }, fixId: 'fix-skins-1', mergeSha: MERGE, revertSha: REVERT, smoke: { checks: [{ name: 'lander', ok: false, output: `STARTMARK${'x'.repeat(9000)}ENDMARK` }] } });
  assert.ok(long.includes('ENDMARK') && !long.includes('STARTMARK'), 'a long output keeps its tail');
  const t = readFileSync(FIX_MERGE_BRIEF_TEMPLATE, 'utf8');
  for (const k of ['original', 'fixBuild', 'mergeSha', 'revertSha', 'failedChecks', 'output', 'branch']) assert.ok(t.includes(`{{${k}}}`), `the template names {{${k}}}`);
});
