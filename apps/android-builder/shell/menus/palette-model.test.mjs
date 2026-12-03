import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coerceParams, fuzzyScore, paletteEntries, pushRecent, rankPalette } from './palette-model.mjs';

const actions = [
  { id: 'project.new', title: 'New app', voice: ['make me an Android app'] },
  { id: 'project.save', title: 'Save' },
  { id: 'roll.all', title: 'Roll everything' },
  { id: 'roll.part', title: 'Roll one part', params: { part: { required: true, options: ['colors', 'fonts'] }, wildness: { type: 'number', default: 50 } } },
  { id: 'internal.tick', title: 'Tick', hidden: true },
];

test('every visible action is an entry; hidden ones are left out', () => {
  const e = paletteEntries(actions, { shortcutLabel: (id) => (id === 'project.save' ? 'Ctrl+S' : '') });
  assert.deepEqual(e.map((x) => x.id).sort(), ['project.new', 'project.save', 'roll.all', 'roll.part']);
  assert.equal(e.find((x) => x.id === 'project.save').shortcutLabel, 'Ctrl+S');
  assert.equal(e.find((x) => x.id === 'roll.part').needsInput, true);
  assert.equal(paletteEntries(actions, { includeHidden: true }).length, 5);
});

test('fuzzyScore needs every character in order and prefers word starts', () => {
  assert.equal(fuzzyScore('xyz', 'save'), -1);
  assert.ok(fuzzyScore('re', 'roll everything') > 0);
  assert.ok(fuzzyScore('roll', 'roll everything') > fuzzyScore('roll', 'controller list'));
  assert.equal(fuzzyScore('', 'anything'), 0);
});

test('rankPalette matches titles, ids and voice phrases', () => {
  const e = paletteEntries(actions);
  assert.equal(rankPalette(e, 'roll')[0].id.startsWith('roll.'), true);
  assert.deepEqual(rankPalette(e, 'android').map((x) => x.id), ['project.new']);
  assert.deepEqual(rankPalette(e, 'zzz'), []);
  assert.deepEqual(rankPalette(e, 'roll').map((x) => x.id), ['roll.all', 'roll.part']);
  assert.deepEqual(rankPalette(e, 'rlev').map((x) => x.id), ['roll.all']);
});

test('an empty query lists recent actions first', () => {
  const e = paletteEntries(actions);
  assert.deepEqual(rankPalette(e, '', ['roll.all', 'project.save']).slice(0, 2).map((x) => x.id), ['roll.all', 'project.save']);
  assert.deepEqual(pushRecent(['a', 'b', 'c'], 'b', 3), ['b', 'a', 'c']);
  assert.deepEqual(pushRecent(['a', 'b', 'c'], 'd', 3), ['d', 'a', 'b']);
});

test('coerceParams types values, applies defaults and reports what is missing', () => {
  const params = paletteEntries(actions).find((x) => x.id === 'roll.part').params;
  assert.deepEqual(coerceParams(params, { part: 'fonts', wildness: '80' }), { params: { part: 'fonts', wildness: 80 }, errors: {}, ok: true });
  assert.deepEqual(coerceParams(params, { part: 'fonts' }).params, { part: 'fonts', wildness: 50 });
  const bad = coerceParams(params, { part: '', wildness: 'lots' });
  assert.equal(bad.ok, false);
  assert.deepEqual(Object.keys(bad.errors).sort(), ['part', 'wildness']);
  assert.equal(coerceParams(params, { part: 'sounds' }).errors.part, 'Pick one of the choices');
});
