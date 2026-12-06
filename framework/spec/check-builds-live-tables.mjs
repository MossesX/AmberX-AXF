#!/usr/bin/env node
/* axf-check@1 {"id":"builds-live-tables","command":"node framework/spec/check-builds-live-tables.mjs","applies":["framework/cli/builds-live.mjs","framework/cli/builds-store.mjs","framework/plan/builds-store-core.mjs","framework/spec/check-builds-live-tables.mjs"],"rules":[{"text":"Once the store is on axf-data's tables, the publish to main carries the live log, shipped manifests and new origins, never _claude/builds/store.json.","pattern":"framework/cli/builds-live.mjs"},{"text":"Pull and sync take nothing back from main's copy of store.json.","pattern":"framework/cli/builds-live.mjs"}],"generates":[]} */
/**
 * builds-live once the store is on axf-data's tables (Nov 29 2026): the publish to main carries the live log, shipped
 * manifests and new origins, never store.json (18.9 MB, rewritten whole for every landing), and nothing is taken back
 * from main's copy of it. Runs against a throwaway bare "origin" and one clone; axf-data is never called (its URL
 * points nowhere, so any call would fail the check).
 *
 *   node framework/spec/check-builds-live-tables.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '../plan/builds-store-core.mjs';

const T = mkdtempSync(join(tmpdir(), 'axf-live-tables-'));
const WHO = { GIT_AUTHOR_NAME: 'check', GIT_AUTHOR_EMAIL: 'check@example.com', GIT_COMMITTER_NAME: 'check', GIT_COMMITTER_EMAIL: 'check@example.com' };
const git = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...WHO } }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const STORE_REL = '_claude/builds/store.json';
const now = '2026-11-29T10:00:00.000Z';
const mk = (id, extra = {}) => core.normBuild({ id, title: `Build ${id}`, profiles: ['all'], status: 'building', steps: [1, 2].map((n) => ({ id: `s${n}`, text: `step ${n}`, model: 'Opus' })), ...extra }, { now, seed: id });

git(T, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
const seed = join(T, 'seed'); git(T, 'clone', '-q', join(T, 'remote.git'), 'seed');
const store = core.emptyStore(now); store.migratedAt = now;
for (const id of ['x', 'y']) store.builds.push(mk(id));
mkdirSync(join(seed, '_claude/builds'), { recursive: true });
const seedText = `${JSON.stringify(core.compactStore(store), null, 1)}\n`;
writeFileSync(join(seed, STORE_REL), seedText);
writeFileSync(join(seed, '_claude/THREADS.md'), '# Threads\n\n## Active\n');
git(seed, 'add', '-A'); git(seed, '-c', 'user.name=check', '-c', 'user.email=check@example.com', 'commit', '-q', '-m', 'seed'); git(seed, 'push', '-q', 'origin', 'main');
const A = join(T, 'a'); git(T, 'clone', '-q', join(T, 'remote.git'), 'a');

const modeFile = join(A, '.axf-console/data-store/mode.json');
const setMode = (mode) => { mkdirSync(join(A, '.axf-console/data-store'), { recursive: true }); writeFileSync(modeFile, JSON.stringify({ $axf: 'data-store-mode@1', mode: 'local', namespaces: { builds: { mode } } })); const t = new Date(Date.now() + Math.random() * 1e6); utimesSync(modeFile, t, t); };
Object.assign(process.env, WHO, {
  AXF_ROOT: A, AXF_STATE: join(A, '.axf-console/state.json'), AXF_BUILDS_STORE: join(A, STORE_REL), AXF_BUILDS_LIVE: '1', AXF_BUILDS_LIVE_GIT: A, AXF_BUILDS_LIVE_SYNC: '1',
  AXF_CONSOLE_ROOT: 'off', AXF_BUILD_PROFILE: 'all', AXF_BUILDS_EXPORT: '0', AXF_BUILD_HOOKS: 'off', AXF_DATA_URL: 'http://127.0.0.1:9', AXF_DATA_TOKEN: 'none',
});
const live = await import('../cli/builds-live.mjs');
const io = await import('../cli/builds-store.mjs');
const onMain = (rel) => { git(A, 'fetch', '-q', 'origin'); const r = spawnSync('git', ['show', `origin/main:${rel}`], { cwd: A, encoding: 'utf8' }); return r.status === 0 ? r.stdout : null; };
const head = () => { git(A, 'fetch', '-q', 'origin'); return git(A, 'rev-parse', 'origin/main'); };
const filesOf = (sha) => git(A, 'show', '--name-only', '--format=', sha).split('\n').filter(Boolean);
const entry = (id, before, after, rev) => ({ rev, at: new Date(Date.parse(now) + rev * 1000).toISOString(), by: 'check', action: 'step', builds: [{ id, op: before ? 'change' : 'add', rev: after.rev, before: before ? core.compactBuild(before) : null, after: core.compactBuild(after) }] });

let n = 0;
const t = (name, fn) => { try { fn(); n += 1; } catch (e) { console.error(`✗ ${name}`); throw e; } };
try {
  setMode('cutover');
  t('the store is on the tables', () => { assert.equal(io.storeMode(), 'cutover'); });

  const x0 = store.builds[0];
  const x1 = mk('x', { status: 'landed', mergedAt: now, rev: (x0.rev ?? 1) + 1, updatedAt: '2026-11-29T10:05:00.000Z', steps: [1, 2].map((k) => ({ id: `s${k}`, text: `step ${k}`, model: 'Opus', done: true })) });
  let first;
  t('a landing publishes the live log, and store.json is not in the commit', () => {
    const before = head();
    const r = live.publish([entry('x', x0, x1, 2)]);
    assert.equal(r.ok, true, r.error);
    assert.ok(r.sha && r.sha !== before, 'a commit reached main');
    first = r.sha;
    const files = filesOf(r.sha);
    assert.ok(files.includes('_claude/THREADS.md'), `the live log is in the commit (${files.join(' ')})`);
    assert.ok(!files.includes(STORE_REL), 'store.json is not rewritten');
    assert.equal(onMain(STORE_REL), seedText, 'main\'s store.json is byte for byte what it was');
    assert.match(onMain('_claude/THREADS.md'), /`x`/, 'the live log names the build');
    assert.equal(r.files[STORE_REL], undefined, 'no store text is handed on to a pull');
    assert.match(git(A, 'log', '-1', '--format=%s', r.sha), /^Builds live: .*\[skip ci\]$/);
  });
  t('a change that moves nothing real makes no commit', () => {
    const stamp = { ...x1, updatedAt: '2026-11-29T10:06:00.000Z', rev: x1.rev + 1 };
    const r = live.publish([entry('x', x1, stamp, 3)]);
    assert.equal(r.ok, true, r.error);
    assert.equal(head(), first, 'main did not move');
  });
  t('a new build with an origin: the origin reaches main\'s sidecar, the store still does not', () => {
    const z = mk('z', { origin: { said: 'Please build z', at: now, source: 'voice', by: 'check', verbatim: true } });
    const r = live.publish([entry('z', null, z, 4)]);
    assert.equal(r.ok, true, r.error);
    assert.ok(r.sha, 'a commit');
    const files = filesOf(r.sha);
    assert.ok(!files.includes(STORE_REL));
    assert.ok(files.includes('_claude/builds/origins.json'), `the origin sidecar is in the commit (${files.join(' ')})`);
    assert.match(onMain('_claude/builds/origins.json'), /build z/);
    assert.equal(onMain(STORE_REL), seedText);
  });
  t('pull and sync take nothing from main\'s store.json and never call axf-data', () => {
    assert.deepEqual(live.pullMain(), { ok: true, taken: [], skipped: 'tables' });
    assert.deepEqual(live.pullFrom({ [STORE_REL]: seedText }), { ok: true, taken: [], skipped: 'tables' });
    const s = live.syncAll({ now: true });
    assert.equal(s.ok, true, s.error); assert.deepEqual(s.pushed, []); assert.deepEqual(s.taken, []);
  });
  t('in local mode the store still goes to main as before', () => {
    setMode('local');
    writeFileSync(join(A, STORE_REL), seedText);
    const y0 = store.builds[1];
    const y1 = mk('y', { status: 'landed', mergedAt: now, rev: (y0.rev ?? 1) + 1, updatedAt: '2026-11-29T10:07:00.000Z' });
    const r = live.publish([entry('y', y0, y1, 5)]);
    assert.equal(r.ok, true, r.error);
    assert.ok(filesOf(r.sha).includes(STORE_REL), 'store.json is in the commit');
    assert.equal(JSON.parse(onMain(STORE_REL)).builds.find((b) => b.id === 'y').status, 'landed');
  });
  console.log(`builds-live on the tables: ${n} checks passed`);
} finally { rmSync(T, { recursive: true, force: true }); }
