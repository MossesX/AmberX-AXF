/**
 * checks: the Pipeline Autofixer's standing checks (autofix-checks@1, Pipeline 2.0), run inside the watchdog's tick
 * (watchdog.mjs, every 2 minutes): the same loop, no second timer.
 *
 * Brett, Dec 4 2026: "Make the VPS fix the pipeline. Make it do everything." Three things went unseen on Dec 3-4 until
 * somebody looked; each is now a check with its last result on record:
 *
 *   lander-pr-stalled         a lander PR (head lander/*) that GitHub calls mergeable and clean, open for more than
 *                             STALL_MIN (15) minutes since it was first seen that way on its current head
 *   build-active-after-merge  a build still queued or running although its PR and every step and fix PR it names are
 *                             merged, the last one more than MERGED_GRACE_MIN (15) minutes ago
 *   post-landing-deploy       every publish workflow (a .github/workflows file that pushes a built site to a branch of
 *                             its own: deploy.yml → site, xgallery-mockup.yml → xgallery-mockup-site): its newest run
 *                             on main is green, the site branch holds that run's build, and the site (deploy-log@1
 *                             TARGETS url) answers over HTTPS. A red publish run gets a fix build at once: its id from
 *                             the build ID maker (framework/cli/build-id.mjs requestBuildIdSync), filed and queued
 *                             through the normal launcher (pipeline.mjs request --queue). One fix build per red
 *                             streak of a target; the target going green ends the streak.
 *
 * Stop means stop: the pipeline's stop state (deploy/watchdog/stop.mjs pipelineStop: the dispatcher or the lander
 * switched off or paused) is read first, then main's hold (framework/cli/main-hold.mjs blocksBuilding). While either
 * is on the checks still look and record, but nothing is created or started: the fix build waits for the next tick
 * after the stop ends. A stop state that cannot be read counts as stopped.
 *
 * Record: one document, `checks.json` in the autofixer plugin's data folder (the watchdog passes the folder it already
 * resolves; framework/core/data-files.mjs pluginData, so
 * data-store@1 by its namespace's mode): { $axf, at, stop, hold, checks: { <id>: result }, memory }.
 *   result = { id, label, state: pass | fail | pending | error, at, why, items: [...], actions: [...] }
 * Read it with `node deploy/pipeline-autofixer/watchdog.mjs checks --json`; run them now with `checks run`.
 *
 * Environment: AXF_AUTOFIX_CHECKS (off = the tick runs none), AXF_AUTOFIX_CHECKS_EVERY_MIN (4: the tick runs them at
 * most this often), AXF_AUTOFIX_STALL_MIN (15), AXF_AUTOFIX_MERGED_GRACE_MIN (15), AXF_LAND_REPO_SLUG (owner/repo;
 * default MossesX/AmberX-AXF), GITHUB_API_URL (a fake in tests), AXF_AUTOFIX_STOP_FILE (a JSON answer
 * { stopped, why } instead of reading the stop state: tests), AXF_AUTOFIX_HOLD_FILE (the same for main's hold).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
export const SCHEMA = 'autofix-checks@1';
export const FILE = 'checks.json';
export const STALL_MIN = 15;
export const MERGED_GRACE_MIN = 15;
export const EVERY_MIN = 4;
export const CHECKS = Object.freeze([
  { id: 'lander-pr-stalled', label: 'Lander PRs mergeable but not merged' },
  { id: 'build-active-after-merge', label: 'Builds still active after their PRs merged' },
  { id: 'post-landing-deploy', label: 'Post-landing deploys (publish run, site branch, HTTPS)' },
]);
/** Statuses of a build that is still queued or being worked on (builds-store.mjs SUMMARY_RUNNING plus queued). */
export const ACTIVE = Object.freeze(['queued', 'running', 'fixing', 'landing', 'splitting', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building', 'build-complete', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main']);
const RED = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);
const IGNORED = new Set(['cancelled', 'skipped', 'neutral', 'stale']);

const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const ms = (t) => { const n = Date.parse(t || ''); return Number.isNaN(n) ? 0 : n; };
const iso = (t) => new Date(t).toISOString();
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const mins = (a, b) => Math.floor((a - b) / 60000);
const labelOf = (id) => CHECKS.find((c) => c.id === id)?.label || id;
const result = (id, at, state, why, items = [], actions = []) => ({ id, label: labelOf(id), state, at: iso(at), why: str(why, 600), items, actions });

// ---------------------------------------------------------------- publish targets (read from the workflows themselves)

/**
 * The publish workflows: a workflow file that builds a site and force-pushes it to a branch (`git init -q -b <branch>`
 * … `git push … <branch>`). The site's address is its deploy-log@1 target (by branch name, else the file's stem).
 * → [{ target, label, workflow, branch, url }]
 */
export function publishTargets({ dir = join(REPO, '.github', 'workflows'), targets = {} } = {}) {
  let files = [];
  try { files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort(); } catch { return []; }
  const out = [];
  for (const f of files) {
    let text = ''; try { text = readFileSync(join(dir, f), 'utf8'); } catch { continue; }
    const init = /git init[^\n]*?-b\s+([A-Za-z0-9._/-]+)/.exec(text)?.[1];
    if (!init || !new RegExp(`git push[^\\n]*\\s${init.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm').test(text)) continue;
    const stem = f.replace(/\.ya?ml$/, '');
    const id = targets[init] ? init : targets[stem] ? stem : '';
    out.push({ target: id || stem, label: targets[id]?.label || stem, workflow: f, branch: init, url: str(targets[id]?.url, 400) });
  }
  return out;
}

// ---------------------------------------------------------------- the three checks (pure)

/**
 * Lander PRs: `prs` = [{ number, head, sha, draft, mergeable, mergeableState, url, title }] (the open lander/* PRs),
 * `seen` = { <pr>: { sha, since } } (when each was first seen mergeable and clean on that head).
 * → { result, seen }
 */
export function evalLanderPrs({ prs = [], seen = {}, now, stallMin = STALL_MIN }) {
  const next = {}; const stalled = []; const waiting = [];
  for (const p of prs) {
    if (p.draft) continue;
    const ready = p.mergeable === true && p.mergeableState === 'clean';
    if (!ready) continue;
    const was = seen[p.number];
    const since = was && was.sha === p.sha && ms(was.since) ? was.since : iso(now);
    next[p.number] = { sha: p.sha, since };
    const age = mins(now, ms(since));
    const item = { pr: p.number, branch: p.head, title: str(p.title, 200), url: p.url, sha: str(p.sha, 40), since, minutes: age };
    (age >= stallMin ? stalled : waiting).push(item);
  }
  const state = stalled.length ? 'fail' : 'pass';
  const why = stalled.length
    ? `${stalled.map((x) => `#${x.pr}`).join(', ')} mergeable and clean for ${Math.max(...stalled.map((x) => x.minutes))}+ min and not merged (limit ${stallMin} min)`
    : waiting.length ? `${waiting.length} lander PR(s) mergeable for under ${stallMin} min` : `${prs.length} open lander PR(s), none stalled`;
  return { result: result('lander-pr-stalled', now, state, why, [...stalled, ...waiting.map((x) => ({ ...x, stalled: false }))].map((x) => ({ stalled: true, ...x }))), seen: next };
}

/** Every PR a build names: its own PR, each step's PR, each fix PR. */
export function prsOf(b) {
  const out = new Set();
  const add = (v) => { const n = Number(v); if (Number.isInteger(n) && n > 0) out.add(n); };
  add(b?.pr);
  for (const s of Array.isArray(b?.steps) ? b.steps : []) add(s?.prNumber);
  for (const f of Array.isArray(b?.fixPrs) ? b.fixPrs : []) add(f?.pr);
  return [...out].sort((x, y) => x - y);
}

/**
 * Builds still active after merge: `builds` = full build rows that are ACTIVE, `prState` = { <pr>: { merged, mergedAt,
 * state } } (GitHub). A build is flagged when its own PR is set, every PR it names is merged, and the last merge is
 * older than graceMin (the lander and the reconciler get that long to record it).
 */
export function evalBuildsAfterMerge({ builds = [], prState = {}, now, graceMin = MERGED_GRACE_MIN }) {
  const stuck = []; let looked = 0; const unknown = [];
  for (const b of builds) {
    if (!ACTIVE.includes(str(b?.status)) || !Number(b?.pr)) continue;
    const prs = prsOf(b); looked += 1;
    const states = prs.map((n) => prState[n]);
    if (states.some((s) => !s)) { unknown.push(b.id); continue; }
    if (!states.every((s) => s.merged)) continue;
    const last = Math.max(...states.map((s) => ms(s.mergedAt)));
    const age = last ? mins(now, last) : 0;
    if (age < graceMin) continue;
    stuck.push({ build: b.id, title: str(b.title, 200), status: b.status, prs, lastMergedAt: last ? iso(last) : '', minutes: age, statusAt: str(b.statusAt, 40) });
  }
  const state = stuck.length ? 'fail' : unknown.length && !looked ? 'error' : 'pass';
  const why = stuck.length
    ? `${stuck.map((x) => `${x.build} (${x.status})`).join(', ')}: every PR merged ${Math.max(...stuck.map((x) => x.minutes))}+ min ago, still active`
    : `${looked} active build(s) with a PR, none left active after its PRs merged${unknown.length ? ` (${unknown.length} not read from GitHub)` : ''}`;
  return result('build-active-after-merge', now, state, why, stuck);
}

/**
 * One publish target after landing. `runs` = the workflow's newest runs on main (GitHub, newest first), `branch` =
 * { sha, message, date } of the site branch's head (null: no branch), `site` = { ok, status, error } of an HTTPS GET.
 * → { target, state: pass | fail | pending, red, run, why, parts: { workflow, branch, site } }
 */
export function evalDeploy({ target, runs = [], branch = null, site = null }) {
  const newest = runs[0] || null;
  const done = runs.find((r) => r.status === 'completed' && !IGNORED.has(r.conclusion)) || null;
  const run = done ? { id: done.id, sha: str(done.head_sha, 40), conclusion: done.conclusion, url: str(done.html_url, 400), at: str(done.updated_at || done.run_started_at, 40), startedAt: str(done.run_started_at || done.created_at, 40) } : null;
  const busy = !!newest && newest.status !== 'completed';
  const parts = {};
  if (!run) parts.workflow = { ok: busy ? null : true, why: busy ? 'its first run is still going' : 'no run on main yet' };
  else if (RED.has(run.conclusion)) parts.workflow = { ok: false, why: `run ${run.id} on ${run.sha.slice(0, 7)} ended ${run.conclusion}${busy ? ' (a newer run is going)' : ''}` };
  else parts.workflow = { ok: true, why: `run ${run.id} on ${run.sha.slice(0, 7)} green${busy ? ' (a newer run is going)' : ''}` };
  if (run && parts.workflow.ok) {
    const sha7 = run.sha.slice(0, 7);
    if (!branch) parts.branch = { ok: false, why: `the ${target.branch} branch is missing` };
    else if (sha7 && str(branch.message, 2000).includes(sha7)) parts.branch = { ok: true, why: `${target.branch} holds the build of ${sha7}` };
    else if (ms(branch.date) && ms(branch.date) >= ms(run.startedAt)) parts.branch = { ok: true, why: `${target.branch} was pushed by the run (${branch.date})` };
    else parts.branch = { ok: false, why: `${target.branch} still holds an older build (${str(branch.message, 80) || str(branch.sha, 7)}), not ${sha7}` };
  }
  if (!target.url) parts.site = { ok: null, why: 'no site address for this target' };
  else if (!/^https:\/\//.test(target.url)) parts.site = { ok: false, why: `${target.url} is not HTTPS` };
  else if (!site) parts.site = { ok: null, why: 'not checked' };
  else parts.site = site.ok ? { ok: true, why: `${target.url} answers ${site.status}` } : { ok: false, why: `${target.url} ${site.status ? `answers ${site.status}` : `does not answer: ${str(site.error, 160)}`}` };
  const red = parts.workflow.ok === false && !busy;
  const fails = Object.values(parts).filter((p) => p.ok === false);
  const state = red || fails.some((p) => p !== parts.workflow) ? 'fail' : parts.workflow.ok === false || busy && !run ? 'pending' : 'pass';
  return { target: target.target, label: target.label, workflow: target.workflow, branch: target.branch, url: target.url, state, red, run, why: Object.values(parts).map((p) => p.why).join('; '), parts };
}

/** The deploys check from each target's evalDeploy. */
export function evalDeploys({ deploys = [], now }) {
  const failing = deploys.filter((d) => d.state === 'fail');
  const state = failing.length ? 'fail' : deploys.some((d) => d.state === 'error') ? 'error' : deploys.some((d) => d.state === 'pending') ? 'pending' : 'pass';
  const why = failing.length ? failing.map((d) => `${d.label}: ${d.why}`).join(' · ') : `${deploys.length} publish target(s): ${deploys.map((d) => `${d.label} ${d.state}`).join(', ') || 'none found'}`;
  return result('post-landing-deploy', now, state, why, deploys);
}

const fold = (v) => str(v, 400).toLowerCase().replace(/[^a-z0-9]/g, '');
/**
 * An open build already on this target's publish workflow (filed by hand, by an earlier version or before the record
 * was lost): its id or title names the target (or its label) and "publish". → the build row, or null
 */
export function findOpenFix(builds = [], d) {
  const keys = [fold(d.target), fold(d.label), fold(d.workflow.replace(/\.ya?ml$/, ''))].filter((k) => k.length >= 4);
  return builds.find((b) => {
    if (!ACTIVE.includes(str(b?.status)) && str(b?.status) !== 'pending') return false;
    const t = fold(`${b.id} ${b.title}`);
    return t.includes('publish') && keys.some((k) => t.includes(k));
  }) || null;
}

/** The fix build's title and brief for a red publish run. */
export function fixBrief(d, failed = [], repo = 'MossesX/AmberX-AXF') {
  const title = `Fix the ${d.label} publish workflow (run ${d.run.id})`;
  const where = failed.length ? `Failing: ${failed.map((j) => `${j.job}${j.step ? ` › ${j.step}` : ''}`).join('; ')}.` : 'Read the run\'s log for the failing step.';
  const detail = [
    `The publish workflow .github/workflows/${d.workflow} ended ${d.run.conclusion} on main at ${d.run.sha.slice(0, 7)} (${repo}): ${d.run.url}`,
    where,
    `Find why it fails and fix the cause (never skip or weaken a step). Done when a new run of ${d.workflow} on main is green, the ${d.branch} branch holds that run's build${d.url ? ` and ${d.url} answers over HTTPS` : ''}.`,
    'Filed by the Pipeline Autofixer\'s standing check post-landing-deploy (deploy/pipeline-autofixer/checks.mjs).',
  ].join('\n\n');
  return { title, detail };
}

// ---------------------------------------------------------------- the world (every outside call, swappable in tests)

const readJsonFile = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

/**
 * The orchestrator's launcher CLI (pipeline.mjs `request`), found by what it is: the console plugin that ships both
 * orchestrator.mjs and pipeline.mjs. → path, or ''
 */
export function launcherCli(root = REPO) {
  const dir = join(root, 'apps', 'console-web', 'plugins');
  let names = []; try { names = readdirSync(dir).sort(); } catch { return ''; }
  const hit = names.find((n) => existsSync(join(dir, n, 'orchestrator.mjs')) && existsSync(join(dir, n, 'pipeline.mjs')));
  return hit ? join(dir, hit, 'pipeline.mjs') : '';
}

/** `folder`: the autofixer plugin's data folder (the watchdog passes basename of the plugin it resolved). */
export function checksWorld(env = process.env, { folder = basename(str(env.AXF_AUTOFIX_PLUGIN, 4000)) } = {}) {
  const slug = str(env.AXF_LAND_REPO_SLUG, 200) || 'MossesX/AmberX-AXF';
  let ghP = null;
  const gh = async () => {
    // the token broker's token (framework/cli/github-token.mjs through githubToken), unless this env names one
    const token = (m) => str(env.GITHUB_TOKEN || env.GH_TOKEN, 4000).trim() || m.githubToken;
    if (!ghP) ghP = import('../../framework/cli/github.mjs').then((m) => m.createGitHub({ token: token(m), base: str(env.GITHUB_API_URL, 400) || m.API_BASE, userAgent: 'axf-pipeline-autofixer' }));
    return ghP;
  };
  const api = async (path) => (await gh()).json('GET', `/repos/${slug}${path}`);
  return {
    slug,
    async stop() {
      if (env.AXF_AUTOFIX_STOP_FILE) return readJsonFile(env.AXF_AUTOFIX_STOP_FILE) ?? { stopped: true, why: `${env.AXF_AUTOFIX_STOP_FILE} cannot be read` };
      try { const m = await import('../watchdog/stop.mjs'); return m.pipelineStop({ env, lander: true }); }
      catch (e) { return { stopped: true, why: `the pipeline's stop state cannot be read (${str(e?.message, 200)})` }; }
    },
    async hold() {
      if (env.AXF_AUTOFIX_HOLD_FILE) return readJsonFile(env.AXF_AUTOFIX_HOLD_FILE) ?? { held: true, reason: `${env.AXF_AUTOFIX_HOLD_FILE} cannot be read` };
      try { const m = await import('../../framework/cli/main-hold.mjs'); return await m.blocksBuilding(null, { env }); }
      catch (e) { return { held: true, reason: `main's hold cannot be read (${str(e?.message, 200)})` }; }
    },
    async landerPrs() {
      const list = await (await gh()).paginate(`/repos/${slug}/pulls?state=open&per_page=100`, { maxPages: 3 });
      const mine = list.filter((p) => str(p?.head?.ref).startsWith('lander/'));
      const out = [];
      for (const p of mine) {
        const d = await api(`/pulls/${p.number}`);
        out.push({ number: p.number, head: str(d.head?.ref, 200), sha: str(d.head?.sha, 40), draft: !!d.draft, mergeable: d.mergeable, mergeableState: str(d.mergeable_state, 40), url: str(d.html_url, 400), title: str(d.title, 200) });
      }
      return out;
    },
    async pr(n) { const d = await api(`/pulls/${n}`); return { merged: !!d.merged_at, mergedAt: str(d.merged_at, 40), state: str(d.state, 20) }; },
    async openBuilds() {
      const S = await import('../../framework/cli/builds-store.mjs');
      return S.queryBuilds({ status: [...ACTIVE, 'pending'], limit: S.QUERY_MAX }).items;
    },
    async activeBuilds() {
      const S = await import('../../framework/cli/builds-store.mjs');
      const page = S.queryBuilds({ status: ACTIVE, limit: S.QUERY_MAX });
      return page.items.filter((r) => Number(r.pr)).map((r) => S.readBuild(r.id) || r);
    },
    async targets() {
      const D = await import('../../framework/core/deploy-log.mjs');
      return publishTargets({ targets: D.TARGETS });
    },
    async runs(workflow) { const d = await api(`/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=main&per_page=10`); return Array.isArray(d?.workflow_runs) ? d.workflow_runs : []; },
    async branch(name) {
      try { const d = await api(`/branches/${encodeURIComponent(name)}`); return { sha: str(d.commit?.sha, 40), message: str(d.commit?.commit?.message, 2000), date: str(d.commit?.commit?.committer?.date || d.commit?.commit?.author?.date, 40) }; }
      catch (e) { if (e?.status === 404) return null; throw e; }
    },
    async failedJobs(runId) {
      try {
        const d = await api(`/actions/runs/${runId}/jobs?per_page=50`);
        return (d?.jobs || []).filter((j) => RED.has(j.conclusion)).map((j) => ({ job: str(j.name, 120), step: str((j.steps || []).find((s) => RED.has(s.conclusion))?.name, 160) }));
      } catch { return []; }
    },
    async site(url) {
      try { const r = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'axf-pipeline-autofixer' } }); try { await r.body?.cancel(); } catch { /* drained */ } return { ok: r.status >= 200 && r.status < 400, status: r.status }; }
      catch (e) { return { ok: false, status: 0, error: str(e?.cause?.code || e?.cause?.message || e?.message, 200) }; }
    },
    /** A build ID from the one maker, then the normal launcher: filed and queued with the orchestrator. → { id, out } */
    async startFix({ title, detail }) {
      const B = await import('../../framework/cli/build-id.mjs');
      const made = B.requestBuildIdSync({ title, via: 'cli', by: 'pipeline-autofixer', body: detail, env });
      const cli = launcherCli();
      if (!cli) throw new Error('the orchestrator\'s pipeline.mjs is not in this checkout');
      const r = spawnSync(process.execPath, [cli, 'request', '--id', made.id, '--title', title, '--detail', detail, '--priority', 'P0', '--queue', '--by', 'pipeline-autofixer', '--source', 'pipeline-autofixer', '--json'], { cwd: REPO, encoding: 'utf8', env, timeout: 120000 });
      if (r.status !== 0) throw new Error(`pipeline.mjs request ${made.id} exit ${r.status ?? 'none'}: ${str(r.stderr || r.stdout || r.error?.message, 300).trim()}`);
      return { id: made.id, out: str(r.stdout, 300).trim() };
    },
    async read() { if (!folder) throw new Error('no plugin data folder'); const { pluginData } = await import('../../framework/core/data-files.mjs'); return pluginData(folder, env).readJson(FILE, null); },
    async write(doc) { if (!folder) throw new Error('no plugin data folder'); const D = await import('../../framework/core/data-files.mjs'); await D.pluginData(folder, env).writeJson(FILE, doc); await D.flush(); },
  };
}

// ---------------------------------------------------------------- run

const guard = async (id, now, fn) => { try { return await fn(); } catch (e) { return { result: result(id, now, 'error', `the check could not run: ${str(e?.message, 300)}`) }; } };

/**
 * One pass of the standing checks. The stop state and main's hold are read first; while either is on, nothing is
 * started. Writes the record (unless dry). → the record
 */
export async function runChecks({ env = process.env, w = checksWorld(env), now = Date.now(), dry = false } = {}) {
  const prev = (await w.read().catch(() => null)) || {};
  const memory = { seen: {}, merged: {}, fixes: {}, ...(prev.memory || {}) };
  const stop = await w.stop();
  const hold = stop?.stopped ? { held: false, reason: '' } : await w.hold();
  const halted = stop?.stopped ? `the pipeline is stopped: ${str(stop.why, 300) || 'a service is switched off'}` : hold?.held ? `main is held: ${str(hold.reason, 300) || 'red after a CI skip'}` : '';
  const checks = {};

  // 1. lander PRs mergeable but stalled
  const lp = await guard('lander-pr-stalled', now, async () => evalLanderPrs({ prs: await w.landerPrs(), seen: memory.seen, now, stallMin: num(env.AXF_AUTOFIX_STALL_MIN, STALL_MIN) }));
  checks['lander-pr-stalled'] = lp.result; if (lp.seen) memory.seen = lp.seen;

  // 2. builds still active after every PR merged (a merged PR stays merged: remembered, never asked again)
  checks['build-active-after-merge'] = (await guard('build-active-after-merge', now, async () => {
    const builds = (await w.activeBuilds()).filter((b) => ACTIVE.includes(str(b?.status)) && Number(b?.pr));
    const prState = {};
    for (const n of [...new Set(builds.flatMap(prsOf))]) {
      if (memory.merged[n]) { prState[n] = { merged: true, mergedAt: memory.merged[n], state: 'closed' }; continue; }
      try { prState[n] = await w.pr(n); if (prState[n].merged) memory.merged[n] = prState[n].mergedAt; } catch { /* unknown: the build is not judged this pass */ }
    }
    const keep = new Set(builds.flatMap(prsOf).map(String));
    memory.merged = Object.fromEntries(Object.entries(memory.merged).filter(([k]) => keep.has(k)));
    return { result: evalBuildsAfterMerge({ builds, prState, now, graceMin: num(env.AXF_AUTOFIX_MERGED_GRACE_MIN, MERGED_GRACE_MIN) }) };
  })).result;

  // 3. post-landing deploys; a red publish run gets its fix build at once (one per red streak of a target)
  checks['post-landing-deploy'] = (await guard('post-landing-deploy', now, async () => {
    const deploys = [];
    for (const t of await w.targets()) {
      let d;
      try {
        const runs = await w.runs(t.workflow);
        const r0 = runs.find((r) => r.status === 'completed' && !IGNORED.has(r.conclusion));
        const branch = r0 && !RED.has(r0.conclusion) ? await w.branch(t.branch) : null;
        const site = /^https:\/\//.test(t.url) ? await w.site(t.url) : null;
        d = evalDeploy({ target: t, runs, branch, site });
      } catch (e) { d = { target: t.target, label: t.label, workflow: t.workflow, branch: t.branch, url: t.url, state: 'error', red: false, run: null, why: `could not be read: ${str(e?.message, 200)}`, parts: {} }; }
      deploys.push(d);
    }
    const r = evalDeploys({ deploys, now });
    let openP = null; // the open builds, read once a pass and only when a target is red
    const openBuilds = () => (openP ??= Promise.resolve().then(() => w.openBuilds?.() ?? []).catch(() => []));
    for (const d of deploys) {
      const had = memory.fixes[d.target];
      if (!d.red) { if (had && d.state === 'pass') delete memory.fixes[d.target]; continue; }
      if (had?.build) { d.fix = had; continue; }
      if (halted) { r.actions.push({ action: 'fix-build', target: d.target, run: d.run.id, started: false, why: `not started: ${halted}` }); continue; }
      const open = findOpenFix(await openBuilds(), d);
      if (open) {
        memory.fixes[d.target] = { build: open.id, run: d.run.id, sha: d.run.sha, at: iso(now), adopted: true }; d.fix = memory.fixes[d.target];
        r.actions.push({ action: 'fix-build', target: d.target, run: d.run.id, started: false, build: open.id, why: `already open: ${open.id} (${open.status})` });
        continue;
      }
      if (dry) { r.actions.push({ action: 'fix-build', target: d.target, run: d.run.id, started: false, why: 'dry run' }); continue; }
      const brief = fixBrief(d, await w.failedJobs(d.run.id), w.slug);
      try {
        const f = await w.startFix(brief);
        memory.fixes[d.target] = { build: f.id, run: d.run.id, sha: d.run.sha, at: iso(now) }; d.fix = memory.fixes[d.target];
        r.actions.push({ action: 'fix-build', target: d.target, run: d.run.id, started: true, build: f.id, title: brief.title });
      } catch (e) {
        r.actions.push({ action: 'fix-build', target: d.target, run: d.run.id, started: false, error: str(e?.message, 300) });
      }
    }
    return { result: r };
  })).result;

  const doc = { $axf: SCHEMA, at: iso(now), stop: { stopped: !!stop?.stopped, why: str(stop?.why, 300) }, hold: { held: !!hold?.held, why: str(hold?.reason, 300) }, halted, checks, memory };
  if (!dry) await w.write(doc);
  return doc;
}

/** Is a pass due (the tick runs the checks at most every EVERY_MIN minutes)? */
export function due(prev, now, everyMin = EVERY_MIN) { return !prev?.at || now - ms(prev.at) >= everyMin * 60000 - 5000; }

/** The record without its memory (what `checks --json` prints). */
export const view = (doc) => (doc ? { $axf: doc.$axf, at: doc.at, stop: doc.stop, hold: doc.hold, halted: doc.halted, checks: doc.checks } : { $axf: SCHEMA, at: '', checks: {} });

/** One line per check. */
export function lines(doc) {
  if (!doc?.at) return 'no standing checks yet';
  const head = `${doc.at}${doc.halted ? ` · ${doc.halted}: nothing started` : ''}`;
  return [head, ...CHECKS.map((c) => { const r = doc.checks?.[c.id]; return r ? `  ${r.state.padEnd(7)} ${c.id}: ${r.why}${(r.actions || []).map((a) => `\n          ${a.started ? `fix build ${a.build} filed and queued for ${a.target}` : `fix build for ${a.target} ${a.why || a.error}`}`).join('')}` : `  -       ${c.id}: not run`; })].join('\n');
}
