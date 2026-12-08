#!/usr/bin/env node
/** Threads to recreate, the prompt block (threads-prompt.mjs). `node --test apps/console-web/plugins/claude-handoff/threads-prompt.test.mjs` */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SOURCE_LABELS, THREADS_EMPTY, THREADS_HEADING, THREADS_INSTRUCTION, fenceFor, hasThreads, threadBlock, threadsPrompt } from './threads-prompt.mjs';
import { THREAD_SOURCE_LABELS, collectThreads } from './threads.mjs';

const ENTRIES = [
  { id: 'unfinished:claude/a', source: 'unfinished', title: 'Unfinished work on claude/a', branch: 'claude/a', pr: 7, prUrl: 'https://github.com/o/r/pull/7', firstMessage: 'Pick up claude/a.' },
  { id: 'pr:8', source: 'pr', title: 'PR #8: Eight', branch: 'b8', pr: 8, firstMessage: 'Look after PR #8.' },
  { id: 'handwritten:h1', source: 'handwritten', title: 'BanVue', firstMessage: 'Pick up BanVue.\nIt waits on a model pick.' },
];

test('heading, one instruction, one numbered entry per thread', () => {
  const md = threadsPrompt(ENTRIES);
  assert.equal(md, [
    '## Threads to recreate', '',
    THREADS_INSTRUCTION, '',
    '### 1. Unfinished work on claude/a', '',
    'Source: unfinished changes · Branch: `claude/a` · PR: [#7](https://github.com/o/r/pull/7)', '',
    '```text', 'Pick up claude/a.', '```', '',
    '### 2. PR #8: Eight', '',
    'Source: open PR · Branch: `b8` · PR: #8', '',
    '```text', 'Look after PR #8.', '```', '',
    '### 3. BanVue', '',
    'Source: hand-written', '',
    '```text', 'Pick up BanVue.', 'It waits on a model pick.', '```', '',
  ].join('\n'));
  assert.equal(md.split(THREADS_INSTRUCTION).length, 2, 'the instruction appears once');
});

test('the instruction says one thread per entry, own THREADS.md row, never several in one session', () => {
  for (const part of ['one thread per entry', 'one chat per task', '`_claude/THREADS.md`', 'never several in one session', 'first message']) assert.ok(THREADS_INSTRUCTION.includes(part), part);
  assert.ok(!THREADS_INSTRUCTION.includes('\n'));
});

test('no entries: the heading and one line', () => {
  for (const v of [[], null, undefined, 'x', [null, {}, { title: 'no message', firstMessage: '  ' }]]) assert.equal(threadsPrompt(v), `${THREADS_HEADING}\n\n${THREADS_EMPTY}\n`);
  assert.equal(hasThreads(threadsPrompt([])), false);
  assert.equal(hasThreads(`intro\n\n${threadsPrompt(ENTRIES)}\n## Next`), true);
});

test('a first message with code blocks gets a longer fence', () => {
  assert.equal(fenceFor('plain'), '```');
  assert.equal(fenceFor('a ```js\nx\n``` b'), '````');
  const block = threadBlock({ source: 'handwritten', title: 'Code', firstMessage: 'Run:\n```\nnode x\n```' }, 4);
  assert.ok(block.startsWith('### 4. Code\n') && block.includes('````text\nRun:\n```\nnode x\n```\n````'));
});

test('odd input stays one tidy entry', () => {
  const b = threadBlock({ source: 'other', title: ' Two\nlines ', branch: 'a`b', pr: { number: 9, url: 'javascript:alert(1)' }, firstMessage: ' hi ' }, 1);
  assert.equal(b, '### 1. Two lines\n\nSource: other · Branch: `ab` · PR: #9\n\n```text\nhi\n```');
  assert.ok(threadBlock({ firstMessage: 'x' }, 2).startsWith('### 2. Thread 2\n\nSource: unknown\n'));
  assert.ok(!threadBlock({ source: 'pr', pr: 0, firstMessage: 'x' }, 1).includes('PR:'));
});

test('labels match the collector and its entries render as they are', () => {
  assert.deepEqual(SOURCE_LABELS, THREAD_SOURCE_LABELS);
  const entries = collectThreads({ worktrees: [{ branch: 'b', path: '/w', uncommitted: 1, unpushed: 0 }], prs: [{ number: 2, title: 'Two', head: 'h', url: 'https://github.com/o/r/pull/2' }], handwritten: [{ id: 'x', title: 'Mine', firstMessage: 'Do it.' }] });
  const md = threadsPrompt(entries);
  assert.equal((md.match(/^### \d+\. /gm) ?? []).length, 3);
  for (const part of ['Source: unfinished changes · Branch: `b`', 'Source: open PR · Branch: `h` · PR: [#2](https://github.com/o/r/pull/2)', 'Source: hand-written', 'Do it.']) assert.ok(md.includes(part), part);
});
