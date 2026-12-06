#!/usr/bin/env node
/**
 * Nothing dead may hold the line: each case of Dec 4-5 2026 planted on a scratch builds store and shown cleared.
 *
 * Everything is throwaway: a temp builds store (AXF_BUILDS_STORE, AXF_DATA_DIR=off), a temp git repo that stands for
 * main and the build branches, a temp plugin data folder, a fake launcher for the dispatcher, fake tmux / claude
 * listings and a fake notify sink. No network, no tmux, no console.
 *
 *   1  a failed active build whose branch has no diff against main (B-0007: failed at Running CI, the fix had landed
 *      in another PR): ONE pass of the existing host watchdog closes it as already landed, the active place is free,
 *      one alert, and the next build in line starts
 *   2  a failed active build whose branch still has a diff: inside the threshold it waits; past it, it steps aside
 *      (keeps failed and its fix flow) and the next queued build is launched
 *   3  a step marked building with no tmux session and no claude process (B-0003 s8: exit 129, estimate not overrun):
 *      reset to not started, its build back in the dispatcher's line and relaunched, one alert
 *   4  a live building step (a tmux session, or only a claude process) and a healthy active build: left alone
 *   5  an unreadable builds store, or unreadable session lists: nothing is cleared, one alert (at most hourly)
 *   6  a leftover hold mark: retry and release give the same answer, release clears every mark
 *
 * Contracts: ./rules/dead-holder.mjs checkDeadHolder · ./rules/ghost-step.mjs findGhostSteps · ./dead-line-pass.mjs
 * runDeadLine (the pass's dead-line stage, a watch of the build watchdog's host pass) · build-hold.mjs isOnHold /
 * clearHold. A module that is not in this checkout skips its cases with a line that says so.
 *
 *   node apps/console-web/plugins/watchdog/test/dead-line.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, '..');
const PLUGINS = resolve(PLUGIN, '..');
const ROOT = resolve(PLUGINS, '../../..');

const tmp = mkdtempSync(join(tmpdir(), 'axf-dead-line-'));
const wt = join(tmp, 'wt'); mkdirSync(wt);
const repo = join(tmp, 'repo'); mkdirSync(repo);
const launches = join(tmp, 'launches');
const launcher = join(tmp, 'launcher.sh');
writeFileSync(launcher, `#!/bin/bash
name=""
while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2;; --) break;; *) shift;; esac; done
echo "$name" >> "${launches}"
echo "started axf-$name in $PWD"
`);
chmodSync(launcher, 0o755);

/** Every build this test plants; the dispatcher's own "is the session alive" list says yes for all of them (as it did on Dec 4). */
const IDS = ['b-0007', 'b-0008', 'b-0003', 'next-1', 'next-2', 'leftover'];
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PLUGINS_DATA_DIR: join(tmp, 'plugins-data'), AXF_WATCHDOGS_DIR: join(tmp, 'watchdogs'), AXF_WATCHDOG_NOTIFY_LOG: join(tmp, 'host-alerts.jsonl'), AXF_WATCHDOG_CRON: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off', AXF_BUILD_LOCK_PIDS: 'off',
  AXF_PIPELINE_LAUNCHER: launcher, AXF_PIPELINE_WORKTREES: wt, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off',
  AXF_WATCHDOG2_DIR: join(tmp, 'wd2'), AXF_BUILD_PROFILE: 'all', AXF_P2_LANDER: 'off', AXF_ACTOR: 'Brett',
  AXF_P2_SLOTS: '8', AXF_P2_ALIVE: IDS.flatMap((id) => [1, 2, 7, 8].map((i) => `axf-${id}--s${i}`)).join(','),
  AXF_P2_ACCOUNTS: JSON.stringify([{ name: 'a', usable: true, free: 8, running: 0, usageLeft: 1 }, { name: 'b', usable: true, free: 8, running: 0, usageLeft: 0.8 }]),
  // the stage's git runs in the throwaway repo, against its local main, and never fetches
  AXF_WATCHDOG_DEAD_LINE_REPO: repo, AXF_WATCHDOG_DEAD_LINE_MAIN: 'main', AXF_WATCHDOG_DEAD_LINE_FETCH: 'off',
});
delete process.env.AXF_ORCH_FILE; delete process.env.AXF_WATCHDOG_DEAD_LINE; delete process.env.AXF_WATCHDOG_IN_CONSOLE; delete process.env.AXF_ROOT; delete process.env.AXF_STATE;

let n = 0; let failed = 0; let skipped = 0;
const ok = (c, what) => { n += 1; if (!c) { failed += 1; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);
const skip = (what, why) => { skipped += 1; console.log(`  - skipped: ${what} (${why})`); };
const rel = (f) => f.replace(`${ROOT}/`, '');
/** A module of this build, or null with one line that says it is not here (a load error in a present file is a failure). */
const need = async (file) => {
  if (!existsSync(file)) { console.log(`  - not in this worktree: ${rel(file)}`); return null; }
  try { return await import(pathToFileURL(file).href); } catch (e) { ok(false, `${rel(file)} loads: ${e.message}`); return null; }
};
const finish = () => {
  rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `\n${failed} of ${n} failed` : `\ndead-line: ${n} checks passed${skipped ? `, ${skipped} skipped (module not present in this worktree)` : ''}`);
  process.exit(failed ? 1 : 0);
};

console.log('the contracts');
const DH = await need(join(PLUGIN, 'rules/dead-holder.mjs'));
const GS = await need(join(PLUGIN, 'rules/ghost-step.mjs'));
const DL = await need(join(PLUGIN, 'dead-line-pass.mjs'));
const BH = await need(join(PLUGINS, 'build-orchestrator/build-hold.mjs'));
const BS = await import(pathToFileURL(join(ROOT, 'framework/cli/builds-store.mjs')).href);
const core = await import(pathToFileURL(join(ROOT, 'framework/plan/builds-store-core.mjs')).href);
const P2 = await import(pathToFileURL(join(ROOT, 'framework/core/pipeline-status.mjs')).href);
await import(pathToFileURL(join(PLUGINS, 'build-orchestrator/pipeline.mjs')).href); // binds pipeline2.mjs
const F = await import(pathToFileURL(join(PLUGINS, 'build-orchestrator/pipeline2.mjs')).href);

const NOW = Date.now();
const MIN = 60e3;
const ago = (min) => new Date(NOW - min * MIN).toISOString();
const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
const storeText = () => readFileSync(process.env.AXF_BUILDS_STORE, 'utf8');
const launched = () => (existsSync(launches) ? readFileSync(launches, 'utf8').split('\n').filter(Boolean) : []);
const hostAlerts = () => (existsSync(process.env.AXF_WATCHDOG_NOTIFY_LOG) ? readFileSync(process.env.AXF_WATCHDOG_NOTIFY_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const step = (id, status, extra = {}) => ({ id, text: `Part ${id}`, model: 'Opus', estimate: '5 min', files: [`apps/${id}`], status, statusAt: ago(600), ...extra });
/** A build as the store would hold it at this point of its life. */
const put = (id, fields, steps) => BS.withStore((s) => { s.builds.push(core.normBuild({ id, title: id, flow: P2.FLOW, statusAt: ago(600), statusLog: [{ status: fields.status, at: fields.statusAt ?? ago(600), by: 'test' }], ...fields, steps })); return s; }, { by: 'test' });
const archive = (id) => BS.setFlowStatus(id, P2.EXIT ?? 'archived', { by: 'test', why: 'out of the way for the next case' });
/** The run a build went through before it failed at Running CI: it took the active place 10 hours ago. */
const ranUntil = (failedAt) => [{ status: 'building', at: ago(600), by: 'orchestrator' }, { status: 'running-ci', at: ago(120), by: 'lander' }, { status: 'failed', at: failedAt, by: 'lander', why: 'CI failed' }];

// ------------------------------------------------------------------ the rules alone (pure)

if (DH) {
  const at = (min) => new Date(NOW - min * MIN).toISOString();
  const v = (build, diff, heldMin, settings) => DH.checkDeadHolder({ build, activeSince: at(heldMin), diffFilesAgainstMain: diff, now: NOW, settings }).action;
  eq([v({ id: 'b-0007', status: 'failed' }, 0, 30), v({ id: 'b-0007', status: 'running-ci' }, 0, 30), v({ id: 'b-0008', status: 'failed' }, 4, 30)], ['close-landed', 'close-landed', 'step-aside'], 'checkDeadHolder: an empty branch is closed as landed (failed or not), a failed one with a diff steps aside');
  eq([v({ id: 'b', status: 'failed' }, 4, 2), v({ id: 'b', status: 'building' }, 4, 600), v({ id: 'b', status: 'failed' }, 4, 2, { deadHolderMinutes: 1 })], ['none', 'none', 'step-aside'], 'checkDeadHolder: nothing inside the threshold, nothing for a healthy build, the threshold is the setting');
  eq([v(null, 0, 30), v({ id: 'b', status: 'building' }, null, 30)], ['none', 'none'], 'checkDeadHolder: no build, or an unknown diff on a build that is not failed: none, never a guess');
} else skip('the dead-holder rule alone', 'rules/dead-holder.mjs');
if (GS) {
  const b = { id: 'b-0003', status: 'building', steps: [{ id: 's8', status: 'building', tmux: 'axf-b-0003--s8', statusAt: ago(25), estimate: '6 hr', exitCode: 129 }] };
  const g = GS.findGhostSteps({ builds: [b], tmuxSessions: [], claudeProcesses: [], now: NOW });
  ok(g.length === 1 && g[0].buildId === 'b-0003' && g[0].stepId === 's8' && g[0].action === 'reset-relaunch' && g.unreadable === false, 'findGhostSteps: building with no tmux session and no claude process is a ghost, whatever its estimate');
  eq([GS.findGhostSteps({ builds: [b], tmuxSessions: ['axf-b-0003--s8'], claudeProcesses: [], now: NOW }).length, GS.findGhostSteps({ builds: [b], tmuxSessions: [], claudeProcesses: [{ pid: 1, build: 'b-0003', step: 's8' }], now: NOW }).length], [0, 0], 'findGhostSteps: a live tmux session or a live claude process is no ghost');
  const blind = GS.findGhostSteps({ builds: [b], tmuxSessions: null, claudeProcesses: [], now: NOW });
  ok(blind.length === 0 && blind.unreadable === true, 'findGhostSteps: with no session list nothing is judged, and it says so');
} else skip('the ghost-step rule alone', 'rules/ghost-step.mjs');

// ------------------------------------------------------------------ the pass on a planted store

if (!DL || !DH || !GS) {
  skip('cases 1-5: the planted store and the watchdog pass', !DL ? 'dead-line-pass.mjs, the watchdog pass\'s dead-line stage' : 'the rule cores in rules/');
} else {
  // ---- the throwaway repo: main, a branch whose fix main already has, a branch with work main lacks
  const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'watchdog.txt'), 'started: unknown\n'); git('add', '-A'); git('commit', '-qm', 'base');
  git('checkout', '-qb', 'claude/b-0007');
  writeFileSync(join(repo, 'watchdog.txt'), 'started: known\n'); git('commit', '-qam', 'Watchdog: fix unknown started');
  git('checkout', '-q', 'main');
  writeFileSync(join(repo, 'watchdog.txt'), 'started: known\n'); git('commit', '-qam', 'Watchdog: fix unknown started (#1099)'); // the same fix, landed by another PR
  git('checkout', '-qb', 'claude/b-0008');
  writeFileSync(join(repo, 'gallery.txt'), 'work main does not have\n'); git('add', '-A'); git('commit', '-qm', 'Gallery: new work');
  git('checkout', '-q', 'main');

  // ---- the machine, faked: what tmux and the process table say, the phone, the lock, expected-state
  const sent = [];
  const locks = [];
  const machine = { tmux: [], claude: [] };
  const deps = {
    partial: true, // everything else is the real pass: the builds store, git, the plugin's data folder
    listTmux: () => machine.tmux,
    listClaude: () => machine.claude,
    notify: (alert) => { sent.push(alert); return true; },
    releaseLock: (b, s) => { locks.push(`${b.id}--${s.id}`); },
    expectedState: () => ({ ok: true, how: 'check', allowed: true, reason: 'an open build with an ID may run' }),
  };
  const run = (extra = {}) => DL.runDeadLine({ now: Date.now(), deps, ...extra });
  const cleared = () => DL.readCleared({ limit: 100 });
  const activeId = () => P2.activeBuild(BS.loadStore().builds).active?.id ?? null;

  // The host: the build watchdog pass that already runs every cron minute. The dead-line stage is one of its watches.
  const H = await need(join(PLUGINS, 'build-orchestrator/watchdog.mjs'));
  const hosted = !!H && typeof H.discoverWatches === 'function' && existsSync(join(PLUGIN, 'watchdog.mjs'));
  if (hosted) {
    const found = await H.discoverWatches({ again: true });
    ok(found.includes(DL.STAGE) && H.watchIds().includes(DL.STAGE), `the existing host pass finds the stage as one of its watches (${found.join(', ') || 'none'}): no second watchdog`);
  } else skip('the stage found by the existing host pass', 'build-orchestrator/watchdog.mjs discoverWatches or watchdog/watchdog.mjs');

  console.log('1. B-0007: failed at Running CI, branch has no diff against main');
  put('b-0007', { status: 'failed', failedFrom: 'running-ci', attempt: 3, createdAt: ago(900), statusAt: ago(30), statusLog: ranUntil(ago(30)), branch: 'claude/b-0007', failure: { why: 'CI failed', at: ago(30) } }, [step('s1', 'completed', { branch: 'claude/b-0007' })]);
  put('next-1', { status: 'split', attempt: 1, createdAt: ago(800) }, [step('s1', 'pending')]);
  {
    let r = F.advance();
    eq([r.active, get('next-1').status, launched().length], ['b-0007', 'split', 0], 'planted: every tick says "active b-0007, launched 0" while the next build waits');
    const d = DL.diffAgainstMain(get('b-0007'), { env: process.env });
    ok(d.files === 0 && d.carriedBy?.pr === 1099, `its branch brings nothing to main: ${d.files} file(s), carried by PR #${d.carriedBy?.pr}${d.why ? ` (${d.why})` : ''}`);
    // ONE pass: through the host when it is here (the pass cron runs), else the stage itself
    if (hosted) {
      const hp = await H.pass({ only: DL.STAGE, force: true, by: 'test', watchOpts: { [DL.STAGE]: { deps } } });
      const mine = hp.ran.find((x) => x.id === DL.STAGE);
      ok(!!mine && !(mine.errors ?? []).length && hp.catches.some((c) => c.build === 'b-0007' && c.action === 'close-landed'), `one host pass ran the stage and caught it${mine?.errors?.length ? `: ${mine.errors.join('; ')}` : ''}`);
      eq(hostAlerts().length, 0, 'the host sends no second alert for it');
    } else { const p = await run(); eq(p.errors, [], 'one pass of the stage, no errors'); }
    const b = get('b-0007');
    eq([b.status, b.landed?.pr ?? null, b.landed?.sha === git('rev-parse', 'main'), !!b.mergedAt, b.failure ?? null], ['landed', 1099, true, true, null], 'closed as landed, with the PR and the commit on main that carried its work as the evidence');
    ok(/already landed: no diff against main/.test(JSON.stringify(b.notes ?? [])), 'the build carries the note that says why');
    eq(activeId(), null, 'the active place is free');
    eq([sent.length, sent[0]?.type, sent[0]?.meta?.build, sent[0]?.meta?.action], [1, DL.TYPES.deadHolder, 'b-0007', 'close-landed'], 'one alert went to the phone');
    const log = await cleared();
    eq([log.length, log[0]?.kind, log[0]?.buildId, log[0]?.action], [1, 'dead-holder', 'b-0007', 'close-landed'], 'one row in the cleared log');
    const again = await run();
    eq([again.cleared.length, sent.length, get('b-0007').status], [0, 1, 'landed'], 'a second pass clears nothing more and sends nothing more');
    r = F.advance();
    ok(r.active === 'next-1' && get('next-1').status === 'building' && launched().includes('next-1--s1'), `the next build in line starts (active ${r.active}, ${get('next-1').status})`);
  }

  console.log('2. a failed active build whose branch still has a diff');
  archive('next-1');
  put('b-0008', { status: 'failed', failedFrom: 'running-ci', attempt: 3, createdAt: ago(700), statusAt: ago(2), statusLog: ranUntil(ago(2)), branch: 'claude/b-0008', failure: { why: 'CI failed', at: ago(2) } }, [step('s1', 'completed', { branch: 'claude/b-0008' })]);
  put('next-2', { status: 'split', attempt: 1, createdAt: ago(650) }, [step('s1', 'pending')]);
  {
    const before = launched().length;
    let r = F.advance();
    eq([r.active, get('next-2').status, launched().length - before], ['b-0008', 'split', 0], 'planted: the failed build holds the active place, the next one waits');
    const early = await run();
    ok(early.cleared.length === 0 && sent.length === 1 && early.pending.some((p) => p.kind === 'dead-holder' && p.buildId === 'b-0008') && get('b-0008').aside === undefined, 'failed 2 minutes ago: inside the threshold, it is only listed as waiting');
    const p = await run({ now: Date.now() + 6 * MIN });
    eq([p.errors, p.cleared.map((c) => `${c.kind} ${c.buildId} ${c.action}`)], [[], ['dead-holder b-0008 step-aside']], 'past the threshold one pass makes it step aside');
    const b = get('b-0008');
    eq([b.status, b.failedFrom, !!b.aside?.at, b.aside?.by], ['failed', 'running-ci', true, DL.BY], 'it keeps its failed status and where it failed (its fix flow), and carries the step-aside mark');
    eq([sent.length, sent[1]?.type, sent[1]?.meta?.build, sent[1]?.meta?.action], [2, DL.TYPES.deadHolder, 'b-0008', 'step-aside'], 'one alert went to the phone');
    eq(activeId(), null, 'the active place is free');
    if (typeof P2.isAside === 'function') {
      r = F.advance();
      ok(r.active === 'next-2' && get('next-2').status === 'building' && launched().includes('next-2--s1'), `the next queued build is launched (active ${r.active}, ${get('next-2').status})`);
      eq([get('b-0008').status, P2.isAside(get('b-0008'))], ['failed', true], 'and the dispatcher left the failed build aside, still failed');
    } else skip('the dispatcher launches the next build past a stepped-aside one', 'pipeline-status.mjs isAside, the dispatcher\'s half of the rule');
    machine.tmux = ['axf-next-2--s1']; // the build that just started has its session
    const again = await run({ now: Date.now() + 7 * MIN });
    eq([again.cleared.length, sent.length], [0, 2], 'a second pass sends nothing more');
    machine.tmux = [];
  }

  console.log('3. B-0003 s8: marked building, no tmux session, no claude process, estimate not overrun');
  if (get('next-2').status !== 'archived') archive('next-2');
  archive('b-0008');
  put('b-0003', { status: 'building', attempt: 1, createdAt: ago(1000), statusAt: ago(200), statusLog: [{ status: 'building', at: ago(200), by: 'orchestrator' }] }, [
    step('s7', 'completed'),
    step('s8', 'building', { estimate: '6 hr', statusAt: ago(25), statusLog: [{ status: 'building', at: ago(25), by: 'orchestrator' }], tmux: 'axf-b-0003--s8', account: 'a', exitCode: 129 }),
  ]);
  {
    machine.tmux = ['axf-some-other-build--s1', 'console']; machine.claude = [{ pid: 4242, args: 'claude --name axf-some-other-build--s1', build: 'some-other-build', step: 's1', session: 'axf-some-other-build--s1' }];
    const s0 = get('b-0003').steps.find((s) => s.id === 's8');
    eq([get('b-0003').status, s0.status, activeId()], ['building', 'building', 'b-0003'], 'planted: the build says building, step s8 says building (25 minutes into a 6 hour estimate)');
    const OC = await need(join(PLUGINS, 'build-orchestrator/overrun-check.mjs'));
    if (OC?.selectOverruns && OC?.candidates) {
      const c = OC.candidates(BS.loadStore().builds, { mtime: () => NOW - MIN });
      eq(OC.selectOverruns(c, NOW).length, 0, `by its estimate it is not late: the overrun check alone answers ${c.length} building step(s), 0 overrun(s)`);
    }
    const before = launched().length;
    const p = await run();
    eq([p.errors, p.cleared.map((c) => `${c.kind} ${c.buildId} ${c.stepId} ${c.action}`)], [[], ['ghost-step b-0003 s8 reset-relaunch']], 'one pass resets it');
    const b = get('b-0003'); const s = b.steps.find((x) => x.id === 's8');
    eq([s.status, s.attempt, s.tmux ?? null], ['ready', 2, null], 'the step is back at not started (ready, attempt 2, no session on record)');
    ok(s.statusLog.some((l) => l.status === 'failed' && /no live session/.test(l.why ?? '')), 'its log says it was failed for having no live session, whatever its estimate');
    eq([b.status, activeId(), P2.isHeld(b)], ['building', 'b-0003', false], 'its build is back in the dispatcher\'s line (not failed, not held)');
    eq(locks, ['b-0003--s8'], 'the dead session\'s build lock was released');
    eq([sent.length, sent[2]?.type, sent[2]?.meta?.build, sent[2]?.meta?.step], [3, DL.TYPES.ghostStep, 'b-0003', 's8'], 'one alert went to the phone');
    const log = await cleared();
    eq([log[0]?.kind, log[0]?.buildId, log[0]?.stepId, log.length], ['ghost-step', 'b-0003', 's8', 3], 'one more row in the cleared log');
    F.advance();
    ok(launched().length === before + 1 && launched().at(-1).startsWith('b-0003--s8') && get('b-0003').steps.find((x) => x.id === 's8').status === 'building', 'the dispatcher relaunches the step');
  }

  console.log('4. a live building step and a healthy active build are left alone');
  {
    const text = storeText(); const alertsBefore = sent.length; const rows = (await cleared()).length;
    const live = get('b-0003').steps.find((x) => x.id === 's8').tmux || 'axf-b-0003--s8';
    machine.tmux = [live, 'console']; machine.claude = [];
    const a = await run({ now: Date.now() + 180 * MIN });
    eq([a.cleared.length, a.ghosts.length, a.holder?.action ?? 'none', a.errors], [0, 0, 'none', []], 'a live tmux session, three hours in: no ghost, no dead holder');
    machine.tmux = ['console']; machine.claude = [{ pid: 777, args: 'node claude', build: 'b-0003', step: 's8', session: '' }];
    const c = await run({ now: Date.now() + 180 * MIN });
    eq([c.cleared.length, c.ghosts.length], [0, 0], 'no tmux session but a live claude process for the step: no ghost');
    machine.tmux = []; machine.claude = [];
    const fresh = await run();
    eq([fresh.cleared.length, fresh.ghosts.length], [0, 0], 'a step launched a moment ago with no session yet is inside the grace window');
    eq([storeText() === text, sent.length - alertsBefore, (await cleared()).length - rows, locks.length], [true, 0, 0, 1], 'the store is byte for byte what it was; no alert, no log row, no lock touched');
  }

  console.log('5. what cannot be read clears nothing and alerts');
  {
    // the step's session is gone again, well past the grace window: a ghost, if only it could be seen
    const later = Date.now() + 30 * MIN;
    const good = storeText(); const alertsBefore = sent.length; const rows = (await cleared()).length;
    writeFileSync(process.env.AXF_BUILDS_STORE, '{"builds": [ this is not a store');
    const p = await run({ now: later });
    ok(p.cleared.length === 0 && p.unreadable.some((u) => /builds store/.test(u)), `an unreadable builds store: nothing cleared (${p.unreadable[0] ?? 'no reason given'})`);
    eq([sent.length - alertsBefore, sent.at(-1)?.type, sent.at(-1)?.severity], [1, DL.TYPES.unreadable, 'error'], 'one alert says it could not read');
    const p2 = await run({ now: later + 10 * MIN });
    eq([p2.cleared.length, sent.length - alertsBefore], [0, 1], 'ten minutes later it still cannot read: nothing cleared, no second alert inside the hour');
    eq(storeText(), '{"builds": [ this is not a store', 'the unreadable store was not written over');
    writeFileSync(process.env.AXF_BUILDS_STORE, good);
    machine.tmux = null; machine.claude = [];
    const p3 = await run({ now: later + 75 * MIN });
    ok(p3.cleared.length === 0 && p3.ghosts.length === 0 && p3.unreadable.some((u) => /tmux/.test(u)), `an unreadable tmux listing: no step is called dead (${p3.unreadable[0] ?? 'no reason given'})`);
    eq([sent.length - alertsBefore, sent.at(-1)?.type], [2, DL.TYPES.unreadable], 'and it alerts again once the hour has passed');
    eq([storeText() === good, (await cleared()).length - rows, get('b-0003').steps.find((x) => x.id === 's8').status], [true, 0, 'building'], 'the store is what it was; nothing in the cleared log');
    machine.tmux = []; machine.claude = [];
    const p4 = await run({ now: later + 76 * MIN });
    eq([p4.unreadable, p4.cleared.map((c) => `${c.kind} ${c.buildId} ${c.stepId} ${c.action}`)], [[], ['ghost-step b-0003 s8 reset-relaunch']], 'readable again: the same ghost is caught on the next pass');
  }

  console.log('settings: off is off');
  {
    const W = await need(join(PLUGIN, 'watchdog.mjs'));
    if (W?.writeSettings) {
      F.advance(); // the dispatcher relaunched the reset step; its session is gone again ten minutes on
      const later = Date.now() + 10 * MIN;
      const planted = get('b-0003').steps.find((x) => x.id === 's8').status === 'building';
      await W.writeSettings({ enabled: 'off' }, { by: 'test' });
      const alertsBefore = sent.length;
      const off = await run({ now: later });
      eq([off.enabled, off.cleared.length], [false, 0], 'the pass reads the stored settings: "Rule on" switched off reaches the stage (not the defaults)');
      ok(planted && off.enabled === false && off.cleared.length === 0 && sent.length === alertsBefore && get('b-0003').steps.find((x) => x.id === 's8').status === 'building', 'rule off: a planted ghost is neither reset nor alerted');
      await W.writeSettings({ enabled: 'on', alert: 'off' }, { by: 'test' });
      const quiet = await run({ now: later });
      ok(quiet.cleared.length === 1 && sent.length === alertsBefore && get('b-0003').steps.find((x) => x.id === 's8').status !== 'building', 'rule on, alert off: it is reset and logged, without an alert');
      await W.writeSettings({ alert: 'on' }, { by: 'test' });
    } else skip('settings: off is off', 'watchdog/watchdog.mjs writeSettings');
  }
  archive('b-0003');
}

// ------------------------------------------------------------------ the hold: one true source

console.log('6. a leftover hold mark: retry and release agree');
if (!BH) {
  skip('case 6: the leftover hold mark', 'build-orchestrator/build-hold.mjs isOnHold / clearHold');
} else {
  const DEC4 = '2026-12-04T21:00:14.505Z';
  const mark = { id: 'm', status: 'building', queue: { held: true, heldAt: DEC4 }, pipeline: { heldAt: DEC4, heldBy: 'console', heldWhy: 'gallery goes first' } };
  ok(BH.isOnHold(mark) && !BH.isOnHold({ id: 'n', status: 'queued', held: true, queue: { held: true, heldAt: DEC4 }, pipeline: { heldAt: '' } }), 'isOnHold: the one field decides, whatever the status; a mark anywhere else never does');
  const c = BH.clearHold(mark);
  ok(!BH.isOnHold(mark) && !('held' in (mark.queue ?? {})) && c.was?.at === DEC4 && c.cleared.includes('pipeline.heldAt') && c.cleared.includes('queue.held'), 'clearHold: the one field and every other mark go in one call');

  const orchestrator = join(PLUGINS, 'build-orchestrator/orchestrator.mjs');
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [orchestrator, ...args, '--json'], { encoding: 'utf8', env: process.env, timeout: 120e3 });
    const last = r.stdout.trim().split('\n').pop() || '';
    try { return JSON.parse(last); } catch { return { ok: false, error: `no JSON answer (exit ${r.status}): ${r.stdout}${r.stderr}` }; }
  };
  if (!/hold-state/.test(readFileSync(orchestrator, 'utf8'))) {
    skip('retry and release on a planted build', 'the orchestrator\'s hold-state / release commands');
  } else {
    // B-0003's shape: stopped while Building on Dec 4, the mark left behind somewhere other than the one field
    BS.withStore((s) => { s.builds.push(core.normBuild({ ...P2.transition({ id: 'leftover', title: 'Build leftover', flow: P2.FLOW, steps: [{ id: 's1', text: 'One step', model: 'Fable' }] }, 'pending', { by: 'test' }).rec, createdAt: '2026-12-04T11:00:00.000Z' })); return s; }, { by: 'test' });
    for (const to of ['splitting', 'split', 'pulling-main', 'assigning-models', 'ready', 'sending', 'building']) BS.setFlowStatus('leftover', to, { by: 'test' });
    for (const to of ['ready', 'sending', 'building', 'failed']) BS.setFlowStatus('leftover', to, { step: 's1', by: 'test', why: 'session ended (exit 129)' });
    BS.withStore((s) => { const b = s.builds.find((x) => x.id === 'leftover'); b.queue = { ...(b.queue ?? {}), held: true, heldAt: DEC4, heldBy: 'console', heldWhy: 'left over from Dec 4' }; return s; }, { by: 'test', action: 'plant' });
    const b = get('leftover');
    ok(b.queue?.held === true && !b.pipeline?.heldAt, 'planted: a hold mark from Dec 4 on the record, the one field empty (the split that gave two answers)');
    const retry = cli('retry', 'leftover');
    ok(retry.ok === false && /leftover is on hold: release it first/.test(retry.error ?? ''), `retry: ${retry.error ?? 'went through'}`);
    const state = cli('hold-state', 'leftover');
    ok(state.ok === true && state.held === true && state.hold?.at === DEC4, `hold-state gives the same answer: ${state.line ?? state.error}`);
    const release = cli('release', 'leftover');
    ok(release.ok === true && release.held === false && release.released?.at === DEC4, `release agrees with retry and releases it: ${release.line ?? release.error}`);
    const a = get('leftover');
    eq([BH.isOnHold(a), a.pipeline?.heldAt || '', a.queue?.held ?? null, BH.legacyMarks ? BH.legacyMarks(a).length : 0], [false, '', null, 0], 'the hold is gone from the record: the one field and the leftover mark');
    const again = cli('release', 'leftover');
    ok(again.ok === false && /leftover is not on hold/.test(again.error ?? ''), `a second release: ${again.error ?? 'went through'}`);
    const retry2 = cli('retry', 'leftover');
    ok(retry2.ok === true, `and retry is no longer refused: ${retry2.ok ? `${retry2.id} → ${retry2.status}` : retry2.error}`);
  }
}

finish();
