#!/usr/bin/env node
/**
 * The Builds page's 'Landing fallback' section and row badge (web/fallback-core.mjs, lander@1), and the state payload
 * that carries landerFallback to the page (builds.mjs buildView).
 *   node apps/console-web/plugins/builds-page/fallback.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as F from './web/fallback-core.mjs';
import { buildView } from './builds.mjs';

const failed = {
  attempts: [
    { n: 1, at: '2026-11-28T10:00:00.000Z', reason: 'empty-lander-pr', stage: 'conflict', ok: false, branch: 'land/demo', conflicts: ['a.mjs', 'b.mjs'], error: 'fix session could not resolve a.mjs' },
    { n: 2, at: '2026-11-28T11:00:00.000Z', reason: 'main-gate-refused', stage: 'ci', ok: false, branch: 'land/demo', prNumber: 12345, prUrl: 'https://github.com/o/r/pull/12345', ci: 'failed', error: 'CI failed on test.mjs' },
  ],
  lastAt: '2026-11-28T11:00:00.000Z', landed: false,
};
const landed = {
  attempts: [
    { n: 1, at: '2026-11-28T10:00:00.000Z', reason: 'stuck-finished', stage: 'push', ok: false, branch: 'land/demo', error: 'push refused' },
    { n: 2, at: '2026-11-28T12:00:00.000Z', reason: 'stuck-finished', stage: 'landed', ok: true, branch: 'land/demo', prNumber: 962, prUrl: 'https://github.com/o/r/pull/962', ci: 'skipped' },
  ],
  lastAt: '2026-11-28T12:00:00.000Z', landed: true,
};

test('no attempts: the section is hidden and the row has no badge', () => {
  for (const r of [undefined, null, {}, { attempts: [] }, { attempts: [], landed: false, lastAt: '' }, 'junk', [1]]) {
    assert.equal(F.fallbackSection(r), null, JSON.stringify(r));
    assert.equal(F.fallbackBadge(r), null, JSON.stringify(r));
  }
});

test('reasons, stages and CI are worded in plain words', () => {
  assert.equal(F.reasonText('empty-lander-pr'), 'lander PR was empty');
  assert.equal(F.reasonText('main-gate-refused'), 'main gate refused the push');
  assert.equal(F.reasonText('stuck-finished'), 'finished but never moved to landing');
  assert.equal(F.reasonText(''), 'reason not recorded');
  assert.deepEqual(['passed', 'skipped', 'failed'].map(F.ciText), ['CI passed', 'CI skipped', 'CI failed']);
  assert.equal(F.ciText(''), '');
  assert.equal(F.stageText('merge'), 'merging the PR');
});

test('a failed attempt: listed newest first with PR link, CI, conflicts and the error; badge "fallback failed"', () => {
  const s = F.fallbackSection(failed, 'en-US');
  assert.ok(s);
  assert.equal(s.landed, false);
  assert.equal(s.summary, '2 attempts');
  assert.deepEqual(s.badge, { tone: 'danger', label: 'fallback failed', icon: 'alert' });
  const [second, first] = s.rows;
  assert.equal(second.n, 2);
  assert.equal(second.reason, 'main gate refused the push');
  assert.equal(second.stage, 'running CI');
  assert.equal(second.result, 'failed');
  assert.equal(second.pr, 'PR #12345');
  assert.equal(second.prUrl, 'https://github.com/o/r/pull/12345');
  assert.equal(second.ci, 'CI failed');
  assert.equal(second.ciTone, 'danger');
  assert.equal(second.error, 'CI failed on test.mjs');
  assert.ok(second.time.length > 0);
  assert.equal(first.reason, 'lander PR was empty');
  assert.equal(first.conflicts, '2 conflicts');
  assert.deepEqual(first.conflictFiles, ['a.mjs', 'b.mjs']);
  assert.equal(first.pr, '');
  assert.equal(first.ci, '');
});

test('a landed attempt: badge "landed by fallback", the landing row ok with CI skipped', () => {
  const s = F.fallbackSection(landed, 'en-US');
  assert.ok(s);
  assert.equal(s.landed, true);
  assert.equal(s.summary, '2 attempts · landed by fallback');
  assert.deepEqual(F.fallbackBadge(landed), { tone: 'success', label: 'landed by fallback', icon: 'check' });
  assert.equal(s.rows[0].result, 'ok');
  assert.equal(s.rows[0].stage, 'landed');
  assert.equal(s.rows[0].ci, 'CI skipped');
  assert.equal(s.rows[0].reason, 'finished but never moved to landing');
  assert.equal(s.rows[1].result, 'failed');
  assert.equal(s.rows[1].error, 'push refused');
  // landed also when the flag is missing but an attempt reached 'landed' ok
  assert.equal(F.fallbackBadge({ attempts: landed.attempts })?.label, 'landed by fallback');
});

test('an ok attempt still on its way (not landed, latest ok): no badge yet, section shown', () => {
  const going = { attempts: [{ n: 1, at: '2026-11-28T10:00:00.000Z', reason: 'stuck-finished', stage: 'pr', ok: true, branch: 'land/demo', prNumber: 9 }] };
  assert.equal(F.fallbackBadge(going), null);
  assert.equal(F.fallbackSection(going)?.rows[0].pr, 'PR #9');
});

test('only https PR links are linked; a conflict count given as a number is kept', () => {
  const a = F.attemptRow({ reason: 'stuck-finished', stage: 'pr', ok: false, prNumber: 3, prUrl: 'javascript:alert(1)', conflicts: 4 });
  assert.equal(a.prUrl, '');
  assert.equal(a.pr, 'PR #3');
  assert.equal(a.conflicts, '4 conflicts');
});

test('the state payload carries landerFallback (null when the build never fell back)', () => {
  const b = { id: 'demo', title: 'Demo', steps: [], order: {}, defaultSteps: [], notes: [], profiles: ['p'] };
  assert.equal(buildView(b, 'p').landerFallback, null);
  const v = buildView({ ...b, landerFallback: failed }, 'p');
  assert.equal(v.landerFallback.attempts.length, 2);
  assert.equal(v.landerFallback.attempts[0].conflicts, 2);
  assert.equal(v.landerFallback.landed, false);
  assert.equal(buildView({ ...b, landerFallback: landed }, 'p').landerFallback.landed, true);
});

test('the page wires the section into the build detail and the badge into the build row', () => {
  const ui = readFileSync(new URL('./web/ui.tsx', import.meta.url), 'utf8');
  assert.match(ui, /function BuildDetail[\s\S]*?<LandingFallback b=\{b\} \/>/);
  assert.match(ui, /id: 'title'[\s\S]*?<FallbackBadge b=\{b\} \/>/);
  assert.match(ui, /title="Landing fallback"/);
  assert.match(ui, /if \(!f\) return null;/);
});
