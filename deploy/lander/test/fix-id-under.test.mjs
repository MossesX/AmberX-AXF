// node --test deploy/lander/test/fix-id-under.test.mjs — the lander's fix plans are filed under Fixes, in the lander's
// subgroup: defaultFixId asks the one build ID maker with `under`, and the plan it makes is never at the top level.
// A scratch plan tree (AXF_PLAN_TREE_DIR): the hub's tree is never read or written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const F = await import('../fix-session.mjs');
const BID = await import('../../../framework/cli/build-id.mjs');
const repoRoot = new URL('../../../', import.meta.url).pathname;

test('FIX_UNDER is Fixes > Lander fixes', () => {
  assert.equal(F.FIX_UNDER, BID.fixesUnder('Lander'));
  assert.equal(F.FIX_UNDER, 'Fixes > Lander fixes');
});

test('defaultFixId files the fix plan under Fixes > Lander fixes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lander-fix-under-'));
  try {
    const env = { ...process.env, AXF_PLAN_TREE_DIR: dir, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_PLAN_BUILDS_TTL: '0' };
    const makeId = F.defaultFixId({ repo: repoRoot }, { env });
    const a = await makeId({ title: 'Fix some-build 1', body: 'its merge failed the smoke test' });
    const b = await makeId({ title: 'Fix other-build 1' });
    const items = JSON.parse(readFileSync(join(dir, 'tree.json'), 'utf8')).items;
    const byId = new Map(items.map((i) => [i.id, i]));
    const up = (id) => { const out = []; for (let p = byId.get(id)?.parent; p; p = byId.get(p)?.parent) out.unshift(byId.get(p).title); return out; };
    assert.deepEqual(up(a), ['Fixes', 'Lander fixes']);
    assert.deepEqual(up(b), ['Fixes', 'Lander fixes']);
    assert.deepEqual(items.filter((i) => !i.parent).map((i) => i.title), ['Fixes'], 'nothing the lander filed sits at the top level');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
