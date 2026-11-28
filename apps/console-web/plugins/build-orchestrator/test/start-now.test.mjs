#!/usr/bin/env node
/**
 * start-now@1, the console's pure part (web/start-now-core.mjs): which build "start the X build" names, what one tap
 * takes when rows are marked, the words of the menu item and of the answer.
 *   node apps/console-web/plugins/build-orchestrator/test/start-now.test.mjs
 */
import assert from 'node:assert/strict';
import * as S from '../web/start-now-core.mjs';

let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const rows = [
  { id: 'icon-packs', title: 'Icon packs for every toolbar', number: 'B-0041', status: 'split' },
  { id: 'icon-editor', title: 'Icon editor', number: 'B-0042', status: 'pending' },
  { id: 'skins-r2', title: 'Skins round two', number: 'B-0043', status: 'failed' },
  { id: 'skins', title: 'Skins', number: 'B-0012', status: 'landed' },
  { id: 'start-build-hand-dispatcher-off-right', title: "Start a build by hand with the dispatcher off (right-click 'Start now')", number: 'B-0050', status: 'split' },
];

t('an id or a number names its build outright', () => {
  assert.equal(S.matchBuild('icon-packs', rows).build.id, 'icon-packs');
  assert.equal(S.matchBuild('b-0043', rows).build.id, 'skins-r2');
  assert.equal(S.matchBuild('skins', rows).build.id, 'skins', 'an exact id wins even when it has landed');
});

t('"start the X build": the noise words go, the rest must all be found', () => {
  assert.deepEqual(S.askWords('Start the icon packs build now, please'), ['icon', 'packs']);
  assert.equal(S.matchBuild('start the icon packs build', rows).build.id, 'icon-packs');
  assert.equal(S.matchBuild('the icon editor build', rows).build.id, 'icon-editor');
  assert.equal(S.matchBuild('dispatcher off', rows).build.id, 'start-build-hand-dispatcher-off-right');
  assert.equal(S.matchBuild('start the toolb build', rows).build.id, 'icon-packs', 'the start of a word is enough');
});

t('a build that can still be started beats one that has landed', () => {
  assert.equal(S.matchBuild('the skins build', rows.filter((r) => r.id !== 'skins')).build.id, 'skins-r2');
  assert.equal(S.matchBuild('skins round', rows).build.id, 'skins-r2');
});

t('two builds as good as each other: ambiguous, never a guess; nothing found says so', () => {
  const m = S.matchBuild('start the icon build', rows);
  assert.equal(m.build, null); assert.deepEqual(m.ambiguous.map((r) => r.id).sort(), ['icon-editor', 'icon-packs']); assert.match(m.why, /say which/);
  const none = S.matchBuild('start the banana build', rows);
  assert.equal(none.build, null); assert.deepEqual(none.ambiguous, []); assert.match(none.why, /No build matches/);
  assert.match(S.matchBuild('', rows).why, /Say which build/);
});

t('the action argument: ids or names, comma separated', () => {
  assert.deepEqual(S.parseStartArg('icon-packs,skins-r2'), ['icon-packs', 'skins-r2']);
  assert.deepEqual(S.parseStartArg(encodeURIComponent('the icon packs build')), ['the icon packs build']);
  assert.deepEqual(S.parseStartArg(''), []);
});

t('one tap: the marked rows when the tapped one is among them, else the tapped one alone', () => {
  assert.deepEqual(S.tapTargets('a', ['a', 'b', 'c']), ['a', 'b', 'c']);
  assert.deepEqual(S.tapTargets('d', ['a', 'b']), ['d']);
  assert.deepEqual(S.tapTargets('a', ['a']), ['a']);
  assert.deepEqual(S.tapTargets('a', []), ['a']);
  assert.deepEqual(S.tapTargets('', ['a', 'b']), ['a', 'b'], 'no row tapped (the button, voice): the marked rows');
  assert.equal(S.startLabel(1), 'Start now'); assert.equal(S.startLabel(3), 'Start 3 builds now');
});

t('the answer in one line, and its tone', () => {
  const one = { results: [{ id: 'a', state: 'started', why: '', say: 'Started a on max (Fable).' }] };
  assert.equal(S.startLine(one), 'Started a on max (Fable).'); assert.equal(S.startTone(one), 'success');
  const many = { results: [{ id: 'a', state: 'started', why: '', say: '' }, { id: 'b', state: 'queued', why: 'no slot', say: '' }, { id: 'c', state: 'refused', why: 'archived', say: '' }] };
  assert.equal(S.startLine(many), 'Started a. At the front of the line: b. Not started: c (archived).');
  assert.equal(S.startTone({ results: [{ id: 'b', state: 'requested' }] }), 'info');
  assert.equal(S.startTone({ results: [{ id: 'c', state: 'refused' }] }), 'warning');
});

t('the three menu places; anything else is the default', () => {
  assert.deepEqual([...S.MENU_PLACES], ['first', 'group', 'last']);
  assert.equal(S.normPlace('group'), 'group'); assert.equal(S.normPlace('sideways'), 'first'); assert.equal(S.normPlace(undefined), 'first');
  assert.equal(S.canStartRow({ status: 'landed' }), false); assert.equal(S.canStartRow({ status: 'failed' }), true);
});

console.log(`start-now.test: ${n} checks passed`);
