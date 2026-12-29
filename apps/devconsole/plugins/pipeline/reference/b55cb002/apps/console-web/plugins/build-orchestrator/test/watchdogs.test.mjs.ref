/**
 * The build watchdog (build-watchdogs@1): the host (watchdog.mjs: registry, one pass, the caught log, alerts, settings)
 * (the stale-status watch was removed: the expected-state watchdog parks what stands active without being allowed,
 * deploy/expected-state). No network, no store:
 *   node apps/console-web/plugins/build-orchestrator/test/watchdogs.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-watchdogs-'));
process.env.AXF_WATCHDOGS_DIR = tmp;
process.env.AXF_WATCHDOG_NOTIFY_LOG = join(tmp, 'alerts.jsonl');
process.env.AXF_WATCHDOG_CRON = 'off';

const H = await import('../watchdog.mjs');

let n = 0;
const t = async (name, fn) => { try { await fn(); n += 1; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}\n${e.stack}`); process.exitCode = 1; } };
const NOW = Date.parse('2026-11-21T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const done = [{ id: 's1', done: true, doneAt: ago(5000) }];
const build = (o) => ({ id: 'b1', title: 'Build one', status: 'landing', branch: 'claude/b1', pr: '#10', steps: done, attempts: [], notes: [], ...o });
const alerts = () => (existsSync(process.env.AXF_WATCHDOG_NOTIFY_LOG) ? readFileSync(process.env.AXF_WATCHDOG_NOTIFY_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

console.log('watchdog.mjs: the host');
const runs = { a: 0, b: 0 };
const mk = (id, extra = {}) => ({ id, label: `Watch ${id}`, what: 'a test watch', schema: { enabled: { type: 'boolean', default: true, title: 'On' }, intervalMin: { type: 'integer', min: 1, max: 60, default: 1, title: 'Every' } },
  cfg: { enabled: true, intervalMin: 1 }, settings() { return this.cfg; }, set(p) { Object.assign(this.cfg, p); return this.cfg; },
  run: ({ only }) => { runs[id] += 1; return { watching: 3, catches: [{ build: only || `${id}-build`, title: `Title ${id}`, status: 'fixing', cause: 'stuck', action: 'retry', note: 'did it' }], skipped: [], errors: [] }; }, ...extra });
const wa = mk('wa'); const wb = mk('wb', { run: () => { throw new Error('boom'); } });
runs.wa = 0; runs.wb = 0;
H.register(wa); H.register(wb);
const mine = (r) => r.ran.filter((x) => ['wa', 'wb'].includes(x.id));
await t('the registry: built-in watches plus registered ones; a bad watch is refused', () => {
  assert.deepEqual(H.watchIds(), ['sessions', 'rows', 'wa', 'wb']);
  assert.throws(() => H.register({ id: 'Bad Id', run() {} }), /needs an id/); assert.throws(() => H.register({ id: 'norun' }), /run\(\)/);
});
await t('one pass: each watch runs, a throwing watch never stops the next, catches reach the one log', async () => {
  const r = await H.pass({ only: 'wb', force: true });
  assert.equal(mine(r)[0].errors[0], 'boom');
  const r2 = await H.pass({ only: 'wa', force: true, by: 'test' });
  assert.equal(r2.catches.length, 1); assert.equal(r2.catches[0].$axf, 'watchdog-catch@1'); assert.equal(r2.catches[0].watch, 'wa');
  const log = await H.caught({ watch: 'wa' });
  assert.equal(log.length, 1); assert.equal(log[0].build, 'wa-build'); assert.ok(log[0].notified, 'the alert went out and the record says so');
  assert.equal((await H.caught({ build: 'nope' })).length, 0);
});
await t('due: a watch that just ran is not run again inside its interval; off is off; force runs anyway', async () => {
  const before = runs.wa;
  const r = await H.pass({ only: 'wa' });
  assert.equal(runs.wa, before); assert.match(r.notRun[0].why, /next run due/);
  wa.cfg.enabled = false;
  assert.match((await H.pass({ only: 'wa', now: Date.now() + 5 * 60000 })).notRun[0].why, /this watch is off/);
  await H.pass({ only: 'wa', force: true }); assert.equal(runs.wa, before + 1);
  wa.cfg.enabled = true;
});
await t('alerts: one FYI per pass, one each, none; a give-up always alerts', () => {
  const cs = [{ watch: 'wa', build: 'x', title: 'X', cause: 'c', action: 'retry', ok: true }, { watch: 'wb', build: 'y', title: 'Y', cause: 'c', action: 'requeue', ok: true }, { watch: 'wb', build: 'z', title: 'Z', cause: 'c', action: 'escalate', ok: true, gaveUp: true }];
  const batch = H.alertsFor(cs, { alerts: 'batch', at: 't' });
  assert.equal(batch.length, 2); assert.match(batch[0].title, /caught 2/); assert.equal(batch[1].severity, 'error'); assert.match(batch[1].link, /focus:watchdog\?build=z/);
  assert.equal(H.alertsFor(cs, { alerts: 'each' }).length, 3);
  assert.equal(H.alertsFor(cs, { alerts: 'off' }).length, 1, 'off still tells about a give-up');
  assert.equal(H.alertsFor(cs.map((c) => ({ ...c, notified: 't' })), { alerts: 'each' }).length, 0, 'what a watch already sent is not sent again');
  assert.equal(H.alertsFor([{ ...cs[0], ok: false }], { alerts: 'each' }).length, 0, 'a push that did not work is not announced as a fix');
});
await t('settings: one flat map over every watch; each key checked; the master switch stops every watch', async () => {
  const all = await H.allSettings();
  assert.equal(all.values.enabled, true); assert.equal(all.values['wa.intervalMin'], 1); assert.ok(!Object.keys(all.schema).some((k) => k.startsWith('stale.')), 'the stale watch is gone'); assert.ok('sessions.maxRetries' in all.values); assert.ok('rows.intervalMin' in all.values);
  await assert.rejects(() => H.setSettings({ 'wa.nope': 1 }), /no watchdog setting/);
  await assert.rejects(() => H.setSettings({ 'wa.intervalMin': 999 }), /whole number from 1 to 60/);
  await assert.rejects(() => H.setSettings({ alerts: 'loud' }), /one of batch, each, off/);
  const s = await H.setSettings({ 'wa.intervalMin': '7', alerts: 'each', enabled: 'off' }, { by: 'test' });
  assert.equal(s.values['wa.intervalMin'], 7); assert.equal(wa.cfg.intervalMin, 7); assert.equal(s.values.alerts, 'each'); assert.equal(s.values.enabled, false);
  assert.match((await H.pass({ only: 'wa', now: Date.now() + 60 * 60000 })).notRun[0].why, /the watchdog is off/);
  await H.setSettings({ enabled: true, 'wa.intervalMin': 1 });
});
await t('a requested pass runs on the next cron minute, for that watch and build, even when not due', async () => {
  const before = runs.wa;
  await H.requestPass({ by: 'console', watch: 'wa', build: 'asked-build' });
  assert.equal((await H.status()).request.build, 'asked-build');
  const r = await H.cronPass();
  assert.equal(runs.wa, before + 1); assert.equal(r.asked.by, 'console'); assert.equal(r.catches[0].build, 'asked-build');
  assert.equal((await H.status()).request, null);
});
await t('the cron file written by the deploy script (the line alone) counts as current', async () => {
  const cron = await import('../watchdog/cron.mjs');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = join(tmp, 'cron.d'); mkdirSync(dir, { recursive: true });
  const keep = { d: process.env.AXF_CRON_DIR, w: process.env.AXF_WATCHDOG_CRON };
  process.env.AXF_CRON_DIR = dir; delete process.env.AXF_WATCHDOG_CRON;
  try {
    assert.equal(cron.status().installed, false);
    writeFileSync(join(dir, cron.NAME), `${cron.render().split('\n').filter((l) => l && !l.startsWith('#')).join('\n')}\n`);
    assert.equal(cron.status().current, true, 'the schedule line alone');
    writeFileSync(join(dir, cron.NAME), '*/5 * * * * root echo old\n'); assert.equal(cron.status().current, false, 'another schedule is out of date');
    writeFileSync(join(dir, 'axf-stale-watchdog'), 'old\n');
    const r = cron.install(); assert.ok(r.installed); assert.deepEqual(r.retired, ['axf-stale-watchdog']); assert.equal(cron.status().current, true);
  } finally { if (keep.d === undefined) delete process.env.AXF_CRON_DIR; else process.env.AXF_CRON_DIR = keep.d; if (keep.w !== undefined) process.env.AXF_WATCHDOG_CRON = keep.w; }
});
await t('status: per watch on/off, last run, caught, last error; stale without a pass', async () => {
  const s = await H.status();
  const a = s.watches.find((w) => w.id === 'wa'); const b = s.watches.find((w) => w.id === 'wb');
  assert.equal(s.stale, false); assert.ok(a.lastRun && a.caught >= 2 && a.enabled); assert.equal(b.lastError, 'boom');
  assert.ok(s.caught.length >= 2); assert.equal(s.caught[0].watch, 'wa');
  assert.equal((await H.status({ now: Date.now() + 30 * 60000 })).stale, true, 'no heartbeat for half an hour while on');
  // a cron minute with nothing due still beats: alive is judged on the heartbeat, not on a watch happening to be due
  const before = (await H.status()).lastPass;
  const idle = await H.pass({ only: 'wa' });
  assert.equal(idle.ran.length, 0); const after = await H.status();
  assert.equal(after.lastPass, before, 'lastPass is the last time a watch ran'); assert.ok(after.lastTick >= before && after.stale === false);
  assert.ok(alerts().length >= 2, 'alerts were written');
});
await t('scan: every watch`s dry run in one answer; a watch without one says so', async () => {
  wa.scan = () => ({ watching: 2, items: [{ build: 'x', cause: 'stuck', action: 'retry' }] });
  const sc = await H.scan({ only: 'wa' }); assert.equal(sc.items.length, 1); assert.equal(sc.items[0].watch, 'wa');
  assert.match((await H.scan({ only: 'wb' })).watches[0].note, /no dry run/);
});

rmSync(tmp, { recursive: true, force: true });
console.log(process.exitCode ? 'watchdogs: FAILED' : `watchdogs: ${n} checks passed`);
process.exit(process.exitCode ?? 0);
