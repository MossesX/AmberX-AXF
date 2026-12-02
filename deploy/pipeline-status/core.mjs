/**
 * pipeline-snapshot@1 — the whole pipeline in one picture (pure: no IO, no clock of its own).
 *
 * One snapshot answers "where is everything right now": every build on its stage from Pending to Installed on the
 * VPS, what each agent slot is doing, which build holds the active place, every gate with its state and the last time
 * it tripped, and what is held, stopped or failed and for how long. It is made on the VPS (deploy/pipeline-status/
 * status.mjs gathers the facts) and read by every surface: the Pipeline screen, REST, MCP, the CLI and voice.
 *
 *   snapshotOf({ builds, slots, facts, now })  → the snapshot
 *
 * `builds` are builds@1 / pipeline-2@1 records (the builds store), `slots` the agent-slots status, `facts` what only
 * the host knows: { installed: (build) => bool | null, hold: main-hold record | null, triage: [decision…], issues:
 * [watchdog issue…], services: [service…] (services.mjs), host }. Everything is optional: a part that could not be read is `null` / `unknown`, never a guess.
 *
 * Kotlin: nothing to port (the pipeline is the VPS's and the Dev Console's; framework/spec/PORTING.md).
 */
import * as P2 from '../../framework/core/pipeline-status.mjs';

export const SCHEMA = 'pipeline-snapshot@1';
const str = (v, n = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const list = (v) => (Array.isArray(v) ? v : []);
const ms = (v) => { const t = Date.parse(str(v, 40)); return Number.isFinite(t) ? t : NaN; };

/**
 * The stages, left to right. A build is on the stage its status belongs to; a failed build stays on the stage it
 * failed at. `installed` has no status of its own: it is a landed build whose merge is in the VPS checkout.
 */
export const STAGES = Object.freeze([
  { id: 'pending', label: 'Pending', statuses: ['pending', 'splitting'], about: 'Asked for, not queued yet (or being split into steps).' },
  { id: 'queued', label: 'Queue', statuses: ['split', 'queued'], about: 'Split and waiting its turn for the active place.' },
  { id: 'preparing', label: 'Getting ready', statuses: ['pulling-main', 'assigning-models', 'ready', 'sending'], about: 'Main pulled in, models assigned, steps going out to slots.' },
  { id: 'building', label: 'Building', statuses: ['building', 'running', 'waiting', 'fixing'], about: 'Sessions are working on its steps.' },
  { id: 'built', label: 'Built', statuses: ['build-complete', 'built'], about: 'Every step done; waiting for the lander.' },
  { id: 'landing', label: 'Landing', statuses: ['merging-pr', 'pr-pulling-main', 'running-ci', 'merging-main', 'landing'], about: 'One PR, main pulled in, CI, merge.' },
  { id: 'landed', label: 'Landed', statuses: ['landed', 'complete'], about: 'Merged into main with green CI.' },
  { id: 'installed', label: 'Installed on VPS', statuses: [], about: 'Its merge is in the VPS checkout: the code that runs.' },
].map((s) => Object.freeze({ ...s, statuses: Object.freeze(s.statuses) })));
export const STAGE_IDS = Object.freeze(STAGES.map((s) => s.id));
const STAGE_OF = new Map(STAGES.flatMap((s) => s.statuses.map((x) => [x, s.id])));
/** Statuses that are off the map: parked or gone. */
export const OFF_MAP = Object.freeze(['archived', 'rejected', 'escalated', 'blocked']);
/** A landed build stays on the map this long (hours); older ones are only counted. */
export const LANDED_WINDOW_H = 72;
export const TONES = Object.freeze(['muted', 'info', 'accent', 'warning', 'success', 'danger']);

/** The stage of a build: by its status; a failed one where it failed (a build that failed with no trace: building). */
export function stageOf(b, { installed = null } = {}) {
  const st = str(b?.status, 40);
  if (st === 'failed') return STAGE_OF.get(str(b?.failedFrom || b?.failure?.status, 40)) ?? 'building';
  const stage = STAGE_OF.get(st) ?? '';
  return stage === 'landed' && installed === true ? 'installed' : stage;
}

const sinceOf = (b) => str(['landed', 'complete'].includes(b?.status) ? (b?.landedAt || b?.landed?.mergedAt || b?.statusAt || b?.updatedAt) : (b?.statusAt || b?.updatedAt || b?.createdAt), 40);
const ageSec = (iso, now) => { const t = ms(iso); return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 1000)) : null; };
const openSteps = (b) => list(b?.steps).filter((s) => s && !s.skip && !s.done && !['completed', 'in-pr'].includes(s.status));
const labelOf = (b) => (P2.isStatus(b?.status, 'build') ? P2.labelOf(b.status, b.attempt) : str(b?.status, 40) || 'unknown');
const prOf = (b) => str(b?.pr || (list(b?.landing?.merged).length ? `#${list(b.landing.merged).at(-1)}` : ''), 40);

/** One build as a chip: where it is, how long, and what is wrong with it (flags), with the tone that says it. */
export function chipOf(b, { now, installed = null, active = '', stuck = null } = {}) {
  const held = P2.isHeld(b);
  const failed = b.status === 'failed';
  const stopped = held && P2.hasStarted(b);
  const stage = stageOf(b, { installed });
  const steps = list(b.steps).filter((s) => s && !s.skip);
  const next = openSteps(b)[0] ?? null;
  const isActive = !!active && b.id === active;
  const tone = failed ? 'danger' : stopped || held || stuck ? 'warning' : isActive ? 'accent' : stage === 'landed' || stage === 'installed' ? 'success' : stage === 'pending' || stage === 'queued' ? 'muted' : 'info';
  const why = failed ? str(b.failure?.why || list(b.notes).at(-1)?.text, 240) : held ? str(b.pipeline?.heldWhy, 240) : stuck ? `${stuck.minutes} min past its time at ${labelOf(b)}` : '';
  return {
    id: str(b.id, 200), number: str(b.number, 24), title: str(b.title || b.id, 160), status: str(b.status, 40), label: labelOf(b), stage,
    priority: str(b.priority, 4) || 'P2', model: str(next?.model || b.pipeline?.model, 20), account: str(next?.account || b.pipeline?.account, 40),
    since: sinceOf(b), ageSec: ageSec(sinceOf(b), now), tone,
    flags: { active: isActive, held, stopped, failed, stuck: !!stuck, emergency: P2.isEmergency(b), hand: P2.isHand(b), fix: !!b.fixFor },
    ...(why ? { why } : {}), ...(failed ? { attempt: Math.max(1, Number(b.attempt) || 1), failedFrom: str(b.failedFrom, 40) } : {}),
    ...(held ? { heldBy: str(b.pipeline?.heldBy, 80), heldAt: str(b.pipeline?.heldAt, 40) } : {}),
    pr: prOf(b), steps: { done: steps.filter((s) => s.done || ['completed', 'in-pr'].includes(s.status)).length, total: steps.length },
    session: str(b.pipeline?.session || list(b.steps).find((s) => s?.tmux)?.tmux, 120),
  };
}

/** The agent slots as lanes: one per slot in use, with the build step, model and account working in it. */
export function lanesOf(slots, builds, now) {
  const byId = new Map(list(builds).map((b) => [b.id, b]));
  const cap = Math.max(0, Number(slots?.cap) || 0);
  const running = list(slots?.running);
  const lanes = running.map((r, i) => {
    const b = byId.get(str(r.build)) ?? null;
    const step = b ? list(b.steps).find((s) => s?.tmux && s.tmux === r.session) ?? list(b.steps).find((s) => ['sending', 'building'].includes(s?.status)) ?? openSteps(b)[0] ?? null : null;
    return {
      slot: i + 1, id: str(r.id, 80), state: 'busy', build: str(r.build, 200), title: str(b?.title || r.name || r.build, 160), number: str(b?.number, 24),
      step: str(r.step || step?.id, 40), stepText: str(step?.text, 160), model: str(step?.model || b?.pipeline?.model, 20), account: str(step?.account || b?.pipeline?.account || r.account, 40),
      session: str(r.session, 120), kind: str(r.kind, 20), priority: str(r.priority, 20), by: str(r.by, 40),
      startedAt: str(r.startedAt, 40), runningSec: ageSec(r.startedAt, now),
    };
  });
  for (let i = lanes.length; i < cap; i++) lanes.push({ slot: i + 1, id: '', state: 'free', build: '', title: '', number: '', step: '', stepText: '', model: '', account: '', session: '', kind: '', priority: '', by: '', startedAt: '', runningSec: null });
  return { cap, used: Math.max(0, Number(slots?.used) || running.length), free: Math.max(0, Number(slots?.free) || Math.max(0, cap - running.length)), queued: Math.max(0, Number(slots?.queued) || 0),
    emergency: slots?.emergency && typeof slots.emergency === 'object' ? { used: Number(slots.emergency.used) || 0, cap: Number(slots.emergency.cap) || 0 } : null, lanes };
}

const newest = (items, at) => items.filter((x) => Number.isFinite(ms(at(x)))).sort((a, b) => ms(at(b)) - ms(at(a)))[0] ?? null;
const trip = (at, build, why) => (at ? { at: str(at, 40), build: str(build, 200), why: str(why, 240) } : null);

/**
 * The checkpoints a build passes, in order, each with its state and the last time it stopped something.
 * state: ok (in force, nothing stopped now) | holding (stopping something right now) | off | unknown.
 */
export function gatesOf(builds, { hold = null, triage = null, now } = {}) {
  const all = list(builds).filter((b) => b && !b.deleted);
  const rejected = newest(all.filter((b) => b.rejection?.at), (b) => b.rejection.at);
  const failedCi = newest(all.filter((b) => b.failure?.kind === 'ci-red' && b.failure.at), (b) => b.failure.at);
  const redNow = all.filter((b) => b.status === 'failed' && b.failure?.kind === 'ci-red');
  const fix = newest(all.filter((b) => b.fixFor?.build), (b) => b.createdAt);
  const fixOpen = all.filter((b) => b.fixFor?.build && !['landed', 'complete', 'archived', 'rejected'].includes(b.status));
  const mergeFail = newest(all.filter((b) => ['merge', 'pr-closed', 'hand-merge'].includes(b.failure?.kind) && b.failure.at), (b) => b.failure.at);
  const mergeStuck = all.filter((b) => b.status === 'failed' && ['merge', 'pr-closed', 'hand-merge'].includes(b.failure?.kind));
  // main-hold@1: state `clear` = nothing held; anything else (red, fixing, patched…) holds new builds and landings
  const held = hold && typeof hold === 'object' && str(hold.state, 40) && hold.state !== 'clear' ? hold : null;
  const lastHold = hold && typeof hold === 'object' ? list(hold.history).filter((h) => h?.at).at(-1) ?? null : null;
  // model-triage@1 decisions, newest first: { model, rule, why, lane, at, build?, step?, name? }. The last one a rule
  // (not the default) decided is the gate's last trip; with none, the newest decision
  const tri = list(triage).filter((d) => d && d.at);
  const lastUp = tri.find((d) => d.rule && d.rule !== 'default') ?? tri[0] ?? null;
  const act = P2.activeBuild(all);
  const stopped = all.filter((b) => P2.isHeld(b) && P2.hasStarted(b));
  const lastStop = newest(stopped, (b) => b.pipeline?.heldAt);
  return [
    { id: 'build-id', label: 'Build ID gate', about: 'A build with no ID, a bad ID or an ID nobody made is parked as Rejected before it is split.',
      state: 'ok', lastTrip: rejected ? trip(rejected.rejection.at, rejected.id, rejected.rejection.detail || rejected.rejection.reason) : null },
    { id: 'active-place', label: 'One active build', about: 'Only one build is active from the main pull to the merge; the others wait in the Queue.',
      state: act.others.length ? 'holding' : 'ok', holding: act.others.map((b) => b.id), active: act.active?.id ?? '',
      lastTrip: act.others.length ? trip(sinceOf(act.others[0]), act.others[0].id, `${act.others[0].id} is active beside ${act.active?.id}: a breach`) : null },
    { id: 'stopped', label: 'Stopped stays stopped', about: 'A started build sent back to Pending is held where it is until Brett releases it or it is archived.',
      state: stopped.length ? 'holding' : 'ok', holding: stopped.map((b) => b.id), lastTrip: lastStop ? trip(lastStop.pipeline.heldAt, lastStop.id, lastStop.pipeline.heldWhy || `held by ${lastStop.pipeline.heldBy}`) : null },
    { id: 'main-hold', label: 'Main hold', about: 'While main is red after a CI skip, no new build starts and nothing lands until it is patched.',
      state: hold == null ? 'unknown' : held ? 'holding' : 'ok', lastTrip: held ? trip(held.since || lastHold?.at, held.skip?.build || held.fix?.build || '', `main is ${held.state}${held.redSha ? ` at ${str(held.redSha, 9)}` : ''}`) : lastHold ? trip(lastHold.at, lastHold.build || '', lastHold.event || lastHold.conclusion || 'main hold') : null },
    { id: 'model-triage', label: 'Model triage', about: 'Decides which model each step runs on; a step never launches above its pin.',
      state: triage == null ? 'unknown' : 'ok', lastTrip: lastUp ? trip(lastUp.at, lastUp.build || lastUp.name || '', `${lastUp.step ? `${lastUp.step}: ` : ''}${lastUp.model || '?'} (${lastUp.rule || 'rule'}${lastUp.lane ? `, ${lastUp.lane}` : ''})${lastUp.why ? `: ${str(lastUp.why, 120)}` : ''}`) : null },
    { id: 'ci', label: 'CI gate', about: 'A build runs CI once. Red is red: no merge, no re-run on its branch.',
      state: redNow.length ? 'holding' : 'ok', holding: redNow.map((b) => b.id), lastTrip: failedCi ? trip(failedCi.failure.at, failedCi.id, failedCi.failure.why) : null },
    { id: 'fix-pr', label: 'Fix PR', about: 'A red CI is fixed by its own PR off main (or on the branch when the failing files are the branch\'s alone).',
      state: fixOpen.length ? 'holding' : 'ok', holding: fixOpen.map((b) => b.id), lastTrip: fix ? trip(fix.createdAt, fix.fixFor.build, `fix attempt ${fix.fixFor.attempt} went out as ${fix.id}`) : null },
    { id: 'merge', label: 'Merge', about: 'Green CI on the head, then the merge into main; a refused merge pulls main and tries again.',
      state: mergeStuck.length ? 'holding' : 'ok', holding: mergeStuck.map((b) => b.id), lastTrip: mergeFail ? trip(mergeFail.failure.at, mergeFail.id, mergeFail.failure.why) : null },
  ].map((g) => ({ ...g, lastTripAgeSec: g.lastTrip ? ageSec(g.lastTrip.at, now) : null }));
}

/**
 * The snapshot. `now` (ms) is the moment it describes; `generatedAt` is that moment as text and is what every reader
 * checks for freshness.
 */
export function snapshotOf({ builds = [], slots = null, facts = {}, now = Date.now(), landedWindowH = LANDED_WINDOW_H } = {}) {
  const all = list(builds).filter((b) => b && typeof b.id === 'string' && b.id && !b.deleted && !b.hidden);
  const onMap = all.filter((b) => !OFF_MAP.includes(b.status));
  const act = P2.activeBuild(all);
  // stuck = past its time at a status where something should be moving. Waiting in Pending or in the Queue is never
  // stuck, however long (that is Brett's call, or the active build's turn)
  const waiting = new Set(all.filter((b) => ['pending', 'queued'].includes(stageOf(b))).map((b) => b.id));
  const stuckBy = new Map(list(facts.issues).filter((i) => i && ['build-stuck', 'step-stuck', 'step-hung'].includes(i.kind) && !waiting.has(i.build)).map((i) => [i.build, { minutes: Math.max(0, Math.round(Number(i.minutes) || 0)), kind: i.kind, step: str(i.step, 40) }]));
  const installedOf = typeof facts.installed === 'function' ? facts.installed : () => null;
  const cut = now - landedWindowH * 3600e3;
  const chips = []; let olderLanded = 0;
  for (const b of onMap) {
    const done = ['landed', 'complete'].includes(b.status);
    // when it landed: its own landing time, never a later bookkeeping write (a migration touching updatedAt)
    if (done && !(ms(b.landedAt || b.landed?.mergedAt || b.mergedAt || b.statusAt) >= cut)) { olderLanded += 1; continue; }
    let inst = null; if (done) { try { inst = installedOf(b); } catch { inst = null; } }
    const chip = chipOf(b, { now, installed: inst, active: act.active?.id ?? '', stuck: stuckBy.get(b.id) ?? null });
    if (chip.stage) chips.push(chip);
  }
  const order = (a, b) => ({ P0: 0, P1: 1, P2: 2, P3: 3 }[a.priority] ?? 2) - ({ P0: 0, P1: 1, P2: 2, P3: 3 }[b.priority] ?? 2) || String(a.since).localeCompare(String(b.since));
  const stages = STAGES.map((s) => {
    const mine = chips.filter((c) => c.stage === s.id).sort(s.id === 'landed' || s.id === 'installed' ? (a, b) => String(b.since).localeCompare(String(a.since)) : order);
    return { id: s.id, label: s.label, about: s.about, count: mine.length, builds: mine };
  });
  const row = (c) => ({ id: c.id, number: c.number, title: c.title, status: c.status, label: c.label, stage: c.stage, ageSec: c.ageSec, since: c.since, why: c.why ?? '', ...(c.heldBy ? { by: c.heldBy } : {}) });
  const attention = {
    held: chips.filter((c) => c.flags.held && !c.flags.stopped).map(row),
    stopped: chips.filter((c) => c.flags.stopped).map(row),
    failed: chips.filter((c) => c.flags.failed).map(row),
    stuck: chips.filter((c) => c.flags.stuck && !c.flags.failed).map(row),
  };
  const lanes = slots ? lanesOf(slots, all, now) : null;
  return {
    $axf: SCHEMA, generatedAt: new Date(now).toISOString(), host: str(facts.host, 80), repo: str(facts.repo, 120),
    stages,
    counts: { builds: chips.length, ...Object.fromEntries(stages.map((s) => [s.id, s.count])), olderLanded, archived: all.filter((b) => b.status === 'archived').length, rejected: all.filter((b) => b.status === 'rejected').length,
      held: attention.held.length, stopped: attention.stopped.length, failed: attention.failed.length, stuck: attention.stuck.length },
    active: act.active ? { id: act.active.id, number: str(act.active.number, 24), title: str(act.active.title || act.active.id, 160), status: act.active.status, label: labelOf(act.active), since: sinceOf(act.active), ageSec: ageSec(sinceOf(act.active), now) } : null,
    breach: act.others.map((b) => b.id),
    slots: lanes,
    gates: gatesOf(all, { hold: facts.hold ?? null, triage: facts.triage ?? null, now }),
    attention,
    // the services section (deploy/pipeline-status/services.mjs): null when this host could not be asked
    services: Array.isArray(facts.services) ? facts.services : null,
    missing: list(facts.missing).map((m) => str(m, 200)),
  };
}

/** What each drawer action is called and whether the press asks first. One list: the screen, REST, MCP, the CLI and voice name them alike. */
export const BUILD_ACTIONS = Object.freeze([
  { id: 'hold', label: 'Hold', about: 'It keeps its place in the line and is skipped until released.', confirm: false },
  { id: 'stop', label: 'Stop', about: 'It is held where it is and gives up the active place. Only a release or an archive moves it.', confirm: true },
  { id: 'release', label: 'Release', about: 'Off hold: it takes its turn again, or goes on where it was stopped.', confirm: false },
  { id: 'retry', label: 'Retry', about: 'It leaves failed forward from where it failed; the attempt counts start again.', confirm: false },
  { id: 'archive', label: 'Archive', about: 'Out of the flow for good. A session still running ends on its own and nothing of it is landed.', confirm: true },
]);
const WAITING = ['pending', 'splitting', 'split'];
/**
 * The actions that fit a build where it is now (the ids of BUILD_ACTIONS, in that order). The orchestrator decides
 * again when one is pressed (pipeline2.mjs actBuild) and refuses with the reason; this only keeps buttons that cannot
 * work off the screen. Queueing is not here: that stays Brett's own tap on the Builds screen. Pure.
 */
export function actionsFor(b) {
  if (!b || b.deleted || b.flow !== P2.FLOW || b.status === P2.EXIT || b.status === 'landed') return [];
  if (P2.isHeld(b)) return ['release', 'archive'];
  const out = [];
  if (WAITING.includes(b.status)) { if (!P2.besideLine(b)) out.push('hold'); } else if (!P2.besideLine(b)) out.push('stop');
  if (b.status === P2.FAILED) out.push('retry');
  out.push('archive');
  return out;
}

/**
 * One build in detail (the screen's drawer, and `status.mjs build <id>`): what the chip says, plus its status history
 * (newest last), its steps, its last notes, its session and its PR. `log` (the tail of its session log) and `repo`
 * (owner/name, for the PR link) are handed in by the IO side. Pure.
 */
export function buildDetail(b, { now = Date.now(), installed = null, active = '', log = null, repo = '' } = {}) {
  const chip = chipOf(b, { now, installed, active });
  const prNum = /(\d+)/.exec(chip.pr)?.[1] ?? '';
  const sessions = [...new Set([b.pipeline?.session, b.pipeline?.lastRun?.session, ...list(b.steps).map((s) => s?.tmux)].filter((x) => typeof x === 'string' && x))];
  return {
    ...chip,
    prUrl: prNum && repo ? `https://github.com/${repo}/pull/${prNum}` : '',
    branch: str(b.branch || list(b.steps).find((s) => s?.branch)?.branch, 200),
    sessions,
    actions: actionsFor(b),
    history: list(b.statusLog).filter((l) => l && l.status).slice(-30).map((l) => ({ status: str(l.status, 40), label: P2.isStatus(l.status, 'build') ? P2.labelOf(l.status, l.attempt) : str(l.status, 40), at: str(l.at, 40), by: str(l.by, 80), why: str(l.why || l.note, 300) })),
    stepList: list(b.steps).filter((s) => s && !s.skip).map((s) => ({ id: str(s.id, 20), text: str(s.text, 160), status: str(s.status, 40) || (s.done ? 'completed' : 'pending'), done: s.done === true || ['completed', 'in-pr'].includes(s.status), model: str(s.model, 20), account: str(s.account, 40), session: str(s.tmux, 120) })),
    notes: list(b.notes).filter((n) => n && n.text).slice(-8).map((n) => ({ at: str(n.at, 40), by: str(n.by, 80), text: str(n.text, 500) })),
    failure: b.failure && typeof b.failure === 'object' ? { kind: str(b.failure.kind, 40), why: str(b.failure.why, 400), at: str(b.failure.at, 40), retry: str(b.failure.retry, 40), notBefore: str(b.failure.notBefore, 40) } : null,
    fixOnBranch: b.fixOnBranch?.reason ? { reason: str(b.fixOnBranch.reason, 400), files: list(b.fixOnBranch.files).slice(0, 10) } : null,
    log: log && Array.isArray(log.lines) ? { source: str(log.source, 300), lines: log.lines.slice(-60).map((l) => str(l, 400)) } : { source: '', lines: [] },
  };
}

/** Is a snapshot too old to show as live? → { fresh, ageSec }. `maxAgeSec`: three of the host's one-minute writes. */
export function freshness(snapshot, now = Date.now(), maxAgeSec = 180) {
  const age = ageSec(snapshot?.generatedAt, now);
  return { fresh: age !== null && age <= maxAgeSec, ageSec: age, maxAgeSec };
}

/** The snapshot in a few plain lines (the CLI and voice). */
export function summaryLines(s) {
  const mins = (sec) => (sec == null ? '?' : sec < 90 ? `${sec} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${Math.round(sec / 3600)} h`);
  const out = [`Pipeline at ${s.generatedAt}${s.host ? ` (${s.host})` : ''}`, s.stages.map((x) => `${x.label} ${x.count}`).join(' · ')];
  out.push(s.active ? `Active: ${s.active.id} · ${s.active.label} for ${mins(s.active.ageSec)}` : 'Active: none');
  if (s.slots) out.push(`Slots: ${s.slots.used}/${s.slots.cap} busy${s.slots.lanes.filter((l) => l.state === 'busy').map((l) => `\n  slot ${l.slot}: ${l.build}${l.step ? `/${l.step}` : ''}${l.model ? ` · ${l.model}` : ''}${l.account ? ` · ${l.account}` : ''} · ${mins(l.runningSec)}`).join('')}`);
  const hold = s.gates.filter((g) => g.state === 'holding');
  out.push(hold.length ? `Gates holding: ${hold.map((g) => `${g.label}${g.holding?.length ? ` (${g.holding.join(', ')})` : ''}`).join('; ')}` : 'Gates: nothing is being held back');
  for (const [k, word] of [['stopped', 'Stopped'], ['held', 'On hold'], ['failed', 'Failed'], ['stuck', 'Stuck']]) if (s.attention[k].length) out.push(`${word}: ${s.attention[k].map((x) => `${x.id} (${mins(x.ageSec)})`).join(', ')}`);
  if (Array.isArray(s.services)) { const bad = s.services.filter((x) => ['failed', 'missing'].includes(x.state)); out.push(`Services: ${s.services.length} (${bad.length ? `${bad.map((x) => `${x.label} ${x.state}`).join(', ')}` : 'none failed or missing'})`); }
  if (s.missing.length) out.push(`Could not read: ${s.missing.join('; ')}`);
  return out;
}
