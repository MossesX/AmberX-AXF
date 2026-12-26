#!/usr/bin/env node
/**
 * The carrier of the new console's phone notices (the Phone Connect plugin's host part, apps/devconsole/plugins/phone-connect).
 *
 * The console's container reaches nothing outside and holds no hub token. So what it has to tell the phone waits there
 * as rows, and this script, on the VPS host, carries them: it asks the console what waits (`phone-connect.outbox`),
 * sends each notice to the paired phone through axHub's phone service (`phone.notify`, the road Phone Connect's
 * contract names: framework/spec/PHONE-CONNECT.md), and tells the console what happened (`phone-connect.sent`).
 *
 *   node deploy/devconsole-phone.mjs pass      one pass: take what waits, send it, report
 *   node deploy/devconsole-phone.mjs loop      four passes, 15 seconds apart (what the cron line runs every minute)
 *   node deploy/devconsole-phone.mjs status    what the console says of its phone notices (reads only)
 *
 * It asks the console inside the console's own container (`docker exec … node -e`), where the wall secret signs one
 * request to 127.0.0.1 and never leaves; `AXF_PHONE_DOOR=http://127.0.0.1:<port>` (loopback only) asks a console on
 * this machine instead (the tests' one). It keeps nothing between passes: a notice it took and never reported is
 * handed out again by the console two minutes later, and the console counts the tries.
 *
 * Settings, from the environment or the root-only env files (never printed):
 *
 *   AXHUB_TOKEN, AXHUB_URL           the hub and this host's token for it (/etc/devconsole/phone.env, else the
 *                                    pipeline's /etc/devconsole/pipeline.env)
 *   AXF_PHONE_NOTIFY_TOOL            the hub tool that reaches the phone (phone.notify)
 *   AXF_PHONE_NOTIFY_ARGS            its arguments as JSON, with {kind} {title} {body} {url} {priority} {type} filled in
 *   AXF_DEVCONSOLE_CONTAINER, AXF_DEVCONSOLE_DOMAIN   the console's container and host name
 *
 * With no token, or a hub that refuses, nothing is lost and nothing is silent: the notice goes back with the reason,
 * the console tries it again and then shows it as not sent, with why, on the Phone Connect page.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';

export const PLUGIN = 'phone-connect';
export const DEFAULT_TOOL = 'phone.notify';
export const DEFAULT_ARGS = '{"kind":"{kind}","title":"{title}","body":"{body}","url":"{url}","priority":"{priority}","notifyId":"devconsole.{type}"}';
export const ENV_FILES = ['/etc/devconsole/phone.env', '/etc/devconsole/pipeline.env'];
export const PASSES = 4;
export const GAP_MS = 15_000;
const WHO = 'phone-carrier';
const BODY_MAX = 60 * 1024;

// Run inside the console's container: one signed request to its own port. The secret never leaves the container.
const SIGNED_CALL = `
const { createHmac } = require("node:crypto"); const http = require("node:http");
const secret = (process.env.AMBERX_WALL_SECRET || "").trim(); const host = process.argv[1]; const who = process.argv[2]; const port = process.env.PORT || 7310;
let body = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (d) => { body += d; });
process.stdin.on("end", () => {
  const ts = Math.floor(Date.now() / 1000);
  const sig = "v1." + ts + "." + createHmac("sha256", secret).update(["v1", ts, who, "admin", "*", host.toLowerCase()].join("|")).digest("hex");
  const say = (status, text) => { process.stdout.write(JSON.stringify({ status, body: text })); };
  const r = http.request({ host: "127.0.0.1", port, path: "/api/shell/run", method: "POST", headers: { host, "content-type": "application/json", "content-length": Buffer.byteLength(body),
    "x-auth-via": "session", "x-auth-user": who, "x-auth-role": "admin", "x-auth-perms": "*", "x-auth-sig": sig } },
    (res) => { let out = ""; res.setEncoding("utf8"); res.on("data", (d) => { out += d; }); res.on("end", () => say(res.statusCode, out)); });
  r.on("error", (e) => say(0, String(e && e.message || e)));
  r.end(body);
});
`;

/** A value from the environment, else from the first env file on the host that has it. Never printed. */
export function setting(name, env = process.env, files = (env.AXF_PHONE_ENV ? [env.AXF_PHONE_ENV] : ENV_FILES)) {
  const t = String(env[name] ?? '').trim();
  if (t) return t;
  for (const f of files) {
    let lines = [];
    try { lines = existsSync(f) ? readFileSync(f, 'utf8').split('\n') : []; } catch { lines = []; }
    for (const line of lines) if (line.startsWith(`${name}=`)) { const v = line.slice(name.length + 1).trim().replace(/^['"]|['"]$/g, ''); if (v) return v; }
  }
  return '';
}

export class Unreachable extends Error {}

/** One way to run a command of the console's shell. */
export function door(env = process.env) {
  const url = String(env.AXF_PHONE_DOOR ?? '').trim().replace(/\/+$/, '');
  const container = env.AXF_DEVCONSOLE_CONTAINER || 'devconsole';
  const domain = env.AXF_DEVCONSOLE_DOMAIN || 'devconsole.amberxai.com';
  if (url && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(url)) throw new Error('AXF_PHONE_DOOR is a console on this machine (http://127.0.0.1:<port>); the live one is asked inside its container');
  async function ask(payload) {
    if (url) {
      try {
        const r = await fetch(`${url}/api/shell/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload, signal: AbortSignal.timeout(30_000) });
        return { status: r.status, body: await r.text() };
      } catch (e) { throw new Unreachable(`the console at ${url} did not answer (${e?.name || 'error'})`); }
    }
    const out = spawnSync('docker', ['exec', '-i', container, 'node', '-e', SIGNED_CALL, domain, WHO], { input: payload, encoding: 'utf8', timeout: 40_000 });
    if (out.error || out.status !== 0) throw new Unreachable(`the ${container} container could not be asked (${out.error?.code || String(out.stderr || '').trim().slice(0, 160) || `exit ${out.status}`})`);
    try { const got = JSON.parse(out.stdout || 'null'); return { status: Number(got.status), body: String(got.body) }; } catch { throw new Unreachable(`the ${container} container answered something that is not an answer`); }
  }
  return {
    how: url || `the ${container} container`,
    /** Run one command; answers the shell's answer (`ok` true or false). Throws Unreachable when the console is away. */
    async run(command, args = {}) {
      const payload = JSON.stringify({ command, args });
      if (Buffer.byteLength(payload) > BODY_MAX) return { ok: false, code: 'invalid', message: `${command}: the call is over ${BODY_MAX / 1024} KB` };
      const { status, body } = await ask(payload);
      if (status === 0 || status >= 502) throw new Unreachable(`the console did not answer (${status || 'no connection'})`);
      try { const v = JSON.parse(body); if (v && typeof v === 'object') return v; } catch { /* below */ }
      throw new Unreachable(`the console answered ${status} with something that is not an answer`);
    },
  };
}

/** The tool's arguments for one notice: every string of the template with its {fields} filled in; empty ones left out. */
export function fill(template, n) {
  const map = { kind: n.wire || 'fyi', type: n.kind || 'note', title: n.title || '', body: n.body || '', url: n.url || '', priority: n.priority || 'normal' };
  const walk = (v) => {
    if (typeof v === 'string') return v.replace(/\{(kind|type|title|body|url|priority)\}/g, (_m, k) => map[k]);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]).filter(([, x]) => x !== ''));
    return v;
  };
  return walk(template);
}

export class HubRefused extends Error {
  constructor(message, retryable = true) { super(message); this.retryable = retryable; }
}

/**
 * One `call` on axHub (MCP over https, this host's own token, sent nowhere else). Answers the hub's words; a call the
 * hub holds for its countdown counts as sent (the hub runs it). Throws HubRefused when the hub refuses or is away.
 */
export async function hubCall(tool, args, reason, o = {}) {
  const url = (o.url || 'https://axhub.amberxai.com').replace(/\/+$/, '');
  const fetchIt = o.fetch ?? fetch;
  if (!o.token) throw new HubRefused('this host has no axHub token (AXHUB_TOKEN in /etc/devconsole/phone.env)', true);
  if (!url.startsWith('https://') && !o.insecure) throw new HubRefused('the axHub address is not https', false);
  async function rpc(method, params, sid = '') {
    let r;
    try {
      r = await fetchIt(`${url}/mcp`, {
        method: 'POST', signal: AbortSignal.timeout(o.timeoutMs ?? 40_000),
        headers: { authorization: `Bearer ${o.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-axhub-session': 'devconsole-phone-carrier', ...(sid ? { 'mcp-session-id': sid } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
    } catch (e) { throw new HubRefused(`axHub could not be reached (${e?.name || 'error'})`, true); }
    if (!r.ok) throw new HubRefused(`axHub refused the call (${r.status})`, r.status >= 500 || r.status === 429);
    const raw = await r.text();
    const next = r.headers.get('mcp-session-id') || sid;
    let msgs;
    try {
      msgs = /^\s*(event:|data:)/.test(raw) ? raw.split('\n').filter((l) => l.startsWith('data:') && l.slice(5).trim()).map((l) => JSON.parse(l.slice(5))) : [JSON.parse(raw || '{}')];
    } catch { throw new HubRefused('axHub answered something that is not an answer', true); }
    const msg = [...msgs].reverse().find((m) => m && (m.result !== undefined || m.error !== undefined)) ?? {};
    if (msg.error) throw new HubRefused(String(msg.error.message || 'axHub error').slice(0, 300), false);
    return [msg.result ?? {}, next];
  }
  const [, sid] = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'axf-devconsole-phone-carrier', version: '1' } });
  const [res] = await rpc('tools/call', { name: 'call', arguments: { tool, arguments: args, reason } }, sid);
  const text = (Array.isArray(res.content) ? res.content : []).map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('\n');
  if (res.isError && !/held/.test(text)) {
    // the phone being away is worth another try; a tool the hub does not have is not
    throw new HubRefused(text.slice(0, 300) || 'axHub answered an error', /offline|unavailable|timeout|temporar|try again/i.test(text));
  }
  return text;
}

/** One pass. Answers what it did; throws Unreachable when the console is away (the next pass tries again). */
export async function pass(o = {}) {
  const env = o.env ?? process.env;
  const d = o.door ?? door(env);
  const tool = setting('AXF_PHONE_NOTIFY_TOOL', env) || DEFAULT_TOOL;
  let template;
  try { template = JSON.parse(setting('AXF_PHONE_NOTIFY_ARGS', env) || DEFAULT_ARGS); } catch { template = JSON.parse(DEFAULT_ARGS); }
  const token = setting('AXHUB_TOKEN', env);
  const url = setting('AXHUB_URL', env);
  const took = await d.run(`${PLUGIN}.outbox`, { host: hostname().slice(0, 80), tool, note: token ? '' : 'no axHub token on the host' });
  if (!took.ok) return { ok: false, sent: 0, failed: 0, said: `the console did not hand out its notices: ${took.message || took.code}` };
  const notices = Array.isArray(took.notices) ? took.notices : [];
  if (!notices.length) return { ok: true, sent: 0, failed: 0, said: took.on === false ? 'phone notices are off' : 'nothing is waiting' };
  const results = [];
  for (const n of notices) {
    try {
      await (o.hubCall ?? hubCall)(tool, fill(template, n), { title: `Phone notice: ${String(n.title).slice(0, 100)}`, description: 'The new Dev Console tells the paired phone what a build did. It only shows this one notice on the phone.' }, { token, url, fetch: o.fetch, insecure: o.insecure });
      results.push({ id: n.id, ok: true, how: tool });
    } catch (e) {
      results.push({ id: n.id, ok: false, error: `${tool}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300), retryable: e instanceof HubRefused ? e.retryable : true });
    }
  }
  const told = await d.run(`${PLUGIN}.sent`, { results });
  const sent = results.filter((r) => r.ok).length;
  return { ok: told.ok === true, sent, failed: results.length - sent, said: told.ok ? `${sent} sent, ${results.length - sent} not (${told.said || ''})` : `sent ${sent}, but the console did not take the report: ${told.message || told.code}` };
}

const stamp = () => new Date().toISOString();

async function main(argv) {
  const mode = argv[0] ?? 'pass';
  if (mode === 'status') {
    const r = await door().run(`${PLUGIN}.status`);
    console.log(r.ok ? r.said : `the console did not answer: ${r.message || r.code}`);
    return r.ok ? 0 : 1;
  }
  if (mode !== 'pass' && mode !== 'loop') { console.error('usage: devconsole-phone.mjs pass | loop | status'); return 2; }
  const times = mode === 'loop' ? PASSES : 1;
  for (let i = 0; i < times; i++) {
    try {
      const r = await pass();
      // a pass with nothing to do says nothing: the log holds what was carried
      if (r.sent || r.failed || !r.ok) console.log(`[devconsole-phone] ${stamp()} ${r.said}`);
    } catch (e) {
      if (e instanceof Unreachable) { console.log(`[devconsole-phone] ${stamp()} ${e.message}; trying again next pass`); } else throw e;
    }
    if (i < times - 1) await new Promise((r) => setTimeout(r, GAP_MS));
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`[devconsole-phone] ${stamp()} ${e?.message || e}`); process.exit(1); });
}
