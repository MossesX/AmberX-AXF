// node --test deploy/pipeline-status/status.test.mjs — the pipeline status snapshot (pipeline-snapshot@1): the pure
// core, and the CLI against a temp builds store, temp slots, a temp main hold and a scratch checkout. Nothing live.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as C from './core.mjs';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const ago = (min) => new Date(NOW - min * 60e3).toISOString();
const step = (id, extra = {}) => ({ id, text: `step ${id}`, model: 'Opus', ...extra });
// only one build holds the active place; the others in flight here run beside the line (hand builds), as on a real day
const BESIDE = { hand: { at: '2026-12-01T10:00:00.000Z', by: 'Brett' } };
const p2 = (id, status, extra = {}) => ({ id, title: `Build ${id}`, flow: 'pipeline-2', status, statusAt: ago(30), createdAt: ago(600), priority: 'P2', steps: [step('s1')], notes: [], ...extra });
const BUILDS = [
  { id: 'asked', title: 'Asked for', status: 'pending', createdAt: ago(5000), updatedAt: ago(5000), steps: [] },
  p2('waits', 'split', { statusAt: ago(200), priority: 'P1' }),
  p2('held-waiting', 'split', { pipeline: { heldAt: ago(90), heldBy: 'Brett', heldWhy: 'not yet' } }),
  p2('getting-ready', 'ready', BESIDE),
  p2('active', 'building', { number: 'B-0042', statusAt: ago(12), steps: [step('s1', { status: 'completed', done: true }), step('s2', { status: 'building', model: 'Fable', account: 'w2', tmux: 'axf-active--s2--joey' }), step('s3')], pipeline: { account: 'w1', session: 'axf-active--joey' } }),
  p2('stopped', 'building', { statusAt: ago(400), pipeline: { heldAt: ago(300), heldBy: 'claude-overnight', heldWhy: 'stopped: claude-overnight asked for pending' } }),
  p2('built', 'build-complete', BESIDE),
  p2('red-ci', 'failed', { ...BESIDE, failedFrom: 'running-ci', attempt: 2, statusAt: ago(45), failure: { kind: 'ci-red', status: 'running-ci', why: 'CI is red on abc123 (tests)', at: ago(45), retry: 'fix-pr' } }),
  p2('fix-red-ci-1', 'building', { createdAt: ago(40), fixFor: { build: 'red-ci', attempt: 1 }, hand: { at: ago(40), by: 'lander' }, priority: 'P0' }),
  p2('landing', 'running-ci', { ...BESIDE, pr: '#77' }),
  p2('fresh-landed', 'landed', { landedAt: ago(20), landed: { sha: 'a'.repeat(40), pr: 80 }, pr: '#80' }),
  p2('on-the-vps', 'landed', { landedAt: ago(600), landed: { sha: 'b'.repeat(40), pr: 70 }, pr: '#70' }),
  p2('long-ago', 'landed', { landedAt: ago(60 * 24 * 10), landed: { sha: 'c'.repeat(40) } }),
  p2('thrown-out', 'rejected', { rejection: { reason: 'not-from-plan-studio', detail: 'No Plan Studio record for "thrown-out".', at: ago(70), by: 'intake-gate', from: 'pending' } }),
  p2('gone', 'archived', { archivedFrom: 'building' }),
  { id: 'deleted-one', title: 'x', status: 'pending', deleted: true, steps: [] },
];
const SLOTS = { cap: 3, used: 2, free: 1, queued: 0, emergency: { used: 0, cap: 2 }, running: [
  { id: 'hl-1', name: 'active', kind: 'headless', priority: 'normal', build: 'active', session: 'axf-active--s2--joey', by: 'pipeline', startedAt: ago(12) },
  { id: 'hl-2', name: 'fix-red-ci-1', kind: 'headless', priority: 'urgent', build: 'fix-red-ci-1', session: 'axf-fix-red-ci-1--lenny', by: 'lander', startedAt: ago(3) }] };
const facts = () => ({ host: 'test-vps', installed: (b) => (b.landed?.sha === 'b'.repeat(40) ? true : b.landed?.sha === 'a'.repeat(40) ? false : null),
  hold: { state: 'clear', since: '', history: [{ at: ago(900), event: 'held', build: 'old-build' }] },
  triage: [{ model: 'Opus', rule: 'default', why: 'no rule matched', lane: 'step', at: ago(2), build: 'active', step: 's3' }, { model: 'Fable', rule: 'contracts', why: 'touches a schema', lane: 'step', at: ago(14), build: 'active', step: 's2' }],
  issues: [{ kind: 'build-stuck', build: 'built', status: 'build-complete', minutes: 25 }, { kind: 'build-stuck', build: 'asked', status: 'pending', minutes: 4000 }, { kind: 'build-stuck', build: 'waits', status: 'split', minutes: 190 }] });
const snap = () => C.snapshotOf({ builds: BUILDS, slots: SLOTS, facts: facts(), now: NOW });
const chip = (s, id) => s.stages.flatMap((x) => x.builds).find((b) => b.id === id);

test('stages: Pending through Installed on the VPS, left to right, every build on its own', () => {
  const s = snap();
  assert.equal(s.$axf, 'pipeline-snapshot@1'); assert.equal(s.generatedAt, '2026-12-01T12:00:00.000Z'); assert.equal(s.host, 'test-vps');
  assert.deepEqual(s.stages.map((x) => x.id), ['pending', 'queued', 'preparing', 'building', 'built', 'landing', 'landed', 'installed']);
  assert.deepEqual(s.stages.map((x) => x.label)[0], 'Pending'); assert.equal(s.stages.at(-1).label, 'Installed on VPS');
  const where = Object.fromEntries(s.stages.map((x) => [x.id, x.builds.map((b) => b.id)]));
  assert.deepEqual(where, { pending: ['asked'], queued: ['waits', 'held-waiting'], preparing: ['getting-ready'], building: ['fix-red-ci-1', 'stopped', 'active'], built: ['built'], landing: ['red-ci', 'landing'], landed: ['fresh-landed'], installed: ['on-the-vps'] });
  // within a stage: by priority (the urgent fix build first), then the one that has been there longest
  assert.deepEqual(s.stages.map((x) => x.count), [1, 2, 1, 3, 1, 2, 1, 1]);
  assert.equal(s.counts.olderLanded, 1, 'a build that landed ten days ago is counted, not drawn');
  assert.equal(s.counts.archived, 1); assert.equal(s.counts.rejected, 1);
  assert.ok(!chip(s, 'gone') && !chip(s, 'thrown-out') && !chip(s, 'deleted-one') && !chip(s, 'long-ago'), 'archived, rejected, deleted and old landed builds are off the map');
});

test('a failed build stays on the stage it failed at; installed means its merge is in the VPS checkout', () => {
  const s = snap();
  const red = chip(s, 'red-ci');
  assert.equal(red.stage, 'landing'); assert.equal(red.flags.failed, true); assert.equal(red.tone, 'danger'); assert.equal(red.label, 'failed, attempt 2'); assert.match(red.why, /CI is red/);
  assert.equal(chip(s, 'fresh-landed').stage, 'landed'); assert.equal(chip(s, 'on-the-vps').stage, 'installed'); assert.equal(chip(s, 'on-the-vps').tone, 'success');
  assert.equal(C.stageOf({ status: 'failed' }), 'building', 'a failure with no trace of where: building');
  assert.equal(C.stageOf({ status: 'landed' }, { installed: null }), 'landed', 'unknown is not installed');
});

test('the active build, held, stopped, failed and stuck show by flag and tone, with how long', () => {
  const s = snap();
  assert.deepEqual([s.active.id, s.active.number, s.active.label, s.active.ageSec], ['active', 'B-0042', 'Building', 720]); assert.deepEqual(s.breach, []);
  const a = chip(s, 'active');
  assert.equal(a.flags.active, true); assert.equal(a.tone, 'accent'); assert.deepEqual(a.steps, { done: 1, total: 3 }); assert.equal(a.model, 'Fable'); assert.equal(a.account, 'w2');
  const st = chip(s, 'stopped');
  assert.deepEqual([st.flags.stopped, st.flags.held, st.tone, st.heldBy, st.ageSec], [true, true, 'warning', 'claude-overnight', 400 * 60]); assert.match(st.why, /stopped/);
  assert.deepEqual([chip(s, 'held-waiting').flags.held, chip(s, 'held-waiting').flags.stopped], [true, false]);
  assert.deepEqual(s.attention.stopped.map((x) => x.id), ['stopped']); assert.deepEqual(s.attention.held.map((x) => x.id), ['held-waiting']);
  assert.deepEqual(s.attention.failed.map((x) => [x.id, x.ageSec]), [['red-ci', 2700]]);
  assert.deepEqual(s.attention.stuck.map((x) => x.id), ['built'], 'waiting in Pending or the Queue is never stuck, however long');
  assert.equal(chip(s, 'built').flags.stuck, true); assert.match(chip(s, 'built').why, /25 min past its time/);
  assert.deepEqual([s.counts.held, s.counts.stopped, s.counts.failed, s.counts.stuck], [1, 1, 1, 1]);
  assert.equal(chip(s, 'fix-red-ci-1').flags.fix, true); assert.equal(chip(s, 'fix-red-ci-1').flags.hand, true);
});

test('slot lanes: one per slot, the step, model, account and running time of what works in it; free slots too', () => {
  const s = snap();
  assert.deepEqual([s.slots.cap, s.slots.used, s.slots.free], [3, 2, 1]); assert.equal(s.slots.lanes.length, 3);
  const [one, two, three] = s.slots.lanes;
  assert.deepEqual([one.slot, one.state, one.build, one.step, one.model, one.account, one.session, one.runningSec], [1, 'busy', 'active', 's2', 'Fable', 'w2', 'axf-active--s2--joey', 720]);
  assert.deepEqual([two.build, two.priority, two.by, two.runningSec], ['fix-red-ci-1', 'urgent', 'lander', 180]);
  assert.deepEqual([three.slot, three.state, three.build, three.runningSec], [3, 'free', '', null]);
  assert.equal(C.snapshotOf({ builds: BUILDS, slots: null, now: NOW }).slots, null, 'slots that could not be read are null, not zero');
});

test('gates: each with its state and its last trip', () => {
  const g = Object.fromEntries(snap().gates.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(g), ['build-id', 'active-place', 'stopped', 'main-hold', 'model-triage', 'ci', 'fix-pr', 'merge']);
  assert.deepEqual([g['build-id'].state, g['build-id'].lastTrip.build, g['build-id'].lastTripAgeSec], ['ok', 'thrown-out', 4200]); assert.match(g['build-id'].lastTrip.why, /No Plan Studio record/);
  assert.deepEqual([g['active-place'].state, g['active-place'].active], ['ok', 'active']);
  assert.deepEqual([g.stopped.state, g.stopped.holding, g.stopped.lastTrip.build], ['holding', ['stopped'], 'stopped']);
  assert.deepEqual([g['main-hold'].state, g['main-hold'].lastTrip.build], ['ok', 'old-build']);
  assert.deepEqual([g['model-triage'].state, g['model-triage'].lastTrip.build], ['ok', 'active']); assert.match(g['model-triage'].lastTrip.why, /s2: Fable \(contracts, step\)/);
  assert.deepEqual([g.ci.state, g.ci.holding, g.ci.lastTrip.build], ['holding', ['red-ci'], 'red-ci']);
  assert.deepEqual([g['fix-pr'].state, g['fix-pr'].holding, g['fix-pr'].lastTrip.build], ['holding', ['fix-red-ci-1'], 'red-ci']); assert.match(g['fix-pr'].lastTrip.why, /fix attempt 1 went out as fix-red-ci-1/);
  assert.deepEqual([g.merge.state, g.merge.lastTrip], ['ok', null]);
  for (const x of Object.values(g)) assert.ok(x.label && x.about, x.id);
  // what the host could not read is unknown, never ok
  const blind = Object.fromEntries(C.gatesOf(BUILDS, { now: NOW }).map((x) => [x.id, x.state]));
  assert.deepEqual([blind['main-hold'], blind['model-triage']], ['unknown', 'unknown']);
  const held = Object.fromEntries(C.gatesOf(BUILDS, { hold: { state: 'red', since: ago(8), redSha: 'deadbeefcafe', skip: { build: 'skipped-one' } }, now: NOW }).map((x) => [x.id, x]));
  assert.deepEqual([held['main-hold'].state, held['main-hold'].lastTrip.build], ['holding', 'skipped-one']); assert.match(held['main-hold'].lastTrip.why, /main is red at deadbeefc/);
  // two builds active = the breach shows on the gate
  const two = C.snapshotOf({ builds: [...BUILDS, p2('second', 'sending', { statusAt: ago(1) })], now: NOW });
  assert.deepEqual(two.breach, ['second']); assert.equal(two.gates.find((x) => x.id === 'active-place').state, 'holding');
});

test('freshness: a snapshot older than three minutes is stale; the summary says it all in a few lines', () => {
  const s = snap();
  assert.deepEqual(C.freshness(s, NOW + 60e3), { fresh: true, ageSec: 60, maxAgeSec: 180 });
  assert.equal(C.freshness(s, NOW + 181e3).fresh, false); assert.equal(C.freshness(null, NOW).fresh, false); assert.equal(C.freshness({ generatedAt: 'nope' }, NOW).ageSec, null);
  const text = C.summaryLines(s).join('\n');
  assert.match(text, /Pending 1 · Queue 2 · Getting ready 1 · Building 3 · Built 1 · Landing 2 · Landed 1 · Installed on VPS 1/);
  assert.match(text, /Active: active · Building for 12 min/); assert.match(text, /slot 1: active\/s2 · Fable · w2 · 12 min/);
  assert.match(text, /Gates holding: Stopped stays stopped \(stopped\); CI gate \(red-ci\); Fix PR \(fix-red-ci-1\)/); assert.match(text, /Stopped: stopped \(7 h\)/);
});

test('one build in detail: what the chip says, plus its status history, steps, notes, session, PR link and log tail', () => {
  const b = { ...BUILDS.find((x) => x.id === 'red-ci'), pr: '#77', branch: 'claude/red-ci', number: 'B-0077',
    statusLog: [{ status: 'building', at: ago(200), by: 'orchestrator', why: 's1 is in a slot' }, { status: 'running-ci', at: ago(60), by: 'lander' }, { status: 'failed', at: ago(45), by: 'lander', attempt: 2, why: 'CI is red on abc123 (tests)' }],
    steps: [step('s1', { status: 'in-pr', done: true, tmux: 'axf-red-ci--s1--joey', account: 'w1' }), step('s2', { status: 'failed', model: 'Fable' }), step('s3', { skip: true })],
    notes: [{ text: 'Lander: failed in running-ci, attempt 2.', at: ago(45), by: 'lander' }], pipeline: { session: 'axf-red-ci--joey' }, fixOnBranch: { reason: 'every failing file exists only on this branch', files: ['src/a/b.mjs'] } };
  const d = C.buildDetail(b, { now: NOW, repo: 'MossesX/AmberX-AXF', log: { source: '/root/axf-builds/red-ci/red-ci.log', lines: Array.from({ length: 80 }, (_, i) => `line ${i + 1}`) } });
  assert.deepEqual([d.id, d.number, d.stage, d.label, d.flags.failed, d.pr, d.prUrl, d.branch], ['red-ci', 'B-0077', 'landing', 'failed, attempt 2', true, '#77', 'https://github.com/MossesX/AmberX-AXF/pull/77', 'claude/red-ci']);
  assert.deepEqual(d.history.map((h) => [h.status, h.label, h.by]), [['building', 'Building', 'orchestrator'], ['running-ci', 'Running CI', 'lander'], ['failed', 'failed, attempt 2', 'lander']]); assert.equal(d.history.at(-1).why, 'CI is red on abc123 (tests)');
  assert.deepEqual(d.steps, { done: 1, total: 2 }); assert.deepEqual(d.stepList.map((s) => [s.id, s.status, s.done, s.model, s.account]), [['s1', 'in-pr', true, 'Opus', 'w1'], ['s2', 'failed', false, 'Fable', '']]);
  assert.deepEqual(d.sessions, ['axf-red-ci--joey', 'axf-red-ci--s1--joey']); assert.equal(d.notes.length, 1); assert.deepEqual([d.failure.kind, d.failure.retry], ['ci-red', 'fix-pr']);
  assert.equal(d.fixOnBranch.reason, 'every failing file exists only on this branch');
  assert.equal(d.log.lines.length, 60, 'the last 60 lines'); assert.equal(d.log.lines.at(-1), 'line 80');
  const bare = C.buildDetail({ id: 'plain', title: 'Plain', status: 'pending', steps: [] }, { now: NOW });
  assert.deepEqual([bare.prUrl, bare.history, bare.stepList, bare.sessions, bare.log.lines, bare.failure], ['', [], [], [], [], null]);
});

test('the actions that fit a build where it is: hold before the line, stop once started, release when held, retry when failed', () => {
  const b = (o) => ({ id: 'x', flow: 'pipeline-2', steps: [], ...o });
  assert.deepEqual(C.actionsFor(b({ status: 'pending' })), ['hold', 'archive']);
  assert.deepEqual(C.actionsFor(b({ status: 'split' })), ['hold', 'archive']);
  assert.deepEqual(C.actionsFor(b({ status: 'building' })), ['stop', 'archive']);
  assert.deepEqual(C.actionsFor(b({ status: 'running-ci' })), ['stop', 'archive']);
  assert.deepEqual(C.actionsFor(b({ status: 'failed', failedFrom: 'running-ci' })), ['stop', 'retry', 'archive']);
  assert.deepEqual(C.actionsFor(b({ status: 'building', pipeline: { heldAt: ago(5), heldBy: 'Brett' } })), ['release', 'archive'], 'held or stopped: only a release or an archive');
  assert.deepEqual(C.actionsFor(b({ status: 'building', emergency: { at: ago(5) } })), ['archive'], 'an emergency build is never held');
  assert.deepEqual(C.actionsFor(b({ status: 'pending', hand: { at: ago(5) } })), ['archive']);
  for (const gone of [b({ status: 'archived' }), b({ status: 'landed' }), b({ status: 'building', deleted: true }), { id: 'old', status: 'building' }, null]) assert.deepEqual(C.actionsFor(gone), []);
  assert.ok(!C.actionsFor(b({ status: 'pending' })).includes('queue'), 'queueing is never offered');
  assert.deepEqual(C.BUILD_ACTIONS.filter((a) => a.confirm).map((a) => a.id), ['stop', 'archive'], 'the destructive ones ask first');
  assert.deepEqual(C.buildDetail(b({ status: 'building', title: 'X' }), { now: NOW }).actions, ['stop', 'archive']);
});

// ------------------------------------------------------------------ the CLI against a temp store

function scene() {
  const dir = mkdtempSync(join(tmpdir(), 'axf-pipeline-status-'));
  const checkout = join(dir, 'checkout'); mkdirSync(checkout);
  const git = (...a) => spawnSync('git', a, { cwd: checkout, encoding: 'utf8' }).stdout.trim();
  git('init', '-q', '-b', 'main'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'merge of the installed build');
  const installedSha = git('rev-parse', 'HEAD');
  const env = { ...process.env, AXF_BUILDS_STORE: join(dir, 'store.json'), AXF_BUILD_IDS_DIR: join(dir, 'ids'), AXF_BUILD_ITEMS_MODE: 'local', AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: '0', AXF_DATA_URL: 'off',
    AXF_SLOTS_DIR: join(dir, 'slots'), AXF_MAIN_HOLD_FILE: join(dir, 'main-hold.json'), AXF_MODEL_TRIAGE_DIR: join(dir, 'triage'), AXF_PIPELINE_STATUS_DIR: join(dir, 'status'), AXF_PIPELINE_STATUS_CHECKOUT: checkout, AXF_REAPER: 'off' };
  delete env.AXF_CONSOLE_ROOT;
  const io = fileURLToPath(new URL('../../framework/cli/builds-store.mjs', import.meta.url));
  const core = fileURLToPath(new URL('../../framework/plan/builds-store-core.mjs', import.meta.url));
  const code = `import * as io from ${JSON.stringify(io)}; import * as c from ${JSON.stringify(core)};
    const at = new Date(Date.now() - 3600e3).toISOString();
    io.withStore((s) => { for (const id of ['st-pending', 'st-queued', 'st-active', 'st-stopped', 'st-installed', 'st-landed']) s.builds.push(c.normBuild({ id, title: 'Build ' + id, flow: 'pipeline-2', status: 'pending', steps: [{ id: 's1', text: 'x', model: 'Opus' }], createdAt: at }, { now: at })); return s; }, { by: 't' });
    for (const id of ['st-queued', 'st-active', 'st-stopped']) io.setFlowStatus(id, 'split', { by: 't' });
    io.setFlowStatus('st-stopped', 'building', { by: 't' });
    io.withStore((s) => { c.findBuild(s, 'st-stopped').status = 'pending'; return s; }, { by: 'reconciler' });
    io.setFlowStatus('st-active', 'pulling-main', { by: 'orchestrator' });
    io.withStore((s) => { for (const [id, sha] of [['st-installed', ${JSON.stringify(installedSha)}], ['st-landed', '${'d'.repeat(40)}']]) { const b = c.findBuild(s, id); b.status = 'landed'; b.landedAt = new Date().toISOString(); b.pr = '#9'; b.landed = { pr: 9, sha, mergedAt: b.landedAt, ci: 'success', ciAt: b.landedAt }; } return s; }, { by: 't', restore: true });
    console.log(JSON.stringify(Object.fromEntries(io.loadStore().builds.map((b) => [b.id, b.status]))));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const cli = (...args) => { const x = spawnSync(process.execPath, [fileURLToPath(new URL('./status.mjs', import.meta.url)), ...args], { env, encoding: 'utf8', timeout: 120e3 }); return { code: x.status, out: x.stdout, err: x.stderr }; };
  return { dir, env, cli, statuses: JSON.parse(r.stdout.trim().split('\n').pop()) };
}

test('against a temp store: the snapshot is made from the real store, slots, hold and checkout', () => {
  const x = scene();
  const r = x.cli('--json');
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out.trim().split('\n').pop());
  assert.equal(out.ok, true); assert.equal(out.source, 'live'); assert.equal(out.fresh, true);
  const s = out.snapshot;
  assert.equal(s.$axf, 'pipeline-snapshot@1'); assert.ok(Math.abs(Date.parse(s.generatedAt) - Date.now()) < 60e3, 'generatedAt is now');
  const where = Object.fromEntries(s.stages.map((st) => [st.id, st.builds.map((b) => b.id).sort()]));
  assert.deepEqual(where.pending, ['st-pending']); assert.deepEqual(where.queued, ['st-queued']); assert.deepEqual(where.preparing, ['st-active']); assert.deepEqual(where.building, ['st-stopped']);
  assert.deepEqual(where.landed, ['st-landed'], 'a merge the checkout does not have is landed, not installed'); assert.deepEqual(where.installed, ['st-installed'], 'a merge in the VPS checkout is installed');
  assert.equal(s.active.id, 'st-active');
  assert.deepEqual(s.attention.stopped.map((b) => b.id), ['st-stopped'], 'the build sent back to pending is held where it was, and shows as stopped');
  assert.deepEqual(s.gates.find((g) => g.id === 'stopped').holding, ['st-stopped']);
  assert.equal(s.gates.find((g) => g.id === 'main-hold').state, 'ok'); assert.equal(s.gates.find((g) => g.id === 'model-triage').state, 'ok');
  assert.ok(s.slots && Array.isArray(s.slots.lanes), 'the slot lanes are there'); assert.deepEqual(s.missing, []);
  assert.match(x.cli().out, /Pending 1 · Queue 1 · Getting ready 1 · Building 1 · Built 0 · Landing 0 · Landed 1 · Installed on VPS 1/);
});

test('write keeps the snapshot for the console; last answers it with its age, fresh or stale', () => {
  const x = scene();
  const none = x.cli('last', '--json');
  assert.equal(none.code, 1); assert.match(JSON.parse(none.out).why, /no pipeline status has been written yet/);
  assert.equal(x.cli('write', '--json').code, 0);
  const file = join(x.env.AXF_PIPELINE_STATUS_DIR, 'snapshot.json');
  const kept = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(kept.$axf, 'pipeline-snapshot@1');
  const last = JSON.parse(x.cli('last', '--json').out);
  assert.deepEqual([last.ok, last.fresh, last.source], [true, true, 'host-file']); assert.ok(last.ageSec <= 30); assert.equal(last.snapshot.generatedAt, kept.generatedAt);
  // the VPS stopped writing ten minutes ago: still answered, marked stale
  writeFileSync(file, JSON.stringify({ ...kept, generatedAt: new Date(Date.now() - 600e3).toISOString() }));
  const stale = JSON.parse(x.cli('last', '--json').out);
  assert.deepEqual([stale.ok, stale.fresh], [true, false]); assert.ok(stale.ageSec >= 600); assert.match(x.cli('last').out, /^STALE \(6\d\d s old\)/);
});

test('status.mjs build <id>: the build read from the store, with the tail of its session log; an id nobody has is exit 1', () => {
  const x = scene();
  const wt = join(x.dir, 'worktrees'); mkdirSync(join(wt, 'st-active'), { recursive: true });
  writeFileSync(join(wt, 'st-active', 'st-active.log'), '# agent joey\n\x1b[32m▸ Bash: npm test\x1b[0m\n  ↳ 12 passed\n');
  const env = { ...x.env, AXF_PIPELINE_WORKTREES: wt };
  const cli = (...a) => { const r = spawnSync(process.execPath, [fileURLToPath(new URL('./status.mjs', import.meta.url)), ...a], { env, encoding: 'utf8', timeout: 120e3 }); return { code: r.status, out: r.stdout }; };
  const r = cli('build', 'st-active', '--json');
  assert.equal(r.code, 0); const d = JSON.parse(r.out.trim().split('\n').pop());
  assert.equal(d.ok, true); assert.deepEqual([d.build.id, d.build.status, d.build.stage, d.build.flags.active], ['st-active', 'pulling-main', 'preparing', true]);
  assert.deepEqual(d.build.history.map((h) => h.status), ['pending', 'split', 'pulling-main'].filter((s) => d.build.history.some((h) => h.status === s))); assert.equal(d.build.history.at(-1).status, 'pulling-main'); assert.equal(d.build.history.at(-1).by, 'orchestrator');
  assert.deepEqual(d.build.log.lines, ['# agent joey', '▸ Bash: npm test', '  ↳ 12 passed'], 'the log tail, colour codes stripped'); assert.match(d.build.log.source, /st-active\.log$/);
  const stopped = JSON.parse(cli('build', 'st-stopped', '--json').out.trim().split('\n').pop()).build;
  assert.deepEqual([stopped.flags.stopped, stopped.flags.held, stopped.heldBy], [true, true, 'reconciler']); assert.match(stopped.why, /stopped/); assert.deepEqual(stopped.log.lines, []);
  assert.match(cli('build', 'st-active').out, /^B-\d+ Build st-active \(st-active\)\nPulling in main · preparing/);
  const none = cli('build', 'nope', '--json'); assert.equal(none.code, 1); assert.equal(JSON.parse(none.out).code, 'not_found');
});

test('a part that cannot be read is named, and the rest is still answered', () => {
  const x = scene();
  writeFileSync(x.env.AXF_BUILDS_STORE, '{ this is not json');
  const out = JSON.parse(x.cli('--json').out.trim().split('\n').pop());
  assert.equal(out.ok, true); assert.ok(out.snapshot.missing.some((m) => /^the builds store: /.test(m)), JSON.stringify(out.snapshot.missing));
  assert.deepEqual(out.snapshot.stages.map((s) => s.count), [0, 0, 0, 0, 0, 0, 0, 0]); assert.ok(out.snapshot.slots);
});
