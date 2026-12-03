/** node --test deploy/lander/fix-merge-alert.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alertFixMergeFailed, fixMergeAlert, hubPayload, defaultSend, checkLine, NOTIFY_TYPE, ALERT_SOURCE, KEY_PREFIX, STATUS, FALLBACK_LINK } from './fix-merge-alert.mjs';

const ARGS = {
  build: { id: 'demo-build-ab12', title: 'Demo build' },
  failedChecks: [{ name: 'lander tests', why: '2 of 310 failed' }, 'console health: /api/health answered 502'],
  revertSha: '0123456789abcdef0123456789abcdef01234567',
  fixBuild: 'fix-demo-build-ab12-1',
};

test('one alert through the injected sender: what broke, what was done, the row link', async () => {
  const got = [];
  const r = await alertFixMergeFailed({ ...ARGS, send: async (a) => { got.push(a); return true; } });
  assert.equal(got.length, 1);
  assert.deepEqual(r, { sent: true, key: got[0].key, alert: got[0] });
  const a = got[0];
  assert.equal(a.source, ALERT_SOURCE); assert.equal(a.severity, 'error');
  assert.equal(a.key, `${KEY_PREFIX}demo-build-ab12:0123456789ab`);
  assert.equal(a.link, 'row:demo-build-ab12');
  assert.match(a.title, /^Fix merge failed, reverted: Demo build$/);
  assert.match(a.body, /What broke: the smoke test on main failed/);
  assert.match(a.body, /• lander tests: 2 of 310 failed/);
  assert.match(a.body, /• console health: \/api\/health answered 502/);
  assert.match(a.body, /What was done: the merge is reverted on main \(0123456789\); the build's status is fix-merge-failed; it is handed to Fable fix build fix-demo-build-ab12-1\./);
  assert.deepEqual(a.meta, { kind: NOTIFY_TYPE, build: 'demo-build-ab12', target: 'row:demo-build-ab12', status: STATUS, failed: 2, revertSha: ARGS.revertSha, fixBuild: 'fix-demo-build-ab12-1' });
  // the hub's meta takes flat values only, under 2000 characters
  assert.ok(Object.values(a.meta).every((v) => ['string', 'number', 'boolean'].includes(typeof v)));
  assert.ok(JSON.stringify(a.meta).length < 2000 && a.body.length <= 1500 && a.title.length <= 200);
});

test('ids as plain strings, no checks named, no revert sha, no fix build', () => {
  const a = fixMergeAlert({ build: 'b1' });
  assert.equal(a.key, `${KEY_PREFIX}b1`); assert.equal(a.link, 'row:b1'); assert.match(a.title, /: b1$/);
  assert.match(a.body, /no check named/); assert.match(a.body, /reverted on main; .*handed to a Fable fix build\./);
  assert.equal(a.meta.failed, 0); assert.ok(!('revertSha' in a.meta) && !('fixBuild' in a.meta));
});

test('a long list of failing checks is cut, with the count kept', () => {
  const a = fixMergeAlert({ build: 'b1', failedChecks: Array.from({ length: 12 }, (_, i) => `check ${i}`) });
  assert.equal(a.body.split('\n').filter((l) => l.startsWith('• ')).length, 9);
  assert.match(a.body, /• and 4 more/); assert.equal(a.meta.failed, 12);
});

test('checkLine: strings, objects, junk', () => {
  assert.equal(checkLine(' a\n b '), 'a b');
  assert.equal(checkLine({ id: 'pipeline', error: 'exit 1' }), 'pipeline: exit 1');
  assert.equal(checkLine({ name: 'account-switch' }), 'account-switch');
  assert.equal(checkLine(null), ''); assert.equal(checkLine(7), '');
});

test('never throws: a sender that fails, answers no, or no build id', async () => {
  const boom = await alertFixMergeFailed({ ...ARGS, send: async () => { throw new Error('console down'); } });
  assert.equal(boom.sent, false); assert.equal(boom.why, 'console down'); assert.ok(boom.key);
  const no = await alertFixMergeFailed({ ...ARGS, send: () => false });
  assert.deepEqual([no.sent, no.why], [false, 'the console did not take it']);
  let called = 0;
  const none = await alertFixMergeFailed({ failedChecks: ['x'], send: () => { called += 1; return true; } });
  assert.deepEqual([none.sent, none.why, called], [false, 'no build id', 0]);
});

test('AXF_LANDER_NOTIFY=off sends nothing by default; an injected sender still runs', async () => {
  const off = await alertFixMergeFailed({ ...ARGS, env: { AXF_LANDER_NOTIFY: 'off' } });
  assert.deepEqual([off.sent, off.why], [false, 'notify is off']);
  const on = await alertFixMergeFailed({ ...ARGS, env: { AXF_LANDER_NOTIFY: 'off' }, send: () => true });
  assert.equal(on.sent, true);
});

test('the hub payload: the row link moves to meta.target, the link is one the alerts route accepts', () => {
  const a = fixMergeAlert(ARGS); const p = hubPayload(a);
  assert.equal(p.link, FALLBACK_LINK); assert.equal(p.meta.target, 'row:demo-build-ab12');
  assert.match(p.link, /^(https?:\/\/|view:|settings:)/);
  assert.equal(hubPayload({ ...a, link: 'https://x/y' }).link, 'https://x/y');
});

test('the default sender: straight to the console with a URL and token, else inside the console container', async () => {
  const calls = [];
  const viaUrl = defaultSend({ AXF_CONSOLE_URL: 'https://console.example/', AXF_TOKEN: 't' }, { fetch: async (url, o) => { calls.push({ url, o }); return { ok: true }; } });
  assert.equal(await viaUrl(fixMergeAlert(ARGS)), true);
  assert.equal(calls[0].url, 'https://console.example/api/alerts');
  assert.equal(calls[0].o.headers.Authorization, 'Bearer t');
  assert.equal(JSON.parse(calls[0].o.body).link, FALLBACK_LINK);
  const spawned = [];
  const spawn = (cmd, args, o) => { spawned.push({ cmd, args, o }); return { status: 0, stdout: '200' }; };
  assert.equal(await defaultSend({}, { spawn })(fixMergeAlert(ARGS)), true);
  assert.deepEqual(spawned[0].args.slice(0, 3), ['exec', '-i', 'axf-console']);
  assert.equal(JSON.parse(spawned[0].o.input).key, `${KEY_PREFIX}demo-build-ab12:0123456789ab`);
  assert.ok(!spawned[0].args.join(' ').includes('demo-build'), 'the alert goes in on stdin, never on the command line');
  assert.equal(await defaultSend({}, { spawn: () => ({ status: 0, stdout: '400' }) })(fixMergeAlert(ARGS)), false);
  assert.equal(await defaultSend({ AXF_PIPELINE_CONSOLE: 'off' }, { spawn: () => { throw new Error('not reached'); } })(fixMergeAlert(ARGS)), false);
});

test('declared in a plugin notify.json (notify-types@1) with this source and key prefix', () => {
  // found by what it declares, never by folder name
  const plugins = fileURLToPath(new URL('../../apps/console-web/plugins/', import.meta.url));
  const regs = readdirSync(plugins).map((d) => join(plugins, d, 'notify.json')).filter((f) => existsSync(f)).map((f) => JSON.parse(readFileSync(f, 'utf8')));
  const owners = regs.filter((r) => (r.types ?? []).some((x) => x.id === NOTIFY_TYPE));
  assert.equal(owners.length, 1, `${NOTIFY_TYPE} is declared once`);
  const reg = owners[0];
  assert.equal(reg.$axf, 'notify-types@1');
  const t = reg.types.find((x) => x.id === NOTIFY_TYPE);
  assert.ok(t, `${NOTIFY_TYPE} is declared`);
  assert.deepEqual(t.match, { source: ALERT_SOURCE, keyPrefix: KEY_PREFIX });
  assert.equal(t.push, true); assert.equal(t.priority, 'high');
  // no other type's prefix swallows this key
  const key = fixMergeAlert(ARGS).key;
  const hits = reg.types.filter((x) => x.match?.source === ALERT_SOURCE && key.startsWith(x.match.keyPrefix || '\u0000'));
  assert.deepEqual(hits.map((x) => x.id), [NOTIFY_TYPE]);
});
