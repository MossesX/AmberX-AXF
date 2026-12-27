/**
 * ci-checks.d (Dec 27 2026): a CI check kept in a file of its own, so adding one never touches the list every build
 * touches. Run: node framework/cli/ci-checks.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECKS, PARTS_DIR, allChecks, partChecks } from './ci-checks.mjs';

let n = 0;
const t = (name, fn) => { fn(); n += 1; console.log(`  ok  ${name}`); };
const tmp = mkdtempSync(join(tmpdir(), 'ci-checks-'));
const dir = (name, files) => {
  const d = join(tmp, name);
  mkdirSync(d);
  for (const [f, body] of Object.entries(files)) writeFileSync(join(d, f), typeof body === 'string' ? body : JSON.stringify(body));
  return d;
};
const entry = (id, more = {}) => ({ id, job: 'engine', what: 'w', run: `node ${id}.mjs`, paths: ['framework/cli/'], ...more });

try {
  t('the real registry holds the listed checks, then every file of ci-checks.d in name order', () => {
    const files = readdirSync(PARTS_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => f.slice(0, -5));
    assert.ok(files.includes('ci-checks-parts'), 'this test is itself registered from a file of its own');
    assert.deepEqual(CHECKS.slice(-files.length).map((c) => c.id), files);
    assert.equal(new Set(CHECKS.map((c) => c.id)).size, CHECKS.length, 'ids are unique');
    assert.ok(Object.isFrozen(CHECKS));
  });
  t('one entry per file, in name order; other files are not read; no folder = no parts', () => {
    const d = dir('ok', { 'b-check.json': entry('b-check'), 'a-check.json': entry('a-check', { what: undefined }), 'README.md': 'x' });
    assert.deepEqual(partChecks(d).map((c) => c.id), ['a-check', 'b-check']);
    assert.equal(partChecks(d)[0].what, '');
    assert.deepEqual(partChecks(join(tmp, 'none')), []);
    assert.deepEqual(allChecks([entry('z')], partChecks(d)).map((c) => c.id), ['z', 'a-check', 'b-check']);
  });
  t('a bad file stops the load and is named: not JSON, a list, the wrong id, no run, no paths, an id already listed', () => {
    assert.throws(() => partChecks(dir('bad1', { 'x.json': '{' })), /ci-checks\.d\/x\.json is not JSON/);
    assert.throws(() => partChecks(dir('bad2', { 'x.json': [entry('x')] })), /x\.json must hold one check/);
    assert.throws(() => partChecks(dir('bad3', { 'x.json': entry('y') })), /its id must be the file's name \("x"\)/);
    assert.throws(() => partChecks(dir('bad4', { 'x.json': entry('x', { run: ' ' }) })), /"run" is missing/);
    assert.throws(() => partChecks(dir('bad5', { 'x.json': entry('x', { paths: [] }) })), /"paths" must list/);
    assert.throws(() => allChecks([entry('x')], [entry('x')]), /a check with the id "x" is already in/);
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`ci-checks.d: ${n} passed`);
