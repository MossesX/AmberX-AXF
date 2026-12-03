// Migration runner: ordered, pure, one version at a time; drafts come up to the current version.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA_VERSION, MIGRATIONS, createProjectDoc, validateProjectDoc, defaultShell,
  migrate, loadProjectDoc, needsMigration, docVersion, ProjectDocMigrationError, ProjectDocError,
} from '../index.mjs';

const NOW = '2026-12-03T12:00:00.000Z';

test('the shipped migrations form an unbroken chain up to the current schema version', () => {
  assert.equal(MIGRATIONS.length, SCHEMA_VERSION);
  MIGRATIONS.forEach((step, i) => {
    assert.deepEqual([step.from, step.to], [i, i + 1]);
    assert.ok(step.describe.length > 0);
  });
});

test('a current document passes through unchanged, as a copy', () => {
  const doc = createProjectDoc({ name: 'Family Tracker', boilerplate: 'map-centric', now: NOW });
  const result = migrate(doc);
  assert.deepEqual(result, { doc, from: SCHEMA_VERSION, to: SCHEMA_VERSION, applied: [] });
  assert.notEqual(result.doc, doc);
  assert.equal(needsMigration(doc), false);
  assert.deepEqual(loadProjectDoc(doc), { doc, migrated: false, from: SCHEMA_VERSION, applied: [] });
});

test('version 0: an unversioned wizard draft becomes a full, valid document that keeps its choices', () => {
  const draft = {
    name: '  Family Tracker ', boilerplate: 'chat-social', template: 'chat-bubbles', themeMode: 'full-changer',
    features: ['account-login', { id: 'gps-tracker', config: { intervalSeconds: 30 } }, 'account-login', 7, { id: 'notepad', config: 'bad' }],
    createdAt: NOW,
  };
  const frozen = structuredClone(draft);
  assert.equal(docVersion(draft), 0);
  assert.equal(needsMigration(draft), true);

  const { doc, migrated, from, applied } = loadProjectDoc(draft);
  assert.deepEqual(draft, frozen, 'the input is not modified');
  assert.deepEqual([migrated, from, applied.length], [true, 0, SCHEMA_VERSION]);
  assert.equal(doc.schemaVersion, SCHEMA_VERSION);
  assert.equal(doc.name, 'Family Tracker');
  assert.equal(doc.id, 'family-tracker');
  assert.equal(doc.boilerplate, 'chat-social');
  assert.equal(doc.template, 'chat-bubbles');
  assert.equal(doc.themeMode, 'full-changer');
  assert.equal(doc.createdAt, NOW);
  assert.deepEqual(doc.features, [
    { id: 'account-login', config: {} }, { id: 'gps-tracker', config: { intervalSeconds: 30 } }, { id: 'notepad', config: {} },
  ]);
  assert.deepEqual(doc.shell, defaultShell('chat-social'));
});

test('version 0: an empty or odd draft still loads with defaults; a broken one is refused, not guessed at', () => {
  const { doc } = loadProjectDoc({});
  assert.equal(doc.boilerplate, 'basic');
  assert.equal(doc.name, 'My App');
  assert.equal(loadProjectDoc({ name: 'X', boilerplate: 'spreadsheet' }).doc.boilerplate, 'basic');
  assert.equal(loadProjectDoc({ name: 'X', boilerplate: null }).doc.boilerplate, null);
  const custom = defaultShell('dashboard');
  custom.nav.kind = 'bottom';
  assert.equal(loadProjectDoc({ boilerplate: 'dashboard', shell: custom }).doc.shell.nav.kind, 'bottom');
  assert.throws(() => loadProjectDoc({ name: 'X', packageName: 'not a package' }), ProjectDocError);
  assert.throws(() => loadProjectDoc({ shell: { nav: {} } }), ProjectDocError);
});

test('documents that cannot be migrated are refused with a clear error', () => {
  const doc = createProjectDoc({ now: NOW });
  assert.throws(() => migrate({ ...doc, schemaVersion: SCHEMA_VERSION + 1 }), (e) => {
    assert.ok(e instanceof ProjectDocMigrationError);
    assert.match(e.message, /saved by a newer version of the builder/);
    assert.deepEqual([e.from, e.to], [SCHEMA_VERSION + 1, SCHEMA_VERSION]);
    return true;
  });
  for (const bad of [null, 'doc', [], 7]) assert.throws(() => migrate(bad), /must be an object/);
  for (const version of ['1', 1.5, -1]) assert.throws(() => migrate({ schemaVersion: version }), /Invalid schemaVersion/);
  assert.throws(() => migrate(doc, { target: SCHEMA_VERSION + 1 }), /No migration path from schema 1 to 2/);
});

test('the runner applies each step once, in order, to the document and to every snapshot', () => {
  const migrations = [
    { from: 0, to: 1, describe: 'add list', migrate: (d) => ({ ...d, trail: ['v1'] }) },
    { from: 1, to: 2, describe: 'rename', migrate: (d) => { d.trail.push('v2'); d.title = d.name; delete d.name; return d; } },
    { from: 2, to: 3, describe: 'count', migrate: (d) => ({ ...d, trail: [...d.trail, 'v3'], schemaVersion: 99 }) },
  ];
  const input = { name: 'A' };
  const all = migrate(input, { target: 3, migrations });
  assert.deepEqual(all.doc, { title: 'A', trail: ['v1', 'v2', 'v3'], schemaVersion: 3 });
  assert.deepEqual(all.applied.map((s) => s.describe), ['add list', 'rename', 'count']);
  assert.deepEqual(input, { name: 'A' });

  const partial = migrate(input, { target: 2, migrations });
  assert.deepEqual(partial.doc, { title: 'A', trail: ['v1', 'v2'], schemaVersion: 2 });
  const resumed = migrate(partial.doc, { target: 3, migrations });
  assert.deepEqual(resumed.doc, all.doc);
  assert.deepEqual([resumed.from, resumed.to, resumed.applied.length], [2, 3, 1]);

  const withSnapshots = {
    schemaVersion: 1, name: 'Now', trail: ['v1'],
    snapshots: [{ id: 's1', name: 'Old', at: NOW, doc: { schemaVersion: 1, name: 'Then', trail: ['v1'], snapshots: [] } }],
  };
  const migrated = migrate(withSnapshots, { target: 3, migrations }).doc;
  assert.equal(migrated.title, 'Now');
  assert.deepEqual(migrated.snapshots, [
    { id: 's1', name: 'Old', at: NOW, doc: { schemaVersion: 3, title: 'Then', trail: ['v1', 'v2', 'v3'], snapshots: [] } },
  ]);
});

test('a failing or malformed step stops the run and names the step', () => {
  const boom = [
    { from: 0, to: 1, migrate: (d) => d },
    { from: 1, to: 2, migrate: () => { throw new TypeError('no theme'); } },
  ];
  const input = { name: 'A' };
  assert.throws(() => migrate(input, { target: 2, migrations: boom }), (e) => {
    assert.ok(e instanceof ProjectDocMigrationError);
    assert.match(e.message, /Migration 1 → 2 failed: no theme/);
    assert.ok(e.cause instanceof TypeError);
    return true;
  });
  assert.deepEqual(input, { name: 'A' });
  assert.throws(() => migrate({}, { target: 1, migrations: [{ from: 0, to: 1, migrate: () => null }] }), /did not return a document/);
  assert.throws(() => migrate({}, { target: 2, migrations: [{ from: 0, to: 1, migrate: (d) => d }, { from: 2, to: 3, migrate: (d) => d }] }), /broken at index 1/);
});

test('every migrated draft validates for every boilerplate', () => {
  for (const boilerplate of ['basic', 'tabbed', 'drawer', 'chat-social', 'map-centric', 'media-recorder', 'dashboard']) {
    assert.deepEqual(validateProjectDoc(migrate({ name: 'Demo', boilerplate }).doc).errors, [], boilerplate);
  }
});
