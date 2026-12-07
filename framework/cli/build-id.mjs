#!/usr/bin/env node
/**
 * build-id — the IO side of build-id@1 (framework/spec/BUILD-ID.md): the ONE place a build ID is made.
 *
 * Brett, Nov 30 2026: one id, made on the VPS the moment a plan is created in Plan Studio. `createBuildId` here is
 * that place: it reads every name in use (builds store ids and aliases, every provenance record), calls the pure maker
 * (framework/core/build-id.mjs makeBuildId) and writes the provenance record before it answers. The console server
 * (POST /api/build-id), the MCP tools, this CLI, AmberX voice and Plan Studio all end here. A process that is not on
 * the VPS asks the console instead (`requestBuildId`); it never makes an id.
 *
 *   node framework/cli/build-id.mjs create "<title>" [--body "…"] [--via cli] [--by <who>] [--under "A > B"] [--json]
 *                                                            a new plan in Plan Studio and its build ID (--plan <item>: the id
 *                                                            only, for that item; --under: filed in that group, made if missing)
 *   node framework/cli/build-id.mjs get <id> [--json]        state: valid, made, landed, status, provenance, the gate's answer
 *   node framework/cli/build-id.mjs check <id> [--json]      the gate: exit 0 when the id may be built, 1 with the reason
 *   node framework/cli/build-id.mjs list [--json]            every provenance record
 *   node framework/cli/build-id.mjs migrate [--apply] [--json]   legacy records for builds that existed before the rule
 *
 * Records: <projects>/amberx-axf/_data/build-ids/<id>.json (AXF_BUILD_IDS_DIR in tests), which
 * framework/schemas/data-store-paths.json maps to the data-store@1 key `builds/ids/<id>.json` (axf-data table
 * `build_ids`), read and written through framework/core/data-files.mjs so they follow the namespace's mode.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as DF from '../core/data-files.mjs';
import * as B from '../core/build-id.mjs';
import * as BS from './builds-store.mjs';

const str = (v, max = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);

/**
 * Where the provenance records are kept. A scratch run (a test's own builds store, AXF_BUILDS_STORE, its own plan
 * tree, AXF_PLAN_TREE_DIR, or its own pending file, AXF_PENDING_FILE) keeps its records beside it, never in the real folder.
 */
export function idsDir(env = process.env) {
  if (env.AXF_BUILD_IDS_DIR) return str(env.AXF_BUILD_IDS_DIR, 4000);
  if (env.AXF_BUILDS_STORE) return join(dirname(str(env.AXF_BUILDS_STORE, 4000)), 'build-ids');
  if (env.AXF_PLAN_TREE_DIR) return join(str(env.AXF_PLAN_TREE_DIR, 4000), 'build-ids');
  if (env.AXF_PENDING_FILE) return join(dirname(str(env.AXF_PENDING_FILE, 4000)), 'build-ids');
  return join(DF.roots(env).projects, 'amberx-axf', '_data', 'build-ids');
}
/** A scratch run: its own records folder, its own store or its own plan tree. */
const scratch = (env) => !!(env.AXF_BUILD_IDS_DIR || env.AXF_BUILDS_STORE || env.AXF_PLAN_TREE_DIR || env.AXF_PENDING_FILE);
const fileOf = (id, env) => join(idsDir(env), `${id}.json`);
const safeName = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,199}$/.test(id);

/**
 * Is this process where ids are made? The VPS: the hub's project data is mounted (the console container and the host
 * both have it) or axf-data is configured for this host. Tests name their own records folder (AXF_BUILD_IDS_DIR).
 * AXF_BUILD_ID_MAKER=0 forces "not here" (a desktop checkout that happens to have a /projects folder).
 */
export function onVps(env = process.env) {
  if (env.AXF_BUILD_ID_MAKER === '0') return false;
  if (env.AXF_BUILD_ID_MAKER === '1' || scratch(env)) return true;
  try { if (statSync(join(DF.roots(env).projects, 'amberx-axf', '_data')).isDirectory()) return true; } catch { /* not mounted */ }
  return !!DF.remoteConfig(env);
}

/** The provenance record of `id`, or null. Never throws: an unreadable record reads as none (the gate then refuses). */
export function readRecord(id, { env = process.env } = {}) {
  if (!safeName(id)) return null;
  try { const r = B.normRecord(DF.readJsonSync(fileOf(id, env), null)); return r && r.id === id ? r : null; } catch { return null; }
}
/** Every provenance record, by id. */
export function listRecords({ env = process.env } = {}) {
  const out = [];
  for (const name of DF.listSync(idsDir(env))) { if (!name.endsWith('.json')) continue; const r = readRecord(name.slice(0, -5), { env }); if (r) out.push(r); }
  return out;
}
/** The ids that have a record: one listing (the gate's "is there a record" for a whole pass). Throws when unreadable. */
export function listNames({ env = process.env } = {}) { return DF.listSync(idsDir(env)).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)); }
/** The record a person's un-reject writes for an id the maker did not make (framework/cli/build-gate.mjs unreject only). */
export function writeApproved({ id, title = '', by = '', at = '', plan = '' } = {}, { env = process.env } = {}) {
  const rec = B.approvedRecord({ id, title, by, at, host: hostname(), plan });
  if (!rec || !safeName(rec.id) || !str(by).trim()) throw new Error('an approved record needs an id and the person who approved it');
  if (readRecord(rec.id, { env })) return readRecord(rec.id, { env });
  writeRecord(rec, env); return rec;
}
function writeRecord(rec, env) { const f = fileOf(rec.id, env); try { mkdirSync(dirname(f), { recursive: true }); } catch { /* axf-data only */ } DF.writeJsonSync(f, rec); }

// one maker at a time on this machine: two plans created in the same instant never get the same id
function withLock(env, fn) {
  let dir = join(scratch(env) ? idsDir(env) : DF.roots(env).data, '.build-id.lock');
  try { mkdirSync(dirname(dir), { recursive: true }); } catch { /* read-only parent: the mkdir below says so */ }
  const until = Date.now() + 15000;
  for (;;) {
    try { mkdirSync(dir); break; } catch (e) {
      // a data folder this user cannot write (another owner, read-only): lock in the temp folder instead of failing the plan
      if (e.code !== 'EEXIST') { if (!dir.startsWith(tmpdir())) { dir = join(tmpdir(), 'axf-build-id.lock'); continue; } throw e; }
      try { if (Date.now() - statSync(dir).mtimeMs > 30000) { rmSync(dir, { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() > until) throw new Error('the build ID maker is busy: try again');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try { return fn(); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function storeBuilds() { try { return BS.loadStore().builds; } catch (e) { throw new Error(`the builds store cannot be read (${str(e?.message || e, 200)}): no build ID was made`); } }
function storeHas(name) { try { return !!BS.findBuildRow(name); } catch (e) { throw new Error(`the builds store cannot be read (${str(e?.message || e, 200)}): no build ID was made`); } }

/**
 * THE one place a build ID is made. → { id, record }. Refuses off the VPS (use requestBuildId).
 *   plan    the Plan Studio item the id is for ('' or 'self' = the plan carries the id itself)
 *   adopt   an existing Plan Studio item id to keep as the build ID (an item sent as a plan that was not created as one)
 *   builds  the builds to check names against (tests); by default the builds store is asked name by name, and a store
 *           that cannot be read makes no id
 */
export function createBuildIdSync({ title = '', via = 'console', by = '', plan = '', adopt = '', env = process.env, builds = null, now = () => new Date().toISOString() } = {}) {
  if (!onVps(env)) throw Object.assign(new Error('build IDs are made on the VPS only: ask the console (POST /api/build-id)'), { code: 'not_vps' });
  if (via === 'migration') throw new Error('a request cannot make a migration record');
  return withLock(env, () => {
    const records = new Set(listRecords({ env }).map((r) => r.id));
    const names = builds ? new Set([...builds.flatMap(B.namesOf), ...builds.map((b) => str(b?.pendingId)).filter(Boolean)]) : null;
    const taken = (x) => records.has(x) || (names ? names.has(x) : storeHas(x));
    const made = B.makeBuildId({ title, taken, via, by, at: now(), host: hostname(), plan: plan === 'self' ? '' : plan, adopt });
    if (existsSync(fileOf(made.id, env)) || readRecord(made.id, { env })) throw new Error(`"${made.id}" was just taken: try again`);
    writeRecord(made.record, env);
    return made;
  });
}
export async function createBuildId(o = {}) { return createBuildIdSync(o); }

/**
 * The group a filer's fix plans go in (Fixes, then the filer's own subgroup): fixesUnder('Lander') = 'Fixes > Lander fixes'.
 * The lander and the watchdog pass it as `under`, so their fix plans never land at the top level of Plan Studio.
 */
export const FIXES_GROUP = 'Fixes';
export const fixesUnder = (filer) => `${FIXES_GROUP} > ${str(filer, 60).trim()} fixes`;

/**
 * A new plan in Plan Studio and its build ID, in one go (the VPS endpoint's create): Plan Studio adds the plan item
 * and asks createBuildId for its id, so the plan and the id never exist apart. `plan` given = the caller IS Plan
 * Studio making that item (it only needs the id). `under` ('A > B') files the plan in that group (Plan Studio finds
 * or makes each part); none = the top level. Where the Plan Studio plugin is not installed, or in a scratch run
 * that names no plan tree of its own, the id is made alone (the real plan tree is never touched by a test).
 */
export async function createPlanAndId(o = {}) {
  const env = o.env ?? process.env;
  if (o.plan || o.adopt || o.builds || (scratch(env) && !env.AXF_PLAN_TREE_DIR)) return createBuildId(o);
  let ps = null;
  try { ps = await import(new URL('../../apps/console-web/plugins/plan-studio-2/tree.mjs', import.meta.url).href); } catch (e) { if (e?.code !== 'ERR_MODULE_NOT_FOUND') throw e; } // axf-plugin:plan-studio-2
  if (typeof ps?.createPlan !== 'function') return createBuildId(o);
  return ps.createPlan({ title: o.title, body: o.body || '', via: o.via || 'console', by: o.by || '', under: str(o.under, 300) });
}

/** Ask the VPS for an id from anywhere: here when this is the VPS, else the console's POST /api/build-id. */
export async function requestBuildId(o = {}) {
  const env = o.env ?? process.env;
  if (onVps(env)) return createPlanAndId(o);
  if (o.adopt) throw new Error('an item id is adopted as a build ID by Plan Studio on the VPS only');
  const r = await consoleCall('POST', '/api/build-id', { title: o.title, via: o.via || 'cli', by: o.by || '', plan: o.plan || '', body: o.body || '', ...(o.under ? { under: str(o.under, 300) } : {}) }, env);
  if (!r?.id) throw new Error(`the console made no build ID: ${str(r?.detail || r?.error || JSON.stringify(r), 300)}`);
  return { id: r.id, record: r.record ?? null };
}
/** The same ask for callers that cannot await (store transactions, the pending list): a child process, one answer. */
export function requestBuildIdSync({ title = '', via = 'cli', by = '', plan = '', body = '', adopt = '', under = '', env = process.env } = {}) {
  const self = new URL(import.meta.url).pathname;
  const r = spawnSync(process.execPath, [self, 'create', str(title), '--via', via, ...(by ? ['--by', by] : []), ...(plan ? ['--plan', plan] : []), ...(body ? ['--body', str(body, 20000)] : []), ...(adopt ? ['--adopt', adopt] : []), ...(under ? ['--under', str(under, 300)] : []), '--json'], { encoding: 'utf8', env, timeout: 60000 });
  let j = null; try { j = JSON.parse(r.stdout); } catch { /* not JSON: the error below */ }
  if (r.status !== 0 || !j?.id) throw new Error(`no build ID was made: ${str(j?.error || r.stderr || r.error?.message || 'the maker did not answer', 300).trim()}`);
  return { id: j.id, record: j.record ?? null };
}
async function consoleCall(method, path, body, env = process.env) {
  const base = str(env.AXF_CONSOLE_URL, 400) || 'https://console.amberxai.com';
  const token = str(env.AXF_TOKEN, 4000);
  const res = await fetch(`${base.replace(/\/+$/, '')}${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch { /* plain text */ }
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${str(j?.detail || j?.error || text, 300)}`);
  return j;
}

/** Record the Plan Studio item an id belongs to (the only change a record ever gets). */
export function setPlan(id, plan, { env = process.env } = {}) {
  const r = readRecord(id, { env }); if (!r) return null;
  if (r.plan === str(plan, 200)) return r;
  const next = { ...r, plan: str(plan, 200) }; writeRecord(next, env); return next;
}

/** The state of an id (build-id@1 `state`): format, provenance, the build's status, the gate's answer. */
export async function stateOf(id, { env = process.env, builds = null } = {}) {
  const v = str(id, 200).trim();
  const list = builds ?? storeBuilds();
  const build = B.resolveBuild(list, v);
  const record = readRecord(build?.id ?? v, { env });
  const gate = B.gateBuildId(build?.id ?? v, { record, build });
  return {
    $axf: 'build-id-state@1', id: build?.id ?? v, valid: B.validateBuildId(build?.id ?? v, { legacy: record?.origin === 'legacy' }).ok, made: !!record, landed: B.isLanded(build),
    status: str(build?.status, 40), title: str(build?.title || record?.title), record, gate, rejection: B.normRejection(build?.rejection),
    ...(build && build.id !== v ? { askedAs: v } : {}),
  };
}
/** The gate for one id, read from the store and the records (pipeline intake, `check`). */
export function gateOf(id, { env = process.env, build = null } = {}) {
  const v = typeof id === 'string' ? id.trim() : '';
  return B.gateBuildId(v, { record: v ? readRecord(v, { env }) : null, build });
}

/**
 * Legacy records for the builds that existed before the rule (every build in the store that has no record yet and was
 * created before `before`, default now). Idempotent; a build made after the rule without a record gets none: the gate
 * refuses it. → { wrote: [id…], kept: n, skipped: [id…] }
 */
export function migrateLegacy({ apply = false, env = process.env, builds = null, before = '', now = () => new Date().toISOString() } = {}) {
  const list = builds ?? storeBuilds();
  const have = new Set(listRecords({ env }).map((r) => r.id));
  const out = { apply, wrote: [], kept: 0, skipped: [] };
  const at = now();
  for (const b of list) {
    if (!b?.id) continue;
    if (have.has(b.id)) { out.kept += 1; continue; }
    if (!safeName(b.id) || (before && str(b.createdAt) && str(b.createdAt) >= before)) { out.skipped.push(b.id); continue; }
    if (apply) writeRecord(B.legacyRecord({ id: b.id, title: b.title, at, host: hostname(), plan: str(b.planRef, 200) }), env);
    out.wrote.push(b.id);
  }
  return out;
}

// ------------------------------------------------------------------ CLI

async function main(argv) {
  const json = argv.includes('--json');
  const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? str(argv[i + 1], 20000) : ''; };
  const valued = new Set(['via', 'by', 'plan', 'before', 'body', 'adopt', 'under']);
  const pos = []; for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith('--')) { if (valued.has(argv[i].slice(2))) i += 1; continue; } pos.push(argv[i]); }
  const [cmd, ...rest] = pos;
  const out = (o, line) => console.log(json ? JSON.stringify(o) : line);
  if (cmd === 'create') {
    const title = rest.join(' ').trim(); if (!title) throw new Error('create "<title>"');
    const r = await requestBuildId({ title, via: flag('via') || 'cli', by: flag('by') || str(process.env.AXF_AGENT_NAME || process.env.USER, 80), plan: flag('plan'), body: flag('body'), adopt: flag('adopt'), under: flag('under') });
    return out({ ok: true, ...r }, r.id);
  }
  if (cmd === 'get' || cmd === 'check') {
    if (!rest[0]) throw new Error(`${cmd} <id>`);
    const s = onVps() ? await stateOf(rest[0]) : await consoleCall('GET', `/api/build-id/${encodeURIComponent(rest[0])}`);
    if (cmd === 'check') { out({ ok: !!s.gate?.ok, id: s.id, ...(s.gate?.ok ? {} : { reason: s.gate?.reason, detail: s.gate?.detail }) }, s.gate?.ok ? `${s.id}: ok` : `${s.id}: rejected (${s.gate?.reason}): ${s.gate?.detail}`); process.exitCode = s.gate?.ok ? 0 : 1; return; }
    return out({ ok: true, ...s }, `${s.id}: ${s.made ? `made ${s.record.at.slice(0, 10)} (${s.record.origin}, via ${s.record.via}${s.record.by ? `, ${s.record.by}` : ''})` : 'not made by Plan Studio'} · ${s.status || 'no build yet'}${s.landed ? ' · landed' : ''}${s.gate?.ok ? '' : ` · gate: ${s.gate?.reason}`}`);
  }
  if (cmd === 'list') { const l = listRecords(); return out({ ok: true, records: l }, l.map((r) => `${r.id}  ${r.origin}  ${r.via}  ${r.at.slice(0, 10)}  ${r.title}`).join('\n') || 'No build IDs.'); }
  if (cmd === 'migrate') {
    const r = migrateLegacy({ apply: argv.includes('--apply'), before: flag('before') });
    return out({ ok: true, ...r }, `${r.apply ? 'wrote' : 'would write'} ${r.wrote.length} legacy record(s), ${r.kept} already there${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`);
  }
  throw new Error('usage: build-id.mjs create "<title>" | get <id> | check <id> | list | migrate [--apply]   [--json]');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: str(e?.message || e, 600) })); else console.error(`build-id: ${e?.message || e}`); process.exit(1); });
}
