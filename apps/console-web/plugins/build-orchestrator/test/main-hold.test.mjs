#!/usr/bin/env node
/**
 * The hold on main in the Pipeline 2.0 pass (main-hold@1; Brett, Nov 28 2026: "After a CI skip, nothing new builds or
 * lands until main is green again."): while `main-hold.mjs blocks building --build <id>` answers held (exit 4), the
 * next build in line does not take the active place; the build the check lets through (the fix-forward build) does; a
 * missing check file or a check that fails is not a hold.
 *
 *   node apps/console-web/plugins/build-orchestrator/test/main-hold.test.mjs
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-p2-hold-'));
const wt = join(tmp, 'wt');
const launcher = join(tmp, 'launcher.sh');
writeFileSync(launcher, `#!/bin/sh
name=""
while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2;; --) break;; *) shift;; esac; done
echo "started axf-$name in $PWD"
`);
chmodSync(launcher, 0o755);
const cli = join(tmp, 'main-hold.mjs'); const freeFile = join(tmp, 'hold-free.json');
const stub = `import { readFileSync } from 'node:fs';
const a = process.argv.slice(2); const build = a.includes('--build') ? a[a.indexOf('--build') + 1] : '';
const held = !JSON.parse(readFileSync(${JSON.stringify(freeFile)}, 'utf8')).includes(build);
console.log(JSON.stringify({ held, reason: held ? 'main is red at abc123 since the skip of PR #945' : '', build })); // theme-ok (a PR number and the CI state, not a colour)
process.exitCode = held ? 4 : 0;
`;
for (const k of ['AXF_DISPATCH_TOKEN', 'AXF_BUILD_ID', 'AXF_BUILD_STEP', 'AXF_SESSION', 'AXF_PIPELINE_LOCKED']) delete process.env[k]; // a build session's own marks stay out
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: join(tmp, 'pipe'), AXF_DISPATCH_DIR: join(tmp, 'pipe'), AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off',
  AXF_PIPELINE_LAUNCHER: launcher, AXF_PIPELINE_WORKTREES: wt, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off',
  AXF_P2_SLOTS: '2', AXF_P2_ALIVE: '', AXF_P2_ACCOUNTS: JSON.stringify([{ name: 'a', usable: true, free: 3, running: 0, usageLeft: 0.9 }]),
  AXF_PIPELINE_MAIN_HOLD: cli,
});
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const P2 = await import('../../../../../framework/core/pipeline-status.mjs');
const PL = await import('../pipeline.mjs'); // binds pipeline2.mjs
const F = await import('../pipeline2.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)} != ${JSON.stringify(b)}`}`);
const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
const send = (id) => BS.withStore((s) => { s.builds.push(core.normBuild(P2.transition({ id, title: id, flow: P2.FLOW, steps: [P2.transition({ id: 's1', model: 'Opus', estimate: '5 min', text: `${id} work`, files: [id] }, 'pending', { kind: 'step', by: 'test' }).rec] }, 'pending', { by: 'test' }).rec)); return s; }, { by: 'test', action: 'test:add', note: id });

console.log('the check itself');
eq(PL.mainHold('x'), { held: false, reason: '' }, 'no main-hold.mjs on disk: not held');
eq(PL.mainHold('x', { env: { ...process.env, AXF_PIPELINE_MAIN_HOLD: 'off' } }), { held: false, reason: '' }, 'switched off: not held');
writeFileSync(cli, 'process.exit(1);\n');
eq(PL.mainHold('x'), { held: false, reason: '' }, 'a check that fails is not a hold');
writeFileSync(freeFile, '["fix-forward-945-1"]'); writeFileSync(cli, stub);
eq(PL.mainHold('x'), { held: true, reason: 'main is red at abc123 since the skip of PR #945' }, 'exit 4: held, with the reason the hold gives'); // theme-ok (a PR number and the CI state, not a colour)
eq(PL.mainHold('fix-forward-945-1').held, false, 'exit 0: the fix-forward build is free');
eq(PL.mainHoldWhy('main is red at abc123'), 'held: main is red after a CI skip (main is red at abc123)', 'the wait leads with the fixed line');

console.log('the Pipeline 2.0 pass: the next in line does not start while main holds');
send('alpha');
let r = F.advance();
eq([get('alpha').status, r.active], ['split', ''], 'alpha is split and stays there: no build takes the active place');
eq(r.held, [{ id: 'alpha', reason: 'main is red at abc123 since the skip of PR #945' }], 'the pass names the held build'); // theme-ok (a PR number and the CI state, not a colour)
eq(r.launched.length, 0, 'nothing is launched');
ok(r.waits.some((w) => w.id === 'alpha' && /^held: main is red after a CI skip \(.*PR #945\)/.test(w.why)), 'alpha says what it waits for'); // theme-ok (a PR number and the CI state, not a colour)
r = F.advance({ build: 'alpha' });
eq([get('alpha').status, r.held.length], ['split', 1], 'a pass for that one build (the watchdog nudge) is held the same');

console.log('main is checked before a step pulls it (Brett, Dec 6 2026): a main that is not green is not pulled');
// the hold lets the build start, but the CI run on main\'s head is red when its step is about to merge main
const asked = join(tmp, 'asked.log');
writeFileSync(cli, `import { appendFileSync, readFileSync } from 'node:fs';
const a = process.argv.slice(2); appendFileSync(${JSON.stringify(asked)}, a.join(' ') + '\\n');
const held = a[1] === 'pulling' && !JSON.parse(readFileSync(${JSON.stringify(freeFile)}, 'utf8')).includes('main-green');
console.log(JSON.stringify({ held, reason: held ? 'Main is red: CI failed on abc123def. Nothing pulls main until it is green.' : '' })); // theme-ok (the CI state, not a colour)
process.exitCode = held ? 4 : 0;
`);
eq(PL.mainHold('alpha', { what: 'pulling', sha: 'abc123def' }).held, true, 'the check asks blocks pulling with the commit it fetched');
ok(/^blocks pulling --build alpha --sha abc123def --json$/m.test(readFileSync(asked, 'utf8')), 'as one command');
r = F.advance();
eq([r.active, get('alpha').status], ['alpha', 'pulling-main'], 'alpha takes the active place');
eq([get('alpha').steps[0].status, r.pulled.length, r.launched.length], ['pending', 0, 0], 'its step does not pull the red main and nothing is launched'); // theme-ok (the CI state, not a colour)
ok(r.waits.some((w) => w.id === 'alpha' && w.step === 's1' && /^main is not pulled: Main is red: CI failed on abc123def/.test(w.why)), 'the step says what it waits for'); // theme-ok (the CI state, not a colour)
r = F.advance();
eq([get('alpha').steps[0].status, r.failed.length], ['pending', 0], 'the next pass waits the same: a wait is never a failure');

console.log('main is green again (or the build is the fix-forward): it goes on');
writeFileSync(freeFile, '["main-green"]');
r = F.advance();
eq([r.active, r.held, r.pulled.length], ['alpha', [], 1], 'the step pulls main');
ok(get('alpha').statusLog.some((l) => l.status === 'pulling-main'), 'it pulled main on its way');

console.log(`${failed ? 'FAIL' : 'ok'} main-hold: ${n - failed}/${n}`);
process.exit(failed ? 1 : 0);
