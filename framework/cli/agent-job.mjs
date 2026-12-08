#!/usr/bin/env node
/**
 * agent-job: hand a job (job-type@1, framework/assets/job-type/) to a hired agent instead of spinning up an anonymous
 * one-off build (Brett, Nov 1 2026). Every agent on the job crew is an all-rounder (Nov 3 2026): any agent holding the
 * skills a job type needs can take it, and every headless session is booked on a named agent before it starts.
 *
 *   node framework/cli/agent-job.mjs <job-type> [--input k=v]… [--agent <id>] [--dry-run] [--json]
 *        picks a free agent who can take it (home job first, then least busy) or the one --agent names, writes the brief from the job type's template
 *        (the agent gets only that brief and its own short notes), launches it through deploy/claude-headless.sh with
 *        the session named <agent>-<job>, and records the run on the agent (history, stats, cost)
 *   node framework/cli/agent-job.mjs <job-type> … [--queued-by <who> --said "<their words>"]
 *        a job type that changes code (`changesCode: true`) is never launched from here: it is written to the builds
 *        store as a pending Pipeline 2.0 build, and the pipeline takes it from there (the build ID gate, the split, the
 *        Queue, its sessions, the lander). --queued-by and --said record who asked for it and their words
 *   node framework/cli/agent-job.mjs list | due [--run] | event <name> [--run] | sweep | hire <job-type>
 *   node framework/cli/agent-job.mjs book --name <slug> [--agent <id>] [--job <type>] [--sh]   (deploy/claude-headless.sh)
 *   node framework/cli/agent-job.mjs assign <build-name> [--agent <id>]   attach a running or finished build to an agent
 *
 * Nobody can take the job type: exit 3 with "UNASSIGNED" (the Breakroom offers a one-tap hire).
 * The handler is found by capability (a console plugin providing service:agent-jobs@1 with jobs.mjs), never by folder.
 *
 * Agent jobs are builds store records (rule 57, Dec 7 2026). Every job started here is one record in the ONE builds
 * store (framework/cli/builds-store.mjs): `kind: 'agent-job'`, `jobType`, `agent`, `cost { predictedUsd, actualUsd }`.
 *   - A job that does not change code is launched as before and its record is written when it starts (`startedAt`, the
 *     agent, the cap as the predicted cost) and closed when the sweep books the run (`finishedAt`, the actual cost, how
 *     it ended). The record sits in `archived` from the start: that status is at rest, so the dispatcher, the watchdogs
 *     and the lander never act on a job that is not theirs. Whether it runs is startedAt without finishedAt.
 *   - A job that changes code becomes a Pipeline 2.0 build (`flow: 'pipeline-2'`) with the brief as its detail and a
 *     build ID from the one maker (framework/cli/build-id.mjs). The pipeline splits it, books its agents and lands it;
 *     the same open job is never filed twice.
 * A headless session booked here (`book`, `assign`) belongs to a build that already has its record: none is added.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JOB_TYPE, jobInputs, normalizeJobType, renderJobBrief, timeWords } from '../core/engines/job-type-rules.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The plugin folder that provides service:agent-jobs@1 and ships jobs.mjs, or null. */
export function findJobs(root = ROOT) {
  const plugins = join(root, 'apps/console-web/plugins');
  if (!existsSync(plugins)) return null;
  for (const n of readdirSync(plugins).sort()) {
    const d = join(plugins, n);
    try { if (JSON.parse(readFileSync(join(d, 'plugin.json'), 'utf8')).provides?.includes('service:agent-jobs@1') && existsSync(join(d, 'jobs.mjs'))) return d; } catch { /* not a plugin */ }
  }
  return null;
}

/* ------------------------------------------------------------------ the record (pure) */

export const JOB_KIND = 'agent-job';
export const JOB_SOURCE = 'agent-job';
/** Who writes these records (the journal's `by`, the notes' `by`). */
export const JOB_WRITER = 'agent-job';
export const JOB_FLOW = 'pipeline-2';
/** A direct job's record is at rest from the start: no pipeline engine acts on an archived record. */
export const JOB_REST_STATUS = 'archived';
/** Statuses in which a queued job is over: the same job may be filed again. */
export const JOB_CLOSED = Object.freeze(['landed', 'archived', 'failed', 'rejected']);
/** The Plan Studio group a queued job's plan is filed in. */
export const JOB_PLAN_GROUP = 'Agent jobs';
const BUILD_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MODEL_NAME = { opus: 'Opus', fable: 'Fable' };

const str = (v, max = 400) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const usd = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v * 1e6) / 1e6 : null);
/** { predictedUsd, actualUsd } with only the amounts that are known, or null. */
export function jobCost(predicted, actual) {
  const out = {}; const p = usd(predicted); const a = usd(actual);
  if (p !== null && p > 0) out.predictedUsd = p;
  if (a !== null) out.actualUsd = a;
  return Object.keys(out).length ? out : null;
}

/** The job types that change code (they go through the pipeline queue), from a list of loaded types. */
export const changesCode = (jt) => jt?.data?.changesCode === true;

/** The builds store id of a run: the run id when it is a build id, else its job type cut so the stamp still fits. */
export function recordIdOf(runId) {
  const id = str(runId, 200).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (BUILD_ID_RE.test(id)) return id;
  const m = /^(.*?)(-\d{4}-\d{2}-\d{2}-\d{4})$/.exec(id);
  return m ? `${m[1].slice(0, 40 - m[2].length).replace(/-+$/, '')}${m[2]}` : id.slice(0, 40).replace(/-+$/, '');
}

const inputsLine = (values) => Object.entries(values ?? {}).filter(([, v]) => v).map(([k, v]) => `${k}=${str(v, 120)}`).join(', ');

/**
 * The record of a job that was launched directly (it changes no code): one build at rest that says who ran what, when
 * and for how much. `run` = the swarm's run (swarm-run@1, kind job); `jt` = its job type (may be null: a type since removed).
 */
export function runRecord(run, jt = null, { agentName = '' } = {}) {
  const name = str(jt?.name, 80) || str(run.jobType, 60);
  const who = str(agentName, 80) || str(run.agent, 60);
  const at = str(run.startedAt, 40);
  const cost = jobCost(jt?.data?.budget?.usd, null);
  const given = inputsLine(run.inputs);
  return {
    id: recordIdOf(run.jobId),
    title: `${name} (${who})`.slice(0, 300),
    category: JOB_KIND,
    detail: [`Agent job ${str(run.jobType, 60)}, run ${str(run.jobId, 120)}.`, given ? `Inputs: ${given}.` : '', run.reportPath ? `Report: ${str(run.reportPath, 300)}.` : '', `Session axf-${str(run.session, 80)}, model ${str(run.model, 20)}.`].filter(Boolean).join('\n'),
    status: JOB_REST_STATUS,
    source: JOB_SOURCE,
    kind: JOB_KIND,
    jobType: str(run.jobType, 60),
    agent: str(run.agent, 60),
    ...(cost ? { cost } : {}),
    startedAt: at,
    createdAt: at,
    updatedAt: at,
    changedBy: JOB_WRITER,
    notes: [{ text: `Started on ${who} (${str(run.model, 20)}), session axf-${str(run.session, 80)}.`, at, by: JOB_WRITER }],
    steps: [],
  };
}

const ENDED_NOTE = /^Ended: /;
/** Is this record a direct job that has not been closed yet? */
export const isOpenRun = (b) => !!b && !b.deleted && b.source === JOB_SOURCE && b.status === JOB_REST_STATUS && !(b.notes ?? []).some((n) => ENDED_NOTE.test(n.text ?? ''));

/** The record of a run that ended: when, how, what it cost. Returns a new record; `b` is not changed. */
export function closeRecord(b, run) {
  const at = str(run.endedAt, 40) || new Date().toISOString();
  const actual = usd(run.reportedCost);
  const cost = jobCost(b.cost?.predictedUsd, actual);
  const how = `${str(run.status, 20) || 'ended'}${run.reason ? ` (${str(run.reason, 300)})` : ''}`;
  return {
    ...b,
    ...(cost ? { cost } : {}),
    finishedAt: at,
    updatedAt: at,
    changedBy: JOB_WRITER,
    notes: [...(b.notes ?? []), { text: `Ended: ${how}${actual !== null ? `, $${actual.toFixed(2)}` : ''}${run.turns ? `, ${run.turns} turns` : ''}.`, at, by: JOB_WRITER }],
  };
}

/** The title of a queued job: the job's name and what it was asked to do (also what tells two open jobs apart). */
export function queuedTitle(jt, values) {
  const given = inputsLine(values);
  return `${jt.name}${given ? `: ${given}` : ''}`.slice(0, 300);
}

/**
 * The record of a job that changes code: a Pipeline 2.0 build, entered at `pending` like every build (the pipeline
 * splits it and moves it to the Queue). `id` comes from the build-id maker; `queuedBy` / `queuedSaid` say who asked.
 */
export function queuedRecord(jt, { id, values = {}, brief = '', at = new Date().toISOString(), queuedBy = '', queuedSaid = '', model = '' } = {}) {
  const cost = jobCost(jt.data.budget.usd, null);
  const by = str(queuedBy, 80).trim();
  return {
    id,
    title: queuedTitle(jt, values),
    category: JOB_KIND,
    detail: str(brief, 8000),
    status: 'pending',
    flow: JOB_FLOW,
    source: JOB_SOURCE,
    kind: JOB_KIND,
    jobType: jt.id,
    ...(cost ? { cost } : {}),
    ...(by ? { queuedBy: by, queuedAt: at, ...(str(queuedSaid).trim() ? { queuedSaid: str(queuedSaid, 4000) } : {}) } : {}),
    createdAt: at,
    updatedAt: at,
    changedBy: by || JOB_WRITER,
    notes: [{ text: `Agent job ${jt.id} (${MODEL_NAME[model || jt.data.model] ?? 'Opus'}): it changes code, so it runs through the pipeline${by ? ` (asked for by ${by})` : ''}.`, at, by: JOB_WRITER }],
    steps: [],
  };
}

/** The brief of a queued job: the type's template with the inputs filled (no agent yet: the pipeline books one). */
export function queuedBrief(jt, given = {}, at = new Date().toISOString()) {
  const { values, missing } = jobInputs(jt.data, given);
  if (missing.length) throw new Error(`${jt.name} needs ${missing.map((m) => `--input ${m}=…`).join(' ')}`);
  const runId = `job-${jt.id}-${timeWords(at).stamp}`;
  return { values, runId, ...renderJobBrief(jt.data, values, { at, jobType: jt.id, jobName: jt.name, runId }) };
}

/* ------------------------------------------------------------------ the store (IO) */

const storeMods = async () => ({ BS: await import('./builds-store.mjs'), core: await import('../plan/builds-store-core.mjs') });
/** A record in the store's shape that keeps the agent-job fields this checkout's store code does not name yet. */
const shaped = (core, rec, at) => ({ ...rec, ...core.normBuild(rec, { now: at }) });

/** Write the records of runs that just started (one store write). Returns the ids written. */
export async function recordRuns(runs, { types = [], agents = {}, mods = null } = {}) {
  if (!runs.length) return [];
  const { BS, core } = mods ?? await storeMods();
  const written = [];
  BS.withStore((store) => {
    for (const run of runs) {
      const rec = runRecord(run, types.find((t) => t.id === run.jobType) ?? null, { agentName: agents[run.agent] });
      if (!BUILD_ID_RE.test(rec.id) || store.builds.some((b) => b.id === rec.id)) continue;
      store.builds.push(shaped(core, rec, rec.createdAt)); written.push(rec.id);
    }
    return store;
  }, { by: JOB_WRITER, action: 'agent-job-start', note: runs.map((r) => r.jobId).join(', ').slice(0, 300) });
  return written;
}

/** Close the records of runs the sweep has booked (ended runs whose record is still open). Returns the ids closed. */
export async function closeRuns(runs, { mods = null } = {}) {
  const ended = new Map(runs.filter((r) => r && r.kind === 'job' && !r.build && r.endedAt).map((r) => [recordIdOf(r.jobId), r]));
  if (!ended.size) return [];
  const { BS, core } = mods ?? await storeMods();
  const due = BS.loadStore().builds.filter((b) => isOpenRun(b) && ended.has(b.id)).map((b) => b.id);
  if (!due.length) return [];
  const closed = [];
  BS.withStore((store) => {
    store.builds = store.builds.map((b) => {
      if (!due.includes(b.id) || !isOpenRun(b)) return b;
      const next = closeRecord(b, ended.get(b.id)); closed.push(b.id);
      return { ...next, ...core.normBuild(next, { now: next.updatedAt }), ...(next.cost ? { cost: next.cost } : {}), finishedAt: next.finishedAt, kind: b.kind };
    });
    return store;
  }, { by: JOB_WRITER, action: 'agent-job-end', note: due.join(', ').slice(0, 300) });
  return closed;
}

/**
 * File a job that changes code as a build (never launched from here). → { ok, queued, build, status, existing }.
 * `makeId` makes the build ID (default: the one maker, with its plan in Plan Studio under "Agent jobs").
 */
export async function queueJob(jt, { inputs = {}, at = new Date().toISOString(), queuedBy = '', queuedSaid = '', model = '', dry = false, makeId = null, mods = null } = {}) {
  if (!changesCode(jt)) throw new Error(`${jt.name} does not change code: it is launched directly`);
  if (str(queuedSaid).trim() && !str(queuedBy).trim()) throw new Error('--said needs --queued-by <who>');
  const b = queuedBrief(jt, inputs, at);
  const title = queuedTitle(jt, b.values);
  const { BS, core } = mods ?? await storeMods();
  const open = BS.loadStore().builds.find((x) => !x.deleted && x.source === JOB_SOURCE && x.title === title && !JOB_CLOSED.includes(x.status));
  if (open) return { ok: true, queued: true, existing: true, jobType: jt.id, build: open.id, status: open.status, why: 'the same job is already in the pipeline' };
  if (dry) return { ok: true, dry: true, queued: true, jobType: jt.id, title, status: 'pending', brief: { text: b.text, report: b.report, group: b.group } };
  const made = await (makeId ?? (async (o) => (await import('./build-id.mjs')).requestBuildId(o)))({ title, body: b.text, via: 'cli', by: JOB_WRITER, under: JOB_PLAN_GROUP });
  if (!BUILD_ID_RE.test(made?.id ?? '')) throw new Error('no build ID was made: the job was not filed');
  const rec = queuedRecord(jt, { id: made.id, values: b.values, brief: b.text, at, queuedBy, queuedSaid, model });
  let status = rec.status;
  BS.withStore((store) => {
    const i = store.builds.findIndex((x) => x.id === rec.id);
    // the plan's own record may be there already (Plan Studio): the job's fields go on it, its status stays its own
    if (i >= 0) { const was = store.builds[i]; status = was.status; store.builds[i] = { ...was, ...shaped(core, { ...rec, status: was.status, createdAt: was.createdAt, notes: [...(was.notes ?? []), ...rec.notes], steps: was.steps }, at) }; }
    else store.builds.push(shaped(core, rec, at));
    return store;
  }, { by: str(queuedBy, 80).trim() || JOB_WRITER, action: 'agent-job-queue', note: `${jt.id} → ${rec.id}` });
  return { ok: true, queued: true, existing: false, jobType: jt.id, build: rec.id, status };
}

/* ------------------------------------------------------------------ the command */

const VALUED = ['--input', '--agent', '--name', '--job', '--cwd', '--log', '--model', '--session', '--queued-by', '--said'];
const PASSIVE = ['list', 'sweep', 'hire', 'book', 'assign'];
/** --input k=v pairs → { k: v }. */
export function parseInputs(args) {
  const o = {};
  args.forEach((a, i) => { if (a === '--input' && args[i + 1]) { const [k, ...v] = args[i + 1].split('='); o[k] = v.join('='); } });
  return o;
}
/** The arguments without this file's own flags (the plugin's command does not know them). */
const withoutOwn = (argv) => argv.filter((a, i) => !['--queued-by', '--said'].includes(a) && !['--queued-by', '--said'].includes(argv[i - 1]));
const warn = (what, e) => console.error(`agent-job: ${what}: ${str(e?.message || e, 300)}`);

/** The job types as the plugin loads them, else read here (same normalizer). */
function loadTypes(jobs, root = ROOT) {
  if (typeof jobs?.loadTypes === 'function') return jobs.loadTypes();
  const d = process.env.AXF_JOB_TYPES_DIR || join(root, 'framework/assets/job-type');
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => { try { return JSON.parse(readFileSync(join(d, f), 'utf8')); } catch { return null; } })
    .filter((a) => a?.type === JOB_TYPE && typeof a.id === 'string').map((a) => ({ id: a.id, name: str(a.name, 80) || a.id, data: normalizeJobType(a.data) }));
}

/**
 * `deps` (tests): { jobs (the plugin's jobs module), loadRuns, agents ({ id: name }), mods ({ BS, core }), makeId }.
 * By default the plugin is found by capability and the store is the real one.
 */
export async function main(argv = process.argv.slice(2), deps = {}) {
  let jobs = deps.jobs ?? null; let loadRuns = deps.loadRuns ?? null; let agents = deps.agents ?? null;
  if (!jobs) {
    const owner = findJobs();
    if (!owner) { console.error('agent-job: no console plugin provides agent-jobs@1 here (agent swarm removed?); nothing run'); process.exitCode = 1; return; }
    jobs = await import(pathToFileURL(join(owner, 'jobs.mjs')).href);
    if (existsSync(join(owner, 'swarm.mjs'))) {
      const swarm = await import(pathToFileURL(join(owner, 'swarm.mjs')).href);
      loadRuns ??= swarm.loadRuns;
      agents ??= (() => { try { return Object.fromEntries(swarm.loadRoster().agents.map((a) => [a.id, a.name])); } catch { return {}; } })();
    }
  }
  loadRuns ??= () => []; agents ??= {};
  const mods = deps.mods ?? null;
  const json = argv.includes('--json'); const args = argv.filter((a) => a !== '--json');
  const out = (o, text) => console.log(json ? JSON.stringify(o) : text);
  const flag = (f) => args.includes(f);
  const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] ?? '' : ''; };
  const pos = args.filter((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1]));
  const [cmd = 'list', ...rest] = pos;
  const jobRuns = () => loadRuns().filter((r) => r && r.kind === 'job' && !r.build);
  const types = () => loadTypes(jobs);
  /** Run `fn` (it may launch jobs), then write the records of the runs it started. A store that cannot be written never undoes a launch. */
  const recording = async (fn) => {
    const before = new Set(jobRuns().map((r) => r.jobId));
    try { return await fn(); }
    finally {
      const started = jobRuns().filter((r) => !before.has(r.jobId));
      try { const ids = await recordRuns(started, { types: types(), agents, mods }); if (ids.length && !json) console.log(`builds store: ${ids.join(', ')}`); }
      catch (e) { warn(`${started.map((r) => r.jobId).join(', ')} started, but its builds store record was not written`, e); }
    }
  };
  const closing = async () => { try { return await closeRuns(loadRuns(), { mods }); } catch (e) { warn('finished jobs were not closed in the builds store', e); return []; } };
  const queue = (jt, inputs) => queueJob(jt, { inputs, queuedBy: val('--queued-by'), queuedSaid: val('--said'), model: val('--model'), dry: flag('--dry-run'), makeId: deps.makeId ?? null, mods });
  const queuedText = (r) => (r.dry ? `would go to the pipeline as "${r.title}" (${r.status})\n\n${r.brief.text}` : `${r.jobType}: build ${r.build} is ${r.status} in the pipeline${r.existing ? ' (already filed)' : ''}`);

  if (PASSIVE.includes(cmd)) {
    await jobs.main(withoutOwn(argv));
    if (cmd === 'list' || cmd === 'sweep' || cmd === 'assign') await closing();
    return;
  }
  if ((cmd === 'due' || cmd === 'event') && !flag('--run')) return jobs.main(withoutOwn(argv));
  if (cmd === 'due' || cmd === 'event') {
    const inputs = parseInputs(args); const all = types();
    const ids = cmd === 'due' ? jobs.list().filter((j) => j.due).map((j) => j.id) : all.filter((t) => t.data.trigger.kind === 'event' && t.data.trigger.event === rest[0]).map((t) => t.id);
    const res = await recording(async () => {
      const r = [];
      for (const id of ids) {
        const jt = all.find((t) => t.id === id);
        try { r.push({ id, ...(changesCode(jt) ? await queue(jt, inputs) : jobs.run(id, { inputs })) }); } catch (e) { r.push({ id, ok: false, why: e.message }); }
      }
      return r;
    });
    await closing();
    const text = res.map((x) => `${x.id}${x.ok === false ? ` ! ${x.why}` : x.queued ? ` → build ${x.build} (${x.status})` : ''}`).join('\n');
    return cmd === 'due' ? out({ ok: true, due: res }, text || 'nothing due') : out({ ok: true, jobs: res }, text || `no job types for ${rest[0]}`);
  }
  const typeId = cmd === 'run' ? rest[0] : cmd;
  if (!typeId) throw new Error('which job type? (agent-job.mjs list)');
  const jt = types().find((t) => t.id === typeId);
  if (jt && changesCode(jt)) { const r = await queue(jt, parseInputs(args)); return out(r, queuedText(r)); }
  await recording(() => jobs.main(withoutOwn(argv)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error(`agent-job: ${e.message}`);
    process.exit(2);
  });
}
