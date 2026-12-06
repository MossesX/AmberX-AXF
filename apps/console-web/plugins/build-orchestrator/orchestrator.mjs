#!/usr/bin/env node
/**
 * Build orchestrator CLI. The orchestrator owns the one builds store (builds@1, framework/cli/builds-store.mjs): on
 * the axf-data Postgres tables once cut over (Pipeline 2.0: no store.json projection), so any session on any machine or
 * account reads it and carries the build on. Each build profile (build-profiles@1) is a field on the builds, and
 * this CLI reads and writes the active profile's view of the store (orchestrator@1). Every write is versioned in
 * the store's journal. There is no orchestrator.json status file (Nov 25 2026): a build's status is its row in the store.
 * AXF_ORCH_FILE points at a scratch orchestrator@1 file instead (tests only; never set on a host).
 *
 *   node apps/console-web/plugins/build-orchestrator/orchestrator.mjs            list (one line per build)
 *   … next [id]                       what to do next (default: the first build with work left)
 *   … brief <id> [--no-rules]         the current phase's brief, ready to paste as a first message; self-contained
 *                                     (headless-context@1): the rules block for this job is written in (rules brief +
 *                                     rule snippets by tag), and a brief over Claude settings headless.briefBudgetChars
 *                                     says so on stderr (`budget` in --json). --no-rules = the bare phase brief.
 *   … act <action> <id> [args…]       step <id> <stepId> [done|undo] · approve <id> <phase> · status <id> <status>
 *                                     note <id> <text> · rename <id> <title> · rename-step <id> <stepId> <title>
 *                                     archive|hide|unhide|remove <id>
 *   … act --json '{"action":…}'       any change from orchestrator-core.mjs apply()
 *   … request-upgrade <id> <phase>    a session reached a model UPGRADE: file the request and print the axHub approval
 *                                     to ask for (Brett approves; nobody else can)
 *
 * Model switches (framework/core/model-switch.mjs, Brett, Nov 3 2026): a downgrade passes by itself; an upgrade needs
 * Brett. Approving one here works only when the caller is Brett: the console server (his signed-in click) or its
 * axHub-approved MCP tool set AXF_APPROVER + AXF_APPROVER_VIA, and nothing in the environment says the caller is a
 * Claude session, a headless build or an agent. An `approver` inside a --json change is never trusted.
 *   … attempts <id>                   done-means-merged@1: every attempt, the open failure, the evidence, the ladder's next rung
 *   … retry <id> [strategy] [--why w] Retry by hand: the ladder starts over (a strategy given runs at once, never above the pin).
 *                                     A Pipeline 2.0 build: the build and its failed steps leave `failed` forward with
 *                                     their attempt counts reset (the one way on after a give-up; no strategy)
 *                                     A build on hold is refused ("on hold: release it first"): the same answer release reads
 *   … hold-state <id>                 build-hold@1: is the build on hold (the one field, pipeline.heldAt; build-hold.mjs),
 *                                     since when, by whom, why. A leftover hold mark anywhere else on the record is folded
 *                                     into that field on this read (journalled) and reported in `migrated`
 *   … hold <id> [--why w]             put it on hold (the one field). Refused when it is on hold already
 *   … release <id>                    release it: the one field and every legacy mark are cleared in one journalled write.
 *                                     Reads the same hold as retry, so the two never disagree; "not on hold" only when
 *                                     retry would not be refused for a hold either
 *   … fix-prs <id>                    fix-pr@1: a build's fix PRs (red CI is fixed by its own PR off main): each attempt's
 *                                     fix build, PR, branch and state; for a fix build, the build it fixes. The same
 *                                     record as GET /api/plugins/build-orchestrator/fix-prs/<id>, MCP
 *                                     build-orchestrator_fix-prs and the voice action build.fixPrs
 *   … fix-merge <id>                  fix-merge@1: a build whose merge right after its green fix PR broke the smoke test on
 *                                     main and was reverted (status fix-merge-failed): the smoke checks that failed, the
 *                                     merge commit, the revert, the Fable fix build and where that stands, and where the
 *                                     build goes once the fix landed. The same record as GET
 *                                     /api/plugins/build-orchestrator/fix-merge/<id> and MCP build-orchestrator_fix-merge.
 *                                     Without an id: every build in that status
 *   … list --status <s[,s…]>          the list cut to those statuses (e.g. --status fix-merge-failed)
 *   … where                           where the builds are (the store, or the AXF_ORCH_FILE scratch file of a test)
 *   … tick [--build <id>]             Pipeline 2.0 layer 1 (the cron every minute, deploy/watchdog/cron.mjs): one
 *                                     dispatcher round, under the dispatcher's lock. Without --build: the full round
 *                                     (pipeline.mjs tick: builds@1 work, then pipeline2.mjs advance() for every
 *                                     Pipeline 2.0 build), and the heartbeat <pipeline dir>/orchestrator-tick.json
 *                                     ({ at }) that watchdog layer 3 checks. With --build: advance() for that one build
 *                                     only (the layer-2 watchdog's nudge); no heartbeat.
 * Any <id> may be a build's alias (build-id@1): a build whose id is over 40 characters answers to a short one too.
 *   --json on any command prints JSON (the console server uses this).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from './web/orchestrator-core.mjs';
import { effectivePriority, priorityLabel } from '../../../../framework/core/build-priority.mjs';
import { approverFrom, upgradeLine, upgradePolicy } from '../../../../framework/core/model-switch.mjs';
import { loadUpgradePolicy } from '../../../../framework/cli/upgrade-policy.mjs';
import { readPolicy as readContextPolicy, rulesFor } from '../../../../framework/cli/headless-context.mjs';
import { briefBudget } from '../../../../framework/core/headless-context.mjs';
import * as BR from '../../../../framework/core/build-rules.mjs';
import * as FX from '../../../../framework/core/fix-pr.mjs';
import { FIX_MERGE_FAILED, fixBuildLanded, fixMergeReturn, normFixMergeFailure } from '../../../../framework/core/build-pipeline.mjs';
import { besideLine as p2BesideLine, FLOW as P2_FLOW } from '../../../../framework/core/pipeline-status.mjs';
import * as BH from './build-hold.mjs';

/** The session's share of the build rules for one build (brief-blocks@1); null when the store can't be read. */
function storeBlocks(b) { try { return BR.briefBlocks(BR.load().store, { id: b.id, title: b.title, text: b.detail || '' }); } catch { return null; } }

loadUpgradePolicy(); // Fable upgrades need my approval (owner-only Claude setting, default off; Brett, Nov 4 2026)
import { activeProfile } from '../../../../framework/cli/persist.mjs';
import { storeFile, withStore, loadStore } from '../../../../framework/cli/builds-store.mjs';
import { requestBuildIdSync } from '../../../../framework/cli/build-id.mjs';
import { absorbOrchestrator, projectOrchestrator } from '../../../../framework/plan/builds-store-core.mjs';

/** This plugin's folder (pipeline.mjs and overrun-check.mjs live here). */
const HERE_DIR = dirname(fileURLToPath(import.meta.url));

const legacy = () => process.env.AXF_ORCH_FILE || '';
const profile = () => activeProfile().id;
/**
 * The profile a change works in (projects@1): the active project's, unless the build it names lives only in another
 * project (a session still running that project's build after Brett switched), which then gets its own.
 */
export function profileFor(store, id, active = profile()) {
  if (!id) return active;
  const b = store.builds.find((x) => x.id === id && !x.deleted) ?? store.builds.find((x) => x.id === id);
  return !b || (b.profiles ?? []).includes(active) || !b.profiles?.length ? active : b.profiles[0];
}
/** Where the builds are: the store (normally) or AXF_ORCH_FILE. */
export const trackerFile = () => legacy() || storeFile();

export function load(id = '') {
  const f = legacy();
  if (f) return core.normalizeState(existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : core.emptyState());
  const store = loadStore();
  return withFixMerge(core.normalizeState(projectOrchestrator(store, profileFor(store, id))), store);
}
export function save(state, by = 'orchestrator') {
  const f = legacy();
  if (f) { mkdirSync(dirname(f), { recursive: true }); const tmp = `${f}.tmp-${process.pid}`; writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`); renameSync(tmp, f); return; }
  const p = profile();
  withStore((s) => absorbOrchestrator(s, p, state, { by }), { by, action: 'orchestrator' });
}
/** One change: applied to the profile's view of the store and taken back into it, under the store lock (versioned). */
/** A build's id from its id or alias (build-id@1: a build made before ids were capped answers to a short alias too). */
export function resolveId(store, id) {
  if (!id || store.builds.some((x) => x.id === id)) return id;
  return store.builds.find((x) => x.alias === id)?.id ?? id;
}

/**
 * A build's fix PRs (fix-prs@1; fix-pr@1: red CI is fixed by its own PR off main), read from the builds store, or null
 * when the build is not there. An original answers with its chain; a fix build with the build it fixes and the chain
 * it is part of. Read-only: the lander writes these records (deploy/lander/fix-pr.mjs). Each attempt's `branch` is the
 * fix build's one branch (fix-branch@1, `fixBranchName`): where its session pushes and what its PR's head is.
 */
export function fixPrsOf(id, store = loadStore()) {
  const real = resolveId(store, id);
  const b = store.builds.find((x) => x.id === real && !x.deleted);
  if (!b) return null;
  const all = store.builds.filter((x) => !x.deleted);
  const repoUrl = all.map((x) => /^(https?:\/\/[^\s]+?)\/pull\/\d+/.exec(String(x.pr || ''))?.[1]).find(Boolean) || process.env.AXF_REPO_URL || 'https://github.com/MossesX/AmberX-AXF';
  const view = FX.fixPrsView(b, { builds: all, repoUrl });
  const orig = view.fixFor ? all.find((x) => x.id === view.fixFor.build) || null : b;
  const chain = orig && orig !== b ? FX.fixPrsView(orig, { builds: all, repoUrl }).fixPrs : view.fixPrs;
  const onFix = !!(b.landing && typeof b.landing === 'object' && b.landing.onFix) && b.status !== 'failed';
  return { ok: true, ...view, state: FX.fixFlowState(b, { onFix }), chain, original: orig ? orig.id : view.fixFor?.build || b.id, status: b.status };
}

export const FIX_MERGE_LABEL = 'Fix merge failed';
const short = (sha) => String(sha || '').slice(0, 9);
/**
 * One build's failed fix merge (fix-merge@1), from its record and the builds around it. Pure; `b` is a builds@1 record.
 *   failed          is the build in fix-merge-failed now (false: the record is history, the build moved on, or it has none)
 *   fixMergeFailure { at, mergeSha, revertSha, failed[], fixBuild } as the store keeps it, or null
 *   fixBuild        { id, title, status, pr, branch, landed } of the Fable fix build, or null while none is filed / known
 *   waitsFor        'fix-build' while the build waits for it, '' otherwise
 *   returnsTo       the status the build goes back to once the fix build landed (queued; build-complete on Pipeline 2.0)
 *   line            the same in one plain sentence
 */
export function fixMergeView(b, builds = []) {
  const rec = normFixMergeFailure(b?.fixMergeFailure);
  const failed = b?.status === FIX_MERGE_FAILED;
  const fx = rec?.fixBuild ? builds.find((x) => x?.id === rec.fixBuild && !x.deleted) ?? null : null;
  const landed = !!rec && fixBuildLanded(b, builds);
  const fixBuild = rec?.fixBuild ? { id: rec.fixBuild, title: fx?.title ?? '', status: fx?.status ?? '', pr: fx?.pr ?? '', branch: fx?.branch ?? '', landed } : null;
  const returnsTo = fixMergeReturn(b);
  const checks = rec?.failed.length ? rec.failed.join(', ') : 'no check named';
  const line = !rec ? `${b.id}: no failed fix merge on record.`
    : `${b.id}: the smoke test on main failed right after its merge (${checks}); merge ${short(rec.mergeSha) || '?'} was reverted${rec.revertSha ? ` by ${short(rec.revertSha)}` : ''}. ${!fixBuild ? 'No fix build is filed yet.' : `Fix build ${fixBuild.id}${fixBuild.status ? ` is ${fixBuild.status}` : ' is not in the store'}.`}${failed ? (landed ? ` It goes back to ${returnsTo} on the next pass.` : ` It waits there, then goes back to ${returnsTo}.`) : ` The build has moved on (${b.status}).`}`;
  return { build: b.id, title: b.title ?? '', status: b.status, label: failed ? FIX_MERGE_LABEL : '', failed, fixMergeFailure: rec, failedChecks: rec?.failed ?? [], mergeSha: rec?.mergeSha ?? '', revertSha: rec?.revertSha ?? '', at: rec?.at ?? '',
    fixBuild, waitsFor: failed && !landed ? 'fix-build' : '', returnsTo, target: `row:${b.id}`, line };
}
/**
 * `fix-merge <id>` (fix-merge@1), read from the builds store; null when the build is not there. A fix build named in
 * some build's record answers with that build's (`fixes` says so). Read-only: the lander writes the record
 * (deploy/lander/run.mjs), the store checks every move into and out of the status (enforceFixMerge).
 */
export function fixMergeOf(id, store = loadStore()) {
  const real = resolveId(store, id);
  const all = store.builds.filter((x) => !x.deleted);
  const b = all.find((x) => x.id === real);
  if (!b) return null;
  const orig = normFixMergeFailure(b.fixMergeFailure) ? b : all.find((x) => normFixMergeFailure(x.fixMergeFailure)?.fixBuild === b.id) ?? b;
  return { ok: true, ...fixMergeView(orig, all), asked: b.id, fixes: orig === b ? '' : orig.id };
}
/** Every build in fix-merge-failed (fix-merge@1 rows), newest failure first. */
export function fixMergeList(store = loadStore()) {
  const all = store.builds.filter((x) => !x.deleted);
  const builds = all.filter((x) => x.status === FIX_MERGE_FAILED).map((x) => fixMergeView(x, all)).sort((a, z) => z.at.localeCompare(a.at));
  return { ok: true, status: FIX_MERGE_FAILED, label: FIX_MERGE_LABEL, count: builds.length, builds };
}
/**
 * The orchestrator's view with the store's word on a failed fix merge: a build in fix-merge-failed reads as that status
 * (never as Pending), and every build that has the record carries `fixMergeFailure`, in shape. Reads only: a change
 * is applied to the store's own projection (act), never to this view.
 */
function withFixMerge(state, store) {
  const recs = new Map(store.builds.filter((x) => !x.deleted && (x.status === FIX_MERGE_FAILED || x.fixMergeFailure)).map((x) => [x.id, x]));
  if (!recs.size) return state;
  return { ...state, builds: state.builds.map((x) => { const b = recs.get(x.id); const rec = b && normFixMergeFailure(b.fixMergeFailure); return !b ? x : { ...x, ...(b.status === FIX_MERGE_FAILED ? { status: FIX_MERGE_FAILED } : {}), ...(rec ? { fixMergeFailure: rec } : {}) }; }) };
}

/** The orchestrator changes that ask for a status themselves (the store judges those on a fix-merge-failed build). */
const FIX_MERGE_MOVES = ['status', 'archive', 'remove'];
const BUILD_ID_VIAS = ['button', 'console', 'cli', 'claude', 'mcp', 'voice'];
export function act(change, by = process.env.AXF_ACTOR || 'orchestrator') {
  change = withApprover(change);
  // build-id@1: a new build with no id gets a plan in Plan Studio and that plan's build ID from the one maker on the VPS
  // (never from its title here); the core refuses an add without one
  if (change?.action === 'add' && !change.id && String(change.title ?? '').trim()) {
    const made = requestBuildIdSync({ title: String(change.title), body: String(change.detail ?? '').slice(0, 20000), via: BUILD_ID_VIAS.includes(change.via) ? change.via : 'cli', by });
    change = { ...change, id: made.id };
  }
  if (!legacy() && change?.id && change.action !== 'add') change = { ...change, id: resolveId(loadStore(), change.id) };
  if (change.approver) by = `${change.approver.by} (${change.approver.via})`;
  if (legacy()) { const r = core.apply(load(), change); save(r.state); return r; }
  let r;
  const w = withStore((s) => {
    const p = change?.action === 'add' ? profile() : profileFor(s, change?.id); r = core.apply(projectOrchestrator(s, p), change);
    // fix-merge-failed is the store's status, not one the orchestrator's rules derive: a change that does not ask for
    // a status (a note, a rename, a tick) leaves such a build where it is; one that does is the store's to judge
    const held = new Set(s.builds.filter((x) => x.status === FIX_MERGE_FAILED && !x.deleted).map((x) => x.id));
    if (held.size) for (const x of r.state.builds) if (held.has(x.id) && !(x.id === change?.id && FIX_MERGE_MOVES.includes(change.action))) x.status = FIX_MERGE_FAILED;
    return absorbOrchestrator(s, p, r.state, { by });
  }, { by, action: `orchestrator:${change?.action}`, note: change?.id ?? '' });
  // a move out of fix-merge-failed the store refused (its fix build has not landed) is an error too, never a silent "done"
  const kept = (w?.refused ?? []).filter((x) => x.id === change?.id && (x.from === FIX_MERGE_FAILED || x.to === FIX_MERGE_FAILED));
  if (kept.length) throw Object.assign(new Error(`refused, nothing was changed: ${[...new Set(kept.map((x) => x.why))].join('; ')}`), { code: 'refused', refused: kept });
  // pipeline-2@1: a change the status contract refuses is not kept at all for that build, so it is an error here, never a silent "done"
  const no = (w?.flowRefused ?? []).filter((x) => !change?.id || x.id === change.id);
  if (no.length) throw Object.assign(new Error(`refused, nothing was changed: ${[...new Set(no.map((x) => x.why))].join('; ')}`), { code: 'refused', refused: no });
  return r;
}

/* ------------------------------------------------------------------ build-hold@1: one true source for the hold */

export { isOnHold, setHold, clearHold } from './build-hold.mjs';
const refuseHold = (msg) => { throw Object.assign(new Error(msg), { code: 2 }); };
const holdActor = (by) => String(by || process.env.AXF_ACTOR || 'cli').slice(0, 80);
/** The build a hold call names (id or alias), as the store has it now; refused when it is not there. */
function heldBuild(store, id) {
  const real = resolveId(store, id);
  const b = store.builds.find((x) => x.id === real && !x.deleted);
  if (!b) refuseHold(`no build "${id}"`);
  return b;
}
const holdView = (b, extra = {}) => { const hold = BH.holdOf(b); return { ok: true, id: b.id, status: b.status, held: !!hold, hold, field: BH.HOLD_FIELD, line: BH.holdLine(b), ...extra }; };

/**
 * Is the build on hold: THE read every hold question in this file goes through (retry, hold, release, hold-state).
 * Migration on read: a hold mark anywhere but the one field (build-hold.mjs LEGACY_MARKS) is folded into it in one
 * journalled write (action `orchestrator:hold-migrate`, the folded paths in the journal note and in a build note).
 * → { ok, id, status, held, hold: { at, by, why } | null, field, line, migrated: [paths] }
 */
export function holdState(id, { by = '' } = {}) {
  const b = heldBuild(loadStore(), id);
  if (!BH.foldLegacy(structuredClone(b)).changed) return holdView(b, { migrated: [] });
  const who = holdActor(by);
  let folded = [];
  const w = withStore((s) => {
    const rec = heldBuild(s, b.id); const at = new Date().toISOString();
    const r = BH.foldLegacy(rec, { at });
    if (r.changed) { folded = r.folded; rec.notes = [...(rec.notes ?? []), { text: `Hold mark migrated (${who}): ${r.note}.`, at, by: who }]; rec.updatedAt = at; }
    return s;
  }, { by: who, action: 'orchestrator:hold-migrate', note: `${b.id}: legacy hold mark folded into ${BH.HOLD_FIELD}` });
  return holdView(heldBuild(w.store, b.id), { migrated: folded });
}

/** Put a build on hold (the one field). Refused when it is on hold already, or is a build that is never held. */
export function holdBuild(id, { by = '', why = '' } = {}) {
  const st = holdState(id, { by });
  if (st.held) refuseHold(`${st.id} is on hold already`);
  const who = holdActor(by);
  const w = withStore((s) => {
    const rec = heldBuild(s, st.id); const at = new Date().toISOString();
    if (['archived', 'landed', 'complete', 'rejected'].includes(rec.status)) refuseHold(`${rec.id} is ${rec.status}: nothing to hold`);
    if (rec.flow === P2_FLOW && p2BesideLine(rec)) refuseHold(`${rec.id} runs beside the line (emergency or hand build): it is never held`);
    BH.setHold(rec, { at, by: who, why });
    rec.notes = [...(rec.notes ?? []), { text: `On hold (${who})${why ? `: ${String(why).slice(0, 200)}` : ''}. It is skipped where it is until released.`, at, by: who }]; rec.updatedAt = at;
    return s;
  }, { by: who, action: 'orchestrator:hold', note: st.id });
  return holdView(heldBuild(w.store, st.id), { migrated: st.migrated });
}

/**
 * Release a build. It reads the hold exactly as retry does (holdState), so "not on hold" here means retry is not
 * refused for a hold either. One journalled write clears the one field and every legacy mark (clearHold); the store's
 * own guard still applies (a started build is not released into the active place while another build has it), and a
 * refusal is an error, never a silent "released". Verified after the write: the build no longer reads as held.
 * → { ok, id, status, held: false, released: { at, by, why }, cleared: [paths], migrated: [paths], line }
 */
export function releaseBuild(id, { by = '' } = {}) {
  const st = holdState(id, { by });
  if (!st.held) refuseHold(`${st.id} is not on hold`);
  const who = holdActor(by);
  let cleared = [];
  const w = withStore((s) => {
    const rec = heldBuild(s, st.id); const at = new Date().toISOString();
    cleared = BH.clearHold(rec).cleared;
    rec.notes = [...(rec.notes ?? []), { text: `Released from hold (${who}): it takes its turn again.`, at, by: who }]; rec.updatedAt = at;
    return s;
  }, { by: who, action: 'orchestrator:release', release: true, note: st.id });
  const no = [...(w?.flowRefused ?? []), ...(w?.refused ?? [])].filter((x) => x.id === st.id);
  if (no.length) refuseHold(`${st.id} stays on hold: ${[...new Set(no.map((x) => x.why))].join('; ')}`);
  const now = heldBuild(w.store, st.id);
  if (BH.isOnHold(now) || BH.legacyMarks(now).length) throw new Error(`${st.id}: the release was written but the build still reads as held (${BH.holdLine(now)})`);
  return holdView(now, { released: st.hold, cleared, migrated: st.migrated, line: `${st.id} is released (was on hold since ${st.hold.at}${st.hold.by ? `, ${st.hold.by}` : ''})` });
}

/** The change with the approver this process may give (never one it was handed): Brett only, from the environment. */
export function withApprover(change, env = process.env) {
  const { approver: _drop, ...c } = change && typeof change === 'object' ? change : {};
  const a = approverFrom(env);
  return a.ok ? { ...c, approver: { by: a.by, via: a.via } } : c;
}

/** The axHub approval a session asks for at an upgrade (confirm policy on axHub: Brett approves, then it runs). */
export function upgradeAsk(b, p, req) {
  const what = upgradeLine(b.id, p);
  return {
    tool: 'axf.orchestrator_upgrade_approve',
    arguments: { build: b.id, phase: p.index, request: req?.id ?? '' },
    reason: { title: `Upgrade ${b.id} phase ${p.index + 1}: ${p.from} → ${p.model}`.slice(0, 120),
      description: `${what}. Approving lets the build run phase ${p.index + 1}${p.label ? ` (${p.label})` : ''} on ${p.model} (${p.steps.filter((s) => !s.done && !s.skip).length} steps left). Deny keeps it on ${p.from}; the session has stopped and waits.` },
  };
}

function line(b, rules) {
  const p = core.progress(b); const n = core.nextUp(b, rules);
  const next = n.done ? 'done' : n.needsApproval ? `Brett: upgrade ${n.phase.from}→${n.phase.model}` : `${n.step?.model} ${n.step?.id}`;
  return `${b.id.padEnd(34)} ${priorityLabel(effectivePriority(b)).padEnd(7)} ${(b.status === FIX_MERGE_FAILED ? FIX_MERGE_LABEL : core.STATUS_LABEL[b.status] ?? b.status).padEnd(15)} ${String(p.done).padStart(2)}/${p.total} steps · ${core.formatMinutes(p.minutesLeft) || '0 min'} left · next: ${next}`;
}

/** How long the full tick waits for the dispatcher's lock (seconds); AXF_TICK_LOCK_WAIT overrides (tests). */
const TICK_LOCK_WAIT = () => Math.max(1, Number(process.env.AXF_TICK_LOCK_WAIT) || 300);
/** flock's exit code when the wait runs out (-E), so a timeout is told apart from a failed tick. */
const TICK_LOCK_TIMEOUT = 75;
/** The full tick's waiting flag beside the lock (/run/axf-pipeline.tick-waiting): step exits yield while it is under 180 s old. */
export const tickWaitingFile = (lock, env = process.env) => env.AXF_TICK_WAITING_FILE || join(dirname(lock), `${basename(lock).replace(/\.lock$/, '')}.tick-waiting`);

/** The pid (and command) holding a flock on `lock`, from /proc/locks; '' when it can't be found. */
function lockHolder(lock) {
  try {
    const ino = statSync(lock).ino;
    const row = readFileSync('/proc/locks', 'utf8').split('\n').map((l) => l.trim().split(/\s+/)).find((f) => f[1] === 'FLOCK' && String(f[5] || '').endsWith(`:${ino}`));
    if (!row) return '';
    const pid = row[4];
    let cmd = ''; try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ').slice(0, 200); } catch { /* gone */ }
    return cmd ? `${pid} (${cmd})` : pid;
  } catch { return ''; }
}

/**
 * The full tick, fair against step exits: raise the waiting flag, wait up to 300 s for the lock, run the tick inside
 * it (the child drops the flag the moment it holds the lock; this process drops it on every exit too), then run
 * overrun-check.mjs outside the lock. A lock timeout logs one line and exits non-zero so the next cron run retries.
 */
async function fullTickUnderLock(lock) {
  const { spawn, spawnSync } = await import('node:child_process');
  const flag = tickWaitingFile(lock);
  const drop = () => { try { unlinkSync(flag); } catch { /* already gone */ } };
  process.once('exit', drop);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { drop(); process.exit(128 + (sig === 'SIGINT' ? 2 : sig === 'SIGTERM' ? 15 : 1)); });
  try { writeFileSync(flag, `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`); } // axf-data: not data (a host-local lock-fairness flag, no build state)
  catch (e) { process.stderr.write(`orchestrator: tick waiting flag not written (${flag}): ${e.message}\n`); }
  // keep the flag fresh while still waiting; once the child has removed it (lock held), utimes fails and refreshing stops
  const keep = setInterval(() => { try { const now = new Date(); utimesSync(flag, now, now); } catch { clearInterval(keep); } }, 60e3);
  const wait = TICK_LOCK_WAIT();
  const status = await new Promise((res) => {
    const c = spawn('flock', ['-w', String(wait), '-E', String(TICK_LOCK_TIMEOUT), lock, process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, AXF_PIPELINE_LOCKED: '1', AXF_TICK_WAITING_FILE: flag } });
    c.on('error', (e) => { process.stderr.write(`orchestrator: tick: flock failed to start: ${e.message}\n`); res(1); });
    c.on('exit', (code, sig) => res(code ?? (sig ? 1 : 1)));
  });
  clearInterval(keep); drop();
  if (status === TICK_LOCK_TIMEOUT) {
    const holder = lockHolder(lock);
    process.stderr.write(`${new Date().toISOString()} orchestrator: tick: lock ${lock} not acquired within ${wait} s (held by pid ${holder || 'unknown'}); exiting for the next run to retry\n`);
    return 1;
  }
  // the tick ran and the lock is released: the overrun check runs outside it, and its result never changes the tick's
  const check = join(HERE_DIR, 'overrun-check.mjs');
  if (existsSync(check)) {
    const env = { ...process.env }; delete env.AXF_PIPELINE_LOCKED; delete env.AXF_TICK_WAITING_FILE;
    // its report goes to stderr: the tick's own stdout stays the tick result alone (tick --json is read by its last line)
    spawnSync(process.execPath, [check], { cwd: HERE_DIR, stdio: ['ignore', 2, 2], env, timeout: 120e3 });
  }
  return status;
}

/**
 * Pipeline 2.0 layer 1: `tick [--build <id>]` (see the header). Re-execs under the dispatcher's lock (pipeline.mjs
 * pipelineLock, the same one step exits and pipeline2.mjs advance take) unless already inside it.
 */
async function tickCmd(given, out) {
  const bi = given.indexOf('--build');
  const raw = bi >= 0 ? String(given[bi + 1] ?? '').trim() : '';
  if (bi >= 0 && (!raw || raw.startsWith('--'))) throw new Error('tick [--build <id>]');
  const pl = await import('./pipeline.mjs');
  const { spawnSync } = await import('node:child_process');
  if (process.env.AXF_PIPELINE_LOCKED !== '1' && spawnSync('flock', ['-V'], { encoding: 'utf8' }).status === 0) {
    const lock = pl.pipelineLock();
    try { mkdirSync(dirname(lock), { recursive: true }); } catch { /* flock reports it */ }
    if (!raw) { process.exitCode = await fullTickUnderLock(lock); return undefined; }
    const r = spawnSync('flock', ['-w', '120', lock, process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, AXF_PIPELINE_LOCKED: '1' } });
    process.exitCode = r.status ?? 1; return undefined;
  }
  // inside the lock: the full tick's waiting flag has done its job, so step exits stop yielding at once
  if (!raw && process.env.AXF_TICK_WAITING_FILE) { try { unlinkSync(process.env.AXF_TICK_WAITING_FILE); } catch { /* already gone */ } }
  if (raw) {
    const id = legacy() ? raw : resolveId(loadStore(), raw);
    const P2F = await import('./pipeline2.mjs');
    const r = P2F.advance({ build: id });
    return out({ ok: true, build: id, ...r }, `tick ${id}: ${r.active === id ? 'active' : `not active (active: ${r.active || 'none'})`} · split ${r.split.length} · launched ${r.launched.length} · failed ${r.failed.length}${r.waits.length ? `\n${r.waits.map((w) => `  waits ${w.id}${w.step ? `/${w.step}` : ''}: ${w.why}`).join('\n')}` : ''}`);
  }
  const r = pl.tick();
  const at = new Date().toISOString();
  try { const f = join(pl.pipeDir(), 'orchestrator-tick.json'); mkdirSync(dirname(f), { recursive: true }); const tmp = `${f}.tmp-${process.pid}`; writeFileSync(tmp, `${JSON.stringify({ at, by: 'orchestrator.mjs tick' })}\n`); renameSync(tmp, f); } // axf-data: not data (the tick heartbeat watchdog layer 3 reads; host-local, not build state)
  catch (e) { process.stderr.write(`orchestrator: tick heartbeat not written: ${e.message}\n`); }
  const p2 = r.p2 ?? null;
  return out({ ok: true, at, tick: r }, `tick ${at} · launched ${(r.launched ?? []).length}${r.failed?.length ? ` · launch failed ${r.failed.length}` : ''}${p2 ? (p2.error ? ` · pipeline 2.0 failed: ${p2.error}` : ` · pipeline 2.0: active ${p2.active || 'none'}, launched ${p2.launched.length}`) : ''}`);
}

async function main(argv) {
  const json = argv.includes('--json'); const args = argv.filter((a) => a !== '--json');
  const out = (o, text) => console.log(json ? JSON.stringify(o) : text);
  const [cmd = 'list', ...given] = args;
  if (cmd === 'tick') return tickCmd(given, out);
  const rest = !legacy() && ['next', 'brief', 'request-upgrade'].includes(cmd) && given[0] ? [resolveId(loadStore(), given[0]), ...given.slice(1)] : given;
  const s = load(['next', 'brief'].includes(cmd) ? rest[0] : '');
  if (cmd === 'where') return out({ ok: true, file: trackerFile() }, trackerFile());
  // done-means-merged@1: the same calls as REST GET attempts/<id>, POST retry/<id>, the MCP commands and voice
  if (cmd === 'attempts' || cmd === 'retry') {
    const id = rest[0]; if (!id) throw new Error(`${cmd} <build>${cmd === 'retry' ? ' [strategy] [--why "…"]' : ''}`);
    const pl = await import('./pipeline.mjs');
    const real = resolveId(loadStore(), id);
    if (cmd === 'attempts') { const b = (await import('../../../../framework/plan/builds-store-core.mjs')).findBuild(loadStore(), real); if (!b) throw new Error(`no build "${id}"`); const v = pl.attemptsView(b); return out({ ok: true, id: b.id, status: b.status, ...v }, `${b.id}: ${b.status} · ${v.attempts.length} attempt(s)${v.failure ? ` · fixing ${v.failure.kind}: ${v.failure.why}` : ''}${v.escalation ? ` · escalated: ${v.escalation.why}` : ''}\n${v.attempts.map((a) => `  ${a.n} ${a.kind} ${a.strategy}${a.fixStrategy ? `:${a.fixStrategy}` : ''} ${a.model || '-'} ${a.account || a.source} ${a.result}`).join('\n')}`); }
    const wi = rest.indexOf('--why'); const strategy = rest[1] && !rest[1].startsWith('--') ? rest[1] : '';
    // build-hold@1: the hold retry reads is the one release reads (holdState); a held build is released first
    { const h = holdState(real, { by: process.env.AXF_ACTOR || 'cli' }); if (h.held) throw Object.assign(new Error(`${h.id} is on hold: release it first`), { code: 2 }); }
    const r = pl.retryBuild(real, { strategy, by: process.env.AXF_ACTOR || 'cli', why: wi >= 0 ? rest[wi + 1] || '' : '' });
    return out({ ok: true, ...r }, `${r.id}: ${r.status}${r.strategy ? ` (${r.strategy})` : ''}${r.launch ? ` · ${r.launch.action}` : ' · the next tick carries on'}`);
  }
  if (cmd === 'hold-state' || cmd === 'hold' || cmd === 'release') {
    const id = rest.find((x, i) => !x.startsWith('--') && rest[i - 1] !== '--why'); if (!id) throw new Error(`${cmd} <build>${cmd === 'hold' ? ' [--why "…"]' : ''}`);
    const wi = rest.indexOf('--why'); const by = process.env.AXF_ACTOR || 'cli';
    const r = cmd === 'hold-state' ? holdState(id, { by }) : cmd === 'hold' ? holdBuild(id, { by, why: wi >= 0 ? rest[wi + 1] || '' : '' }) : releaseBuild(id, { by });
    return out(r, `${r.line}${r.migrated?.length ? `
  migrated: ${r.migrated.join(', ')} → ${r.field}` : ''}${r.cleared?.length ? `
  cleared: ${r.cleared.join(', ')}` : ''}`);
  }
  if (cmd === 'fix-prs') {
    const id = rest.find((x) => !x.startsWith('--')); if (!id) throw new Error('fix-prs <build>');
    const r = fixPrsOf(id);
    if (!r) throw new Error(`no build "${id}"`);
    return out(r, [`${r.build}: ${r.fixFor ? `fixes ${r.fixFor.build} (attempt ${r.fixFor.attempt})` : r.count ? r.label : 'no fix PRs'}${r.needsLook ? ' · the fix PRs before it were red, the chain goes on' : ''}`,
      ...r.chain.map((l) => `  ${l.attempt}. ${l.build}${l.pr ? ` #${l.pr}` : ''} · ${l.branch} · ${l.label}${l.at ? ` · ${l.at}` : ''}`)].join('\n'));
  }
  if (cmd === 'fix-merge') {
    const id = rest.find((x) => !x.startsWith('--'));
    if (!id) { const r = fixMergeList(); return out(r, r.count ? r.builds.map((x) => x.line).join('\n') : `No build is in ${FIX_MERGE_FAILED}.`); }
    const r = fixMergeOf(id);
    if (!r) throw new Error(`no build "${id}"`);
    return out(r, r.line);
  }
  if (cmd === 'list' || cmd === 'state') {
    // --status <s[,s…]>: the list cut to those statuses (fix-merge-failed is one of them)
    const si = rest.indexOf('--status'); const want = si >= 0 ? String(rest[si + 1] ?? '').split(',').map((x) => x.trim()).filter(Boolean) : [];
    if (si >= 0 && !want.length) throw new Error('list --status <status[,status…]>');
    const st = want.length ? { ...s, builds: s.builds.filter((b) => want.includes(b.status)) } : s;
    return out({ ok: true, state: st, upgradePolicy: upgradePolicy() }, st.builds.filter((b) => !b.hidden && (b.status !== 'archived' || want.includes('archived'))).map((b) => `${line(b, s.rules)}${b.status === FIX_MERGE_FAILED && b.fixMergeFailure ? ` · reverted ${short(b.fixMergeFailure.revertSha)} · failed: ${b.fixMergeFailure.failed.join(', ') || '?'} · fix build ${b.fixMergeFailure.fixBuild || 'not filed'}` : ''}`).join('\n') || 'No builds.');
  }
  if (cmd === 'next') {
    const b = rest[0] ? s.builds.find((x) => x.id === rest[0]) : s.builds.find((x) => !x.hidden && !['built', 'complete', 'archived', FIX_MERGE_FAILED].includes(x.status)); // a fix-merge-failed build waits for its fix build: nothing of it is next
    if (!b) return out({ ok: true, next: null }, 'Nothing left to build.');
    const n = core.nextUp(b, s.rules);
    return out({ ok: true, id: b.id, ...n }, `${b.title} (${b.id})\n${n.done ? 'complete' : n.needsApproval ? `Needs Brett's approval: model UPGRADE ${n.phase.from} → ${n.phase.model} (phase ${n.phase.index + 1}). Stop here: request-upgrade ${b.id} ${n.phase.index}` : `Next: ${n.step.id} on ${n.step.model} — ${n.step.text}`}`);
  }
  if (cmd === 'brief') { const b = s.builds.find((x) => x.id === rest[0]); if (!b) throw new Error(`no build "${rest[0]}"`);
    // the session's rules come from the build rules store (build-rules@1), as at dispatch
    const blocks = storeBlocks(b);
    let t = core.brief(b, s.rules, { blocks });
    if (!rest.includes('--no-rules')) { if (blocks?.blocks?.rules) t = `${t}\n\n${blocks.blocks.rules}`; else { const r = rulesFor(t, { model: (core.nextUp(b, s.rules).phase?.model || '').toLowerCase(), name: b.id }); if (r.text) t = `${t}\n\n${r.text}`; } }
    const budget = briefBudget(t, readContextPolicy()); if (!budget.ok) process.stderr.write(`orchestrator: ${budget.warning}\n`);
    return out({ ok: true, brief: t, budget }, t); }
  if (cmd === 'request-upgrade') {
    const [id, ph] = rest; const r = act({ action: 'request-upgrade', id, phase: Number(ph), by: process.env.AXF_SESSION || process.env.AXF_ACTOR || 'session' });
    const b = r.build; const p = core.phases(b)[Number(ph)]; const req = b.upgradeRequests.find((x) => x.phase === p.index && x.state !== 'denied');
    if (!upgradePolicy().approvalRequired) return out({ ok: true, auto: true, log: r.log }, [...r.log, 'Fable upgrades need no approval right now: carry on with this phase on the higher model.'].join('\n'));
    const ask = upgradeAsk(b, p, req);
    return out({ ok: true, request: req, ask, log: r.log }, [...r.log,
      'Only Brett can approve a model upgrade. Ask him once, then stop this session (do no work on that phase):',
      `  axHub call ${ask.tool} ${JSON.stringify(ask.arguments)} with reason ${JSON.stringify(ask.reason)}`,
      '  (no axHub here: the request shows in the console, Build orchestrator → Approve upgrade, for Brett)'].join('\n'));
  }
  if (cmd === 'act') {
    let change;
    if (rest[0]?.startsWith('{')) change = JSON.parse(rest[0]);
    else {
      const [action, id, a, b] = rest;
      change = action === 'step' ? { action, id, step: a, done: b !== 'undo' } : action === 'approve' ? { action, id, phase: Number(a) }
        : action === 'status' ? { action, id, status: a } : action === 'note' ? { action, id, text: rest.slice(2).join(' ') }
        : action === 'rename' ? { action, id, title: rest.slice(2).join(' ') } : action === 'rename-step' ? { action, id, step: a, title: rest.slice(3).join(' ') } : { action, id };
    }
    const r = act(change);
    return out({ ok: true, state: r.state, build: r.build, log: r.log }, r.log.join('\n'));
  }
  throw new Error(`unknown command ${cmd}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error(e.message);
    process.exitCode = 1;
  });
}
