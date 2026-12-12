#!/usr/bin/env node
/**
 * Passes plugin self-test (Node): the approval rules core, the rules CLI against a fake axHub (read with the hub
 * token, stage add / edit / move / off / on / remove, then the browser's save PUT on the session cookie, and the draft
 * after it), the row menus, and that only a person's tap saves.
 *
 *   node apps/console-web/plugins/passes-dialog/test.mjs
 */
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from './web/rules-core.mjs';
import * as cli from './rules.mjs';

let n = 0;
const ok = (cond, msg) => { if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); } n++; console.log(`  ✓ ${msg}`); };

console.log('passes self-test');

/* ---------------------------------------------------------------- the core */
const tool = (name, extra = {}) => ({ name, policy: 'veto', ...extra });
const table = () => ({
  veto: { defaultSeconds: 90, min: 10, max: 1800 },
  services: [
    { namespace: 'vps', displayName: 'VPS', rules: [{ match: 'run', policy: 'veto' }], tools: [tool('run'), tool('launch'), tool('read', { policy: 'allow' })] },
    { namespace: 'axf-console', displayName: 'Dev Console', rules: [{ match: '*', policy: 'allow' }], tools: [tool('a_read', { policy: 'allow' }), tool('b_write', { explicit: 'veto' })] },
  ],
});
let d = core.stage({}, table(), { op: 'add', service: 'vps', rule: { match: 'launch', policy: 'veto', vetoSeconds: '60' } });
ok(d.vps.rules.length === 2 && d.vps.rules[1].vetoSeconds === 60, 'add: a rule with a hold, text seconds become a number');
d = core.stage(d, table(), { op: 'add', service: 'axf-console', rule: { match: 'b_*', policy: 'deny' } });
ok(d['axf-console'].rules[0].match === 'b_*' && d['axf-console'].rules[1].match === '*', 'add: a new rule goes above a closing catch-all');
d = core.stage(d, table(), { op: 'toggle', service: 'vps', index: 0, on: false });
ok(d.vps.rules[0].off === true, 'toggle: rule 1 off');
let v = core.view({ hub: 'h', available: true, table: table() }, { services: d });
const vps = v.services.find((s) => s.service === 'vps');
ok(vps.rules[0].off && vps.rules[0].decides === 0 && vps.rules[1].decides === 1, 'an off rule decides nothing; the next rule takes its tools');
ok(JSON.stringify(v.save.rules.find((r) => r.service === 'vps').rules) === JSON.stringify([{ match: 'launch', policy: 'veto', vetoSeconds: 60 }]), 'save body leaves off rules out');
d = core.stage(d, table(), { op: 'move', service: 'vps', index: 1, to: 0 });
ok(d.vps.rules[0].match === 'launch' && d.vps.rules[1].off, 'move: reorder keeps the off mark');
d = core.stage(d, table(), { op: 'edit', service: 'vps', index: 0, rule: { vetoSeconds: null, policy: 'confirm' } });
ok(d.vps.rules[0].policy === 'confirm' && d.vps.rules[0].vetoSeconds === undefined, 'edit: change the decision, clear the hold');
let threw = '';
try { core.stage(d, table(), { op: 'edit', service: 'vps', index: 0, rule: { match: 'two words' } }); } catch (e) { threw = e.message; }
ok(/no spaces/.test(threw), 'edit: a bad pattern is refused with the reason');
d = core.stage(d, table(), { op: 'saved' });
ok(d.vps && d.vps.rules.some((r) => r.off) && !d['axf-console'], 'after a save the draft keeps only the services with off rules');
// axHub changed on its own side: a draft that only parks off rules follows it
const moved = table(); moved.services[0].rules = [{ match: 'launch', policy: 'confirm' }, { match: 'deploy', policy: 'veto' }];
v = core.view({ hub: 'h', available: true, table: moved }, { services: d });
ok(v.services[0].rules.map((r) => r.match).join(',') === 'launch,run,deploy' && v.services[0].rules[1].off && !v.services[0].changed, 'a draft of only off rules follows edits made on axHub, off rules stay at their places');
d = core.stage({ vps: { rules: [{ match: 'x', policy: 'deny', off: true }, { match: 'run', policy: 'confirm' }], clearOwn: true, base: [{ match: 'run', policy: 'veto' }] } }, table(), { op: 'discard' });
ok(d.vps?.rules.map((r) => `${r.match}:${r.policy}${r.off ? ':off' : ''}`).join() === 'x:deny:off,run:veto' && !d.vps.clearOwn, 'discard drops edits but keeps off rules parked');
ok(core.matches('b_*', 'b_write') && !core.matches('b_*', 'a_b_write') && core.matches('*_run', 'console_run'), 'pattern matching is the hub\'s (* only, whole name)');

/* ---------------------------------------------------------------- the CLI against a fake axHub */
const TOKEN = 'tok-123';
const SESSION = 'axhub_session=brett';
let hubTable = table();
const puts = [];
const hub = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.url !== '/auth/api/policy') return send(404, {});
    if (req.method === 'GET') return req.headers.authorization === `Bearer ${TOKEN}` ? send(200, hubTable) : send(401, { error: { code: 'unauthenticated' } });
    if (req.method === 'PUT') {
      // a bearer never writes policy: only the signed-in session does
      if (req.headers.authorization || req.headers.cookie !== SESSION) return send(401, { error: { code: 'unauthenticated' } });
      const b = JSON.parse(body);
      puts.push(b);
      for (const r of b.rules ?? []) hubTable.services.find((s) => s.namespace === r.service).rules = r.rules;
      return send(200, { ok: true });
    }
    send(405, {});
  });
});
await new Promise((r) => hub.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${hub.address().port}`;
const dir = mkdtempSync(join(tmpdir(), 'passes-test-'));
const env = { ...process.env, AXHUB_URL: `${base}/mcp`, AXHUB_TOKEN: TOKEN, AXF_PASSES_DIR: dir, HOME: dir };
const run = async (...argv) => { let out = ''; const code = await cli.main([...argv, '--json'], { env, out: (s) => { out += s; }, err: () => {} }); return { code, j: JSON.parse(out) }; };
try {
  let r = await run('status');
  ok(r.code === 0 && r.j.available && r.j.services.length === 2 && r.j.hub === base, 'status reads axHub\'s live rules with the hub token (/mcp dropped from the address)');
  const noTok = { ...env, AXHUB_TOKEN: '' };
  let out = ''; await cli.main(['status', '--json'], { env: noTok, out: (s) => { out += s; } });
  ok(JSON.parse(out).available === false && /No axHub token/.test(JSON.parse(out).message), 'no hub token: says so, never a stale copy');
  r = await run('add', 'vps', 'deploy', 'veto', '120');
  ok(r.j.staged && r.j.pending === 1 && r.j.services[0].rules[1].match === 'deploy', 'add stages into the draft');
  ok(hubTable.services[0].rules.length === 1, 'staging never touches axHub');
  r = await run('edit', 'vps', '2', 'match', 'deploy_*');
  ok(r.j.services[0].rules[1].match === 'deploy_*', 'edit (1-based rule number)');
  r = await run('move', 'vps', '2', '1');
  ok(r.j.services[0].rules[0].match === 'deploy_*', 'move');
  r = await run('off', 'vps', '2');
  ok(r.j.services[0].rules[1].off && r.j.off === 1, 'off');
  r = await run('on', 'vps', '2');
  ok(!r.j.services[0].rules[1].off, 'on');
  r = await run('add', 'vps', 'tmp', 'deny');
  r = await run('remove', 'vps', '3');
  ok(r.j.services[0].rules.map((x) => x.match).join(',') === 'deploy_*,run', 'remove');
  r = await run('off', 'vps', '2');
  r = await run('save');
  ok(r.code !== 0 && r.j.code === 'forbidden', 'the CLI can\'t save: only Brett\'s click does');
  // the browser's save: PUT on the session cookie, never the token
  const st = (await run('status')).j;
  const seen = [];
  const browserFetch = (url, init) => { seen.push({ url, init }); return fetch(url, { ...init, headers: { ...init.headers, cookie: SESSION } }); };
  const put = await core.putRules(st.hub, st.save, { fetch: browserFetch });
  ok(put.ok && seen[0].init.method === 'PUT' && seen[0].init.credentials === 'include' && !seen[0].init.headers.Authorization, 'save goes from the browser on the session (credentials included, no token)');
  ok(JSON.stringify(hubTable.services[0].rules) === JSON.stringify([{ match: 'deploy_*', policy: 'veto', vetoSeconds: 120 }]), 'axHub got the on rules only (rule 2 is off)');
  r = await run('stage', '--op', JSON.stringify({ op: 'saved' }));
  ok(r.j.pending === 0 && r.j.off === 1 && r.j.services[0].rules[1].match === 'run' && r.j.services[0].rules[1].off, 'after the save: nothing pending, the off rule is still listed');
  const bad = await core.putRules(st.hub, st.save, { fetch: (u, i) => fetch(u, i) });
  ok(!bad.ok && bad.code === 'unauthenticated', 'a save without the session is refused by the hub');
  r = await run('stage', '--op', '{"op":"nope"}');
  ok(r.code === 2 && r.j.ok === false, 'an unknown op is refused');
} finally {
  hub.close();
  rmSync(dir, { recursive: true, force: true });
}

/* ---------------------------------------------------------------- row menus */
const { rowMenu } = await import('./web/core.ts').catch(() => ({ rowMenu: null }));
if (rowMenu) {
  const m = rowMenu('rule|vps|1|0|1');
  ok(m.map((x) => x.id).join(',') === 'edit,toggle,sep-remove,remove' && m.every((x) => !x.action || x.action.startsWith('passes.')), 'a rule\'s menu: only that rule\'s actions (first and last: no up / down)');
  ok(rowMenu('rule|vps|2|1|0').some((x) => x.action === 'passes.rules.on:vps:2'), 'an off rule offers Turn on');
  ok(rowMenu('veto|all').map((x) => x.action).join() === 'passes.ask:revoke-veto:all', 'a veto pass: End, asked first');
  ok(rowMenu('hub|abc|0').length === 0 && rowMenu('').length === 0, 'nothing to do = no menu');
} else console.log('  - row menu checks skipped (run with tsx to import core.ts)');

console.log(`passes: ${n} checks passed`);
