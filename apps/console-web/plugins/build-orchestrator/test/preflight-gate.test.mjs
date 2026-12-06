#!/usr/bin/env node
/**
 * The dispatcher's pre-flight gate (preflight@1, rules-first, Dec 5 2026), on a scratch store with a fake launcher and
 * real git checkouts as the step worktrees:
 *   - done-refused: no record, or a red one, never marks a step done: `act step` is refused and the step stays
 *     running; a session that ends cleanly that way is a failed run that goes out again, up to the attempt cap
 *   - done-allowed: a green record for the step branch's current head marks it done (an empty green record too)
 *   - stale: a green record for an older commit is refused until the pre-flight has run on the new head
 *   - a step with no checkout has no changed files to judge; builds already complete are not touched
 *   node apps/console-web/plugins/build-orchestrator/test/preflight-gate.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-pfgate-'));
const wt = join(tmp, 'wt'); mkdirSync(wt);
const launcher = join(tmp, 'launcher.sh');
writeFileSync(launcher, `#!/bin/bash
name=""
while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2;; --) break;; *) shift;; esac; done
echo "started axf-$name in $PWD"
`);
chmodSync(launcher, 0o755);
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off', AXF_BUILD_LOCK_PIDS: 'off',
  AXF_PIPELINE_LAUNCHER: launcher, AXF_PIPELINE_WORKTREES: wt, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_REPO: join(tmp, 'no-repo'), AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off',
  AXF_WATCHDOG2_DIR: join(tmp, 'wd2'), AXF_PIPELINE_EXITS: '',
  // every fake session stays alive: a step ends only by its explicit exit (the sweep never sees it gone)
  AXF_P2_SLOTS: '8', AXF_P2_ALIVE: ['pf', 'cap', 'bare', 'old'].flatMap((b) => Array.from({ length: 4 }, (_, i) => `axf-${b}--s${i + 1}`)).join(','),
  AXF_P2_ACCOUNTS: JSON.stringify([{ name: 'a', usable: true, free: 8, running: 0, usageLeft: 1 }, { name: 'b', usable: true, free: 8, running: 0, usageLeft: 0.8 }, { name: 'c', usable: true, free: 8, running: 0, usageLeft: 0.6 }, { name: 'd', usable: true, free: 8, running: 0, usageLeft: 0.4 }]),
});
mkdirSync(join(tmp, 'wd2'), { recursive: true }); writeFileSync(join(tmp, 'wd2', 'settings.json'), JSON.stringify({ maxAttempts: 3 }));
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
const PR = await import('../../../../../framework/core/preflight-record.mjs');
const PL = await import('../pipeline.mjs'); // binds pipeline2.mjs
const F = await import('../pipeline2.mjs');
const O = await import('../orchestrator.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);
const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
const step = (id, sid) => get(id).steps.find((s) => s.id === sid);
const send = (id, k) => BS.withStore((s) => { s.builds.push(core.normBuild(P2.transition({ id, title: id, flow: P2.FLOW, steps: Array.from({ length: k }, (_, i) => P2.transition({ id: `s${i + 1}`, text: `Part ${i + 1}`, model: 'Opus', estimate: '5 min', files: [`apps/${id}${i + 1}`] }, 'pending', { kind: 'step', by: 'test' }).rec) }, 'pending', { by: 'test' }).rec)); return s; }, { by: 'test' });
const git = (dir, ...a) => { const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
/** Make the step's worktree a real checkout with one commit; → its head. */
const checkout = (id, sid) => { const dir = step(id, sid).worktree; mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q'); return commit(id, sid, 'first'); };
const commit = (id, sid, what) => { const dir = step(id, sid).worktree; writeFileSync(join(dir, 'work.txt'), `${what}\n`); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', what); return git(dir, 'rev-parse', 'HEAD'); };
const green = (head, more = {}) => ({ state: 'green', head, changed: 2, checks: [{ id: 'plugin-pages', command: 'node framework/cli/check-plugin-pages.mjs', ok: true, ms: 40 }], generators: [], ...more });
const red = (head) => ({ state: 'red', head, changed: 2, checks: [{ id: 'plugin-pages', command: 'node framework/cli/check-plugin-pages.mjs', ok: false, ms: 40, output: 'page outside web/' }, { id: 'theme', command: 'node framework/cli/check-theme.mjs', ok: true, ms: 9 }, { id: 'settings-sources', command: 'node framework/cli/check-settings-sources.mjs', ok: false, ms: 12 }], generators: [] });
const tick = (id, sid) => { try { O.act({ action: 'step', id, step: sid, done: true }); return ''; } catch (e) { return `${e.code}: ${e.reason ?? e.message}`; } };

console.log('the verdict (pure)');
eq(O.preflightVerdict(null, 'abc1234'), { ok: false, why: 'no green pre-flight' }, 'no record: no green pre-flight');
eq(O.preflightVerdict(red('abc1234'), 'abc1234'), { ok: false, why: 'pre-flight red: plugin-pages, settings-sources' }, 'a red record names its failed checks');
eq(O.preflightVerdict({ state: 'red', head: 'abc1234', checks: [], generators: [{ command: 'node framework/cli/tracker.mjs', ok: true, dirty: ['TRACKER.md'] }] }, 'abc1234').why, 'pre-flight red: generator node framework/cli/tracker.mjs', 'and a generator that left output uncommitted');
eq(O.preflightVerdict(green('abc1234'), 'def5678'), { ok: false, why: 'pre-flight is stale' }, 'green for another commit: stale');
eq(O.preflightVerdict(green(''), 'def5678').why, 'pre-flight is stale', 'a green record that names no commit is stale too');
eq(O.preflightVerdict(green('abc1234'), 'abc1234'), { ok: true, why: '' }, 'green for the head: allowed');
eq(O.preflightVerdict({ state: 'green', head: 'abc1234', changed: 0, checks: [], generators: [] }, 'abc1234').ok, true, 'an empty green record (no changed files) is allowed');
eq(O.preflightVerdict(null, ''), { ok: true, why: '' }, 'no checkout and no record: nothing to judge');
eq(O.preflightVerdict(red(''), '').ok, false, 'no checkout but a red record: still held');

console.log('done-refused: no pre-flight on record');
send('pf', 4);
F.advance();
eq(get('pf').steps.map((s) => s.status), ['building', 'building', 'building', 'building'], 'four steps are running');
const heads = Object.fromEntries(['s1', 's2', 's3', 's4'].map((sid) => [sid, checkout('pf', sid)]));
eq(O.stepHead(get('pf'), step('pf', 's1')), heads.s1, "the step branch's current head is its worktree's HEAD");
eq(tick('pf', 's1'), 'refused: no green pre-flight', '`act step pf s1 done` is refused with the plain reason');
eq([step('pf', 's1').done, step('pf', 's1').status], [false, 'building'], 'the refused step is not done and stays running');
{ const r = spawnSync(process.execPath, [new URL('../orchestrator.mjs', import.meta.url).pathname, 'act', 'step', 'pf', 's1', 'done', '--json'], { encoding: 'utf8', env: process.env });
  const j = JSON.parse(r.stdout.trim().split('\n').pop());
  ok(r.status === 1 && j.ok === false && /no green pre-flight/.test(j.error) && /preflight\.mjs run --build pf --step s1/.test(j.error), 'the CLI exits 1, says why and names the pre-flight command'); }
eq(tick('pf', 's1') && (() => { try { O.act({ action: 'update', id: 'pf', steps: get('pf').steps.map((s) => ({ id: s.id, text: s.text, model: s.model, done: s.id === 's1' })) }); return 'written'; } catch (e) { return e.reason; } })(), 'no green pre-flight', 'an update that carries the step as done is refused the same way');
eq(O.act({ action: 'note', id: 'pf', text: 'still building' }).log.length, 1, 'other changes to the build go through');

console.log('done-refused: a red pre-flight');
PR.recordPreflight('pf', 's1', red(heads.s1));
eq(tick('pf', 's1'), 'refused: pre-flight red: plugin-pages, settings-sources', '`act step` names the red checks');
{ const r = PL.recordExit('pf', { step: 's1', exit: 0, session: step('pf', 's1').tmux });
  eq([r.recorded, r.status, r.why, r.preflight], [true, 'failed', 'pre-flight red: plugin-pages, settings-sources', 'pre-flight red: plugin-pages, settings-sources'], 'a session that ends cleanly on a red pre-flight is a failed run with that reason');
  eq([step('pf', 's1').done, step('pf', 's1').status, step('pf', 's1').attempt, step('pf', 's1').failedFrom], [false, 'failed', 1, 'building'], 'the step is not done: failed at building, attempt 1');
  PL.postExit('pf', { step: 's1', exit: 0 });
  F.advance();
  eq([step('pf', 's1').status, step('pf', 's1').attempt], ['building', 2], 'the next pass sends it out again (attempt 2)'); }

console.log('done-allowed: a green pre-flight for the head');
PR.recordPreflight('pf', 's1', green(heads.s1));
eq(PR.readPreflight('pf', 's1').state, 'green', 'the runner recorded green');
eq(tick('pf', 's1'), '', '`act step pf s1 done` is allowed');
eq(step('pf', 's1').done, true, 'the step is ticked');
{ const r = PL.recordExit('pf', { step: 's1', exit: 0, session: step('pf', 's1').tmux });
  eq([r.recorded, r.status, r.why], [true, 'completed', 'session ended cleanly'], 'and its clean exit completes it'); }
PR.recordPreflight('pf', 's2', { state: 'green', head: heads.s2, changed: 0, checks: [], generators: [] });
{ const r = PL.recordExit('pf', { step: 's2', exit: 0, session: step('pf', 's2').tmux });
  eq([r.status, step('pf', 's2').done], ['completed', true], 'a step that changed no files completes on the empty green record the runner wrote'); }
eq(PL.exitDecision({ status: 'building', tmux: 'axf-x' }, { exit: 1, session: 'axf-x' }, { preflight: () => ({ ok: false, why: 'no green pre-flight' }) }), { to: 'failed', why: 'session exit 1' }, 'a crash is still a crash: the gate only judges a clean end');

console.log('stale: green for an older commit');
PR.recordPreflight('pf', 's3', green(heads.s3));
const newer = commit('pf', 's3', 'one more commit after the pre-flight');
ok(newer !== heads.s3, 'the step committed again after its pre-flight');
eq(tick('pf', 's3'), 'refused: pre-flight is stale', '`act step` is refused: pre-flight is stale');
eq([step('pf', 's3').done, step('pf', 's3').status], [false, 'building'], 'the step stays running');
{ const r = PL.onExit('pf', { step: 's3', exit: 0, session: step('pf', 's3').tmux, runTick: false });
  eq([r.step.status, r.step.why, r.step.preflight], ['failed', 'pre-flight is stale', 'pre-flight is stale'], 'a session that ends that way (exit) is a failed run: pre-flight is stale');
  eq([step('pf', 's3').status, step('pf', 's3').attempt], ['failed', 1], 'not completed'); }
F.advance();
eq(step('pf', 's3').status, 'building', 'it goes out again');
PR.recordPreflight('pf', 's3', green(newer));
{ const r = PL.onExit('pf', { step: 's3', exit: 0, session: step('pf', 's3').tmux, runTick: false });
  eq([r.step.status, step('pf', 's3').status, step('pf', 's3').done], ['completed', 'completed', true], 'a pre-flight run on the new head completes it'); }
eq(get('pf').status, 'building', 'the build is not complete while a step is still open');

console.log('a late clean exit never completes a failed step without its pre-flight');
{ const s = { status: 'failed', failedFrom: 'building', tmux: 'axf-x' };
  eq(PL.exitDecision(s, { exit: 0, session: 'axf-x' }, { pushed: () => true, preflight: () => ({ ok: false, why: 'no green pre-flight' }) }).to, '', 'pushed, but no green pre-flight: it stays failed');
  eq(PL.exitDecision(s, { exit: 0, session: 'axf-x' }, { pushed: () => true, preflight: () => ({ ok: true, why: '' }) }).to, 'completed', 'pushed and green: completed as before'); }

console.log('the 3-run rule: three runs without a green pre-flight, then it is not sent again');
for (let i = 1; i <= 3; i += 1) {
  const r = PL.recordExit('pf', { step: 's4', exit: 0, session: step('pf', 's4').tmux });
  PL.postExit('pf', { step: 's4', exit: 0 });
  eq([r.status, r.why, step('pf', 's4').attempt], ['failed', 'no green pre-flight', i], `run ${i} ends without a pre-flight: failed (attempt ${i})`);
  const a = F.advance();
  if (i < 3) eq(step('pf', 's4').status, 'building', 'sent out again');
  else { eq([step('pf', 's4').status, step('pf', 's4').done], ['failed', false], 'after the third run it is not sent again'); ok(a.waits.some((w) => w.id === 'pf' && w.step === 's4' && /gave up after attempt 3 of 3/.test(w.why)), 'the pass says it gave up'); }
}
eq([get('pf').status, step('pf', 's1').status, step('pf', 's2').status, step('pf', 's3').status], ['building', 'completed', 'completed', 'completed'], 'the build waits on that step; its finished steps are as they were');

console.log('a step with no checkout, and builds already complete');
F.actBuild('pf', 'cancel', { by: 'test' });
send('bare', 2);
F.advance();
eq(get('bare').steps.map((s) => s.status), ['building', 'building'], 'bare: two steps running, their worktrees plain folders');
eq(O.stepHead(get('bare'), step('bare', 's1')), '', 'no checkout: no head to read');
{ const r = PL.recordExit('bare', { step: 's1', exit: 0, session: step('bare', 's1').tmux });
  eq(r.status, 'completed', 'no changed files to judge: its clean exit completes it'); }
PR.recordPreflight('bare', 's2', red(''));
eq(tick('bare', 's2'), 'refused: pre-flight red: plugin-pages, settings-sources', 'but a red record still holds a step');
// the pass finds the session gone, its end event saying exit 0: the same rule, by the pass's own sweep
{ const r = F.stepExit('bare', 's2', { exit: 0, session: step('bare', 's2').tmux, by: 'orchestrator' });
  eq([r.status, r.why, step('bare', 's2').status], ['failed', 'pre-flight red: plugin-pages, settings-sources', 'failed'], 'the pass ending the step on a red record fails the run'); }
F.advance();
PR.recordPreflight('bare', 's2', { state: 'green', head: '', changed: 0, checks: [], generators: [] });
{ const r = F.stepExit('bare', 's2', { exit: 0, session: step('bare', 's2').tmux, by: 'orchestrator' });
  eq([r.status, get('bare').status], ['completed', 'build-complete'], 'green: the last step completes, every step completed, over to the lander'); }
eq(tick('bare', 's2'), '', 'a tick on the finished build changes nothing and is not judged');
{ const done = { id: 'old', status: 'landed', steps: [{ id: 's1', done: false }] };
  eq(O.ticksOf({ action: 'step', id: 'old', step: 's1', done: true }, done), [], 'a landed build is not judged');
  eq(O.ticksOf({ action: 'step', id: 'x', step: 's1', done: true }, { id: 'x', status: 'building', steps: [{ id: 's1', done: true }] }), [], 'a step already done is not judged again');
  eq(O.ticksOf({ action: 'step', id: 'x', step: 's1', done: false }, { id: 'x', status: 'building', steps: [{ id: 's1', done: false }] }), [], 'an undo is never held'); }

console.log(`${failed ? 'FAIL' : 'ok'} preflight-gate: ${n - failed}/${n}`);
process.exit(failed ? 1 : 0);
