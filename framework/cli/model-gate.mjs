#!/usr/bin/env node
/**
 * model-gate — no build starts on a higher model than Brett approved (Brett, Nov 3 2026: "You can downgrade, but you
 * can't upgrade."; framework/core/model-switch.mjs).
 *
 *   node framework/cli/model-gate.mjs launch --model <m> [--build <id>] [--name <session name>] [--brief <file>] [--step <id>] [--exit-codes] [--json]
 *        --step (a parallel step launch, BUILD-PARALLEL; AXF_STEP_ID): the check is that step's own: open, its phase
 *        approved, and never a model above the step's pin. AXF_BUILD_STEP (a Pipeline 2.0 step) compares with the step's pin
 *        exit 0 = may start; exit 3 = refused (one plain line says why and what to do). A model word the policy
 *        does not know is refused for every launch, build or not: it is an error, never a silent Opus.
 *        The launch gate runs first (launchGate, below): nothing starts while the pipeline is stopped or held, and no
 *        session starts that is not for an open build whose ID has a Plan Studio record. Its refusals carry a code
 *        (stopped | held | no-build-id | unknown-build-id | closed-build | unreadable) in the line and in --json.
 *        The launcher stops on exit 3, so that is what every refusal exits with; --exit-codes gives each launch gate
 *        refusal its own (LAUNCH_EXIT: stopped 4, held 5, no-build-id 6, unknown-build-id 7, closed-build 8,
 *        unreadable 9) for a caller that wants to tell them apart.
 *   node framework/cli/model-gate.mjs resolve <model> [--json]
 *        the policy's key, label and Claude Code id for any spelling ("FABLE" → claude-fable-5-2); exit 2 when unknown
 *   node framework/cli/model-gate.mjs for-work "<text>" [--floor <model>] [--json]
 *        the model a piece of work gets from the one word list (model-policy@1 work: unsure = Fable) and why
 *   node framework/cli/model-gate.mjs audit [--all] [--json]
 *        every model upgrade approved so far (--all: downgrades too) and whether Brett approved it
 *   node framework/cli/model-gate.mjs mark-self <build> <phase> --by "<who>" [--note "…"]
 *        the audit's fix: an approval a session gave itself stops counting (journalled)
 *
 * deploy/claude-headless.sh asks `launch` before every headless start (axHub vps.build_start, console launches, agent
 * jobs), so launching or relaunching a build on a higher model than its orchestrator step is refused like an
 * unapproved upgrade phase. The build is found by --build (AXF_BUILD_ID), else the session name, else the brief's
 * `Continue build "…" (<id>)` line.
 *
 * Stop means stop, and no session without a build ID (Brett, Dec 4 2026). Until then this gate compared models only: a
 * launch that named no orchestrator build passed as "not an orchestrator build: nothing to compare", a hand build passed
 * unread, the stop and the main hold were never looked at, and a gate that crashed (exit 2) was read by the launcher as
 * a pass. That is how, after everything was stopped on Dec 4, a watchdog build made minutes later and a `fix-forward-…`
 * session with no build behind it both started. `launchGate` closes each of those. It reads what is already on record
 * and keeps no flag of its own:
 *   stopped  the build's own stop / hold (`pipeline.heldAt`, pipeline-status isHeld), and the pipeline's: started builds
 *            are stopped and no other started build is running, so no build made after that stop (and never run),
 *            and no session without a build, starts until they are released or archived. A build that was waiting
 *            its turn before the stop, or is already in flight, goes on: one stopped build never blocks the line
 *   held     main-hold@1 (watching / red / fixing): only the fix-forward the hold itself has on record goes through
 *   the ID   the builds store row (open: not deleted, landed, complete, built, archived or rejected) and its
 *            build-id@1 provenance record (framework/cli/build-id.mjs readRecord)
 * What cannot be read is refused, never passed. The gate guards the VPS's pipeline (build-id@1 onVps, where the ID
 * records are): off the VPS, a CI runner or a desktop checkout, there is no pipeline state and only the model is checked.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_IDS, MODEL_LABELS, modelKey, modelProblem, modelRank, requireModel, workModel } from '../core/model-policy.mjs';
import { phaseApproved, stepPhases, upgradeLine, upgradeNeedsApproval } from '../core/model-switch.mjs';
import { isBuildId, isProvenanceOf } from '../core/build-id.mjs';
import * as H from '../core/main-hold.mjs';
import { hasStarted, holdsPlace, isHeld } from '../core/pipeline-status.mjs';
import { loadUpgradePolicy } from './upgrade-policy.mjs';
import { loadStore, withStore } from './builds-store.mjs';

const label = (m) => MODEL_LABELS[modelKey(m)] ?? m;
const open = (s) => !s.done && !s.skip;

/** The orchestrator build a launch belongs to, or null. */
export function findBuild(store, { build = '', name = '', brief = '' } = {}) {
  const live = (store?.builds ?? []).filter((b) => !b.deleted);
  const byId = (id) => (id ? live.find((b) => b.id === id) ?? null : null);
  const bare = String(name).replace(/^axf-/, '').replace(/^build:/, '');
  const fromBrief = /Continue build ".*?" \(([a-z0-9][a-z0-9._-]*)\)/.exec(brief)?.[1] ?? /orchestrator\.mjs (?:brief|next) ([a-z0-9][a-z0-9._-]*)/.exec(brief)?.[1] ?? '';
  // pipeline-2@1: a step's session is named <build>--<step>
  const ofStep = bare.includes('--') ? bare.slice(0, bare.lastIndexOf('--')) : '';
  return byId(build) ?? byId(bare) ?? byId(fromBrief) ?? byId(ofStep);
}

/** The launch gate's refusal codes and, with --exit-codes, the exit code of each. The launcher's own stop is exit 3. */
export const LAUNCH_EXIT = Object.freeze({ stopped: 4, held: 5, 'no-build-id': 6, 'unknown-build-id': 7, 'closed-build': 8, unreadable: 9 });
/** Statuses a build is over in: nothing of it is launched again. */
export const CLOSED_STATUSES = Object.freeze(['landed', 'complete', 'built', 'archived', 'rejected', 'deleted']);
const text = (v, max = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const ids = (list, max = 4) => `${list.slice(0, max).map((b) => b.id).join(', ')}${list.length > max ? ` and ${list.length - max} more` : ''}`;

/** The build ID a launch names when the store has no row for it: --build, else the session name without its wrapping. */
export function namedId({ build = '', name = '' } = {}) {
  if (text(build).trim()) return text(build).trim();
  const bare = text(name).replace(/^axf-/, '').replace(/^build:/, '');
  return bare.includes('--') ? bare.slice(0, bare.indexOf('--')) : bare;
}

const RAN = ['building', 'completed', 'in-pr'];
/** Has a session of this build ever run (a step built, or was ticked)? */
export const hasRun = (b) => (b?.steps ?? []).some((s) => s && (s.done || RAN.includes(s.status) || (Array.isArray(s.statusLog) && s.statusLog.some((l) => RAN.includes(l?.status)))));
/** New since the stop: made after it and never run. Such a build is what a stop keeps from starting. */
const newSince = (b, since) => !(text(b?.createdAt, 40) && text(b.createdAt, 40) <= since) && !hasRun(b);

/**
 * The pipeline's stop, read from the builds' own stop records (no flag of its own): started builds are stopped
 * (`pipeline.heldAt` on a build that reached the main pull) and no other started build is running. A stop that left
 * another build running is that one build's stop: the line moves on. A build made after the stop that never ran does
 * not count as running (it is what the stop refuses). → { stopped: [build…], since } or null.
 */
export function pipelineStop(store, { except = '' } = {}) {
  const live = (store?.builds ?? []).filter((b) => b && !b.deleted && !CLOSED_STATUSES.includes(b.status));
  const stopped = live.filter((b) => isHeld(b) && hasStarted(b));
  if (!stopped.length) return null;
  const since = stopped.map((b) => text(b.pipeline.heldAt, 40)).sort().at(-1);
  if (live.some((b) => b.id !== except && holdsPlace(b) && !newSince(b, since))) return null;
  return { stopped, since };
}

/**
 * The launch gate: may any session start now, and is this one for an open build with a Plan Studio record?
 * `store` = the builds store, `hold` = the main-hold@1 record, `recordOf(id)` = the id's build-id@1 provenance record or
 * null. Pure. → { ok: true, build, id, why } or { ok: false, code, why, build? }; `build` is the store row (or null for
 * the main hold's own fix-forward, which has its ID record and no row until it runs).
 */
export function launchGate({ store, hold, recordOf = () => null, build = '', name = '', brief = '' } = {}) {
  const b = findBuild(store, { build, name, brief });
  const id = b?.id ?? namedId({ build, name });
  const no = (code, why) => ({ ok: false, code, ...(b ? { build: b.id } : {}), why });
  // 1. stopped: this build, then the pipeline
  if (b && isHeld(b)) {
    const word = hasStarted(b) ? 'stopped' : 'on hold';
    return no('stopped', `${b.id} is ${word}${b.pipeline.heldBy ? ` (${text(b.pipeline.heldBy, 80)})` : ''}${b.pipeline.heldWhy ? `: ${text(b.pipeline.heldWhy, 200)}` : ''}. Nothing of it starts until Brett releases it.`);
  }
  const stop = pipelineStop(store, { except: b?.id ?? '' });
  if (stop && (!b || newSince(b, stop.since))) {
    const what = b ? `${b.id} was made after that and has not run` : `${id ? `"${text(id, 80)}"` : 'this session'} is not a build that was waiting its turn`;
    return no('stopped', `the pipeline is stopped: ${ids(stop.stopped)} ${stop.stopped.length === 1 ? 'is' : 'are'} stopped (since ${stop.since}) and nothing else is running; ${what}. Nothing new starts until Brett releases or archives ${stop.stopped.length === 1 ? 'it' : 'them'}.`);
  }
  // 2. held: main is not green; only the fix-forward the hold has on record goes on
  const fixForward = H.isFixForward({ id, session: text(name) }, hold);
  if (H.blocksBuilding(hold, { id, session: text(name) })) return no('held', `the pipeline is held: ${H.describe(hold)} Nothing starts until main is green; only the fix-forward session the hold has on record runs.`);
  // 3. the build ID: an open build whose ID has a Plan Studio record
  if (!b) {
    if (!id) return no('no-build-id', 'this session names no build ID. Every session runs for an open build: make the build in Plan Studio (that makes its ID) and let the orchestrator start it.');
    const record = isBuildId(id) ? recordOf(id) : null;
    if (fixForward && isProvenanceOf(record, id)) return { ok: true, build: null, id, why: `${id} is the fix-forward session the main hold has on record` };
    if (!text(build).trim() && !isProvenanceOf(record, id)) return no('no-build-id', `this session ("${text(name, 80)}") is for no build: its name is not a build ID. Every session runs for an open build: make the build in Plan Studio (that makes its ID) and let the orchestrator start it.`);
    return no('unknown-build-id', isProvenanceOf(record, id)
      ? `"${text(id, 80)}" has a Plan Studio record but no open build in the builds store: a session runs only for an open build.`
      : `"${text(id, 80)}" is not a build ID the VPS made: it has no Plan Studio record and no build in the builds store.`);
  }
  if (CLOSED_STATUSES.includes(b.status)) return no('closed-build', `${b.id} is ${b.status}: it is not an open build, so nothing is launched for it.`);
  if (!isProvenanceOf(recordOf(b.id), b.id)) return no('unknown-build-id', `No Plan Studio record for "${b.id}": the ID was not made on the VPS, so no session starts for it.`);
  return { ok: true, build: b, id: b.id, why: `${b.id} is an open build with a Plan Studio record` };
}

/** The Pipeline 2.0 step a launch is for: AXF_BUILD_STEP, else the <build>--<step> launch name. */
export function stepOf(b, { step = '', name = '' } = {}) {
  if (!b || b.flow !== 'pipeline-2') return null;
  const bare = String(name).replace(/^axf-/, '');
  const id = step || (bare.startsWith(`${b.id}--`) ? bare.slice(b.id.length + 2).split('--')[0] : '');
  return (b.steps ?? []).find((s) => s.id === id) ?? null;
}

/**
 * { ok, why, build?, phase?, step? }: may this build start on `model` now? A Pipeline 2.0 step is pinned by its own
 * `model` (the orchestrator assigns it; the watchdog raises it to Fable first, recorded on the build), so its launch is
 * compared with that step, never with the build's first open phase (Nov 20 2026: a step raised to Fable was refused
 * because phase 1 of the build was Opus).
 */
export function launchCheck(b, model, { step = null } = {}) {
  const want = modelKey(model);
  if (!want && String(model ?? '').trim()) return { ok: false, unknown: true, ...(b ? { build: b.id } : {}), why: `${modelProblem(model)}. An unknown model is an error, never a silent ${MODEL_LABELS.opus.split(' ')[0]}: launch it on ${MODEL_LABELS.opus} or ${MODEL_LABELS.fable}.` };
  if (!b) return { ok: true, why: 'not an orchestrator build: nothing to compare' };
  // a hand build's one step carries the model its launch ran on (the triage gate's answer), not a pin: started again
  // by hand, the new launch's model is the one the gate just gave it
  if (b.hand?.at) return { ok: true, build: b.id, why: `${b.id} is a hand build: its launch model is the triage gate's` };
  if (!want) return { ok: true, why: 'no model given: nothing to compare' };
  if (step) {
    if (modelRank(want) > modelRank(step.model)) return { ok: false, build: b.id, step: step.id, why: `${b.id}/${step.id} is pinned to ${label(step.model)}; launching it on ${label(want)} is a model upgrade: raise the step first.` };
    return { ok: true, build: b.id, step: step.id, why: `${b.id}/${step.id} runs on ${label(step.model)}; ${label(want)} is ${modelRank(want) < modelRank(step.model) ? 'a downgrade (fine)' : 'the same model'}` };
  }
  const phases = stepPhases(b.steps);
  const p = phases.find((x) => b.steps.some((s) => x.stepIds.includes(s.id) && open(s)));
  if (!p) return { ok: true, why: `${b.id} has no open steps` };
  if (!phaseApproved(b.approvals, p)) {
    return { ok: false, build: b.id, phase: p.index, why: `${upgradeLine(b.id, p)} and Brett hasn't approved it. Only Brett can: run \`orchestrator.mjs request-upgrade ${b.id} ${p.index}\` (files the axHub approval) and wait; don't launch it.` };
  }
  if (modelRank(want) > modelRank(p.model)) {
    return { ok: false, build: b.id, phase: p.index, why: upgradeNeedsApproval()
      ? `${b.id}: phase ${p.index + 1} is pinned to ${label(p.model)}; launching it on ${label(want)} is a model upgrade and needs Brett's approval. Launch it on ${label(p.model)} (or lower), or ask Brett to raise the step's model in the Build orchestrator.`
      : `${b.id}: phase ${p.index + 1} is pinned to ${label(p.model)}. If it needs ${label(want)}, set its steps to ${label(want)} in the Build orchestrator first (no approval needed right now: Fable upgrades need my approval is off), then launch.` };
  }
  const auto = p.gate && p.kind === 'upgrade' && !upgradeNeedsApproval() && !(b.approvals ?? []).some((a) => a.phase === p.index) ? ' (upgrade: no approval needed, recorded when its first step is ticked)' : '';
  return { ok: true, build: b.id, phase: p.index, why: `${b.id} phase ${p.index + 1} runs on ${label(p.model)}${auto}; ${label(want)} is ${modelRank(want) < modelRank(p.model) ? 'a downgrade (fine)' : 'the same model'}` };
}

/** { ok, why, build?, step? }: may this one step (a parallel step session) start on `model` now? Checked per step. */
export function stepLaunchCheck(b, stepId, model) {
  if (!b) return { ok: false, why: `step launch ${stepId}: no orchestrator build found` };
  const s = (b.steps ?? []).find((x) => x.id === stepId);
  if (!s) return { ok: false, build: b.id, why: `${b.id} has no step ${stepId}` };
  if (!open(s)) return { ok: false, build: b.id, step: s.id, why: `${b.id} ${s.id} is ${s.done ? 'done' : 'skipped'}: nothing to launch` };
  const want = modelKey(model);
  if (!want && String(model ?? '').trim()) return { ok: false, unknown: true, build: b.id, step: s.id, why: `${modelProblem(model)}. An unknown model is an error, never a silent ${MODEL_LABELS.opus.split(' ')[0]}.` };
  if (!want) return { ok: true, build: b.id, step: s.id, why: 'no model given: nothing to compare' };
  const p = stepPhases(b.steps).find((x) => x.stepIds.includes(s.id));
  if (p && !phaseApproved(b.approvals, p)) return { ok: false, build: b.id, step: s.id, phase: p.index, why: `${upgradeLine(b.id, p)} and Brett hasn't approved it: ${s.id} waits.` };
  if (modelRank(want) > modelRank(s.model)) return { ok: false, build: b.id, step: s.id, why: `${b.id} ${s.id} is pinned to ${label(s.model)}: never launched on ${label(want)} (raise the step first)` };
  return { ok: true, build: b.id, step: s.id, why: `${b.id} ${s.id} runs on ${label(s.model)}; ${label(want)} is ${modelRank(want) < modelRank(s.model) ? 'a downgrade (fine)' : 'the same model'}` };
}

/**
 * Every model switch approval in the store, with its kind (upgrade / downgrade, from the steps' phases), who gave it
 * (`by`/`via`; old records have neither: the journal revision that first holds it and git history say who wrote it)
 * and whether that was Brett (via console or axHub). `opts.all` keeps downgrades too.
 */
export function audit(store = loadStore(), opts = {}) {
  const out = [];
  for (const b of (store?.builds ?? []).filter((x) => !x.deleted)) {
    const ps = stepPhases(b.steps);
    for (const a of b.approvals ?? []) {
      const p = ps[a.phase];
      const kind = a.kind === 'downgrade' ? 'downgrade' : p?.kind || (modelRank(a.to) > modelRank(a.from) ? 'upgrade' : 'downgrade');
      if (kind !== 'upgrade' && !opts.all) continue;
      out.push({ build: b.id, status: b.status, phase: a.phase, from: a.from, to: a.to, kind, at: a.at, by: a.by || '', via: a.via || '', note: a.note || '',
        human: ['console', 'axhub'].includes(a.via), selfApproved: a.selfApproved === true });
    }
  }
  return out.sort((x, y) => String(x.at).localeCompare(String(y.at)));
}

/** Mark one approval as not Brett's (the audit): it stops counting for an upgrade; who did it goes in `by` / `note`. */
export function markSelfApproved(store, id, phase, { by = '', note = '' } = {}) {
  const b = store.builds.find((x) => x.id === id && !x.deleted); if (!b) throw new Error(`no build "${id}"`);
  const a = (b.approvals ?? []).find((x) => x.phase === Number(phase)); if (!a) throw new Error(`${id} has no approval on phase ${Number(phase) + 1}`);
  a.selfApproved = true; if (by) a.by = by; if (note) a.note = note;
  const p = stepPhases(b.steps)[a.phase]; if (p?.kind === 'downgrade') a.kind = 'downgrade';
  return store;
}

async function main(argv) {
  const json = argv.includes('--json'); const args = argv.filter((a) => a !== '--json');
  const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] ?? '' : ''; };
  const [cmd] = args;
  if (cmd === 'launch') {
    const ownExit = args.includes('--exit-codes');
    const say = (r) => {
      console.log(json ? JSON.stringify(r) : `${r.ok ? 'ok' : `refused${r.code ? ` (${r.code})` : ''}`}: ${r.why}`);
      if (!r.ok) process.exitCode = ownExit && LAUNCH_EXIT[r.code] ? LAUNCH_EXIT[r.code] : 3;
    };
    // a model word the policy does not know is an error for every launch, wherever it runs
    const model = opt('model') || process.env.AXF_MODEL || '';
    if (!modelKey(model) && model.trim()) return say(launchCheck(null, model));
    // then the launch gate: stopped, held, the build ID. Whatever it cannot read is a refusal (the launcher takes any
    // exit but 3 as a pass, so an error here must never leave as one). It guards the VPS's pipeline: off the VPS
    // (build-id@1 onVps: a CI runner, a desktop checkout) there is no stop, no hold and no ID record to read.
    let g;
    try {
      const briefFile = opt('brief'); const brief = briefFile && existsSync(briefFile) ? readFileSync(briefFile, 'utf8').slice(0, 64 * 1024) : '';
      const [{ readHold }, { onVps, readRecord }] = await Promise.all([import('./main-hold.mjs'), import('./build-id.mjs')]);
      const named = { build: opt('build') || process.env.AXF_BUILD_ID || '', name: opt('name'), brief };
      g = onVps() ? launchGate({ store: loadStore(), hold: await readHold(), recordOf: (id) => readRecord(id), ...named })
        : { ok: true, build: (() => { try { return findBuild(loadStore(), named); } catch { return null; } })(), why: 'not on the VPS: no pipeline to guard' };
    } catch (e) {
      g = { ok: false, code: 'unreadable', why: `the launch gate could not read the pipeline's state (${text(e?.message, 200) || 'no reason given'}), so nothing starts: a stop or a hold it cannot see still counts.` };
    }
    if (!g.ok) return say(g);
    const b = g.build;
    loadUpgradePolicy();
    const pstep = opt('step') || process.env.AXF_STEP_ID || '';
    const r = pstep ? stepLaunchCheck(b, pstep, model)
      : launchCheck(b, model, { step: stepOf(b, { step: process.env.AXF_BUILD_STEP || '', name: opt('name') }) });
    return say(r);
  }
  if (cmd === 'resolve') {
    const key = requireModel(args[1]); // throws ModelError on an unknown or missing model → exit 2
    const r = { ok: true, key, label: MODEL_LABELS[key], id: MODEL_IDS[key] };
    return console.log(json ? JSON.stringify(r) : r.id);
  }
  if (cmd === 'for-work') {
    const floor = opt('floor'); const text = args.slice(1).filter((a, i, l) => a !== '--floor' && l[i - 1] !== '--floor').join(' ');
    const r = workModel(text, { floor });
    return console.log(json ? JSON.stringify({ ok: true, ...r, label: MODEL_LABELS[r.model], id: MODEL_IDS[r.model] }) : `${MODEL_LABELS[r.model]}: ${r.why}`);
  }
  if (cmd === 'audit') {
    const rows = audit(loadStore(), { all: args.includes('--all') });
    if (json) return console.log(JSON.stringify({ ok: true, approvals: rows }));
    if (!rows.length) return console.log('No model upgrades approved yet.');
    for (const r of rows) console.log(`${r.at}  ${r.build} phase ${r.phase + 1}: ${r.from} → ${r.to} (${r.kind})  ${r.human ? `Brett via ${r.via}` : r.via === 'policy' ? 'automatic (Fable upgrades need my approval was off)' : `NOT Brett${r.by ? `: ${r.by}` : ': approver not recorded (before Nov 3 2026)'}`}${r.selfApproved ? ' · marked self-approved' : ''}`);
    return;
  }
  if (cmd === 'mark-self') { // audit fix: node framework/cli/model-gate.mjs mark-self <build> <phase> --by "<who>" [--note "…"]
    const [, id, phase] = args;
    const r = withStore((st) => markSelfApproved(st, id, phase, { by: opt('by'), note: opt('note') }), { by: 'model-gate audit', action: 'model-gate:mark-self', note: `${id} phase ${Number(phase) + 1}` });
    return console.log(`${id} phase ${Number(phase) + 1}: marked self-approved (store rev ${r.rev})`);
  }
  console.error('usage: model-gate.mjs launch --model <m> [--build <id>] [--name <n>] [--brief <file>] [--step <id>] [--exit-codes] | resolve <model> | for-work "<text>" [--floor <model>] | audit'); process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(`model-gate: ${e.message}`); process.exitCode = 2; });
}
