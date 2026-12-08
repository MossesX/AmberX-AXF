#!/usr/bin/env node
/**
 * Plan Studio 2.0 CLI + store (plan-tree@1). One file holds the whole tree, so every surface (console page, REST,
 * MCP, CLI, AmberX voice) reads and writes the same thing through the same pure core (web/tree-core.mjs):
 *
 *   <store>/tree.json          plan-tree@1 (items nested to any depth + the trash for undo)
 *   <store>/sent-history.json  plan-history@1 (the planning steps a send replaced, per item; live-core.mjs)
 *
 * <store> is the hub's shared data where /projects is mounted (the console container): /projects/amberx-axf/_data/
 * plan-studio-2/, per project (projects@1). Elsewhere it is the plugin's data folder (.axf-console/plugins/plan-studio-2).
 * AXF_PLAN_TREE_DIR overrides (tests). The store starts empty and nothing is synced into it. plans.mjs is plans@1 over
 * this tree (control@1 planner.plans, the orchestrator, the project seed CLI).
 *
 *   node apps/console-web/plugins/plan-studio-2/tree.mjs tree [<item>] [--md]     the tree (indented), or one branch
 *   … list [--kind step] [--under <item>] [--q words]                            flat rows
 *   … show <item>                                                                one item with its path and progress
 *   … find <words> [--kind k] [--under <item>]                                   matches, best first (focus to open each)
 *   … rows [<status>|--all]                                                      the plans as rows of the one table (build-item@1): status
 *                                                                                plan (default), or pending / queued / building / built / landed
 *   … add <kind> "<title>" [--in <item>] [--at n] [--body …] [--model Opus] [--minutes 20] [--priority P1] [--tags a,b]
 *   … rename <item> "<title>" · edit <item> --title … --status … --done true --priority … --model … --minutes … --kind …
 *   … move <item> [--in <item>|--top] [--at n] · up <item> · down <item> · indent <item> · outdent <item>
 *   … duplicate <item> · delete <item> · undo [<trash id>] · trash
 *   … link <item> <todo|build|note|shipped|plan|url> <ref> [--label …] · unlink <item> <type> <ref>
 *   … collapse [<item>|--all] · expand [<item>|--all]
 *   … export [<item>] [--json] [--out file] · import <file.json> [--in <item>]
 *   … validate <item>                                             plan-build@1: its build ID (the plan's own id) and every reason it may not be sent
 *   … build <item> [--profile p [--profile-reason "…"]] [--preview]   send to the build orchestrator: must pass plan-build@1; ONE Pipeline 2.0
 *                                                                 build tagged with the active build store profile (profile 'all' only
 *                                                                 with --profile-reason, which is recorded on the build: buildProfileTag)
 *                                                                 build (flow pipeline-2, pending, its steps kept as planning) in the
 *                                                                 builds store; the orchestrator's splitting stage designs the build steps
 *   … build-status <item>                                         the build a plan was sent as, read from the builds store now: its number,
 *                                                                 state, status line, waiting reason, merge line and steps (unique id, model, status)
 *   … fix-prs <item>                                              fix-pr@1: the fix PRs of the build a plan was sent as (its CI was red, the
 *                                                                 fix goes out as its own PR off main): each attempt's fix build, PR and state
 *   … history <item>                                              the planning steps a send replaced (kept beside the tree)
 *   … restore-steps <item> [<entry id>]                           bring those planning steps back (not while it is locked)
 *   … sync                                                        bring the tree in line with the builds store now
 *   … refresh-builds                                              read the sent builds from the builds store again (the cache)
 *   … say "<spoken sentence>"                                     one voice command (what AmberX and the page's mic send)
 *   … shipped <build | file.json | -> [--item <item>]             a shipped-manifest@1 to the plan the build was sent from (the
 *                                                                 build's sidecar, a file or stdin): validated with the shared
 *                                                                 validator; stored on the plan, or refused + flagged (exit 2)
 *   … shipped-show <item> | --build <build>                       the manifest a plan carries (+ its flag)
 *   … shipped-log [n]                                             the last n receipts (ok / refused, with the reason)
 *   … check-shipped                                               every shipped sent build has its valid manifest on its plan (exit 1 if not)
 *   … clear --yes                                                 everything gone (the trash too)
 *   … api '<json {op,…}>'                                         what the server calls (also reads stdin)
 *   … where
 *   --json on any command prints one JSON line.
 *
 * Sent plans (web/live-core.mjs): a sent plan's steps and statuses are read from the builds store on every read, never
 * copied. Once the orchestrator has split the build, the planning steps that were sent leave the tree (kept in
 * sent-history.json) and the orchestrator's steps are listed in their place, marked `origin: orchestrator`, checking off
 * as it moves them. A sent plan is locked until its build lands or is cancelled: every change to it is refused.
 *
 * `<item>` is an id, or the title / words in it ("the step about deploy"): tree-core resolve().
 */
import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, chownSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tc from './web/tree-core.mjs';
import * as live from './web/live-core.mjs';
import * as P2 from '../../../../framework/core/pipeline-status.mjs';
import * as BS from '../../../../framework/cli/builds-store.mjs';
import * as core from '../../../../framework/plan/builds-store-core.mjs';
import * as dataFiles from '../../../../framework/core/data-files.mjs';
import * as items from '../../../../framework/cli/build-items.mjs';
import { STORE_STATUSES, storeStatusOf } from '../../../../framework/core/build-pipeline.mjs';
import { persistRoot, readProfiles, activeProfile } from '../../../../framework/cli/persist.mjs';
import { projectDataDir } from '../../../../framework/cli/projects.mjs';
import { ownerFrom, sendToEmergency } from '../../../../framework/cli/emergency-builds.mjs';
import { readManifest as readShippedSidecar } from '../../../../framework/cli/shipped-files.mjs';
import * as SM from '../../../../framework/core/shipped-manifest.mjs';
import * as shippedCore from './shipped.mjs';
import * as BID from '../../../../framework/cli/build-id.mjs';
import { isBuildId, planRefOf } from '../../../../framework/core/build-id.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '../../../..');
export const FOLDER = 'plan-studio-2';
export const FILE = 'tree.json';
export const HISTORY_FILE = 'sent-history.json';

// Through data-files (data-store@1): the hub copy maps to planner/v2/tree.json (planner_tree rows on axf-data), so the
// tree follows the planner namespace's mode (local file, shadow copy, or axf-data only after the cut-over).
const readJson = (f, d = null) => { try { return dataFiles.readJsonSync(f, d); } catch { return d; } };
const writeJson = (f, v) => dataFiles.writeJsonSync(f, v, 1);

/** Where the tree lives: the hub's shared data per project, else the plugin's data folder; AXF_PLAN_TREE_DIR as given. */
export function storeDir() {
  if (process.env.AXF_PLAN_TREE_DIR) return process.env.AXF_PLAN_TREE_DIR;
  const root = persistRoot();
  return projectDataDir(root ? join(root, FOLDER) : join(ROOT, '.axf-console/plugins', FOLDER));
}
export const onHub = () => !process.env.AXF_PLAN_TREE_DIR && !!persistRoot();
const file = () => join(storeDir(), FILE);

/*
 * The one table (build-item@1, framework/cli/build-items.mjs): once it is cut over, the tree is rows, not a file. Every
 * plan is one row of the active build store profile (`builds/items/<profile>/p-<id>.json`, status `plan`) holding the
 * plan and the items under it; a plan that was sent is the SAME row with its build on it and a later status. load()
 * assembles plan-tree@1 from those rows; save() writes only the plans that changed. In shadow the file stays the truth
 * and every save is also made on the table. Only the main project's tree is in the table (other projects keep files).
 */
const baseDir = () => { const root = persistRoot(); return root ? join(root, FOLDER) : join(ROOT, '.axf-console/plugins', FOLDER); };
const tableHere = () => (process.env.AXF_PLAN_TREE_DIR ? process.env.AXF_PLAN_TREE_TABLE === '1' : storeDir() === baseDir());
export const onTable = () => items.tableOn() && tableHere();
let tableState = null;
export function load() {
  if (onTable()) { const r = items.readTree(); tableState = r.state; return tc.normalize(r.exists ? r.tree : tc.emptyState()); }
  return tc.normalize(readJson(file(), tc.emptyState()));
}
export function save(state) {
  const s = tc.normalize(tc.stored(state));
  if (onTable()) {
    if (items.mode() === 'rollback') throw new tc.TreeError('read_only', 'the builds table is rolling back: plans can be changed again in a moment');
    const st = tableState; tableState = null;
    items.writeTree(s, st ? { state: st } : {});
    return s;
  }
  writeJson(file(), s); handBack(file());
  if (items.shadowOn() && tableHere()) { try { items.writeTree(s); } catch (e) { dataFiles.logDrift('write', items.ACTIVE_KEY, 'write-failed', null, null, `plan tree shadow: ${e.code || 'error'}: ${e.message}`); } }
  return s;
}
const historyFile = () => join(storeDir(), HISTORY_FILE);
/** The planning steps sends replaced (plan-history@1): its own file, so a writer that only knows the tree cannot drop it. */
export function loadHistory() { return live.normHistory(readJson(historyFile(), live.emptyHistory())); }
export function saveHistory(history) { const h = live.normHistory(history); writeJson(historyFile(), h); handBack(historyFile()); return h; }
/* ------------------------------------------------------------------ the sent builds, read from the builds store */

/*
 * Reading the whole builds store costs seconds on a large one, and Plan Studio needs only the few builds that were sent
 * from a plan. They are kept, trimmed to what the page shows, in a small cache file beside the tree:
 *   - fresh for AXF_PLAN_BUILDS_TTL seconds (default 15; 0 = always read the store: tests);
 *   - older than that, it is still served while one background process reads the store again (never two at once);
 *   - the builds store's change event rewrites it at once when one of these builds moves (build-hook.mjs), and a send
 *     or an orchestrator action rewrites it before answering.
 * The cache is derived, never the truth: deleting it only costs the next read.
 */
export const BUILDS_CACHE = 'sent-builds.cache.json';
const STALE_MAX_S = 120;
const REFRESH_LOCK_MS = 90_000;
const cacheFile = () => join(storeDir(), BUILDS_CACHE);
const cacheTtl = () => { const n = Number(process.env.AXF_PLAN_BUILDS_TTL ?? 15); return Number.isFinite(n) && n >= 0 ? n : 15; };
const slimStep = (x) => ({ id: x.id, ...(x.uid ? { uid: x.uid } : {}), ...(x.splitBy ? { splitBy: x.splitBy } : {}), ...(x.modelBy ? { modelBy: x.modelBy } : {}), ...(x.waitsFor ?? x.waitingFor ? { waitsFor: x.waitsFor ?? x.waitingFor } : {}), title: x.title ?? '', text: x.text ?? '', status: x.status ?? '', done: !!x.done, ...(x.skip ? { skip: true } : {}), model: x.model ?? '', estimate: x.estimate ?? '', attempt: x.attempt ?? 1, failedFrom: x.failedFrom ?? '', statusAt: x.statusAt ?? '', ...(x.prNumber ? { prNumber: x.prNumber } : {}), statusLog: (x.statusLog ?? []).slice(0, 1).map((l) => ({ at: l.at })) });
/**
 * The store's pipeline view of a build (pipeline-status@1): the field the store's read carries, else worked out here
 * with the store's own function when this checkout has it, else null (the page then shows the raw status).
 */
function pipelineViewOf(b, all) {
  if (b.pipelineView && typeof b.pipelineView === 'object') return b.pipelineView;
  try { return typeof P2.pipelineView === 'function' ? P2.pipelineView(b, all) ?? null : null; } catch { return null; }
}
const keep = (b, keys) => Object.fromEntries(keys.filter((k) => b[k] != null && b[k] !== '').map((k) => [k, b[k]]));
/** One build as Plan Studio needs it (what live-core reads, nothing else). */
/*
 * build-id@1 (framework/spec/BUILD-ID.md): a plan and its build share one id. The plan a build belongs to is its stored
 * `planRef` on a record sent before the rule (a read alias), else the plan item that has the build's own id.
 */
const planRefFor = (b, planIds = null) => planRefOf(b) || (planIds?.has(b.id) ? b.id : '');
const planIdsNow = () => { try { return new Set(load().items.map((i) => i.id)); } catch { return null; } };
const slimBuild = (b, all = [], planIds = null) => ({ ...keep(b, ['number', 'title', 'split', 'clash', 'pr', 'prUrl', 'branch', 'shipped', 'source', 'fixPrs', 'fixFor']), ...(b.landing?.onFix ? { landing: { onFix: { attempt: b.landing.onFix.attempt } } } : {}), /* fixPrs, fixFor, landing.onFix: fix-pr@1 (red CI is fixed by its own PR) */ pipelineView: pipelineViewOf(b, all), id: b.id, flow: b.flow, planRef: planRefFor(b, planIds), status: b.status, deleted: !!b.deleted, failedFrom: b.failedFrom ?? '', attempt: b.attempt ?? 1, statusAt: b.statusAt ?? '', createdAt: b.createdAt ?? '', updatedAt: b.updatedAt ?? '', profiles: b.profiles ?? [], ...(b.emergency ? { emergency: true } : {}), ...(b.pipeline?.heldAt ? { pipeline: { heldAt: b.pipeline.heldAt } } : {}), steps: (b.steps ?? []).map(slimStep) });
function readCache() { try { const c = JSON.parse(readFileSync(cacheFile(), 'utf8')); return Array.isArray(c?.builds) && Number.isFinite(Date.parse(c.at)) ? c : null; } catch { return null; } }
function writeCache(builds) {
  try { const f = cacheFile(); mkdirSync(dirname(f), { recursive: true }); const tmp = `${f}.tmp-${process.pid}`; writeFileSync(tmp, `${JSON.stringify({ $axf: 'plan-sent-builds-cache@1', at: new Date().toISOString(), builds })}\n`); renameSync(tmp, f); handBack(f); } catch { /* a cache: the next read pays instead */ } // axf-data: not data (a cache derived from the builds store; deleting it loses nothing)
}
/** Read the sent builds from the builds store now and keep them. → the builds, or null when the store cannot be read. */
export function refreshBuilds() {
  let all;
  try { all = BS.loadStore().builds; } catch { return null; }
  const planIds = planIdsNow();
  const builds = all.filter((b) => b.flow === P2.FLOW && planRefFor(b, planIds)).map((b) => slimBuild(b, all, planIds));
  writeCache(builds);
  return builds;
}
/** One background read of the builds store at a time (a lock folder; one left by a killed process is taken over). */
function refreshInBackground() {
  const lock = join(storeDir(), '.sent-builds.refresh');
  try { mkdirSync(lock); } catch { try { if (Date.now() - statSync(lock).mtimeMs < REFRESH_LOCK_MS) return; rmSync(lock, { recursive: true, force: true }); mkdirSync(lock); } catch { return; } }
  try { spawn(process.execPath, [fileURLToPath(import.meta.url), 'refresh-builds'], { detached: true, stdio: 'ignore', env: process.env }).unref(); } catch { try { rmSync(lock, { recursive: true, force: true }); } catch { /* next read */ } }
}
/**
 * The builds a sent plan is read from (each trimmed to what the page shows), or null when the builds store cannot be
 * read (then nothing is laid over or synced). `fresh` reads the store now.
 */
export function storeBuilds({ fresh = false } = {}) {
  const ttl = cacheTtl();
  if (!fresh && ttl > 0) {
    const c = readCache();
    const age = c ? (Date.now() - Date.parse(c.at)) / 1000 : Infinity;
    if (age < ttl) return c.builds;
    if (age < STALE_MAX_S) { refreshInBackground(); return c.builds; }
  }
  return refreshBuilds();
}
/** The ids of the sent builds as last read (no store read), or null when nothing was read yet: the change event's filter. */
export function sentBuildIds() { const c = readCache(); return c ? new Set(c.builds.map((b) => b.id)) : null; }
/** Refuse a change to an item a sent build locks (the item itself or one above it). Every write path goes through this. */
export function assertUnlocked(state, id, builds = storeBuilds()) {
  const lock = builds && id ? live.lockOf(state, builds, id) : null;
  if (lock) throw new tc.TreeError('locked', live.lockedWhy(lock));
}
/**
 * Bring the tree in line with the builds store (live-core syncSent): planning steps of a build that has been split move
 * to the plan's history (sent-history.json); a build cancelled before it landed gives them back. Runs on every read and on the builds
 * store's change event (build-hook.mjs). → { changed, replaced, restored, state }
 */
export function sync({ by = 'plan-studio-2', fresh = false, builds = storeBuilds({ fresh }), state = load() } = {}) {
  if (!builds) return { changed: false, replaced: [], restored: [], shipped: [], state };
  const rec = receivePending(state, builds, { by });
  if (rec.changed) state = save(rec.state);
  const r = { ...live.syncSent(state, builds, loadHistory(), { by }), shipped: rec.received };
  if (!r.changed) return { ...r, changed: rec.changed, state };
  // the history first when steps leave the tree (never gone from both), the tree first when they come back
  if (r.replaced.length) saveHistory(r.history);
  const st = save(r.state);
  if (!r.replaced.length) saveHistory(r.history);
  return { ...r, state: st };
}
/* ------------------------------------------------------------------ shipped manifests (shipped-manifest@1 → the sent plan) */

/** The shipped-manifest@1 sidecar of a build (framework/cli/shipped-files.mjs), or null. */
export const shippedSidecar = (buildId) => { try { return readShippedSidecar(buildId); } catch { return null; } };
const RECEIPTS = 'shipped-receipts.jsonl';
const receiptsFile = () => join(storeDir(), RECEIPTS);
function logReceipt(e) { try { mkdirSync(storeDir(), { recursive: true }); appendFileSync(receiptsFile(), `${JSON.stringify(e)}\n`); handBack(receiptsFile()); } catch { /* a log: the item carries what matters */ } } // axf-data: not data (a log of receipts; the plan items carry the manifests)
/** The last n receipts (ok / refused, with the reason), newest last. */
export function shippedReceipts(n = 50) {
  let lines = []; try { lines = readFileSync(receiptsFile(), 'utf8').split('\n').filter(Boolean); } catch { return []; }
  return lines.slice(-Math.max(1, n)).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
/**
 * Every sent build whose record carries a shipped ref its plan has not received at that id + rev (and has not refused
 * at it either) → the sidecar manifest is received by its plan item (shipped.mjs receive). Runs inside sync, so the
 * build-hook@1 `shipped` event, every read and a missed event all end the same way. → { state, changed, received }
 */
export function receivePending(state, builds, { by = 'plan-studio-2', sidecar = shippedSidecar } = {}) {
  let s = state; const received = [];
  for (const b of builds ?? []) {
    const ref = SM.normRef(b.shipped);
    if (!ref || !planRefOf(b) || b.deleted) continue;
    const it = tc.byId(s, planRefOf(b));
    if (!it) continue;
    if (it.shipped && it.shipped.id === ref.id && Number(it.shipped.rev) >= ref.rev && !it.shippedProblem) continue;
    if (it.shippedProblem && it.shippedProblem.id === ref.id && it.shippedProblem.rev >= ref.rev) continue;
    const m = sidecar(b.id);
    if (!m) continue; // the ref is there before the file on a slow disk: the next read takes it
    const r = shippedCore.receive(s, it.id, m, { source: m.source || 'orchestrator', by });
    if (r.changed) s = r.state;
    const e = { at: new Date().toISOString(), build: b.id, item: it.id, ok: r.ok, id: String(m.id ?? ''), rev: Number(m.rev) || 0, by, ...(r.refused ? { refused: true, reason: r.reason } : {}), ...(r.unchanged ? { unchanged: true } : {}) };
    if (r.changed) logReceipt(e);
    received.push(e);
  }
  return { state: s, changed: s !== state, received };
}
/** The item a `shipped` request is about: `id` (an item) or `build` (the item that build was sent from). */
function shippedItem(s, builds, r) {
  if (r.id) { const it = tc.resolve(s, r.id) ?? shippedCore.itemForBuild(s, builds, String(r.id)); if (!it) throw new tc.TreeError('not_found', `no item or sent build "${r.id}"`); return it; }
  const bid = String(r.build ?? r.manifest?.build?.id ?? '');
  if (!bid) throw new tc.TreeError('validation', 'give the plan item (id) or the build it was sent as (build)');
  const it = shippedCore.itemForBuild(s, builds, bid);
  if (!it) throw new tc.TreeError('not_found', `build "${bid}" was not sent from a plan in Plan Studio 2.0, so no plan receives its manifest`);
  return it;
}

/** Written as root (a VPS session's CLI): the file goes back to the folder's owner, group-writable, so the console can still write it. */
function handBack(f) {
  if (process.getuid?.() !== 0) return;
  try { const st = statSync(dirname(f)); if (st.uid !== 0) { chownSync(f, st.uid, st.gid); chmodSync(f, 0o664); } } catch { /* best effort */ }
}

/* ------------------------------------------------------------------ the build orchestrator (explicit hand-off) */

export function profiles() { try { return readProfiles().profiles?.map((p) => ({ id: p.id, label: p.label ?? p.name ?? p.id })) ?? []; } catch { return []; } }

/*
 * build-id@1: Plan Studio never makes a build ID. A plan gets its id from the one maker on the VPS at the moment it is
 * created (framework/cli/build-id.mjs createBuildIdSync), and that id IS the plan item's id, so the plan and the build
 * it is sent as are one record under one name. An item that becomes a build without having been created as a plan (a
 * section, a duplicated or imported plan, a plan from before the rule) has its item id adopted by the maker when it is
 * sent. A test that names its own tree folder gets its own records folder beside it.
 */
const idEnv = () => process.env; // a scratch run keeps its records beside its own store or tree (build-id.mjs idsDir)
const VIA = ['button', 'console', 'cli', 'claude', 'mcp', 'voice'];
const viaOf = (v) => (VIA.includes(v) ? v : 'console');
const makerError = (e) => new tc.TreeError(e?.code === 'not_vps' ? 'unavailable' : 'validation', `No build ID could be made, so nothing was added: ${e?.message || e}`);
/** tc.add, with the build ID a new plan needs. → tc.add's { state, item } (+ record for a plan). */
export function addItem(state, args = {}, { via = 'console', by = '' } = {}) {
  if (tc.kindFor(state, args) !== 'plan') return tc.add(state, { ...args, id: undefined });
  if (!String(args.title ?? '').trim()) throw new tc.TreeError('validation', 'a plan needs a title: its build ID is made from it');
  let made;
  try { made = BID.createBuildIdSync({ title: args.title, via: viaOf(via), by, plan: 'self', env: idEnv() }); } catch (e) { throw makerError(e); }
  return { ...tc.add(state, { ...args, kind: 'plan', id: made.id }), record: made.record };
}
/** The titles of a group path: 'A > B' or ['A', 'B'] → ['A', 'B'] (blank parts dropped). */
export const groupPath = (under) => (Array.isArray(under) ? under : String(under ?? '').split('>')).map((p) => String(p ?? '').trim().slice(0, 200)).filter(Boolean);
const sameTitle = (a, b) => String(a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === String(b ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
/**
 * The group a new plan is filed in: each title of `under` is a plan found among the children of the one before it
 * (the first at the top level; title match, case and spacing aside), made as a plan (with its build ID) when missing.
 * No path = the top level. → { state, parent }
 */
export function groupFor(state, under, { via = 'console', by = '' } = {}) {
  let s = state; let parent = null;
  for (const title of groupPath(under)) {
    const hit = tc.children(s, parent).find((i) => i.kind === 'plan' && sameTitle(i.title, title));
    if (hit) { parent = hit.id; continue; }
    const r = addItem(s, { kind: 'plan', parent, title, by }, { via, by });
    s = r.state; parent = r.item.id;
  }
  return { state: s, parent };
}
/**
 * A new plan and its build ID in one go: what POST /api/build-id, the MCP tool, the CLI and voice run
 * (framework/cli/build-id.mjs createPlanAndId). `under` files it in a group ('Fixes > Watchdog fixes': the lander and
 * the watchdog file their fix plans under Fixes, in their own subgroup); without it the plan goes at the top level.
 * → { id, record, item }
 */
export function createPlan({ title = '', body = '', via = 'console', by = '', under = '' } = {}) {
  const g = groupFor(load(), under, { via, by });
  const res = addItem(g.state, { kind: 'plan', parent: g.parent, title, body, by }, { via, by });
  const st = save(res.state);
  return { id: res.item.id, record: res.record, item: { id: res.item.id, title: res.item.title, kind: 'plan', path: tc.pathOf(st, res.item.id) } };
}
/** The provenance of the item's id as a build ID: its record, or the maker adopting the item id now (a send only). */
function buildIdOf(it, { via = 'console', by = '', adopt = false } = {}) {
  const env = idEnv();
  const rec = BID.readRecord(it.id, { env });
  if (rec || !adopt) return rec;
  try { return BID.createBuildIdSync({ title: it.title, via: viaOf(via), by, plan: 'self', adopt: it.id, env }).record; } catch (e) { throw new tc.TreeError('validation', `"${it.title}" cannot be sent: ${e?.message || e}`); }
}

/** A build sent from this item that has not landed or left the flow yet (pending, split, active or failed), or null. */
const liveSent = (builds, itemId) => builds.find((b) => planRefOf(b) === itemId && b.flow === P2.FLOW && !b.deleted && ![P2.EXIT, 'landed'].includes(b.status)) ?? null;

/**
 * The item as a plan-build@1 manifest (framework/schemas/json/plan-build.schema.json): one build, the plan as a whole
 * (title, body, its open steps as planning steps). Its build ID is the plan item's own id (build-id@1: made on the VPS
 * when the plan was created; `id`, when given, must be that id). Steps need no minutes or model: the orchestrator's splitting stage designs the build steps.
 * → { plan, errors: [{ path, why }] } (errors empty = it may be sent).
 */
export function planOf(state, ref, { id = '', said = '' } = {}) {
  const it = tc.resolve(state, ref);
  if (!it) throw new tc.TreeError('not_found', `no item "${ref}"`);
  const change = tc.toBuild(state, it.id, { said });
  const builds = BS.loadStore().builds;
  const plan = P2.normPlan({ ...change, id: it.id, planItem: it.id, said,
    steps: change.steps.map((x) => ({ text: x.text, model: x.model, estimate: x.estimate })) });
  const errors = P2.validatePlan(plan);
  // build-id@1: one id. The build is the plan's own id; it is never picked, and a plan is built once
  if (id && id !== it.id) errors.push({ path: 'id', why: `a plan and its build share one ID: this plan is "${it.id}", a build ID is never picked by hand` });
  if (!isBuildId(it.id)) errors.push({ path: 'id', why: `"${it.id}" cannot be a build ID (1 to 40 lowercase letters, digits and dashes): duplicate it as a new plan` });
  const same = builds.find((b) => b.id === it.id && !b.deleted) ?? builds.find((b) => b.alias === it.id && !b.deleted);
  if (same && same.status !== P2.EXIT && !liveSent(builds, it.id)) errors.push({ path: 'id', why: `"${it.id}" was already sent (${P2.labelOf(same.status, same.attempt)}): a plan is built once. Duplicate it to build it again` });
  const sent = liveSent(builds, it.id);
  if (sent) errors.push({ path: 'planItem', why: `already sent as ${sent.id} (${P2.labelOf(sent.status, sent.attempt)}): wait for it to land, or cancel it first` });
  const lock = sent ? null : live.lockOf(state, builds, it.id);
  if (lock) errors.push({ path: 'planItem', why: `inside "${lock.item.title}", which is sent as ${lock.build.id} and locked until that build lands or is cancelled` });
  return { item: it, plan, errors };
}

/**
 * Send to orchestrator (pipeline-2@1, framework/spec/PIPELINE-2.md): the plan must pass plan-build@1 (nothing invalid
 * moves on: every reason is listed), gets its build id, and goes into the builds store as ONE Pipeline 2.0 build
 * (`flow: pipeline-2`, status `pending`, no build steps; the plan's steps kept as `planning`). The orchestrator flow
 * takes it from there: splitting (Fable designs the build steps, each with minutes and a model) → split → pulling-main
 * → assigning-models → ready. The item gets a `build` link back.
 *
 * `emergency` (Send to emergency): the same build, tagged emergency once it is in the store, so it skips the line,
 * builds in the emergency slots and lands first. Brett's signed-in console only: who is asking is read from `env`
 * (framework/cli/emergency-builds.mjs ownerFrom) and checked before anything is written, so a refused ask sends nothing.
 */
/**
 * The profile tag a new Plan Studio 2.0 build gets (Dec 8 2026, _claude/memory/decisions.md). The builds store is one
 * table holding every build store profile; a build tagged `all` was invisible to every reader that looks in one named
 * profile (build detail, archive, the Active tab, the status table), so a build is tagged with the ACTIVE build store
 * profile (build-items.mjs activeProfile: AXF_BUILD_STORE_PROFILE, else the saved pick; `profiles.mjs store active`).
 * Off the table (a scratch or local store) the build profile registry answers (persist.mjs activeProfile).
 * A caller may still name a profile. `all` (every profile) is kept only when the caller states a reason, which is then
 * recorded on the build; `all` without a reason is replaced by the active profile.
 *   → { profile, reason, asked } (reason '' unless an `all` tag was kept on a stated reason)
 */
export function buildProfileTag({ profile = '', reason = '', env = process.env } = {}) {
  const asked = String(profile ?? '').trim();
  const why = (typeof reason === 'string' ? reason : '').trim().slice(0, 500);
  if (asked && asked !== core.MERGED_PROFILE) return { profile: asked, reason: '', asked };
  if (asked === core.MERGED_PROFILE && why) return { profile: core.MERGED_PROFILE, reason: why, asked };
  return { profile: activeBuildProfile(env), reason: '', asked };
}
function activeBuildProfile(env = process.env) {
  if (items.profileOk(env.AXF_BUILD_STORE_PROFILE)) return env.AXF_BUILD_STORE_PROFILE;
  if (onTable()) { try { const p = items.activeProfile(env); if (p) return p; } catch { /* the table cannot be read: the registry answers */ } }
  return activeProfile().id;
}

export function sendToBuild(state, ref, { profile = '', profileReason = '', id = '', preview = false, by = '', said = '', emergency = false, via = 'console', env = process.env } = {}) {
  if (emergency && !preview) { const o = ownerFrom(env); if (!o.ok) throw new tc.TreeError('forbidden', o.why); }
  const tag = buildProfileTag({ profile, reason: profileReason, env });
  const prof = tag.profile;
  const { item: it, plan, errors } = planOf(state, ref, { id, said });
  const change = tc.toBuild(state, it.id, { said });
  if (preview) return { ok: !errors.length, preview: true, build: { profile: prof, id: plan.id }, change, plan, errors, planning: plan.steps.length };
  if (errors.length) throw new tc.TreeError('validation', `"${it.title}" does not pass plan-build@1, so it was not sent: ${errors.map((e) => `${e.path}: ${e.why}`).join('; ')}`);
  const now = new Date().toISOString(); const who = by || 'plan-studio-2';
  buildIdOf(it, { via, by: who, adopt: true }); // the id's provenance: there since the plan was created, or adopted now
  BS.withStore((s) => {
    if (core.findBuild(s, plan.id)) throw new tc.TreeError('validation', `"${plan.id}" is already a build: pick another build id`);
    const sent = liveSent(s.builds, it.id);
    if (sent) throw new tc.TreeError('validation', `"${it.title}" is already sent as ${sent.id}: wait for it to land, or cancel it first`);
    const b = P2.transition({
      id: plan.id, title: plan.title, detail: plan.detail, source: FOLDER, profiles: [prof], createdAt: now, updatedAt: now, flow: P2.FLOW,
      notes: [{ text: `Plan Studio 2.0 item: ${it.id} (${tc.pathOf(state, it.id)}). Passed plan-build@1; sent as one Pipeline 2.0 build with ${plan.steps.length} planning step${plan.steps.length === 1 ? '' : 's'}. The splitting stage designs its build steps; Plan Studio lists them from this store once they are filed.`, at: now },
        ...(tag.reason ? [{ text: `Profile tag 'all' (every profile), asked by ${who}: ${tag.reason}`, at: now }] : [])],
      ...(said ? { origin: { said, at: now, source: 'console', by: by || 'Brett' } } : {}),
      planning: plan.steps,
      steps: [],
    }, 'pending', { at: now, by: who, why: 'Send to orchestrator' }).rec;
    s.builds.push(core.normBuild(b, { now, profile: prof }));
    return s;
  }, { by: who, action: 'plan-studio-2:send', note: `${plan.id}: ${plan.steps.length} planning steps` });
  if (emergency) sendToEmergency(plan.id, { env });
  refreshBuilds(); // the new build locks the plan from the next read on
  const linked = tc.link(state, it.id, { type: 'build', ref: `${prof}:${plan.id}`, label: plan.title });
  // the one table: the build was written onto this plan's own row (its status moved plan → pending); nothing was copied
  return { ok: true, state: linked.state, build: { profile: prof, id: plan.id, ...(tag.reason ? { profileReason: tag.reason } : {}) }, planning: plan.steps.length, plan, emergency: !!emergency, ...(onTable() ? { row: { id: it.id, status: 'pending', moved: true } } : {}) };
}

/**
 * The plans as rows of the one table (build-item@1): one line per plan with the row status it has now. `plan` = still a
 * plan; any later status = the same row, sent, carrying its build (pending → queued → building → built → landed). On the
 * table the rows are read as they are stored; before the cut the same answer is worked out from the tree and the builds
 * store, so a caller never needs to know which it is. `status` filters ('' = every plan row; default `plan`).
 */
export function planRows({ status = 'plan', builds = null } = {}) {
  let rows;
  if (onTable()) {
    rows = items.snapshot({ only: 'p-' }).items.map((i) => i.data).filter((r) => r && r.plan)
      .map((r) => ({ id: r.id, title: r.plan.item.title ?? r.title, status: r.status, state: r.plan.item.status ?? '', priority: r.priority, parent: r.plan.item.parent ?? null, items: r.plan.nodes.length, build: r.buildId ?? '', updatedAt: r.updatedAt }));
  } else {
    const s = load(); const all = builds ?? storeBuilds() ?? [];
    const owned = items.splitTree(s).plans;
    rows = [...owned.values()].map(({ item: it, nodes }) => {
      const sent = all.filter((b) => planRefFor(b, new Set([it.id])) === it.id && !b.deleted).at(-1) ?? null;
      return { id: it.id, title: it.title, status: storeStatusOf(sent), state: it.status ?? '', priority: sent?.priority || it.priority || '', parent: it.parent ?? null, items: nodes.length, build: sent?.id ?? '', updatedAt: sent?.updatedAt ?? it.updatedAt ?? '' };
    });
  }
  const counts = {}; for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  if (status && !STORE_STATUSES.includes(status)) throw new tc.TreeError('validation', `"${status}" is not a row status (${STORE_STATUSES.join(', ')})`);
  return { ok: true, table: onTable(), status, total: rows.length, counts, rows: status ? rows.filter((r) => r.status === status) : rows };
}

/* ------------------------------------------------------------------ one op → one change (the server, the CLI, voice) */

const view = (s, it) => (it ? { ...it, path: tc.pathOf(s, it.id), depth: tc.depthOf(s, it.id), progress: tc.progress(s, it.id), children: tc.children(s, it.id).length } : null);

/** The whole tree as the page draws it. `s` is the live view; `watch` tells the page a sent plan is still moving. */
export function stateView(s) {
  const sent = s.items.filter((i) => i.live && !i.origin && i.live.split !== undefined);
  return { ok: true, $axf: tc.SCHEMA, rev: s.rev, sent: sent.length, watch: sent.some((i) => i.live.locked), states: live.STATES, stateLabels: live.STATE_LABEL, originLabel: live.ORIGIN_LABEL, orchestratorActions: live.ACTIONS,
    count: s.items.length, roots: tc.roots(s).length, trash: s.trash.map((t) => ({ id: t.id, title: t.title, at: t.at, items: t.items.length })), progress: tc.progress(s, null), store: storeDir(), onHub: onHub(), kinds: tc.KINDS, statuses: tc.STATUSES, priorities: tc.PRIORITIES, models: tc.MODELS, linkTypes: tc.LINK_TYPES, items: s.items };
}

/**
 * Run one operation on the store and save. `r` = { op, … }. Returns { ok, … } with the changed item when there is one.
 * Reads: state · tree · get · find · export · trash. Writes: add · rename · edit · move · nudge · indent · outdent ·
 * duplicate · delete · undo · link · unlink · collapse · import · build · say · clear.
 */
export function api(r, { by = '' } = {}) {
  const who = String(r.by ?? by ?? '');
  const builds = storeBuilds({ fresh: r.fresh === true || ['plan-build', 'shipped', 'check-shipped'].includes(r.op) }); // a plan's build is read from the store on every call
  // the stored tree (writes work on it), brought in line with the builds store first; `v` is what reads show
  const synced = sync({ by: who || 'plan-studio-2', builds });
  const s = synced.state;
  const v = builds ? live.liveView(s, builds) : s;
  /** A change to a sent plan (or to a step the orchestrator filed) is refused: `ref` is the item or the place it goes. */
  const guard = (ref) => {
    if (ref == null || ref === '') return;
    if (live.parseStepRowId(String(ref))) throw new tc.TreeError('locked', 'That step was filed by the orchestrator: it is read from the builds store and is not changed in Plan Studio.');
    const it = tc.resolve(s, ref);
    const lock = it && builds ? live.lockOf(s, builds, it.id) : null;
    if (lock) throw new tc.TreeError('locked', live.lockedWhy(lock));
  };
  const done = (res, msg) => { const st = save(res.state); const it = res.item ? view(st, tc.byId(st, res.item.id) ?? res.item) : null; return { ok: true, rev: st.rev, item: it, say: msg, ...Object.fromEntries(Object.entries(res).filter(([k]) => !['state', 'item'].includes(k))) }; };
  switch (r.op) {
    case 'state': return stateView(v);
    case 'tree': { const root = r.id ? tc.resolve(v, r.id) : null; if (r.id && !root) throw new tc.TreeError('not_found', `no item "${r.id}"`); return { ok: true, rev: v.rev, root: root ? view(v, root) : null, tree: tc.tree(v, root?.id ?? null) }; }
    case 'get': { const it = tc.resolve(v, r.id); if (!it) throw new tc.TreeError('not_found', `no item "${r.id}"`); return { ok: true, item: view(v, it), children: tc.children(v, it.id).map((c) => view(v, c)), ancestors: tc.ancestors(v, it.id).map((a) => ({ id: a.id, title: a.title, kind: a.kind })) }; }
    case 'rows': return planRows({ status: r.status ?? 'plan', builds });
    case 'find': { const under = r.under ? tc.resolve(v, r.under)?.id ?? '' : ''; return { ok: true, hits: tc.find(v, r.q ?? '', { kind: r.kind ?? '', limit: Math.max(1, Math.min(Number(r.limit) || 20, 200)), under }) }; }
    case 'export': { if (r.format === 'json') return { ok: true, format: 'json', data: tc.toJson(s, r.id || null) }; return { ok: true, format: 'md', markdown: tc.toMarkdown(v, r.id || null) }; }
    case 'sync': { const moved = synced.replaced.length + synced.restored.length; return { ok: true, rev: s.rev, changed: synced.changed, replaced: synced.replaced, restored: synced.restored, say: synced.changed ? `Brought ${moved} sent plan${moved === 1 ? '' : 's'} in line with the builds store.` : 'Already in line with the builds store.' }; }
    case 'history': { const it = tc.resolve(s, r.id); if (!it) throw new tc.TreeError('not_found', `no item "${r.id}"`); return { ok: true, item: { id: it.id, title: it.title }, history: live.historyOf(loadHistory(), s, it.id) }; }
    case 'restore-steps': { const it = tc.resolve(s, r.id); if (!it) throw new tc.TreeError('not_found', `no item "${r.id}"`); guard(it.id); const res = live.restoreEntry(s, loadHistory(), it.id, r.entry ?? ''); const out = done({ state: res.state, item: it, restored: res.restored, entry: res.entry }, `Brought ${res.restored} planning step${res.restored === 1 ? '' : 's'} back into "${it.title}".`); saveHistory(res.history); return out; }
    case 'plan-build': {
      // the build a plan was sent as, straight from the builds store (read just now): nothing of it is kept in the tree
      const it = tc.resolve(s, r.id); if (!it) throw new tc.TreeError('not_found', `no item "${r.id}"`);
      if (!builds) throw new tc.TreeError('validation', 'The builds store cannot be read right now.');
      const sent = live.sentBuilds(builds, it.id);
      const plan = { id: it.id, title: it.title, status: tc.byId(v, it.id)?.status ?? it.status };
      if (!sent.length) return { ok: true, plan, build: null, steps: [], say: `"${it.title}" has not been sent to build.` };
      const d = live.buildDetail(sent[sent.length - 1], builds); const sum = live.buildSummary(d.build);
      return { ok: true, plan, ...d, earlier: sent.slice(0, -1).map((b) => ({ id: b.id, number: live.numberOf(b), status: b.status })), say: `"${it.title}" is build ${sum.name}: ${sum.label}, ${d.steps.filter((x) => x.done).length}/${d.steps.length} steps done.` };
    }
    case 'fix-prs': {
      // fix-pr@1: the fix PRs of the build a plan was sent as (its CI was red: the fix goes out as its own PR off main
      // and the build lands on top). Read from the builds store now; nothing of it is kept in the tree
      const it = tc.resolve(s, r.id); if (!it) throw new tc.TreeError('not_found', `no item "${r.id}"`);
      if (!builds) throw new tc.TreeError('validation', 'The builds store cannot be read right now.');
      const sent = live.sentBuilds(builds, it.id);
      const plan = { id: it.id, title: it.title };
      if (!sent.length) return { ok: true, $axf: 'fix-prs@1', plan, build: '', state: '', label: '', count: 0, needsLook: false, fixPrs: [], say: `"${it.title}" has not been sent to build.` };
      const b = sent[sent.length - 1]; const fix = live.fixOf(b, builds);
      const chain = fix?.chain ?? [];
      return { ok: true, $axf: 'fix-prs@1', plan, build: b.id, number: live.numberOf(b), status: b.status, state: fix?.state ?? '', label: fix?.label ?? '', count: chain.length, needsLook: fix?.needsLook === true, fixFor: fix?.fixFor ?? null, fixPrs: chain,
        say: live.fixLine(it.title, fix) || `"${it.title}" (build ${live.numberOf(b) || b.id}) has no fix PR: its CI has not been red.` };
    }
    case 'target': {
      // the build (and step) an orchestrator action on this row is about: the server asks the orchestrator, never the page
      const tg = builds ? live.actionTarget(s, builds, r.id) : null;
      if (!tg) throw new tc.TreeError('validation', builds ? 'That is not sent to the orchestrator yet: send it first.' : 'The builds store cannot be read right now.');
      return { ok: true, build: tg.build.id, step: tg.step, item: tg.item ? { id: tg.item.id, title: tg.item.title } : null, live: live.buildLive(tg.build) };
    }
    case 'shipped': {
      // receive a shipped-manifest@1 for a sent plan: the manifest given, else the build's sidecar; refused when invalid
      const it = shippedItem(s, builds, r);
      const bid = String(r.build ?? r.manifest?.build?.id ?? (builds ?? []).find((b) => planRefOf(b) === it.id && b.shipped)?.id ?? live.sentBuilds(builds ?? [], it.id).pop()?.id ?? '');
      const m = r.manifest && typeof r.manifest === 'object' ? r.manifest : bid ? shippedSidecar(bid) : null;
      if (!m) throw new tc.TreeError('not_found', bid ? `no shipped manifest for build "${bid}" yet (the orchestrator writes one when it lands)` : `"${it.title}" was not sent as a build: give a manifest`);
      const source = typeof r.source === 'string' && r.source ? r.source : r.manifest ? 'api' : m.source || 'orchestrator';
      const res = shippedCore.receive(s, it.id, m, { source, by: who || 'api' });
      const st = res.changed ? save(res.state) : s;
      const e = { at: new Date().toISOString(), build: String(m.build?.id ?? bid), item: it.id, ok: res.ok, id: String(m.id ?? ''), rev: Number(m.rev) || 0, by: who || 'api', ...(res.refused ? { refused: true, reason: res.reason } : {}) };
      if (res.changed) logReceipt(e);
      const say = res.refused ? `Refused the shipped manifest for "${it.title}" and flagged the plan: ${res.reason}.` : res.unchanged ? `"${it.title}" already has this shipped manifest${res.stale ? ' (a newer rev)' : ''}.` : `"${it.title}" received the shipped manifest of ${res.manifest.build} (rev ${Number(m.rev) || 1}).`;
      return { ok: res.ok, rev: st.rev, refused: !!res.refused, unchanged: !!res.unchanged, stale: !!res.stale, reason: res.reason ?? '', errors: res.errors ?? [], code: res.refused ? 'invalid_manifest' : undefined, error: res.refused ? `shipped-manifest@1 refused: ${res.reason}` : undefined, item: shippedCore.shippedView(tc.byId(st, it.id)), manifest: res.manifest ?? null, say };
    }
    case 'shipped-get': { const it = shippedItem(v, builds, r); const sv = shippedCore.shippedView(it); return { ok: true, ...sv, say: sv.shipped ? `"${it.title}" carries the shipped manifest of ${sv.summary.build} (rev ${sv.shipped.rev})${sv.problem ? `; a later one was refused: ${sv.problem.reason}` : ''}.` : sv.problem ? `"${it.title}" has no shipped manifest: one was refused (${sv.problem.reason}).` : `"${it.title}" has not received a shipped manifest.` }; }
    case 'shipped-log': return { ok: true, entries: shippedReceipts(Number(r.n) || 50) };
    case 'check-shipped': { if (!builds) throw new tc.TreeError('validation', 'The builds store cannot be read right now.'); const c = shippedCore.checkShipped(s, builds, shippedSidecar); return { ...c, say: c.ok ? `Every shipped build (${c.checked}) has its manifest on its plan.` : `${c.problems.length} problem${c.problems.length === 1 ? '' : 's'}: ${c.problems.map((p) => `${p.build}: ${p.problem}`).join('; ')}.` }; }
    case 'trash': return { ok: true, trash: s.trash.map((t) => ({ id: t.id, title: t.title, at: t.at, by: t.by, items: t.items.length })) };
    case 'add': { guard(r.parent ?? r.in); const res = addItem(s, { parent: r.parent ?? r.in ?? null, kind: r.kind, title: r.title, body: r.body, index: r.index, by: who, status: r.status, priority: r.priority, model: r.model, minutes: r.minutes, tags: r.tags }, { via: r.via, by: who }); return done(res, `Added the ${tc.KIND_LABEL[res.item.kind].toLowerCase()} "${res.item.title}"${res.item.parent ? ` inside "${tc.byId(res.state, res.item.parent).title}"` : ''}.`); }
    case 'rename': { guard(r.id); const res = tc.rename(s, r.id, r.title, who); return done(res, `Renamed to "${res.item.title}".`); }
    case 'edit': { if (Object.keys(r.patch ?? {}).some((k) => k !== 'collapsed') || !r.patch) guard(r.id); const res = tc.edit(s, r.id, r.patch ?? r, who); return done(res, res.changed ? `Changed "${res.item.title}".` : 'Nothing changed.'); }
    case 'move': { guard(r.id); guard(r.parent ?? r.in); const res = tc.move(s, r.id, { parent: r.parent ?? r.in ?? null, index: r.index }); return done(res, `Moved "${res.item.title}" ${res.item.parent ? `into "${tc.byId(res.state, res.item.parent).title}"` : 'to the top level'}.`); }
    case 'nudge': { guard(r.id); const res = tc.nudge(s, r.id, Number(r.delta) || 0); return done(res, `Moved "${res.item.title}" ${Number(r.delta) < 0 ? 'up' : 'down'}.`); }
    case 'indent': { guard(r.id); { const it = tc.resolve(s, r.id); const sibs = it ? tc.children(s, it.parent) : []; const at = sibs.findIndex((x) => x.id === it?.id); if (at > 0) guard(sibs[at - 1].id); } const res = tc.indent(s, r.id); return done(res, res.changed === false ? 'It is already first; nothing to indent into.' : `Indented "${res.item.title}".`); }
    case 'outdent': { guard(r.id); const res = tc.outdent(s, r.id); return done(res, res.changed === false ? 'It is already at the top level.' : `Outdented "${res.item.title}".`); }
    case 'duplicate': { if (live.parseStepRowId(String(r.id ?? ''))) guard(r.id); guard(tc.resolve(s, r.id)?.parent); const res = tc.duplicate(s, r.id, who); return done(res, `Duplicated it as "${res.item.title}" (${res.count} items).`); }
    case 'delete': { guard(r.id); const res = tc.remove(s, r.id, who); return done(res, `Deleted "${res.item.title}" (${res.removed} items). Say undo to bring it back.`); }
    case 'undo': { guard((r.trashId ? s.trash.find((t) => t.id === r.trashId) : s.trash[s.trash.length - 1])?.parent); const res = tc.undo(s, r.trashId ?? ''); return done(res, res.item ? `Brought back "${res.item.title}".` : `Brought ${res.restored} items back.`); }
    case 'link': { if (live.parseStepRowId(String(r.id ?? ''))) guard(r.id); const res = tc.link(s, r.id, { type: r.type, ref: r.ref, label: r.label }); return done(res, res.changed ? `Linked "${res.item.title}" to the ${r.type} ${r.label || r.ref}.` : 'That link is already there.'); }
    case 'unlink': { const res = tc.unlink(s, r.id, { type: r.type, ref: r.ref }); return done(res, res.changed ? 'Link removed.' : 'No such link.'); }
    case 'collapse': { const ids = r.all ? null : [tc.resolve(s, r.id)?.id].filter(Boolean); if (!r.all && !ids.length) throw new tc.TreeError('not_found', `no item "${r.id}"`); const res = tc.setCollapsed(s, ids, r.collapsed !== false); return done(res, `${r.collapsed === false ? 'Expanded' : 'Collapsed'} ${r.all ? 'everything' : 'it'}.`); }
    case 'import': { guard(r.parent ?? r.in); const res = tc.importItems(s, r.data, { parent: r.parent ?? r.in ?? null, by: who }); return done(res, `Imported ${res.imported} items.`); }
    case 'validate': { const { plan, errors } = planOf(s, r.id, { id: r.buildId, said: r.said }); return { ok: !errors.length, plan, errors, say: errors.length ? `Not ready to send: ${errors.map((e) => `${e.path} ${e.why}`).join('; ')}.` : `Ready to send as ${plan.id}.` }; }
    case 'build': { const res = sendToBuild(s, r.id, { profile: r.profile, profileReason: r.profileReason, id: r.buildId, preview: !!r.preview, by: who, said: r.said, emergency: r.emergency === true, via: r.via }); if (res.preview) return res; const st = save(res.state); return { ok: true, rev: st.rev, build: res.build, planning: res.planning, emergency: res.emergency, say: res.emergency ? `Sent it as the emergency build ${res.build.id}. It skips the line, builds in the emergency slots and lands first.` : `Sent it to the build orchestrator as ${res.build.id}. Fable splits it into build steps.` }; }
    case 'say': {
      const cmd = tc.parseVoice(r.text ?? '');
      if (!cmd) return { ok: false, understood: false, say: "I didn't catch a plan command. Try: new plan Launch, add a step Deploy to Launch, rename it, delete it, undo." };
      if (cmd.op === 'open') { const it = tc.resolve(v, cmd.id); if (!it) throw new tc.TreeError('not_found', `no item "${cmd.id}"`); return { ok: true, understood: true, command: cmd, item: view(v, it), focus: `plan-studio-2.focus:${it.id}`, say: `Opening "${it.title}".` }; }
      if (cmd.op === 'find') { const hits = tc.find(v, cmd.q, { limit: 5 }); return { ok: true, understood: true, command: cmd, hits, say: hits.length ? `Found ${hits.length}: ${hits.map((h) => h.title).join(', ')}.` : 'Nothing matches.' }; }
      if (cmd.op === 'export') { const it = tc.resolve(s, cmd.id); if (!it) throw new tc.TreeError('not_found', `no item "${cmd.id}"`); return { ok: true, understood: true, command: cmd, markdown: tc.toMarkdown(s, it.id), say: `Exported "${it.title}" as Markdown.` }; }
      const map = { 'send-to-build': { op: 'build', id: cmd.id, said: r.text }, add: { op: 'add', kind: cmd.kind, title: cmd.title, parent: cmd.parent }, collapse: { op: 'collapse', id: cmd.id, all: !!cmd.all, collapsed: cmd.collapsed } };
      const out = api({ ...(map[cmd.op] ?? cmd), by: who, via: r.via ?? 'voice' });
      return { ...out, understood: true, command: cmd };
    }
    case 'clear': { if (r.confirm !== true && r.yes !== true) throw new tc.TreeError('confirm', 'clearing everything needs confirm: true'); const res = tc.clearAll(s); const st = save(res.state); return { ok: true, rev: st.rev, removed: res.removed, say: `Cleared ${res.removed} items.` }; }
    default: throw new tc.TreeError('validation', `unknown op "${r.op}"`);
  }
}

/* ------------------------------------------------------------------ CLI */

function parseArgs(argv) {
  const pos = []; const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) flags[k] = true; else { flags[k] = v; i++; } } else pos.push(a);
  }
  return { pos, flags };
}
const liveMark = (r) => (r.live ? `  [${r.origin ? `${live.ORIGIN_LABEL} · ` : r.locked ? 'locked · ' : ''}${r.live.stateLabel}${r.live.label && r.live.label !== r.live.stateLabel ? `: ${r.live.label}` : ''}]` : '');
const indentTree = (rows, depth = 0, out = []) => { for (const r of rows) { const mark = tc.CHECKABLE.has(r.kind) ? (r.done ? '[x] ' : '[ ] ') : ''; out.push(`${'  '.repeat(depth)}${mark}${r.title}  (${r.kind}${r.model ? `, ${r.model}` : ''}${r.minutes ? `, ${r.minutes} min` : ''})${liveMark(r)}  ${r.id}`); indentTree(r.children, depth + 1, out); } return out; };

export async function main(argv = process.argv.slice(2)) {
  const { pos, flags } = parseArgs(argv);
  const [cmd, ...a] = pos;
  const json = !!flags.json;
  const out = (v, text) => { if (json || text === undefined) console.log(JSON.stringify(v)); else console.log(text); };
  const bool = (v) => (v === undefined ? undefined : v === true || v === 'true' || v === 'yes' || v === '1');
  try {
    switch (cmd) {
      case 'where': return out({ store: storeDir(), onHub: onHub() }, storeDir());
      case 'tree': { const r = api({ op: 'tree', id: a[0] }); if (flags.md) return out(r, api({ op: 'export', id: a[0] }).markdown); return out(r, indentTree(r.tree).join('\n') || '(empty: nothing in Plan Studio 2.0 yet)'); }
      // list: a sent plan lists with its build's status and steps (the live view)
      case 'list': { const stored = load(); const sb = storeBuilds(); const s = sb ? live.liveView(stored, sb) : stored; const under = flags.under ? tc.resolve(s, flags.under)?.id ?? '' : ''; const rows = tc.find(s, flags.q ?? '', { kind: flags.kind ?? '', limit: 1000, under }); return out({ ok: true, rows }, rows.map((h) => `${h.kind.padEnd(7)} ${h.id.padEnd(40)} ${h.path}`).join('\n')); }
      case 'show': { const r = api({ op: 'get', id: a[0] }); return out(r, `${r.item.path}\n${r.item.kind} · ${r.item.status || '-'} · ${r.item.priority || '-'} · ${r.item.model || '-'}${r.item.minutes ? ` · ${r.item.minutes} min` : ''} · ${r.item.progress.done}/${r.item.progress.total} done\n${r.item.body}\n${r.item.links.map((l) => `↳ ${l.type}: ${l.label || l.ref}`).join('\n')}`); }
      case 'rows': { const r = api({ op: 'rows', status: flags.all ? '' : flags.status ?? a[0] ?? 'plan' }); return out(r, [`${r.rows.length} of ${r.total} plan rows${r.status ? ` with status ${r.status}` : ''} (${Object.entries(r.counts).map(([k, n]) => `${n} ${k}`).join(', ')})`, ...r.rows.map((x) => `${x.status.padEnd(9)} ${x.title}${x.build ? `  → ${x.build}` : ''}  ${x.id}`)].join('\n')); }
      case 'find': { const r = api({ op: 'find', q: a.join(' '), kind: flags.kind, under: flags.under }); return out(r, r.hits.map((h) => `${h.kind.padEnd(7)} ${h.path}  →  ${h.focus}`).join('\n') || 'nothing matches'); }
      case 'add': { const r = api({ op: 'add', via: 'cli', kind: a[0], title: a.slice(1).join(' '), parent: flags.in, index: flags.at === undefined ? undefined : Number(flags.at), body: flags.body, model: flags.model, minutes: flags.minutes, priority: flags.priority, status: flags.status, tags: flags.tags ? String(flags.tags).split(',') : undefined }); return out(r, `${r.say} id ${r.item.id}`); }
      case 'rename': return out(api({ op: 'rename', id: a[0], title: a.slice(1).join(' ') }), 'renamed');
      case 'edit': { const patch = { title: flags.title, body: flags.body, status: flags.status, done: bool(flags.done), priority: flags.priority, model: flags.model, minutes: flags.minutes, kind: flags.kind, tags: flags.tags ? String(flags.tags).split(',') : undefined }; for (const k of Object.keys(patch)) if (patch[k] === undefined) delete patch[k]; const r = api({ op: 'edit', id: a[0], patch }); return out(r, r.say); }
      case 'move': { const r = api({ op: 'move', id: a[0], parent: flags.top ? null : flags.in ?? null, index: flags.at === undefined ? undefined : Number(flags.at) }); return out(r, r.say); }
      case 'up': return out(api({ op: 'nudge', id: a[0], delta: -1 }), 'moved up');
      case 'down': return out(api({ op: 'nudge', id: a[0], delta: 1 }), 'moved down');
      case 'indent': return out(api({ op: 'indent', id: a[0] }), 'indented');
      case 'outdent': return out(api({ op: 'outdent', id: a[0] }), 'outdented');
      case 'duplicate': { const r = api({ op: 'duplicate', id: a[0] }); return out(r, `${r.say} id ${r.item.id}`); }
      case 'delete': { const r = api({ op: 'delete', id: a[0] }); return out(r, `${r.say} (trash ${r.trashId})`); }
      case 'undo': { const r = api({ op: 'undo', trashId: a[0] }); return out(r, r.say); }
      case 'trash': { const r = api({ op: 'trash' }); return out(r, r.trash.map((t) => `${t.id}  ${t.at}  ${t.title} (${t.items})`).join('\n') || 'the trash is empty'); }
      case 'link': return out(api({ op: 'link', id: a[0], type: a[1], ref: a[2], label: flags.label }), 'linked');
      case 'unlink': return out(api({ op: 'unlink', id: a[0], type: a[1], ref: a[2] }), 'unlinked');
      case 'collapse': return out(api({ op: 'collapse', id: a[0], all: !!flags.all || !a[0], collapsed: true }), 'collapsed');
      case 'expand': return out(api({ op: 'collapse', id: a[0], all: !!flags.all || !a[0], collapsed: false }), 'expanded');
      case 'export': { const r = api({ op: 'export', id: a[0], format: flags.json ? 'json' : 'md' }); const text = r.format === 'json' ? JSON.stringify(r.data, null, 1) : r.markdown; if (flags.out) { writeFileSync(flags.out, text); return console.log(`wrote ${flags.out}`); } return console.log(text); }
      case 'import': { const data = JSON.parse(readFileSync(a[0] === '-' ? 0 : a[0], 'utf8')); return out(api({ op: 'import', data, parent: flags.in }), 'imported'); }
      case 'validate': { const r = api({ op: 'validate', id: a[0], buildId: flags.id, said: flags.said }); if (!r.ok) process.exitCode = 1; return out(r, r.ok ? `ok: plan-build@1, build id ${r.plan.id}, ${r.plan.steps.length} planning steps` : `not valid (plan-build@1):\n${r.errors.map((e) => `  ${e.path}: ${e.why}`).join('\n')}`); }
      case 'build': { const r = api({ op: 'build', id: a[0], profile: flags.profile, profileReason: flags['profile-reason'], buildId: flags.id, preview: !!flags.preview, said: flags.said }); return out(r, r.preview ? `preview: build ${r.build.id} (${r.change.steps.length} steps, ${r.minutes} min)\n${r.change.steps.map((s) => `  - ${s.text} [${s.model}${s.estimate ? `, ${s.estimate}` : ''}]`).join('\n')}` : r.say); }
      case 'build-status': {
        const r = api({ op: 'plan-build', id: a[0] });
        if (!r.build) return out(r, r.say);
        const sum = live.buildSummary(r.build);
        return out(r, [`build ${sum.name} (${r.build.id}) · ${sum.label}${sum.split ? ` · ${sum.split}` : ''}`, sum.line, sum.waiting, sum.merge, ...(r.build.clash ? [`Clash: ${r.build.clash.reason}${r.build.clash.auto ? " (carrying on by itself)" : ""}`, ...r.build.clash.options.map((o) => `  option: ${o.label}${o.steps.map((x) => `\n    ${x.step || x.uid}: ${live.deferLine(x.waitsFor)}`).join('')}`)] : []),
          ...r.steps.map((x) => `  ${(x.uid || '-').padEnd(20)} ${x.id.padEnd(5)} ${(x.model || 'no model yet').padEnd(13)} ${x.label.padEnd(18)} ${x.title.slice(0, 80)}`)].filter(Boolean).join('\n'));
      }
      case 'fix-prs': { const r = api({ op: 'fix-prs', id: a[0] }); return out(r, [r.say, ...r.fixPrs.map((l) => `  ${l.attempt}. ${l.build}${l.pr ? ` #${l.pr}` : ''} · ${l.branch} · ${l.label}`)].join('\n')); }
      case 'say': { const r = api({ op: 'say', text: a.join(' ') }); return out(r, r.say); }
      case 'shipped': { // <build> | <file.json> | -  [--item <item>]: a shipped-manifest@1 to the plan it was sent from
        const what = a[0] ?? '';
        if (!what) throw new tc.TreeError('validation', 'shipped <build | file.json | -> [--item <item>]');
        const fromFile = what === '-' || /\.json$/i.test(what) || what.includes('/');
        const manifest = fromFile ? JSON.parse(readFileSync(what === '-' ? 0 : what, 'utf8')) : undefined;
        const r = api({ op: 'shipped', id: flags.item, build: fromFile ? undefined : what, manifest, source: flags.source ?? (fromFile ? 'manual' : undefined) });
        if (!r.ok) process.exitCode = 2;
        return out(r, r.ok ? r.say : `✗ ${r.say}\n${r.errors.map((e) => `  ${e.field}: ${e.message}`).join('\n')}`);
      }
      case 'shipped-show': { const r = api({ op: 'shipped-get', id: flags.item ?? (a[0] && !flags.build ? a[0] : undefined), build: flags.build }); return out(r, r.shipped ? `${r.say}\n${JSON.stringify(r.summary, null, 1)}` : r.say); }
      case 'shipped-log': { const r = api({ op: 'shipped-log', n: Number(a[0]) || 30 }); return out(r, r.entries.map((e) => `${e.at}  ${e.ok ? '✓' : '✗'} ${e.build} → ${e.item} ${e.id}${e.rev ? ` rev ${e.rev}` : ''}${e.refused ? `  refused: ${e.reason}` : ''}`).join('\n') || 'no shipped manifests received yet'); }
      case 'check-shipped': { const r = api({ op: 'check-shipped', fresh: true }); if (!r.ok) process.exitCode = 1; return out(r, [`${r.ok ? '✓' : '✗'} ${r.checked} shipped build(s) sent from a plan`, ...r.problems.map((p) => `  ✗ ${p.build} (${p.item}): ${p.problem}`)].join('\n')); }
      case 'sync': { const r = api({ op: 'sync', fresh: true }); return out(r, r.say); }
      case 'refresh-builds': { // the background read behind a stale cache (storeBuilds)
        try { const b = refreshBuilds(); return out({ ok: !!b, builds: b?.length ?? 0 }, b ? `${b.length} sent build${b.length === 1 ? '' : 's'} read from the builds store` : 'the builds store cannot be read'); }
        finally { try { rmSync(join(storeDir(), '.sent-builds.refresh'), { recursive: true, force: true }); } catch { /* gone */ } }
      }
      case 'history': { const r = api({ op: 'history', id: a[0] }); return out(r, r.history.map((h) => `${h.id}  ${h.at}  ${h.title}${h.restoredAt ? ' (brought back)' : ''}\n${h.steps.map((x) => `    - ${x.title}`).join('\n')}`).join('\n') || 'no history: nothing was replaced by a send'); }
      case 'restore-steps': { const r = api({ op: 'restore-steps', id: a[0], entry: a[1] }); return out(r, r.say); }
      case 'clear': { if (!flags.yes) throw new tc.TreeError('confirm', 'add --yes to clear everything'); return out(api({ op: 'clear', yes: true }), 'cleared'); }
      case 'api': { const raw = a[0] ?? readFileSync(0, 'utf8'); const r = api(JSON.parse(raw)); return console.log(JSON.stringify(r)); }
      default: console.error('usage: tree.mjs tree|list|show|find|add|rename|edit|move|up|down|indent|outdent|duplicate|delete|undo|trash|link|unlink|collapse|expand|export|import|build|build-status|fix-prs|history|restore-steps|sync|say|shipped|shipped-show|shipped-log|check-shipped|clear|api|where'); process.exitCode = 2;
    }
  } catch (e) {
    const err = { ok: false, error: e.message, code: e.code ?? 'error' };
    if (json || cmd === 'api') console.log(JSON.stringify(err)); else console.error(e.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
