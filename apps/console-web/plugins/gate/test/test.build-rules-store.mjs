#!/usr/bin/env node
/**
 * The build rules store through data-store@1 (build-rules-store.mjs, framework/spec/BUILD-RULES.md → Store): the store
 * file maps to the key plugins/gate/build-rules/store.json, and the same `axf gate build-rules …` calls work in every
 * mode of that key: local (the file), shadow (the file, mirrored), cutover (axf-data only, no file written).
 * axf-data is a stand-in (test/fake-data-call.mjs); every folder is a temp folder.
 *   node apps/console-web/plugins/gate/test/test.build-rules-store.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, '..');
const TMP = mkdtempSync(join(tmpdir(), 'axf-build-rules-store-test-'));
const PROJECTS = join(TMP, 'projects');
const STORE = join(PROJECTS, 'amberx-axf/_data/build-rules');
const MODE = join(TMP, 'console/data-store/mode.json');
const REMOTE = join(TMP, 'axf-data.json');
Object.assign(process.env, {
  AXHUB_PROJECTS_DIR: PROJECTS, AXF_STATE: join(TMP, 'console/state.json'), AXF_BUILD_RULES_DIR: STORE, AXF_GATE_DIR: join(TMP, 'gate'),
  AXF_DATA_URL: 'off', AXF_DATA_CALL_SYNC: join(HERE, 'fake-data-call.mjs'), FAKE_AXF_DATA: REMOTE, AXF_GATE_LANDER_DIR: join(TMP, 'lander'), AXF_GATE_LANDER_CLI: '',
});
delete process.env.AXF_ROOT; delete process.env.AXF_PLUGINS_DATA_DIR; delete process.env.AXF_DATA_STORE_DIR; delete process.env.FAKE_AXF_DATA_DOWN;
mkdirSync(join(TMP, 'lander'), { recursive: true });

const BR = await import('../../../../../framework/core/build-rules.mjs');
const files = await import('../../../../../framework/core/data-files.mjs');
const S = await import('../build-rules-store.mjs');

const KEY = 'plugins/gate/build-rules/store.json';
const FILE = join(STORE, 'store.json');
const HISTORY = join(STORE, 'history.jsonl');
const setMode = (mode, keys) => { mkdirSync(dirname(MODE), { recursive: true }); writeFileSync(MODE, JSON.stringify({ $axf: 'data-store-mode@1', mode: 'local', namespaces: { 'plugins/gate': { mode, ...(keys ? { keys } : {}) } } })); };
const remote = () => (existsSync(REMOTE) ? JSON.parse(readFileSync(REMOTE, 'utf8')) : { keys: {}, calls: [] });
const reset = () => { for (const p of [PROJECTS, join(TMP, 'console'), join(TMP, 'gate'), REMOTE]) rmSync(p, { recursive: true, force: true }); };
const node = (args, env = {}) => spawnSync(process.execPath, [join(PLUGIN, 'gate.mjs'), ...args, '--json'], { encoding: 'utf8', env: { ...process.env, ...env } });
const cli = (args, env) => { const r = node(args, env); try { return JSON.parse(r.stdout); } catch { throw new Error(`axf gate ${args.join(' ')}: ${r.stdout}${r.stderr}`); } };
const onDisk = () => JSON.parse(readFileSync(FILE, 'utf8'));

let n = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t('the store file maps to its key; history and runs stay files; any other folder stays local', () => {
  assert.equal(S.STORE_KEY, KEY); assert.equal(S.NAMESPACE, 'plugins/gate'); assert.equal(S.TABLE, 'build_rules');
  assert.equal(S.storePath(), FILE);
  assert.equal(files.keyFor(FILE), KEY);
  assert.equal(files.keyFor(HISTORY), null);
  assert.equal(files.keyFor(join(STORE, 'runs.jsonl')), null);
  assert.equal(files.keyFor(join(STORE, 'store.lock')), null);
  assert.equal(files.keyFor(join(TMP, 'elsewhere/store.json')), null);
  assert.equal(files.nsIdOf(KEY), S.NAMESPACE, 'the migration unit data-migrate and data-mode take');
  assert.equal(files.kindOfKey(KEY), 'record');
});

t('local: the file only, nothing sent', () => {
  reset(); setMode('local');
  assert.equal(cli(['build-rules', 'get', 'home-card']).rule.id, 'home-card', 'the seed answers before the first write');
  const off = cli(['build-rules', 'off', 'home-card', '--by', 'test']);
  assert.equal(off.rule.enabled, false);
  assert.equal(onDisk().rules.find((r) => r.id === 'home-card').enabled, false);
  assert.equal(readFileSync(HISTORY, 'utf8').trim().split('\n').length, 2, 'the seed line and the toggle');
  assert.deepEqual(remote().keys, {});
  assert.equal(remote().calls.length, 0, 'a local key never calls axf-data');
  const s = S.status();
  assert.deepEqual([s.$axf, s.mapped, s.key, s.mode, s.source, s.remote.present, s.ok], [S.STATUS_FRAME, true, KEY, 'local', 'live', false, false]);
  assert.match(s.next, /build-rules-store\.mjs copy/);
});

t('shadow: the file first, the same document mirrored; a mirror that fails is drift, never an error', () => {
  reset(); setMode('shadow');
  cli(['build-rules', 'off', 'home-card', '--by', 'test']);
  const rec = remote().keys[KEY];
  assert.ok(rec, 'the write reached axf-data');
  assert.ok(S.sameStore(rec.data, onDisk()), 'the mirror is the document on disk');
  assert.equal(rec.data.$axf, BR.STORE_FRAME);
  assert.ok(rec.data.rules.length > 50 && rec.data.rules.every((r) => r.id), 'every rule is one list item (one build_rules row), keyed by id');
  const s = S.status();
  assert.deepEqual([s.mode, s.remote.reachable, s.remote.present, s.remote.same, s.remote.rules, s.ok], ['shadow', true, true, true, onDisk().rules.length, true]);
  assert.match(s.next, /data-mode\.mjs cutover plugins\/gate/);
  // axf-data down: the edit still lands on the file and the editor answers
  const on = cli(['build-rules', 'on', 'home-card', '--by', 'test'], { FAKE_AXF_DATA_DOWN: '1' });
  assert.equal(on.rule.enabled, true);
  assert.equal(onDisk().rules.find((r) => r.id === 'home-card').enabled, true);
  const drift = readFileSync(join(TMP, 'console/data-store/drift/plugins__gate.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(drift.some((d) => d.key === KEY), 'the failed mirror is a drift line');
  const behind = S.status();
  assert.equal(behind.remote.same, false); assert.equal(behind.ok, false, 'status says the copy is behind');
  // the next write heals it
  cli(['build-rules', 'edit', 'home-card', 'note', 'healed', '--by', 'test']);
  assert.equal(S.status().remote.same, true);
});

t('cutover: axf-data only; get, list, edit, add, delete and history keep working and no store file is written', () => {
  reset(); setMode('shadow');
  cli(['build-rules', 'off', 'home-card', '--by', 'test']);
  const before = readFileSync(FILE, 'utf8');
  setMode('cutover');
  const edit = cli(['build-rules', 'edit', 'home-card', 'note', 'from postgres', '--by', 'test']);
  assert.equal(edit.rule.note, 'from postgres');
  assert.equal(readFileSync(FILE, 'utf8'), before, 'the local file is no longer written');
  assert.equal(remote().keys[KEY].data.rules.find((r) => r.id === 'home-card').note, 'from postgres');
  const got = cli(['build-rules', 'get', 'home-card']);
  assert.equal(got.rule.note, 'from postgres', 'get reads axf-data');
  assert.equal(got.rule.enabled, false);
  assert.deepEqual(got.history.map((h) => h.action), ['edit', 'toggle'], 'history, newest first');
  const add = cli(['build-rules', 'add', 'pg-rule', '--title', 'T', '--text', 'Do T', '--doer', 'session', '--kind', 'judgement', '--phase', 'dispatch', '--by', 'test']);
  assert.equal(add.rule.id, 'pg-rule');
  const list = cli(['build-rules', 'list', '--q', 'pg-rule']);
  assert.deepEqual(list.rules.map((r) => r.id), ['pg-rule']); assert.equal(list.source, 'live');
  assert.equal(list.counts.total, remote().keys[KEY].data.rules.length);
  const ask = cli(['build-rules', 'delete', 'pg-rule']);
  assert.equal(ask.code, 'confirmation_required');
  const gone = cli(['build-rules', 'delete', 'pg-rule', '--confirm', ask.confirm, '--by', 'test']);
  assert.equal(gone.removed, 'pg-rule');
  assert.ok(!remote().keys[KEY].data.rules.some((r) => r.id === 'pg-rule'));
  assert.equal(BR.load().store.rules.find((r) => r.id === 'home-card').note, 'from postgres', 'the engine (dispatcher, gate) reads the same rows');
  const s = S.status();
  assert.deepEqual([s.mode, s.ok], ['cutover', true]);
});

t('cutover with axf-data down: reads fall back to the local read-only copy, writes are refused', () => {
  reset(); setMode('shadow');
  cli(['build-rules', 'off', 'home-card', '--by', 'test']);
  setMode('cutover');
  const got = cli(['build-rules', 'get', 'home-card'], { FAKE_AXF_DATA_DOWN: '1' });
  assert.equal(got.rule.enabled, false, 'the last local copy answers');
  const r = node(['build-rules', 'on', 'home-card', '--by', 'test'], { FAKE_AXF_DATA_DOWN: '1' });
  assert.notEqual(r.status, 0, 'a write that cannot reach axf-data fails');
  assert.equal(onDisk().rules.find((x) => x.id === 'home-card').enabled, false, 'and never forks the local copy');
});

t('a store folder off the path map stays a plain file in every mode', () => {
  reset(); setMode('cutover');
  const dir = join(TMP, 'elsewhere');
  const r = BR.commit({ action: 'toggle', id: 'home-card', enabled: false, reason: { title: 'test', description: '' } }, { dir, by: 'test' });
  assert.equal(r.store.rules.find((x) => x.id === 'home-card').enabled, false);
  assert.ok(existsSync(join(dir, 'store.json')));
  assert.deepEqual(remote().keys, {});
  const s = S.status({ dir });
  assert.deepEqual([s.mapped, s.key, s.mode, s.remote.asked, s.ok], [false, null, 'local', false, true]);
});

t('status: a refused token is named; the CLI prints the same record', () => {
  reset(); setMode('shadow');
  cli(['build-rules', 'off', 'home-card', '--by', 'test']);
  const refused = S.status({ call: () => { throw Object.assign(new Error('svc:x has no read grant'), { code: 'forbidden' }); } });
  assert.deepEqual([refused.remote.forbidden, refused.remote.reachable, refused.ok], [true, false, false]);
  assert.match(refused.next, /no grant/);
  const r = spawnSync(process.execPath, [join(PLUGIN, 'build-rules-store.mjs'), 'status', '--json'], { encoding: 'utf8', env: process.env });
  assert.equal(r.status, 0, r.stderr);
  const viaCli = JSON.parse(r.stdout);
  assert.deepEqual({ ...viaCli, remote: undefined }, { ...JSON.parse(JSON.stringify(S.status())), remote: undefined });
  assert.equal(spawnSync(process.execPath, [join(PLUGIN, 'build-rules-store.mjs'), 'nope'], { encoding: 'utf8' }).status, 2);
  assert.throws(() => S.migrate('cutover'), /not plan, apply or verify/, 'a mode change is never made here');
});

t('data-migrate sees the store as one key of plugins/gate (the dry run writes nothing)', () => {
  reset(); setMode('local');
  cli(['build-rules', 'off', 'home-card', '--by', 'test']);
  const r = S.migrate('plan', { args: ['--json'], stdio: 'pipe' });
  assert.equal(r.code, 0, r.stderr);
  const plan = JSON.parse(r.stdout);
  const ns = plan.namespaces.find((x) => x.ns === S.NAMESPACE);
  assert.deepEqual([plan.dryRun, plan.ok, ns.keys, ns.kinds, ns.errors], [true, true, 1, { record: 1 }, []], 'one record: the store document');
  assert.deepEqual(plan.unmappedSample, ['projects:amberx-axf/_data/build-rules/history.jsonl'], 'history stays a local file');
  assert.deepEqual(remote().keys, {}, 'nothing copied by a dry run');
});

try {
  for (const [name, fn] of tests) { try { await fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`✓ gate build rules store — ${n} checks`);
