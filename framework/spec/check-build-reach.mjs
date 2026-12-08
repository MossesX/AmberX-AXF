#!/usr/bin/env node
/**
 * build-reach: every build the pipeline summary shows can be opened and acted on (build-lookup@1).
 *
 * Found Dec 8 2026: B-3522 (fix-forward-4ed51f192-1) showed as active "building" in pipeline_status for four days
 * while pipeline_build said not_found, archive said it did not exist and the Active tab was empty. The summary reads
 * the whole builds table; the other readers looked in one named profile. This check fails when that can happen again:
 *
 *   1. the rules, on doctored views (always runs): a row that cannot be opened, a row that cannot be acted on, a
 *      status-table filter that returns a row outside its filter or drops a row tagged 'all', and an activeCount that
 *      differs from the Active tab are each reported. A check that cannot fail proves nothing.
 *   2. the console's readers on a temp builds store with rows tagged default, fresh-dec-4 and 'all': every row
 *      pipeline_status shows is opened by find_build (id and B-number) and by GET pipeline-build, the status table's
 *      project and status filters really filter and keep the 'all' rows, the summary's activeCount, the table's and
 *      the Active tab's are one number for every filter, and archive / unarchive / hold reach every shown row.
 *   3. the commands on the one table (axf-data on a free port) with two build store profiles, default and fresh-dec-4
 *      (active): every build row of the whole table, whichever store profile holds it, is found by findBuild and
 *      reached by `orchestrator.mjs hold | archive | unarchive`, and the change lands on the row where it is stored.
 *
 * "Reached" by hold means done or refused by the hold rule itself (only a queued build is held). Unarchive must work on
 * a row archived from pending or queued; for a row archived from a later status the store's own return rule may refuse
 * it (pipeline-2@1: an archived build returns to the status it was archived from), which is a rule about the row, not
 * a row that was not found. "No build" is never an answer for a row that is in the table.
 *
 *   node framework/spec/check-build-reach.mjs
 * Parts 2 and 3 need python3 with fastapi (3 also uvicorn and cryptography); they are skipped with a note without it.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ORCH = join(ROOT, 'apps/console-web/plugins/build-orchestrator/orchestrator.mjs'); // axf-plugin:build-orchestrator
const ALL = 'all';
const PROFILES = ['default', 'fresh-dec-4'];
let n = 0;
const ok = (cond, name, detail = '') => { if (!cond) { console.error(`✗ ${name}${detail ? `\n  ${detail}` : ''}`); throw new Error(name); } n += 1; };

// ---------------------------------------------------------------------------------------------- 1. the rules
const NO_ROW = /no build|not[ _]found|does not exist|unknown build/i;
const HOLD_RULE = /only a queued build|on hold already/i;
const RETURN_RULE = /did not keep the unarchive/i; // the store's rule on where an archived build may return to
const RETURNS = ['pending', 'queued'];            // archived from these, unarchive must work
const inFilter = (tags, project) => !project || project === ALL || tags.includes(project) || tags.includes(ALL);

/**
 * The findings of one view of a store: [] when every row the summary shows is reachable.
 *   view.seeded   [{ id, status, tags, deleted }]            what the store holds (the truth the readers are held to)
 *   view.active   the statuses that count as active
 *   view.shown    [{ id, number }]                            the rows the summary shows
 *   view.open     { [id]: { byId, byNumber, detail } }        the lookup and build detail, per shown row
 *   view.acts     { [id]: { archive, unarchive, hold } }      each { ok, error } (left out: not tried)
 *   view.filters  [{ project, status, rows: [{ id, status }], tableActive, summaryActive, tabTotal }]
 */
export function findings(view) {
  const out = [];
  const seeded = new Map(view.seeded.map((r) => [r.id, r]));
  for (const row of view.shown) {
    const o = view.open?.[row.id] ?? {};
    if (!o.byId) out.push({ kind: 'cannot-open', id: row.id, why: 'the lookup does not find it by id' });
    if (row.number && !o.byNumber) out.push({ kind: 'cannot-open', id: row.id, why: `the lookup does not find it by number ${row.number}` });
    if (!o.detail) out.push({ kind: 'cannot-open', id: row.id, why: 'build detail does not open it' });
    const a = view.acts?.[row.id];
    if (!a) continue;
    if (a.archive && !a.archive.ok) out.push({ kind: 'cannot-act', id: row.id, why: `archive: ${a.archive.error}` });
    const ruled = a.unarchive && !a.unarchive.ok && RETURN_RULE.test(a.unarchive.error) && !NO_ROW.test(a.unarchive.error) && !RETURNS.includes(seeded.get(row.id)?.status);
    if (a.unarchive && !a.unarchive.ok && !ruled) out.push({ kind: 'cannot-act', id: row.id, why: `unarchive: ${a.unarchive.error}` });
    if (a.hold && !a.hold.ok && (NO_ROW.test(a.hold.error) || !HOLD_RULE.test(a.hold.error))) out.push({ kind: 'cannot-act', id: row.id, why: `hold: ${a.hold.error}` });
  }
  for (const f of view.filters ?? []) {
    const name = `project ${f.project || '(any)'}${f.status ? `, status ${f.status}` : ''}`;
    const got = new Set(f.rows.map((r) => r.id));
    for (const r of f.rows) {
      const s = seeded.get(r.id);
      if (!s || s.deleted) { out.push({ kind: 'filter-leak', id: r.id, why: `${name}: a row the store does not show` }); continue; }
      if (!inFilter(s.tags, f.project)) out.push({ kind: 'filter-leak', id: r.id, why: `${name}: tagged ${s.tags.join(', ')}` });
      if (f.status && r.status !== f.status) out.push({ kind: 'filter-leak', id: r.id, why: `${name}: its status is ${r.status}` });
    }
    const want = view.seeded.filter((s) => !s.deleted && view.active.includes(s.status) && inFilter(s.tags, f.project) && (!f.status || s.status === f.status));
    for (const s of want) if (!got.has(s.id)) out.push({ kind: s.tags.includes(ALL) ? 'filter-drops-all' : 'filter-drop', id: s.id, why: `${name}: missing from the status table` });
    if (!f.status) {
      const counts = { summary: f.summaryActive, table: f.tableActive, 'Active tab': f.tabTotal, store: want.length };
      if (new Set(Object.values(counts)).size !== 1) out.push({ kind: 'active-count', id: '', why: `${name}: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}` });
    }
  }
  return out;
}
const said = (list) => list.map((f) => `${f.kind} ${f.id}: ${f.why}`).join('\n  ');

{
  const seeded = [
    { id: 'd', status: 'building', tags: ['default'] }, { id: 'f', status: 'building', tags: ['fresh-dec-4'] },
    { id: 'a', status: 'building', tags: [ALL] }, { id: 'q', status: 'queued', tags: [ALL] },
  ];
  const good = () => ({
    seeded, active: ['building'], shown: [{ id: 'd', number: 'B-1' }, { id: 'a', number: 'B-3522' }],
    open: { d: { byId: true, byNumber: true, detail: true }, a: { byId: true, byNumber: true, detail: true } },
    acts: { a: { archive: { ok: true }, unarchive: { ok: true }, hold: { ok: false, error: 'a is building: only a queued build can be put on hold' } } },
    filters: [
      { project: 'default', status: '', rows: [{ id: 'd', status: 'building' }, { id: 'a', status: 'building' }, { id: 'q', status: 'queued' }], summaryActive: 2, tableActive: 2, tabTotal: 2 },
      { project: 'default', status: 'building', rows: [{ id: 'd', status: 'building' }, { id: 'a', status: 'building' }] },
    ],
  });
  const kinds = (change) => { const v = good(); change(v); return [...new Set(findings(v).map((f) => f.kind))].sort(); };
  ok(findings(good()).length === 0, 'rules: a store where every shown row is reachable has no findings', said(findings(good())));
  ok(kinds((v) => { v.open.a = { byId: false, byNumber: false, detail: false }; }).join() === 'cannot-open', 'rules: a shown row the lookup and build detail cannot open is reported (B-3522)');
  ok(kinds((v) => { v.open.a.byNumber = false; }).join() === 'cannot-open', 'rules: a shown row not found by its number is reported');
  ok(kinds((v) => { v.acts.a.archive = { ok: false, error: 'no build "a" in default or fresh-dec-4' }; }).join() === 'cannot-act', 'rules: a shown row archive cannot reach is reported');
  ok(kinds((v) => { v.acts.a.unarchive = { ok: false, error: 'a is not in the Archive' }; }).join() === 'cannot-act', 'rules: a shown row unarchive cannot reach is reported');
  ok(kinds((v) => { v.acts.a.hold = { ok: false, error: 'no build "a"' }; }).join() === 'cannot-act', 'rules: hold answering "no build" for a shown row is reported');
  ok(kinds((v) => { v.acts.a.unarchive = { ok: false, error: 'the builds store did not keep the unarchive: a is archived' }; }).join() === '', "rules: the store's return rule on a row archived from building is not a reach finding");
  ok(kinds((v) => { v.shown.push({ id: 'q', number: '' }); v.open.q = v.open.a; v.acts.q = { unarchive: { ok: false, error: 'the builds store did not keep the unarchive: q is archived' } }; }).join() === 'cannot-act', 'rules: unarchive must work on a row archived from queued');
  ok(kinds((v) => { v.filters[0].rows.push({ id: 'f', status: 'building' }); }).join() === 'filter-leak', 'rules: a status-table row outside the project filter is reported');
  ok(kinds((v) => { v.filters[1].rows.push({ id: 'q', status: 'queued' }); }).join() === 'filter-leak', 'rules: a status-table row outside the status filter is reported');
  ok(kinds((v) => { v.filters[1].rows = v.filters[1].rows.filter((r) => r.id !== 'a'); }).join() === 'filter-drops-all', "rules: a status filter that drops the row tagged 'all' is reported");
  ok(kinds((v) => { v.filters[1].rows = []; }).join() === 'filter-drop,filter-drops-all', 'rules: a filter that answers no rows for status building is reported');
  ok(kinds((v) => { v.filters[0].tabTotal = 0; }).join() === 'active-count', 'rules: an activeCount that differs from the Active tab is reported');
  ok(kinds((v) => { v.filters[0].summaryActive = 3; }).join() === 'active-count', 'rules: a summary activeCount that differs from the table is reported');
}

const py = (mods) => { try { execFileSync('python3', ['-c', `import ${mods}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const clean = (dir) => rmSync(dir, { recursive: true, force: true });
const baseEnv = () => { const e = { ...process.env }; for (const k of Object.keys(e)) if (/^AXF_/.test(k)) delete e[k]; return e; };
/** One orchestrator command on one build (named by id or number; `id` is its stored id), as the console and a session run it → { ok, error }. */
function command(env, action, name, id = name) {
  const r = spawnSync('node', [ORCH, action, name, '--why', 'check-build-reach', '--by', 'check', '--json'], { env, encoding: 'utf8', timeout: 120000 });
  let res = null;
  try { res = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* not JSON: the error text below */ }
  if (res?.ok && res.done?.some((x) => x.id === id)) return { ok: true, error: '' };
  return { ok: false, error: String(res?.refused?.[0]?.error || res?.error || r.stderr || r.stdout || `exit ${r.status}`).trim().slice(0, 300) };
}

// ---------------------------------------------------------------------------------------------- 2. the console's readers
const at = (h) => `2026-12-07T${String(h).padStart(2, '0')}:00:00.000Z`;
const step = (done = false) => ({ id: 's1', title: 'one', text: 'do one', model: 'Fable', done });
const READER_ROWS = [
  // the ghost's shape: tagged 'all', building, sent before the build store profile changed
  { id: 'fix-forward-reach-1', number: 'B-3522', title: 'Fix forward: main is red', status: 'building', profiles: [ALL], statusAt: '2026-12-04T10:56:00.000Z', pr: '1094', steps: [step()] },
  { id: 'reach-default-building', number: 'B-3600', title: 'Default building', status: 'building', profiles: ['default'], statusAt: at(10), steps: [step()] },
  { id: 'reach-fresh-building', number: 'B-3601', title: 'Fresh building', status: 'building', profiles: ['fresh-dec-4'], statusAt: at(11), steps: [step()] },
  { id: 'reach-default-ci', number: 'B-3602', title: 'Default CI', status: 'running-ci', profiles: ['default'], statusAt: at(12), steps: [step(true)] },
  { id: 'reach-all-ci', number: 'B-3603', title: 'All CI', status: 'running-ci', profiles: [ALL], statusAt: at(13), steps: [step(true)] },
  { id: 'reach-all-queued', number: 'B-3604', title: 'All queued', status: 'queued', profiles: [ALL], statusAt: at(9), pipeline: { queuedAt: at(9), queuedBy: 'check' }, steps: [step()] },
  { id: 'reach-fresh-split', number: 'B-3605', title: 'Fresh split', status: 'split', profiles: ['fresh-dec-4'], statusAt: at(8), steps: [step()] },
  { id: 'reach-all-pending', number: 'B-3606', title: 'All pending', status: 'pending', profiles: [ALL], statusAt: at(7), steps: [step()] },
  { id: 'reach-default-pending', number: 'B-3607', title: 'Default pending', status: 'pending', profiles: ['default'], statusAt: at(6), steps: [step()] },
  { id: 'reach-all-landed', number: 'B-3500', title: 'All landed', status: 'landed', profiles: [ALL], statusAt: at(1), mergedAt: at(1), steps: [step(true)] },
  { id: 'reach-gone', number: 'B-3400', title: 'Deleted', status: 'building', profiles: ['default'], deleted: true, deletedAt: at(2), statusAt: at(2), steps: [step()] },
];
const READER_PY = String.raw`
import json, os, sys
from importlib import import_module
from pathlib import Path
root = Path(sys.argv[1])
plugin = root / "apps/console-web/plugins/build-orchestrator"  # axf-plugin:build-orchestrator
sys.path.insert(0, str(root / "apps/console-web/server"))
sys.path.insert(0, str(plugin.parent))
import build_lookup as BL
import mcp_server
srv = import_module(plugin.name + ".server")
sys.path.insert(0, str(plugin / "server"))
import pipeline_api

def fresh():
    srv.readcache.invalidate("build-orchestrator:table:")
    srv.readcache.invalidate("build-lookup:active:")
    srv.readcache.invalidate("build-orchestrator:pipeline")

def line(r):
    return {"id": str(r.get("id") or ""), "number": str(r.get("number") or ""), "status": str(r.get("status") or "")}

route = next(r for r in pipeline_api.router_for().routes if getattr(r, "path", "") == "/pipeline-build/{build}")
def detail(key):
    try:
        out = route.endpoint(key)
        return bool(out.get("ok")) and bool(out.get("build"))
    except Exception:
        return False

shown, filters = {}, []
statuses = sorted(BL.page(None, None, 0, 0).get("counts") or {})
for project in ["", *json.loads(sys.argv[2])]:
    fresh()
    s = mcp_server.pipeline_status_summary(status=",".join(statuses), project=project, limit=100)
    for r in [s.get("active"), *(s.get("alsoActive") or []), *((s.get("queue") or {}).get("head") or []), *(s.get("rows") or [])]:
        if r and r.get("id"):
            shown[str(r["id"])] = line(r)
    table = srv.status_table(project=project, limit=200)
    tab = srv.pipeline_tab("active", project=project, limit=200)
    filters.append({"project": project, "status": "", "rows": [line(r) for r in table.get("rows") or []], "profile": table.get("profile"),
                    "summaryActive": s.get("activeCount"), "tableActive": table.get("activeCount"), "tabTotal": tab.get("total"), "tabActive": tab.get("activeCount")})
    for status in ("building", "running-ci"):
        fresh()
        t = srv.status_table(project=project, status=status, limit=200)
        filters.append({"project": project, "status": status, "rows": [line(r) for r in t.get("rows") or []], "profile": t.get("profile")})
for key, row in shown.items():
    full = BL.find_build(key, deleted=False) or {}
    row["number"] = row["number"] or str(full.get("number") or "")
opened = {}
for key, row in shown.items():
    by_id = BL.find_build(key, deleted=False)
    by_no = BL.find_build(row["number"], deleted=False) if row["number"] else None
    opened[key] = {"byId": bool(by_id) and by_id.get("id") == key, "byNumber": bool(by_no) and by_no.get("id") == key,
                   "detail": detail(key) and (not row["number"] or detail(row["number"])), "resolved": srv._resolved_id(row["number"] or key)}
print("\n" + json.dumps({"active": list(BL.ACTIVE), "shown": list(shown.values()), "open": opened, "filters": filters,
                         "missing": bool(BL.find_build("reach-no-such-build") or BL.find_build("B-999999"))}))
`;

if (!py('fastapi')) console.log('build-reach: the console readers part is skipped (python3 with fastapi is needed)');
else {
  const dir = mkdtempSync(join(tmpdir(), 'build-reach-readers-'));
  try {
    const file = join(dir, 'store.json');
    writeFileSync(file, JSON.stringify({ $axf: 'builds@1', rev: 5, builds: READER_ROWS }));
    const env = { ...baseEnv(), AXF_BUILDS_STORE: file, AXF_DATA_DIR: 'off', AXF_DATA_URL: 'off', AXF_STATE: join(dir, 'state.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_ACTOR: 'check' };
    const r = spawnSync('python3', ['-c', READER_PY, ROOT, JSON.stringify(PROFILES)], { env, encoding: 'utf8', timeout: 300000, maxBuffer: 1 << 26 });
    ok(r.status === 0, 'readers: the console readers answer on the temp store', (r.stderr || '').trim().split('\n').slice(-12).join('\n  '));
    const view = { ...JSON.parse(r.stdout.trim().split('\n').pop()), seeded: READER_ROWS.map((b) => ({ id: b.id, status: b.status, tags: b.profiles, deleted: !!b.deleted })) };
    const ids = view.shown.map((x) => x.id).sort();
    const live = READER_ROWS.filter((b) => !b.deleted);
    ok(live.every((b) => ids.includes(b.id)) && !ids.includes('reach-gone'), 'readers: pipeline_status shows every row of the whole table, whatever its tag, and no deleted one', ids.join(', '));
    ok(view.missing === false, 'readers: an id or number no row has is still not found');
    ok(view.filters.every((f) => !f.project || f.profile === f.project), 'readers: the status table answers for the project asked, not profile all', JSON.stringify(view.filters.map((f) => [f.project, f.profile])));
    ok(view.filters.filter((f) => f.status === 'building').every((f) => f.rows.length > 0), 'readers: status building returns rows for every project filter');
    ok(view.filters.filter((f) => !f.status).every((f) => f.tabActive === f.tabTotal), "readers: the Active tab's activeCount is its own row count");
    ok(view.shown.every((x) => view.open[x.id]?.resolved === x.id), 'readers: a command asked by number is handed the stored id', JSON.stringify(view.open));
    const before = findings(view);
    ok(before.length === 0, 'readers: every shown row opens, the filters filter and keep the rows tagged all, activeCount is one number', said(before));

    // archive / unarchive / hold on every row the summary shows, by the command the console runs
    view.acts = {};
    for (const row of view.shown) {
      const b = READER_ROWS.find((x) => x.id === row.id);
      const hold = command(env, 'hold', row.id);
      const archive = b.status === 'archived' ? null : command(env, 'archive', row.id);
      const archived = JSON.parse(readFileSync(file, 'utf8')).builds.find((x) => x.id === row.id)?.status;
      const unarchive = command(env, 'unarchive', row.id);
      view.acts[row.id] = { hold, ...(archive ? { archive } : {}), unarchive };
      ok(!archive || !archive.ok || archived === 'archived', `readers: archive of ${row.id} is kept by the store`, `status ${archived}`);
      ok(b.status !== 'queued' || hold.ok, `readers: hold works on the queued row ${row.id}`, hold.error);
    }
    const after = findings({ ...view, filters: [] });
    ok(after.length === 0, 'readers: archive, unarchive and hold reach every row the summary shows', said(after));
    const end = JSON.parse(readFileSync(file, 'utf8')).builds;
    ok(end.length === READER_ROWS.length && READER_ROWS.every((b) => end.some((x) => x.id === b.id && JSON.stringify(x.profiles) === JSON.stringify(b.profiles))), 'readers: no row was lost, copied or retagged by the commands');
  } finally { clean(dir); }
}

// ---------------------------------------------------------------------------------------------- 3. the commands on the one table
if (!py('fastapi, uvicorn, cryptography')) console.log('build-reach: the one-table part is skipped (python3 with fastapi, uvicorn and cryptography is needed)');
else {
  const dir = mkdtempSync(join(tmpdir(), 'build-reach-table-'));
  const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  writeFileSync(join(dir, 'tokens.json'), JSON.stringify({ tokens: [{ id: 'o', sub: 'svc:orchestrator', sha256: createHash('sha256').update('tok').digest('hex'), grants: { '*': ['admin'] } }] }));
  const srv = spawn('python3', ['-m', 'uvicorn', 'main:app', '--port', String(port), '--log-level', 'warning'], { cwd: join(ROOT, 'services/axf-data'), env: { ...process.env, AXF_DATA_DIR: join(dir, 'axf-data'), AXF_DATA_TOKENS_FILE: join(dir, 'tokens.json'), AXF_DATA_DSN: '' }, stdio: ['ignore', 'inherit', 'inherit'] });
  const url = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${url}/v1/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
    const treeDir = join(dir, 'plan-tree');
    for (const k of Object.keys(process.env)) if (/^AXF_/.test(k)) delete process.env[k];
    Object.assign(process.env, {
      AXF_ROOT: dir, AXF_STATE: join(dir, '.axf-console/state.json'), AXF_BUILDS_STORE: join(dir, '_claude/builds/store.json'),
      AXF_DATA_URL: url, AXF_DATA_TOKEN: 'tok', AXF_BUILDS_LIVE: '0', AXF_BUILD_PROFILE: ALL, AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0',
      AXF_PLAN_TREE_DIR: treeDir, AXF_PLAN_TREE_TABLE: '1', AXF_PLAN_BUILDS_TTL: '0', AXF_BUILD_ITEMS_CACHE: join(dir, 'cache'), AXF_ACTOR: 'check',
    });
    mkdirSync(join(dir, '_claude/builds'), { recursive: true }); mkdirSync(treeDir, { recursive: true });
    const H = { authorization: 'Bearer tok', connection: 'close' };
    const ask = async (u) => { try { return await fetch(u, { headers: H }); } catch { return fetch(u, { headers: H }); } };
    /** The whole table read straight from axf-data, not through the lookup: [{ key, profile, build }] of every store profile. */
    const wholeTable = async () => {
      const keys = (await (await ask(`${url}/v1/builds?prefix=${encodeURIComponent('items/')}`)).json()).items.map((i) => i.path).filter((p) => /^items\/[^/_][^/]*\/b-[^/]+\.json$/.test(p));
      const rows = [];
      for (const key of keys.sort()) { const r = await ask(`${url}/v1/builds/${key}`); if (r.status === 200) { const d = await r.json(); if (d?.build?.id) rows.push({ key, profile: d.profile, build: d.build }); } }
      return rows;
    };
    const io = await import('../cli/builds-store.mjs');
    const items = await import('../cli/build-items.mjs');
    const files = await import('../core/data-files.mjs');
    const { runTable } = await import('../cli/data-mode.mjs');
    const profiles = await import('../cli/profiles.mjs');
    const add = (id, status, tag, extra = {}) => io.withStore((s) => { s.builds.push({ id, title: `Build ${id}`, status, profiles: [tag], steps: [step()], notes: [], ...extra }); return s; }, { by: 'check', action: 'add' });

    // store profile default: the profile that was active when the ghost was sent. Build numbers start again in each
    // store profile, so the old rows carry numbers the new profile has not reached (as B-3522 does live)
    add('ghost-all-building', 'building', ALL, { number: 'B-3522', pr: '1094' });
    add('old-all-queued', 'queued', ALL, { number: 'B-3523', pipeline: { queuedAt: at(9), queuedBy: 'check' } });
    add('old-all-split', 'split', ALL, { number: 'B-3524' });
    add('old-all-pending', 'pending', ALL, { number: 'B-3525' });
    const table = (cmd) => runTable({ cmd, tree: join(treeDir, 'tree.json'), store: files.remoteStore() });
    const sh = await table('shadow');
    const cut = sh.ok ? await table('cutover') : sh;
    ok(sh.ok === true && sh.profile === 'default' && cut.ok === true && io.tableOn() === true, 'table: the builds store is cut over to the one table, store profile default', String(sh.reason || cut.reason || ''));
    // store profile fresh-dec-4: active now
    const made = items.createProfile({ name: 'fresh-dec-4', by: 'check' });
    ok(made.id === 'fresh-dec-4', 'table: the second build store profile is fresh-dec-4', made.id);
    ok(profiles.storeAct({ action: 'switch', id: 'fresh-dec-4', by: 'check' }).active === 'fresh-dec-4', 'table: fresh-dec-4 is the active build store profile');
    add('new-all-building', 'building', ALL);
    add('new-all-queued', 'queued', ALL, { pipeline: { queuedAt: at(10), queuedBy: 'check' } });
    add('new-all-pending', 'pending', ALL);

    const start = await wholeTable();
    const homes = Object.fromEntries(start.map((r) => [r.build.id, r.profile]));
    ok(start.length === 7 && homes['ghost-all-building'] === 'default' && homes['new-all-building'] === 'fresh-dec-4', 'table: seven build rows, four kept in default and three in fresh-dec-4', JSON.stringify(homes));
    const here = io.loadStore().builds.map((b) => b.id);
    ok(!here.includes('ghost-all-building') && here.includes('new-all-building'), 'table: a read of the active profile alone does not see the rows kept in default (the fault being guarded)', here.join(', '));

    // every row of the whole table is found, by id and by number, whichever store profile holds it
    const view = { seeded: start.map((r) => ({ id: r.build.id, status: r.build.status, tags: r.build.profiles ?? [], deleted: !!r.build.deleted })), active: [], shown: [], open: {}, acts: {}, filters: [] };
    for (const r of start) {
      const b = r.build;
      const byId = io.findBuild(b.id, { fresh: true });
      const byNumber = b.number ? io.findBuild(b.number, { fresh: true }) : null;
      view.shown.push({ id: b.id, number: b.number || '' });
      view.open[b.id] = { byId: byId?.id === b.id && byId.storeProfile === r.profile, byNumber: byNumber?.id === b.id, detail: io.loadBuild(b.id)?.id === b.id };
    }
    ok(io.findBuild('no-such-build') === null && io.findBuild('B-999999') === null, 'table: an id or number no row has is still not found');
    ok(findings(view).length === 0, 'table: findBuild opens every row of the whole table by id and by number', said(findings(view)));

    // hold, archive and unarchive by the CLI, in a process of its own (the active profile is fresh-dec-4)
    const env = { ...process.env };
    for (const r of start) {
      const id = r.build.id;
      const key = (r.build.number && r.build.status === 'building') ? r.build.number : id; // the ghost is asked for by its number
      const hold = command(env, 'hold', id);
      const archive = command(env, 'archive', key, id);
      const mid = (await wholeTable()).filter((x) => x.build.id === id);
      const unarchive = command(env, 'unarchive', id);
      view.acts[id] = { hold, archive, unarchive };
      ok(r.build.status !== 'queued' || hold.ok, `table: hold works on the queued row ${id} kept in ${r.profile}`, hold.error);
      ok(mid.length === 1 && mid[0].profile === r.profile && mid[0].build.status === 'archived', `table: archive of ${id} lands on its own row in ${r.profile}, nothing copied`, JSON.stringify(mid.map((x) => [x.key, x.build.status])));
    }
    ok(findings(view).length === 0, 'table: hold, archive and unarchive reach every row of the whole table', said(findings(view)));
    const end = await wholeTable();
    const was = Object.fromEntries(start.map((r) => [r.build.id, r.build.status]));
    ok(end.length === start.length && end.every((r) => homes[r.build.id] === r.profile && JSON.stringify(r.build.profiles) === JSON.stringify([ALL])), 'table: every row is still in the store profile it was kept in, with its tag', JSON.stringify(end.map((r) => [r.key, r.build.status])));
    ok(end.filter((r) => RETURNS.includes(was[r.build.id])).every((r) => r.build.status === 'pending'), 'table: a row archived from pending or queued is back out of the Archive, whichever store profile holds it', JSON.stringify(end.map((r) => [r.key, r.build.status])));
    ok(items.activeProfile() === 'fresh-dec-4', 'table: the active build store profile was not switched by a command');
  } finally { srv.kill(); clean(dir); }
}

console.log(`build-reach: ${n} checks passed`);
