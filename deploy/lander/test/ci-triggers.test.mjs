// node --test deploy/lander/test/ci-triggers.test.mjs — when CI runs (Brett, Nov 28 2026): never because a build or a
// step finished. The order is build done → wait its turn → the latest main pulled into the branch → CI once → merge,
// and the lander's pre-merge pass is the only place a run starts on a build's branch. Two halves:
//   the workflows   no workflow in .github/workflows starts from a pull request, from another run, or from a push to a
//                   build branch (claude/**, lander/**): opening a PR or pushing a step starts nothing;
//   the lander      it starts the one run itself (workflow_dispatch), at once, on the head that already has main in it,
//                   once per head. Real git, a fake GitHub, a memory store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh, repo, github, build, clock, onMain, statuses, base, one, holds, pushMain } from './helpers.mjs';

const { tick, readConfig } = await import('../run.mjs');
const { memoryStore } = await import('../store.mjs');
const L = await import('../lander-core.mjs');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const WORKFLOWS = join(ROOT, '.github', 'workflows');

/**
 * The `on:` block of a workflow file, read without a YAML library: { event: [branch patterns] } (an event with no
 * branch filter has []). Covers the three shapes GitHub takes: `on: push`, `on: [push, …]` and the mapping.
 */
export function triggersOf(text) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => /^(on|'on'|"on"):/.test(l));
  if (i < 0) return {};
  const inline = lines[i].replace(/^[^:]+:/, '').replace(/#.*$/, '').trim();
  if (inline) return Object.fromEntries(inline.replace(/[[\]]/g, '').split(',').map((x) => x.trim()).filter(Boolean).map((e) => [e, []]));
  const out = {}; let event = ''; let key = '';
  for (const raw of lines.slice(i + 1)) {
    if (/^\S/.test(raw) && !raw.startsWith('#')) break;
    const l = raw.replace(/\s+#.*$/, '');
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const indent = l.length - l.trimStart().length;
    let m;
    if (indent === 2 && (m = l.trim().match(/^([\w-]+):/))) { event = m[1]; key = ''; out[event] = []; continue; }
    if (!event) continue;
    if ((m = l.trim().match(/^([\w-]+):\s*(.*)$/)) && indent === 4) {
      key = m[1];
      if (/^branches(-ignore)?$/.test(key) && m[2]) out[event].push(...m[2].replace(/[[\]]/g, '').split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean));
      continue;
    }
    if (key === 'branches' && (m = l.trim().match(/^-\s*(.+)$/))) out[event].push(m[1].trim().replace(/^['"]|['"]$/g, ''));
  }
  return out;
}

/** A branch a build or a step is built on, or the branch the lander lands it from. */
const BUILD_BRANCHES = ['claude/b--s1', 'claude/some-build', 'lander/b', 'lander/b-2'];
/** Does a workflow branch filter (GitHub's glob: `*` stays inside one path part, `**` crosses them) match the branch? */
const matches = (pattern, branch) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')}$`).test(branch);
/** Events that fire when a PR is opened or pushed to, or when another run or check ends: never a CI trigger here. */
const BANNED = ['pull_request', 'pull_request_target', 'pull_request_review', 'workflow_run', 'check_run', 'check_suite', 'status', 'create'];

test('triggersOf reads the three shapes of `on:`', () => {
  assert.deepEqual(triggersOf('name: x\non: push\njobs:\n'), { push: [] });
  assert.deepEqual(triggersOf('on: [push, pull_request]\n'), { push: [], pull_request: [] });
  assert.deepEqual(triggersOf("on:\n  push:\n    # note\n    branches: [main, 'queue/**']\n  workflow_dispatch:\n    inputs:\n      a:\n        default: all\n\njobs:\n"), { push: ['main', 'queue/**'], workflow_dispatch: [] });
  assert.deepEqual(triggersOf('on:\n  push:\n    branches:\n      - main\n      - "claude/**"\n  pull_request:\n'), { push: ['main', 'claude/**'], pull_request: [] });
  assert.ok(matches('queue/**', 'queue/pr-12') && matches('claude/**', 'claude/b--s1') && !matches('main', 'lander/b') && !matches('fable/**', 'claude/fable'));
});

test('no workflow starts from a pull request, from another run, or from a push to a build branch', () => {
  const names = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(names.length > 0, 'the workflows are there');
  for (const name of names) {
    const on = triggersOf(readFileSync(join(WORKFLOWS, name), 'utf8'));
    assert.ok(Object.keys(on).length > 0, `${name}: its triggers were read`);
    for (const ev of BANNED) assert.ok(!(ev in on), `${name}: no \`${ev}\` trigger (a finished build or step never starts CI; the lander starts the one run before the merge)`);
    if ('push' in on) {
      assert.ok(on.push.length > 0, `${name}: a push trigger names its branches (every branch would include a build's)`);
      for (const br of BUILD_BRANCHES) assert.ok(!on.push.some((p) => matches(p, br)), `${name}: a push to ${br} starts nothing`);
    }
  }
});

test('the CI workflow the lander starts: main, the old queue branches and workflow_dispatch, nothing else', () => {
  const cfg = readConfig({ dataDir: join(ROOT, 'no-such-data-folder') });
  const on = triggersOf(readFileSync(join(WORKFLOWS, cfg.workflow), 'utf8'));
  assert.deepEqual(Object.keys(on).sort(), ['push', 'workflow_dispatch'], 'two ways in: a push to main (or a queue branch) and the lander\'s dispatch');
  assert.deepEqual(on.push, ['main', 'queue/**']);
});

test('the lander starts CI at once on a head with none: no wait for a run nothing else starts', () => {
  assert.equal(L.DEFAULTS.ciNoneKickMin, 0);
  assert.equal(readConfig({ dataDir: join(ROOT, 'no-such-data-folder') }).ciNoneKickMin, 0, 'deploy/lander/config.json agrees');
  const at = '2026-11-28T12:00:00.000Z';
  assert.equal(L.ciKickDue(at, at), true, 'due the moment the head is in running-ci');
  assert.equal(L.ciKickDue(at, at, { ciNoneKickMin: 5 }), false, 'the setting still delays it when someone sets one');
});

/** The fake GitHub, with every started run recorded: the branch it was asked on and the head that branch had then. */
function recording(r, ci) {
  const inner = github(r, ci); const started = [];
  const gh = async (method, path, body) => {
    if (method === 'POST' && /\/dispatches$/.test(path)) { sh(r.work, 'fetch', '-q', 'origin'); started.push({ ref: body?.ref, head: sh(r.work, 'rev-parse', `origin/${body?.ref}`), workflow: path.match(/workflows\/([^/]+)\//)?.[1] }); }
    return inner(method, path, body);
  };
  Object.assign(gh, { prs: inner.prs, calls: inner.calls, text: inner.text, logs: inner.logs, started });
  return gh;
}

test('a finished build: main is pulled into its branch first, then the lander starts CI once, on that head, and merges on green', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' }, 'claude/b-s2': { 'b.txt': 'b\n' } });
  const moved = pushMain(r, { 'other.txt': 'someone else landed while the build was built\n' });
  const ran = new Set(); const gh = recording(r, (h) => (ran.has(h) ? 'success' : 'none'));
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1'], ['s2', 'claude/b-s2']])], { now });
  const opts = base(r, gh, store, now);
  // the steps are pushed and the build is complete: nothing has started CI, and nothing does until the lander's pass
  assert.equal(gh.started.length, 0);
  let out = await tick(opts);
  const b = () => store.list[0];
  assert.equal(b().status, 'running-ci'); assert.match(out.waiting, /not started/);
  assert.equal(gh.started.length, 1, 'the lander started the run in the same pass, without waiting');
  const [run] = gh.started;
  assert.equal(run.workflow, 'android.yml'); assert.match(run.ref, /^lander\//);
  assert.ok(holds(r, run.head, moved), 'the head CI runs on already has the latest main in it');
  assert.deepEqual(statuses(b()).filter((x) => ['merging-pr', 'pr-pulling-main', 'running-ci'].includes(x)), ['merging-pr', 'pr-pulling-main', 'running-ci'], 'PR, then main, then CI');
  // CI takes its time: the lander waits, and never starts a second run on the same head
  now.add(1); await tick(opts); now.add(15); await tick(opts);
  assert.equal(gh.started.length, 1, 'once per head');
  ran.add(run.head); now.add(1); out = await tick(opts);
  assert.equal(b().status, 'landed'); assert.equal(b().landing.lastMerge.head, run.head, 'merged on the head CI ran on');
  assert.equal(gh.started.length, 1, 'one CI run for the whole landing');
  assert.ok(onMain(r, 'a.txt') && onMain(r, 'b.txt'));
});

test('a build with its own PR and no CI on it: main goes in first, so the one run is on the code that merges', async () => {
  const r = repo({ 'claude/own': { 'own.txt': 'own\n' } });
  const ran = new Set(); const gh = recording(r, (h) => (ran.has(h) ? 'success' : 'none'));
  await gh('POST', '/repos/o/r/pulls', { title: 'the session\'s own PR', head: 'claude/own', base: 'main', body: '' });
  const before = sh(r.work, 'rev-parse', 'origin/claude/own');
  const moved = pushMain(r, { 'other.txt': 'someone else\n' });
  const now = clock(); const store = memoryStore([one('own', 'claude/own')], { now });
  const opts = base(r, gh, store, now);
  const out = await tick(opts);
  assert.equal(store.list[0].status, 'running-ci');
  assert.equal(gh.prs.size, 1, 'still the one PR');
  assert.equal(gh.started.length, 1); assert.equal(gh.started[0].ref, 'claude/own');
  assert.notEqual(gh.started[0].head, before, 'not the head the session left');
  assert.ok(holds(r, gh.started[0].head, moved), 'main was pulled into the PR before CI started');
  assert.ok(out.actions.some((a) => /main merged into PR #1/.test(a)));
  ran.add(gh.started[0].head); now.add(1); await tick(opts);
  assert.equal(store.list[0].status, 'landed'); assert.equal(gh.started.length, 1, 'CI ran once');
});

test('a build with its own PR that CI already ran on: taken as it is, no second run', async () => {
  const r = repo({ 'claude/own': { 'own.txt': 'own\n' } });
  const gh = recording(r, () => 'success');
  await gh('POST', '/repos/o/r/pulls', { title: 'the session\'s own PR', head: 'claude/own', base: 'main', body: '' });
  const head = sh(r.work, 'rev-parse', 'origin/claude/own');
  pushMain(r, { 'other.txt': 'someone else\n' });
  const now = clock(); const store = memoryStore([one('own', 'claude/own')], { now });
  await tick(base(r, gh, store, now));
  assert.equal(store.list[0].status, 'landed'); assert.equal(store.list[0].landing.lastMerge.head, head);
  assert.equal(gh.started.length, 0, 'the run it had is the one run');
});

test('a fix pushed to the PR is a new head: the lander starts CI on it, once', async () => {
  const r = repo({ 'claude/b-s1': { 'a.txt': 'a\n' } });
  const ran = new Set(); const gh = recording(r, (h) => (ran.has(h) ? 'success' : 'none'));
  const now = clock(); const store = memoryStore([build([['s1', 'claude/b-s1']])], { now });
  const opts = base(r, gh, store, now);
  await tick(opts);
  assert.equal(gh.started.length, 1);
  const branch = gh.started[0].ref;
  // someone pushes to the PR while it waits (a fix session's commit)
  sh(r.work, 'checkout', '-q', '--detach', `origin/${branch}`); sh(r.work, 'commit', '-q', '--allow-empty', '-m', 'fix'); sh(r.work, 'push', '-q', 'origin', `HEAD:${branch}`);
  sh(r.work, 'checkout', '-q', '--detach', 'origin/main');
  now.add(1); await tick(opts); now.add(1); await tick(opts);
  assert.equal(gh.started.length, 2, 'one run per head');
  assert.notEqual(gh.started[1].head, gh.started[0].head);
  ran.add(gh.started[1].head); now.add(1); await tick(opts);
  assert.equal(store.list[0].status, 'landed'); assert.equal(store.list[0].landing.lastMerge.head, gh.started[1].head);
});
