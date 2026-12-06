// The step row's pre-flight (preflight@1 on the expanded step; PreflightResult.tsx + web/preflight-core.mjs).
// The API (GET /api/plugins/build-orchestrator/preflight/<build>/<step>) is built by another step: it is mocked here.
//   node apps/console-web/plugins/build-orchestrator/test/preflight-result.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from '../web/preflight-core.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '../web');
const src = (f) => readFileSync(join(WEB, f), 'utf8');

/** A mock plugin API client: answers by path, records every call, throws { status } like the console's ApiError. */
function mockApi(routes) {
  const calls = [];
  return {
    calls,
    async call(path) {
      calls.push(path);
      const r = routes[path];
      if (r === undefined) { const e = new Error('Not found'); e.status = 404; throw e; }
      if (r instanceof Error) throw r;
      return structuredClone(r);
    },
  };
}

const RED = {
  $axf: 'preflight@1', state: 'red', at: '2026-12-06T10:00:00Z', head: '94e61e6db0123456789', changed: ['apps/console-web/plugins/x-gallery/XGallery.tsx'],
  checks: [
    { id: 'plugin-pages', command: 'node framework/cli/check-plugin-pages.mjs', ok: false, ms: 812, output: Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n✗ x-gallery: page outside web/\n' },
    { id: 'theme', command: 'node framework/cli/check-theme.mjs', ok: true, ms: 4200, output: '' },
  ],
  generators: [{ command: 'node framework/cli/settings-defaults.mjs', ok: false, dirty: ['framework/catalog/settings-defaults.json'] }],
};
const GREEN = { $axf: 'preflight@1', state: 'green', at: '2026-12-06T10:05:00Z', head: 'abc', changed: ['a.tsx'], checks: [{ id: 'theme', command: 'node framework/cli/check-theme.mjs', ok: true, ms: 50, output: '' }], generators: [{ command: 'gen', ok: true, dirty: [] }] };

test('reads the API path for the build and step', async () => {
  const api = mockApi({ 'preflight/b-1/s13': GREEN });
  const r = await P.loadPreflight(api, 'b-1', 's13');
  assert.deepEqual(api.calls, ['preflight/b-1/s13']);
  assert.equal(r.error, '');
  assert.equal(r.view.state, 'green');
  assert.equal(P.preflightPath('a b', 's/1'), 'preflight/a%20b/s%2F1');
});

test('green: success chip, every check passed, no dirty generators', async () => {
  const { view } = await P.loadPreflight(mockApi({ 'preflight/b/s1': GREEN }), 'b', 's1');
  assert.deepEqual(P.preflightChip(view), { tone: 'success', label: 'Pre-flight green · 1/1 checks' });
  assert.equal(view.failed.length, 0); assert.equal(view.dirty.length, 0);
  assert.match(P.preflightLine(view), /may finish/);
});

test('red: danger chip, failing checks and dirty generator outputs listed, output tail collapsed to its last lines', async () => {
  const { view } = await P.loadPreflight(mockApi({ 'preflight/b/s2': RED }), 'b', 's2');
  assert.equal(view.state, 'red');
  assert.deepEqual(P.preflightChip(view), { tone: 'danger', label: 'Pre-flight red · 1/2 checks' });
  assert.deepEqual(view.failed.map((c) => c.id), ['plugin-pages']);
  assert.deepEqual(view.dirty.flatMap((g) => g.dirty), ['framework/catalog/settings-defaults.json']);
  assert.equal(view.checks[0].command, 'node framework/cli/check-plugin-pages.mjs');
  assert.equal(P.fmtMs(view.checks[0].ms), '812 ms'); assert.equal(P.fmtMs(view.checks[1].ms), '4 s'); assert.equal(P.fmtMs(125000), '2 min 5 s');
  const tail = P.outputTail(view.checks[0].output);
  assert.equal(tail.cut, 21); assert.match(tail.text, /page outside web\/$/);
  assert.match(P.preflightLine(view), /1 check failed and 1 generator left output uncommitted/);
});

test('stale: warning chip naming the head it ran on', () => {
  const v = P.preflightView({ ...GREEN, state: 'stale', head: '1234567890abc' });
  assert.equal(P.preflightChip(v).tone, 'warning');
  assert.match(P.preflightLine(v), /ran on 123456789\)/);
});

test('none: a 404 (no run, or the route not deployed) and an empty answer both read as no pre-flight', async () => {
  const a = await P.loadPreflight(mockApi({}), 'b', 's9');
  assert.equal(a.error, ''); assert.equal(a.view.state, 'none');
  assert.deepEqual(P.preflightChip(a.view), { tone: undefined, label: 'No pre-flight' });
  assert.equal(P.preflightView({ $axf: 'preflight@1', state: 'none' }).state, 'none');
  assert.equal(P.preflightView('junk').state, 'none');
});

test('another failure is an error, not a state', async () => {
  const boom = new Error('server down'); boom.status = 502;
  const r = await P.loadPreflight(mockApi({ 'preflight/b/s1': boom }), 'b', 's1');
  assert.equal(r.view, null); assert.equal(r.error, 'server down');
});

test('the chip is never greener than the run: green with a failed check or a dirty generator shows red', () => {
  assert.equal(P.preflightView({ ...GREEN, checks: [{ id: 'x', command: 'c', ok: false }] }).state, 'red');
  assert.equal(P.preflightView({ ...GREEN, generators: [{ command: 'g', ok: true, dirty: ['f.json'] }] }).state, 'red');
});

test('when it ran', () => {
  const now = Date.parse('2026-12-06T10:10:00Z');
  assert.equal(P.ranAgo('2026-12-06T10:05:00Z', now), '5 min ago');
  assert.equal(P.ranAgo('2026-12-06T10:09:50Z', now), 'just now');
  assert.equal(P.ranAgo('', now), '');
});

test('console-control target and screen wiring', () => {
  assert.equal(P.preflightTarget('b-1', 's13'), 'row:b-1/step:s13/preflight');
  assert.equal(P.PREFLIGHT_CONTROL, 'button:preflight');
  const c = src('PreflightResult.tsx');
  assert.match(c, /data-axf-target=\{target\}/);
  assert.match(c, /useControlTarget\(/);
  assert.match(c, /aria-expanded=\{shown\}/, 'failing output is collapsed behind a toggle');
  for (const f of ['StatusTable.tsx', 'pipeline.tsx']) assert.match(src(f), /renderDetail[=:] ?\{?\(\w+(?:: \w+)?\) => <PreflightResult api=\{api\} build=\{r\.id\}/, `${f} shows it on the expanded step`);
  // tokens only: no hex colours or pixel sizes in the component or its stylesheet
  for (const f of ['PreflightResult.tsx', 'preflight.css']) assert.doesNotMatch(src(f), /#[0-9a-f]{3,8}\b|\d+px/i, f);
});
