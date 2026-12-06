#!/usr/bin/env node
/* axf-check@1 {"id":"pipeline-cli","command":"node framework/spec/check-pipeline-cli.mjs","applies":["framework/cli/pipeline-cli.mjs","framework/cli/axf.mjs","deploy/pipeline-status/core.mjs","framework/spec/check-pipeline-cli.mjs"],"rules":[{"text":"axf pipeline status / events / service asks the console for exactly the routes REST serves (GET /api/pipeline/status, /events, /service[/<id>]) with the token; --local reads the same snapshot without a console.","pattern":"framework/cli/pipeline-cli.mjs"}],"generates":[]} */
/**
 * `axf pipeline status|events|service` (framework/cli/pipeline-cli.mjs): the CLI asks the console for exactly the
 * routes REST serves (GET /api/pipeline/status, /events, /service[/<id>]), with the token, and prints the answer. A
 * fake console answers here; --local reads the same snapshot without one.
 *   node framework/spec/check-pipeline-cli.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as CLI from '../cli/pipeline-cli.mjs';
import { snapshotOf } from '../../deploy/pipeline-status/core.mjs';

let n = 0; const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const SERVICES = [{ id: 'lander', label: 'Lander', unit: 'axf-lander.timer', state: 'on', schedule: 'every minute', lastRun: { at: '2026-12-01T11:59:51.000Z', result: 'ok', exit: 0 }, nextRun: '2026-12-01T12:00:51.000Z', settings: { cli: 'node deploy/lander/settings.mjs get' }, log: { source: 'x', lines: ['tick: nothing to land'] }, extra: {} },
  { id: 'check-in', label: 'Overnight check-in', unit: 'claude-loop.timer', state: 'off', schedule: '', lastRun: null, nextRun: '', settings: null, log: { source: '', lines: [] }, extra: {} }];
const SNAP = snapshotOf({ builds: [{ id: 'one', title: 'One', flow: 'pipeline-2', status: 'building', statusAt: '2026-12-01T11:50:00.000Z', steps: [] }], slots: { cap: 2, used: 0, running: [] }, facts: { host: 'vps', services: SERVICES }, now: NOW });

/** A fake console: the three routes, and what it was asked. */
function consoleFake({ status = 200, fresh = true } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url); calls.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), auth: init.headers?.authorization ?? '' });
    const json = (code, body) => ({ ok: code < 400, status: code, text: async () => JSON.stringify(body) });
    if (status !== 200) return json(status, { detail: 'the pipeline status could not be read' });
    if (u.pathname === '/api/pipeline/status') return json(200, { ok: true, snapshot: SNAP, fresh, ageSec: fresh ? 12 : 900, maxAgeSec: 180, source: 'host-file' });
    if (u.pathname === '/api/pipeline/events') return json(200, { ok: true, $axf: 'pipeline-events@1', events: [{ id: 'j:2026-12:5:0', at: '2026-12-01T11:58:00.000Z', source: 'builds', service: 'orchestrator', build: 'one', kind: 'step', text: 'step s2 done', by: 'claude' }], cursor: 'CURSOR2', generatedAt: SNAP.generatedAt, sources: { builds: 'ok', lander: 'ok', watchdog: 'ok' } });
    if (u.pathname === '/api/pipeline/service') return json(200, { ok: true, services: SERVICES, generatedAt: SNAP.generatedAt, fresh: true });
    const m = /^\/api\/pipeline\/service\/(.+)$/.exec(u.pathname);
    if (m) { const s = SERVICES.find((x) => x.id === decodeURIComponent(m[1])); return s ? json(200, { ok: true, service: s, generatedAt: SNAP.generatedAt, fresh: true }) : json(404, { detail: `no service "${m[1]}"` }); }
    return json(404, { detail: 'not found' });
  };
  return { fetch, calls };
}
const run = async (argv, fake, env = { AXF_CONSOLE_URL: 'https://console.test/', AXF_TOKEN: 'tok-123' }) => { const out = []; const err = []; const code = await CLI.main(argv, { out: (x) => out.push(x), err: (x) => err.push(x), fetch: fake.fetch, env }); return { code, out: out.join('\n'), err: err.join('\n') }; };

await t('each subcommand asks the route REST serves', () => {
  assert.deepEqual(CLI.requestOf('status'), { path: '/api/pipeline/status', query: {} });
  assert.deepEqual(CLI.requestOf('events', { since: 'C1', limit: '5', build: 'b', service: 'lander' }), { path: '/api/pipeline/events', query: { since: 'C1', limit: '5', build: 'b', service: 'lander' } });
  assert.deepEqual(CLI.requestOf('events'), { path: '/api/pipeline/events', query: {} });
  assert.deepEqual(CLI.requestOf('service'), { path: '/api/pipeline/service', query: {} });
  assert.deepEqual(CLI.requestOf('service', { id: 'check-in' }), { path: '/api/pipeline/service/check-in', query: {} });
  assert.deepEqual(CLI.requestOf('build', { id: 'my-build' }), { path: '/api/pipeline/build/my-build', query: {} });
  assert.throws(() => CLI.requestOf('queue'), /usage: axf pipeline status\|events\|service\|build/);
});

await t('axf pipeline status: GET /api/pipeline/status with the token; plain lines or the answer as JSON', async () => {
  const fake = consoleFake();
  const r = await run(['status'], fake);
  assert.equal(r.code, 0); assert.deepEqual(fake.calls, [{ path: '/api/pipeline/status', query: {}, auth: 'Bearer tok-123' }]);
  assert.match(r.out, /^Pipeline at 2026-12-01T12:00:00\.000Z \(vps\)$/m); assert.match(r.out, /Building 1/); assert.match(r.out, /Active: one · Building for 10 min/); assert.match(r.out, /Services: 2/);
  const j = await run(['status', '--json'], consoleFake());
  assert.equal(JSON.parse(j.out).snapshot.$axf, 'pipeline-snapshot@1');
  assert.match((await run([], consoleFake())).out, /^Pipeline at /, 'status is the default');
  const stale = await run(['status'], consoleFake({ fresh: false }));
  assert.match(stale.out, /^STALE: the VPS last wrote this 15 min ago$/m);
});

await t('axf pipeline events: the since cursor, the limit and the filters go to GET /api/pipeline/events', async () => {
  const fake = consoleFake();
  const r = await run(['events', '--since', 'CURSOR1', '--limit', '20', '--build', 'one', '--service', 'orchestrator'], fake);
  assert.equal(r.code, 0); assert.deepEqual(fake.calls[0], { path: '/api/pipeline/events', query: { since: 'CURSOR1', limit: '20', build: 'one', service: 'orchestrator' }, auth: 'Bearer tok-123' });
  assert.match(r.out, /^2026-12-01 11:58:00 {2}orchestrator one: step s2 done$/m); assert.match(r.out, /\(cursor CURSOR2\)$/);
});

await t('axf pipeline service [<id>]: every service, or one; an id nobody has is exit 1 with the reason', async () => {
  const all = consoleFake(); const list = await run(['service'], all);
  assert.equal(all.calls[0].path, '/api/pipeline/service'); assert.match(list.out, /^Lander +on +last 12-01 11:59 ok · next 12-01 12:00$/m); assert.match(list.out, /^Overnight check-in +off +never ran$/m);
  const one = consoleFake(); const r = await run(['service', 'lander'], one);
  assert.equal(one.calls[0].path, '/api/pipeline/service/lander');
  assert.match(r.out, /^Lander \(lander\): on · every minute\n {2}last run: 12-01 11:59 ok · next: 12-01 12:00\n {2}settings: node deploy\/lander\/settings\.mjs get\n {2}log:\n {4}tick: nothing to land$/);
  const none = await run(['service', 'nope'], consoleFake());
  assert.equal(none.code, 1); assert.match(none.out, /^failed: no service "nope"/);
});

await t('the console away, or a subcommand it does not have: said, never a stack', async () => {
  const down = await run(['status'], consoleFake({ status: 503 }));
  assert.equal(down.code, 1); assert.match(down.out, /^failed: the pipeline status could not be read$/);
  const gone = await run(['status'], { fetch: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(gone.code, 1); assert.match(gone.out, /^failed: could not reach https:\/\/console\.test\/api\/pipeline\/status: ECONNREFUSED$/);
  const bad = await run(['queue'], consoleFake());
  assert.equal(bad.code, 2); assert.match(bad.err, /usage: axf pipeline status\|events\|service\|build/);
  const noToken = consoleFake(); await run(['status'], noToken, { AXF_CONSOLE_URL: 'https://console.test' });
  assert.equal(noToken.calls[0].auth, '', 'no token, no header');
});

await t('--local reads the same snapshot without the console (through axf.mjs)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-pipeline-cli-'));
  const env = { ...process.env, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILD_IDS_DIR: join(dir, 'ids'), AXF_BUILD_ITEMS_MODE: 'local', AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: '0', AXF_DATA_URL: 'off',
    AXF_SLOTS_DIR: join(dir, 'slots'), AXF_MAIN_HOLD_FILE: join(dir, 'hold.json'), AXF_MODEL_TRIAGE_DIR: join(dir, 'triage'), AXF_PIPELINE_STATUS_DIR: join(dir, 'status'), AXF_PIPELINE_STATUS_CHECKOUT: join(dir, 'none'),
    AXF_SYSTEMCTL: join(dir, 'no-systemctl'), AXF_CRON_DIR: join(dir, 'cron'), AXF_LOG_DIR: join(dir, 'log'), AXF_LANDER_LOG: join(dir, 'lander.log'), AXF_EXPECTED_STATE_DIR: join(dir, 'es'), AXF_REAPER: 'off', AXF_TOKEN: '', AXF_CONSOLE_URL: 'http://127.0.0.1:9' };
  writeFileSync(env.AXF_BUILDS_STORE, JSON.stringify({ $axf: 'builds@1', rev: 1, builds: [{ id: 'local-one', title: 'Local', status: 'pending', steps: [], createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' }] }));
  const axf = fileURLToPath(new URL('../cli/axf.mjs', import.meta.url));
  const cli = (...a) => { const r = spawnSync(process.execPath, [axf, 'pipeline', ...a], { env, encoding: 'utf8', timeout: 120e3 }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const st = cli('status', '--local', '--json');
  assert.equal(st.code, 0, st.err); const body = JSON.parse(st.out.trim().split('\n').pop());
  assert.equal(body.snapshot.$axf, 'pipeline-snapshot@1'); assert.deepEqual(body.snapshot.stages[0].builds.map((b) => b.id), ['local-one']);
  assert.match(cli('status', '--local').out, /^Pipeline at .*\nPending 1 · /);
  const sv = cli('service', '--local', '--json'); assert.equal(sv.code, 0, sv.err); assert.ok(JSON.parse(sv.out.trim().split('\n').pop()).services.length >= 10);
  assert.equal(cli('service', 'lander', '--local', '--json').code, 0); assert.equal(cli('service', 'nope', '--local').code, 1);
  assert.equal(cli('events', '--local', '--json').code, 0);
  assert.equal(cli('status').code, 1, 'without --local it asks the console, which is not there');
});

await t('axf pipeline act: the drawer actions, POSTed to the orchestrator route; stop and archive need --yes; queue is not offered', async () => {
  assert.deepEqual(CLI.requestOf('act', { id: 'one', action: 'hold', why: 'later' }), { method: 'POST', path: '/api/plugins/build-orchestrator/pipeline/act', query: {}, body: { id: 'one', action: 'hold', why: 'later' } }); // axf-plugin:build-orchestrator
  assert.deepEqual(CLI.requestOf('act', { id: 'one', action: 'archive', yes: true }).body, { id: 'one', action: 'archive', confirm: true });
  assert.throws(() => CLI.requestOf('act', { id: 'one', action: 'stop' }), /say --yes/);
  assert.throws(() => CLI.requestOf('act', { id: 'one', action: 'queue' }), /usage: axf pipeline act <build> <hold\|stop\|release\|retry\|archive>/);
  const calls = [];
  const fetch = async (url, init = {}) => { calls.push({ path: new URL(url).pathname, method: init.method, body: JSON.parse(init.body), auth: init.headers.authorization }); return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'one', action: 'stop', status: 'building', label: 'Building', held: true, say: 'one is stopped at Building: it stays there until it is released or archived.' }) }; };
  const r = await run(['act', 'one', 'stop', '--why', 'wrong plan', '--yes'], { fetch });
  assert.equal(r.code, 0); assert.match(r.out, /^one is stopped at Building/);
  assert.deepEqual(calls, [{ path: '/api/plugins/build-orchestrator/pipeline/act', method: 'POST', body: { id: 'one', action: 'stop', why: 'wrong plan', confirm: true }, auth: 'Bearer tok-123' }]); // axf-plugin:build-orchestrator
  const no = await run(['act', 'one', 'stop'], { fetch }); assert.equal(no.code, 2); assert.equal(calls.length, 1, 'nothing is sent without --yes');
  const refusedFetch = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ detail: 'one is on hold already' }) });
  const ref = await run(['act', 'one', 'hold'], { fetch: refusedFetch }); assert.equal(ref.code, 1); assert.match(ref.out, /refused: one is on hold already/);
});

await t('axf pipeline service <id> on|off|run: the switch, POSTed to the REST route; off needs --yes', async () => {
  assert.deepEqual(CLI.requestOf('service', { id: 'gate-drill', action: 'run' }), { method: 'POST', path: '/api/pipeline/service/gate-drill', query: {}, body: { action: 'run' } });
  assert.deepEqual(CLI.requestOf('service', { id: 'lander', action: 'off', yes: true }).body, { action: 'off', confirm: true });
  assert.throws(() => CLI.requestOf('service', { id: 'lander', action: 'off' }), /say --yes/);
  assert.throws(() => CLI.requestOf('service', { id: 'lander', action: 'restart' }), /usage: axf pipeline service <id> on\|off\|run/);
  const calls = [];
  const fetch = async (url, init = {}) => { calls.push({ path: new URL(url).pathname, method: init.method, body: JSON.parse(init.body) }); return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, id: 'gate-drill', action: 'run', requested: '2026-12-01T12:00:00.000Z', say: 'Asked the VPS to run Gate drill now: it does so within seconds.' }) }; };
  const r = await run(['service', 'gate-drill', 'run'], { fetch });
  assert.equal(r.code, 0); assert.match(r.out, /^Asked the VPS to run Gate drill now/);
  assert.deepEqual(calls, [{ path: '/api/pipeline/service/gate-drill', method: 'POST', body: { action: 'run' } }]);
  const no = await run(['service', 'lander', 'off'], { fetch }); assert.equal(no.code, 2); assert.equal(calls.length, 1, 'nothing is sent without --yes');
  const refuse = async () => ({ ok: false, status: 404, text: async () => JSON.stringify({ detail: 'no pipeline service "nope"' }) });
  const bad = await run(['service', 'nope', 'on'], { fetch: refuse }); assert.equal(bad.code, 1); assert.match(bad.out, /no pipeline service "nope"/);
});

console.log(`pipeline-cli: ${n} checks passed`);
