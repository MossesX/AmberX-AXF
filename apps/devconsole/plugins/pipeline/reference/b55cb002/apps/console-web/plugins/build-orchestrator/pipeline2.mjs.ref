#!/usr/bin/env node
/**
 * pipeline2.mjs — the Pipeline 2.0 orchestrator flow and dispatcher (pipeline-2@1, framework/spec/PIPELINE-2.md).
 * Runs on the VPS host (worktrees, tmux, the Claude logins). Everything is a status in the builds store, forward-only;
 * the pure decisions are framework/core/pipeline-status.mjs.
 *
 *   pending → splitting → split          every Pipeline 2.0 build sent from Plan Studio arrives as one plan (title,
 *                                        body, planning steps; no build steps): Fable designs the build steps, each
 *                                        with minutes and a suggested model (one per planning step when Fable cannot
 *                                        answer); the model each step runs on is the VPS triage gate's;
 *                                        a build that already has steps is cut into as many parts as there are slots,
 *                                        parts never sharing files
 *   split → pulling-main                 only when no other build is active (one active build at a time)
 *   pulling-main                         one step at a time: its worktree cut at <worktrees>/<build>--<step> on
 *                                        claude/<build>--<step> from fresh origin/main (cut BEFORE launch, never at launch)
 *   assigning-models → ready             the VPS model triage gate (model-triage@1, framework/cli/model-triage.mjs)
 *                                        gives every step its model; the decision (model, rule, why) is kept on the
 *                                        step and in the gate's log. The orchestrator never picks a model itself: the
 *                                        splitter's model is a suggestion the gate reads, and a step that failed in its
 *                                        session is asked about again before it is sent out (second try)
 *   ready → sending → building           steps go out one at a time to each free slot (never waiting for every slot), on
 *                                        the account with usage left that has the fewest of this build's steps; up to
 *                                        stepsInParallel (default 4) steps of the build run at once, each in its own
 *                                        worktree, under the VPS-wide slot cap
 *   building → build-complete            every step completed (a step exit is written the moment it happens)
 *   failed (attempt N)                   a launch failure or a usage-limit exit retries forward at once on another
 *                                        account as attempt N + 1; there is no bench. A build that failed while it
 *                                        waited at split is activated again like any waiting build. At maxAttempts (the
 *                                        contract's ceiling, P2.MAX_ATTEMPTS; the watchdog's setting may lower it) the
 *                                        give-up is final: the record stays failed, the contract refuses every move,
 *                                        and only a reset moves it on (the watchdog's Fable escalation, or Brett's
 *                                        `orchestrator.mjs retry <build>`: retryBuild below)
 *
 * Emergency builds (Brett, Nov 20 2026): a build Brett sent to emergency from his signed-in console (`emergency` on
 * the build, framework/cli/emergency-builds.mjs) skips the line. It is split like any other, then goes straight to
 * pulling-main whatever else is active, and its steps go out to the EMERGENCY slot pool (2 places, counted apart from
 * the orchestrator's slots by the VPS hard limit and the slot queue). The orchestrator never puts an ordinary build's
 * step in an emergency slot, and an emergency build never takes or waits for the one active place.
 *
 * Hand builds (Brett, Nov 23 2026): a session started by hand has a record too (framework/cli/hand-build.mjs, tag
 * `hand`). It is never split, never waits for or holds the active place, and is never launched from here: a pass only
 * notices its session's end (hand.sweep). From build-complete on the lander lands it like any other build.
 *
 * Budgets (build-budget@1, framework/cli/build-budget.mjs): every full pass on the host first stops the builds that
 * reached the per-build cap, and every build once the day's cap is reached (`budgetStop` on the record, one alert).
 * A stopped build is not worked on, and while the daily cap is reached no build takes the active place.
 *
 * Triggers (more than one, so ready can never sit): the orchestrator tick (cron, every minute: orchestrator.mjs tick
 * runs pipeline.mjs tick, which calls advance(); `tick --build <id>` runs advance() for one build), the store change
 * event (build-hook@1 listener pipeline2-hook.mjs runs `advance` as soon as a Pipeline 2.0 build changes status or a
 * step finishes) and a step's exit (pipeline.mjs exit → stepExit → advance).
 *
 *   node apps/console-web/plugins/build-orchestrator/pipeline2.mjs advance [--build id] [--json]   one pass (under the dispatcher's lock)
 *   … status [--json]                      every Pipeline 2.0 build: status, steps, the active one
 *   … step-exit <build> <step> --exit n [--hit usage|auth] [--account a] [--session s]   a step's session ended
 *   … retry <build> [--why w] [--by who]   Brett's retry of a failed build: the attempt counts start again
 *   … clashes [--json]                     every build that carries a clash: the answer, who gave it, what waits, what is being fixed
 *   … act <build> <queue|hold|stop|release|retry|rebuild|run-ci|land|cancel|archive|run-all|defer> [--step s] [--why w] [--by who]
 *                                          one tap on a build or a step (the console, Plan Studio 2.0, MCP): actBuild below
 *
 * pipeline-status@1 (framework/core/pipeline-status.mjs; Brett, Nov 23 and 24 2026): the split writes its provenance
 * to the build (`split: { by: 'vps', model, at, stepCount }`, `splitBy` on each step) and `modelBy: 'triage'` once the
 * models are assigned; one pass at a time splits a build (splitClaim); steps never share files, and a build that
 * touches what another build has not landed yet carries a clash record but is never held for it (build-clash@1: the
 * pipeline answers run-all itself; run-all / defer stay as answers by hand; a conflict with main is fixed by a session); a
 * build gets a draft PR the moment it starts (`pr`, `prUrl`); and after every store change this file makes, one update
 * command goes to the console (POST /api/builds/updated { build, state, rev, at }: notifyUpdated).
 *
 * Environment (tests): AXF_PIPELINE_LAUNCHER, AXF_PIPELINE_WORKTREES, AXF_PIPELINE_WORKTREE_MODE=mkdir, AXF_P2_SLOTS
 * (slot count instead of agent-slots), AXF_P2_ACCOUNTS (JSON rows instead of the logins), AXF_P2_ALIVE (comma list of
 * live tmux sessions instead of tmux), AXF_P2_PARALLEL (steps at once instead of the stepsInParallel setting),
 * AXF_P2_MAX_ATTEMPTS (instead of the watchdog's maxAttempts), AXF_P2_EMERGENCY_SLOTS (emergency slot count, with
 * AXF_P2_SLOTS), AXF_P2_UPDATES (a file the update commands are appended to instead of being sent), AXF_P2_DRAFT_PR=off,
 * AXF_P2_DRAFT_PR_CMD (a command that prints the draft PR as JSON instead of asking GitHub).
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P2 from '../../../../framework/core/pipeline-status.mjs';
import * as BC from '../../../../framework/core/build-clash.mjs';
import * as PC from './pipeline-core.mjs';
import * as storeCore from '../../../../framework/plan/builds-store-core.mjs';
import { FlowRefused, findBuildRow, loadStore, readBuild, setFlowStatus } from '../../../../framework/cli/builds-store.mjs';
import { issue as issueDispatch } from '../../../../framework/cli/dispatch-gate.mjs';
import * as lock from '../../../../framework/cli/build-lock.mjs';
import { MODEL_IDS, modelKey } from '../../../../framework/core/model-policy.mjs';
import { crewSay } from '../../../../framework/cli/crew-say.mjs';
import { syncGrants } from '../../../../framework/cli/emergency-builds.mjs';
import * as triage from '../../../../framework/cli/model-triage.mjs';
import * as GATE from '../../../../framework/cli/build-gate.mjs';
import * as hand from '../../../../framework/cli/hand-build.mjs';
import { fixBranchName, normFixFor } from '../../../../framework/core/fix-pr.mjs';
import * as budget from '../../../../framework/cli/build-budget.mjs';
import { readSwitches, waitingOf } from '../../../../deploy/account-switch.mjs';
import { isOpen as isOpenBuild } from '../../../../deploy/expected-state/watchdog-core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '../../../..');
const CLAUDE_ARGS = ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash', 'Edit', 'Write', 'MultiEdit', 'Read', 'Grep', 'Glob'];
const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));
const nowIso = () => new Date().toISOString();
const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const worktreesRoot = (env = process.env) => env.AXF_PIPELINE_WORKTREES || '/root/axf-builds';
export const stepName = (b, s) => `${b.id}--${s.id}`;
const lockEnv = (env) => (env.AXF_SLOTS_TMUX === 'off' && env.AXF_BUILD_LOCK_TMUX == null ? { ...env, AXF_BUILD_LOCK_TMUX: 'off' } : env);

let PL = null; // pipeline.mjs (settings, accounts, slots, the log): it binds itself (it imports this file), or loaded on first use
const pl = async () => (PL ??= await import('./pipeline.mjs'));
/** pipeline.mjs hands over what this file uses from it (no import cycle at load time). */
export function bindPipeline(mod) { PL = mod; }
/** Load pipeline.mjs when this file is used on its own (tests, the CLI). */
export const ready = () => pl();
const logLine = (o) => { try { const f = join(PL.pipeDir(), 'log.jsonl'); mkdirSync(dirname(f), { recursive: true }); appendFileSync(f, `${JSON.stringify({ at: nowIso(), flow: P2.FLOW, ...o })}\n`); } catch { /* the log is a courtesy */ } }; // axf-data: not data (the dispatcher's host-local event log, a courtesy; build state is in the builds store)
const say = (who, kind, text, ref) => { try { if (who === 'dispatcher') crewSay('dispatcher', kind, text, { ref }); else crewSay('orchestrator', kind, text, { ref }); } catch { /* the chat is a courtesy */ } };

/** Every live Pipeline 2.0 build. */
export const p2Builds = (store) => store.builds.filter((b) => b.flow === P2.FLOW && !b.deleted && b.status !== P2.EXIT);

/* ------------------------------------------------------------------ the update command */

/** Seconds the update command may take: the console being slow or down never holds the pipeline. */
export const UPDATE_TIMEOUT_S = 3;
const lastSent = new Map(); // build → the store rev its last command carried (one command per change)
/**
 * Tell the console that a build changed (Brett, Nov 23 2026: "it adds it to the build store, and then it sends a
 * command for the orchestrator and Plan Studio to update"): POST <console>/api/builds/updated { build, state, rev, at }
 * with the console's own token, as pipeline.mjs's alerts go (inside the console container). One command per store
 * change, sent detached with a short timeout: the screens re-read the builds store, the command carries no step data,
 * and a console that is down costs nothing. AXF_PIPELINE_CONSOLE=off sends none; AXF_P2_UPDATES=<file> (tests) appends
 * each command to that file instead. → the command, or null when none was sent.
 */
export function notifyUpdated(build, rev, { step = '', env = process.env } = {}) {
  try {
    if (!build?.id || lastSent.get(build.id) === rev) return null;
    lastSent.set(build.id, rev);
    const body = { build: build.id, state: str(build.status, 40), rev, at: nowIso(), ...(step ? { step } : {}) };
    if (env.AXF_P2_UPDATES) { appendFileSync(env.AXF_P2_UPDATES, `${JSON.stringify(body)}\n`); return body; } // axf-data: not data (a test's record of the update commands)
    const name = env.AXF_PIPELINE_CONSOLE || 'axf-console';
    if (name === 'off') return null;
    const cmd = `curl -s -o /dev/null -m ${UPDATE_TIMEOUT_S} -X POST -H "Authorization: Bearer $AXF_TOKEN" -H "Content-Type: application/json" --data-binary "$AXF_UPDATE_BODY" "http://127.0.0.1:${Number(env.AXF_CONSOLE_PORT) || 7090}/api/builds/updated"`;
    const child = spawn('docker', ['exec', '-e', `AXF_UPDATE_BODY=${JSON.stringify(body)}`, name, 'sh', '-c', cmd], { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* no docker here, or the console is down: the screens' own watcher catches up */ });
    child.unref();
    return body;
  } catch { return null; }
}
/** One status change (or one change of the record at the same status) through the contract, then the update command. */
function flow(id, to, opts = {}) {
  const r = setFlowStatus(id, to, opts);
  notifyUpdated(r.build, r.rev, { step: opts.step || '' });
  return r;
}
/** Move through the contract; a refusal is logged (never silent) and returns null instead of throwing. */
function move(id, to, opts = {}) {
  try { return flow(id, to, { by: 'orchestrator', ...opts }); }
  catch (e) { if (e instanceof FlowRefused) { logLine({ event: 'refused', build: id, step: opts.step || '', to, error: str(e.message) }); return null; } throw e; }
}
const stepOf = (b, sid) => b.steps.find((x) => x.id === sid || x.uid === sid);
/** Where a failed record retries to: the status it failed at, never earlier than `floor`. */
const retryTo = (rec, floor, kind = 'step') => (P2.rank(rec.failedFrom, kind) > P2.rank(floor, kind) ? rec.failedFrom : floor);
const at = (rec, ...ss) => ss.includes(rec.status) || (rec.status === P2.FAILED && ss.includes(rec.failedFrom));

/* ------------------------------------------------------------------ splitting */

/** Slots the split may use: the agent-slots cap (never above the VPS hard limit). */
function slotCount(env) {
  if (env.AXF_P2_SLOTS) return Math.max(1, Number(env.AXF_P2_SLOTS) || 1);
  try { const sl = PL.slotsNow(); return Math.max(1, Math.min(sl.cap || 1, sl.hard?.max || sl.cap || 1)); } catch { return 1; }
}
const minutesOf = (s) => parseInt(str(s.estimate), 10) || 0;
/** One step row per part: one step as it is, several joined (their text as a list, files merged, Fable suggested or pinned if any is). */
export function partStep(part, i, { at: when, by }) {
  const one = part.length === 1 ? part[0] : null;
  const base = one ? { ...one } : {
    text: part.map((x) => `- ${str(x.text, 600)}`).join('\n'), model: part.some((x) => x.model === 'Fable') ? 'Fable' : 'Opus',
    ...(part.some((x) => x.suggestedBy) ? { suggestedBy: part.find((x) => x.suggestedBy).suggestedBy } : {}),
    ...(part.some((x) => x.pin) ? { pin: part.some((x) => x.pin === 'Fable') ? 'Fable' : 'Opus', pinBy: part.find((x) => x.pin)?.pinBy || 'Plan Studio' } : {}),
    estimate: `${part.reduce((m, x) => m + minutesOf(x), 0)} min`, files: [...new Set(part.flatMap((x) => x.files ?? []))], phase: 1,
    note: `Part ${i + 1}: ${part.length} plan steps in one session (they touch the same files).`,
  };
  for (const k of ['uid', 'status', 'statusAt', 'statusBy', 'statusLog', 'attempt', 'failedFrom', 'rev']) delete base[k];
  return P2.transition({ ...base, id: `s${i + 1}` }, 'pending', { at: when, by, kind: 'step', why: 'split' }).rec;
}

/** Where Fable can be asked: a test splitter, or the VPS host (the logins live there; elsewhere the host's tick splits). */
const canAskFable = (env) => !!env.AXF_PIPELINE_SPLITTER || !!env.AXF_P2_ACCOUNTS || !PL.seesAccounts || PL.seesAccounts(env);

/**
 * The build steps of a build Plan Studio sent as one plan (planning steps only, no build steps): Fable designs them,
 * each with minutes and a model (pipeline-core p2SplitPrompt, checked by normDesign). When Fable cannot answer (no
 * credits, no login, the split provider off, an answer that does not pass) the split falls back to one step per planning
 * step (fallbackDesign) and the build's note says why. Either way every step carries `needs`, the indexes of the
 * earlier steps whose output it uses: Fable's `dependsOn`, or what the rules can see (pipeline-core rulesDeps); [] is an
 * independent step. → { steps: [{ text, model, minutes, files, needs }], by, why }
 */
export function designSteps(b, { env = process.env, slots = 1 } = {}) {
  let settings = { splitProvider: 'claude' }; try { settings = PL.loadSettings(env); } catch { /* defaults */ }
  let why = '';
  if (env.AXF_PIPELINE_SPLITTER || settings.splitProvider === 'claude') {
    try {
      const a = PL.askSplitter(PC.p2SplitPrompt(b, { slots, maxStepMinutes: P2.STEP_MAX_MINUTES }), settings, env, { model: 'fable', build: b.id });
      if (!a.error) {
        const answer = PC.answerJson(a.text);
        const d = P2.normDesign(answer);
        const asked = Array.isArray(answer) ? answer : Array.isArray(answer?.steps) ? answer.steps : [];
        const problems = [];
        const needs = d.steps.map((_, i) => (PC.splitDeps(asked[i]?.dependsOn ?? asked[i]?.needs ?? asked[i]?.after, i, d.steps.length, problems) ?? []).map((id) => Number(id.slice(1)) - 1));
        if (!d.errors.length && !problems.length) return { steps: d.steps.map((x, i) => ({ ...x, needs: needs[i] })), by: 'fable', why: '' };
        why = `the answer did not pass: ${[...d.errors.slice(0, 3).map((x) => `${x.path} ${x.why}`), ...problems.slice(0, 3)].join('; ')}`;
      } else why = a.error;
    } catch (e) { why = str(e.message); }
  } else why = `split provider is ${settings.splitProvider}`;
  const rows = P2.fallbackDesign(b); const needs = PC.rulesDeps(rows);
  return { steps: rows.map((x, i) => ({ ...x, needs: needs[i] })), by: 'fallback', why: str(why, 300) };
}

/**
 * The parts of a design and what each waits on. Steps that share a file go together (build-clash@1 disjointParts), and
 * so does a part that would wait on a later one (two parts tied both ways by their steps are one session's work). What
 * is left is recorded per part: the earlier parts whose output it needs. A dependency inside a part needs no record:
 * its session does those steps in order. → { parts: [[step…]…], after: [[part index…]…] }
 */
export function dependentParts(steps = []) {
  const at = new Map(steps.map((s, i) => [s, i]));
  let parts = BC.disjointParts(steps);
  for (;;) {
    const partOf = new Map(); parts.forEach((p, k) => p.forEach((s) => partOf.set(at.get(s), k)));
    const after = parts.map((p, k) => [...new Set(p.flatMap((s) => (s.needs ?? []).map((i) => partOf.get(i))).filter((q) => q !== undefined && q !== k))].sort((x, y) => x - y));
    const k = after.findIndex((list, i) => list.some((q) => q > i));
    if (k < 0) return { parts, after };
    const q = after[k].find((x) => x > k);
    parts = parts.map((p, i) => (i === k ? [...p, ...parts[q]].sort((x, y) => at.get(x) - at.get(y)) : p)).filter((_, i) => i !== q);
  }
}

/**
 * Ask the VPS model triage gate for the model of each step. The gate decides; a gate that cannot answer (a broken
 * store, a bug) leaves the steps as they are and says so in the log, so a build is never stuck on it.
 */
function gate(b, steps, env, opts = {}) {
  try { return triage.triageSteps(b, steps, { lane: poolOf(b) === 'emergency' ? 'emergency' : 'orchestrator', env, root: REPO_ROOT, ...opts }); }
  catch (e) { logLine({ event: 'triage-failed', build: b.id, error: str(e.message) }); return { steps, decisions: [], changed: [], error: str(e.message) }; }
}

/**
 * One splitter per build. Fable takes minutes to design a build's steps, and more than one pass can find the same
 * build at `pending` in that time (the cron tick, the store-change hook, a tap on Queue). Until Nov 24 2026 each of
 * them asked Fable, and the second answer was written over the first: the store refused it ("step s1 was replaced by
 * another") and left that note on the build after every split. Now the pass that moves a build to `splitting` writes
 * its claim (`splitClaim: { by, at }`) in the same store write; a pass that finds another's fresh claim leaves the
 * build alone, and a split is written only by the pass whose claim is still on the record.
 */
export const SPLIT_CLAIM_MS = 9 * 60e3; // past the splitter's own timeout (pipeline.mjs SPLIT_TIMEOUT_MS): a dead splitter's claim lapses
const ME = `${hostname()}:${process.pid}`;
class Claimed extends Error {}
const claimedByOther = (b, now = Date.now()) => { const c = b?.splitClaim; return !!c && typeof c === 'object' && !!c.by && c.by !== ME && now - Date.parse(c.at) < SPLIT_CLAIM_MS; };
/** Take the build for this pass (pending → splitting, or the claim alone on a build already there). → true when it is ours. */
function claimSplit(id, why) {
  const cur = readBuild(id);
  if (!cur || !at(cur, 'pending', 'splitting') || claimedByOther(cur)) return false;
  try { return !!move(id, cur.status === 'pending' ? 'splitting' : cur.status, { ...(cur.status === 'pending' ? { why } : {}), action: 'pipeline2:split-claim', mutate: (rec) => { if (claimedByOther(rec)) throw new Claimed(); rec.splitClaim = { by: ME, at: nowIso() }; } }); }
  catch (e) { if (e instanceof Claimed) return false; throw e; }
}
/** The model id that really ran the split (the model policy's Fable), as the provenance records it. */
const SPLIT_MODEL = MODEL_IDS[modelKey('fable')] || 'fable';

function splitAll(store, env, out, only = '') {
  for (const b of p2Builds(store).filter((x) => at(x, 'pending', 'splitting') && (!only || x.id === only))) {
    // on hold: nothing of a held build moves, the split included, until it is released
    if (P2.isHeld(b)) { out.waits.push({ id: b.id, why: 'on hold: release it to have it split' }); continue; }
    // build-id@1: nothing is split that the intake gate refuses (a build that reached here without passing the
    // dispatcher's gate pass is checked now, parked as Rejected and reported; it never runs without a person)
    try {
      const g = GATE.gateOfBuild(b, { store, env });
      if (!g.ok) { const r = GATE.rejectBuild(b.id, g); (out.rejected ??= []).push({ id: b.id, reason: g.reason, detail: g.detail, title: b.title, at: r?.at ?? nowIso() }); logLine({ event: 'rejected', build: b.id, reason: g.reason }); continue; }
    } catch (e) { out.waits.push({ id: b.id, why: `the build ID gate could not check it (${String(e?.message || e).slice(0, 200)})` }); continue; }
    const planningOnly = !b.steps.length;
    if (planningOnly && !canAskFable(env)) { out.waits.push({ id: b.id, why: 'Fable designs its steps on the VPS host (the next host tick)' }); continue; }
    if (!claimSplit(b.id, planningOnly ? 'Fable is designing its steps' : 'the orchestrator is splitting it')) { out.waits.push({ id: b.id, why: 'another pass is splitting it (one splitter per build)' }); continue; }
    const slots = slotCount(env);
    let parts; let after = null; let note = ''; let splitBy = 'vps-rules';
    if (planningOnly) {
      const d = designSteps(b, { env, slots });
      // a model Fable's design gave is the splitter's judgement (the gate's `designer` rule reads it); the fallback gives none
      const steps = d.steps.map((x) => ({ needs: x.needs ?? [], text: x.text, model: x.model, ...(d.by === 'fable' ? { suggestedBy: 'splitter' } : {}), ...(x.pin ? { pin: x.pin, pinBy: 'Plan Studio' } : {}), estimate: `${x.minutes} min`, files: x.files, phase: 1 }));
      // one row per designed step; steps that share a file, directly or through a third, go together (build-clash@1), so
      // no two rows touch the same file and each merges cleanly alone
      // and a step waits on another only when it needs its output: the split records that per step (`after`), [] when
      // it needs none, so nothing reads a split as one chain in step order
      ({ parts, after } = dependentParts(steps));
      for (const x of steps) delete x.needs;
      splitBy = d.by === 'fable' ? 'vps-fable' : 'vps-rules';
      const minutes = d.steps.reduce((m, x) => m + x.minutes, 0);
      note = d.by === 'fable'
        ? `Split by Fable into ${d.steps.length} step${d.steps.length === 1 ? '' : 's'} (${minutes} min): ${after.filter((x) => !x.length).length} of ${parts.length} can start at once, ${after.filter((x) => x.length).length} wait on another step's output. The triage gate assigns the models.`
        : `Fable could not split it (${d.why}): one step per planning step instead (${d.steps.length}, ${minutes} min). Review the steps.`;
      logLine({ event: 'design', build: b.id, by: d.by, steps: d.steps.length, why: d.why });
    } else parts = BC.separateParts(P2.splitParts(b.steps.filter((s) => !s.skip), slots)); // parts for the slots, joined until none shares a file
    const when = nowIso();
    // the model of every step is the triage gate's: what the step came with (the splitter's model, an older record's) is a suggestion
    const gated = gate(b, parts.map((p, i) => partStep(p, i, { at: when, by: 'orchestrator' })), env, { at: when });
    // the rows as they are stored: each with its unique id (uid) and who split it
    const rows = gated.steps.map((st, i) => Object.assign(storeCore.normStep(after ? { ...st, after: after[i].map((k) => `s${k + 1}`) } : st, i), { splitBy }));
    // split provenance: where it ran, the model that really ran, when, how many steps
    const split = { by: 'vps', model: splitBy === 'vps-fable' ? SPLIT_MODEL : 'rules', at: when, stepCount: rows.length, host: hostname() };
    // intake: a build that touches what another build has not landed yet carries the clash on its record; it is never held for it
    const clash = intakeClash({ ...b, steps: rows }, when);
    let r = null;
    try {
      r = move(b.id, 'split', { why: `${parts.length} step${parts.length === 1 ? '' : 's'} for ${slots} slot${slots === 1 ? '' : 's'}`,
        mutate: (rec) => {
          // only the pass that holds the claim writes a split, and only once: a late answer is dropped, never written over the steps
          if (rec.splitClaim?.by !== ME) throw new Claimed();
          rec.steps = rows; rec.split = split; rec.splitClaim = null;
          if (clash) rec.clash = clash;
          if (note) rec.notes.push({ text: note, at: when, by: 'orchestrator' });
          if (clash) rec.notes.push({ text: clashNote(clash), at: when, by: 'orchestrator' });
        } });
    } catch (e) {
      if (!(e instanceof Claimed)) throw e;
      logLine({ event: 'split-dropped', build: b.id, why: 'another pass split it first: this answer is not written' });
      continue;
    }
    if (r) triage.logSteps(b, gated.decisions);
    if (r) { out.split.push({ id: b.id, steps: parts.length, slots, by: split.by, model: split.model }); logLine({ event: 'split', build: b.id, steps: parts.length, slots, by: split.by, model: split.model, splitBy }); say('orchestrator', 'done', note || `Split ${b.id} into ${parts.length} step${parts.length === 1 ? '' : 's'} (${slots} slots).`, b.id); }
    if (r && clash) saidClash(b, clash, out);
  }
}

/* ------------------------------------------------------------------ intake: clashes with builds not on main yet */

/**
 * The clash record of a build against every build that is not on main yet (building, or built and waiting to merge),
 * or null: build-clash@1. Emergency builds and hand builds are never checked (they run beside the line by Brett's own
 * hand), and a build that already carries a record is not judged twice (its answer stands).
 *
 * A clash never blocks (Brett, Nov 25 2026): the record comes back already answered by the pipeline (run-all, `auto`),
 * so the build takes its turn like any other. If main really conflicts when it is pulled in, the step's own session
 * resolves it first (pullMain → clashFix) and the lander's fix session does the same on the PR. Run all / Defer are
 * still there to answer by hand (actBuild).
 */
function intakeClash(b, when = nowIso()) {
  if (P2.besideLine(b) || b.clash) return null;
  try { const found = BC.clashRecord(b, p2Builds(loadStore()), { at: when }); return found ? BC.autoAnswer({ clash: found }, { at: when }).clash : null; }
  catch (e) { logLine({ event: 'clash-check-failed', build: b.id, error: str(e.message) }); return null; }
}
const clashNote = (clash) => clip(`${clash.reason} It carries on by itself: every step runs now, and a conflict with main is fixed by a session. To answer by hand: ${clash.options.map((o) => `${o.label} (${o.id})`).join(', or ')}.`, 1500);
function saidClash(b, clash, out, where = '') {
  out.clashes.push({ id: b.id, why: clash.reason, answer: clash.answer, auto: true });
  logLine({ event: 'clash-carried-on', build: b.id, with: clash.with.map((w) => w.buildId), ...(where ? { at: where } : {}) });
  say('orchestrator', 'start', clip(`${b.id}: ${clash.reason} Carrying on by itself; Run all or Defer answers it by hand.`, 400), b.id);
}
/** The same check when a waiting build is about to start (a hand build may have started since its split). The clash goes on its record; it starts all the same. */
function clashAtStart(b, out) {
  const clash = intakeClash(b);
  if (!clash) return;
  if (move(b.id, b.status, { action: 'pipeline2:clash', mutate: (rec) => { rec.clash = clash; rec.notes.push({ text: clashNote(clash), at: nowIso(), by: 'orchestrator' }); } })) saidClash(b, clash, out, 'start');
}
/**
 * Records written while a clash still stopped a build ("rejected", no answer): the pipeline answers each now, so the
 * builds that were stuck that way take their turn on this very pass.
 */
function answerOldClashes(out, only = '') {
  for (const b of p2Builds(loadStore()).filter((x) => BC.isRejected(x) && (!only || x.id === only))) {
    const a = BC.autoAnswer(b, { at: nowIso() });
    if (!a) continue;
    if (move(b.id, b.status, { action: 'pipeline2:clash', mutate: (rec) => { rec.clash = a.clash; rec.notes.push({ text: 'Clashes no longer block: the pipeline answered this one itself (every step runs; a conflict with main is fixed by a session). Run all or Defer still answers it by hand.', at: nowIso(), by: 'orchestrator' }); } })) saidClash(b, a.clash, out, 'unblocked');
  }
}
/** Is this step deferred right now: it waits for a build that has not landed (build-clash@1 stillDeferred)? → that build or null. */
const deferredNow = (s, builds) => (s?.waitsFor ? BC.stillDeferred(s, builds) : null);
/** Is every counted step that is not deferred at one of `statuses` (and is there one)? */
const everyNow = (b, builds, ...statuses) => { const l = P2.liveSteps(b).filter((s) => !deferredNow(s, builds)); return l.length > 0 && l.every((s) => statuses.includes(s.status)); };
/** Nothing of the build can start yet: every step it still has to build waits for another build to land. */
const allDeferred = (b, builds) => { const l = P2.liveSteps(b).filter((s) => !s.done); return l.length > 0 && l.every((s) => deferredNow(s, builds)); };

/* ------------------------------------------------------------------ one active build, then main into each step */

/** On hold (Brett's Hold on a build that waits its turn): it keeps its place and is not activated until released. */
export const isHeld = (b) => P2.isHeld(b);
/** Waiting its turn: at `split`, or failed there with attempts left (a build that failed while it waited starts like any other). */
export const waitsTurn = (b, max = P2.MAX_ATTEMPTS) => P2.WAITING.includes(b.status) || (b.status === P2.FAILED && P2.WAITING.includes(b.failedFrom) && !P2.gaveUp(b, max));
/**
 * The next build to become active: P0 first, then the oldest. Only when no build is active. Emergency builds have their
 * own lane. A clash never keeps a build out (build-clash@1); only one whose every step was deferred by hand waits, for
 * the build they wait for: it does not take the place and does not hold up the builds behind it.
 */
export function nextToActivate(builds, max = P2.MAX_ATTEMPTS) {
  const pr = (b) => ({ P0: 0, P1: 1, P2: 2, P3: 3 }[b.priority] ?? 2);
  return builds.filter((b) => waitsTurn(b, max) && !b.hidden && !P2.isEmergency(b) && !isHeld(b) && !allDeferred(b, builds)).sort((a, b) => pr(a) - pr(b) || String(a.createdAt).localeCompare(String(b.createdAt)))[0] ?? null;
}

/**
 * Cut a step's worktree from fresh origin/main (or pull main into the one already there). Outside any launch.
 * → { dir, branch, conflicts? }: `conflicts` are the files main clashes with on the step's branch; the merge stays open.
 */
export function cutWorktree(b, s, env = process.env) {
  const name = stepName(b, s);
  const dir = join(worktreesRoot(env), name);
  if ((env.AXF_PIPELINE_WORKTREE_MODE || 'git') === 'mkdir') { mkdirSync(dir, { recursive: true }); return { dir, branch: `claude/${name}` }; }
  if (!existsSync(dir)) { PL.ensureWorktree(name, env); return { dir, branch: `claude/${name}` }; }
  const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8', timeout: 300e3 });
  // a merge left open by an earlier pull (its fix session has not run yet) is still the same clash
  const unmerged = () => (git('diff', '--name-only', '--diff-filter=U').stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const open = unmerged();
  if (open.length) return { dir, branch: `claude/${name}`, conflicts: open.slice(0, 40) };
  let r = git('fetch', '-q', 'origin', 'main');
  if (r.status === 0) r = git('merge', '--no-edit', '-q', 'origin/main');
  if (r.status !== 0) {
    // main conflicts with the step's branch: the merge is left open in the worktree and the step's session resolves it
    // first (a clash never fails a step). Anything else (no network, a broken worktree) is still an error.
    const files = unmerged();
    if (files.length) return { dir, branch: `claude/${name}`, conflicts: files.slice(0, 40) };
    throw new Error(`pull main into ${name}: ${str((r.stderr || r.stdout || '').trim(), 300)}`);
  }
  return { dir, branch: `claude/${name}` };
}

/** Does main still have to go into this step: pending (a step with no status counts as pending), pulling, or failed there. */
const needsMain = (s) => !s.skip && (!s.status || at(s, 'pending', 'pulling-main'));

function pullMain(b, env, out) {
  const maxAttempts = attemptCap(env);
  for (const s0 of b.steps) {
    const s = stepOf(readBuild(b.id), s0.id);
    if (!needsMain(s)) continue;
    // deferred (build-clash@1): it waits for another build to land, then gets a worktree cut from the main that has it
    const waitsFor = deferredNow(s, loadStore().builds);
    if (waitsFor) { out.waits.push({ id: b.id, step: s.id, why: `deferred: it starts by itself when ${BC.refName(waitsFor)} lands` }); continue; }
    if (P2.gaveUp(s, maxAttempts)) { out.waits.push({ id: b.id, step: s.id, why: `the main pull gave up after attempt ${s.attempt} of ${maxAttempts}: retry the build to start it again` }); return false; }
    const name = stepName(b, s);
    const dir = join(worktreesRoot(env), name);
    if (s.status !== 'pulling-main' && !move(b.id, 'pulling-main', { step: s.id, why: 'cutting its worktree and pulling main', extra: { worktree: dir, branch: `claude/${name}` } })) return false;
    let cut;
    try { cut = cutWorktree(b, s, env); }
    catch (e) {
      move(b.id, P2.FAILED, { step: s.id, why: str(e.message) });
      out.failed.push({ id: b.id, step: s.id, error: str(e.message) }); logLine({ event: 'pull-main-failed', build: b.id, step: s.id, error: str(e.message) });
      say('orchestrator', 'failed', `Couldn't pull main into ${name}: ${str(e.message, 160)}. Retrying on the next pass.`, b.id);
      return false; // one at a time: the next step waits for this one
    }
    if (cut?.conflicts?.length) {
      // the clash goes to the step's own session: it resolves the open merge, runs the checks, then does its step
      move(b.id, 'ready', { step: s.id, why: `main is in with ${cut.conflicts.length} conflicting file${cut.conflicts.length === 1 ? '' : 's'}: its session resolves them first`, extra: { clashFix: { at: nowIso(), with: 'main', files: cut.conflicts } } });
      out.clashFixes.push({ id: b.id, step: s.id, files: cut.conflicts });
      logLine({ event: 'clash-fix', build: b.id, step: s.id, files: cut.conflicts });
      say('orchestrator', 'start', clip(`${name}: main conflicts in ${cut.conflicts.slice(0, 4).join(', ')}. Its session resolves that first, then builds the step.`, 400), b.id);
    } else move(b.id, 'ready', { step: s.id, why: 'main is in', ...(s.clashFix ? { extra: { clashFix: null } } : {}) });
    out.pulled.push({ id: b.id, step: s.id });
  }
  return true;
}

function prepare(b, env, out) {
  if (at(b, 'pulling-main')) {
    if (b.status === P2.FAILED && !move(b.id, 'pulling-main', { why: 'retrying the main pull' })) return;
    if (!pullMain(b, env, out)) return;
    const all = loadStore().builds;
    const fresh = all.find((x) => x.id === b.id);
    if (!everyNow(fresh, all, 'ready')) return; // deferred steps join later, each with main pulled in when its wait is over
    if (!move(b.id, 'assigning-models', { why: 'every step has main' })) return;
  }
  const cur = readBuild(b.id);
  if (cur.status !== 'assigning-models') return;
  // the worktrees exist now, so the gate measures what it could not at the split (the files that depend on the step's files)
  const gated = gate(cur, cur.steps, env, { measure: true });
  const byId = new Map(gated.steps.map((s) => [s.id, s]));
  const summary = gated.decisions.map((d) => `${d.step} ${d.model} (${d.why})`).join('; ');
  const r = move(b.id, 'ready', { why: 'models assigned by the triage gate', mutate: (rec) => {
    for (const s of rec.steps) { const g = byId.get(s.id); if (g?.triage) { s.model = g.model; s.triage = g.triage; s.modelBy = 'triage'; } }
    if (summary) rec.notes.push({ text: clip(`Models assigned by the triage gate: ${summary}.`, 1500), at: nowIso(), by: 'triage-gate' });
  } });
  if (r) triage.logSteps(cur, gated.decisions);
  out.ready.push(b.id); logLine({ event: 'ready', build: b.id, raised: gated.changed });
}

/* ------------------------------------------------------------------ accounts and launches */

/** Accounts as the dispatcher picks from: the pipeline's view plus usage left from claude-workers. */
function accountRows(env) {
  if (env.AXF_P2_ACCOUNTS) return JSON.parse(env.AXF_P2_ACCOUNTS);
  const read = PL.accountsRead(loadStore(), PL.loadSettings(env), env);
  const rows = new Map((read.rows ?? []).map((r) => [r.name, r]));
  return read.accounts.filter((a) => a.kind !== 'api').map((a) => ({ ...a, usageLeft: rows.get(a.name)?.usageLeft ?? 1, limited: a.limited || rows.get(a.name)?.limited || null }));
}
/** Steps of one build that may run at once: the stepsInParallel setting (default 4); the slot cap still applies. */
export function parallelCap(env = process.env) {
  if (env.AXF_P2_PARALLEL) return Math.max(1, Number(env.AXF_P2_PARALLEL) || 1);
  try { return Math.max(1, Number(PL.loadSettings(env).stepsInParallel) || PC.DEFAULTS.stepsInParallel); } catch { return PC.DEFAULTS.stepsInParallel; }
}
/** The attempt cap: the watchdog's maxAttempts setting (its settings file next to the dispatcher's) when lower than the contract's P2.MAX_ATTEMPTS, else that. */
export function attemptCap(env = process.env) {
  const cap = (n) => (Number.isFinite(n) && n >= 1 ? Math.min(P2.MAX_ATTEMPTS, Math.floor(n)) : P2.MAX_ATTEMPTS); // the contract's ceiling: a setting may lower it, never raise it
  if (env.AXF_P2_MAX_ATTEMPTS) return cap(Number(env.AXF_P2_MAX_ATTEMPTS));
  try { return cap(Number(JSON.parse(readFileSync(join(env.AXF_WATCHDOG2_DIR || join(PL.pipeDir(), 'watchdog2'), 'settings.json'), 'utf8'))?.maxAttempts)); } catch { return P2.MAX_ATTEMPTS; }
}
const inSlot = (s) => ['sending', 'building'].includes(s.status);
/** The slot pool a build's steps go to: `emergency` for an emergency build, else the orchestrator's `builds` pool. */
export const poolOf = (b) => (P2.isEmergency(b) ? 'emergency' : 'builds');
/** Free slots in one pool. The pools never lend: an ordinary step never gets an emergency slot, nor the other way round. */
function freeSlots(env, pool = 'builds') {
  if (env.AXF_P2_SLOTS) {
    const used = p2Builds(loadStore()).filter((b) => poolOf(b) === pool).flatMap((b) => b.steps).filter(inSlot).length;
    const cap = pool === 'emergency' ? Number(env.AXF_P2_EMERGENCY_SLOTS ?? 2) || 0 : Number(env.AXF_P2_SLOTS);
    return Math.max(0, cap - used);
  }
  try { const sl = PL.slotsNow(); return Math.max(0, (pool === 'emergency' ? sl.emergency?.free : sl.free) ?? 0); } catch { return 0; }
}

export function briefOf(b, s) {
  return [
    `# ${b.title}: step ${s.id}`,
    '',
    `Build ${b.id} (Pipeline 2.0), step ${s.id} of ${b.steps.length}. Model ${s.model}. You run headless; nobody is watching.`,
    `Worktree: ${s.worktree} (already cut from main) · branch ${s.branch}.`,
    '',
    ...(s.clashFix?.files?.length ? [
      '## First: the clash with main',
      `main was merged into this branch and conflicts in: ${s.clashFix.files.join(', ')}. The merge is still open in this worktree (\`git status\`).`,
      'Resolve every conflicted file (keep what main has and what this branch adds; never drop either side to make it merge), run the checks and tests of the files you touched until they pass, then commit the merge. If no merge is open any more, run `git fetch origin main && git merge origin/main` and resolve what it reports. Then go on with your step.',
      '',
    ] : []),
    '## Your step',
    s.text,
    ...(s.files?.length ? ['', `Files: ${s.files.join(', ')}. Other steps of this build work on other files at the same time: stay inside yours.`] : []),
    ...(b.detail ? ['', '## The build', str(b.detail, 6000)] : []),
    '',
    '## Rules',
    '- One session, no sub-agents. Commit on this branch only and push it (`git push -u origin HEAD`). Never push to main, never open or merge a PR: the lander merges every step of this build into one PR.',
    '- Opus or Fable only. Heavy steps (npm/vite builds, Playwright) go through `node framework/cli/agent-slots.mjs heavy -- <cmd>`.',
    `- When the step is done and pushed, end the session. The orchestrator marks the step completed when the session exits cleanly.`,
  ].join('\n');
}

/* ------------------------------------------------------------------ a session runs only for an open build */

/**
 * The one rule a session runs under (build-id@1, the expected-state watchdog judges by the same `isOpen`): its build
 * has a build ID and is not complete, archived, rejected or deleted. The dispatcher asks it of the store's record as it
 * is now, never of the copy a pass read earlier: a build can be archived from any status while a launch is under way
 * (Dec 3 2026: a build archived 30 s into its step's launch kept the session, and the watchdog had to stop it).
 * → null when the build may own a session, else why it may not.
 */
export function closedWhy(id) {
  const b = readBuild(id);
  if (isOpenBuild(b)) return null;
  return b ? `${b.id} is ${b.deleted ? 'deleted' : b.status}: a session runs only for a build that is not complete` : `no build has the ID "${id}"`;
}
const closedError = (id, why) => Object.assign(new Error(`refused: ${why}`), { code: 'closed', build: id });

/** End one tmux session. AXF_P2_KILL_LOG (tests) records the name instead; a harness that names its live sessions (AXF_P2_ALIVE) never touches tmux. */
function endSession(name, env) {
  if (env.AXF_P2_KILL_LOG) { appendFileSync(env.AXF_P2_KILL_LOG, `${name}\n`); return true; } // axf-data: not data (a test's record of the sessions that were ended)
  if (env.AXF_P2_ALIVE !== undefined) return true;
  return spawnSync('tmux', ['kill-session', '-t', `=${name}`], { encoding: 'utf8', timeout: 15e3 }).status === 0;
}

/**
 * Stop every step session that is still up for a Pipeline 2.0 build that is no longer open (archived, cancelled,
 * deleted, landed): the dispatcher started them, so the dispatcher ends them the moment their build closes, and every
 * full pass on the host looks again. A session is a closed build's when the build's step recorded it (`tmux`) or its
 * name is axf-<build>--<step>--<agent>; a session an open build recorded is never touched. `build` limits it to one
 * build. Where tmux cannot be asked (the console's container) nothing is done: the host's next pass does it.
 * → [{ id, step, session }]
 */
export function stopClosedSessions({ env = process.env, build = '', by = 'orchestrator' } = {}) {
  const alive = aliveSet(env);
  if (!alive || !alive.size) return [];
  const all = loadStore().builds.filter((b) => b && b.flow === P2.FLOW && typeof b.id === 'string' && b.id);
  const mine = new Set(); for (const b of all) if (isOpenBuild(b)) for (const s of b.steps ?? []) if (s.tmux) mine.add(s.tmux);
  const named = new Map(); const prefixed = new Map();
  for (const b of all) {
    if (isOpenBuild(b) || (build && b.id !== build)) continue;
    for (const s of b.steps ?? []) { if (s.tmux) named.set(s.tmux, { b, s }); prefixed.set(`axf-${stepName(b, s)}`, { b, s }); }
  }
  if (!named.size && !prefixed.size) return [];
  const stopped = [];
  for (const name of alive) {
    if (mine.has(name)) continue;
    const cut = name.lastIndexOf('--');
    const hit = named.get(name) ?? (cut > 0 ? prefixed.get(name.slice(0, cut)) : null);
    if (!hit) continue;
    const { b, s } = hit;
    const ok = endSession(name, env);
    try { lock.release(stepName(b, s), { dir: s.worktree }); } catch { /* gone with the worktree */ }
    logLine({ event: ok ? 'closed-session-stopped' : 'closed-session-stop-failed', build: b.id, step: s.id, session: name, status: b.deleted ? 'deleted' : b.status, by });
    if (ok) stopped.push({ id: b.id, step: s.id, session: name });
  }
  return stopped;
}

/** Start one step's session in its pre-cut worktree. Never cuts a worktree (that happened in pulling-main). */
export function launchStep(b, s, { account, model }, { env = process.env, launcher = env.AXF_PIPELINE_LAUNCHER || join(REPO_ROOT, 'deploy', 'claude-headless.sh') } = {}) {
  const name = stepName(b, s);
  const dir = s.worktree;
  // asked of the store as it is now, right before anything is started: a session runs only for an open build
  { const why = closedWhy(b.id); if (why) throw closedError(b.id, why); }
  if (!dir || !existsSync(dir)) throw Object.assign(new Error(`the worktree of ${name} is missing (${dir || 'none'}): it is cut before launch, never at launch`), { code: 'no-worktree' });
  lock.acquire(name, { dir, account, by: 'dispatcher', env: lockEnv(env) });
  writeFileSync(join(dir, '.axf-brief.md'), `${briefOf(b, s)}\n`);
  const token = issueDispatch(name, { account, model, env });
  const key = modelKey(model) || 'opus';
  const args = ['--name', name, '--account', account, '--brief', '.axf-brief.md', '--log', `${name}.log`, '--', '--model', MODEL_IDS[key], ...CLAUDE_ARGS];
  // a stripped environment (a detached store hook) has no HOME: the launcher needs it (and its PATH entry)
  const e = { ...env, HOME: env.HOME || homedir() || '/root', AXF_DISPATCH_TOKEN: token, AXF_SURFACE: 'pipeline', AXF_MODEL: key, AXF_BUILD_ID: b.id, AXF_BUILD_STEP: s.id, AXF_CLAUDE_ACCOUNT: account, AXF_ACCOUNT_SWITCHES: '0' };
  let r;
  try { r = spawnSync('bash', [launcher, ...args], { cwd: dir, encoding: 'utf8', timeout: 120e3, env: e }); }
  catch (err) { lock.release(name, { dir }); throw err; }
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  const session = /started (axf-\S+) in/.exec(text)?.[1] ?? /queued at position \d+ \((hl-[a-z0-9-]+)/.exec(text)?.[1] ?? '';
  const slot = /\((hl-[a-z0-9-]+)/.exec(text)?.[1] ?? '';
  if (r.status !== 0 || (!session && !/queued at position/.test(text))) {
    lock.release(name, { dir });
    throw new Error(`launcher exit ${r.status}: ${str(text.trim().split('\n').filter(Boolean).pop() || 'no output', 300)}`);
  }
  lock.beat(name, { dir, session });
  return { session, slot };
}

/** The gate's new answer for a failed step, when it differs from the model the step has: { model, triage, decision } or null. */
function retriage(b, s, env) {
  const g = gate(b, [s], env);
  const d = g.decisions[0];
  return d && d.model !== s.model ? { model: d.model, triage: g.steps[0].triage, decision: d } : null;
}

/** Accounts a step failed on before (its log: launch refusals and limit exits), newest attempts only. */
const failedOn = (s) => (s.statusLog ?? []).filter((l) => l.status === P2.FAILED).slice(-4).map((l) => /^launch on ([a-z0-9-]+):/.exec(l.why || '')?.[1] ?? /^([a-z0-9-]+) hit its/.exec(l.why || '')?.[1] ?? '').filter(Boolean);

/** Did the step's last failure say only that its account hit a usage limit (pipeline.mjs exitDecision's words)? */
const limitOnly = (s) => / hit its usage limit$/.test((s.statusLog ?? []).filter((l) => l.status === P2.FAILED).pop()?.why || '');

/** Is this step parked waiting for an account with its model (account-switch@1)? The watchdog's retry pass resumes it. */
const accountWait = (b, s, env) => { try { return waitingOf(readSwitches(env)).find((r) => r.build === b.id && r.step === s.id && (r.jobKind || 'build-step') === 'build-step') ?? null; } catch { return null; } };

/**
 * Send every sendable step of the active build to a free slot, one at a time, up to stepsInParallel of them at once; a
 * failed launch retries on another account at once. A step that used up its attempts is left failed (the give-up is final).
 */
function dispatch(b, env, out, { launch = launchStep } = {}) {
  const cap = parallelCap(env); const maxAttempts = attemptCap(env);
  const running = b.steps.filter(inSlot).length;
  const pool = poolOf(b);
  let free = Math.min(freeSlots(env, pool), cap - running);
  for (const s of b.steps.filter((x) => P2.gaveUp(x, maxAttempts) && ['ready', 'sending', 'building'].includes(x.failedFrom))) out.waits.push({ id: b.id, step: s.id, why: `gave up after attempt ${s.attempt} of ${maxAttempts}: the watchdog escalates it or Brett decides; never relaunched here` });
  if (free <= 0) { out.waits.push({ id: b.id, why: running >= cap ? `${running} of ${cap} steps already running (stepsInParallel)` : pool === 'emergency' ? 'no free emergency slot: the next step goes out when one frees' : 'no free slot: the next step goes out when one frees' }); return; }
  let accounts = accountRows(env);
  const refusedNow = new Set(); // an account that refused a launch in this pass gets no other step of it
  for (const s0 of b.steps) {
    if (free <= 0) break;
    const cur = readBuild(b.id);
    const s = stepOf(cur, s0.id);
    if (!P2.sendable(s, maxAttempts)) continue;
    if (s.status === P2.FAILED && limitOnly(s)) { const w = accountWait(b, s, env); if (w) { out.waits.push({ id: b.id, step: s.id, why: `waiting for an account with ${w.model} (${w.waitReason || 'limit'}) since ${w.at}` }); continue; } }
    const tried = [];
    // a retry goes to another account: never the one it just failed on, nor one that refused this step before (after
    // an account limit the step's `account` is the one it was switched to: that one stays allowed)
    const avoid = new Set([...(s.status === P2.FAILED && s.account && !limitOnly(s) ? [s.account] : []), ...failedOn(s), ...(s.tried ?? []).filter((n) => !(limitOnly(s) && n === s.account))]);
    for (;;) {
      const fresh = stepOf(readBuild(b.id), s.id);
      if (!P2.sendable(fresh, maxAttempts)) { if (P2.gaveUp(fresh, maxAttempts)) logLine({ event: 'gave-up', build: b.id, step: s.id, attempt: fresh.attempt, max: maxAttempts }); break; }
      const onBuild = {}; for (const x of readBuild(b.id).steps) if (['sending', 'building'].includes(x.status) && x.account) onBuild[x.account] = (onBuild[x.account] ?? 0) + 1;
      // a step at `ready` with an `account` is pinned (the watchdog's relaunch chose it): that account, unless it is
      // marked out, full, or refused this step in this pass; otherwise the normal pick (never an out account)
      // a step that failed in its session asks the gate again before it goes back out (second try); the gate only
      // changes its model through a rule, and the new model is what the account is picked for
      // (never after an account limit: account-switch@1 keeps the model the step was assigned)
      const again = fresh.status === P2.FAILED && !limitOnly(fresh) ? retriage(b, fresh, env) : null;
      if (again) fresh.model = again.model;
      let a = P2.pinnedAccount(accounts, fresh, { model: fresh.model, exclude: [...tried, ...refusedNow] });
      if (a) logLine({ event: 'pinned-account', build: b.id, step: s.id, account: a.name });
      else if (fresh.status === 'ready' && fresh.account && !tried.includes(fresh.account)) logLine({ event: 'pin-skipped', build: b.id, step: s.id, account: fresh.account, why: 'marked out, full or refused: the normal pick chooses' });
      a ??= P2.pickAccount(accounts, { model: fresh.model, onBuild, exclude: [...tried, ...refusedNow, ...avoid] });
      // every account was avoided for this step: give the ones it failed on before another go (never one refused this pass)
      if (!a && avoid.size) a = P2.pickAccount(accounts, { model: fresh.model, onBuild, exclude: [...tried, ...refusedNow] });
      if (!a) {
        out.waits.push({ id: b.id, step: s.id, why: `no account with usage left for ${fresh.model}${tried.length ? ` (tried ${tried.join(', ')})` : ''}` });
        logLine({ event: 'no-account', build: b.id, step: s.id, tried });
        return;
      }
      const to = fresh.status === P2.FAILED ? retryTo(fresh, 'sending') : 'sending';
      // account-switch@1: a step that only stopped because its account hit a limit goes out again without using up an
      // attempt (the wait for an account is not a failure of the step)
      const free1 = fresh.status === P2.FAILED && limitOnly(fresh) ? { attempt: Math.max(1, Number(fresh.attempt) || 1) } : {};
      if (!move(b.id, to, { step: s.id, why: `to ${a.name}${free1.attempt ? ' (after an account limit: not counted as an attempt)' : ''}`, extra: { account: a.name, ...free1, ...(again ? { model: again.model, triage: again.triage, modelBy: 'triage' } : {}) } })) break;
      if (again) { triage.logSteps(b, [{ step: s.id, ...again.decision }]); logLine({ event: 'retriaged', build: b.id, step: s.id, model: again.model, rule: again.decision.rule }); }
      const bNow = readBuild(b.id);
      if (at(bNow, 'ready', 'sending') && bNow.status !== 'sending') move(b.id, bNow.status === P2.FAILED ? retryTo(bNow, 'sending', 'build') : 'sending', { why: `sending ${s.id}` });
      try {
        // pre-cut in pulling-main; one that vanished since (a cleanup, a dead worktree) is cut again here, in the pass,
        // so the launch itself never cuts one and never times out on it
        const st = stepOf(bNow, s.id);
        let bL = bNow;
        if (!st.worktree || !existsSync(st.worktree)) {
          const w = cutWorktree(bNow, st, env);
          move(b.id, st.status, { step: s.id, why: 'worktree cut again', extra: { worktree: w.dir, branch: w.branch } });
          logLine({ event: 'worktree-recut', build: b.id, step: s.id }); bL = readBuild(b.id);
        }
        // the build was archived, cancelled or deleted since this pass read it: nothing of it is started
        { const why = closedWhy(b.id); if (why) throw closedError(b.id, why); }
        const r = launch(bL, stepOf(bL, s.id), { account: a.name, model: fresh.model }, { env });
        // closed while the launcher ran (it takes up to two minutes): the session it started is ended at once
        { const why = closedWhy(b.id);
          if (why) {
            if (r?.session) endSession(r.session, env);
            try { lock.release(stepName(bL, s), { dir: stepOf(bL, s.id).worktree }); } catch { /* gone with the worktree */ }
            out.stopped.push({ id: b.id, step: s.id, session: r?.session || '' });
            logLine({ event: 'closed-session-stopped', build: b.id, step: s.id, session: r?.session || '', by: 'dispatcher', why });
            return;
          } }
        move(b.id, 'building', { step: s.id, why: `${r.session || 'queued'} on ${a.name}`, extra: { account: a.name, tmux: r.session, slot: r.slot } });
        const bb = readBuild(b.id);
        if (bb.status !== 'building') move(b.id, 'building', { why: `${s.id} is in a slot` });
        out.launched.push({ id: b.id, step: s.id, account: a.name, model: fresh.model, session: r.session });
        logLine({ event: 'launched', build: b.id, step: s.id, account: a.name, model: fresh.model, session: r.session });
        accounts = accounts.map((x) => (x.name === a.name ? { ...x, free: (x.free ?? 1) - 1 } : x));
        free -= 1;
        break;
      } catch (e) {
        // its build is no longer open: not a failed launch, nothing to retry, nothing more of this build goes out
        if (e.code === 'closed') { out.waits.push({ id: b.id, step: s.id, why: str(e.message) }); logLine({ event: 'launch-closed', build: b.id, step: s.id, error: str(e.message) }); return; }
        // the step's own lock refused it (build-lock code 'live': a tmux session, a claude pid or a fresh lock of
        // <build>--<step> is up): its session is running, so it is building, not a failed launch. Counting it as one
        // burned the step's attempts while that session worked and left the build stuck after it ended (B-3425).
        if (e.code === 'live') {
          const holder = e.liveness?.lock?.account || fresh.account || a.name;
          move(b.id, 'building', { step: s.id, why: `its session is already live: ${str(e.message, 200)}`, extra: { account: holder } });
          if (readBuild(b.id).status !== 'building') move(b.id, 'building', { why: `${s.id} is in a slot` });
          out.waits.push({ id: b.id, step: s.id, why: 'its session is already live' });
          logLine({ event: 'launch-live', build: b.id, step: s.id, account: holder, error: str(e.message) });
          free -= 1;
          break;
        }
        tried.push(a.name); refusedNow.add(a.name);
        move(b.id, P2.FAILED, { step: s.id, why: `launch on ${a.name}: ${str(e.message)}` });
        out.failed.push({ id: b.id, step: s.id, account: a.name, error: str(e.message) });
        logLine({ event: 'launch-failed', build: b.id, step: s.id, account: a.name, error: str(e.message) });
        say('dispatcher', 'failed', `Couldn't start ${stepName(b, s)} on ${a.name}: ${str(e.message, 160)}. Retrying on another account.`, b.id);
        if (e.code === 'no-worktree' || /^pull main into/.test(e.message)) return; // the worktree itself is broken: the next pass (or the watchdog) cuts it again
      }
    }
  }
}

/* ------------------------------------------------------------------ step exits */

const aliveSet = (env) => (env.AXF_P2_ALIVE !== undefined ? new Set(env.AXF_P2_ALIVE.split(',').filter(Boolean)) : (() => { const r = spawnSync('tmux', ['ls', '-F', '#S'], { encoding: 'utf8' }); return r.status === 0 ? new Set(r.stdout.split('\n').filter(Boolean)) : /no server running|error connecting/.test(r.stderr || '') ? new Set() : null; })());

/**
 * A step's session ended (claude-headless.sh → pipeline.mjs exit → here, or the pass finding its session gone): exit 0
 * without a limit = completed; anything else = failed (attempt N), retried forward by the next dispatch on another
 * account. When every step is completed the build is build-complete (the lander takes it).
 */
export function stepExit(id, sid, { exit = 0, hit = '', account = '', session = '', by = 'headless', env = process.env } = {}) {
  const b = readBuild(id);
  if (!b || b.flow !== P2.FLOW) return { ok: false, why: `${id} is not a Pipeline 2.0 build` };
  const s = stepOf(b, sid);
  if (!s) return { ok: false, why: `no step ${sid} in ${id}` };
  if (!['sending', 'building'].includes(s.status) || (session && s.tmux && s.tmux !== session)) return { ok: true, why: `${id}/${sid} is ${s.status}: nothing to end` };
  try { lock.release(stepName(b, s), { dir: s.worktree }); } catch { /* gone with the worktree */ }
  const clean = Number(exit) === 0 && !hit;
  const why = clean ? 'session ended cleanly' : hit ? `${account || s.account} hit its ${hit === 'auth' ? 'login' : 'usage'} limit` : `session exit ${exit}`;
  move(id, clean ? 'completed' : P2.FAILED, { step: sid, by, why });
  logLine({ event: clean ? 'step-completed' : 'step-failed', build: id, step: sid, exit, hit, account: account || s.account });
  const after = readBuild(id);
  if (P2.everyStep(after, 'completed')) { move(id, 'build-complete', { by, why: 'every step completed' }); say('dispatcher', 'done', `${id}: every step completed. Over to the lander.`, id); }
  return { ok: true, status: clean ? 'completed' : P2.FAILED };
}

function sweepEnded(b, env, out) {
  const alive = aliveSet(env); if (!alive) return;
  for (const s of b.steps) {
    if (s.status !== 'building' || !s.tmux || alive.has(s.tmux)) continue;
    // the session is gone and its exit never reached us: the events file says how it ended, else it vanished
    let exit = 1; let hit = '';
    try {
      const t = spawnSync('tail', ['-n', '4000', join(env.AXF_HEADLESS_DIR || '/var/tmp/axf-headless', 'events.jsonl')], { encoding: 'utf8' }).stdout || '';
      const end = t.split('\n').filter((l) => l.includes(`"session":"${s.tmux}"`) && l.includes('session-end')).pop();
      if (end) exit = Number(JSON.parse(end).exit) || 0;
      const log = join(s.worktree || '', `${stepName(b, s)}.log`);
      const tl = existsSync(log) ? spawnSync('tail', ['-n', '40', log], { encoding: 'utf8' }).stdout || '' : '';
      if (/hit your (?:weekly |daily |session |5-hour )?limit|usage limit reached|out of credits/i.test(tl)) hit = 'usage';
    } catch { /* judged as vanished */ }
    out.ended.push({ id: b.id, step: s.id, exit, hit });
    stepExit(b.id, s.id, { exit, hit, session: s.tmux, by: 'orchestrator', env });
  }
}

/* ------------------------------------------------------------------ one pass */

/**
 * One pass over every Pipeline 2.0 build (the tick, the store-change hook and a step exit all call this, under the
 * dispatcher's lock). `build` limits the pass to that one build (`orchestrator.mjs tick --build <id>`, the watchdog's
 * nudge): only it is split, it is activated only when it is the next in line, and the active-build work runs only when
 * it is the active build. The one-active-build rule is the same either way. → { split, pulled, ready, launched,
 * failed, ended, waits, active, build }
 */
export function advance({ env = process.env, launch = launchStep, build = '' } = {}) {
  if (!PL) throw new Error('pipeline2: pipeline.mjs is not bound (import it, or call ready() first)');
  const out = { split: [], rejected: [], clashes: [], clashFixes: [], prs: [], pulled: [], ready: [], launched: [], failed: [], ended: [], stopped: [], waits: [], held: [], active: '', emergency: [], hand: [], budget: null, ...(build ? { build } : {}) };
  let store = loadStore();
  // sessions, their meters and tmux are on the VPS host: the budgets and the hand builds are looked after there only
  // (a test harness, which names its accounts in AXF_P2_ACCOUNTS, takes part only when it brings its own meters folder)
  if (!build && (env.AXF_P2_ACCOUNTS ? !!env.AXF_HEADLESS_DIR : !PL.seesAccounts || PL.seesAccounts(env))) {
    // build-budget@1: a build at its cap, or every build at the day's cap, is stopped before anything else is decided
    try {
      out.budget = budget.enforce({ env, by: 'budget' });
      for (const x of out.budget.stopped ?? []) logLine({ event: 'budget-stop', build: x.id, kind: x.kind, spentUsd: x.spentUsd, capUsd: x.capUsd });
      for (const x of out.budget.cleared ?? []) logLine({ event: 'budget-clear', build: x.id, kind: x.kind });
    } catch (e) { logLine({ event: 'budget-failed', error: str(e.message) }); }
    // hand builds: only their session's end is watched here (its own exit call is the first to say so)
    try { out.hand = hand.sweep({ env }); for (const x of out.hand) logLine({ event: 'hand-ended', build: x.id, status: x.status, why: x.why }); }
    catch (e) { logLine({ event: 'hand-sweep-failed', error: str(e.message) }); }
    store = loadStore();
    // a hand build started outside this flow: the first pass that sees it building opens its draft PR
    for (const h of P2.handBuilds(p2Builds(store))) ensureDraftPr(h, env, out);
  }
  // a build that closed (archived, cancelled, deleted, landed) keeps no session: the ones still up are ended here, on the host
  try { out.stopped.push(...stopClosedSessions({ env, build })); } catch (e) { logLine({ event: 'closed-sweep-failed', error: str(e.message) }); }
  const dayStop = out.budget?.daily?.reached ? out.budget.daily : null;
  // a built build's draft PR goes out of draft (on the host: git and the GitHub token are there)
  if (!build && (env.AXF_P2_ACCOUNTS || !PL.seesAccounts || PL.seesAccounts(env))) readyDraftPrs(env, out);
  answerOldClashes(out, build);
  splitAll(loadStore(), env, out, build);
  advanceEmergency(env, out, { launch, build });
  store = loadStore();
  let { active, others } = P2.activeBuild(p2Builds(store));
  for (const o of others) { out.waits.push({ id: o.id, why: `one active build at a time: ${active.id} is active (this one is a breach, left for the watchdog)` }); logLine({ event: 'active-breach', build: o.id, active: active.id }); }
  if (!active && dayStop) out.waits.push({ id: '', why: `the daily budget is reached ($${dayStop.spentUsd} of $${dayStop.capUsd}): no build takes the active place until tomorrow, or until the cap is raised` });
  if (!active && !dayStop) {
    // the next in line starts; a clash with a build that is not on main yet goes on its record and never keeps it out
    {
      const next = nextToActivate(p2Builds(loadStore()), attemptCap(env));
      // main-hold@1: while main is red after a CI skip the next in line does not start (the check lets the
      // fix-forward build through); the dispatcher's tick writes the build note
      const hold = next && (!build || next.id === build) && typeof PL.mainHold === 'function' ? PL.mainHold(next.id, { env }) : null;
      if (hold?.held) { out.held.push({ id: next.id, reason: hold.reason }); logLine({ event: 'main-hold', build: next.id, reason: hold.reason }); }
      else if (next && (!build || next.id === build)) {
        clashAtStart(next, out);
        if (move(next.id, 'pulling-main', { why: next.status === P2.FAILED ? 'no other build is active (it failed while it waited: starting it now)' : 'no other build is active' })) active = readBuild(next.id);
      }
    }
    store = loadStore();
  }
  { const all = p2Builds(store);
    const whyWaits = (w) => (out.held.some((h) => h.id === w.id) ? PL.mainHoldWhy(out.held.find((h) => h.id === w.id).reason) : isHeld(w) ? 'on hold: release it to give it its turn'
        : allDeferred(w, all) ? `every step is deferred: it starts by itself when ${BC.refName(deferredNow(P2.liveSteps(w).find((s) => deferredNow(s, all)), all))} lands`
          : `waiting for ${active?.id ?? 'the active build'} to land (one active build at a time; nothing pulls main while one is active)`);
    for (const w of all.filter((b) => waitsTurn(b, attemptCap(env)) && !P2.isEmergency(b) && b.id !== active?.id && (!build || b.id === build))) out.waits.push({ id: w.id, why: whyWaits(w) }); }
  if (!active) return out;
  out.active = active.id;
  if (build && active.id !== build) return out;
  // worktrees, tmux and the logins are on the VPS host: elsewhere (the console's container) the pass stops after the split
  if (!env.AXF_P2_ACCOUNTS && PL.seesAccounts && !PL.seesAccounts(env)) { out.waits.push({ id: active.id, why: 'main pulls and launches run on the VPS host (the next host tick)' }); return out; }
  ensureDraftPr(active, env, out);
  work(active, env, out, { launch });
  return out;
}

/* ------------------------------------------------------------------ the draft PR a build gets the moment it starts */

/**
 * Brett, Nov 24 2026: open a PR as soon as a build starts, "because I want that in the build store, so the
 * orchestrator and Plan Studio knows what PRs ... are going on." The moment a build has the active place (an emergency
 * build: the moment it skips the line; a hand build: the first pass that sees it building) it gets a draft PR and the
 * store gets its number and link (`pr`, `prUrl`, `prDraft`, `branch`).
 *
 * The PR is on the branch the lander lands the build from (lander@1 groupBranch: `lander/<build>`). Nothing is built
 * yet, so the branch starts as one empty commit on main marked [skip ci]: CI is held until real commits arrive. The
 * lander later force-pushes the combined step branches to the same branch, so this PR is the one that lands. Once the
 * build is built the PR is taken out of draft (readyDraftPrs), since GitHub refuses to merge a draft.
 * A fix build (`fixFor` set) is the exception: the lander has already cut its branch fix/<build>-<n> off main
 * (deploy/lander/fix-pr.mjs) and the fix session pushes there, so its PR is on that branch, the one the lander's
 * ownPr() looks at. A PR on lander/<id> would never receive the fix commits. That branch gets no empty start commit
 * (the session's push must stay a fast-forward): until the first fix commit is pushed GitHub has nothing to open a PR
 * from, and the PR is opened on a later try.
 * A failure never stops the build: it is logged and tried again after DRAFT_PR_RETRY_MS.
 * AXF_P2_DRAFT_PR=off turns it off; AXF_P2_DRAFT_PR_CMD (tests) is a command that prints { number, url } as JSON.
 */
export const DRAFT_PR_RETRY_MS = 5 * 60e3;
/**
 * The branch a build's PR is on. A fix build (fix-pr@1): the fix branch itself, as its record has it (fix-branch@1:
 * `fixBranchName` made it; its session pushes there and the lander opens the PR there), never a lander/… copy.
 * Any other build: the lander's branch.
 */
export const isFixBuild = (b) => !!normFixFor(b?.fixFor);
export const prBranch = (b) => (isFixBuild(b) ? str(b.branch, 200) || fixBranchName(b.id) : `lander/${b.id}`);
/** Whether the orchestrator may seed the PR branch with an empty start commit: only on lander/<id>, never on a fix build's own branch. */
export const seedsStartCommit = (b) => !isFixBuild(b);
const prTriesFile = () => join(PL.pipeDir(), 'draft-pr-tries.json');
const readTries = () => { try { return JSON.parse(readFileSync(prTriesFile(), 'utf8')) ?? {}; } catch { return {}; } };

/** git in this checkout and the GitHub API of its origin: { git, need, slug, api(method, path, body) → { code, data } }. */
function github(env) {
  const git = (...a) => spawnSync('git', a, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120e3 });
  const need = (r, what) => { if (r.status !== 0) throw new Error(`${what}: ${str((r.stderr || r.stdout || r.error?.message || '').trim(), 200)}`); return (r.stdout || '').trim(); };
  const slug = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/.exec(need(git('remote', 'get-url', 'origin'), 'reading the remote'))?.[1];
  if (!slug) throw new Error('origin is not a GitHub repository');
  let tok = '';
  // the token goes to curl on stdin (a config), never on the command line
  const api = (method, path, body) => {
    tok ||= need(spawnSync(process.execPath, [join(REPO_ROOT, 'framework', 'cli', 'github-token.mjs'), 'token'], { encoding: 'utf8', timeout: 60e3, env }), 'the GitHub token');
    if (!tok) throw new Error('no GitHub token (framework/cli/github-token.mjs token)');
    const r = spawnSync('curl', ['-sS', '-m', '20', '-X', method, '-K', '-', '-w', '\n%{http_code}', ...(body ? ['--data-binary', JSON.stringify(body)] : []), `https://api.github.com${path}`],
      { input: `header = "Authorization: Bearer ${tok}"\nheader = "Accept: application/vnd.github+json"\nheader = "User-Agent: axf-orchestrator"\n`, encoding: 'utf8', timeout: 30e3 });
    if (r.status !== 0) throw new Error(`GitHub ${method} ${path}: ${str((r.stderr || '').trim(), 200) || 'no answer'}`);
    const i = r.stdout.lastIndexOf('\n'); const code = Number(r.stdout.slice(i + 1)); let data = null; try { data = JSON.parse(r.stdout.slice(0, i)); } catch { /* not JSON */ }
    return { code, data };
  };
  return { git, need, slug, api };
}

/** Open (or find) the draft PR of a build. → { number, url, branch }; null when this host opens none; throws with the reason. */
export function openDraftPr(b, env = process.env) {
  const branch = prBranch(b);
  if (env.AXF_P2_DRAFT_PR_CMD) {
    const r = spawnSync('bash', ['-c', env.AXF_P2_DRAFT_PR_CMD], { encoding: 'utf8', timeout: 60e3, env: { ...env, AXF_BUILD_ID: b.id, AXF_BUILD_BRANCH: branch } });
    if (r.status !== 0) throw new Error(`draft PR command exit ${r.status}: ${str((r.stderr || r.stdout || '').trim(), 200)}`);
    const j = JSON.parse((r.stdout || '').trim().split('\n').pop() || 'null');
    return j && Number(j.number) > 0 ? { number: Number(j.number), url: str(j.url, 300), branch } : null;
  }
  if ((env.AXF_PIPELINE_WORKTREE_MODE || 'git') === 'mkdir') return null; // a test harness without git
  const { git, need, slug, api } = github(env);
  const fix = isFixBuild(b);
  if (fix) {
    // a fix build's PR is on the branch its session pushes to: no start commit is ever put on it (the session's push
    // would be refused), so the PR is opened once the fix is there. Until then there is no PR and nothing to show
    if (!need(git('ls-remote', '--heads', 'origin', branch), `looking for ${branch}`)) return null;
    need(git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main', `+refs/heads/${branch}:refs/remotes/origin/${branch}`), `fetching ${branch}`);
    if (!(Number(need(git('rev-list', '--count', `origin/main..origin/${branch}`), `reading ${branch}`)) > 0)) return null;
  } else if (!need(git('ls-remote', '--heads', 'origin', branch), `looking for ${branch}`)) {
    need(git('fetch', '-q', 'origin', 'main'), 'fetching main');
    const who = git('config', 'user.email').stdout?.trim() ? [] : ['-c', 'user.name=AXF orchestrator', '-c', 'user.email=orchestrator@axf.local'];
    const sha = need(git(...who, 'commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', `Build ${b.id}: started [skip ci]\n\nAn empty commit so the build has a draft PR from the start. The lander replaces it with the build's steps.`), 'the start commit');
    need(git('push', '-q', 'origin', `${sha}:refs/heads/${branch}`), `pushing ${branch}`);
  }
  const open = api('GET', `/repos/${slug}/pulls?state=open&head=${encodeURIComponent(`${slug.split('/')[0]}:${branch}`)}`);
  let pr = Array.isArray(open.data) && open.data[0] ? open.data[0] : null;
  if (!pr) {
    const body = (fix
      ? [`Fix build \`${b.id}\` for \`${normFixFor(b.fixFor).build}\` (attempt ${normFixFor(b.fixFor).attempt}): the fix's own PR, on the branch its session pushes to (\`${branch}\`).`, '', 'Draft until the fix session ends: the lander then runs CI once on this branch and merges it.']
      : [`Build \`${b.id}\`${b.number ? ` (${b.number})` : ''}: opened by the orchestrator the moment the build started, so the builds store carries its PR from the start.`, '', 'Draft until the build is built: the lander puts the build\'s steps on this branch, runs CI once and merges it.']).join('\n');
    const make = (draft) => api('POST', `/repos/${slug}/pulls`, { title: str(b.title || b.id, 100), head: branch, base: 'main', body, draft });
    let made = make(true);
    if (made.code === 422 && /draft/i.test(JSON.stringify(made.data ?? ''))) made = make(false); // a repository without draft PRs
    if (made.code === 422 && /no commits between/i.test(JSON.stringify(made.data ?? ''))) throw new Error(`${branch} has no commits ahead of main yet: the PR is opened once the first one is pushed`);
    if (made.code !== 201) throw new Error(`opening the PR: GitHub ${made.code} ${str(made.data?.message, 200)}`);
    pr = made.data;
  }
  return { number: Number(pr.number), url: str(pr.html_url, 300), branch, draft: pr.draft === true };
}

/**
 * Take a built build's PR out of draft, so the lander can merge it (GitHub refuses to merge a draft). GitHub's REST
 * cannot do this; its GraphQL `markPullRequestReadyForReview` can. → true when the PR is ready; throws with the reason.
 */
export function readyDraftPr(b, env = process.env) {
  if (env.AXF_P2_DRAFT_PR_CMD) {
    const r = spawnSync('bash', ['-c', env.AXF_P2_DRAFT_PR_CMD], { encoding: 'utf8', timeout: 60e3, env: { ...env, AXF_BUILD_ID: b.id, AXF_BUILD_BRANCH: prBranch(b), AXF_PR_ACTION: 'ready', AXF_PR_NUMBER: String(b.pr) } });
    if (r.status !== 0) throw new Error(`draft PR command exit ${r.status}: ${str((r.stderr || r.stdout || '').trim(), 200)}`);
    return true;
  }
  if ((env.AXF_PIPELINE_WORKTREE_MODE || 'git') === 'mkdir') return false;
  const { slug, api } = github(env);
  const pr = api('GET', `/repos/${slug}/pulls/${Number(b.pr)}`);
  if (pr.code !== 200) throw new Error(`reading PR #${b.pr}: GitHub ${pr.code} ${str(pr.data?.message, 200)}`);
  if (pr.data.draft !== true) return true;
  const q = api('POST', '/graphql', { query: 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }', variables: { id: pr.data.node_id } });
  if (q.code !== 200 || q.data?.errors?.length) throw new Error(`marking PR #${b.pr} ready: GitHub ${q.code} ${str(q.data?.errors?.[0]?.message ?? q.data?.message, 200)}`);
  return true;
}
/** Every built build whose PR is still a draft: out of draft, and the store says so (tried again after DRAFT_PR_RETRY_MS on a failure). */
function readyDraftPrs(env, out) {
  if (env.AXF_P2_DRAFT_PR === 'off') return;
  for (const b of p2Builds(loadStore()).filter((x) => x.prDraft === true && Number(x.pr) > 0 && at(x, 'build-complete', ...P2.LANDING_GROUP))) {
    try {
      const key = `${b.id}:ready`; const tries = readTries();
      if (tries[key] && Date.now() - Date.parse(tries[key].at) < DRAFT_PR_RETRY_MS) continue;
      let done = false; let error = '';
      try { done = readyDraftPr(b, env); } catch (e) { error = str(e.message); }
      if (error) {
        mkdirSync(dirname(prTriesFile()), { recursive: true }); writeFileSync(prTriesFile(), `${JSON.stringify(Object.fromEntries(Object.entries({ ...tries, [key]: { at: nowIso(), error } }).slice(-200)))}\n`); // axf-data: not data (host-local: when a draft PR was last tried)
        logLine({ event: 'pr-ready-failed', build: b.id, pr: Number(b.pr), error });
        out.waits.push({ id: b.id, why: `PR #${b.pr} is still a draft and could not be marked ready (${str(error, 160)}): the lander cannot merge it until it is; tried again in ${Math.round(DRAFT_PR_RETRY_MS / 60e3)} min` });
        continue;
      }
      if (done && move(b.id, b.status, { action: 'pipeline2:pr-ready', mutate: (rec) => { rec.prDraft = false; rec.notes.push({ text: `PR #${b.pr} is out of draft: the build is built, the lander takes it.`, at: nowIso(), by: 'orchestrator' }); } })) logLine({ event: 'pr-ready', build: b.id, pr: Number(b.pr) });
    } catch (e) { logLine({ event: 'pr-ready-failed', build: b.id, error: str(e.message) }); }
  }
}

/** Give a started build its draft PR, once: the number and the link go to the store and the screens are told. */
function ensureDraftPr(b, env, out) {
  if (env.AXF_P2_DRAFT_PR === 'off' || !b || Number(b.pr) > 0 || b.prUrl) return;
  if (!at(b, 'pulling-main', 'assigning-models', 'ready', 'sending', 'building')) return; // from build-complete on the PR is the lander's
  try {
    const tries = readTries();
    if (tries[b.id] && Date.now() - Date.parse(tries[b.id].at) < DRAFT_PR_RETRY_MS) return;
    let pr = null; let error = '';
    try { pr = openDraftPr(b, env); } catch (e) { error = str(e.message); }
    if (error) {
      const next = Object.fromEntries(Object.entries({ ...tries, [b.id]: { at: nowIso(), error } }).slice(-200));
      mkdirSync(dirname(prTriesFile()), { recursive: true }); writeFileSync(prTriesFile(), `${JSON.stringify(next)}\n`); // axf-data: not data (host-local: when a draft PR was last tried, so a failing GitHub is not asked every minute)
      logLine({ event: 'draft-pr-failed', build: b.id, error });
      out.waits.push({ id: b.id, why: `its draft PR could not be opened (${str(error, 160)}): tried again in ${Math.round(DRAFT_PR_RETRY_MS / 60e3)} min; the build goes on` });
      return;
    }
    if (!pr) return;
    const r = move(b.id, b.status, { action: 'pipeline2:pr', mutate: (rec) => {
      rec.pr = String(pr.number); rec.prUrl = pr.url; rec.prDraft = pr.draft !== false; if (!rec.branch) rec.branch = pr.branch;
      rec.notes.push({ text: `Draft PR #${pr.number} opened as the build started${pr.url ? `: ${pr.url}` : ''}.`, at: nowIso(), by: 'orchestrator' });
    } });
    if (r) { out.prs.push({ id: b.id, pr: pr.number, url: pr.url }); logLine({ event: 'draft-pr', build: b.id, pr: pr.number, branch: pr.branch }); }
  } catch (e) { logLine({ event: 'draft-pr-failed', build: b.id, error: str(e.message) }); }
}

/** One build past the line: main into its steps, ended sessions swept, steps out to its slot pool, build-complete. */
function work(b0, env, out, { launch }) {
  let b = b0;
  // stopped stays stopped: nothing of a held build is pulled, swept or launched until it is released
  if (isHeld(b)) { out.waits.push({ id: b.id, why: 'on hold: release it to carry on' }); return; }
  // stopped at a budget cap (build-budget@1): nothing of it is pulled, swept or launched until the cap allows it again
  if (P2.isBudgetStopped(b)) { out.waits.push({ id: b.id, why: `stopped at its budget (${b.budgetStop.kind === 'build' ? 'per build' : 'daily'}: $${b.budgetStop.spentUsd} of $${b.budgetStop.capUsd}): it goes on by itself once the cap allows it` }); return; }
  // attempts used up: the contract refuses every move, so nothing is tried (the watchdog alerted; a retry resets it)
  if (P2.gaveUp(b, attemptCap(env))) { out.waits.push({ id: b.id, why: `gave up after attempt ${b.attempt} at ${b.failedFrom || 'an unknown status'}: \`orchestrator.mjs retry ${b.id}\` starts it again` }); return; }
  if (at(b, 'pulling-main', 'assigning-models')) prepare(b, env, out);
  b = readBuild(b.id);
  sweepEnded(b, env, out);
  b = readBuild(b.id);
  // a step that never got main (one left without a status by an older writer) gets it now instead of blocking the build
  if (at(b, 'ready', 'sending', 'building') && b.steps.some(needsMain)) { pullMain(b, env, out); b = readBuild(b.id); }
  if (at(b, 'ready', 'sending', 'building')) dispatch(b, env, out, { launch });
  const fin = readBuild(b.id);
  if (at(fin, 'building', 'sending') && P2.everyStep(fin, 'completed')) move(fin.id, 'build-complete', { why: 'every step completed' });
}

/**
 * Brett's retry of a failed Pipeline 2.0 build (`orchestrator.mjs retry <build>`, the console's Retry, MCP): the one
 * way on for a record that used up its attempts. The build and every failed step leave `failed` forward, at the status
 * they failed at (a step that died in its slot relaunches through `ready`), as a reset: the attempt counts start again
 * at 1, with the reason in the log. A build that failed while waiting goes back to `split` and takes its turn. Nothing
 * is launched here: the next pass carries on. → { id, status, steps: [{ id, status }], by }
 */
export function retryBuild(id, { by = process.env.AXF_ACTOR || 'console', why = '' } = {}) {
  const b = findBuildRow(id);
  if (!b || b.flow !== P2.FLOW) throw Object.assign(new Error(`${id} is not a Pipeline 2.0 build`), { code: 2 });
  if (isHeld(b)) throw Object.assign(new Error(`${b.id} is on hold: release it first`), { code: 2 });
  const failedSteps = b.steps.filter((s) => s.status === P2.FAILED);
  if (b.status !== P2.FAILED && !failedSteps.length) throw Object.assign(new Error(`${b.id} is ${P2.labelOf(b.status, b.attempt)} with no failed step: nothing to retry`), { code: 2 });
  const reason = `Retry by ${by}${why ? `: ${why}` : ''}`;
  const steps = [];
  for (const s of failedSteps) {
    const to = P2.RELAUNCH_FROM.includes(s.failedFrom) ? 'ready' : s.failedFrom || 'pending';
    // a fresh start: the accounts it failed on may be tried again
    flow(b.id, to, { step: s.id, by, why: reason, reset: true, extra: { tried: [] } });
    steps.push({ id: s.id, status: to });
  }
  let status = b.status;
  if (b.status === P2.FAILED) {
    status = b.failedFrom || 'pending';
    flow(b.id, status, { by, why: reason, reset: true, mutate: (rec) => { delete rec.failure; rec.notes.push({ text: `${reason}. The attempt counts start again${steps.length ? ` (steps ${steps.map((x) => x.id).join(', ')} too)` : ''}.`, at: nowIso(), by }); } });
  } else flow(b.id, b.status, { by, mutate: (rec) => { rec.notes.push({ text: `${reason}. Steps ${steps.map((x) => x.id).join(', ')} start again at attempt 1.`, at: nowIso(), by }); } });
  logLine({ event: 'retry-hand', build: b.id, by, status, steps: steps.map((x) => x.id) });
  return { id: b.id, status, steps, by };
}

/* ------------------------------------------------------------------ taps: one action on a build or a step */

/** What a tap may ask for (the orchestrator's own menu, Plan Studio 2.0's, REST, MCP, the CLI). */
export const BUILD_ACTIONS = Object.freeze(['queue', 'hold', 'stop', 'release', 'retry', 'rebuild', 'run-ci', 'land', 'cancel', 'archive', ...BC.ANSWERS]);
/** Before the active place: not yet split, or split and waiting its turn. */
const beforeTheLine = (b) => at(b, 'pending', 'splitting', 'split');
const inLanding = (b) => at(b, ...P2.LANDING_GROUP);
const SELF = fileURLToPath(import.meta.url);

/** One pass for one build under the dispatcher's lock (a second process when this one does not hold it). */
function passFor(id, env = process.env) {
  if (env.AXF_PIPELINE_LOCKED === '1' || spawnSync('flock', ['-V'], { encoding: 'utf8' }).status !== 0) return advance({ env, build: id });
  const lockFile = PL.pipelineLock();
  try { mkdirSync(dirname(lockFile), { recursive: true }); } catch { /* flock reports it */ }
  const r = spawnSync('flock', ['-w', '120', lockFile, process.execPath, SELF, 'advance', '--build', id, '--json'], { encoding: 'utf8', timeout: 600e3, env: { ...env, AXF_PIPELINE_LOCKED: '1' } });
  try { return JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}'); } catch { return { waits: [], error: str((r.stderr || r.stdout || '').trim(), 300) }; }
}
/** Ask the lander for a pass now (it runs within a minute). Best effort: the lander's own timer comes round anyway. */
function requestLanderTick(by, env = process.env) {
  if (env.AXF_P2_LANDER === 'off') return false;
  const cli = join(REPO_ROOT, 'deploy', 'lander', 'run.mjs');
  if (!existsSync(cli)) return false;
  try { return spawnSync(process.execPath, [cli, 'run', '--request', '--by', str(by, 80) || 'console'], { encoding: 'utf8', timeout: 30e3, env }).status === 0; } catch { return false; }
}

/**
 * One tap on a Pipeline 2.0 build, or on one of its steps (`step`): every decision is made here, on the VPS; the
 * console only sends the tap and shows the answer. A tap that does not fit where the build is gets a refusal that says
 * why (code 2) and changes nothing.
 *   queue    move it on: split it if it is not split yet, and give it the active place when it is next in line.
 *            Never refused for waiting: the answer says where it stands
 *   hold     a build still waiting its turn keeps its place and is skipped until released
 *   stop     a build that has started (active, being built, landing, or failed from there) is held where it is: it
 *            gives up the active place, nothing more of it is sent, landed or retried, and it is never sent back to
 *            wait its turn. A session already running ends on its own. Only a release or an archive moves it
 *   release  off hold; it takes its turn again (a stopped build goes on where it was, once the active place is free)
 *   retry    a failed build and its failed steps leave `failed` forward where they failed; the attempt counts start again
 *   rebuild  a failed step is built again (through `ready`); a build that failed while landing has main pulled into its
 *            PR and is recompiled (`pr-pulling-main`); any other failed build is retried
 *   run-ci   a build that failed at CI (or after it) goes back to `running-ci`; one already there is checked now
 *   land     the lander takes a built build on its next pass; one that failed while landing is retried first
 *   cancel   out of the flow (archived), from any status; a step session still running is stopped and is not landed
 *   archive  the same as cancel, by the name the screens use
 *   run-all  a clash answered by hand (build-clash@1; the pipeline answers run-all itself, so this only undoes a defer
 *            or puts a name on the answer): every step runs now; the build takes its turn
 *   defer    the other answer by hand: the clean steps run now, each clashing step that has not started waits for the
 *            build it clashes with (`waitsFor` on the step) and starts by itself once that build has landed
 * → { id, action, step, status, label, held, say }
 */
export function actBuild(id, action, { by = process.env.AXF_ACTOR || 'console', why = '', step = '', env = process.env, pass = passFor, landerTick = requestLanderTick } = {}) {
  const refuse = (msg) => { throw Object.assign(new Error(msg), { code: 2 }); };
  if (!BUILD_ACTIONS.includes(action)) refuse(`action is one of ${BUILD_ACTIONS.join(', ')}`);
  if (action === 'archive') action = 'cancel';
  const b = findBuildRow(id);
  if (!b || b.deleted) refuse(`no build "${id}"`);
  if (b.flow !== P2.FLOW) refuse(`${b.id} is not a Pipeline 2.0 build`);
  const label = P2.labelOf(b.status, b.attempt);
  if (b.status === P2.EXIT) refuse(`${b.id} is archived: nothing to ${action}`);
  if (b.status === 'landed') refuse(`${b.id} has landed: nothing to ${action}`);
  const s = step ? stepOf(b, step) : null;
  if (step && !s) refuse(`no step ${step} in ${b.id}`);
  const reason = `${action} by ${by}${why ? `: ${str(why, 200)}` : ''}`;
  const note = (text) => (rec) => { rec.notes.push({ text, at: nowIso(), by }); };
  const done = (say, extra = {}) => {
    const cur = findBuildRow(b.id);
    logLine({ event: 'act', build: b.id, action, step: s?.id ?? '', by });
    return { id: b.id, action, step: s?.id ?? '', status: cur.status, label: P2.labelOf(cur.status, cur.attempt), held: isHeld(cur), say, ...extra };
  };
  const setHold = (on) => flow(b.id, b.status, { by, action: `pipeline2:${on ? 'hold' : 'release'}`, mutate: (rec) => {
    rec.pipeline = { ...(rec.pipeline ?? {}), heldAt: on ? nowIso() : '', heldBy: on ? str(by, 80) : '', heldWhy: on ? str(why, 300) : '' };
    rec.notes.push({ text: on ? `On hold (${by})${why ? `: ${str(why, 200)}` : ''}. It keeps its place and is skipped until released.` : `Released from hold (${by}): it takes its turn again.`, at: nowIso(), by });
  } });
  const where = (r) => {
    const cur = findBuildRow(b.id);
    const now = P2.labelOf(cur.status, cur.attempt);
    const w = (r?.waits ?? []).find((x) => x.id === b.id && !x.step);
    return P2.holdsActive(cur) ? `${b.id} has the active place: ${now}.` : w ? `${b.id} is in line (${now}): ${w.why}.` : `${b.id}: ${now}.`;
  };
  // stopped stays stopped: a held build takes only a release or a cancel (archive)
  if (isHeld(b) && ['retry', 'rebuild', 'run-ci', 'land'].includes(action)) refuse(`${b.id} is on hold: release it first`);
  switch (action) {
    case 'run-all': case 'defer': {
      // by hand: the pipeline's own answer (run-all) may be replaced, a person's stands
      if (!b.clash) refuse(`${b.id} has no clash to answer`);
      if (!BC.canAnswer(b)) refuse(`${b.id}: the clash was already answered (${b.clash.answer}, ${b.clash.answeredBy || 'by hand'})`);
      const a = BC.answerClash(b, action, { by, at: nowIso() });
      // defer holds back only what has not started: a step already in its worktree or its slot carries on
      const notStarted = (st) => !st.skip && !st.done && (!st.status || st.status === 'pending');
      const held = [];
      flow(b.id, b.status, { by, action: `pipeline2:${action}`, mutate: (rec) => {
        rec.clash = a.clash;
        for (const d of a.defer) { const st = rec.steps.find((x) => (d.uid && x.uid === d.uid) || x.id === d.step); if (st && notStarted(st)) { st.waitsFor = d.waitsFor; if (d.alsoWaitsFor) st.alsoWaitsFor = d.alsoWaitsFor; held.push(d); } }
        if (action === 'run-all') for (const st of rec.steps) { delete st.waitsFor; delete st.alsoWaitsFor; }
        rec.notes.push({ text: action === 'defer' ? (held.length ? `Clash answered (${by}): the clean steps run now; deferred: ${held.map((d) => `${d.step} waits for ${BC.refName(d.waitsFor)}`).join('; ')}. Each starts by itself when that build lands.` : `Clash answered (${by}): defer, but every clashing step had already started, so nothing waits.`) : `Clash answered (${by}): every step runs now.`, at: nowIso(), by });
      } });
      return done(`${action === 'defer' ? `${held.length} step${held.length === 1 ? '' : 's'} deferred` : 'Running all'}. ${where(pass(b.id, env))}`, { clash: a.clash, deferred: held.map((d) => d.step) });
    }
    case 'queue': {
      if (isHeld(b)) refuse(`${b.id} is on hold: release it first`);
      if (P2.gaveUp(b, attemptCap(env))) refuse(`${b.id} gave up (${label}): retry it first`);
      if (!beforeTheLine(b)) return done(`${b.id} is already past the line: ${label}.`);
      return done(where(pass(b.id, env)));
    }
    case 'hold': {
      if (isHeld(b)) refuse(`${b.id} is on hold already`);
      if (P2.isEmergency(b)) refuse(`${b.id} is an emergency build: it is never held`);
      if (P2.isHand(b)) refuse(`${b.id} is a hand build: it runs beside the line and is never held (Cancel stops it)`);
      if (!beforeTheLine(b)) refuse(`${b.id} is ${label}: only a build still waiting its turn is put on hold (Cancel stops one that is being built)`);
      setHold(true);
      return done(`${b.id} is on hold: it keeps its place and is skipped until released.`);
    }
    case 'stop': {
      if (isHeld(b)) refuse(`${b.id} is ${beforeTheLine(b) ? 'on hold' : 'stopped'} already`);
      if (beforeTheLine(b)) refuse(`${b.id} is ${label}: it has not started, so there is nothing to stop (Hold keeps it waiting)`);
      if (P2.isEmergency(b)) refuse(`${b.id} is an emergency build: it is never held (Archive ends it)`);
      if (P2.isHand(b)) refuse(`${b.id} is a hand build: it runs beside the line and is never held (Archive ends it)`);
      const running = b.steps.filter(inSlot).length;
      flow(b.id, b.status, { by, action: 'pipeline2:stop', mutate: (rec) => {
        rec.pipeline = { ...(rec.pipeline ?? {}), ...P2.stopHold({ at: nowIso(), by, why: why || `stopped by ${by}` }) };
        rec.notes.push({ text: `Stopped at ${label} (${by})${why ? `: ${str(why, 200)}` : ''}. It is held where it is and gives up the active place; only a release or an archive moves it.${running ? ` ${running} step session${running === 1 ? '' : 's'} still running end on their own.` : ''}`, at: nowIso(), by });
      } });
      return done(`${b.id} is stopped at ${label}: it stays there until it is released or archived.`);
    }
    case 'release': {
      if (!isHeld(b)) refuse(`${b.id} is not on hold`);
      // a started build returns into the active place: only when no other build has it
      if (P2.holdsActive(b) && !P2.besideLine(b)) { const other = P2.activeBuild(p2Builds(loadStore()).filter((x) => x.id !== b.id)).active; if (other) refuse(`${other.id} has the active place: release ${b.id} once that build has landed, or cancel it`); }
      setHold(false);
      return done(`Released. ${where(pass(b.id, env))}`);
    }
    case 'retry': {
      const r = retryBuild(b.id, { by, why });
      return done(`${b.id}: retrying from ${P2.labelOf(r.status)}${r.steps.length ? ` (steps ${r.steps.map((x) => x.id).join(', ')})` : ''}; the attempt counts start again.`);
    }
    case 'rebuild': {
      if (s) {
        if (s.status !== P2.FAILED) refuse(`step ${s.id} is ${P2.labelOf(s.status, s.attempt, 'step')}: only a failed step is built again`);
        flow(b.id, P2.RELAUNCH_FROM.includes(s.failedFrom) ? 'ready' : s.failedFrom || 'pending', { step: s.id, by, why: reason, reset: true, extra: { tried: [] } });
        flow(b.id, b.status, { by, mutate: note(`Rebuild of step ${s.id} (${by}): it starts again at attempt 1.`) });
        return done(`${b.id}: step ${s.id} is built again.`);
      }
      if (b.status !== P2.FAILED) refuse(`${b.id} is ${label}: only a failed build is rebuilt`);
      if (!P2.LANDING_GROUP.includes(b.failedFrom)) { const r = retryBuild(b.id, { by, why: why || 'rebuild' }); return done(`${b.id}: building again from ${P2.labelOf(r.status)}.`); }
      flow(b.id, 'pr-pulling-main', { by, why: reason, reset: true, mutate: (rec) => { delete rec.failure; note(`Rebuild (${by}): main is pulled into its PR again and the build is recompiled.`)(rec); } });
      landerTick(by, env);
      return done(`${b.id}: main is pulled into its PR again and the build is recompiled.`);
    }
    case 'run-ci': {
      if (!inLanding(b)) refuse(`${b.id} is ${label}: CI runs once its steps are merged into one PR`);
      if (b.status === P2.FAILED) {
        if (P2.rank(b.failedFrom) < P2.rank('running-ci')) refuse(`${b.id} failed before CI (at ${P2.labelOf(b.failedFrom)}): rebuild it instead`);
        flow(b.id, 'running-ci', { by, why: reason, reset: true, mutate: (rec) => { delete rec.failure; note(`Run CI (${by}): back at Running CI.`)(rec); } });
      } else if (b.status === 'merging-main') refuse(`${b.id} is past CI: ${label}`);
      else if (b.status !== 'running-ci') refuse(`${b.id} is ${label}: CI starts by itself once main is in its PR`);
      landerTick(by, env);
      return done(`${b.id}: Running CI. The lander checks it on its next pass.`);
    }
    case 'land': {
      if (b.status === P2.FAILED && P2.LANDING_GROUP.includes(b.failedFrom)) { retryBuild(b.id, { by, why: why || 'land' }); landerTick(by, env); return done(`${b.id}: landing again from ${P2.labelOf(b.failedFrom)}.`); }
      if (b.status !== 'build-complete' && !(inLanding(b) && b.status !== P2.FAILED)) refuse(`${b.id} is ${label}: it lands once every step is built`);
      landerTick(by, env);
      return done(`${b.id}: the lander takes it on its next pass (${label}).`);
    }
    default: { // cancel
      const running = b.steps.filter(inSlot).length;
      flow(b.id, P2.EXIT, { by, why: reason, mutate: note(`Cancelled from ${label} (${by})${why ? `: ${str(why, 200)}` : ''}.${running ? ` ${running} step session${running === 1 ? ' is' : 's are'} stopped (a session runs only for an open build); nothing of them is landed.` : ''}`) });
      try { stopClosedSessions({ env, build: b.id, by }); } catch (e) { logLine({ event: 'closed-sweep-failed', build: b.id, error: str(e.message) }); }
      return done(`${b.id} is cancelled (archived from ${label}).`);
    }
  }
}

/**
 * The emergency lane: every emergency build that is split goes to pulling-main at once (no waiting for the active
 * place) and is worked on beside the active build, its steps in the emergency slot pool. Grants of builds that are no
 * longer live emergency builds are taken back first. From build-complete on the lander has it (front of its line).
 */
function advanceEmergency(env, out, { launch, build = '' }) {
  try { syncGrants(loadStore()); } catch (e) { logLine({ event: 'emergency-grants', error: str(e.message) }); }
  for (const e0 of P2.emergencyBuilds(p2Builds(loadStore()))) {
    if (build && e0.id !== build) continue;
    // stopped stays stopped: a held emergency build is not activated or worked on until it is released
    if (isHeld(e0)) { out.waits.push({ id: e0.id, why: 'on hold: release it to carry on' }); continue; }
    let e = e0;
    if (!P2.holdsActive(e)) {
      if (!move(e.id, 'pulling-main', { why: 'emergency build: skips the line' })) continue;
      logLine({ event: 'emergency-activated', build: e.id }); say('orchestrator', 'done', `${e.id} is an emergency build: it skips the line and builds in the emergency slots.`, e.id);
      e = readBuild(e.id);
    }
    out.emergency.push(e.id);
    if (!env.AXF_P2_ACCOUNTS && PL.seesAccounts && !PL.seesAccounts(env)) { out.waits.push({ id: e.id, why: 'main pulls and launches run on the VPS host (the next host tick)' }); continue; }
    ensureDraftPr(e, env, out);
    work(e, env, out, { launch });
  }
}

/** The table's view: every Pipeline 2.0 build with its label and steps. */
export function statusView(store = loadStore()) {
  const builds = p2Builds(store);
  return { active: P2.activeBuild(builds).active?.id ?? '', emergency: P2.emergencyBuilds(builds).map((b) => b.id), builds: builds.map((b) => ({ id: b.id, number: b.number ?? '', title: b.title, pr: b.pr ?? '', prUrl: b.prUrl ?? '', split: P2.normSplit(b.split, b.steps), ...(b.clash ? { clash: b.clash } : {}), pipelineView: b.pipelineView ?? P2.pipelineView(b, builds), ...(P2.isEmergency(b) ? { emergency: true } : {}), ...(P2.isHand(b) ? { hand: true } : {}), ...(P2.isBudgetStopped(b) ? { budgetStop: b.budgetStop } : {}), status: b.status, label: P2.labelOf(b.status, b.attempt), at: b.statusAt, by: b.statusBy,
    steps: b.steps.map((s) => ({ id: s.id, uid: s.uid ?? '', splitBy: s.splitBy ?? '', modelBy: s.modelBy ?? '', ...(s.waitsFor ? { waitsFor: s.waitsFor } : {}), ...(s.clashFix ? { clashFix: s.clashFix } : {}), status: s.status ?? '', label: P2.labelOf(s.status, s.attempt, 'step'), model: s.model, ...(s.triage ? { triage: s.triage } : {}), ...(s.pin ? { pin: s.pin } : {}), account: s.account ?? '', slot: s.slot ?? '', prNumber: s.prNumber ?? null })) })) };
}

/**
 * Every Pipeline 2.0 build that carries a clash (build-clash@1), as REST, MCP, the CLI and voice read it: what it
 * clashes with, the answer and who gave it, whether Run all / Defer may still be chosen by hand, the steps a `defer`
 * holds back, and the steps whose session resolves a conflict with main first.
 */
export function clashesView(store = loadStore()) {
  const all = p2Builds(store);
  return { ok: true, clashes: all.filter((b) => b.clash).map((b) => {
    const c = BC.normClash(b.clash);
    return { id: b.id, number: b.number ?? '', title: b.title, status: b.status, label: P2.labelOf(b.status, b.attempt), reason: c?.reason.replace(/^Rejected: /, 'Clash: ') ?? '', with: c?.with ?? [],
      answer: c?.answer ?? '', answeredBy: c?.answeredBy ?? '', answeredAt: c?.answeredAt ?? '', auto: c?.auto === true || !c?.answer, canAnswer: BC.canAnswer(b), options: c?.options ?? [],
      deferred: b.steps.filter((s) => deferredNow(s, all)).map((s) => ({ step: s.id, waitsFor: deferredNow(s, all) })),
      fixing: b.steps.filter((s) => s.clashFix?.files?.length && !['completed', 'in-pr'].includes(s.status)).map((s) => ({ step: s.id, files: s.clashFix.files, status: s.status ?? '' })) };
  }) };
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const flag = (n, d = '') => { const i = rest.indexOf(`--${n}`); return i >= 0 && rest[i + 1] !== undefined ? rest[i + 1] : d; };
  const json = rest.includes('--json');
  await pl();
  const print = (o, text) => console.log(json ? JSON.stringify(o) : text);
  if (cmd === 'advance' || cmd === 'step-exit' || cmd === 'retry') {
    // the dispatcher's lock, as pipeline.mjs takes it: re-exec under flock unless already inside it
    const { pipelineLock } = await pl();
    if (process.env.AXF_PIPELINE_LOCKED !== '1' && spawnSync('flock', ['-V'], { encoding: 'utf8' }).status === 0) {
      const r = spawnSync('flock', ['-w', '120', pipelineLock(), process.execPath, fileURLToPath(import.meta.url), ...argv], { stdio: 'inherit', env: { ...process.env, AXF_PIPELINE_LOCKED: '1' } });
      process.exit(r.status ?? 1);
    }
  }
  if (cmd === 'advance') { const r = advance({ build: flag('build') }); return print(r, `active ${r.active || 'none'} · split ${r.split.length} · main pulled ${r.pulled.length} · ready ${r.ready.length} · launched ${r.launched.length} · failed ${r.failed.length}${r.waits.length ? `\n${r.waits.map((w) => `  waits ${w.id}${w.step ? `/${w.step}` : ''}: ${w.why}`).join('\n')}` : ''}`); }
  if (cmd === 'step-exit') { const r = stepExit(rest[0], rest[1], { exit: Number(flag('exit', '0')), hit: flag('hit'), account: flag('account'), session: flag('session'), by: flag('by', 'headless') }); return print(r, r.why || r.status); }
  if (cmd === 'retry') { if (!rest[0]) throw new Error('retry <build> [--why w] [--by who]'); const r = retryBuild(rest[0], { by: flag('by', process.env.AXF_ACTOR || 'cli'), why: flag('why') }); return print({ ok: true, ...r }, `${r.id}: ${P2.labelOf(r.status)}${r.steps.length ? ` · steps ${r.steps.map((x) => `${x.id} → ${x.status}`).join(', ')}` : ''} · the attempt counts start again`); }
  if (cmd === 'act') {
    const [id, action] = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--by', '--why', '--step'].includes(rest[i - 1])));
    try {
      if (!id || !action) throw Object.assign(new Error(`act <build> <${BUILD_ACTIONS.join('|')}> [--step s] [--why w] [--by who]`), { code: 2 });
      const r = actBuild(id, action, { by: flag('by', process.env.AXF_ACTOR || 'cli'), why: flag('why'), step: flag('step') });
      return print({ ok: true, ...r }, r.say);
    } catch (e) {
      if (!(e instanceof FlowRefused) && e.code !== 2) throw e;
      process.exitCode = 2;
      return json ? console.log(JSON.stringify({ ok: false, error: e.message })) : console.error(e.message);
    }
  }
  if (cmd === 'clashes') { const v = clashesView(); return print(v, v.clashes.map((c) => `${c.id} (${c.label}): ${c.reason}\n  answer: ${c.answer || 'none yet'}${c.auto ? ' (the pipeline, by itself)' : c.answeredBy ? ` (${c.answeredBy})` : ''}${c.canAnswer ? ' · run-all or defer may still be chosen: act <build> run-all|defer' : ''}${c.deferred.length ? `\n  deferred: ${c.deferred.map((d) => `${d.step} waits for ${BC.refName(d.waitsFor)}`).join('; ')}` : ''}${c.fixing.length ? `\n  fixing a conflict with main: ${c.fixing.map((f) => `${f.step} (${f.files.slice(0, 3).join(', ')})`).join('; ')}` : ''}`).join('\n') || 'no build carries a clash'); }
  if (cmd === 'status') { const v = statusView(); return print(v, v.builds.map((b) => `${b.id}: ${b.label}${b.id === v.active ? ' (active)' : ''}\n${b.steps.map((s) => `  ${s.id} ${s.label} ${s.model}${s.triage ? ` [${s.triage.rule}]` : ''}${s.account ? ` · ${s.account}` : ''}${s.slot ? ` · ${s.slot}` : ''}`).join('\n')}`).join('\n') || 'no Pipeline 2.0 builds'); }
  console.error('usage: pipeline2.mjs advance | status | clashes | retry <build> | act <build> <action> | step-exit <build> <step> --exit n [--hit usage|auth] (see the header)'); process.exitCode = 2;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch((e) => { console.error(`pipeline2: ${e.message}`); process.exitCode = 1; });
