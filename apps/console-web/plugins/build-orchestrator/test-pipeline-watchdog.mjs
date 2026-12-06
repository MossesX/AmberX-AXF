// node --test apps/console-web/plugins/build-orchestrator/test-pipeline-watchdog.mjs
// The watchdog's line pass: every open build and the active place itself, on a fixture store (the case of Dec 5 2026:
// a failed build held the active place for a day and five builds sat at split behind it, with nothing reported).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as W from './pipeline-watchdog.mjs';
import * as P2 from '../../../../framework/core/pipeline-status.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const NOW = Date.parse('2026-12-05T21:37:00.000Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const build = (id, status, min, extra = {}) => ({ id, title: id, flow: P2.FLOW, status, statusAt: ago(min), statusBy: 'test', attempt: 1, createdAt: ago(min + 5), updatedAt: ago(min), notes: [], steps: [], ...extra });
const WAITS = [633, 801, 955, 1203, 1448];
/** A failed build in the active place (failed at Running CI a day ago), five builds at split behind it, and bystanders. */
const jam = () => ({ builds: [
  build('B-0007', 'failed', 1440, { failedFrom: 'running-ci', attempt: 2 }),
  ...WAITS.map((m, i) => build(`B-001${i}`, 'split', m)),
  build('B-0020', 'pending', 2),
  build('B-0021', 'split', 3),                                   // just arrived: waiting, not stuck yet
  build('B-0022', 'split', 900, { pipeline: { heldAt: ago(900), heldBy: 'brett', heldWhy: 'later' } }), // on hold: left alone
  build('B-0001', 'landed', 3000),
  build('B-0002', 'archived', 3000, { archivedFrom: 'split' }),
  build('B-0003', 'split', 3000, { deleted: true }),
] });
const kinds = (issues) => issues.map((i) => `${i.kind}:${i.build}`).sort();
const memHub = () => { const open = new Set(); const sent = []; return { sent, open: () => new Set(open), raise: (a) => { sent.push(a); open.add(a.key); return true; }, resolve: (ks) => { for (const k of ks) open.delete(k); return true; } }; };

test('a failed build in the active place and the 5 builds stuck at split behind it are all reported in one pass', () => {
  const r = W.scanLine(jam(), { now: NOW });
  assert.equal(r.scanned, 9, 'every open build is read (not the landed, archived or deleted ones)');
  assert.deepEqual(r.byStatus, { failed: 1, split: 7, pending: 1 });
  assert.deepEqual(r.holder, { id: 'B-0007', status: 'failed', failedFrom: 'running-ci' });
  assert.equal(r.issues.length, 6);
  assert.deepEqual(kinds(r.issues), ['holder-failed:B-0007', ...WAITS.map((_, i) => `waiting-blocked:B-001${i}`)].sort());
  const holder = r.issues.find((i) => i.kind === 'holder-failed');
  assert.equal(holder.minutes, 1440); assert.equal(holder.due, true);
  assert.deepEqual(r.issues.filter((i) => i.kind === 'waiting-blocked').map((i) => i.minutes).sort((a, b) => a - b), WAITS);
  assert.ok(r.issues.filter((i) => i.kind === 'waiting-blocked').every((i) => i.behind === 'B-0007'));
});

test('builds waiting behind a healthy active build are not issues, and are still scanned', () => {
  const s = jam(); s.builds[0] = build('B-0007', 'building', 20, { steps: [{ id: 's1', status: 'building', statusAt: ago(20), attempt: 1 }] });
  const r = W.scanLine(s, { now: NOW, probes: { 'B-0007/s1': { tmux: true, logAgeMin: 1 } } });
  assert.equal(r.scanned, 9); assert.deepEqual(r.issues, []);
});

test('with no build in the active place every open build is still read', () => {
  const s = jam(); s.builds.shift();
  const r = W.scanLine(s, { now: NOW });
  assert.equal(r.holder, null); assert.equal(r.scanned, 8); assert.deepEqual(r.issues, []);
});

test('a dead holder (every step left has used up its attempts) is an issue and is failed out of the way', () => {
  const s = jam();
  s.builds[0] = build('B-0007', 'building', 200, { steps: [{ id: 's1', status: 'in-pr', statusAt: ago(190), attempt: 1 }, { id: 's2', status: 'failed', failedFrom: 'building', statusAt: ago(150), attempt: P2.MAX_ATTEMPTS }] });
  const r = W.scanLine(s, { now: NOW });
  assert.deepEqual(kinds(r.issues), ['holder-dead:B-0007', ...WAITS.map((_, i) => `waiting-blocked:B-001${i}`)].sort());
  const done = W.applyMoves(s, r.issues, { now: NOW });
  assert.deepEqual(done.map((a) => a.action), ['fail-holder']);
  assert.equal(s.builds[0].status, 'failed'); assert.equal(s.builds[0].failedFrom, 'building'); assert.equal(s.builds[0].statusBy, 'watchdog');
  // now it is a failed holder: the next scan reports that, and it steps aside once due
  assert.equal(W.scanLine(s, { now: NOW + 6 * 60000 }).issues[0].kind, 'holder-failed');
});

test('a stale holder: nothing moved for longer than its status allows; a live step that still writes is never stale', () => {
  const s = jam();
  s.builds[0] = build('B-0007', 'building', 400, { steps: [{ id: 's1', status: 'building', statusAt: ago(390), attempt: 1 }] });
  const quiet = W.scanLine(s, { now: NOW, probes: { 'B-0007/s1': { tmux: true, logAgeMin: 95 } } });
  assert.equal(quiet.issues[0].kind, 'holder-stale'); assert.equal(quiet.issues[0].minutes, 95); assert.equal(quiet.issues.length, 6);
  assert.deepEqual(W.scanLine(s, { now: NOW, probes: { 'B-0007/s1': { tmux: true, logAgeMin: 2 } } }).issues, []);
  assert.deepEqual(W.scanLine(s, { now: NOW, probes: { 'B-0007/s1': { tmux: true, logAgeMin: null } } }).issues, [], 'a live session with an unreadable log is unknown, not stale');
  // a lander status goes by its budget
  s.builds[0] = build('B-0007', 'running-ci', 70);
  assert.equal(W.scanLine(s, { now: NOW, budgets: { 'running-ci': 60 } }).issues[0].kind, 'holder-stale');
  assert.deepEqual(W.scanLine(s, { now: NOW, budgets: { 'running-ci': 90 } }).issues, []);
});

test('a failed build outside the place that nothing has moved for an hour is reported; one that gave up is the give-up alert', () => {
  const s = { builds: [
    build('A', 'failed', 115, { failedFrom: 'running-ci', attempt: 2, aside: { at: ago(110), by: 'dispatcher', why: 'x' } }),
    build('B', 'failed', 20, { failedFrom: 'running-ci', attempt: 2, aside: { at: ago(15), by: 'dispatcher', why: 'x' } }),
    build('C', 'failed', 500, { failedFrom: 'splitting', attempt: P2.MAX_ATTEMPTS }),
  ] };
  assert.deepEqual(kinds(W.scanLine(s, { now: NOW }).issues), ['failed-stale:A']);
});

test('a failed holder steps aside through the one writer of the mark, only once it is due', () => {
  const s = jam(); s.builds[0].statusAt = ago(2);
  const early = W.scanLine(s, { now: NOW });
  assert.equal(early.issues[0].due, false);
  assert.deepEqual(W.applyMoves(s, early.issues, { now: NOW }), []);
  assert.equal(s.builds[0].aside, undefined);
  const s2 = jam(); const r = W.scanLine(s2, { now: NOW });
  const done = W.applyMoves(s2, r.issues, { now: NOW });
  assert.deepEqual(done.map((a) => `${a.action}:${a.build}`), ['step-aside:B-0007']);
  assert.match(done[0].note, /5 waiting build\(s\) move on/);
  assert.equal(P2.isAside(s2.builds[0]), true); assert.equal(s2.builds[0].status, 'failed'); assert.equal(s2.builds[0].failedFrom, 'running-ci');
  assert.equal(P2.activeBuild(s2.builds).active, null, 'the place is free');
  assert.deepEqual(W.scanLine(s2, { now: NOW + 60000 }).issues, [], 'the line is clear, and the build it alerted about a minute ago is not alerted about twice');
  assert.deepEqual(kinds(W.scanLine(s2, { now: NOW + 61 * 60000 }).issues), ['failed-stale:B-0007'], 'still failed an hour later: reported again');
  assert.equal(W.markAside(s2.builds[1], { by: 'watchdog' }).ok, false, 'a build that does not hold the place while failed is refused');
});

test('each issue alerts once, the first time it is seen, keyed by build and kind; it clears when over and alerts again if it comes back', () => {
  const hub = memHub(); const issues = W.scanLine(jam(), { now: NOW }).issues;
  const first = W.tellHub(issues, { hub });
  assert.equal(first.raised.length, 6); assert.equal(hub.sent.length, 6);
  assert.deepEqual(hub.sent.map((a) => a.key).sort(), ['watchdog:line:holder-failed:B-0007', ...WAITS.map((_, i) => `watchdog:line:waiting-blocked:B-001${i}`)].sort());
  for (const a of hub.sent) {
    assert.equal(a.source, 'watchdog'); assert.equal(a.severity, 'error');
    assert.match(a.link, /^(https?:\/\/|view:|settings:)/, 'a link the alerts API accepts');
    assert.ok(Object.values(a.meta).every((v) => ['string', 'number', 'boolean'].includes(typeof v)), 'flat meta');
    assert.ok(a.title.length <= 200 && a.body.length <= 2000);
  }
  assert.match(hub.sent.find((a) => a.key.includes('holder-failed')).body, /5 build\(s\) wait behind it/);
  for (let i = 0; i < 3; i += 1) assert.equal(W.tellHub(issues, { hub, prevOpen: 6 }).raised.length, 0);
  assert.equal(hub.sent.length, 6, 'a repeat never alerts again');
  const over = W.tellHub([], { hub, prevOpen: 6 });
  assert.equal(over.resolved.length, 6);
  assert.equal(W.tellHub(issues.slice(0, 1), { hub, prevOpen: 0 }).raised.length, 1, 'stuck again: alerted again');
  // nothing before, nothing now: the hub is not asked
  let asked = 0; W.tellHub([], { hub: { open: () => { asked += 1; return new Set(); } }, prevOpen: 0 });
  assert.equal(asked, 0);
  // a hub that cannot be read is sent every issue (it keeps one alert per key itself)
  const blind = { n: 0, open: () => null, raise() { this.n += 1; return true; }, resolve: () => true };
  W.tellHub(issues, { hub: blind }); assert.equal(blind.n, 6);
});

test('the notify type of the line alerts is declared (axf.notify@1)', () => {
  const types = JSON.parse(readFileSync(join(ROOT, 'apps/console-web/plugins/build-orchestrator/notify.json'), 'utf8')).types;
  const t = types.find((x) => x.match?.source === W.ALERT_SOURCE && x.match?.keyPrefix === W.KEY_PREFIX);
  assert.ok(t, 'a type matches source watchdog + key prefix watchdog:line:'); assert.equal(t.push, true);
});

test('the every-minute pass (layer 2) reports all 6 in one pass, counts the builds it scanned, alerts once and frees the place', { skip: !existsSync(join(ROOT, 'deploy/watchdog/layer2.mjs')) }, async () => {
  const L2 = await import('../../../../deploy/watchdog/layer2.mjs');
  const d = mkdtempSync(join(tmpdir(), 'axf-wd-line-'));
  const store = join(d, 'store.json'); const log = join(d, 'alerts.jsonl');
  writeFileSync(store, JSON.stringify(jam()));
  const env = { ...process.env, AXF_WATCHDOG2_DIR: join(d, 'wd'), AXF_WATCHDOG2_STORE: store, AXF_WATCHDOG2_PROBES: '{}', AXF_WATCHDOG2_ACCOUNTS: '[]', AXF_WATCHDOG2_SWITCHES: '[]', AXF_WATCHDOG2_DRY_EXEC: '1', AXF_WATCHDOG_NOTIFY_LOG: log, AXF_PIPELINE_CONSOLE: 'off' };
  const sent = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((a) => String(a.key).startsWith(W.KEY_PREFIX));

  // before the fix this pass said "0 issue(s), 0 action(s)": the dry scan shows the same six without changing anything
  const dry = await L2.scan({ env, now: NOW, withLine: true });
  assert.equal(dry.line.issues.length, 6); assert.equal(sent().length, 0);

  const r = await L2.run({ env, now: NOW });
  assert.equal(r.scanned, 9);
  assert.deepEqual(kinds(r.issues.filter((i) => W.KINDS.includes(i.kind))), ['holder-failed:B-0007', ...WAITS.map((_, i) => `waiting-blocked:B-001${i}`)].sort());
  assert.equal(sent().length, 6, 'six alerts, one per build and kind');
  assert.ok(r.actions.some((a) => a.action === 'step-aside' && a.build === 'B-0007'));
  const after = JSON.parse(readFileSync(store, 'utf8'));
  assert.equal(P2.isAside(after.builds.find((b) => b.id === 'B-0007')), true);
  assert.equal(P2.activeBuild(after.builds).active, null, 'the failed build no longer holds the place');
  const hb = JSON.parse(readFileSync(join(d, 'wd', 'heartbeat.json'), 'utf8'));
  assert.equal(hb.scanned, 9); assert.equal(hb.line, 6); assert.ok(hb.issues >= 6);

  // the next minute: the place is free, so the five are the pass's own stuck builds now (moved by its nudge); the
  // line alerts are over and resolved, and nothing alerts twice
  const r2 = await L2.run({ env, now: NOW + 60000 });
  assert.equal(r2.scanned, 9);
  assert.equal(r2.issues.filter((i) => i.kind === 'build-stuck' && i.status === 'split').length, 5);
  assert.equal(r2.actions.filter((a) => a.action === 'nudge').length, 5, 'the five are moved (the transition is re-run)');
  assert.equal(sent().length, 6);
  const lines = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.filter((l) => Array.isArray(l.resolve)).pop().resolve.length, 6);
});
