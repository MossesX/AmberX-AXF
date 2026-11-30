// Tests for the guard and the server watch (expected-state-guard@1): server-core.mjs decisions, guard.mjs runs on a
// facts file (no host), the phone alerts, and the outbox that holds alerts while the console is away.
//   node --test deploy/expected-state/guard.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as G from './server-core.mjs';
import * as W from './watchdog-core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AT = '2026-11-30T12:00:00.000Z';
const ago = (min) => new Date(Date.parse(AT) - min * 60000).toISOString();
const S = W.normSettings({});
const healthy = { at: AT, watchdog: { timer: 'active', path: 'active', lastAt: ago(3) } };

test('the watchdog: a failed unit is re-enabled, a late pass is started, down and back up are told once each', () => {
  const down = G.guardOf({ at: AT, watchdog: { timer: 'active', path: 'failed', lastAt: ago(50) } }, S, {});
  assert.deepEqual(down.actions.map((a) => a.kind + (a.unit ? `:${a.unit}` : '')), ['enable-unit:path', 'start-pass']);
  assert.deepEqual(down.events.map((e) => e.kind), ['watchdog-down']);
  assert.equal(down.state.watchdogDown, AT);
  // still down on the next run: acts again, tells nobody again
  const again = G.guardOf({ at: AT, watchdog: { timer: 'active', path: 'failed', lastAt: ago(52) } }, S, down.state);
  assert.equal(again.events.length, 0);
  assert.equal(again.actions.length, 2);
  const up = G.guardOf({ ...healthy, at: ago(-10) }, S, down.state);
  assert.deepEqual(up.events.map((e) => e.kind), ['watchdog-up']);
  assert.match(up.events[0].why, /back after 10 min/);
  assert.equal(up.state.watchdogDown, '');
  // a pass within 2 × interval + 5 min (45 min at the 20-minute interval) is on time; switched off on purpose is never "down"
  assert.equal(G.guardOf({ at: AT, watchdog: { timer: 'active', path: 'active', lastAt: ago(44) } }, S, {}).actions.length, 0);
  assert.equal(G.guardOf({ at: AT, watchdog: { timer: 'inactive', path: 'inactive', lastAt: '' } }, { ...S, enabled: false }, {}).actions.length, 0);
});

test('disk over the line: Docker cache, finished old build folders, old backups; never allowed, in use or autofixer', () => {
  const facts = { at: AT, disk: [{ mount: '/', usePct: 91, availGb: 30 }], dockerCacheGb: 12.4,
    buildDirs: [
      { path: '/b/old-landed', build: 'old-landed', status: 'landed', allowed: false, ageDays: 9, inUse: false },
      { path: '/b/young-landed', build: 'young-landed', status: 'landed', allowed: false, ageDays: 1, inUse: false },
      { path: '/b/running', build: 'running', status: 'building', allowed: true, ageDays: 9, inUse: true },
      { path: '/b/gone', build: 'gone', status: 'missing', allowed: false, ageDays: 20, inUse: false },
      { path: '/b/held', build: 'held', status: 'landed', allowed: false, ageDays: 20, inUse: true },
      { path: '/b/autofix-pipeline-autofixer-x', build: 'x', status: 'landed', allowed: false, ageDays: 30, inUse: false },
      { path: '/b/unknown', build: 'unknown', status: 'unknown', allowed: false, ageDays: 30, inUse: false },
    ],
    backups: [1, 2, 3, 8, 30].map((d) => ({ path: `/bk/${d}`, ageDays: d, sizeGb: 2 })) };
  const r = G.serverOf(facts, S, {});
  assert.deepEqual(r.actions.map((a) => `${a.kind} ${a.path ?? ''}`.trim()), ['docker-prune', 'remove-build-dir /b/old-landed', 'remove-build-dir /b/gone', 'remove-backup /bk/8', 'remove-backup /bk/30']);
  assert.deepEqual(r.events.map((e) => e.kind), ['disk-high']);
  // cleanup off: only told
  assert.equal(G.serverOf(facts, { ...S, cleanup: false }, {}).actions.length, 0);
  // back under the line
  assert.deepEqual(G.serverOf({ at: AT, disk: [{ mount: '/', usePct: 60 }] }, S, r.state).events.map((e) => e.kind), ['disk-ok']);
});

test('load over cores × factor: only long-running hogs in folders of builds not on the list are stopped', () => {
  const facts = { at: AT, load: [30, 24, 20], cores: 8,
    buildDirs: [{ path: '/b/stale', build: 'stale', allowed: false }, { path: '/b/mine', build: 'mine', allowed: true }],
    top: [
      { pid: 1, cpu: 190, ageSec: 3600, args: 'node vite build', cwd: '/b/stale/apps/console-web' },
      { pid: 2, cpu: 180, ageSec: 3600, args: 'node vite build', cwd: '/b/mine' },
      { pid: 3, cpu: 170, ageSec: 60, args: 'node x', cwd: '/b/stale' },
      { pid: 4, cpu: 160, ageSec: 9000, args: 'claude -p pipeline-autofixer', cwd: '/b/stale' },
      { pid: 5, cpu: 150, ageSec: 9000, args: 'postgres', cwd: '/' },
    ] };
  const r = G.serverOf(facts, S, {});
  assert.deepEqual(r.actions.map((a) => `${a.kind} ${a.pid}`), ['kill-hog 1']);
  assert.match(r.findings[0].why, /load 24\.0 on 8 cores \(the line is 16\)/);
  assert.deepEqual(r.events.map((e) => e.kind), ['load-high']);
  assert.equal(G.serverOf({ ...facts, load: [10, 10, 10] }, S, {}).findings.length, 0);
});

test('the console: down is told at once, restarted on the second miss, back up is told', () => {
  const one = G.serverOf({ at: AT, console: { up: false, why: 'HTTP 502' } }, S, {});
  assert.deepEqual(one.events.map((e) => e.kind), ['console-down']);
  assert.equal(one.actions.length, 0);
  const two = G.serverOf({ at: AT, console: { up: false, why: 'HTTP 502' } }, S, one.state);
  assert.deepEqual(two.actions.map((a) => a.kind), ['restart-console']);
  assert.equal(two.events.length, 0);
  const back = G.serverOf({ at: ago(-6), console: { up: true } }, S, two.state);
  assert.deepEqual(back.events.map((e) => e.kind), ['console-up']);
  assert.equal(back.state.consoleMisses, 0);
});

test('alerts: one per event with what was done; a cleanup with no event still tells; keys by kind', () => {
  const al = G.alertOfGuard({ at: AT, events: [{ kind: 'watchdog-down', why: 'its path unit is failed', since: AT }], actions: [{ kind: 'enable-unit', unit: 'path', why: 'failed', ok: true }] });
  assert.equal(al.length, 1);
  assert.equal(al[0].key, `expected-state:health:watchdog-down:${AT}`);
  assert.equal(al[0].severity, 'critical');
  assert.match(al[0].body, /re-enabled the watchdog's path unit/);
  const quiet = G.alertOfGuard({ at: AT, events: [], actions: [{ kind: 'remove-build-dir', path: '/b/x', why: 'landed', ok: true, freedGb: 4 }] });
  assert.equal(quiet[0].title, 'VPS cleaned up');
  assert.match(quiet[0].body, /freed 4 GB/);
  assert.equal(G.alertOfGuard({ at: AT, events: [], actions: [{ kind: 'start-pass', why: 'late', ok: true }] }).length, 0);
  // the console takes flat meta only (str | int | float | bool): anything else is refused with 422
  for (const a of [...al, ...quiet]) for (const [k, v] of Object.entries(a.meta)) assert.ok(['string', 'number', 'boolean'].includes(typeof v), `meta.${k} is flat`);
  for (const a of [...al, ...quiet]) assert.match(a.link, /^(view:|settings:|https?:\/\/)/, 'the console takes view:, settings: or http(s) links only');
  // the notify types match the keys
  const types = JSON.parse(readFileSync(join(HERE, '../../apps/console-web/plugins/build-orchestrator/notify.json'), 'utf8')); // axf-plugin:build-orchestrator
  const list = Object.values(types).find(Array.isArray);
  for (const k of Object.values(G.KEYS)) assert.ok(list.some((t) => t.match?.keyPrefix === k), `a notify type for ${k}`);
});

function scratch(facts, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'es-guard-'));
  const f = join(dir, 'facts.json');
  writeFileSync(f, JSON.stringify(facts));
  const env = { ...process.env, AXF_EXPECTED_STATE_DIR: dir, AXF_GUARD_FACTS: f, AXF_EXPECTED_STATE_ACT_LOG: join(dir, 'acts.jsonl'), AXF_WATCHDOG_NOTIFY_LOG: join(dir, 'fyi.jsonl'), AXF_EXPECTED_STATE_NOW: AT, ...extra };
  const lines = (p) => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, f, env, lines, run: (...a) => spawnSync(process.execPath, [join(HERE, 'guard.mjs'), ...a], { encoding: 'utf8', env }) };
}

test('a real run: acts through the act log, tells the phone, keeps its state and log; dry run does neither', () => {
  const t = scratch({ watchdog: { timer: 'active', path: 'failed', lastAt: ago(60) }, disk: [{ mount: '/', usePct: 40 }], console: { up: true } });
  const dry = t.run('run', '--dry-run', '--json');
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(t.lines(join(t.dir, 'acts.jsonl')).length, 0);
  assert.equal(t.lines(join(t.dir, 'fyi.jsonl')).length, 0);
  const r = t.run('run', '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(t.lines(join(t.dir, 'acts.jsonl')).map((a) => a.kind), ['enable-unit', 'start-pass']);
  assert.deepEqual(t.lines(join(t.dir, 'fyi.jsonl')).map((a) => a.key), [`expected-state:health:watchdog-down:${AT}`]);
  assert.equal(JSON.parse(readFileSync(join(t.dir, 'guard-state.json'), 'utf8')).watchdogDown, AT);
  assert.equal(t.lines(join(t.dir, 'guard.jsonl')).length, 1);
  const st = JSON.parse(t.run('status', '--json').stdout);
  assert.equal(st.state.watchdogDown, AT);
});

test('the outbox: alerts the console refuses are held, then sent word for word once it answers', () => {
  const t = scratch({ watchdog: { timer: 'active', path: 'active', lastAt: '' }, console: { up: false, why: 'HTTP 502' } }, { AXF_WATCHDOG_NOTIFY_REFUSE: '1' });
  assert.equal(t.run('run').status, 0);
  const held = t.lines(join(t.dir, 'watchdog-outbox.jsonl'));
  assert.deepEqual(held.map((x) => x.alert.title).sort(), ['Console is down', 'VPS watchdog is down']);
  assert.equal(JSON.parse(t.run('status', '--json').stdout).outbox, 2);
  // the console is back: the next run sends what was held first, then its own (console back up)
  writeFileSync(t.f, JSON.stringify({ watchdog: { timer: 'active', path: 'active', lastAt: ago(1) }, console: { up: true } }));
  const env = { ...t.env }; delete env.AXF_WATCHDOG_NOTIFY_REFUSE;
  const r = spawnSync(process.execPath, [join(HERE, 'guard.mjs'), 'run'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const sent = t.lines(join(t.dir, 'fyi.jsonl')).map((a) => a.title);
  assert.deepEqual(sent.slice(0, 2).sort(), ['Console is down', 'VPS watchdog is down']);
  assert.deepEqual(sent.slice(2).sort(), ['Console is back up', 'VPS watchdog is back up']);
  assert.match(t.lines(join(t.dir, 'fyi.jsonl'))[0].body, /held since/);
  assert.equal(t.lines(join(t.dir, 'watchdog-outbox.jsonl')).length, 0);
});

test('the units: a guard service and a 2-minute timer; the pass unit never trips the start limit', () => {
  const svc = readFileSync(join(HERE, 'systemd/axf-expected-state-guard.service'), 'utf8');
  const timer = readFileSync(join(HERE, 'systemd/axf-expected-state-guard.timer'), 'utf8');
  const pass = readFileSync(join(HERE, 'systemd/axf-expected-state-watchdog@.service'), 'utf8');
  assert.match(svc, /guard\.mjs;.*"\$\$f" run/);
  assert.match(timer, /OnUnitActiveSec=2min/);
  assert.match(pass, /StartLimitIntervalSec=0/);
  assert.match(readFileSync(join(HERE, 'install.sh'), 'utf8'), /axf-expected-state-guard\.timer/);
});
