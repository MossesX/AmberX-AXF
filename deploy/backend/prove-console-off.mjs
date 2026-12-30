#!/usr/bin/env node
/**
 * prove-console-off.mjs: with the console switched off, axHub still reads and writes every store. On a test copy only.
 *
 *   node deploy/backend/prove-console-off.mjs [--dry-run] [--keep]
 *
 * Everything it starts is a test copy, and it refuses (calls nothing) when a target is a live name or address:
 *   database  amberx_proof            a copy of amberx, restored from the backup step 1 makes
 *   back end  axf-backend-proof       the console's image with AXF_ROLE=backend, on that copy
 *   console   devconsole-proof        the same image with AXF_ROLE=console, AXF_BACKEND_URL at the test back end
 *   axHub     $AXHUB_TEST_CONTAINER   a test axHub, named by hand; never the live hub (routed to axhub.amberxai.com),
 *                                     never another person's hub (axhub-james)
 *
 * In this order (each stage stops the run when it fails, and the test copies are cleaned up after):
 *   1. backup-db.sh and verify-backup.sh on amberx (they only read it), then the dump is restored into amberx_proof
 *   2. start the test back end and the test console pointing at it
 *   3. connect the test axHub to the back end, then to axf-data (deploy/axhub/connect.mjs, one at a time; it confirms
 *      each is on axHub's list and reachable)
 *   4. the console works through the back end: its /mcp lists the back end's tools, its /framework/rules answers
 *   5. stop the console
 *   6. every store on the audit's list (check-stores.mjs's STORES, one at a time), through axHub to the back end:
 *      read, write one marked test row, read it back, remove only that row, read again. The checks' "the console sees
 *      it" read goes to the back end, because the console is off. A store the back end's /mcp has no full check for
 *      fails with what is missing, and nothing is written for it.
 *   7. GET /framework/rules on the back end: 200 from the real rules store (source "store"), not the built-in rules
 *   8. one marked rule is written through axHub while the console is off, the console is started again, and it must
 *      show that rule; then only that rule is removed
 *   9. undo.sh (axHub's service back at the console, the back end address out of the console's env, the back end
 *      stopped), then the console started again on its own (AXF_ROLE unset) must still answer
 *
 * Prints one line per store (PASS or FAIL) and exits 1 when any store or stage fails, 2 on usage or a refused target
 * (the store lines are still printed, every one FAIL), 3 when docker is not reachable.
 *
 * Environment (secrets from the environment only; never an argument, never printed):
 *   AXHUB_TEST_CONTAINER     the test axHub's container (required)
 *   AXF_PROOF_DATABASE_URL   the test containers' database address; its database must be amberx_proof (required)
 *   AMBERX_MCP_TOKEN         the test axHub's token for the back end's door (required; a test token)
 *   AXF_DATA_TOKEN           axHub's token for axf-data (required for stage 3's second connection)
 *   AXF_PROOF_IMAGE          the console image to test (devconsole-sandbox:latest)
 *   AXF_DATA_DB, AXF_DATA_PG_ADMIN, AXF_BACKEND_BACKUPS   as backup-db.sh
 *   --keep leaves amberx_proof and the stopped test containers for a look afterwards.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readdirSync, statSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STORES } from './check-stores.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const SOURCE_DB = 'amberx';
const PROOF = { db: 'amberx_proof', backend: 'axf-backend-proof', console: 'devconsole-proof' };
/** Names and addresses that are live (or someone else's): a run naming any of them as its target is refused. */
export const LIVE_NAMES = ['amberx', 'amberx_sandbox', 'axf-backend', 'axf-backend-sandbox', 'devconsole', 'devconsole-sandbox', 'axf-console', 'axf-data', 'axf-data-db', 'axhub', 'axhub-james', 'axhub-sandbox'];
const LIVE_HUB_HOSTS = ['axhub.amberxai.com', 'james.amberxai.com'];
const PORT = 7310;
const NETWORK = 'axf-data';
const BACKUPS = process.env.AXF_BACKEND_BACKUPS || path.join(os.homedir(), 'hub', 'data', 'axf-backend', 'backups');
const PG = process.env.AXF_DATA_DB || 'axf-data-db';
const PG_ADMIN = process.env.AXF_DATA_PG_ADMIN || 'axf';

const say = (line = '') => process.stdout.write(`${line}\n`);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  return { ok: r.status === 0, code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() || (r.error ? String(r.error.message) : '') };
}

// ─── Gates ─────────────────────────────────────────────────────────────────

/** True when a name, or the host or database of an address, is a live one. */
export function isLive(nameOrUrl) {
  const s = String(nameOrUrl ?? '');
  if (LIVE_NAMES.includes(s)) return true;
  try {
    const u = new URL(s);
    const db = u.pathname.replace(/^\//, '').split('?')[0];
    return LIVE_NAMES.includes(u.hostname) || LIVE_HUB_HOSTS.includes(u.hostname) || (db !== '' && LIVE_NAMES.includes(db));
  } catch { return false; }
}

/** The database an address names (postgresql://…/<db>), or ''. */
export function dbOf(url) {
  try { return new URL(url).pathname.replace(/^\//, ''); } catch { return ''; }
}

/** Every reason the run is refused before it calls anything (empty = go). */
export function refusals(env, { containers = [], hubRoutes = {} } = {}) {
  const out = [];
  const hub = env.AXHUB_TEST_CONTAINER;
  if (!hub) out.push('no test axHub: set AXHUB_TEST_CONTAINER to a test axHub\'s container (none is picked by itself)');
  else if (isLive(hub)) out.push(`${hub} is a live (or someone else's) axHub, not a test one`);
  else if (!containers.includes(hub)) out.push(`no container ${hub} is running`);
  else if ((hubRoutes[hub] ?? []).some((h) => LIVE_HUB_HOSTS.includes(h))) out.push(`${hub} is routed to ${hubRoutes[hub].join(', ')}: a live hub`);
  const url = env.AXF_PROOF_DATABASE_URL;
  if (!url) out.push('no AXF_PROOF_DATABASE_URL: the test containers\' database address (database amberx_proof)');
  else if (dbOf(url) !== PROOF.db) out.push(`AXF_PROOF_DATABASE_URL names database "${dbOf(url) || '?'}", not ${PROOF.db}`);
  else if (isLive(url)) out.push('AXF_PROOF_DATABASE_URL is a live address');
  if (!env.AMBERX_MCP_TOKEN) out.push('no AMBERX_MCP_TOKEN: the test axHub\'s token for the back end');
  if (!env.AXF_DATA_TOKEN) out.push('no AXF_DATA_TOKEN: axHub\'s token for axf-data');
  for (const n of [PROOF.backend, PROOF.console]) if (containers.includes(n)) out.push(`a container ${n} is already running (an earlier proof?): remove it first`);
  // the connection file's address is axf-backend: the test back end answers to it only while no live one exists
  if (containers.includes('axf-backend')) out.push('a live axf-backend is running: the connection file\'s address would reach it, not the test one');
  return out;
}

// ─── Calls from inside the test axHub ──────────────────────────────────────

/** Runs inside the hub's container: an MCP call (initialize, then tools/list or tools/call), or a plain GET. */
const CALL = `
const [url, envName, name, argsJson] = process.argv.slice(1);
const head = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + (process.env[envName] || '') };
const parse = async (r) => { const t = await r.text(); const line = t.split('\\n').find((l) => l.startsWith('data:')); try { return JSON.parse(line ? line.slice(5) : t); } catch { return { raw: t.slice(0, 300) }; } };
(async () => {
  try {
    if (name === '@get') { const r = await fetch(url, { signal: AbortSignal.timeout(10000) }); console.log(JSON.stringify({ status: r.status, answer: await parse(r) })); return; }
    const init = await fetch(url, { method: 'POST', headers: head, signal: AbortSignal.timeout(10000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'axf-prove-console-off', version: '1' } } }) });
    const sid = init.headers.get('mcp-session-id');
    const first = await parse(init);
    if (!init.ok) { console.log(JSON.stringify({ status: init.status, answer: first })); return; }
    if (sid) head['mcp-session-id'] = sid;
    const body = name === '' ? { jsonrpc: '2.0', id: 2, method: 'tools/list' } : { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: JSON.parse(argsJson || '{}') } };
    const r = await fetch(url, { method: 'POST', headers: head, signal: AbortSignal.timeout(30000), body: JSON.stringify(body) });
    console.log(JSON.stringify({ status: r.status, answer: await parse(r) }));
  } catch (e) { console.log(JSON.stringify({ status: 'unreachable: ' + (e.cause?.code || e.message) })); }
})();`;

function fromHub(hub, url, name, args) {
  const r = run('docker', ['exec', '-e', 'AMBERX_MCP_TOKEN', hub, 'node', '-e', CALL, url, 'AMBERX_MCP_TOKEN', name, JSON.stringify(args ?? {})]);
  let got;
  try { got = JSON.parse(r.out.split('\n').pop()); } catch { return { ok: false, message: `the call did not run (${r.err.slice(0, 200)})` }; }
  if (name === '@get') return { ok: got.status === 200, status: got.status, ...(isObj(got.answer) ? { body: got.answer } : {}) };
  if (got.status !== 200) return { ok: false, message: `${url} answered ${got.status}` };
  if (got.answer?.error) return { ok: false, message: got.answer.error.message };
  if (name === '') return { ok: true, tools: (got.answer?.result?.tools ?? []).map((t) => t.name) };
  const text = got.answer?.result?.content?.[0]?.text ?? '';
  let value;
  try { value = JSON.parse(text); } catch { value = { said: text }; }
  return { ...(isObj(value) ? value : { value }), ok: got.answer?.result?.isError !== true && (isObj(value) ? value.ok !== false : true) };
}

const doorOf = (name) => `http://${name}:${PORT}`;

async function waitFor(hub, url, seconds = 120) {
  for (let i = 0; i < seconds / 3; i += 1) {
    if (fromHub(hub, url, '@get').ok) return true;
    spawnSync('sleep', ['3']);
  }
  return false;
}

// ─── The run ───────────────────────────────────────────────────────────────

class StageFailed extends Error {}

async function main(argv) {
  const flags = new Set(argv);
  const unknown = [...flags].filter((f) => !['--dry-run', '--keep', '--help'].includes(f));
  if (unknown.length) { process.stderr.write(`prove-console-off: unknown argument ${unknown.join(', ')}\n`); process.exit(2); }
  if (flags.has('--help')) { say('Usage: node deploy/backend/prove-console-off.mjs [--dry-run] [--keep]'); process.exit(0); }
  const dry = flags.has('--dry-run');
  const image = process.env.AXF_PROOF_IMAGE || 'devconsole-sandbox:latest';

  const ps = run('docker', ['ps', '--format', '{{.Names}}']);
  if (!ps.ok) { process.stderr.write(`prove-console-off: docker is not reachable here (${ps.err})\n`); process.exit(3); }
  const containers = ps.out.split('\n').filter(Boolean);
  const hubRoutes = {};
  const hubName = process.env.AXHUB_TEST_CONTAINER;
  if (hubName && containers.includes(hubName)) {
    const labels = run('docker', ['inspect', hubName, '--format', '{{json .Config.Labels}}']);
    hubRoutes[hubName] = labels.ok ? Object.values(JSON.parse(labels.out || '{}')).flatMap((v) => String(v).match(/Host\(`([^`]+)`\)/g) ?? []).map((h) => h.slice(6, -2)) : [];
  }
  say(`Test copy: database ${PROOF.db} (from ${SOURCE_DB}), back end ${PROOF.backend}, console ${PROOF.console}, axHub ${hubName || '(none named)'}; image ${image}.`);
  const refused = refusals(process.env, { containers, hubRoutes });

  const results = [];
  const storeLine = (name, ok, why) => { results.push({ name, ok }); say(`${ok ? 'PASS' : 'FAIL'} ${name.padEnd(13)} ${why}`); };
  const finish = (stopped) => {
    say('');
    const failed = results.filter((r) => !r.ok).map((r) => r.name);
    if (stopped) say(`Stopped: ${stopped}`);
    if (!failed.length && !stopped && results.length === STORES.length) { say(`Passed for every store (${results.length}).`); return 0; }
    say(`Did not pass for: ${failed.join(', ') || '(no store ran)'}.`);
    return 1;
  };
  const notRun = (why) => { for (const s of STORES) storeLine(s.name, false, s.missing?.length || !s.check ? `cannot be checked: ${(s.missing ?? ['no check']).join('; ')}` : `not run: ${why}`); };

  if (refused.length) {
    for (const r of refused) say(`REFUSED ${r}`);
    say('Nothing was called, started, stopped or written.');
    say('');
    notRun('the run was refused before stage 1');
    finish('refused before stage 1');
    process.exit(2);
  }
  if (dry) {
    say('Dry run: every gate passed; stages 1 to 9 would run in order, with these stores:');
    notRun('dry run');
    process.exit(finish('dry run'));
  }

  const hub = hubName;
  const childEnv = { ...process.env, AMBERX_DATABASE_URL: process.env.AXF_PROOF_DATABASE_URL, AXHUB_SANDBOX_CONTAINER: hub };
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'axf-proof-'));
  const consoleEnvFile = path.join(tmp, 'devconsole-proof.env');
  const stage = (n, line) => say(`[${n}] ${line}`);
  const need = (cond, what) => { if (!cond) throw new StageFailed(what); };
  const startConsole = (withBackend) => {
    run('docker', ['rm', '-f', PROOF.console]);
    const r = run('docker', ['run', '-d', '--name', PROOF.console, '--network', NETWORK, '--read-only', '--cap-drop', 'ALL', '--label', 'axf.proof=console-off',
      ...(withBackend ? ['-e', 'AXF_ROLE=console', '-e', `AXF_BACKEND_URL=${doorOf(PROOF.backend)}`] : ['-e', 'AMBERX_DATABASE_URL', '-e', 'AMBERX_MCP_TOKEN']),
      '-e', `PORT=${PORT}`, '-e', 'AMBERX_SANDBOX=1', image], { env: childEnv });
    need(r.ok, `starting ${PROOF.console}: ${r.err.slice(0, 200)}`);
  };
  let stopped = null;
  let keptRule = null;
  let created = false;
  try {
    // 1. backup, its check, and the test copy
    stage(1, `backup-db.sh and verify-backup.sh on ${SOURCE_DB} (read only), then restore into ${PROOF.db}`);
    const bEnv = { ...process.env, AMBERX_BACKUP_DB: SOURCE_DB };
    const b = run('bash', [path.join(HERE, 'backup-db.sh')], { env: bEnv });
    say(b.out.split('\n').map((l) => `    ${l}`).join('\n'));
    need(b.ok, `backup-db.sh failed: ${b.err.slice(0, 300)}`);
    const v = run('bash', [path.join(HERE, 'verify-backup.sh')], { env: bEnv });
    say(`    ${v.out.split('\n').pop()}`);
    need(v.ok, `verify-backup.sh failed: ${v.err.slice(0, 300) || v.out.split('\n').pop()}`);
    const dump = readdirSync(BACKUPS).filter((n) => new RegExp(`^${SOURCE_DB}-\\d{8}T\\d{6}Z\\.dump$`).test(n))
      .map((n) => ({ n, at: statSync(path.join(BACKUPS, n)).mtimeMs })).sort((a, c) => c.at - a.at)[0];
    need(dump, 'no dump of amberx in the backups folder after backup-db.sh');
    const exists = run('docker', ['exec', PG, 'psql', '-U', PG_ADMIN, '-d', 'postgres', '-tAc', `SELECT 1 FROM pg_database WHERE datname='${PROOF.db}'`]);
    need(exists.ok && exists.out === '', `${PROOF.db} already exists (an earlier proof kept with --keep?): drop it first`);
    need(run('docker', ['exec', PG, 'createdb', '-U', PG_ADMIN, PROOF.db]).ok, `creating ${PROOF.db}`);
    created = true;
    const restore = spawnSync('docker', ['exec', '-i', PG, 'pg_restore', '-U', PG_ADMIN, '-d', PROOF.db, '--exit-on-error'], { input: readFileSync(path.join(BACKUPS, dump.n)), maxBuffer: 64 * 1024 * 1024 });
    need(restore.status === 0, `restoring ${dump.n} into ${PROOF.db}: ${String(restore.stderr ?? '').slice(0, 300)}`);
    say(`    restored ${dump.n} into ${PROOF.db}`);

    // 2. the test back end, and the test console pointing at it
    stage(2, `start ${PROOF.backend} (AXF_ROLE=backend) and ${PROOF.console} (AXF_ROLE=console, AXF_BACKEND_URL=${doorOf(PROOF.backend)})`);
    const be = run('docker', ['run', '-d', '--name', PROOF.backend, '--network', NETWORK, '--network-alias', 'axf-backend', '--read-only', '--cap-drop', 'ALL', '--label', 'axf.proof=console-off',
      '-e', 'AXF_ROLE=backend', '-e', `PORT=${PORT}`, '-e', 'AMBERX_DATABASE_URL', '-e', 'AMBERX_MCP_TOKEN', '-e', 'AMBERX_SANDBOX=1', image], { env: childEnv });
    need(be.ok, `starting ${PROOF.backend}: ${be.err.slice(0, 200)}`);
    need(await waitFor(hub, `${doorOf(PROOF.backend)}/healthz`), `${PROOF.backend} did not answer /healthz in 120 s`);
    startConsole(true);
    writeFileSync(consoleEnvFile, `AXF_BACKEND_URL=${doorOf(PROOF.backend)}\n`, { mode: 0o600 });
    need(await waitFor(hub, `${doorOf(PROOF.console)}/healthz`), `${PROOF.console} did not answer /healthz in 120 s`);
    say('    both answer /healthz');

    // 3. the test axHub's two connections, one at a time
    for (const file of ['axf-backend.downstream.json', 'axf-data.downstream.json']) {
      stage(3, `connect the test axHub to ${file}`);
      const c = run('node', [path.join(REPO, 'deploy', 'axhub', 'connect.mjs'), file, 'sandbox'], { env: childEnv });
      say(c.out.split('\n').map((l) => `    ${l}`).join('\n'));
      need(c.ok, `connect.mjs ${file} exited ${c.code}: ${c.err.slice(0, 300)}`);
    }

    // 4. the console works through the back end
    stage(4, 'the console works through the back end');
    const viaConsole = fromHub(hub, `${doorOf(PROOF.console)}/mcp`, '', {});
    need(viaConsole.ok && viaConsole.tools.length > 0, `the console's /mcp (passed to the back end): ${viaConsole.message ?? 'no tools'}`);
    const rulesViaConsole = fromHub(hub, `${doorOf(PROOF.console)}/framework/rules`, '@get');
    need(rulesViaConsole.ok, `the console's /framework/rules answered ${rulesViaConsole.status}`);
    say(`    the console lists ${viaConsole.tools.length} tools from the back end; its /framework/rules answers 200`);

    // 5. the console off
    stage(5, `stop ${PROOF.console}`);
    need(run('docker', ['stop', PROOF.console]).ok, `stopping ${PROOF.console}`);
    need(run('docker', ['inspect', '-f', '{{.State.Running}}', PROOF.console]).out === 'false', `${PROOF.console} is still running`);
    say('    stopped');

    // 6. every store, through axHub, with the console off
    stage(6, 'every store on the audit\'s list, through axHub to the back end, the console off');
    const backendMcp = `${doorOf(PROOF.backend)}/mcp`;
    const listed = fromHub(hub, backendMcp, '', {});
    need(listed.ok, `the test axHub cannot open the back end's door: ${listed.message}`);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').toLowerCase();
    for (const s of STORES) {
      const absent = s.tools.filter((t) => !listed.tools.includes(t));
      const missing = [...(s.missing ?? []), ...absent.map((t) => `the tool ${t} is not offered by the back end's /mcp`)];
      if (missing.length || !s.check) { storeLine(s.name, false, `cannot be checked (nothing written): ${missing.join('; ') || 'no check'}`); continue; }
      let undo = null;
      const steps = [];
      const c = {
        mark: `axf-proof-${stamp}-${s.name}`, stamp,
        // the console is off: the checks' "the console sees it" read goes to the back end, through axHub, too
        call: async (_via, name, args) => fromHub(hub, backendMcp, name, args),
        need: (cond, what, got) => { if (!cond) throw new Error(`${what} failed${got !== undefined ? `: ${JSON.stringify(isObj(got) ? { message: got.message ?? got.said } : got).slice(0, 200)}` : ''}`); },
        step: (n, line) => steps.push(`${n}. ${line}`),
        made: (fn) => { undo = fn; },
        done: () => { undo = null; },
      };
      try {
        await s.check(c);
        storeLine(s.name, true, steps.join(' | '));
      } catch (e) {
        let after = '';
        if (undo) { const r = await undo().catch((x) => ({ ok: false, message: x.message })); after = r?.ok ? ' (the marked row was removed after the failure)' : ` (the marked row ${c.mark} was NOT removed: remove it by hand)`; }
        storeLine(s.name, false, `${e.message}${after}`);
      }
    }

    // 7. /framework/rules from the real rules store
    stage(7, `GET /framework/rules on ${PROOF.backend}`);
    const rules = fromHub(hub, `${doorOf(PROOF.backend)}/framework/rules`, '@get');
    need(rules.ok, `/framework/rules answered ${rules.status}`);
    need(rules.body?.source === 'store', `/framework/rules answered from "${rules.body?.source ?? '?'}", not the rules store (the built-in rules)`);
    say(`    200, source "store", version ${rules.body.version}, ${Array.isArray(rules.body.rules) ? rules.body.rules.length : '?'} rules`);

    // 8. the console again: it shows what axHub wrote while it was off
    stage(8, 'write one marked rule through axHub, start the console, it must show it');
    keptRule = `axf-proof-${stamp}-kept`;
    const add = fromHub(hub, backendMcp, 'amberx_rules_add', { rule: { id: keptRule, owner: 'framework', kind: 'rule', title: `Console-off proof ${stamp} (test row, removed by the proof)`, text: 'Written by deploy/backend/prove-console-off.mjs while the console was off.', state: 'off' } });
    need(add.ok && add.rule?.id === keptRule, `writing the marked rule: ${add.message ?? add.said ?? ''}`);
    need(run('docker', ['start', PROOF.console]).ok, `starting ${PROOF.console} again`);
    need(await waitFor(hub, `${doorOf(PROOF.console)}/healthz`), `${PROOF.console} did not answer again in 120 s`);
    const seen = fromHub(hub, `${doorOf(PROOF.console)}/mcp`, 'amberx_rules_get', { id: keptRule });
    need(seen.ok && seen.rule?.id === keptRule, `the console showing the rule axHub wrote: ${seen.message ?? seen.said ?? ''}`);
    const gone = fromHub(hub, backendMcp, 'amberx_rules_remove', { id: keptRule });
    need(gone.ok, `removing the marked rule ${keptRule}`);
    keptRule = null;
    say('    the console shows the rule axHub wrote while it was off; only that rule was removed');

    // 9. undo, then the console on its own
    stage(9, 'undo.sh, then the console on its own (AXF_ROLE unset) must still answer');
    const u = run('bash', [path.join(HERE, 'undo.sh'), '--sandbox'], { env: { ...childEnv, AXF_BACKEND_CONTAINER: PROOF.backend, DEVCONSOLE_ENV_FILE: consoleEnvFile } });
    say(u.out.split('\n').map((l) => `    ${l}`).join('\n'));
    need(u.ok, `undo.sh exited ${u.code}`);
    const svc = run('docker', ['exec', hub, 'axhub', 'services', 'show', 'devconsole']);
    need(svc.ok && !svc.out.includes('axf-backend'), 'axHub\'s devconsole service still points at the back end');
    startConsole(false);
    const own = await waitFor(hub, `${doorOf(PROOF.console)}/api/health`);
    const ownRules = fromHub(hub, `${doorOf(PROOF.console)}/mcp`, 'amberx_rules_list', {});
    need(own && ownRules.ok, `the console on its own: ${ownRules.message ?? 'no answer'}`);
    say(`    axHub's devconsole service points at the console again; the console on its own reads ${ownRules.total} rules`);
    run('node', [path.join(REPO, 'deploy', 'axhub', 'connect.mjs'), 'axf-data.downstream.json', 'sandbox', '--remove'], { env: childEnv });
  } catch (e) {
    stopped = e instanceof StageFailed ? e.message : `unexpected: ${e.stack ?? e}`;
    for (const s of STORES) if (!results.some((r) => r.name === s.name)) storeLine(s.name, false, `not run: the run stopped before it (${stopped})`);
    if (keptRule) fromHub(hub, `${doorOf(PROOF.backend)}/mcp`, 'amberx_rules_remove', { id: keptRule });
  } finally {
    if (!flags.has('--keep')) {
      run('docker', ['rm', '-f', PROOF.backend, PROOF.console]);
      if (created) run('docker', ['exec', PG, 'dropdb', '-U', PG_ADMIN, '--if-exists', PROOF.db]);
      say(`Cleaned up: ${PROOF.backend} and ${PROOF.console}${created ? ` and ${PROOF.db} (a copy)` : ''} are gone; the backup is kept.`);
    }
    rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(finish(stopped));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
