#!/usr/bin/env node
/**
 * The carrier of the new console's phone notices (deploy/devconsole-phone.mjs), against the real Phone Connect plugin
 * (its test console over loopback) and a stand-in for axHub.
 *
 *   node deploy/devconsole-phone.test.mjs
 *
 * Fails when:
 *   - a waiting notice does not reach the hub's phone tool with its title, words, page and priority, or the console
 *     is not told it was sent
 *   - a notice the hub could not deliver is dropped, or is not tried again and then shown as not sent with why
 *   - a host with no hub token loses a notice or hides why
 *   - the hub's token is sent anywhere but the hub, or the console is asked anywhere but on this machine
 *   - a console that is away breaks the pass
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ARGS, DEFAULT_TOOL, HubRefused, Unreachable, door, fill, hubCall, pass, setting } from './devconsole-phone.mjs';

const here = dirname(fileURLToPath(import.meta.url));
let passed = 0; let failed = 0;
const check = (name, ok, detail = '') => { if (ok) passed++; else { failed++; console.error(`FAIL ${name}${detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)}` : ''}`); } };

const TOKEN = 'hub-token-for-the-carrier-0123456789';

/** A stand-in for axHub's /mcp: records every call, answers what `mode` says. */
async function fakeHub() {
  const calls = []; const seen = [];
  const state = { mode: 'ok' };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization });
      const msg = JSON.parse(body);
      const send = (result, sse = false) => {
        const out = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result });
        res.writeHead(200, { 'content-type': sse ? 'text/event-stream' : 'application/json', 'mcp-session-id': 's1' });
        res.end(sse ? `event: message\ndata: ${out}\n\n` : out);
      };
      if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401); res.end('{}'); return; }
      if (msg.method === 'initialize') return send({ protocolVersion: '2025-06-18', capabilities: {} });
      calls.push(msg.params.arguments);
      if (state.mode === 'offline') return send({ isError: true, content: [{ type: 'text', text: 'offline: Galaxy S26 Ultra is offline: last seen 12 min ago.' }] });
      if (state.mode === 'no-tool') return send({ isError: true, content: [{ type: 'text', text: 'not_found: no such tool phone.notify' }] });
      if (state.mode === 'held') return send({ isError: true, content: [{ type: 'text', text: '{"held": true, "job_id": "j1"}' }] });
      if (state.mode === 'down') { res.writeHead(503); res.end('{}'); return; }
      return send({ content: [{ type: 'text', text: '{"ok": true, "status": "shown"}' }] }, true);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, seen, state, close: () => new Promise((r) => server.close(r)) };
}

/** The Phone Connect plugin's own test console (the real plugin on the real shell), over loopback. */
async function testConsole() {
  const plugin = resolve(here, '../apps/devconsole/plugins/phone-connect'); // axf-not-plugin:phone-connect (the new console's own plugin folder)
  const child = spawn('npx', ['-y', 'tsx', resolve(plugin, 'phone-connect.test.ts'), 'serve', '0'], { stdio: ['ignore', 'pipe', 'inherit'] }); // axf-not-plugin:phone-connect
  const url = await new Promise((done, bad) => {
    let out = '';
    const t = setTimeout(() => bad(new Error('the test console did not start in 60 s')), 60_000);
    child.stdout.on('data', (d) => { out += d; const m = /http:\/\/127\.0\.0\.1:\d+/.exec(out); if (m) { clearTimeout(t); done(m[0]); } });
    child.on('exit', (code) => bad(new Error(`the test console ended (${code})`)));
  });
  return { url, stop: async () => { try { await fetch(`${url}/test/stop`, { method: 'POST' }); } catch { /* gone */ } child.kill(); } };
}

async function main() {
  /* ---------------------------------------------------------------- the small parts */
  const n = { id: 'x', kind: 'failed', wire: 'alert', priority: 'high', title: 'Failed: Fix the banner', body: 'It failed.', url: 'https://devconsole.amberxai.com/' };
  const args = fill(JSON.parse(DEFAULT_ARGS), n);
  check('the tool is told the kind, the words, the page and the priority', args.kind === 'alert' && args.title === n.title && args.body === n.body && args.url === n.url && args.priority === 'high' && args.notifyId === 'devconsole.failed', args);
  check('an empty field is left out', !('url' in fill(JSON.parse(DEFAULT_ARGS), { ...n, url: '' })));
  check('a setting comes from the environment first, then the env file, and is never guessed', setting('X', { X: ' a ' }, []) === 'a' && setting('X', {}, ['/nonexistent']) === '');
  let refusedDoor = false;
  try { door({ AXF_PHONE_DOOR: 'https://devconsole.amberxai.com' }); } catch { refusedDoor = true; }
  check('the console is asked only on this machine', refusedDoor);
  let noToken = null;
  try { await hubCall(DEFAULT_TOOL, {}, { title: 't', description: 'd' }, {}); } catch (e) { noToken = e; }
  check('no token: the hub is not called, and it says why', noToken instanceof HubRefused && /no axHub token/.test(noToken.message) && noToken.retryable === true);
  let notHttps = null;
  try { await hubCall(DEFAULT_TOOL, {}, { title: 't', description: 'd' }, { token: TOKEN, url: 'http://axhub.example' }); } catch (e) { notHttps = e; }
  check('the token is never sent over plain http', notHttps instanceof HubRefused && /https/.test(notHttps.message));
  let away = null;
  try { await pass({ env: { AXF_PHONE_DOOR: 'http://127.0.0.1:9' } }); } catch (e) { away = e; }
  check('a console that is away ends the pass quietly', away instanceof Unreachable);

  /* ---------------------------------------------------------------- end to end */
  const hub = await fakeHub();
  const con = await testConsole();
  const env = { AXF_PHONE_DOOR: con.url, AXHUB_URL: hub.url, AXHUB_TOKEN: TOKEN, AXF_PHONE_ENV: '/nonexistent' };
  const d = door(env);
  try {
    const idle = await pass({ env, insecure: true });
    check('nothing waiting: nothing is sent', idle.ok && idle.sent === 0 && hub.calls.length === 0, idle);
    check('asking is the carrier\'s check-in', (await d.run('phone-connect.status')).carrier?.tool === DEFAULT_TOOL);

    await d.run('phone-connect.tell', { title: 'the build landed', body: 'All green.', kind: 'landed', key: 'k1' });
    const one = await pass({ env, insecure: true });
    check('a waiting notice goes to the hub\'s phone tool', one.ok && one.sent === 1 && hub.calls.length === 1 && hub.calls[0].tool === DEFAULT_TOOL, one);
    const sentArgs = hub.calls[0]?.arguments ?? {};
    check('with its words, its page and what it is', sentArgs.title === 'The build landed' && sentArgs.body === 'All green.' && sentArgs.kind === 'fyi' && sentArgs.notifyId === 'devconsole.landed' && sentArgs.url === 'https://devconsole.amberxai.com/', sentArgs);
    check('the hub is told what the call is for', /Phone notice: The build landed/.test(hub.calls[0]?.reason?.title ?? ''));
    const after = (await d.run('phone-connect.notices')).notices;
    check('the console says it was sent, and how', after[0].state === 'sent' && after[0].how === DEFAULT_TOOL, after[0]);
    check('it is not sent twice', (await pass({ env, insecure: true })).sent === 0 && hub.calls.length === 1);
    check('the token went to the hub and nowhere else', hub.seen.every((s) => s.auth === `Bearer ${TOKEN}` && s.url === '/mcp'));

    // the phone is away: tried again, then shown as not sent
    hub.state.mode = 'offline';
    await d.run('phone-connect.settings.set', { key: 'tries', value: 2 });
    await d.run('phone-connect.tell', { title: 'a step is stuck', kind: 'stuck', key: 'k2' });
    const off1 = await pass({ env, insecure: true });
    const waiting = (await d.run('phone-connect.notices', { state: 'queued' })).notices;
    check('the phone away: the notice waits, with why', off1.failed === 1 && waiting.length === 1 && /offline/.test(waiting[0].error), waiting);
    await pass({ env, insecure: true });
    await pass({ env, insecure: true });
    const gone = (await d.run('phone-connect.notices', { state: 'failed' })).notices;
    check('after its tries it shows as not sent, with why', gone.length === 1 && /offline/.test(gone[0].error) && gone[0].tries === 2, gone);
    check('and the console says notices are not getting through', (await d.run('phone-connect.status')).state === 'failing');

    // back: sent again by voice
    hub.state.mode = 'ok';
    await d.run('phone-connect.retry');
    const back = await pass({ env, insecure: true });
    check('sent again once the phone is back', back.sent === 1 && (await d.run('phone-connect.notices', { state: 'failed' })).count === 0);

    // a held veto call counts as sent: the hub runs it
    hub.state.mode = 'held';
    await d.run('phone-connect.tell', { title: 'held', key: 'k3' });
    check('a call the hub holds counts as sent', (await pass({ env, insecure: true })).sent === 1);

    // a tool the hub does not have is not worth another try
    hub.state.mode = 'no-tool';
    await d.run('phone-connect.settings.set', { key: 'tries', value: 5 });
    await d.run('phone-connect.tell', { title: 'no tool', key: 'k4' });
    await pass({ env, insecure: true });
    const noTool = (await d.run('phone-connect.notices', { state: 'failed' })).notices;
    check('a tool the hub does not have fails at once, with the hub\'s words', noTool.length === 1 && /no such tool/.test(noTool[0].error) && noTool[0].tries === 1, noTool);

    // the hub is down: tried again
    hub.state.mode = 'down';
    await d.run('phone-connect.tell', { title: 'hub down', key: 'k5' });
    await pass({ env, insecure: true });
    check('a hub that is down is tried again', (await d.run('phone-connect.notices', { state: 'queued' })).count === 1);

    // no token on the host
    hub.state.mode = 'ok';
    const before = hub.calls.length;
    const bare = await pass({ env: { ...env, AXHUB_TOKEN: '' }, insecure: true });
    const stillWaiting = (await d.run('phone-connect.notices', { state: 'queued' })).notices;
    check('no token on the host: nothing is lost, and the notice says why', bare.failed === 1 && hub.calls.length === before && stillWaiting.length === 1 && /no axHub token/.test(stillWaiting[0].error), stillWaiting);
    check('the console shows the carrier has no token', /no axHub token/.test((await d.run('phone-connect.status')).carrier?.note ?? ''));
  } finally {
    await con.stop();
    await hub.close();
  }
  console.log(`devconsole-phone: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
