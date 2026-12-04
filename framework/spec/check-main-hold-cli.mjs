#!/usr/bin/env node
/**
 * The main-hold driver (framework/cli/main-hold.mjs) end to end on a scratch data folder:
 *   node framework/spec/check-main-hold-cli.mjs
 * A fake GitHub reader, a fake launcher and a fake liveness probe, AXF_DATA_DIR=off: no network, no model, no git, and
 * nothing on the hub. First the exported functions (what the lander and the dispatcher import), then the commands with
 * their exit codes (0 = free, 4 = held).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../cli/main-hold.mjs';
import * as BID from '../cli/build-id.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = join(ROOT, 'framework/cli/main-hold.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'axf-main-hold-'));
const scratch = (name) => ({ ...process.env, AXF_DATA_DIR: 'off', AXHUB_PROJECTS_DIR: join(tmp, name, 'projects'), AXF_PIPELINE_WORKTREES: join(tmp, name, 'builds'), AXF_MAIN_HOLD_GIT: 'off', AXF_MAIN_HOLD_FILE: '', AXF_MAIN_HOLD_WATCH: '', AXF_MAIN_HOLD_CI: '', AXF_MAIN_HOLD_ALIVE: '', AXF_MAIN_HOLD_LAUNCHER: '', AXF_ACTOR: 'check',
  // the build ID maker works on its own scratch records and store; the stop state is read from no host folder
  AXF_BUILD_IDS_DIR: join(tmp, name, 'build-ids'), AXF_BUILDS_STORE: join(tmp, name, 'store.json'), AXF_BUILD_ID_MAKER: '', AXF_PLAN_TREE_DIR: '', AXF_PENDING_FILE: '',
  AXF_CRON_DIR: '', AXF_WATCHDOG2_CRON_DIR: '', AXF_PIPELINE_STATUS_DIR: '', AXF_LANDER_DIR: '' });
let n = 0;
const t = async (name, fn) => { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };

const SKIP = 'a'.repeat(40); const RED = 'b'.repeat(40); const RED2 = 'c'.repeat(40); const GREEN = 'd'.repeat(40);
const T0 = Date.parse('2026-11-28T18:00:00Z');
const min = (m) => T0 + m * 60e3;

// ------------------------------------------------------------------ the functions, with fakes
{
  const env = scratch('fn');
  const file = M.holdFile(env);
  let ci = null; let reads = 0; const anchors = [];
  const reader = { mainCi: async ({ anchor }) => { reads += 1; anchors.push(anchor); return ci; } };
  const launches = [];
  let launchOk = true;
  const launch = (o) => { launches.push(o); return launchOk ? { ok: true, session: `axf-${o.name}--amber`, queued: false } : { ok: false, why: 'no slot and the queue is full' }; };
  let probe = { alive: true, exit: null };
  const alive = () => probe;
  const tick = (m) => M.tick({ env, reader, launch, alive, now: min(m) });
  const run = (sha, conclusion, more = {}) => ({ sha, conclusion, runId: '777001', url: 'https://github.com/MossesX/AmberX-AXF/actions/runs/777001', failing: ['Build engine sweep (Node)'], covers: true, ...more });

  await t('the state file follows the data-store path and stays off the hub', () => {
    assert.equal(file, join(tmp, 'fn', 'projects', 'amberx-axf', '_data', 'ci-skip', 'main-hold.json'));
    assert.equal(M.holdFile({ AXF_DATA_DIR: 'off' }), join(ROOT.replace(/\/$/, ''), '.axf-console', 'ci-skip', 'main-hold.json'), 'AXF_DATA_DIR=off alone never points at /projects');
    assert.equal(M.holdFile({ AXF_DATA_DIR: '/x/_data' }), '/x/_data/ci-skip/main-hold.json');
    assert.equal(M.holdFile({ AXF_MAIN_HOLD_FILE: '/x/h.json', AXF_DATA_DIR: 'off' }), '/x/h.json');
    assert.equal(M.KEY, 'ci-skip/main-hold.json');
  });

  await t('no hold: everything is free and tick reads nothing from GitHub', async () => {
    const s = await M.status({ env });
    assert.equal(s.state, 'clear'); assert.equal(s.holding, false); assert.equal(s.line, 'Main is green.');
    assert.equal((await M.blocksBuilding('some-build', { env })).held, false);
    assert.equal((await M.blocksLanding('', { env })).held, false);
    ci = run(RED, 'failure');
    const r = await tick(0);
    assert.equal(reads, 0); assert.equal(r.state, 'clear'); assert.equal(launches.length, 0);
    assert.equal(existsSync(file), false, 'nothing is written while nothing changes');
  });

  await t('skip starts the hold: nothing builds or lands', async () => {
    const r = await M.skip('docs-refresh', { pr: 945, sha: SKIP, env, now: min(1) });
    assert.equal(r.state, 'watching'); assert.equal(r.changed, true);
    const b = await M.blocksBuilding('other-build', { env }); const l = await M.blocksLanding('other-build', { env });
    assert.equal(b.held, true); assert.equal(l.held, true);
    assert.match(l.reason, /docs-refresh \(PR 945\) landed without CI/);
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(doc.$axf, 'main-hold@1'); assert.deepEqual(doc.skip, { build: 'docs-refresh', pr: '945', mergeSha: SKIP });
    assert.deepEqual(doc.history.map((h) => [h.event, h.state, h.build, h.by]), [['skip', 'watching', 'docs-refresh', 'check']]);
  });

  await t('tick: a pending run and a run from before the skip merge are no verdict', async () => {
    ci = run(SKIP, 'pending', { failing: [] });
    assert.equal((await tick(2)).state, 'watching');
    assert.equal(anchors.at(-1), SKIP, 'the reader is asked whether the run contains the skip merge');
    ci = run('e'.repeat(40), 'success', { covers: false, failing: [] });
    const r = await tick(3);
    assert.equal(r.state, 'watching'); assert.equal(r.ci.covers, false); assert.match(r.notes.join(' '), /does not contain the skip merge/);
    ci = null;
    assert.equal((await tick(3)).state, 'watching', 'no run at all changes nothing');
  });

  await t('tick: green on the skip merge ends the hold with no re-pull', async () => {
    ci = run(SKIP, 'success', { failing: [] });
    const r = await tick(4);
    assert.equal(r.was, 'watching'); assert.equal(r.state, 'clear'); assert.equal(r.holding, false);
    assert.equal((await M.blocksLanding('other-build', { env })).held, false);
    assert.equal((await M.repullNeeded('other-build', { env })).needed, false);
    assert.equal(launches.length, 0);
  });

  await t('tick: red after a skip starts ONE fix-forward session on Fable', async () => {
    await M.skip('docs-refresh', { pr: 945, sha: SKIP, env, now: min(10) });
    ci = run(RED, 'failure');
    const r = await tick(11);
    assert.equal(r.state, 'fixing'); assert.equal(launches.length, 1);
    assert.deepEqual(r.started, { session: 'axf-fix-forward-945-1--amber', build: 'fix-forward-945-1', attempt: 1, queued: false, model: 'Fable' });
    const l = launches[0];
    assert.equal(l.name, 'fix-forward-945-1'); assert.equal(l.plan.sha, RED); assert.equal(l.plan.skip.pr, '945'); assert.equal(l.ci.runId, '777001');
    const s = await M.status({ env });
    assert.equal(s.fix.attempts, 1); assert.equal(s.fix.session, 'axf-fix-forward-945-1--amber'); assert.equal(s.fix.build, 'fix-forward-945-1'); assert.equal(s.redSha, RED);
    // the session runs: further ticks start nothing
    await tick(12); await tick(13);
    assert.equal(launches.length, 1, 'one session, however many ticks');
  });

  await t('the brief names the red run, the skipped PR and "fix forward, do not revert"', () => {
    const brief = M.fixBrief({ plan: launches[0].plan, ci: launches[0].ci, name: launches[0].name, worktree: '/root/axf-builds/fix-forward-945-1' });
    assert.match(brief, /^# Fix forward: main is red after PR #945 landed without CI/);
    assert.match(brief, /run 777001 \(https:\/\/github\.com\/MossesX\/AmberX-AXF\/actions\/runs\/777001\), commit bbbbbbbbbbbb/);
    assert.match(brief, /Failing jobs: Build engine sweep \(Node\)\./);
    assert.match(brief, /PR #945 \(build `docs-refresh`\) landed without CI as merge aaaaaaaaaaaa/);
    assert.match(brief, /Fix forward, do not revert\./);
    assert.match(brief, /Never push to main/); assert.match(brief, /session 1 of 3, on Fable/);
    assert.match(brief, /branch `claude\/fix-forward-945-1`/);
    assert.equal(M.fixTitle({ sha: RED, attempt: 2 }), 'Fix forward bbbbbbbbb 2', 'no skip on record: asked for under the red commit');
    assert.equal(BID.readRecord('fix-forward-945-1', { env })?.by, 'main-hold', 'the name is a build ID the maker made, with its record');
  });

  await t('only the fix-forward build builds and lands through the hold', async () => {
    assert.equal((await M.blocksLanding('fix-forward-945-1', { env })).held, false);
    assert.equal((await M.blocksBuilding({ id: 'fix-forward-945-1' }, { env })).held, false);
    assert.equal((await M.blocksLanding({ id: 'x', kind: 'fix-forward' }, { env })).held, false);
    const o = await M.blocksLanding('other-build', { env });
    assert.equal(o.held, true); assert.match(o.reason, /fix-forward session axf-fix-forward-945-1--amber is on it \(attempt 1\)/);
    assert.equal((await M.blocksBuilding('', { env })).held, true, 'no build named: held');
  });

  await t('how a fix session ended (pure)', () => {
    const fix = { startedAt: new Date(min(0)).toISOString() };
    const e = (probe2, m) => M.fixEnding(fix, probe2, { now: min(m) });
    assert.equal(e({ alive: true, exit: null }, 500), '', 'a running session is left alone, however long');
    assert.equal(e({ alive: false, exit: 1 }, 1), 'crashed');
    assert.equal(e({ alive: false, exit: null }, 10), '', 'gone, no exit yet: a few minutes to show up');
    assert.equal(e({ alive: false, exit: null }, 21), 'crashed');
    assert.equal(e({ alive: false, exit: 0 }, 60), '', 'ended cleanly: its fix is on the way to main');
    assert.equal(e({ alive: false, exit: 0 }, 181), 'timeout');
    assert.equal(e({ alive: null, exit: null }, 60), '', 'cannot tell: wait');
    assert.equal(e({ alive: null, exit: null }, 181), 'timeout');
  });

  await t('3 attempts at most: then the hold stays and a hand is needed', async () => {
    probe = { alive: false, exit: 1 };
    const r2 = await tick(20);
    assert.equal(r2.ended, 'crashed'); assert.equal(r2.state, 'fixing'); assert.equal(r2.started.attempt, 2); assert.equal(launches.at(-1).name, 'fix-forward-945-2');
    assert.equal((await M.blocksLanding('fix-forward-945-1', { env })).held, true, 'the first attempt is no longer the one let through');
    // the second session pushed a fix that did not help: red on a newer commit
    probe = { alive: true, exit: null };
    ci = run(RED2, 'failure', { runId: '777002' });
    const r3 = await tick(40);
    assert.equal(r3.started.attempt, 3); assert.equal(launches.length, 3); assert.equal(launches.at(-1).plan.sha, RED2);
    probe = { alive: false, exit: 2 };
    const r4 = await tick(60);
    assert.equal(r4.ended, 'crashed'); assert.equal(r4.state, 'red'); assert.equal(r4.started, null); assert.equal(r4.needsHand, true);
    await tick(61); await tick(62);
    assert.equal(launches.length, 3, 'no fourth session');
    const s = await M.status({ env });
    assert.equal(s.needsHand, true); assert.equal(s.wantsFix, false); assert.equal(s.holding, true);
    assert.match(s.line, /3 fix-forward session\(s\) did not fix it: it needs a hand/);
    assert.equal((await M.blocksBuilding('other-build', { env })).held, true);
  });

  await t('green on a new commit: main is patched, open builds re-pull, then it settles', async () => {
    ci = run(GREEN, 'success', { failing: [], runId: '777003' });
    const r = await tick(90);
    assert.equal(r.state, 'patched'); assert.equal(r.holding, false);
    assert.equal((await M.blocksLanding('other-build', { env })).held, false);
    const need = await M.repullNeeded('other-build', { env });
    assert.equal(need.needed, true); assert.equal(need.patchedSha, GREEN); assert.match(need.reason, /merge main into this branch/);
    assert.equal((await M.repullNeeded({ id: 'landed-build', status: 'landed' }, { env })).needed, false);
    assert.equal((await M.repullNeeded({ id: 'fresh', mainSha: GREEN }, { env })).needed, false);
    assert.equal((await M.blocksLanding('other-build', { env })).repull, true);
    assert.equal((await M.settle([{ id: 'other-build', status: 'building' }], { env, now: min(91) })).state, 'patched');
    assert.deepEqual(await M.repulled('other-build', { env, now: min(92) }), { ok: true, changed: true });
    assert.deepEqual(await M.repulled('other-build', { env, now: min(92) }), { ok: true, changed: false });
    assert.equal((await M.repullNeeded('other-build', { env })).needed, false);
    assert.equal((await M.settle([{ id: 'other-build', status: 'building' }], { env, now: min(93) })).state, 'clear');
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(doc.history.map((h) => h.event).slice(-3), ['main-ci', 'repulled', 'settle']);
    assert.ok(doc.history.every((h) => h.at && h.state && h.event));
  });

  await t('a launch that fails uses its attempt and leaves main red; a reader that fails changes nothing', async () => {
    const before = launches.length; const readsBefore = reads;
    await M.skip('late-step', { pr: 950, sha: SKIP, env, now: min(100) });
    ci = run(RED, 'timed_out');
    launchOk = false;
    const r = await tick(101);
    assert.equal(r.ok, false); assert.equal(r.state, 'red'); assert.equal(r.started, null); assert.match(r.notes.join(' '), /did not start: no slot and the queue is full/);
    assert.equal((await M.status({ env })).fix.attempts, 1);
    assert.equal(launches.length, before + 1);
    assert.ok(reads > readsBefore);
    const bad = await M.tick({ env, reader: { mainCi: async () => { throw new Error('GitHub 502'); } }, launch: () => ({ ok: false, why: 'x' }), alive, now: min(102) });
    assert.equal(bad.ok, false); assert.match(bad.notes[0], /CI on main could not be read: GitHub 502/);
    launchOk = true;
  });

  await t('AXF_MAIN_HOLD_WATCH=always: a red main holds with no skip on record', async () => {
    const e2 = { ...scratch('watch'), AXF_MAIN_HOLD_WATCH: 'always' };
    const seen = [];
    const r = await M.tick({ env: e2, reader: { mainCi: async () => run(RED, 'failure') }, launch: (o) => { seen.push(o); return { ok: true, session: 'hl-queued-1', queued: true }; }, alive, now: min(0) });
    assert.equal(r.state, 'fixing'); assert.equal(r.started.queued, true); assert.equal(seen[0].name, 'fix-forward-bbbbbbbbb-1');
    assert.match(M.fixBrief({ plan: seen[0].plan, ci: seen[0].ci, name: seen[0].name }), /No CI skip is on record/);
  });

  // ---------------------------------------------------------------- a stopped pipeline starts nothing
  const redHold = async (name, more = {}) => {
    const e = { ...scratch(name), ...more };
    await M.skip('late-step', { pr: '945', sha: SKIP, env: e, now: min(0) });
    return e;
  };
  const counting = () => { const seen = []; const ids = []; return { seen, ids, launch: (o) => { seen.push(o); return { ok: true, session: `axf-${o.name}--amber`, queued: false }; }, makeId: (o, opts) => { const r = M.requestFixId(o, opts); ids.push(r.id); return r; } }; };
  const redRun = { mainCi: async () => run(RED, 'failure') };

  await t('stopped pipeline: the tick logs one line and creates and starts nothing', async () => {
    const e = await redHold('stopped');
    const c = counting();
    const lines = [];
    const stop = () => ({ stopped: true, why: 'Orchestrator tick is off (switched off by brett at 2026-12-04T10:55:00Z)' });
    for (const m of [30, 31, 32]) {
      const r = await M.tick({ env: e, reader: redRun, alive, ...c, stop, now: min(m), log: (l) => lines.push(l) });
      assert.equal(r.state, 'red', 'CI on main is still read: the hold knows main is red');
      assert.equal(r.started, null); assert.match(r.stopped, /Orchestrator tick is off/); assert.match(r.line, /The pipeline is stopped: no fix-forward session starts\./);
      assert.equal(r.notes.length, 1, 'one line'); assert.match(r.notes[0], /^fix-forward: the pipeline is stopped: Orchestrator tick is off .*Nothing was created or started\.$/);
    }
    assert.equal(lines.length, 3, 'one line a tick');
    assert.equal(c.seen.length, 0, 'no session'); assert.equal(c.ids.length, 0, 'no build ID asked for');
    assert.equal(BID.listRecords({ env: e }).length, 0, 'no build was created');
    const s = await M.status({ env: e });
    assert.equal(s.fix.attempts, 0, 'no attempt is used while stopped'); assert.equal(s.fix.session, ''); assert.equal(s.wantsFix, true);
    assert.equal(s.history.filter((h) => h.event.startsWith('fix-')).length, 0);
    // the stop is lifted: the next tick starts the session
    const r = await M.tick({ env: e, reader: redRun, alive, ...c, stop: () => ({ stopped: false }), now: min(33) });
    assert.equal(r.stopped, ''); assert.equal(r.started.build, 'fix-forward-945-1'); assert.equal(c.seen.length, 1);
  });

  await t('stopped pipeline: the stop is read from the switches the pipeline already has', async () => {
    const job = '* * * * * root S=/opt/axf/x.mjs; [ -f $S ] && node $S tick >> /var/log/x.log 2>&1';
    // 1. the dispatcher's cron job switched off (service-act's mark), 2. commented out by hand
    for (const [name, text] of [['cron-off', `# the tick\n#off# ${job}\n`], ['cron-hand', `# the tick\n# ${job}\n`]]) {
      const dir = join(tmp, name, 'cron.d'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'axf-orchestrator-tick'), text);
      const e = await redHold(name, { AXF_CRON_DIR: dir });
      const c = counting();
      const r = await M.tick({ env: e, reader: redRun, alive, ...c, now: min(30) });
      assert.match(r.stopped, /^Orchestrator tick is off \(its cron job is commented out\)/, name); assert.equal(c.seen.length + c.ids.length, 0, name);
      writeFileSync(join(dir, 'axf-orchestrator-tick'), `# the tick\n${job}\n`);
      assert.equal((await M.tick({ env: e, reader: redRun, alive, ...c, now: min(31) })).started?.attempt, 1, `${name}: switched back on, it starts`);
    }
    // 3. the switch journal (the console's container has no cron files): the last switch of the dispatcher is off
    {
      const dir = join(tmp, 'journal', 'status'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'service-actions.jsonl'), `${JSON.stringify({ at: '2026-12-04T10:55:00.000Z', id: 'orchestrator-tick', action: 'off', by: 'brett' })}\n`);
      const e = await redHold('journal', { AXF_PIPELINE_STATUS_DIR: dir });
      const c = counting();
      const r = await M.tick({ env: e, reader: redRun, alive, ...c, now: min(30) });
      assert.match(r.stopped, /Orchestrator tick is off \(switched off by brett at 2026-12-04T10:55:00\.000Z\)/); assert.equal(c.seen.length + c.ids.length, 0);
      writeFileSync(join(dir, 'service-actions.jsonl'), `${JSON.stringify({ at: '2026-12-04T12:00:00.000Z', id: 'orchestrator-tick', action: 'on', by: 'brett' })}\n`, { flag: 'a' });
      assert.equal((await M.tick({ env: e, reader: redRun, alive, ...c, now: min(31) })).started?.attempt, 1);
    }
    // 4. a paused lander, 5. a lander switched off: the fix could not land, so it is not started
    for (const [name, file, doc, re] of [['lander-paused', 'control.json', { paused: true, pausedBy: 'brett', why: 'stop everything' }, /Lander is off \(the lander is paused by brett: stop everything\)/], ['lander-off', 'config.json', { enabled: false }, /Lander is off \(the lander is switched off\)/]]) {
      const dir = join(tmp, name, 'lander'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, file), JSON.stringify(doc));
      const e = await redHold(name, { AXF_LANDER_DIR: dir });
      const c = counting();
      const r = await M.tick({ env: e, reader: redRun, alive, ...c, now: min(30) });
      assert.match(r.stopped, re, name); assert.equal(c.seen.length + c.ids.length, 0, name);
    }
  });

  // ---------------------------------------------------------------- no session under an invented name
  await t('no invented ID: the session runs under the ID the maker gave, with its record', async () => {
    const e = await redHold('maker');
    // the words are already a build: the maker answers with another ID, and that is the name
    BID.createBuildIdSync({ title: 'Fix forward 945 1', via: 'cli', by: 'someone-else', env: e });
    const c = counting();
    const r = await M.tick({ env: e, reader: redRun, alive, ...c, now: min(30) });
    assert.equal(r.state, 'fixing'); assert.equal(c.ids.length, 1);
    assert.notEqual(c.ids[0], 'fix-forward-945-1', 'the taken ID is not reused'); assert.match(c.ids[0], /^fix-forward-945-1-/);
    assert.equal(c.seen[0].name, c.ids[0]); assert.equal(r.started.build, c.ids[0]); assert.equal(r.started.session, `axf-${c.ids[0]}--amber`);
    const rec = BID.readRecord(c.ids[0], { env: e });
    assert.equal(rec.origin, 'plan-studio'); assert.equal(rec.by, 'main-hold'); assert.equal(rec.title, 'Fix forward 945 1');
    const s = await M.status({ env: e });
    assert.equal(s.fix.build, c.ids[0]); assert.equal((await M.blocksLanding(c.ids[0], { env: e })).held, false);
    assert.deepEqual(s.history.filter((h) => h.event.startsWith('fix-')).map((h) => [h.event, h.build]), [['fix-started', ''], ['fix-build', c.ids[0]]]);
  });

  await t('no invented ID: no ID from the maker, no session', async () => {
    const e = await redHold('no-id');
    const seen = [];
    const launch = (o) => { seen.push(o); return { ok: true, session: `axf-${o.name}`, queued: false }; };
    const down = await M.tick({ env: e, reader: redRun, alive, launch, makeId: () => { throw new Error('no build ID was made: the console did not answer'); }, now: min(30) });
    assert.equal(down.ok, false); assert.equal(down.started, null); assert.equal(down.state, 'red');
    assert.match(down.notes.join(' '), /fix-forward attempt 1 did not start: no build ID was made \(.*the console did not answer\): no session is started under an invented name/);
    for (const [i, bad] of [null, {}, { id: '' }, { id: 'Fix Forward 945' }, { id: 'fix forward' }].entries()) {
      const eb = await redHold(`bad-id-${i}`);
      const r = await M.tick({ env: eb, reader: redRun, alive, launch, makeId: () => bad, now: min(30) });
      assert.equal(r.started, null, JSON.stringify(bad)); assert.match(r.notes.join(' '), /did not start: the build ID maker gave no usable ID/);
      assert.equal((await M.status({ env: eb })).fix.build, '', 'nothing is on record as its build');
    }
    for (const m of [31, 32]) await M.tick({ env: e, reader: redRun, alive, launch, makeId: () => ({ id: '' }), now: min(m) });
    assert.equal(seen.length, 0, 'the launcher was never asked');
    const s = await M.status({ env: e });
    assert.equal(s.state, 'red'); assert.equal(s.fix.session, ''); assert.equal(s.needsHand, true, 'the attempts ran out: it needs a hand, not a made-up name');
    // the launcher's side: there is no default name, and a name that is not a build ID starts nothing
    assert.deepEqual(M.launchFix({ plan: { attempt: 1, sha: RED, skip: null } }, { env: e }), { ok: false, why: 'no build ID from the maker (framework/cli/build-id.mjs): no session is started under an invented name' });
    assert.equal(M.launchFix({ plan: { attempt: 1 }, name: 'Fix Forward!' }, { env: e }).ok, false);
    assert.equal(existsSync(join(e.AXF_PIPELINE_WORKTREES, '.main-hold')), false, 'no brief was written');
    assert.throws(() => M.fixBrief({ plan: { attempt: 1 } }), /needs the build ID the maker gave/);
    assert.equal(M.fixName, undefined, 'main-hold makes no name of its own');
    assert.deepEqual(M.fixAlive({ session: 'starting:attempt-1', build: '' }, { env: { ...e, AXF_MAIN_HOLD_ALIVE: '' } }), { alive: false, exit: null }, 'a claim whose tick ended before the maker answered is not a live session');
  });
}

// ------------------------------------------------------------------ the commands
{
  const env = scratch('cli');
  const ciFile = join(tmp, 'ci.json');
  const launcher = join(tmp, 'launcher.sh');
  const seen = join(tmp, 'launcher.args');
  // the fake launcher: records its arguments, its folder and the brief, answers as deploy/claude-headless.sh does
  writeFileSync(launcher, `#!/usr/bin/env bash\nname=""; brief=""; a=("$@")\nfor ((i=0;i<\${#a[@]};i++)); do [[ "\${a[i]}" == --name ]] && name="\${a[i+1]}"; [[ "\${a[i]}" == --brief ]] && brief="\${a[i+1]}"; done\n{ echo "args: $*"; echo "cwd: $(pwd)"; echo "model: $AXF_MODEL build: \${AXF_BUILD_ID:-none} surface: \${AXF_SURFACE:-none}"; cat "$brief"; } > "${seen}"\necho "started axf-$name--amber in $(pwd)"\n`);
  chmodSync(launcher, 0o755);
  Object.assign(env, { AXF_MAIN_HOLD_CI: ciFile, AXF_MAIN_HOLD_LAUNCHER: launcher, AXF_MAIN_HOLD_ALIVE: '{"alive":true}', AXF_BUILD_ID: 'whoever-ticks', AXF_SURFACE: 'lander' });
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  const json = (...args) => { const r = run(...args, '--json'); return { code: r.status, out: JSON.parse(r.stdout), err: r.stderr }; };

  await t('status and blocks on a clear main', () => {
    const s = run('status');
    assert.equal(s.status, 0); assert.match(s.stdout, /^Main is green\.\nstate {6}clear/);
    assert.equal(json('status').out.state, 'clear');
    const b = run('blocks', 'landing', '--build', 'b1');
    assert.equal(b.status, 0); assert.match(b.stdout, /^free: main does not hold landing/);
    assert.equal(json('repull-needed', 'b1').code, 0);
    assert.equal(json('repull-needed', 'b1').out.needed, false);
  });

  await t('skip, then blocks exits 4 with the reason', () => {
    const s = json('skip', 'late-step', '--pr', '945', '--sha', SKIP);
    assert.equal(s.code, 0); assert.equal(s.out.state, 'watching');
    for (const what of ['building', 'landing']) {
      const b = run('blocks', what, '--build', 'b1');
      assert.equal(b.status, 4); assert.match(b.stdout, /^Main is on hold: late-step \(PR 945\) landed without CI/);
      const j = json('blocks', what);
      assert.equal(j.code, 4); assert.equal(j.out.held, true); assert.match(j.out.reason, /Main is on hold/);
    }
    assert.match(run('status').stdout, /skip {7}late-step · PR #945 · aaaaaaaaaaaa/);
  });

  await t('tick: red main starts the fix-forward through the launcher, on Fable, in its own folder', () => {
    writeFileSync(ciFile, JSON.stringify({ sha: RED, conclusion: 'failure', runId: '888001', url: 'https://github.com/MossesX/AmberX-AXF/actions/runs/888001', failing: ['Gradle'], covers: true }));
    const r = json('tick');
    assert.equal(r.code, 0); assert.equal(r.out.state, 'fixing'); assert.equal(r.out.started.session, 'axf-fix-forward-945-1--amber');
    const got = readFileSync(seen, 'utf8');
    assert.match(got, /args: --name fix-forward-945-1 --brief \S+\/builds\/\.main-hold\/fix-forward-945-1\.md --log fix-forward-945-1\.log --priority urgent -- --model claude-fable-5-2 /);
    assert.match(got, /cwd: \S+\/builds\/fix-forward-945-1\n/);
    assert.match(got, /model: fable build: none surface: none/, 'the ticking process\'s build and surface do not leak into the session');
    assert.match(got, /run 888001/); assert.match(got, /PR #945/); assert.match(got, /Fix forward, do not revert\./);
    rmSync(seen);
    assert.equal(json('tick').out.started, null);
    assert.equal(existsSync(seen), false, 'a second tick starts no second session');
    assert.equal(run('blocks', 'landing', '--build', 'fix-forward-945-1').status, 0);
    assert.equal(run('blocks', 'landing', '--build', 'b1').status, 4);
    assert.match(run('status').stdout, /red {8}bbbbbbbbbbbb · run 888001 .*\nfix {8}attempt 1 of 3 · axf-fix-forward-945-1--amber · build fix-forward-945-1/);
  });

  await t('tick: green on the fix patches main; repull-needed exits 4 until repulled', () => {
    writeFileSync(ciFile, JSON.stringify({ sha: GREEN, conclusion: 'success', runId: '888002', covers: true }));
    const r = run('tick');
    assert.equal(r.status, 0); assert.match(r.stdout, /^Main is patched/);
    assert.equal(run('blocks', 'building', '--build', 'b1').status, 0);
    const need = run('repull-needed', 'b1');
    assert.equal(need.status, 4); assert.match(need.stdout, /^yes: Main was patched \(ddddddddd\)/);
    assert.equal(json('repull-needed', 'b1').out.needed, true);
    assert.equal(run('repull-needed', 'b1', '--main-sha', GREEN).status, 0);
    assert.equal(run('repull-needed', 'b1', '--status', 'landed').status, 0);
    assert.equal(json('repulled', 'b1').out.changed, true);
    const after = run('repull-needed', 'b1');
    assert.equal(after.status, 0); assert.match(after.stdout, /^no/);
    assert.match(run('status').stdout, /re-pull {4}owed since \S+ \(main dddddddddddd\) · 1 build\(s\) merged it/);
  });

  await t('a wrong command is exit 2 and changes nothing', () => {
    for (const args of [[], ['blocks', 'everything'], ['skip', 'b'], ['repulled'], ['nope']]) {
      const r = run(...args);
      assert.equal(r.status, 2, args.join(' ')); assert.match(r.stderr, /^main-hold: usage: main-hold\.mjs /);
    }
    const j = json('skip');
    assert.equal(j.code, 2); assert.equal(j.out.ok, false);
  });
}

rmSync(tmp, { recursive: true, force: true });
console.log(`check-main-hold-cli: ${n} checks passed`);
