#!/usr/bin/env node
/**
 * build-lock@1 in launch(): a launch that throws after it took the build's lock lets the lock go again.
 * Nov 28 2026: builds with no steps crashed the brief ("Cannot read properties of null (reading 'steps')") after the
 * lock was taken, so a fresh 'launching' lock stayed behind and every retry for 20 min was refused as "already has a
 * live session"; then the same crash again. Covered here:
 *   - a build with no steps: launch refuses with a plain reason and leaves no lock
 *   - any throw between the lock and the launcher (the brief file cannot be written): no lock left
 *   - the launcher fails: no lock left (as before)
 *   - the launcher starts a session: the lock stays, with the session's heartbeat
 *   - the retry ladder never relaunches a Fixing build with no steps: it waits for a plan, no retry-launch-failed
 *   node apps/console-web/plugins/build-orchestrator/test/launch-lock.test.mjs
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-launchlock-'));
const wt = join(tmp, 'wt'); mkdirSync(wt);
const pipeDir = join(tmp, 'pipe');
const good = join(tmp, 'launcher.sh');
writeFileSync(good, '#!/bin/bash\nname=""\nwhile [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2;; *) shift;; esac; done\necho "started axf-$name in $PWD"\n'); chmodSync(good, 0o755);
const bad = join(tmp, 'bad.sh');
writeFileSync(bad, '#!/bin/bash\necho "launcher said no" >&2\nexit 3\n'); chmodSync(bad, 0o755);
for (const k of ['AXF_APPROVER', 'AXF_APPROVER_VIA', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'AI_AGENT', 'AXF_SURFACE', 'AXF_SESSION', 'AXF_BUILD_ID']) delete process.env[k];
Object.assign(process.env, {
  AXF_BUILDS_STORE: join(tmp, 'store.json'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off', AXF_BUILDS_EXPORT: '0', AXF_DATA_DIR: 'off', AXF_SHIPPED: 'off',
  AXF_PIPELINE_DIR: pipeDir, AXF_DISPATCH_DIR: pipeDir, AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_SLOTS_TMUX: 'off', AXF_BUILD_LOCK_TMUX: 'off', AXF_BUILD_LOCK_PIDS: 'off',
  AXF_PIPELINE_LAUNCHER: good, AXF_PIPELINE_WORKTREES: wt, AXF_PIPELINE_WORKTREE_MODE: 'mkdir', AXF_PIPELINE_CONSOLE: 'off', AXF_CREW_SAY: 'off', AXF_BUILD_LIMIT: 'off',
  AXF_LOGIN_NOTIFY: 'off', AXF_LOGIN_VERIFY: 'off', AXF_BUILD_PROFILE: 'all',
});
const BS = await import('../../../../../framework/cli/builds-store.mjs');
const core = await import('../../../../../framework/plan/builds-store-core.mjs');
const lock = await import('../../../../../framework/cli/build-lock.mjs');
const PL = await import('../pipeline.mjs');

let n = 0; let failed = 0;
const ok = (c, what) => { n++; if (!c) { failed++; console.error(`✗ ${what}`); } else console.log(`  ✓ ${what}`); };
const add = (id, steps, extra = {}) => BS.withStore((s) => { s.builds.push(core.normBuild({ id, title: id, status: 'queued', steps: steps.map((t, i) => ({ id: `s${i + 1}`, text: t, model: 'Opus', estimate: '5 min' })), ...extra })); return s; }, { by: 'test' });
const get = (id) => BS.loadStore().builds.find((b) => b.id === id);
const held = (id) => lock.readLock(join(wt, id));
const tryLaunch = (id, opts = {}) => { try { return { r: PL.launch(get(id), { account: 'a', model: 'Opus' }, { rules: {}, ...opts }) }; } catch (e) { return { e }; } };

add('nosteps', []);
{
  const { e } = tryLaunch('nosteps');
  ok(e && /has no steps/.test(e.message), `a build with no steps is refused with a plain reason (${e?.message})`);
  ok(!held('nosteps'), 'no lock left behind for it');
  ok(!lock.liveness('nosteps', { dir: join(wt, 'nosteps') }).live, 'the next launch is not refused as "already has a live session"');
}

add('briefdir', ['do it']);
{
  mkdirSync(join(wt, 'briefdir', '.axf-brief.md'), { recursive: true }); // writing the brief throws EISDIR
  const { e } = tryLaunch('briefdir');
  ok(e && e.code !== 'live', `a throw after the lock was taken reaches the caller (${e?.code || e?.message})`);
  ok(!held('briefdir'), 'and the lock is released');
}

add('badlaunch', ['do it']);
{
  const { e } = tryLaunch('badlaunch', { launcher: bad });
  ok(e && /launcher exit 3/.test(e.message), 'a failing launcher is a launch failure');
  ok(!held('badlaunch'), 'and the lock is released');
}

add('goodlaunch', ['do it']);
{
  const { r, e } = tryLaunch('goodlaunch');
  ok(!e && r?.session === 'axf-goodlaunch', `a good launch starts its session (${e?.message || r?.session})`);
  ok(held('goodlaunch')?.session === 'axf-goodlaunch', 'and keeps the lock with the session name');
  const again = tryLaunch('goodlaunch');
  ok(again.e?.code === 'live', 'a second launch while it lives is refused as live');
}

add('fixnosteps', [], { status: 'fixing', failure: { kind: 'crash', at: new Date().toISOString(), why: 'session died' } });
{
  const out = PL.retryFixing({ accounts: [{ name: 'a', usable: true }], settings: PL.loadSettings(), rules: {}, land: new Map(), only: 'fixnosteps' });
  const me = out.find((x) => x.id === 'fixnosteps');
  ok(me?.action === 'wait' && /no steps/.test(me.why), `the retry ladder waits for a plan instead of relaunching (${JSON.stringify(me)})`);
  const log = existsSync(join(pipeDir, 'log.jsonl')) ? readFileSync(join(pipeDir, 'log.jsonl'), 'utf8') : '';
  ok(!/"retry-launch-failed","build":"fixnosteps"/.test(log), 'and logs no retry-launch-failed for it');
  ok(!held('fixnosteps'), 'and takes no lock');
}

console.log(failed ? `launch-lock: ${failed} of ${n} checks failed` : `launch-lock: ${n} checks passed`);
process.exitCode = failed ? 1 : 0;
