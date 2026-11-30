#!/usr/bin/env node
/**
 * full-pipeline-test — the Pipeline Autofixer's no-human proof that the whole build pipeline works.
 *
 * Brett, Nov 28 2026: "Put a real build through the whole pipeline and prove it all works … with no human intervention."
 *
 * It files one real, small, docs-only build (the canary, id `autofix-canary-<stamp>`) and walks it through every stage of
 * the pipeline, asserting each one against the builds store, the host (tmux, agent slots, git) and GitHub, each with its
 * own timeout. At every stage it also asks the console API for the build and checks the status, priority tag and badge
 * the console shows match the store. Every stage is one autofix activity (autofixer.mjs activity open / log / close), so
 * the Autofixer screen shows the test live, and one JSON line on stdout: { stage, ok, tookMs, evidence }.
 *
 *   node apps/console-web/plugins/pipeline-autofixer/e2e/full-pipeline-test.mjs [options]
 *
 *   (no options)               file a new canary and run every stage in order; stop at the first failure; clean up
 *   --stage <name>             re-run one stage against the newest live canary (or --build); no clean-up unless --cleanup
 *   --build <id>               the canary to work on (must start with autofix-canary-)
 *   --list                     the stages, their order and timeouts
 *   --timeout <stage>=<min>    override one stage's timeout (repeat); AXF_CANARY_TIMEOUT_<STAGE>=<min> does the same
 *   --priority <P0-P3|urgent|high|normal|low>   the canary's priority tag (default high: a small build that must not
 *                              wait behind the whole Queue; the tag itself is one of the things asserted)
 *   --keep                     leave the canary in place after a full run (debugging)
 *   --cleanup                  only clean the canary up (with --stage: clean up after the stage)
 *   --no-activity              do not write autofix activities (a run outside an autofixer run)
 *   --no-console               skip the console API checks (a host with no console; the result says so, never a pass)
 *
 * Stages, in order (see STAGES): created → split → pending → queued → dispatched → building → steps → built → ci →
 * merged → complete. The canary flows through whatever path the orchestrator gives a filed build (builds@1:
 * pending → queued → running → built → landing → complete; Pipeline 2.0: pending → split → … → build-complete → … →
 * landed); each stage accepts the statuses of both flows that mean the same thing.
 *
 * The one write it makes outside its own canary is `pipeline.mjs intake` (the same split the dispatcher's tick runs
 * every minute). It queues only a build whose id starts with autofix-canary-: the canary is the one build an autofixer
 * run may queue itself. Clean-up touches only that build and its own artifacts (its record is archived when it landed,
 * else soft-deleted; its tmux sessions, worktrees, local and remote branches claude/<id>* and lander/<id>*, and an
 * open canary PR is closed).
 *
 * Exit codes: 0 every stage passed, 1 a stage failed, 2 usage.
 * Environment: AXF_TOKEN + AXF_CONSOLE_PORT (inside the console container) or AXF_PIPELINE_CONSOLE (the console
 * container's name on the host, default axf-console) for the console API; AXF_CANARY_POLL_SEC (20) between polls.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..', '..', '..');
const AUTOFIXER = join(HERE, '..', 'autofixer.mjs');
const PIPELINE = join(ROOT, 'apps/console-web/plugins/build-orchestrator/pipeline.mjs'); // axf-plugin:build-orchestrator
const CONSOLE_BASE = '/api/plugins/build-orchestrator'; // axf-plugin:build-orchestrator
const SLOTS = join(ROOT, 'framework/cli/agent-slots.mjs');
const LIVE = join(ROOT, 'framework/cli/builds-live.mjs');
const TOKEN = join(ROOT, 'framework/cli/github-token.mjs');

export const PREFIX = 'autofix-canary-';
export const ACTOR = 'autofixer';
export const CANARY_FILE = 'apps/console-web/plugins/pipeline-autofixer/e2e/CANARY.md';
const STEP_MAX_MIN = 30;
const POLL_MS = Math.max(5, Number(process.env.AXF_CANARY_POLL_SEC) || 20) * 1000;

// Status vocabularies: builds@1 and Pipeline 2.0 (framework/spec/PIPELINE-2.md), by stage meaning.
const S = {
  waiting: ['pending', 'splitting', 'split'],
  queued: ['queued', 'pulling-main', 'assigning-models', 'ready', 'sending'],
  building: ['running', 'waiting', 'building'],
  built: ['built', 'build-complete', 'landing', 'merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main'],
  done: ['complete', 'landed'],
  bad: ['failed', 'fixing', 'blocked', 'escalated', 'archived'],
};
const after = (st, ...groups) => groups.some((g) => S[g].includes(st));
// The badge the console may show at each stage (builds@1 tab label, Pipeline 2.0 pipelineView label).
const BADGES = {
  pending: ['Pending', 'Split', 'Splitting'],
  queued: ['Queue', 'Pulling main', 'Assigning models', 'Ready', 'Sending', 'Active', 'Building'],
  building: ['Active', 'Building', 'Sending'],
  built: ['Complete', 'Build complete', 'Waiting to merge', 'Merging', 'Running CI', 'Archive', 'Landed'],
  complete: ['Archive', 'Landed'],
};
BADGES.dispatched = [...new Set([...BADGES.queued, ...BADGES.building, ...BADGES.built])];
BADGES.steps = [...new Set([...BADGES.building, ...BADGES.built])];
BADGES.merged = [...new Set([...BADGES.built, ...BADGES.complete])];

const clip = (s, n = 500) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const minutesOf = (step) => {
  const m = Number(step?.minutes);
  if (Number.isFinite(m) && m > 0) return m;
  const e = String(step?.estimate ?? '');
  const h = e.match(/(\d+(?:\.\d+)?)\s*h/); const mm = e.match(/(\d+(?:\.\d+)?)\s*m/);
  return h || mm ? (h ? Number(h[1]) * 60 : 0) + (mm ? Number(mm[1]) : 0) : null;
};
const stepDone = (s) => s.skip || s.done || ['completed', 'in-pr'].includes(s.status);
const ownRef = (id, ref) => typeof ref === 'string' && (ref === `claude/${id}` || ref.startsWith(`claude/${id}--`) || ref === `lander/${id}` || ref.startsWith(`lander/${id}-`) || ref.startsWith(`lander/${id}/`));

// ------------------------------------------------------------------------------------------------- processes

/** Run a command, never a shell. → { code, out, err }. */
export function run(cmd, args, { timeoutSec = 120, env = {}, input } = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: timeoutSec * 1000, env: { ...process.env, ...env }, input, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.error ? 127 : r.status ?? 1, out: r.stdout || '', err: r.error ? String(r.error.message) : r.stderr || '' };
}
const node = (file, args, opts) => run(process.execPath, [file, ...args], opts);
const json = (r) => { try { return JSON.parse(r.out); } catch { const l = r.out.trim().split('\n').pop(); try { return JSON.parse(l); } catch { return null; } } };
const pipe = (args, opts = {}) => node(PIPELINE, [...args, '--json'], { timeoutSec: 180, ...opts, env: { AXF_ACTOR: ACTOR, ...(opts.env || {}) } });

// ------------------------------------------------------------------------------------------------- the store

let BS = null; let BPL = null; let BPR = null;
async function libs() {
  BS ??= await import('../../../../../framework/cli/builds-store.mjs');
  BPL ??= await import('../../../../../framework/core/build-pipeline.mjs');
  BPR ??= await import('../../../../../framework/core/build-priority.mjs');
}
/** The canary as the store has it (pipelineView attached), with the store-side status / priority / badge. */
export async function readCanary(id) {
  await libs();
  const store = BS.loadStore();
  const b = store.builds.find((x) => x.id === id) ?? null;
  if (!b) return null;
  const tab = BPL.tabOf(b);
  const p2 = b.flow === 'pipeline-2';
  const badge = p2 ? (b.pipelineView?.label || '') : (BPL.TAB_LABEL[tab] || '');
  return { b, status: b.status, priority: BPR.priorityLabel(BPR.effectivePriority(b)), tab, badge, p2 };
}
async function newestCanary() {
  await libs();
  const live = BS.loadStore().builds.filter((b) => b.id.startsWith(PREFIX) && !b.deleted && b.status !== 'archived');
  return live.sort((a, c) => String(c.createdAt).localeCompare(String(a.createdAt)))[0]?.id ?? '';
}

// ------------------------------------------------------------------------------------------------- console API

/** GET a console path → parsed JSON or { error }. In the console container AXF_TOKEN talks to it directly. */
export async function consoleGet(path, env = process.env) {
  const port = env.AXF_CONSOLE_PORT || 7090;
  if (env.AXF_TOKEN) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: `Bearer ${env.AXF_TOKEN}` }, signal: AbortSignal.timeout(60000) });
      const body = await res.json().catch(() => null);
      return res.ok && body ? body : { error: `console answered ${res.status}${body?.detail ? `: ${clip(body.detail, 200)}` : ''}` };
    } catch (e) { return { error: `console not reachable: ${clip(e?.message || e, 200)}` }; }
  }
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  const cmd = `curl -s -m 60 -w '\\n%{http_code}' -H "Authorization: Bearer $AXF_TOKEN" "http://127.0.0.1:${port}${path}"`;
  const r = run('docker', ['exec', name, 'sh', '-c', cmd], { timeoutSec: 75 });
  if (r.code !== 0) return { error: `docker exec ${name}: ${clip(r.err || r.out, 200)}` };
  const lines = r.out.trimEnd().split('\n'); const code = lines.pop();
  try { const body = JSON.parse(lines.join('\n')); return code.startsWith('2') ? body : { error: `console answered ${code}: ${clip(body?.detail || '', 200)}` }; }
  catch { return { error: `console answered ${code} with no JSON` }; }
}

/** Find the canary's row in the console's pipeline read (every table and tab) and, for Pipeline 2.0, the status table. */
async function consoleRow(id, status) {
  const q = `?status=${encodeURIComponent(status)}&limit=200`;
  const p = await consoleGet(`${CONSOLE_BASE}/pipeline${q}`);
  if (p.error) return { error: p.error };
  const lists = [...Object.values(p.table ?? {}), ...Object.values(p.tabs ?? {})].filter(Array.isArray);
  const row = lists.flat().find((r) => r?.id === id) ?? null;
  let view = null;
  const t = await consoleGet(`${CONSOLE_BASE}/table${q}&landed=true`);
  if (!t.error) view = (t.rows ?? []).find((r) => r?.id === id)?.view ?? null;
  return { row, view };
}

/**
 * The console agrees with the store: status, priority tag and badge, and the badge is one this stage may show.
 * The console caches its reads for a few seconds, so a mismatch is asked again for up to a minute.
 */
export async function checkConsole(ctx, stage) {
  if (ctx.opts.noConsole) return { ok: false, skipped: true, why: 'console checks skipped (--no-console)' };
  let last = null;
  for (let i = 0; i < 4; i++) {
    const s = await readCanary(ctx.id);
    if (!s) return { ok: false, why: 'the canary is not in the store' };
    const [r, pr] = await Promise.all([consoleRow(ctx.id, s.status), consoleGet(`${CONSOLE_BASE}/priority/${encodeURIComponent(ctx.id)}`)]);
    const shownStatus = r.row?.status ?? '';
    const shownPriority = pr.error ? '' : pr.label || '';
    const shownBadge = (s.p2 ? r.view?.label : '') || (r.row?.tab ? BPL.TAB_LABEL[r.row.tab] : '') || '';
    const allowed = BADGES[stage] ?? null;
    const problems = [
      r.error ? `pipeline API: ${r.error}` : !r.row ? `the console's ${s.status} list does not show it` : '',
      r.row && shownStatus !== s.status ? `status ${shownStatus} on the console, ${s.status} in the store` : '',
      pr.error ? `priority API: ${pr.error}` : shownPriority !== s.priority ? `priority ${shownPriority || 'none'} on the console, ${s.priority} in the store` : '',
      r.row && shownBadge !== s.badge ? `badge "${shownBadge}" on the console, "${s.badge}" from the store` : '',
      allowed && s.badge && !allowed.includes(s.badge) ? `badge "${s.badge}" is not one of ${allowed.join(' / ')} at ${stage}` : '',
    ].filter(Boolean);
    last = { ok: !problems.length, status: shownStatus, priority: shownPriority, badge: shownBadge, store: { status: s.status, priority: s.priority, badge: s.badge, tab: s.tab }, ...(problems.length ? { problems } : {}) };
    if (last.ok) return last;
    await sleep(15000);
  }
  return last;
}

// ------------------------------------------------------------------------------------------------- GitHub

let GH = null;
async function github() {
  if (GH) return GH;
  const tok = node(TOKEN, ['token'], { timeoutSec: 30 });
  const remote = run('git', ['remote', 'get-url', 'origin'], { timeoutSec: 10 });
  const repo = (remote.out.trim().match(/github\.com[:/]+([^/\s]+\/[^/\s]+?)(?:\.git)?$/) || [])[1] || process.env.GITHUB_REPOSITORY || '';
  GH = { token: tok.code === 0 ? tok.out.trim() : '', repo, why: tok.code === 0 ? '' : `github-token.mjs token exited ${tok.code}` };
  return GH;
}
/** One GitHub REST call → { ok, status, body, why }. The token goes to api.github.com only. */
export async function gh(path, { method = 'GET', body } = {}) {
  const g = await github();
  if (!g.token || !g.repo) return { ok: false, status: 0, body: null, why: g.why || 'no GitHub repo for origin' };
  try {
    const res = await fetch(`https://api.github.com${path.replace('{repo}', g.repo)}`, {
      method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
      headers: { authorization: `Bearer ${g.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'axf-pipeline-canary', ...(body ? { 'content-type': 'application/json' } : {}) },
    });
    const b = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body: b, why: res.ok ? '' : `GitHub answered ${res.status}${b?.message ? `: ${clip(b.message, 160)}` : ''}` };
  } catch (e) { return { ok: false, status: 0, body: null, why: `GitHub not reachable: ${clip(e?.message || e, 160)}` }; }
}
/** Every PR of the canary (head claude/<id>* or lander/<id>*, plus the one on its record), newest first. */
async function canaryPrs(id, prOnRecord) {
  const r = await gh('/repos/{repo}/pulls?state=all&sort=created&direction=desc&per_page=100');
  if (!r.ok) return { why: r.why, prs: [] };
  const prs = (r.body ?? []).filter((p) => ownRef(id, p.head?.ref));
  const n = Number(String(prOnRecord || '').match(/(\d+)\s*$/)?.[1]);
  if (n && !prs.some((p) => p.number === n)) { const one = await gh(`/repos/{repo}/pulls/${n}`); if (one.ok) prs.push(one.body); }
  return { why: '', prs };
}
const prBrief = (p) => ({ number: p.number, head: p.head?.ref, sha: p.head?.sha, state: p.state, merged: !!p.merged_at, mergedAt: p.merged_at || '', mergeSha: p.merge_commit_sha || '' });

// ------------------------------------------------------------------------------------------------- autofix activity

let activityWarned = false;
function activity(ctx, sub, args) {
  if (ctx.opts.noActivity) return '';
  if (!existsSync(AUTOFIXER)) { if (!activityWarned) process.stderr.write('full-pipeline-test: autofixer.mjs is not here; stages are not written as activities\n'); activityWarned = true; return ''; }
  const r = node(AUTOFIXER, ['activity', sub, ...args], { timeoutSec: 60 }); // axf-not-plugin:activity (a CLI command)
  if (r.code !== 0) { process.stderr.write(`full-pipeline-test: autofixer activity ${sub} refused: ${clip(r.err || r.out, 300)}\n`); return ''; }
  return r.out.trim().split('\n').pop();
}

// ------------------------------------------------------------------------------------------------- polling

/** Ask `probe` until it says ok or the time is up; → its last answer. A probe returning { fatal } stops at once. */
async function poll(probe, timeoutMs, everyMs = POLL_MS) {
  const end = Date.now() + timeoutMs; let last;
  for (;;) {
    try { last = await probe(); } catch (e) { last = { ok: false, evidence: { error: clip(e?.message || e, 400) } }; }
    if (last.ok || last.fatal || Date.now() + everyMs > end) return last;
    await sleep(everyMs);
  }
}
/** A status the canary must never reach on the way: stop the wait at once with why. */
// While the lander lands the canary (lander@1), `failed` with a retry on the way is the lander working (a merge GitHub
// refused → main pulled in and CI again; a red head → a fix session): the stage keeps polling. Only a landing the lander
// stopped (its ladder's top, held for Brett) is fatal there.
const landerRetrying = (s) => s.status === 'failed' && !!s.b.failure?.retry && s.b.failure.retry !== 'hold' && !s.b.failure?.stopped;
const fatalIf = (s, { landing = false } = {}) => (S.bad.includes(s.status) && !(landing && landerRetrying(s)) ? { ok: false, fatal: true, evidence: { status: s.status, note: clip(s.b.pipeline?.note || s.b.failure?.why || '', 300), failure: s.b.failure ?? null } } : null);

// ------------------------------------------------------------------------------------------------- stages

const canaryDetail = (id) => [
  `Docs-only canary for the Pipeline Autofixer's full pipeline test (e2e/full-pipeline-test.mjs). Build ${id}.`,
  `Append exactly one line \`- ${id}: pipeline canary\` to ${CANARY_FILE} (create it with the heading "# Pipeline canary log" and one blank line first if it is missing).`,
  'Change no other file. No code, no UI, no tests: one step of a few minutes on Opus. Commit on your branch and push it. Do not open or merge a PR: the lander lands it.',
].join('\n');

/** Each stage: { name, title, timeoutMin, badge (the console stage it checks), run(ctx) → { ok, evidence } }. */
export const STAGES = [
  {
    name: 'created', title: 'Canary filed in the orchestrator', timeoutMin: 5, badge: 'pending',
    async run(ctx) {
      if (!ctx.id) {
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-').toLowerCase();
        const r = pipe(['request', '--title', `${PREFIX}${stamp}`, '--detail', canaryDetail(`${PREFIX}${stamp}`), '--priority', ctx.opts.priority, '--by', ACTOR, '--source', ACTOR]);
        const j = json(r);
        if (!j?.ok || !j.id) return { ok: false, evidence: { cmd: 'pipeline.mjs request', exit: r.code, error: clip(r.err || r.out) } };
        ctx.id = j.id;
        if (!ctx.id.startsWith(PREFIX)) return { ok: false, evidence: { id: ctx.id, error: `the orchestrator named it ${ctx.id}, not ${PREFIX}…` } };
      }
      return poll(async () => {
        const s = await readCanary(ctx.id);
        return s ? { ok: true, evidence: { id: ctx.id, number: s.b.number || '', status: s.status, priority: s.priority, flow: s.b.flow || 'builds@1', createdAt: s.b.createdAt } } : { ok: false, evidence: { id: ctx.id, error: 'not in the store yet' } };
      }, this.timeoutMin * 60e3, 5000);
    },
  },
  {
    name: 'split', title: `Split by pipeline.mjs intake (steps ≤ ${STEP_MAX_MIN} min)`, timeoutMin: 15, badge: 'pending',
    async run(ctx) {
      let intake = null;
      return poll(async () => {
        const s = await readCanary(ctx.id);
        if (!s) return { ok: false, fatal: true, evidence: { error: 'the canary is gone' } };
        const steps = (s.b.steps ?? []).filter((x) => !x.skip);
        if (!steps.length && !intake) { const r = pipe(['intake']); intake = { exit: r.code, out: clip(json(r) ? JSON.stringify(json(r)) : r.err || r.out, 400) }; }
        const sized = steps.map((x) => ({ id: x.id, minutes: minutesOf(x), model: x.model || '' }));
        const over = sized.filter((x) => x.minutes == null || x.minutes > STEP_MAX_MIN);
        return fatalIf(s) ?? { ok: steps.length > 0 && !over.length, evidence: { steps: sized, ...(over.length ? { overCap: over.map((x) => x.id) } : {}), intake, split: s.b.split ?? s.b.pipeline?.split ?? null } };
      }, this.timeoutMin * 60e3);
    },
  },
  {
    name: 'pending', title: 'Pending', timeoutMin: 2, badge: 'pending',
    async run(ctx) {
      const s = await readCanary(ctx.id);
      if (!s) return { ok: false, evidence: { error: 'the canary is gone' } };
      const log = (s.b.statusLog ?? []).map((l) => l.status);
      const auto = s.b.pipeline?.queuedBy && s.b.pipeline.queuedBy !== ACTOR ? s.b.pipeline.queuedBy : '';
      // the auto-queue setting may move a split build on before this stage looks: it was Pending if nothing else ran it
      const ok = S.waiting.includes(s.status) || (s.status === 'queued' && !!auto) || log.includes('pending') || log.includes('split');
      return { ok, evidence: { status: s.status, tab: s.tab, ...(auto ? { autoQueuedBy: auto } : {}), statusLog: log.slice(-6) } };
    },
  },
  {
    name: 'queued', title: 'Queued by the autofixer run (the one build it may queue itself)', timeoutMin: 5, badge: 'queued',
    async run(ctx) {
      if (!ctx.id.startsWith(PREFIX)) return { ok: false, evidence: { error: `refused: only a ${PREFIX}… build may be queued by the autofixer` } };
      const s0 = await readCanary(ctx.id);
      let call = null;
      if (s0 && S.waiting.includes(s0.status)) { const r = pipe(['queue', ctx.id, '--by', ACTOR]); call = { exit: r.code, answer: clip(json(r)?.say || json(r)?.status || r.err || r.out, 300) }; if (r.code !== 0) return { ok: false, evidence: { cmd: 'pipeline.mjs queue', ...call } }; }
      return poll(async () => {
        const s = await readCanary(ctx.id);
        const p = s.b.pipeline ?? {};
        return fatalIf(s) ?? { ok: after(s.status, 'queued', 'building', 'built', 'done'), evidence: { status: s.status, queuedBy: p.queuedBy || '', queuedAt: p.queuedAt || '', call } };
      }, this.timeoutMin * 60e3, 5000);
    },
  },
  {
    name: 'dispatched', title: 'Dispatcher gave it a slot and an account', timeoutMin: 90, badge: 'dispatched',
    async run(ctx) {
      return poll(async () => {
        const s = await readCanary(ctx.id);
        const f = fatalIf(s); if (f) return f;
        const p = s.b.pipeline ?? {};
        const step = (s.b.steps ?? []).find((x) => x.account && x.slot);
        const sl = json(node(SLOTS, ['status', '--json', '--no-sweep'], { timeoutSec: 30 }));
        const held = (sl?.running ?? []).find((x) => x.build === ctx.id || String(x.name || '').startsWith(ctx.id));
        const account = p.account || step?.account || p.runEnd?.account || p.lastRun?.account || '';
        const slot = p.slot || step?.slot || held?.id || '';
        const past = after(s.status, 'built', 'done');
        return { ok: !!account && (!!held || (past && !!slot) || (past && !!account)), evidence: { status: s.status, account, slot, slotHeld: held ? { id: held.id, session: held.session, startedAt: held.startedAt } : null, model: p.model || step?.model || '', queuePlace: sl?.queue?.findIndex?.((x) => x.build === ctx.id) ?? -1 } };
      }, this.timeoutMin * 60e3, 10000);
    },
  },
  {
    name: 'building', title: 'Building with a live session', timeoutMin: 15, badge: 'building',
    async run(ctx) {
      return poll(async () => {
        const s = await readCanary(ctx.id);
        const f = fatalIf(s); if (f) return f;
        const p = s.b.pipeline ?? {};
        const names = [p.session, ...(s.b.steps ?? []).map((x) => x.tmux)].filter(Boolean);
        const live = names.filter((n) => run('tmux', ['has-session', '-t', `=${n}`], { timeoutSec: 10 }).code === 0);
        if (live.length && S.building.includes(s.status)) {
          ctx.sawLive = { at: new Date().toISOString(), status: s.status, sessions: live };
          return { ok: true, evidence: ctx.sawLive };
        }
        // a few-minute session may be over by the time this looks: its recorded end is the evidence it ran
        const end = p.runEnd ?? null;
        if (after(s.status, 'built', 'done') && end?.session) return { ok: end.exit === 0, evidence: { status: s.status, missedLive: true, runEnd: end } };
        return { ok: false, evidence: { status: s.status, sessions: names, live } };
      }, this.timeoutMin * 60e3, 10000);
    },
  },
  {
    name: 'steps', title: 'Steps ticked, on their way to main through builds-live', timeoutMin: 60, badge: 'steps',
    async run(ctx) {
      return poll(async () => {
        const s = await readCanary(ctx.id);
        const f = fatalIf(s, { landing: true }); if (f) return f;
        const steps = (s.b.steps ?? []).filter((x) => !x.skip);
        const open = steps.filter((x) => !stepDone(x)).map((x) => x.id);
        const lv = json(node(LIVE, ['status', '--json'], { timeoutSec: 60 })) ?? {};
        // lastError is only when the last failure happened and stays after a good publish; the failure is live when
        // error is set or it came after the last good publish (the same reading as probe builds-live-outbox)
        const failedLast = !!lv.error || (!!lv.lastError && (!lv.lastOk || lv.lastOk < lv.lastError));
        const liveOk = lv.ok !== false && lv.on !== false && !lv.stuck && !failedLast;
        return { ok: steps.length > 0 && !open.length && liveOk, evidence: { status: s.status, steps: steps.map((x) => ({ id: x.id, done: stepDone(x), status: x.status || '' })), ...(open.length ? { open } : {}), buildsLive: { on: lv.on, queued: lv.queued, due: lv.due, stuck: lv.stuck, lastOk: lv.lastOk || '', lastError: lv.lastError || '', error: lv.error || '', failedLast } } };
      }, this.timeoutMin * 60e3);
    },
  },
  {
    name: 'built', title: 'Built with one PR', timeoutMin: 60, badge: 'built',
    async run(ctx) {
      return poll(async () => {
        const s = await readCanary(ctx.id);
        const f = fatalIf(s, { landing: true }); if (f) return f;
        if (!after(s.status, 'built', 'done')) return { ok: false, evidence: { status: s.status } };
        const { why, prs } = await canaryPrs(ctx.id, s.b.pr);
        if (why) return { ok: false, evidence: { status: s.status, error: why } };
        const kept = prs.filter((p) => p.state === 'open' || p.merged_at);
        const one = kept.length === 1 ? kept[0] : null;
        if (one) ctx.pr = one.number;
        return { ok: !!one, evidence: { status: s.status, prOnRecord: s.b.pr || '', prs: prs.map(prBrief), ...(kept.length > 1 ? { error: `${kept.length} PRs, expected one` } : {}) } };
      }, this.timeoutMin * 60e3);
    },
  },
  {
    name: 'ci', title: 'CI ran once per head', timeoutMin: 60, badge: 'built',
    async run(ctx) {
      return poll(async () => {
        const s = await readCanary(ctx.id);
        const f = fatalIf(s, { landing: true }); if (f) return f;
        const n = ctx.pr || Number(String(s.b.pr || '').match(/(\d+)\s*$/)?.[1]);
        if (!n) return { ok: false, evidence: { status: s.status, error: 'no PR yet' } };
        const pr = await gh(`/repos/{repo}/pulls/${n}`);
        if (!pr.ok) return { ok: false, evidence: { error: pr.why } };
        const ref = pr.body.head.ref; const sha = pr.body.head.sha;
        // every event: the lander starts CI itself (workflow_dispatch on the head; the workflow has no pull_request
        // trigger), and after a refused merge it pulls main in and runs CI once on that new head
        const runs = await gh(`/repos/{repo}/actions/runs?branch=${encodeURIComponent(ref)}&per_page=100`);
        if (!runs.ok) return { ok: false, evidence: { error: runs.why } };
        const list = (runs.body.workflow_runs ?? []).map((r) => ({ id: r.id, name: r.name, event: r.event, sha: r.head_sha, attempt: r.run_attempt, status: r.status, conclusion: r.conclusion || '' }));
        // CI runs once per head: the same workflow twice on one head (or a re-run attempt) is the rule broken
        const per = {}; for (const r of list) (per[`${r.name}@${r.sha}`] ??= []).push(r);
        const twice = Object.entries(per).filter(([, v]) => v.length > 1 || v.some((r) => r.attempt > 1)).map(([k]) => k);
        const onHead = list.filter((r) => r.sha === sha);
        const running = onHead.filter((r) => r.status !== 'completed');
        const red = onHead.filter((r) => r.status === 'completed' && !['success', 'skipped', 'neutral'].includes(r.conclusion));
        if (onHead.length && !running.length && !red.length) ctx.ciHead = sha;
        const ev = { pr: n, head: ref, sha, status: s.status, runs: list, ...(twice.length ? { ranMoreThanOnce: twice } : {}), ...(red.length ? { red: red.map((r) => r.name) } : {}) };
        if (twice.length) return { ok: false, fatal: true, evidence: ev };
        return { ok: onHead.length > 0 && !running.length && !red.length, evidence: ev };
      }, this.timeoutMin * 60e3);
    },
  },
  {
    name: 'merged', title: 'Lander merged it with the head pinned', timeoutMin: 60, badge: 'merged',
    async run(ctx) {
      return poll(async () => {
        const s = await readCanary(ctx.id);
        const f = fatalIf(s, { landing: true }); if (f) return f;
        const n = ctx.pr || Number(String(s.b.pr || '').match(/(\d+)\s*$/)?.[1]);
        if (!n) return { ok: false, evidence: { error: 'no PR' } };
        const pr = await gh(`/repos/{repo}/pulls/${n}`);
        if (!pr.ok) return { ok: false, evidence: { error: pr.why } };
        if (!pr.body.merged_at) return { ok: false, evidence: { pr: n, state: pr.body.state, status: s.status } };
        const head = pr.body.head.sha;
        let green = s.b.landing?.green?.head || s.b.landing?.lastMerge?.head || s.b.landed?.head || ctx.ciHead || '';
        let greenFrom = green ? 'store' : '';
        if (!green) { // no green head on record: the head CI last ran green on, from GitHub
          const runs = await gh(`/repos/{repo}/actions/runs?branch=${encodeURIComponent(pr.body.head.ref)}&per_page=100`); // every event: the lander's CI is workflow_dispatch
          const okRuns = (runs.body?.workflow_runs ?? []).filter((r) => r.status === 'completed' && ['success', 'skipped', 'neutral'].includes(r.conclusion));
          green = (okRuns.find((r) => r.head_sha === head) || okRuns[0])?.head_sha || '';
          greenFrom = green ? 'ci-runs' : '';
        }
        const pinned = !!green && green === head;
        const byHand = s.b.landing?.lastMerge?.byHand === true;
        return { ok: pinned && !byHand, fatal: !pinned || byHand, evidence: { pr: n, mergedAt: pr.body.merged_at, mergeSha: pr.body.merge_commit_sha, head, greenHead: green, greenFrom, pinned, byHand, mergedBy: pr.body.merged_by?.login || '' } };
      }, this.timeoutMin * 60e3);
    },
  },
  {
    name: 'complete', title: 'Complete, and on main', timeoutMin: 30, badge: 'complete',
    async run(ctx) {
      return poll(async () => {
        const s = await readCanary(ctx.id);
        const f = fatalIf(s, { landing: true }); if (f) return f;
        const landed = s.b.landed ?? {};
        run('git', ['fetch', '-q', 'origin', 'main'], { timeoutSec: 120 });
        const file = run('git', ['show', `origin/main:${CANARY_FILE}`], { timeoutSec: 30 });
        // the line the canary was asked to write (its detail names it; the orchestrator may have suffixed the id)
        const line = String(s.b.detail || '').match(/`(- autofix-canary-[^`]+: pipeline canary)`/)?.[1] || `- ${ctx.id}: pipeline canary`;
        const onMain = file.code === 0 && file.out.includes(line);
        const since = s.b.createdAt || new Date(Date.now() - 864e5).toISOString();
        const pub = run('git', ['log', 'origin/main', `--since=${since}`, '--format=%h %s', '--grep', ctx.id, '--fixed-strings'], { timeoutSec: 30 }).out.trim().split('\n').filter(Boolean);
        const status = S.done.includes(s.status);
        const ci = landed.ci || s.b.landing?.lastMerge?.ci || '';
        return { ok: status && onMain && ci === 'success' && pub.length > 0, evidence: { status: s.status, mergedAt: s.b.mergedAt || landed.mergedAt || '', landedSha: landed.sha || '', ci, canaryLine: line, canaryLineOnMain: onMain, publishedToMain: pub.slice(0, 5) } };
      }, this.timeoutMin * 60e3);
    },
  },
];
const stageByName = (n) => STAGES.find((s) => s.name === n);

// ------------------------------------------------------------------------------------------------- one stage

async function runStage(ctx, st) {
  const t0 = Date.now();
  const timeoutMin = ctx.opts.timeouts[st.name] ?? (Number(process.env[`AXF_CANARY_TIMEOUT_${st.name.toUpperCase()}`]) || st.timeoutMin);
  const aid = activity(ctx, 'open', ['--kind', 'test', '--title', `Pipeline canary: ${st.title}${ctx.id ? ` (${ctx.id})` : ''}`, '--cmd', `full-pipeline-test.mjs --stage ${st.name}${ctx.id ? ` --build ${ctx.id}` : ''}`]);
  let res;
  try { res = await st.run.call({ ...st, timeoutMin }, ctx); }
  catch (e) { res = { ok: false, evidence: { error: clip(e?.stack || e, 800) } }; }
  const evidence = { build: ctx.id || '', ...(res.evidence ?? {}) };
  let ok = !!res.ok;
  if (ok) { // every stage: the console shows what the store says
    const c = await checkConsole(ctx, st.badge || '');
    evidence.console = c;
    if (!c.ok) ok = false;
  }
  if (!res.ok && !res.fatal) evidence.timedOut = `${timeoutMin} min`;
  const out = { stage: st.name, ok, tookMs: Date.now() - t0, evidence };
  if (aid) {
    const text = clip(JSON.stringify(evidence), 4000);
    activity(ctx, 'log', [aid, ...(ok ? ['--output', text] : ['--error', text]), ...(ctx.pr ? ['--pr', String(ctx.pr)] : [])]);
    activity(ctx, 'close', [aid, '--state', ok ? 'pass' : 'fail']);
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
  return out;
}

// ------------------------------------------------------------------------------------------------- clean-up

/** Remove the canary and everything it made. Only names that start with autofix-canary- are touched. */
export async function cleanup(ctx) {
  const id = ctx.id; const done = [];
  if (!id || !id.startsWith(PREFIX)) return { ok: false, done, error: `refused: ${id || 'no build'} is not a canary` };
  const s = await readCanary(id).catch(() => null);
  // tmux sessions still up
  const ls = run('tmux', ['list-sessions', '-F', '#{session_name}'], { timeoutSec: 10 });
  for (const n of ls.out.split('\n').filter((x) => x.includes(id))) { run('tmux', ['kill-session', '-t', `=${n}`], { timeoutSec: 10 }); done.push(`tmux ${n}`); }
  // an open canary PR
  const { prs } = await canaryPrs(id, s?.b?.pr);
  for (const p of prs.filter((x) => x.state === 'open' && ownRef(id, x.head?.ref))) { const r = await gh(`/repos/{repo}/pulls/${p.number}`, { method: 'PATCH', body: { state: 'closed' } }); done.push(`PR #${p.number} ${r.ok ? 'closed' : `not closed: ${r.why}`}`); }
  // worktrees and local branches
  const wt = run('git', ['worktree', 'list', '--porcelain'], { timeoutSec: 30 }).out.split('\n\n');
  for (const block of wt) {
    const dir = block.match(/^worktree (.+)$/m)?.[1]; const ref = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
    if (dir && ref && ownRef(id, ref) && resolve(dir) !== ROOT) { run('git', ['worktree', 'remove', '--force', dir], { timeoutSec: 60 }); done.push(`worktree ${dir}`); }
  }
  run('git', ['worktree', 'prune'], { timeoutSec: 30 });
  const local = run('git', ['for-each-ref', '--format=%(refname:short)', `refs/heads/claude/${id}*`, `refs/heads/lander/${id}*`], { timeoutSec: 30 }).out.split('\n').filter((r) => ownRef(id, r));
  for (const r of local) { run('git', ['branch', '-D', r], { timeoutSec: 30 }); done.push(`branch ${r}`); }
  // remote branches (the lander removes merged step branches itself; this catches what is left)
  const remote = run('git', ['ls-remote', '--heads', 'origin', `claude/${id}*`, `lander/${id}*`], { timeoutSec: 60 }).out.split('\n').map((l) => l.split('\trefs/heads/')[1]).filter((r) => ownRef(id, r));
  for (const r of remote) { const x = run('git', ['push', '-q', 'origin', '--delete', r], { timeoutSec: 120 }); done.push(`origin ${r}${x.code ? ` (not deleted: ${clip(x.err, 120)})` : ''}`); }
  // the record: archived when it landed (the proof stays in the Archive), else soft-deleted (kept, restorable)
  if (s && !s.b.deleted && s.status !== 'archived') {
    const landed = S.done.includes(s.status);
    const r = landed ? pipe(['archive', id, '--by', ACTOR]) : pipe(['delete', id, '--by', ACTOR, '--why', 'pipeline canary clean-up']);
    done.push(`record ${landed ? 'archived' : 'deleted'}${r.code ? ` (refused: ${clip(r.err || r.out, 200)})` : ''}`);
  }
  return { ok: true, done };
}

// ------------------------------------------------------------------------------------------------- CLI

function parse(argv) {
  const o = { stage: '', build: '', list: false, keep: false, cleanup: false, noActivity: false, noConsole: false, priority: 'high', timeouts: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const v = () => { const x = argv[++i]; if (x == null || x.startsWith('--')) throw new Error(`${a} needs a value`); return x; };
    if (a === '--stage') o.stage = v();
    else if (a === '--build') o.build = v();
    else if (a === '--priority') o.priority = v();
    else if (a === '--timeout') { const [k, m] = v().split('='); if (!stageByName(k) || !(Number(m) > 0)) throw new Error(`--timeout <stage>=<minutes>: ${k}=${m}`); o.timeouts[k] = Number(m); }
    else if (a === '--list') o.list = true;
    else if (a === '--keep') o.keep = true;
    else if (a === '--cleanup') o.cleanup = true;
    else if (a === '--no-activity') o.noActivity = true;
    else if (a === '--no-console') o.noConsole = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (o.stage && !stageByName(o.stage)) throw new Error(`--stage is one of ${STAGES.map((s) => s.name).join(', ')}`);
  if (o.build && !o.build.startsWith(PREFIX)) throw new Error(`--build must name a canary (${PREFIX}…)`);
  return o;
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try { opts = parse(argv); } catch (e) { process.stderr.write(`full-pipeline-test: ${e.message}\n`); return 2; }
  if (opts.help) { process.stdout.write('full-pipeline-test.mjs [--stage <name>] [--build <id>] [--list] [--timeout <stage>=<min>] [--priority P] [--keep] [--cleanup] [--no-activity] [--no-console]\n'); return 0; }
  if (opts.list) { for (const s of STAGES) process.stdout.write(`${JSON.stringify({ stage: s.name, title: s.title, timeoutMin: opts.timeouts[s.name] ?? s.timeoutMin, console: !!s.badge })}\n`); return 0; }
  const ctx = { opts, id: opts.build, pr: 0, ciHead: '' };
  const t0 = Date.now();

  if (opts.cleanup && !opts.stage) {
    ctx.id ||= await newestCanary();
    const c = await cleanup(ctx);
    process.stdout.write(`${JSON.stringify({ stage: 'cleanup', ok: c.ok, tookMs: Date.now() - t0, evidence: { build: ctx.id, ...c } })}\n`);
    return c.ok ? 0 : 1;
  }

  const todo = opts.stage ? [stageByName(opts.stage)] : STAGES;
  if (opts.stage && opts.stage !== 'created' && !ctx.id) {
    ctx.id = await newestCanary();
    if (!ctx.id) { process.stdout.write(`${JSON.stringify({ stage: opts.stage, ok: false, tookMs: 0, evidence: { error: `no live ${PREFIX}… build: run the whole test, or --stage created` } })}\n`); return 1; }
  }
  const results = [];
  for (const st of todo) {
    const r = await runStage(ctx, st);
    results.push(r);
    if (!r.ok) break;
  }
  const ok = results.length === todo.length && results.every((r) => r.ok);
  let clean = null;
  if ((!opts.stage && !opts.keep) || (opts.stage && opts.cleanup)) {
    const t = Date.now(); const c = await cleanup(ctx);
    clean = { stage: 'cleanup', ok: c.ok, tookMs: Date.now() - t, evidence: { build: ctx.id, ...c } };
    process.stdout.write(`${JSON.stringify(clean)}\n`);
  }
  const failed = results.find((r) => !r.ok);
  process.stdout.write(`${JSON.stringify({ stage: 'summary', ok, tookMs: Date.now() - t0, evidence: { build: ctx.id, passed: results.filter((r) => r.ok).map((r) => r.stage), failed: failed?.stage || '', notRun: todo.slice(results.length).map((s) => s.name), cleanedUp: !!clean?.ok } })}\n`);
  return ok ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().then((code) => process.stdout.write('', () => process.exit(code)));
