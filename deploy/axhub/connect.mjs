#!/usr/bin/env node
/**
 * connect.mjs: add ONE connection file (deploy/axhub/<name>.downstream.json, axhub-downstream@1) to axHub's list,
 * then check that axHub lists it and can reach it. One connection per run.
 *
 *   node deploy/axhub/connect.mjs <file> [sandbox|live] [--live] [--remove] [--dry-run]
 *   node deploy/axhub/connect.mjs --check          check every connection file maps to a valid axHub service
 *
 * - The target defaults to the sandbox axHub. The live axHub (axhub.amberxai.com) is refused unless --live is given.
 * - It works through axHub's own operator CLI inside the hub's container (`axhub services add|show|remove`,
 *   `axhub vault set`), the documented way to register a service; nothing is written anywhere else.
 * - The token is read from the environment only, under the variable the file names (`auth.env`), and is handed to
 *   the hub's vault on stdin and to the reach check through `docker exec -e NAME` (never an argument, never printed).
 * - axHub's container joins the file's `network` when it is not on it yet (Coolify gives it a new name on every
 *   deploy, so a redeploy of axHub needs this run again; the run is idempotent).
 * - --remove undoes it: a file with `replaces` (axf-backend) points the service back at the file it replaced;
 *   any other file's service is removed, its vault secret is left (remove it with `axhub vault remove <ref>`).
 *
 * Containers: sandbox = $AXHUB_SANDBOX_CONTAINER, else a running container named axhub-sandbox or routed to
 * axhub-sandbox.amberxai.com / sandbox-axhub.amberxai.com. live = $AXHUB_LIVE_CONTAINER, else the running container
 * routed to axhub.amberxai.com. Any other hub (james.amberxai.com) is never picked.
 *
 * Exit codes: 0 done and checked, 1 the check failed, 2 usage or a refused target, 3 no such hub on this host,
 * 4 the token is not in the environment.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAMESPACE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const SECRET_REF_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ENV_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const RESERVED = ['axhub', 'hub', 'admin', 'system'];
const POLICIES = ['allow', 'confirm', 'deny', 'veto'];
const HOSTS = {
  live: ['axhub.amberxai.com'],
  sandbox: ['axhub-sandbox.amberxai.com', 'sandbox-axhub.amberxai.com'],
};

const say = (line = '') => process.stdout.write(`${line}\n`);
const fail = (code, line) => {
  process.stderr.write(`connect: ${line}\n`);
  process.exit(code);
};

// ─── Connection files → axHub service registration ─────────────────────────

export function readDownstream(name) {
  const base = path.basename(name);
  const file = path.join(HERE, base.endsWith('.downstream.json') ? base : `${base}.downstream.json`);
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${path.basename(file)}: ${e.code === 'ENOENT' ? 'no such connection file in deploy/axhub' : e.message}`);
  }
  if (doc.toolsFrom) {
    const from = readDownstream(doc.toolsFrom).doc;
    doc = { ...doc, tools: doc.tools ?? from.tools, confirm: doc.confirm ?? from.confirm };
  }
  return { file: path.basename(file), doc };
}

/** Everything that would stop axHub from listing or reaching the file's service, in plain words. */
export function problems(doc) {
  const out = [];
  if (doc.$axf !== 'axhub-downstream@1') out.push('$axf is not axhub-downstream@1');
  const ns = doc.prefix ?? doc.id;
  if (!ns || !NAMESPACE_RE.test(ns)) out.push(`prefix "${ns}" is not a valid axHub namespace (lowercase, digits, dashes, max 32)`);
  if (RESERVED.includes(ns)) out.push(`prefix "${ns}" is reserved by axHub`);
  if (!doc.name || doc.name.length > 100) out.push('name is missing or longer than 100 characters');
  let url;
  try {
    url = new URL(doc.url);
  } catch {
    out.push(`url "${doc.url}" is not an address`);
  }
  if (url) {
    if (url.username || url.password) out.push('url carries credentials');
    if (!['http:', 'https:'].includes(url.protocol)) out.push('url is not http or https');
    if (url.protocol === 'http:' && url.hostname.includes('.')) out.push('plain http is only for internal container names');
  }
  if (doc.transport && doc.transport !== 'streamable-http') out.push(`transport ${doc.transport} is not streamable-http`);
  if (!doc.network) out.push('network is missing (the docker network axHub reaches it on)');
  if (doc.auth?.type !== 'bearer' || !ENV_RE.test(doc.auth?.env ?? '')) out.push('auth must be a bearer token read from a named environment variable');
  if (!SECRET_REF_RE.test(`${ns}-token`)) out.push('the vault name for its token is not valid');
  if (!Array.isArray(doc.tools) || !doc.tools.length) out.push('tools is empty');
  for (const [tool, policy] of Object.entries(doc.confirm ?? {})) {
    if (!POLICIES.includes(policy)) out.push(`confirm.${tool} = ${policy} is not allow, confirm, deny or veto`);
    if (Array.isArray(doc.tools) && !doc.tools.includes(tool)) out.push(`confirm names ${tool}, which is not in tools`);
  }
  const text = JSON.stringify(doc);
  if (/Bearer\s+[A-Za-z0-9._-]{12,}|"(token|secret|password)"\s*:\s*"[^"]{8,}"/i.test(text)) out.push('the file looks like it holds a secret value');
  return out;
}

/** The ServiceRegistration axHub's `services add` takes for the file (the same shape as the hub's devconsole row). */
export function registration(doc) {
  const ns = doc.prefix ?? doc.id;
  const first = String(doc.note ?? '').split(/(?<=\.)\s/)[0].slice(0, 400);
  const reg = {
    namespace: ns,
    type: 'mcp',
    displayName: doc.name,
    description: first || doc.name,
    address: doc.url,
    credentialRef: `${ns}-token`,
    enabled: true,
    defaultPolicy: 'confirm',
    policyPreset: 'recommended',
    config: { transport: 'streamable-http', auth: { scheme: 'bearer' } },
  };
  if (new URL(doc.url).protocol === 'http:') reg.config.allowInsecureHttp = true;
  if (doc.confirm && Object.keys(doc.confirm).length) reg.toolPolicies = { ...doc.confirm };
  return reg;
}

// ─── The hub's container ───────────────────────────────────────────────────

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  return { ok: r.status === 0, status: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() || (r.error ? String(r.error.message) : '') };
}

function findHub(target) {
  const named = target === 'live' ? process.env.AXHUB_LIVE_CONTAINER : process.env.AXHUB_SANDBOX_CONTAINER;
  const ps = run('docker', ['ps', '--format', '{{.Names}}']);
  if (!ps.ok) fail(3, `docker is not reachable here (${ps.err})`);
  const names = ps.out.split('\n').filter(Boolean);
  if (named) return names.includes(named) ? named : null;
  const found = [];
  for (const n of names) {
    if (target === 'sandbox' && n === 'axhub-sandbox') return n;
    const labels = run('docker', ['inspect', n, '--format', '{{json .Config.Labels}}']);
    if (!labels.ok) continue;
    const rules = Object.values(JSON.parse(labels.out || '{}')).filter((v) => typeof v === 'string' && v.includes('Host('));
    if (rules.some((rule) => HOSTS[target].some((h) => rule.includes(`Host(\`${h}\`)`)))) found.push(n);
  }
  return found[0] ?? null;
}

const hub = (container, args, input) => run('docker', ['exec', ...(input !== undefined ? ['-i'] : []), container, 'axhub', ...args], input !== undefined ? { input } : {});

function networksOf(container) {
  const r = run('docker', ['inspect', container, '--format', '{{json .NetworkSettings.Networks}}']);
  return r.ok ? Object.keys(JSON.parse(r.out || '{}')) : [];
}

function shown(container, ns) {
  const r = hub(container, ['services', 'show', ns]);
  if (!r.ok) return null;
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
}

/** Runs inside the hub's container: the health address, then the MCP door with the token (initialize + tools/list). */
export const REACH = `
const [url, health, envName] = process.argv.slice(1);
const token = process.env[envName] || '';
const out = { health: null, door: null, tools: [] };
const parse = async (r) => { const t = await r.text(); const line = t.split('\\n').find((l) => l.startsWith('data:')); try { return JSON.parse(line ? line.slice(5) : t); } catch { return { raw: t.slice(0, 200) }; } };
(async () => {
  try { const h = await fetch(health, { signal: AbortSignal.timeout(8000) }); out.health = h.status; } catch (e) { out.health = 'unreachable: ' + (e.cause?.code || e.message); }
  try {
    const head = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + token };
    const init = await fetch(url, { method: 'POST', headers: head, signal: AbortSignal.timeout(8000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'axhub-connect-check', version: '1' } } }) });
    out.door = init.status;
    const sid = init.headers.get('mcp-session-id');
    await parse(init);
    if (init.ok) {
      if (sid) head['mcp-session-id'] = sid;
      const list = await fetch(url, { method: 'POST', headers: head, signal: AbortSignal.timeout(15000), body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) });
      const body = await parse(list);
      out.tools = (body.result?.tools || []).map((t) => t.name);
      if (!list.ok) out.door = list.status;
    }
  } catch (e) { out.door = 'unreachable: ' + (e.cause?.code || e.message); }
  console.log(JSON.stringify(out));
})();`;

function reach(container, doc) {
  const r = run('docker', ['exec', '-e', doc.auth.env, container, 'node', '-e', REACH, doc.url, doc.health ?? doc.url, doc.auth.env]);
  try {
    return JSON.parse(r.out.split('\n').pop());
  } catch {
    return { health: null, door: `check did not run (${r.err.slice(0, 200)})`, tools: [] };
  }
}

// ─── Commands ──────────────────────────────────────────────────────────────

function checkAll() {
  const files = readdirSync(HERE).filter((f) => f.endsWith('.downstream.json')).sort();
  let bad = 0;
  for (const f of files) {
    let found;
    try {
      const { doc } = readDownstream(f);
      found = problems(doc);
      if (!found.length) registration(doc);
    } catch (e) {
      found = [e.message];
    }
    say(`${found.length ? 'FAIL' : 'ok  '} ${f}${found.length ? `: ${found.join('; ')}` : ''}`);
    bad += found.length ? 1 : 0;
  }
  say(bad ? `${bad} of ${files.length} connection files would not list on axHub.` : `All ${files.length} connection files map to a valid axHub service.`);
  process.exit(bad ? 1 : 0);
}

function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const rest = argv.filter((a) => !a.startsWith('--'));
  const known = ['--live', '--remove', '--dry-run', '--check', '--help'];
  const unknown = [...flags].filter((f) => !known.includes(f));
  if (unknown.length) fail(2, `unknown flag ${unknown.join(', ')}`);
  if (flags.has('--help') || (!rest.length && !flags.has('--check'))) {
    say('Usage: node deploy/axhub/connect.mjs <file> [sandbox|live] [--live] [--remove] [--dry-run]');
    say('       node deploy/axhub/connect.mjs --check');
    process.exit(flags.has('--help') ? 0 : 2);
  }
  if (flags.has('--check')) return checkAll();
  if (rest.length > 2) fail(2, 'one connection per run: give one file and at most one target');
  const target = rest[1] ?? (flags.has('--live') ? 'live' : 'sandbox');
  if (!['sandbox', 'live'].includes(target)) fail(2, `target must be sandbox or live, not "${target}"`);
  if (target === 'live' && !flags.has('--live')) fail(2, 'the live axHub is refused without --live (prove it on the sandbox first)');
  if (target === 'sandbox' && flags.has('--live')) fail(2, '--live given with the sandbox target; say which one you mean');
  const dry = flags.has('--dry-run');
  const remove = flags.has('--remove');

  let file, doc;
  try {
    ({ file, doc } = readDownstream(rest[0]));
  } catch (e) {
    fail(2, e.message);
  }
  const found = problems(doc);
  if (found.length) fail(1, `${file} would not list on axHub: ${found.join('; ')}`);

  // --remove of a file that replaced another = connect the replaced one again (same namespace, old address).
  if (remove && doc.replaces) {
    say(`Undo of ${file}: points the "${doc.prefix ?? doc.id}" service back at ${doc.replaces}.`);
    ({ file, doc } = readDownstream(doc.replaces));
    return connect(target, file, doc, dry);
  }
  return remove ? disconnect(target, file, doc, dry) : connect(target, file, doc, dry);
}

function hubFor(target) {
  const container = findHub(target);
  if (!container) {
    const how = target === 'live' ? 'AXHUB_LIVE_CONTAINER' : 'AXHUB_SANDBOX_CONTAINER';
    fail(3, `no ${target} axHub is running on this host (looked for ${target === 'sandbox' ? 'a container named axhub-sandbox or ' : ''}one routed to ${HOSTS[target].join(' or ')}; set ${how} to name it). Nothing was changed.`);
  }
  return container;
}

function connect(target, file, doc, dry) {
  const reg = registration(doc);
  const container = hubFor(target);
  say(`axHub (${target}): container ${container}`);
  say(`Connection: ${file} → service "${reg.namespace}" at ${reg.address} (network ${doc.network}, token from $${doc.auth.env} → vault "${reg.credentialRef}")`);
  const before = shown(container, reg.namespace);
  say(before ? `Already listed at ${before.address}; it will be replaced.` : 'Not listed yet.');
  const onNet = networksOf(container).includes(doc.network);
  const token = process.env[doc.auth.env];
  if (dry) {
    say(`Dry run, nothing changed. Would: ${onNet ? '' : `join ${container} to network ${doc.network}; `}${token ? `store $${doc.auth.env} in the vault as ${reg.credentialRef}; ` : ''}run \`axhub services add\` with:`);
    say(JSON.stringify(reg, null, 2));
    if (!token) say(`Note: $${doc.auth.env} is not set in this environment; a real run needs it.`);
    return;
  }
  if (!token) fail(4, `$${doc.auth.env} is not set. Load it from ${doc.auth.file ?? 'the hub\'s environment'} into this shell first (it is never read from a file by this script). Nothing was changed.`);

  if (!onNet) {
    const r = run('docker', ['network', 'connect', doc.network, container]);
    if (!r.ok) fail(1, `could not join ${container} to network ${doc.network}: ${r.err}`);
    say(`Joined ${container} to network ${doc.network}.`);
  } else say(`${container} is already on network ${doc.network}.`);

  const v = hub(container, ['vault', 'set', reg.credentialRef], token);
  if (!v.ok) fail(1, `could not store the token in axHub's vault: ${v.err || v.out}`);
  say(`Stored the token in axHub's vault as ${reg.credentialRef}.`);

  const add = hub(container, ['services', 'add'], JSON.stringify(reg));
  if (!add.ok) fail(1, `axHub refused the service: ${add.err || add.out}`);
  say(add.out);
  return verify(container, doc, reg);
}

function verify(container, doc, reg) {
  let ok = true;
  const list = hub(container, ['services', 'list']);
  const listed = list.ok && list.out.split('\n').some((l) => l.split(/\s+/)[0] === reg.namespace);
  const row = shown(container, reg.namespace);
  const same = row && row.address === reg.address && row.enabled;
  say(`Check 1, axHub lists it: ${listed && same ? 'yes' : 'NO'}${row ? ` (${row.namespace} → ${row.address}, ${row.enabled ? 'enabled' : 'disabled'})` : ''}`);
  ok &&= Boolean(listed && same);
  const r = reach(container, doc);
  const healthy = typeof r.health === 'number' && r.health < 400;
  say(`Check 2, axHub reaches its health address: ${healthy ? 'yes' : 'NO'} (${r.health})`);
  const door = r.door === 200 && r.tools.length > 0;
  say(`Check 3, axHub opens its /mcp door with the token: ${door ? 'yes' : 'NO'} (${r.door}, ${r.tools.length} tools)`);
  ok &&= healthy && door;
  if (door) {
    const missing = doc.tools.filter((t) => !r.tools.includes(t));
    const extra = r.tools.filter((t) => !doc.tools.includes(t));
    say(missing.length || extra.length
      ? `Note: the file and the door differ (missing at the door: ${missing.slice(0, 8).join(', ') || 'none'}; not in the file: ${extra.slice(0, 8).join(', ') || 'none'}). axHub lists what the door offers.`
      : `The door offers exactly the ${doc.tools.length} tools the file lists.`);
  }
  say(ok ? 'Connected and checked.' : 'Connected, but a check failed: see above. Undo with --remove.');
  process.exit(ok ? 0 : 1);
}

function disconnect(target, file, doc, dry) {
  const reg = registration(doc);
  const container = hubFor(target);
  say(`axHub (${target}): container ${container}`);
  const row = shown(container, reg.namespace);
  if (!row) {
    say(`"${reg.namespace}" is not on axHub's list; nothing to undo.`);
    return;
  }
  // Leave the network only when no other listed connection file uses it on this hub.
  const others = readdirSync(HERE).filter((f) => f.endsWith('.downstream.json') && f !== file).map((f) => {
    try {
      return readDownstream(f).doc;
    } catch {
      return null;
    }
  }).filter((d) => d && d.network === doc.network && (d.prefix ?? d.id) !== reg.namespace && shown(container, d.prefix ?? d.id)?.address === d.url);
  const leave = networksOf(container).includes(doc.network) && !others.length && doc.network !== 'coolify';
  if (dry) {
    say(`Dry run, nothing changed. Would: \`axhub services remove ${reg.namespace}\`${leave ? `; take ${container} off network ${doc.network}` : ''}.`);
    return;
  }
  const r = hub(container, ['services', 'remove', reg.namespace]);
  if (!r.ok) fail(1, `axHub did not remove it: ${r.err || r.out}`);
  say(`Removed "${reg.namespace}" from axHub's list. Its token stays in the vault as ${reg.credentialRef} (remove it with: axhub vault remove ${reg.credentialRef}).`);
  if (leave) {
    const n = run('docker', ['network', 'disconnect', doc.network, container]);
    say(n.ok ? `Took ${container} off network ${doc.network}.` : `Could not take ${container} off ${doc.network}: ${n.err}`);
  }
  const still = shown(container, reg.namespace);
  say(`Check, axHub no longer lists it: ${still ? 'NO' : 'yes'}`);
  process.exit(still ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
