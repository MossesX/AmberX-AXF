#!/usr/bin/env node
/**
 * build-pipeline@1 checks: the exit transition. A session that ends cleanly with its phase done and steps left goes
 * back to the Queue ('phase-done'), keeps its place and never counts as a crash; a crash requeues until maxRuns
 * crashes, then Pending ('crash-limit'); Pending otherwise only for a blocked upgrade, a session that needs Brett, or
 * a stop mid-phase. Golden cases live in fixtures/build-pipeline-exit.json: `transition` replays the pure
 * nextStatusOnExit(), `sessions` replays the dispatcher's endOutcome() on build records.
 * queue-ask@1 (the queue action records who asked) replays fixtures/build-pipeline.json through queueAsk().
 *   node framework/spec/check-build-pipeline.mjs            compare the engine with the fixture
 *   node framework/spec/check-build-pipeline.mjs --write    regenerate the fixtures' `out` blocks from the engine
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const FIXTURE = join(HERE, 'fixtures/build-pipeline-exit.json');
const QUEUE_FIXTURE = join(HERE, 'fixtures/build-pipeline.json');
const WRITE = process.argv.includes('--write');

const BP = await import('../core/build-pipeline.mjs');
const { setUpgradePolicy } = await import('../core/model-switch.mjs');
const P = await import(join(ROOT, 'apps/console-web/plugins/build-orchestrator/pipeline-core.mjs')); // axf-plugin:build-orchestrator

let n = 0; let failed = 0;
const ok = (cond, what) => { n++; if (!cond) { failed++; console.error(`FAIL ${what}`); } };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const NOW = '2026-11-08T01:00:00.000Z';
const QUEUED_AT = '2026-11-08T00:00:00.000Z';

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'));
eq(fixture.$axf, 'build-pipeline-exit@1', 'fixture schema');
const maxRuns = fixture.maxRuns ?? BP.DEFAULT_MAX_RUNS;

// ---------------- the pure transition
const pick = (r) => ({ status: r.status, outcome: r.outcome, reason: r.reason, crashes: r.crashes, keepQueue: r.keepQueue });
for (const c of fixture.transition) {
  const got = pick(BP.nextStatusOnExit(c.in, c.maxRuns ?? maxRuns));
  if (WRITE) c.out = got; else eq(got, c.out, `transition: ${c.name}`);
  ok(BP.EXIT_REASONS.includes(got.reason), `transition: ${c.name}: reason ${got.reason} is in EXIT_REASONS`);
  ok(got.keepQueue === (got.status === 'queued'), `transition: ${c.name}: keepQueue follows the Queue`);
  ok(['landing', 'queued', 'pending'].includes(got.status), `transition: ${c.name}: never a status off the table (all done = landing, done-means-merged@1)`);
}
// a clean phase end is never a crash, whatever the run count; a crash always adds one
for (let runs = 1; runs <= 6; runs++) {
  eq(BP.nextStatusOnExit({ exit: 0, stepsLeft: 1, runs, crashes: 0, phaseDone: true }).status, 'queued', `phase-done on run ${runs} stays queued`);
  eq(BP.nextStatusOnExit({ exit: 0, stepsLeft: 1, runs, crashes: 2, phaseDone: true }).crashes, 2, `phase-done on run ${runs} adds no crash`);
}
eq([0, 1, 2].map((c) => BP.nextStatusOnExit({ exit: 1, stepsLeft: 1, runs: c + 1, crashes: c }).status), ['queued', 'queued', 'pending'], 'crash, crash, limit');
eq(BP.nextStatusOnExit({ exit: 0, stepsLeft: 1, phaseDone: true, upgradeBlocked: true, needsBrett: true }).reason, 'upgrade-blocked', 'a blocked upgrade is named before anything else');
eq(BP.nextStatusOnExit({ exit: 0, stepsLeft: 1, phaseDone: true, needsBrett: true }).reason, 'needs-brett', 'Brett before the phase end');
eq(BP.nextStatusOnExit({ exit: 7, stepsLeft: 1, phaseDone: true, upgradeBlocked: true }).reason, 'crash', 'a failed exit is a crash, whatever the phase says');
eq(BP.nextStatusOnExit(null).reason, 'all-done', 'no input: nothing left');
eq(BP.nextStatusOnExit({ exit: 1, stepsLeft: 1, runs: 9 }, 0).status, 'pending', 'a bad maxRuns falls back to the default (3)');
eq(BP.STATUS_AFTER.failed, 'pending', 'the crash limit sends a build to Pending, never off the table');
// the older outcome-only call still answers
eq(BP.outcomeOf({ exit: 0, stepsLeft: 2, runs: 1, phaseSwitch: true }), 'requeued', 'outcomeOf: phaseSwitch = phase done');
eq(BP.outcomeOf({ exit: 0, stepsLeft: 2, runs: 1 }), 'returned', 'outcomeOf: a stop');
eq(BP.outcomeOf({ exit: 1, stepsLeft: 2, runs: 3 }), 'failed', 'outcomeOf: the limit by runs');

// ---------------- the record
const run = { at: NOW, exit: 0, outcome: 'requeued', reason: 'phase-done', stepsLeft: 2, account: 'w-max', session: 'axf-x--a', phase: 'Schema' };
const p = BP.normPipeline({ queuedAt: QUEUED_AT, runs: 2, crashes: 1, phase: 'Schema', lastRun: run });
eq([p.phase, p.crashes, p.lastRun.reason, p.lastRun.phase], ['Schema', 1, 'phase-done', 'Schema'], 'normPipeline keeps phase, crashes, lastRun.reason and lastRun.phase');
eq(BP.normPipeline({ queuedAt: QUEUED_AT, crashes: -2, lastRun: { ...run, reason: 'nope' } }).lastRun.reason, '', 'an unknown reason reads as none');
eq(BP.normPipeline({ queuedAt: QUEUED_AT, crashes: -2 }).crashes, 0, 'a negative crash count reads as 0');
eq(BP.normPipeline({ phase: '', crashes: 0 }), null, 'the new fields at rest leave the record empty');
eq(BP.emptyPipeline().crashes, 0, 'emptyPipeline has crashes');
eq(BP.emptyPipeline().phase, '', 'emptyPipeline has phase');

// ---------------- tabs: a crash-limited build in Pending shows under Errors; a requeued one in the Queue
const steps = [{ id: 's1', done: false, skip: false, model: 'Opus' }];
eq(BP.tabOf({ status: 'pending', steps, pipeline: { runs: 3, lastRun: { ...run, outcome: 'failed', reason: 'crash-limit' } } }), 'errors', 'crash limit → Errors tab');
eq(BP.tabOf({ status: 'pending', steps, pipeline: { runs: 1, lastRun: { ...run, outcome: 'returned', reason: 'stopped' } } }), 'incomplete', 'a stop → Incomplete');
eq(BP.tabOf({ status: 'queued', steps, pipeline: { runs: 1, lastRun: run } }), 'queue', 'phase done → Queue');
eq(BP.tabOf({ status: 'queued', steps, pipeline: { runs: 2, lastRun: { ...run, outcome: 'failed' } } }), 'queue', 'Brett queued it again after the limit: Queue, not Errors');

// ---------------- the note lines
const b = { pipeline: { runs: 2 }, steps: [{ id: 's1', done: true, model: 'Fable' }, { id: 's2', done: false, model: 'Opus' }] };
ok(/finished phase Schema with 2 steps left: back in the Queue at its place, the next phase \(Opus\) starts by itself/.test(BP.outcomeLine(b, run)), `phase-done line: ${BP.outcomeLine(b, run)}`);
ok(/back in the Queue \(run 2\)/.test(BP.outcomeLine(b, { ...run, exit: 1, reason: 'crash' })), 'crash line');
ok(/needs Brett's approval/.test(BP.outcomeLine(b, { ...run, outcome: 'returned', reason: 'upgrade-blocked' })), 'blocked upgrade line');
ok(/needs Brett: back in Pending/.test(BP.outcomeLine(b, { ...run, outcome: 'returned', reason: 'needs-brett' })), 'needs-brett line');
ok(/stopped on its own .* back in Pending for Brett/.test(BP.outcomeLine(b, { ...run, outcome: 'returned', reason: 'stopped' })), 'stopped line');
ok(/crash limit reached, failed: back in Pending for Brett/.test(BP.outcomeLine(b, { ...run, exit: 1, outcome: 'failed', reason: 'crash-limit' })), 'crash-limit line');

// ---------------- the dispatcher's endOutcome on build records
const fullStep = (s, i) => ({ id: s.id ?? `s${i + 1}`, uid: `u-${s.id ?? i}`, text: `${s.id ?? i} work`, model: s.model, estimate: '10 min', done: !!s.done, doneAt: s.done ? (s.doneAt ?? NOW) : '', skip: false, files: [], checks: [], session: 'same', agent: false, why: '', phase: s.phase ?? '', group: '', note: '' });
// records as the store holds them: every pipeline field in shape (normPipeline), as setPipeline() writes it
const fullBuild = (c) => ({ id: 'x', title: 'x', createdAt: NOW, updatedAt: NOW, notes: [], approvals: [], upgradeRequests: [], deleted: false, hidden: false, ...c.build, steps: c.build.steps.map(fullStep), pipeline: BP.normPipeline({ queuedAt: QUEUED_AT, ...(c.build.pipeline ?? {}) }) });
for (const c of fixture.sessions) {
  setUpgradePolicy({ approvalRequired: c.policy === 'on', source: 'check-build-pipeline' });
  const r = P.endOutcome(fullBuild(c), { exit: c.exit, now: NOW, needsBrett: !!c.needsBrett }, P.normSettings({ maxRuns }));
  const got = { status: r.status, outcome: r.outcome, reason: r.reason, crashes: r.crashes, keepQueue: r.keepQueue, phase: r.run.phase, queuedAtKept: !('queuedAt' in r.patch) };
  if (WRITE) c.out = got; else eq(got, c.out, `session: ${c.name}`);
  eq([r.run.reason, r.run.outcome, r.patch.crashes, r.patch.session, r.patch.slot], [r.reason, r.outcome, r.crashes, '', ''], `session: ${c.name}: lastRun and the patch agree`);
  ok(r.note.length > 10 && (r.outcome === 'finished' ? r.patch.note === '' : r.patch.note === r.note), `session: ${c.name}: note on the record unless finished`);
}
setUpgradePolicy({ approvalRequired: false, source: 'check-build-pipeline' });
// a requeued build keeps its place: queueOrder by queuedAt is untouched by the end patch
const early = { id: 'early', status: 'queued', createdAt: NOW, pipeline: { queuedAt: QUEUED_AT } };
const later = { id: 'later', status: 'queued', createdAt: NOW, pipeline: { queuedAt: '2026-11-08T00:20:00.000Z' } };
const ended = P.endOutcome(fullBuild(fixture.sessions[0]), { exit: 0, now: NOW });
eq(BP.queueOrder([later, { ...early, pipeline: BP.normPipeline({ ...early.pipeline, ...ended.patch }) }]).map((x) => x.id), ['early', 'later'], 'the phase-done build is still first in the Queue');
// launchedPhase: the recorded name wins; without one, the phase holding a step ticked during the run
const lp = fullBuild(fixture.sessions[1]);
eq(P.launchedPhase(lp)?.name, 'Phase 1', 'launchedPhase by the recorded name');
eq(P.launchedPhase({ ...lp, pipeline: { ...lp.pipeline, phase: '' } })?.name, 'Phase 1', 'launchedPhase by the ticked step');
eq(P.launchedPhase({ ...lp, pipeline: { ...lp.pipeline, phase: '', launchedAt: '2026-11-08T02:00:00.000Z' } }), null, 'nothing ticked since the launch and no name: unknown');

// ------------------------------------------------------------------ fix-merge-failed: the status, its record, its moves
{
  const FM = BP.FIX_MERGE_FAILED;
  const rec = { at: NOW, mergeSha: 'a'.repeat(40), revertSha: 'b'.repeat(40), failed: ['lander tests', 'console health'], fixBuild: 'fix-one' };
  const fm = { id: 'one', status: FM, fixMergeFailure: rec, steps: [{ id: 's1', done: true }], branch: 'claude/one', pr: 7 };
  eq(FM, 'fix-merge-failed', 'the status name');
  ok(!BP.PROVEN_STATUSES.includes(FM) && !BP.LANDED_REST.includes(FM) && !BP.isLanded(fm), 'never proven, never landed');
  eq(BP.normFixMergeFailure({ ...rec, failed: [...rec.failed, 'lander tests', '', 5], extra: 1 }), { ...rec, failed: [...rec.failed, '5'] }, 'normFixMergeFailure keeps the five fields in shape');
  eq([BP.normFixMergeFailure(null), BP.normFixMergeFailure({ mergeSha: 'x' }), BP.normFixMergeFailure({ at: 'nope' })], [null, null, null], 'no record without a time');
  eq(BP.normFixMergeFailure({ at: NOW }), { at: NOW, mergeSha: '', revertSha: '', failed: [], fixBuild: '' }, 'empty fields read as empty');
  // projections: not built, not complete, in no table, never a Queue build
  eq([BP.tableOf(fm), BP.tabOf(fm), BP.storeStatusOf(fm)], ['', 'errors', 'failed'], 'no table, the Errors tab, row status failed');
  eq([BP.canQueue(fm), BP.canUnqueue(fm), BP.canHold(fm), BP.isHeld(fm), BP.isLive(fm), BP.canArchive(fm)], [false, false, false, false, false, true], 'not queueable, not live, may be archived');
  eq(BP.queueOrder([fm, { id: 'q', status: 'queued', createdAt: NOW, pipeline: { queuedAt: QUEUED_AT } }]).map((x) => x.id), ['q'], 'the Queue order never carries it');
  for (const name of ['pending', 'queue', 'building']) eq(BP.storeProjection([fm], name), [], `not in the ${name} projection`);
  const plan = BP.planFill({ slots: { free: 4, cap: 4 }, accounts: [{ name: 'a', models: ['Fable', 'Opus'], free: 4 }], queue: BP.queueOrder([fm]), pending: [] });
  ok(!JSON.stringify(plan.launches ?? plan).includes('"one"'), 'the planner launches nothing for it');
  // in: from landing (or a Pipeline 2.0 landing status, or landed), with the merge commit and its revert
  const landing = { ...fm, status: 'landing', fixMergeFailure: undefined };
  eq(BP.fixMergeMove(landing, fm).kind, 'enter', 'landing → fix-merge-failed');
  for (const from of BP.FIX_MERGE_FROM) ok(BP.fixMergeMove({ ...landing, status: from }, fm).ok, `${from} → fix-merge-failed`);
  for (const from of ['pending', 'queued', 'running', 'fixing', 'complete', 'building']) ok(!BP.fixMergeMove({ ...landing, status: from }, fm).ok, `${from} → fix-merge-failed is refused`);
  ok(!BP.fixMergeMove(landing, { ...fm, fixMergeFailure: undefined }).ok, 'refused without its record');
  ok(!BP.fixMergeMove(landing, { ...fm, fixMergeFailure: { ...rec, revertSha: '' } }).ok, 'refused without the revert');
  eq([BP.guardStatus(landing, FM).ok, BP.guardStatus({ ...landing, fixMergeFailure: rec }, FM).ok, BP.guardStatus({ ...landing, status: 'queued', fixMergeFailure: rec }, FM).ok], [false, true, false], 'guardStatus applies the same rule');
  // out: the Queue once the fix build landed; archived always; nothing else
  const fixOpen = { id: 'fix-one', status: 'running' }; const fixDone = { id: 'fix-one', status: 'landed' };
  eq(BP.fixMergeReturn(fm), 'queued', 'a builds@1 build returns to queued');
  eq(BP.fixMergeReturn({ ...fm, flow: 'pipeline-2' }), 'build-complete', 'a Pipeline 2.0 build returns to build-complete');
  eq([BP.fixBuildLanded(fm, [fixOpen]), BP.fixBuildLanded(fm, [fixDone]), BP.fixBuildLanded(fm, []), BP.fixBuildLanded({ ...fm, fixMergeFailure: { ...rec, fixBuild: '' } }, [fixDone])], [false, true, false, false], 'fixBuildLanded reads the fix build by id');
  ok(!BP.fixMergeMove(fm, { ...fm, status: 'queued' }, { builds: [fixOpen] }).ok, 'not back to the Queue while the fix build is open');
  ok(!BP.fixMergeMove({ ...fm, fixMergeFailure: { ...rec, fixBuild: '' } }, { ...fm, status: 'queued', fixMergeFailure: { ...rec, fixBuild: '' } }, { builds: [fixDone] }).ok, 'not back with no fix build recorded');
  eq(BP.fixMergeMove(fm, { ...fm, status: 'queued' }, { builds: [fixDone] }), { ok: true, why: '', kind: 'return', to: 'queued' }, 'back to the Queue once the fix build landed');
  eq(BP.fixMergeMove({ ...fm, flow: 'pipeline-2' }, { ...fm, flow: 'pipeline-2', status: 'queued' }, { builds: [fixDone] }).to, 'build-complete', 'queued asked of a Pipeline 2.0 build means build-complete');
  for (const to of ['landed', 'complete', 'built', 'landing', 'running', 'pending', 'fixing']) ok(!BP.fixMergeMove(fm, { ...fm, status: to }, { builds: [fixDone] }).ok, `fix-merge-failed → ${to} is refused`);
  eq([BP.fixMergeMove(fm, { ...fm, status: 'archived' }).kind, BP.fixMergeMove(fm, { ...fm, status: 'pending' }, { restore: true }).kind, BP.fixMergeMove(fm, fm).kind, BP.fixMergeMove(landing, { ...landing, status: 'landed' }).kind], ['park', 'restore', 'stay', 'none'], 'archive, restore, stay, and moves that do not touch it');
  // the store guard: evidence dropped on the way in, the whole write refused otherwise, queued translated for Pipeline 2.0
  const merged = { ...landing, mergedAt: NOW, landed: { pr: 7, sha: 'a'.repeat(40), mergedAt: NOW, ci: 'success' }, builtAt: NOW, notes: [] };
  const inn = BP.enforceFixMerge({ builds: [merged] }, { builds: [{ ...merged, status: FM, fixMergeFailure: rec }] }, { at: NOW, by: 'lander' });
  eq([inn.refused.length, inn.moved[0]?.kind, inn.store.builds[0].status, 'mergedAt' in inn.store.builds[0], 'landed' in inn.store.builds[0], inn.store.builds[0].builtAt], [0, 'enter', FM, false, false, ''], 'in: the merge evidence is dropped');
  const bad = BP.enforceFixMerge({ builds: [fm, fixOpen] }, { builds: [{ ...fm, status: 'queued', title: 'changed' }, fixOpen] }, { at: NOW, by: 'dispatcher' });
  eq([bad.refused.length, bad.store.builds[0].status, bad.store.builds[0].title, /fix-one has not landed/.test(bad.store.builds[0].notes[0].text)], [1, FM, undefined, true], 'out too early: the record stays as it was, with one note');
  const back = BP.enforceFixMerge({ builds: [{ ...fm, flow: 'pipeline-2' }, fixOpen] }, { builds: [{ ...fm, flow: 'pipeline-2', status: 'queued' }, fixDone] }, { at: NOW, by: 'dispatcher' });
  eq([back.refused.length, back.store.builds[0].status, back.store.builds[0].fixMergeFailure.fixBuild], [0, 'build-complete', 'fix-one'], 'out: a Pipeline 2.0 build lands on build-complete, the record stays');
  const same = { builds: [{ id: 'other', status: 'queued' }] };
  ok(BP.enforceFixMerge(same, same).store === same, 'a write that does not touch the status is returned as it came');
  // landed-no-downgrade@1: a recorded revert is no downgrade; without one a landed build stays landed
  const wasLanded = { ...merged, status: 'landed' };
  eq(BP.landedMove(wasLanded, { ...wasLanded, status: FM, fixMergeFailure: rec }).kind, 'reverted', 'landed → fix-merge-failed with a recorded revert');
  ok(!BP.landedMove(wasLanded, { ...wasLanded, status: FM }).ok, 'landed → fix-merge-failed without a record is a downgrade');
  ok(!BP.landedMove(wasLanded, { ...wasLanded, status: FM, fixMergeFailure: { ...rec, at: '2026-11-07T00:00:00.000Z' } }).ok, 'a revert older than the landing does not reopen it');
  const open = { ...wasLanded, status: FM, fixMergeFailure: rec, updatedAt: NOW };
  eq(BP.landedWins({ builds: [wasLanded] }, { builds: [open] }, { builds: [open] }).kept, [], 'a merge of copies keeps the reverted copy over the landed one');
}

// ------------------------------------------------------------------ queue-ask@1: the queue action records who asked
{
  const qf = JSON.parse(readFileSync(QUEUE_FIXTURE, 'utf8'));
  eq(qf.$axf, 'build-pipeline-queue@1', 'queue fixture schema');
  const at = Date.parse(qf.now);
  for (const [who, kind] of Object.entries(qf.actors)) eq(BP.actorKind(who), kind, `actorKind(${JSON.stringify(who)})`);
  const seen = new Set();
  for (const c of qf.cases) {
    const build = { id: c.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase(), status: 'pending', deleted: false, hidden: false, steps: [{ id: 's1', done: false }], ...c.build };
    const r = BP.queueAsk(build, c.ask, { now: at });
    const got = { ok: r.ok, code: r.code, kind: r.kind, patch: r.patch, ordered: BP.brettOrdered(build), filer: BP.filedBy(build).kind };
    if (WRITE) c.out = got; else eq(got, c.out, `queue: ${c.name}`);
    seen.add(r.code);
    if (r.ok) {
      ok(r.patch.queuedBy && r.patch.queuedSaid && r.patch.queuedAt, `queue: ${c.name}: an accepted ask stores queuedBy, queuedSaid and queuedAt`);
      const rec = BP.normPipeline({ ...BP.emptyPipeline(), ...r.patch });
      eq([rec.queuedBy, rec.queuedSaid, rec.queuedAt], [r.patch.queuedBy, r.patch.queuedSaid, r.patch.queuedAt], `queue: ${c.name}: the record keeps all three`);
      ok(r.note.startsWith(`Queued by ${r.patch.queuedBy}: "`), `queue: ${c.name}: the history line names who asked and the words`);
      if (r.kind === 'auto') ok(BP.brettOrdered(build) && r.patch.queuedSaid === build.origin.said.trim(), `queue: ${c.name}: the switch only queues a build Brett ordered, under his order`);
    } else {
      ok(BP.QUEUE_REFUSALS.includes(r.code) && r.why.length > 20 && r.why.includes(build.id) && r.patch === null, `queue: ${c.name}: a refusal has a code, a reason naming the build and no patch`);
    }
    if (c.why) ok(new RegExp(c.why).test(r.why), `queue: ${c.name}: reason "${r.why}" matches /${c.why}/`);
  }
  for (const code of BP.QUEUE_REFUSALS) ok(seen.has(code), `queue: the fixture covers the refusal ${code}`);
  ok(seen.has(''), 'queue: the fixture covers an accepted ask');
  // a build filed by the watchdog, the lander or a session never queues itself, whoever of the three asks and whatever words it brings
  for (const filer of ['watchdog', 'lander', 'axf-some-build--agent']) for (const by of ['watchdog', 'auto-lander', 'axf-other--agent', BP.AUTO_QUEUE_BY]) {
    const r = BP.queueAsk({ id: 'self', status: 'pending', origin: { said: '', by: filer, brief: 'x' } }, { by, said: 'Queue it.' }, { now: at });
    ok(!r.ok && ['self-queue', 'not-ordered'].includes(r.code), `queue: filed by ${filer}, asked by ${by}: refused (${r.code})`);
  }
  // the switch: autoQueueable is queueAsk under the switch's name
  const his = { id: 'his', status: 'pending', origin: { said: 'Build the thing.', verbatim: true, by: 'axf-session' } };
  eq([BP.autoQueueable(his), BP.autoQueueable({ ...his, origin: { ...his.origin, verbatim: false } }).ok, BP.autoQueueable({ ...his, origin: { ...his.origin, by: 'lander' } }).ok, BP.autoQueueable({ ...his, origin: undefined }).ok, BP.autoQueueable({ ...his, filedBy: 'watchdog' }).ok], [{ ok: true, why: '' }, false, false, false, false], 'autoQueueable: only a build Brett ordered');
  eq(BP.queueAsk(his, { by: BP.AUTO_QUEUE_BY, said: 'made up' }, { now: at }).patch.queuedSaid, 'Build the thing.', 'the switch never stores words of its own');
  // the record: queuedSaid is optional, lives only while queued, and old records read as before
  eq('queuedSaid' in BP.emptyPipeline(), false, 'emptyPipeline is unchanged (queuedSaid is optional)');
  eq('queuedSaid' in BP.normPipeline({ queuedAt: QUEUED_AT, queuedBy: 'console' }), false, 'a record queued before the rule carries no queuedSaid');
  eq(BP.normPipeline({ queuedAt: '', queuedBy: '', queuedSaid: 'Queue it.', runs: 1 }).queuedSaid, undefined, 'back in Pending: the words leave with queuedAt');
  eq(BP.normPipeline({ queuedAt: '', queuedSaid: 'Queue it.' }), null, 'words alone are no record');
  eq(BP.normPipeline({ queuedAt: QUEUED_AT, queuedSaid: '  Queue it.  ' }).queuedSaid, 'Queue it.', 'the words are kept trimmed');
  eq(BP.queueAsk(his, { by: 'brett', said: 'Go.', at: 'nope' }, { now: at }).patch.queuedAt, qf.now, 'a bad time falls back to now');
  if (WRITE) { writeFileSync(QUEUE_FIXTURE, `${JSON.stringify(qf, null, 2)}\n`); console.log(`build-pipeline: queue fixture written (${qf.cases.length} cases)`); }
}

if (WRITE) { writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 2)}\n`); console.log(`build-pipeline: fixture written (${fixture.transition.length} transition + ${fixture.sessions.length} session cases)`); }
if (failed) { console.error(`build-pipeline: ${failed}/${n} checks failed`); process.exit(1); }
console.log(`build-pipeline: ${n}/${n} checks passed`);
