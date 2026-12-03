// node --test deploy/lander/post-merge-smoke.test.mjs — the post-merge smoke runner with injected fakes only: a fake
// command runner and a fake console health. No real test run, no network, nothing written to disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HEAVY, PLUGINS, QUIET_ENV, runPostMergeSmoke, summary, testChecks } from './post-merge-smoke.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const healthy = async () => ({ ok: true, status: 200, body: '{"ok":true}' });

/** A runner that records each call and answers by check label: `answers[name]` → { code, output, timedOut } or throws. */
function fakeRun(answers = {}) {
  const calls = [];
  const run = async (x) => {
    const name = x.args[x.args.indexOf('--label') + 1].replace('post-merge-smoke ', '');
    calls.push({ name, ...x });
    const a = answers[name];
    if (typeof a === 'function') return a(x);
    return a ?? { code: 0, output: `${name} passed` };
  };
  return { run, calls };
}

test('all green: four checks, in order, each passing with its time and output', async () => {
  const f = fakeRun();
  const r = await runPostMergeSmoke({ cwd: ROOT, run: f.run, fetchHealth: healthy });
  assert.equal(r.ok, true);
  assert.deepEqual(r.checks.map((c) => c.name), ['lander', 'pipeline', 'account-switch', 'console-health']);
  for (const c of r.checks) { assert.equal(c.ok, true); assert.equal(typeof c.ms, 'number'); assert.equal(typeof c.output, 'string'); }
  assert.equal(r.checks[0].output, 'lander passed');
});

test('every test run goes through the heavy lock as node --test, quiet, in the main checkout', async () => {
  const f = fakeRun();
  await runPostMergeSmoke({ cwd: ROOT, run: f.run, fetchHealth: healthy, env: { PATH: '/bin' } });
  assert.equal(f.calls.length, 3);
  for (const c of f.calls) {
    assert.equal(c.cmd, process.execPath);
    assert.deepEqual(c.args.slice(0, 2), [HEAVY, 'heavy']);
    const dash = c.args.indexOf('--');
    assert.deepEqual(c.args.slice(dash + 1, dash + 3), [process.execPath, '--test']);
    assert.equal(c.cwd, ROOT);
    for (const [k, v] of Object.entries(QUIET_ENV)) assert.equal(c.env[k], v, k);
    assert.equal(c.env.PATH, '/bin');
  }
  const files = (name) => { const c = f.calls.find((x) => x.name === name); return c.args.slice(c.args.indexOf('--test') + 1); };
  assert.ok(files('lander').every((p) => p.startsWith('deploy/lander/test/') && p.endsWith('.test.mjs')));
  assert.ok(files('lander').includes('deploy/lander/test/run.test.mjs'));
  assert.ok(files('pipeline').includes('deploy/pipeline-status/status.test.mjs'));
  const pluginTest = (name) => new RegExp(`^${PLUGINS}/[a-z0-9-]+/${name.replace(/\./g, '\\.')}$`);
  assert.equal(files('pipeline').filter((p) => pluginTest('pipeline.test.mjs').test(p)).length, 1);
  assert.equal(files('account-switch').length, 2);
  assert.equal(files('account-switch')[0], 'deploy/account-switch.test.mjs');
  assert.match(files('account-switch')[1], pluginTest('split-switch.test.mjs'));
});

test('the test commands match real files in the repo', () => {
  for (const c of testChecks(ROOT)) assert.ok(c.files.length > 0, `${c.name} has tests`);
});

test('a failing test run fails its check and the whole pass, and the rest still run', async () => {
  const f = fakeRun({ pipeline: { code: 1, output: 'not ok 3 - stages\n# fail 1' } });
  const r = await runPostMergeSmoke({ cwd: ROOT, run: f.run, fetchHealth: healthy });
  assert.equal(r.ok, false);
  const p = r.checks.find((c) => c.name === 'pipeline');
  assert.equal(p.ok, false);
  assert.match(p.output, /fail 1/);
  assert.equal(r.checks.find((c) => c.name === 'account-switch').ok, true);
  assert.equal(r.checks.length, 4);
  assert.match(summary(r), /✗ pipeline .*# fail 1/);
  assert.match(summary(r), /✓ lander/);
});

test('timeoutMs is handed to every run; a run that times out fails with that said', async () => {
  const f = fakeRun({ lander: { code: 143, output: 'partial', timedOut: true } });
  const r = await runPostMergeSmoke({ cwd: ROOT, run: f.run, fetchHealth: healthy, timeoutMs: 1234 });
  assert.ok(f.calls.every((c) => c.timeoutMs === 1234));
  const l = r.checks[0];
  assert.equal(l.ok, false);
  assert.match(l.output, /timed out after 1234 ms/);
  assert.match(l.output, /partial/);
  assert.equal(r.ok, false);
});

test('without timeoutMs each check keeps its own timeout', async () => {
  const f = fakeRun();
  await runPostMergeSmoke({ cwd: ROOT, run: f.run, fetchHealth: healthy });
  const own = Object.fromEntries(testChecks(ROOT).map((c) => [c.name, c.timeoutMs]));
  for (const c of f.calls) assert.equal(c.timeoutMs, own[c.name]);
});

test('a runner that throws fails its check, never the whole call', async () => {
  const f = fakeRun({ 'account-switch': () => { throw new Error('spawn ENOENT'); } });
  const r = await runPostMergeSmoke({ cwd: ROOT, run: f.run, fetchHealth: healthy });
  const a = r.checks.find((c) => c.name === 'account-switch');
  assert.equal(a.ok, false);
  assert.match(a.output, /ENOENT/);
});

test('console health: not ok, throwing, or hanging past the timeout fails the check', async () => {
  const run = fakeRun().run;
  const down = await runPostMergeSmoke({ cwd: ROOT, run, fetchHealth: async () => ({ ok: false, status: 502, body: 'Bad Gateway' }) });
  assert.equal(down.ok, false);
  assert.match(down.checks[3].output, /HTTP 502 Bad Gateway/);

  const thrown = await runPostMergeSmoke({ cwd: ROOT, run, fetchHealth: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(thrown.checks[3].ok, false);
  assert.match(thrown.checks[3].output, /ECONNREFUSED/);

  const hung = await runPostMergeSmoke({ cwd: ROOT, run, fetchHealth: () => new Promise(() => {}), timeoutMs: 30 });
  assert.equal(hung.checks[3].ok, false);
  assert.match(hung.checks[3].output, /timed out/);
});

test('console health gets the timeout it must keep', async () => {
  let seen;
  await runPostMergeSmoke({ cwd: ROOT, run: fakeRun().run, fetchHealth: async (x) => { seen = x.timeoutMs; return { ok: true, status: 200, body: '' }; }, timeoutMs: 500 });
  assert.equal(seen, 500);
});

test('a checkout with no tests fails those checks instead of passing on nothing', async () => {
  const f = fakeRun();
  const r = await runPostMergeSmoke({ cwd: '/nonexistent-checkout', run: f.run, fetchHealth: healthy });
  assert.equal(f.calls.length, 0);
  assert.equal(r.ok, false);
  assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => c.name), ['lander', 'pipeline', 'account-switch']);
  assert.match(r.checks[0].output, /no test files/);
});

test('long output is clipped to its tail', async () => {
  const big = `${'x'.repeat(20_000)}THE END`;
  const r = await runPostMergeSmoke({ cwd: ROOT, run: fakeRun({ lander: { code: 1, output: big } }).run, fetchHealth: healthy });
  assert.ok(r.checks[0].output.length < 5000);
  assert.match(r.checks[0].output, /THE END$/);
});
