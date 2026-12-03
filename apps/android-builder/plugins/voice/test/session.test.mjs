import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession, slotPrompt } from '../session.mjs';
import { looksDestructive, dangerActionIds, idList } from '../destructive.mjs';
import { buildHelp, phrasePattern, phraseExample } from '../help.mjs';
import { actions } from './fixtures.mjs';

function setup({ confirm = true, fail = null } = {}) {
  const ran = [];
  const list = actions();
  const session = createSession({
    catalog: () => list,
    isDestructive: (a) => looksDestructive(a),
    confirmDestructive: () => confirm,
    run: async (id, params, ctx) => {
      if (fail === id) throw new Error('no project is open');
      ran.push({ id, params, source: ctx.source });
      return id === 'roll.part' ? { say: `Rolled the ${params.part}.` } : undefined;
    },
  });
  return { session, ran };
}

test('a complete command runs at once, as source voice', async () => {
  const { session, ran } = setup();
  const r = await session.handle('add GPS tracker');
  assert.equal(r.kind, 'ran');
  assert.deepEqual(ran, [{ id: 'features.add', params: { feature: 'gps-tracker' }, source: 'voice' }]);
  assert.equal(r.say, 'Add feature (feature gps tracker).');
});

test('an action can phrase its own reply', async () => {
  const { session } = setup();
  assert.equal((await session.handle('roll the colors')).say, 'Rolled the colours.');
});

test('slot filling asks for a missing param, then runs with the answer', async () => {
  const { session, ran } = setup();
  const ask = await session.handle('add');
  assert.equal(ask.kind, 'ask');
  assert.equal(ask.param, 'feature');
  assert.match(ask.say, /^Which feature\? account login, multi user/);
  assert.equal(session.pending().kind, 'slot');
  const r = await session.handle('the notepad');
  assert.equal(r.kind, 'ran');
  assert.deepEqual(ran.at(-1), { id: 'features.add', params: { feature: 'notepad' }, source: 'voice' });
  assert.equal(session.pending(), null);
});

test('an unclear slot value asks again, naming what was heard', async () => {
  const { session, ran } = setup();
  const r1 = await session.handle('roll the bananas');
  assert.equal(r1.kind, 'ask');
  assert.match(r1.say, /I didn't catch "bananas" as a part/);
  const r2 = await session.handle('pineapples');
  assert.equal(r2.kind, 'ask');
  assert.equal(r2.repeat, true);
  const r3 = await session.handle('fonts');
  assert.equal(r3.kind, 'ran');
  assert.deepEqual(ran, [{ id: 'roll.part', params: { part: 'fonts' }, source: 'voice' }]);
});

test('a chip answer fills the slot', async () => {
  const { session, ran } = setup();
  await session.handle('lock');
  await session.answer('font-colours');
  assert.deepEqual(ran, [{ id: 'roll.lock', params: { part: 'font-colours' }, source: 'voice' }]);
});

test('a new complete command replaces a pending question', async () => {
  const { session, ran } = setup();
  await session.handle('add');
  const r = await session.handle('undo');
  assert.equal(r.kind, 'ran');
  assert.deepEqual(ran.map((x) => x.id), ['edit.undo']);
});

test('free-text slots take the whole answer', async () => {
  const { session, ran } = setup();
  const ask = await session.handle('call it');
  assert.equal(ask.say, 'What new name?');
  await session.handle('Family Group Tracker');
  assert.deepEqual(ran, [{ id: 'project.rename', params: { name: 'Family Group Tracker' }, source: 'voice' }]);
});

test('destructive actions wait for yes', async () => {
  const { session, ran } = setup();
  const c = await session.handle('delete this project');
  assert.equal(c.kind, 'confirm');
  assert.match(c.say, /Delete project: are you sure\? Say yes or no\./);
  assert.equal(ran.length, 0);
  const again = await session.handle('banana');
  assert.equal(again.kind, 'confirm');
  assert.equal(again.repeat, true);
  const r = await session.handle('yes, do it');
  assert.equal(r.kind, 'ran');
  assert.deepEqual(ran.map((x) => x.id), ['project.delete']);
});

test('no, cancel and never mind drop a pending action', async () => {
  const { session, ran } = setup();
  await session.handle('remove notepad');
  assert.equal((await session.handle('no')).kind, 'cancelled');
  await session.handle('delete the project');
  assert.equal((await session.handle('never mind')).kind, 'cancelled');
  await session.handle('add');
  assert.equal((await session.handle('cancel')).kind, 'cancelled');
  assert.equal(ran.length, 0);
  assert.equal(session.pending(), null);
});

test('slot filling and confirmation chain: the missing param first, then yes', async () => {
  const { session, ran } = setup();
  assert.equal((await session.handle('remove')).kind, 'ask');
  const c = await session.handle('gps tracker');
  assert.equal(c.kind, 'confirm');
  assert.match(c.say, /Remove feature \(feature gps tracker\)/);
  await session.confirm(true);
  assert.deepEqual(ran, [{ id: 'features.remove', params: { feature: 'gps-tracker' }, source: 'voice' }]);
});

test('confirmation can be switched off', async () => {
  const { session, ran } = setup({ confirm: false });
  assert.equal((await session.handle('delete this project')).kind, 'ran');
  assert.equal(ran.length, 1);
});

test('undo is never treated as destructive', async () => {
  const { session } = setup();
  assert.equal((await session.handle('undo')).kind, 'ran');
});

test('a failing action is reported in the reply and the transcript', async () => {
  const { session } = setup({ fail: 'wizard.next' });
  const r = await session.handle('next step');
  assert.equal(r.kind, 'error');
  assert.equal(r.say, "That didn't work: no project is open");
  assert.equal(session.transcript().at(-1).kind, 'error');
});

test('unknown sentences get a helpful reply', async () => {
  const { session } = setup();
  const r = await session.handle('order a pizza');
  assert.equal(r.kind, 'nomatch');
  assert.match(r.say, /what can I say/);
});

test('the transcript records both sides and notifies subscribers', async () => {
  const { session } = setup();
  const seen = [];
  session.subscribe((s) => seen.push(s.transcript.length));
  session.subscribe(() => { throw new Error('broken listener'); });
  await session.handle('next', { typed: true });
  const t = session.transcript();
  assert.deepEqual(t.map((e) => e.who), ['you', 'builder']);
  assert.equal(t[0].typed, true);
  assert.deepEqual(seen, [2]);
  session.clear();
  assert.equal(session.transcript().length, 0);
});

test('slotPrompt wording', () => {
  assert.equal(slotPrompt({ name: 'count', type: 'integer' }), 'What count? Say a number.');
  assert.equal(slotPrompt({ name: 'on', type: 'boolean', description: 'Dark mode' }), 'Dark mode: yes or no?');
  assert.equal(slotPrompt({ name: 'style', enum: ['fade', 'slide'] }), 'Which style? fade or slide.');
  assert.match(slotPrompt({ name: 'x', enum: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }), /a, b, c, d, e, f, or one of 2 more\.$/);
});

test('looksDestructive combines menu danger flags, wording and settings', () => {
  const by = (id) => actions().find((a) => a.id === id);
  assert.equal(looksDestructive(by('project.delete')), true);
  assert.equal(looksDestructive(by('features.remove')), true);
  assert.equal(looksDestructive(by('snapshots.restore')), true);
  assert.equal(looksDestructive(by('edit.undo')), false);
  assert.equal(looksDestructive(by('features.add')), false);
  assert.equal(looksDestructive(by('roll.all')), false);
  assert.equal(looksDestructive(by('roll.all'), { always: ['roll.all'] }), true);
  assert.equal(looksDestructive(by('project.delete'), { never: ['project.delete'] }), false);
  assert.equal(looksDestructive(by('wizard.next'), { dangerIds: new Set(['wizard.next']) }), true);
  assert.equal(looksDestructive({ id: 'x.go', title: 'Go', description: 'This cannot be undone.' }), true);
  const menus = { raw: (m) => (m === 'app' ? [{ action: 'a.b', danger: true }, { action: 'c.d' }] : m === 'nav' ? null : (() => { throw new Error('x'); })()) };
  assert.deepEqual([...dangerActionIds(menus)], ['a.b']);
  assert.deepEqual(idList(' a.b, c.d  e '), ['a.b', 'c.d', 'e']);
});

test('the help list is generated from the registry', () => {
  const groups = buildHelp(actions(), { isEnabled: (id) => id !== 'edit.redo' });
  const labels = groups.map((g) => g.label);
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b)));
  const all = groups.flatMap((g) => g.items);
  assert.equal(all.find((i) => i.id === 'build.apk'), undefined, 'actions without phrases are left out');
  const add = all.find((i) => i.id === 'features.add');
  assert.equal(add.phrases[0].pattern, 'add <feature>');
  assert.equal(add.phrases[0].example, 'add account login');
  assert.equal(add.slots[0].options.includes('gps tracker'), true);
  assert.equal(all.find((i) => i.id === 'edit.redo').enabled, false);
  const filtered = buildHelp(actions(), { filter: 'gps' }).flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual(filtered.sort(), ['features.add', 'features.remove']);
  assert.equal(phrasePattern('set {fontColors} now'), 'set <font colors> now');
  assert.equal(phraseExample('use {count} colors', [{ name: 'count', type: 'integer' }]), 'use 3 colors');
});
