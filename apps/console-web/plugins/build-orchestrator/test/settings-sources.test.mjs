#!/usr/bin/env node
/**
 * settings-sources@1 in the pipeline: three of its settings have their one stored key elsewhere and are read aliases
 * here (sessions per account → claude-workers limits.building; launch without asking and the brief size → the Claude
 * settings), a save never stores them again, and migrateSettings() moves what a store still carries, keeping the one
 * saved last and logging it.
 *   node apps/console-web/plugins/build-orchestrator/test/settings-sources.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'axf-settings-sources-'));
const pipe = join(tmp, 'pipeline'); const workers = join(tmp, 'workers'); const claude = join(tmp, 'claude-settings.json');
for (const d of [pipe, workers]) mkdirSync(d, { recursive: true });
Object.assign(process.env, { AXF_PIPELINE_DIR: pipe, AXF_CLAUDE_WORKERS: workers, AXF_CLAUDE_SEEN: join(workers, 'seen.json'), AXF_CLAUDE_ACCOUNTS: join(tmp, 'accounts'), AXF_CLAUDE_SETTINGS_FILE: claude, AXF_SLOTS_DIR: join(tmp, 'slots'), AXF_BUILDS_LIVE: '0', AXF_BUILD_HOOKS: 'off' });
delete process.env.AXF_PIPELINE_SETTINGS;
const PL = await import('../pipeline.mjs');
const P = await import('../pipeline-core.mjs');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`  ✓ ${name}`); };
const write = (f, v, at) => { writeFileSync(f, JSON.stringify(v)); if (at) utimesSync(f, new Date(at), new Date(at)); };
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const settingsFile = join(pipe, 'settings.json'); const accountsFile = join(pipe, 'accounts.json'); const workersFile = join(workers, 'workers.json');
const log = () => readFileSync(join(pipe, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.event === 'settings-migrated');
const wipe = () => { for (const f of [settingsFile, accountsFile, workersFile, claude, join(pipe, 'log.jsonl')]) rmSync(f, { force: true }); };

t('read aliases: a store with only the old keys is still read from them', () => {
  wipe();
  write(settingsFile, { parallelPerAccount: 4, autoQueue: true, briefMaxBytes: 50000 });
  const s = PL.loadSettings();
  assert.deepEqual([s.parallelPerAccount, s.autoQueue, s.briefMaxBytes], [4, true, 50000]);
  write(settingsFile, {}); write(claude, { values: { 'builds.maxParallel': 2 } });
  assert.equal(PL.loadSettings().parallelPerAccount, 2, 'the older Claude setting is the last alias');
});

t('the one stored key wins over every copy', () => {
  wipe();
  write(settingsFile, { parallelPerAccount: 4, autoQueue: true, briefMaxBytes: 50000 });
  write(workersFile, { limits: { building: 7 } });
  write(claude, { values: { 'builds.maxParallel': 2, 'builds.launchWithoutAsking': false, 'builds.briefMaxBytes': 90000 } });
  const s = PL.loadSettings();
  assert.deepEqual([s.parallelPerAccount, s.autoQueue, s.briefMaxBytes], [7, false, 90000]);
});

t('a save never stores an alias: sessions per account goes to claude-workers, the Claude ones are refused', () => {
  wipe();
  const s = PL.saveSettings({ parallelPerAccount: 3, maxRuns: 4 });
  assert.deepEqual([s.parallelPerAccount, s.maxRuns], [3, 4]);
  assert.equal(read(workersFile).limits.building, 3);
  const file = read(settingsFile);
  for (const k of Object.keys(P.ALIAS_KEYS)) assert.ok(!(k in file), `${k} is not in the pipeline settings file`);
  assert.throws(() => PL.saveSettings({ autoQueue: true }), /builds\.launchWithoutAsking/);
  assert.throws(() => PL.saveSettings({ briefMaxBytes: 1 }), /builds\.briefMaxBytes/);
});

t('accounts: the saved claude-workers cap is the account\'s sessions at once; own.parallel is only an alias', () => {
  const settings = P.normSettings({ parallelPerAccount: 2 });
  const row = { name: 'w', role: 'worker', plan: 'max', running: [], building: 8, buildingSet: true };
  assert.equal(P.accountView(row, { parallel: 3 }, { settings }).parallel, 8);
  assert.equal(P.accountView({ ...row, buildingSet: false, building: 3 }, { parallel: 4 }, { settings }).parallel, 4, 'no saved config: the old own key');
  assert.equal(P.accountView({ ...row, buildingSet: false, building: 3 }, {}, { settings }).parallel, 2, 'no saved config, no own key: the setting');
});

t('migration: the pipeline saved last → its numbers are kept, the per-account caps follow, all logged', () => {
  wipe();
  write(workersFile, { limits: { building: 5 }, perAccount: { a: { building: 8, label: 'A' }, b: { building: 5 }, c: { label: 'C' } } }, '2026-11-19T00:00:00Z');
  write(accountsFile, { b: { parallel: 2, fable: true } }, '2026-11-20T00:00:00Z');
  write(settingsFile, { parallelPerAccount: 5, autoQueue: false, briefMaxBytes: 122880, maxRuns: 5 }, '2026-11-20T00:00:00Z');
  const lines = PL.migrateSettings();
  const w = read(workersFile);
  assert.deepEqual([w.limits.building, w.perAccount.a.building, w.perAccount.a.label, w.perAccount.b.building, w.perAccount.c.building], [5, 5, 'A', 2, undefined]);
  assert.deepEqual(read(settingsFile), { maxRuns: 5 });
  assert.deepEqual(read(accountsFile), { b: { fable: true } });
  const spa = lines.find((l) => l.group === 'builds.sessionsPerAccount');
  assert.equal(spa.kept, 'pipeline (saved last)'); assert.equal(spa.disagreed, true);
  assert.deepEqual(spa.changes.map((c) => [c.key, c.from, c.to]).sort(), [['perAccount.a.building', 8, 5], ['perAccount.b.building', 5, 2]]);
  assert.equal(lines.length, 3); assert.equal(log().length, 3);
  assert.deepEqual(PL.migrateSettings(), [], 'nothing left to move: it runs once');
  assert.equal(PL.loadSettings().parallelPerAccount, 5);
});

t('migration: claude-workers saved last → its numbers are kept, the pipeline copies are dropped', () => {
  wipe();
  write(settingsFile, { parallelPerAccount: 2 }, '2026-11-18T00:00:00Z');
  write(workersFile, { limits: { building: 6 }, perAccount: { a: { building: 8 } } }, '2026-11-19T00:00:00Z');
  const [line] = PL.migrateSettings();
  assert.equal(line.kept, 'claude-workers (saved last)'); assert.deepEqual(line.changes, []);
  assert.deepEqual([read(workersFile).limits.building, read(workersFile).perAccount.a.building], [6, 8]);
  assert.ok(!('parallelPerAccount' in read(settingsFile)));
  assert.equal(PL.loadSettings().parallelPerAccount, 6);
});

t('migration: a value only the pipeline has is moved over; a Claude copy that says something else stays readable', () => {
  wipe();
  write(settingsFile, { parallelPerAccount: 4, autoQueue: true, briefMaxBytes: 50000 });
  const lines = PL.migrateSettings();
  assert.equal(read(workersFile).limits.building, 4);
  assert.equal(lines.length, 1, 'only sessions per account moved');
  assert.deepEqual(read(settingsFile), { autoQueue: true, briefMaxBytes: 50000 });
  const s = PL.loadSettings();
  assert.deepEqual([s.parallelPerAccount, s.autoQueue, s.briefMaxBytes], [4, true, 50000]);
  write(claude, { values: { 'builds.launchWithoutAsking': false, 'builds.briefMaxBytes': 60000 } });
  const more = PL.migrateSettings();
  assert.deepEqual(more.map((l) => [l.group, l.disagreed]), [['builds.launchWithoutAsking', true], ['builds.briefMaxBytes', true]]);
  assert.deepEqual(read(settingsFile), {});
});

t('account on / off has one owner (Claude accounts): the pipeline keeps no switch, and an old one moves to the owner', () => {
  wipe();
  // nothing of the pipeline's own record switches an account off any more
  const rows = [{ name: 'w1', role: 'worker', running: [] }, { name: 'w2', role: 'saved', running: [] }];
  const v = Object.fromEntries(P.accountViews(rows, { w1: { use: false } }, { settings: P.normSettings({}) }).map((a) => [a.name, a]));
  assert.equal(v.w1.usable, true, 'a `use: false` left in the pipeline\'s record is not read');
  assert.equal(v.w2.usable, false, 'a stopped worker (the owner\'s off) is off'); assert.doesNotMatch(v.w2.why, /switched off for the pipeline/);
  // an old switch on record moves to its owner: a stopped worker, or an API account switched off
  write(accountsFile, { w1: { use: false, fable: true }, w3: { use: true }, 'hulu-api': { use: false } });
  write(workersFile, { limits: { building: 2 }, api: { 'hulu-api': { label: 'API', enabled: true } } });
  const lines = PL.migrateSettings();
  const line = lines.find((l) => l.group === 'accounts.onOff');
  assert.ok(line, 'the move is logged'); assert.deepEqual(line.dropped.use, { w1: false, w3: true, 'hulu-api': false });
  const w = read(workersFile);
  assert.ok(w.excluded.includes('w1') && !w.excluded.includes('w3'), 'the worker that was off is a stopped worker now');
  assert.equal(w.api['hulu-api'].enabled, false, 'the API account that was off is switched off at its owner');
  assert.deepEqual(read(accountsFile), { w1: { fable: true }, w3: {}, 'hulu-api': {} }, 'the pipeline\'s file keeps nothing of it');
  assert.deepEqual(PL.migrateSettings().filter((l) => l.group === 'accounts.onOff'), [], 'it runs once');
});

t('the plugin keeps no second list of a setting it does not own: watchdog keys and expected-state keys come from their owners', async () => {
  const W = await import('../../../../../framework/core/build-watchdog.mjs');
  const S = await import('../watchdog/sessions.mjs');
  assert.deepEqual([...S.SETTING_KEYS].sort(), [...new Set([...Object.keys(W.DEFAULTS), ...Object.keys(S.EXTRA_DEFAULTS)])].sort(), 'the recovery watchdog\'s keys are its two default tables');
  for (const k of Object.keys(W.DEFAULTS)) assert.ok(S.SETTING_KEYS.includes(k), `${k} of build-watchdog@1 is settable`);
  // the Expected state screen names the watchdog's settings; every name it has is one the watchdog's own file defines
  const ES = await import('../../../../../deploy/expected-state/watchdog-core.mjs');
  const web = readFileSync(new URL('../web/expectedStateApi.ts', import.meta.url), 'utf8');
  const table = /export const SETTING_TITLE = \{([^}]*)\} as const;/.exec(web)?.[1] ?? '';
  const named = [...table.matchAll(/(?:^|,)\s*([A-Za-z]+):\s*'/g)].map((m) => m[1]);
  assert.ok(named.length >= 9, `the screen names the settings (${named.join(', ')})`);
  for (const k of named) assert.ok(k in ES.DEFAULT_SETTINGS, `${k} is a setting of the expected-state watchdog`);
  assert.doesNotMatch(web, /SETTING_KEYS = \[/, 'the screen keeps no list of its own');
});

rmSync(tmp, { recursive: true, force: true });
console.log(`settings-sources (pipeline): ${n} passed`);
