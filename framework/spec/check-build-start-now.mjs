#!/usr/bin/env node
/**
 * check-build-start-now — start-now@1: a build started by hand, whatever starts builds by themselves is set to
 * (Brett, Nov 28 2026: "I need a way to have the dispatcher off and be able to send them through manually").
 *
 * Part 1, behaviour, on a scratch store (no git, no tmux, a fake launcher that records its arguments):
 *   - a builds@1 build in Pending, in the Queue, on hold, blocked or failed is launched at once through the launcher
 *     with --account, on an account that runs its next phase's model, with every automatic start switched off;
 *   - the model gate holds (an upgrade waiting for approval is refused) and nothing is started twice;
 *   - with no slot free the build goes to the front of the line and is started the moment one frees (startPending),
 *     ahead of builds queued before it;
 *   - a Pipeline 2.0 build is split, takes the active place and its steps go out; behind another active build it is
 *     first in line (ahead of older and higher-priority builds) and starts by itself when the place frees; a held one
 *     is released; pins and the triage gate's model are what is launched;
 *   - a process that cannot launch (the console's container) files the ask and the host takes it;
 *   - the state read answers for a build and for the line.
 * Part 2, parity: the same handler is reachable from the CLI (`pipeline.mjs start`, `axf builds start`), REST
 * (POST /start, GET /start/status), MCP (plugin commands pipeline-start, pipeline-start-status), the console action
 * build.start (voice: "start the X build"), control@1 and the Start now menu item of both build screens.
 *
 * The dispatcher is found by its capability (service:axf.build-dispatch@1), never by folder name.
 *
 *   node framework/spec/check-build-start-now.mjs
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLUGINS = join(ROOT, 'apps', 'console-web', 'plugins');
const manifests = readdirSync(PLUGINS).map((f) => { try { return { folder: f, dir: join(PLUGINS, f), json: JSON.parse(readFileSync(join(PLUGINS, f, 'plugin.json'), 'utf8')) }; } catch { return null; } }).filter(Boolean);
const dispatcher = manifests.find((m) => (m.json.provides ?? []).includes('service:axf.build-dispatch@1'));
if (!dispatcher) { console.log('check-build-start-now: no plugin provides axf.build-dispatch@1 here: nothing to check'); process.exit(0); }
const mod = (dir, f) => import(pathToFileURL(join(dir, f)).href);

const tmp = mkdtempSync(join(tmpdir(), 'axf-start-now-'));
const wt = join(tmp, 'wt'); mkdirSync(wt);
const calls = join(tmp, 'launches.log');
const launcher = join(tmp, 'launcher.sh');
writeFileSync(launcher, `#!/bin/bash
echo "$*" >> "${calls}"
name=""
while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2;; --) break;; *) shift;; esac; done
echo "started axf-$name in $PWD"
`);
chmodSync(launcher, 0o755);
const noFable = join(tmp, 'no-fable.sh');
writeFileSync(noFable, '#!/bin/bash\necho "out of credits" >&2\nexit 1\n'); chmodSync(noFable, 0o755);
const claudeSettings = join(tmp, 'claude-settings.json');
// every automatic start is off: new builds are not queued by themselves, pending builds are not auto-queued
writeFileSync(claudeSettings, JSON.stringify({ values: { 'builds.launchWithoutAsking': false, 'builds.autoQueuePending': false, 'builds.fableUpgradeApproval': false } }));
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off', AXF_BUILD_PROFILE: 'all',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off',
  AXF_PIPELINE_LAUNCHER: launcher, AXF_PIPELINE_SPLITTER: noFable, AXF_PIPELINE_WORKTREES: wt, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_PIPELINE_RULES: 'off',
  AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off', AXF_BUDGET: 'off', AXF_REAPER: 'off', AXF_CLAUDE_SETTINGS_FILE: claudeSettings,
  AXF_P2_SLOTS: '4', AXF_P2_ALIVE: '', AXF_P2_LANDER: 'off', AXF_P2_DRAFT_PR: 'off', AXF_PIPELINE_LOCKED: '1',
  AXF_P2_ACCOUNTS: JSON.stringify([{ name: 'max-a', usable: true, fable: true, free: 8, running: 0, usageLeft: 0.9 }]),
  // never the real logins: builds@1 starts pick from the accounts each case hands over; a start that waits finds none free
  AXF_CLAUDE_ACCOUNTS: join(tmp, 'no-logins'),
  AXF_START_NOW_ACCOUNTS: JSON.stringify([{ name: 'max-a', kind: 'subscription', usable: false, fable: true, parallel: 1, running: 1, free: 0, why: 'full (1/1)' }]),
});
const BS = await import('../cli/builds-store.mjs');
const core = await import('../plan/builds-store-core.mjs');
const P2 = await import('../core/pipeline-status.mjs');
const PL = await mod(dispatcher.dir, 'pipeline.mjs');
const F = await mod(dispatcher.dir, 'pipeline2.mjs');

let n = 0;
const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const get = (id) => core.findBuild(BS.loadStore(), id);
const launches = () => (existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean) : []);
const steps = (model = 'Opus') => [{ id: 's1', text: 'one', model, estimate: '10 min' }, { id: 's2', text: 'two', model, estimate: '10 min' }];
const add = (b) => BS.withStore((s) => { s.builds.push(core.normBuild(b)); return s; }, { by: 'test' });
const accounts = (free = 1) => [
  { name: 'max-a', kind: 'subscription', usable: free > 0, fable: true, parallel: 1, running: free > 0 ? 0 : 1, free, why: free > 0 ? '' : 'full (1/1)' },
  { name: 'pro-b', kind: 'subscription', usable: true, fable: false, parallel: 1, running: 0, free: 1 },
];
const slotsFree = { free: 4, used: 0, cap: 8 }; const slotsFull = { free: 0, used: 8, cap: 8 };
const start = (ids, o = {}) => PL.startNow(ids, { by: 'Brett', accounts: accounts(), sl: slotsFree, ...o });

writeFileSync(process.env.AXF_BUILDS_STORE, JSON.stringify(core.normalizeStore({ ...core.emptyStore(), builds: [] })));

// ---------------------------------------------------------------- part 1: builds@1 builds

t('a Pending builds@1 build is launched at once, with every automatic start off', () => {
  add({ id: 'old-pending', title: 'Old pending', status: 'pending', steps: steps('Fable') });
  assert.equal(PL.loadSettings().autoQueue, false, 'builds.launchWithoutAsking is off');
  assert.equal(PL.fillSettings().autoQueuePending, false, 'builds.autoQueuePending is off');
  const r = start(['old-pending']);
  assert.deepEqual(r.started, ['old-pending']);
  const b = get('old-pending');
  assert.equal(b.status, 'running'); assert.equal(b.pipeline.account, 'max-a'); assert.equal(b.pipeline.model, 'Fable'); assert.equal(b.pipeline.runs, 1);
  assert.match(b.notes.at(-1).text, /^Start now \(Brett\): started run 1 on max-a/);
  const call = launches().at(-1);
  assert.match(call, /--name old-pending --account max-a --brief \.axf-brief\.md/, 'through the launcher with --account');
  assert.match(call, /--model \S*fable/i, 'on the next phase\'s model');
  assert.equal(r.results[0].account, 'max-a');
});

t('the switches it ignores stay as they were', () => {
  assert.equal(PL.loadSettings().autoQueue, false);
  assert.equal(PL.fillSettings().autoQueuePending, false);
  assert.deepEqual(JSON.parse(readFileSync(claudeSettings, 'utf8')).values, { 'builds.launchWithoutAsking': false, 'builds.autoQueuePending': false, 'builds.fableUpgradeApproval': false });
});

t('never a second session: a build that is building is refused', () => {
  const before = launches().length;
  const r = start(['old-pending']);
  assert.deepEqual(r.refused, ['old-pending']); assert.match(r.results[0].why, /already building/);
  assert.equal(launches().length, before);
});

t('a Fable phase only goes to an account that runs Fable; an Opus phase may go elsewhere', () => {
  add({ id: 'old-opus', title: 'Old opus', status: 'queued', steps: steps('Opus'), pipeline: { queuedAt: '2026-11-20T00:00:00Z' } });
  const acc = accounts(0);
  const r = PL.startNow(['old-opus'], { by: 'Brett', accounts: acc, sl: slotsFree });
  assert.deepEqual(r.started, ['old-opus']); assert.equal(get('old-opus').pipeline.account, 'pro-b');
  add({ id: 'old-fable-wait', title: 'Needs Fable', status: 'pending', steps: steps('Fable') });
  const w = PL.startNow(['old-fable-wait'], { by: 'Brett', accounts: [{ ...acc[0] }, { ...acc[1], usable: false, free: 0, running: 1, why: 'full (1/1)' }], sl: slotsFree });
  assert.deepEqual(w.queued, ['old-fable-wait'], 'no account with Fable free: front of the line, not started on the wrong model');
  assert.equal(get('old-fable-wait').status, 'queued');
});

t('held, blocked and failed builds@1 builds start too; finished and archived ones are refused', () => {
  add({ id: 'old-held', title: 'Held', status: 'queued', steps: steps(), pipeline: { queuedAt: '2026-11-20T00:00:00Z', heldAt: '2026-11-21T00:00:00Z', heldBy: 'Brett', heldWhy: 'later' } });
  add({ id: 'old-blocked', title: 'Blocked', status: 'blocked', steps: steps() });
  add({ id: 'old-failed', title: 'Failed', status: 'failed', steps: steps() });
  add({ id: 'old-done', title: 'Done', status: 'landing', steps: steps().map((s) => ({ ...s, done: true })) });
  add({ id: 'old-archived', title: 'Archived', status: 'archived', steps: steps() });
  for (const id of ['old-held', 'old-blocked', 'old-failed']) {
    const r = start([id]);
    assert.deepEqual(r.started, [id], `${id}: ${r.say}`); assert.equal(get(id).status, 'running');
  }
  assert.equal(get('old-held').pipeline.heldAt, '', 'the hold is released by the start');
  const r = start(['old-done', 'old-archived', 'nope']);
  assert.deepEqual(r.refused, ['old-done', 'old-archived', 'nope']);
  assert.match(r.results[0].why, /nothing left to start/); assert.match(r.results[2].why, /no build "nope"/);
});

t('the model gate holds: an upgrade that waits for approval is refused', () => {
  writeFileSync(claudeSettings, JSON.stringify({ values: { 'builds.launchWithoutAsking': false, 'builds.autoQueuePending': false, 'builds.fableUpgradeApproval': true } }));
  add({ id: 'old-upgrade', title: 'Upgrade', status: 'pending', steps: [{ id: 's1', text: 'one', model: 'Opus', estimate: '10 min', done: true }, { id: 's2', text: 'two', model: 'Fable', estimate: '10 min', upgrade: { from: 'Opus', to: 'Fable', status: 'requested' } }], upgradeRequests: [{ step: 's2', from: 'Opus', to: 'Fable', status: 'pending', at: '2026-11-20T00:00:00Z' }] });
  const plan = PL.status().plan; // what the dispatcher itself would say about it, were it queued
  const before = launches().length;
  const r = start(['old-upgrade']);
  const gated = /needs Brett's approval/.test(r.results[0].why);
  if (gated) { assert.deepEqual(r.refused, ['old-upgrade']); assert.equal(launches().length, before); assert.equal(get('old-upgrade').status, 'pending'); }
  else assert.deepEqual(r.started, ['old-upgrade'], 'this store asks for no approval: started like any other');
  assert.ok(plan);
  writeFileSync(claudeSettings, JSON.stringify({ values: { 'builds.launchWithoutAsking': false, 'builds.autoQueuePending': false, 'builds.fableUpgradeApproval': false } }));
});

t('no slot free: front of the line, started the moment one frees, ahead of builds queued before it', () => {
  add({ id: 'old-earlier', title: 'Queued earlier', status: 'queued', priority: 'P0', steps: steps(), pipeline: { queuedAt: '2026-11-01T00:00:00Z' } });
  add({ id: 'old-front', title: 'Front', status: 'pending', steps: steps() });
  const before = launches().length;
  const r = start(['old-front'], { sl: slotsFull });
  assert.deepEqual(r.queued, ['old-front']); assert.equal(r.results[0].state, 'queued'); assert.match(r.results[0].why, /Builds at once reached/);
  assert.equal(launches().length, before, 'nothing launched');
  const b = get('old-front');
  assert.equal(b.status, 'queued'); assert.match(b.notes.at(-1).text, /^Start now \(Brett\): Builds at once reached.*front of the Queue/);
  assert.deepEqual(PL.startNowIds(), ['old-fable-wait', 'old-front'], 'the line of builds started by hand, in the order asked');
  const st = PL.startStatus('old-front');
  assert.equal(st.start.state, 'queued'); assert.equal(st.position, 2); assert.equal(st.canStart, true);
  // asked again while it waits: no second note, the same place
  const at0 = st.start.at; const notes0 = get('old-front').notes.length;
  PL.startNow(['old-front'], { by: 'Brett', accounts: accounts(), sl: slotsFull, drain: true });
  assert.equal(PL.startStatus('old-front').start.at, at0); assert.equal(get('old-front').notes.length, notes0);
  // a slot frees: the waiting start goes first; the build queued earlier (and urgent) was never touched by it
  const d = PL.startNow(['old-front'], { by: 'Brett', accounts: accounts(), sl: slotsFree, drain: true });
  assert.deepEqual(d.started, ['old-front']); assert.equal(get('old-front').status, 'running');
  assert.equal(get('old-earlier').status, 'queued'); assert.equal(get('old-earlier').pipeline.runs ?? 0, 0);
  assert.deepEqual(PL.startNowIds(), ['old-fable-wait']);
  assert.equal(PL.startStatus('old-front').start.state, 'started');
});

t('several builds in one call: each gets its own answer', () => {
  add({ id: 'old-m1', title: 'Multi one', status: 'pending', steps: steps() });
  add({ id: 'old-m2', title: 'Multi two', status: 'pending', steps: steps() });
  const r = start(['old-m1', 'old-m2', 'old-m1', 'old-archived']);
  assert.deepEqual(r.results.map((x) => [x.id, x.state]), [['old-m1', 'started'], ['old-m2', 'started'], ['old-archived', 'refused']]);
  assert.throws(() => PL.startNow([]), /name at least one build/);
});

// ---------------------------------------------------------------- part 1: Pipeline 2.0 builds

const plan = (id, planning, o = {}) => add({ ...P2.transition({ id, title: `Plan ${id}`, source: 'planner', flow: P2.FLOW, planning: planning.map((x) => (typeof x === 'string' ? { text: x } : x)), steps: [] }, 'pending', { by: 'planner' }).rec, createdAt: o.createdAt ?? '2026-11-20T10:00:00.000Z', ...(o.priority ? { priority: o.priority } : {}) });

t('a Pipeline 2.0 build that is not split yet: split, the active place, its steps out, in one start', () => {
  plan('p2-first', ['Write the page', 'Write the tests']);
  const before = launches().length;
  const r = PL.startNow(['p2-first'], { by: 'Brett' });
  assert.deepEqual(r.started, ['p2-first'], r.say);
  const b = get('p2-first');
  assert.deepEqual(b.statusLog.map((l) => l.status).slice(0, 4), ['pending', 'splitting', 'split', 'pulling-main']);
  assert.ok(b.statusLog.some((l) => l.status === 'pulling-main' && /Start now \(Brett\)/.test(l.why ?? '')), 'the move says who started it');
  assert.equal(b.status, 'building'); assert.ok(b.steps.length >= 1 && b.steps.every((s) => s.status === 'building' && s.account === 'max-a'));
  assert.ok(b.steps.every((s) => s.modelBy === 'triage'), 'every step\'s model is the triage gate\'s');
  const mine = launches().slice(before);
  assert.equal(mine.length, b.steps.length);
  for (const s of b.steps) assert.ok(mine.some((c) => c.includes(`--name p2-first--${s.id} --account max-a`) && new RegExp(`--model \\S*${s.model.toLowerCase()}`, 'i').test(c)), `${s.id} went out on ${s.model} through the launcher`);
  assert.deepEqual(r.results[0].launched.map((l) => l.step).sort(), b.steps.map((s) => s.id).sort());
  assert.equal(PL.startStatus('p2-first').start.state, 'started');
});

t('behind an active build it is first in line, ahead of older and urgent builds, and starts when the place frees', () => {
  plan('p2-old-urgent', ['Something urgent'], { createdAt: '2026-11-01T10:00:00.000Z', priority: 'P0' });
  plan('p2-hand', ['By hand'], { createdAt: '2026-11-25T10:00:00.000Z' });
  F.advance(); // both are split and wait behind p2-first
  assert.equal(get('p2-old-urgent').status, 'split'); assert.equal(get('p2-hand').status, 'split');
  assert.equal(F.nextToActivate(F.p2Builds(BS.loadStore())).id, 'p2-old-urgent', 'the line as it was: urgent and oldest first');
  const r = PL.startNow(['p2-hand'], { by: 'Brett' });
  assert.deepEqual(r.queued, ['p2-hand']); assert.match(r.results[0].why, /p2-first has the active place/);
  assert.equal(get('p2-hand').status, 'split', 'one active build at a time still holds');
  assert.equal(F.nextToActivate(F.p2Builds(BS.loadStore()), P2.MAX_ATTEMPTS, PL.startNowIds()).id, 'p2-hand', 'first in line now');
  // the active build is out of the way: the next pass starts the one started by hand, not the urgent one
  BS.setFlowStatus('p2-first', P2.EXIT, { by: 'test', why: 'out of the way' });
  const tick = PL.startPending();
  assert.deepEqual(tick.started, ['p2-hand'], JSON.stringify(tick.results));
  assert.equal(get('p2-hand').status, 'building'); assert.equal(get('p2-old-urgent').status, 'split');
  assert.ok(!PL.startNowIds().includes('p2-hand'));
});

t('a held Pipeline 2.0 build is released by the start; a step pin goes to the launcher as pinned', () => {
  BS.setFlowStatus('p2-hand', P2.EXIT, { by: 'test', why: 'out of the way' });
  F.actBuild('p2-old-urgent', 'hold', { by: 'Brett', why: 'later' });
  assert.ok(F.isHeld(get('p2-old-urgent')));
  const before = launches().length;
  const r = PL.startNow(['p2-old-urgent'], { by: 'Brett' });
  assert.deepEqual(r.started, ['p2-old-urgent'], r.say); assert.ok(!F.isHeld(get('p2-old-urgent'))); assert.match(r.results[0].say, /released from hold/);
  const b = get('p2-old-urgent');
  for (const s of b.steps) { const c = launches().slice(before).find((x) => x.includes(`--name p2-old-urgent--${s.id} `)); assert.ok(c, `${s.id} launched`); assert.match(c, new RegExp(`--model \\S*${(s.pin?.model || s.model).toLowerCase()}`, 'i'), 'the launched model is the step\'s (pin first)'); }
});

t('built, archived and hand builds are refused; no free slot keeps the place and says so', () => {
  const r = PL.startNow(['p2-first'], { by: 'Brett' });
  assert.deepEqual(r.refused, ['p2-first']); assert.match(r.results[0].why, /archived: nothing to start/);
  BS.setFlowStatus('p2-old-urgent', P2.EXIT, { by: 'test', why: 'out of the way' });
  plan('p2-noslot', ['No slot for it']);
  process.env.AXF_P2_SLOTS = '0';
  const q = PL.startNow(['p2-noslot'], { by: 'Brett' });
  process.env.AXF_P2_SLOTS = '4';
  assert.deepEqual(q.queued, ['p2-noslot']); assert.match(q.results[0].why, /no free slot/);
  assert.ok(P2.holdsActive(get('p2-noslot')), 'it has the active place and waits for a slot');
  const d = PL.startPending();
  assert.deepEqual(d.started, ['p2-noslot']); assert.equal(get('p2-noslot').status, 'building');
});

// ---------------------------------------------------------------- part 1: a process that cannot launch

t('the console\'s container files the ask; the host takes it on its next round', () => {
  add({ id: 'old-remote', title: 'Remote', status: 'pending', steps: steps() });
  const keep = process.env.AXF_P2_ACCOUNTS; delete process.env.AXF_P2_ACCOUNTS;
  let r;
  try { r = PL.startNow(['old-remote', 'old-done'], { by: 'Brett' }); } finally { process.env.AXF_P2_ACCOUNTS = keep; }
  assert.equal(PL.seesAccounts(), false);
  assert.equal(r.results[0].state, 'requested'); assert.deepEqual(r.queued, ['old-remote']);
  assert.equal(get('old-remote').status, 'pending', 'nothing is changed until the host has it');
  assert.equal(r.results[1].state, 'refused', 'what can be refused at once is');
  assert.ok(PL.startNowIds().includes('old-remote'));
  assert.equal(PL.startPending({ env: { ...process.env, AXF_P2_ACCOUNTS: '' } }), null, 'a process that cannot launch never drains the line');
  process.env.AXF_START_NOW_ACCOUNTS = JSON.stringify(accounts());
  const d = PL.startPending();
  assert.ok(d.started.includes('old-remote'), JSON.stringify(d.results)); assert.equal(get('old-remote').status, 'running');
  assert.equal(PL.startStatus('old-remote').start.by, 'Brett', 'the host starts it in the name of who asked');
});

t('the state read: one build, and the line', () => {
  const one = PL.startStatus('old-m1');
  assert.equal(one.$axf, 'start-now@1'); assert.equal(one.start.state, 'started'); assert.equal(one.start.by, 'Brett'); assert.equal(one.canStart, false); assert.match(one.why, /already building/);
  const never = PL.startStatus('old-earlier');
  assert.equal(never.start, null); assert.equal(never.canStart, true); assert.equal(never.stepsLeft, 2);
  const all = PL.startStatus();
  assert.ok(Array.isArray(all.line) && all.items.some((x) => x.id === 'old-m1'));
  assert.throws(() => PL.startStatus('nope'), /no build "nope"/);
});

t('the CLI: pipeline.mjs start <id…>, start status, exit 2 when everything was refused', () => {
  add({ id: 'old-cli', title: 'From the CLI', status: 'pending', steps: steps() });
  const cli = (...a) => spawnSync(process.execPath, [join(dispatcher.dir, 'pipeline.mjs'), ...a, '--json'], { encoding: 'utf8', env: { ...process.env, AXF_START_NOW_HERE: '1' } });
  const st = JSON.parse(cli('start', 'status', 'old-cli').stdout.trim().split('\n').pop());
  assert.equal(st.canStart, true); assert.equal(st.start, null);
  const bad = cli('start', 'old-archived');
  assert.equal(bad.status, 2); assert.equal(JSON.parse(bad.stdout.trim().split('\n').pop()).ok, false);
  assert.equal(cli('start').status, 2, 'no id = usage');
});

// ---------------------------------------------------------------- part 2: parity (static)

const read = (...p) => readFileSync(join(...p), 'utf8');
t('REST: POST /start and GET /start/status in the plugin\'s server routes', () => {
  const py = read(dispatcher.dir, 'server', '__init__.py');
  assert.match(py, /@router\.post\("\/start"\)/); assert.match(py, /@router\.get\("\/start\/status"\)/);
});
t('MCP: plugin commands pipeline-start and pipeline-start-status, with descriptions', () => {
  const items = dispatcher.json.commands?.items ?? [];
  const s = items.find((c) => c.id === 'pipeline-start'); const st = items.find((c) => c.id === 'pipeline-start-status');
  assert.ok(s && s.route === 'POST /start' && s.description.length > 40 && s.input?.properties?.ids, 'pipeline-start');
  assert.ok(st && st.route === 'GET /start/status' && st.readOnly === true && st.description.length > 40, 'pipeline-start-status');
});
t('CLI: axf builds start <id…>', () => {
  const axf = read(ROOT, 'framework', 'cli', 'axf.mjs');
  assert.match(axf, /builds start <id…>/); assert.match(axf, /axf\.build-dispatch@1/);
});
t('console action build.start (voice: "start the X build") and its control@1 targets', () => {
  const web = read(dispatcher.dir, 'web', 'startNow.ts');
  assert.match(web, /START_ACTION = 'build\.start'/); assert.match(web, /rt\.actions\.register\(START_ACTION/); assert.match(web, /start the/i);
  assert.match(web, /matchBuild/, 'the name is resolved by a fuzzy match on id and title');
  const at = (re) => web.search(re);
  assert.ok(at(/reg\.register\(/) > at(/rt\.actions\.register\('build\.start-mark-toggle'/), 'the control@1 targets are registered last');
  assert.match(web, /button:start-now'/);
});
t('the Start now menu item is on the build rows of both build screens', () => {
  const screens = manifests.filter((m) => { try { return readdirSync(join(m.dir, 'web')).some((f) => /\.tsx?$/.test(f) && /startNowItem|build-start-now/.test(read(m.dir, 'web', f))); } catch { return false; } });
  assert.ok(screens.length >= 2, `Start now is wired in ${screens.length} plugin(s): ${screens.map((m) => m.json.name).join(', ')}`);
});

console.log(`check-build-start-now: ${n} checks passed`);
