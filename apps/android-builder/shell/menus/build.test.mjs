import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionIndex, buildAppMenu, buildContextMenu, buildMenu, buildNav, collectBindings, normalizeAction, normalizeItem, normalizeParams, titleFromId, walkMenu } from './build.mjs';

const actions = actionIndex([
  { id: 'project.new', title: 'New app', shortcut: 'Mod+N', icon: 'plus' },
  { id: 'project.save', title: 'Save' },
  { id: 'roll.all', title: 'Roll everything', danger: true },
  { id: 'pane.hide', title: 'Hide window', enabled: (ctx) => !!ctx.paneId },
  { id: 'off.always', title: 'Off', enabled: false },
]);
const ids = (nodes) => nodes.map((n) => (n.type === 'separator' ? '-' : n.id));

test('titleFromId reads dotted camel-case ids', () => {
  assert.equal(titleFromId('project.saveAs'), 'Project: Save as');
  assert.equal(titleFromId('roll'), 'Roll');
  assert.equal(titleFromId(''), '');
});

test('normalizeItem accepts label / actionId aliases and rejects empties', () => {
  assert.equal(normalizeItem(null), null);
  assert.equal(normalizeItem({}), null);
  const it = normalizeItem({ label: 'Open', actionId: 'project.open', key: 'Mod+O' });
  assert.deepEqual([it.id, it.title, it.action, it.shortcut, it.order], ['project.open', 'Open', 'project.open', 'Mod+O', 100]);
  assert.equal(normalizeItem({ separator: true }).separator, true);
});

test('normalizeParams reads arrays, maps and JSON-schema shapes', () => {
  assert.deepEqual(normalizeParams(['name']).map((p) => [p.name, p.type]), [['name', 'string']]);
  const map = normalizeParams({ part: { options: ['a', 'b'], required: true }, n: 'number' });
  assert.equal(map[0].type, 'choice');
  assert.deepEqual(map[0].options, [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }]);
  assert.equal(map[1].type, 'number');
  const schema = normalizeParams({ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] });
  assert.deepEqual([schema[0].name, schema[0].required], ['id', true]);
});

test('normalizeAction fills title and category from the id', () => {
  const a = normalizeAction('layout.set', { run() {} });
  assert.deepEqual([a.title, a.category], ['Layout: Set', 'Layout']);
  assert.equal(normalizeAction('', {}), null);
});

test('items sort by order then registration, and take title, icon and shortcut from the action', () => {
  const tree = buildMenu([
    { id: 'b', action: 'project.save', order: 20 },
    { id: 'a', action: 'project.new', order: 10 },
    { id: 'c', action: 'roll.all', order: 20 },
  ], { actions });
  assert.deepEqual(ids(tree), ['a', 'b', 'c']);
  assert.deepEqual([tree[0].title, tree[0].icon, tree[0].shortcut], ['New app', 'plus', 'Mod+N']);
  assert.equal(tree[2].danger, true);
});

test('groups stay together with separators between them, none leading, trailing or doubled', () => {
  const tree = buildMenu([
    { separator: true, order: 1 },
    { id: 'a', action: 'project.new', group: 'file', order: 10 },
    { id: 'x', action: 'roll.all', group: 'roll', order: 15 },
    { id: 'b', action: 'project.save', group: 'file', order: 20 },
    { separator: true, order: 30 }, { separator: true, order: 31 },
    { id: 'z', action: 'project.save', order: 40 },
    { separator: true, order: 99 },
  ], { actions });
  assert.deepEqual(ids(tree), ['a', 'b', '-', 'x', '-', 'z']);
});

test('parent references and inline children build submenus; empty containers are dropped', () => {
  const tree = buildMenu([
    { id: 'file', title: 'File', order: 10 },
    { id: 'edit', title: 'Edit', order: 20 },
    { id: 'file.new', parent: 'file', action: 'project.new' },
    { id: 'recent', parent: 'file', title: 'Recent', children: [{ id: 'r1', title: 'One', action: 'project.save' }] },
  ], { actions });
  assert.deepEqual(ids(tree), ['file']);
  assert.equal(tree[0].type, 'submenu');
  assert.deepEqual(ids(tree[0].children), ['file.new', 'recent']);
  assert.deepEqual(ids(tree[0].children[1].children), ['r1']);
});

test('an orphan parent keeps the item at the top level and a cycle never hangs', () => {
  const tree = buildMenu([
    { id: 'lost', parent: 'nowhere', action: 'project.new' },
    { id: 'a', parent: 'b', action: 'project.new' }, { id: 'b', parent: 'a', action: 'project.save' },
  ], { actions });
  const seen = [];
  walkMenu(tree, (n) => seen.push(n.id));
  assert.deepEqual(seen.sort(), ['a', 'b', 'lost']);
});

test('a later registration under the same id replaces the earlier one in place', () => {
  const tree = buildMenu([{ id: 'a', title: 'Old', action: 'project.new' }, { id: 'b', action: 'project.save' }, { id: 'a', title: 'New', action: 'project.new' }], { actions });
  assert.deepEqual(tree.map((n) => n.title), ['New', 'Save']);
});

test('an item bound to an unregistered action is shown disabled, never dropped', () => {
  const [node] = buildMenu([{ id: 'x', title: 'Later', action: 'not.there' }], { actions });
  assert.deepEqual([node.disabled, node.missing], [true, true]);
  const [free] = buildMenu([{ id: 'x', title: 'Later', action: 'not.there' }]);
  assert.equal(free.disabled, false);
});

test('when, checked, disabled and action.enabled are evaluated against the context', () => {
  const items = [
    { id: 'hide', action: 'pane.hide', when: 'pane' },
    { id: 'fn', action: 'project.new', when: (ctx) => ctx.kind === 'file', checked: (ctx) => ctx.kind === 'file' },
    { id: 'boom', action: 'project.new', when: () => { throw new Error('bad plugin'); } },
    { id: 'off', action: 'off.always' },
    { id: 'always', action: 'project.save', disabled: () => true },
  ];
  assert.deepEqual(ids(buildContextMenu(items, { kind: 'ide', kinds: ['ide'] }, { actions })), ['off', 'always']);
  const pane = buildContextMenu(items, { kind: 'pane', kinds: ['pane', 'ide'], paneId: 'tree' }, { actions });
  assert.deepEqual(ids(pane), ['hide', 'off', 'always']);
  assert.equal(pane[0].disabled, false);
  assert.deepEqual(pane.slice(1).map((n) => n.disabled), [true, true]);
  const file = buildContextMenu(items, { kind: 'file' }, { actions });
  assert.deepEqual([file[0].id, file[0].checked], ['fn', true]);
});

test('a submenu whose items are all hidden is hidden too', () => {
  const tree = buildContextMenu([{ id: 'sub', title: 'Sub', children: [{ id: 'c', action: 'project.new', when: 'pane' }] }], { kind: 'ide' }, { actions });
  assert.deepEqual(tree, []);
});

test('shortcutLabel formats the shortcut for display', () => {
  const [node] = buildMenu([{ id: 'a', action: 'project.new' }], { actions, shortcutLabel: (s, id) => `<${s}|${id}>` });
  assert.equal(node.shortcutLabel, '<Mod+N|project.new>');
});

test('buildAppMenu: containers are the menus, loose items join their menu or More', () => {
  const menus = buildAppMenu([
    { id: 'file', title: 'File', order: 10 }, { id: 'view', title: 'View', order: 30 }, { id: 'help', title: 'Help', order: 90 },
    { id: 'file.new', parent: 'file', action: 'project.new' },
    { id: 'loose.view', action: 'project.save', menu: 'View' },
    { id: 'loose.new', action: 'roll.all', menu: 'Roll' },
    { id: 'loose', action: 'project.save' },
  ], { actions });
  assert.deepEqual(menus.map((m) => [m.id, m.title]), [['file', 'File'], ['view', 'View'], ['roll', 'Roll'], ['more', 'More']]);
  assert.deepEqual(menus.map((m) => ids(m.items)), [['file.new'], ['loose.view'], ['loose.new'], ['loose']]);
});

test('buildAppMenu: a loose item joins an existing menu by title or id', () => {
  const menus = buildAppMenu([
    { id: 'view', title: 'View' }, { id: 'view.a', parent: 'view', action: 'project.new', order: 10 },
    { id: 'extra', action: 'project.save', menu: 'view', order: 5 },
  ], { actions });
  assert.deepEqual(ids(menus[0].items), ['extra', 'view.a']);
});

test('buildNav: groups become sections and submenus flatten one level', () => {
  const nav = buildNav([
    { id: 'p', title: 'Projects', action: 'project.new', group: 'main', order: 10 },
    { id: 'e', title: 'Editor', action: 'project.save', group: 'main', order: 20, active: true, badge: 2 },
    { id: 'more', title: 'More', group: 'tools', order: 30, children: [{ id: 'r', title: 'Roll', action: 'roll.all' }] },
  ], { actions });
  assert.deepEqual(nav.sections.map((s) => [s.id, s.items.map((i) => i.id)]), [['main', ['p', 'e']], ['tools', ['r']]]);
  assert.deepEqual(nav.items.map((i) => i.id), ['p', 'e', 'r']);
  assert.deepEqual([nav.items[1].active, nav.items[1].badge], [true, 2]);
});

test('collectBindings gathers menu shortcuts first, then action defaults', () => {
  const b = collectBindings({ app: [{ id: 'm', title: 'M', children: [{ id: 's', action: 'project.save', shortcut: 'Mod+S', params: { quick: true } }] }] }, actions);
  assert.deepEqual(b, [
    { shortcut: 'Mod+S', action: 'project.save', params: { quick: true }, source: 'menu:app' },
    { shortcut: 'Mod+N', action: 'project.new', source: 'action' },
  ]);
});
