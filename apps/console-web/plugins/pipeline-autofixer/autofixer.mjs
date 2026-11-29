#!/usr/bin/env node
/**
 * autofixer — the state CLI the Pipeline Autofixer's headless session records everything with (autofix@1).
 *
 * Brett, Nov 28 2026: "a headless session on the VPS that does everything needed to fix the pipeline with zero human
 * intervention, and a live UI screen to watch it."
 *
 * The session never writes a file of its own: every move it makes (its run, its task memory, each action, check and
 * test it runs, each thing it cannot get itself) is one command here, and the command is one event through the
 * autofix@1 reducer (framework/core/pipeline-autofix.mjs `step`), so the screen, REST and this CLI all see the same
 * records, badges and totals. A refused event (an illegal move, an activity that already ended) changes nothing and
 * exits 1 with the reason.
 *
 *   node apps/console-web/plugins/pipeline-autofixer/autofixer.mjs <command> [--json]
 *
 *   run start [--id <id>] [--session <s>] [--model opus|fable]     start a run (a new id once the last one ended)
 *   run heartbeat [--cost <usd so far>]                            alive; a stuck run that speaks is running again
 *   run state <starting|running|stuck|restarting|waiting-missing|passed|stopped>
 *   run stop                                                       ended without passing (running rows end skipped)
 *   task get                                                       print the task memory
 *   task set [--doing …] [--next … …] [--done … …] [--notes …]     rewrite parts of it (--next / --done repeat)
 *   task start ["…"] | task done ["…"] | task next "…" [--front] | task note "…" [--append]
 *   task reread                                                    stamp run.lastTaskReadAt, move the 20-minute clock, print it
 *   task due                                                       exit 4 when 20 minutes passed or the run is stuck, else 0
 *   activity open --kind action|check|test|fix|ci|merge|restart --title …      prints the new id
 *   activity log <id> [--cmd …] [--output …] [--error …] [--file …] [--pr N|url] [--pr-state open|merged|closed]
 *                     [--ci <run id|url>] [--ci-name …] [--ci-state running|pass|fail|skipped] [--cost usd]
 *   activity close <id> --state pass|fail|skipped [--cost usd]
 *   activity list [--all]                                          this run's rows (--all: with details)
 *   missing add --what … --kind token|key|tool --why … [--blocking]
 *                     logs it and sends ONE notification (axf.notify@1, type autofix.missing) per missing thing;
 *                     nothing else in the autofixer ever notifies Brett
 *   missing list | missing resolve <id>
 *   totals                                                         progress, pass / fail / running, cost, what is next
 *   status --json                                                  the whole state: run, task, activities, missing, totals
 *
 * Exit codes: 0 done, 1 refused or failed, 2 usage, 4 `task due`: re-read the task memory now.
 *
 * Data: every read and write goes through framework/core/data-files.mjs (`pluginData('pipeline-autofixer')`), namespace
 * plugins/pipeline-autofixer, so the mode of the namespace decides where it lives (rows in axf-data from the first
 * write; framework/spec/DATA-INVENTORY.md). Keys and their tables:
 *   runs.json                     autofix_runs        { $axf: autofix-runs@1, current, runs[] } one row per run
 *   task.json                     autofix_task        { $axf: autofix-task@1, updatedAt, rereadDueAt, doing[], done[], next[], notes }
 *                                                     (doing / done / next as rows { id, text, at, doneAt })
 *   activities/<runId>/<id>.json  autofix_activities  { id, runId, kind, title, state, startedAt, endedAt, durationMs, costUsd,
 *                                                       details { commands[], output, errors[], files[], prs[], ciRuns[] } }
 *   missing/<id>.json             autofix_missing     { id, what, kind, why, at, notified (bool), notifiedAt }
 *
 * Notification (`missing add` only): POST /api/alerts { source: autofix, key: autofix:missing:<id> }, which the
 * plugin's notify.json declares as autofix.missing, so the Notifications panel (axf.notify@1) decides how it shows and
 * pushes. Inside the console container (AXF_TOKEN set) it calls the console directly; on the host it goes through
 * `docker exec <AXF_PIPELINE_CONSOLE or axf-console>`. AXF_AUTOFIX_NOTIFY=off sends nothing (the record stays
 * un-notified and the next `missing add` of the same thing tries again); AXF_AUTOFIX_NOTIFY=print writes the alert
 * to stderr instead (tests). A thing already notified is never sent again.
 *
 * AXF_AUTOFIX_NOW (ISO time) pins the clock (tests).
 */
import { spawnSync } from 'node:child_process';
import { pluginData, listSync, removeSync, flush } from '../../../../framework/core/data-files.mjs';
import * as A from '../../../../framework/core/pipeline-autofix.mjs';

const FOLDER = 'pipeline-autofixer';
const RUNS_KEY = 'runs.json';
const TASK_KEY = 'task.json';
const RUNS_KEEP = 50;
export const EXIT = { ok: 0, refused: 1, usage: 2, due: 4 };
export const ALERT_SOURCE = 'autofix';
export const ALERT_KEY_PREFIX = 'autofix:missing:';
export const ALERT_LINK = '#/pipeline-autofixer';

const now = (env = process.env) => A.iso(env.AXF_AUTOFIX_NOW) || new Date().toISOString();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

class Usage extends Error {}

// ---------------------------------------------------------------- args

/** argv → { _: positionals, flags: { name: [values] } }. `--x v`, `--x=v`, a bare `--x` is `true`. */
export function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out._.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq < 0 ? undefined : eq);
    let v;
    if (eq >= 0) v = a.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) v = argv[++i];
    else v = true;
    (out.flags[name] ??= []).push(v);
  }
  return out;
}
const one = (args, k) => { const v = args.flags[k]; return v ? v[v.length - 1] : undefined; };
const many = (args, k) => (args.flags[k] ?? []).filter((v) => v !== true).map(String);
const has = (args, k) => args.flags[k] != null;
const text = (args, k) => { const v = one(args, k); return v === true || v == null ? undefined : String(v); };

// ---------------------------------------------------------------- store (data-files only)

/** The plugin's data, through the data layer. */
export function store(env = process.env) {
  const d = pluginData(FOLDER, env);
  const actDir = (runId) => `activities/${slug(runId) || 'run'}`;
  return {
    d,
    actKey: (runId, id) => `${actDir(runId)}/${slug(id)}.json`,
    missKey: (id) => `missing/${slug(id)}.json`,
    async runs() { const doc = await d.readJson(RUNS_KEY, null); return doc && Array.isArray(doc.runs) ? doc : { $axf: 'autofix-runs@1', current: '', runs: [] }; },
    async task() { return taskFromRows(await d.readJson(TASK_KEY, null)); },
    async activities(runId) {
      if (!runId) return [];
      const names = listSync(d.path(actDir(runId))).filter((n) => n.endsWith('.json'));
      const rows = await Promise.all(names.map((n) => d.readJson(`${actDir(runId)}/${n}`, null)));
      return rows.filter(Boolean).map(A.normActivity).filter((a) => a.id).sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.id < b.id ? -1 : 1));
    },
    async missing() {
      const names = listSync(d.path('missing')).filter((n) => n.endsWith('.json'));
      const rows = await Promise.all(names.map((n) => d.readJson(`missing/${n}`, null)));
      return rows.filter(Boolean).map(missingFromRow).filter((m) => m.id).sort((a, b) => (a.at < b.at ? -1 : 1));
    },
  };
}

/** task.json rows → the contract's task memory. */
export function taskFromRows(doc) {
  if (!doc || typeof doc !== 'object') return A.emptyTask();
  const texts = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : x?.text)).filter(Boolean) : (typeof v === 'string' && v ? [v] : []));
  const notes = Array.isArray(doc.notes) ? doc.notes.map((x) => (typeof x === 'string' ? x : x?.text || '')).filter(Boolean).join('\n') : doc.notes;
  return A.normTask({ doing: texts(doc.doing)[0] || '', done: texts(doc.done), next: texts(doc.next), notes, updatedAt: doc.updatedAt, rereadDueAt: doc.rereadDueAt });
}

/** The contract's task memory → task.json rows. Row ids are stable per text, so an entry keeps its row as it moves. */
export function taskToRows(task, prev = null, at = '') {
  const t = A.normTask(task);
  const old = {};
  for (const sec of ['doing', 'done', 'next']) for (const r of Array.isArray(prev?.[sec]) ? prev[sec] : []) if (r?.text) old[r.text] = { ...r, sec };
  const ids = new Set();
  const idOf = (s) => { let id = old[s]?.id || `t-${slug(s).slice(0, 40) || 'item'}`; let n = 2; const base = id; while (ids.has(id)) id = `${base}-${n++}`; ids.add(id); return id; };
  const row = (s, state) => {
    const o = old[s];
    const r = { id: idOf(s), text: s, state, at: o?.at || t.updatedAt || at };
    if (state === 'done') r.doneAt = o?.sec === 'done' && o.doneAt ? o.doneAt : (t.updatedAt || at);
    return r;
  };
  return {
    $axf: 'autofix-task@1', updatedAt: t.updatedAt, rereadDueAt: t.rereadDueAt,
    doing: t.doing ? [row(t.doing, 'doing')] : [], done: t.done.map((s) => row(s, 'done')), next: t.next.map((s) => row(s, 'next')), notes: t.notes,
  };
}

/** missing/<id>.json → the contract record (the table keeps `notified` as a bool, the time beside it). */
export function missingFromRow(r) {
  if (!r || typeof r !== 'object') return A.normMissing(null);
  const notified = typeof r.notified === 'string' ? r.notified : (r.notified === true ? (r.notifiedAt || r.at) : '');
  return A.normMissing({ ...r, notified });
}
export function missingToRow(m) {
  const x = A.normMissing(m);
  return { id: x.id, what: x.what, kind: x.kind, why: x.why, at: x.at, notified: !!x.notified, notifiedAt: x.notified };
}

/** A runs.json row: the contract run plus the columns the screen sorts on. */
function runRow(run, task, acts, prevRow = {}) {
  const r = A.normRun(run);
  const t = A.totals(r, acts, task);
  return {
    ...r,
    title: prevRow.title || 'Fix the pipeline',
    doing: A.normTask(task).doing,
    next: t.next,
    progress: t.progressPct / 100,
    endedAt: A.isEnded(r) ? (prevRow.state === r.state && prevRow.endedAt ? prevRow.endedAt : r.lastSeenAt) : '',
    updatedAt: r.lastSeenAt,
  };
}

/** The whole autofix@1 document for the current run. */
export async function loadState(s = store()) {
  const runs = await s.runs();
  const row = runs.runs.find((r) => r.id === runs.current) ?? null;
  const run = row ? A.normRun(row) : A.emptyRun();
  const [task, activities, missing, taskDoc] = await Promise.all([s.task(), s.activities(run.id), s.missing(), s.d.readJson(TASK_KEY, null)]);
  return { state: A.normState({ run, task, activities, missing }), runs, taskDoc };
}

/** Write back only what changed between two documents. */
export async function saveState(s, before, after, { runs, taskDoc }) {
  const writes = [];
  const runChanged = !same(before.run, after.run) || !same(before.task, after.task) || !same(before.activities, after.activities);
  if (after.run.id && runChanged) {
    writes.push(s.d.updateJson(RUNS_KEY, (doc) => {
      const d = doc && Array.isArray(doc.runs) ? doc : { $axf: 'autofix-runs@1', current: '', runs: [] };
      const i = d.runs.findIndex((r) => r.id === after.run.id);
      const row = runRow(after.run, after.task, after.activities, i >= 0 ? d.runs[i] : {});
      const list = i >= 0 ? d.runs.map((r, j) => (j === i ? row : r)) : [row, ...d.runs];
      return { ...d, $axf: 'autofix-runs@1', current: after.run.id, runs: list.slice(0, RUNS_KEEP) };
    }, runs));
  }
  if (!same(before.task, after.task)) writes.push(s.d.writeJson(TASK_KEY, taskToRows(after.task, taskDoc, after.task.updatedAt)));
  const was = new Map(before.activities.map((a) => [a.id, a]));
  for (const a of after.activities) if (!same(was.get(a.id), a)) writes.push(s.d.writeJson(s.actKey(a.runId || after.run.id, a.id), A.normActivity(a)));
  const wasM = new Map(before.missing.map((m) => [m.id, m]));
  for (const m of after.missing) if (!same(wasM.get(m.id), m)) writes.push(s.d.writeJson(s.missKey(m.id), missingToRow(m)));
  // a resolved missing thing leaves the list: its record goes
  const keep = new Set(after.missing.map((m) => m.id));
  for (const m of before.missing) if (!keep.has(m.id)) removeSync(s.d.path(s.missKey(m.id)));
  await Promise.all(writes);
}

/** Apply events in order: the first refusal stops and nothing is written. */
export async function apply(events, { s = store(), env = process.env } = {}) {
  const loaded = await loadState(s);
  let st = loaded.state;
  for (const ev of events) {
    // a function is a move the reducer has no event for (waiting-missing set by hand): it returns the next state or an error
    if (typeof ev === 'function') { const x = ev(st); if (typeof x === 'string') return { ok: false, error: x, state: loaded.state }; st = A.normState(x); continue; }
    const r = A.step(st, { at: now(env), ...ev });
    if (!r.ok) return { ok: false, error: r.error, state: loaded.state };
    st = r.state;
  }
  await saveState(s, loaded.state, st, loaded);
  return { ok: true, error: '', state: st, before: loaded.state };
}

// ---------------------------------------------------------------- notification (missing only)

/** The one alert for a missing thing (pure). */
export function missingAlert(m) {
  const x = A.normMissing(m);
  return {
    source: ALERT_SOURCE, key: `${ALERT_KEY_PREFIX}${x.id}`, severity: 'warning', link: ALERT_LINK,
    title: `Autofixer needs a ${x.kind === 'other' ? 'thing' : x.kind}: ${x.what}`.slice(0, 200),
    body: `${x.why}\nIt keeps working on everything else meanwhile. Logged on the Pipeline Autofixer screen.`.slice(0, 1500),
    meta: { kind: 'autofix.missing', type: 'autofix.missing', id: x.id, what: x.what, missingKind: x.kind, why: x.why },
  };
}

/** Send it through the console's alerts API (the notify registry gates it). true when the console took it. */
export async function sendAlert(alert, env = process.env) {
  const mode = env.AXF_AUTOFIX_NOTIFY || '';
  if (mode === 'off') return false;
  if (mode === 'print') { process.stderr.write(`${JSON.stringify(alert)}\n`); return true; }
  const port = env.AXF_CONSOLE_PORT || 7090;
  if (env.AXF_TOKEN) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/alerts`, {
        method: 'POST', headers: { Authorization: `Bearer ${env.AXF_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(alert), signal: AbortSignal.timeout(20000),
      });
      if (r.ok) return true;
    } catch { /* not inside the console: try the host route */ }
  }
  const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
  if (name === 'off') return false;
  const cmd = `curl -sf -m 20 -X POST -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${port}/api/alerts"`;
  const r = spawnSync('docker', ['exec', '-i', name, 'sh', '-c', cmd], { input: JSON.stringify(alert), encoding: 'utf8', timeout: 30e3 });
  if (r.error || r.status !== 0) return false;
  try { return JSON.parse(r.stdout) != null; } catch { return false; }
}

// ---------------------------------------------------------------- printing

const fmtUsd = (n) => `$${A.usd(n).toFixed(2)}`;
const fmtMs = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
const taskLines = (t, run, at) => [
  `Doing: ${t.doing || '(nothing)'}`,
  'Next:', ...(t.next.length ? t.next.map((x, i) => `  ${i + 1}. ${x}`) : ['  (nothing queued)']),
  `Done (${t.done.length}):`, ...t.done.slice(-15).map((x) => `  - ${x}`),
  ...(t.notes ? ['Notes:', ...t.notes.split('\n').map((x) => `  ${x}`)] : []),
  `Updated ${t.updatedAt || 'never'}; read again ${A.rereadDue(t, at, { run }) ? 'now' : `in ${A.rereadInMin(t, at, { run })} min`}.`,
];
const actLine = (a, at) => `${a.id}  ${a.state.padEnd(7)} ${a.kind.padEnd(7)} ${a.title}  (${fmtMs(A.activityDuration(a, at))}${a.costUsd ? `, ${fmtUsd(a.costUsd)}` : ''})`;
const totalsLine = (t, run) => `Run ${run.id || '(none)'} ${run.state}: ${t.progressPct}% · ${t.pass} pass, ${t.fail} fail, ${t.running} running · ${fmtUsd(t.costUsd)} · next: ${t.next || '(nothing queued)'}`;

/** status --json: everything the screen and REST show. */
export function statusOf(st, at) {
  const s = A.normState(st);
  return {
    ...s, at, totals: A.totals(s.run, s.activities, s.task),
    reread: { due: A.rereadDue(s.task, at, { run: s.run }), inMin: A.rereadInMin(s.task, at, { run: s.run }), lastTaskReadAt: s.run.lastTaskReadAt },
    stale: A.isStale(s.run, at), live: A.isLive(s.run),
  };
}

// ---------------------------------------------------------------- commands

const RUN_STATE_EVENT = { starting: 'run-start', running: 'resume', stuck: 'stuck', restarting: 'restart', passed: 'pass', stopped: 'stop' };

async function cmdRun(args, ctx) {
  const [, sub, arg] = args._;
  const at = now(ctx.env);
  if (sub === 'start') {
    const { state } = await loadState(ctx.s);
    const id = text(args, 'id') || (state.run.id && !A.isEnded(state.run) ? state.run.id : `run-${at.replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}`);
    const r = await apply([{ type: 'run-start', id, session: text(args, 'session') || ctx.env.CLAUDE_SESSION_ID || '', model: text(args, 'model') || ctx.env.AXF_AUTOFIX_MODEL || 'opus' }], ctx);
    return r.ok ? ctx.out(r.state.run, `Run ${r.state.run.id} started (${r.state.run.model}). Read the task memory first: task reread.`) : ctx.refuse(r.error);
  }
  if (sub === 'heartbeat') {
    const cost = text(args, 'cost');
    const r = await apply([{ type: 'heartbeat', ...(cost != null ? { costUsd: Number(cost) } : {}) }], ctx);
    if (!r.ok) return ctx.refuse(r.error);
    const due = A.rereadDue(r.state.task, at, { run: r.state.run });
    return ctx.out({ run: r.state.run, rereadDue: due }, `Alive: ${r.state.run.state}, ${fmtUsd(r.state.run.costUsd)}.${due ? ' Task memory is due: task reread.' : ''}`);
  }
  if (sub === 'stop') {
    const r = await apply([{ type: 'stop' }], ctx);
    return r.ok ? ctx.out(r.state.run, `Run ${r.state.run.id} stopped.`) : ctx.refuse(r.error);
  }
  if (sub === 'state') {
    if (!A.RUN_STATES.includes(arg)) throw new Usage(`run state: one of ${A.RUN_STATES.join(' | ')}`);
    if (arg === 'waiting-missing') {
      // no event of its own: a run waits only when something is missing (missing add --blocking does it in one go)
      const r = await apply([{ type: 'heartbeat' }, (st) => {
        if (!st.missing.length) return 'run state waiting-missing: nothing is missing (missing add --blocking …)';
        if (st.run.state !== arg && !A.canMove(st.run.state, arg)) return `run state: a ${st.run.state} run cannot wait`;
        return { ...st, run: { ...st.run, state: arg } };
      }], ctx);
      return r.ok ? ctx.out(r.state.run, `Run ${r.state.run.id}: waiting-missing.`) : ctx.refuse(r.error);
    }
    const { state } = await loadState(ctx.s);
    const ev = arg === 'starting' ? { type: 'run-start', id: state.run.id } : { type: RUN_STATE_EVENT[arg] };
    const r = await apply([ev], ctx);
    return r.ok ? ctx.out(r.state.run, `Run ${r.state.run.id}: ${r.state.run.state}.`) : ctx.refuse(r.error);
  }
  throw new Usage('run start | heartbeat | state <s> | stop');
}

async function cmdTask(args, ctx) {
  const [, sub, ...rest] = args._;
  const at = now(ctx.env);
  const item = rest.join(' ').trim();
  const show = (st, head = '') => ctx.out({ task: st.task, lastTaskReadAt: st.run.lastTaskReadAt, rereadDue: A.rereadDue(st.task, at, { run: st.run }) },
    [head, ...taskLines(st.task, st.run, at)].filter(Boolean).join('\n'));
  if (sub === 'get') { const { state } = await loadState(ctx.s); return show(state); }
  if (sub === 'due') {
    const { state } = await loadState(ctx.s);
    const stuck = state.run.state === 'stuck' || A.isStale(state.run, at);
    const due = A.rereadDue(state.task, at, { run: state.run, stuck });
    const timeUp = A.rereadDue(state.task, at);
    const why = !due ? `Not due: read again in ${A.rereadInMin(state.task, at, { run: state.run })} min.`
      : timeUp ? `Due: ${state.run.lastTaskReadAt ? '20 minutes passed' : 'never read this run'}. Run task reread.` : 'Due: the run is stuck. Run task reread.';
    ctx.out({ due, stuck, rereadDueAt: state.task.rereadDueAt, lastTaskReadAt: state.run.lastTaskReadAt }, why);
    return due ? EXIT.due : EXIT.ok;
  }
  if (sub === 'reread') {
    const r = await apply([{ type: 'task-read' }], ctx);
    return r.ok ? show(r.state, `Task memory read at ${r.state.run.lastTaskReadAt}. Stay on it.`) : ctx.refuse(r.error);
  }
  let ev;
  if (sub === 'set') {
    const patch = {};
    if (has(args, 'doing')) patch.doing = text(args, 'doing') ?? '';
    if (has(args, 'next')) patch.next = many(args, 'next');
    if (has(args, 'done')) patch.done = many(args, 'done');
    if (has(args, 'notes')) patch.notes = text(args, 'notes') ?? '';
    if (!Object.keys(patch).length) throw new Usage('task set --doing … --next … [--done …] [--notes …]');
    ev = { type: 'task-set', task: patch };
  } else if (sub === 'start') ev = { type: 'task-start', item };
  else if (sub === 'done') ev = { type: 'task-done', item: item || text(args, 'item') || '' };
  else if (sub === 'next') { const items = [...(item ? [item] : []), ...many(args, 'item')]; if (!items.length) throw new Usage('task next "…" [--front]'); ev = { type: 'task-next', items, front: has(args, 'front') }; }
  else if (sub === 'note') ev = { type: 'task-note', text: item, append: has(args, 'append') };
  else throw new Usage('task get | set --doing … --next … | start | done "…" | next "…" | note "…" | reread | due');
  const r = await apply([ev], ctx);
  return r.ok ? show(r.state) : ctx.refuse(r.error);
}

function detailsOf(args) {
  const prState = text(args, 'pr-state');
  const ciState = text(args, 'ci-state');
  if (prState && !A.PR_STATES.includes(prState)) throw new Usage(`--pr-state: ${A.PR_STATES.filter(Boolean).join(' | ')}`);
  if (ciState && !A.ACTIVITY_STATES.includes(ciState)) throw new Usage(`--ci-state: ${A.ACTIVITY_STATES.join(' | ')}`);
  const prs = many(args, 'pr').map((v) => {
    const p = /^#?\d+$/.test(v) ? { number: Number(v.replace('#', '')) } : { url: v };
    return { ...p, ...(prState ? { state: prState } : {}) };
  });
  const ciName = text(args, 'ci-name');
  const ciRuns = many(args, 'ci').map((v) => ({ ...(/^https?:/.test(v) ? { url: v, id: /\/runs\/(\d+)/.exec(v)?.[1] || '' } : { id: v }), ...(ciName ? { name: ciName } : {}), ...(ciState ? { state: ciState } : {}) }));
  return { commands: many(args, 'cmd'), output: many(args, 'output').join('\n'), errors: many(args, 'error'), files: many(args, 'file'), prs, ciRuns };
}

async function cmdActivity(args, ctx) {
  const [, sub, id] = args._;
  const at = now(ctx.env);
  if (sub === 'open') {
    const kind = text(args, 'kind') || 'action';
    const title = text(args, 'title');
    if (!A.ACTIVITY_KINDS.includes(kind)) throw new Usage(`--kind: ${A.ACTIVITY_KINDS.join(' | ')}`);
    if (!title) throw new Usage('activity open --kind … --title …');
    const { state } = await loadState(ctx.s);
    let n = state.activities.length + 1; let aid;
    do aid = `a-${String(n++).padStart(4, '0')}`; while (state.activities.some((a) => a.id === aid));
    const d = detailsOf(args);
    const r = await apply([{ type: 'activity-start', activity: { id: aid, kind, title, details: d } }], ctx);
    if (!r.ok) return ctx.refuse(r.error);
    ctx.out(r.state.activities.find((a) => a.id === aid), aid, { plain: true });
    return EXIT.ok;
  }
  if (sub === 'log' || sub === 'close') {
    if (!id) throw new Usage(`activity ${sub} <id> …`);
    const cost = text(args, 'cost');
    const details = detailsOf(args);
    let ev;
    if (sub === 'log') ev = { type: 'activity-detail', id, details, ...(cost != null ? { costUsd: Number(cost) } : {}) };
    else {
      const st = text(args, 'state');
      if (!['pass', 'fail', 'skipped'].includes(st)) throw new Usage('activity close <id> --state pass|fail|skipped [--cost usd]');
      ev = { type: 'activity-end', id, state: st, details, ...(cost != null ? { costUsd: Number(cost) } : {}) };
    }
    const r = await apply([ev], ctx);
    if (!r.ok) return ctx.refuse(r.error);
    const a = r.state.activities.find((x) => x.id === id);
    return ctx.out(a, actLine(a, at));
  }
  if (sub === 'list') {
    const { state } = await loadState(ctx.s);
    return ctx.out(state.activities, state.activities.length ? state.activities.map((a) => actLine(a, at)).join('\n') : 'No activities in this run yet.');
  }
  throw new Usage('activity open | log <id> | close <id> | list');
}

async function cmdMissing(args, ctx) {
  const [, sub, id] = args._;
  if (sub === 'add') {
    const what = text(args, 'what'); const kind = text(args, 'kind'); const why = text(args, 'why');
    if (!what || !why || !['token', 'key', 'tool'].includes(kind)) throw new Usage('missing add --what … --kind token|key|tool --why … [--blocking]');
    const mid = A.missingId(kind, what);
    const r = await apply([{ type: 'missing', missing: { id: mid, what, kind, why }, blocking: has(args, 'blocking') }], ctx);
    if (!r.ok) return ctx.refuse(r.error);
    let m = r.state.missing.find((x) => x.id === mid);
    let sent = false;
    if (!m.notified) {
      sent = await sendAlert(missingAlert(m), ctx.env);
      if (sent) { const n = await apply([{ type: 'missing-notified', id: mid }], ctx); if (n.ok) m = n.state.missing.find((x) => x.id === mid); }
    }
    const line = m.notified ? (sent ? `Logged ${mid}; Brett was told (autofix.missing). Keep working on everything else.` : `Logged ${mid}; Brett was already told ${m.notified}. Not sent again.`)
      : `Logged ${mid}; the notification did not go out (it is tried again on the next missing add). Keep working on everything else.`;
    return ctx.out({ missing: m, sent }, line);
  }
  if (sub === 'list') {
    const { state } = await loadState(ctx.s);
    return ctx.out(state.missing, state.missing.length ? state.missing.map((m) => `${m.id}  ${m.kind}  ${m.what}: ${m.why}${m.notified ? ` (told ${m.notified})` : ' (not told yet)'}`).join('\n') : 'Nothing missing.');
  }
  if (sub === 'resolve') {
    if (!id) throw new Usage('missing resolve <id>');
    const r = await apply([{ type: 'missing-resolved', id }], ctx);
    return r.ok ? ctx.out({ resolved: id, run: r.state.run }, `${id} resolved.`) : ctx.refuse(r.error);
  }
  throw new Usage('missing add --what … --kind token|key|tool --why … | list | resolve <id>');
}

const HELP = `autofixer: the Pipeline Autofixer's state CLI (autofix@1)
  run start|heartbeat [--cost]|state <s>|stop
  task get|set --doing … --next …|start|done "…"|next "…"|note "…"|reread|due (exit 4 = re-read now)
  activity open --kind action|check|test|fix|ci|merge|restart --title …   (prints the id)
  activity log <id> --cmd … --output … --error … --file … --pr N --ci <run>
  activity close <id> --state pass|fail|skipped [--cost usd]
  missing add --what … --kind token|key|tool --why … [--blocking] | list | resolve <id>
  totals | status --json        (--json on any command)`;

/** Run one command. Returns the exit code; output goes through `write` (stdout by default). */
export async function main(argv = process.argv.slice(2), { env = process.env, write = (s) => process.stdout.write(s), writeErr = (s) => process.stderr.write(s), s } = {}) {
  const args = parseArgs(argv);
  const json = has(args, 'json');
  const ctx = {
    env, s: s ?? store(env),
    out(data, line, { plain = false } = {}) { write(json && !plain ? `${JSON.stringify(data, null, 2)}\n` : `${json ? JSON.stringify(data) : line}\n`); return EXIT.ok; },
    refuse(error) { if (json) write(`${JSON.stringify({ ok: false, error })}\n`); else writeErr(`autofixer: ${error}\n`); return EXIT.refused; },
  };
  const at = now(env);
  try {
    switch (args._[0]) {
      case 'run': return await cmdRun(args, ctx);
      case 'task': return await cmdTask(args, ctx);
      case 'activity': return await cmdActivity(args, ctx); // axf-not-plugin:activity (a CLI command)
      case 'missing': return await cmdMissing(args, ctx);
      case 'totals': { const { state } = await loadState(ctx.s); const t = A.totals(state.run, state.activities, state.task); return ctx.out(t, totalsLine(t, state.run)); }
      case 'status': {
        const { state } = await loadState(ctx.s); const st = statusOf(state, at);
        return ctx.out(st, [totalsLine(st.totals, st.run), ...taskLines(st.task, st.run, at), ...st.activities.slice(-10).map((a) => actLine(a, at)), ...st.missing.map((m) => `Missing: ${m.what} (${m.kind})`)].join('\n'));
      }
      case undefined: case 'help': case '--help': write(`${HELP}\n`); return args._[0] ? EXIT.ok : EXIT.usage;
      default: throw new Usage(`unknown command "${args._[0]}"\n${HELP}`);
    }
  } catch (e) {
    if (e instanceof Usage) { writeErr(`autofixer: ${e.message}\n`); return EXIT.usage; }
    writeErr(`autofixer: ${e.code ? `${e.code}: ` : ''}${e.message}\n`);
    return EXIT.refused;
  } finally {
    await flush();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => { process.exitCode = code; });
}
