#!/usr/bin/env node
/**
 * build-items — the one table (build-item@1): Plan Studio plans and builds are the same row, moved along by status.
 *
 * Where it lives: axf-data, namespace `builds`, one record per row (Postgres table `build_items`, a RecordTable in
 * services/axf-data/tables.py; contract in framework/spec/DATA-STORE.md → "The one table"):
 *
 *   builds/items/<profile>/p-<id>.json   a row that is (or began as) a plan: `plan` = the plan-tree@1 item and every
 *                                        item under it up to the next plan; once sent it also carries `build`
 *   builds/items/<profile>/b-<id>.json   a row that began as a build: `build` = the builds@1 record
 *   builds/items/<profile>/_head.json    the builds store's own fields (rev, meta, rules, drafts, buildSeq…)
 *   builds/items/<profile>/_tree.json    the plan tree's own fields (rev, trash), the order of its items and the items
 *                                        that sit under no plan
 *   builds/items/_store/active.json      build-store-profiles@1: the profile list and the ONE active profile
 *
 * A row's `status` is plan → pending → queued → building → built → landed (or failed / archived), worked out from the
 * record on every write (framework/core/build-pipeline.mjs storeStatusOf). "Send to build" is a status move: the build
 * record is written onto the plan's own row (placeBuild), never copied to a second one.
 *
 * Build store profiles: every row belongs to one profile (its `profile` column and its key). One profile is active;
 * every read here takes the active profile's rows and no others. AXF_BUILD_STORE_PROFILE=<id> makes one process read
 * another profile without changing the saved pick.
 *
 * Mode (framework/cli/data-mode.mjs table …): the key-level mode of `builds` → `items/` in the data-store mode document.
 *   local     not in use: the builds store and the plan tree are read and written where they always were
 *   shadow    the same, and every write is also made on the table (a failure is a drift line, never an error)
 *   cutover   the table is the store: builds-store.mjs and Plan Studio 2.0 read and write these rows only
 *   rollback  writes are refused until the older stores have caught up
 *
 * Every call here is synchronous (the builds store is): one child process (build-items-call.mjs) lists the profile's keys
 * and fetches only the rows whose etag it has not seen (a per-machine cache), so a read costs one list call.
 */
import { planRefOf } from '../core/build-id.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataStoreError } from '../core/data-store.mjs';
import * as files from '../core/data-files.mjs';
import { storeStatusOf, STORE_STATUSES } from '../core/build-pipeline.mjs';

export const SCHEMA = 'build-item@1';
export const PROFILES_SCHEMA = 'build-store-profiles@1';
export const NS = 'builds';
export const PREFIX = 'items/';
export const ACTIVE_KEY = `${NS}/${PREFIX}_store/active.json`;
export const MODE_KEY = 'items/';
export const DEFAULT_PROFILE = 'default';
export const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const POS_GAP = 1024;
const HERE = fileURLToPath(new URL('.', import.meta.url));
const str = (v) => (typeof v === 'string' ? v : '');
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => files.canonical(a) === files.canonical(b);
const nowIso = () => new Date().toISOString();

export class ItemsConflict extends Error { constructor(m, d = {}) { super(m); this.code = 'conflict'; Object.assign(this, d); } }

// ───────────────────────────────────────────────────────────────── pure: keys and rows
/** A row id as one key segment: itself when it is short and plain, else its start + the first 16 hex of its SHA-256. */
export function segOf(id) {
  const s = str(id);
  if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s)) return s;
  const plain = s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 44) || 'x';
  return `${plain}--${createHash('sha256').update(s).digest('hex').slice(0, 16)}`;
}
export const profileOk = (id) => PROFILE_ID.test(str(id));
export const prefixOf = (profile) => `${PREFIX}${profile}/`;
export const rowKey = (profile, origin, id) => `${NS}/${prefixOf(profile)}${origin === 'plan' ? 'p' : 'b'}-${segOf(id)}.json`;
export const headKey = (profile) => `${NS}/${prefixOf(profile)}_head.json`;
export const treeKey = (profile) => `${NS}/${prefixOf(profile)}_tree.json`;

/**
 * One row from its parts. `plan` = { item, nodes } (a plan-tree@1 plan and the items it owns), `build` = a builds@1
 * record, `pos` = where the build sits in the builds list. Every summary field is derived, so a row can always be
 * rebuilt from its parts and nothing in it can disagree with them. services/axf-data/migrations is the Python twin.
 */
export function composeRow({ profile, plan = null, build = null, pos = 0 }) {
  const src = build ?? plan.item;
  const row = {
    $axf: SCHEMA, id: plan ? str(plan.item.id) : str(build.id), profile, kind: build ? 'build' : 'plan',
    status: build ? storeStatusOf(build) : 'plan', state: str(src.status), title: str(src.title),
    priority: str(build?.priority) || str(plan?.item.priority),
    createdAt: str((plan?.item ?? build).createdAt), updatedAt: str(src.updatedAt),
  };
  if (build) { row.buildId = str(build.id); row.planRef = planRefOf(build); row.deleted = build.deleted === true; row.pos = pos; row.build = build; }
  if (plan) row.plan = { item: plan.item, nodes: plan.nodes ?? [] };
  return row;
}
export const headRow = (profile, head) => ({ $axf: SCHEMA, id: '_head', profile, kind: 'head', status: '', head });
export const treeRow = (profile, { head, order, loose }) => ({ $axf: SCHEMA, id: '_tree', profile, kind: 'tree', status: '', tree: head, order, loose });

/** A builds@1 store as its head (everything but the builds) and its builds. */
export function splitStore(store) { const { builds = [], ...head } = store ?? {}; return { head, builds: Array.isArray(builds) ? builds : [] }; }
/** The builds@1 store of a profile's rows: the head row's fields + every row's build, in list order. */
export function joinStore(head, rows) {
  const withBuild = rows.filter((r) => r && r.build && typeof r.build === 'object');
  withBuild.sort((a, b) => (Number(a.pos) || 0) - (Number(b.pos) || 0) || (str(a.buildId) < str(b.buildId) ? -1 : 1));
  return { ...(head ?? {}), builds: withBuild.map((r) => r.build) };
}

/**
 * A plan-tree@1 state as rows: each plan with the items it owns (every item under it up to the next plan), the items
 * under no plan (`loose`), the order of all items, and the state's own fields (`head`: rev, trash…).
 */
export function splitTree(state) {
  const { items = [], ...head } = state ?? {};
  const list = (Array.isArray(items) ? items : []).filter((i) => i && typeof i === 'object');
  const byId = new Map(list.map((i) => [i.id, i]));
  const plans = new Map(list.filter((i) => i.kind === 'plan').map((i) => [i.id, { item: i, nodes: [] }]));
  const loose = [];
  const ownerOf = (it) => { const seen = new Set(); for (let p = byId.get(it.parent); p && !seen.has(p.id); p = byId.get(p.parent)) { if (p.kind === 'plan') return p.id; seen.add(p.id); } return ''; };
  for (const it of list) { if (it.kind === 'plan') continue; const o = ownerOf(it); if (o) plans.get(o).nodes.push(it); else loose.push(it); }
  return { head, order: list.map((i) => i.id), loose, plans };
}
/** The plan-tree@1 state of a profile's rows (the inverse of splitTree). */
export function joinTree(tree, rows) {
  const nodes = new Map();
  for (const it of tree?.loose ?? []) nodes.set(it.id, it);
  for (const r of rows) if (r?.plan?.item) { nodes.set(r.plan.item.id, r.plan.item); for (const n of r.plan.nodes ?? []) nodes.set(n.id, n); }
  const items = [];
  for (const id of tree?.order ?? []) if (nodes.has(id)) { items.push(nodes.get(id)); nodes.delete(id); }
  for (const it of nodes.values()) items.push(it); // rows another writer added since the order was saved
  return { ...(tree?.tree ?? { $axf: 'plan-tree@1', rev: 0, trash: [] }), items };
}

/** Builds that still hold their plan: a newer send may not take the row from them. */
const liveBuild = (b) => !!b && b.deleted !== true && !['archived', 'landed', 'complete'].includes(b.status);
/**
 * Where a build's record goes. A build sent from a plan (`planRef`) whose plan row exists and is free is written onto
 * that row: the plan becomes the build by a status move. A plan row still holding an earlier, finished build hands that
 * one to a row of its own first (`evict`). Anything else is a row of its own.
 *   → { key, origin: 'plan' | 'build', row (the row to extend) | null, evict: build | null }
 */
export function placeBuild(profile, build, { rows, planRows }) {
  const have = rows.get(build.id);
  if (have) return { key: have.key, origin: have.row.plan ? 'plan' : 'build', row: have.row, etag: have.etag, evict: null };
  const ref = planRefOf(build) || (planRows.has(build.id) ? build.id : ''); // build-id@1: the plan has the build's own id (or the old alias)
  const p = ref ? planRows.get(ref) : null;
  if (p && p.row.plan && (!p.row.build || !liveBuild(p.row.build))) return { key: p.key, origin: 'plan', row: p.row, etag: p.etag, evict: p.row.build ?? null };
  return { key: rowKey(profile, 'build', build.id), origin: 'build', row: null, etag: '', evict: null };
}

/** Counts of a profile's rows: per kind, per status, plans and builds (a sent plan counts as both). */
export function countsOf(rows) {
  const out = { rows: 0, plans: 0, builds: 0, sent: 0, kind: {}, status: {} };
  for (const r of rows) {
    if (!r || r.$axf !== SCHEMA || !['plan', 'build'].includes(r.kind)) continue;
    out.rows += 1; out.kind[r.kind] = (out.kind[r.kind] ?? 0) + 1; out.status[r.status] = (out.status[r.status] ?? 0) + 1;
    if (r.plan) out.plans += 1; if (r.build) out.builds += 1; if (r.plan && r.build) out.sent += 1;
  }
  return out;
}

/** Every row a profile holds for a builds@1 store and a plan-tree@1 state (the copy the migration makes). */
export function rowsFor(profile, { store = null, tree = null } = {}) {
  const out = new Map();
  if (store) {
    const { head, builds } = splitStore(store);
    out.set(headKey(profile), headRow(profile, head));
    builds.forEach((b, i) => out.set(rowKey(profile, 'build', b.id), composeRow({ profile, build: b, pos: (i + 1) * POS_GAP })));
  }
  if (tree) {
    const t = splitTree(tree);
    out.set(treeKey(profile), treeRow(profile, t));
    for (const [id, plan] of t.plans) out.set(rowKey(profile, 'plan', id), composeRow({ profile, plan }));
  }
  return out;
}

/**
 * Field by field: does the table hold what the sources hold? `rows` = the profile's rows (key → row). The builds store
 * and the plan tree are rebuilt from the rows and compared record by record; each difference is one drift line naming
 * the build / plan and the first fields that differ. → { ok, counts: { source, table }, drift: [{ kind, id, fields }] }
 */
export function compare(profile, rows, { store = null, tree = null } = {}) {
  const list = [...rows.values()];
  const drift = [];
  const fieldsOf = (a, b) => [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter((k) => !same(a?.[k], b?.[k])).slice(0, 8);
  const counts = { source: { plans: 0, builds: 0 }, table: { plans: countsOf(list).plans, builds: countsOf(list).builds } };
  if (store) {
    const got = joinStore(list.find((r) => r.kind === 'head')?.head, list);
    const want = splitStore(store);
    counts.source.builds = want.builds.length;
    const { builds: _b, ...gotHead } = got;
    if (!same(gotHead, want.head)) drift.push({ kind: 'head', id: '_head', fields: fieldsOf(gotHead, want.head) });
    const have = new Map(got.builds.map((b) => [b.id, b]));
    for (const b of want.builds) { const g = have.get(b.id); if (!g) drift.push({ kind: 'build', id: b.id, fields: ['(missing)'] }); else if (!same(g, b)) drift.push({ kind: 'build', id: b.id, fields: fieldsOf(g, b) }); have.delete(b.id); }
    for (const id of have.keys()) drift.push({ kind: 'build', id, fields: ['(extra)'] });
    if (!drift.length && !same(got.builds.map((b) => b.id), want.builds.map((b) => b.id))) drift.push({ kind: 'head', id: '_head', fields: ['(build order)'] });
    for (const r of list) if (r.build && (r.status !== storeStatusOf(r.build) || !STORE_STATUSES.includes(r.status))) drift.push({ kind: 'build', id: r.build.id, fields: ['status'] });
  }
  if (tree) {
    const got = joinTree(list.find((r) => r.kind === 'tree'), list);
    const { items: wantItems = [], ...wantHead } = tree;
    const { items: gotItems, ...gotHead } = got;
    counts.source.plans = wantItems.filter((i) => i.kind === 'plan').length;
    if (!same(gotHead, wantHead)) drift.push({ kind: 'tree', id: '_tree', fields: fieldsOf(gotHead, wantHead) });
    const have = new Map(gotItems.map((i) => [i.id, i]));
    for (const it of wantItems) { const g = have.get(it.id); const kind = it.kind === 'plan' ? 'plan' : 'item'; if (!g) drift.push({ kind, id: it.id, fields: ['(missing)'] }); else if (!same(g, it)) drift.push({ kind, id: it.id, fields: fieldsOf(g, it) }); have.delete(it.id); }
    for (const id of have.keys()) drift.push({ kind: 'item', id, fields: ['(extra)'] });
    if (!drift.length && !same(gotItems.map((i) => i.id), wantItems.map((i) => i.id))) drift.push({ kind: 'tree', id: '_tree', fields: ['(item order)'] });
  }
  if (store && counts.source.builds !== counts.table.builds) drift.push({ kind: 'count', id: 'builds', fields: [`${counts.source.builds} in the store, ${counts.table.builds} in the table`] });
  if (tree && counts.source.plans !== counts.table.plans) drift.push({ kind: 'count', id: 'plans', fields: [`${counts.source.plans} in the tree, ${counts.table.plans} in the table`] });
  return { ok: !drift.length, counts, drift };
}

// ───────────────────────────────────────────────────────────────── mode
/** The table's mode: the key-level entry `items/` of the `builds` namespace, and only that (never the namespace's own). */
export function mode(env = process.env) {
  if (env.AXF_BUILD_ITEMS_MODE) return files.MODES.includes(env.AXF_BUILD_ITEMS_MODE) ? env.AXF_BUILD_ITEMS_MODE : 'local';
  const m = str(files.modeDoc(env).namespaces?.[NS]?.keys?.[MODE_KEY]?.mode);
  if (!files.MODES.includes(m) || m === 'local') return 'local';
  return files.remoteConfig(env) ? m : 'local';
}
export const tableOn = (env = process.env) => { const m = mode(env); return m === 'cutover' || m === 'rollback'; };
export const shadowOn = (env = process.env) => mode(env) === 'shadow';

// ───────────────────────────────────────────────────────────────── IO: one child process per call
/** One batch of data-store@1 calls (build-items-call.mjs). AXF_BUILD_ITEMS_CALL may name another helper (tests). */
export function call(req) {
  const helper = process.env.AXF_BUILD_ITEMS_CALL || join(HERE, 'build-items-call.mjs');
  const cache = process.env.AXF_BUILD_ITEMS_CACHE || join(tmpdir(), `axf-build-items-${typeof process.getuid === 'function' ? process.getuid() : 0}`);
  let text;
  try { text = execFileSync(process.execPath, [helper], { input: JSON.stringify({ ...req, cache }), encoding: 'utf8', maxBuffer: files.CALL_SYNC_MAX_BUFFER, timeout: 180000 }); }
  catch (e) { throw new DataStoreError('unavailable', `build-items call failed: ${String(e.message).slice(0, 200)}`); }
  const r = JSON.parse(text.trim().split('\n').pop());
  if (!r.ok) throw new DataStoreError(r.code, r.message, { rev: r.rev, etag: r.etag });
  return r.result;
}
/** Run writes ({ op: 'put' | 'delete', key, data?, ifMatch?, create? }); `stop` ends at the first failure. → results per write. */
export const write = (ops, { stop = true } = {}) => (ops.length ? call({ op: 'write', ops, stop }).results : []);
const must = (results) => { const bad = results.find((r) => !r.ok); if (bad) { if (bad.code === 'conflict' || bad.code === 'exists' || bad.code === 'not_found') throw new ItemsConflict(`${bad.key}: ${bad.message}`, { key: bad.key }); throw new DataStoreError(bad.code, `${bad.key}: ${bad.message}`); } return results; };

// ───────────────────────────────────────────────────────────────── build store profiles
const emptyProfiles = () => ({ $axf: PROFILES_SCHEMA, id: '_active', kind: 'active-profile', profile: DEFAULT_PROFILE, profiles: [], updatedAt: '', by: '' });
function normProfiles(doc) {
  const d = doc && typeof doc === 'object' ? doc : {};
  const list = (Array.isArray(d.profiles) ? d.profiles : []).filter((p) => p && profileOk(p.id)).map((p) => ({ ...p, id: p.id, name: str(p.name) || p.id, description: str(p.description), createdAt: str(p.createdAt), createdBy: str(p.createdBy) }));
  const active = profileOk(d.profile) ? d.profile : DEFAULT_PROFILE;
  if (!list.some((p) => p.id === active)) list.unshift({ id: active, name: active, description: '', createdAt: '', createdBy: '' });
  return { ...emptyProfiles(), ...d, $axf: PROFILES_SCHEMA, id: '_active', kind: 'active-profile', profile: active, profiles: list };
}
/** The profile list and the active profile as stored ({ doc, etag }); a store that has none reads as `default` alone. */
export function readProfiles() {
  const r = call({ op: 'get', keys: [ACTIVE_KEY] }).items[0];
  return { doc: normProfiles(r?.data), etag: r?.etag ?? '' };
}
function saveProfiles(doc, etag, by) {
  const next = { ...doc, updatedAt: nowIso(), by: str(by) };
  must(write([{ op: 'put', key: ACTIVE_KEY, data: next, ...(etag ? { ifMatch: etag } : { create: true }) }]));
  return next;
}
/** The active profile's id: AXF_BUILD_STORE_PROFILE for this process, else the saved pick. */
export function activeProfile(env = process.env) {
  if (profileOk(env.AXF_BUILD_STORE_PROFILE)) return env.AXF_BUILD_STORE_PROFILE;
  return readProfiles().doc.profile;
}
/** Every profile with its row counts (plans, builds, per status) and which one is active. */
export function listProfiles({ counts = true } = {}) {
  const { doc } = readProfiles();
  const profiles = doc.profiles.map((p) => {
    const row = { ...p, active: p.id === doc.profile };
    if (counts) { const c = countsOf(snapshot({ profile: p.id }).items.map((i) => i.data)); Object.assign(row, { rows: c.rows, plans: c.plans, builds: c.builds, status: c.status }); }
    return row;
  });
  return { $axf: PROFILES_SCHEMA, active: doc.profile, profiles, updatedAt: doc.updatedAt, by: doc.by, mode: mode() };
}
export function getProfile(id) {
  const all = listProfiles({ counts: false });
  const p = all.profiles.find((x) => x.id === id || x.name.toLowerCase() === str(id).toLowerCase());
  if (!p) return null;
  const c = countsOf(snapshot({ profile: p.id }).items.map((i) => i.data));
  return { ...p, rows: c.rows, plans: c.plans, builds: c.builds, status: c.status, kind: c.kind };
}
export const profileIdOf = (name) => str(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
/** A new, empty profile (not made active unless `select`). */
export function createProfile({ id = '', name = '', description = '', by = '', select = false } = {}) {
  const pid = profileIdOf(id || name);
  if (!profileOk(pid)) throw new DataStoreError('invalid_body', 'a build store profile needs a name (letters, digits, dashes)');
  const { doc, etag } = readProfiles();
  if (doc.profiles.some((p) => p.id === pid)) throw new DataStoreError('exists', `build store profile "${pid}" exists already`);
  const next = { ...doc, profiles: [...doc.profiles, { id: pid, name: str(name) || pid, description: str(description), createdAt: nowIso(), createdBy: str(by) }], ...(select ? { profile: pid } : {}) };
  saveProfiles(next, etag, by);
  return getProfile(pid);
}
/** Make sure a profile is on the list (and that the list is stored at all: a first run writes it with `id` active). */
export function ensureProfile(id, { by = '' } = {}) {
  const { doc, etag } = readProfiles();
  if (!profileOk(id)) throw new DataStoreError('invalid_body', `"${id}" is not a profile id`);
  if (etag && doc.profiles.some((p) => p.id === id)) return false;
  const stamp = (p) => (p.createdAt ? p : { ...p, createdAt: nowIso(), createdBy: str(by) });
  const list = doc.profiles.some((p) => p.id === id) ? doc.profiles : [...doc.profiles, { id, name: id, description: '', createdAt: '', createdBy: '' }];
  const next = etag ? { ...doc, profiles: list.map(stamp) } : { ...doc, profile: id, profiles: list.filter((p) => p.id === id || p.createdAt).map(stamp) };
  saveProfiles(next, etag, by);
  return true;
}
/** Make `id` (an id or a name) the active profile: the one every builds and plans read takes its rows from. */
export function switchProfile(id, { by = '' } = {}) {
  const { doc, etag } = readProfiles();
  const want = str(id).trim().toLowerCase();
  const p = doc.profiles.find((x) => x.id === want) ?? doc.profiles.find((x) => x.name.toLowerCase() === want) ?? doc.profiles.find((x) => x.id === profileIdOf(want));
  if (!p) throw new DataStoreError('not_found', `no build store profile "${id}" (have: ${doc.profiles.map((x) => x.id).join(', ')})`);
  const from = doc.profile;
  if (from !== p.id) saveProfiles({ ...doc, profile: p.id }, etag, by);
  return { $axf: PROFILES_SCHEMA, active: p.id, from, changed: from !== p.id };
}
/** Give a profile another id: every row moves to the new key with its `profile` set, counted before the old keys go. */
export function renameProfile(from, to, { by = '' } = {}) {
  const tid = profileIdOf(to);
  const { doc, etag } = readProfiles();
  if (!doc.profiles.some((p) => p.id === from)) throw new DataStoreError('not_found', `no build store profile "${from}"`);
  if (!profileOk(tid) || doc.profiles.some((p) => p.id === tid)) throw new DataStoreError('exists', `build store profile "${tid}" exists already or is not a valid id`);
  const moved = copyRows(from, tid);
  const snap = snapshot({ profile: from });
  must(write(snap.items.map((i) => ({ op: 'delete', key: i.key, ifMatch: i.etag })), { stop: false }));
  saveProfiles({ ...doc, profile: doc.profile === from ? tid : doc.profile, profiles: doc.profiles.map((p) => (p.id === from ? { ...p, id: tid, name: p.name === from ? tid : p.name } : p)) }, etag, by);
  return { from, to: tid, rows: moved };
}
/** Copy rows of one profile into another (all of them, or those `pick(row)` keeps). Head and tree rows always go. → count */
export function copyRows(from, to, { pick = null } = {}) {
  const snap = snapshot({ profile: from });
  const have = new Map(snapshot({ profile: to }).items.map((i) => [i.key, i.etag]));
  const ops = [];
  for (const i of snap.items) {
    const r = i.data;
    if (pick && ['plan', 'build'].includes(r.kind) && !pick(r)) continue;
    const key = `${NS}/${prefixOf(to)}${i.key.slice(`${NS}/${prefixOf(from)}`.length)}`;
    ops.push({ op: 'put', key, data: { ...r, profile: to }, ...(have.has(key) ? { ifMatch: have.get(key) } : { create: true }) });
  }
  must(write(ops, { stop: false }));
  return ops.length;
}

// ───────────────────────────────────────────────────────────────── reads
/** Every row of a profile (the active one by default): [{ key, etag, data }], fetched through the etag cache. */
export function snapshot({ profile = '', only = '' } = {}) {
  const p = profile || activeProfile();
  const r = call({ op: 'snapshot', ns: NS, prefixes: (Array.isArray(only) ? only : [only]).map((o) => `${prefixOf(p)}${o}`) });
  return { profile: p, items: r.items };
}
function stateOf(snap) {
  const st = { profile: snap.profile, head: null, tree: null, rows: new Map(), planRows: new Map(), all: snap.items };
  for (const i of snap.items) {
    const r = i.data; if (!r || r.$axf !== SCHEMA) continue;
    if (r.kind === 'head') st.head = { key: i.key, etag: i.etag, row: r };
    else if (r.kind === 'tree') st.tree = { key: i.key, etag: i.etag, row: r };
    else { if (r.build) st.rows.set(r.build.id, { key: i.key, etag: i.etag, row: r }); if (r.plan) st.planRows.set(r.plan.item.id, { key: i.key, etag: i.etag, row: r }); }
  }
  return st;
}
/** The builds@1 store of the active profile, and the state the next write needs (each row's key and etag). */
export function readStore({ profile = '' } = {}) {
  const st = stateOf(snapshot({ profile }));
  return { store: joinStore(st.head?.row.head, [...st.rows.values()].map((x) => x.row)), state: st };
}
/** One build by id without reading the profile: its own row, else (a build sitting on its plan's row) a full read. */
export function readBuild(id, { profile = '' } = {}) {
  const p = profile || activeProfile();
  const r = call({ op: 'get', keys: [rowKey(p, 'build', id)] }).items[0];
  if (r?.data?.build?.id === id) return r.data.build;
  return readStore({ profile: p }).state.rows.get(id)?.row.build ?? null;
}
/** The plan-tree@1 state of the active profile (every row that has a plan part), and the state the next write needs. */
export function readTree({ profile = '' } = {}) {
  const p = profile || activeProfile();
  const st = stateOf(snapshot({ profile: p, only: ['p-', '_tree'] })); // the plan rows and the tree row: one call, no build rows
  return { tree: joinTree(st.tree?.row, [...st.planRows.values()].map((x) => x.row)), state: st, exists: !!st.tree || st.planRows.size > 0 };
}

// ───────────────────────────────────────────────────────────────── writes
/**
 * Save the builds a store write changed. `changes` = [{ id, before, after }] (after null = removed), `after` = the whole
 * store after the write (its head fields and the list order). The head row carries the store rev: it is written first,
 * checked against the etag it was read at; when another writer moved only the rev meanwhile, `reserve(rev)` gives this
 * write the next one. Each changed build's row is then written against the etag it was read at: a row somebody else
 * changed is an ItemsConflict (the caller re-reads and re-applies), rows of other builds are never touched or locked.
 */
export function writeBuilds(state, after, changes, { reserve = () => {}, strict = true } = {}) {
  const profile = state.profile;
  const { head } = splitStore(after);
  let cur = state.head;
  for (let i = 0; ; i += 1) {
    const res = write([{ op: 'put', key: headKey(profile), data: headRow(profile, head), ...(cur ? { ifMatch: cur.etag } : { create: true }) }])[0];
    if (res.ok) { state.head = { key: headKey(profile), etag: res.etag, row: headRow(profile, clone(head)) }; break; }
    if (!['conflict', 'exists', 'not_found'].includes(res.code)) throw new DataStoreError(res.code, res.message);
    const now = call({ op: 'get', keys: [headKey(profile)], fresh: true }).items[0];
    const strip = (h) => { const { rev: _r, updatedAt: _u, ...rest } = h ?? {}; return rest; };
    if (i >= 5 || (strict && now && cur && !same(strip(now.data.head), strip(cur.row.head)))) throw new ItemsConflict(`${headKey(profile)}: the store's own fields changed since they were read`);
    cur = now ? { key: headKey(profile), etag: now.etag, row: now.data } : null;
    if (now && Number.isInteger(now.data.head?.rev) && now.data.head.rev >= head.rev) { head.rev = now.data.head.rev + 1; reserve(head.rev); }
  }
  const index = new Map((after.builds ?? []).map((b, i) => [b.id, i]));
  const posOf = (id) => {
    const have = state.rows.get(id)?.row.pos; if (Number.isFinite(have)) return have;
    const i = index.get(id) ?? 0; const list = after.builds ?? [];
    const prev = i > 0 ? state.rows.get(list[i - 1].id)?.row.pos : 0;
    let next; for (let j = i + 1; j < list.length && next === undefined; j += 1) next = state.rows.get(list[j].id)?.row.pos;
    const lo = Number.isFinite(prev) ? prev : 0;
    return next === undefined ? lo + POS_GAP : Math.floor((lo + next) / 2);
  };
  const ops = [];
  const done = [];
  for (const c of changes) {
    if (!c.after) {
      const have = state.rows.get(c.id); if (!have) continue;
      // a removed build that sat on its plan's row leaves the plan behind (status back to plan); else the row goes
      if (have.row.plan) ops.push({ op: 'put', key: have.key, data: composeRow({ profile, plan: have.row.plan }), ifMatch: have.etag });
      else ops.push({ op: 'delete', key: have.key, ifMatch: have.etag });
      done.push({ id: c.id, gone: true, key: have.key, plan: have.row.plan ?? null });
      continue;
    }
    const at = placeBuild(profile, c.after, state);
    if (at.evict && at.evict.id !== c.after.id) {
      const old = state.rows.get(at.evict.id);
      ops.push({ op: 'put', key: rowKey(profile, 'build', at.evict.id), data: composeRow({ profile, build: at.evict, pos: old?.row.pos ?? 0 }), create: true });
      done.push({ id: at.evict.id, key: rowKey(profile, 'build', at.evict.id), row: composeRow({ profile, build: at.evict, pos: old?.row.pos ?? 0 }) });
    }
    const row = composeRow({ profile, plan: at.row?.plan ?? null, build: c.after, pos: posOf(c.after.id) });
    ops.push({ op: 'put', key: at.key, data: row, ...(at.etag ? { ifMatch: at.etag } : { create: true }) });
    done.push({ id: c.after.id, key: at.key, row });
  }
  const results = write(ops);
  const bad = results.find((r) => !r.ok);
  if (bad) { if (['conflict', 'exists', 'not_found'].includes(bad.code)) throw new ItemsConflict(`${bad.key}: ${bad.message}`, { key: bad.key }); throw new DataStoreError(bad.code, `${bad.key}: ${bad.message}`); }
  const etags = new Map(results.map((r) => [r.key, r.etag]));
  for (const d of done) {
    if (d.gone) { state.rows.delete(d.id); if (d.plan) state.planRows.set(d.plan.item.id, { key: d.key, etag: etags.get(d.key), row: composeRow({ profile, plan: d.plan }) }); continue; }
    const entry = { key: d.key, etag: etags.get(d.key), row: d.row };
    state.rows.set(d.id, entry); if (d.row.plan) state.planRows.set(d.row.plan.item.id, entry);
  }
  // the list order is each row's `pos`: a write that reordered builds (or ran out of room between two) renumbers
  const order = (after.builds ?? []).map((b) => state.rows.get(b.id)?.row.pos ?? 0);
  if (order.some((p, i) => i > 0 && p <= order[i - 1])) {
    const fix = [];
    (after.builds ?? []).forEach((b, i) => { const e = state.rows.get(b.id); const pos = (i + 1) * POS_GAP; if (e && e.row.pos !== pos) { e.row = { ...e.row, pos }; fix.push({ op: 'put', key: e.key, data: e.row, ifMatch: e.etag, id: b.id }); } });
    const out = write(fix.map(({ id: _i, ...o }) => o), { stop: false });
    out.forEach((r, i) => { if (r.ok) state.rows.get(fix[i].id).etag = r.etag; });
  }
  return { rows: done.length, rev: head.rev };
}

/**
 * Save a plan-tree@1 state: only the plans that changed are written (their row keeps its build part), plans that left
 * the tree lose their row (a row that became a build keeps the build, on a row of its own), then the tree row (order,
 * loose items, trash, rev). A row another writer changed meanwhile is read again and the plan part put onto it.
 */
export function writeTree(tree, { profile = '', state = null } = {}) {
  const st = state ?? readTree({ profile }).state;
  const p = st.profile;
  const t = splitTree(tree);
  const ops = [];
  for (const [id, plan] of t.plans) {
    const have = st.planRows.get(id);
    if (have && same(have.row.plan, { item: plan.item, nodes: plan.nodes })) continue;
    ops.push({ id, op: 'put', key: have?.key ?? rowKey(p, 'plan', id), data: composeRow({ profile: p, plan, build: have?.row.build ?? null, pos: have?.row.pos ?? 0 }), ...(have ? { ifMatch: have.etag } : { create: true }) });
  }
  for (const [id, have] of st.planRows) {
    if (t.plans.has(id)) continue;
    if (have.row.build) ops.push({ op: 'put', key: rowKey(p, 'build', have.row.build.id), data: composeRow({ profile: p, build: have.row.build, pos: have.row.pos ?? 0 }), create: true });
    ops.push({ op: 'delete', key: have.key, ifMatch: have.etag });
  }
  const next = treeRow(p, t);
  if (!st.tree || !same(st.tree.row, next)) ops.push({ op: 'put', key: treeKey(p), data: next, ...(st.tree ? { ifMatch: st.tree.etag } : { create: true }) });
  let results = write(ops.map(({ id: _i, ...o }) => o), { stop: false });
  for (let round = 0; round < 3 && results.some((r) => !r.ok); round += 1) {
    const again = [];
    results.forEach((r, i) => {
      if (r.ok) return;
      if (!['conflict', 'exists', 'not_found'].includes(r.code)) throw new DataStoreError(r.code, `${r.key}: ${r.message}`);
      const o = ops[i]; const now = call({ op: 'get', keys: [o.key], fresh: true }).items[0];
      if (o.op === 'delete') { if (now) again.push({ ...o, ifMatch: now.etag }); return; }
      const data = o.id && now?.data?.build ? composeRow({ profile: p, plan: { item: o.data.plan.item, nodes: o.data.plan.nodes }, build: now.data.build, pos: now.data.pos ?? 0 }) : o.data;
      again.push({ ...o, data, ...(now ? { ifMatch: now.etag, create: undefined } : { create: true, ifMatch: undefined }) });
    });
    ops.length = 0; ops.push(...again);
    results = write(ops.map(({ id: _i, ...o }) => o), { stop: false });
  }
  const bad = results.find((r) => !r.ok);
  if (bad) throw new ItemsConflict(`${bad.key}: ${bad.message}`, { key: bad.key });
  return { profile: p, plans: t.plans.size };
}

/**
 * Bring the table in line with a builds@1 store and / or a plan-tree@1 state (the copy, and the shadow mirror's repair):
 * rows that differ are written, rows the sources no longer have are removed. Idempotent. → { written, removed, kept }
 */
export function syncRows(profile, { store = null, tree = null } = {}) {
  const want = rowsFor(profile, { store, tree });
  const snap = snapshot({ profile });
  const st = stateOf(snap);
  const have = new Map(snap.items.map((i) => [i.key, i]));
  // a build sent from a plan sits on the plan's row in the table: the copy leaves it there
  const onPlanRow = new Map([...st.rows.values()].filter((x) => x.row.plan).map((x) => [x.row.build.id, x]));
  const final = new Map();
  for (const [key, row] of want) {
    if (row.kind !== 'build') continue;
    const x = onPlanRow.get(row.build.id);
    final.set(x ? x.key : key, x ? composeRow({ profile, plan: x.row.plan, build: row.build, pos: row.pos }) : row);
  }
  for (const [key, row] of want) {
    if (row.kind === 'build') continue;
    if (row.kind !== 'plan') { final.set(key, row); continue; }
    const sent = final.get(key) ?? (!store && have.get(key)?.data?.build ? have.get(key).data : null);
    final.set(key, sent ? composeRow({ profile, plan: row.plan, build: sent.build, pos: sent.pos ?? 0 }) : row);
  }
  const ops = []; let kept = 0; let removed = 0;
  for (const [key, data] of final) {
    const cur = have.get(key); have.delete(key);
    if (cur && same(cur.data, data)) { kept += 1; continue; }
    ops.push({ op: 'put', key, data, ...(cur ? { ifMatch: cur.etag } : { create: true }) });
  }
  for (const [key, i] of have) {
    const r = i.data;
    if (r.kind === 'head' || r.kind === 'tree') continue;
    if (r.build && r.plan) { // one of its two sources no longer has it: the other part stays
      if (store && !tree) ops.push({ op: 'put', key, data: composeRow({ profile, plan: r.plan }), ifMatch: i.etag });
      else if (tree && !store) { ops.push({ op: 'put', key: rowKey(profile, 'build', r.build.id), data: composeRow({ profile, build: r.build, pos: r.pos ?? 0 }), create: true }, { op: 'delete', key, ifMatch: i.etag }); }
      else { ops.push({ op: 'delete', key, ifMatch: i.etag }); removed += 1; }
      continue;
    }
    if ((r.build && store) || (r.plan && tree)) { ops.push({ op: 'delete', key, ifMatch: i.etag }); removed += 1; }
  }
  must(write(ops, { stop: false }));
  return { profile, written: ops.length - removed, removed, kept };
}

/** Does the table hold what the sources hold? (compare over a fresh read of the profile.) */
export function verify(profile, sources) {
  const snap = snapshot({ profile });
  return { profile, ...compare(profile, new Map(snap.items.map((i) => [i.key, i.data])), sources) };
}
/** The builds@1 store and the plan-tree@1 state a profile's rows make (the way back: data-mode table rollback). */
export function exportProfile(profile) {
  const st = stateOf(snapshot({ profile }));
  const rows = st.all.map((i) => i.data);
  return { profile, store: st.head ? joinStore(st.head.row.head, rows) : null, tree: st.tree || st.planRows.size ? joinTree(st.tree?.row, rows.filter((r) => r.plan)) : null, counts: countsOf(rows) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd = 'status', arg] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const out = cmd === 'status' ? { mode: mode(), ...(files.remoteConfig() ? listProfiles() : { note: 'axf-data is not configured' }) }
    : cmd === 'counts' ? countsOf(snapshot({ profile: arg || '' }).items.map((i) => i.data))
      : { error: `unknown command "${cmd}" (status | counts [profile])` };
  console.log(JSON.stringify(out, null, 1));
}
