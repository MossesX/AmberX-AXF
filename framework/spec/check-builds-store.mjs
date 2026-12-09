#!/usr/bin/env node
// builds@1 — the one builds store (master cleanup, Oct 31 2026). Pure core + the real writers on a temp store.
//   node framework/spec/check-builds-store.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as c from '../plan/builds-store-core.mjs';
import * as m from '../plan/builds-merge-core.mjs';
import { FIX_LINK_STATES } from '../core/fix-pr.mjs';
import * as PS from '../core/pipeline-status.mjs';
import * as BPL from '../core/build-pipeline.mjs';
import * as LC from '../../deploy/lander/lander-core.mjs';
import * as WD from '../../deploy/watchdog/core.mjs';

let n = 0; const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const at = '2026-10-31T10:00:00.000Z';
const step = (id, text, extra = {}) => ({ id, text, model: 'Opus', estimate: '10 min', ...extra });

// ------------------------------------------------------------------ migration: nothing lost
// two profiles (any number work; since Nov 7 2026 the real store has one, `all`, and `side` stands for any other)
const sources = { profiles: [
  { id: 'side', orchFile: 'o-main.json', orch: { rules: { maxStepMinutes: 30 }, builds: [
    { id: 'shared', title: 'Shared old', status: 'pending', updatedAt: '2026-10-20T00:00:00Z', steps: [step('s1', 'old a')], notes: [{ text: 'main note', at }] },
  ] },
  pending: [
    { file: 'repo:p.json', state: { items: [{ id: 'p-only', title: 'Pending only', model: 'Fable', status: 'unsafe', subPrompts: [{ text: 'do x', at, estimate: '20 min' }, { text: 'do y', at: '', done: true, doneAt: at }], notes: [{ text: 'pn', at }], createdAt: at, updatedAt: '2026-10-30T00:00:00Z', estimate: '30 min', source: 'chat' },
      { id: 'linked', title: 'Linked to epic', model: 'Opus', status: 'pending', planId: 'x.epic', subPrompts: [], notes: [], createdAt: at, updatedAt: at }] } },
    { file: 'hub:p.json', state: { items: [{ id: 'p-only', title: 'Pending only (hub, newer)', model: 'Fable', status: 'unsafe', subPrompts: [{ text: 'do x', at, estimate: '20 min' }, { text: 'do y', at: '', done: true, doneAt: at }], notes: [{ text: 'pn', at }], createdAt: at, updatedAt: '2026-10-31T00:00:00Z', estimate: '30 min', source: 'chat' }] } },
  ],
  queue: { order: ['x.epic', 'x.other'], steps: { 'x.other': { completedAt: '2026-10-10T00:00:00Z', steps: [{ text: 'q1', estimate: '5 min', done: true, doneAt: at }] } }, history: [{ at, by: 't', text: 'h' }] }, queueFile: 'q.json',
  features: [{ id: 'x.epic', kind: 'epic', title: 'Epic', status: 'planned' }, { id: 'x.other', kind: 'epic', title: 'Other', status: 'built' }],
  history: [{ file: 'p.json', commit: 'abc', items: [{ id: 'gone', title: 'Gone once', status: 'pending', subPrompts: [], notes: [] }] }] },
  { id: 'all', orchFile: 'o-ref.json', orch: { builds: [
    { id: 'shared', title: 'Shared new', status: 'running', updatedAt: '2026-10-30T00:00:00Z', steps: [step('s1', 'new a', { done: true, doneAt: at }), step('s2', 'new b')], notes: [{ text: 'ref note', at }] },
    { id: 'odd', title: 'Odd status', status: 'bogus', steps: [step('s1', 'z')] },
  ] }, pending: [{ file: 'repo:r.json', state: { items: [{ id: 'shared', title: 'Shared new', model: 'Opus', status: 'pending', subPrompts: [{ text: '[Opus] new a', at, done: true, doneAt: at }, { text: '[Opus] new b', at }], notes: [{ text: 'only on pending', at }], createdAt: at, updatedAt: '2026-10-29T00:00:00Z' }] } }, { file: 'hub:r.json', state: { items: [] } }],
  queue: { order: [], steps: {}, history: [] }, queueFile: 'rq.json', features: [], history: [] },
] };
const { store: M, report } = c.migrate(sources, { now: at });
const ids = M.builds.map((b) => b.id);
t('one record per build, no duplicate ids', () => assert.equal(ids.length, new Set(ids).size));
t('validateStore: the migrated store is a valid builds@1', () => assert.deepEqual(c.validateStore(M).errors, []));
t('validateStore names every problem by path', () => {
  const bad = JSON.parse(JSON.stringify(M));
  bad.$axf = 'nope'; bad.builds[0].status = 'bogus'; bad.builds[1].id = bad.builds[0].id; delete bad.builds[0].order[bad.builds[0].profiles[0]];
  bad.builds[0].steps[0].model = 'Sonnet'; bad.builds[0].steps.push({ ...bad.builds[0].steps[0] });
  const v = c.validateStore(bad); const paths = v.errors.map((e) => e.path).join('\n');
  assert.equal(v.ok, false);
  for (const re of [/^\$axf$/m, /\.status$/m, /\.id$/m, /\.order\./m, /steps\[0\]\.model$/m, /steps\[\d+\]\.uid$/m]) assert.match(paths, re, paths);
  assert.ok(v.errors.some((e) => /never Sonnet/.test(e.message)), 'a Sonnet step names the model policy');
  assert.equal(c.validateStore(null).ok, false); assert.equal(c.validateStore({ $axf: 'builds@1', rev: 0 }).ok, false);
});
t('the same build in two profiles = one record tagged with both, newest copy wins, the other kept', () => {
  const b = M.builds.find((x) => x.id === 'shared');
  assert.deepEqual(b.profiles.sort(), ['all', 'side']);
  assert.equal(b.title, 'Shared new'); assert.equal(b.steps.length, 2);
  assert.ok(b.copies.some((x) => JSON.stringify(x.data).includes('old a')));
  assert.ok(b.notes.some((x) => x.text === 'only on pending'));
});
t('repo + hub pending copies are unioned, newer wins, older kept', () => {
  const b = M.builds.find((x) => x.id === 'p-only');
  assert.equal(b.title, 'Pending only (hub, newer)'); assert.ok(b.copies.length >= 1);
  assert.equal(b.status, 'blocked'); assert.equal(b.pending.status, 'unsafe'); assert.equal(b.pending.model, 'Fable');
});
t('queue epics become epic records with their queue record; a linked pending item merges with its epic', () => {
  const o = M.builds.find((x) => x.id === 'x.other'); assert.equal(o.kind, 'epic'); assert.equal(o.status, 'landed'); assert.equal(o.steps[0].text, 'q1'); assert.equal(o.queue.completedAt, '2026-10-10T00:00:00Z');
  assert.ok(!ids.includes('x.epic')); assert.equal(M.builds.find((x) => x.id === 'linked').planRef, 'x.epic');
});
t('items only in git history come back archived, off the Pending list', () => {
  const g = M.builds.find((x) => x.id === 'gone'); assert.equal(g.status, 'archived');
  assert.ok(!c.projectPending(M, 'side').items.some((x) => x.id === 'gone'));
  assert.equal(report.recovered.length, 1);
});
t('an unknown orchestrator status is kept as a note', () => assert.ok(M.builds.find((x) => x.id === 'odd').notes.some((x) => x.text.includes('"bogus"'))));
// ------------------------------------------------------------------ build-watchdog@1: recoveries[] on a build
const recovery = { at: '2026-11-16T12:00:00.000Z', buildId: 'shared', phase: 'Phase 1', step: 's2', cause: 'exit-killed', exit: 143, action: 'retry', attempt: 1, account: 'hulu0241', notified: '', session: 'axf-shared--a', note: 'killed (exit 143): back in the Queue (retry 1 of 3).' };
t('a build without recoveries loads unchanged: no key invented, nothing to migrate', () => {
  assert.ok(M.builds.every((b) => !('recoveries' in b)));
  assert.ok(!('recoveries' in c.normBuild({ id: 'r0', title: 'R0', recoveries: [] })));
  assert.ok(!('recoveries' in c.normBuild({ id: 'r1', title: 'R1', recoveries: [{ action: 'none' }, { at: 'bad', action: 'retry' }] })));
});
t('normBuild keeps recoveries in shape and normalizeStore round-trips them', () => {
  const b = c.normBuild({ id: 'r2', title: 'R2', status: 'queued', recoveries: [recovery] });
  assert.deepEqual(b.recoveries, [recovery]);
  const s = c.normalizeStore({ ...M, builds: [...M.builds, b] });
  assert.deepEqual(s.builds.find((x) => x.id === 'r2').recoveries, [recovery]);
  assert.deepEqual(c.normalizeStore(JSON.parse(JSON.stringify(s))).builds.find((x) => x.id === 'r2').recoveries, [recovery]);
  assert.deepEqual(c.validateStore(s).errors, []);
});
t('recoveries are sorted oldest first and capped at the newest 50', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ ...recovery, at: `2026-11-16T${String(10 + Math.floor(i / 60)).padStart(2, '0')}:${String(i).padStart(2, '0')}:00.000Z`, attempt: i }));
  const b = c.normBuild({ id: 'r3', title: 'R3', recoveries: [...many].reverse() });
  assert.equal(b.recoveries.length, 50); assert.equal(b.recoveries[0].attempt, 10); assert.equal(b.recoveries[49].attempt, 59);
});
t('validateStore names a bad recovery', () => {
  const bad = JSON.parse(JSON.stringify(M)); bad.builds[0].recoveries = [{ ...recovery, action: 'explode' }]; bad.builds[1].recoveries = []; bad.builds[2].recoveries = [{ ...recovery, cause: 'gremlins' }];
  const e = c.validateStore(bad).errors.map((x) => x.path);
  assert.ok(e.some((p) => p.endsWith('.recoveries[0]')), e.join(', ')); assert.ok(e.some((p) => p.endsWith('(' + bad.builds[1].id + ').recoveries'))); assert.ok(e.some((p) => p.endsWith('.recoveries[0].cause')));
});
t('a recovery write changes the record (rev bump) and the orchestrator projection → absorb keeps it', () => {
  const before = c.normalizeStore(JSON.parse(JSON.stringify(M))); const after = c.normalizeStore(JSON.parse(JSON.stringify(M)));
  const b = after.builds.find((x) => x.id === 'shared'); b.recoveries = [recovery]; b.status = 'queued';
  const ch = c.diffStores(before, after, at); assert.deepEqual(ch.map((x) => x.id), ['shared']); assert.equal(ch[0].after.rev, before.builds.find((x) => x.id === 'shared').rev + 1);
  const back = c.absorbOrchestrator(after, 'all', c.projectOrchestrator(after, 'all'), { now: at });
  assert.deepEqual(back.builds.find((x) => x.id === 'shared').recoveries, [recovery]);
});

t('verifyNothingLost passes on the migrated store', () => { const v = c.verifyNothingLost(sources, M); assert.ok(v.length > 10); assert.deepEqual(v.filter((x) => !x.ok), []); });
t('verifyNothingLost catches a lost step', () => {
  const broken = JSON.parse(JSON.stringify(M)); const b = broken.builds.find((x) => x.id === 'p-only'); b.steps = b.steps.slice(1); b.copies = []; b.defaultSteps = [];
  assert.ok(c.verifyNothingLost(sources, c.normalizeStore(broken)).some((x) => !x.ok));
});
t('steps get stable uids (same on a re-run)', () => { const again = c.migrate(sources, { now: at }).store; assert.deepEqual(again.builds.flatMap((b) => b.steps.map((s) => s.uid)), M.builds.flatMap((b) => b.steps.map((s) => s.uid))); });

// ------------------------------------------------------------------ fix-pr@1: fixFor on a fix build, fixPrs[] on the original
const fixFor = { build: 'shared', attempt: 2, failedHead: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', failedChecks: ['Framework checks', 'Console tests'] };
const fixPrs = [{ build: 'fix-shared-1', pr: 1050, branch: 'fix/shared-1', attempt: 1, state: 'ci-red', at: '2026-11-30T17:00:00.000Z' }, { build: 'fix-shared-2', pr: 0, branch: 'fix/shared-2', attempt: 2, state: 'fix-pending', at: '2026-11-30T17:30:00.000Z' }];
t('fix PRs: a store from before the fields loads unchanged (lossless migration: no key invented, nothing rewritten)', () => {
  const before = JSON.parse(JSON.stringify(M));
  const after = c.normalizeStore(JSON.parse(JSON.stringify(M)));
  assert.ok(after.builds.every((b) => !('fixFor' in b) && !('fixPrs' in b)));
  assert.deepEqual(c.diffStores(c.normalizeStore(before), after, at), []);
  assert.ok(!('fixPrs' in c.normBuild({ id: 'f0', title: 'F0', fixPrs: [] })) && !('fixFor' in c.normBuild({ id: 'f0', title: 'F0', fixFor: {} })));
  assert.ok(!('fixPrs' in c.normBuild({ id: 'f0', title: 'F0', fixPrs: [{ state: 'fix-open' }, { build: 'x' }] })), 'a link with no build or no attempt is not a link');
});
t('fix PRs: normBuild keeps fixFor and fixPrs in shape; normalizeStore and a JSON round trip lose nothing', () => {
  const fix = c.normBuild({ id: 'fix-shared-2', title: 'Fix CI: Shared', status: 'queued', fixFor });
  const orig = c.normBuild({ id: 'orig', title: 'Orig', status: 'failed', fixPrs: [...fixPrs].reverse() });
  assert.deepEqual(fix.fixFor, fixFor);
  assert.deepEqual(orig.fixPrs, fixPrs, 'oldest attempt first');
  const s = c.normalizeStore({ ...M, builds: [...M.builds, fix, orig] });
  const again = c.normalizeStore(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(again.builds.find((x) => x.id === 'fix-shared-2').fixFor, fixFor);
  assert.deepEqual(again.builds.find((x) => x.id === 'orig').fixPrs, fixPrs);
  assert.deepEqual(c.diffStores(s, again, at), [], 'reading it back changes nothing');
  assert.deepEqual(c.validateStore(s).errors, []);
});
t('fix PRs: one link per attempt (the later copy wins), an unknown state reads as fix-pending, a # on the PR is dropped', () => {
  const b = c.normBuild({ id: 'f1', title: 'F1', fixPrs: [{ ...fixPrs[0], state: 'fix-open' }, { ...fixPrs[0], pr: '#1051', state: 'fix-landed' }, { build: 'fix-f1-2', attempt: 2, state: 'exploded' }] });
  assert.deepEqual(b.fixPrs.map((l) => [l.attempt, l.pr, l.state]), [[1, 1051, 'fix-landed'], [2, 0, 'fix-pending']]);
});
t('fix PRs: validateStore names a bad fixFor, an empty list, a bad link and a fix build that fixes itself', () => {
  const bad = JSON.parse(JSON.stringify(M));
  bad.builds[0].fixFor = { attempt: 1 }; bad.builds[1].fixPrs = []; bad.builds[2].fixPrs = [{ ...fixPrs[0], state: 'nope' }, { pr: 3 }];
  bad.builds[3].fixFor = { ...fixFor, build: bad.builds[3].id };
  const e = c.validateStore(bad).errors.map((x) => x.path);
  assert.ok(e.some((p) => p.endsWith('.fixFor')), e.join(', ')); assert.ok(e.some((p) => p.endsWith('.fixPrs')));
  assert.ok(e.some((p) => p.endsWith('.fixPrs[0].state'))); assert.ok(e.some((p) => p.endsWith('.fixPrs[1]'))); assert.ok(e.some((p) => p.endsWith('.fixFor.build')));
});
t('fix PRs: a link write changes the record (rev bump); the orchestrator projection → absorb and the store text keep both fields', () => {
  const before = c.normalizeStore(JSON.parse(JSON.stringify(M))); const after = c.normalizeStore(JSON.parse(JSON.stringify(M)));
  after.builds.find((x) => x.id === 'shared').fixPrs = fixPrs; after.builds.find((x) => x.id === 'odd').fixFor = fixFor;
  const ch = c.diffStores(before, after, at); assert.deepEqual(ch.map((x) => x.id).sort(), ['odd', 'shared']);
  const back = c.absorbOrchestrator(after, 'all', c.projectOrchestrator(after, 'all'), { now: at });
  assert.deepEqual(back.builds.find((x) => x.id === 'shared').fixPrs, fixPrs); assert.deepEqual(back.builds.find((x) => x.id === 'odd').fixFor, fixFor);
  const compact = c.normalizeStore(JSON.parse(JSON.stringify(c.compactStore(after))));
  assert.deepEqual(compact.builds.find((x) => x.id === 'shared').fixPrs, fixPrs); assert.deepEqual(compact.builds.find((x) => x.id === 'odd').fixFor, fixFor);
});
t('fix PRs: the schema registry names both fields and the engine\'s states', () => {
  const reg = JSON.parse(readFileSync(new URL('../schemas/builds.json', import.meta.url), 'utf8'));
  assert.ok(reg.buildFields.includes('fixFor') && reg.buildFields.includes('fixPrs'));
  assert.deepEqual(reg.fixPrs.states, [...FIX_LINK_STATES]);
  assert.deepEqual(Object.keys(reg.fixPrs.fixFor.fields), Object.keys(fixFor)); assert.deepEqual(Object.keys(reg.fixPrs.fixPrs.fields), Object.keys(fixPrs[0]));
});

// ------------------------------------------------------------------ projections round-trip
t('orchestrator projection → absorb is a no-op', () => { const back = c.absorbOrchestrator(M, 'all', c.projectOrchestrator(M, 'all'), { now: at }); assert.deepEqual(c.diffStores(M, back, at), []); });
t('pending projection → absorb is a no-op', () => { for (const p of ['side', 'all']) { const back = c.absorbPending(M, p, c.projectPending(M, p), null, { now: at }); assert.deepEqual(c.diffStores(M, back, at).map((x) => x.id), [], p); } });
t('queue projection → absorb is a no-op', () => { const q = c.projectQueue(M, 'side'); assert.deepEqual(q.order, ['linked', 'x.other'].map((id) => (id === 'linked' ? 'x.epic' : id))); const back = c.absorbQueue(M, 'side', q, sources.profiles[0].features, { now: at }); assert.deepEqual(c.diffStores(M, back, at).map((x) => x.id), []); });
t('pending projection keeps the old item fields', () => {
  const it = c.projectPending(M, 'side').items.find((x) => x.id === 'p-only');
  assert.equal(it.status, 'unsafe'); assert.equal(it.estimate, '30 min'); assert.equal(it.source, 'chat'); assert.equal(it.subPrompts[1].at, ''); assert.equal(it.subPrompts[1].done, true); assert.equal(it.subPrompts[0].text, 'do x');
});
t('a profile with no queue gives null (the queue core creates one only when missing)', () => { const s = c.normalizeStore(JSON.parse(JSON.stringify(M))); delete s.meta.queue.all; assert.equal(c.projectQueue(s, 'all'), null); });
t('removing a build on one profile untags it, the record stays', () => {
  const o = c.projectOrchestrator(M, 'all'); o.builds = o.builds.filter((b) => b.id !== 'shared');
  const s2 = c.absorbOrchestrator(M, 'all', o, { now: at }); const b = s2.builds.find((x) => x.id === 'shared');
  assert.deepEqual(b.profiles, ['side']); assert.equal(b.deleted, false);
  const o2 = c.projectOrchestrator(s2, 'side'); o2.builds = o2.builds.filter((x) => x.id !== 'shared');
  const s3 = c.absorbOrchestrator(s2, 'side', o2, { now: at }); assert.equal(s3.builds.find((x) => x.id === 'shared').deleted, true);
});
t('a foreign (old-style) file only brings in builds NEWER than the store, never reverts or removes', () => {
  const o = c.projectOrchestrator(M, 'all');
  const stale = { ...o, builds: o.builds.filter((b) => b.id !== 'odd').map((b) => (b.id === 'shared' ? { ...b, title: 'Stale title', updatedAt: '2026-01-01T00:00:00Z' } : b)) };
  const s1 = c.absorbOrchestrator(M, 'all', stale, { newerOnly: true, now: at });
  assert.equal(s1.builds.find((b) => b.id === 'shared').title, 'Shared new'); assert.equal(s1.builds.find((b) => b.id === 'odd').deleted, false);
  const newer = { ...o, builds: o.builds.map((b) => (b.id === 'shared' ? { ...b, title: 'From another session', updatedAt: '2027-01-01T00:00:00Z' } : b)) };
  assert.equal(c.absorbOrchestrator(M, 'all', newer, { newerOnly: true, now: at }).builds.find((b) => b.id === 'shared').title, 'From another session');
  const p = c.projectPending(M, 'side'); const staleP = { ...p, items: [] };
  assert.deepEqual(c.diffStores(M, c.absorbPending(M, 'side', staleP, null, { newerOnly: true, now: at }), at), [], 'an empty old Pending file removes nothing');
});
t('diffStores never drops a record and bumps revs', () => {
  const after = c.normalizeStore(JSON.parse(JSON.stringify(M))); after.builds = after.builds.filter((b) => b.id !== 'odd');
  after.builds.find((b) => b.id === 'shared').steps[1].text = 'changed';
  const ch = c.diffStores(M, after, at);
  assert.ok(after.builds.find((b) => b.id === 'odd').deleted); assert.deepEqual(ch.map((x) => x.op).sort(), ['change', 'delete']);
  assert.equal(after.builds.find((b) => b.id === 'shared').steps[1].rev, 2);
});

// ------------------------------------------------------------------ Steps view: reorder, rename, divide, harvest, restore, apply/discard
const P = 'all';
const shared = () => M.builds.find((x) => x.id === 'shared');
const [u1, u2] = shared().steps.map((s) => s.uid);
t('reorder steps (draft first, nothing changes until Apply)', () => {
  const d = c.addDraftOp(M, P, { op: 'reorder-steps', build: 'shared', uids: [u2, u1] });
  assert.equal(d.builds.find((x) => x.id === 'shared').steps[0].uid, u1, 'draft does not touch the build');
  assert.equal(c.draftOf(d, P).ops.length, 1);
  assert.equal(c.previewDraft(d, P).store.builds.find((x) => x.id === 'shared').steps[0].uid, u2);
  const a = c.applyDraft(d, P).store; const b = a.builds.find((x) => x.id === 'shared');
  assert.deepEqual(b.steps.map((s) => s.uid), [u2, u1]); assert.equal(b.rearranged, true); assert.equal(c.draftOf(a, P).ops.length, 0);
});
t('reorder refused when it does not list every step once', () => assert.throws(() => c.addDraftOp(M, P, { op: 'reorder-steps', build: 'shared', uids: [u1] }), /each of its/));
t('reorder builds in a profile', () => {
  const a = c.applyDraft(c.addDraftOp(M, P, { op: 'reorder-builds', ids: ['odd', 'shared'] }), P).store;
  assert.deepEqual(c.buildsOf(a, P).map((b) => b.id), ['odd', 'shared']);
});
t('rename build + step: empty refused, id unchanged, every view shows the new title', () => {
  assert.throws(() => c.addDraftOp(M, P, { op: 'rename-build', id: 'shared', title: '   ' }), /needs a name/);
  assert.throws(() => c.addDraftOp(M, P, { op: 'rename-step', build: 'shared', uid: u1, title: '' }), /needs a name/);
  let d = c.addDraftOp(M, P, { op: 'rename-build', id: 'shared', title: 'Renamed build' });
  d = c.addDraftOp(d, P, { op: 'rename-step', build: 'shared', uid: u1, title: 'Renamed step' });
  const a = c.applyDraft(d, P).store; const b = a.builds.find((x) => x.id === 'shared');
  assert.equal(b.id, 'shared'); assert.equal(b.title, 'Renamed build'); assert.equal(b.steps[0].title, 'Renamed step'); assert.equal(b.steps[0].uid, u1);
  assert.equal(c.projectOrchestrator(a, P).builds.find((x) => x.id === 'shared').title, 'Renamed build');
  assert.equal(c.projectPending(a, P).items.find((x) => x.id === 'shared').title, 'Renamed build');
  assert.equal(c.projectOrchestrator(a, 'side').builds.find((x) => x.id === 'shared').title, 'Renamed build', 'other profile shows it too');
});
t('rename profile goes to the registry on Apply', () => { const r = c.applyDraft(c.addDraftOp(M, P, { op: 'rename-profile', id: P, name: 'Refactor 2' }), P); assert.deepEqual(r.profileName, { id: P, name: 'Refactor 2' }); assert.throws(() => c.addDraftOp(M, P, { op: 'rename-profile', id: P, name: '' }), /needs a name/); });
t('divide a step into parts, then Restore default', () => {
  let a = c.applyDraft(c.addDraftOp(M, P, { op: 'divide-step', build: 'shared', uid: u2, parts: [{ text: 'b part 1', estimate: '5 min' }, { text: 'b part 2' }] }), P).store;
  let b = a.builds.find((x) => x.id === 'shared');
  assert.equal(b.steps.length, 3); assert.equal(b.steps[1].origin.how, 'divided'); assert.ok(b.removedSteps.some((r) => r.step.uid === u2));
  assert.equal(new Set(b.steps.map((s) => s.id)).size, 3, 'step ids unique');
  assert.throws(() => c.addDraftOp(a, P, { op: 'divide-step', build: 'shared', uid: b.steps[0].uid, parts: [{ text: 'only one' }] }), /2 or more/);
  a = c.applyDraft(c.addDraftOp(a, P, { op: 'restore-default', id: 'shared' }), P).store; b = a.builds.find((x) => x.id === 'shared');
  assert.deepEqual(b.steps.map((s) => s.uid), [u1, u2]); assert.equal(b.rearranged, false);
});
t('harvest selected steps into one new build; the source is refactored; Restore default gives them back', () => {
  const name = c.suggestName([shared().steps[1]]);
  // build-id@1: the store never names the new build. Without an id from the maker the draft previews (a placeholder
  // that is never saved) and Apply refuses; with one it is used as given
  const bare = c.addDraftOp(M, P, { op: 'harvest', from: [{ build: 'shared', uid: u2 }], into: [{ title: name, uids: [u2] }] });
  assert.equal(c.previewDraft(bare, P).store.builds.find((x) => x.source === 'harvest').id, 'new-build-1');
  assert.throws(() => c.applyDraft(bare, P), (e) => e.code === 'no_build_id');
  assert.throws(() => c.applyDraft(c.addDraftOp(M, P, { op: 'harvest', from: [{ build: 'shared', uid: u2 }], into: [{ title: name, id: 'shared', uids: [u2] }] }), P), /already a build/);
  let a = c.applyDraft(c.addDraftOp(M, P, { op: 'harvest', from: [{ build: 'shared', uid: u2 }], into: [{ title: name, id: 'harvested-by-the-maker', uids: [u2] }] }), P).store;
  assert.equal(a.builds.find((x) => x.source === 'harvest').id, 'harvested-by-the-maker');
  const nb = a.builds.find((x) => x.source === 'harvest');
  assert.ok(nb && nb.profiles.includes(P)); assert.equal(nb.steps[0].uid, u2, 'uid kept across a harvest'); assert.equal(nb.steps[0].origin.build, 'shared');
  assert.deepEqual(a.builds.find((x) => x.id === 'shared').steps.map((s) => s.uid), [u1]);
  a = c.applyDraft(c.addDraftOp(a, P, { op: 'restore-default', id: 'shared' }), P).store;
  assert.deepEqual(a.builds.find((x) => x.id === 'shared').steps.map((s) => s.uid), [u1, u2]);
  assert.equal(a.builds.find((x) => x.id === nb.id).steps.length, 0);
});
t('split into N builds: every selected step goes to exactly one build, default names', () => {
  const s3 = c.normalizeStore(JSON.parse(JSON.stringify(M)));
  const src = s3.builds.find((x) => x.id === 'shared'); src.steps.push(c.normStep({ id: 's3', text: 'third thing' }, 2), c.normStep({ id: 's4', text: 'fourth thing' }, 3));
  const sel = src.steps; const prop = c.proposeSplit(sel, 3);
  assert.equal(prop.length, 3); assert.deepEqual(prop.flatMap((p) => p.uids).sort(), sel.map((s) => s.uid).sort()); assert.ok(prop.every((p) => p.title));
  assert.throws(() => c.addDraftOp(s3, P, { op: 'harvest', from: sel.map((s) => ({ build: 'shared', uid: s.uid })), into: [{ title: 'x', uids: [sel[0].uid] }] }), /exactly one/);
  const a = c.applyDraft(c.addDraftOp(s3, P, { op: 'harvest', from: sel.map((s) => ({ build: 'shared', uid: s.uid })), into: prop.map((p, i) => ({ title: p.title, id: `split-part-${i + 1}`, uids: p.uids })) }), P).store;
  assert.equal(a.builds.filter((x) => x.source === 'harvest').length, 3); assert.equal(a.builds.find((x) => x.id === 'shared').steps.length, 0);
});
t('Discard drops the draft, nothing applied', () => { const d = c.addDraftOp(M, P, { op: 'rename-build', id: 'shared', title: 'Nope' }); const x = c.discardDraft(d, P); assert.equal(c.draftOf(x, P).ops.length, 0); assert.equal(x.builds.find((b) => b.id === 'shared').title, 'Shared new'); });
t('a draft op that cannot apply is refused when added', () => assert.throws(() => c.addDraftOp(M, P, { op: 'rename-build', id: 'nope', title: 'x' }), /no build/));

// ------------------------------------------------------------------ progress bars
t('progress per build and per profile', () => {
  const b = c.buildProgress(shared()); assert.deepEqual([b.done, b.total, b.pct, b.active], [1, 2, 50, true]);
  const p = c.profileProgress(M, P); assert.equal(p.builds, 2); assert.equal(p.total, 3); assert.equal(p.pct, 33);
});

// ------------------------------------------------------------------ one profile (Nov 7 2026: every profile merged into `all`)
t('a record naming a retired profile reads as `all`, keeps where it came from, urgency becomes its priority', () => {
  const b = c.normBuild({ id: 'old', title: 'Old', profiles: ['urgent'], order: { urgent: 4 } });
  assert.deepEqual([b.profiles, b.order, b.fromProfile, b.priority], [['all'], { all: 4 }, 'urgent', 'P0']);
  const k = c.normBuild({ id: 'kept', title: 'Kept', profiles: ['side', 'refactor'], order: { side: 1, refactor: 2 }, priority: 'P3' });
  assert.deepEqual([k.profiles, k.order, k.fromProfile, k.priority], [['side', 'all'], { side: 1, all: 2 }, 'refactor', 'P3']);
  assert.equal(c.normBuild({ id: 'n', title: 'N', profiles: ['all'] }).fromProfile, undefined);
  assert.equal(c.resolveProfile('breakroom'), 'all'); assert.equal(c.resolveProfile('side'), 'side');
});
t('the old base main-framework is folded in too: `all` is the base, a main-framework record reads as `all`', () => {
  assert.equal(c.BASE_PROFILE, 'all'); assert.equal(c.resolveProfile('main-framework'), 'all');
  const m = c.normBuild({ id: 'm', title: 'M', profiles: ['main-framework'], order: { 'main-framework': 3 } });
  assert.deepEqual([m.profiles, m.order, m.fromProfile, m.priority], [['all'], { all: 3 }, 'main-framework', undefined]);
  const both = c.normBuild({ id: 'b', title: 'B', profiles: ['main-framework', 'all'], order: { 'main-framework': 3, all: 7 }, fromProfile: 'current' });
  assert.deepEqual([both.profiles, both.order, both.fromProfile], [['all'], { all: 7 }, 'current']);
  assert.deepEqual(c.normBuild({ id: 'd', title: 'D' }).profiles, ['all'], 'a record without profiles lands in the base');
});
t('mergeProfiles keeps ids, statuses and steps, orders by old profile, folds rules and queue meta', () => {
  const raw = { ...c.emptyStore(at), rules: { current: { maxStepMinutes: 25 }, angel: { maxStepMinutes: 30 } }, meta: { queue: { angel: { history: [{ at: '2', text: 'b' }] }, current: { history: [{ at: '1', text: 'a' }] } }, pending: {} },
    builds: [
      { id: 'a1', title: 'A1', status: 'built', profiles: ['angel'], order: { angel: 0 }, notes: [], steps: [step('s1', 'x', { done: true, doneAt: at })] },
      { id: 'c2', title: 'C2', status: 'pending', profiles: ['current'], order: { current: 1 }, notes: [], steps: [] },
      { id: 'c1', title: 'C1', status: 'running', profiles: ['current'], order: { current: 0 }, notes: [], steps: [] },
      { id: 'u1', title: 'U1', status: 'pending', profiles: ['urgent'], order: { urgent: 0 }, notes: [], steps: [], priority: 'P1' },
      { id: 'm1', title: 'M1', status: 'pending', profiles: ['main-framework'], order: { 'main-framework': 0 }, notes: [], steps: [] },
    ] };
  const { store: s, report } = c.mergeProfiles(raw, c.RETIRED_PROFILES, c.MERGED_PROFILE, { now: at });
  assert.equal(report.moved, 5);
  assert.deepEqual(c.buildsOf(s, 'all').map((b) => b.id), ['c1', 'c2', 'u1', 'a1', 'm1']);
  assert.deepEqual(s.builds.map((b) => b.fromProfile ?? ''), ['angel', 'current', 'current', 'urgent', 'main-framework']);
  assert.equal(s.builds.find((b) => b.id === 'u1').priority, 'P1', 'a stored priority is never overwritten');
  assert.equal(s.builds.find((b) => b.id === 'a1').steps[0].done, true);
  assert.deepEqual(Object.keys(s.rules), ['all']); assert.equal(s.rules.all.maxStepMinutes, 25);
  assert.deepEqual(s.meta.queue.all.history.map((h) => h.text), ['a', 'b']);
  const n = c.normalizeStore(s); assert.deepEqual(c.validateStore(n).errors, []);
  assert.equal(c.mergeProfiles(n, c.RETIRED_PROFILES, c.MERGED_PROFILE, { now: at }).report.moved, 0, 'running it again changes nothing');
});

// ------------------------------------------------------------------ the real writers on a temp store (versioned)
const dir = mkdtempSync(join(tmpdir(), 'builds-store-'));
process.env.AXF_BUILDS_STORE = join(dir, 'store.json');
process.env.AXF_BUILD_PROFILE = 'all';
delete process.env.AXF_ORCH_FILE; delete process.env.AXF_PENDING_FILE;
const io = await import('../cli/builds-store.mjs');
io.migrateNow({ sources, by: 'test' });
const pend = await import('../cli/pending.mjs');
// an orchestrator-style write: the profile's orchestrator@1 view with a new build, absorbed back (what orchestrator.mjs does)
const orchAdd = (b) => io.withStore((s) => { const o = c.projectOrchestrator(s, 'all'); o.builds.push(b); return c.absorbOrchestrator(s, 'all', o); }, { by: 'test', action: 'orchestrator:add' });
const orchView = () => c.projectOrchestrator(io.loadStore(), 'all');
orchAdd({ id: 'from-cli', title: 'From CLI', status: 'complete', steps: [{ id: 's1', text: 'one', model: 'Opus', estimate: '5 min', done: true, doneAt: at }] });
t('an orchestrator change lands in the store and shows on the Pending list (no sync step)', () => { const it = pend.loadPending().items.find((x) => x.id === 'from-cli'); assert.equal(it.status, 'complete'); assert.equal(it.subPrompts[0].done, true); });
pend.actPending({ action: 'note', id: 'from-cli', text: 'pending note' });
t('a Pending change lands in the store and shows in the orchestrator', () => assert.ok(orchView().builds.find((x) => x.id === 'from-cli').notes.some((x) => x.text === 'pending note')));
t('rename through the store: id unchanged, empty refused', () => {
  io.withStore((s) => c.applyNow(s, 'all', [{ op: 'rename-build', id: 'from-cli', title: 'Named' }]).store, { by: 'test', action: 'rename' });
  assert.equal(pend.loadPending().items.find((x) => x.id === 'from-cli').title, 'Named');
  assert.throws(() => c.applyNow(io.loadStore(), 'all', [{ op: 'rename-build', id: 'from-cli', title: '' }]), /needs a name/);
});
t('a step is ticked at once from the Builds page (never drafted), and the build status follows', () => {
  const uid = () => io.loadStore().builds.find((x) => x.id === 'from-cli').steps[0].uid;
  io.withStore((s) => c.applyNow(s, 'all', [{ op: 'step-done', build: 'from-cli', uid: uid(), done: false }]).store, { by: 'test', action: 'tick' });
  let b = io.loadStore().builds.find((x) => x.id === 'from-cli'); assert.equal(b.steps[0].done, false); assert.equal(b.status, 'running');
  assert.equal(orchView().builds.find((x) => x.id === 'from-cli').steps[0].done, false);
  io.withStore((s) => c.applyNow(s, 'all', [{ op: 'step-done', build: 'from-cli', uid: uid(), done: true }]).store, { by: 'test', action: 'tick' });
  b = io.loadStore().builds.find((x) => x.id === 'from-cli'); assert.equal(b.steps[0].done, true); assert.equal(b.status, 'landing'); assert.ok(b.steps[0].doneAt); // done-means-merged@1: every step done = landing until merged
  assert.throws(() => c.addDraftOp(io.loadStore(), 'all', { op: 'step-done', build: 'from-cli', uid: uid() }), /unknown draft op/);
  assert.throws(() => c.applyNow(io.loadStore(), 'all', [{ op: 'step-done', build: 'from-cli', uid: 'nope' }]), /no step/);
});
t('every write is versioned in the journal and can be restored', () => {
  const s = io.loadStore(); assert.ok(s.rev >= 4, `rev ${s.rev}`);
  const h = io.journalOf('from-cli'); assert.ok(h.length >= 3);
  const first = h[0].rev; io.restoreBuild('from-cli', first, 'test');
  assert.equal(io.loadStore().builds.find((x) => x.id === 'from-cli').title, 'From CLI');
  assert.ok(readdirSync(io.journalDir()).some((f) => f.endsWith('.jsonl')));
});
io.withStore((s) => c.addDraftOp(s, 'all', { op: 'rename-build', id: 'shared', title: 'Draft name' }), { by: 'test', action: 'draft' });
t('draft survives a reload, Apply writes it', () => { assert.equal(c.draftOf(io.loadStore(), 'all').ops.length, 1); io.applyDraftNow('all', 'test'); assert.equal(io.loadStore().builds.find((x) => x.id === 'shared').title, 'Draft name'); assert.equal(c.draftOf(io.loadStore(), 'all').ops.length, 0); });
t('the store on disk leaves out an unchanged default breakdown', () => { const raw = JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8')); assert.ok(raw.builds.some((b) => !('defaultSteps' in b))); });

// ------------------------------------------------------------------ step dependencies and claims (build-pipeline@1, Nov 13 2026)
const CLAIM = { runId: 'run-1', slot: 'slot-7', account: 'mossesx-max-', branch: 'claude/dep--s2', at: '2026-11-13T10:00:00.000Z', model: 'Opus' };
const depBuild = (extra = {}) => c.normBuild({ id: 'dep', title: 'Dep', profiles: ['all'], order: { all: 0 }, status: 'running', steps: [
  step('s1', 'first'), step('s2', 'second', { after: [], claim: CLAIM }), step('s3', 'third', { after: ['s1', 's2', 's3', 's3'] }), step('s4', 'fourth', { done: true, doneAt: at, claim: CLAIM }),
], ...extra }, { now: at });
t('normStep keeps after and claim; absent after stays absent (old steps are implicitly sequential)', () => {
  const b = depBuild();
  assert.equal('after' in b.steps[0], false, 'no after added to an old step');
  assert.deepEqual(b.steps[1].after, []); assert.deepEqual(b.steps[2].after, ['s1', 's2'], 'self and duplicates dropped');
  assert.deepEqual(b.steps[1].claim, { ...CLAIM, expiresAt: '2026-11-13T10:45:00.000Z' });
  assert.equal('claim' in b.steps[3], false, 'a done step carries no claim');
});
t('validateStore: a clean dependency set passes; unknown ids, self, a wrong claim model and cycles are named', () => {
  const s = { ...c.emptyStore(at), builds: [depBuild()] };
  assert.deepEqual(c.validateStore(s).errors, []);
  const bad = JSON.parse(JSON.stringify(s));
  bad.builds[0].steps[2].after = ['zz', 's3']; bad.builds[0].steps[1].claim.model = 'Fable';
  const msgs = c.validateStore(bad).errors.map((e) => `${e.path} ${e.message}`).join('\n');
  assert.match(msgs, /steps\[2\]\.after "zz" is not a step/); assert.match(msgs, /never waits on itself/); assert.match(msgs, /claim\.model "Fable" is not the step's pinned model Opus/);
  const cyc = { ...c.emptyStore(at), builds: [c.normBuild({ id: 'cyc', title: 'C', steps: [step('s1', 'a', { after: ['s3'] }), step('s2', 'b'), step('s3', 'c', { after: ['s2'] })] })] };
  assert.deepEqual(c.dependencyCycles(cyc.builds[0]), [['s1', 's3', 's2', 's1']], 'the implicit previous-step edge (s2 → s1) closes the cycle');
  assert.match(c.validateStore(cyc).errors.map((e) => e.message).join('\n'), /dependency cycle: s1 → s3 → s2 → s1/);
  assert.deepEqual(c.dependencyCycles(depBuild()), []);
});
t('the orchestrator export carries after and claim, and a write from older code (no after) keeps them', () => {
  const s = { ...c.emptyStore(at), builds: [depBuild()] };
  const doc = c.projectOrchestrator(s, 'all');
  assert.deepEqual(doc.builds[0].steps[1].after, []); assert.equal(doc.builds[0].steps[1].claim.runId, 'run-1'); assert.equal('after' in doc.builds[0].steps[0], false);
  const old = JSON.parse(JSON.stringify(doc)); for (const st of old.builds[0].steps) { delete st.after; delete st.claim; } old.builds[0].steps[2].note = 'edited by old code';
  const back = c.absorbOrchestrator(s, 'all', old, { now: '2026-11-13T11:00:00.000Z', by: 'test' }).builds[0];
  assert.deepEqual(back.steps[2].after, ['s1', 's2']); assert.equal(back.steps[2].note, 'edited by old code'); assert.equal(back.steps[1].claim.runId, 'run-1');
});
t('dependsOn is an input alias stored as after; parallel is kept only as never; the export and the merge carry it', () => {
  const b = c.normBuild({ id: 'alias', title: 'A', profiles: ['all'], order: { all: 0 }, steps: [
    step('s1', 'a', { parallel: 'auto' }), step('s2', 'b', { dependsOn: ['s1'], parallel: 'never' }), step('s3', 'c', { dependsOn: ['s1'], after: [], parallel: 'maybe' }),
  ] }, { now: at });
  assert.equal('parallel' in b.steps[0], false, 'auto is the default and is not stored');
  assert.deepEqual(b.steps[1].after, ['s1']); assert.equal('dependsOn' in b.steps[1], false); assert.equal(b.steps[1].parallel, 'never');
  assert.deepEqual(b.steps[2].after, [], 'after wins over dependsOn when both are given'); assert.equal('parallel' in b.steps[2], false, 'an unknown mode is dropped');
  const s = { ...c.emptyStore(at), builds: [b] };
  assert.deepEqual(c.validateStore(s).errors, []);
  const bad = JSON.parse(JSON.stringify(s)); bad.builds[0].steps[0].dependsOn = ['s2']; bad.builds[0].steps[1].parallel = 'sometimes';
  const msgs = c.validateStore(bad).errors.map((e) => `${e.path} ${e.message}`).join('\n');
  assert.match(msgs, /steps\[0\]\.dependsOn is an input alias/); assert.match(msgs, /steps\[1\]\.parallel "sometimes" is not one of auto, never/);
  const doc = c.projectOrchestrator(s, 'all');
  assert.equal(doc.builds[0].steps[1].parallel, 'never'); assert.equal('parallel' in doc.builds[0].steps[0], false);
  const older = JSON.parse(JSON.stringify(b)); delete older.steps[1].parallel; older.steps[1].updatedAt = '2026-10-30T09:00:00.000Z';
  assert.equal(m.mergeBuild(older, b).steps[1].parallel, 'never');
});
t('newer-wins merge: a released claim on the newer copy wins; a claim on the newer copy survives an older copy without one', () => {
  const a = depBuild(); const b = JSON.parse(JSON.stringify(a));
  delete b.steps[1].claim; b.steps[1].updatedAt = '2026-11-13T12:00:00.000Z'; b.steps[1].rev = 2;
  assert.equal('claim' in m.mergeBuild(a, b).steps[1], false);
  const older = JSON.parse(JSON.stringify(a)); delete older.steps[1].claim; older.steps[1].updatedAt = '2026-10-30T09:00:00.000Z';
  assert.equal(m.mergeBuild(older, a).steps[1].claim.runId, 'run-1'); assert.deepEqual(m.mergeBuild(older, a).steps[2].after, ['s1', 's2']);
});

t('migrateStepDeps: older builds get no dependency list, a stray dependsOn moves to after, meta.versions stamped once', () => {
  const raw = { ...c.emptyStore(at), builds: [
    { id: 'old', title: 'Old', steps: [step('s1', 'a'), step('s2', 'b')] },
    { id: 'stray', title: 'Stray', steps: [step('s1', 'a'), step('s2', 'b', { dependsOn: ['s1'] })] },
  ] };
  const r = c.migrateStepDeps(raw, { now: at, by: 'test' });
  assert.equal(r.store.builds[0].steps.some((x) => 'after' in x || 'dependsOn' in x), false, 'old steps stay sequential');
  assert.deepEqual(r.store.builds[1].steps[1].after, ['s1']);
  assert.deepEqual(r.report, { builds: 2, steps: 4, withDeps: 1, aliasMoved: 1, stamped: true, version: c.STEP_DEPS_VERSION });
  assert.deepEqual(r.store.meta.versions.stepDeps, { version: 1, at, by: 'test' });
  assert.deepEqual(c.normalizeStore(r.store).meta.versions, r.store.meta.versions, 'versions survive normalisation');
  assert.equal(c.migrateStepDeps(r.store, { now: '2026-12-01T00:00:00.000Z' }).report.stamped, false, 'second run is a no-op');
  assert.equal('versions' in c.normalizeStore(c.emptyStore(at)).meta, false, 'an unstamped store carries no versions');
});
t('stepDepsReport (verify): names a dependsOn on a missing step and every cycle', () => {
  const s = { ...c.emptyStore(at), builds: [depBuild(),
    c.normBuild({ id: 'miss', title: 'M', steps: [step('s1', 'a'), step('s2', 'b', { after: ['s9'] })] }),
    c.normBuild({ id: 'cyc', title: 'C', steps: [step('s1', 'a', { after: ['s3'] }), step('s2', 'b'), step('s3', 'c', { after: ['s2'] })] })] };
  const r = c.stepDepsReport(s);
  assert.deepEqual(r.missing, [{ build: 'miss', step: 's2', missing: 's9' }]);
  assert.deepEqual(r.cycles, [{ build: 'cyc', cycle: ['s1', 's3', 's2', 's1'] }]);
  assert.equal(r.withDeps, 3);
  assert.deepEqual(c.stepDepsReport({ builds: [depBuild()] }).missing, []);
});
t('builds-store migrateStepDepsNow writes one journalled stamp; a second run writes nothing', () => {
  const r1 = io.migrateStepDepsNow('test'); assert.equal(r1.report.stamped, true);
  assert.equal(io.loadStore().meta.versions.stepDeps.version, c.STEP_DEPS_VERSION);
  const lines = readdirSync(io.journalDir()).flatMap((f) => readFileSync(join(io.journalDir(), f), 'utf8').trim().split('\n')).map((l) => JSON.parse(l));
  assert.equal(lines.filter((l) => l.action === 'migrate-step-deps').length, 1);
  const r2 = io.migrateStepDepsNow('test'); assert.equal(r2.report.stamped, false); assert.equal(r2.rev, r1.rev);
});

// no status file (Nov 25 2026): a status write is one build's row, a status read is a page of rows or a short summary
await (async () => {
  const { existsSync: there, readdirSync: ls } = await import('node:fs');
  const { dirname: dir } = await import('node:path');
  io.withStore((s) => { for (let i = 0; i < 7; i += 1) s.builds.push({ id: `row-${i}`, title: `Row ${i}`, status: i < 5 ? 'pending' : 'running', profile: 'all', updatedAt: `2026-11-25T10:0${i}:00.000Z`, steps: [{ id: 's1', text: 'one' }], notes: [{ text: 'n', at: '2026-11-25T10:00:00.000Z' }] }); return s; }, { by: 'test', action: 'add' });
  t('withBuild changes one build (status, note, branch, PR) as one journalled change', () => {
    const w = io.withBuild('row-0', (b) => { b.branch = 'claude/row-0'; b.pr = '#5'; b.notes.push({ text: 'linked', at: '2026-11-25T11:00:00.000Z' }); }, { by: 'test', action: 'link' });
    assert.deepEqual(w.changes.map((x) => x.id), ['row-0']); assert.equal(w.build.pr, '#5'); assert.equal(io.readBuild('row-0').branch, 'claude/row-0'); assert.equal(io.readBuild('nope'), null);
    assert.throws(() => io.withBuild('nope', () => {}, { by: 'test' }), /no build/);
  });
  t('queryBuilds pages by status and project: rows without steps or notes, totals and counts', () => {
    const all = io.loadStore().builds.filter((b) => !b.deleted);
    const p1 = io.queryBuilds({ status: 'pending', project: 'all', limit: 2 });
    const pend = all.filter((b) => b.status === 'pending' && b.profiles.includes('all'));
    assert.equal(p1.$axf, 'builds-page@1'); assert.equal(p1.total, pend.length); assert.equal(p1.items.length, 2); assert.equal(p1.limit, 2); assert.equal(p1.offset, 0); assert.equal(p1.next, 2);
    assert.ok(p1.items.every((r) => r.status === 'pending' && typeof r.steps === 'number' && !('notes' in r)));
    const p2 = io.queryBuilds({ status: 'pending', project: 'all', limit: 2, offset: 2 });
    assert.equal(p2.offset, 2); assert.ok(!p2.items.some((r) => p1.items.some((q) => q.id === r.id)));
    const seen = []; for (let off = 0; off !== null;) { const p = io.queryBuilds({ status: ['pending', 'running'], limit: 3, offset: off }); seen.push(...p.items.map((r) => r.id)); off = p.next; }
    assert.deepEqual(seen.slice().sort(), all.filter((b) => ['pending', 'running'].includes(b.status)).map((b) => b.id).sort());
    assert.equal(p1.counts.pending, pend.length); assert.equal(Object.values(io.queryBuilds({}).counts).reduce((a, n) => a + n, 0), all.length);
    assert.equal(io.queryBuilds({ limit: 100000 }).limit, io.QUERY_MAX); assert.equal(io.queryBuilds({ project: 'no-such-project' }).total, 0);
  });
  t('pipelineSummary: counts, the queued build and the running rows, a few KB whatever the store holds', () => {
    const sum = io.pipelineSummary();
    assert.equal(sum.$axf, 'pipeline-summary@1'); assert.equal(sum.total, io.loadStore().builds.filter((b) => !b.deleted).length); assert.ok(sum.running.some((r) => r.id === 'row-5')); assert.ok(sum.counts.running >= 2);
    assert.ok(!JSON.stringify(sum).includes('"notes"'));
  });
  t('no orchestrator.json status file is written by any of it, and none is an export', () => {
    assert.deepEqual(io.orchestratorExports(io.loadStore()), []);
    assert.ok(!ls(dir(io.storeFile())).some((f) => f.endsWith('orchestrator.json')));
    assert.ok(!there(new URL('../../_claude/builds/profiles/all/orchestrator.json', import.meta.url)));
  });
})();

// builds-journal@1: the real journal lives on the hub, so CI reads the fixture journal (framework/spec/fixtures-journal)
// through AXF_BUILDS_JOURNAL in a child process (this one is pinned to a test store); no 70 MB part is needed. The
// child gets an empty data-store folder, so it is in local mode on a host whose builds store is cut over to axf-data too
t('history reads the journal home (fixture journal through AXF_BUILDS_JOURNAL)', () => {
  const env = { ...process.env, AXF_BUILDS_JOURNAL: fileURLToPath(new URL('./fixtures-journal', import.meta.url)), AXF_DATA_STORE_DIR: mkdtempSync(join(tmpdir(), 'axf-journal-mode-')), AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0' };
  delete env.AXF_BUILDS_STORE;
  const code = `const io = await import(${JSON.stringify(new URL('../cli/builds-store.mjs', import.meta.url).href)}); console.log(JSON.stringify({ mode: io.journalMode(), dir: io.journalDir(), h: io.journalOf('journal-fixture').map((x) => x.rev) }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(o.mode, 'explicit'); assert.ok(o.dir.endsWith('fixtures-journal')); assert.deepEqual(o.h, [1, 2]);
});

// builds-journal@1 relocation: a write goes to the journal home (here an explicit folder; the hub's <data root>/builds/journal
// works the same), never the repo; history reads it back; the pointer and verify see a changed sealed part
t('a journal write lands in the home, history reads it back, verify catches a changed sealed part', () => {
  const home = mkdtempSync(join(tmpdir(), 'axf-journal-home-')); const data = mkdtempSync(join(tmpdir(), 'axf-journal-data-'));
  const env = { ...process.env, AXF_BUILDS_JOURNAL: home, AXF_DATA_DIR: data, AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0' };
  delete env.AXF_BUILDS_STORE;
  const mod = JSON.stringify(new URL('../cli/builds-store.mjs', import.meta.url).href);
  const code = `const io = await import(${mod}); const c = await import(${JSON.stringify(new URL('../plan/builds-store-core.mjs', import.meta.url).href)});
    io.withStore((s) => { s.builds.push(c.normBuild({ id: 'journal-move', title: 'Journal move', profile: 'all', steps: [{ id: 's1', title: 'one' }] })); return s; }, { by: 'test', action: 'write' });
    const fs = await import('node:fs'); const files = fs.readdirSync(io.journalDir()).filter((f) => f.endsWith('.jsonl'));
    const p = io.journalPointer(io.journalDir()); const ok = io.verifyJournal(p, io.journalDir()).ok;
    const k = Object.keys(p.parts)[0]; const sealed = { ...p, parts: { [k]: { ...p.parts[k], sealed: true, sha256: 'x' } } };
    console.log(JSON.stringify({ mode: io.journalMode(), dir: io.journalDir(), files, h: io.journalOf('journal-move').length, ok, bad: io.verifyJournal(sealed, io.journalDir()).failed.length }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(o.mode, 'explicit'); assert.equal(o.dir, home); assert.ok(o.files.length === 1, `files ${o.files}`);
  assert.equal(o.h, 1); assert.equal(o.ok, true); assert.equal(o.bad, 1);
  assert.ok(readdirSync(join(data, '_claude/builds')).every((f) => f !== 'journal'), 'nothing journalled next to the store');
});

// ------------------------------------------------------------------ demo-build@1: the test-build sandbox
t('demo: the tag comes from the id, never from the record', () => {
  const d = c.normBuild({ id: 'demo-crash', title: 'Demo crash', steps: [step('s1', 'x')] }, { now: at });
  assert.equal(d.demo, true);
  const real = c.normBuild({ id: 'skins', title: 'Skins', demo: true, steps: [] }, { now: at });
  assert.equal('demo' in real, false, 'a real build never gets the tag by writing it');
  assert.equal(c.isDemo(d), true); assert.equal(c.isDemo(real), false);
  assert.equal(c.isDemoId('demo-'), false); assert.equal(c.isDemoId('demonstration'), false); assert.equal(c.isDemoId('demo-a'), true);
});
t('demo: validateStore refuses a tag that disagrees with the id', () => {
  const s = c.normalizeStore({ ...c.emptyStore(at), builds: [c.normBuild({ id: 'demo-ok', title: 'ok', steps: [step('s1', 'x')] }, { now: at }), c.normBuild({ id: 'real', title: 'real', steps: [] }, { now: at })] });
  assert.deepEqual(c.validateStore(s).errors, []);
  const bad = JSON.parse(JSON.stringify(s));
  bad.builds[0].demo = false; bad.builds[1].demo = true;
  const paths = c.validateStore(bad).errors.map((e) => e.path);
  assert.ok(paths.includes('builds[0](demo-ok).demo') && paths.includes('builds[1](real).demo'), paths.join(', '));
  const missing = JSON.parse(JSON.stringify(s)); delete missing.builds[0].demo;
  assert.ok(c.validateStore(missing).errors.some((e) => e.path === 'builds[0](demo-ok).demo'), 'a demo- id without the tag is named');
});
t('demo: the projections mark it and an absorb never grants it', () => {
  const s = c.normalizeStore({ ...c.emptyStore(at), builds: [c.normBuild({ id: 'demo-ok', title: 'ok', steps: [step('s1', 'x')] }, { now: at }), c.normBuild({ id: 'real', title: 'real', steps: [step('s1', 'y')] }, { now: at })] });
  const o = c.projectOrchestrator(s, 'all');
  assert.equal(o.builds.find((b) => b.id === 'demo-ok').demo, true); assert.equal('demo' in o.builds.find((b) => b.id === 'real'), false);
  const p = c.projectPending(s, 'all');
  assert.equal(p.items.find((b) => b.id === 'demo-ok').demo, true); assert.equal('demo' in p.items.find((b) => b.id === 'real'), false);
  // an orchestrator file that claims demo on a real build, or drops it on a demo build, changes nothing
  o.builds.find((b) => b.id === 'real').demo = true; delete o.builds.find((b) => b.id === 'demo-ok').demo;
  const back = c.normalizeStore(c.absorbOrchestrator(s, 'all', o, { now: at }));
  assert.equal('demo' in back.builds.find((b) => b.id === 'real'), false); assert.equal(back.builds.find((b) => b.id === 'demo-ok').demo, true);
  // a pending file without the mark is not a change
  const p2 = JSON.parse(JSON.stringify(p)); delete p2.items.find((b) => b.id === 'demo-ok').demo;
  const back2 = c.absorbPending(s, 'all', p2, null, { now: at });
  assert.equal(back2.builds.find((b) => b.id === 'demo-ok').updatedAt, s.builds.find((b) => b.id === 'demo-ok').updatedAt, 'not touched');
  assert.deepEqual(c.validateStore(c.normalizeStore(back2)).errors, []);
});
t('demo: the guard refuses a demo write that touches a real build', () => {
  const s = c.normalizeStore({ ...c.emptyStore(at), builds: [c.normBuild({ id: 'demo-ok', title: 'ok', steps: [] }, { now: at }), c.normBuild({ id: 'real', title: 'real', steps: [] }, { now: at })] });
  const only = JSON.parse(JSON.stringify(s)); only.builds[0].status = 'queued';
  assert.deepEqual(c.demoViolations(s, only), [], 'a demo build may change');
  const both = JSON.parse(JSON.stringify(only)); both.builds[1].status = 'queued';
  assert.deepEqual(c.demoViolations(s, both).map((x) => x.id), ['real'], 'a real build may not');
  const added = JSON.parse(JSON.stringify(s)); added.builds.push(c.normBuild({ id: 'new-real', title: 'n', steps: [] }, { now: at }));
  assert.deepEqual(c.demoViolations(s, added).map((x) => x.id), ['new-real'], 'nor be added');
  const gone = JSON.parse(JSON.stringify(s)); gone.builds = gone.builds.filter((b) => b.id !== 'real');
  assert.deepEqual(c.demoViolations(s, gone).map((x) => x.id), ['real'], 'nor removed');
  assert.deepEqual(c.demoViolations(s, s), [], 'nothing changed: nothing refused');
});
t('demo: the IO guard refuses the write whole (nothing saved) and --demo on the CLI goes through it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-demo-'));
  const env = { ...process.env, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: '0' };
  const io = fileURLToPath(new URL('../cli/builds-store.mjs', import.meta.url));
  const code = `import * as io from ${JSON.stringify(io)}; import * as c from ${JSON.stringify(fileURLToPath(new URL('../plan/builds-store-core.mjs', import.meta.url)))};
    const at = '2026-11-17T20:00:00.000Z';
    io.withStore((s) => { s.builds.push(c.normBuild({ id: 'demo-ok', title: 'ok', steps: [] }, { now: at }), c.normBuild({ id: 'real', title: 'real', steps: [] }, { now: at })); return s; }, { by: 't' });
    let refused = ''; try { io.withStore((s) => { for (const b of s.builds) b.status = 'queued'; return s; }, { by: 't', demo: true, action: 'demo-test' }); } catch (e) { refused = e.code + ':' + (e.builds || []).join(','); }
    const after = io.loadStore();
    const okWrite = io.withStore((s) => { s.builds.find((b) => b.id === 'demo-ok').status = 'queued'; return s; }, { by: 't', demo: true });
    console.log(JSON.stringify({ refused, statuses: after.builds.map((b) => [b.id, b.status]), rev: after.rev, okRev: okWrite.rev, okStatus: io.loadStore().builds.find((b) => b.id === 'demo-ok').status }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(o.refused, 'not-demo-build:real');
  assert.deepEqual(o.statuses, [['demo-ok', 'pending'], ['real', 'pending']], 'the refused write saved nothing, not even the demo build');
  assert.equal(o.okRev, o.rev + 1); assert.equal(o.okStatus, 'queued');
  const cli = (args) => spawnSync(process.execPath, [io, ...args, '--json'], { env, encoding: 'utf8' });
  const d1 = JSON.parse(cli(['demo', 'demo-ok']).stdout); assert.equal(d1.ok, true); assert.equal(d1.demo, true);
  const d2 = cli(['demo', 'real']); assert.equal(d2.status, 1); assert.equal(JSON.parse(d2.stdout).ok, false);
  const s1 = cli(['set-status', 'real', 'queued', '--demo']); assert.notEqual(s1.status, 0, 'set-status --demo on a real build is refused');
  assert.equal(JSON.parse(cli(['verify']).stdout).demo.builds.join(','), 'demo-ok');
});

// ------------------------------------------------------------------ build-id@1: one id for the plan and its build
t('build-id: findBuild resolves the id, then the alias, then a stored planRef (old builds only)', () => {
  const s = c.normalizeStore({ builds: [{ id: 'sent-before', title: 'a', planRef: 'plan-item-ab12' }, { id: 'plan-item-ab12', title: 'the id wins' }, { id: 'other', title: 'b', planRef: 'only-a-ref' }] });
  assert.equal(c.findBuild(s, 'plan-item-ab12').title, 'the id wins'); assert.equal(c.findBuild(s, 'only-a-ref').id, 'other'); assert.equal(c.findBuild(s, ''), null); assert.equal(c.findBuild(s, 'nope'), null);
});
t('build-id: migrateBuildId stamps once, rewrites no record, reports the aliases kept', () => {
  const raw = { builds: [{ id: 'a', title: 'a', planRef: 'a' }, { id: 'b', title: 'b', planRef: 'item-x' }, { id: 'c', title: 'c' }] };
  const one = c.migrateBuildId(raw, { now: at, by: 't' });
  assert.equal(one.report.stamped, true); assert.equal(one.report.since, at); assert.equal(one.report.aliasKept, 1); assert.equal(one.report.sharedId, 2); assert.deepEqual(one.report.badIds, []);
  assert.deepEqual(one.store.builds.map((b) => [b.id, b.planRef]), [['a', 'a'], ['b', 'item-x'], ['c', '']]);
  assert.equal(c.buildIdSince(one.store), at); assert.equal(c.buildIdSince(c.normalizeStore(raw)), '');
  const two = c.migrateBuildId(one.store, { now: '2027-01-01T00:00:00.000Z' }); assert.equal(two.report.stamped, false); assert.equal(two.report.since, at);
  assert.deepEqual(c.validateStore(c.normalizeStore(JSON.parse(JSON.stringify(one.store)))).errors.filter((e) => !/order|profiles/.test(e.path)), []);
});
t('build-id: planRef is a read-only alias (kept on old records, never changed, no second id on a new record)', () => {
  const before = c.normalizeStore({ builds: [{ id: 'old', title: 'o', planRef: 'item-1' }, { id: 'plain', title: 'p' }] });
  const after = JSON.parse(JSON.stringify(before));
  after.builds[0].planRef = 'item-2'; after.builds[1].planRef = 'gained'; after.builds.push(c.normBuild({ id: 'new-epic', title: 'e', planRef: 'new-epic' }), c.normBuild({ id: 'new-build', title: 'n', planRef: 'another-id' }));
  const r = c.enforceBuildId(before, after);
  assert.deepEqual(r.store.builds.map((b) => [b.id, b.planRef]), [['old', 'item-1'], ['plain', ''], ['new-epic', 'new-epic'], ['new-build', '']]);
  assert.deepEqual(r.refused.map((x) => [x.id, x.field]), [['old', 'planRef'], ['plain', 'planRef'], ['new-build', 'planRef']]);
  assert.equal(c.enforceBuildId(before, before).store, before, 'an unchanged store is returned as it is');
});
t('build-id: rejected is a status with a reason, sticky until a person un-rejects', () => {
  assert.ok(c.STATUSES.includes('rejected'));
  const rejection = { reason: 'not-from-plan-studio', detail: 'No Plan Studio record for "x".', at, by: 'gate', from: 'pending' };
  const before = c.normalizeStore({ builds: [{ id: 'x', title: 'x', status: 'rejected', rejection }, { id: 'y', title: 'y', status: 'pending' }] });
  assert.equal(before.builds[0].rejection.reason, 'not-from-plan-studio'); assert.equal(before.builds[1].rejection, undefined);
  const move = (fn) => { const a = JSON.parse(JSON.stringify(before)); fn(a); return a; };
  const back = c.enforceBuildId(before, move((a) => { a.builds[0].status = 'queued'; delete a.builds[0].rejection; }));
  assert.equal(back.store.builds[0].status, 'rejected'); assert.equal(back.store.builds[0].rejection.reason, 'not-from-plan-studio'); assert.match(back.refused[0].why, /person/);
  const person = c.enforceBuildId(before, move((a) => { a.builds[0].status = 'pending'; }), { unreject: true });
  assert.equal(person.store.builds[0].status, 'pending'); assert.equal(person.store.builds[0].rejection, undefined); assert.deepEqual(person.refused, []);
  const bare = c.enforceBuildId(before, move((a) => { a.builds[1].status = 'rejected'; }));
  assert.equal(bare.store.builds[1].status, 'pending'); assert.match(bare.refused[0].why, /says why/);
  const ok = c.enforceBuildId(before, move((a) => { a.builds[1].status = 'rejected'; a.builds[1].rejection = { ...rejection, reason: 'bad-format' }; }));
  assert.equal(ok.store.builds[1].status, 'rejected'); assert.deepEqual(ok.refused, []);
  assert.ok(c.validateStore({ ...before, builds: [{ ...before.builds[0], rejection: undefined }] }).errors.some((e) => /rejection/.test(e.path)));
});
t('build-id: meta.rejected keeps the refused requests that cannot be a row (keyed by ref, newest 200)', () => {
  const s = c.normalizeStore({ meta: { rejected: [{ ref: 'r-1', reason: 'missing-id', title: 'No id', at }, { ref: 'r-1', reason: 'repeat', at }, { reason: 'repeat', at }, { ref: 'r-2', reason: 'nope' }, { ref: 'r-3', reason: 'repeat', id: 'done-one', at, unrejected: { at, by: 'Brett' } }] } });
  assert.deepEqual(s.meta.rejected.map((r) => [r.ref, r.reason]), [['r-1', 'missing-id'], ['r-3', 'repeat']]); assert.equal(s.meta.rejected[1].unrejected.by, 'Brett');
  assert.equal(c.normalizeStore({}).meta.rejected, undefined);
});
t('build-id: the real writer keeps planRef and the rejected status through withStore; the migration is journalled once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-bid-'));
  const env = { ...process.env, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILD_IDS_DIR: join(dir, 'ids'), AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: '0' };
  const io = fileURLToPath(new URL('../cli/builds-store.mjs', import.meta.url));
  const code = `import * as io from ${JSON.stringify(io)}; import * as c from ${JSON.stringify(fileURLToPath(new URL('../plan/builds-store-core.mjs', import.meta.url)))};
    const at = '2026-11-30T10:00:00.000Z';
    io.withStore((s) => { s.builds.push(c.normBuild({ id: 'old-one', title: 'old', steps: [], createdAt: at }, { now: at })); return s; }, { by: 't' });
    const m1 = await io.migrateBuildIdNow('t'); const m2 = await io.migrateBuildIdNow('t');
    const rj = { reason: 'not-from-plan-studio', at, by: 'gate', from: 'pending' };
    io.withStore((s) => { s.builds.push(c.normBuild({ id: 'made-up', title: 'm', steps: [], planRef: 'second-id' }, { now: at })); return s; }, { by: 't' });
    io.withStore((s) => { const b = c.findBuild(s, 'made-up'); b.status = 'rejected'; b.rejection = rj; return s; }, { by: 'gate', action: 'reject' });
    const r1 = io.withStore((s) => { c.findBuild(s, 'made-up').status = 'queued'; return s; }, { by: 'dispatcher' });
    const mid = io.loadStore().builds.find((b) => b.id === 'made-up');
    io.withStore((s) => { const b = c.findBuild(s, 'made-up'); b.status = 'pending'; return s; }, { by: 'Brett', action: 'unreject', unreject: true });
    const end = io.loadStore().builds.find((b) => b.id === 'made-up');
    const ids = await import(${JSON.stringify(fileURLToPath(new URL('../cli/build-id.mjs', import.meta.url)))});
    console.log(JSON.stringify({ m1: m1.report, m2: m2.report, planRef: mid.planRef, mid: mid.status, why: mid.rejection?.reason, refused: r1.refused.length, end: end.status, endRj: end.rejection ?? null, legacy: ids.readRecord('old-one')?.origin, madeUp: ids.readRecord('made-up'), journal: io.journalOf('old-one').length >= 0 }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(o.m1.stamped, true); assert.equal(o.m1.legacyWrote, 1); assert.equal(o.m2.legacyWrote, 0); assert.equal(o.m2.legacyKept, 1); assert.equal(o.m2.since, o.m1.since);
  assert.equal(o.legacy, 'legacy'); assert.equal(o.madeUp, null, 'a build made after the rule gets no legacy record');
  assert.equal(o.planRef, ''); assert.equal(o.mid, 'rejected'); assert.equal(o.why, 'not-from-plan-studio'); assert.equal(o.refused, 1);
  assert.equal(o.end, 'pending'); assert.equal(o.endRj, null);
  const jd = join(dir, 'store.journal');
  const lines = readdirSync(jd).filter((f) => f.endsWith('.jsonl')).flatMap((f) => readFileSync(join(jd, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  assert.equal(lines.filter((l) => l.action === 'migrate-build-id').length, 1, 'the migration is one journal line');
});

// ------------------------------------------------------------------ stopped stays stopped (Dec 1 2026)
t('stopped stays stopped: three stopped builds sent back to pending are held where they are, by every writer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-stopped-'));
  const env = { ...process.env, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILD_IDS_DIR: join(dir, 'ids'), AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: '0' };
  const io = fileURLToPath(new URL('../cli/builds-store.mjs', import.meta.url));
  const coreUrl = JSON.stringify(fileURLToPath(new URL('../plan/builds-store-core.mjs', import.meta.url)));
  const run = (code) => { const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import * as io from ${JSON.stringify(io)}; import * as c from ${coreUrl};\n${code}`], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').pop()); };
  const cli = (args) => spawnSync(process.execPath, [io, ...args, '--json'], { env, encoding: 'utf8' });
  const row = `(id) => { const b = io.loadStore().builds.find((x) => x.id === id); return { id, status: b.status, failedFrom: b.failedFrom || '', heldAt: b.pipeline?.heldAt || '', heldBy: b.pipeline?.heldBy || '', heldWhy: b.pipeline?.heldWhy || '', notes: b.notes.map((n) => n.text) }; }`;
  // the Dec 1 case: one build stopped while building, one stopped while its CI ran (failed there), one built and waiting to land
  run(`const at = '2026-12-01T09:00:00.000Z';
    io.withStore((s) => { for (const id of ['stop-a', 'stop-b', 'stop-c', 'waits']) s.builds.push(c.normBuild({ id, title: id, flow: 'pipeline-2', status: 'pending', steps: [{ id: 's1', text: 'x', model: 'Opus' }], createdAt: at }, { now: at })); return s; }, { by: 't' });
    for (const id of ['stop-a', 'stop-b', 'stop-c', 'waits']) io.setFlowStatus(id, 'split', { by: 't' });
    io.setFlowStatus('stop-a', 'building', { by: 't' });
    io.withStore((s) => { const b = c.findBuild(s, 'stop-b'); b.status = 'running-ci'; b.emergency = { at, by: 'Brett' }; const x = c.findBuild(s, 'stop-c'); x.status = 'build-complete'; x.hand = { at, by: 'Brett' }; return s; }, { by: 't' });
    io.setFlowStatus('stop-b', 'failed', { by: 'watchdog', why: 'session stopped' });
    console.log('{}');`);
  const f = cli(['flow', 'stop-a', 'pending', '--by', 'claude-overnight']);
  assert.equal(f.status, 1, 'flow <id> pending on a started build is refused'); assert.equal(JSON.parse(f.stdout).ok, false); assert.match(JSON.parse(f.stdout).error, /held/);
  const st = cli(['set-status', 'stop-b', 'pending', '--by', 'claude-overnight']);
  assert.equal(st.status, 1, 'set-status pending on a started build is refused'); assert.equal(JSON.parse(st.stdout).status, 'failed'); assert.match(JSON.parse(st.stdout).why, /held/);
  const o = run(`const r = io.withStore((s) => { const b = c.findBuild(s, 'stop-c'); b.status = 'pending'; b.title = 'rewritten'; return s; }, { by: 'reconciler' });
    const w = io.withStore((s) => { c.findBuild(s, 'waits').status = 'pending'; return s; }, { by: 'reconciler' });
    const row = ${row};
    console.log(JSON.stringify({ a: row('stop-a'), b: row('stop-b'), c: row('stop-c'), title: io.loadStore().builds.find((x) => x.id === 'stop-c').title, held: r.heldInstead.map((x) => x.id), waitsHeld: w.heldInstead.length, waits: row('waits') }));`);
  assert.deepEqual([o.a.status, o.b.status, o.b.failedFrom, o.c.status], ['building', 'failed', 'running-ci', 'build-complete'], 'each build stays at the status it was stopped at');
  for (const x of [o.a, o.b, o.c]) { assert.ok(x.heldAt, `${x.id} is held`); assert.match(x.heldWhy, /stopped/); assert.ok(x.notes.some((n) => /never sent back to Pending/.test(n)), `${x.id} has the note`); }
  assert.equal(o.a.heldBy, 'claude-overnight'); assert.equal(o.c.heldBy, 'reconciler'); assert.equal(o.title, 'stop-c', 'nothing else of the refused write is kept');
  assert.deepEqual(o.held, ['stop-c']); assert.equal(o.waitsHeld, 0); assert.equal(o.waits.heldAt, '', 'a build that never started is not touched by the guard');
  // sent back a second time (the Dec 1 loop): still held, the same hold, no second note
  cli(['flow', 'stop-a', 'pending']); cli(['set-status', 'stop-a', 'pending']); cli(['flow', 'stop-a', 'split']);
  const again = run(`const row = ${row}; console.log(JSON.stringify(row('stop-a')));`);
  assert.equal(again.status, 'building'); assert.equal(again.heldAt, o.a.heldAt, 'the first hold stands'); assert.equal(again.heldBy, 'claude-overnight');
  // nothing picks a held build up: not the active place, not the lander's line, not the watchdog
  const store = JSON.parse(readFileSync(env.AXF_BUILDS_STORE, 'utf8'));
  const stopped = store.builds.filter((b) => b.id.startsWith('stop-'));
  assert.equal(stopped.length, 3); assert.ok(stopped.every((b) => PS.isHeld(b) && PS.hasStarted(b) && !PS.holdsPlace(b)));
  assert.equal(PS.activeBuild(store.builds).active, null, 'a held build gives up the active place');
  assert.ok(stopped.every((b) => !LC.isLanding(b)), 'the lander never lands, retries or fixes a held build'); assert.deepEqual(LC.lineOf(store.builds), []);
  assert.deepEqual(WD.findIssues(store, { now: Date.parse('2026-12-05T00:00:00Z') }).filter((i) => i.build.startsWith('stop-')), [], 'the watchdog leaves a held build alone, however old');
  // only a release or an archive moves one
  const end = run(`const row = ${row};
    const plain = io.withStore((s) => { const b = c.findBuild(s, 'stop-a'); b.pipeline = { ...b.pipeline, heldAt: '', heldBy: '', heldWhy: '' }; return s; }, { by: 'dispatcher', action: 'pipeline:tick' });
    const afterPlain = row('stop-a');
    io.setFlowStatus('waits', 'pulling-main', { by: 'orchestrator' });
    const blocked = io.withStore((s) => { const b = c.findBuild(s, 'stop-a'); b.pipeline = { ...b.pipeline, heldAt: '' }; return s; }, { by: 'Brett', action: 'pipeline2:release' });
    const afterBlocked = row('stop-a');
    io.setFlowStatus('waits', 'archived', { by: 'Brett' });
    const rel = io.withStore((s) => { const b = c.findBuild(s, 'stop-a'); b.pipeline = { ...b.pipeline, heldAt: '', heldBy: '', heldWhy: '' }; return s; }, { by: 'Brett', action: 'pipeline2:release' });
    io.setFlowStatus('stop-b', 'archived', { by: 'Brett' });
    console.log(JSON.stringify({ plain: plain.refused.map((x) => x.why), afterPlain, blocked: blocked.refused.map((x) => x.why), afterBlocked, rel: rel.refused.length, a: row('stop-a'), b: row('stop-b') }));`);
  assert.match(end.plain[0], /only a release or an archive/); assert.ok(end.afterPlain.heldAt, 'a plain write cannot drop the hold');
  assert.match(end.blocked[0], /waits has the active place/); assert.ok(end.afterBlocked.heldAt, 'no release into a taken active place');
  assert.equal(end.rel, 0); assert.equal(end.a.heldAt, '', 'the release frees it'); assert.equal(end.a.status, 'building');
  assert.equal(end.b.status, 'archived', 'a held build can be archived');
});
t('stopped stays stopped: the pure guard (enforceStopped, sendsBack, hasStarted)', () => {
  const b = (o) => ({ flow: 'pipeline-2', notes: [], ...o });
  assert.ok(PS.hasStarted(b({ status: 'pulling-main' }))); assert.ok(PS.hasStarted(b({ status: 'failed', failedFrom: 'building' }))); assert.ok(PS.hasStarted(b({ status: 'archived', archivedFrom: 'ready' })));
  for (const x of [b({ status: 'split' }), b({ status: 'failed', failedFrom: 'split' }), b({ status: 'landed' }), { status: 'running' }]) assert.ok(!PS.hasStarted(x));
  assert.ok(PS.sendsBack(b({ status: 'building' }), 'pending')); assert.ok(PS.sendsBack(b({ status: 'building' }), 'split')); assert.ok(!PS.sendsBack(b({ status: 'building' }), 'failed')); assert.ok(!PS.sendsBack(b({ status: 'archived', archivedFrom: 'building' }), 'pending'));
  const before = { builds: [b({ id: 'x', status: 'sending' }), b({ id: 'y', status: 'split' })] };
  const same = PS.enforceStopped(before, before); assert.equal(same.store, before);
  const r = PS.enforceStopped(before, { builds: [b({ id: 'x', status: 'pending' }), b({ id: 'y', status: 'pending' })] }, { at, by: 'w' });
  assert.deepEqual(r.held.map((x) => [x.id, x.from, x.to]), [['x', 'sending', 'pending']]);
  assert.deepEqual([r.store.builds[0].status, r.store.builds[0].pipeline.heldAt, r.store.builds[0].pipeline.heldBy, r.store.builds[1].status], ['sending', at, 'w', 'pending']);
});

// ------------------------------------------------------------------ no two builds active
// Two activations that each saw a free active place, 25 s apart (AXF_ACTIVATION_GAP_MS shortens it for a local run):
// the store decides inside its lock, so exactly one wins and the other stays queued at split.
t('no two builds active: two concurrent activations 25 s apart, exactly one wins, the other stays queued', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axf-active-'));
  const env = { ...process.env, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILD_IDS_DIR: join(dir, 'ids'), AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: '0' };
  const io = fileURLToPath(new URL('../cli/builds-store.mjs', import.meta.url));
  const head = `import * as io from ${JSON.stringify(io)}; import * as c from ${JSON.stringify(fileURLToPath(new URL('../plan/builds-store-core.mjs', import.meta.url)))}; import * as P from ${JSON.stringify(fileURLToPath(new URL('../core/pipeline-status.mjs', import.meta.url)))};`;
  const run = (code, extra = {}) => { const r = spawnSync(process.execPath, ['--input-type=module', '-e', `${head}\n${code}`], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 120e3 }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').pop()); };
  run(`const at = '2026-12-01T09:00:00.000Z';
    io.withStore((s) => { for (const id of ['first', 'second', 'retried', 'urgent']) s.builds.push(c.normBuild({ id, title: id, flow: 'pipeline-2', status: 'pending', steps: [{ id: 's1', text: 'x', model: 'Opus' }], createdAt: at }, { now: at })); return s; }, { by: 't' });
    for (const id of ['first', 'second', 'retried', 'urgent']) io.setFlowStatus(id, 'split', { by: 't' });
    io.setFlowStatus('retried', 'failed', { by: 'watchdog', why: 'split did not move' });
    io.withStore((s) => { c.findBuild(s, 'urgent').emergency = { at, by: 'Brett' }; return s; }, { by: 'Brett' });
    console.log('{}');`);
  // each activation path decides from its own read (no build active), then writes: the dispatcher tick at once, the
  // second path (a retry, a second tick, a restart) GAP later
  const gap = String(Number(process.env.AXF_ACTIVATION_GAP_MS) || 25000);
  const o = run(`import { spawn } from 'node:child_process';
    const child = (id, wait) => new Promise((done) => {
      const code = ${JSON.stringify(head)} + \`
        const seen = P.activeBuild(io.loadStore().builds).active;            // the stale decision: nobody is active
        await new Promise((r) => setTimeout(r, \${wait}));
        let won = false; let why = '';
        try { io.setFlowStatus('\${id}', 'pulling-main', { by: 'orchestrator', why: 'no other build is active' }); won = true; } catch (e) { why = e.message; }
        console.log(JSON.stringify({ id: '\${id}', seen: seen ? seen.id : '', won, why }));\`;
      const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: process.env }); let out = ''; let err = '';
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
      p.on('close', () => { try { done(JSON.parse(out.trim().split('\\n').pop())); } catch { done({ id, error: err }); } });
    });
    const res = await Promise.all([child('first', 300), child('second', 300 + Number(process.env.GAP))]);
    const builds = io.loadStore().builds;
    let third = ''; try { io.setFlowStatus('retried', 'pulling-main', { by: 'orchestrator', why: 'it failed while it waited: starting it now' }); } catch (e) { third = e.message; }
    let direct = io.withStore((s) => { c.findBuild(s, 'second').status = 'ready'; return s; }, { by: 'stale-writer' }).flowRefused.map((x) => x.why);
    io.setFlowStatus('urgent', 'pulling-main', { by: 'orchestrator', why: 'emergency build: skips the line' });
    io.setFlowStatus('first', 'failed', { by: 'watchdog', why: 'main pull failed' });
    let whileFailed = ''; try { io.setFlowStatus('second', 'pulling-main', { by: 'orchestrator' }); } catch (e) { whileFailed = e.message; }
    io.setFlowStatus('first', 'pulling-main', { by: 'orchestrator', why: 'retrying the main pull' });
    const end = io.loadStore().builds;
    console.log(JSON.stringify({ res, statuses: Object.fromEntries(end.map((b) => [b.id, b.status])), active: P.activeBuild(end), third, direct, whileFailed }));`, { GAP: gap });
  assert.deepEqual(o.res.map((r) => [r.id, r.seen, r.won]), [['first', '', true], ['second', '', false]], JSON.stringify(o.res));
  assert.match(o.res[1].why, /first holds the active place/);
  assert.match(o.third, /first holds the active place/, 'a build that failed while waiting does not start beside the active one');
  assert.match(o.direct[0], /first holds the active place/, 'a writer that skips ahead by hand is refused as well');
  assert.match(o.whileFailed, /first holds the active place/, 'a build that failed while active still has the place');
  assert.deepEqual(o.statuses, { first: 'pulling-main', second: 'split', retried: 'failed', urgent: 'pulling-main' }, 'the loser stays queued; the emergency build runs beside the line; the active build retries');
  assert.equal(o.active.active.id, 'first'); assert.deepEqual(o.active.others, []);
});

// ------------------------------------------------------------------ fix-merge-failed: merged right after its fix, smoke test failed, merge reverted
const FM = 'fix-merge-failed';
const fmRec = { at: '2026-12-02T05:10:00.000Z', mergeSha: 'c'.repeat(40), revertSha: 'd'.repeat(40), failed: ['lander tests', 'console health'], fixBuild: '' };
t('fix-merge-failed: a builds@1 status that is never finished, with its record kept by normBuild and the registry', () => {
  assert.ok(c.STATUSES.includes(FM) && c.LEGACY_STATUSES.includes(FM) && !c.FINISHED.includes(FM) && !c.GUARDED.includes(FM));
  const b = c.normBuild({ id: 'fm0', title: 'FM0', status: FM, builtAt: at, fixMergeFailure: { ...fmRec, junk: 1 } });
  assert.equal(b.status, FM); assert.equal(b.builtAt, '', 'not built'); assert.deepEqual(b.fixMergeFailure, fmRec);
  assert.ok(!('fixMergeFailure' in c.normBuild({ id: 'fm1', title: 'FM1' })) && !('fixMergeFailure' in c.normBuild({ id: 'fm1', title: 'FM1', fixMergeFailure: {} })), 'absent on every other build');
  assert.deepEqual(c.normBuild({ id: 'fm2', title: 'FM2', status: 'queued', fixMergeFailure: { ...fmRec, fixBuild: 'fix-fm2' } }).fixMergeFailure.fixBuild, 'fix-fm2', 'kept as history after the build moved on');
  const s = c.normalizeStore({ builds: [b] }); assert.deepEqual(JSON.parse(JSON.stringify(s)).builds[0].fixMergeFailure, fmRec);
  assert.deepEqual(c.validateStore(s).errors, []);
  const e = c.validateStore({ ...s, builds: [{ ...s.builds[0], fixMergeFailure: { mergeSha: 'x' } }, { ...s.builds[0], id: 'fm3', fixMergeFailure: { ...fmRec, fixBuild: 'fm3' } }] }).errors.map((x) => x.path);
  assert.ok(e.some((p) => p.endsWith('(fm0).fixMergeFailure')), JSON.stringify(e)); assert.ok(e.some((p) => p.endsWith('(fm3).fixMergeFailure.fixBuild')));
  const reg = JSON.parse(readFileSync(new URL('../schemas/builds.json', import.meta.url), 'utf8'));
  assert.ok(reg.statuses.includes(FM) && !reg.finished.includes(FM) && reg.buildFields.includes('fixMergeFailure'));
  assert.equal(reg.fixMergeFailed.status, BPL.FIX_MERGE_FAILED); assert.deepEqual(reg.fixMergeFailed.from, [...BPL.FIX_MERGE_FROM]);
  assert.deepEqual([reg.fixMergeFailed.to['builds@1'], reg.fixMergeFailed.to['pipeline-2']], [BPL.FIX_MERGE_RETURN.legacy, BPL.FIX_MERGE_RETURN['pipeline-2']]);
  assert.deepEqual(Object.keys(reg.fixMergeFailed.fixMergeFailure.fields), Object.keys(fmRec));
  assert.ok(JSON.parse(readFileSync(new URL('../schemas/build-hook.json', import.meta.url), 'utf8')).buildStatuses.includes(FM), 'build-hook@1 events carry the status');
});
t('fix-merge-failed: the store takes it from landing only, drops the merge evidence, and gives it back to the Queue once the fix build landed', () => {
  const done = [{ id: 's1', text: 'one', model: 'Opus', estimate: '5 min', done: true, doneAt: at }];
  const get = (id) => io.loadStore().builds.find((x) => x.id === id);
  const put = (id, fn, meta = {}) => io.withStore((s) => { fn(s.builds.find((x) => x.id === id), s); return s; }, { by: 'lander', action: 'test:fix-merge', ...meta });
  io.withStore((s) => { s.builds.push(c.normBuild({ id: 'fm-orig', title: 'Original', status: 'landing', branch: 'claude/fm-orig', pr: 1064, profiles: ['all'], steps: done }), c.normBuild({ id: 'fm-fix', title: 'Fix', status: 'running', profiles: ['all'], steps: [{ id: 's1', text: 'fix', model: 'Fable', estimate: '10 min' }] }), c.normBuild({ id: 'fm-early', title: 'Early', status: 'running', profiles: ['all'], steps: [{ id: 's1', text: 'x', model: 'Opus', estimate: '5 min' }] })); return s; }, { by: 'test', action: 'seed' });
  // refused: not from landing, and not without the revert
  let r = put('fm-early', (b) => { b.status = FM; b.fixMergeFailure = fmRec; });
  assert.equal(get('fm-early').status, 'running'); assert.match(r.refused[0].why, /entered from landing only/);
  r = put('fm-orig', (b) => { b.status = FM; b.fixMergeFailure = { ...fmRec, revertSha: '' }; });
  assert.equal(get('fm-orig').status, 'landing'); assert.match(r.refused[0].why, /revert/); assert.ok(!('fixMergeFailure' in get('fm-orig')), 'nothing of the refused write was kept');
  // in: with the record; mergedAt is dropped (the merge is off main again)
  r = put('fm-orig', (b) => { b.status = FM; b.mergedAt = fmRec.at; b.fixMergeFailure = fmRec; });
  let b = get('fm-orig'); assert.deepEqual(r.refused, []); assert.equal(b.status, FM); assert.deepEqual(b.fixMergeFailure, fmRec); assert.ok(!b.mergedAt && !b.builtAt && !b.landed);
  // projections on the stored record
  assert.deepEqual([BPL.tabOf(b), BPL.tableOf(b), BPL.storeStatusOf(b)], ['errors', '', 'failed']);
  assert.ok(!io.SUMMARY_RUNNING.includes(FM));
  const stats = c.profileStats(io.loadStore(), 'all'); const without = c.profileStats({ ...io.loadStore(), builds: io.loadStore().builds.filter((x) => x.id !== 'fm-orig') }, 'all');
  assert.equal(stats.byStatus[FM], 1); assert.equal(stats.attention, without.attention + 1, 'counted under attention');
  assert.deepEqual([stats.complete, stats.running, stats.pending], [without.complete, without.running, without.pending], 'never counted as complete, running or pending');
  assert.equal(pend.loadPending().items.find((x) => x.id === 'fm-orig')?.status === 'complete', false, 'the Pending list never shows it as complete');
  // a step tick or another writer never moves it on by itself
  r = put('fm-orig', (x) => { x.status = 'landed'; });
  assert.equal(get('fm-orig').status, FM); assert.ok(r.refused.length);
  r = put('fm-orig', (x) => { x.status = 'queued'; });
  assert.equal(get('fm-orig').status, FM); assert.match(r.refused[0].why, /none is recorded yet/);
  // the fix build is filed, then lands: only then the Queue
  put('fm-orig', (x) => { x.fixMergeFailure = { ...fmRec, fixBuild: 'fm-fix' }; });
  assert.equal(get('fm-orig').fixMergeFailure.fixBuild, 'fm-fix');
  r = put('fm-orig', (x) => { x.status = 'queued'; });
  assert.equal(get('fm-orig').status, FM); assert.match(r.refused[0].why, /fm-fix has not landed/);
  put('fm-fix', (x) => { x.steps[0].done = true; x.status = 'landed'; x.pr = 1068; x.mergedAt = at; x.landed = { pr: 1068, sha: 'e'.repeat(40), mergedAt: at, ci: 'success' }; });
  assert.equal(get('fm-fix').status, 'landed');
  r = put('fm-orig', (x) => { x.status = 'queued'; });
  b = get('fm-orig'); assert.deepEqual(r.refused, []); assert.equal(b.status, 'queued'); assert.equal(b.fixMergeFailure.fixBuild, 'fm-fix', 'the record stays as history');
  // archived is always a way out
  put('fm-orig', (x) => { x.status = 'landing'; }); put('fm-orig', (x) => { x.status = FM; x.fixMergeFailure = { ...fmRec, at: '2026-12-02T06:00:00.000Z' }; });
  assert.equal(get('fm-orig').status, FM); put('fm-orig', (x) => { x.status = 'archived'; }); assert.equal(get('fm-orig').status, 'archived');
});
t('fix-merge-failed on a Pipeline 2.0 build: beside the flow, entered from the landing run or landed, back to build-complete', () => {
  assert.equal(PS.FIX_MERGE_FAILED, BPL.FIX_MERGE_FAILED); assert.equal(PS.FIX_MERGE_BACK, BPL.FIX_MERGE_RETURN['pipeline-2']);
  assert.ok(!PS.BUILD_STATUSES.includes(FM) && !PS.ACTIVE.includes(FM), 'not a step of the flow, never the active place');
  const p2 = (status, extra = {}) => ({ id: 'p', flow: PS.FLOW, status, ...extra });
  for (const from of [...PS.LANDING_GROUP, 'landed']) assert.ok(PS.checkTransition(p2(from), FM).ok, from);
  assert.ok(PS.checkTransition(p2('failed', { failedFrom: 'merging-main' }), FM).ok, 'failed in the landing run');
  for (const from of ['pending', 'split', 'building', 'build-complete']) assert.ok(!PS.checkTransition(p2(from), FM).ok, from);
  assert.ok(PS.checkTransition(p2(FM), 'build-complete').ok && PS.checkTransition(p2(FM), 'failed').ok && PS.checkTransition(p2(FM), 'archived').ok);
  for (const to of ['landed', 'merging-main', 'pending', 'split', 'building', 'running-ci']) assert.ok(!PS.checkTransition(p2(FM), to).ok, to);
  assert.equal(PS.holdsActive(p2(FM)), false, 'the line moves on while it waits for its fix');
  const moved = PS.transition(p2('merging-main', { attempt: 1 }), FM, { at, by: 'lander' });
  assert.ok(moved.ok); assert.equal(moved.rec.status, FM); assert.equal(moved.rec.statusLog.at(-1).status, FM);
  assert.equal(PS.BUILD_LABELS[FM], 'Fix merge failed');
  const v = PS.pipelineView(p2(FM, { title: 'P', steps: [], fixMergeFailure: { ...fmRec, fixBuild: 'fix-p' } }), []);
  assert.equal(v.state, FM); assert.equal(v.label, 'Fix merge failed'); assert.equal(v.tone, 'danger'); assert.match(v.line, /lander tests, console health/); assert.match(v.line, /fix-p/);
  // through the store: landed (the revert took it off main) → fix-merge-failed → queued is stored as build-complete
  const get = (id) => io.loadStore().builds.find((x) => x.id === id);
  io.withStore((s) => { s.builds.push(c.normBuild({ id: 'fm-p2', title: 'P2', flow: PS.FLOW, status: 'merging-main', statusAt: at, branch: 'claude/fm-p2', pr: 1070, profiles: ['all'], steps: [{ id: 's1', text: 'one', model: 'Opus', estimate: '5 min', status: 'in-pr', done: true }] })); return s; }, { by: 'test', action: 'seed' });
  const put = (fn) => io.withStore((s) => { fn(s.builds.find((x) => x.id === 'fm-p2')); return s; }, { by: 'lander', action: 'test:fix-merge' });
  let r = put((x) => { x.status = FM; x.fixMergeFailure = { ...fmRec, fixBuild: 'fm-fix' }; });
  assert.deepEqual(r.refused, []); assert.equal(get('fm-p2').status, FM); assert.equal(get('fm-p2').flow, PS.FLOW);
  r = put((x) => { x.status = 'landed'; }); assert.equal(get('fm-p2').status, FM, 'never straight to landed');
  r = put((x) => { x.status = 'queued'; });
  assert.deepEqual(r.refused, []); assert.equal(get('fm-p2').status, 'build-complete');
});

// ------------------------------------------------------------------ rule 25 fields (Dec 7 2026, Tighten Up Watchdog review)
const r25At = '2026-12-08T09:00:00.000Z';
const r25 = (extra = {}) => ({ id: 'r25', title: 'Rule 25', profiles: ['all'], order: { all: 0 }, status: 'pending', steps: [step('s1', 'one'), step('s2', 'two')], ...extra });
const r25Build = { queuedBy: 'Brett', queuedSaid: 'Queue it. Do the store fields first.', queuedAt: r25At, rebuild: { of: 'shared', shots: ['before/home.png', 'after/home.png'] }, startedAt: r25At, finishedAt: '2026-12-08T09:40:00.000Z', changedBy: 'lander', waitingOn: 'a question for Brett: which screen first?', cost: { predictedUsd: 4.5, actualUsd: 5.25 } };
const r25Step = { startedAt: r25At, finishedAt: '2026-12-08T09:20:00.000Z', changedBy: 'session:axf-r25-s1', lastSeenAt: '2026-12-08T09:19:00.000Z', tries: 2, lastFailure: 'the session ran out of credits', cost: { predictedUsd: 1.5, actualUsd: 2.25 } };
const r25Landed = { pr: 1170, sha: 'e'.repeat(40), mergedAt: '2026-12-08T10:00:00.000Z', ci: 'success', installedAt: '2026-12-08T10:03:00.000Z', installOk: true };
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
t('rule 25 fields: an older record reads with its defaults and gains none of them', () => {
  const b = c.normBuild(r25());
  assert.equal(b.kind, 'build');
  for (const k of ['jobType', 'queuedBy', 'queuedSaid', 'queuedAt', 'landed', 'rebuild', 'startedAt', 'finishedAt', 'changedBy', 'waitingOn', 'cost']) assert.ok(!(k in b), `${k} is absent until written`);
  for (const k of ['startedAt', 'finishedAt', 'changedBy', 'lastSeenAt', 'tries', 'lastFailure', 'cost']) assert.ok(!(k in b.steps[0]), `step ${k} is absent until written`);
  assert.ok(c.validateStore({ ...c.emptyStore(at), builds: [b] }).ok);
  // an older landed record (merge evidence only) is unchanged and is not completely landed
  const old = c.normBuild(r25({ status: 'landed', mergedAt: r25Landed.mergedAt, landed: pick(r25Landed, ['pr', 'sha', 'mergedAt', 'ci']) }));
  assert.deepEqual(old.landed, BPL.normLanded(old.landed)); assert.ok(!('installOk' in old.landed) && !('installedAt' in old.landed));
  assert.equal(c.isCompletelyLanded(old), false, 'merged alone is landed, not done');
});
t('rule 25 fields: the normaliser keeps every one, on the build and on a step, and a second pass changes nothing', () => {
  const b = c.normBuild(r25({ ...r25Build, landed: r25Landed, steps: [step('s1', 'one', r25Step), step('s2', 'two')] }));
  assert.deepEqual(pick(b, Object.keys(r25Build)), r25Build);
  assert.deepEqual(pick(b.steps[0], Object.keys(r25Step)), r25Step);
  assert.deepEqual(pick(b.landed, ['pr', 'sha', 'mergedAt', 'ci', 'installedAt', 'installOk']), r25Landed);
  assert.equal(c.isCompletelyLanded(b), true);
  assert.deepEqual(c.normBuild(b), b, 'idempotent');
  assert.ok(c.validateStore({ ...c.emptyStore(at), builds: [b] }).ok);
  assert.deepEqual(c.normalizeStore(JSON.parse(JSON.stringify({ ...c.emptyStore(at), builds: [b] }))).builds[0], b, 'survives the JSON round trip');
  // the install result may arrive before the merge evidence, and a failed install is kept as false
  const early = c.normBuild(r25({ landed: { installedAt: r25Landed.installedAt, installOk: false } }));
  assert.equal(early.landed.installOk, false); assert.equal(early.landed.mergedAt, ''); assert.equal(c.isCompletelyLanded(early), false);
  assert.equal(BPL.normLanded(early.landed), null, 'an install result alone is no merge evidence');
  assert.equal(c.isCompletelyLanded(c.normBuild(r25({ landed: { ...r25Landed, installOk: false } }))), false, 'a failed install is not completely landed');
  // junk is dropped, never stored
  const junk = c.normBuild(r25({ jobType: '  ', queuedAt: 'soon', queuedSaid: '', rebuild: { of: '', shots: [] }, cost: { predictedUsd: -1, actualUsd: 'x' }, landed: { installOk: 'yes' }, startedAt: 12, steps: [step('s1', 'one', { tries: 0, lastSeenAt: 'never', cost: {}, lastFailure: ' ' })] }));
  for (const k of ['jobType', 'queuedAt', 'queuedSaid', 'rebuild', 'cost', 'landed', 'startedAt']) assert.ok(!(k in junk), k);
  for (const k of ['tries', 'lastSeenAt', 'cost', 'lastFailure']) assert.ok(!(k in junk.steps[0]), k);
  assert.deepEqual(c.normRebuild({ of: 'x', shots: ['a.png', 'a.png', '', 7, 'b.png'] }), { of: 'x', shots: ['a.png', 'b.png'] });
  assert.deepEqual(c.normCost({ predictedUsd: 0, actualUsd: 1.23456789 }), { predictedUsd: 0, actualUsd: 1.234568 });
});
t('rule 25 fields: kind is build, epic, fix, emergency or agent-job; a record without one reads from what it carries', () => {
  assert.deepEqual([...c.BUILD_KINDS], ['build', 'epic', 'fix', 'emergency', 'agent-job']);
  for (const kind of c.BUILD_KINDS) assert.equal(c.normBuild(r25({ kind, jobType: 'site-check' })).kind, kind);
  assert.equal(c.normBuild(r25({ kind: 'bogus' })).kind, 'build');
  assert.equal(c.normBuild(r25({ fixFor })).kind, 'fix');
  assert.equal(c.normBuild(r25({ flow: PS.FLOW, emergency: { at: r25At, by: 'Brett' } })).kind, 'emergency');
  assert.equal(c.normBuild(r25({ kind: 'bogus', fixFor, flow: PS.FLOW, emergency: { at: r25At, by: 'Brett' } })).kind, 'fix', 'a fix sent to emergency is still a fix');
  assert.equal(c.normBuild(r25({ kind: 'build', fixFor })).kind, 'build', 'a stored kind is never second-guessed on read (the migration sets it once)');
  const job = c.normBuild(r25({ kind: 'agent-job', jobType: 'site-check', cost: { actualUsd: 0.4 } }));
  assert.equal(job.jobType, 'site-check'); assert.ok(c.validateStore({ ...c.emptyStore(at), builds: [job] }).ok);
  // every kind but epic is on the Pending list and in the orchestrator, like a build
  const s = { ...c.emptyStore(at), builds: [c.normBuild(r25({ id: 'k-fix', kind: 'fix', fixFor })), c.normBuild(r25({ id: 'k-job', kind: 'agent-job', jobType: 'land', order: { all: 1 } }))] };
  assert.deepEqual(c.projectOrchestrator(s, 'all').builds.map((x) => x.id), ['k-fix', 'k-job']);
  const back = c.absorbOrchestrator(s, 'all', c.projectOrchestrator(s, 'all'));
  assert.deepEqual(back.builds.map((x) => [x.kind, x.jobType ?? '']), [['fix', ''], ['agent-job', 'land']], 'an orchestrator write keeps the kind and the job type');
});
t('rule 25 fields: the store check names a field that is not what the normaliser writes', () => {
  const bad = (patch, stepPatch) => { const b = c.normBuild(r25({ kind: 'build' })); Object.assign(b, patch); if (stepPatch) Object.assign(b.steps[0], stepPatch); return c.validateStore({ ...c.emptyStore(at), builds: [b] }).errors.map((e) => e.path.replace(/^builds\[0\]\(r25\)\./, '')); };
  assert.deepEqual(bad({}), []);
  assert.deepEqual(bad({ kind: 'job' }), ['kind']);
  assert.deepEqual(bad({ kind: 'agent-job' }), ['jobType'], 'an agent-job names its job type');
  assert.deepEqual(bad({ queuedBy: '' }), ['queuedBy']); assert.deepEqual(bad({ queuedSaid: 3 }), ['queuedSaid']); assert.deepEqual(bad({ queuedAt: 'soon' }), ['queuedAt']);
  assert.deepEqual(bad({ startedAt: 'x', finishedAt: 5 }), ['startedAt', 'finishedAt']); assert.deepEqual(bad({ waitingOn: ' ' }), ['waitingOn']); assert.deepEqual(bad({ changedBy: 1 }), ['changedBy']);
  assert.deepEqual(bad({ cost: { predictedUsd: -2 } }), ['cost']); assert.deepEqual(bad({ cost: {} }), ['cost']);
  assert.deepEqual(bad({ rebuild: { of: 'shared' } }), ['rebuild'], 'shots is a list, even when empty');
  assert.deepEqual(bad({ rebuild: { of: 'r25', shots: [] } }), ['rebuild.of'], 'a build never rebuilds itself');
  assert.deepEqual(bad({ landed: { ...BPL.normLanded({ pr: 1 }), installOk: 'yes', installedAt: 'x' } }), ['landed.installOk', 'landed.installedAt']);
  assert.deepEqual(bad({}, { tries: 0 }), ['steps[0].tries']); assert.deepEqual(bad({}, { lastSeenAt: 'x' }), ['steps[0].lastSeenAt']);
  assert.deepEqual(bad({}, { cost: { actualUsd: '1' } }), ['steps[0].cost']); assert.deepEqual(bad({}, { lastFailure: '' }), ['steps[0].lastFailure']);
});
t('rule 25 fields: the final cost is the steps\' actual cost added up', () => {
  const b = c.normBuild(r25({ steps: [step('s1', 'one', { cost: { predictedUsd: 1.5, actualUsd: 2.25 } }), step('s2', 'two', { cost: { predictedUsd: 0.5 } }), step('s3', 'three')] }));
  assert.deepEqual(c.stepCostTotals(b), { predictedUsd: 2, actualUsd: 2.25, steps: 3, costed: 1 });
  assert.deepEqual(c.stepCostTotals({}), { predictedUsd: 0, actualUsd: 0, steps: 0, costed: 0 });
});
t('rule 25 fields: the migration stamps once, sets the kind of older fix and emergency builds and makes up no install result', () => {
  const older = { ...c.emptyStore(at), builds: [
    c.normBuild(r25({ id: 'm-plain' })), { ...c.normBuild(r25({ id: 'm-fix', fixFor })), kind: 'build' },
    { ...c.normBuild(r25({ id: 'm-em', flow: PS.FLOW, emergency: { at: r25At, by: 'Brett' } })), kind: 'build' },
    c.normBuild({ ...r25({ id: 'm-epic', kind: 'epic' }) }),
    c.normBuild(r25({ id: 'm-landed', status: 'landed', mergedAt: r25Landed.mergedAt, landed: pick(r25Landed, ['pr', 'sha', 'mergedAt', 'ci']), steps: [step('s1', 'one', { done: true, doneAt: at })] })),
  ] };
  const before = JSON.stringify(older);
  const { store, report } = c.migrateBuildFields(older, { now: r25At, by: 'test' });
  assert.equal(JSON.stringify(older), before, 'pure');
  assert.deepEqual(report.rekinded, [{ id: 'm-fix', from: 'build', to: 'fix' }, { id: 'm-em', from: 'build', to: 'emergency' }]);
  assert.deepEqual(report.kinds, { build: 2, fix: 1, emergency: 1, epic: 1 }); assert.equal(report.landedUnchecked, 1); assert.equal(report.stamped, true);
  assert.deepEqual(store.meta.versions.buildFields, { version: c.BUILD_FIELDS_VERSION, at: r25At, by: 'test' });
  assert.ok(!('installOk' in store.builds.find((x) => x.id === 'm-landed').landed), 'nothing is filled in that nobody recorded');
  const strip = (b) => { const { kind, ...rest } = b; return rest; };
  assert.deepEqual(store.builds.map(strip), c.normalizeStore(older).builds.map(strip), 'only the kind changed');
  const again = c.migrateBuildFields(store, { now: '2026-12-09T00:00:00.000Z' });
  assert.equal(again.report.stamped, false); assert.deepEqual(again.report.rekinded, []); assert.deepEqual(again.store, store, 'idempotent');
  assert.ok(c.validateStore(store).ok);
});
t('rule 25 fields: the schema registry names every field and the kinds', () => {
  const reg = JSON.parse(readFileSync(new URL('../schemas/builds.json', import.meta.url), 'utf8'));
  assert.deepEqual(reg.kinds, [...c.BUILD_KINDS]); assert.equal(reg.rule25Fields.version, c.BUILD_FIELDS_VERSION);
  for (const k of ['kind', 'landed', ...Object.keys(r25Build)]) { assert.ok(reg.buildFields.includes(k), `buildFields: ${k}`); if (k !== 'kind') assert.ok(reg.rule25Fields.build[k], `rule25Fields.build: ${k}`); }
  for (const k of ['jobType']) assert.ok(reg.buildFields.includes(k) && reg.rule25Fields.build[k]);
  for (const k of Object.keys(r25Step)) assert.ok(reg.stepFields.includes(k) && reg.rule25Fields.step[k], `stepFields: ${k}`);
  assert.ok(reg.rule25Fields.build.landed.fields.installedAt && reg.rule25Fields.build.landed.fields.installOk);
  // every field the normaliser writes for a full record is a registered field
  const full = c.normBuild(r25({ ...r25Build, kind: 'agent-job', jobType: 'land', landed: r25Landed, steps: [step('s1', 'one', r25Step)] }));
  for (const k of Object.keys(r25Build)) assert.ok(k in full);
  assert.deepEqual(Object.keys(full.steps[0]).filter((k) => !reg.stepFields.includes(k)), [], 'no unregistered step field');
});
t('rule 25 fields: a write through the store keeps them, older code may not write, and the migration is one journal line', () => {
  assert.equal(io.STORE_VERSION, 3, 'kind and landed changed meaning: a checkout on older code is refused');
  const get = (id) => io.loadStore().builds.find((x) => x.id === id);
  io.withStore((s) => {
    s.builds.push(c.normBuild(r25({ id: 'r25-full', ...r25Build, steps: [step('s1', 'one', r25Step), step('s2', 'two')] })));
    s.builds.push({ ...c.normBuild(r25({ id: 'r25-fix', fixFor, steps: [step('s1', 'fix it')] })), kind: 'build' });
    s.builds.push(c.normBuild(r25({ id: 'r25-job', kind: 'agent-job', jobType: 'site-check', steps: [step('s1', 'check the site')] })));
    return s;
  }, { by: 'test', action: 'test:rule-25-fields' });
  assert.deepEqual(pick(get('r25-full'), Object.keys(r25Build)), r25Build);
  assert.deepEqual(pick(get('r25-full').steps[0], Object.keys(r25Step)), r25Step);
  assert.equal(get('r25-job').kind, 'agent-job'); assert.equal(get('r25-job').jobType, 'site-check');
  // a later writer that knows nothing of the fields (the orchestrator view, the Pending list) leaves them in place
  io.withStore((s) => c.absorbOrchestrator(s, 'all', c.projectOrchestrator(s, 'all')), { by: 'test', action: 'orchestrator:noop' });
  pend.actPending({ action: 'note', id: 'r25-full', text: 'a pending note' });
  io.withStore((s) => { const b = s.builds.find((x) => x.id === 'r25-full'); b.landed = { ...(b.landed ?? {}), installedAt: r25Landed.installedAt, installOk: false }; b.steps[1].lastSeenAt = r25At; return s; }, { by: 'install-check', action: 'test:install-check' });
  assert.deepEqual(pick(get('r25-full'), Object.keys(r25Build)), r25Build);
  assert.deepEqual(pick(get('r25-full').steps[0], Object.keys(r25Step)), r25Step);
  assert.equal(get('r25-full').landed.installOk, false); assert.equal(get('r25-full').steps[1].lastSeenAt, r25At);
  assert.equal(JSON.parse(readFileSync(process.env.AXF_BUILDS_STORE, 'utf8')).storeVersion, 3);
  // the migration: a dry run writes nothing, the real run is one journalled write, a second run none
  const rev0 = io.loadStore().rev;
  const dry = io.migrateBuildFieldsNow('test', { dry: true });
  assert.equal(dry.dry, true); assert.equal(dry.report.stamped, true); assert.ok(dry.report.rekinded.some((k) => k.id === 'r25-fix' && k.to === 'fix'));
  assert.equal(io.loadStore().rev, rev0); assert.equal(get('r25-fix').kind, 'build');
  const run = io.migrateBuildFieldsNow('test');
  assert.equal(run.rev, rev0 + 1); assert.equal(get('r25-fix').kind, 'fix'); assert.equal(io.loadStore().meta.versions.buildFields.version, c.BUILD_FIELDS_VERSION);
  const journalLines = () => readdirSync(io.journalDir()).flatMap((f) => readFileSync(join(io.journalDir(), f), 'utf8').trim().split('\n')).map((l) => JSON.parse(l)).filter((l) => l.action === 'migrate-build-fields');
  assert.equal(journalLines().length, 1);
  const twice = io.migrateBuildFieldsNow('test');
  assert.equal(twice.report.stamped, false); assert.deepEqual(twice.report.rekinded, []); assert.equal(io.loadStore().rev, rev0 + 1, 'idempotent: nothing written');
  assert.equal(journalLines().length, 1, 'the migration is one journal line');
  assert.ok(c.validateStore(io.loadStore()).ok, JSON.stringify(c.validateStore(io.loadStore()).errors.slice(0, 3)));
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../cli/builds-store.mjs', import.meta.url)), 'migrate-fields', '--dry', '--json'], { env: process.env, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr); const o = JSON.parse(cli.stdout.trim().split('\n').pop());
  assert.equal(o.ok, true); assert.equal(o.dry, true); assert.equal(o.report.stamped, false); assert.equal(o.report.version, c.BUILD_FIELDS_VERSION);
});

console.log(`builds-store: ${n} checks passed`);
