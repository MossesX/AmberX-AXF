import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProjectStore, fallbackDocs, mergePatch, userKey, writeFileAtomic, createKeyedMutex, StoreError } from '../store/index.mjs';

async function fresh(options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'ab-store-'));
  let clock = Date.UTC(2026, 11, 3, 12, 0, 0);
  const store = createProjectStore({ dataDir, docs: fallbackDocs(), now: () => (clock += 1000), ...options });
  return { store, dataDir, cleanup: () => rm(dataDir, { recursive: true, force: true }) };
}
const code = (expected) => (e) => e instanceof StoreError && e.code === expected;

test('create, get and list', async (t) => {
  const { store, dataDir, cleanup } = await fresh();
  t.after(cleanup);
  const made = await store.create('amy', { name: 'Family Tracker' });
  assert.equal(made.project.id, 'family-tracker');
  assert.equal(made.project.packageName, 'com.example.familytracker');
  assert.equal(made.rev, 1);
  assert.deepEqual((await store.get('amy', 'family-tracker')).project, made.project);
  const { projects, unreadable } = await store.list('amy');
  assert.deepEqual(projects.map((p) => p.id), ['family-tracker']);
  assert.deepEqual(unreadable, []);
  assert.deepEqual(await readdir(join(dataDir, 'users', 'amy', 'projects')), ['family-tracker.json']);
});

test('names that collide get a numbered id and a matching package', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  await store.create('amy', { name: 'Notes' });
  const second = await store.create('amy', { name: 'Notes' });
  assert.equal(second.project.id, 'notes-2');
  assert.equal(second.project.packageName, 'com.example.notes2');
  await assert.rejects(store.create('amy', { name: 'Other', id: 'notes' }), code('conflict'));
});

test('concurrent creates never overwrite each other', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  const made = await Promise.all(Array.from({ length: 8 }, () => store.create('amy', { name: 'Race' })));
  assert.equal(new Set(made.map((m) => m.project.id)).size, 8);
  assert.equal((await store.list('amy')).projects.length, 8);
});

test('users are isolated from each other', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  await store.create('amy', { name: 'Mine' });
  assert.deepEqual((await store.list('bob')).projects, []);
  await assert.rejects(store.get('bob', 'mine'), code('not_found'));
  await assert.rejects(store.remove('bob', 'mine'), code('not_found'));
});

test('unsafe user ids become hashed folder names inside the data dir', async (t) => {
  const { store, dataDir, cleanup } = await fresh();
  t.after(cleanup);
  for (const id of ['../../etc', 'a/b', '..', 'Amy@Example.com', 'x'.repeat(200)]) {
    assert.match(userKey(id), /^u-[0-9a-f]{40}$/);
    await store.create(id, { name: 'Safe' });
  }
  assert.equal(userKey('amy_1-b'), 'amy_1-b');
  assert.throws(() => userKey(''), code('invalid_user'));
  assert.throws(() => userKey(undefined), code('invalid_user'));
  assert.deepEqual(await readdir(dataDir), ['users']);
  assert.equal((await readdir(join(dataDir, 'users'))).length, 5);
});

test('project ids cannot escape the folder', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  for (const id of ['../x', '..', 'a/b', 'A', '', 'a--b', 'a.json', '%2e%2e', 'x'.repeat(65), 7, null]) {
    await assert.rejects(store.get('amy', id), code('invalid_id'), String(id));
    await assert.rejects(store.patch('amy', id, {}), code('invalid_id'));
    await assert.rejects(store.remove('amy', id), code('invalid_id'));
  }
  await assert.rejects(store.create('amy', { name: 'X', id: '../evil' }), code('invalid_id'));
});

test('patch merges, bumps rev, validates and keeps the id', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  const made = await store.create('amy', { name: 'App', theme: { a: 1, b: { c: 2 } } });
  const next = await store.patch('amy', 'app', { name: 'Renamed', theme: { a: null, b: { d: 3 } } });
  assert.equal(next.rev, 2);
  assert.equal(next.project.name, 'Renamed');
  assert.deepEqual(next.project.theme, { b: { c: 2, d: 3 } });
  assert.equal(next.project.createdAt, made.project.createdAt);
  assert.ok(next.project.updatedAt > made.project.updatedAt);

  await assert.rejects(store.patch('amy', 'app', { id: 'other' }), code('invalid_project'));
  await assert.rejects(store.patch('amy', 'app', { name: '' }), (e) => e.code === 'invalid_project' && e.errors[0].path === 'name');
  await assert.rejects(store.patch('amy', 'app', ['nope']), code('invalid_patch'));
  await assert.rejects(store.patch('amy', 'app', JSON.parse('{"__proto__":{"x":1}}')), code('invalid_patch'));
  await assert.rejects(store.patch('amy', 'missing', {}), code('not_found'));
  assert.equal((await store.get('amy', 'app')).rev, 2, 'failed writes change nothing');
});

test('rev guards against lost updates', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  await store.create('amy', { name: 'App' });
  await store.patch('amy', 'app', { name: 'One' }, { rev: 1 });
  await assert.rejects(store.patch('amy', 'app', { name: 'Stale' }, { rev: 1 }), (e) => e.code === 'conflict' && e.rev === 2);
  assert.equal((await store.get('amy', 'app')).project.name, 'One');
});

test('concurrent patches to one project are serialised, none lost', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  await store.create('amy', { name: 'App' });
  await Promise.all(Array.from({ length: 12 }, (_, i) => store.patch('amy', 'app', { extensions: { [`k${i}`]: i } })));
  const { project, rev } = await store.get('amy', 'app');
  assert.equal(rev, 13);
  assert.equal(Object.keys(project.extensions).length, 12);
});

test('replace swaps the document but not its identity', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  const { project } = await store.create('amy', { name: 'App' });
  const next = await store.replace('amy', 'app', { ...project, name: 'Whole new' });
  assert.equal(next.project.name, 'Whole new');
  await assert.rejects(store.replace('amy', 'app', { ...project, id: 'else' }), code('invalid_project'));
  await assert.rejects(store.replace('amy', 'app', 'text'), code('invalid_project'));
});

test('remove moves the project to the trash and prunes old trash', async (t) => {
  const { store, dataDir, cleanup } = await fresh({ trashKeep: 2 });
  t.after(cleanup);
  for (const name of ['one', 'two', 'three']) {
    await store.create('amy', { name });
    assert.deepEqual(await store.remove('amy', name), { id: name, deleted: true });
  }
  assert.deepEqual((await store.list('amy')).projects, []);
  const trash = await readdir(join(dataDir, 'users', 'amy', 'trash'));
  assert.equal(trash.length, 2);
  assert.ok(trash.every((n) => /^(two|three)\.\d+\.json$/.test(n)));
  await assert.rejects(store.remove('amy', 'one'), code('not_found'));
});

test('duplicate copies under a new id and name', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  await store.create('amy', { name: 'App', features: [{ id: 'gps', config: {} }] });
  const copy = await store.duplicate('amy', 'app');
  assert.equal(copy.project.name, 'App copy');
  assert.equal(copy.project.id, 'app-copy');
  assert.equal(copy.project.packageName, 'com.example.appcopy');
  assert.deepEqual(copy.project.features, [{ id: 'gps', config: {} }]);
  assert.equal(copy.rev, 1);
  const named = await store.duplicate('amy', 'app', { name: 'Second', packageName: 'org.me.second' });
  assert.equal(named.project.id, 'second');
  assert.equal(named.project.packageName, 'org.me.second');
  await assert.rejects(store.duplicate('amy', 'nope'), code('not_found'));
  await assert.rejects(store.duplicate('amy', 'app', { id: 'app' }), code('conflict'));
});

test('limits: project count and document size', async (t) => {
  const { store, cleanup } = await fresh({ maxProjectsPerUser: 2, maxDocBytes: 2000 });
  t.after(cleanup);
  await store.create('amy', { name: 'A' });
  await store.create('amy', { name: 'B' });
  await assert.rejects(store.create('amy', { name: 'C' }), code('project_limit'));
  await assert.rejects(store.patch('amy', 'a', { extensions: { big: 'x'.repeat(5000) } }), code('too_large'));
});

test('a corrupt file is reported, not hidden and not fatal', async (t) => {
  const { store, dataDir, cleanup } = await fresh();
  t.after(cleanup);
  await store.create('amy', { name: 'Good' });
  const dir = join(dataDir, 'users', 'amy', 'projects');
  await writeFile(join(dir, 'broken.json'), '{ not json');
  await writeFile(join(dir, 'liar.json'), JSON.stringify({ format: 1, rev: 1, doc: { schemaVersion: 1, id: 'other', name: 'X', packageName: 'a.b' } }));
  await writeFile(join(dir, '.hidden.json.tmp'), 'x');
  const { projects, unreadable } = await store.list('amy');
  assert.deepEqual(projects.map((p) => p.id), ['good']);
  assert.deepEqual(unreadable.map((u) => u.id), ['broken', 'liar']);
  await assert.rejects(store.get('amy', 'broken'), code('invalid_project'));
});

test('import a full document through create({ doc })', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  const doc = { schemaVersion: 1, id: 'imported', name: 'Imported', packageName: 'org.me.imported' };
  assert.equal((await store.create('amy', { doc })).project.id, 'imported');
  assert.equal((await store.create('amy', { doc })).project.id, 'imported-2');
  await assert.rejects(store.create('amy', { doc: { ...doc, packageName: 'bad' } }), code('invalid_project'));
});

test('forUser binds the user', async (t) => {
  const { store, cleanup } = await fresh();
  t.after(cleanup);
  const mine = store.forUser({ id: 'amy' });
  await mine.create({ name: 'App' });
  assert.equal((await mine.list()).projects.length, 1);
  assert.equal(await mine.has('app'), true);
  assert.equal(await store.forUser('bob').has('app'), false);
  await mine.mutate('app', (doc) => ({ ...doc, name: 'Mutated' }));
  assert.equal((await mine.get('app')).project.name, 'Mutated');
});

test('mergePatch follows RFC 7386 and leaves inputs alone', () => {
  const target = { a: 1, b: { c: 2, d: [1, 2] } };
  const out = mergePatch(target, { a: null, b: { d: [3] }, e: { f: null, g: 1 } });
  assert.deepEqual(out, { b: { c: 2, d: [3] }, e: { g: 1 } });
  assert.deepEqual(target, { a: 1, b: { c: 2, d: [1, 2] } });
  assert.deepEqual(mergePatch({ a: 1 }, [1]), [1]);
});

test('writeFileAtomic: whole file or nothing, no temp files left, exclusive refuses to replace', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ab-atomic-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'nested', 'a.json');
  await writeFileAtomic(file, 'one');
  await writeFileAtomic(file, 'two');
  assert.equal(await readFile(file, 'utf8'), 'two');
  await assert.rejects(writeFileAtomic(file, 'three', { exclusive: true }), (e) => e.code === 'EEXIST');
  assert.equal(await readFile(file, 'utf8'), 'two');
  // A write that cannot complete (target is a folder) leaves no debris.
  await mkdir(join(dir, 'nested', 'folder'));
  await assert.rejects(writeFileAtomic(join(dir, 'nested', 'folder'), 'x'));
  assert.deepEqual((await readdir(join(dir, 'nested'))).sort(), ['a.json', 'folder']);
});

test('keyed mutex runs same-key tasks in order and survives failures', async () => {
  const withLock = createKeyedMutex();
  const seen = [];
  const slow = (n, ms) => withLock('k', async () => {
    await new Promise((r) => setTimeout(r, ms));
    seen.push(n);
  });
  const failing = withLock('k', async () => { throw new Error('boom'); });
  await Promise.all([slow(1, 20), assert.rejects(failing), slow(2, 1), slow(3, 0)]);
  assert.deepEqual(seen, [1, 2, 3]);
});
