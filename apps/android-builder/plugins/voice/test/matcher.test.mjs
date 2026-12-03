import { test } from 'node:test';
import assert from 'node:assert/strict';
import { match, matchAll, compileCatalog, compilePhrase, resolveSlot, matchEnum, tokenize, normalize } from '../matcher.mjs';
import { actions } from './fixtures.mjs';

const cat = compileCatalog(actions());
const m = (text, opts) => match(text, cat, opts);
const call = (text, opts) => {
  const r = m(text, opts);
  return r && { id: r.id, params: r.params, complete: r.complete };
};

test('plain phrases match regardless of case, punctuation and filler', () => {
  assert.deepEqual(call('Make me an Android app'), { id: 'wizard.start', params: {}, complete: true });
  assert.deepEqual(call('Make me an Android app!'), { id: 'wizard.start', params: {}, complete: true });
  assert.deepEqual(call('hey builder, can you make me an android app please'), { id: 'wizard.start', params: {}, complete: true });
  assert.deepEqual(call('Next step.'), { id: 'wizard.next', params: {}, complete: true });
  assert.deepEqual(call('next'), { id: 'wizard.next', params: {}, complete: true });
  assert.deepEqual(call('Undo'), { id: 'edit.undo', params: {}, complete: true });
  assert.deepEqual(call('undo that please'), { id: 'edit.undo', params: {}, complete: true });
});

test('slots resolve enum values loosely', () => {
  assert.deepEqual(call('add GPS tracker'), { id: 'features.add', params: { feature: 'gps-tracker' }, complete: true });
  assert.deepEqual(call('add a gps tracker'), { id: 'features.add', params: { feature: 'gps-tracker' }, complete: true });
  assert.deepEqual(call('Add the voice recorder feature'), { id: 'features.add', params: { feature: 'voice-recorder' }, complete: true });
  assert.deepEqual(call('add gps-tracker'), { id: 'features.add', params: { feature: 'gps-tracker' }, complete: true });
  assert.deepEqual(call('use shared axis transitions'), { id: 'shell.transition', params: { style: 'shared-axis' }, complete: true });
  assert.deepEqual(call('set navigation to bottom bar'), { id: 'shell.nav', params: { kind: 'bottom-bar' }, complete: true });
  assert.deepEqual(call('pick the map boilerplate'), { id: 'wizard.boilerplate', params: { boilerplate: 'map' }, complete: true });
});

test('plurals and British/American spellings resolve to the same option', () => {
  assert.deepEqual(call('roll the colors'), { id: 'roll.part', params: { part: 'colours' }, complete: true });
  assert.deepEqual(call('roll the colours'), { id: 'roll.part', params: { part: 'colours' }, complete: true });
  assert.deepEqual(call('lock fonts'), { id: 'roll.lock', params: { part: 'fonts' }, complete: true });
  assert.deepEqual(call('lock the font'), { id: 'roll.lock', params: { part: 'fonts' }, complete: true });
  assert.deepEqual(call('roll the font colors'), { id: 'roll.part', params: { part: 'font-colours' }, complete: true });
});

test('the phrase with more literal words wins', () => {
  // "roll everything" is literal in roll.all and would be a slot value in "roll {part}"
  assert.deepEqual(call('roll everything'), { id: 'roll.all', params: {}, complete: true });
  // "unlock fonts" must not read as lock + "un..."
  assert.deepEqual(call('unlock fonts'), { id: 'roll.unlock', params: { part: 'fonts' }, complete: true });
  assert.deepEqual(call('drop the notepad feature'), { id: 'features.remove', params: { feature: 'notepad' }, complete: true });
});

test('articles in a phrase are optional', () => {
  assert.deepEqual(call('roll colors'), { id: 'roll.part', params: { part: 'colours' }, complete: true });
  assert.deepEqual(call('pick map boilerplate'), { id: 'wizard.boilerplate', params: { boilerplate: 'map' }, complete: true });
});

test('a phrase with an empty slot is a partial match naming the missing param', () => {
  const r = m('add');
  assert.equal(r.id, 'features.add');
  assert.equal(r.complete, false);
  assert.deepEqual(r.missing.map((p) => p.name), ['feature']);
  const lock = m('lock');
  assert.equal(lock.id, 'roll.lock');
  assert.deepEqual(lock.missing.map((p) => p.name), ['part']);
});

test('a slot value that is not an option is reported as invalid, not dropped', () => {
  const r = m('roll the bananas');
  assert.equal(r.id, 'roll.part');
  assert.equal(r.complete, false);
  assert.equal(r.invalid[0].param.name, 'part');
  assert.equal(r.invalid[0].heard, 'bananas');
});

test('free-text slots keep the speaker\'s spelling', () => {
  assert.deepEqual(call('call it Family Tracker'), { id: 'project.rename', params: { name: 'Family Tracker' }, complete: true });
  assert.deepEqual(call('restore snapshot Before roll 7'), { id: 'snapshots.restore', params: { snapshot: 'Before roll 7' }, complete: true });
});

test('numbers may be spoken as words', () => {
  assert.deepEqual(call('use three colors'), { id: 'theme.colorCount', params: { count: 3 }, complete: true });
  assert.deepEqual(call('use 4 colors'), { id: 'theme.colorCount', params: { count: 4 }, complete: true });
  assert.deepEqual(call('set colour count to twenty one'), { id: 'theme.colorCount', params: { count: 21 }, complete: true });
  assert.equal(m('use many colors').complete, false);
});

test('optional params take their default, booleans read on and off', () => {
  assert.deepEqual(call('dark mode'), { id: 'preview.dark', params: { on: true }, complete: true });
  assert.deepEqual(call('dark mode off'), { id: 'preview.dark', params: { on: false }, complete: true });
});

test('disabled actions are skipped', () => {
  assert.equal(m('undo', { isEnabled: (id) => id !== 'edit.undo' }), null);
  assert.equal(m('next', { isEnabled: () => { throw new Error('boom'); } }), null);
});

test('nothing matches unknown sentences or empty input', () => {
  assert.equal(m('order a pizza'), null);
  assert.equal(m(''), null);
  assert.equal(m('   ...  '), null);
});

test('partial matching can be switched off', () => {
  assert.equal(m('add', { partial: false }), null);
});

test('matchAll returns alternatives best first, without duplicates', () => {
  const all = matchAll('roll the colors', cat);
  assert.equal(all[0].id, 'roll.part');
  const keys = all.map((r) => `${r.id}:${JSON.stringify(r.params)}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('the catalogue reports bad phrases instead of throwing', () => {
  const { entries, errors } = compileCatalog([
    { id: 'ok', title: 'Ok', voice: ['do it'] },
    { id: 'bad', title: 'Bad', params: {}, voice: ['set {missing}', '{}'] },
    null,
    { id: 'quiet', title: 'Quiet' },
  ]);
  assert.equal(entries.length, 3);
  assert.equal(errors.length, 2);
  assert.match(errors[0].message, /unknown param "missing"/);
});

test('compilePhrase keeps param spelling and treats articles as optional', () => {
  const c = compilePhrase('set the {fontColors} now', ['fontColors']);
  assert.deepEqual(c.slots, ['fontColors']);
  assert.equal(c.literal, 2);
  assert.equal(c.parts.find((p) => p.word === 'the').optional, true);
  assert.throws(() => compilePhrase('{x}', ['x']), /needs at least one word/);
});

test('resolveSlot and matchEnum', () => {
  assert.deepEqual(resolveSlot({ name: 'n', type: 'integer' }, 'the five'), { ok: true, value: 5 });
  assert.equal(resolveSlot({ name: 'n', type: 'integer' }, 'two point five').ok, false);
  assert.deepEqual(resolveSlot({ name: 'n', type: 'number' }, '2.5'), { ok: true, value: 2.5 });
  assert.deepEqual(resolveSlot({ name: 'b', type: 'boolean' }, 'Yes'), { ok: true, value: true });
  assert.deepEqual(resolveSlot({ name: 'o', type: 'array' }, '[1,2]'), { ok: true, value: [1, 2] });
  assert.equal(resolveSlot({ name: 's', type: 'string' }, '').ok, false);
  assert.equal(matchEnum(['gps-tracker', 'group-tracker'], ['tracker']), undefined, 'ambiguous');
  assert.equal(matchEnum(['gps-tracker', 'group-tracker'], ['gps']), 'gps-tracker');
  assert.equal(matchEnum(['fade', 'slide'], ['zoom']), undefined);
});

test('tokenize and normalize', () => {
  assert.deepEqual(tokenize("Don't roll the COLORS!").words, ['dont', 'roll', 'the', 'colors']);
  assert.equal(normalize('shared_axis  transitions, please.'), 'shared axis transitions please');
  assert.equal(normalize('version 1.5'), 'version 1.5');
});
