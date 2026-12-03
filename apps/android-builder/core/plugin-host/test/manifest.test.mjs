import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateManifest } from '../index.mjs';

const base = { id: 'roll-panel', name: 'Roll panel', version: '1.2.0', contributes: {} };

test('a minimal manifest validates and gets defaults', () => {
  const { ok, manifest, errors } = validateManifest(base);
  assert.ok(ok, errors.join());
  assert.equal(manifest.main, 'index.mjs');
  assert.equal(manifest.server, undefined);
  assert.equal(manifest.enabledByDefault, true);
  assert.equal(manifest.required, false);
  assert.deepEqual(manifest.dependencies, {});
  assert.deepEqual(manifest.contributes.panes, []);
});

test('contributes entries are normalised', () => {
  const { ok, manifest, errors } = validateManifest({
    ...base,
    server: true,
    dependencies: ['project-tree'],
    optionalDependencies: { 'ai-box': '^1.0.0' },
    contributes: {
      panes: ['roll', { id: 'roll.history', title: 'History' }],
      menus: { app: ['roll.all'], context: [{ id: 'roll.part', title: 'Roll this' }] },
      actions: [{ id: 'roll.all' }],
      wizardPages: ['style'],
      rollables: [{ path: 'theme.colors' }, 'theme.fonts'],
      routes: [{ method: 'post', path: '/roll' }],
      settings: [{ key: 'animate', type: 'boolean', default: true }],
    },
  });
  assert.ok(ok, errors.join());
  assert.equal(manifest.server, 'server.mjs');
  assert.deepEqual(manifest.dependencies, { 'project-tree': '*' });
  assert.deepEqual(manifest.contributes.panes.map((p) => p.id), ['roll', 'roll.history']);
  assert.deepEqual(manifest.contributes.menus.map((m) => `${m.menu}:${m.id}`), ['app:roll.all', 'context:roll.part']);
  assert.deepEqual(manifest.contributes.rollables.map((r) => r.id), ['theme.colors', 'theme.fonts']);
  assert.deepEqual(manifest.contributes.routes.map((r) => r.id), ['POST /roll']);
  assert.equal(manifest.contributes.settings[0].default, true);
  assert.ok(validateManifest(manifest).ok, 'a normalised manifest validates again');
});

test('every broken field is reported, not just the first', () => {
  const { ok, errors, manifest } = validateManifest({
    id: 'Bad Id', name: '', version: '1', main: '../escape.mjs', server: '/abs.mjs',
    dependencies: { other: 'not-a-range' }, enabledByDefault: 'yes',
    contributes: { panes: 'x', menus: { sidebar: [] }, actions: [{}], settings: [{ key: 'k', type: 'colour' }] },
  });
  assert.equal(ok, false);
  assert.equal(manifest, null);
  for (const needle of ['"id"', '"name"', '"version"', '"main"', '"server"', 'dependencies.other', '"enabledByDefault"',
    'contributes.panes must be an array', 'contributes.menus.sidebar', 'contributes.actions[0]', 'setting type']) {
    assert.ok(errors.some((e) => e.includes(needle)), `expected an error mentioning ${needle}: ${errors.join(' | ')}`);
  }
});

test('contributes is required, the folder must match the id, and self-dependency is refused', () => {
  assert.ok(validateManifest({ id: 'a', name: 'A', version: '1.0.0' }).errors.some((e) => e.includes('contributes')));
  assert.ok(validateManifest(base, { expectedId: 'other' }).errors.some((e) => e.includes('folder')));
  assert.ok(validateManifest({ ...base, dependencies: ['roll-panel'] }).errors.some((e) => e.includes('itself')));
  assert.ok(validateManifest({ ...base, dependencies: ['x'], optionalDependencies: ['x'] }).errors.some((e) => e.includes('both')));
  assert.equal(validateManifest(null).ok, false);
  assert.equal(validateManifest([]).ok, false);
});

test('unknown contribution kinds warn, duplicates error', () => {
  const res = validateManifest({ ...base, contributes: { widgets: [], panes: ['a', 'a'] } });
  assert.ok(res.warnings.some((w) => w.includes('widgets')));
  assert.ok(res.errors.some((e) => e.includes('declared twice')));
});
