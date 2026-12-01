// node --test deploy/lander/test/settings.test.mjs — the lander's settings (lander-settings@1): one true source (the
// lander's own settings file), every value validated, a refused patch saves nothing, and the lander reads what was saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as LS from '../settings.mjs';
import * as L from '../lander-core.mjs';

const CLI = fileURLToPath(new URL('../settings.mjs', import.meta.url));
const RUN = fileURLToPath(new URL('../run.mjs', import.meta.url));
function scene() {
  const dir = mkdtempSync(join(tmpdir(), 'axf-lander-settings-'));
  const env = { ...process.env, AXF_LANDER_DIR: dir, AXF_ACTOR: '' }; delete env.AXF_LANDER_SIZE_CAP;
  const cli = (...args) => { const r = spawnSync(process.execPath, [CLI, ...args, '--json'], { env, encoding: 'utf8' }); return { code: r.status, out: JSON.parse(r.stdout.trim().split('\n').pop() || '{}') }; };
  const run = (...args) => { const r = spawnSync(process.execPath, [RUN, ...args, '--json'], { env, encoding: 'utf8' }); return { code: r.status, out: JSON.parse(r.stdout.trim().split('\n').pop() || '{}') }; };
  return { dir, env, cli, run, file: join(dir, 'config.json') };
}

test('every setting the lander has is listed, the size cap first, with its range and default', () => {
  assert.equal(LS.KEYS[0], 'sizeCapLines');
  for (const k of ['sizeCapLines', 'enabled', 'flakyReruns', 'maxAttempts', 'maxFixes', 'ciTimeoutMin', 'fixTimeoutMin', 'backoffBaseMin', 'backoffFactor', 'backoffMaxMin', 'requiredChecks']) assert.ok(LS.KEYS.includes(k), k);
  assert.deepEqual([...LS.KEYS].sort(), Object.keys(L.DEFAULTS).sort(), 'the settings API covers exactly the lander\'s own settings');
  for (const s of LS.SPEC) { assert.ok(s.label && s.help && s.type, s.key); assert.deepEqual(s.default, L.DEFAULTS[s.key]); if (L.RANGES[s.key]) assert.deepEqual([s.min, s.max], L.RANGES[s.key]); }
  const x = scene();
  const keys = x.cli('keys').out.keys;
  assert.equal(keys.length, LS.KEYS.length); assert.equal(keys.find((k) => k.key === 'maxAttempts').max, 5);
});

test('get: what is in force and where each value comes from; nothing is written by a read', () => {
  const x = scene();
  const g = x.cli('get');
  assert.equal(g.code, 0); assert.equal(g.out.owner, 'deploy/lander/settings.mjs'); assert.equal(g.out.file, x.file);
  assert.equal(g.out.settings.sizeCapLines, 4000); assert.equal(g.out.from.sizeCapLines, 'shipped'); assert.ok(g.out.settings.requiredChecks.length >= 3);
  assert.ok(!existsSync(x.file));
  assert.equal(x.cli('get', 'maxFixes').out.value, 2); assert.equal(x.cli('get', 'nope').code, 2);
});

test('set: validated, saved to the lander\'s own settings file with who and when, and read back by the lander', () => {
  const x = scene();
  const r = x.cli('set', 'sizeCapLines=2500', 'maxAttempts=3', 'maxFixes=1', 'ciTimeoutMin=90', 'fixTimeoutMin=45', 'flakyReruns=0', 'backoffBaseMin=5', 'backoffFactor=1.5', 'backoffMaxMin=60', 'enabled=off', 'requiredChecks=tests|lint, with a comma', '--by', 'brett');
  assert.equal(r.code, 0, JSON.stringify(r.out));
  assert.deepEqual(r.out.changed.sort(), ['backoffBaseMin', 'backoffFactor', 'backoffMaxMin', 'ciTimeoutMin', 'enabled', 'fixTimeoutMin', 'flakyReruns', 'maxAttempts', 'maxFixes', 'requiredChecks', 'sizeCapLines']);
  const doc = JSON.parse(readFileSync(x.file, 'utf8'));
  assert.deepEqual([doc.sizeCapLines, doc.maxAttempts, doc.enabled, doc.backoffFactor, doc.updatedBy], [2500, 3, false, 1.5, 'brett']);
  assert.deepEqual(doc.requiredChecks, ['tests', 'lint, with a comma']); assert.ok(doc.updatedAt);
  // the lander's own read (run.mjs readConfig, every tick) sees the same values
  const lander = x.run('settings').out.settings;
  assert.deepEqual([lander.sizeCapLines, lander.maxAttempts, lander.maxFixes, lander.ciTimeoutMin, lander.enabled, lander.requiredChecks], [2500, 3, 1, 90, false, ['tests', 'lint, with a comma']]);
  assert.equal(x.cli('get').out.from.sizeCapLines, 'saved'); assert.equal(x.cli('get').out.from.workflow, 'shipped');
  assert.deepEqual(x.cli('set', 'sizeCapLines=2500').out.changed, [], 'the same value changes nothing');
  assert.deepEqual(x.cli('set', 'requiredChecks=["a","b"]').out.settings.requiredChecks, ['a', 'b'], 'a JSON array works too');
});

test('a value out of range is refused with the reason, never clamped; one bad value saves nothing of the patch', () => {
  const x = scene();
  x.cli('set', 'sizeCapLines=3000');
  const before = readFileSync(x.file, 'utf8');
  const bad = [[['sizeCapLines=10'], /from 50 to/], [['maxAttempts=6'], /from 1 to 5/], [['maxAttempts=2.5'], /whole number/], [['maxFixes=-1'], /from 0 to 10/], [['flakyReruns=2'], /from 0 to 1/], [['ciTimeoutMin=soon'], /whole number/],
    [['fixTimeoutMin=1'], /from 5 to 1440/], [['backoffFactor=0.5'], /from 1 to 10/], [['enabled=maybe'], /on or off/], [['mergeMethod=yolo'], /one of merge, squash, rebase/], [['workflow=../x'], /workflow file name/],
    [['requiredChecks=[broken'], /list of check names/], [['requiredChecks=[1,2]'], /every check name is text/], [['nope=1'], /unknown setting/], [['sizeCapLines'], /key=value/], [[], /key=value/],
    [['backoffBaseMin=100', 'backoffMaxMin=5'], /longest wait cannot be shorter than the first/], [['sizeCapLines=2000', 'maxFixes=99'], /from 0 to 10/]];
  for (const [args, why] of bad) {
    const r = x.cli('set', ...args);
    assert.equal(r.code, 2, args.join(' ')); assert.equal(r.out.ok, false); assert.equal(r.out.code, 'invalid'); assert.match(r.out.error, why, args.join(' '));
  }
  assert.equal(readFileSync(x.file, 'utf8'), before, 'nothing was saved by any refused patch');
  assert.throws(() => LS.validate('sizeCapLines', 1e9), /from 50 to/); assert.equal(LS.validate('enabled', 'on'), true); assert.deepEqual(LS.validate('requiredChecks', ' a | a | b '), ['a', 'b']);
});

test('the lander\'s own `set` goes through the same writer: the older `set key value` form, and a refusal', () => {
  const x = scene();
  const ok = x.run('set', 'sizeCapLines', '1800', '--by', 'console');
  assert.equal(ok.code, 0); assert.equal(ok.out.value, 1800); assert.equal(JSON.parse(readFileSync(x.file, 'utf8')).updatedBy, 'console');
  const many = x.run('set', 'maxAttempts=2', 'maxFixes=0');
  assert.deepEqual(many.out.changed, ['maxAttempts', 'maxFixes']);
  const bad = x.run('set', 'maxAttempts', '50');
  assert.equal(bad.code, 2); assert.match(bad.out.error, /from 1 to 5/);
  assert.equal(x.cli('get', 'maxAttempts').out.value, 2, 'the refused value was not clamped into the file');
});

test('reset: a key goes back to the shipped value', () => {
  const x = scene();
  x.cli('set', 'sizeCapLines=900', 'maxFixes=5');
  const r = x.cli('reset', 'sizeCapLines');
  assert.deepEqual(r.out.changed, ['sizeCapLines']); assert.equal(r.out.settings.sizeCapLines, 4000); assert.equal(r.out.settings.maxFixes, 5);
  assert.equal(x.cli('reset', 'nope').code, 2);
});
