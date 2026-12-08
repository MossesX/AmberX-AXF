// Fix plans are filed under Fixes, in the filer's subgroup (node apps/console-web/plugins/plan-studio-2/fix-groups.test.mjs).
// The lander and the watchdog ask the one build ID maker with `under`; Plan Studio finds or makes each group and puts the
// new plan inside it, never at the top level. Runs on a scratch tree (AXF_PLAN_TREE_DIR): the hub is never touched.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tc from './web/tree-core.mjs';

const here = new URL('.', import.meta.url).pathname;
const root = join(here, '../../../..');
const dir = mkdtempSync(join(tmpdir(), 'ps2-fixes-'));
const env = { ...process.env, AXF_PLAN_TREE_DIR: dir, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_PLAN_BUILDS_TTL: '0' };
const make = (title, ...a) => JSON.parse(execFileSync('node', [join(root, 'framework/cli/build-id.mjs'), 'create', title, '--via', 'cli', '--by', 'test', ...a, '--json'], { env, encoding: 'utf8' }).trim().split('\n').pop());
const tree = () => JSON.parse(readFileSync(join(dir, 'tree.json'), 'utf8'));
const path = (s, id) => tc.ancestors(s, id).map((a) => a.title);
let n = 0;

try {
  Object.assign(process.env, env);
  const T = await import('./tree.mjs');
  const BID = await import('../../../../framework/cli/build-id.mjs');
  assert.equal(BID.fixesUnder('Lander'), 'Fixes > Lander fixes'); assert.equal(BID.fixesUnder('Watchdog'), 'Fixes > Watchdog fixes');
  assert.deepEqual(T.groupPath(' Fixes >  Lander fixes > '), ['Fixes', 'Lander fixes']); assert.deepEqual(T.groupPath(''), []); n += 1;

  // no `under`: the top level, as before
  const top = make('A plan at the top');
  assert.deepEqual(path(tree(), top.id), [], 'a plan with no group stays at the top level'); n += 1;

  // the first lander fix makes Fixes and Lander fixes (both plans), then goes inside
  const l1 = make('Fix b-1 1', '--under', 'Fixes > Lander fixes');
  let s = tree();
  assert.deepEqual(path(s, l1.id), ['Fixes', 'Lander fixes'], 'the lander fix is under Fixes > Lander fixes');
  assert.ok(tc.ancestors(s, l1.id).every((a) => a.kind === 'plan'), 'the groups are plans');
  assert.equal(tc.roots(s).filter((i) => i.title === 'Fixes').length, 1); n += 1;

  // a second lander fix and a watchdog fix reuse Fixes (title match, case aside); the watchdog gets its own subgroup
  const l2 = make('Fix b-2 1', '--under', 'fixes > lander FIXES');
  const w1 = make('Watchdog fix: unknown started x, which belongs to no open build', '--under', 'Fixes > Watchdog fixes');
  s = tree();
  const fixes = tc.roots(s).filter((i) => sameTitle(i.title, 'Fixes'));
  assert.equal(fixes.length, 1, 'one Fixes plan, never a second');
  assert.deepEqual(tc.children(s, fixes[0].id).map((i) => i.title), ['Lander fixes', 'Watchdog fixes'], 'one subgroup per filer');
  assert.equal(tc.byId(s, l2.id).parent, tc.byId(s, l1.id).parent, 'both lander fixes share the one subgroup');
  assert.deepEqual(path(s, w1.id), ['Fixes', 'Watchdog fixes']);
  assert.deepEqual(tc.roots(s).map((i) => i.title), ['A plan at the top', 'Fixes'], 'no fix plan at the top level'); n += 1;

  // an existing Fixes plan with an existing subgroup (the hub's tree) is used as it is
  const before = tree().items.length;
  const w2 = make('Watchdog fix: unknown started y, which belongs to no open build', '--under', 'Fixes > Watchdog fixes');
  assert.equal(tree().items.length, before + 1, 'only the fix plan is added');
  assert.deepEqual(path(tree(), w2.id), ['Fixes', 'Watchdog fixes']); n += 1;

  // the same call in process (createPlan, what the maker runs on the VPS)
  const r = T.createPlan({ title: 'Fix b-3 1', under: ['Fixes', 'Lander fixes'], via: 'cli', by: 'test' });
  assert.equal(r.item.path, 'Fixes › Lander fixes › Fix b-3 1'); assert.equal(tc.byId(tree(), r.id).parent, tc.byId(tree(), l1.id).parent); n += 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}

function sameTitle(a, b) { return a.trim().toLowerCase() === b.trim().toLowerCase(); }
console.log(`plan-studio-2 fix groups: ${n} checks passed`);
