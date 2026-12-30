#!/usr/bin/env node
/**
 * check-stores.mjs: axHub reaches every store of the new console directly, one store at a time, checked.
 *
 *   node deploy/backend/check-stores.mjs --list                    every store on the audit's list and what its check needs
 *   node deploy/backend/check-stores.mjs --store <name> [--dry-run] one store, on the sandbox
 *   node deploy/backend/check-stores.mjs --all [--dry-run]          every store, one after another; stops at the first failure
 *   add --live to run against the live axHub and back end (refused without it; the sandbox is the default)
 *
 * The stores are the ones docs/axhub-center/audit-stores.md (Dec 30 2026) found axHub reaching only through the
 * console. Each check goes FROM axHub (a `docker exec` into the hub's own container, so the call leaves from where
 * axHub sits) THROUGH the axf-backend connection (deploy/axhub/axf-backend.downstream.json: the back end's /mcp door,
 * with axHub's token) and never through the console:
 *
 *   1. read the store and count its rows
 *   2. write ONE marked test row (its name carries the mark `axf-store-check-<UTC stamp>`)
 *   3. read it back through the back end
 *   4. read it through the console's own door while it exists (the console uses the same store)
 *   5. remove only that marked row
 *   6. read the store again: the row is gone and the count is what it was in 1
 *
 * A store the back end's /mcp does not offer a way to do all of that for is not touched: its check stops before
 * step 1 writes anything and names what is missing (exit 1), so nothing is dropped silently.
 *
 * Refused to run (nothing is called) unless:
 *   - a backup made by deploy/backend/backup-db.sh in the last 24 hours exists for the target's database
 *     (amberx_sandbox on the sandbox, amberx live), with its .counts file;
 *   - the back end's address is not a console's (devconsole, devconsole-sandbox, axf-console);
 *   - axHub's token is in the environment ($AMBERX_MCP_TOKEN, or the variable the connection file names).
 *
 * Environment (secrets from the environment only; never an argument, never printed):
 *   AMBERX_MCP_TOKEN            axHub's token for the back end's door (the connection file's auth.env)
 *   AXF_BACKEND_BACKUPS         where backup-db.sh keeps dumps (~/hub/data/axf-backend/backups)
 *   AXHUB_SANDBOX_CONTAINER     the sandbox axHub's container (else one named axhub-sandbox, or routed to
 *                               axhub-sandbox.amberxai.com / sandbox-axhub.amberxai.com)
 *   AXHUB_LIVE_CONTAINER        the live axHub's container (else the one routed to axhub.amberxai.com)
 *   AXF_CHECK_BACKEND_URL       the back end's door (sandbox http://axf-backend-sandbox:7310/mcp; live: the file's url)
 *   AXF_CHECK_CONSOLE_URL       the console's own door, for step 4 (sandbox http://devconsole-sandbox:7310/mcp;
 *                               live http://devconsole:7310/mcp)
 *
 * Exit codes: 0 every store run passed, 1 a check failed or a store cannot be checked (named), 2 usage or a refused
 * target, 3 no such hub or back end on this host, 4 the token is not in the environment, 5 no fresh backup.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONNECTION = path.join(HERE, '..', 'axhub', 'axf-backend.downstream.json');
const BACKUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CONSOLE_HOSTS = ['devconsole', 'devconsole-sandbox', 'axf-console'];
const HOSTS = { live: ['axhub.amberxai.com'], sandbox: ['axhub-sandbox.amberxai.com', 'sandbox-axhub.amberxai.com'] };
const TARGETS = {
  sandbox: { db: 'amberx_sandbox', backend: 'http://axf-backend-sandbox:7310/mcp', console: 'http://devconsole-sandbox:7310/mcp' },
  live: { db: 'amberx', backend: null /* the connection file's url */, console: 'http://devconsole:7310/mcp' },
};

const say = (line = '') => process.stdout.write(`${line}\n`);
const fail = (code, line) => { process.stderr.write(`check-stores: ${line}\n`); process.exit(code); };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// ─── The stores (audit-stores.md, Dec 30 2026) ─────────────────────────────
//
// `tools` are the back end door's tool names (owner_command, dots as _: framework/core/amberx-mcp.ts toolName).
// `missing` = what the door does not offer for a full check; such a store is listed and never touched.

const STORES = [
  {
    name: 'files', label: 'File store (amberx-files@1): records in each owner\'s amberx_files, bytes in devconsole-files',
    audit: ['<every owner>/amberx_files + amberx_file_grants', 'devconsole-files:/data'],
    tools: ['amberx_files_list'],
    missing: [
      'a way to write a file through /mcp: an upload sends its bytes through the console\'s /api/files/ relay, which /mcp does not carry',
      'the bytes themselves: devconsole-files is only on network axf-data and has no door of its own for axHub',
    ],
  },
  {
    name: 'accounts', label: 'Accounts (amberx-accounts@1): ax_plugins$amberx_shell/amberx_rows/accounts',
    audit: ['ax_plugins$amberx_shell/amberx_rows/accounts', 'ax_plugins$amberx_shell/amberx_rows/people'],
    tools: ['amberx_accounts_list'],
    missing: [
      'a write: an account row is made only when somebody signs in on axHub; /mcp offers no add',
      'a remove of one row: amberx_accounts_close only marks an account closed (the row stays, by design)',
    ],
  },
  {
    name: 'rules-store', label: 'Rules store (rules-store@1): ax_framework$rules/amberx_rows/rules',
    audit: ['ax_framework$rules/amberx_rows/rules', 'ax_framework$rules/amberx_rows/{history,results,proposals,plans}', 'ax_framework$rules/amberx_settings/{rev,historySeq}'],
    tools: ['amberx_rules_list', 'amberx_rules_add', 'amberx_rules_get', 'amberx_rules_remove'],
    note: 'the rules book keeps a history line for the add and one for the remove (history is kept by design); the rule rows themselves come back to the count before',
    async check(c) {
      const count = async (via) => { const r = await c.call(via, 'amberx_rules_list', {}); c.need(r.ok, 'the rules list', r); return { total: Number(r.total), ids: (r.rules ?? []).map((x) => x.id) }; };
      const before = await count('backend');
      c.step(1, `read: ${before.total} rules`);
      const id = c.mark;
      const add = await c.call('backend', 'amberx_rules_add', { rule: { id, owner: 'framework', kind: 'rule', title: `Store check ${c.stamp} (test row, removed by the check)`, text: 'A marked test row written by deploy/backend/check-stores.mjs. It is off and removed by the same run.', state: 'off' } });
      c.need(add.ok && add.rule?.id === id, 'writing the marked rule', add);
      c.made(() => c.call('backend', 'amberx_rules_remove', { id }));
      c.step(2, `wrote the marked rule ${id} (state off)`);
      const back = await c.call('backend', 'amberx_rules_get', { id });
      c.need(back.ok && back.rule?.id === id, 'reading the marked rule back', back);
      c.step(3, `read it back through the back end: ${back.rule.id}, ${back.rule.state}`);
      const seen = await c.call('console', 'amberx_rules_get', { id });
      c.need(seen.ok && seen.rule?.id === id, 'the console seeing the marked rule', seen);
      c.step(4, 'the console sees the same rule');
      const gone = await c.call('backend', 'amberx_rules_remove', { id });
      c.need(gone.ok, 'removing the marked rule', gone);
      c.done();
      c.step(5, 'removed only the marked rule');
      const after = await count('backend');
      c.need(!after.ids.includes(id), 'the marked rule being gone', after.ids.filter((x) => x === id));
      c.need(after.total === before.total, `the count coming back (${before.total} before, ${after.total} after)`);
      c.step(6, `read again: ${after.total} rules, as before`);
    },
  },
  {
    name: 'app-registry', label: 'App registry (amberx-apps): ax_plugins$amberx_shell/amberx_docs/apps.json',
    audit: ['ax_plugins$amberx_shell/amberx_docs/apps.json'],
    tools: ['amberx_apps'],
    missing: ['a marked test entry: the registry is one document of the apps that ship; the only write is installing or uninstalling a real app, which a check must not do'],
  },
  {
    name: 'settings', label: 'Settings (amberx-app-settings@1, settings-page@1): every owner\'s amberx_settings, desktop documents',
    audit: ['<owner>/amberx_settings', 'ax_plugins$amberx_shell/amberx_docs/{desktop,dock,desk-look,desk-widgets,desktop-settings,desk-tips,…}.json'],
    tools: ['amberx_settings_open'],
    missing: ['a marked test key: settings are the keys each manifest declares, so a write changes a real setting; /mcp offers no key of its own for a test row'],
  },
  {
    name: 'skins', label: 'Skin library (amberx-skin-library@1): ax_plugins$amberx_shell/amberx_rows/skin-copies + skin-library.json',
    audit: ['ax_plugins$amberx_shell/amberx_rows/{skin-copies,skin-offers}', 'ax_plugins$amberx_shell/amberx_docs/{skin-library,skin-shared}.json'],
    tools: ['amberx_skins_library', 'amberx_skins_copy', 'amberx_skins_delete'],
    note: 'a copy is the library\'s own row; the copy is made off the first preset and never worn',
    async check(c) {
      const read = async (via) => { const r = await c.call(via, 'amberx_skins_library', {}); c.need(r.ok && Array.isArray(r.library?.cards), 'the skin library', r); return r.library; };
      const before = await read('backend');
      const preset = before.cards.find((x) => !String(x.id).startsWith('copy-'));
      c.need(preset, 'a preset skin to copy');
      c.step(1, `read: ${before.cards.length} skins (in use: ${before.inForce?.name ?? '?'})`);
      const made = await c.call('backend', 'amberx_skins_copy', { skin: preset.id, name: c.mark });
      c.need(made.ok && typeof made.made === 'string', 'writing the marked copy', made);
      const id = made.made;
      c.made(() => c.call('backend', 'amberx_skins_delete', { copy: id, confirm: true }));
      c.step(2, `wrote the marked copy ${id} (of ${preset.id})`);
      const back = await read('backend');
      c.need(back.cards.some((x) => x.id === id), 'reading the marked copy back');
      c.step(3, 'read it back through the back end');
      const seen = await read('console');
      c.need(seen.cards.some((x) => x.id === id), 'the console seeing the marked copy');
      c.step(4, 'the console sees the same copy');
      const gone = await c.call('backend', 'amberx_skins_delete', { copy: id, confirm: true });
      c.need(gone.ok, 'removing the marked copy', gone);
      c.done();
      c.step(5, 'removed only the marked copy');
      const after = await read('backend');
      c.need(!after.cards.some((x) => x.id === id), 'the marked copy being gone');
      c.need(after.cards.length === before.cards.length, `the count coming back (${before.cards.length} before, ${after.cards.length} after)`);
      c.need((after.inForce?.id ?? null) === (before.inForce?.id ?? null), 'the skin in use being the same');
      c.step(6, `read again: ${after.cards.length} skins, as before; the skin in use is unchanged`);
    },
  },
  {
    name: 'screen-edits', label: 'Screen edits and landing (amberx-edit@1, amberx-edit-landing@1): ax_apps$devconsole/amberx_rows/changes, assets.json, landings',
    audit: ['ax_apps$devconsole/amberx_rows/changes', 'ax_apps$devconsole/amberx_docs/assets.json', 'ax_plugins$amberx_shell/amberx_rows/landings'],
    tools: ['amberx_edit_changes'],
    missing: ['a marked test edit: an edit changes a real piece of a real app\'s screen and is logged for good (reset logs a second change); a landing opens a pull request. /mcp offers no test row and no remove of one logged change'],
  },
  {
    name: 'page-errors', label: 'Page error log (amberx-page-errors@1): ax_plugins$amberx_shell/amberx_rows/page-errors',
    audit: ['ax_plugins$amberx_shell/amberx_rows/page-errors'],
    tools: ['amberx_page_errors', 'amberx_page_error'],
    missing: ['a remove of one logged error: the log is a ring of rows with no remove, so a written test row could not be taken out again'],
  },
  {
    name: 'plans', label: 'Plans as axHub sees them (Build Studio): ax_plugins$build_studio/amberx_rows/items',
    audit: ['ax_plugins$build_studio/amberx_rows/{items,archive,state,test-log}', 'ax_plugins$build_studio/amberx_settings'],
    tools: ['in_charge', 'build-studio_plans', 'build-studio_plan_add', 'build-studio_plan_remove'],
    note: 'refused while the old console\'s Build Studio is in charge (a change here is refused and says to make it there); a removed plan is held for undo, so the count read is the plans list',
    async check(c) {
      const who = await c.call('backend', 'in_charge', {});
      c.need(who.ok, 'who is in charge of the plans', who);
      const studio = (Array.isArray(who.inCharge) ? who.inCharge : []).find((x) => x.owner === 'build-studio');
      const here = studio ? studio.here === true : who.here === true;
      c.need(here, `this console being in charge of the plans (${studio?.said ?? who.said ?? 'the old Build Studio is in charge: a plan written here would be refused'})`);
      const list = async (via) => { const r = await c.call(via, 'build-studio_plans', {}); c.need(r.ok && Array.isArray(r.plans), 'the plans', r); return r.plans; };
      const before = await list('backend');
      c.step(1, `read: ${before.length} plans`);
      const made = await c.call('backend', 'build-studio_plan_add', { title: c.mark, notes: 'A marked test row written by deploy/backend/check-stores.mjs and removed by the same run.' });
      c.need(made.ok && made.plan?.id, 'writing the marked plan', made);
      const id = made.plan.id;
      c.made(() => c.call('backend', 'build-studio_plan_remove', { id }));
      c.step(2, `wrote the marked plan ${id} (planned)`);
      c.need((await list('backend')).some((p) => p.id === id), 'reading the marked plan back');
      c.step(3, 'read it back through the back end');
      c.need((await list('console')).some((p) => p.id === id), 'the console seeing the marked plan');
      c.step(4, 'the console sees the same plan');
      const gone = await c.call('backend', 'build-studio_plan_remove', { id });
      c.need(gone.ok, 'removing the marked plan', gone);
      c.done();
      c.step(5, 'removed only the marked plan');
      const after = await list('backend');
      c.need(!after.some((p) => p.id === id), 'the marked plan being gone');
      c.need(after.length === before.length, `the count coming back (${before.length} before, ${after.length} after)`);
      c.step(6, `read again: ${after.length} plans, as before`);
    },
  },
  {
    name: 'rules-plugin', label: 'Rules as axHub sees them (the Rules plugin\'s own rows): ax_plugins$rules/amberx_rows/{views,layout,drafts}, amberx_settings',
    audit: ['ax_plugins$rules/amberx_rows/{views,layout,drafts}', 'ax_plugins$rules/amberx_settings'],
    tools: [],
    missing: ['every tool: the Rules plugin offers no command to axHub (its commands name no effect), so /mcp has no read and no write of its rows. The rules themselves are the rules-store check'],
  },
  {
    name: 'skins-plugin', label: 'Skins as axHub sees them (the Skins plugin\'s own settings): ax_plugins$skins/*',
    audit: ['ax_plugins$skins/*'],
    tools: [],
    missing: ['every tool: the Skins plugin is not offered at /mcp, and its owner has no schema yet (nothing saved). The skin library is the skins check'],
  },
  {
    name: 'notices', label: 'Notices as axHub sees them (Phone Connect): ax_plugins$phone_connect/amberx_rows/notices',
    audit: ['ax_plugins$phone_connect/amberx_rows/{notices,state}', 'ax_plugins$phone_connect/amberx_settings'],
    tools: ['phone-connect_notices'],
    missing: ['a marked test row that is not sent: phone-connect_tell puts a real notice on Brett\'s phone', 'a remove of one notice: phone-connect_clear clears the whole list'],
  },
];

// ─── Gates ─────────────────────────────────────────────────────────────────

export function freshBackup(db, dir, now = Date.now()) {
  let names = [];
  try { names = readdirSync(dir); } catch { return null; }
  const re = new RegExp(`^${db}-(\\d{8}T\\d{6}Z)\\.dump$`);
  const found = names.filter((n) => re.test(n) && names.includes(`${n}.counts`))
    .map((n) => ({ file: path.join(dir, n), at: statSync(path.join(dir, n)).mtimeMs }))
    .sort((a, b) => b.at - a.at)[0];
  return found && now - found.at <= BACKUP_MAX_AGE_MS ? found : null;
}

export function throughConsole(url) {
  try { return CONSOLE_HOSTS.includes(new URL(url).hostname); } catch { return true; }
}

// ─── The hub's container and its calls ─────────────────────────────────────

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() || (r.error ? String(r.error.message) : '') };
}

function findHub(target) {
  const named = target === 'live' ? process.env.AXHUB_LIVE_CONTAINER : process.env.AXHUB_SANDBOX_CONTAINER;
  const ps = run('docker', ['ps', '--format', '{{.Names}}']);
  if (!ps.ok) fail(3, `docker is not reachable here (${ps.err})`);
  const names = ps.out.split('\n').filter(Boolean);
  if (named) return names.includes(named) ? named : null;
  for (const n of names) {
    if (target === 'sandbox' && n === 'axhub-sandbox') return n;
    const labels = run('docker', ['inspect', n, '--format', '{{json .Config.Labels}}']);
    if (!labels.ok) continue;
    const rules = Object.values(JSON.parse(labels.out || '{}')).filter((v) => typeof v === 'string' && v.includes('Host('));
    if (rules.some((rule) => HOSTS[target].some((h) => rule.includes(`Host(\`${h}\`)`)))) return n;
  }
  return null;
}

/** Runs inside the hub's container: initialize, then one tools/call (or tools/list); prints the answer as JSON. */
const CALL = `
const [url, envName, name, argsJson] = process.argv.slice(1);
const head = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + (process.env[envName] || '') };
const parse = async (r) => { const t = await r.text(); const line = t.split('\\n').find((l) => l.startsWith('data:')); try { return JSON.parse(line ? line.slice(5) : t); } catch { return { raw: t.slice(0, 300) }; } };
(async () => {
  try {
    const init = await fetch(url, { method: 'POST', headers: head, signal: AbortSignal.timeout(10000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'axf-check-stores', version: '1' } } }) });
    const sid = init.headers.get('mcp-session-id');
    const first = await parse(init);
    if (!init.ok) { console.log(JSON.stringify({ status: init.status, answer: first })); return; }
    if (sid) head['mcp-session-id'] = sid;
    const body = name === '' ? { jsonrpc: '2.0', id: 2, method: 'tools/list' } : { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: JSON.parse(argsJson || '{}') } };
    const r = await fetch(url, { method: 'POST', headers: head, signal: AbortSignal.timeout(30000), body: JSON.stringify(body) });
    console.log(JSON.stringify({ status: r.status, answer: await parse(r) }));
  } catch (e) { console.log(JSON.stringify({ status: 'unreachable: ' + (e.cause?.code || e.message) })); }
})();`;

function door(container, url, envName, name, args) {
  const r = run('docker', ['exec', '-e', envName, container, 'node', '-e', CALL, url, envName, name, JSON.stringify(args ?? {})]);
  let got;
  try { got = JSON.parse(r.out.split('\n').pop()); } catch { return { ok: false, code: 'failed', message: `the call did not run (${r.err.slice(0, 200)})` }; }
  if (got.status !== 200) return { ok: false, code: 'unreachable', message: `${url} answered ${got.status}${got.answer?.message ? `: ${got.answer.message}` : ''}` };
  if (got.answer?.error) return { ok: false, code: 'rpc', message: got.answer.error.message };
  if (name === '') return { ok: true, tools: (got.answer?.result?.tools ?? []).map((t) => t.name) };
  const text = got.answer?.result?.content?.[0]?.text ?? '';
  let value;
  try { value = JSON.parse(text); } catch { value = { said: text }; }
  return { ...(isObj(value) ? value : { value }), ok: got.answer?.result?.isError !== true && (isObj(value) ? value.ok !== false : true) };
}

// ─── One store ─────────────────────────────────────────────────────────────

class CheckFailed extends Error {}

async function checkStore(store, env) {
  say(`── ${store.name}: ${store.label}`);
  const offered = env.tools;
  const absent = store.tools.filter((t) => !offered.includes(t));
  const missing = [...(store.missing ?? []), ...absent.map((t) => `the tool ${t} is not offered by the back end's /mcp`)];
  if (missing.length || !store.check) {
    for (const m of missing) say(`   MISSING ${m}`);
    say(`   FAIL ${store.name}: cannot be checked through the back end (nothing was written)`);
    return false;
  }
  if (store.note) say(`   note: ${store.note}`);
  if (env.dry) {
    say(`   dry run: would call ${store.tools.join(', ')} at ${env.backend} (and the read at ${env.console}) with the mark ${env.mark}`);
    return true;
  }
  let undo = null;
  const c = {
    mark: env.mark, stamp: env.stamp,
    call: async (via, name, args) => door(env.hub, via === 'console' ? env.console : env.backend, env.envName, name, args),
    need: (cond, what, got) => { if (!cond) throw new CheckFailed(`${what} failed${got !== undefined ? `: ${JSON.stringify(isObj(got) ? { code: got.code, message: got.message ?? got.said } : got).slice(0, 300)}` : ''}`); },
    step: (n, line) => say(`   ${n}. ${line}`),
    made: (fn) => { undo = fn; },
    done: () => { undo = null; },
  };
  try {
    await store.check(c);
    say(`   PASS ${store.name}`);
    return true;
  } catch (e) {
    say(`   FAIL ${store.name}: ${e.message}`);
    if (undo) {
      const r = await undo().catch((x) => ({ ok: false, message: x.message }));
      say(`   the marked row was ${r?.ok ? 'removed after the failure' : `NOT removed after the failure (${r?.message ?? 'no answer'}): remove the row marked ${env.mark} by hand`}`);
    }
    return false;
  }
}

// ─── Command line ──────────────────────────────────────────────────────────

function list() {
  for (const s of STORES) {
    say(`${s.check && !s.missing?.length ? 'checkable' : 'missing  '} ${s.name.padEnd(13)} ${s.label}`);
    for (const m of s.missing ?? []) say(`              missing: ${m}`);
  }
}

async function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const known = ['--store', '--all', '--live', '--dry-run', '--list', '--help'];
  const unknown = [...flags].filter((f) => !known.includes(f));
  if (unknown.length) fail(2, `unknown flag ${unknown.join(', ')}`);
  if (flags.has('--help') || (!flags.has('--store') && !flags.has('--all') && !flags.has('--list'))) {
    say('Usage: node deploy/backend/check-stores.mjs --store <name> | --all | --list [--live] [--dry-run]');
    say(`Stores: ${STORES.map((s) => s.name).join(', ')}`);
    process.exit(flags.has('--help') ? 0 : 2);
  }
  if (flags.has('--list')) return list();
  const named = flags.has('--store') ? argv[argv.indexOf('--store') + 1] : null;
  if (flags.has('--store') && flags.has('--all')) fail(2, 'one of --store <name> or --all');
  if (flags.has('--store') && (!named || named.startsWith('--'))) fail(2, 'name the store: --store <name>');
  const stores = named ? STORES.filter((s) => s.name === named) : STORES;
  if (!stores.length) fail(2, `no store "${named}" (stores: ${STORES.map((s) => s.name).join(', ')})`);
  // a store the door has no full check for is named at once, before any gate or call (with --all: the first one stops it)
  const unchecked = stores.find((s) => s.missing?.length || !s.check);
  if (unchecked && (named || stores.indexOf(unchecked) === 0)) {
    await checkStore(unchecked, { tools: unchecked.tools });
    if (!named) say(`Stopped at ${unchecked.name}: 0 of ${stores.length} passed before it.`);
    process.exit(1);
  }

  const target = flags.has('--live') ? 'live' : 'sandbox';
  const t = TARGETS[target];
  const connection = JSON.parse(readFileSync(CONNECTION, 'utf8'));
  const envName = connection.auth?.env ?? 'AMBERX_MCP_TOKEN';
  const backend = process.env.AXF_CHECK_BACKEND_URL || t.backend || connection.url;
  const consoleDoor = process.env.AXF_CHECK_CONSOLE_URL || t.console;
  say(`Target: ${target} (database ${t.db}). Back end: ${backend}. Console (read only, step 4): ${consoleDoor}.`);
  if (throughConsole(backend)) fail(2, `${backend} is a console's door, not the back end's: the check never goes through the console. Nothing was called.`);

  const dir = process.env.AXF_BACKEND_BACKUPS || path.join(os.homedir(), 'hub', 'data', 'axf-backend', 'backups');
  const backup = freshBackup(t.db, dir);
  if (!backup) fail(5, `no backup of ${t.db} by deploy/backend/backup-db.sh in the last 24 hours in ${dir} (with its .counts). Run ${target === 'sandbox' ? 'AMBERX_BACKUP_DB=amberx_sandbox ' : ''}deploy/backend/backup-db.sh and verify-backup.sh first. Nothing was called.`);
  say(`Backup: ${path.basename(backup.file)} (${Math.round((Date.now() - backup.at) / 60000)} minutes old).`);

  if (!process.env[envName]) fail(4, `$${envName} is not set: load axHub's token for the back end into this shell (${connection.auth?.file ?? 'the hub\'s environment'}). Nothing was called.`);
  const hub = findHub(target);
  if (!hub) fail(3, `no ${target} axHub is running on this host (looked for ${target === 'sandbox' ? 'a container named axhub-sandbox or ' : ''}one routed to ${HOSTS[target].join(' or ')}; set ${target === 'live' ? 'AXHUB_LIVE_CONTAINER' : 'AXHUB_SANDBOX_CONTAINER'}). Nothing was called.`);
  say(`axHub (${target}): container ${hub}.`);
  const listed = door(hub, backend, envName, '', {});
  if (!listed.ok) fail(3, `axHub cannot open the back end's door: ${listed.message}. Nothing was written.`);
  say(`The back end offers ${listed.tools.length} tools to axHub.`);

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').toLowerCase();
  const env = { hub, backend, console: consoleDoor, envName, tools: listed.tools, dry: flags.has('--dry-run'), stamp, mark: `axf-store-check-${stamp}` };
  let passed = 0;
  for (const s of stores) {
    if (!(await checkStore(s, env))) {
      say(stores.length > 1 ? `Stopped at ${s.name}: ${passed} of ${stores.length} passed before it.` : '');
      process.exit(1);
    }
    passed += 1;
  }
  say(`${passed} of ${stores.length} store${stores.length === 1 ? '' : 's'} ${env.dry ? 'would be checked' : 'passed'}.`);
}

export { STORES };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
