#!/usr/bin/env node
/**
 * build-hold@1 (build-hold.mjs, orchestrator.mjs hold-state / hold / release / retry): one true source for the hold.
 * On a scratch store (no git, no tmux):
 *   - the helper alone: the one field decides, legacy marks never do, a fold carries them over, a clear removes all;
 *   - the B-0003 case (Dec 4-5 2026): a build stopped while Building. The old release read said "not on hold" while
 *     retry said "on hold: release it first". Planted here; retry and release now agree, release clears it, and
 *     retry is no longer refused for a hold;
 *   - a leftover legacy mark (a hold written somewhere other than the one field): folded into the one field on read
 *     (journalled), retry and release agree on it, release clears every mark;
 *   - the store's guard still stands: a started build is not released while another build has the active place.
 *   node apps/console-web/plugins/build-orchestrator/build-hold.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'axf-build-hold-'));
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off',
  AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off', AXF_P2_LANDER: 'off', AXF_PIPELINE_LOCKED: '1', AXF_ACTOR: 'Brett',
});
delete process.env.AXF_ORCH_FILE;
const BS = await import('../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../../framework/core/pipeline-status.mjs');
const BP = await import('../../../../framework/core/build-pipeline.mjs');
const BH = await import('./build-hold.mjs');
const O = await import('./orchestrator.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);
const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
const refused = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
/** The orchestrator CLI as a session, the console server or MCP runs it. → { ok, error?, … } */
const cli = (...args) => {
  const r = spawnSync(process.execPath, [join(HERE, 'orchestrator.mjs'), ...args, '--json'], { encoding: 'utf8', env: process.env, timeout: 120e3 });
  const last = r.stdout.trim().split('\n').pop() || '';
  try { return JSON.parse(last); } catch { return { ok: false, error: `no JSON answer (exit ${r.status}): ${r.stdout}${r.stderr}` }; }
};
const DEC4 = '2026-12-04T21:00:14.505Z';
/** A Pipeline 2.0 build walked to Building with one failed step (something a retry could act on). */
const plantP2 = (id, createdAt) => {
  BS.withStore((s) => { s.builds.push(core.normBuild({ ...P2.transition({ id, title: `Build ${id}`, flow: P2.FLOW, steps: [{ id: 's1', text: 'One step', model: 'Fable' }] }, 'pending', { by: 'test' }).rec, createdAt })); return s; }, { by: 'test' });
  for (const to of ['splitting', 'split', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building']) BS.setFlowStatus(id, to, { by: 'test' });
  for (const to of ['ready', 'sending', 'building', 'failed']) BS.setFlowStatus(id, to, { step: 's1', by: 'test', why: 'session ended (exit 129)' });
};

console.log('the helper: one field decides');
{
  const b = { id: 'x', status: 'building', pipeline: { heldAt: DEC4, heldBy: 'console', heldWhy: 'gallery goes first' } };
  ok(BH.isOnHold(b) && BH.holdOf(b).by === 'console', 'the one field set = on hold, whatever the status');
  ok(!BH.isOnHold({ id: 'y', status: 'queued', held: true, onHold: true, queue: { held: true, heldAt: DEC4 }, pipeline: { heldAt: '' } }), 'legacy marks alone never read as held');
  eq([BH.isOnHold(null), BH.isOnHold({}), BH.isOnHold({ pipeline: null })], [false, false, false], 'no record, no pipeline: not on hold');
  const l = { id: 'z', status: 'building', held: true, queue: { held: true, heldAt: DEC4, heldBy: 'console', heldWhy: 'left over' }, pipeline: { heldAt: '', hold: true } };
  eq(BH.legacyMarks(l).map((m) => m.path), ['held', 'pipeline.hold', 'queue.held', 'queue.heldAt', 'queue.heldBy', 'queue.heldWhy'], 'every legacy mark is found');
  const f = BH.foldLegacy(l, { at: '2026-12-06T00:00:00.000Z' });
  ok(f.changed && f.held && !f.was && BH.holdOf(l).at === DEC4 && BH.holdOf(l).by === 'console' && BH.holdOf(l).why === 'left over', 'fold: the legacy hold lands in the one field with its time, who and why');
  eq([BH.legacyMarks(l).length, 'held' in l, 'held' in l.queue, 'hold' in l.pipeline], [0, false, false, false], 'fold: the legacy marks are gone');
  ok(!BH.foldLegacy(l).changed, 'fold: a second read changes nothing');
  const off = { id: 'o', held: false, queue: { onHold: 'no' }, pipeline: { heldAt: '' } };
  ok(BH.foldLegacy(off).changed && !BH.isOnHold(off) && !('held' in off), 'fold: marks that say "not held" are only removed');
  const both = { id: 'b', held: true, pipeline: { heldAt: DEC4, heldBy: 'Brett', heldWhy: 'mine' } };
  BH.foldLegacy(both); eq(BH.holdOf(both), { at: DEC4, by: 'Brett', why: 'mine' }, 'fold: the one field stands when it is set already');
  const c = { id: 'c', held: true, onHold: true, queue: { held: true }, pipeline: { heldAt: DEC4, heldBy: 'console', heldWhy: 'w', held: true } };
  const r = BH.clearHold(c);
  ok(!BH.isOnHold(c) && !BH.legacyMarks(c).length && r.was.at === DEC4 && r.cleared.includes('pipeline.heldAt') && r.cleared.includes('queue.held') && r.cleared.includes('held'), 'clear: the one field and every legacy mark go in one call');
  const s = { id: 's', held: false, pipeline: {} };
  BH.setHold(s, { at: DEC4, by: 'Brett', why: 'wait' });
  ok(BH.isOnHold(s) && !('held' in s) && s.pipeline.heldWhy === 'wait', 'set: writes the one field and nothing else');
}

console.log('B-0003: stopped while Building, retry said "on hold", release said "not on hold"');
plantP2('b-0003', '2026-12-04T10:00:00.000Z');
BS.withStore((s) => { const b = s.builds.find((x) => x.id === 'b-0003'); b.pipeline = { ...(b.pipeline ?? {}), ...P2.stopHold({ at: DEC4, by: 'console', why: 'Brett: hold the pipeline build, gallery goes first' }) }; return s; }, { by: 'test', action: 'plant' });
{
  const b = get('b-0003');
  eq([b.status, b.pipeline.heldAt], ['building', DEC4], 'planted: Building, held since Dec 4');
  ok(P2.isHeld(b) && !BP.isHeld(b), 'the two old reads disagree on it (the retry read: held; the queue-only release read: not held)');
  ok(BH.isOnHold(b), 'the one source says: on hold');
  const st = O.holdState('b-0003');
  ok(st.held && st.hold.at === DEC4 && st.migrated.length === 0, `hold-state: ${st.line}`);
  const retry = cli('retry', 'b-0003');
  ok(retry.ok === false && /b-0003 is on hold: release it first/.test(retry.error), `retry: ${retry.error}`);
  const rel = cli('release', 'b-0003');
  ok(rel.ok === true && rel.held === false && rel.released?.at === DEC4 && rel.cleared.includes('pipeline.heldAt'), `release agrees with retry and releases it: ${rel.line ?? rel.error}`);
  const after = get('b-0003');
  eq([BH.isOnHold(after), P2.isHeld(after), after.pipeline?.heldAt || '', after.pipeline?.heldBy || '', after.pipeline?.heldWhy || '', after.status], [false, false, '', '', '', 'building'], 'the hold is gone from the record; the build is where it was');
  ok(/Released from hold \(Brett\)/.test(after.notes.at(-1).text), 'the release is noted on the build');
  ok(BS.journalOf('b-0003').some((j) => j.action === 'orchestrator:release'), 'and journalled');
  const again = cli('release', 'b-0003');
  ok(again.ok === false && /b-0003 is not on hold/.test(again.error), `a second release: ${again.error}`);
  const retry2 = cli('retry', 'b-0003');
  ok(retry2.ok === true && !/on hold/.test(retry2.error ?? ''), `retry is no longer refused for a hold: ${retry2.ok ? `${retry2.id} → ${retry2.status}` : retry2.error}`);
  eq(get('b-0003').steps[0].status, 'ready', 'the failed step went back out');
}

console.log('a leftover legacy mark: folded on read, both answers agree, release clears it');
// b-0003 is released and active: park it so `leftover` is the one build in the line for this case
BS.setFlowStatus('b-0003', P2.EXIT, { by: 'test', why: 'out of the way' });
plantP2('leftover', '2026-12-04T11:00:00.000Z');
BS.withStore((s) => { const b = s.builds.find((x) => x.id === 'leftover'); b.queue = { ...(b.queue ?? {}), held: true, heldAt: DEC4, heldBy: 'console', heldWhy: 'left over from Dec 4' }; b.pending = { onHold: true }; return s; }, { by: 'test', action: 'plant' });
{
  const b = get('leftover');
  ok(b.queue?.held === true && b.pending?.onHold === true && !b.pipeline?.heldAt, 'planted: the mark is on the record, the one field is empty');
  ok(!BH.isOnHold(b) && BH.legacyMarks(b).length >= 2, 'unread, the one field says no while the marks say yes: the split the fold removes');
  const st = cli('hold-state', 'leftover');
  ok(st.ok && st.held === true && st.hold.at === DEC4 && st.hold.by === 'console' && st.migrated.includes('queue.held') && st.migrated.includes('pending.onHold'), `read folds it into the one field: ${st.line}`);
  const m = get('leftover');
  eq([m.pipeline.heldAt, m.pipeline.heldWhy, BH.legacyMarks(m).length], [DEC4, 'left over from Dec 4', 0], 'the record now holds it in the one field only');
  const j = BS.journalOf('leftover').filter((x) => x.action === 'orchestrator:hold-migrate');
  ok(j.length === 1 && j[0].by === 'Brett' && j[0].after?.pipeline?.heldAt === DEC4 && j[0].after?.queue?.held === undefined, 'the migration is journalled, once, with the record as it is after the fold');
  ok(/Hold mark migrated .*queue\.held/.test(m.notes.at(-1).text), 'and noted on the build with what was folded');
  ok(cli('hold-state', 'leftover').migrated.length === 0 && BS.journalOf('leftover').filter((x) => x.action === 'orchestrator:hold-migrate').length === 1, 'a second read migrates nothing');
  const retry = cli('retry', 'leftover');
  ok(retry.ok === false && /leftover is on hold: release it first/.test(retry.error), `retry: ${retry.error}`);
  const rel = cli('release', 'leftover');
  ok(rel.ok === true && rel.held === false && rel.released?.at === DEC4, `release agrees and releases it: ${rel.line ?? rel.error}`);
  const a = get('leftover');
  eq([BH.isOnHold(a), BH.legacyMarks(a).length, a.pipeline?.heldAt || '', a.queue?.held ?? null, a.pending?.onHold ?? null], [false, 0, '', null, null], 'release cleared the one field and every legacy mark');
  ok(/not on hold/.test(cli('release', 'leftover').error ?? '') && cli('retry', 'leftover').ok === true, 'afterwards both agree again: nothing to release, retry goes through');
}

console.log('retry and release read the mark in one go (no read in between)');
BS.withStore((s) => { const b = s.builds.find((x) => x.id === 'leftover'); b.queue = { held: true }; return s; }, { by: 'test', action: 'plant' });
{
  ok(/leftover is on hold: release it first/.test(cli('retry', 'leftover').error ?? ''), 'retry folds the mark itself and refuses');
  ok(BH.isOnHold(get('leftover')) && !BH.legacyMarks(get('leftover')).length, 'its read left the hold in the one field');
  BS.withStore((s) => { const b = s.builds.find((x) => x.id === 'leftover'); b.queue = { hold: { at: DEC4, by: 'console' } }; return s; }, { by: 'test', action: 'plant' });
  const rel = O.releaseBuild('leftover', { by: 'Brett' });
  ok(!rel.held && rel.migrated.includes('queue.hold') && !BH.legacyMarks(get('leftover')).length && !BH.isOnHold(get('leftover')), 'release with a fresh mark beside the field clears both');
}

console.log('hold, and the store\'s guard');
{
  const h = O.holdBuild('leftover', { by: 'Brett', why: 'not yet' });
  ok(h.held && get('leftover').pipeline.heldBy === 'Brett' && get('leftover').pipeline.heldWhy === 'not yet', 'hold writes the one field');
  ok(/on hold already/.test(refused(() => O.holdBuild('leftover', { by: 'Brett' }))), 'no second hold');
  // another build takes the active place while `leftover` is held: the release waits for it
  plantP2('other', '2026-12-05T09:00:00.000Z');
  const no = refused(() => O.releaseBuild('leftover', { by: 'Brett' }));
  ok(/leftover stays on hold: other has the active place/.test(no), `a started build is not released into a taken place: ${no}`);
  ok(BH.isOnHold(get('leftover')), 'and it still reads as held, to retry as well');
  ok(/on hold: release it first/.test(cli('retry', 'leftover').error ?? ''), 'retry gives the same answer');
  BS.setFlowStatus('other', P2.EXIT, { by: 'test', why: 'done with it' });
  ok(!O.releaseBuild('leftover', { by: 'Brett' }).held, 'released once the place is free');
  ok(/no build "nope"/.test(refused(() => O.holdState('nope'))), 'an unknown build is refused by name');
}

rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} of ${n} failed` : `\n${n} passed`);
process.exit(failed ? 1 : 0);
