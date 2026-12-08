// node --test apps/console-web/plugins/plan-studio-2/selection.test.mjs
// Plan Studio 2.0 selection → one build: the pure core (selection.mjs) and the CLI (selection-build.mjs) on scratch folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as S from './selection.mjs';

const it = (id, parent, order, title, extra = {}) => ({ id, parent, order, title, kind: extra.kind ?? 'step', body: '', done: false, links: [], ...extra });
const TREE = {
  $axf: 'plan-tree@1', rev: 1, trash: [],
  items: [
    it('launch', null, 0, 'Launch', { kind: 'plan' }),
    it('web', 'launch', 0, 'Website', { kind: 'section', body: 'The public site.' }),
    it('hero', 'web', 0, 'Hero banner', { body: 'Big picture, one line.' }),
    it('hero-copy', 'hero', 0, 'Write the copy'),
    it('hero-img', 'hero-copy', 0, 'Pick the image', { done: true }),
    it('pricing', 'web', 1, 'Pricing page'),
    it('ops', 'launch', 1, 'Ops', { kind: 'section' }),
    it('deploy', 'ops', 0, 'Deploy', { minutes: 20, model: 'Opus' }),
    it('other', null, 1, 'Other plan', { kind: 'plan' }),
    it('other-step', 'other', 0, 'Elsewhere'),
  ],
};

test('a selected ancestor subsumes its selected descendants at any depth', () => {
  const sel = S.normalizeSelection(TREE, 'launch', ['hero-img', 'deploy', 'web', 'hero-copy']);
  assert.equal(sel.whole, false);
  assert.deepEqual(sel.items, ['web', 'deploy']);
  assert.deepEqual(sel.subsumed.sort(), ['hero-copy', 'hero-img']);
  // the deepest only, no ancestor picked: kept as is
  assert.deepEqual(S.normalizeSelection(TREE, 'launch', ['hero-img']).items, ['hero-img']);
});

test('items come back in tree order, not pick order, without duplicates', () => {
  assert.deepEqual(S.normalizeSelection(TREE, 'launch', ['deploy', 'pricing', 'hero', 'deploy']).items, ['hero', 'pricing', 'deploy']);
});

test('the plan root, or an empty list with whole, is the whole plan', () => {
  const a = S.normalizeSelection(TREE, 'launch', ['deploy', 'launch']);
  assert.equal(a.whole, true); assert.deepEqual(a.items, ['launch']); assert.deepEqual(a.subsumed, ['deploy']);
  const b = S.normalizeSelection(TREE, 'launch', [], { whole: true });
  assert.equal(b.whole, true); assert.deepEqual(b.items, ['launch']);
  const c = S.normalizeSelection(TREE, 'launch', []);
  assert.equal(c.whole, false); assert.deepEqual(c.items, []);
});

test('unknown ids and ids of another plan are dropped', () => {
  const sel = S.normalizeSelection(TREE, 'launch', ['nope', 'other-step', 'pricing']);
  assert.deepEqual(sel.items, ['pricing']);
  assert.deepEqual(sel.dropped, ['nope', 'other-step']);
  assert.deepEqual(S.normalizeSelection(TREE, 'launch', ['nope']).items, []);
  assert.throws(() => S.normalizeSelection(TREE, 'missing', ['pricing']), (e) => e instanceof S.SelectionError && e.field === 'plan');
});

test('title defaults: the plan title for the whole plan, else plan: first (+N more)', () => {
  assert.equal(S.composeBuild(TREE, 'launch', S.normalizeSelection(TREE, 'launch', [], { whole: true })).title, 'Launch');
  assert.equal(S.composeBuild(TREE, 'launch', ['pricing']).title, 'Launch: Pricing page');
  assert.equal(S.composeBuild(TREE, 'launch', ['deploy', 'hero', 'pricing']).title, 'Launch: Hero banner (+2 more)');
  assert.equal(S.composeBuild(TREE, 'launch', ['deploy'], { title: '  Ship it  ' }).title, 'Ship it');
});

test('the body lists each item with its path and its nested children as planning notes', () => {
  const b = S.composeBuild(TREE, 'launch', ['hero', 'deploy'], { said: 'build the hero and deploy' });
  assert.deepEqual(b.sources, [
    { planId: 'launch', itemId: 'hero', path: 'Launch › Website › Hero banner' },
    { planId: 'launch', itemId: 'deploy', path: 'Launch › Ops › Deploy' },
  ]);
  assert.match(b.body, /2 selected items of the Plan Studio 2\.0 plan "Launch" \(launch\)/);
  assert.match(b.body, /## 1\. Hero banner\nPath: Launch › Website › Hero banner/);
  assert.match(b.body, /Big picture, one line\./);
  assert.match(b.body, /Planning notes:\n- \[ \] Write the copy\n {2}- \[x\] Pick the image/);
  assert.match(b.body, /## 2\. Deploy\nPath: Launch › Ops › Deploy/);
  assert.ok(b.body.indexOf('Hero banner') < b.body.indexOf('## 2. Deploy'));
  assert.deepEqual(b.notes, ['Launch › Website › Hero banner › Write the copy', 'Launch › Website › Hero banner › Write the copy › Pick the image']);
  assert.equal(b.said, 'build the hero and deploy');
});

test('the whole plan body names it as the whole plan; an empty selection is refused', () => {
  const b = S.composeBuild(TREE, 'launch', ['launch']);
  assert.match(b.body, /the whole Plan Studio 2\.0 plan "Launch"/);
  assert.equal(b.sources.length, 1); assert.equal(b.sources[0].path, 'Launch');
  assert.ok(b.notes.includes('Launch › Ops › Deploy'));
  assert.throws(() => S.composeBuild(TREE, 'launch', ['nope']), (e) => e.field === 'items');
});

// ------------------------------------------------------------------ the CLI, end to end on scratch folders

const CLI = fileURLToPath(new URL('./selection-build.mjs', import.meta.url));
const TREE_CLI = fileURLToPath(new URL('./tree.mjs', import.meta.url));

test('selection-build: preview, create, the refusals and --force', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ps2-selection-'));
  try {
    const env = { ...process.env, AXF_PLAN_TREE_DIR: dir, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_PLAN_BUILDS_TTL: '0', AXF_BUILD_STORE_PROFILE: 'test-profile' };
    writeFileSync(join(dir, 'tree.json'), JSON.stringify(TREE));
    const run = (...a) => { const r = spawnSync(process.execPath, [CLI, ...a], { env, encoding: 'utf8', timeout: 60000 }); let j = null; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* below */ } return { code: r.status, j, err: r.stderr }; };

    let r = run('create', '--plan', 'launch', '--items', 'hero', '--json');
    assert.equal(r.code, 2); assert.equal(r.j.field, 'said');
    r = run('create', '--plan', 'launch', '--items', 'nope', '--said', 'x', '--json');
    assert.equal(r.code, 2); assert.equal(r.j.field, 'items');
    r = run('create', '--plan', 'missing', '--whole', '--said', 'x', '--json');
    assert.equal(r.code, 2); assert.equal(r.j.field, 'plan');
    r = run('create', '--plan', 'launch', '--said', 'x', '--json');
    assert.equal(r.code, 2); assert.equal(r.j.field, 'items');

    r = run('preview', '--plan', 'launch', '--items', 'deploy,hero,hero-copy', '--said', 'x', '--json');
    assert.equal(r.code, 0, r.err); assert.equal(r.j.title, 'Launch: Hero banner (+1 more)'); assert.deepEqual(r.j.subsumed, ['hero-copy']);

    const said = 'Build the hero banner and the deploy step, now.';
    r = run('create', '--plan', 'launch', '--items', 'hero,deploy', '--said', said, '--json');
    assert.equal(r.code, 0, `${r.err} ${JSON.stringify(r.j)}`);
    assert.equal(r.j.ok, true); assert.ok(r.j.buildId); assert.equal(r.j.sources.length, 2);
    const store = JSON.parse(readFileSync(join(dir, 'store.json'), 'utf8'));
    const b = (store.builds ?? []).find((x) => x.id === r.j.buildId);
    assert.ok(b, 'the build is in the store');
    assert.equal(b.status, 'pending'); assert.equal(b.flow, 'pipeline-2'); assert.deepEqual(b.steps, []);
    assert.equal(b.origin.said, said);
    assert.match(b.detail, /Path: Launch › Ops › Deploy/);
    const tree = JSON.parse(readFileSync(join(dir, 'tree.json'), 'utf8'));
    for (const id of ['hero', 'deploy']) assert.ok(tree.items.find((x) => x.id === id).links.some((l) => l.type === 'build' && l.ref.endsWith(`:${r.j.buildId}`)), `${id} carries the build`);
    assert.ok(!tree.items.find((x) => x.id === 'pricing').links.length);

    // a selection under a build that has not finished is refused, then built with --force
    r = run('create', '--plan', 'launch', '--items', 'hero-img', '--said', 'again', '--json');
    assert.equal(r.code, 2); assert.equal(r.j.field, 'items'); assert.match(r.j.error, /--force/);
    r = run('create', '--plan', 'launch', '--items', 'pricing', '--said', 'the rest', '--json');
    assert.equal(r.code, 0, r.err);
    r = run('create', '--plan', 'launch', '--items', 'hero-img', '--said', 'again', '--force', '--json');
    assert.equal(r.code, 0, r.err); assert.equal(r.j.title, 'Launch: Pick the image');

    // the tree still reads through tree.mjs
    const t = spawnSync(process.execPath, [TREE_CLI, 'show', 'hero', '--json'], { env, encoding: 'utf8' });
    assert.equal(t.status, 0, t.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
