import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalHost, hostReader, resolveHost } from './host-adapter.mjs';
import { register } from './fixtures/demo.mjs';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test('the local host honours the plugin contract', async () => {
  const host = createLocalHost({ storage: memory() });
  const seen = [];
  host.events.on('menus:changed', () => seen.push('menus'));
  const off = host.menus.add('nav', { id: 'a', title: 'A' });
  host.actions.add('say', { title: 'Say', run: (p) => `hi ${p.name}` });
  host.panes.add('tree', { title: 'Tree' });
  assert.equal(await host.actions.run('say', { name: 'Bo' }), 'hi Bo');
  await assert.rejects(host.actions.run('nope'), /Unknown action/);
  assert.deepEqual(host.menus.list('nav').map((i) => i.id), ['a']);
  off();
  assert.deepEqual(host.menus.list('nav'), []);
  assert.deepEqual(seen, ['menus', 'menus']);
  let got = null;
  host.project.subscribe((doc) => { got = doc; });
  host.project.patch({ name: 'X', theme: { colors: 3 } });
  host.project.patch({ theme: { fonts: 'a' } });
  assert.deepEqual(got, { name: 'X', theme: { colors: 3, fonts: 'a' } });
  host.settings.set('k', 1);
  assert.equal(host.settings.get('k', 0), 1);
  assert.equal(host.settings.get('missing', 'd'), 'd');
});

test('settings persist through the storage backend', () => {
  const storage = memory();
  createLocalHost({ storage }).settings.set('shell.nav.style', 'list');
  assert.equal(createLocalHost({ storage }).settings.get('shell.nav.style'), 'list');
});

test('hostReader reads registries whichever helpers the host exposes', async () => {
  const items = { nav: [{ id: 'n' }], app: [{ id: 'a' }] };
  const acts = new Map([['go', { title: 'Go', run: (p) => p.x * 2 }]]);
  const reader = hostReader({ menus: { all: () => items }, actions: { entries: () => acts.entries() }, panes: { all: () => new Map([['tree', { title: 'Tree' }]]) } });
  assert.deepEqual(reader.menu('nav'), [{ id: 'n' }]);
  assert.deepEqual(reader.menu('context'), []);
  assert.deepEqual(reader.actions().map((a) => [a.id, a.title]), [['go', 'Go']]);
  assert.equal(await reader.run('go', { x: 4 }), 8);
  assert.deepEqual(reader.panes(), [{ id: 'tree', title: 'Tree' }]);
  const tagged = hostReader({ menus: { list: () => [{ id: 'n', menuId: 'nav' }, { id: 'a', menuId: 'app' }] } });
  assert.deepEqual(tagged.menu('app').map((i) => i.id), ['a']);
  assert.deepEqual(hostReader({}).menu('nav'), []);
  assert.equal(hostReader({}).setting('x', 5), 5);
});

test('watch reports registry and settings changes and unsubscribes', () => {
  const host = createLocalHost({ storage: memory() });
  const names = [];
  const off = hostReader(host).watch((n) => names.push(n));
  host.actions.add('a', { run() {} });
  host.settings.set('k', 1);
  host.project.patch({ name: 'P' });
  off();
  host.actions.add('b', { run() {} });
  assert.deepEqual(names, ['actions:changed', 'settings:changed', 'project:changed']);
});

test('resolveHost prefers a given host, then the plugin host, then the local one', async () => {
  const given = { menus: {}, actions: {} };
  assert.equal((await resolveHost({ given })).source, 'given');
  const made = createLocalHost({ storage: memory() });
  let loaded = 0;
  const viaModule = await resolveHost({ given: null, load: async () => ({ createHost: () => made, loadPlugins: async () => { loaded++; } }) });
  assert.deepEqual([viaModule.source, viaModule.host === made, loaded], ['plugin-host', true, 1]);
  const missing = await resolveHost({ given: null, load: async () => { throw new Error('Cannot find module'); } });
  assert.deepEqual([missing.source, missing.host.local], ['local', true]);
  const broken = await resolveHost({ given: null, load: async () => ({ createHost: () => { throw new Error('bad'); } }) });
  assert.equal(broken.source, 'local');
});

test('the demo fixture registers through the contract only', () => {
  const host = createLocalHost({ storage: memory() });
  register(host);
  const reader = hostReader(host);
  assert.ok(reader.actions().length >= 10);
  assert.ok(reader.menu('app').length && reader.menu('nav').length && reader.menu('context').length);
  assert.equal(reader.project().name, 'Family Group Tracker');
});
