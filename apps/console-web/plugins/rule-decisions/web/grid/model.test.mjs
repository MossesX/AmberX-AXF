// Self-test: node apps/console-web/plugins/rule-decisions/web/grid/model.test.mjs
// The rule decisions grid's record model: every list envelope and field spelling the server may answer folds onto one
// row shape, decision types and deciders normalise, search covers the detail, grouping by type and by who decided.
// model.ts is transpiled with the console's TypeScript; without node_modules the test says so and exits 0.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '../../../..');
let ts;
try { ts = createRequire(join(APP, 'x.js'))('typescript'); } catch { console.log('skip: typescript not installed (npm ci in apps/console-web)'); process.exit(0); }
const out = ts.transpileModule(readFileSync(join(HERE, 'model.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const dir = mkdtempSync(join(tmpdir(), 'rule-decisions-grid-'));
const file = join(dir, 'model.mjs');
writeFileSync(file, out);
const M = await import(pathToFileURL(file).href);
rmSync(dir, { recursive: true, force: true });

let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };

const SEED = [
  { id: 'r38', number: 38, title: 'Right model first time', type: 'merged', mergedInto: '36', decidedBy: 'Brett', decision: 'Merged into 36.',
    background: 'Same rule twice.\n\nBrett: one model rule.', conflicts: [{ rule: 36, title: 'Model per step', kept: true }], conflictExplained: '38 repeats 36.', whyKept: '36 holds the check.' },
  { number: 47, title: 'Pushes from Phone Connect', decisionType: 'Text rewrite', by: { name: 'Amber' }, reasons: ['Phone Connect sends every push.'], conflictsWith: [12] },
  { ruleId: 'new-secret-scan', name: 'Scan PRs for secrets', kind: 'suggestion', who: 'claude', decidedAt: '2026-12-07T16:00:00Z' },
  { number: 21, title: 'CI checks', action: 'switched off', decider: 'brett', kept: false, quote: 'Turn it off.' },
  { number: 36, title: 'Model per step', type: 'keep', decidedBy: 'brett' },
];

t('envelopes', () => {
  for (const body of [SEED, { decisions: SEED }, { items: SEED }, { rules: SEED }]) assert.equal(M.normalize(body).length, 5);
  assert.deepEqual(M.normalize(null), []);
  assert.deepEqual(M.normalize({ ok: false }), []);
});

t('rule order, numbered first', () => {
  assert.deepEqual(M.normalize(SEED).map((d) => d.id), ['21', '36', 'r38', '47', 'new-secret-scan']);
});

t('field spellings and types', () => {
  const rows = Object.fromEntries(M.normalize(SEED).map((d) => [d.id, d]));
  assert.equal(rows.r38.type, 'merge');
  assert.equal(rows.r38.decidedBy, 'brett');
  assert.deepEqual(rows.r38.background, ['Same rule twice.', 'Brett: one model rule.']);
  assert.deepEqual(rows.r38.conflicts, [{ id: '36', title: 'Model per step', kept: true }]);
  assert.equal(rows.r38.whyKept, '36 holds the check.');
  assert.equal(rows['47'].type, 'rewrite');
  assert.equal(rows['47'].decidedBy, 'amber');
  assert.deepEqual(rows['47'].conflicts, [{ id: '12', title: '', kept: null }]);
  assert.equal(rows['new-secret-scan'].type, 'new');
  assert.equal(rows['new-secret-scan'].decidedBy, 'amber');
  assert.equal(rows['21'].type, 'off');
  assert.equal(rows['21'].kept, false);
  assert.equal(rows['36'].kept, true);
  assert.equal(M.normalizeOne({}, 4).id, 'item-5');
  assert.equal(M.normalizeOne({}).decidedBy, 'unknown');
  assert.equal(M.typeLabel('off'), 'Switched off');
  assert.equal(M.typeLabel('some-new-kind'), 'some new kind');
});

t('every type has a tone from the grid set', () => {
  const tones = new Set(['muted', 'success', 'accent', 'danger', 'warning', 'info']);
  for (const k of M.DECISION_TYPES) { assert.ok(tones.has(M.TYPE_TONE[k]), k); assert.ok(M.TYPE_LABEL[k], k); }
});

t('search covers the detail', () => {
  const rows = M.normalize(SEED);
  const hit = (q) => rows.filter((d) => M.matches(d, q)).map((d) => d.id);
  assert.deepEqual(hit('holds check'), ['r38']);
  assert.deepEqual(hit('#47'), ['47']);
  assert.deepEqual(hit('turn it off'), ['21']);
  assert.equal(hit('').length, 5);
});

t('grouping', () => {
  const rows = M.normalize(SEED);
  assert.deepEqual(M.groupRows(rows, 'type').map((g) => g.id), ['type-keep', 'type-rewrite', 'type-merge', 'type-new', 'type-off']);
  assert.deepEqual(M.groupRows(rows, 'who').map((g) => [g.id, g.rows.length]), [['who-brett', 3], ['who-amber', 2]]);
  assert.equal(M.groupRows(rows, 'none')[0].rows.length, 5);
});

console.log(`✓ rule-decisions grid model: ${n} checks`);
