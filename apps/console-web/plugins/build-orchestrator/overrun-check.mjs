#!/usr/bin/env node
/**
 * overrun-check — flag Pipeline 2.0 steps that run far past their size (fix-step-exit-lock-jam, item 5).
 *
 * A step the splitter sized at 30 minutes or less that has been building for more than 45 minutes, while its session log
 * is still being written (mtime within the last 5 minutes), is flagged on its build once. A stale log is left to the
 * dispatcher's own vanished / hung checks. This script never fails a step, never kills a session and takes no pipeline
 * lock: it reads the builds store the way pipeline.mjs does (framework/cli/builds-store.mjs loadStore, which reaches
 * axf-data through framework/cli/data-call.mjs in cutover mode) and writes the flag as one per-build row update
 * (build-rows.mjs updateBuild, the same data-call.mjs path).
 *
 * The flag: a build note "overrun <step>: sized N min, running M min" (by overrun-check) plus `overrun`
 * { step, sizedMinutes, runningMinutes, flaggedAt } on the build. A step with either one is never flagged again.
 *
 *   node overrun-check.mjs [--dry-run] [--json]
 */
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateMinutes } from '../../../../framework/plan/pending-core.mjs';

export const SIZED_MAX_MIN = 30;
export const RUNNING_OVER_MIN = 45;
export const LOG_ACTIVE_MIN = 5;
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
export function candidates(builds, { mtime = (f) => { try { return statSync(f).mtimeMs; } catch { return NaN; } } } = {}) {
  const out = [];
  for (const b of Array.isArray(builds) ? builds : []) {
    if (!b || b.deleted || !Array.isArray(b.steps)) continue;
    const flagged = flaggedSteps(b);
    for (const s of b.steps) {
      if (s?.status !== 'building' || s.done || s.skip) continue;
      const f = logOf(b, s);
      out.push({ build: b.id, step: s.id, status: s.status, estimate: s.estimate, startedAt: startedAtOf(s), logMtime: f ? mtime(f) : NaN, flagged: flagged.has(s.id) });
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

/** One pass: read the store, pick the overruns, flag each once. → { at, checked, overruns, flagged, errors } */
export async function run({ now = Date.now(), dryRun = false } = {}) {
  const { loadStore } = await import('../../../../framework/cli/builds-store.mjs');
  const { updateBuild } = await import('./build-rows.mjs');
  const at = new Date(now).toISOString();
  const steps = candidates(loadStore().builds);
  const overruns = selectOverruns(steps, now);
  const flagged = []; const errors = [];
  for (const hit of overruns) {
    if (dryRun) continue;
    try { if (flag(updateBuild, hit, at)) flagged.push(hit); } catch (e) { errors.push({ ...hit, error: String(e?.message || e).slice(0, 300) }); }
  }
  return { at, checked: steps.length, overruns, flagged, errors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  run({ dryRun: args.includes('--dry-run') }).then((r) => {
    if (args.includes('--json')) return console.log(JSON.stringify(r));
    console.log(`overrun-check: ${r.checked} building step(s), ${r.overruns.length} overrun(s), ${r.flagged.length} newly flagged${r.errors.length ? `, ${r.errors.length} error(s)` : ''}`);
    for (const h of r.flagged) console.log(`  ${h.build}/${h.step}: sized ${h.sizedMinutes} min, running ${h.runningMinutes} min`);
    for (const e of r.errors) console.log(`  ${e.build}/${e.step}: ${e.error}`);
    if (r.errors.length) process.exitCode = 1;
  }).catch((e) => { console.error(`overrun-check: ${e.message}`); process.exitCode = 1; });
}
