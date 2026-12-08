#!/usr/bin/env node
/*
 * migrate-all-profile-rows on a fixture store (a temp copy, never the live store): the dry run writes nothing, --apply
 * retags every open row tagged 'all' with one note each, rows at rest / deleted / tagged otherwise are untouched, a
 * second run finds nothing, no row is deleted or moved, and a target the readers of the tag do not list is refused.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILD_ID, DONE, OLD_TAG, isOpenAll, noteText, retag } from '../cli/migrate-all-profile-rows.mjs';
import { normalizeStore } from '../plan/builds-store-core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = join(ROOT, 'framework/cli/migrate-all-profile-rows.mjs');
let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { e.message = `${name}: ${e.message}`; throw e; } };

// ---------------- pure
t('which rows: tagged all, open, not deleted', () => {
  assert.ok(isOpenAll({ id: 'a', status: 'building', profiles: ['all'] }));
  assert.ok(isOpenAll({ id: 'a', status: 'pending', profiles: ['all', 'other'] }));
  for (const status of DONE) assert.ok(!isOpenAll({ id: 'a', status, profiles: ['all'] }), status);
  assert.ok(!isOpenAll({ id: 'a', status: 'building', profiles: ['other'] }));
  assert.ok(!isOpenAll({ id: 'a', status: 'building', profiles: ['all'], deleted: true }));
  assert.ok(!isOpenAll(null));
});
t('retag: the tag, its order key and one note; nothing else; never twice', () => {
  const b = { id: 'a', title: 'A', status: 'building', profiles: ['all'], order: { all: 7 }, notes: [{ text: 'kept', at: 'x' }], steps: [{ id: 's1' }], pr: '12' };
  const was = JSON.parse(JSON.stringify(b));
  assert.equal(retag(b, 'fresh', { now: '2026-12-08T00:00:00.000Z', by: 'check' }), true);
  assert.deepEqual(b.profiles, ['fresh']); assert.deepEqual(b.order, { fresh: 7 });
  assert.equal(b.notes.length, 2); assert.deepEqual(b.notes[0], was.notes[0]);
  assert.deepEqual(b.notes[1], { text: noteText('fresh'), at: '2026-12-08T00:00:00.000Z', by: 'check' });
  for (const word of [`"${OLD_TAG}"`, '"fresh"', BUILD_ID, 'could not be opened']) assert.ok(b.notes[1].text.includes(word), word); // old tag, new tag, the build, why
  for (const k of ['id', 'title', 'status', 'steps', 'pr']) assert.deepEqual(b[k], was[k], k);
  assert.equal(retag(b, 'fresh'), false); assert.equal(b.notes.length, 2);
  const two = { id: 'b', status: 'pending', profiles: ['all', 'fresh'], order: { all: 1, fresh: 4 } };
  retag(two, 'fresh'); assert.deepEqual(two.profiles, ['fresh']); assert.deepEqual(two.order, { fresh: 4 });
  assert.equal(retag({ id: 'c', status: 'landed', profiles: ['all'] }, 'fresh'), false);
  assert.equal(retag({ id: 'c', status: 'building', profiles: ['all'] }, 'all'), false);
});

// ---------------- the CLI on a fixture store
const tmp = mkdtempSync(join(tmpdir(), 'axf-migrate-all-'));
try {
  const storeFile = join(tmp, 'store.json');
  const at = '2026-12-04T10:56:49.768Z';
  const b = (id, status, profiles, o = {}) => ({ id, title: `Build ${id}`, status, profiles, order: Object.fromEntries(profiles.map((p, i) => [p, i + 1])), createdAt: at, updatedAt: at, steps: [{ id: 's1', text: 'one', model: 'Opus' }], ...o });
  const fixture = { $axf: 'builds@1', rev: 1, builds: [
    b('ghost-building', 'building', ['all'], { pr: '1094' }),
    b('open-pending', 'pending', ['all']),
    b('open-failed', 'failed', ['all']),
    b('open-shared', 'pending', ['all', 'test-sandbox']),
    b('rest-landed', 'landed', ['all']),
    b('rest-complete', 'complete', ['all']),
    b('rest-archived', 'archived', ['all']),
    b('gone-deleted', 'pending', ['all'], { deleted: true }),
    b('other-tag', 'pending', ['test-sandbox']),
  ] };
  writeFileSync(storeFile, JSON.stringify(fixture));
  const OPEN = ['ghost-building', 'open-failed', 'open-pending', 'open-shared'];
  const env = { ...process.env, AXF_BUILDS_STORE: storeFile, AXF_BUILD_ITEMS_MODE: 'local', AXF_DATA_DIR: 'off', AXF_DATA_URL: '', AXF_DATA_TOKEN: '', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_LIVE: '0', AXF_SHIPPED: 'off', AXF_BUILD_PROFILE: 'all', AXF_ACTOR: 'check' };
  delete env.AXF_BUILD_STORE_PROFILE;
  const run = (...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 120000 }); if (r.status !== 0) throw new Error(`${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout; };
  const json = (...args) => JSON.parse(run(...args, '--json'));
  const read = () => JSON.parse(readFileSync(storeFile, 'utf8'));
  const byId = (s) => new Map(s.builds.map((x) => [x.id, x]));
  const raw = () => readFileSync(storeFile, 'utf8');
  const TO = 'fresh-fixture';

  t('fixture only: the store under test is the temp file, never the one table', () => {
    const o = json();
    assert.equal(o.storeProfile, ''); assert.equal(o.apply, false); assert.equal(o.build, BUILD_ID);
  });
  t('guard: a target the readers of the tag do not list is refused, dry and applied; nothing is written', () => {
    const before = raw();
    for (const args of [['--to', TO], ['--to', TO, '--apply']]) {
      const o = json(...args);
      assert.equal(o.found, 4); assert.equal(o.retagged.length, 0);
      assert.deepEqual(o.held.map((r) => r.id).sort(), OPEN);
      assert.match(o.held[0].why, /not on the build-profiles@1 list/);
    }
    assert.equal(raw(), before);
  });
  t('the active profile is all itself: nothing to retag, nothing written', () => {
    const before = raw();
    const o = json('--apply');
    assert.equal(o.target, 'all'); assert.equal(o.retagged.length, 0); assert.equal(o.held.length, 4);
    assert.equal(raw(), before);
  });
  t('dry run is the default: it lists the open all rows and writes nothing', () => {
    const before = raw();
    const o = json('--to', TO, '--allow-unlisted');
    assert.equal(o.apply, false); assert.equal(o.found, 4);
    assert.deepEqual(o.retagged.map((r) => r.id).sort(), OPEN);
    assert.ok(o.retagged.every((r) => r.to === TO && r.tags.includes('all')));
    const text = run('--to', TO, '--allow-unlisted');
    assert.match(text, /dry run/); assert.match(text, /Would retag "all" → "fresh-fixture": 4/); assert.match(text, /`ghost-building` · building/);
    assert.equal(raw(), before);
    assert.ok(!existsSync(join(tmp, 'store.journal')), 'a dry run journals nothing');
  });
  t('--apply: every open all row gets the target tag and one note; every other row is as it was', () => {
    const was = byId(normalizeStore(read())); // as the store holds them: a local write stores every row normalised
    const o = json('--to', TO, '--allow-unlisted', '--apply', '--build', BUILD_ID);
    assert.equal(o.apply, true); assert.deepEqual(o.retagged.map((r) => r.id).sort(), OPEN); assert.ok(o.rev > 1);
    const now = byId(read());
    assert.deepEqual([...now.keys()].sort(), [...was.keys()].sort(), 'no row deleted, none added');
    for (const id of OPEN) {
      const x = now.get(id); const old = was.get(id);
      assert.ok(!x.profiles.includes('all'), id); assert.ok(x.profiles.includes(TO), id);
      assert.equal(x.order[TO], old.order.all, `${id} keeps its place`); assert.ok(!('all' in x.order), id);
      const notes = (x.notes ?? []).filter((m) => m.text === noteText(TO, BUILD_ID));
      assert.equal(notes.length, 1, `${id}: one note`); assert.equal(notes[0].by, 'check');
      for (const k of ['id', 'title', 'status', 'createdAt', 'pr']) assert.equal(x[k] ?? '', old[k] ?? '', `${id}.${k}`); // the store normalises an absent field to ''
      assert.deepEqual(x.steps.map((s) => s.id), old.steps.map((s) => s.id), `${id}.steps`);
    }
    assert.deepEqual(now.get('open-shared').profiles.sort(), [TO, 'test-sandbox'].sort());
    for (const id of ['rest-landed', 'rest-complete', 'rest-archived', 'gone-deleted', 'other-tag']) {
      const x = now.get(id); const old = was.get(id);
      assert.deepEqual(x.profiles, old.profiles, id); assert.equal(x.status, old.status, id); assert.equal(x.updatedAt, old.updatedAt, id);
      assert.equal((x.notes ?? []).length, 0, `${id}: no note`);
    }
    assert.equal(!!now.get('gone-deleted').deleted, true);
  });
  t('the write is journalled: one line naming the action and the build', () => {
    const dir = join(tmp, 'store.journal');
    const lines = readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
    const mine = lines.filter((l) => l.action === 'migrate-all-profile-rows');
    assert.equal(mine.length, 1); assert.equal(mine[0].by, 'check');
    assert.ok(JSON.stringify(mine[0]).includes(BUILD_ID));
  });
  t('idempotent: a second --apply finds nothing and writes nothing', () => {
    const before = raw();
    const o = json('--to', TO, '--allow-unlisted', '--apply');
    assert.equal(o.found, 0); assert.equal(o.retagged.length, 0); assert.equal(o.rev, null);
    assert.match(run('--to', TO, '--allow-unlisted', '--apply'), /Nothing to do\./);
    assert.equal(raw(), before);
  });
} finally { rmSync(tmp, { recursive: true, force: true }); }

console.log(`check-migrate-all-profile-rows: ${n} checks passed`);
