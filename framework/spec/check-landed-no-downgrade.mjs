#!/usr/bin/env node
/* axf-check@1 {"id":"landed-no-downgrade","command":"node framework/spec/check-landed-no-downgrade.mjs","applies":["framework/core/build-pipeline.mjs","framework/core/pipeline-status.mjs","framework/core/build-origin.mjs","framework/cli/builds-live.mjs","framework/cli/builds-reconcile.mjs","framework/cli/builds-store.mjs","framework/plan/builds-store-core.mjs","framework/spec/check-landed-no-downgrade.mjs"],"rules":[{"text":"A build at rest in landed or complete is never taken back to an open status: stale step exits are dropped, a Builds live sync keeps landed whatever the timestamps, and the reconciler changes no status, PR, merge time or step.","pattern":"framework/core/build-pipeline.mjs"},{"text":"Only an explicit restore, or an addendum that adds steps, reopens a landed build.","pattern":"framework/cli/builds-store.mjs"},{"text":"A refused write is journalled with the writer name and leaves one note on the build.","pattern":"framework/plan/builds-store-core.mjs"}],"generates":[]} */
/**
 * landed-no-downgrade@1 (build watchdog-keep-landed; Brett, Nov 28 2026: "landed builds keep flipping back to building"):
 * a build at rest in landed / complete is never taken back to an open status. The pure rules
 * (framework/core/build-pipeline.mjs: landedMove, enforceLanded, landedWins) and the real writers on a scratch store:
 *
 *   1. a stale step-exit record after the landing            dropped; the build and its step stay as they were
 *   2. a Builds live sync with an OLDER non-landed copy      the build stays landed
 *   3. a Builds live sync with a NEWER non-landed copy       landed wins whatever the timestamps say, both directions
 *   4. a reconciler pass on a landed build                   no status, PR or merge time is changed, no step is reset
 *   5. an explicit restore (builds-store.mjs restore)        still reopens the build, and a later sync does not undo it
 *   6. a new addendum that adds steps                        still reopens the build; steps alone or words alone do not
 * A refused write is journalled with the writer's name and leaves one note on the build.
 *
 *   node framework/spec/check-landed-no-downgrade.mjs
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const T = mkdtempSync(join(tmpdir(), 'axf-landed-no-downgrade-'));
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(T, 'store.json'), AXF_BUILD_PROFILE: 'all', AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: 'off',
  AXF_DATA_DIR: 'off', AXF_CONSOLE_ROOT: 'off', AXF_SHIPPED: 'off', AXF_RECONCILE_IDLE: 'off', AXF_RECONCILE_REQUEUE: 'off', AXF_ACTOR: 'check-landed',
});
const BP = await import('../core/build-pipeline.mjs');
const P2 = await import('../core/pipeline-status.mjs');
const core = await import('../plan/builds-store-core.mjs');
const { addAddendum } = await import('../core/build-origin.mjs');
const BS = await import('../cli/builds-store.mjs');
const L = await import('../cli/builds-live.mjs');
const R = await import('../cli/builds-reconcile.mjs');

let pass = 0; let fail = 0;
const check = (ok, what) => { if (ok) pass += 1; else { fail += 1; console.log(`✗ ${what}`); } return !!ok; };
const quiet = (fn) => { const w = process.stderr.write; process.stderr.write = () => true; try { return fn(); } finally { process.stderr.write = w; } };
const STORE_REL = '_claude/builds/store.json';
const SHA = 'a'.repeat(40);
const PR = 77;
const T0 = '2026-11-28T20:00:00.000Z';   // the builds start
const T1 = '2026-11-28T22:55:13.000Z';   // they land
const later = (min) => new Date(Date.parse(T1) + min * 60e3).toISOString();
const clone = (o) => JSON.parse(JSON.stringify(o));
const get = (id) => BS.readBuild(id);
const storeText = () => readFileSync(process.env.AXF_BUILDS_STORE, 'utf8');
const journalLines = () => readdirSync(T).filter((d) => d.endsWith('.journal')).flatMap((d) => readdirSync(join(T, d)).flatMap((f) => readFileSync(join(T, d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))));
const evidence = (extra = {}) => ({ pr: PR, sha: SHA, mergedAt: T1, ci: 'success', ciAt: T1, ...extra });
const step = (id, extra = {}) => ({ id, text: `Step ${id}`, model: 'Opus', estimate: '5 min', ...extra });
const landedFacts = (b) => b && { status: b.status, pr: b.pr, mergedAt: b.mergedAt, sha: b.landed?.sha, landedPr: b.landed?.pr };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------------ the pure rules
{
  const landed = { id: 'x', status: 'landed', mergedAt: T1, steps: [step('s1', { uid: 'u1', done: true })] };
  for (const to of ['building', 'queued', 'built', 'pending', 'running', 'landing', 'fixing', 'failed', 'build-complete', '']) {
    check(BP.landedMove(landed, { ...landed, status: to }).ok === false, `landed → ${to || '(none)'} is refused`);
    check(BP.landedMove({ ...landed, status: 'complete' }, { ...landed, status: to }).ok === false, `complete → ${to || '(none)'} is refused`);
  }
  for (const to of ['landed', 'complete', 'archived']) check(BP.landedMove(landed, { ...landed, status: to }).ok, `landed → ${to} is not a downgrade`);
  check(BP.landedMove({ ...landed, status: 'building' }, { ...landed, status: 'pending' }).kind === 'open', 'a build that is not landed is not this rule\'s business');
  check(BP.landedMove(landed, { ...landed, status: 'pending' }, { restore: true }).kind === 'restore', 'an explicit restore may reopen');
  const more = { ...landed, status: 'running', steps: [...landed.steps, step('s2', { uid: 'u2' })] };
  check(!BP.landedMove(landed, more).ok, 'new steps without an addendum do not reopen');
  check(!BP.landedMove(landed, { ...landed, status: 'running', origin: { addenda: [{ said: 'more', at: later(5) }] } }).ok, 'an addendum without new steps does not reopen');
  check(BP.landedMove(landed, { ...more, origin: { addenda: [{ said: 'more', at: later(5) }] } }).kind === 'addendum', 'a new addendum that adds steps reopens');
  check(!BP.landedMove({ ...landed, origin: { addenda: [{ said: 'old', at: T0 }] } }, { ...more, origin: { addenda: [{ said: 'old', at: T0 }] } }).ok, 'an addendum from before the landing does not reopen');
  const g = BP.enforceLanded({ builds: [landed] }, { builds: [{ ...landed, status: 'building', title: 'stale' }] }, { by: 'stale-writer', action: 'step-exit', at: later(1) });
  check(g.refused.length === 1 && g.refused[0].by === 'stale-writer' && g.store.builds[0].status === 'landed' && g.store.builds[0].title === undefined, 'enforceLanded: the refused write keeps nothing');
  check(/stale-writer \(step-exit\)/.test(g.store.builds[0].notes.at(-1).text), 'enforceLanded: the note names the writer');
  const again = BP.enforceLanded(g.store, { builds: [{ ...g.store.builds[0], status: 'building' }] }, { by: 'stale-writer', action: 'step-exit', at: later(2) });
  check(again.store.builds[0].notes.length === 1, 'enforceLanded: the same refusal is one note, however often it comes');
}

// ------------------------------------------------------------------ the scratch store: four builds
const walk = (rec, path, kind) => { for (const to of path) { const t = P2.transition(rec, to, { kind, by: 'test', why: 'seed', at: T0 }); if (!t.ok) throw new Error(`${kind} → ${to}: ${t.why}`); rec = t.rec; } return rec; };
function p2Build(id) {
  const steps = ['s1', 's2'].map((sid) => {
    const s = walk(step(sid, { files: [`x/${sid}`] }), ['pending', 'pulling-main', 'ready', 'sending', 'building'], 'step');
    return sid === 's1' ? walk(s, ['completed'], 'step') : s;   // s2: its exit never arrived (the lock-jam case)
  });
  return walk({ id, title: id, flow: P2.FLOW, steps, createdAt: T0, updatedAt: T0 }, ['pending', 'splitting', 'split', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building'], 'build');
}
BS.withStore((s) => {
  for (const id of ['p2-landed', 'p2-open']) s.builds.push(core.normBuild(p2Build(id)));
  for (const id of ['legacy-landed', 'legacy-complete', 'legacy-open', 'legacy-restore', 'legacy-addendum']) s.builds.push(core.normBuild({ id, title: id, status: 'running', branch: `claude/${id}`, createdAt: T0, updatedAt: T0, steps: [step('s1', { done: true, doneAt: T0 }), step('s2')] }));
  return s;
}, { by: 'test', action: 'seed' });
const STALE = storeText();   // what a writer that never heard of the landing still holds
const landRefused = quiet(() => BS.withStore((s) => {
  for (const b of s.builds) {
    if (b.id.endsWith('-open')) continue;
    if (b.flow === P2.FLOW) Object.assign(b, P2.transition(b, 'landed', { at: T1, by: 'lander', why: `merged as PR #${PR}` }).rec);
    else { b.status = b.id === 'legacy-complete' ? 'complete' : 'landed'; for (const st of b.steps) { st.done = true; st.doneAt = T1; } b.builtAt = T1; }
    Object.assign(b, { pr: String(PR), mergedAt: T1, updatedAt: T1, landed: evidence(b.id === 'legacy-complete' ? { verifiedAt: T1, verifyHow: 'check' } : {}) });
  }
  return s;
}, { by: 'lander', action: 'landed' })).refused;
check(landRefused.length === 0, `the landing itself is not refused: ${JSON.stringify(landRefused)}`);
const AT_REST = ['p2-landed', 'legacy-landed', 'legacy-complete'];
const facts0 = Object.fromEntries(AT_REST.map((id) => [id, landedFacts(get(id))]));
check(get('p2-landed').status === 'landed' && get('legacy-landed').status === 'landed' && get('legacy-complete').status === 'complete', 'three builds are at rest: landed (Pipeline 2.0), landed, complete');
check(get('p2-landed').steps.find((s) => s.id === 's2').status === 'building', 'the Pipeline 2.0 build landed with step s2 still building');
const LANDED = storeText();
const stillAtRest = (after) => { for (const id of AT_REST) check(same(landedFacts(get(id)), facts0[id]), `after ${after}: ${id} is still ${facts0[id].status} with PR ${PR} and its merge commit (${JSON.stringify(landedFacts(get(id)))})`); };

// ------------------------------------------------------------------ 1. a stale step-exit record after the landing
{
  // (a) the step's own exit, through the status contract (what pipeline2 step-exit does): s2 → failed, then → completed
  for (const [to, by] of [['failed', 'orchestrator'], ['completed', 'headless']]) {
    const r = quiet(() => { try { return BS.setFlowStatus('p2-landed', to, { step: 's2', by, why: 'session exit' }); } catch (e) { return { threw: e.message }; } });
    check(get('p2-landed').steps.find((s) => s.id === 's2').status === 'building', `a stale step exit (s2 → ${to}) on a landed build is dropped: the step stays as it was (${JSON.stringify(r?.threw ?? r?.step?.status)})`);
  }
  check(journalLines().some((e) => /dropped a stale step-exit by headless on landed p2-landed\/s2/.test(e.note || '')), 'the dropped step-exit is journalled with the writer\'s name');
  stillAtRest('a stale step-exit through the status contract');
  // (b) the writer's whole stale copy: the build back at building, the step completed, later stamps
  const r = quiet(() => BS.withStore((s) => {
    const i = s.builds.findIndex((b) => b.id === 'p2-landed');
    const old = JSON.parse(STALE).builds.find((b) => b.id === 'p2-landed');
    s.builds[i] = { ...old, updatedAt: later(10), statusAt: later(10), steps: old.steps.map((st) => (st.id === 's2' ? { ...st, status: 'completed', done: true, statusAt: later(10) } : st)) };
    return s;
  }, { by: 'stale-session', action: 'orchestrator:step' }));
  check(r.landedRefused.some((x) => x.id === 'p2-landed' && x.from === 'landed' && x.to === 'building' && x.by === 'stale-session'), 'a stale copy that says building is refused, and the answer names the writer');
  check(get('p2-landed').notes.some((n) => /refused landed → building by stale-session \(orchestrator:step\)/.test(n.text)), 'the build has one note saying who was refused');
  check(journalLines().some((e) => e.by === 'stale-session' && /refused p2-landed landed → building by stale-session/.test(e.note || '')), 'the refusal is journalled with the writer\'s name');
  // (c) the same on the old flow: a crash exit puts the build back in the queue and takes a tick back
  for (const [id, to] of [['legacy-landed', 'queued'], ['legacy-landed', 'pending'], ['legacy-landed', 'running'], ['legacy-landed', 'built'], ['legacy-complete', 'building'], ['legacy-complete', 'built'], ['legacy-complete', 'landing']]) {
    quiet(() => BS.withStore((s) => { const b = core.findBuild(s, id); b.status = to; b.steps[1].done = false; b.updatedAt = later(11); return s; }, { by: 'claude-headless', action: 'run-end' }));
    check(get(id).status === facts0[id].status && get(id).steps[1].done === true, `${id} → ${to} by a late exit record is refused`);
  }
  // a tick taken back on a build that stays landed is the same stale record
  const d = quiet(() => BS.withStore((s) => { const b = core.findBuild(s, 'legacy-landed'); b.steps[1].done = false; b.updatedAt = later(12); return s; }, { by: 'claude-headless', action: 'orchestrator:step' }));
  check(d.landedDropped.length === 1 && get('legacy-landed').steps[1].done === true, 'a tick taken back on a landed build is dropped');
  // the run record of the exit itself (bookkeeping) is still written
  L.recordRunEnd('legacy-landed', { exit: 0, kind: 'phase-done', session: 'axf-legacy-landed--s2' });
  check(get('legacy-landed').pipeline?.runEnd?.session === 'axf-legacy-landed--s2', 'the run record of a late exit is still kept on the landed build');
  stillAtRest('every stale step-exit record');
}

// ------------------------------------------------------------------ 2. Builds live sync, an OLDER non-landed copy
{
  quiet(() => L.pullFrom({ [STORE_REL]: STALE }));
  stillAtRest('a Builds live sync with an older non-landed copy');
}

// ------------------------------------------------------------------ 3. Builds live sync, a NEWER non-landed copy
const newerStale = () => {
  const s = JSON.parse(STALE); const future = new Date(Date.now() + 3600e3).toISOString();
  s.rev += 500; s.updatedAt = future;
  for (const b of s.builds) if (AT_REST.includes(b.id)) {
    Object.assign(b, { updatedAt: future, rev: (b.rev ?? 1) + 500, notes: [...(b.notes ?? []), { text: 'a stale writer: still open', at: future }] });
    if (b.statusAt) { b.statusAt = future; b.statusLog[b.statusLog.length - 1] = { ...b.statusLog.at(-1), at: future }; }
  }
  return s;
};
{
  const stale = newerStale();
  const text = `${JSON.stringify(stale, null, 1)}\n`;
  quiet(() => L.pullFrom({ [STORE_REL]: text }));
  stillAtRest('a Builds live sync with a newer non-landed copy');
  check(get('p2-landed').notes.some((n) => n.text === 'a stale writer: still open'), 'the stale copy\'s note is kept, its status is not');
  check(!get('p2-landed').notes.some((n) => /^Store: refused/.test(n.text) && /builds-live/.test(n.text)), 'the sync itself lets landed win: the store guard had nothing to refuse');
  quiet(() => L.pullFrom({ [STORE_REL]: text }));
  stillAtRest('the same sync again');
  // the merge alone, both directions (what the publish to main and the pull from main each run)
  const local = BS.readStoreNow();
  const toMain = L.mergeLanded(stale, local);             // main holds the newer open copy, this checkout the landed one
  check(AT_REST.every((id) => toMain.store.builds.find((b) => b.id === id).status === facts0[id].status) && AT_REST.every((id) => toMain.taken.includes(id)), 'publish direction: the landed copy goes to main although main\'s copy is newer');
  const fromMain = L.mergeLanded(local, stale);           // the other way round
  check(AT_REST.every((id) => fromMain.store.builds.find((b) => b.id === id).status === facts0[id].status), 'pull direction: main\'s newer open copy does not take the build back');
  const m = toMain.store.builds.find((b) => b.id === 'legacy-landed'); const o = stale.builds.find((b) => b.id === 'legacy-landed');
  check(m.updatedAt >= o.updatedAt && m.rev > o.rev, 'the landed copy that won is the newest by stamp and rev, so a plain newer-wins merge elsewhere agrees');
  // an open build is merged as before: newer wins
  const openNewer = clone(local); const ob = openNewer.builds.find((b) => b.id === 'legacy-open'); ob.status = 'pending'; ob.updatedAt = later(600);
  check(L.mergeLanded(local, openNewer).store.builds.find((b) => b.id === 'legacy-open').status === 'pending', 'a build that never landed still merges newer-wins');
  // an archived or deleted newer copy is not undone
  const arch = clone(local); Object.assign(arch.builds.find((b) => b.id === 'legacy-landed'), { status: 'archived', updatedAt: later(600) });
  check(L.mergeLanded(local, arch).store.builds.find((b) => b.id === 'legacy-landed').status === 'archived', 'archiving a landed build on another copy is not a downgrade');
}

// ------------------------------------------------------------------ 4. the reconciler on a landed build
{
  const before = Object.fromEntries(AT_REST.map((id) => [id, get(id)]));
  for (const status of ['running', 'building', 'pending', 'queued']) {
    quiet(() => R.applyPlan({ changes: AT_REST.map((id) => ({ id, set: { status }, steps: [], stepNotes: {}, why: [`would set it ${status}`] })), stepResets: [], stepBranches: new Map() }));
    stillAtRest(`a reconciler pass that would set them ${status}`);
  }
  // another PR found on the branch: the build keeps the PR it landed with and its merge time
  quiet(() => R.applyPlan({ changes: AT_REST.map((id) => ({ id, set: { pr: '#950', mergedAt: '' }, steps: [], stepNotes: {}, why: ['PR #950 open'] })), stepResets: [], stepBranches: new Map() }));
  stillAtRest('a reconciler pass that found another PR on the branch');
  // a step branch left on the remote, and a step claim whose session is gone
  quiet(() => R.applyPlan({
    changes: [{ id: 'legacy-complete', set: {}, steps: [], stepNotes: {}, why: ['checked'] }],
    stepResets: [{ id: 'p2-landed', step: 's2', runId: 'run-1', why: 's2: step session run-1 is not alive: back to ready' }],
    stepBranches: new Map([['legacy-complete', [{ step: 's2', branch: 'claude/legacy-complete--s2' }]]]),
  }));
  stillAtRest('a reconciler pass with a leftover step branch and a dead step claim');
  check(get('p2-landed').steps.find((s) => s.id === 's2').status === 'building', 'the reconciler resets no step of a landed build');
  check(AT_REST.every((id) => !get(id).notes.slice(before[id].notes.length).some((n) => /^Store: refused/.test(n.text))), 'the reconciler no longer asks for the downgrade: the store guard had nothing to refuse');
  check(get('legacy-complete').notes.every((n) => !/not merged back yet/.test(n.text)), 'no "not merged back yet" note on a build that is at rest');
  // what it is still for on a landed build: a blank field is filled
  quiet(() => BS.withStore((s) => { core.findBuild(s, 'legacy-landed').branch = ''; return s; }, { by: 'test', action: 'seed' }));
  quiet(() => R.applyPlan({ changes: [{ id: 'legacy-landed', set: { branch: 'claude/legacy-landed' }, steps: [], stepNotes: {}, why: ['branch found'] }], stepResets: [], stepBranches: new Map() }));
  check(get('legacy-landed').branch === 'claude/legacy-landed', 'the reconciler still fills a blank field of a landed build');
  // and an open build is reconciled as before
  quiet(() => R.applyPlan({ changes: [{ id: 'legacy-open', set: { status: 'pending' }, steps: [], stepNotes: {}, why: ['idle'] }], stepResets: [], stepBranches: new Map() }));
  check(get('legacy-open').status === 'pending', 'an open build is still reconciled');
  // link (builds-live.mjs link): a blank merge time never unlands a build
  quiet(() => L.linkBuild('legacy-landed', { mergedAt: '' }));
  stillAtRest('a link with a blank merge time');
}

// ------------------------------------------------------------------ 5. an explicit restore still works
{
  const h = BS.journalOf('legacy-restore');
  const open = h.find((x) => x.after?.status === 'running');
  check(!!open && get('legacy-restore').status === 'landed', 'the journal has the revision from before the landing');
  quiet(() => BS.restoreBuild('legacy-restore', open.rev, 'brett'));
  const b = get('legacy-restore');
  check(b.status === 'running', `restore <id> <rev> reopens a landed build (it is ${b.status})`);
  check(b.notes.some((n) => n.text.startsWith(BP.RESTORE_NOTE) && /by brett/.test(n.text)), 'the restore leaves a note saying who reopened it');
  // main still holds the landed copy: the next sync does not undo the restore
  quiet(() => L.pullFrom({ [STORE_REL]: LANDED }));
  check(get('legacy-restore').status === 'running', 'a sync with a copy that is still landed does not undo an explicit restore');
  const lateLanded = JSON.parse(LANDED); Object.assign(lateLanded.builds.find((x) => x.id === 'legacy-restore'), { updatedAt: new Date(Date.now() + 3600e3).toISOString(), rev: 900 });
  check(L.mergeLanded(BS.readStoreNow(), lateLanded).store.builds.find((x) => x.id === 'legacy-restore').status === 'landed', 'a landed copy that is newer than the restore wins as before (newer wins)');
  // a restore of a Pipeline 2.0 build back to an earlier landed revision is fine too
  const lh = BS.journalOf('p2-landed').filter((x) => x.after?.status === 'landed');
  quiet(() => BS.restoreBuild('p2-landed', lh[0].rev, 'brett'));
  check(get('p2-landed').status === 'landed', 'restoring a landed build to a landed revision keeps it landed');
}

// ------------------------------------------------------------------ 6. an addendum with new steps still reopens
{
  const id = 'legacy-addendum';
  quiet(() => BS.withStore((s) => { const b = core.findBuild(s, id); b.steps.push(step('s3')); b.status = 'running'; b.updatedAt = later(20); return s; }, { by: 'orchestrator', action: 'orchestrator:add-step' }));
  check(get(id).status === 'landed' && get(id).steps.length === 2, 'new steps without an addendum do not reopen a landed build');
  quiet(() => BS.withStore((s) => { const b = core.findBuild(s, id); b.origin = addAddendum(b.origin, { said: 'Also make it blue.', source: 'voice', by: 'Brett' }); b.status = 'running'; b.updatedAt = new Date().toISOString(); return s; }, { by: 'orchestrator', action: 'origin:addendum' }));
  check(get(id).status === 'landed', 'an addendum that adds no step does not reopen a landed build');
  // the addendum, then its steps in a later write (the order the orchestrator works in)
  quiet(() => BS.withStore((s) => { const b = core.findBuild(s, id); b.origin = addAddendum(b.origin, { said: 'Also make it blue.', source: 'voice', by: 'Brett' }); b.updatedAt = new Date().toISOString(); return s; }, { by: 'orchestrator', action: 'origin:addendum' }));
  check(get(id).status === 'landed' && get(id).origin?.addenda?.length === 1, 'the addendum is recorded on the landed build');
  const r = quiet(() => BS.withStore((s) => { const b = core.findBuild(s, id); b.steps.push(step('s3', { text: 'Make it blue' })); b.status = 'running'; b.builtAt = ''; b.updatedAt = new Date().toISOString(); return s; }, { by: 'orchestrator', action: 'orchestrator:add-step' }));
  const b = get(id);
  check(b.status === 'running' && b.steps.length === 3 && !b.steps[2].done && r.landedRefused.length === 0, `a new addendum that adds steps reopens the build (it is ${b.status}, ${b.steps.length} steps)`);
  // main still holds the landed copy without the addendum: the sync keeps the reopened build
  quiet(() => L.pullFrom({ [STORE_REL]: LANDED }));
  check(get(id).status === 'running' && get(id).steps.length === 3, 'a sync with a copy that is still landed does not undo the addendum');
  // both in one write
  const one = clone(get('legacy-landed'));
  const g = BP.enforceLanded({ builds: [one] }, { builds: [{ ...one, status: 'running', origin: addAddendum(one.origin, { said: 'And a second thing.' }), steps: [...one.steps, step('s9', { uid: 'new-uid' })] }] }, { by: 'orchestrator' });
  check(g.refused.length === 0 && g.store.builds[0].status === 'running', 'the addendum and its steps in one write reopen it too');
}

// ------------------------------------------------------------------ what a landed build may still do
{
  const r = quiet(() => BS.withStore((s) => { const b = core.findBuild(s, 'legacy-landed'); b.status = 'complete'; b.landed = { ...b.landed, verifiedAt: later(30), verifyHow: 'check' }; b.updatedAt = later(30); return s; }, { by: 'verify', action: 'verify' }));
  check(get('legacy-landed').status === 'complete' && r.landedRefused.length === 0, 'landed → complete (the verify) is not a downgrade');
  quiet(() => BS.withStore((s) => { const b = core.findBuild(s, 'legacy-complete'); b.status = 'archived'; b.updatedAt = later(31); return s; }, { by: 'brett', action: 'orchestrator:archive' }));
  check(get('legacy-complete').status === 'archived', 'a landed build can still be archived');
  quiet(() => BS.withStore((s) => { const b = core.findBuild(s, 'p2-open'); Object.assign(b, P2.transition(b, 'failed', { by: 'watchdog', why: 'stuck' }).rec); return s; }, { by: 'watchdog', action: 'watchdog-heal' }));
  check(get('p2-open').status === 'failed', 'a build that never landed moves as before');
  check(core.validateStore(BS.loadStore()).ok, 'the store is a valid builds@1 after all of it');
}

rmSync(T, { recursive: true, force: true });
if (fail) { console.error(`✗ landed-no-downgrade: ${fail} failed, ${pass} passed`); process.exit(1); }
console.log(`✓ landed-no-downgrade: ${pass} checks`);
