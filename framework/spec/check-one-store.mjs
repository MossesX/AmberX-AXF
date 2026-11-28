#!/usr/bin/env node
// one-store@1 — plans and builds in one table, build store profiles, the fresh store (Brett, Nov 28 2026).
//   node framework/spec/check-one-store.mjs            the contract on test stores (CI)
//   node framework/spec/check-one-store.mjs --live     also the live table against the pre-migration export
//                                                      (_claude/builds/one-store-pre-migration.json): no id lost
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as R from '../cli/store-profile-reset.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = join(ROOT, 'framework/cli/store-profile-reset.mjs');
const live = process.argv.includes('--live');
let n = 0;
const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const at = '2026-11-28T12:00:00.000Z';

// ------------------------------------------------------------------ the stores before the one table
const build = (id, status, extra = {}) => ({ id, title: `Build ${id}`, status, kind: 'build', profiles: ['all'], pr: '', mergedAt: '', deleted: false, priority: '', notes: [{ text: `note of ${id}`, at }], steps: [{ id: 's1', text: 'do it', model: 'Fable', done: status === 'landed' }], origin: { said: `words for ${id}`, at, verbatim: true }, ...extra });
const merged = { pr: '#12', mergedAt: at, landed: { pr: 12, sha: 'abc', mergedAt: at, ci: 'success' } };
const legacyStore = { $axf: 'builds@1', rev: 9, builds: [
  build('landed-a', 'landed', merged),
  build('complete-b', 'complete', { pr: 'https://github.com/o/r/pull/7', mergedAt: at, priority: 'P0' }),
  build('complete-no-merge', 'complete', { pr: '#9' }),            // complete on paper, never merged
  build('landed-no-pr', 'landed', { mergedAt: at }),               // no PR
  build('landed-deleted', 'landed', { ...merged, deleted: true }), // landed, then deleted
  build('pending-c', 'pending'), build('queued-d', 'queued'), build('building-e', 'building'), build('built-f', 'built', { pr: '#3' }),
  build('failed-g', 'failed'), build('archived-h', 'archived', { pr: '#4', mergedAt: at }), build('landing-i', 'landing', { pr: '#5' }),
] };
const item = (id, kind, extra = {}) => ({ id, parent: null, order: 0, kind, title: `Item ${id}`, body: `body of ${id}`, status: 'draft', done: false, priority: 'P1', tags: [], links: [], createdAt: at, updatedAt: at, ...extra });
const legacyTree = { $axf: 'plan-tree@1', rev: 3, items: [
  item('plan-1', 'plan'), item('plan-2', 'plan', { status: 'parked', origin: { said: 'plan two words', at } }), item('plan-3', 'plan', { parent: 'sec-1', status: 'active' }),
  item('sec-1', 'section'), item('step-1', 'step', { parent: 'plan-1' }), item('note-1', 'note', { parent: 'plan-1' }),
], trash: [] };

const rows = R.fromLegacy(legacyStore, legacyTree);

await t('migration loses nothing: every build (deleted too) and every plan is one row, its record untouched', () => {
  assert.equal(rows.filter((r) => r.type === 'build').length, legacyStore.builds.length);
  assert.equal(rows.filter((r) => r.type === 'plan').length, 3);
  for (const b of legacyStore.builds) { const r = rows.find((x) => x.type === 'build' && x.id === b.id); assert.equal(r.status, b.status); assert.deepEqual(r.doc, b); }
  for (const i of legacyTree.items.filter((x) => x.kind === 'plan')) { const r = rows.find((x) => x.type === 'plan' && x.id === i.id); assert.equal(r.status, 'plan'); assert.deepEqual(r.doc, i); }
  // field by field: what Brett said, the steps, the priority and the notes are all still there
  const b = rows.find((r) => r.id === 'complete-b').doc;
  assert.equal(b.origin.said, 'words for complete-b'); assert.equal(b.priority, 'P0'); assert.equal(b.steps.length, 1); assert.equal(b.notes[0].text, 'note of complete-b');
  assert.equal(rows.find((r) => r.id === 'plan-2').doc.origin.said, 'plan two words');
});

await t('the count manifest: counts per type and status, and a hash of the exact ids', () => {
  const m = R.manifestOf(rows, { at });
  assert.equal(m.plans.count, 3); assert.equal(m.builds.count, 12); assert.equal(m.builds.deleted, 1); assert.equal(m.builds.landed, 2);
  assert.equal(Object.values(m.builds.status).reduce((a, b) => a + b, 0), 12);
  assert.equal(m.builds.status['deleted:landed'], 1);
  assert.deepEqual(m.landedIds, ['complete-b', 'landed-a']);
  // one id lost or renamed = another hash, the same rows in another order = the same hash
  assert.notEqual(R.manifestOf(rows.slice(1), { at }).builds.idsSha256, m.builds.idsSha256);
  assert.equal(R.manifestOf([...rows].reverse(), { at }).builds.idsSha256, m.builds.idsSha256);
});

await t('the committed pre-migration export: at least the 181 plans, every build, counts that add up', () => {
  const m = JSON.parse(readFileSync(join(ROOT, '_claude/builds/one-store-pre-migration.json'), 'utf8'));
  assert.equal(m.$axf, 'one-store-export@1');
  assert.ok(m.plans.count >= 181, `plans: ${m.plans.count}`);
  assert.ok(m.builds.count >= 1158, `builds: ${m.builds.count}`);
  assert.equal(Object.values(m.builds.status).reduce((a, b) => a + b, 0), m.builds.count);
  assert.equal(Object.entries(m.builds.status).filter(([k]) => k.startsWith('deleted:')).reduce((a, [, v]) => a + v, 0), m.builds.deleted);
  assert.equal(m.landedIds.length, m.builds.landed);
  assert.ok(m.builds.landed <= (m.builds.status.landed ?? 0) + (m.builds.status.complete ?? 0));
  assert.match(m.plans.idsSha256, /^[0-9a-f]{64}$/); assert.match(m.builds.idsSha256, /^[0-9a-f]{64}$/);
});

// ------------------------------------------------------------------ landed means merged
await t('a landed build: landed / complete, not deleted, with a PR and a merge time', () => {
  const is = (id) => R.isLanded(rows.find((r) => r.id === id));
  assert.equal(is('landed-a'), true); assert.equal(is('complete-b'), true);
  assert.equal(is('complete-no-merge'), false); assert.equal(is('landed-no-pr'), false); assert.equal(is('landed-deleted'), false);
  for (const id of ['pending-c', 'queued-d', 'building-e', 'built-f', 'failed-g', 'archived-h', 'landing-i', 'plan-1']) assert.equal(is(id), false, id);
  // the PR and the merge time on the lander's record count too; a PR number 0 or '' does not
  assert.equal(R.isLanded({ type: 'build', id: 'x', status: 'landed', doc: { landed: { pr: 5, mergedAt: at } } }), true);
  assert.equal(R.isLanded({ type: 'build', id: 'x', status: 'landed', doc: { pr: '  ', mergedAt: at } }), false);
});

// ------------------------------------------------------------------ the reset, as a plan
await t('status moves along one lifecycle, and the four plans start at its first status', () => {
  assert.deepEqual(R.LIFECYCLE, ['plan', 'pending', 'queued', 'building', 'built', 'landed']);
  const p = R.planReset(rows, { now: at });
  for (const r of p.add.filter((x) => x.type === 'plan')) { assert.equal(r.status, R.LIFECYCLE[0]); assert.equal(r.doc.status, 'plan'); assert.equal(r.doc.kind, 'plan'); }
});

await t('everything that exists goes to `old`, count unchanged per type and status', () => {
  const p = R.planReset(rows, { now: at });
  assert.deepEqual(p.problems, []);
  assert.equal(p.tag.length, rows.length);
  const old = p.rows.filter((r) => r.profile === 'old');
  assert.equal(old.length, rows.length);
  assert.deepEqual(p.after.profiles.old.status, p.before.profiles['(none)'].status);
  assert.equal(p.after.profiles.old.plans, 3); assert.equal(p.after.profiles.old.builds, 12);
  for (const r of rows) assert.deepEqual(old.find((x) => x.type === r.type && x.id === r.id).doc, r.doc);
  assert.equal(rows.every((r) => r.profile === ''), true, 'the input is not edited');
});

await t('`fresh` holds only the landed builds and the four plans, and becomes the active profile', () => {
  const p = R.planReset(rows, { now: at });
  const fresh = p.rows.filter((r) => r.profile === 'fresh');
  assert.deepEqual(fresh.filter((r) => r.type === 'build').map((r) => r.id).sort(), ['complete-b', 'landed-a']);
  assert.deepEqual(fresh.filter((r) => r.type === 'plan').map((r) => r.doc.title), ['Rip out the 7 MB status file', 'Clean up the leftover JSON data files', 'Plugin removal check (report only)', 'Plugin removal']);
  assert.equal(fresh.length, 6);
  assert.equal(fresh.every((r) => (r.type === 'build' ? R.isLanded(r) : true)), true);
  // a copied build is the whole record
  assert.deepEqual(fresh.find((r) => r.id === 'landed-a').doc, legacyStore.builds[0]);
  assert.equal(p.active, 'fresh');
  assert.deepEqual(p.profiles.map((x) => x.id), ['old', 'fresh']);
  assert.deepEqual(p.landed.sort(), ['complete-b', 'landed-a']);
});

await t("each of the four plans carries Brett's words in origin.said, marked verbatim", () => {
  assert.equal(R.FRESH_PLANS.length, 4);
  const p = R.planReset([], { now: at });
  assert.equal(p.add.length, 4);
  for (const r of p.add) {
    const src = R.FRESH_PLANS.find((x) => x.id === r.id);
    assert.equal(r.doc.origin.said, src.said); assert.ok(r.doc.origin.said.length > 40); assert.equal(r.doc.origin.verbatim, true);
    assert.match(r.doc.origin.at, /^2026-11-2\dT/); assert.match(r.id, /^[a-z0-9][a-z0-9-]{0,39}$/);
  }
  assert.match(p.add[0].doc.origin.said, /^The status change is only supposed to exist in the build store\./);
  assert.match(p.add[1].doc.origin.said, /Switch it over, not run both\.$/);
  assert.match(p.add[2].doc.origin.said, /I want to do that first\./);
  assert.match(p.add[3].doc.origin.said, /continue with delete/);
});

await t('running it again changes nothing; a build that lands in `old` later is not smuggled into a second copy', () => {
  const once = R.planReset(rows, { now: at });
  const twice = R.planReset(once.rows, { now: '2026-12-01T00:00:00.000Z', profiles: once.profiles });
  assert.deepEqual(twice.problems, []); assert.equal(twice.tag.length, 0); assert.equal(twice.add.length, 0);
  assert.deepEqual(twice.after, once.after); assert.deepEqual(twice.rows, once.rows);
  assert.equal(twice.profiles.find((x) => x.id === 'fresh').createdAt, at, 'the profile keeps its first record');
  // rows written under another profile name before the reset (the migration default) are tagged `old` as well
  const p = R.planReset(rows.map((r) => ({ ...r, profile: 'all' })), { now: at });
  assert.deepEqual(p.problems, []); assert.equal(p.tag.length, rows.length); assert.deepEqual(Object.keys(p.after.profiles).sort(), ['fresh', 'old']);
});

await t('a plan that would break the promise is reported, not applied', () => {
  // something that is not a landed build already sits in `fresh`
  const bad = R.planReset([...rows, { type: 'build', id: 'sneaked', status: 'queued', profile: 'fresh', doc: build('sneaked', 'queued') }], { now: at });
  assert.equal(bad.problems.length, 1); assert.match(bad.problems[0], /neither a landed build nor one of the four plans: sneaked/);
  const dup = R.planReset([...rows, rows[0]], { now: at });
  assert.ok(dup.problems.some((x) => /twice in one profile/.test(x)));
});

await t('builds a session is working on are named (the apply waits for them)', () => {
  const p = R.planReset(rows, { now: at });
  assert.deepEqual(p.running, ['building-e']);
});

// ------------------------------------------------------------------ the CLI on a test store
const dir = mkdtempSync(join(tmpdir(), 'one-store-'));
const file = join(dir, 'one-store.json');
const seed = (rs) => writeFileSync(file, JSON.stringify({ $axf: 'one-store@1', active: 'all', profiles: [{ id: 'all', name: 'All' }], rows: rs.map((r) => ({ ...r, profile: 'all' })) }));
const run = (...args) => { const r = spawnSync(process.execPath, [CLI, '--file', file, '--json', ...args], { encoding: 'utf8', env: { ...process.env, AXF_ONE_STORE_FILE: '' } }); let j = null; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* not JSON */ } return { code: r.status, j, out: r.stdout + r.stderr }; };
const stored = () => JSON.parse(readFileSync(file, 'utf8'));

await t('CLI: a dry run prints before and after and writes nothing', () => {
  seed(rows);
  const before = readFileSync(file, 'utf8');
  const r = run();
  assert.equal(r.code, 0, r.out); assert.equal(r.j.applied, false);
  assert.equal(r.j.before.profiles.all.total, 15); assert.equal(r.j.after.profiles.old.total, 15); assert.equal(r.j.after.profiles.fresh.total, 6);
  assert.equal(readFileSync(file, 'utf8'), before);
  const text = spawnSync(process.execPath, [CLI, '--file', file], { encoding: 'utf8' }).stdout;
  assert.match(text, /Before \(active profile: all\)/); assert.match(text, /After \(active profile: fresh\)/); assert.match(text, /Dry run: nothing written/);
});

await t('CLI: --apply is refused while a build is running, nothing written', () => {
  const before = readFileSync(file, 'utf8');
  const r = run('--apply');
  assert.equal(r.code, 1); assert.equal(r.j.error, 'builds_running'); assert.deepEqual(r.j.running, ['building-e']);
  assert.equal(readFileSync(file, 'utf8'), before);
});

await t('CLI: --apply tags, copies, adds the plans, switches, and reads the result back', () => {
  seed(rows.filter((r) => r.id !== 'building-e'));
  const r = run('--apply');
  assert.equal(r.code, 0, r.out); assert.equal(r.j.applied, true); assert.equal(r.j.tagged, 14); assert.equal(r.j.copied, 2); assert.equal(r.j.plansAdded, 4);
  const s = stored();
  assert.equal(s.active, 'fresh');
  assert.equal(s.rows.filter((x) => x.profile === 'old').length, 14);
  assert.equal(s.rows.filter((x) => x.profile === 'fresh').length, 6);
  assert.equal(s.rows.filter((x) => x.profile !== 'old' && x.profile !== 'fresh').length, 0);
  assert.deepEqual(s.profiles.map((x) => x.id).sort(), ['all', 'fresh', 'old']);
  const c = run('counts');
  assert.equal(c.j.active, 'fresh'); assert.deepEqual(c.j.counts.profiles.fresh.status, { complete: 1, landed: 1, plan: 4 });
});

await t('CLI: a second --apply is a no-op; --force applies over a running build', () => {
  const before = stored();
  const r = run('--apply');
  assert.equal(r.code, 0, r.out); assert.equal(r.j.tagged, 0); assert.equal(r.j.copied, 0); assert.equal(r.j.plansAdded, 0);
  assert.deepEqual(stored().rows, before.rows);
  seed(rows);
  const f = run('--apply', '--force');
  assert.equal(f.code, 0, f.out); assert.equal(stored().rows.find((x) => x.id === 'building-e').profile, 'old');
});

await t('CLI: export writes the count manifest', () => {
  seed(rows);
  const out = join(dir, 'export.json');
  const r = run('export', '--out', out);
  assert.equal(r.code, 0, r.out);
  const m = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(m.plans.count, 3); assert.equal(m.builds.count, 12); assert.equal(m.builds.idsSha256, R.manifestOf(rows).builds.idsSha256);
});

// @@SURFACES@@

console.log(`✓ one-store@1: ${n} checks`);
