#!/usr/bin/env node
/**
 * Build reach watch of the Pipeline 2.0 watchdog (build-reach@1): every build the pipeline summary shows can be opened
 * by its ID and acted on by archive, and the summary's activeCount is the Active tab's row count.
 *
 * Found Dec 8 2026: B-3522 (fix-forward-4ed51f192-1, PR 1094) showed as active `building` in pipeline_status from Dec 4
 * on while the Active tab was empty, pipeline_build said not_found and archive said it did not exist: its row carried the
 * profile tag 'all', which the summary read (the whole table) and every other reader and command did not (one profile).
 * Nothing noticed for four days.
 *
 * What a pass does (it reads only live answers, never another module's lookup code):
 *   1. the summary, GET /api/pipeline-status (pipeline-status-summary@1, the console): its counts and activeCount, then
 *      every row of every open status (all but landed, archived, rejected, done, complete), paged, from the whole table
 *   2. each row by ID, GET /api/pipeline/build/<id> (what pipeline_build answers): 404 is a finding `detail`
 *   3. each row through the archive command's own lookup as a dry run, `pipeline.mjs show <id> --json` (the CLI that
 *      archive runs; nothing is archived): "no build" is a finding `archive`
 *   4. the Active tab, GET /api/plugins/build-orchestrator/pipeline/tab/active: a total that differs from the summary's
 *      activeCount (read twice, so a build moving between the two reads is not a finding) is a finding `active-count`
 *   An answer that is neither yes nor no (the console busy, a timeout) is unknown: no finding, and an open finding stays.
 *
 * Findings are rows: `console/watchdog/build-reach/<finding id>.json` through data-store@1 (Postgres table
 * `watchdog_build_reach`, services/axf-data/tables.py):
 *   { $axf, id, kind, build, title, status, why, state: 'open' | 'cleared', firstSeenAt, lastSeenAt, passes, alertedAt,
 *     clearedBy, clearedAt }
 * A new finding (no row, or a cleared one) opens its row and sends ONE alert to the phone (axf.notify@1, notify type
 * watchdog.build-reach in the build orchestrator's notify.json); the next passes only move lastSeenAt. A finding gone
 * on a pass that could judge it is cleared (clearedBy: watchdog), so it alerts again if it comes back. An open row
 * whose alert could not be sent is sent again on the next pass. The systems check shows open rows as the health@1 item
 * `build-reach` (apps/console-web/plugins/systems-check/server/build_reach.py).
 *
 * An unreadable store stops nothing: the checks still run and land in the watchdog's action log, and ONE alert says the
 * findings can't be kept (host-local marker <watchdog dir>/build-reach.json, re-armed once the store reads again).
 *
 *   node deploy/watchdog/watches/build-reach.mjs scan [--json]    what the watch sees now; nothing is written or sent
 *   node deploy/watchdog/watches/build-reach.mjs check [--json]   the same, as a live test: exit 1 on any finding
 *                                                                  (3 when the console could not be read)
 *   node deploy/watchdog/watches/build-reach.mjs run [--dir d]    one run (what layer 2 starts in the background)
 *   scan and check look at every row (7+ min with ~100 open builds: one CLI run each; `--batch n` checks the active and
 *   queued rows and n waiting ones, about a minute); a run checks every active and queued row
 *   and the next `buildReachBatch` (15) of the waiting ones (pending, failed), round the list run by run.
 *
 * Settings (the watchdog's settings.json, `layer2.mjs set`): buildReach (false = off), buildReachEveryMin (default 10),
 * buildReachBatch (waiting rows per run, default 15; each checked row costs one console call and one CLI run). Environment: AXF_PIPELINE_CONSOLE (the console's
 * container, default axf-console), AXF_CONSOLE_PORT.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO = resolve(dirname(SELF), '../../..');
export const SCHEMA = 'build-reach@1';
export const BY = 'watchdog';
export const NS = 'console';
export const PREFIX = 'watchdog/build-reach/';
export const TABLE = 'watchdog_build_reach';
export const KINDS = Object.freeze(['detail', 'archive', 'active-count']);
/**
 * The watch's settings under the names the watchdog's settings.json stores them by. They live in that one file next to
 * the layer 2 watchdog's own, so each carries the watch's name: no bare `enabled` or `everyMin` of another store.
 */
export const DEFAULTS = Object.freeze({ buildReach: true, buildReachEveryMin: 10, buildReachBatch: 15 });
/** A background run older than this is taken as dead and a new one may start. */
const RUN_STALE_MIN = 30;
/** Statuses the summary still counts as open work: every other one is checked. */
export const CLOSED = Object.freeze(['landed', 'archived', 'rejected', 'done', 'complete', 'deleted']);
export const SUMMARY_PATH = '/api/pipeline-status';
export const DETAIL_PATH = '/api/pipeline/build/';
export const ACTIVE_TAB_PATH = '/api/plugins/build-orchestrator/pipeline/tab/active'; // axf-plugin:build-orchestrator
export const ARCHIVE_CLI = 'apps/console-web/plugins/build-orchestrator/pipeline.mjs'; // axf-plugin:build-orchestrator
const PAGE = 50;
const MAX_ROWS = 500;
const BUILD_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$/;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/;
/** Env the orchestrator reads to narrow to one profile: never passed to the dry run (it must see what archive sees). */
const NARROWING_ENV = ['AXF_BUILD_PROFILE', 'AXF_APPROVER', 'AXF_APPROVER_VIA'];

const str = (v, n = 1000) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const int = (v, d) => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x > 0 ? x : d; };

export function normSettings(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return { enabled: r.buildReach !== false, everyMin: int(r.buildReachEveryMin, DEFAULTS.buildReachEveryMin), batch: int(r.buildReachBatch, DEFAULTS.buildReachBatch) };
}

/** A finding's id: `<kind>--<build>` (a data-store path segment; a long build id is cut and keeps a short hash). */
export function findingId(kind, build = '') {
  const raw = build ? `${kind}--${build}` : kind;
  if (SEGMENT.test(raw)) return raw;
  const h = createHash('sha1').update(raw).digest('hex').slice(0, 10);
  return `${raw.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 68)}-${h}`;
}
export const keyOf = (id) => `${NS}/${PREFIX}${id}.json`;

// ------------------------------------------------------------------ the judgement (pure)

/**
 * Findings from what the live endpoints answered. `rows` = the summary's rows [{ id, title, status }]; `detail` and
 * `archive` = { <id>: true (reachable) | false (not found) | null (unknown) }; `active` = { summary, tab, again? }.
 * → { findings: [{ id, kind, build, title, status, why }], judged: Set of finding ids this pass could decide, plus
 *     `present:<build>` for every row the summary showed }
 */
export function judge({ rows = [], detail = {}, archive = {}, active = null } = {}) {
  const findings = []; const judged = new Set();
  for (const r of rows) {
    const b = str(r?.id, 120);
    if (!BUILD_ID.test(b)) continue;
    judged.add(`present:${b}`);
    const base = { build: b, title: str(r.title, 160), status: str(r.status, 60) };
    for (const [kind, ans, why] of [
      ['detail', detail[b], `the summary shows ${b} (${base.status || 'no status'}) but pipeline_build (GET ${DETAIL_PATH}${b}) answers not found`],
      ['archive', archive[b], `the summary shows ${b} (${base.status || 'no status'}) but archive's own lookup (pipeline.mjs show ${b}, dry run) finds no such build`],
    ]) {
      const id = findingId(kind, b);
      if (ans === true || ans === false) judged.add(id);
      if (ans === false) findings.push({ id, kind, ...base, why });
    }
  }
  if (active && Number.isInteger(active.summary) && Number.isInteger(active.tab)) {
    const id = findingId('active-count');
    judged.add(id);
    // a build that moved between the two reads is no finding: the second read has to differ too
    const again = active.again;
    const still = !again || (Number.isInteger(again.summary) && Number.isInteger(again.tab) && again.summary !== again.tab);
    if (active.summary !== active.tab && still) {
      const s = again ? again.summary : active.summary; const t = again ? again.tab : active.tab;
      findings.push({ id, kind: 'active-count', build: '', title: '', status: '', why: `the summary's activeCount is ${s} but the Active tab shows ${t} build(s)` });
    }
  }
  return { findings, judged };
}

/** The stored row, every field present. */
export function normRow(doc, id = '') {
  const d = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  return {
    $axf: SCHEMA, id: str(d.id, 80) || id, kind: KINDS.includes(d.kind) ? d.kind : 'detail', build: str(d.build, 120), title: str(d.title, 160),
    status: str(d.status, 60), why: str(d.why, 400), state: d.state === 'open' ? 'open' : 'cleared', firstSeenAt: str(d.firstSeenAt, 40) || null,
    lastSeenAt: str(d.lastSeenAt, 40) || null, passes: int(d.passes, 0), alertedAt: str(d.alertedAt, 40) || null,
    clearedBy: str(d.clearedBy, 80) || null, clearedAt: str(d.clearedAt, 40) || null,
  };
}

/**
 * What to do with every row this pass (pure). `stored` = { id: row } (the open and cleared rows read from the store),
 * `findings`/`judged` from judge(). → [{ op: 'open' | 'follow' | 'resend' | 'clear', row, alert: bool }]
 *   open    a finding with no row, or a cleared one: written, then ONE alert
 *   follow  the finding goes on: lastSeenAt and passes move, nothing is sent
 *   resend  the finding goes on and its alert was never sent: sent now
 *   clear   an open row whose finding is gone on a pass that could judge it
 */
export function decide(stored, findings, judged, { now = new Date().toISOString() } = {}) {
  const out = []; const seen = new Set();
  for (const f of findings) {
    seen.add(f.id);
    const cur = stored[f.id] ? normRow(stored[f.id], f.id) : null;
    if (cur?.state === 'open') {
      const row = { ...cur, why: f.why, title: f.title || cur.title, status: f.status || cur.status, lastSeenAt: now, passes: cur.passes + 1 };
      out.push(cur.alertedAt ? { op: 'follow', row, alert: false } : { op: 'resend', row, alert: true });
      continue;
    }
    out.push({ op: 'open', alert: true, row: normRow({ ...f, $axf: SCHEMA, state: 'open', firstSeenAt: now, lastSeenAt: now, passes: 1 }, f.id) });
  }
  for (const [id, doc] of Object.entries(stored)) {
    if (seen.has(id)) continue;
    const cur = normRow(doc, id);
    if (cur.state !== 'open') continue;
    // judged and not found again: cleared. A detail / archive finding whose build left the summary (archived, landed)
    // is judged by its absence (judge() marks every row the summary showed as `present:<build>`)
    const gone = cur.kind !== 'active-count' && !judged.has(`present:${cur.build}`);
    if (judged.has(id) || gone) {
      out.push({ op: 'clear', alert: false, row: { ...cur, state: 'cleared', clearedBy: BY, clearedAt: now } });
    }
  }
  return out;
}

/** The phone alert for one finding (axf.notify@1; type watchdog.build-reach in the orchestrator's notify.json). */
export function alertFor(row) {
  const what = row.kind === 'active-count' ? 'The pipeline summary and the Active tab disagree'
    : row.kind === 'detail' ? `${row.build} can't be opened by its ID` : `${row.build} can't be archived`;
  const fix = row.kind === 'active-count'
    ? 'Compare `pipeline_status` with the Active tab (`node apps/console-web/plugins/build-orchestrator/pipeline.mjs tab active`): a build counted in one and missing from the other is read with a different profile or status filter.'
    : `Read its row's profile tag (\`node framework/cli/builds-store.mjs\` or the build_items table): a row the summary sees but ${row.kind === 'detail' ? 'pipeline_build' : 'archive'} can't find is a reader narrowed to one profile.`;
  return {
    source: BY, key: `watchdog:build-reach:${row.id}:${row.firstSeenAt || ''}`, severity: 'error', title: what,
    body: `${row.why}.\n${row.kind === 'active-count' ? 'A build counted as active that nobody can open holds the active place for nothing.' : 'A row you can see but cannot open or archive is a ghost: it shows as active and nothing can clear it.'}\n${fix}\nOne alert per finding: \`node deploy/watchdog/watches/build-reach.mjs scan\` shows what the watch sees; it clears by itself once the row is reachable.`,
    link: row.build ? `row:${row.build}` : 'build-orchestrator.focus:watchdog', meta: { finding: row.id, kind: row.kind, build: row.build || null },
  };
}

// ------------------------------------------------------------------ IO (the live console, the CLI, the store)

const readPlain = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
function writePlain(f, v) { mkdirSync(dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v)}\n`); renameSync(t, f); } // axf-data: not data (the watch's host-local schedule and store-outage marker; findings go through data-store@1)

/**
 * GET requests to the console from inside its container (the console token is there, as for the watchdog's alerts).
 * → [{ path, code, body }] in order; code 0 = no answer.
 */
export function consoleGets(paths, env = process.env) {
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  if (name === 'off' || !paths.length) return paths.map((path) => ({ path, code: 0, body: null }));
  const port = Number(env.AXF_CONSOLE_PORT) || 7090;
  // one container call for every request: each answer is a line "<code> <base64 body>"
  const script = `for p in "$@"; do f=$(mktemp); c=$(curl -s -m 20 -o "$f" -w '%{http_code}' -H "Authorization: Bearer $AXF_TOKEN" "http://127.0.0.1:${port}$p"); printf '%s %s\\n' "$c" "$(base64 -w0 < "$f")"; rm -f "$f"; done`;
  const r = spawnSync('docker', ['exec', name, 'sh', '-c', script, 'sh', ...paths], { encoding: 'utf8', timeout: 30000 + paths.length * 21000, maxBuffer: 64 * 1024 * 1024 });
  const lines = r.error ? [] : String(r.stdout || '').split('\n').filter(Boolean);
  return paths.map((path, i) => {
    const [c, b64 = ''] = (lines[i] || '').split(' ');
    let body = null; try { body = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')); } catch { /* not JSON */ }
    return { path, code: Number(c) || 0, body };
  });
}

/** The archive command's own lookup, as a dry run: `pipeline.mjs show <id> --json`. true | false (no build) | null. */
export function archiveDry(build, env = process.env) {
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !NARROWING_ENV.includes(k)));
  const r = spawnSync('node', [join(env.AXF_WATCHDOG2_REPO || REPO, ARCHIVE_CLI), 'show', build, '--json'], { cwd: env.AXF_WATCHDOG2_REPO || REPO, env: { ...clean, AXF_ACTOR: BY }, encoding: 'utf8', timeout: 60000 });
  if (r.error) return null;
  let res = null; try { res = JSON.parse(String(r.stdout || '').trim().split('\n').pop() || 'null'); } catch { /* not JSON */ }
  if (r.status === 0 && res?.ok) return true;
  return /\bno build\b/i.test(str(res?.error) || str(r.stderr)) ? false : null;
}

const qs = (o) => Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

/**
 * Which rows a pass checks: every row in a status that is not only waiting (the active and queued ones the summary
 * lists), and `batch` of the waiting ones (ROTATE: pending, failed) from `cursor` on, round the list pass by pass:
 * a full sweep of ~100 waiting rows costs a CLI run each. → { check: rows, cursor: the id to start from next time }
 */
export const ROTATE = Object.freeze(['pending', 'failed']);
export function pickRows(rows, { cursor = '', batch = DEFAULTS.buildReachBatch } = {}) {
  const always = rows.filter((r) => !ROTATE.includes(r.status));
  const waiting = rows.filter((r) => ROTATE.includes(r.status)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (waiting.length <= batch) return { check: [...always, ...waiting], cursor: '' };
  let i = waiting.findIndex((r) => r.id >= cursor); if (i < 0) i = 0;
  const part = [...waiting.slice(i), ...waiting.slice(0, i)].slice(0, batch);
  const after = waiting[(i + batch) % waiting.length];
  return { check: [...always, ...part], cursor: after ? after.id : '' };
}

/**
 * The live answers a pass judges. `io` = { gets(paths) → [{code, body}], archiveDry(id) → true|false|null }.
 * `cursor` / `batch` pick the waiting rows checked this pass (pickRows); every row shown is still `present`.
 */
export function readLive(io, env = process.env, { cursor = '', batch = DEFAULTS.buildReachBatch } = {}) {
  const gets = io?.gets || ((p) => consoleGets(p, env));
  const dry = io?.archiveDry || ((b) => archiveDry(b, env));
  const [first, tab1] = gets([SUMMARY_PATH, `${ACTIVE_TAB_PATH}?limit=1`]);
  if (first.code !== 200 || !first.body) return { ok: false, why: `the pipeline summary did not answer (${first.code || 'no answer'})` };
  const counts = first.body.counts && typeof first.body.counts === 'object' ? first.body.counts : {};
  const open = Object.keys(counts).filter((s) => s && !CLOSED.includes(s)).sort();
  const rows = []; const ids = new Set();
  // the summary takes at most 20 statuses per call: a long list is read in parts
  for (let i = 0; i < open.length; i += 20) {
    const status = open.slice(i, i + 20).join(',');
    for (let offset = 0; rows.length < MAX_ROWS;) {
      const [page] = gets([`${SUMMARY_PATH}?${qs({ status, limit: PAGE, offset })}`]);
      if (page.code !== 200 || !page.body) return { ok: false, why: `a page of the pipeline summary did not answer (${page.code || 'no answer'})` };
      for (const r of page.body.rows || []) if (r && BUILD_ID.test(str(r.id, 120)) && !ids.has(r.id)) { ids.add(r.id); rows.push({ id: r.id, title: str(r.title, 160), status: str(r.status, 60) }); }
      if (page.body.next == null || page.body.next <= offset) break;
      offset = page.body.next;
    }
  }
  const detail = {}; const archive = {};
  const pick = pickRows(rows, { cursor, batch });
  const answers = gets(pick.check.map((r) => `${DETAIL_PATH}${encodeURIComponent(r.id)}`));
  pick.check.forEach((r, i) => { const c = answers[i]?.code; detail[r.id] = c === 200 ? true : c === 404 ? false : null; });
  for (const r of pick.check) archive[r.id] = dry(r.id);
  const tabTotal = (a) => (a?.code === 200 && Number.isInteger(a.body?.total) ? a.body.total : null);
  const summaryActive = Number.isInteger(first.body.activeCount) ? first.body.activeCount : null;
  let active = { summary: summaryActive, tab: tabTotal(tab1) };
  if (active.summary !== null && active.tab !== null && active.summary !== active.tab) {
    const [s2, t2] = gets([SUMMARY_PATH, `${ACTIVE_TAB_PATH}?limit=1`]);
    active = { ...active, again: { summary: s2.code === 200 && Number.isInteger(s2.body?.activeCount) ? s2.body.activeCount : null, tab: tabTotal(t2) } };
  }
  return { ok: true, rows, detail, archive, active, checked: pick.check.length, cursor: pick.cursor };
}

/** The findings store: data-store@1 on axf-data (framework/core/data-files.mjs remoteStore). Tests pass their own. */
export async function defaultStore(env = process.env) {
  const DF = await import('../../../framework/core/data-files.mjs');
  const s = DF.remoteStore(env);
  if (!s) throw new Error('axf-data is not configured on this host (AXF_DATA_URL / host.env)');
  return s;
}

/** Every row under the prefix → { id: row }. Throws when the store can't be read. */
export async function readRows(store) {
  const out = {};
  for (let after = ''; ;) {
    const page = await store.list(NS, { prefix: PREFIX, after: after || undefined, limit: 500 });
    const items = page?.items || page?.keys || [];
    for (const it of items) {
      const path = str(it?.path ?? it?.key ?? it, 600).replace(/^console\//, '');
      if (!path.startsWith(PREFIX) || !path.endsWith('.json') || it?.deleted || it?.tombstone) continue;
      const rec = await store.get(`${NS}/${path}`);
      if (rec?.data) { const id = path.slice(PREFIX.length, -5); out[id] = normRow(rec.data, id); }
    }
    if (!page?.next || page.next === after) break;
    after = page.next;
  }
  return out;
}
export async function writeRow(store, row) { await store.update(keyOf(row.id), () => normRow(row, row.id), { create: true }); return row; }

/** What the watch sees now: the live answers, the findings, the stored rows and the plan. Nothing is written. */
export async function scan({ env = process.env, io, store, now = Date.now(), cursor = '', batch = DEFAULTS.buildReachBatch } = {}) {
  const live = readLive(io, env, { cursor, batch });
  const at = new Date(now).toISOString();
  if (!live.ok) return { live, findings: [], judged: new Set(), stored: null, storeError: null, plan: [] };
  const { findings, judged } = judge(live);
  let stored = null; let storeError = null;
  try { stored = await readRows(store || await defaultStore(env)); } catch (e) { storeError = str(e?.message || e, 300); }
  return { live, findings, judged, stored, storeError, plan: stored ? decide(stored, findings, judged, { now: at }) : [] };
}

/**
 * The hook: one call per watchdog pass (layer2.mjs run). Every `buildReachEveryMin` minutes it starts one run: in the
 * background on the host (`build-reach.mjs run --dir <dir>`, detached, so the minute's pass never waits on ~15 console
 * calls and CLI runs; that run writes its own lines to the action log), inline when the caller passes `io` or `store`
 * (tests). → the action lines of an inline run, else [].
 */
export async function pass({ env = process.env, now = Date.now(), dir, sendAlert, io, store, force = false, spawn: spawnRun } = {}) {
  // a test store with no console named has no console: the host's live one is not its pipeline
  if (env.AXF_WATCHDOG2_STORE && !io && !env.AXF_PIPELINE_CONSOLE) return [];
  const S = normSettings(readPlain(join(dir, 'settings.json'), {}) ?? {});
  if (!S.enabled) return [];
  const mem = readPlain(join(dir, 'build-reach.json'), {}) ?? {};
  if (!force && mem.lastRunAt && now - Date.parse(mem.lastRunAt) < S.everyMin * 60000) return [];
  if (io || store) return runOnce({ env, now, dir, sendAlert, io, store, settings: S });
  // a background run still going (started, not finished, not stale) is left alone
  if (mem.startedAt && !(mem.lastRunAt >= mem.startedAt) && now - Date.parse(mem.startedAt) < RUN_STALE_MIN * 60000) return [];
  writePlain(join(dir, 'build-reach.json'), { ...mem, $axf: SCHEMA, startedAt: new Date(now).toISOString() });
  const go = spawnRun || ((args) => { const c = spawn('nice', ['-n', '10', process.execPath, SELF, ...args], { cwd: REPO, env, detached: true, stdio: 'ignore' }); c.unref(); });
  try { go(['run', '--dir', dir]); } catch (e) { return [{ action: 'build-reach-failed', note: `Watchdog: build reach: the background run could not start (${str(e?.message || e, 200)}).` }]; }
  return [];
}

/** One run of the watch: read, judge, keep the findings, alert the new ones. → the action lines. */
export async function runOnce({ env = process.env, now = Date.now(), dir, sendAlert, io, store, settings } = {}) {
  const S = settings || normSettings(readPlain(join(dir, 'settings.json'), {}) ?? {});
  const memFile = join(dir, 'build-reach.json');
  const mem = readPlain(memFile, {}) ?? {};
  const at = new Date(now).toISOString();
  let st = store || null; let storeError = null;
  if (!st) { try { st = await defaultStore(env); } catch (e) { storeError = str(e?.message || e, 300); } }
  const r = await scan({ env, io, store: st || { list: () => { throw new Error(storeError); } }, now, cursor: str(mem.cursor, 200), batch: S.batch });
  const actions = [];
  const next = { ...readPlain(memFile, {}), $axf: SCHEMA, lastRunAt: at, cursor: r.live.cursor ?? mem.cursor ?? '', checked: r.live.checked ?? 0, rows: r.live.rows?.length ?? 0 };
  if (!r.live.ok) {
    actions.push({ action: 'build-reach-skipped', note: `Watchdog: build reach not checked: ${r.live.why}.` });
    writePlain(memFile, next);
    return actions;
  }
  const say = (f) => `Watchdog: build reach: ${f.why}.`;
  if (r.storeError) {
    // the store can't keep the findings: they still go to the action log, and ONE alert says so for the outage
    for (const f of r.findings) actions.push({ build: f.build || undefined, action: 'build-reach-finding', note: say(f) });
    if (!mem.storeDownSince) {
      const sent = typeof sendAlert === 'function' && sendAlert({
        source: BY, key: `watchdog:build-reach:store:${at}`, severity: 'error', title: 'Build reach watch: its findings store cannot be read',
        body: `The watchdog's build reach watch can't read or write its findings (data-store@1, ${keyOf('<id>')}, table ${TABLE}): ${r.storeError}.\nThe checks still run every ${S.everyMin} min and land in the watchdog's action log, but they can't be kept, so no finding is alerted on its own until the store reads again.${r.findings.length ? `\nFound now: ${r.findings.length} (${r.findings.map((f) => f.id).join(', ').slice(0, 400)}).` : '\nNothing found this pass.'}\n${/\bgrant\b/i.test(r.storeError) ? 'Fix: the host token lacks the console/watchdog grant: run `bash /opt/axf/deploy/install-data.sh` on the VPS (it rewrites the token grants, keeps the tokens).' : 'Check axf-data (systems check item axf-data) and the host env file /root/hub/data/axf-data/conf/env/host.env.'}`,
        link: 'build-orchestrator.focus:watchdog', meta: { findings: r.findings.length },
      }, env);
      next.storeDownSince = at; next.storeAlertedAt = sent ? at : null;
      actions.push({ action: 'build-reach-store-unreadable', note: `Watchdog: build reach: the findings store can't be read (${r.storeError}).${sent ? ' Phone alerted once.' : ' The phone alert could not be sent.'}` });
    }
    writePlain(memFile, next);
    return actions;
  }
  if (mem.storeDownSince) { delete next.storeDownSince; delete next.storeAlertedAt; actions.push({ action: 'build-reach-store-back', note: `Watchdog: build reach: the findings store reads again (down since ${mem.storeDownSince}).` }); }
  for (const d of r.plan) {
    try {
      if (d.op === 'follow') { await writeRow(st, d.row); continue; }
      if (d.op === 'clear') {
        await writeRow(st, d.row);
        actions.push({ build: d.row.build || undefined, action: 'build-reach-cleared', note: `Watchdog: build reach: ${d.row.id} is gone (${d.row.why}); cleared.` });
        continue;
      }
      // open / resend: the row first (the finding is on record whatever the phone does), then the alert, then alertedAt
      await writeRow(st, d.row);
      const sent = typeof sendAlert === 'function' && sendAlert(alertFor(d.row), env);
      if (sent) await writeRow(st, { ...d.row, alertedAt: at });
      actions.push({ build: d.row.build || undefined, action: 'build-reach', note: `${say(d.row)}${sent ? ' Phone alerted.' : ' The phone alert could not be sent; the next pass tries again.'}` });
    } catch (e) {
      actions.push({ build: d.row.build || undefined, action: 'build-reach-write-failed', note: `Watchdog: build reach: ${d.row.id} could not be written (${str(e?.message || e, 200)}).` });
    }
  }
  writePlain(memFile, next);
  return actions;
}

async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0] || 'scan'; const json = argv.includes('--json');
  if (cmd === 'run') {
    // the background run layer 2 starts: alerts through layer 2's sender, every line into the watchdog's action log
    const L2 = await import('../layer2.mjs');
    const i = argv.indexOf('--dir'); const dir = i >= 0 && argv[i + 1] ? argv[i + 1] : L2.dirOf();
    const actions = await runOnce({ dir, sendAlert: L2.sendAlert });
    for (const a of actions) L2.logAction({ ...process.env, AXF_WATCHDOG2_DIR: dir }, a);
    if (json) console.log(JSON.stringify(actions, null, 1)); else for (const a of actions) console.log(a.note);
    return;
  }
  if (cmd !== 'scan' && cmd !== 'check') { console.error('usage: build-reach.mjs scan|check [--batch n] | run [--dir d] [--json]'); process.exitCode = 2; return; }
  // a scan / check by hand looks at every row (--batch n: the active and queued rows and n waiting ones, quicker)
  const bi = argv.indexOf('--batch'); const batch = bi >= 0 ? int(argv[bi + 1], MAX_ROWS) : MAX_ROWS;
  const r = await scan({ batch });
  // check: the live test (exit 1 on any finding, 3 when the live answers could not be read)
  if (cmd === 'check') process.exitCode = !r.live.ok ? 3 : r.findings.length ? 1 : 0;
  const view = { ok: r.live.ok, why: r.live.why, rows: r.live.rows?.length ?? 0, active: r.live.active ?? null, findings: r.findings, storeError: r.storeError, plan: r.plan.map((d) => ({ op: d.op, id: d.row.id })) };
  if (json) return console.log(JSON.stringify(view, null, 1));
  if (!r.live.ok) return console.log(`not checked: ${r.live.why}`);
  const lines = [`${view.rows} open build(s) in the summary; activeCount ${r.live.active?.summary ?? '?'}, Active tab ${r.live.active?.tab ?? '?'}`];
  lines.push(...(r.findings.length ? r.findings.map((f) => `  ${f.id}: ${f.why}`) : ['  every row opens and archives by ID; the counts agree']));
  if (r.storeError) lines.push(`findings store unreadable: ${r.storeError}`);
  else lines.push(...r.plan.map((d) => `  ${d.op} ${d.row.id}`));
  console.log(lines.join('\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) main().catch((e) => { console.error(`build-reach: ${e.message || e}`); process.exitCode = 1; });
