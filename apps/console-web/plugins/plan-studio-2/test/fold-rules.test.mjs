#!/usr/bin/env node
// Self-test: node apps/console-web/plugins/plan-studio-2/test/fold-rules.test.mjs
// The fold rules of the plan tree (tree.mjs), on a scratch tree and a scratch builds store (the repo and the hub are
// never touched): Collapse all folds every plan (a landed plan with no child rows too) and is saved, a new plan starts
// folded, a plan with no saved fold state reads as folded, a landed plan reads as folded whatever was saved, and the
// folded state is still there after a reload. The expand / collapse commands and the item shape are unchanged.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'ps2-fold-'));
Object.assign(process.env, { AXF_PLAN_TREE_DIR: join(dir, 'tree'), AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off', AXF_PLAN_BUILDS_TTL: '0' });
const tc = await import('../web/tree-core.mjs');
const T = await import('../tree.mjs');
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');

let n = 0;
const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const api = (r) => T.api(r, { by: 'test' });
const treeFile = join(dir, 'tree', 'tree.json');
const stored = () => JSON.parse(readFileSync(treeFile, 'utf8'));
const savedOf = (id) => stored().items.find((i) => i.id === id);
const rowOf = (id) => api({ op: 'state' }).items.find((i) => i.id === id);
const move = (id, to, o = {}) => BS.setFlowStatus(id, to, { by: 'orchestrator', ...o });
/** A fresh process over the same store: what a reload of the console reads. */
const reload = () => JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('../tree.mjs', import.meta.url)), 'api', JSON.stringify({ op: 'state' })], { encoding: 'utf8', env: process.env }));
/** Send a plan and take its build all the way to landed; the orchestrator's split replaces the plan's own steps. */
const land = (planId) => {
  const id = api({ op: 'build', id: planId }).build.id;
  const at = new Date().toISOString();
  move(id, 'splitting');
  move(id, 'split', { mutate: (rec) => { rec.steps = [core.normStep(P2.transition({ id: 's1', text: 'Do the work', model: 'Opus', estimate: '10 min' }, 'pending', { at, by: 'orchestrator', kind: 'step' }).rec, 0)]; } });
  for (const to of ['ready', 'sending', 'building', 'build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main']) move(id, to);
  move(id, 'landed', { mutate: (rec) => { rec.pr = 901; rec.mergedAt = at; rec.landed = { pr: 901, mergedAt: at, sha: 'abc1234', ci: 'success' }; } });
  return id;
};

let draft; let open; let landed;

try {
  await t('a new plan is created folded, by every way in (api add, createPlan); other kinds are not', () => {
    draft = api({ op: 'add', kind: 'plan', title: 'Draft plan' }).item;
    assert.equal(draft.collapsed, true);
    assert.equal(savedOf(draft.id).collapsed, true, 'saved folded');
    const step = api({ op: 'add', kind: 'step', title: 'A step', parent: draft.id }).item;
    assert.equal(step.collapsed, false, 'a step is not a plan');
    const made = T.createPlan({ title: 'Made plan', via: 'cli', by: 'test' });
    assert.equal(savedOf(made.id).collapsed, true);
    assert.equal(rowOf(made.id).collapsed, true);
  });

  await t('the expand and collapse commands still work, on a plan with child rows and on one without', () => {
    open = api({ op: 'add', kind: 'plan', title: 'Open plan' }).item;
    api({ op: 'add', kind: 'step', title: 'Open step', parent: open.id });
    const childless = api({ op: 'add', kind: 'plan', title: 'Childless plan' }).item;
    for (const p of [open, childless]) {
      assert.equal(api({ op: 'collapse', id: p.id, collapsed: false }).ok, true);
      assert.equal(savedOf(p.id).collapsed, false); assert.equal(rowOf(p.id).collapsed, false);
      assert.equal(api({ op: 'collapse', id: p.id, collapsed: true }).ok, true);
      assert.equal(savedOf(p.id).collapsed, true); assert.equal(rowOf(p.id).collapsed, true);
    }
    assert.equal(api({ op: 'collapse', all: true, collapsed: false }).ok, true);
    assert.ok(stored().items.filter((i) => i.kind === 'plan').every((i) => i.collapsed === false), 'expand all opens every plan');
    assert.throws(() => api({ op: 'collapse', id: 'no-such-item-here' }), (e) => e.code === 'not_found');
  });

  await t('the item shape is unchanged: one boolean `collapsed`, nothing new in the store', () => {
    const it = savedOf(open.id);
    assert.equal(typeof it.collapsed, 'boolean');
    assert.deepEqual(Object.keys(it).sort(), Object.keys(tc.normItem({ kind: 'plan', title: 'x' })).sort());
    assert.deepEqual(Object.keys(stored()).sort(), Object.keys(tc.emptyState()).sort());
  });

  await t('Collapse all folds a landed plan with no child rows, and every other plan, and saves it', () => {
    landed = api({ op: 'add', kind: 'plan', title: 'Landed plan' }).item;
    api({ op: 'add', kind: 'step', title: 'Ship it', parent: landed.id });
    land(landed.id);
    const row = rowOf(landed.id);
    assert.equal(row.live.state, 'landed');
    assert.equal(tc.children(tc.normalize(stored()), landed.id).length, 0, 'its planning steps left the tree at the split: no child rows of its own');
    // saved open (as plans were before the rule), with the other plans open too
    writeFileSync(treeFile, JSON.stringify({ ...stored(), items: stored().items.map((i) => ({ ...i, collapsed: false })) }));
    const res = api({ op: 'collapse', all: true, collapsed: true });
    assert.equal(res.ok, true); assert.ok(res.changed >= 1); assert.equal(res.say, 'Collapsed everything.');
    const plans = stored().items.filter((i) => i.kind === 'plan');
    assert.ok(plans.length >= 4);
    assert.deepEqual(plans.filter((i) => !i.collapsed).map((i) => i.title), [], 'every plan is saved folded');
    assert.equal(savedOf(landed.id).collapsed, true, 'the landed, childless plan too');
    assert.ok(api({ op: 'state' }).items.filter((i) => i.kind === 'plan' && !i.origin).every((i) => i.collapsed === true));
  });

  await t('the folded state is remembered across a reload (a fresh process over the same store)', () => {
    const s = reload();
    assert.ok(s.items.filter((i) => i.kind === 'plan' && !i.origin).every((i) => i.collapsed === true));
    // one plan opened: it and only it is open after the next reload
    api({ op: 'collapse', id: open.id, collapsed: false });
    const again = reload();
    assert.deepEqual(again.items.filter((i) => i.kind === 'plan' && !i.origin && !i.collapsed).map((i) => i.id), [open.id]);
    assert.equal(T.load().items.find((i) => i.id === open.id).collapsed, false);
  });

  await t('on load a plan with no saved fold state reads as folded; a saved state is kept', () => {
    const raw = stored();
    writeFileSync(treeFile, JSON.stringify({ ...raw, items: raw.items.map((i) => { if (i.id === open.id) return i; const { collapsed: _c, ...rest } = i; return rest; }) }));
    const s = T.load();
    for (const i of s.items) {
      if (i.id === open.id) assert.equal(i.collapsed, false, 'saved open stays open');
      else assert.equal(i.collapsed, i.kind === 'plan', `${i.kind} "${i.title}" with no saved state`);
    }
    assert.ok(reload().items.filter((i) => i.kind === 'plan' && !i.origin && i.id !== open.id).every((i) => i.collapsed === true));
  });

  await t('a landed plan always reads as folded on load, whatever was saved', () => {
    writeFileSync(treeFile, JSON.stringify({ ...stored(), items: stored().items.map((i) => (i.id === landed.id ? { ...i, collapsed: false } : i)) }));
    assert.equal(savedOf(landed.id).collapsed, false, 'saved open');
    assert.equal(T.load().items.find((i) => i.id === landed.id).collapsed, true, 'load()');
    assert.equal(rowOf(landed.id).collapsed, true, 'the state the page draws');
    assert.equal(reload().items.find((i) => i.id === landed.id).collapsed, true, 'after a reload');
    // expanding it is still accepted (the command is unchanged); the next load folds it again
    assert.equal(api({ op: 'collapse', id: landed.id, collapsed: false }).ok, true);
    assert.equal(reload().items.find((i) => i.id === landed.id).collapsed, true);
    // a plan that is not landed keeps what was saved
    assert.equal(rowOf(open.id).collapsed, false);
  });

  await t('foldLanded and setFolded: pure, and the same state back when there is nothing to do', () => {
    const s = T.load();
    assert.equal(T.foldLanded(s, []), s); assert.equal(T.foldLanded(s, null), s);
    const all = T.setFolded(s, null, true);
    assert.ok(all.state.items.filter((i) => i.kind === 'plan').every((i) => i.collapsed));
    assert.equal(T.setFolded(all.state, null, true).changed, 0);
    assert.equal(T.setFolded(all.state, null, true).state, all.state);
    assert.ok(all.state.rev > s.rev, 'a change moves the rev');
    assert.equal(s.items.find((i) => i.id === open.id).collapsed, false, 'the state given is not changed');
  });

  console.log(`ok: ${n} fold-rules tests`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
