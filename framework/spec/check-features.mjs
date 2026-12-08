#!/usr/bin/env node
/**
 * features@1 (framework/spec/FEATURES.md): the features table and its one-time import.
 *
 *   - the row shape: every column present, unknown fields kept, `set` validation
 *   - the import loses nothing: the repo's own framework/catalog/status.json, tracker.json and every Shipped features
 *     manifest (_claude/builds/shipped/) are planned into rows, and the status map, the tracker and each manifest are
 *     rebuilt from those rows and compared with the files (while those files exist: a later step removes them)
 *   - two copies that disagree: the first copy's value is the row's, the other entry is kept, the difference is listed
 *   - a row that loses a source field is caught by the verify
 *   - the CLI against a scratch folder: import (report only / --apply / again / --force), list, get, set, summary
 *   - no direct JSON write in the CLI or the core (no-json-data@1): rows go through framework/core/data-files.mjs
 *
 *   node framework/spec/check-features.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from '../core/features.mjs';
import { NAMESPACES } from '../core/data-store.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = join(ROOT, 'framework/cli/features.mjs');
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
let n = 0;
const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const NOW = '2026-12-08T12:00:00.000Z';

await t('row shape: columns first, unknown fields kept, bad values read as defaults', () => {
  const r = F.norm({ id: 'x.one', title: 'One', status: 'nope', wave: '2', pr: 'x', mine: { a: 1 } });
  assert.deepEqual(Object.keys(r).slice(0, F.COLUMNS.length), F.COLUMNS);
  assert.equal(r.$axf, 'features@1'); assert.equal(r.status, 'planned'); assert.equal(r.kind, 'manual'); assert.equal(r.source, 'manual');
  assert.equal(r.wave, 2); assert.equal(r.pr, 0); assert.deepEqual(r.mine, { a: 1 });
  assert.equal(F.norm({ title: 'no id' }), null); assert.equal(F.norm(null), null); assert.equal(F.norm({ id: '../x' }), null);
  assert.equal(F.norm({ title: 'T' }, 'from-file').id, 'from-file');
  assert.equal(F.keyOf('f.pure'), 'features/f.pure.json');
  assert.throws(() => F.keyOf('a/b'), { code: 'invalid_id' });
  for (const c of ['id', 'title', 'status', 'kind', 'area', 'category', 'module', 'plugin', 'app', 'wave', 'build', 'branch', 'pr', 'source', 'shippedAt', 'createdAt', 'updatedAt', 'updatedBy']) assert.ok(F.COLUMNS.includes(c), c);
});

await t('set: creates with a title, changes fields, keeps the rest, refuses what it does not know', () => {
  assert.throws(() => F.applySet(null, 'x.new', { status: 'built' }), { code: 'missing_title' });
  const a = F.applySet(null, 'x.new', { title: 'New', status: 'partial', wave: '3' }, { by: 'me', now: NOW });
  assert.deepEqual([a.title, a.status, a.kind, a.source, a.wave, a.createdAt, a.updatedAt, a.updatedBy], ['New', 'partial', 'manual', 'manual', 3, NOW, NOW, 'me']);
  const b = F.applySet({ ...a, mine: 1 }, 'x.new', { status: 'built', notes: 'done' }, { by: 'you', now: '2026-12-09T00:00:00.000Z' });
  assert.deepEqual([b.title, b.status, b.notes, b.mine, b.createdAt, b.updatedAt, b.updatedBy], ['New', 'built', 'done', 1, NOW, '2026-12-09T00:00:00.000Z', 'you']);
  assert.throws(() => F.applySet(a, 'x.new', { status: 'done' }), { code: 'invalid_status' });
  assert.throws(() => F.applySet(a, 'x.new', { kind: 'thing' }), { code: 'invalid_kind' });
  assert.throws(() => F.applySet(a, 'x.new', { id: 'other' }), { code: 'invalid_field' });
  assert.throws(() => F.applySet(a, 'x.new', { catalog: {} }), { code: 'invalid_field' });
  assert.throws(() => F.applySet(a, 'bad id', { title: 'x' }), { code: 'invalid_id' });
});

await t('filter, sort, counts', () => {
  const rows = [
    F.norm({ id: 'b', title: 'Bee', kind: 'shipped', status: 'shipped', shippedAt: '2026-11-01T00:00:00Z', plugin: 'gate' }),
    F.norm({ id: 'c', title: 'Sea', kind: 'shipped', status: 'shipped', shippedAt: '2026-12-01T00:00:00Z' }),
    F.norm({ id: 'k.two', title: 'Two', kind: 'catalog', status: 'built', order: 1, area: 'kernel' }),
    F.norm({ id: 'k.one', title: 'One', kind: 'catalog', status: 'partial', order: 0, area: 'kernel', notes: 'needs the Gate' }),
    F.norm({ id: 'a', title: 'Hand', status: 'planned' }),
  ];
  assert.deepEqual(F.sortRows(rows).map((r) => r.id), ['k.one', 'k.two', 'c', 'b', 'a']);
  assert.deepEqual(F.filterRows(rows, { status: 'shipped' }).map((r) => r.id), ['b', 'c']);
  assert.deepEqual(F.filterRows(rows, { search: 'gate' }).map((r) => r.id), ['b', 'k.one']);
  assert.deepEqual(F.filterRows(rows, { kind: 'catalog', status: 'built' }).map((r) => r.id), ['k.two']);
  assert.deepEqual(F.countRows(rows), { total: 5, status: { shipped: 2, built: 1, partial: 1, planned: 1 }, kind: { shipped: 2, catalog: 2, manual: 1 } });
  assert.deepEqual(F.summaryOf(rows), { kernel: { built: 1, partial: 1, placeholder: 0, planned: 0, total: 2, coverage: 50 } });
});

// ── the real sources (while they exist: step s21 of the build removes the tracker and the manifests' writer) ──
const statusFile = join(ROOT, 'framework/catalog/status.json');
const trackerFile = join(ROOT, 'tracker.json');
const shippedDir = join(ROOT, '_claude/builds/shipped');
const real = {
  status: existsSync(statusFile) ? json(statusFile) : null,
  tracker: existsSync(trackerFile) ? json(trackerFile) : null,
  manifests: existsSync(shippedDir) ? readdirSync(shippedDir).filter((f) => f.endsWith('.json')).sort().map((f) => json(join(shippedDir, f))) : [],
};
let realNote = 'no source files left in the repo';
await t('the import of the repo\'s status map, tracker and Shipped features manifests loses nothing', () => {
  if (!real.status && !real.tracker && !real.manifests.length) return;
  const sources = { copies: [{ from: 'repo', ...(real.status ? { status: real.status } : {}), ...(real.tracker ? { tracker: real.tracker } : {}) }], manifests: real.manifests };
  const plan = F.planImport(sources, { now: NOW });
  assert.deepEqual(plan.clashes, [], 'a build and a catalog feature share an id');
  assert.deepEqual(plan.skipped, [], 'a source entry was skipped');
  assert.deepEqual(plan.conflicts, []);
  // what a store gives back: each row through JSON and the normaliser
  const rows = plan.rows.map((r) => F.norm(JSON.parse(JSON.stringify(r)), r.id));
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  for (const r of rows) assert.ok(F.validId(r.id) && F.STATUSES.includes(r.status) && r.title, r.id);
  const v = F.verifyImport(rows, sources);
  assert.deepEqual(v.lost, []);
  if (real.status) {
    const back = F.exportStatus(rows, 'repo');
    assert.deepEqual(back, real.status);
    assert.deepEqual(Object.keys(back), Object.keys(real.status), 'entry order');
    for (const [id, e] of Object.entries(real.status)) {
      const r = rows.find((x) => x.id === id);
      assert.equal(r.status, e.status, id); assert.equal(r.wave, e.wave ?? r.wave, id); assert.equal(r.module, e.module ?? r.module, id);
      assert.equal(r.notes, e.notes ?? e.note ?? r.notes, id);
    }
  }
  if (real.tracker) {
    assert.deepEqual(F.exportTracker(rows, 'repo'), real.tracker);
    assert.deepEqual(F.summaryOf(rows), real.tracker.summary, 'the per-area summary, from the rows');
    for (const it of real.tracker.items) {
      const r = rows.find((x) => x.id === it.id);
      assert.deepEqual([r.title, r.area, r.category, r.tag, r.parent, r.kind], [it.title, it.tab, it.group, it.tag, it.parent ?? '', 'catalog'], it.id);
    }
  }
  for (const m of real.manifests) {
    const r = rows.find((x) => x.id === m.build.id);
    assert.deepEqual(r.shipped, m, m.build.id);
    assert.deepEqual([r.kind, r.status, r.source, r.build, r.title, r.category, r.branch, r.pr], ['shipped', 'shipped', 'shipped-manifest', m.build.id, m.build.title || m.build.id, m.build.category, m.branch, m.pr?.number || 0], m.build.id);
  }
  const ids = new Set([...Object.keys(real.status || {}), ...(real.tracker?.items || []).map((i) => i.id), ...real.manifests.map((m) => m.build.id)]);
  assert.equal(rows.length, ids.size, 'one row per feature');
  realNote = `${Object.keys(real.status || {}).length} status entries, ${(real.tracker?.items || []).length} tracker items, ${real.manifests.length} manifests → ${rows.length} rows`;
});

const A = { 'k.one': { status: 'built', wave: 1, module: 'axf-kernel' }, 'k.two': { status: 'placeholder', wave: 2, module: 'axf-ui' }, 'k.hub': { status: 'planned', wave: 3, note: 'hub only' } };
const B = { 'k.one': { status: 'built', wave: 1, module: 'axf-kernel', notes: 'repo knows why' }, 'k.two': { status: 'partial', wave: 2, module: 'axf-ui' }, 'k.repo': { status: 'built', wave: 1, custom: [1, 2] } };
const trackerOf = (status, at) => {
  const items = Object.entries(status).map(([id, s]) => ({ id, tab: 'kernel', group: 'g', title: `T ${id}`, tag: 'lock', status: s.status, wave: s.wave, module: s.module ?? null, notes: s.notes ?? '' }));
  return { $axf: 'tracker@1', frameworkVersion: '0.2.0', generatedAt: at, summary: F.summaryOf(items), items };
};
const manifest = (id, extra = {}) => ({ $axf: 'shipped-manifest@1', version: 1, id: `sm-${id}`, rev: 2, source: 'orchestrator', shippedAt: '2026-12-01T00:00:00Z', build: { id, title: `Build ${id}`, category: 'Plugin' }, branch: `claude/${id}`, pr: { repo: 'amberx-axf', number: 77, url: '' },
  areas: [{ kind: 'docs', id: 'docs', files: ['a.md'] }, { kind: 'plugin', id: 'gate', files: ['a', 'b', 'c'] }, { kind: 'app', id: 'console-web', files: ['x'] }], said: { text: 'verbatim words', verbatim: true }, steps: [{ id: 's1', done: true }], ...extra });
const two = { copies: [{ from: 'hub', status: A, tracker: trackerOf(A, '2026-12-08T00:00:00.000Z') }, { from: 'repo', status: B, tracker: trackerOf(B, '2026-12-06T00:00:00.000Z') }], manifests: [manifest('some-build'), manifest('other-build', { odd: { nested: true } })] };

await t('two copies that disagree: the first wins, the other is kept, the difference is listed', () => {
  const plan = F.planImport(two, { now: NOW });
  const row = (id) => plan.rows.find((r) => r.id === id);
  assert.deepEqual(plan.rows.map((r) => r.id).sort(), ['k.hub', 'k.one', 'k.repo', 'k.two', 'other-build', 'some-build']);
  assert.equal(row('k.two').status, 'placeholder');
  assert.ok(plan.conflicts.some((c) => c.id === 'k.two' && c.field === 'status' && c.kept === 'placeholder' && c.from === 'hub' && c.other === 'partial' && c.otherFrom === 'repo'));
  assert.equal(row('k.one').notes, 'repo knows why', 'a later copy fills what the first lacks');
  assert.equal(row('k.hub').notes, 'hub only'); assert.equal(row('k.repo').status, 'built');
  assert.deepEqual(row('k.repo').catalog.copies[0].status, B['k.repo']);
  assert.deepEqual(row('k.two').catalog.copies.map((c) => c.from), ['hub', 'repo']);
  assert.deepEqual([row('some-build').plugin, row('some-build').app, row('some-build').area, row('some-build').pr, row('some-build').shippedAt], ['gate', 'console-web', 'plugin', 77, '2026-12-01T00:00:00Z']);
  const v = F.verifyImport(plan.rows, two);
  assert.deepEqual(v.lost, []); assert.equal(v.checked, 3 + 3 + 1 + 3 + 3 + 1 + 2);
  assert.deepEqual(F.exportStatus(plan.rows, 'hub'), A); assert.deepEqual(F.exportStatus(plan.rows, 'repo'), B);
  assert.deepEqual(F.exportTracker(plan.rows, 'hub'), two.copies[0].tracker); assert.deepEqual(F.exportTracker(plan.rows, 'repo'), two.copies[1].tracker);
});

await t('a lost field, entry or manifest is caught', () => {
  const plan = F.planImport(two, { now: NOW });
  const clone = () => JSON.parse(JSON.stringify(plan.rows));
  let rows = clone(); delete rows.find((r) => r.id === 'k.repo').catalog.copies[0].status.custom;
  assert.ok(F.verifyImport(rows, two).lost.some((l) => /repo status "k\.repo"/.test(l.what)));
  rows = clone(); rows.find((r) => r.id === 'k.two').catalog.copies.pop();
  assert.ok(F.verifyImport(rows, two).lost.some((l) => /repo (status|tracker) "k\.two"/.test(l.what)));
  rows = clone(); delete rows.find((r) => r.id === 'other-build').shipped.odd;
  assert.deepEqual(F.verifyImport(rows, two).lost.map((l) => l.what), ['manifest "other-build"']);
  rows = clone().filter((r) => r.id !== 'k.hub');
  assert.equal(F.verifyImport(rows, two).lost.filter((l) => l.why === 'no row').length, 2);
  const bad = JSON.parse(JSON.stringify(two)); bad.copies[0].tracker.summary.kernel.built = 99;
  assert.ok(F.verifyImport(plan.rows, bad).lost.some((l) => /summary/.test(l.what)));
});

await t('a build with a catalog feature\'s id is a clash; a broken entry is skipped and named', () => {
  const plan = F.planImport({ copies: [{ from: 'repo', status: { 'k.one': { status: 'built' }, 'bad id': { status: 'built' } } }], manifests: [manifest('k.one'), { id: 'sm-x' }] }, { now: NOW });
  assert.deepEqual(plan.clashes, ['k.one']);
  assert.equal(plan.skipped.length, 2);
  assert.equal(plan.rows.find((r) => r.id === 'k.one').kind, 'catalog');
});

// ── the CLI against a scratch folder ──
const dir = mkdtempSync(join(tmpdir(), 'check-features-'));
const rowsDir = join(dir, 'rows'); const src = join(dir, 'src');
mkdirSync(join(src, 'shipped'), { recursive: true });
writeFileSync(join(src, 'status.json'), JSON.stringify(A));
writeFileSync(join(src, 'tracker.json'), JSON.stringify(trackerOf(A, '2026-12-08T00:00:00.000Z')));
for (const m of two.manifests) writeFileSync(join(src, 'shipped', `${m.build.id}.json`), JSON.stringify(m));
const env = { ...process.env, AXF_FEATURES_DIR: rowsDir, AXF_DATA_URL: 'off', AXF_ACTOR: '' };
const run = (...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() }; };
const GIVEN = ['--status', join(src, 'status.json'), '--tracker', join(src, 'tracker.json'), '--shipped', join(src, 'shipped')];
try {
  await t('cli import: a report writes nothing, --apply writes one row per feature and verifies', () => {
    let r = run('import', ...GIVEN, '--json');
    assert.equal(r.code, 0, r.err); assert.deepEqual([r.json.applied, r.json.planned, r.json.created, r.json.kept], [false, 5, 5, 0]);
    assert.equal(existsSync(rowsDir), false);
    assert.equal(run('import', '--verify', ...GIVEN).code, 1, 'an empty table holds nothing');
    r = run('import', '--apply', ...GIVEN, '--json');
    assert.equal(r.code, 0, r.err); assert.deepEqual([r.json.applied, r.json.created, r.json.verify.ok, r.json.verify.lost.length], [true, 5, true, 0]);
    assert.deepEqual(readdirSync(rowsDir).sort(), ['k.hub.json', 'k.one.json', 'k.two.json', 'other-build.json', 'some-build.json']);
    assert.equal(json(join(rowsDir, 'k.one.json')).$axf, 'features@1');
    r = run('import', '--verify', ...GIVEN); assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /nothing lost/);
  });
  await t('cli list / get / summary', () => {
    let r = run('list', '--json'); assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.json.rows.map((x) => x.id), ['k.one', 'k.two', 'k.hub', 'other-build', 'some-build']);
    assert.equal(r.json.rows[0].catalog, undefined, 'a list leaves the imported originals out');
    assert.ok(run('list', '--json', '--full').json.rows[0].catalog);
    assert.deepEqual(run('list', '--status', 'shipped', '--json').json.rows.map((x) => x.id), ['other-build', 'some-build']);
    assert.deepEqual(run('list', '--search', 'axf-ui', '--json').json.rows.map((x) => x.id), ['k.two']);
    assert.equal(run('list', '--status', 'nope').code, 2);
    r = run('get', 'some-build', '--json'); assert.equal(r.code, 0); assert.deepEqual(r.json.row.shipped, two.manifests[0]);
    assert.equal(run('get', 'missing').code, 1);
    r = run('summary', '--json'); assert.deepEqual([r.json.total, r.json.status.shipped, r.json.areas.kernel.total], [5, 2, 3]);
  });
  await t('cli set: changes a row, adds one, refuses a bad field; a second import leaves edits alone', () => {
    let r = run('set', 'k.two', '--status', 'built', '--notes', 'finished', '--by', 'check', '--json');
    assert.equal(r.code, 0, r.err); assert.deepEqual([r.json.created, r.json.row.status, r.json.row.notes, r.json.row.updatedBy], [false, 'built', 'finished', 'check']);
    const stored = json(join(rowsDir, 'k.two.json'));
    assert.deepEqual(stored.catalog.copies[0].status, A['k.two'], 'the imported original stays on the row');
    r = run('set', 'x.hand', '--title', 'By hand', '--status', 'partial', '--plugin', 'gate', '--json');
    assert.deepEqual([r.code, r.json.created, r.json.row.kind, r.json.row.source], [0, true, 'manual', 'manual']);
    assert.equal(run('set', 'x.other', '--status', 'built').code, 2, 'a new row needs a title');
    assert.equal(run('set', 'k.two', '--status', 'done').code, 2);
    assert.equal(run('set', 'k.two', '--colour', 'red').code, 2);
    assert.equal(run('set', 'k.two').code, 2);
    r = run('import', '--apply', ...GIVEN, '--json');
    assert.deepEqual([r.code, r.json.created, r.json.kept, r.json.rewritten, r.json.verify.ok], [0, 0, 5, 0, true]);
    assert.equal(json(join(rowsDir, 'k.two.json')).status, 'built');
    const before = json(join(rowsDir, 'k.one.json')).createdAt;
    r = run('import', '--apply', '--force', ...GIVEN, '--json');
    assert.deepEqual([r.code, r.json.created, r.json.kept, r.json.rewritten], [0, 0, 0, 5]);
    assert.equal(json(join(rowsDir, 'k.two.json')).status, 'placeholder', '--force rewrites from the sources');
    assert.equal(json(join(rowsDir, 'k.one.json')).createdAt, before);
    assert.ok(existsSync(join(rowsDir, 'x.hand.json')), 'a row the sources do not know is never touched');
    assert.equal(run('nope').code, 2);
  });
} finally { rmSync(dir, { recursive: true, force: true }); }

await t('no direct JSON write: rows go through the data layer', async () => {
  const { scan } = await import('./check-json-data-writes.mjs').catch(() => ({ scan: null }));
  for (const f of ['framework/cli/features.mjs', 'framework/core/features.mjs']) {
    const text = readFileSync(join(ROOT, f), 'utf8');
    assert.doesNotMatch(text, /\b(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|renameSync|rmSync|unlinkSync)\b/, f);
    if (scan) assert.deepEqual(scan(text, f), [], f);
  }
  assert.doesNotMatch(readFileSync(join(ROOT, 'framework/core/features.mjs'), 'utf8'), /from 'node:/, 'the core is IO-free');
  // once the namespace is registered (data-store@1 NAMESPACES + data-store-paths.json), the rows' folder maps to its keys
  if (NAMESPACES.features) {
    const DF = await import('../core/data-files.mjs');
    const projects = mkdtempSync(join(tmpdir(), 'check-features-projects-'));
    try { assert.equal(DF.keyFor(join(projects, 'amberx-axf/_data/features/f.pure.json'), { ...process.env, AXHUB_PROJECTS_DIR: projects, AXF_ROOT: join(projects, 'repo') }), 'features/f.pure.json'); }
    finally { rmSync(projects, { recursive: true, force: true }); }
  }
});

execFileSync(process.execPath, ['--check', CLI]);
console.log(`features: ${n} checks passed (${realNote}${NAMESPACES.features ? '' : '; namespace `features` not registered here yet: key mapping not checked'})`);
