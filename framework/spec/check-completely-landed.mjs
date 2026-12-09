#!/usr/bin/env node
/**
 * completely-landed@1 conformance: a build is done when it is merged and installed (rules 68 and 70), and the install
 * check (deploy/lander/hooks/install-check.mjs) writes that on the store record and hands a failed install to a fix.
 *   node framework/spec/check-completely-landed.mjs
 */
import assert from 'node:assert/strict';
import * as C from '../core/completely-landed.mjs';
import * as I from '../../deploy/lander/hooks/install-check.mjs';
import { memoryStore } from '../../deploy/lander/store.mjs';

let n = 0;
const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const ta = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };

const MERGED = '2026-12-08T10:00:00.000Z';
const LATER = '2026-12-08T10:05:00.000Z';
const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const NEW = 'c'.repeat(40);
const landed = (more = {}) => ({ id: 'demo', title: 'Demo', status: 'landed', pr: '#12', landed: { pr: 12, sha: SHA, mergedAt: MERGED, ci: 'success', ...more } });

// ------------------------------------------------------------------ the pure core

t('merged and installed is completely landed', () => {
  const b = landed({ installedAt: LATER, installOk: true });
  assert.equal(C.completelyLanded(b), true);
  assert.deepEqual(C.landedState(b), { state: 'complete', label: 'Completely landed', merged: true, installed: true, checked: true, complete: true, mergedAt: MERGED, installedAt: LATER, sha: SHA, pr: 12, why: '' });
});
t('merged alone is landed, not done', () => {
  assert.equal(C.completelyLanded(landed()), false);
  assert.equal(C.landedState(landed()).state, 'merged');
  assert.equal(C.landedState(landed()).why, 'its install is not checked yet');
});
t('a failed install is not completely landed', () => {
  const s = C.landedState(landed({ installedAt: LATER, installOk: false }));
  assert.equal(s.state, 'install-failed'); assert.equal(s.complete, false); assert.equal(s.checked, true); assert.equal(s.why, 'its install failed');
});
t('installed without a merge on record is not landed', () => {
  const b = { id: 'x', status: 'building', landed: { installedAt: LATER, installOk: true } };
  assert.equal(C.completelyLanded(b), false);
  assert.equal(C.landedState(b).state, 'not-merged');
});
t('only a boolean true counts as installed', () => {
  for (const v of ['true', 1, 'yes', null, undefined]) assert.equal(C.completelyLanded(landed({ installedAt: LATER, installOk: v })), false, String(v));
});
t('an install result from before the merge on record does not count', () => {
  const s = C.landedState(landed({ installedAt: '2026-12-08T09:00:00.000Z', installOk: true }));
  assert.equal(s.state, 'merged'); assert.equal(s.checked, false); assert.equal(s.installedAt, ''); assert.equal(s.why, 'its install was checked before this merge');
});
t('the merge is read from landed, the build, then the lander\'s last merge', () => {
  assert.deepEqual(C.mergeOf({ mergedAt: MERGED, pr: 'https://github.com/o/r/pull/44' }), { merged: true, mergedAt: MERGED, sha: '', pr: 44 });
  assert.deepEqual(C.mergeOf({ landing: { lastMerge: { pr: 7, sha: SHA.toUpperCase(), at: MERGED } } }), { merged: true, mergedAt: MERGED, sha: SHA, pr: 7 });
  assert.equal(C.completelyLanded({ mergedAt: MERGED, landed: { installedAt: LATER, installOk: true } }), true);
  assert.deepEqual(C.mergeOf(null), { merged: false, mergedAt: '', sha: '', pr: 0 });
  assert.equal(C.mergeOf({ landed: { mergedAt: 'soon' } }).merged, false);
});
t('junk is never completely landed', () => { for (const v of [null, undefined, 'x', 3, [], {}]) assert.equal(C.completelyLanded(v), false); });
t('the verdict names what failed', () => {
  assert.deepEqual(C.installVerdict([{ name: 'a', ok: true }, { name: 'b', ok: true }]), { ok: true, failing: [], why: '' });
  assert.deepEqual(C.installVerdict([{ name: 'a', ok: true }, { name: 'b', ok: false, output: 'not\n there' }]), { ok: false, failing: ['b'], why: 'b: not there' });
  assert.deepEqual(C.installVerdict([]), { ok: false, failing: [], why: 'no install check ran' });
  assert.equal(C.installVerdict([{ name: 'a', ok: 'yes' }]).ok, false);
});
t('the patch is the three landed fields, and nothing without a merge', () => {
  assert.deepEqual(C.installPatch(landed(), { ok: false, at: LATER }), { landed: { mergedAt: MERGED, installedAt: LATER, installOk: false } });
  assert.deepEqual(C.installPatch({ mergedAt: MERGED }, { ok: true, at: LATER }), { landed: { mergedAt: MERGED, installedAt: LATER, installOk: true } });
  assert.equal(C.installPatch({ id: 'x' }, { ok: true, at: LATER }), null);
  assert.equal(C.installPatch(landed(), { ok: true, at: '' }), null);
  assert.equal(C.installPatch(landed(), { ok: 'yes', at: LATER }), null);
});
t('states and rules are named', () => {
  assert.deepEqual([...C.STATES], ['not-merged', 'merged', 'install-failed', 'complete']);
  assert.deepEqual([...C.RULES], [68, 70]);
  for (const s of C.STATES) assert.ok(C.STATE_LABEL[s]);
});

// ------------------------------------------------------------------ the deploy check (pure)

const dep = (sha, at, state = 'done', target = 'console') => ({ target, sha, at, state, who: 'update' });
const contains = (d, m) => d === NEW && m === SHA; // NEW is a later main with the merge in it
t('the newest deploy has the merge: installed', () => {
  assert.equal(I.deployCheck({ records: [dep(OLD, '2026-12-08T09:00:00Z'), dep(SHA, '2026-12-08T10:02:00Z')], mergeSha: SHA, contains }).ok, true);
  assert.equal(I.deployCheck({ records: [dep(NEW, '2026-12-08T10:02:00Z')], mergeSha: SHA, contains }).ok, true);
  assert.equal(I.deployCheck({ records: [dep(SHA.slice(0, 9), '2026-12-08T10:02:00Z')], mergeSha: SHA, contains }).ok, true);
});
t('a deploy from before the merge: not yet', () => {
  const c = I.deployCheck({ records: [dep(OLD, '2026-12-08T09:00:00Z')], mergeSha: SHA, mergedAt: MERGED, contains });
  assert.equal(c.ok, false); assert.equal(c.pending, true); assert.equal(c.name, 'deploy:console');
  assert.equal(I.deployCheck({ records: [], mergeSha: SHA, contains }).pending, true);
});
t('a rollback behind the merge takes the install away', () => {
  assert.equal(I.deployCheck({ records: [dep(NEW, '2026-12-08T10:02:00Z'), dep(OLD, '2026-12-08T10:30:00Z')], mergeSha: SHA, contains }).ok, false);
});
t('a deploy that failed after the merge ends the wait', () => {
  const c = I.deployCheck({ records: [dep(OLD, '2026-12-08T09:00:00Z'), dep(NEW, '2026-12-08T10:02:00Z', 'failed')], mergeSha: SHA, mergedAt: MERGED, contains });
  assert.equal(c.ok, false); assert.equal(c.pending, false); assert.match(c.output, /failed/);
  // a failed deploy from before the merge says nothing about it
  assert.equal(I.deployCheck({ records: [dep(OLD, '2026-12-08T09:00:00Z', 'failed')], mergeSha: SHA, mergedAt: MERGED, contains }).pending, true);
});
t('another target\'s deploy does not count, and no merge commit is a fail', () => {
  assert.equal(I.deployCheck({ records: [dep(SHA, '2026-12-08T10:02:00Z', 'done', 'site')], mergeSha: SHA, contains }).ok, false);
  const c = I.deployCheck({ records: [dep(SHA, '2026-12-08T10:02:00Z')], mergeSha: '', contains });
  assert.equal(c.ok, false); assert.equal(c.pending, false);
});

// ------------------------------------------------------------------ the install check (post-merge hook)

t('the hook names its stage', () => {
  assert.equal(I.hook.stage, 'post-merge'); assert.equal(I.hook.id, 'install-check'); assert.equal(I.run, I.installCheck);
});

const healthy = async () => ({ ok: true, status: 200, body: '{"ok":true}' });
const noFix = async () => { throw new Error('no fix is opened here'); };
const world = (build, over = {}) => {
  const store = memoryStore([build, ...(over.more || [])]);
  const handed = [];
  const args = {
    build: build.id, store, now: () => LATER, waitMs: 0, sleep: async () => {}, contains, fetchHealth: healthy, findSha: () => '',
    readDeploys: () => [dep(NEW, '2026-12-08T10:02:00Z')],
    handFix: async (x) => { handed.push(x); return { ok: true, build: `fix-${x.build.id}-1`, branch: `fix/fix-${x.build.id}-1`, attempt: 1, created: true, started: true, session: 'axf-fix', why: '' }; },
  };
  return { store, handed, args, get: (id = build.id) => store.read().find((b) => b.id === id) };
};

await ta('installed: the three fields are written and the build has completely landed', async () => {
  const w = world(landed());
  const r = await I.installCheck({ ...w.args, handFix: noFix });
  assert.equal(r.ok, true); assert.equal(r.checked, true); assert.equal(r.installOk, true); assert.equal(r.completelyLanded, true);
  assert.deepEqual(r.checks.map((c) => [c.name, c.ok]), [['deploy:console', true], ['console-health', true]]);
  assert.deepEqual(r.wrote, { ok: true, kept: true, why: '' }); assert.equal(r.fix, null);
  const b = w.get();
  assert.equal(b.landed.mergedAt, MERGED); assert.equal(b.landed.installedAt, LATER); assert.equal(b.landed.installOk, true);
  assert.equal(b.landed.sha, SHA, 'the merge evidence stays'); assert.equal(b.status, 'landed');
  assert.equal(C.completelyLanded(b), true);
  assert.match(b.notes.at(-1).text, /completely landed/);
});

await ta('not installed: installOk false, and the build goes to the fix rule', async () => {
  const w = world(landed());
  const r = await I.installCheck({ ...w.args, readDeploys: () => [dep(OLD, '2026-12-08T09:00:00Z')] });
  assert.equal(r.ok, false); assert.equal(r.installOk, false); assert.equal(r.completelyLanded, false);
  assert.deepEqual(r.failing, ['deploy:console']);
  assert.deepEqual(r.checks.map((c) => c.name), ['deploy:console'], 'the console is not asked before its deploy is there');
  const b = w.get();
  assert.equal(b.landed.installOk, false); assert.equal(b.landed.installedAt, LATER); assert.equal(b.landed.mergedAt, MERGED);
  assert.equal(C.landedState(b).state, 'install-failed');
  assert.equal(w.handed.length, 1);
  assert.equal(w.handed[0].build.id, 'demo'); assert.equal(w.handed[0].sha, SHA); assert.equal(w.handed[0].pr, 12);
  assert.deepEqual(w.handed[0].failing, ['install: deploy:console']);
  assert.match(w.handed[0].why, /install check failed after the merge aaaaaaaaa/);
  assert.equal(r.fix.build, 'fix-demo-1');
});

await ta('the deploy is there and the console is down: a failed install', async () => {
  const w = world(landed());
  const r = await I.installCheck({ ...w.args, fetchHealth: async () => ({ ok: false, status: 502, body: 'Bad Gateway' }) });
  assert.equal(r.ok, false); assert.deepEqual(r.failing, ['console-health']); assert.equal(w.handed.length, 1);
  const r2 = await I.installCheck({ ...world(landed()).args, fetchHealth: async () => { throw new Error('connect ECONNREFUSED'); } });
  assert.equal(r2.ok, false); assert.match(r2.why, /ECONNREFUSED/);
});

await ta('the install follows the merge: the check waits for it', async () => {
  const w = world(landed());
  let looks = 0; let slept = 0;
  const r = await I.installCheck({ ...w.args, waitMs: 60_000, pollMs: 5, sleep: async () => { slept += 1; }, readDeploys: () => { looks += 1; return looks < 3 ? [dep(OLD, '2026-12-08T09:00:00Z')] : [dep(NEW, '2026-12-08T10:02:00Z')]; }, handFix: noFix });
  assert.equal(r.ok, true); assert.equal(looks, 3); assert.equal(slept, 2); assert.equal(w.get().landed.installOk, true);
});

await ta('a deploy that failed ends the wait at once', async () => {
  const w = world(landed());
  let slept = 0;
  const r = await I.installCheck({ ...w.args, waitMs: 60_000, sleep: async () => { slept += 1; }, readDeploys: () => [dep(OLD, '2026-12-08T09:00:00Z'), dep(NEW, '2026-12-08T10:02:00Z', 'failed')] });
  assert.equal(r.ok, false); assert.equal(slept, 0); assert.equal(w.handed.length, 1);
});

await ta('no merge on record: nothing is written and nothing is handed on', async () => {
  const w = world({ id: 'open', title: 'Open', status: 'landing' });
  const r = await I.installCheck({ ...w.args });
  assert.equal(r.checked, false); assert.equal(r.ok, false); assert.equal(r.wrote, null); assert.equal(r.fix, null);
  assert.match(r.why, /no merge on record/);
  assert.equal(w.get().landed, undefined); assert.equal(w.handed.length, 0);
  const none = await I.installCheck({ ...w.args, build: 'nope' });
  assert.equal(none.checked, false); assert.match(none.why, /no build nope/);
});

await ta('the merge time is put on landed, and the commit is found by its PR', async () => {
  const w = world({ id: 'hand', title: 'By hand', status: 'landed', pr: '#31', mergedAt: MERGED });
  const asked = [];
  const r = await I.installCheck({ ...w.args, findSha: (x) => { asked.push(x.pr); return SHA; }, handFix: noFix });
  assert.equal(r.ok, true); assert.deepEqual(asked, [31]); assert.equal(r.sha, SHA);
  assert.deepEqual(w.get().landed, { mergedAt: MERGED, installedAt: LATER, installOk: true });
  // no commit anywhere: it cannot be matched to a deploy, which is a failed install, not a pass
  const w2 = world({ id: 'hand', title: 'By hand', status: 'landed', mergedAt: MERGED });
  const r2 = await I.installCheck({ ...w2.args });
  assert.equal(r2.ok, false); assert.equal(w2.get().landed.installOk, false);
});

await ta('--no-fix and a dry run', async () => {
  const w = world(landed());
  const r = await I.installCheck({ ...w.args, readDeploys: () => [], fix: false });
  assert.equal(r.ok, false); assert.equal(r.fix, null); assert.equal(w.handed.length, 0); assert.equal(w.get().landed.installOk, false);
  const d = world(landed());
  const rd = await I.installCheck({ ...d.args, dry: true, handFix: noFix });
  assert.equal(rd.ok, true); assert.equal(rd.dry, true); assert.equal(rd.completelyLanded, true); assert.equal(rd.wrote, null);
  assert.equal(d.get().landed.installOk, undefined, 'a dry run writes nothing');
});

await ta('a fix build\'s failed install is handed on for the build it fixes', async () => {
  const fix = { ...landed(), id: 'fix-demo-1', title: 'Fix CI: Demo', fixFor: { build: 'demo', attempt: 1, failedHead: OLD, failedChecks: ['ci'] } };
  const w = world(fix, { more: [{ ...landed({ sha: OLD }), pr: '#12' }] });
  const r = await I.installCheck({ ...w.args, readDeploys: () => [] });
  assert.equal(r.ok, false); assert.equal(w.handed.length, 1); assert.equal(w.handed[0].build.id, 'demo'); assert.equal(w.handed[0].sha, SHA);
  assert.match(w.handed[0].why, /of its fix fix-demo-1/);
  assert.equal(w.get('fix-demo-1').landed.installOk, false);
});

await ta('a second look adds no second note, a changed answer does', async () => {
  const w = world(landed());
  await I.installCheck({ ...w.args, handFix: noFix });
  await I.installCheck({ ...w.args, now: () => '2026-12-08T10:06:00.000Z', handFix: noFix });
  assert.equal(w.get().notes.length, 1); assert.equal(w.get().landed.installedAt, '2026-12-08T10:06:00.000Z');
  await I.installCheck({ ...w.args, readDeploys: () => [dep(OLD, '2026-12-08T10:30:00Z')] });
  assert.equal(w.get().notes.length, 2); assert.match(w.get().notes[1].text, /install failed/);
});

await ta('a hand-off that throws, a store that drops the field: both are said, neither throws', async () => {
  const w = world(landed());
  const r = await I.installCheck({ ...w.args, readDeploys: () => [], handFix: async () => { throw new Error('launcher gone'); } });
  assert.deepEqual(r.fix, { ok: false, why: 'launcher gone' }); assert.equal(w.get().landed.installOk, false);
  const inner = memoryStore([landed()]);
  const poor = { read: () => inner.read(), write: (id, ch) => { const { installOk: _o, installedAt: _a, ...keep } = ch.landed; return inner.write(id, { ...ch, landed: keep }); } };
  const p = await I.installCheck({ ...w.args, store: poor, handFix: noFix });
  assert.equal(p.ok, true); assert.equal(p.wrote.ok, false); assert.equal(p.wrote.kept, false); assert.match(p.wrote.why, /does not keep/); assert.equal(p.completelyLanded, false);
});

await ta('the CLI: exit 0 installed, 1 failed, 2 nothing to check', async () => {
  const quiet = async (fn) => { const { log, error } = console; const out = []; console.log = (x) => out.push(String(x)); console.error = () => {}; try { return [await fn(), out.join('\n')]; } finally { console.log = log; console.error = error; } };
  const code = () => { const c = process.exitCode; process.exitCode = 0; return c; };
  const w = world(landed());
  const deps = { store: w.store, contains, fetchHealth: healthy, readDeploys: w.args.readDeploys, handFix: w.args.handFix, now: () => LATER };
  const [r, text] = await quiet(() => I.main(['demo', '--wait', '0'], deps));
  assert.equal(code(), 0); assert.equal(r.ok, true); assert.match(text, /✓ deploy:console/); assert.match(text, /completely landed$/);
  const [j, raw] = await quiet(() => I.main(['demo', '--json', '--wait', '0', '--target', 'site', '--no-fix'], deps));
  assert.equal(code(), 1); assert.equal(JSON.parse(raw).$axf, 'install-check@1'); assert.deepEqual(j.failing, ['deploy:site']); assert.equal(w.handed.length, 0);
  await quiet(() => I.main(['nope', '--wait', '0'], deps)); assert.equal(code(), 2);
  await quiet(() => I.main([], deps)); assert.equal(code(), 2);
  await quiet(() => I.main(['demo', '--wait', 'soon'], deps)); assert.equal(code(), 2);
});

console.log(`completely-landed@1: ${n} checks passed`);
