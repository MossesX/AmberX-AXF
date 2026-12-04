#!/usr/bin/env node
/* Priority tags: levels, backfill, what waits on a build, the agent queue following priority, and emergency builds taking the slots. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as p from '../core/build-priority.mjs';
import { normBuild } from '../plan/builds-store-core.mjs';
import { mergeBuild } from '../plan/builds-merge-core.mjs';
import { applyPriority, decide, freeFor, moveUp, normSettings, normState, ordered, summary } from '../cli/agent-slots.mjs';
import { decide as hardDecide, poolRoom } from '../cli/build-limit.mjs';
import { planFill, queueOrder } from '../core/build-pipeline.mjs';

let n = 0; const t = (name, fn) => { fn(); n++; };

t('levels', () => {
  for (const [a, b] of [['urgent', 'P0'], ['High', 'P1'], ['normal', 'P2'], ['LOW', 'P3'], ['p1', 'P1'], ['boss', 'P0'], ['nope', ''], ['', '']]) assert.equal(p.normPriority(a), b);
  assert.deepEqual(p.PRIORITIES.map(p.slotLevel), ['urgent', 'high', 'normal', 'low']);
  assert.ok(p.priorityRank('P0') < p.priorityRank('P3'));
  assert.equal(p.priorityRank(undefined), 2);
});

t('backfill: Normal, Urgent when marked, a stored value wins', () => {
  const e = p.effectivePriority;
  assert.equal(e({ id: 'x', title: 'Plain build' }), 'P2');
  assert.equal(e({ id: 'urgent-main-ci', title: 'CI' }), 'P0');
  assert.equal(e({ id: 'x', title: 'Hotfix: login' }), 'P0');
  assert.equal(e({ id: 'x', title: 'x', profiles: ['all'], fromProfile: 'urgent', priority: 'P0' }), 'P0'); // urgency is a field, never a profile
  assert.equal(e({ id: 'x', title: 'x', profiles: ['all'] }), 'P2');
  assert.equal(e({ id: 'x', title: 'x', detail: 'URGENT: the banner is down' }), 'P0');
  assert.equal(e({ id: 'x', title: 'x', detail: 'urgent\nfix it' }), 'P0');
  assert.equal(e({ id: 'x', title: 'x', detail: 'Not urgent, whenever.' }), 'P2');
  assert.equal(e({ id: 'x', title: 'x', detail: 'A tag: Urgent / High / Normal / Low' }), 'P2');
  assert.equal(e({ id: 'urgent-x', title: 'x', priority: 'P3' }), 'P3');
});

t('store: optional field, dropped when bad, survives a merge', () => {
  assert.equal(normBuild({ id: 'a', title: 'A', priority: 'P1' }).priority, 'P1');
  assert.ok(!('priority' in normBuild({ id: 'a', title: 'A' })));
  assert.ok(!('priority' in normBuild({ id: 'a', title: 'A', priority: 'soon' })));
  const a = normBuild({ id: 'a', title: 'A', priority: 'P1', updatedAt: '2026-11-05T01:00:00Z' });
  const b = normBuild({ id: 'a', title: 'A', updatedAt: '2026-11-05T02:00:00Z' });
  assert.equal(mergeBuild(a, b).priority, 'P1');
});

t('waitingOn: every source, tappable, finished builds left out', () => {
  const builds = [
    { id: 'skins', title: 'Skins', status: 'running', branch: 'claude/skins', pr: '#40', planRef: 'x.skins' },
    { id: 'themes', title: 'Themes', status: 'pending', queue: { deps: ['x.skins'] } },
    { id: 'old', title: 'Old', status: 'complete', queue: { deps: ['skins'] } },
    { id: 'gone', title: 'Gone', status: 'pending', deleted: true, queue: { deps: ['skins'] } },
  ];
  const sources = {
    builds,
    slots: { running: [{ id: 'r', name: 'skins', state: 'running' }], queue: [{ id: 'hl-1', name: 'next-one' }] },
    epics: [{ id: 'x.layouts', title: 'Layouts', dependsOn: ['x.skins'] }],
    mergeQueue: { items: [{ pr: 39, title: 'Ahead' }, { pr: 40, title: 'Skins', build: 'skins' }, { pr: 41, title: 'Behind', url: 'https://x/41' }] },
    pulls: [{ number: 50, title: 'Stacked', base: 'claude/skins', url: 'https://x/50' }, { number: 51, title: 'Other', base: 'claude/else' }],
    ui: [{ id: 'u1', name: 'Skin shots', build: 'skins', status: 'waiting' }, { id: 'u2', name: 'Done', build: 'skins', status: 'approved' }],
    plans: [{ id: 'skins-plan', title: 'Skins plan', build: { id: 'skins' } }],
  };
  const rows = p.waitingOn('skins', sources);
  assert.deepEqual(rows.map((r) => `${r.kind}:${r.id}`).sort(), ['build:themes', 'build:x.layouts', 'plan:skins-plan', 'pr:#41', 'pr:#50', 'slot:hl-1', 'ui:u1'].sort());
  for (const r of rows) assert.ok(r.route || r.url, `${r.id} opens something`);
  assert.deepEqual(p.waitingOn('themes', sources), []);
  const map = p.priorityMap(sources);
  assert.equal(map.skins.waiting, 7);
  assert.equal(map['x.skins'].id, 'skins'); // a screen that knows it by its plan epic
  assert.ok(!map.gone);
});

t('slots behind: only what is behind it when it is itself waiting', () => {
  const slots = { running: [], queue: [{ id: 'a', name: 'first' }, { id: 'b', name: 'mine', build: 'mine' }, { id: 'c', name: 'last' }] };
  assert.deepEqual(p.waitingOn('mine', { builds: [{ id: 'mine', title: 'M' }], slots }).map((r) => r.id), ['c']);
});

t('resolveBuild: id, spoken name, open first', () => {
  const b = [{ id: 'banner-widgets', title: 'Banner widgets', status: 'complete' }, { id: 'skins-v2', title: 'New skins', status: 'pending' }, { id: 'skins-old', title: 'Old skins', status: 'complete' }];
  assert.equal(p.resolveBuild(b, 'banner widgets').id, 'banner-widgets');
  assert.equal(p.resolveBuild(b, 'skins').id, 'skins-v2');
  assert.equal(p.resolveBuild(b, 'nothing'), null);
});

t('agent-slots: higher starts first, same level is FIFO, Move up wins', () => {
  const q = (id, priority, seq, build) => ({ id, name: id, priority, seq, state: 'waiting', build });
  const st = normState({ queue: [q('a', 'normal', 1), q('b', 'normal', 2, 'bb'), q('c', 'low', 3, 'cc')] });
  assert.deepEqual(ordered(st.queue).map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(applyPriority(st, 'cc', 'high'), 1);
  assert.deepEqual(ordered(st.queue).map((x) => x.id), ['c', 'a', 'b']);
  moveUp(st, 'a'); // past c, by hand
  assert.deepEqual(ordered(st.queue).map((x) => x.id), ['a', 'c', 'b']);
  assert.equal(st.queue.find((x) => x.id === 'a').moved, true);
  assert.equal(applyPriority(st, 'a', 'low'), 0); // the build's priority doesn't undo his move
  assert.deepEqual(ordered(st.queue).map((x) => x.id), ['a', 'c', 'b']);
  assert.throws(() => applyPriority(st, 'a', 'soon'));
});

/* ---- emergency builds take the slots (Dec 4 2026): emergency places first, then every free slot, in step order ---- */

const NOW = Date.parse('2026-12-04T10:44:06Z');
const at = (min) => new Date(NOW + min * 60e3).toISOString();
const ACC = [{ name: 'a', kind: 'subscription', usable: true, free: 20, fable: true }];
const claim = { runId: 'main', at: at(-1), expiresAt: at(40) };
const step = (id, extra = {}) => ({ id, model: 'Opus', after: [], ...extra });
const picks = (r) => r.launches.map((l) => `${l.id}:${l.step}${l.pool ? `@${l.pool}` : ''}`);
/** Slot settings as loadSettings() hands them over: the cap, the emergency pool and the grants. */
const slotSettings = (maxAgents, emergencySlots, emergencyBuilds) => ({ ...normSettings({}), maxAgents, emergencySlots, emergencyBuilds, minFreeGb: 0 });
const waiting = (id, seq, build, priority = 'normal') => ({ id, name: `${build}--${id}`, priority, seq, state: 'waiting', build });
const runningE = (id, build) => ({ id, name: `${build}--${id}`, state: 'running', build });
/** Starts every waiting entry that may go, in line order, as the launcher's claims would; returns the ids started. */
const startAll = (st, settings) => {
  const started = [];
  for (let moved = true; moved;) {
    moved = false;
    for (const q of ordered(st.queue)) if (decide(st, settings, q.id).go) { st.queue = st.queue.filter((x) => x.id !== q.id); st.running.push({ ...q, state: 'running' }); started.push(q.id); moved = true; break; }
  }
  return started;
};

t('emergency: picked before every other build, the oldest tag first, whatever the priority', () => {
  const b = (id, queuedAt, extra = {}) => ({ id, status: 'queued', pipeline: { queuedAt }, ...extra });
  const q = [b('p0', at(-30), { priority: 'P0' }), b('late', at(-1), { emergency: { at: at(0), by: 'Brett' }, priority: 'P3' }), b('p2', at(-20)), b('early', at(-2), { emergency: { at: at(-5), by: 'Brett' } })];
  assert.deepEqual(queueOrder(q, (x) => x.priority || 'P2').map((x) => x.id), ['early', 'late', 'p0', 'p2']);
});

t('emergency: its steps take the emergency places first, then every free slot, in step order', () => {
  const rush = { id: 'rush', status: 'running', emergency: { at: at(0), by: 'Brett' }, steps: [step('s1', { claim }), step('s2'), step('s3'), step('s4'), step('s5'), step('s6')] };
  const plain = { id: 'plain', status: 'running', steps: [step('s1', { claim }), step('s2'), step('s3'), step('s4')] };
  // the ordinary build is listed first: the emergency build is still served first
  const r = planFill({ slots: { free: 4, cap: 6, used: 2, emergency: { own: 2, free: 6 } }, accounts: ACC, running: [plain, rush], now: NOW });
  assert.deepEqual(picks(r), ['rush:s2@emergency', 'rush:s3@emergency', 'rush:s4', 'rush:s5', 'rush:s6', 'plain:s2']);
  assert.deepEqual([r.free, r.emergencyFree], [0, 0]);
  assert.deepEqual(r.waits.map((w) => `${w.id}:${w.step}`), ['plain:s3', 'plain:s4'], 'the ordinary build waits for what is left');
  // the default parallel cap (3) never holds an emergency build back; its own maxParallel does
  const capped = planFill({ slots: { free: 4, emergency: { own: 2 } }, accounts: ACC, running: [{ ...rush, pipeline: { maxParallel: 2 } }], now: NOW });
  assert.deepEqual(picks(capped), ['rush:s2@emergency', 'rush:s3@emergency']);
});

t('emergency: dependencies are respected, a step goes out the round after what it waits on is done', () => {
  const steps = (done) => [step('s1', done ? { done: true } : { claim }), step('s2', { after: ['s1'] }), step('s3', done ? { claim } : {}), step('s4', { after: ['s2'] })];
  const rush = (done) => ({ id: 'rush', status: 'running', emergency: { at: at(0), by: 'Brett' }, steps: steps(done) });
  const slots = { free: 6, emergency: { own: 2 } };
  assert.deepEqual(picks(planFill({ slots, accounts: ACC, running: [rush(false)], now: NOW })), ['rush:s3@emergency'], 's2 waits on s1, s4 on s2');
  assert.deepEqual(picks(planFill({ slots, accounts: ACC, running: [rush(true)], now: NOW + 60e3 })), ['rush:s2@emergency'], 's1 is done: s2 goes out on the next round; s4 still waits on s2');
});

t('emergency: starts on the round it is first seen, with every ordinary slot taken (no wait, no cooldown)', () => {
  // tapped at NOW; the 1-minute round right after sees it queued behind an Urgent build, with no ordinary slot free
  const rush = { id: 'rush', status: 'queued', emergency: { at: at(0), by: 'Brett' }, pipeline: { queuedAt: at(0) }, steps: [step('s1'), step('s2')] };
  const urgent = { id: 'urgent', status: 'queued', priority: 'P0', pipeline: { queuedAt: at(-60) }, steps: [step('s1')] };
  const r = planFill({ slots: { free: 0, cap: 6, used: 6, emergency: { own: 2, free: 2 } }, accounts: ACC, queue: [urgent, rush], now: NOW + 60e3 });
  assert.deepEqual(picks(r), ['rush:s1@emergency']);
  assert.deepEqual(r.waits, [{ kind: 'build', id: 'urgent', step: 's1', branch: 'claude/urgent', why: 'no free agent slot (6/6 in use)' }]);
  // an ordinary build never takes an emergency place
  assert.deepEqual(picks(planFill({ slots: { free: 0, cap: 6, used: 6, emergency: { own: 2, free: 2 } }, accounts: ACC, queue: [urgent], now: NOW })), []);
  // emergency places full and no agent slot: it waits, and says why
  const full = planFill({ slots: { free: 0, emergency: { own: 0, free: 0 } }, accounts: ACC, queue: [rush], now: NOW });
  assert.deepEqual([picks(full), full.waits[0].why], [[], 'every emergency slot and every agent slot is filled']);
  // the memory floor holds an emergency build too
  assert.match(planFill({ slots: { free: 6, emergency: { own: 2 }, memory: { availGb: 1, floorGb: 2 } }, accounts: ACC, queue: [rush], now: NOW }).waits[0].why, /memory under the floor/);
});

t('clash rule: a build on a running build\'s file is skipped, the next one starts, and it is picked when the clash ends', () => {
  const run = (done) => ({ id: 'run', status: done ? 'landing' : 'running', steps: [step('s1', { files: ['x.mjs'], ...(done ? { done: true } : { claim }) })] });
  const clashing = { id: 'clashing', status: 'pending', createdAt: at(-30), steps: [step('s1', { files: ['x.mjs'] })] };
  const behind = { id: 'behind', status: 'pending', createdAt: at(-20), steps: [step('s1', { files: ['y.mjs'] })] };
  const rushClash = { id: 'rush', status: 'pending', createdAt: at(-1), emergency: { at: at(0), by: 'Brett' }, steps: [step('s1', { files: ['x.mjs'] })] };
  const fill = (running, pending) => planFill({ slots: { free: 3, emergency: { own: 2 } }, accounts: ACC, running, pending, settings: { autoQueuePending: true }, now: NOW });
  const r1 = fill([run(false)], [clashing, behind, rushClash]);
  assert.deepEqual(picks(r1), ['behind:s1'], 'the clashing builds are skipped; the one behind them is not held up');
  assert.deepEqual(r1.waits.map((w) => [w.id, w.why]), [['rush', 'files clash with running build run (x.mjs)'], ['clashing', 'files clash with running build run (x.mjs)']], 'emergency or not, a clash is skipped');
  assert.equal(r1.free, 2, 'a skipped build takes no slot');
  // the running build's step ends: the next round picks the skipped builds, the emergency one first; one of the two
  // now holds x.mjs, so the other is skipped again until that one is done
  const r2 = fill([run(true)], [clashing, rushClash]);
  assert.deepEqual(picks(r2), ['rush:s1@emergency']);
  assert.deepEqual(r2.waits.map((w) => [w.id, w.why]), [['clashing', 'files clash with running build rush (x.mjs)']]);
  assert.deepEqual(picks(fill([], [clashing])), ['clashing:s1'], 'nothing clashes any more: it starts');
});

t('agent-slots: emergency entries take the emergency places, then the free slots, ahead of the ordinary line', () => {
  const settings = slotSettings(3, 2, ['rush']);
  // one ordinary session runs; an ordinary entry was in line before Emergency was tapped
  const st = normState({ running: [runningE('n1', 'plain')], queue: [waiting('n2', 1, 'plain', 'urgent'), ...['s1', 's2', 's3', 's4', 's5'].map((id, i) => waiting(id, i + 2, 'rush'))] });
  assert.deepEqual([freeFor(st, settings, 'emergency'), freeFor(st, settings)], [4, 0], '2 emergency places + 2 free slots; the ordinary line gets none of them');
  assert.deepEqual(['s1', 's2', 's3', 's4', 's5', 'n2'].map((id) => decide(st, settings, id).go), [true, true, true, true, false, false]);
  assert.deepEqual(decide(st, settings, 's5'), { go: false, position: 5, reason: 'cap', free: 4 });
  assert.deepEqual(startAll(st, settings), ['s1', 's2', 's3', 's4'], 'in step order');
  let sum = summary(st, settings);
  assert.deepEqual([sum.used, sum.cap, sum.free, sum.queued], [3, 3, 0, 1], 'the lent slots count against the cap');
  assert.deepEqual(sum.emergency, { used: 2, cap: 2, free: 0, queued: 1, own: 0, lent: 2 });
  // a slot frees (an ordinary session ends): the waiting emergency step takes it, not the Urgent ordinary entry
  st.running = st.running.filter((r) => r.id !== 'n1');
  assert.deepEqual([decide(st, settings, 's5').go, decide(st, settings, 'n2').go], [true, false]);
  assert.deepEqual(startAll(st, settings), ['s5']);
  // an emergency step ends: the ordinary entry starts at once (nothing emergency is waiting)
  st.running = st.running.filter((r) => r.id !== 's1');
  assert.deepEqual(startAll(st, settings), ['n2']);
  sum = summary(st, settings);
  assert.deepEqual([sum.used, sum.free, sum.emergency.used, sum.emergency.lent], [3, 0, 2, 2]);
});

t('agent-slots: Emergency tapped while its entries wait: they start on the next call; an ordinary entry never takes an emergency place', () => {
  const st = normState({ running: [runningE('n1', 'plain'), runningE('n2', 'plain')], queue: [waiting('n3', 1, 'plain'), waiting('s1', 2, 'rush'), waiting('s2', 3, 'rush'), waiting('s3', 4, 'rush')] });
  const before = slotSettings(2, 2, []);
  assert.deepEqual(['n3', 's1', 's2', 's3'].map((id) => decide(st, before, id).go), [false, false, false, false], 'no grant: everyone waits behind the full cap');
  const tapped = slotSettings(2, 2, ['rush']); // the grant is read on every call: nothing to restart, no wait
  assert.deepEqual(['n3', 's1', 's2', 's3'].map((id) => decide(st, tapped, id).go), [false, true, true, false]);
  assert.deepEqual(summary(st, tapped).emergency, { used: 0, cap: 2, free: 2, queued: 3, own: 2, lent: 0 });
  // the emergency pool switched off: an emergency build still goes first, in the ordinary slots
  const off = slotSettings(3, 0, ['rush']);
  assert.deepEqual(['n3', 's1', 's2'].map((id) => decide(st, off, id).go), [false, true, false]);
});

t('hard limit: the same rule admits what the queue offers (Dec 4: step 3 refused at 2/2 emergency with 6 build slots free)', () => {
  const limit = { maxBuilds: 6, emergencySlots: 2 };
  assert.deepEqual(hardDecide({ live: 0, emergency: 2 }, limit, 'emergency'), { ok: true, live: 2, max: 2, free: 6 });
  assert.deepEqual(hardDecide({ live: 0, emergency: 8 }, limit, 'emergency'), { ok: false, live: 8, max: 2, free: 0 }, 'never more than maxBuilds + emergencySlots');
  assert.deepEqual(hardDecide({ live: 6, emergency: 0 }, limit), { ok: false, live: 6, max: 6, free: 0 }, 'an ordinary launch never takes an emergency place');
  assert.deepEqual(hardDecide({ live: 3, emergency: 4 }, limit), { ok: true, live: 5, max: 6, free: 1 }, 'lent places count against maxBuilds');
  // one rule on both sides: the queue's free places are the hard limit's
  for (const [builds, emergency] of [[0, 0], [0, 2], [3, 1], [3, 4], [6, 2], [1, 7]]) {
    const st = normState({ running: [...Array.from({ length: builds }, (_, i) => runningE(`n${i}`, 'plain')), ...Array.from({ length: emergency }, (_, i) => runningE(`e${i}`, 'rush'))] });
    const settings = slotSettings(6, 2, ['rush']);
    assert.deepEqual([freeFor(st, settings), freeFor(st, settings, 'emergency')], [hardDecide({ live: builds, emergency }, limit).free, hardDecide({ live: builds, emergency }, limit, 'emergency').free]);
    assert.equal(poolRoom({ builds, emergency }, limit).buildsUsed + Math.min(emergency, 2) <= 8, true);
  }
});

// set through the real store, in a scratch copy
const dir = mkdtempSync(join(tmpdir(), 'axf-priority-'));
process.env.AXF_BUILDS_STORE = join(dir, 'store.json');
process.env.AXF_BUILDS_LIVE = '0';
process.env.AXF_SLOTS_DIR = join(dir, 'slots');
writeFileSync(process.env.AXF_BUILDS_STORE, JSON.stringify({ $axf: 'builds@1', rev: 1, builds: [normBuild({ id: 'banner-widgets', title: 'Banner widgets', profiles: ['all'] }), normBuild({ id: 'other', title: 'Other', profiles: ['all'] })], meta: { queue: {}, pending: {} }, rules: {}, drafts: {} }));
const { setPriority, gather } = await import('../cli/build-priority.mjs');
const { loadStore, journalDir } = await import('../cli/builds-store.mjs');
const r = setPriority(['banner widgets', 'other'], 'urgent', 'test');
assert.deepEqual(r.ids, ['banner-widgets', 'other']);
const store = loadStore();
assert.deepEqual(store.builds.map((b) => b.priority), ['P0', 'P0']);
assert.ok(store.builds.every((b) => b.rev === 2));
assert.ok(journalDir());
assert.throws(() => setPriority(['other'], 'soon'), /unknown priority/);
assert.throws(() => setPriority(['nobody'], 'low'), /no build/);
assert.equal(p.priorityMap(gather()).other.priority, 'P0');
n++;
rmSync(dir, { recursive: true, force: true });
console.log(`✓ build priority — ${n} checks`);
