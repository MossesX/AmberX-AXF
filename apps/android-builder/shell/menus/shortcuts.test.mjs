import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildKeymap, eventCombo, firesWhileTyping, formatShortcut, isTypingTarget, parseShortcut } from './shortcuts.mjs';

const pc = { apple: false }, mac = { apple: true };

test('parseShortcut normalises modifiers, aliases and order', () => {
  assert.equal(parseShortcut('Mod+Shift+P', pc), 'ctrl+shift+p');
  assert.equal(parseShortcut('Mod+Shift+P', mac), 'meta+shift+p');
  assert.equal(parseShortcut('shift+ctrl+p', pc), 'ctrl+shift+p');
  assert.equal(parseShortcut('Cmd+,', pc), 'meta+,');
  assert.equal(parseShortcut('Alt+Up', pc), 'alt+arrowup');
  assert.equal(parseShortcut('F11', pc), 'f11');
  assert.equal(parseShortcut('Mod++', pc), 'ctrl++');
  assert.equal(parseShortcut('Esc', pc), 'escape');
});

test('parseShortcut rejects what is not a single chord', () => {
  for (const bad of ['', 'Mod', 'Mod+A+B', null, 12]) assert.equal(parseShortcut(bad, pc), '');
});

test('eventCombo matches parseShortcut output', () => {
  assert.equal(eventCombo({ key: 'P', ctrlKey: true, shiftKey: true }), 'ctrl+shift+p');
  assert.equal(eventCombo({ key: ',', metaKey: true }), 'meta+,');
  assert.equal(eventCombo({ key: '?', shiftKey: true }), '?');
  assert.equal(eventCombo({ key: 'ArrowUp', altKey: true }), 'alt+arrowup');
  assert.equal(eventCombo({ key: 'Shift', shiftKey: true }), '');
  assert.equal(eventCombo({ key: 'F11' }), 'f11');
});

test('formatShortcut is readable per platform', () => {
  assert.equal(formatShortcut('Mod+Shift+P', pc), 'Ctrl+Shift+P');
  assert.equal(formatShortcut('Mod+Shift+P', mac), '⌘⇧P');
  assert.equal(formatShortcut('Mod+Enter', pc), 'Ctrl+Enter');
  assert.equal(formatShortcut('Mod++', pc), 'Ctrl++');
  assert.equal(formatShortcut('nonsense+a+b', pc), '');
});

test('buildKeymap keeps the first binding and reports conflicts', () => {
  const km = buildKeymap([
    { shortcut: 'Mod+S', action: 'save' }, { shortcut: 'Ctrl+S', action: 'sync' }, { shortcut: 'Mod+S', action: 'save' }, { shortcut: 'F5', action: 'run' },
  ], pc);
  assert.equal(km.map.get('ctrl+s').action, 'save');
  assert.deepEqual(km.conflicts, [{ combo: 'ctrl+s', kept: 'save', dropped: 'sync' }]);
  assert.equal(km.byAction.get('run').combo, 'f5');
});

test('buildKeymap applies user overrides and unbinding', () => {
  const km = buildKeymap([{ shortcut: 'Mod+S', action: 'save' }, { shortcut: 'Mod+Shift+S', action: 'save' }, { shortcut: 'F5', action: 'run' }], { ...pc, overrides: { save: 'ctrl+j', run: '' } });
  assert.deepEqual([...km.map.keys()], ['ctrl+j']);
  assert.equal(km.byAction.has('run'), false);
});

test('typing targets only let chords through', () => {
  assert.equal(isTypingTarget({ tagName: 'INPUT', type: 'text' }), true);
  assert.equal(isTypingTarget({ tagName: 'INPUT', type: 'checkbox' }), false);
  assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTypingTarget({ tagName: 'BUTTON' }), false);
  assert.equal(firesWhileTyping('ctrl+s'), true);
  assert.equal(firesWhileTyping('f11'), true);
  assert.equal(firesWhileTyping('shift+a'), false);
  assert.equal(firesWhileTyping('?'), false);
});
