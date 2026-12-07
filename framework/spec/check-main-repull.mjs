#!/usr/bin/env node
// main-repull (main-hold@1): a build merges the patched main before it continues. A temp git repo (a bare origin, a
// build worktree) and a stand-in main-hold CLI cover: nothing owed, a clean merge that is recorded, a merge conflict
// (left in progress, a build note, exit 5, the brief's opening), the resolved conflict, a step worktree behind a
// sibling's mark, a checkout with no main-hold, and the launcher's wiring.
// node framework/spec/check-main-repull.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as R from '../cli/main-repull.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = join(ROOT, 'framework/cli/main-repull.mjs');
let n = 0; const t = (name, fn) => { try { fn(); } catch (e) { console.error(`✗ ${name}`); throw e; } n += 1; };
const tmp = mkdtempSync(join(tmpdir(), 'axf-main-repull-'));

// ---- git: a bare origin, a "main" clone that patches it, and build clones that stand in for build worktrees
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'Check', GIT_AUTHOR_EMAIL: 'check@example.invalid', GIT_COMMITTER_NAME: 'Check', GIT_COMMITTER_EMAIL: 'check@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
const git = (dir, ...args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: GIT_ENV });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const origin = join(tmp, 'origin.git'); mkdirSync(origin);
git(origin, 'init', '--quiet', '--bare', '--initial-branch=main');
const upstream = join(tmp, 'upstream');
git(tmp, 'clone', '--quiet', origin, upstream);
git(upstream, 'checkout', '--quiet', '-B', 'main');
const commit = (dir, file, text, msg) => { writeFileSync(join(dir, file), text); git(dir, 'add', file); git(dir, 'commit', '--quiet', '-m', msg); return git(dir, 'rev-parse', 'HEAD'); };
commit(upstream, 'shared.txt', 'one\n', 'base');
git(upstream, 'push', '--quiet', 'origin', 'main');
const worktree = (name, branch) => { const dir = join(tmp, name); git(tmp, 'clone', '--quiet', origin, dir); git(dir, 'checkout', '--quiet', '-b', branch); return dir; };

// ---- the stand-in main-hold CLI: one JSON state file { owed, patchedSha, done: [] }, the real CLI's answers and codes
const holdState = join(tmp, 'hold.json');
const holdCli = join(tmp, 'main-hold-stub.mjs');
writeFileSync(holdCli, `import { readFileSync, writeFileSync } from 'node:fs';
const file = process.env.STUB_HOLD_STATE; const s = JSON.parse(readFileSync(file, 'utf8'));
const [cmd, id] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
s.calls = [...(s.calls || []), process.argv.slice(2).join(' ')];
if (s.broken) { console.error('main-hold: the state file is not readable'); process.exit(1); }
if (cmd === 'repull-needed') {
  const needed = !!s.owed && !s.done.includes(id);
  writeFileSync(file, JSON.stringify(s));
  console.log(JSON.stringify({ needed, reason: needed ? 'Main was patched (' + s.patchedSha.slice(0, 9) + '): merge main into this branch before it continues or lands.' : '', patchedSha: s.patchedSha }));
  process.exit(needed ? 4 : 0);
}
if (cmd === 'blocks') { writeFileSync(file, JSON.stringify(s)); console.log(JSON.stringify({ held: !!s.mainRed, reason: s.mainRed ? 'Main is red: CI failed on ' + s.mainRed.slice(0, 9) + '. Nothing pulls main until it is green.' : '' })); process.exit(s.mainRed ? 4 : 0); }
if (cmd === 'repulled') { const changed = !!s.owed && !s.done.includes(id); if (changed) s.done.push(id); writeFileSync(file, JSON.stringify(s)); console.log(JSON.stringify({ ok: true, changed })); process.exit(0); }
process.exit(2);
`);
const setHold = (s) => writeFileSync(holdState, JSON.stringify({ owed: false, patchedSha: '', done: [], ...s }));
const readHold = () => JSON.parse(readFileSync(holdState, 'utf8'));

// ---- the stand-in orchestrator: records `act note <build> <text>`
const notes = join(tmp, 'notes.jsonl');
const orchCli = join(tmp, 'orchestrator-stub.mjs');
writeFileSync(orchCli, `import { appendFileSync } from 'node:fs';
appendFileSync(process.env.STUB_NOTES, JSON.stringify(process.argv.slice(2)) + '\\n');
`);
const readNotes = () => (existsSync(notes) ? readFileSync(notes, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const env = { ...GIT_ENV, AXF_MAIN_REPULL_HOLD: holdCli, AXF_MAIN_REPULL_ORCH: orchCli, STUB_HOLD_STATE: holdState, STUB_NOTES: notes };
const cli = (...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env }); return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() }; };

t('not needed: check answers no (exit 0) and apply leaves the worktree alone, without a fetch', () => {
  setHold({});
  const dir = worktree('wt-quiet', 'claude/quiet');
  const mine = commit(dir, 'quiet.txt', 'mine\n', 'build work');
  commit(upstream, 'later.txt', 'later\n', 'main moves on'); git(upstream, 'push', '--quiet', 'origin', 'main');
  const c = cli('check', 'quiet', '--worktree', dir);
  assert.equal(c.code, 0, c.err); assert.equal(c.out, 'no');
  const a = cli('apply', 'quiet', '--worktree', dir, '--json');
  assert.equal(a.code, 0, a.err);
  const r = JSON.parse(a.out);
  assert.equal(r.state, 'not-needed'); assert.equal(r.ok, true);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), mine, 'no merge was made');
  assert.ok(!existsSync(join(dir, 'later.txt')));
  assert.ok(!readHold().calls.some((x) => x.startsWith('repulled')), 'nothing is recorded when nothing is owed');
  assert.deepEqual(readNotes(), []);
});

t('clean merge: check says yes (exit 4); apply fetches, merges origin/main into the build branch and records it', () => {
  const dir = worktree('wt-clean', 'claude/clean');
  commit(dir, 'feature.txt', 'feature\n', 'build work');
  const patched = commit(upstream, 'patch.txt', 'fix forward\n', 'fix forward'); git(upstream, 'push', '--quiet', 'origin', 'main');
  setHold({ owed: true, patchedSha: patched });
  const c = cli('check', 'clean', '--worktree', dir);
  assert.equal(c.code, R.EXIT_NEEDED); assert.match(c.out, /^yes: Main was patched/);
  assert.ok(readHold().calls.some((x) => x.includes('repull-needed clean --branch claude/clean')), 'the hold is asked with the branch');
  assert.ok(!existsSync(join(dir, 'patch.txt')), 'check never merges');
  const a = cli('apply', 'clean', '--worktree', dir, '--json');
  assert.equal(a.code, 0, a.err);
  const r = JSON.parse(a.out);
  assert.equal(r.state, 'merged'); assert.equal(r.recorded, true); assert.equal(r.mainSha, patched); assert.equal(r.branch, 'claude/clean');
  assert.equal(readFileSync(join(dir, 'patch.txt'), 'utf8'), 'fix forward\n');
  assert.ok(existsSync(join(dir, 'feature.txt')), 'the build keeps its own work');
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'claude/clean');
  assert.equal(spawnSync('git', ['-C', dir, 'merge-base', '--is-ancestor', patched, 'HEAD']).status, 0);
  assert.equal(git(dir, 'rev-list', '--count', '--merges', 'HEAD'), '1', 'a merge commit, not a rebase');
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.deepEqual(readHold().done, ['clean']);
  // again: nothing owed any more
  assert.equal(cli('check', 'clean', '--worktree', dir).code, 0);
  assert.equal(JSON.parse(cli('apply', 'clean', '--worktree', dir, '--json').out).state, 'not-needed');
  assert.deepEqual(readNotes(), [], 'a clean merge writes no note');
});

t('main is checked before it is pulled: a main whose head is not green is not merged, and nothing is recorded', () => {
  // Brett, Dec 6 2026: "check main before it pulls anything in. Why would it even pull in a red main?"
  const dir = worktree('wt-red', 'claude/red-main');
  commit(dir, 'feature.txt', 'feature\n', 'build work');
  const bad = commit(upstream, 'broken.txt', 'breaks CI\n', 'a commit CI is red on'); git(upstream, 'push', '--quiet', 'origin', 'main');
  setHold({ owed: true, patchedSha: bad, mainRed: bad });
  const before = git(dir, 'rev-parse', 'HEAD');
  const a = cli('apply', 'red-main', '--worktree', dir, '--json');
  const r = JSON.parse(a.out);
  assert.equal(a.code, 1); assert.equal(r.state, 'held'); assert.equal(r.ok, false); assert.equal(r.mainSha, bad);
  assert.match(r.line, /^re-pull not done: Main is red: CI failed on /);
  assert.ok(readHold().calls.some((x) => x === `blocks pulling --build red-main --sha ${bad} --json`), 'the gate is asked about the very commit that was fetched');
  assert.equal(git(dir, 'rev-parse', 'HEAD'), before, 'nothing was merged'); assert.ok(!existsSync(join(dir, 'broken.txt')));
  assert.deepEqual(readHold().done, [], 'and nothing is recorded: the merge is still owed');
  setHold({ owed: true, patchedSha: bad });
  assert.equal(JSON.parse(cli('apply', 'red-main', '--worktree', dir, '--json').out).state, 'merged', 'green again: the same command merges it');
});

t('already merged: a branch that contains main is recorded without a new commit', () => {
  const dir = worktree('wt-fresh', 'claude/fresh');
  const head = git(dir, 'rev-parse', 'HEAD');
  setHold({ owed: true, patchedSha: head });
  const r = JSON.parse(cli('apply', 'fresh', '--worktree', dir, '--json').out);
  assert.equal(r.state, 'up-to-date'); assert.equal(r.code, 0);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  assert.deepEqual(readHold().done, ['fresh']);
});

t('conflict: apply stops with exit 5, leaves the merge in the worktree, writes a build note and prints the brief opening', () => {
  const dir = worktree('wt-conflict', 'claude/conflict');
  commit(dir, 'shared.txt', 'the build changed this\n', 'build work');
  const patched = commit(upstream, 'shared.txt', 'the fix changed this\n', 'fix forward 2'); git(upstream, 'push', '--quiet', 'origin', 'main');
  setHold({ owed: true, patchedSha: patched });
  const a = cli('apply', 'conflict', '--worktree', dir);
  assert.equal(a.code, R.EXIT_CONFLICT, a.err); assert.equal(R.EXIT_CONFLICT, 5);
  assert.ok(a.out.startsWith('Resolve the merge of main first.'), a.out);
  assert.match(a.out, /shared\.txt/); assert.match(a.out, /main-repull\.mjs apply conflict --worktree \./);
  assert.ok(!a.out.includes('\n'), 'one paragraph: it goes in front of the brief as it is');
  assert.equal(git(dir, 'diff', '--name-only', '--diff-filter=U'), 'shared.txt', 'the merge is left in progress');
  assert.match(readFileSync(join(dir, 'shared.txt'), 'utf8'), /<<<<<<< /);
  assert.deepEqual(readHold().done, [], 'an unfinished merge is not recorded');
  const ns = readNotes();
  assert.equal(ns.length, 1); assert.deepEqual(ns[0].slice(0, 3), ['act', 'note', 'conflict']);
  assert.match(ns[0][3], /merge conflict \(shared\.txt\) on claude\/conflict/);

  // a second launch before the session resolved it: the same answer, no second merge attempt
  const again = JSON.parse(cli('apply', 'conflict', '--worktree', dir, '--json').out);
  assert.equal(again.code, 5); assert.equal(again.state, 'conflict'); assert.equal(again.repeat, true); assert.deepEqual(again.files, ['shared.txt']);
  assert.ok(again.brief.startsWith(R.RESOLVE_FIRST));

  // the session resolves and commits: the next apply finds main merged and records it
  writeFileSync(join(dir, 'shared.txt'), 'both\n'); git(dir, 'add', 'shared.txt'); git(dir, 'commit', '--quiet', '--no-edit');
  const done = JSON.parse(cli('apply', 'conflict', '--worktree', dir, '--json').out);
  assert.equal(done.code, 0); assert.equal(done.state, 'up-to-date'); assert.equal(done.recorded, true);
  assert.deepEqual(readHold().done, ['conflict']);
  assert.equal(readFileSync(join(dir, 'shared.txt'), 'utf8'), 'both\n');
});

t('AXF_MAIN_REPULL_ORCH=off: a conflict still exits 5, without a note', () => {
  const before = readNotes().length;
  const dir = worktree('wt-quiet-conflict', 'claude/quiet-conflict');
  git(dir, 'reset', '--quiet', '--hard', 'HEAD~1');   // before the fix that touched shared.txt
  commit(dir, 'shared.txt', 'another build\n', 'build work');
  setHold({ owed: true, patchedSha: git(upstream, 'rev-parse', 'HEAD') });
  const r = R.apply('quiet-conflict', { worktree: dir, env: { ...env, AXF_MAIN_REPULL_ORCH: 'off' } });
  assert.equal(r.code, 5); assert.equal(r.noted, false); assert.equal(readNotes().length, before);
});

t('step worktrees: a sibling step put the mark down, a step worktree without the patched commit still merges', () => {
  const dir = worktree('wt-step', 'claude/multi--s2');
  commit(dir, 'step.txt', 'step\n', 'step work');
  const patched = commit(upstream, 'patch2.txt', 'second fix\n', 'fix forward 3'); git(upstream, 'push', '--quiet', 'origin', 'main');
  setHold({ owed: true, patchedSha: patched, done: ['multi'] });
  git(dir, 'fetch', '--quiet', 'origin');   // the patched commit is known here, only not merged
  assert.equal(R.check('multi', { worktree: dir, env }).needed, false, 'by the build mark alone nothing is owed');
  const c = R.check('multi', { worktree: dir, step: 's2', env });
  assert.equal(c.needed, true); assert.match(c.reason, /step s2 does not contain it/);
  const r = R.apply('multi', { worktree: dir, step: 's2', env });
  assert.equal(r.state, 'merged'); assert.ok(existsSync(join(dir, 'patch2.txt')));
  assert.equal(R.check('multi', { worktree: dir, step: 's2', env }).needed, false);
});

t('no main-hold in the checkout: nothing is owed', () => {
  const dir = worktree('wt-nohold', 'claude/nohold');
  const head = git(dir, 'rev-parse', 'HEAD');
  const e = { ...env, AXF_MAIN_REPULL_HOLD: join(tmp, 'no-such-main-hold.mjs') };
  const c = R.check('nohold', { worktree: dir, env: e });
  assert.equal(c.needed, false); assert.equal(c.hold, 'missing');
  const r = R.apply('nohold', { worktree: dir, env: e });
  assert.equal(r.code, 0); assert.equal(r.state, 'not-needed');
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
});

t('failures never look like a merge: a broken hold, a folder that is no worktree, a fetch that fails', () => {
  const dir = worktree('wt-fail', 'claude/fail');
  setHold({ broken: true });
  const b = cli('apply', 'fail', '--worktree', dir, '--json');
  assert.equal(b.code, 1); assert.equal(JSON.parse(b.out).state, 'failed');
  assert.equal(cli('check', 'fail', '--worktree', dir).code, 1);
  setHold({ owed: true, patchedSha: git(upstream, 'rev-parse', 'HEAD') });
  const plain = join(tmp, 'plain'); mkdirSync(plain);
  const p = R.apply('fail', { worktree: plain, env: { ...env, GIT_CEILING_DIRECTORIES: tmp } });
  assert.equal(p.code, 1); assert.match(p.line, /not a git worktree/);
  const f = R.apply('fail', { worktree: dir, env: { ...env, AXF_MAIN_REPULL_REMOTE: 'nowhere' } });
  assert.equal(f.code, 1); assert.match(f.line, /git fetch nowhere main failed/);
  assert.deepEqual(readHold().done, [], 'a failed re-pull is never recorded');
  assert.equal(cli('apply').code, 2); assert.equal(cli('nonsense', 'x').code, 2);
});

t('the launcher runs apply before a session starts or resumes, and a conflict opens the brief', () => {
  const sh = readFileSync(join(ROOT, 'deploy/claude-headless.sh'), 'utf8');
  assert.match(sh, /node "\$REPULL_JS" apply "\$bid" --worktree "\$\(pwd\)"/);
  assert.match(sh, /\(\( rst == 5 \)\) && \[\[ -n "\$out" \]\]; then repull_first="\$out"/);
  // the tmux run and the no-tmux fallback: each calls it before its prompt is put together
  const inner = sh.indexOf('  repull_main   #'); const prompt = sh.indexOf('  prompt="$(cat "$brief")"');
  assert.ok(inner > 0 && prompt > inner && sh.indexOf('claude -p "$@" --output-format') > prompt);
  assert.match(sh, /\[\[ -n "\$repull_first" \]\] && prompt="\$repull_first"\$'\\n\\n'"\$prompt"/);
  assert.match(sh, /\[\[ -n "\$repull_first" \]\] && fb_prompt="\$repull_first"\$'\\n\\n'"\$fb_prompt"/);
  assert.match(sh, /"\$br" != main/, 'never on main itself');
});

rmSync(tmp, { recursive: true, force: true });
console.log(`check-main-repull: ${n} checks passed`);
