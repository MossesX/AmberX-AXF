/**
 * Host worker: systems check runner (host-service systems-check). Each pass refreshes the host report
 * (console-doctor.sh --report → .axf-console/host-check.json, which the console's systems check already reads) and
 * measures what only the host can see: disk use of / and the data folder, Docker space, the checkout's git state.
 * Those land in <dataDir>/checks.json as health@1 items (host-disk, host-docker-space, host-git, host-code) that the
 * console's systems check shows. host-code is which commit each host daemon started on against the checkout's HEAD
 * (deploy/host-services/code-refresh.mjs): a daemon whose own files changed since it started is flagged, and the pass
 * that finds one starts the refresh that restarts it (fix it yourself), so the flag only stays when that did not work.
 * `fix` runs one Auto fix from the manifest's list (confirm). Shadow: measure, never fix.
 */
import { statfsSync } from 'node:fs';

const task = (ctx, name, timeoutMs = 300000) => ctx.sudo([`${ctx.root}/deploy/host-services/bin/axf-task`, name], { timeoutMs });
const FIX_TASK = { 'host-code': 'code-refresh', 'host-report': 'doctor-report', 'host-docker': 'console-install', 'host-update-cron': 'console-install', 'host-anthropic-keyfile': 'keyfile-perms', 'host-claude-pick': 'claude-pick-install' };

function diskItem(path, label, s) {
  try {
    const f = statfsSync(path);
    const pct = Math.round((1 - f.bavail / f.blocks) * 100);
    const free = Math.round((f.bavail * f.bsize) / 1e9);
    const status = pct >= s.diskErrorPct ? 'error' : pct >= s.diskWarnPct ? 'warn' : 'ok';
    return { id: `host-disk${label ? `-${label}` : ''}`, status, title: `Disk ${path}`, message: `${pct}% used, ${free} GB free`, fix: status === 'ok' ? null : { service: 'maintenance', action: 'clear-docker-cache' } };
  } catch (e) { return { id: `host-disk${label ? `-${label}` : ''}`, status: 'warn', title: `Disk ${path}`, message: `cannot read: ${e.message}` }; }
}

/**
 * The host-code item from a host-code@1 status (code-refresh.mjs status). `since` = the stale ids of the last pass:
 * a daemon stale for the first time is being restarted by this pass (warn only when it was already stale last time).
 */
export function codeItem(st, since = []) {
  const fix = { service: 'systems-check', action: 'fix', args: { check: 'host-code' } };
  if (!st || !Array.isArray(st.services)) return { id: 'host-code', status: 'warn', title: 'Host services code', message: 'cannot tell which commit the host services run (code-refresh.mjs status gave no answer)', stale: [] };
  const run = st.services.filter((s) => s.active);
  const stale = run.filter((s) => s.stale);
  const head = String(st.head || '').slice(0, 9);
  if (!stale.length) return { id: 'host-code', status: 'ok', title: 'Host services code', message: `${run.length} host service(s) run current code (HEAD ${head}): ${run.map((s) => `${s.id} ${String(s.commit || '').slice(0, 9)}`).join(', ')}`, stale: [] };
  const stuck = stale.filter((s) => since.includes(s.id));
  const say = (s) => `${s.id} runs ${String(s.commit || '').slice(0, 9) || 'an unknown commit'}${s.startedAt ? ` loaded ${s.startedAt}` : ''}: ${s.why}${s.changed?.length ? ` (${s.changed.slice(0, 3).join(', ')}${s.changedCount > 3 ? ` +${s.changedCount - 3}` : ''})` : ''}`;
  return {
    id: 'host-code', status: stuck.length ? 'warn' : 'ok', title: 'Host services code', stale: stale.map((s) => s.id),
    message: stuck.length
      ? `${stuck.length} host service(s) still run old code after a restart was tried (HEAD ${head}): ${stuck.map(say).join('; ')}. What is on main for them is not running.`
      : `${stale.length} host service(s) on old code, being restarted now (HEAD ${head}): ${stale.map(say).join('; ')}`,
    fix: stuck.length ? fix : null,
  };
}

export async function measure(ctx) {
  const items = [diskItem('/', '', ctx.settings)];
  // the service's own folder is bound from the shared data folder, so it measures that disk
  if (ctx.dataDir) items.push(diskItem(ctx.dataDir, 'data', ctx.settings));
  const df = await ctx.sudo(['/usr/bin/docker', 'system', 'df'], { timeoutMs: 60000 }).catch((e) => ({ ok: false, stderr: e.message, stdout: '' }));
  const reclaim = (df.stdout.match(/Build Cache.*?(\d+(?:\.\d+)?[kMGT]?B)\s*\(?\d*%?\)?\s*$/m) || [])[1] || '';
  items.push({ id: 'host-docker-space', status: df.ok ? 'ok' : 'warn', title: 'Docker space', message: df.ok ? df.stdout.trim().split('\n').slice(1).map((l) => l.replace(/\s{2,}/g, ' ')).join('; ').slice(0, 400) : `docker system df: ${(df.stderr || '').trim().slice(0, 200)}`, ...(reclaim ? { reclaimable: reclaim } : {}) });
  const g = await task(ctx, 'git-status', 60000);
  const lines = g.stdout.trim().split('\n').filter(Boolean);
  const head = lines[0] || '';
  const dirty = lines.slice(1).filter((l) => !/^\?\? /.test(l)).length;
  const behind = Number((head.match(/behind (\d+)/) || [])[1] || 0);
  items.push({ id: 'host-git', status: !g.ok ? 'error' : dirty ? 'warn' : 'ok', title: 'Checkout /opt/axf', message: !g.ok ? `git status failed: ${g.stderr.trim().slice(0, 200)}` : `${head.replace(/^## /, '')}${dirty ? `, ${dirty} changed file(s)` : ', clean'}${behind ? `, ${behind} behind` : ''}` });
  // which commit each host daemon runs against HEAD; a stale one is restarted by the refresh this pass starts
  const cs = await task(ctx, 'code-status', 60000).catch((e) => ({ ok: false, stdout: '', stderr: e.message }));
  let st = null; try { st = cs.ok ? JSON.parse(cs.stdout.trim().split('\n').pop()) : null; } catch { st = null; }
  const before = (ctx.readJson(`${ctx.dataDir}/checks.json`, null)?.items || []).find((i) => i.id === 'host-code')?.stale || [];
  const code = codeItem(st, before);
  if (code.stale.length && !ctx.dryRun) await task(ctx, 'code-refresh', 60000).catch(() => null);
  items.push(code);
  return items;
}

export const intervalSec = 300;

export async function tick(ctx) {
  const items = await measure(ctx);
  let report = 'skipped (dry run)';
  if (!ctx.dryRun) { const r = await task(ctx, 'doctor-report', 180000); report = r.ok ? 'host report refreshed' : `host report failed: ${(r.stderr || r.error).trim().slice(0, 200)}`; }
  ctx.writeJson(`${ctx.dataDir}/checks.json`, { $axf: 'host-checks@1', at: new Date().toISOString(), items, report });
  const bad = items.filter((i) => i.status !== 'ok');
  return { result: 'ok', message: `${items.length} host checks, ${bad.length} not ok${bad.length ? ` (${bad.map((b) => b.id).join(', ')})` : ''}; ${report}`, effects: ['measure', ...(ctx.dryRun ? [] : ['doctor-report'])] };
}

export function health(ctx) {
  const c = ctx.readJson(`${ctx.dataDir}/checks.json`, null);
  const err = (c?.items || []).filter((i) => i.status === 'error');
  return { ok: true, message: c ? `${(c.items || []).length} checks at ${c.at}${err.length ? `, ${err.length} error` : ''}` : 'no checks yet' };
}

export const actions = {
  'run-checks': async (_a, ctx) => { const r = await tick(ctx); return { ...r, checks: ctx.readJson(`${ctx.dataDir}/checks.json`, null) }; },
  checks: async (_a, ctx) => ctx.readJson(`${ctx.dataDir}/checks.json`, null),
  fix: async (a, ctx) => {
    const t = FIX_TASK[a.check];
    if (!t) throw new Error(`no host fix for ${a.check}`);
    if (ctx.dryRun) return { ok: true, dryRun: true, task: t };
    const r = await task(ctx, t, 900000);
    if (t !== 'doctor-report') await task(ctx, 'doctor-report', 180000);
    return { ok: r.ok, code: r.code, output: `${r.stdout}${r.stderr}`.trim().split('\n').slice(-30).join('\n') };
  },
};
