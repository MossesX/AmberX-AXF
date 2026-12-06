#!/usr/bin/env node
/**
 * overrun-check — flag Pipeline 2.0 steps that run far past their size (fix-step-exit-lock-jam, item 5).
 *
 * A step the splitter sized at 30 minutes or less that has been building for more than 45 minutes, while its session log
 * is still being written (mtime within the last 5 minutes), is flagged on its build once. This script never fails a
 * step, never kills a session and takes no pipeline lock: it reads the builds store the way pipeline.mjs does (framework/cli/builds-store.mjs loadStore, which reaches
 * axf-data through framework/cli/data-call.mjs in cutover mode) and writes the flag as one per-build row update
 * (build-rows.mjs updateBuild, the same data-call.mjs path).
 *
 * The flag: a build note "overrun <step>: sized N min, running M min" (by overrun-check) plus `overrun`
 * { step, sizedMinutes, runningMinutes, flaggedAt } on the build. A step with either one is never flagged again.
 *
 * Dead steps (watchdog-rule-nothing-dead-may-hold-line). The overrun rule alone only compared the running time with
 * the estimate and skipped every step whose log had gone quiet, so a step whose session had ended (B-0003 s8, exit 129)
 * answered "1 building step(s), 0 overrun(s)" for a day: a quiet log was "left to the dispatcher", and nothing here
 * looked at the session. Every building step is now also probed for liveness: its tmux session (the one the step
 * recorded, or axf-<build>--<step>), a claude process of the step, or a launch still waiting in the agent-slots line.
 * A step with none of them, whose last sign of life (its start, or its log's last write) is more than the watchdog's
 * grace minutes old, is reported as dead whatever its estimate says. Reporting only: nothing is written for a dead
 * step here (the watchdog pass resets and relaunches it). Where liveness cannot be judged (no tmux to ask, as in the
 * console's container) the step is not called dead.
 *
 *   node overrun-check.mjs [--dry-run] [--json]
 *
 * Tests: AXF_P2_ALIVE (comma list of live tmux sessions instead of tmux, as in pipeline2.mjs), AXF_BUILD_LOCK_PIDS=off.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateMinutes } from '../../../../framework/plan/pending-core.mjs';

export const SIZED_MAX_MIN = 30;
export const RUNNING_OVER_MIN = 45;
export const LOG_ACTIVE_MIN = 5;
export const DEAD_GRACE_MIN = 3;
export const BY = 'overrun-check';
const MIN = 60e3;

const ms = (t) => { const n = typeof t === 'number' ? t : Date.parse(t || ''); return Number.isFinite(n) ? n : NaN; };

/**
 * The pure selection. `steps`: [{ build, step, status, estimate | sizedMinutes, startedAt, logMtime, flagged }]
 * (times as ISO strings or epoch ms). → the overrunning ones: [{ build, step, sizedMinutes, runningMinutes }]
 */
export function selectOverruns(steps, now = Date.now(), { sizedMax = SIZED_MAX_MIN, runningOver = RUNNING_OVER_MIN, logActive = LOG_ACTIVE_MIN } = {}) {
  const t = ms(now);
  const out = [];
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || s.status !== 'building' || s.flagged) continue;
    const sized = Number.isFinite(s.sizedMinutes) ? s.sizedMinutes : estimateMinutes(s.estimate);
    if (sized == null || !(sized > 0) || sized > sizedMax) continue;
    const started = ms(s.startedAt); const logAt = ms(s.logMtime);
    if (!Number.isFinite(started) || !Number.isFinite(logAt)) continue;
    const running = (t - started) / MIN;
    if (running <= runningOver) continue;
    if ((t - logAt) / MIN > logActive) continue;
    out.push({ build: s.build, step: s.step, sizedMinutes: sized, runningMinutes: Math.floor(running) });
  }
  return out;
}

/**
 * The pure dead-step selection, on the same rows as selectOverruns plus `live` (true: a session, a process or a queued
 * launch was found; false: probed and nothing is there; null / undefined: could not be judged here). A building step
 * with live === false whose last sign of life (startedAt, or the log's last write when later) is more than `grace`
 * minutes old is dead, whatever its estimate and whether or not it was flagged as an overrun.
 * → [{ build, step, sizedMinutes (null when unsized), runningMinutes, deadMinutes, session }]
 */
export function selectDead(steps, now = Date.now(), { grace = DEAD_GRACE_MIN } = {}) {
  const t = ms(now);
  const out = [];
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || s.status !== 'building' || s.live !== false) continue;
    const started = ms(s.startedAt); const logAt = ms(s.logMtime);
    const seen = Math.max(Number.isFinite(started) ? started : -Infinity, Number.isFinite(logAt) ? logAt : -Infinity);
    // no start and no log at all: nothing says when it was last alive, and nothing is alive, so it is dead now
    const quiet = Number.isFinite(seen) ? (t - seen) / MIN : Infinity;
    if (quiet <= grace) continue;
    const sized = Number.isFinite(s.sizedMinutes) ? s.sizedMinutes : estimateMinutes(s.estimate);
    out.push({ build: s.build, step: s.step, sizedMinutes: sized != null && sized > 0 ? sized : null, runningMinutes: Number.isFinite(started) ? Math.floor((t - started) / MIN) : null, deadMinutes: Number.isFinite(quiet) ? Math.floor(quiet) : null, session: s.session || '' });
  }
  return out;
}

/** The live tmux session names, or null when tmux cannot be asked here. No server running = none alive. */
export function tmuxAlive(env = process.env) {
  if (env.AXF_P2_ALIVE !== undefined) return new Set(env.AXF_P2_ALIVE.split(',').filter(Boolean));
  const r = spawnSync('tmux', ['ls', '-F', '#S'], { encoding: 'utf8', timeout: 10e3 });
  if (r.error) return null;
  if (r.status === 0) return new Set(r.stdout.split('\n').map((x) => x.trim()).filter(Boolean));
  return /no server running|error connecting/.test(r.stderr || '') ? new Set() : null;
}

/**
 * The host liveness probe for one step: (build row, step row) → true | false | null (see selectDead). Reads only.
 * `facts` (tests): { sessions: Set | null, pids: (b, s) => number[] | null, slots: agent-slots state | null }.
 */
export async function hostProbe({ env = process.env, facts = {} } = {}) {
  const { claudePids, sessionOf } = await import('../../../../framework/cli/build-lock.mjs');
  const sessions = 'sessions' in facts ? facts.sessions : tmuxAlive(env);
  let slots = null;
  if ('slots' in facts) slots = facts.slots;
  else { try { slots = (await import('../../../../framework/cli/agent-slots.mjs')).loadState(); } catch { slots = null; } }
  const pidsOf = facts.pids ?? ((b, s) => (env.AXF_BUILD_LOCK_PIDS === 'off' || !existsSync('/proc') ? null : claudePids(b.id, s.worktree && existsSync(s.worktree) ? s.worktree : '', env, s.id)));
  return (b, s) => {
    const key = `${b.id}--${s.id}`;
    if (sessions) for (const n of sessions) if (n === s.tmux || sessionOf(key, n)) return true;
    let pids = null; try { pids = pidsOf(b, s); } catch { pids = null; }
    if (pids?.length) return true;
    // a launch still waiting for a slot has no session yet: its place in the line is its sign of life
    const mine = (q) => q && ((q.id && (q.id === s.slot || q.id === s.tmux)) || (q.build === b.id && q.step === s.id));
    if (slots && (slots.queue ?? []).some((q) => q.state === 'waiting' && mine(q))) return true;
    return sessions && pids && slots ? false : null;
  };
}

/** Notes this script wrote: "overrun <step>: …". */
const NOTE_RE = /^overrun (\S+):/;

/** The steps of a build this script already flagged (from its notes and its `overrun` field). */
export function flaggedSteps(b) {
  const done = new Set();
  for (const n of Array.isArray(b?.notes) ? b.notes : []) { const m = NOTE_RE.exec(n?.text || ''); if (m && (!n.by || n.by === BY)) done.add(m[1]); }
  for (const o of [b?.overrun].flat()) if (o?.step) done.add(o.step);
  return done;
}

/** When the step's current run started building: its last `building` line in the status log, else statusAt. */
export function startedAtOf(s) {
  const log = (Array.isArray(s?.statusLog) ? s.statusLog : []).filter((l) => l?.status === 'building');
  return log.length ? log[log.length - 1].at : s?.status === 'building' ? s.statusAt || '' : '';
}

/** The session log of a step (pipeline2.mjs: <worktree>/<build>--<step>.log). */
export const logOf = (b, s) => (s?.worktree ? join(s.worktree, `${b.id}--${s.id}.log`) : '');

/** Every building step of the open Pipeline 2.0 builds, in the shape selectOverruns takes. */
export function candidates(builds, { mtime = (f) => { try { return statSync(f).mtimeMs; } catch { return NaN; } }, probe = null } = {}) {
  const out = [];
  for (const b of Array.isArray(builds) ? builds : []) {
    if (!b || b.deleted || !Array.isArray(b.steps)) continue;
    const flagged = flaggedSteps(b);
    for (const s of b.steps) {
      if (s?.status !== 'building' || s.done || s.skip) continue;
      const f = logOf(b, s);
      out.push({ build: b.id, step: s.id, status: s.status, estimate: s.estimate, startedAt: startedAtOf(s), logMtime: f ? mtime(f) : NaN, flagged: flagged.has(s.id), session: s.tmux || '', live: probe ? probe(b, s) : null });
    }
  }
  return out;
}

/** Write one flag: one row update, re-checked on the fresh row so a racing run cannot flag the step twice. */
function flag(updateBuild, hit, at) {
  let wrote = false;
  updateBuild(hit.build, (r) => {
    if (!r || flaggedSteps(r).has(hit.step)) return;
    const s = (r.steps ?? []).find((x) => x.id === hit.step);
    if (!s || s.status !== 'building') return;
    r.overrun = { step: hit.step, sizedMinutes: hit.sizedMinutes, runningMinutes: hit.runningMinutes, flaggedAt: at };
    r.notes.push({ text: `overrun ${hit.step}: sized ${hit.sizedMinutes} min, running ${hit.runningMinutes} min with its session log still active (flagged only: not failed, not stopped)`, at, by: BY });
    r.updatedAt = at;
    wrote = true;
  }, { by: BY, action: 'pipeline:overrun', note: `${hit.build}/${hit.step}`, lockWaitMs: 10e3 });
  return wrote;
}

/** The watchdog's grace minutes (its graceMin setting), else the default here. */
async function graceMinutes() {
  try { const n = Number((await import('./watchdog/sessions.mjs')).loadSettings().graceMin); return Number.isFinite(n) && n >= 0 ? n : DEAD_GRACE_MIN; } catch { return DEAD_GRACE_MIN; }
}

/**
 * One pass: read the store, pick the overruns and flag each once, and report the dead steps (never written here).
 * → { at, checked, overruns, flagged, dead, graceMinutes, errors }
 */
export async function run({ now = Date.now(), dryRun = false, env = process.env, facts = {}, grace = null } = {}) {
  const { loadStore } = await import('../../../../framework/cli/builds-store.mjs');
  const { updateBuild } = await import('./build-rows.mjs');
  const at = new Date(now).toISOString();
  const steps = candidates(loadStore().builds, { probe: await hostProbe({ env, facts }) });
  const overruns = selectOverruns(steps, now);
  const graceMin = grace ?? await graceMinutes();
  const dead = selectDead(steps, now, { grace: graceMin });
  const flagged = []; const errors = [];
  for (const hit of overruns) {
    if (dryRun) continue;
    try { if (flag(updateBuild, hit, at)) flagged.push(hit); } catch (e) { errors.push({ ...hit, error: String(e?.message || e).slice(0, 300) }); }
  }
  return { at, checked: steps.length, overruns, flagged, dead, graceMinutes: graceMin, errors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  run({ dryRun: args.includes('--dry-run') }).then((r) => {
    if (args.includes('--json')) return console.log(JSON.stringify(r));
    console.log(`overrun-check: ${r.checked} building, ${r.overruns.length} overrun, ${r.dead.length} dead, ${r.flagged.length} newly flagged${r.errors.length ? `, ${r.errors.length} error(s)` : ''}`);
    for (const d of r.dead) console.log(`  ${d.build}/${d.step}: dead, no live session${d.session ? ` (${d.session})` : ''} or claude process${d.deadMinutes == null ? '' : ` for ${d.deadMinutes} min`} (grace ${r.graceMinutes} min)${d.sizedMinutes ? `, sized ${d.sizedMinutes} min` : ''}${d.runningMinutes == null ? '' : `, marked building ${d.runningMinutes} min`}`);
    for (const h of r.flagged) console.log(`  ${h.build}/${h.step}: sized ${h.sizedMinutes} min, running ${h.runningMinutes} min`);
    for (const e of r.errors) console.log(`  ${e.build}/${e.step}: ${e.error}`);
    if (r.errors.length) process.exitCode = 1;
  }).catch((e) => { console.error(`overrun-check: ${e.message}`); process.exitCode = 1; });
}
