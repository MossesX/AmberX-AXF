import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildToolbar, SETTINGS_ACTION } from './model.mjs';

const actions = [
  { id: 'project.save', title: 'Save', icon: 'save', toolbar: { order: 20, group: 'project' } },
  { id: 'project.new', title: 'New app', icon: 'plus', toolbar: { order: 10, group: 'project', label: true } },
  { id: 'edit.undo', title: 'Undo', icon: 'undo', toolbar: true, enabled: () => false },
  { id: 'hidden.one', title: 'Not on the toolbar' },
  { id: SETTINGS_ACTION, title: 'Settings', icon: 'settings', toolbar: true },
];

test('the toolbar is built from flagged actions, grouped and ordered', () => {
  const groups = buildToolbar({ actions });
  assert.deepEqual(groups.map((g) => [g.id, g.items.map((i) => i.action)]), [['project', ['project.new', 'project.save']], ['edit', ['edit.undo']], ['shell', [SETTINGS_ACTION]]]);
  assert.equal(groups[0].items[0].showLabel, true);
  assert.equal(groups[1].items[0].disabled, true);
});

test('Settings is always the last button, exactly once, even with nothing registered', () => {
  const empty = buildToolbar({ actions: [] });
  assert.deepEqual(empty, [{ id: 'shell', items: [{ ...empty[0].items[0], action: SETTINGS_ACTION, title: 'Settings', icon: 'settings' }] }]);
  const all = buildToolbar({ actions }).flatMap((g) => g.items).filter((i) => i.action === SETTINGS_ACTION);
  assert.equal(all.length, 1);
});

test('menu items flagged for the toolbar join it with their params, without duplicating the action', () => {
  const groups = buildToolbar({
    actions: [...actions, { id: 'layout.set', title: 'Layout' }],
    menus: { app: [{ id: 'view', title: 'View', children: [{ id: 'l.focus', title: 'Focus layout', icon: 'code', action: 'layout.set', params: { layout: 'focus' }, toolbar: { group: 'view' }, checked: () => true }] }], nav: [{ id: 'n.save', action: 'project.save', toolbar: true }] },
    shortcutLabel: (id) => (id === 'project.save' ? 'Ctrl+S' : ''),
  });
  const flat = groups.flatMap((g) => g.items);
  const focus = flat.find((i) => i.id === 'l.focus');
  assert.deepEqual([focus.params, focus.checked, focus.title], [{ layout: 'focus' }, true, 'Focus layout']);
  assert.equal(flat.filter((i) => i.action === 'project.save').length, 1);
  assert.equal(flat.find((i) => i.action === 'project.save').shortcutLabel, 'Ctrl+S');
});

test('a toolbar item bound to an unregistered action is shown disabled', () => {
  const [g] = buildToolbar({ actions: [], menus: { app: [{ id: 'x', title: 'X', action: 'not.there', toolbar: true }] } });
  assert.deepEqual([g.items[0].action, g.items[0].disabled], ['not.there', true]);
});
