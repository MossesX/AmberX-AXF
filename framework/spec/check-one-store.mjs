#!/usr/bin/env node
/* axf-check@1 {"id":"one-store","command":"node framework/spec/check-one-store.mjs","applies":["framework/cli/build-items.mjs","framework/cli/store-profile-reset.mjs","framework/cli/profiles.mjs","framework/core/build-pipeline.mjs","apps/console-web/plugins/\u002a/pipeline*.mjs","framework/spec/check-one-store.mjs"],"rules":[{"text":"Plans and builds are rows of one table; moving them there loses nothing (counts, ids, records).","pattern":"framework/cli/build-items.mjs"},{"text":"Everything that exists goes to profile old; the fresh store holds only landed builds and the four plans; the profile reset is a dry run first and idempotent.","pattern":"framework/cli/store-profile-reset.mjs"}],"generates":[]} */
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
  assert.equal(m.plans.ids.length, m.plans.count); assert.equal(new Set(m.builds.ids).size, m.builds.count);
  assert.equal(R.manifestOf([...m.plans.ids.map((id) => ({ type: 'plan', id })), ...m.builds.ids.map((id) => ({ type: 'build', id, status: '' }))]).builds.idsSha256, m.builds.idsSha256);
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
  for (const r of p.add.filter((x) => x.type === 'plan')) { assert.equal(r.status, R.LIFECYCLE[0]); assert.equal(r.doc.status, 'draft'); assert.equal(r.doc.kind, 'plan'); }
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
    assert.equal(r.origin.said, src.said); assert.ok(r.origin.said.length > 40); assert.equal(r.origin.verbatim, true);
    assert.ok(r.doc.body.startsWith(`## Brett said (verbatim)\n> ${src.said}\n`), 'the words open the body too');
    assert.equal(r.doc.origin, undefined, 'a plan-tree item carries only the fields Plan Studio keeps');
    assert.match(r.origin.at, /^2026-11-2\dT/); assert.match(r.id, /^[a-z0-9][a-z0-9-]{0,39}$/);
  }
  assert.match(p.add[0].origin.said, /^The status change is only supposed to exist in the build store\./);
  assert.match(p.add[1].origin.said, /Switch it over, not run both\.$/);
  assert.match(p.add[2].origin.said, /I want to do that first\./);
  assert.match(p.add[3].origin.said, /continue with delete/);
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

// ------------------------------------------------------------------ the one table itself (build-item@1)
// framework/cli/build-items.mjs is the table; its data-store calls go to a helper process, which this check replaces
// with one that keeps the records in a file (AXF_BUILD_ITEMS_CALL), so the real row code runs with no server.
const { existsSync } = await import('node:fs');
if (!existsSync(join(ROOT, 'framework/cli/build-items.mjs'))) {
  console.log('  (framework/cli/build-items.mjs is not in this checkout: the table checks run once it is)');
} else {
  const db = join(dir, 'table.json');
  const helper = join(dir, 'fake-call.mjs');
  writeFileSync(helper, `
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const db = ${JSON.stringify(db)};
let text = ''; for await (const c of process.stdin) text += c;
const req = JSON.parse(text);
const recs = existsSync(db) ? JSON.parse(readFileSync(db, 'utf8')) : {};
const tag = (d) => createHash('sha256').update(JSON.stringify(d)).digest('hex').slice(0, 16);
const item = (key) => (key in recs ? { key, etag: tag(recs[key]), data: recs[key] } : null);
let result;
if (req.op === 'snapshot') result = { items: Object.keys(recs).filter((k) => (req.prefixes ?? [req.prefix]).some((p) => k.startsWith(req.ns + '/' + p))).sort().map(item) };
else if (req.op === 'get') result = { items: (req.keys ?? []).map(item) };
else {
  const results = [];
  for (const o of req.ops ?? []) {
    const cur = item(o.key); let r;
    if (o.ifMatch && (!cur || cur.etag !== o.ifMatch)) r = { key: o.key, ok: false, code: cur ? 'conflict' : 'not_found', message: 'changed since it was read' };
    else if (o.create && cur) r = { key: o.key, ok: false, code: 'exists', message: 'exists already' };
    else if (o.op === 'delete') { delete recs[o.key]; r = { key: o.key, ok: true, etag: '' }; }
    else { recs[o.key] = o.data; r = { key: o.key, ok: true, etag: tag(o.data) }; }
    results.push(r); if (!r.ok && req.stop !== false) break;
  }
  writeFileSync(db, JSON.stringify(recs));
  result = { results };
}
process.stdout.write(JSON.stringify({ ok: true, result }) + '\\n');
`);
  const tableEnv = { AXF_BUILD_ITEMS_CALL: helper, AXF_BUILD_ITEMS_MODE: 'cutover', AXF_BUILD_ITEMS_CACHE: join(dir, 'cache'), AXF_ONE_STORE_FILE: '', AXF_BUILD_STORE_PROFILE: '', AXF_BUILDS_LIVE: '0', AXF_BUILD_ITEMS_PROJECT: '0', AXF_BUILDS_STORE: join(dir, 'older-store.json') };
  Object.assign(process.env, tableEnv);
  const items = await import('../cli/build-items.mjs');
  const P = await import('../core/build-pipeline.mjs');
  const table = () => JSON.parse(readFileSync(db, 'utf8'));
  const cli = (...args) => { const r = spawnSync(process.execPath, [CLI, '--source', 'table', '--json', ...args], { encoding: 'utf8', env: { ...process.env, ...tableEnv } }); let j = null; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* not JSON */ } return { code: r.status, j, out: r.stdout + r.stderr }; };
  // the stores before the one table, without the build a session is on
  const store0 = { ...legacyStore, builds: legacyStore.builds.filter((b) => b.id !== 'building-e') };
  const first = items.DEFAULT_PROFILE;

  await t('table: the migration copy holds every plan and build, field by field (no drift), under one profile', () => {
    items.syncRows(first, { store: store0, tree: legacyTree });
    const v = items.verify(first, { store: store0, tree: legacyTree });
    assert.deepEqual(v.drift, []); assert.equal(v.ok, true);
    assert.deepEqual(v.counts.table, { plans: 3, builds: store0.builds.length }); assert.deepEqual(v.counts.source, v.counts.table);
    const back = items.exportProfile(first);
    assert.deepEqual(back.store.builds, store0.builds); assert.deepEqual(back.tree.items, legacyTree.items);
    assert.equal(items.listProfiles({ counts: false }).active, first);
  });

  await t('table: a row moves along by status (plan → pending → queued → building → built → landed), never backwards', () => {
    assert.deepEqual([...P.STORE_FLOW], R.LIFECYCLE);
    assert.equal(P.storeStatusOf(null), 'plan');
    const seen = ['pending', 'queued', 'building', 'built', 'landed'].map((s) => P.storeStatusOf({ status: s }));
    assert.deepEqual(seen, ['pending', 'queued', 'building', 'built', 'landed']);
    assert.equal(P.storeStatusOf({ status: 'complete' }), 'landed');
    for (let i = 1; i < R.LIFECYCLE.length; i += 1) { assert.equal(P.storeMoveOk(R.LIFECYCLE[i - 1], R.LIFECYCLE[i]), true); assert.equal(P.storeMoveOk(R.LIFECYCLE[i], R.LIFECYCLE[i - 1]), false); }
    // a plan that is sent becomes the build on its own row: one row, a status move, not a copy
    const rowsNow = () => Object.values(table()).filter((r) => r.kind === 'plan' || r.kind === 'build');
    assert.equal(rowsNow().find((r) => r.id === 'plan-2').status, 'plan');
    const n0 = rowsNow().length;
    const send = (b, was) => { const { store, state } = items.readStore({ profile: first }); items.writeBuilds(state, { ...store, rev: store.rev + 1, builds: [...store.builds.filter((x) => x.id !== b.id), b] }, [{ id: b.id, before: was, after: b }]); };
    const sentAs = build('sent-j', 'pending', { planRef: 'plan-2' });
    send(sentAs, null);
    const one = () => rowsNow().filter((r) => r.plan?.item.id === 'plan-2' || r.build?.id === 'sent-j');
    assert.equal(rowsNow().length, n0, 'no second row'); assert.equal(one().length, 1); assert.equal(one()[0].status, 'pending'); assert.equal(one()[0].plan.item.id, 'plan-2');
    const landedAs = { ...sentAs, status: 'landed', ...merged };
    send(landedAs, sentAs);
    assert.equal(one().length, 1); assert.equal(one()[0].status, 'landed'); assert.deepEqual(one()[0].build, landedAs);
    // the row status follows the record on the next write
    const { store, state } = items.readStore({ profile: first });
    const before = store.builds.find((b) => b.id === 'queued-d'); const after = { ...before, status: 'building' };
    items.writeBuilds(state, { ...store, rev: store.rev + 1, builds: store.builds.map((b) => (b.id === after.id ? after : b)) }, [{ id: after.id, before, after }]);
    assert.equal(Object.values(table()).find((r) => r.buildId === 'queued-d').status, 'building');
    items.writeBuilds(items.readStore({ profile: first }).state, { ...store, rev: store.rev + 2 }, [{ id: before.id, before: after, after: before }]);
    assert.equal(Object.values(table()).find((r) => r.buildId === 'queued-d').status, 'queued');
  });

  let dry; let was0;
  await t('table: the reset as a dry run counts the live rows and writes nothing', () => {
    const was = readFileSync(db, 'utf8'); was0 = items.exportProfile(first);
    dry = cli();
    assert.equal(dry.code, 0, dry.out); assert.equal(dry.j.applied, false); assert.deepEqual(dry.j.problems, []);
    assert.equal(dry.j.before.profiles[first].plans, 3); assert.equal(dry.j.before.profiles[first].builds, store0.builds.length + 1);
    assert.deepEqual(dry.j.landed.sort(), ['complete-b', 'landed-a', 'sent-j']);
    assert.equal(readFileSync(db, 'utf8'), was);
  });

  await t('table: --apply moves every row to `old` (count unchanged), fills `fresh`, switches, and reads back what it planned', () => {
    const r = cli('--apply');
    assert.equal(r.code, 0, r.out); assert.equal(r.j.applied, true);
    assert.deepEqual(r.j.after, dry.j.after);
    assert.deepEqual(r.j.after.profiles.old, dry.j.before.profiles[first]);
    const reg = items.listProfiles();
    assert.equal(reg.active, 'fresh'); assert.deepEqual(reg.profiles.map((p) => p.id).sort(), ['fresh', 'old']);
    // nothing lost on the way: `old` still rebuilds both stores exactly
    const now = items.exportProfile('old');
    assert.deepEqual(now.store, was0.store); assert.deepEqual(now.tree, was0.tree); assert.deepEqual(now.counts, was0.counts);
    assert.deepEqual(items.verify('old', { store: was0.store, tree: was0.tree }).drift, []);
    assert.equal(Object.keys(table()).some((k) => k.includes(`/items/${first}/`)), false, 'no row left under the first profile');
  });

  await t('table: `fresh` holds only the landed builds and the four plans, each with what Brett said', () => {
    const rows1 = Object.values(table()).filter((r) => r.profile === 'fresh' && (r.kind === 'plan' || r.kind === 'build'));
    const builds = rows1.filter((r) => r.build);
    assert.deepEqual(builds.map((r) => r.build.id).sort(), ['complete-b', 'landed-a', 'sent-j']);
    assert.equal(builds.every((r) => r.status === 'landed' && !r.plan), true, 'a landed build is a build row, with no plan part');
    assert.deepEqual(builds.find((r) => r.id === 'landed-a').build, legacyStore.builds[0]);
    const plans = rows1.filter((r) => r.plan);
    assert.deepEqual(plans.map((r) => r.title).sort(), R.FRESH_PLANS.map((p) => p.title).sort());
    for (const r of plans) { const src = R.FRESH_PLANS.find((p) => p.id === r.id); assert.equal(r.status, 'plan'); assert.equal(r.kind, 'plan'); assert.equal(r.origin.said, src.said); assert.equal(r.origin.verbatim, true); assert.ok(r.plan.item.body.includes(src.said)); }
    assert.equal(rows1.length, 7);
    // what the readers get from the active profile now: Plan Studio the four plans, the orchestrator the landed builds
    const tree = items.readTree().tree; const store = items.readStore().store;
    assert.deepEqual(tree.items.map((i) => i.title), R.FRESH_PLANS.map((p) => p.title));
    assert.deepEqual(store.builds.map((b) => b.id).sort(), ['complete-b', 'landed-a', 'sent-j']);
    assert.equal(store.$axf, legacyStore.$axf, "the store's own fields came along");
    assert.equal(items.readStore({ profile: 'old' }).store.builds.length, store0.builds.length + 1);
  });

  await t('table: a second --apply changes nothing', () => {
    const was = table();
    const r = cli('--apply');
    assert.equal(r.code, 0, r.out); assert.equal(r.j.tagged, 0); assert.equal(r.j.copied, 0); assert.equal(r.j.plansAdded, 0);
    const now = table(); delete was[items.ACTIVE_KEY]; delete now[items.ACTIVE_KEY];
    assert.deepEqual(now, was);
  });

  await t('table: switching the profile switches what every reader sees, and back', () => {
    assert.equal(items.switchProfile('old', { by: 'check' }).changed, true);
    assert.equal(items.readStore().store.builds.length, store0.builds.length + 1); assert.equal(items.readTree().tree.items.length, legacyTree.items.length);
    assert.equal(cli('counts').j.active, 'old');
    assert.equal(items.switchProfile('Fresh', { by: 'check' }).active, 'fresh', 'by name too');
    assert.equal(items.readStore().store.builds.length, 3);
    assert.throws(() => items.switchProfile('nope'), /no build store profile/);
    // one process may read another profile without changing the saved pick
    assert.equal(items.activeProfile({ AXF_BUILD_STORE_PROFILE: 'old' }), 'old'); assert.equal(items.activeProfile({}), 'fresh');
  });

  // CLI, REST and MCP: one function (profiles.mjs storeAct) behind all three, so a switch made on one is what the others read
  const profilesCli = join(ROOT, 'framework/cli/profiles.mjs');
  const orch = join(ROOT, 'apps/console-web/plugins/build-orchestrator'); // axf-plugin:build-orchestrator
  if (!readFileSync(profilesCli, 'utf8').includes('storeAct') || !existsSync(join(orch, 'plugin.json'))) {
    console.log('  (the build store profile commands are not in this checkout: the switch checks run once they are)');
  } else {
    const store = (...args) => { const r = spawnSync(process.execPath, [profilesCli, 'store', ...args, '--json'], { encoding: 'utf8', env: { ...process.env, ...tableEnv } }); let j = null; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* not JSON */ } return { code: r.status, j, out: r.stdout + r.stderr }; };
    const py = readFileSync(join(orch, 'server/__init__.py'), 'utf8');
    const commands = JSON.parse(readFileSync(join(orch, 'plugin.json'), 'utf8'));
    const cmds = []; (function walk(v) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (typeof v.id === 'string' && typeof v.route === 'string') cmds.push(v); Object.values(v).forEach(walk); } })(commands);
    // what the REST handler runs for a route: the `_store_profiles("<sub>", …)` call in the function under its decorator
    const restSub = (method, path) => { const at = py.indexOf(`@router.${method}("${path}")`); if (at < 0) return ''; const body = py.slice(at + 8).split(/\n@router\.|\ndef _/)[0]; return (body.match(/_store_profiles\("(\w+)"/) ?? body.match(/args = \["(\w+)"/))?.[1] ?? ''; };

    await t('switch: REST and MCP are the CLI command (same sub-command, same JSON)', () => {
      assert.equal(restSub('get', '/store-profiles'), 'list'); assert.equal(restSub('get', '/store-profiles/active'), 'active');
      assert.equal(restSub('post', '/store-profiles/active'), 'switch'); assert.equal(restSub('post', '/store-profiles'), 'create');
      assert.match(py, /"store", \*args, "--json"/, 'the REST handlers run profiles.mjs store … --json');
      const route = (id) => cmds.find((c) => c.id === id)?.route;
      assert.equal(route('store-profile-list'), 'GET /store-profiles'); assert.equal(route('store-profile-switch'), 'POST /store-profiles/active');
      assert.equal(route('store-profile-active'), 'GET /store-profiles/active');
      const web = readFileSync(join(orch, 'web/StoreProfiles.tsx'), 'utf8');
      assert.match(web, /view:builds\/tab:store-profiles/); assert.match(web, /'store-profiles\/active', \{ profile \}/, 'the voice action posts the same route');
    });

    await t('switch: made by the CLI command (what REST and MCP run), read the same by every reader', () => {
      const sw = store('switch', 'old', '--by', 'console');      // the exact call POST /store-profiles/active makes
      assert.equal(sw.code, 0, sw.out); assert.equal(sw.j.active, 'old'); assert.equal(sw.j.from, 'fresh'); assert.equal(sw.j.changed, true);
      const list = store('list').j; const active = store('active').j;   // GET /store-profiles, GET /store-profiles/active
      assert.equal(list.active, 'old'); assert.equal(active.active, 'old'); assert.equal(list.profiles.find((p) => p.active).id, 'old');
      assert.equal(items.listProfiles({ counts: false }).active, 'old');
      const mine = cli('counts').j;
      assert.equal(mine.active, 'old');
      for (const p of list.profiles) { assert.equal(p.plans, mine.counts.profiles[p.id].plans, `${p.id} plans`); assert.equal(p.builds, mine.counts.profiles[p.id].builds, `${p.id} builds`); }
      assert.equal(active.profile.builds, store0.builds.length + 1); assert.equal(items.readStore().store.builds.length, active.profile.builds);
      // and back, by name, the way the voice phrase sends it ("switch build store to Fresh")
      const back = store('switch', 'Fresh', '--by', 'console');
      assert.equal(back.j.active, 'fresh'); assert.equal(store('active').j.profile.plans, 4); assert.equal(store('active').j.profile.builds, 3);
      assert.equal(cli('counts').j.active, 'fresh'); assert.equal(items.readTree().tree.items.length, 4);
      assert.equal(store('switch', 'fresh').j.changed, false);
      const no = store('switch', 'nope'); assert.notEqual(no.code, 0); assert.equal(store('active').j.active, 'fresh', 'a refused switch changes nothing');
    });
  }
}

if (live) {
  // the live stores against the export taken before the migration: every plan and every build of that day is still
  // there, in whichever profile holds it now (`old` after the reset)
  const m = JSON.parse(readFileSync(join(ROOT, '_claude/builds/one-store-pre-migration.json'), 'utf8'));
  const r = spawnSync(process.execPath, [CLI, 'export', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  await t('live: no plan and no build of the pre-migration export is missing', () => {
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const now = JSON.parse(r.stdout.trim().split('\n').pop());
    const lostPlans = m.plans.ids.filter((id) => !now.plans.ids.includes(id)); const lostBuilds = m.builds.ids.filter((id) => !now.builds.ids.includes(id));
    console.log(`  live (${now.source}): ${new Set(now.plans.ids).size} plans, ${new Set(now.builds.ids).size} builds · export of ${m.at}: ${m.plans.count} plans, ${m.builds.count} builds`);
    assert.deepEqual(lostBuilds, [], `${lostBuilds.length} build(s) lost`);
    // a plan can leave the tree for good reasons (Brett deletes it); it must then be in the tree's trash, which this check cannot see: report it
    if (lostPlans.length) console.log(`  plans no longer in the tree (deleted since): ${lostPlans.join(', ')}`);
    assert.ok(new Set(now.plans.ids).size >= 181, 'at least the 181 plans');
  });
}

console.log(`✓ one-store@1: ${n} checks`);
