import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHost, createServerHost, createRng, isLocked } from '../index.mjs';
import { manifest, hostWithProject, el, errorsOf } from './helpers.mjs';

const tick = () => new Promise((r) => setImmediate(r));

// ── panes ────────────────────────────────────────────────────────────────────

test('panes: add, list in order, mount and dispose', () => {
  const host = createHost();
  const log = [];
  host.panes.add('preview', { title: 'Preview', render: () => () => log.push('preview closed'), defaultDock: 'right', order: 20 });
  const removeTree = host.panes.add('tree', { title: 'Files', icon: 'folder', render: (node, ctx) => { node.textContent = `tree:${ctx.projectId}`; }, defaultDock: 'left', order: 10 });
  assert.deepEqual(host.panes.list().map((p) => [p.id, p.defaultDock, p.plugin]), [['tree', 'left', 'core'], ['preview', 'right', 'core']]);
  assert.equal(host.panes.get('tree').defaultVisible, true);

  const node = el();
  assert.equal(host.panes.mount('tree', node, { projectId: 'p1' }).ok, true);
  assert.equal(node.textContent, 'tree:p1');
  const mounted = host.panes.mount('preview', el());
  mounted.dispose();
  mounted.dispose();
  assert.deepEqual(log, ['preview closed']);

  removeTree();
  removeTree();
  assert.deepEqual(host.panes.list().map((p) => p.id), ['preview']);
  assert.equal(host.panes.mount('tree', el()).error.code, 'unknown_pane');
});

test('panes: bad definitions and duplicates are refused', () => {
  const host = createHost();
  const render = () => {};
  assert.throws(() => host.panes.add('bad id', { title: 'x', render }), (e) => e.code === 'invalid_contribution');
  assert.throws(() => host.panes.add('a', { render }), /needs a title/);
  assert.throws(() => host.panes.add('a', { title: 'A' }), /render/);
  assert.throws(() => host.panes.add('a', { title: 'A', render, defaultDock: 'ceiling' }), /defaultDock/);
  host.panes.add('a', { title: 'A', render });
  assert.throws(() => host.panes.add('a', { title: 'A again', render }), (e) => e.code === 'duplicate_contribution');
});

test('panes: a render that throws is contained and reported against its plugin', () => {
  const host = createHost();
  const scope = host.forPlugin(manifest('broken', { contributes: { panes: ['broken.pane'] } }));
  scope.host.panes.add('broken.pane', { title: 'Broken', render: () => { throw new Error('render exploded'); } });
  const seen = [];
  host.events.on('plugin:error', (d) => seen.push(d.plugin));
  const res = host.panes.mount('broken.pane', el());
  assert.equal(res.ok, false);
  assert.equal(res.error.message, 'render exploded');
  assert.deepEqual(seen, ['broken']);
  assert.equal(errorsOf(host, 'broken')[0].where, 'pane broken.pane');
});

// ── actions ──────────────────────────────────────────────────────────────────

test('actions: run validates, coerces and applies defaults', async () => {
  const host = createHost();
  const calls = [];
  host.actions.add('shell.nav.set', {
    title: 'Set navigation',
    params: {
      kind: { type: 'string', required: true, enum: ['bottom', 'drawer', 'rail', 'tabs', 'none'] },
      items: { type: 'integer', default: 3 },
      animate: 'boolean',
    },
    run: (params, ctx) => { calls.push([params, ctx.source]); return 'done'; },
  });
  assert.equal(await host.actions.run('shell.nav.set', { kind: 'Drawer', items: '5', animate: 'yes' }, { source: 'cli' }), 'done');
  assert.deepEqual(calls[0], [{ kind: 'drawer', items: 5, animate: true }, 'cli']);
  await host.actions.run('shell.nav.set', { kind: 'rail' });
  assert.deepEqual(calls[1], [{ kind: 'rail', items: 3 }, 'ui']);

  await assert.rejects(host.actions.run('shell.nav.set', {}), (e) => e.code === 'invalid_params' && e.param === 'kind');
  await assert.rejects(host.actions.run('shell.nav.set', { kind: 'sideways' }), /must be one of/);
  await assert.rejects(host.actions.run('shell.nav.set', { kind: 'rail', items: 'many' }), /whole number|number/);
  await assert.rejects(host.actions.run('shell.nav.set', { kind: 'rail', extra: 1 }), /no param "extra"/);
  await assert.rejects(host.actions.run('nope'), (e) => e.code === 'unknown_action');
  assert.equal(calls.length, 2);
});

test('actions: a failing run rejects, is reported, and tryRun never rejects', async () => {
  const host = createHost();
  const scope = host.forPlugin(manifest('flaky', { contributes: { actions: ['flaky.go'] } }));
  scope.host.actions.add('flaky.go', { title: 'Go', run: async () => { throw new Error('nope'); } });
  const events = [];
  host.events.on('action:error', (e) => events.push(e.id));
  await assert.rejects(host.actions.run('flaky.go'), /nope/);
  const res = await host.actions.tryRun('flaky.go');
  assert.equal(res.ok, false);
  assert.equal(res.error.message, 'nope');
  assert.deepEqual(events, ['flaky.go', 'flaky.go']);
  assert.equal(errorsOf(host, 'flaky').length, 2);
  assert.deepEqual(await host.actions.tryRun('missing'), { ok: false, error: (await host.actions.tryRun('missing')).error });
});

test('actions: enabled gate and JSON-safe describe()', async () => {
  const host = createHost();
  let on = false;
  host.actions.add('project.generate', {
    title: 'Generate app', description: 'Build the Android project', category: 'Project', shortcut: 'Ctrl+G',
    voice: ['generate the app'], enabled: () => on, run: () => 'apk',
  });
  assert.equal(host.actions.isEnabled('project.generate'), false);
  await assert.rejects(host.actions.run('project.generate'), (e) => e.code === 'action_disabled');
  on = true;
  assert.equal(await host.actions.run('project.generate'), 'apk');
  const described = host.actions.describe();
  assert.deepEqual(JSON.parse(JSON.stringify(described)), described);
  assert.deepEqual(described[0], {
    id: 'project.generate', title: 'Generate app', description: 'Build the Android project', category: 'Project',
    params: [], voice: ['generate the app'], shortcut: 'Ctrl+G', plugin: 'core',
  });
});

test('actions: voice phrases with slots match and run', async () => {
  const host = createHost();
  const ran = [];
  host.actions.add('roll.all', { title: 'Roll everything', voice: ['roll everything', 'roll it all'], run: () => ran.push('all') });
  host.actions.add('roll.part', {
    title: 'Roll one part', params: { part: { type: 'string', required: true } },
    voice: ['roll {part}', 'roll the {part}'], run: (p) => ran.push(p.part),
  });
  host.actions.add('layout.set', {
    title: 'Set layout', params: { layout: { type: 'string', required: true, enum: ['floating', 'columns', 'focus', 'phone'] } },
    voice: ['switch to {layout} layout', 'use the {layout} layout'], run: (p) => ran.push(p.layout),
  });
  host.actions.add('wizard.features.count', {
    title: 'Set count', params: { n: { type: 'integer', required: true } }, voice: ['use {n} colors'], run: (p) => ran.push(p.n),
  });

  assert.equal(host.actions.matchVoice('Roll everything!').id, 'roll.all', 'the more literal phrase beats the slot phrase');
  assert.deepEqual(host.actions.matchVoice('roll the colors').params, { part: 'colors' });
  assert.deepEqual(host.actions.matchVoice('Please switch to Floating layout').params, { layout: 'floating' });
  assert.equal(host.actions.matchVoice('switch to sideways layout'), null, 'a value outside the enum is not a match');
  assert.deepEqual(host.actions.matchVoice('use 5 colors').params, { n: 5 });
  assert.equal(host.actions.matchVoice('use many colors'), null);
  assert.equal(host.actions.matchVoice('make me a sandwich'), null);
  assert.equal(host.actions.matchVoice('   '), null);

  assert.deepEqual(await host.actions.runVoice('use the phone layout'), { matched: true, id: 'layout.set', params: { layout: 'phone' }, result: 1 });
  assert.deepEqual(await host.actions.runVoice('sing a song'), { matched: false });
  assert.deepEqual(ran, ['phone']);

  assert.throws(() => host.actions.add('bad', { title: 'Bad', voice: ['do {thing}'], run() {} }), /unknown param/);
  assert.throws(() => host.actions.add('bad2', { title: 'Bad', params: { a: 'string' }, voice: ['{a}'], run() {} }), /at least one word/);
});

// ── menus ────────────────────────────────────────────────────────────────────

test('menus: only nav, app and context exist', () => {
  const host = createHost();
  assert.throws(() => host.menus.add('sidebar', { id: 'x', title: 'X' }), /nav, app, context/);
  assert.throws(() => host.menus.list('sidebar'), /nav, app, context/);
});

test('menus: list resolves actions, groups, order, nesting, when and checked', () => {
  const host = createHost();
  const state = { paneVisible: true, hasProject: false };
  host.actions.add('project.new', { title: 'New app', shortcut: 'Ctrl+N', icon: 'plus', run() {} });
  host.actions.add('project.generate', { title: 'Generate', enabled: () => state.hasProject, run() {} });
  host.menus.add('app', { id: 'file', title: 'File', order: 10 });
  host.menus.add('app', { id: 'view', title: 'View', order: 20 });
  host.menus.add('app', { action: 'project.generate', parent: 'file', group: 'build', order: 50 });
  host.menus.add('app', { action: 'project.new', parent: 'file', group: 'new', order: 10 });
  host.menus.add('app', { id: 'project.open', title: 'Open…', parent: 'file', group: 'new', order: 60, run() {} });
  host.menus.add('app', { id: 'ghost', action: 'not.registered', parent: 'file' });
  host.menus.add('app', { id: 'orphan', title: 'Orphan', parent: 'missing-parent' });
  host.menus.add('app', { id: 'hidden', title: 'Hidden', when: () => false });
  host.menus.add('app', { id: 'throws', title: 'Throws', when: () => { throw new Error('when failed'); } });
  host.menus.add('context', { id: 'pane.preview', title: 'Preview', checked: (ctx) => ctx.visible, run() {} });

  const app = host.menus.list('app');
  assert.deepEqual(app.map((i) => i.id), ['file', 'view']);
  const file = app[0].children;
  assert.deepEqual(file.map((i) => [i.id, i.group]), [['project.new', 'new'], ['project.open', 'new'], ['project.generate', 'build']], 'groups stay together');
  assert.deepEqual([file[0].title, file[0].shortcut, file[0].icon], ['New app', 'Ctrl+N', 'plus'], 'title, shortcut and icon come from the action');
  assert.equal(file[2].enabled, false);
  state.hasProject = true;
  assert.equal(host.menus.list('app')[0].children[2].enabled, true);
  assert.equal(host.menus.list('context', { visible: state.paneVisible })[0].checked, true);
  assert.equal(host.menus.list('context', { visible: false })[0].checked, false);
  assert.equal(errorsOf(host, 'core').filter((d) => d.message === 'when failed').length > 0, true);
});

test('menus: invoke runs the action or the item, and never rejects', async () => {
  const host = createHost();
  const ran = [];
  host.actions.add('pane.show', { title: 'Show pane', params: { pane: { type: 'string', required: true } }, run: (p, ctx) => ran.push([p.pane, ctx.source, ctx.menu]) });
  host.menus.add('context', { id: 'show.tree', title: 'Files', action: 'pane.show', params: { pane: 'tree' } });
  host.menus.add('context', { id: 'custom', title: 'Custom', run: (ctx) => { ran.push(['custom', ctx.target]); return 7; } });
  host.menus.add('context', { id: 'bad', title: 'Bad', run: () => { throw new Error('menu broke'); } });
  host.menus.add('context', { id: 'off', title: 'Off', enabled: false, run: () => ran.push('never') });
  host.menus.add('context', { separator: true });

  assert.equal((await host.menus.invoke('context', 'show.tree')).ok, true);
  assert.deepEqual(await host.menus.invoke('context', 'custom', { target: 'file.kt' }), { ok: true, result: 7 });
  assert.equal((await host.menus.invoke('context', 'bad')).error.message, 'menu broke');
  assert.equal((await host.menus.invoke('context', 'off')).error.code, 'menu_item_disabled');
  assert.equal((await host.menus.invoke('context', 'nope')).error.code, 'unknown_menu_item');
  assert.deepEqual(ran, [['tree', 'menu', 'context'], ['custom', 'file.kt']]);
  assert.equal(host.menus.list('context').filter((i) => i.separator).length, 1);
});

// ── wizard ───────────────────────────────────────────────────────────────────

test('wizard: pages sort by order, honour when, mount and validate', async () => {
  const host = hostWithProject({ boilerplate: '', ai: false });
  host.wizard.addPage({ id: 'review', title: 'Review & generate', order: 90, render() {} });
  host.wizard.addPage({ id: 'boilerplate', title: 'Boilerplate', order: 10, render: (node) => { node.textContent = 'pick one'; }, validate: (doc) => (doc.boilerplate ? true : 'Pick a boilerplate') });
  host.wizard.addPage({ id: 'ai', title: 'Describe your app', order: 5, when: (ctx) => ctx.doc?.ai === true, render() {}, validate: () => ({ ok: false, errors: [{ message: 'Say what the app does', path: 'ai.prompt' }] }) });
  host.wizard.addPage({ id: 'features', title: 'Features', order: 30, render() {}, validate: async () => [] });
  host.wizard.addPage({ id: 'shell', title: 'Layout & menus', order: 40, render() {}, validate: () => { throw new Error('validator crashed'); } });

  assert.deepEqual(host.wizard.pages().map((p) => p.id), ['ai', 'boilerplate', 'features', 'shell', 'review']);
  assert.deepEqual(host.wizard.pages({ doc: host.project.get() }).map((p) => p.id), ['boilerplate', 'features', 'shell', 'review']);

  const node = el();
  assert.equal(host.wizard.mount('boilerplate', node).ok, true);
  assert.equal(node.textContent, 'pick one');

  assert.deepEqual(await host.wizard.validate('boilerplate'), { ok: false, errors: [{ message: 'Pick a boilerplate' }] });
  assert.deepEqual(await host.wizard.validate('boilerplate', { boilerplate: 'tabbed' }), { ok: true, errors: [] });
  assert.deepEqual(await host.wizard.validate('features'), { ok: true, errors: [] });
  assert.deepEqual(await host.wizard.validate('review'), { ok: true, errors: [] });
  assert.deepEqual((await host.wizard.validate('ai')).errors, [{ message: 'Say what the app does', path: 'ai.prompt' }]);
  const crashed = await host.wizard.validate('shell');
  assert.equal(crashed.ok, false, 'a validator that throws never passes');
  assert.equal(crashed.failed, true);
  assert.equal((await host.wizard.validate('nope')).ok, false);

  const all = await host.wizard.validateAll();
  assert.equal(all.ok, false);
  assert.equal(all.firstInvalid, 'boilerplate');
  assert.equal('ai' in all.pages, false, 'pages hidden by when() are not validated');
});

// ── rollables ────────────────────────────────────────────────────────────────

function rollHost(doc) {
  const host = hostWithProject(doc);
  host.rollables.category('style', { label: 'Style', order: 1 });
  host.rollables.category('style/colors', { label: 'Colours' });
  host.rollables.add({ path: 'theme.colors.primary', category: 'style/colors', label: 'Primary colour', roll: ({ pick }) => pick(['red', 'green', 'blue', 'amber']) });
  host.rollables.add({ path: 'theme.colors.accent', category: 'style/colors', label: 'Accent colour', roll: ({ pick }) => pick(['pink', 'teal', 'lime', 'violet']) });
  host.rollables.add({ path: 'theme.fonts.body', category: 'style/fonts', label: 'Body font', roll: ({ pick }) => pick(['Inter', 'Roboto', 'Lora']) });
  host.rollables.add({ path: 'shell.nav.kind', category: 'shell', label: 'Navigation', roll: ({ pick, current }) => pick(['bottom', 'drawer', 'rail', 'tabs'].filter((k) => k !== current)) });
  host.rollables.add({ path: 'shell.animations.transition', category: 'animations', label: 'Transition', roll: async ({ pick }) => pick(['fade', 'slide', 'shared-axis']) });
  return host;
}

test('rollables: tree groups by category with labels and lock state', () => {
  const host = rollHost({ locks: ['theme.colors'] });
  const tree = host.rollables.tree();
  assert.deepEqual(tree.map((n) => [n.id, n.label]), [['style', 'Style'], ['animations', 'Animations'], ['shell', 'Shell']]);
  const style = tree[0];
  assert.deepEqual(style.children.map((n) => [n.id, n.label, n.locked]), [['style/colors', 'Colours', true], ['style/fonts', 'Fonts', false]]);
  assert.deepEqual(style.children[0].rollables.map((r) => [r.path, r.locked]), [['theme.colors.primary', true], ['theme.colors.accent', true]]);
  assert.equal(style.locked, false);
  assert.throws(() => host.rollables.add({ path: 'theme.fonts.body', category: 'style', label: 'Again', roll() {} }), (e) => e.code === 'duplicate_contribution');
  assert.throws(() => host.rollables.add({ path: 'x', category: 'Style Stuff', label: 'X', roll() {} }), /category/);
});

test('rollables: roll respects locks, is repeatable by seed and writes nothing unless asked', async () => {
  const doc = { theme: { colors: { primary: 'black', accent: 'white' }, fonts: { body: 'Serif' } }, shell: { nav: { kind: 'bottom' } }, locks: { 'theme.colors.primary': true, shell: { nav: true } } };
  const host = rollHost(doc);
  const first = await host.rollables.roll('all', { seed: 7 });
  const again = await host.rollables.roll('all', { seed: 7 });
  assert.deepEqual(first.changes, again.changes);
  assert.equal(first.seed, 7);
  assert.equal(first.applied, false);
  assert.deepEqual(host.project.get(), doc, 'preview only');
  assert.deepEqual(first.skipped, [{ path: 'shell.nav.kind', reason: 'locked' }, { path: 'theme.colors.primary', reason: 'locked' }]);
  assert.deepEqual(first.changes.map((c) => c.path).sort(), ['shell.animations.transition', 'theme.colors.accent', 'theme.fonts.body']);
  assert.equal(first.changes.find((c) => c.path === 'theme.colors.accent').from, 'white');

  const notified = [];
  host.project.subscribe((d, change) => notified.push(change.source));
  const applied = await host.rollables.roll('all', { seed: 7, apply: true });
  assert.equal(applied.applied, true);
  assert.deepEqual(notified, ['roll'], 'one project change for the whole roll');
  for (const c of applied.changes) assert.deepEqual(host.project.get(c.path), c.to);
  assert.equal(host.project.get('theme.colors.primary'), 'black');
  assert.equal(host.project.get('shell.nav.kind'), 'bottom');
});

test('rollables: roll one part, a path prefix, a category or a list', async () => {
  const host = rollHost({});
  const paths = async (target) => (await host.rollables.roll(target, { rng: createRng(1) })).changes.map((c) => c.path).sort();
  assert.deepEqual(await paths('theme.fonts.body'), ['theme.fonts.body']);
  assert.deepEqual(await paths('theme.colors'), ['theme.colors.accent', 'theme.colors.primary']);
  assert.deepEqual(await paths('style'), ['theme.colors.accent', 'theme.colors.primary', 'theme.fonts.body']);
  assert.deepEqual(await paths('style/fonts'), ['theme.fonts.body']);
  assert.deepEqual(await paths(['animations', 'shell.nav.kind']), ['shell.animations.transition', 'shell.nav.kind']);
  assert.deepEqual(await paths('nothing.here'), []);
});

test('rollables: one broken rollable is skipped, the rest still roll', async () => {
  const host = rollHost({});
  const scope = host.forPlugin(manifest('bad-roll', { contributes: { rollables: ['theme.logo'] } }));
  scope.host.rollables.add({ path: 'theme.logo', category: 'logos', label: 'Logo', roll: () => { throw new Error('no dice'); } });
  host.rollables.add({ path: 'theme.contrast', category: 'style', label: 'Contrast', roll: ({ current }) => current });
  const res = await host.rollables.roll('all', { seed: 3 });
  assert.equal(res.changes.length, 5);
  assert.deepEqual(res.skipped, [{ path: 'theme.logo', reason: 'error' }, { path: 'theme.contrast', reason: 'unchanged' }]);
  assert.equal(errorsOf(host, 'bad-roll')[0].where, 'rollable theme.logo');
});

test('isLocked understands lists, flat maps and nested trees', () => {
  assert.equal(isLocked('theme.colors.primary', ['theme.colors']), true);
  assert.equal(isLocked('theme.colorsX', ['theme.colors']), false);
  assert.equal(isLocked('theme.fonts', { 'theme.fonts': true, 'theme.colors': false }), true);
  assert.equal(isLocked('theme.colors', { 'theme.colors': false }), false);
  assert.equal(isLocked('shell.nav.kind', { shell: { nav: true } }), true);
  assert.equal(isLocked('shell.toolbars', { shell: { nav: true } }), false);
  assert.equal(isLocked('anything', undefined), false);
});

// ── project, settings, events, services ──────────────────────────────────────

test('project: get, patch and subscribe go through the injected store', () => {
  const host = hostWithProject({ name: 'Family Tracker', shell: { nav: { kind: 'bottom' } } });
  const scope = host.forPlugin(manifest('props'));
  const seen = [];
  scope.host.project.subscribe('shell.nav.kind', (kind) => seen.push(kind));
  scope.host.project.subscribe(() => { throw new Error('subscriber broke'); });
  scope.host.project.patch({ shell: { nav: { kind: 'drawer' } } });
  host.project.patch('name', 'Carnival');
  assert.deepEqual(seen, ['drawer']);
  assert.equal(scope.host.project.get('name'), 'Carnival');
  assert.equal(errorsOf(host, 'props').length, 2, 'the broken subscriber is reported, not fatal');
  scope.dispose();
  host.project.patch({ shell: { nav: { kind: 'rail' } } });
  assert.deepEqual(seen, ['drawer'], 'subscriptions end with the plugin');
});

test('createHost rejects stores that do not implement the contract', () => {
  assert.throws(() => createHost({ project: { get() {} } }), (e) => e.code === 'invalid_options');
  assert.throws(() => createHost({ settings: {} }), (e) => e.code === 'invalid_options');
});

test('settings: plugin keys are namespaced, declared defaults apply, app settings are shared', () => {
  const host = createHost();
  const a = host.forPlugin(manifest('alpha', { contributes: { settings: [{ key: 'density', type: 'choice', default: 'cosy', title: 'Density' }] } })).host;
  const b = host.forPlugin(manifest('beta')).host;
  assert.equal(a.settings.get('density'), 'cosy');
  assert.equal(a.settings.get('density', 'compact'), 'compact');
  const seen = [];
  a.settings.subscribe('density', (v) => seen.push(v));
  a.settings.set('density', 'compact');
  b.settings.set('density', 'roomy');
  assert.equal(a.settings.get('density'), 'compact');
  assert.equal(b.settings.get('density'), 'roomy');
  assert.equal(host.settings.get('plugins.alpha.density'), 'compact');
  assert.equal(host.settings.forPlugin('alpha').get('density'), 'compact');
  a.settings.set('density', undefined);
  assert.deepEqual(seen, ['compact', 'cosy']);
  a.settings.app.set('ide.layout', 'floating');
  assert.equal(b.settings.app.get('ide.layout'), 'floating');
  assert.deepEqual(host.settings.declared().map((s) => [s.plugin, s.key, s.default]), [['alpha', 'density', 'cosy']]);
});

test('events: on/once/emit across plugins, isolated and cleaned up', async () => {
  const host = createHost();
  const a = host.forPlugin(manifest('alpha'));
  const b = host.forPlugin(manifest('beta'));
  const got = [];
  a.host.events.on('preview:refresh', () => { throw new Error('listener broke'); });
  a.host.events.on('preview:refresh', (p) => got.push(['a', p]));
  b.host.events.once('preview:refresh', (p) => got.push(['b-once', p]));
  host.events.emit('preview:refresh', 1);
  b.host.events.emit('preview:refresh', 2);
  a.dispose();
  host.events.emit('preview:refresh', 3);
  await tick();
  assert.deepEqual(got, [['a', 1], ['b-once', 1], ['a', 2]]);
  assert.equal(errorsOf(host, 'alpha').length, 2);
  assert.throws(() => a.host.events.emit('x'), (e) => e.code === 'plugin_disposed');
});

test('services: provide, get, uniqueness and removal with the plugin', () => {
  const host = createHost();
  const a = host.forPlugin(manifest('alpha', { contributes: { services: ['preview.device'] } }));
  const b = host.forPlugin(manifest('beta'));
  a.host.services.provide('preview.device', { frame: () => 'pixel' });
  assert.equal(b.host.services.get('preview.device').frame(), 'pixel');
  assert.throws(() => b.host.services.provide('preview.device', {}), (e) => e.code === 'duplicate_contribution');
  assert.deepEqual(host.services.list(), [{ name: 'preview.device', plugin: 'alpha' }]);
  a.dispose();
  assert.equal(b.host.services.get('preview.device'), undefined);
});

// ── scopes ───────────────────────────────────────────────────────────────────

test('scope: dispose removes everything a plugin added, and only that', () => {
  const host = hostWithProject({});
  host.panes.add('core.pane', { title: 'Core', render() {} });
  const log = [];
  const scope = host.forPlugin(manifest('kit', {
    contributes: { panes: ['kit.pane'], actions: ['kit.act'], menus: { app: ['kit.act'] }, wizardPages: ['kit.page'], rollables: ['kit.value'] },
  }));
  const h = scope.host;
  h.panes.add('kit.pane', { title: 'Kit', render() {} });
  h.actions.add('kit.act', { title: 'Act', voice: ['do the kit thing'], run() {} });
  h.menus.add('app', { action: 'kit.act' });
  h.wizard.addPage({ id: 'kit.page', title: 'Kit page', render() {} });
  h.rollables.add({ path: 'kit.value', category: 'kit', label: 'Kit value', roll: () => 1 });
  h.onDispose(() => log.push('first'));
  h.onDispose(() => log.push('second'));
  assert.deepEqual(host.contributionsOf('kit'), {
    panes: ['kit.pane'], menus: ['app:kit.act'], actions: ['kit.act'], wizardPages: ['kit.page'], rollables: ['kit.value'], routes: [], services: [],
  });
  assert.deepEqual(host.activePlugins(), ['kit']);
  assert.equal(host.diagnostics.list({ plugin: 'kit' }).length, 0);

  scope.dispose();
  scope.dispose();
  assert.deepEqual(log, ['second', 'first'], 'last added, first removed');
  assert.deepEqual(host.panes.list().map((p) => p.id), ['core.pane']);
  assert.equal(host.actions.has('kit.act'), false);
  assert.equal(host.actions.matchVoice('do the kit thing'), null);
  assert.deepEqual(host.menus.list('app'), []);
  assert.deepEqual(host.wizard.pages(), []);
  assert.deepEqual(host.rollables.list(), []);
  assert.throws(() => h.panes.add('late', { title: 'Late', render() {} }), (e) => e.code === 'plugin_disposed');
  assert.deepEqual(host.activePlugins(), []);
});

test('scope: registering something plugin.json does not declare warns once', () => {
  const host = createHost();
  const h = host.forPlugin(manifest('quiet', { contributes: { actions: ['quiet.known'] } })).host;
  h.actions.add('quiet.known', { title: 'Known', run() {} });
  h.actions.add('quiet.surprise', { title: 'Surprise', run() {} });
  const warnings = host.diagnostics.list({ plugin: 'quiet', level: 'warn' });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].error.code, 'undeclared_contribution');
  assert.equal(host.actions.has('quiet.surprise'), true, 'a warning, not a refusal');
});

test('scope: invalid manifests, the reserved id and double scopes are refused', () => {
  const host = createHost();
  assert.throws(() => host.forPlugin({ id: 'x' }), (e) => e.code === 'invalid_manifest');
  assert.throws(() => host.forPlugin(manifest('core')), /reserved/);
  host.forPlugin(manifest('once'));
  assert.throws(() => host.forPlugin(manifest('once')), (e) => e.code === 'plugin_active');
});

test('sides: routes.add is server only; panes and menus are client only', () => {
  const client = createHost();
  const server = createServerHost();
  assert.equal(client.side, 'client');
  assert.equal(server.side, 'server');
  assert.throws(() => client.routes.add('GET', '/x', () => {}), (e) => e.code === 'wrong_side');
  assert.throws(() => server.panes.add('p', { title: 'P', render() {} }), (e) => e.code === 'wrong_side');
  assert.throws(() => server.menus.add('app', { id: 'x', title: 'X' }), (e) => e.code === 'wrong_side');
  server.actions.add('server.act', { title: 'Server action', run: () => 1 });
  assert.equal(client.forPlugin(manifest('exporter')).host.routes.url('/exports/7'), '/api/android-builder/plugins/exporter/exports/7');
});

test('diagnostics: bounded, filterable, and a throwing error listener cannot cascade', () => {
  const seen = [];
  const host = createHost({ maxDiagnostics: 3, onError: (d) => seen.push(d.message) });
  host.events.on('plugin:error', () => { throw new Error('error listener broke'); });
  for (let i = 0; i < 5; i++) host.diagnostics.report('p', 'test', new Error(`e${i}`));
  assert.equal(host.diagnostics.list().length, 3);
  assert.ok(seen.includes('e4'));
  host.log.warn('careful');
  assert.equal(host.diagnostics.list({ level: 'warn' })[0].message, 'careful');
  host.diagnostics.clear();
  assert.deepEqual(host.diagnostics.list(), []);
});
