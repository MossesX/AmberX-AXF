// Reset to defaults, per part: every registered part resets to its boilerplate default, nothing else moves,
// and the document stays valid.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOILERPLATES, PARTS, PART_PATHS, ROLLABLE_PART_PATHS,
  createProjectDoc, defaultsFor, validateProjectDoc,
  resetPart, resetParts, resetPartDetailed, partDefault, isPartDefault, reconcileRefs,
  getAt, setAt, isLocked, partTree, descendantParts, ancestorParts, getPart,
} from '../index.mjs';
import * as defaultsModule from '../defaults.mjs';

const NOW = '2026-12-03T12:00:00.000Z';
const make = (boilerplate = 'tabbed') => createProjectDoc({ name: 'Family Tracker', boilerplate, now: NOW });

// A value that differs from the default of every part, and keeps the document valid.
const CHANGED = {
  template: 'custom-layout',
  'theme.fonts': { heading: 'Lora', body: 'Inter', mono: 'Fira Code', scale: 'large' },
  'theme.colors': { primary: '#FF00AA', secondary: '#00FFAA', tertiary: '#AA00FF', accents: ['#123456'], background: '#000000', surface: '#111111', error: '#FF0000' },
  'theme.fontColors': { heading: '#FFFFFF', body: '#EEEEEE', muted: '#999999', link: '#00AAFF', onPrimary: '#000000' },
  'theme.colorCount': 5,
  'theme.wildness': 90,
  'theme.contrast': 'high',
  'theme.logo': { kind: 'icon', text: '', icon: 'rocket', image: null, shape: 'circle' },
  themeMode: 'full-changer',
  'shell.appMenu': { items: [{ id: 'only', label: 'Only', action: { type: 'about' } }] },
  'shell.nav.kind': 'drawer',
  'shell.nav.items': [{ id: 'settings', label: 'Prefs', icon: 'tune', screen: 'settings' }],
  'shell.toolbars': [{ id: 'everywhere', screen: '*', place: 'bottom', items: [] }],
  'shell.dataViews': [],
  'shell.settings': { sections: [{ id: 'mine', title: 'Mine', items: [{ type: 'toggle', id: 'flag', label: 'Flag', default: false }] }] },
  'shell.animations.transition': 'slide',
  'shell.animations.listItems': 'scale',
  'shell.animations.buttons': 'bounce',
  'shell.animations.speed': 'fast',
  'shell.animations.respectReduceMotion': false,
};
const LEAVES = Object.keys(CHANGED);

function customized(boilerplate = 'tabbed') {
  const doc = make(boilerplate);
  for (const [path, value] of Object.entries(CHANGED)) setAt(doc, path, structuredClone(value));
  doc.features.push({ id: 'notepad', config: { pinned: true } });
  doc.overrides.files['app/src/main/java/Main.kt'] = { content: 'fun main() {}', baseHash: null, updatedAt: NOW };
  doc.locks.push('theme.colors', 'shell.animations');
  doc.aiUsage = { totals: { requests: 1, inputTokens: 10, outputTokens: 20 }, events: [{ at: NOW, userId: 'u1', kind: 'edit', model: 'claude-fable-5-2', inputTokens: 10, outputTokens: 20 }] };
  return doc;
}

test('the fixture is valid and differs from the default at every part', () => {
  const doc = customized();
  assert.deepEqual(validateProjectDoc(doc).errors, []);
  for (const path of PART_PATHS.filter((p) => !['screens', 'data'].includes(p))) {
    assert.equal(isPartDefault(doc, path), false, path);
  }
  // Every registered part is either a fixture leaf, contains one, or is screens/data (covered below).
  for (const path of PART_PATHS) {
    assert.ok(LEAVES.some((leaf) => leaf === path || leaf.startsWith(`${path}.`)) || ['screens', 'data'].includes(path), path);
  }
});

for (const path of PART_PATHS) {
  test(`resetPart("${path}") restores the default and leaves every other part alone`, () => {
    const doc = customized();
    const before = structuredClone(doc);
    const next = resetPart(doc, path);

    assert.deepEqual(doc, before, 'the input is not modified');
    assert.deepEqual(getAt(next, path), getAt(defaultsFor('tabbed', { name: doc.name }), path));
    assert.equal(isPartDefault(next, path), true);
    assert.deepEqual(validateProjectDoc(next).errors, []);

    for (const leaf of LEAVES) {
      const inside = leaf === path || leaf.startsWith(`${path}.`);
      if (!inside) assert.deepEqual(getAt(next, leaf), CHANGED[leaf], `${leaf} is untouched`);
    }
    for (const key of ['id', 'name', 'packageName', 'boilerplate', 'features', 'overrides', 'locks', 'rollHistory', 'snapshots', 'aiUsage', 'createdAt']) {
      assert.deepEqual(next[key], before[key], `${key} is untouched`);
    }
    assert.deepEqual(resetPart(next, path), next, 'resetting twice changes nothing more');
  });
}

for (const boilerplate of BOILERPLATES) {
  test(`${boilerplate}: resetting the top-level parts of a customized document returns the stock document`, () => {
    const stock = make(boilerplate);
    const doc = customized(boilerplate);
    doc.screens = [{ id: 'only', title: 'Only', kind: 'custom', regions: ['main'] }, { id: 'settings', title: 'Settings', kind: 'settings', regions: ['main'] }];
    doc.data.sources = [];
    doc.features = []; doc.overrides.files = {}; doc.locks = []; doc.aiUsage = stock.aiUsage;
    const next = resetParts(doc, ['screens', 'data', 'template', 'theme', 'themeMode', 'shell']);
    assert.deepEqual(next, stock);
    for (const path of PART_PATHS) assert.equal(isPartDefault(next, path), true, path);
  });
}

test('the default follows the document: its boilerplate and its name', () => {
  const doc = { ...make('dashboard'), name: 'Zed Yard' };
  assert.equal(resetPart(doc, 'theme.logo').theme.logo.text, 'ZY');
  assert.equal(partDefault(doc, 'shell.nav.kind'), 'rail');
  assert.equal(partDefault({ ...doc, boilerplate: null }, 'shell.nav.kind'), 'none');
});

test('resetting a part drops shell entries left pointing at nothing, and reports them', () => {
  const doc = make('chat-social');
  doc.screens.push({ id: 'gallery', title: 'Gallery', kind: 'custom', regions: ['main', 'side'] });
  doc.data.sources.push({ id: 'photos', name: 'Photos', kind: 'sample', fields: [] });
  doc.shell.nav.items.push({ id: 'gallery', label: 'Gallery', icon: 'image', screen: 'gallery' });
  doc.shell.toolbars.push({ id: 'gallery-top', screen: 'gallery', place: 'top', items: [] });
  doc.shell.toolbars.push({ id: 'all', screen: '*', place: 'bottom', items: [{ id: 'g', label: 'Gallery', action: { type: 'navigate', target: 'gallery' } }, { id: 's', label: 'Search', action: { type: 'search' } }] });
  doc.shell.appMenu.items.push({ id: 'gallery', label: 'Gallery', action: { type: 'navigate', target: 'gallery' } });
  doc.shell.dataViews.push({ id: 'gallery-grid', screen: 'gallery', region: 'side', kind: 'grid', source: 'photos' });
  doc.shell.dataViews.push({ id: 'chats-photos', screen: 'chats', region: 'main', kind: 'cards', source: 'photos' });
  doc.shell.settings.sections[0].items.push({ type: 'link', id: 'open-gallery', label: 'Gallery', action: { type: 'navigate', target: 'gallery' } });
  assert.deepEqual(validateProjectDoc(doc).errors, []);
  assert.deepEqual(reconcileRefs(doc), { doc, removed: [] });

  const afterScreens = resetPartDetailed(doc, 'screens');
  assert.deepEqual(validateProjectDoc(afterScreens.doc).errors, []);
  assert.equal(afterScreens.removed.length, 6);
  assert.deepEqual(afterScreens.doc.shell.dataViews.map((v) => v.id).slice(-1), ['chats-photos']);
  assert.deepEqual(afterScreens.doc.shell.toolbars.at(-1).items.map((i) => i.id), ['s']);
  assert.ok(afterScreens.doc.shell.toolbars.some((t) => t.screen === '*'), 'all-screens toolbars survive');

  const afterData = resetPartDetailed(doc, 'data');
  assert.deepEqual(validateProjectDoc(afterData.doc).errors, []);
  assert.deepEqual(afterData.removed.length, 2);
  assert.ok(afterData.doc.shell.nav.items.some((i) => i.screen === 'gallery'), 'unrelated entries are kept');

  // Resetting navigation while a default screen is gone keeps only the items that still have a screen.
  const fewer = structuredClone(doc);
  fewer.screens = fewer.screens.filter((s) => s.id !== 'contacts');
  const { doc: reconciled } = reconcileRefs(fewer);
  const navReset = resetPart(reconciled, 'shell.nav');
  assert.deepEqual(navReset.shell.nav.items.map((i) => i.id), ['chats', 'profile']);
  assert.deepEqual(validateProjectDoc(navReset).errors, []);
});

test('reset ignores locks (locks are for roll) and rejects unknown parts', () => {
  const doc = customized();
  assert.equal(isLocked(doc, 'theme.colors'), true);
  assert.equal(isPartDefault(resetPart(doc, 'theme.colors'), 'theme.colors'), true);
  for (const bad of ['theme.nope', 'features', 'shell.nav.items.0', '', 'locks', '__proto__']) {
    assert.throws(() => resetPart(doc, bad), /Unknown part/, bad);
  }
});

test('reset is exported from defaults.mjs too', () => {
  assert.equal(defaultsModule.resetPart, resetPart);
});

test('part registry: tree, locks and path helpers', () => {
  assert.equal(new Set(PART_PATHS).size, PART_PATHS.length);
  const stock = make();
  for (const part of PARTS) assert.notEqual(getAt(stock, part.path), undefined, `${part.path} exists in a document`);
  assert.ok(ROLLABLE_PART_PATHS.includes('theme.wildness') && ROLLABLE_PART_PATHS.includes('shell.nav.kind'));
  assert.ok(!ROLLABLE_PART_PATHS.includes('shell.animations.respectReduceMotion'));
  assert.equal(getPart('theme.logo').category, 'logo');
  assert.equal(getPart('nope'), null);

  const count = (nodes) => nodes.reduce((n, node) => n + 1 + count(node.children), 0);
  assert.equal(count(partTree()), PARTS.length);
  assert.equal(count(partTree({ rollableOnly: true })), ROLLABLE_PART_PATHS.length);
  const shell = partTree().find((n) => n.path === 'shell');
  assert.deepEqual(shell.children.map((n) => n.path), ['shell.appMenu', 'shell.nav', 'shell.toolbars', 'shell.dataViews', 'shell.settings', 'shell.animations']);
  assert.deepEqual(descendantParts('shell.nav').map((p) => p.path), ['shell.nav.kind', 'shell.nav.items']);
  assert.deepEqual(ancestorParts('shell.nav.kind').map((p) => p.path), ['shell', 'shell.nav']);

  const doc = { locks: ['theme', 'shell.nav.kind'] };
  assert.equal(isLocked(doc, 'theme'), true);
  assert.equal(isLocked(doc, 'theme.colors'), true, 'a locked parent locks its children');
  assert.equal(isLocked(doc, 'themeMode'), false, 'a name prefix is not a parent');
  assert.equal(isLocked(doc, 'shell.nav'), false, 'a locked child does not lock its parent');
  assert.equal(isLocked({}, 'theme'), false);
  assert.equal(getAt({ a: { b: null } }, 'a.b.c'), undefined);
  assert.deepEqual(setAt({}, 'a.b.c', 1), { a: { b: { c: 1 } } });
});
