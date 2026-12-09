// node --test deploy/lander/test/hooks.test.mjs — hooks@1: every file in deploy/lander/hooks/*.mjs that exports
// { id, stage: 'pre-land' | 'post-merge' | 'tick', run(ctx) } runs at its stage; a `hold` answer holds the build with
// the reason; a missing or empty folder changes nothing.
// The loader against scratch folders; the stages through the lander's own tick (real git, a fake GitHub, a memory store).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repo, github, clock, onMain, base, one, byId, build } from './helpers.mjs';

const { tick, loadHooks, runHooks, hookHoldOf, HOOK_STAGES, HOOKS_DIR } = await import('../run.mjs');
const { memoryStore } = await import('../store.mjs');
const G = await import('../git.mjs');

const scratch = [];
process.on('exit', () => { for (const d of scratch) { try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } } });
/** A scratch hooks folder holding `files` ({ name: source }). */
function folder(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lander-hooks-')); scratch.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}
const hook = (id, stage, body = 'return null;') => `export const id = ${JSON.stringify(id)};\nexport const stage = ${JSON.stringify(stage)};\nexport async function run(ctx) { ${body} }\n`;

// ------------------------------------------------------------------ the loader

test('the stages are pre-land, post-merge and tick', () => {
  assert.deepEqual([...HOOK_STAGES], ['pre-land', 'post-merge', 'tick']);
});

test('a missing folder, an empty folder and a folder with no .mjs file are no hooks', async () => {
  const said = [];
  assert.deepEqual(await loadHooks({ dir: join(tmpdir(), 'lander-hooks-not-there-xyz'), log: (t) => said.push(t) }), []);
  assert.deepEqual(await loadHooks({ dir: folder(), log: (t) => said.push(t) }), []);
  assert.deepEqual(await loadHooks({ dir: folder({ 'README.md': '# hooks\n', 'notes.txt': 'x', 'hook.js': 'export const id = 1;' }), log: (t) => said.push(t) }), []);
  assert.deepEqual(said, [], 'nothing to say about it either');
});

test('the folder in the repo ships with its README and loads cleanly', async () => {
  assert.ok(existsSync(join(HOOKS_DIR, 'README.md')), 'deploy/lander/hooks/README.md is there');
  const said = [];
  const hooks = await loadHooks({ log: (t) => said.push(t) });
  assert.deepEqual(said, [], 'every hook file in the folder is a valid hook');
  assert.equal(hooks.length, readdirSync(HOOKS_DIR).filter((n) => /\.mjs$/.test(n) && !/\.test\.mjs$/.test(n)).length);
  for (const h of hooks) { assert.ok(h.id); assert.ok(HOOK_STAGES.includes(h.stage)); assert.equal(typeof h.run, 'function'); }
});

test('every *.mjs file that exports { id, stage, run } is loaded, in name order; named exports or a default export', async () => {
  const dir = folder({
    '20-second.mjs': hook('second', 'tick'),
    '10-first.mjs': hook('first', 'pre-land', 'return { hold: true, reason: "not yet" };'),
    '30-third.mjs': 'export default { id: "third", stage: "post-merge", run: () => "ok" };\n',
    'skipped.test.mjs': hook('a-test', 'tick'),
    'README.md': '# not a hook\n',
  });
  const hooks = await loadHooks({ dir });
  assert.deepEqual(hooks.map((h) => [h.id, h.stage, h.file]), [['first', 'pre-land', '10-first.mjs'], ['second', 'tick', '20-second.mjs'], ['third', 'post-merge', '30-third.mjs']]);
  assert.deepEqual(await hooks[0].run({}), { hold: true, reason: 'not yet' });
  assert.equal(hooks[2].run({}), 'ok');
});

test('a file that is not a hook is said and left out; the others still load', async () => {
  const dir = folder({
    'a-broken.mjs': 'export const id = "broken"; this is not javascript',
    'b-no-id.mjs': 'export const stage = "tick"; export const run = () => null;',
    'c-bad-stage.mjs': hook('bad-stage', 'after-lunch'),
    'd-no-run.mjs': 'export const id = "no-run"; export const stage = "tick";',
    'e-good.mjs': hook('good', 'tick'),
    'f-same-id.mjs': hook('good', 'pre-land'),
    'g-throws.mjs': 'throw new Error("boom at import");',
  });
  const said = [];
  const hooks = await loadHooks({ dir, log: (t) => said.push(t) });
  assert.deepEqual(hooks.map((h) => h.id), ['good']);
  assert.equal(hooks[0].stage, 'tick', 'the first file keeps the id');
  assert.equal(said.length, 6, said.join(' | '));
  assert.match(said[0], /^hook a-broken\.mjs: left out \(it did not load: /);
  assert.match(said[1], /^hook b-no-id\.mjs: left out \(it exports no id\)/);
  assert.match(said[2], /^hook c-bad-stage\.mjs: left out \(stage "after-lunch" is not one of pre-land, post-merge, tick\)/);
  assert.match(said[3], /^hook d-no-run\.mjs: left out \(stage "tick"|^hook d-no-run\.mjs: left out \(it exports no run function\)/);
  assert.match(said[4], /^hook f-same-id\.mjs: left out \(the id good is taken by e-good\.mjs\)/);
  assert.match(said[5], /^hook g-throws\.mjs: left out \(it did not load: boom at import\)/);
});

// ------------------------------------------------------------------ running a stage

test('what counts as a hold: "hold", { hold: true }, { hold: "why" }, { result: "hold" }; anything else is not', () => {
  assert.deepEqual(hookHoldOf('hold'), { reason: 'no reason given' });
  assert.deepEqual(hookHoldOf({ hold: true, reason: 'the docs are not built' }), { reason: 'the docs are not built' });
  assert.deepEqual(hookHoldOf({ hold: true, why: 'main is busy' }), { reason: 'main is busy' });
  assert.deepEqual(hookHoldOf({ hold: 'wait for the backup' }), { reason: 'wait for the backup' });
  assert.deepEqual(hookHoldOf({ result: 'hold', reason: 'r' }), { reason: 'r' });
  assert.deepEqual(hookHoldOf({ hold: true }), { reason: 'no reason given' });
  for (const v of [undefined, null, true, false, 0, '', 'ok', 'held?', {}, { hold: false, reason: 'x' }, { hold: '' }, { ok: true }, []]) assert.equal(hookHoldOf(v), null, JSON.stringify(v));
});

test('runHooks runs only the hooks of the stage, in order, and the first hold ends it', async () => {
  const ran = [];
  const hooks = [
    { id: 'a', stage: 'pre-land', run: (ctx) => { ran.push(['a', ctx.stage, ctx.hook, ctx.pr]); } },
    { id: 'other-stage', stage: 'tick', run: () => { ran.push(['other-stage']); return 'hold'; } },
    { id: 'b', stage: 'pre-land', run: async () => { ran.push(['b']); return { hold: true, reason: 'b says wait' }; } },
    { id: 'c', stage: 'pre-land', run: () => { ran.push(['c']); } },
  ];
  const r = await runHooks(hooks, 'pre-land', { pr: 7 });
  assert.deepEqual(r.hold, { id: 'b', reason: 'b says wait' });
  assert.deepEqual(ran, [['a', 'pre-land', 'a', 7], ['b']], 'c is not asked once b holds; the tick hook is not run at pre-land');
  assert.deepEqual(r.ran, [{ id: 'a', ok: true, hold: false, error: '' }, { id: 'b', ok: true, hold: true, error: '' }]);
  assert.deepEqual(await runHooks([], 'tick', {}), { hold: null, ran: [] });
  assert.deepEqual(await runHooks(undefined, 'tick', {}), { hold: null, ran: [] });
});

test('a hook that throws, or never answers, is said and holds nothing; the hooks after it still run', async () => {
  const said = [];
  const hooks = [
    { id: 'throws', stage: 'tick', run: () => { throw new Error('kaput'); } },
    { id: 'hangs', stage: 'tick', run: () => new Promise(() => {}) },
    { id: 'fine', stage: 'tick', run: () => ({ ok: true }) },
  ];
  const r = await runHooks(hooks, 'tick', {}, { log: (t) => said.push(t), timeoutMs: 40 });
  assert.equal(r.hold, null);
  assert.deepEqual(r.ran.map((x) => [x.id, x.ok]), [['throws', false], ['hangs', false], ['fine', true]]);
  assert.equal(r.ran[0].error, 'kaput'); assert.match(r.ran[1].error, /^no answer after/);
  assert.deepEqual(said, ['hook throws (tick) failed: kaput; it holds nothing', `hook hangs (tick) failed: ${r.ran[1].error}; it holds nothing`]);
});

test('a hook gets a copy of the context: what it changes there changes nothing for the next hook', async () => {
  const ctx = { build: { id: 'b' } };
  let seen = '';
  await runHooks([{ id: 'a', stage: 'tick', run: (c) => { c.extra = 1; } }, { id: 'b', stage: 'tick', run: (c) => { seen = JSON.stringify(Object.keys(c).sort()); } }], 'tick', ctx);
  assert.equal(seen, JSON.stringify(['build', 'hook', 'stage']));
  assert.deepEqual(ctx, { build: { id: 'b' } });
});

// ------------------------------------------------------------------ the stages in the lander's tick

const world = (hooks, more = {}) => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const gh = github(r); const now = clock();
  const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  return { r, gh, now, store, opts: base(r, gh, store, now, { ...(hooks === undefined ? {} : { hooks }), ...more }) };
};

test('no hooks folder, an empty folder, or no hooks handed over: the build lands as it always did, and nothing is written for hooks', async () => {
  for (const more of [{}, { hooksDir: join(tmpdir(), 'lander-hooks-not-there-xyz') }, { hooksDir: folder() }, { hooksDir: folder({ 'README.md': '# hooks\n' }) }, { hooks: [] }]) {
    const w = world(undefined, more);
    const out = await tick(w.opts);
    assert.equal(byId(w.store, 'b').status, 'landed', JSON.stringify(Object.keys(more)));
    assert.equal(out.hook, undefined); assert.ok(onMain(w.r, 'a.txt'));
    assert.ok(!existsSync(join(w.r.s.dataDir, 'hooks.json')), 'no hook, no hook notes');
    assert.ok(!byId(w.store, 'b').notes.some((n) => /hook/.test(n.text)));
  }
});

test('the lander\'s answer is the same with and without the hook seam when no hook is there', async () => {
  const a = world(undefined); const b = world([]);
  const strip = (o) => ({ ...o, actions: o.actions.map((t) => t.replace(/[0-9a-f]{9,40}/g, '<sha>')) });
  assert.deepEqual(strip(await tick(a.opts)), strip(await tick(b.opts)));
  assert.deepEqual(byId(a.store, 'b').statusLog.map((l) => l.status), byId(b.store, 'b').statusLog.map((l) => l.status));
});

test('pre-land: a hold keeps the green PR unmerged, with the hook\'s reason on the build once; it lands on the first tick after the hook lets go', async () => {
  let holding = true; const seen = [];
  const hooks = [{ id: 'freeze', stage: 'pre-land', run: (ctx) => { seen.push(ctx); return holding ? { hold: true, reason: 'deploy freeze until Monday.' } : { ok: true }; } }];
  const w = world(hooks);
  let out = await tick(w.opts);
  let b = byId(w.store, 'b');
  assert.equal(b.status, 'merging-main', 'CI is green and the rules pass: it stands right before the merge');
  assert.ok(!onMain(w.r, 'a.txt'), 'nothing merged'); assert.ok(!w.gh.calls.some((c) => /^PUT .*\/merge$/.test(c)));
  assert.deepEqual(out.hook, { build: 'b', id: 'freeze', stage: 'pre-land', reason: 'deploy freeze until Monday.' });
  assert.equal(out.waiting, 'held by hook freeze (pre-land): deploy freeze until Monday.');
  assert.equal(b.failure ?? null, null, 'a hold is not a failure'); assert.equal(b.landing?.attempt ?? 0, 0);
  assert.ok(b.notes.some((n) => n.text === 'Lander: held by hook freeze (pre-land, PR #1): deploy freeze until Monday. The build keeps its place; the hook is asked again every tick.'));
  // the hook saw the build, the PR, its branch and the head CI went green on, and where the lander works
  const ctx = seen[0];
  assert.equal(ctx.stage, 'pre-land'); assert.equal(ctx.hook, 'freeze'); assert.equal(ctx.build.id, 'b'); assert.equal(ctx.pr, 1); assert.equal(ctx.branch, 'lander/b');
  assert.equal(ctx.head, b.landing.green.head); assert.equal(ctx.base, 'main'); assert.equal(ctx.remote, 'origin'); assert.equal(ctx.repo, w.r.work); assert.equal(ctx.at, out.at);
  // tick after tick: still held, asked every time, noted once
  for (let i = 0; i < 3; i++) { w.now.add(1); out = await tick(w.opts); assert.equal(out.hook.id, 'freeze'); }
  b = byId(w.store, 'b');
  assert.equal(seen.length, 4); assert.equal(b.status, 'merging-main');
  assert.equal(b.notes.filter((n) => /held by hook freeze/.test(n.text)).length, 1, 'the hold is noted once, not every tick');
  assert.equal(G.readJson(join(w.r.s.dataDir, 'hooks.json'), {}).b.hold.id, 'freeze');
  // the hook lets go
  holding = false; w.now.add(1);
  out = await tick(w.opts);
  b = byId(w.store, 'b');
  assert.equal(b.status, 'landed'); assert.ok(onMain(w.r, 'a.txt')); assert.equal(out.hook, undefined);
  assert.ok(b.notes.some((n) => n.text === 'Lander: hook freeze (pre-land) no longer holds the build.'));
  assert.equal(G.readJson(join(w.r.s.dataDir, 'hooks.json'), {}).b, undefined, 'landed: the lander keeps no hook notes of it');
});

test('pre-land: a new reason is a new note; a hook that throws holds nothing and the build lands', async () => {
  let reason = 'first reason';
  const w = world([{ id: 'gate', stage: 'pre-land', run: () => ({ hold: reason }) }]);
  await tick(w.opts); w.now.add(1); await tick(w.opts);
  reason = 'second reason'; w.now.add(1); await tick(w.opts);
  assert.deepEqual(byId(w.store, 'b').notes.filter((n) => /held by hook gate/.test(n.text)).map((n) => /: (\w+ reason) The build/.exec(n.text)?.[1]), ['first reason', 'second reason']);
  const t = world([{ id: 'broken', stage: 'pre-land', run: () => { throw new Error('cannot reach the thing'); } }]);
  const out = await tick(t.opts);
  assert.equal(byId(t.store, 'b').status, 'landed', 'a broken hook never stops the line');
  assert.ok(out.actions.includes('hook broken (pre-land) failed (cannot reach the thing): it holds nothing'));
});

test('post-merge: the hook hears of the merge once it is on main; a hold keeps the build from landed until it lets go, and a merge let through is not asked about again', async () => {
  let holding = true; const seen = [];
  const hooks = [{ id: 'after', stage: 'post-merge', run: (ctx) => { seen.push(ctx); return holding ? { hold: true, reason: 'the host has not pulled it yet.' } : null; } }];
  const w = world(hooks);
  let out = await tick(w.opts);
  let b = byId(w.store, 'b');
  assert.ok(onMain(w.r, 'a.txt'), 'the merge is on main: a post-merge hook cannot undo it');
  assert.notEqual(b.status, 'landed', 'and the build is not called landed while the hook holds it'); assert.equal(b.status, 'merging-main');
  assert.deepEqual(out.hook, { build: 'b', id: 'after', stage: 'post-merge', reason: 'the host has not pulled it yet.' });
  assert.equal(seen[0].stage, 'post-merge'); assert.equal(seen[0].pr, 1); assert.equal(seen[0].mergeSha, b.landing.lastMerge.sha); assert.equal(seen[0].head, b.landing.lastMerge.head);
  assert.deepEqual(seen[0].build.landing.merged, [1], 'the build it is handed has the merge on its record');
  w.now.add(1); out = await tick(w.opts);
  assert.equal(byId(w.store, 'b').status, 'merging-main'); assert.equal(seen.length, 2);
  assert.equal(w.gh.calls.filter((c) => /^PUT .*\/merge$/.test(c)).length, 1, 'nothing is merged twice');
  holding = false; w.now.add(1);
  out = await tick(w.opts);
  b = byId(w.store, 'b');
  assert.equal(b.status, 'landed'); assert.equal(seen.length, 3);
  assert.ok(b.notes.some((n) => n.text === 'Lander: hook after (post-merge) no longer holds the build.'));
  w.now.add(1); await tick(w.opts);
  assert.equal(seen.length, 3, 'a landed build is not asked about again');
});

test('post-merge: a build over the size cap asks once per merged PR, before the next PR is put together', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n'.repeat(30) }, 'claude/b-s2': { 'b.txt': 'b\n'.repeat(30) } });
  const gh = github(r); const now = clock();
  const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']])], { now });
  const seen = [];
  const { normConfig } = await import('../lander-core.mjs');
  const opts = base(r, gh, store, now, { cfg: normConfig({ sizeCapLines: 50 }), hooks: [{ id: 'after', stage: 'post-merge', run: (ctx) => { seen.push([ctx.pr, ctx.mergeSha]); } }] });
  for (let i = 0; i < 6 && byId(store, 'b').status !== 'landed'; i++) { await tick(opts); now.add(1); }
  const b = byId(store, 'b');
  assert.equal(b.status, 'landed'); assert.deepEqual(b.landing.merged, [1, 2]);
  assert.deepEqual(seen.map((x) => x[0]), [1, 2], 'once for each merge'); assert.notEqual(seen[0][1], seen[1][1]);
});

test('tick: the hook runs on every tick, with or without a build to land; a hold holds the build picked for that tick', async () => {
  let holding = false; const seen = [];
  const hooks = [{ id: 'beat', stage: 'tick', run: (ctx) => { seen.push(ctx); return holding ? { hold: true, reason: 'the disk is full.' } : null; } }];
  // nothing to land: the hook still runs, and a hold has nothing to hold
  const r0 = repo({}); const now0 = clock(); const empty = memoryStore([], { now: now0 });
  holding = true;
  let out = await tick(base(r0, github(r0), empty, now0, { hooks }));
  assert.equal(out.waiting, 'nothing to land'); assert.equal(out.hook, undefined);
  assert.equal(seen.length, 1); assert.equal(seen[0].build, null); assert.deepEqual(seen[0].builds, []); assert.equal(seen[0].stage, 'tick');
  // a build waits: held before anything is done for it
  const w = world(hooks);
  out = await tick(w.opts);
  let b = byId(w.store, 'b');
  assert.equal(b.status, 'build-complete', 'nothing was worked on'); assert.equal(w.gh.prs.size, 0, 'no PR was opened');
  assert.deepEqual(out.hook, { build: 'b', id: 'beat', stage: 'tick', reason: 'the disk is full.' });
  assert.equal(out.waiting, 'held by hook beat (tick): the disk is full.'); assert.equal(out.build, 'b'); assert.equal(out.status, 'build-complete');
  assert.equal(seen.at(-1).build.id, 'b'); assert.deepEqual(seen.at(-1).builds.map((x) => x.id), ['b']);
  assert.ok(b.notes.some((n) => /^Lander: held by hook beat \(tick\): the disk is full\./.test(n.text)));
  holding = false; w.now.add(1);
  out = await tick(w.opts);
  assert.equal(byId(w.store, 'b').status, 'landed');
  assert.ok(byId(w.store, 'b').notes.some((n) => n.text === 'Lander: hook beat (tick) no longer holds the build.'));
});

test('hooks from a folder run in the tick: a file dropped into the folder holds the build, and taking it away lets it land', async () => {
  const dir = folder({ 'hold-all.mjs': hook('hold-all', 'pre-land', 'return { hold: true, reason: `no landing of ${ctx.build.id} today.` };') });
  const w = world(undefined, { hooksDir: dir });
  let out = await tick(w.opts);
  assert.deepEqual(out.hook, { build: 'b', id: 'hold-all', stage: 'pre-land', reason: 'no landing of b today.' });
  assert.equal(byId(w.store, 'b').status, 'merging-main');
  rmSync(join(dir, 'hold-all.mjs')); w.now.add(1);
  out = await tick(w.opts);
  assert.equal(byId(w.store, 'b').status, 'landed'); assert.equal(out.hook, undefined);
});

test('a dry run and a PR sync run no hook', async () => {
  let n = 0;
  const hooks = HOOK_STAGES.map((stage) => ({ id: `count-${stage}`, stage, run: () => { n++; return { hold: true, reason: 'x' }; } }));
  const w = world(hooks);
  await tick({ ...w.opts, dry: true });
  await tick({ ...w.opts, syncOnly: true });
  assert.equal(n, 0);
  mkdirSync(w.r.s.dataDir, { recursive: true });
  assert.ok(!existsSync(join(w.r.s.dataDir, 'hooks.json')));
});
