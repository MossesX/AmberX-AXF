#!/usr/bin/env node
/** Threads to recreate, the collector (threads.mjs). `node --test apps/console-web/plugins/claude-handoff/threads.test.mjs` */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RULES_LINE, THREADS_MAX, TITLE_MAX, collectThreads, parseBranchRefs, parseStatus, parseThreadLines, parseWorktreeList, threadCounts } from './threads.mjs';

const NOW = '2026-12-08T12:00:00.000Z';
const SECRET = `ghp_${'a'.repeat(36)}`;

test('no input, no threads', () => {
  assert.deepEqual(collectThreads(), []);
  assert.deepEqual(collectThreads({ worktrees: null, changes: null, prs: null, handwritten: null, lines: null }), []);
});

test('unfinished changes: one thread per branch with uncommitted or unpushed work', () => {
  const t = collectThreads({ now: NOW, worktrees: [
    { branch: 'claude/a', path: '/w/a', host: 'vps', uncommitted: 3, files: ['x.mjs', 'y.mjs'], unpushed: 2, lastCommit: { subject: 'Add x', at: '2026-12-08T10:00:00.000Z' } },
    { branch: 'claude/clean', path: '/w/clean', uncommitted: 0, unpushed: 0 },
    { branch: '', path: '/w/detached', uncommitted: 1, unpushed: 0 },
  ] });
  assert.equal(t.length, 2);
  const a = t.find((x) => x.branch === 'claude/a');
  assert.deepEqual({ id: a.id, source: a.source, title: a.title }, { id: 'unfinished:claude/a', source: 'unfinished', title: 'Unfinished work on claude/a' });
  for (const part of ['branch `claude/a`', '3 uncommitted files', '`x.mjs`', '2 commits not pushed', 'last commit "Add x" (2 h ago)', 'No pull request is open', 'What to do next:', '`/w/a` on `vps`', RULES_LINE]) assert.ok(a.firstMessage.includes(part), part);
  const d = t.find((x) => !x.branch);
  assert.equal(d.id, 'worktree:w-detached');
  assert.ok(d.firstMessage.includes('1 uncommitted file') && !d.firstMessage.includes('1 uncommitted files'));
});

test('the same branch as a worktree and as a ref is one thread with the fuller facts', () => {
  const t = collectThreads({ worktrees: [
    { branch: 'b', path: '/w/b', uncommitted: 2, unpushed: 0 },
    { branch: 'b', path: '', uncommitted: 0, unpushed: 4, neverPushed: true, lastCommit: { subject: 'wip', at: '' } },
  ] });
  assert.equal(t.length, 1);
  assert.ok(t[0].firstMessage.includes('2 uncommitted files') && t[0].firstMessage.includes('4 commits not pushed (the branch was never pushed)') && t[0].firstMessage.includes('"wip"'));
});

test('an open PR on an unfinished branch joins that thread; other PRs get their own', () => {
  const prs = [
    { number: 7, title: 'Seven', draft: true, head: 'b1', base: 'main', url: 'https://github.com/o/r/pull/7' },
    { number: 8, title: 'Eight', head: 'b8', base: 'main', updatedAt: '2026-12-07T12:00:00.000Z' },
    { number: 8, title: 'Eight again', head: 'b8', base: 'main' },
  ];
  const t = collectThreads({ now: NOW, worktrees: [{ branch: 'b1', path: '/w/b1', uncommitted: 1, unpushed: 0 }], prs });
  assert.deepEqual(t.map((x) => x.id), ['unfinished:b1', 'pr:8']);
  assert.equal(t[0].pr, 7);
  assert.equal(t[0].prUrl, 'https://github.com/o/r/pull/7');
  assert.ok(t[0].firstMessage.includes('PR #7 (draft) "Seven"') && t[0].firstMessage.includes('the PR (CI, conflicts)'));
  assert.deepEqual({ source: t[1].source, title: t[1].title, branch: t[1].branch, pr: t[1].pr }, { source: 'pr', title: 'PR #8: Eight', branch: 'b8', pr: 8 });
  assert.ok(t[1].firstMessage.includes('last updated 24 h ago') && t[1].firstMessage.includes('Merge only when I say') && t[1].firstMessage.includes(RULES_LINE));
});

test('open change-log entries are unfinished changes, joined to their branch', () => {
  const changes = [
    { id: 'chg-1', title: 'Voice notes mic switch', status: 'running', branch: 'b1', asked: 'Add a mic switch', lastSeenAt: '2026-12-08T11:30:00.000Z', steps: [{ state: 'done' }, { state: 'running', text: 'wire the switch' }] },
    { id: 'chg-2', title: 'No branch yet', status: 'queued' },
    { id: 'chg-3', title: 'Done', status: 'done', result: { state: 'done' } },
    { id: 'chg-4', title: 'Closed', status: 'running', closed: true },
  ];
  const t = collectThreads({ now: NOW, changes, worktrees: [{ branch: 'b1', path: '/w/b1', uncommitted: 1, unpushed: 0 }] });
  assert.deepEqual(t.map((x) => x.id).sort(), ['change:chg-2', 'unfinished:b1']);
  const a = t.find((x) => x.id === 'unfinished:b1');
  assert.equal(a.title, 'Voice notes mic switch');
  for (const part of ['entry `chg-1` (running, last heard 30 min ago)', 'What was asked: Add a mic switch', '1/2 steps done, it was on: wire the switch', '1 uncommitted file', 'changes.mjs result chg-1']) assert.ok(a.firstMessage.includes(part), part);
});

test('a change entry titled with a whole brief gets its first line as the title', () => {
  const t = collectThreads({ now: NOW, changes: [{ id: 'chg-9', title: '# Claude handoff: step s1\n\nBuild it. Nobody is watching.', status: 'running' }] });
  assert.equal(t[0].title, 'Claude handoff: step s1');
  assert.ok(t[0].firstMessage.startsWith('This thread picks up unfinished work from another Claude account: "Claude handoff: step s1". It is Codebase changes entry `chg-9`'));
  assert.ok(t[0].firstMessage.includes('check what is on main for it') && !t[0].firstMessage.includes('``'));
});

test('hand-written entries keep their order and their own first message', () => {
  const t = collectThreads({ handwritten: [
    { id: 'h2', title: 'BanVue', firstMessage: 'Pick up BanVue.\nIt waits on a model pick.' },
    { id: 'h1', title: 'Skin gallery', firstMessage: '' },
    { id: 'h3', title: 'Has rules', firstMessage: 'Read _claude/THREADS.md, then go.' },
    { id: 'h4', title: '  banvue ', firstMessage: 'twice' },
    { id: 'h5', title: '', firstMessage: '' },
    null,
  ] });
  assert.deepEqual(t.map((x) => x.id), ['handwritten:h2', 'handwritten:h1', 'handwritten:h3']);
  assert.ok(t.every((x) => x.source === 'handwritten' && !('branch' in x) && !('pr' in x)));
  assert.equal(t[0].firstMessage, `Pick up BanVue.\nIt waits on a model pick.\n\n${RULES_LINE}`);
  assert.ok(t[1].firstMessage.includes('picks up "Skin gallery"') && t[1].firstMessage.endsWith(RULES_LINE));
  assert.equal(t[2].firstMessage, 'Read _claude/THREADS.md, then go.');
});

test('the older one-per-line list still counts as hand-written', () => {
  assert.deepEqual(parseThreadLines('- Voice notes: PR #51 ready\n2. BanVue\n\n'), [{ title: 'Voice notes', note: 'PR #51 ready' }, { title: 'BanVue', note: '' }]);
  const t = collectThreads({ lines: 'Voice notes: PR #51 ready', handwritten: [{ id: 'a', title: 'voice notes', firstMessage: 'saved one wins' }] });
  assert.equal(t.length, 1);
  assert.ok(t[0].firstMessage.startsWith('saved one wins'));
  const l = collectThreads({ lines: 'Voice notes: PR #51 ready' })[0];
  assert.equal(l.id, 'handwritten:voice-notes');
  assert.ok(l.firstMessage.includes('Where it stopped: PR #51 ready.') && l.firstMessage.endsWith(RULES_LINE));
});

test('a hand-written entry for a thread already found is folded into it as a note', () => {
  const t = collectThreads({
    worktrees: [{ branch: 'claude/a', path: '/w/a', uncommitted: 1, unpushed: 0 }],
    prs: [{ number: 12, title: 'Twelve', head: 'x', base: 'main' }],
    handwritten: [{ id: 'h1', title: 'claude/a', firstMessage: 'Waits on the logo.' }, { id: 'h2', title: 'PR #12', firstMessage: 'Needs a rebase.' }, { id: 'h3', title: 'Own thread', firstMessage: 'x' }],
  });
  assert.deepEqual(t.map((x) => x.id), ['unfinished:claude/a', 'pr:12', 'handwritten:h3']);
  assert.ok(t[0].firstMessage.includes('Note from the other account: Waits on the logo.') && t[0].firstMessage.endsWith(RULES_LINE));
  assert.ok(t[1].firstMessage.includes('Note from the other account: Needs a rebase.'));
});

test('ids are unique, titles are short, secrets are hidden, lists are capped', () => {
  const t = collectThreads({
    worktrees: [{ branch: `leak-${SECRET}`, path: '/w/l', uncommitted: 1, unpushed: 0, files: [`f-${SECRET}`], lastCommit: { subject: SECRET, at: '' } }],
    prs: [{ number: 3, title: `T ${SECRET} ${'long '.repeat(40)}`, head: 'h', base: 'main' }],
    handwritten: [{ id: 'same', title: 'One', firstMessage: `token ${SECRET}` }, { id: 'same', title: 'Two', firstMessage: 'x' }],
  });
  assert.equal(new Set(t.map((x) => x.id)).size, t.length);
  assert.ok(t.every((x) => x.title.length <= TITLE_MAX));
  assert.ok(!JSON.stringify(t.map((x) => [x.title, x.firstMessage])).includes(SECRET));
  const many = collectThreads({ worktrees: Array.from({ length: 50 }, (_, i) => ({ branch: `b${i}`, path: `/w/${i}`, uncommitted: 1, unpushed: 0 })), prs: Array.from({ length: 50 }, (_, i) => ({ number: i + 1, title: 't', head: `p${i}` })) });
  assert.deepEqual(threadCounts(many), { unfinished: THREADS_MAX.unfinished, pr: THREADS_MAX.prs, handwritten: 0, total: THREADS_MAX.unfinished + THREADS_MAX.prs });
});

test('every entry has the full shape', () => {
  const t = collectThreads({ worktrees: [{ branch: 'b', path: '/w', uncommitted: 1, unpushed: 1 }], prs: [{ number: 1, title: 'x', head: 'h' }], handwritten: [{ id: 'h', title: 'T', firstMessage: 'm' }] });
  assert.equal(t.length, 3);
  for (const e of t) {
    assert.ok(['unfinished', 'pr', 'handwritten'].includes(e.source));
    for (const k of ['id', 'title', 'firstMessage']) assert.ok(typeof e[k] === 'string' && e[k], k);
    assert.ok(e.firstMessage.includes('_claude/THREADS.md'));
  }
});

test('git output parsers', () => {
  assert.deepEqual(parseWorktreeList('worktree /opt/axf\nHEAD abc\nbranch refs/heads/main\n\nworktree /w/a\nHEAD def\nbranch refs/heads/claude/a\n\nworktree /w/d\nHEAD 123\ndetached\n\nworktree /w/gone\nHEAD 1\nbranch refs/heads/x\nprunable gitdir file points to non-existent location\n\nworktree /bare\nbare\n'),
    [{ path: '/opt/axf', branch: 'main', detached: false }, { path: '/w/a', branch: 'claude/a', detached: false }, { path: '/w/d', branch: '', detached: true }]);
  assert.deepEqual(parseStatus(' M a.mjs\n?? new file.txt\nR  old.md -> new.md\n', 2), { uncommitted: 3, files: ['a.mjs', 'new file.txt'] });
  assert.deepEqual(parseStatus(''), { uncommitted: 0, files: [] });
  assert.deepEqual(parseBranchRefs('main\torigin/main\t\t2026-12-08T10:00:00+00:00\tLand it\nclaude/a\torigin/claude/a\t[ahead 2, behind 1]\t2026-12-08T09:00:00+00:00\tAdd\tx\nlocal\t\t\t2026-12-01T00:00:00+00:00\twip\nold\torigin/old\t[gone]\t2026-11-01T00:00:00+00:00\tbye\n'), [
    { branch: 'main', upstream: 'origin/main', gone: false, unpushed: 0, lastCommit: { subject: 'Land it', at: '2026-12-08T10:00:00+00:00' } },
    { branch: 'claude/a', upstream: 'origin/claude/a', gone: false, unpushed: 2, lastCommit: { subject: 'Add\tx', at: '2026-12-08T09:00:00+00:00' } },
    { branch: 'local', upstream: '', gone: false, unpushed: null, lastCommit: { subject: 'wip', at: '2026-12-01T00:00:00+00:00' } },
    { branch: 'old', upstream: 'origin/old', gone: true, unpushed: 0, lastCommit: { subject: 'bye', at: '2026-11-01T00:00:00+00:00' } },
  ]);
});
