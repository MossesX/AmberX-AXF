#!/usr/bin/env node
/**
 * build-reach-live: the live check of build archive-build-detail-reach-rows-tagged, run on the VPS after deploy.
 *
 * Found Dec 8 2026: B-3522 (fix-forward-4ed51f192-1) showed as active "building" in pipeline_status for four days
 * while pipeline_build said not_found, archive said it did not exist and the Active tab was empty. This asks the
 * running console and the deployed commands, and fails when any of these is not true:
 *
 *   1. pipeline_status shows no B-3522 (not active, not in the queue head, not among the building rows)
 *   2. pipeline_build opens every row the summary shows
 *   3. activeCount of the summary equals the Active tab's row count and the status table's activeCount
 *   4. a test row tagged 'all' is opened by pipeline_build, then archived, unarchived and archived again by
 *      `orchestrator.mjs archive | unarchive` (the last archive is the clean-up: the row stays in the Archive)
 *
 *   node deploy/verify/build-reach-live.mjs              all four
 *   … --read-only                                        1 to 3 only: nothing is written, no build ID is asked for
 *   … --json                                             the result as JSON
 *   … --url <console base> --ghost <id> --ghost-number <B-n>
 *
 * The console is AXF_CONSOLE_URL with AXF_TOKEN, else DOMAIN and AXF_TOKEN of the console's env file
 * (<AXF_CONSOLE_ROOT or /opt/axf>/.axf-console/env). The token is sent as a Bearer header and never printed.
 * The test row's ID is asked of framework/cli/build-id.mjs (the one maker, build-id@1); this file makes no ID. That
 * call files a plan in Plan Studio under "Checks" with the same title; the row and the plan say what they are.
 * Exit 0 when every check passed, 1 when one failed, 2 when the console could not be asked at all.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ORCH = join(ROOT, 'apps/console-web/plugins/build-orchestrator/orchestrator.mjs'); // axf-plugin:build-orchestrator
const BUILD_ID = join(ROOT, 'framework/cli/build-id.mjs');
const PLUGIN = '/api/plugins/build-orchestrator'; // axf-plugin:build-orchestrator
const BUILD = 'archive-build-detail-reach-rows-tagged';
const argv = process.argv.slice(2);
const flag = (k) => argv.includes(k);
const opt = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const str = (v, n = 300) => String(v ?? '').slice(0, n);

/** Where the console is and its token: the environment, else the console's own env file. */
export function consoleTarget(env = process.env) {
  const file = {};
  try {
    for (const line of readFileSync(join(env.AXF_CONSOLE_ROOT || '/opt/axf', '.axf-console', 'env'), 'utf8').split('\n')) {
      const m = line.match(/^([A-Z_]+)=(.*)$/); if (m) file[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  } catch { /* no env file: only the environment */ }
  const base = str(opt('--url') || env.AXF_CONSOLE_URL || (file.DOMAIN ? `https://${file.DOMAIN}` : '')).replace(/\/+$/, '');
  return { base, token: str(env.AXF_TOKEN || file.AXF_TOKEN, 400) };
}

/** Does this summary row name the ghost? */
export const isGhost = (row, ghost) => !!row && (row.id === ghost.id || str(row.number).toUpperCase() === ghost.number.toUpperCase());
/** Every row a pipeline-status-summary@1 answer shows, once each. */
export function shownRows(...summaries) {
  const seen = new Map();
  for (const s of summaries) for (const r of [s?.active, ...(s?.alsoActive ?? []), ...(s?.queue?.head ?? []), ...(s?.rows ?? [])]) if (r?.id && !seen.has(r.id)) seen.set(r.id, r);
  return [...seen.values()];
}

async function main() {
  const ghost = { id: opt('--ghost', 'fix-forward-4ed51f192-1'), number: opt('--ghost-number', 'B-3522') };
  const target = consoleTarget();
  const checks = [];
  const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail: str(detail, 600) }); if (!flag('--json')) console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? `\n    ${str(detail, 600)}` : ''}`); return !!ok; };
  const finish = (code, extra = {}) => {
    const failed = checks.filter((c) => !c.ok);
    const out = { ok: code === 0, build: BUILD, at: new Date().toISOString(), console: target.base, readOnly: flag('--read-only'), passed: checks.length - failed.length, failed: failed.length, checks, ...extra };
    if (flag('--json')) console.log(JSON.stringify(out, null, 1));
    else console.log(code === 0 ? `build-reach-live: ${checks.length} checks passed` : code === 2 ? `build-reach-live: could not ask the console: ${extra.error}` : `build-reach-live: ${failed.length} of ${checks.length} checks failed`);
    process.exitCode = code;
  };
  if (!/^https?:\/\//.test(target.base)) return finish(2, { error: 'no console address (AXF_CONSOLE_URL, or DOMAIN in the console env file)' });
  const get = async (path) => {
    const r = await fetch(`${target.base}${path}`, { redirect: 'error', headers: { 'User-Agent': 'axf-build-reach-live', ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) }, signal: AbortSignal.timeout(60000) });
    let json = null; try { json = await r.json(); } catch { /* not JSON */ }
    return { status: r.status, json };
  };

  // 1. the summary shows no ghost
  let summary; let building;
  try { summary = await get('/api/pipeline-status'); building = await get('/api/pipeline-status?status=building&limit=200'); }
  catch (e) { return finish(2, { error: str(e?.message || e) }); }
  if (summary.status !== 200 || !summary.json) return finish(2, { error: `GET /api/pipeline-status answered ${summary.status}` });
  const shown = shownRows(summary.json, building.json);
  const ghosts = shown.filter((r) => isGhost(r, ghost));
  check(`pipeline_status shows no ${ghost.number} (${ghost.id})`, ghosts.length === 0, ghosts.map((r) => `${r.number || ''} ${r.id} is ${r.status}`).join('; '));

  // 2. every row the summary shows opens
  const shut = [];
  for (const r of shown) { const d = await get(`${PLUGIN}/pipeline-build/${encodeURIComponent(r.id)}`); if (d.status !== 200 || !d.json?.ok) shut.push(`${r.number || ''} ${r.id} (${r.status}): ${d.status} ${str(d.json?.detail, 120)}`); }
  check(`pipeline_build opens every row the summary shows (${shown.length})`, shut.length === 0, shut.join('; '));

  // 3. one number for the active builds
  const tab = await get(`${PLUGIN}/pipeline/tab/active?limit=200`);
  const table = await get(`${PLUGIN}/table?limit=1`);
  const counts = { summary: summary.json.activeCount, 'Active tab': tab.json?.total, 'Active tab rows': tab.json?.total > 200 ? tab.json?.total : tab.json?.rows?.length, 'status table': table.json?.activeCount };
  check('activeCount of the summary equals the Active tab and the status table', tab.status === 200 && new Set(Object.values(counts)).size === 1, Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', '));

  // 4. a test row tagged 'all': opened, archived, unarchived, archived again (the clean-up)
  let testRow = null;
  if (!flag('--read-only')) {
    const node = (file, args) => { const r = spawnSync(process.execPath, [file, ...args, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 180000 }); let j = null; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { try { j = JSON.parse(r.stdout); } catch { /* not JSON */ } } return { j, text: str(r.stderr || r.stdout, 400).trim() }; };
    const title = `Build reach live check ${new Date().toISOString().slice(0, 16).replace('T', ' ')} (test row, stays archived)`;
    const made = node(BUILD_ID, ['create', title, '--via', 'cli', '--by', 'build-reach-live', '--under', 'Checks']);
    const id = made.j?.id;
    if (check('build-id.mjs gave the test row its ID', !!id, made.j?.error || made.text)) {
      testRow = id;
      const BS = await import('../../framework/cli/builds-store.mjs');
      const now = new Date().toISOString();
      const read = () => BS.findBuild(id, { fresh: true });
      try {
        BS.withStore((s) => {
          if (!s.builds.some((b) => b.id === id)) s.builds.push({ id, title, status: 'pending', profiles: ['all'], createdAt: now, updatedAt: now, steps: [], notes: [{ text: `Test row of deploy/verify/build-reach-live.mjs (build ${BUILD}): tagged 'all' to prove build detail and archive reach such a row. It is archived by the check and can be deleted.`, at: now }] });
          return s;
        }, { by: 'build-reach-live', action: 'add', note: id });
        const row = read();
        check("the test row is in the builds table, tagged 'all'", row?.id === id && (row.build?.profiles ?? []).includes('all'), JSON.stringify(row?.tags ?? null));
        const d = await get(`${PLUGIN}/pipeline-build/${encodeURIComponent(id)}`);
        check("pipeline_build opens the row tagged 'all'", d.status === 200 && d.json?.ok === true, `${d.status} ${str(d.json?.detail, 200)}`);
        const act = (action, why) => { const r = node(ORCH, [action, id, '--why', why, '--by', 'build-reach-live']); return { ok: r.j?.ok === true && r.j.done?.some((x) => x.id === id), error: str(r.j?.refused?.[0]?.error || r.j?.error || r.text) }; };
        const a1 = act('archive', 'build-reach-live: archive must reach a row tagged all');
        check("archive works on the row tagged 'all'", a1.ok && read()?.build?.status === 'archived', a1.error || `status ${read()?.build?.status}`);
        const u = act('unarchive', 'build-reach-live: unarchive must reach a row tagged all');
        check("unarchive works on the row tagged 'all'", u.ok && read()?.build?.status === 'pending', u.error || `status ${read()?.build?.status}`);
      } finally {
        // the clean-up, whatever happened above: the test row ends in the Archive
        if (read() && read().build?.status !== 'archived') node(ORCH, ['archive', id, '--why', 'build-reach-live: test row cleaned up', '--by', 'build-reach-live']);
        check('the test row is cleaned up: it ends in the Archive', read()?.build?.status === 'archived', `status ${read()?.build?.status ?? 'no row'}`);
      }
    }
  }
  finish(checks.every((c) => c.ok) ? 0 : 1, { shown: shown.length, activeCount: summary.json.activeCount, ...(testRow ? { testRow } : {}) });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(`build-reach-live: ${e?.stack || e}`); process.exitCode = 2; });
