import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHost, createServerHost, createLoader, bootPlugins, staticSource, httpSource, combineSources } from '../index.mjs';
import { manifest, builtin, errorsOf } from './helpers.mjs';

const statuses = (loader) => Object.fromEntries(loader.list().map((p) => [p.id, p.status]));
const pane = (id) => (host) => host.panes.add(id, { title: id, render() {} });

test('loads built-in plugins from a static manifest in dependency order', async () => {
  const host = createHost();
  const order = [];
  const reg = (id) => (h) => { order.push(id); pane(`${id}.pane`)(h); };
  const loader = await bootPlugins({
    host,
    source: staticSource([
      builtin('preview', reg('preview'), { dependencies: { 'project-tree': '^1.0.0' }, optionalDependencies: ['zeta'] }),
      builtin('zeta', reg('zeta')),
      builtin('project-tree', reg('project-tree'), { dependencies: ['core-kit'] }),
      builtin('core-kit', reg('core-kit'), { order: 500 }),
      builtin('alpha', reg('alpha')),
    ]),
  });
  assert.deepEqual(order, ['alpha', 'zeta', 'core-kit', 'project-tree', 'preview']);
  assert.deepEqual(loader.order(), order);
  assert.ok(Object.values(statuses(loader)).every((s) => s === 'active'));
  assert.equal(host.panes.list().length, 5);
  const info = loader.get('project-tree');
  assert.deepEqual([info.builtin, info.enabled, info.dependents, info.contributions.panes], [true, true, ['preview'], ['project-tree.pane']]);
});

test('one bad plugin never breaks the others', async () => {
  const host = createHost();
  const loader = createLoader({
    host,
    timeoutMs: 40,
    source: staticSource([
      builtin('good', pane('good.pane')),
      builtin('throws', (h) => { pane('throws.pane')(h); h.actions.add('throws.act', { title: 'T', run() {} }); throw new Error('register blew up'); }),
      builtin('rejects', async () => { throw new Error('async failure'); }),
      builtin('hangs', (h) => { pane('hangs.pane')(h); return new Promise(() => {}); }),
      { manifest: manifest('no-register'), module: { somethingElse() {} } },
      { manifest: manifest('import-fails'), load: async () => { throw new SyntaxError('Unexpected token'); } },
      { manifest: manifest('no-module') },
      { manifest: { id: 'Bad Manifest', name: '', version: 'x' }, module: { register() {} } },
      { nothing: true },
      builtin('needs-throws', pane('needs-throws.pane'), { dependencies: ['throws'] }),
      builtin('needs-ghost', pane('needs-ghost.pane'), { dependencies: ['ghost'] }),
      builtin('needs-newer', pane('needs-newer.pane'), { dependencies: { good: '^2.0.0' } }),
      builtin('dupe', (h) => h.panes.add('good.pane', { title: 'Clash', render() {} }), { dependencies: ['good'] }),
      builtin('also-good', pane('also-good.pane'), { dependencies: ['good'] }),
    ]),
  });
  const list = await loader.loadAll();
  const by = Object.fromEntries(list.map((p) => [p.id, p]));
  assert.deepEqual(statuses(loader), {
    good: 'active', 'also-good': 'active',
    throws: 'failed', rejects: 'failed', hangs: 'failed', 'no-register': 'failed', 'import-fails': 'failed', 'no-module': 'failed', dupe: 'failed',
    'needs-throws': 'blocked', 'needs-ghost': 'blocked', 'needs-newer': 'blocked',
    'Bad Manifest': 'invalid', 'builtin-8': 'invalid',
  });
  assert.deepEqual(host.panes.list().map((p) => p.id).sort(), ['also-good.pane', 'good.pane'], 'failed plugins leave nothing behind');
  assert.equal(host.panes.get('good.pane').plugin, 'good');
  assert.equal(host.actions.has('throws.act'), false);
  assert.match(by.throws.reason, /register blew up/);
  assert.match(by.hangs.reason, /did not finish within 40 ms/);
  assert.match(by['no-register'].reason, /does not export register/);
  assert.match(by['import-fails'].reason, /Unexpected token/);
  assert.match(by.dupe.reason, /already registered by "good"/);
  assert.match(by['needs-throws'].reason, /"throws", which failed to start/);
  assert.match(by['needs-ghost'].reason, /"ghost", which is not installed/);
  assert.match(by['needs-newer'].reason, /\^2\.0\.0; installed is 1\.0\.0/);
  assert.ok(by['Bad Manifest'].errors.length >= 3);
  assert.equal(errorsOf(host, 'throws').length, 1);
  assert.deepEqual(host.activePlugins().sort(), ['also-good', 'good']);
});

test('a plugin that keeps registering after it timed out is refused', async () => {
  const host = createHost();
  let late;
  const loader = createLoader({
    host, timeoutMs: 20,
    source: staticSource([builtin('slow', (h) => new Promise((resolve) => { late = () => { try { h.panes.add('slow.pane', { title: 'S', render() {} }); } catch (e) { resolve(e); return e; } return null; }; }))]),
  });
  await loader.loadAll();
  assert.equal(late().code, 'plugin_disposed');
  assert.deepEqual(host.panes.list(), []);
});

test('dependency cycles block only the plugins in and behind the cycle', async () => {
  const host = createHost();
  const loader = await bootPlugins({
    host,
    source: staticSource([
      builtin('a', pane('a.p'), { dependencies: ['b'] }),
      builtin('b', pane('b.p'), { dependencies: ['c'] }),
      builtin('c', pane('c.p'), { dependencies: ['a'] }),
      builtin('behind', pane('behind.p'), { dependencies: ['a'] }),
      builtin('free', pane('free.p')),
      builtin('soft-a', pane('soft-a.p'), { optionalDependencies: ['soft-b'] }),
      builtin('soft-b', pane('soft-b.p'), { optionalDependencies: ['soft-a'] }),
    ]),
  });
  assert.deepEqual(statuses(loader), { a: 'blocked', b: 'blocked', c: 'blocked', behind: 'blocked', free: 'active', 'soft-a': 'active', 'soft-b': 'active' });
  assert.match(loader.get('a').reason, /Dependency cycle: a → b → c → a/);
  assert.match(loader.get('behind').reason, /Needs plugin "a"/);
});

test('enable and disable cascade through dependants and persist', async () => {
  const saved = { extra: false };
  const state = { get: () => saved, set: (map) => Object.assign(saved, map) };
  const host = createHost();
  const cleanup = [];
  const source = staticSource([
    builtin('base', (h) => { pane('base.p')(h); return () => cleanup.push('base'); }),
    builtin('mid', (h) => { pane('mid.p')(h); h.onDispose(() => cleanup.push('mid')); }, { dependencies: ['base'] }),
    { manifest: manifest('top', { dependencies: ['mid'] }), module: { register: pane('top.p'), default: {} } },
    builtin('extra', pane('extra.p')),
    builtin('opt-in', pane('opt-in.p'), { enabledByDefault: false }),
    builtin('kernel', pane('kernel.p'), { required: true }),
  ]);
  const loader = createLoader({ host, source, state });
  const changes = [];
  loader.subscribe((plugins) => changes.push(plugins.filter((p) => p.status === 'active').length));
  await loader.loadAll();
  assert.deepEqual(statuses(loader), { base: 'active', mid: 'active', top: 'active', extra: 'disabled', 'opt-in': 'disabled', kernel: 'active' });

  const off = await loader.disable('base');
  assert.equal(off.status, 'disabled');
  assert.deepEqual(statuses(loader), { base: 'disabled', mid: 'blocked', top: 'blocked', extra: 'disabled', 'opt-in': 'disabled', kernel: 'active' });
  assert.match(loader.get('mid').reason, /"base", which is disabled/);
  assert.match(loader.get('top').reason, /"mid", which is not running/);
  assert.deepEqual(cleanup, ['mid', 'base'], 'dependants stop before what they depend on');
  assert.deepEqual(host.panes.list().map((p) => p.id), ['kernel.p']);
  assert.equal(saved.base, false);

  await loader.enable('base');
  await loader.enable('opt-in');
  await loader.enable('extra');
  assert.ok(Object.values(statuses(loader)).every((s) => s === 'active'));
  assert.equal(host.panes.list().length, 6);
  assert.deepEqual(saved, { extra: true, base: true, 'opt-in': true });
  assert.deepEqual(changes, [4, 1, 4, 5, 6]);

  await assert.rejects(loader.disable('kernel'), (e) => e.code === 'plugin_required');
  await assert.rejects(loader.disable('nope'), (e) => e.code === 'unknown_plugin');

  // A second loader with the same saved state comes up the same way.
  const host2 = createHost();
  saved.mid = false;
  const loader2 = await bootPlugins({ host: host2, source, state });
  assert.deepEqual(statuses(loader2), { base: 'active', mid: 'disabled', top: 'blocked', extra: 'active', 'opt-in': 'active', kernel: 'active' });
});

test('on/off choices persist in host settings by default', async () => {
  const host = createHost();
  const loader = await bootPlugins({ host, source: staticSource([builtin('a', pane('a.p'))]) });
  await loader.disable('a');
  assert.deepEqual(host.settings.get('pluginHost.enabled'), { a: false });
});

test('concurrent enable/disable calls run one after another', async () => {
  const host = createHost();
  let running = 0;
  let overlap = false;
  const slow = async (h) => {
    running++;
    if (running > 1) overlap = true;
    await new Promise((r) => setTimeout(r, 5));
    pane(`${h.plugin.id}.p`)(h);
    running--;
  };
  const loader = await bootPlugins({ host, source: staticSource([builtin('a', slow), builtin('b', slow, { dependencies: ['a'] })]) });
  await Promise.all([loader.disable('a'), loader.enable('a'), loader.disable('b'), loader.enable('b')]);
  assert.equal(overlap, false);
  assert.deepEqual(statuses(loader), { a: 'active', b: 'active' });
  assert.equal(host.panes.list().length, 2);
});

test('reload retries a failed plugin and restarts its dependants', async () => {
  const host = createHost();
  let attempts = 0;
  const loader = await bootPlugins({
    host,
    source: staticSource([
      builtin('flaky', (h) => { attempts++; if (attempts === 1) throw new Error('first try fails'); pane('flaky.p')(h); }),
      builtin('user', pane('user.p'), { dependencies: ['flaky'] }),
    ]),
  });
  assert.deepEqual(statuses(loader), { flaky: 'failed', user: 'blocked' });
  await loader.loadAll();
  assert.equal(attempts, 1, 'a failed plugin is not retried on its own');
  const info = await loader.reload('flaky');
  assert.equal(info.status, 'active');
  assert.deepEqual(statuses(loader), { flaky: 'active', user: 'active' });
  await loader.reload('flaky');
  assert.equal(attempts, 3);
  assert.deepEqual(host.panes.list().map((p) => p.id).sort(), ['flaky.p', 'user.p']);
});

test('builder version requirement and unloadAll', async () => {
  const host = createHost();
  const loader = await bootPlugins({
    host, builderVersion: '1.4.0',
    source: staticSource([
      builtin('fits', pane('fits.p'), { engines: { builder: '^1.2.0' } }),
      builtin('too-new', pane('too-new.p'), { engines: { builder: '>=2.0.0' } }),
    ]),
  });
  assert.deepEqual(statuses(loader), { fits: 'active', 'too-new': 'blocked' });
  assert.match(loader.get('too-new').reason, /Needs Android Builder >=2\.0\.0; this is 1\.4\.0/);
  await loader.unloadAll();
  assert.deepEqual(host.panes.list(), []);
  assert.equal(loader.isActive('fits'), false);
});

test('a source that cannot be read leaves the IDE running with no plugins', async () => {
  const host = createHost();
  const loader = await bootPlugins({ host, source: { discover: async () => { throw new Error('disk on fire'); } } });
  assert.deepEqual(loader.list(), []);
  assert.match(errorsOf(host, 'core')[0].message, /disk on fire/);
});

test('server loader runs registerServer and treats client-only plugins as inert', async () => {
  const host = createServerHost();
  const loader = await bootPlugins({
    host,
    source: staticSource([
      { manifest: manifest('exporter', { contributes: { routes: [{ method: 'GET', path: '/ping' }] } }), module: { register: pane('never') }, serverModule: { registerServer: (h) => h.routes.add('GET', '/ping', () => ({ pong: true })) } },
      builtin('client-only', pane('client.p')),
      { manifest: manifest('needs-client', { dependencies: ['client-only'] }), serverModule: { registerServer: (h) => h.actions.add('needs-client.act', { title: 'A', run: () => 1 }) } },
      { manifest: manifest('bad-server'), serverModule: { registerServer: () => { throw new Error('server half broke'); } } },
    ]),
  });
  assert.deepEqual(statuses(loader), { 'bad-server': 'failed', 'client-only': 'active', exporter: 'active', 'needs-client': 'active' });
  assert.deepEqual(host.routes.list().map((r) => r.fullPath), ['/api/android-builder/plugins/exporter/ping']);
  assert.equal(host.actions.has('needs-client.act'), true);
  assert.equal(host.diagnostics.list({ level: 'warn' }).length, 1, 'needs-client did not declare its action');
});

test('combineSources: the first source wins and the shadowed copy is reported', async () => {
  const host = createHost();
  const loader = await bootPlugins({
    host,
    source: combineSources(
      staticSource([builtin('theme', pane('builtin-theme.p'))]),
      staticSource([builtin('theme', pane('installed-theme.p')), builtin('extra', pane('extra.p'))], { origin: 'installed' }),
      { kind: 'broken', discover: async () => { throw new Error('offline'); } },
    ),
  });
  assert.deepEqual(host.panes.list().map((p) => p.id).sort(), ['builtin-theme.p', 'extra.p']);
  assert.ok(host.diagnostics.list({ plugin: 'theme', level: 'warn' }).some((d) => /shadowed/.test(d.message)));
  assert.equal(loader.list().find((p) => p.status === 'invalid').reason, 'Plugin source failed: offline');
});

test('httpSource reads index.json and each plugin.json, and survives a broken one', async () => {
  const files = {
    '/plugins/index.json': ['notes', { id: 'broken' }, 'gone', '../evil'],
    '/plugins/notes/plugin.json': manifest('notes', { main: 'main.mjs', server: true }),
    '/plugins/broken/plugin.json': manifest('other-id'),
  };
  const fetch = async (url) => (url in files ? { ok: true, json: async () => files[url] } : { ok: false, status: 404 });
  const imported = [];
  const importModule = async (url) => { imported.push(url); return { register: pane('notes.p') }; };
  const host = createHost();
  const loader = await bootPlugins({ host, source: httpSource('/plugins/', { fetch, importModule }) });
  assert.deepEqual(statuses(loader), { notes: 'active', broken: 'invalid', gone: 'invalid', '../evil': 'invalid' });
  assert.deepEqual(imported, ['/plugins/notes/main.mjs']);
  assert.match(loader.get('broken').reason, /folder is "broken"/);
  assert.match(loader.get('gone').reason, /answered 404/);
});
