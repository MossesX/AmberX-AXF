import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createProjectStore, createSettingsStore, storageBackend, createEmitter,
  setPath, mergePatch, satisfies, compareVersions, createRng, PluginHostError,
} from '../index.mjs';

test('project store: get returns a frozen document and values by path', () => {
  const store = createProjectStore({ name: 'Tracker', shell: { nav: { kind: 'bottom' } } });
  assert.equal(store.get('shell.nav.kind'), 'bottom');
  assert.equal(store.get('shell.missing.deep'), undefined);
  assert.throws(() => { store.get().name = 'x'; }, TypeError);
  assert.throws(() => { store.get('shell').nav = null; }, TypeError);
});

test('project store: merge patch merges objects, replaces arrays, deletes on null', () => {
  const store = createProjectStore({ a: { b: 1, c: 2 }, list: [1, 2], gone: true });
  const before = store.get();
  store.patch({ a: { b: 5 }, list: [3], gone: null });
  assert.deepEqual(store.get(), { a: { b: 5, c: 2 }, list: [3] });
  assert.deepEqual(before, { a: { b: 1, c: 2 }, list: [1, 2], gone: true }, 'earlier snapshot is untouched');
});

test('project store: path, list and function patches', () => {
  const store = createProjectStore({ theme: { colors: { primary: 'a' } }, screens: [{ title: 'Home' }] });
  store.patch('theme.colors.primary', 'b');
  store.patch('screens.0.title', 'Start');
  store.patch([{ path: 'theme.wildness', value: 3 }, { path: 'theme.colors.accent', value: 'c' }]);
  store.patch((doc) => ({ name: `${doc.screens[0].title}!` }));
  store.patch('theme.wildness', undefined);
  assert.deepEqual(store.get(), { theme: { colors: { primary: 'b', accent: 'c' } }, screens: [{ title: 'Start' }], name: 'Start!' });
  assert.throws(() => store.patch(42), (e) => e.code === 'invalid_patch');
  assert.throws(() => store.patch('a.__proto__.x', 1), (e) => e.code === 'invalid_path');
});

test('project store: subscribers get change details; path subscribers only fire for their path', () => {
  const store = createProjectStore({ a: { x: 1 }, b: { y: 1 } });
  const all = [];
  const onlyA = [];
  store.subscribe((doc, change) => all.push(change));
  const off = store.subscribe('a', (value) => onlyA.push(value));
  store.patch({ b: { y: 2 } }, { source: 'test' });
  store.patch('a.x', 2);
  store.patch('a.x', 2); // no change, no notification
  off();
  store.patch('a.x', 3);
  assert.equal(all.length, 3);
  assert.deepEqual(all[0].paths, ['b.y']);
  assert.equal(all[0].source, 'test');
  assert.deepEqual(all[0].prev.b, { y: 1 });
  assert.deepEqual(onlyA, [{ x: 2 }]);
});

test('project store: untouched branches keep their identity', () => {
  const store = createProjectStore({ a: { x: 1 }, b: { y: 1 } });
  const b = store.get('b');
  store.patch({ a: { x: 2 } });
  assert.equal(store.get('b'), b);
});

test('project store: validation rejects a change and keeps the document', () => {
  const store = createProjectStore({ name: 'ok' }, { validate: (doc) => (doc.name ? { ok: true } : { ok: false, errors: ['name is required'] }) });
  assert.throws(() => store.patch({ name: null }), (e) => e.code === 'invalid_project' && e.errors[0] === 'name is required');
  assert.equal(store.get('name'), 'ok');
});

test('project store: a throwing subscriber does not stop the others', () => {
  const errors = [];
  const store = createProjectStore({}, { onError: (e) => errors.push(e.message) });
  let seen = 0;
  store.subscribe(() => { throw new Error('boom'); });
  store.subscribe(() => { seen++; });
  store.patch({ a: 1 });
  assert.equal(seen, 1);
  assert.deepEqual(errors, ['boom']);
});

test('project store: replace swaps the document', () => {
  const store = createProjectStore({ a: 1 });
  const changes = [];
  store.subscribe((doc, c) => changes.push(c.paths));
  store.replace({ b: 2 }, { source: 'undo' });
  assert.deepEqual(store.get(), { b: 2 });
  assert.deepEqual(changes, [['']]);
});

test('setPath and mergePatch ignore no-ops and refuse prototype keys', () => {
  const doc = { a: { b: 1 } };
  assert.equal(setPath(doc, 'a.b', 1), doc);
  assert.equal(setPath(doc, 'x.y', undefined), doc);
  assert.equal(mergePatch(doc, { a: { b: 1 } }), doc);
  const merged = mergePatch({}, JSON.parse('{"__proto__":{"polluted":true},"ok":1}'));
  assert.deepEqual(merged, { ok: 1 });
  assert.equal({}.polluted, undefined);
});

test('settings store: get/set/delete, fallbacks, subscriptions and a storage backend', () => {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const settings = createSettingsStore({ backend: storageBackend('k', storage) });
  const seen = [];
  settings.subscribe('layout', (v) => seen.push(v));
  assert.equal(settings.get('layout', 'columns'), 'columns');
  settings.set('layout', 'floating');
  settings.set('other', { a: 1 });
  settings.delete('layout');
  assert.deepEqual(seen, ['floating', undefined]);
  assert.deepEqual(JSON.parse(data.get('k')), { other: { a: 1 } });
  assert.deepEqual(createSettingsStore({ backend: storageBackend('k', storage) }).get('other'), { a: 1 });
  assert.throws(() => settings.set('', 1), (e) => e.code === 'invalid_setting');
  const loop = {};
  loop.self = loop;
  assert.throws(() => settings.set('loop', loop), (e) => e.code === 'invalid_setting');
});

test('emitter: on/once/off, wildcard, and isolation of throwing listeners', async () => {
  const errors = [];
  const bus = createEmitter({ onError: (e) => errors.push(e.message) });
  const got = [];
  bus.on('a', () => { throw new Error('bad listener'); });
  bus.on('a', async () => { throw new Error('bad async listener'); });
  const off = bus.on('a', (p) => got.push(['a', p]));
  bus.once('a', (p) => got.push(['once', p]));
  bus.on('*', (name, p) => got.push([name, p, 'any']));
  assert.equal(bus.emit('a', 1), 5);
  off();
  bus.emit('a', 2);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, [['a', 1], ['once', 1], ['a', 1, 'any'], ['a', 2, 'any']]);
  assert.deepEqual(errors.sort(), ['bad async listener', 'bad async listener', 'bad listener', 'bad listener']);
});

test('semver: ranges used by manifests', () => {
  assert.ok(satisfies('1.4.2', '^1.2.0'));
  assert.ok(!satisfies('2.0.0', '^1.2.0'));
  assert.ok(satisfies('0.3.9', '^0.3.1'));
  assert.ok(!satisfies('0.4.0', '^0.3.1'));
  assert.ok(satisfies('1.2.9', '~1.2.3'));
  assert.ok(!satisfies('1.3.0', '~1.2.3'));
  assert.ok(satisfies('1.5.0', '>=1.0.0 <2.0.0'));
  assert.ok(!satisfies('2.0.0', '>=1.0.0 <2.0.0'));
  assert.ok(satisfies('3.1.4', '*'));
  assert.ok(satisfies('1.9.0', '1.x'));
  assert.ok(satisfies('1.0.0', '1.0.0'));
  assert.ok(!satisfies('1.0.1', '1.0.0'));
  assert.ok(!satisfies('1.0.0-beta.1', '>=1.0.0'));
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1);
  assert.throws(() => compareVersions('one', '1.0.0'), PluginHostError);
});

test('rng: same seed, same sequence', () => {
  const a = createRng(42);
  const b = createRng(42);
  const seqA = [a(), a.int(1, 6), a.pick(['x', 'y', 'z']), a.chance()];
  const seqB = [b(), b.int(1, 6), b.pick(['x', 'y', 'z']), b.chance()];
  assert.deepEqual(seqA, seqB);
  assert.equal(a.seed, 42);
  for (let i = 0; i < 200; i++) {
    const n = a.int(1, 6);
    assert.ok(n >= 1 && n <= 6 && Number.isInteger(n));
  }
});
