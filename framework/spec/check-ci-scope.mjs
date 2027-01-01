// ci-scope@1 self-test (build rule ci-only-what-changed): the path → part map on sample file lists, the modes (a build's
// branch, main after a merge with the switch off and on, code with no green run), the runOnMainAfterMerge switch read,
// written and copied to GitHub (never committed), the light checks, the tests in scope (ci-checks.mjs entries by the
// paths they cover, console plugins and the plugins that need them; one pick for CI and a build's test step), and the workflow wiring (every heavy job waits on ci-scope and reads its
// part), and the changed-file list on shallow and partial clones (merge-base diff, two-dot fallback, unreadable =
// everything, nothing fetched or deepened). Run: node framework/spec/check-ci-scope.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PARTS, CODE_PARTS, GENERATED, DEVCONSOLE_REL, FLAG_KEY, FLAG_REL, FLAG_VAR, partsOf, partsFor, partsOutputs, readFlag, ciFlag, flagFile, writeFlag, flagText, setFlag, mirrorFlag, mirroredFlag, testedCandidates,
  scopeFor, sameCode, lightCommands, touchedPlugins, diffFiles, diffEnds, changedFiles,
  TEST_JOBS, PLUGINS_REL, loadChecks, pluginGraph, pluginsToTest, testScope, testOutputs, testCommands, pluginTestCommands, workflowPluginSteps, pluginStepIf,
  stepScope, stepFiles, testRun, STEP_TIMEOUT_S,
} from '../cli/ci-scope.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = join(ROOT, 'framework/cli/ci-scope.mjs');
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log(`ok ${name}`); };
const on = (s) => [...PARTS, 'molly', 'walkthrough'].filter((k) => s[k]);
const tmp = mkdtempSync(join(tmpdir(), 'axf-ci-scope-'));

// ------------------------------------------------------------------ sample file lists → parts

await t('Kotlin only → the Android jobs, nothing web', () => {
  assert.deepEqual(on(partsFor(['apps/voicevault/app/src/main/java/x/Notes.kt'])), ['android']);
  assert.deepEqual(on(partsFor(['framework/android/axf-kernel/src/main/kotlin/K.kt', 'framework/android/build.gradle.kts'])), ['android']);
  assert.deepEqual(on(partsFor(['apps/console-droid/app/build.gradle', 'apps/phone-connect/gradle.properties'])), ['android']);
});
await t('console TSX only → the web jobs, no Gradle, no other app build', () => {
  const s = partsFor(['apps/console-web/plugins/example/web/Panel.tsx', 'apps/console-web/src/App.tsx']);
  assert.deepEqual(on(s), ['web', 'console']);
  assert.equal(s.android, false); assert.equal(s.molly, false); assert.equal(s.walkthrough, false);
});
await t('each web app builds only on its own folder', () => {
  assert.deepEqual(on(partsFor(['apps/molly/src/App.tsx'])), ['web', 'molly']);
  assert.deepEqual(on(partsFor(['apps/walkthrough-studio/src/x.ts'])), ['web', 'walkthrough']);
});
await t('server Python only → the console job for its API tests, no web build of the other apps, no Gradle', () => {
  assert.deepEqual(on(partsFor(['apps/console-web/plugins/example/server/routes.py', 'apps/console-web/server/app.py', 'apps/console-web/plugins/example/test.py'])), ['console', 'server']);
  assert.deepEqual(on(partsFor(['framework/python/axf_server/wall.py'])), ['server', 'framework']);
});
await t('_claude and docs only → no heavy job (docs-only)', () => {
  for (const files of [['_claude/builds/store.json', '_claude/THREADS.md'], ['README.md', 'CLAUDE.md'], ['_claude/builds/reports/x.md', 'docs/guide.md', '.gitignore']]) {
    const s = partsFor(files);
    assert.deepEqual(on(s), ['docs-only'], files.join());
    for (const k of CODE_PARTS) assert.equal(s[k], false, `${k} for ${files.join()}`);
  }
  assert.equal(partsFor([]).files, 0); assert.equal(partsFor([])['docs-only'], false);   // an empty change is not "docs"
  assert.deepEqual(on(partsFor(['_claude/x.md', 'apps/console-web/src/x.ts'])), ['web', 'console']);   // one code file ends docs-only
});
await t('a schema change, the shared framework, fixtures, CI itself and unknown paths → everything', () => {
  for (const f of ['framework/schemas/asset-types.json', 'framework/core/engines/x.ts', 'framework/react/x.tsx', 'framework/ui/axf.css', 'framework/spec/fixtures/a.json', '.github/workflows/android.yml', 'something/new.txt', 'apps/new-app/x.ts']) {
    assert.equal(partsOf(f), 'all', f);
    assert.deepEqual(on(partsFor([f])), [...CODE_PARTS, 'molly', 'walkthrough'], f);
  }
});
await t('framework tools, deploy scripts and services → the sweep and the console job, no Gradle; Kotlin and Gradle are Android wherever they live', () => {
  assert.deepEqual(on(partsFor(['framework/cli/ci-scope.mjs', 'framework/spec/check-ci-scope.mjs'])), ['console', 'framework']);
  assert.deepEqual(on(partsFor(['deploy/claude-headless.sh', 'services/axf-data/store.py'])), ['console', 'framework']);
  assert.deepEqual(on(partsFor(['apps/demo/src/App.tsx', './tracker.json'])), ['framework']);
  assert.deepEqual(on(partsFor(['framework/templates/android-compose/app/build.gradle.kts'])), ['android', 'console', 'framework']);
  assert.deepEqual(on(partsFor(['framework/boilerplates/x/Screen.kt'])), ['android', 'console', 'framework']);
});

// ------------------------------------------------------------------ modes

const web = ['apps/console-web/src/x.tsx'];
await t('a dispatched branch runs the touched parts only', () => {
  for (const [event, ref] of [['workflow_dispatch', 'claude/some-build']]) {
    const o = partsOutputs({ event, ref, files: web });
    assert.equal(o.mode, 'full'); assert.deepEqual(on(o), ['web', 'console']); assert.equal(o.cheap, true); assert.equal(o.light, false);
  }
  assert.deepEqual(on(partsOutputs({ event: 'workflow_dispatch', ref: 'claude/x', files: ['_claude/x.md'] })), ['docs-only']);
  assert.deepEqual(on(partsOutputs({ event: 'workflow_dispatch', ref: 'claude/x', files: ['*'] })), [...CODE_PARTS, 'molly', 'walkthrough']);   // no base: everything
});
await t('main after a merge, switch off (the default): every part false, nothing runs again', () => {
  for (const files of [web, ['framework/android/a.kt'], ['framework/schemas/asset-types.json'], ['*']]) {
    const o = partsOutputs({ event: 'push', ref: 'main', files, runOnMain: false, tested: true });
    assert.equal(o.mode, 'main-skip'); assert.deepEqual(on(o), []); assert.equal(o.cheap, false);
  }
});
await t('main after a merge, switch on: the touched parts run again', () => {
  const o = partsOutputs({ event: 'push', ref: 'main', files: web, runOnMain: true, tested: true });
  assert.equal(o.mode, 'main'); assert.deepEqual(on(o), ['web', 'console']); assert.equal(o.cheap, true);
  assert.deepEqual(on(partsOutputs({ event: 'push', ref: 'main', files: ['framework/android/a.kt'], runOnMain: true })), ['android']);
});
await t('main with no green run on record (a CI skip, a push by hand) still runs its parts with the switch off', () => {
  const o = partsOutputs({ event: 'push', ref: 'main', files: web, runOnMain: false, tested: false });
  assert.equal(o.mode, 'main-untested'); assert.deepEqual(on(o), ['web', 'console']); assert.equal(o.cheap, true);
  assert.deepEqual(on(partsOutputs({ event: 'push', ref: 'main', files: ['_claude/x.md'], runOnMain: false, tested: false })), ['docs-only']);
});
await t('a workflow_dispatch on main runs everything, whatever the switch says', () => {
  const o = partsOutputs({ event: 'workflow_dispatch', ref: 'main', files: ['_claude/x.md'], runOnMain: false });
  assert.equal(o.mode, 'everything'); assert.deepEqual(on(o), [...CODE_PARTS, 'molly', 'walkthrough']);
});
await t('already tested = the merged branch head holds the same code; only _claude/ may differ', () => {
  assert.deepEqual(testedCandidates({ parents: [['m1', 'head1'], ['m0'], ['m2', 'head2', 'head3', 'head1']] }), ['head1', 'head2', 'head3']);
  assert.deepEqual(testedCandidates({ parents: [['m0']] }), []);   // a plain push: nothing to have tested it
  assert.equal(sameCode([]), true); assert.equal(sameCode(['_claude/builds/store.json']), true); assert.equal(sameCode(['_claude/x', 'a.js']), false);
});

// ------------------------------------------------------------------ the switch: a VPS setting, its copy on GitHub, what CI reads

await t('runOnMainAfterMerge: kept on the VPS, never in the repo; missing, broken or non-boolean reads as off', () => {
  assert.equal(FLAG_REL, '.axf-console/ci-scope.json');
  assert.equal(spawnSync('git', ['ls-files', '--error-unmatch', 'framework/schemas/ci-scope.json'], { cwd: ROOT }).status !== 0, true, 'no committed switch on main (rule 46)');
  assert.equal(flagFile(undefined, { AXF_CONSOLE_ROOT: '/srv/c' }), '/srv/c/.axf-console/ci-scope.json');
  assert.equal(flagFile(undefined, { AXF_CI_SCOPE_FILE: '/x/f.json', AXF_CONSOLE_ROOT: '/srv/c' }), '/x/f.json');
  assert.equal(readFlag(join(tmp, 'none.json')), false);
  writeFileSync(join(tmp, 'bad.json'), '{ not json'); assert.equal(readFlag(join(tmp, 'bad.json')), false);
  writeFileSync(join(tmp, 'str.json'), JSON.stringify({ [FLAG_KEY]: 'true' })); assert.equal(readFlag(join(tmp, 'str.json')), false);
});
await t('CI reads the repo variable AXF_CI_RUN_ON_MAIN: only "on" is on; unset is off (the default)', () => {
  assert.equal(FLAG_VAR, 'AXF_CI_RUN_ON_MAIN');
  assert.equal(ciFlag({}), false); assert.equal(ciFlag({ [FLAG_VAR]: '' }), false); assert.equal(ciFlag({ [FLAG_VAR]: 'off' }), false);
  assert.equal(ciFlag({ [FLAG_VAR]: 'on' }), true); assert.equal(ciFlag({ [FLAG_VAR]: ' ON ' }), true); assert.equal(ciFlag({ [FLAG_VAR]: 'true' }), false);
});
await t('runOnMainAfterMerge: write on, read on, write off, read off; other keys stay', () => {
  const f = join(tmp, 'flag.json');
  assert.equal(writeFlag(true, f), true); assert.equal(readFlag(f), true);
  const doc = JSON.parse(readFileSync(f, 'utf8')); assert.equal(doc.$axf, 'ci-scope@1'); assert.ok(doc.description.length > 40);
  writeFileSync(f, JSON.stringify({ ...doc, extra: 7 }));
  assert.equal(writeFlag(false, f), false); assert.equal(readFlag(f), false);
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).extra, 7);
  assert.equal(JSON.parse(flagText(false, ''))[FLAG_KEY], false);
});
await t('runOnMainAfterMerge: the CLI reads and writes the VPS file (flag get, flag set on|off --no-mirror), and refuses anything else', () => {
  const f = join(tmp, 'cli.json');
  const run = (...a) => spawnSync(process.execPath, [CLI, 'flag', ...a], { encoding: 'utf8', env: { ...process.env, AXF_CI_SCOPE_FILE: f } });
  assert.equal(JSON.parse(run('get').stdout)[FLAG_KEY], false);
  assert.equal(JSON.parse(run('set', 'on', '--no-mirror').stdout)[FLAG_KEY], true); assert.equal(JSON.parse(run('get').stdout)[FLAG_KEY], true);
  assert.equal(JSON.parse(run('set', 'off', '--no-mirror').stdout)[FLAG_KEY], false); assert.equal(readFlag(f), false);
  assert.equal(run('set', 'maybe').status, 2);
});
await t('setFlag: the repo variable first (update, or create when GitHub has none), then the VPS file; a refused copy changes nothing; no git at all', async () => {
  const vars = new Map(); const calls = []; let refuse = false;
  const client = {
    async call(method, path, body) {
      calls.push(`${method} ${path}`);
      if (refuse) return { status: 403, body: Buffer.from('{"message":"Resource not accessible"}') };
      const m = path.match(/\/actions\/variables\/([A-Z_]+)$/);
      if (method === 'GET') return vars.has(m[1]) ? { status: 200, body: Buffer.from(JSON.stringify({ name: m[1], value: vars.get(m[1]) })) } : { status: 404, body: Buffer.from('{}') };
      if (method === 'PATCH') { if (!vars.has(m[1])) return { status: 404, body: Buffer.from('{}') }; vars.set(body.name, body.value); return { status: 204, body: Buffer.alloc(0) }; }
      return { status: 500, body: Buffer.alloc(0) };
    },
    async json(method, path, body) { calls.push(`${method} ${path}`); if (method === 'POST' && /\/actions\/variables$/.test(path)) { vars.set(body.name, body.value); return null; } throw new Error('unexpected'); },
  };
  const f = join(tmp, 'vps.json'); const repo = 'o/r';
  assert.equal(await mirroredFlag({ repo, client }), '');   // not set yet: CI reads off
  const on1 = await setFlag(true, { file: f, repo, client, by: 'test' });
  assert.equal(on1.ok, true, on1.error); assert.equal(on1.value, true); assert.equal(readFlag(f), true);
  assert.equal(vars.get(FLAG_VAR), 'on'); assert.deepEqual(calls.slice(-2), [`PATCH /repos/o/r/actions/variables/${FLAG_VAR}`, 'POST /repos/o/r/actions/variables']);
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).setBy, 'test');
  assert.equal((await setFlag(false, { file: f, repo, client })).value, false); assert.equal(vars.get(FLAG_VAR), 'off'); assert.equal(readFlag(f), false);
  assert.equal(await mirroredFlag({ repo, client }), 'off');
  refuse = true;
  const no = await setFlag(true, { file: f, repo, client });
  assert.equal(no.ok, false); assert.match(no.error, /Variables: read and write/);
  assert.equal(readFlag(f), false, 'a refused copy leaves the VPS value as it was'); assert.equal(vars.get(FLAG_VAR), 'off');
  assert.equal(await mirroredFlag({ repo, client }), null);
  assert.equal((await mirrorFlag(true, { repo: 'not a repo', client })).ok, false);
});

// ------------------------------------------------------------------ the changed-file list on shallow and partial clones

{
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8', env }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const put = (cwd, file, text, msg) => { mkdirSync(dirname(join(cwd, file)), { recursive: true }); writeFileSync(join(cwd, file), text); git(cwd, 'add', '.'); git(cwd, 'commit', '-q', '-m', msg); return git(cwd, 'rev-parse', 'HEAD'); };
  // origin: main m1 → m2 → m3 → m4; the branch leaves at m2 and adds b1 → b2 → b3 (b2 renames a file)
  const src = join(tmp, 'shallow-src');
  git(tmp, 'init', '-q', '-b', 'main', src);
  git(src, 'config', 'uploadpack.allowFilter', 'true'); git(src, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  put(src, 'README.md', 'one\n', 'm1');
  const m2 = put(src, 'apps/console-web/src/old.ts', 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n', 'm2');
  git(src, 'checkout', '-q', '-b', 'build');
  put(src, '_claude/notes.md', 'note\n', 'b1');
  git(src, 'mv', 'apps/console-web/src/old.ts', 'apps/console-web/src/new.ts'); git(src, 'commit', '-q', '-m', 'b2');
  const b3 = put(src, 'framework/cli/tool.mjs', 'export {};\n', 'b3');
  git(src, 'checkout', '-q', 'main');
  const m3 = put(src, 'framework/android/K.kt', 'class K\n', 'm3');
  const m4 = put(src, 'README.md', 'two\n', 'm4');
  const url = `file://${src}`;
  const BRANCH = ['_claude/notes.md', 'apps/console-web/src/new.ts', 'apps/console-web/src/old.ts', 'framework/cli/tool.mjs'];
  const clone = (name, ...a) => { const d = join(tmp, name); git(tmp, 'clone', '-q', '--no-tags', ...a, url, d); return d; };
  const shallow = (d) => git(d, 'rev-parse', '--is-shallow-repository') === 'true';
  const count = (d) => Number(git(d, 'rev-list', '--count', '--all'));

  await t('changed files, full clone: the merge-base diff lists what the branch changed, a rename as both paths, nothing main did since', () => {
    const d = clone('full', '-b', 'build');
    const r = diffFiles('origin/main', 'HEAD', { root: d });
    assert.equal(r.how, 'merge-base'); assert.deepEqual(r.files, BRANCH);
    assert.deepEqual(changedFiles({ event: 'workflow_dispatch', ref: 'build', root: d, env: {} }), BRANCH);
    assert.deepEqual(diffFiles(m2, b3, { root: d }).files, BRANCH);
  });
  await t('changed files, shallow partial clone with the merge base in reach (depth + blob:none, base fetched): the same list as the full clone, nothing fetched', () => {
    const d = clone('reach', '-b', 'build', '--depth=4', '--filter=blob:none', '--single-branch');
    git(d, 'fetch', '-q', '--no-tags', '--filter=blob:none', '--depth=3', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    assert.equal(shallow(d), true); const had = count(d);
    const said = [];
    assert.deepEqual(changedFiles({ event: 'workflow_dispatch', ref: 'build', root: d, env: {}, say: (m) => said.push(m) }), BRANCH);
    assert.match(said[0], /^merge-base diff /);
    assert.equal(shallow(d), true); assert.equal(count(d), had, 'no commit was fetched');
  });
  await t('changed files, shallow clone with no merge base in reach: the two-dot diff, which holds every branch file (and may hold more), still shallow afterwards', () => {
    const d = clone('cut', '-b', 'build', '--depth=2', '--filter=blob:none', '--single-branch');
    git(d, 'fetch', '-q', '--no-tags', '--filter=blob:none', '--depth=1', 'origin', m4);   // the base by SHA, as the workflow fetches it
    assert.notEqual(spawnSync('git', ['merge-base', m4, 'HEAD'], { cwd: d, env }).status, 0, 'the clone holds no merge base');
    const had = count(d); const said = [];
    const files = changedFiles({ event: 'workflow_dispatch', ref: 'build', base: m4, head: b3, root: d, env: {}, say: (m) => said.push(m) });
    assert.match(said[0], /^two-dot diff .*no merge base in this clone/);
    for (const f of BRANCH) assert.ok(files.includes(f), `${f} is in the two-dot list`);
    assert.ok(files.includes('framework/android/K.kt'), 'what main changed since is listed too: more checks, never fewer');
    assert.deepEqual(changedFiles({ event: 'workflow_dispatch', ref: 'build', root: d, env: { AXF_CI_BASE: m4, AXF_CI_HEAD: b3 } }), files);   // the same from the environment
    assert.equal(shallow(d), true); assert.equal(count(d), had, 'no commit was fetched');
  });
  await t('changed files, nothing to compare with: a base or head this clone does not hold, an all-zero base, base = head → null, which the outputs turn into every part', () => {
    const d = clone('bare-depth', '-b', 'build', '--depth=2', '--single-branch');
    const said = [];
    assert.equal(changedFiles({ event: 'workflow_dispatch', ref: 'build', root: d, env: {}, say: (m) => said.push(m) }), null);   // origin/main was never fetched
    assert.match(said[0], /^no base commit here \(origin\/main\): everything$/);
    assert.equal(diffFiles(m3, 'HEAD', { root: d }).files, null);                              // a SHA outside the clone
    assert.equal(diffFiles('HEAD', 'f'.repeat(40), { root: d }).files, null);
    assert.equal(diffFiles('0'.repeat(40), 'HEAD', { root: d }).files, null);
    assert.equal(diffFiles('', 'HEAD', { root: d }).files, null);
    assert.equal(diffFiles('HEAD', 'HEAD', { root: d }).how, 'base is head');
    assert.equal(changedFiles({ event: 'push', ref: 'main', before: m2, root: d, env: {} }), null);   // the commit before the push is below the cut
    assert.equal(shallow(d), true);
    assert.deepEqual(on(partsOutputs({ event: 'workflow_dispatch', ref: 'build', files: null || ['*'] })), [...CODE_PARTS, 'molly', 'walkthrough']);
  });
  await t('changed files, a push to main: the commit before the push is the base when the clone holds it (depth 2)', () => {
    const d = clone('main2', '-b', 'main', '--depth=2', '--filter=blob:none', '--single-branch');
    assert.deepEqual(changedFiles({ event: 'push', ref: 'main', before: m3, root: d, env: {} }), ['README.md']);
    assert.deepEqual(diffEnds({ event: 'push', ref: 'main', before: m3, env: {} }), { base: m3, head: 'HEAD' });
    assert.deepEqual(diffEnds({ event: 'push', ref: 'some-branch', before: m3, env: {} }), { base: 'origin/main', head: 'HEAD' });
    assert.deepEqual(diffEnds({ event: 'push', ref: 'main', before: m3, base: 'a', head: 'b', env: { AXF_CI_BASE: 'x', AXF_CI_HEAD: 'y' } }), { base: 'a', head: 'b' });   // arguments win
    assert.deepEqual(diffEnds({ event: 'workflow_dispatch', ref: 'build', env: { AXF_CI_BASE: 'x', AXF_CI_HEAD: 'y' } }), { base: 'x', head: 'y' });
  });
  await t('changed files, a diff git cannot read (a tree missing from the clone) → null, never an empty list', () => {
    const d = clone('broken', '-b', 'build', '--depth=3', '--single-branch');
    assert.deepEqual(diffFiles('HEAD~1', 'HEAD', { root: d }).files, ['framework/cli/tool.mjs']);
    const packs = join(d, '.git/objects/pack'); const held = join(tmp, 'held-packs'); mkdirSync(held);
    for (const f of readdirSync(packs)) renameSync(join(packs, f), join(held, f));
    for (const f of readdirSync(held).filter((x) => x.endsWith('.pack'))) { const r = spawnSync('git', ['unpack-objects', '-q'], { cwd: d, input: readFileSync(join(held, f)), env }); assert.equal(r.status, 0); }
    const tree = git(d, 'rev-parse', 'HEAD^{tree}');
    rmSync(join(d, '.git/objects', tree.slice(0, 2), tree.slice(2)));
    const r = diffFiles('HEAD~1', 'HEAD', { root: d });
    assert.equal(r.files, null); assert.match(r.how, /git could not read the diff/);
    assert.equal(changedFiles({ event: 'workflow_dispatch', ref: 'build', base: 'HEAD~1', root: d, env: {} }), null);
  });
  await t('ci-scope.mjs never deepens or unshallows a clone, and every diff it reads skips rename detection', () => {
    const cli = readFileSync(CLI, 'utf8');
    assert.doesNotMatch(cli, /--unshallow|--deepen/);
    for (const m of cli.matchAll(/'diff', '--name-only'(, '--no-renames')?/g)) assert.ok(m[1], 'a diff without --no-renames reads blobs a blob:none clone does not hold');
  });
}

// ------------------------------------------------------------------ light checks (by hand: ci-scope.mjs light --run)

await t('light checks: validators always, console type-check, the touched plugin tests', () => {
  const files = ['apps/console-web/plugins/demo/land/land.mjs'];
  assert.deepEqual(touchedPlugins([...files, 'apps/console-web/plugins/_template/x']), ['demo']);
  const cmds = lightCommands(files, { exists: (p) => p.endsWith('demo/test.py'), list: () => ['land/land.test.mjs', 'plugin.json'] });
  assert.ok(cmds.some((c) => c.includes('tracker.mjs --check')));
  assert.ok(cmds.some((c) => c.includes('npx tsc --noEmit')));
  assert.ok(cmds.includes('python apps/console-web/plugins/demo/test.py'));
  assert.ok(cmds.includes('node apps/console-web/plugins/demo/land/land.test.mjs'));
  assert.ok(!lightCommands(['_claude/x.md']).some((c) => c.includes('tsc')));
  assert.equal(scopeFor(['apps/console-web/x.ts']).console, true);
});

// ------------------------------------------------------------------ tests in scope (framework/cli/ci-checks.mjs + console plugins)

const CHECKS = await loadChecks();
const GRAPH = pluginGraph();
const scope = (files) => testScope(files, { checks: CHECKS, graph: GRAPH });
// a synthetic plugin graph: b needs a's capability, c needs b by id, d stands alone
const G = [
  { folder: 'a', id: 'x.a', caps: ['cap-a@1'], needs: [] },
  { folder: 'b', id: 'x.b', caps: ['cap-b@1'], needs: ['service:cap-a@1'] },
  { folder: 'c', id: 'x.c', caps: [], needs: ['plugin:x.b'] },
  { folder: 'd', id: 'x.d', caps: [], needs: ['cap-z@1'] },
  { folder: 'e', id: 'x.e', caps: [], needs: ['cap-b@1'] },   // an entry without the service: prefix still counts
];

await t('ci-checks registry: unique ids, a known job, a command, paths that exist, no console plugin named', () => {
  assert.ok(CHECKS.length > 100, `${CHECKS.length} checks`);
  const ids = CHECKS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  const tracked = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 << 20 }).stdout.split('\n');
  for (const c of CHECKS) {
    assert.ok(/^[a-z0-9][a-z0-9-]*$/.test(c.id), `id ${c.id}`);
    assert.ok(TEST_JOBS.includes(c.job), `${c.id}: job ${c.job}`);
    assert.ok(typeof c.run === 'string' && c.run.trim(), `${c.id}: run`);
    assert.ok(Array.isArray(c.paths) && c.paths.length, `${c.id}: paths`);
    for (const p of c.paths) {
      assert.ok(tracked.some((f) => f.startsWith(p)), `${c.id}: no tracked file starts with ${p}`);
      assert.doesNotMatch(p, new RegExp(`^${PLUGINS_REL}/[^/]+`), `${c.id}: names a plugin folder (${p}); plugin tests are found in the plugin's folder`);
    }
    assert.doesNotMatch(c.run, new RegExp(`${PLUGINS_REL}/[a-z]`), `${c.id}: runs a plugin's file; that is a plugin step`);
  }
  for (const s of ['framework/cli/axf.mjs validate --framework', 'framework/cli/tracker.mjs --check', 'framework/cli/check-theme.mjs']) assert.ok(CHECKS.some((c) => c.always && c.run.includes(s)), `${s} runs on every code change`);
});
await t('plugin graph: dependents through provides / requires / optional, transitively, with and without the service: prefix', () => {
  assert.deepEqual(pluginsToTest(['a'], G), ['a', 'b', 'c', 'e']);
  assert.deepEqual(pluginsToTest(['b'], G), ['b', 'c', 'e']);
  assert.deepEqual(pluginsToTest(['d'], G), ['d']);
  assert.deepEqual(pluginsToTest([], G), []);
  assert.ok(GRAPH.length > 20 && GRAPH.every((p) => p.folder && !p.folder.startsWith('_')), 'the real graph reads every plugin.json');
  // the real graph: a plugin that provides a capability brings in every plugin needing it
  const provider = GRAPH.find((p) => p.caps.some((c) => GRAPH.some((q) => q.needs.some((e) => e.replace(/^service:/, '') === c))));
  assert.ok(provider, 'some plugin provides a capability another needs');
  const needers = GRAPH.filter((q) => q.needs.some((e) => provider.caps.includes(e.replace(/^service:/, '')))).map((q) => q.folder);
  for (const q of needers) assert.ok(pluginsToTest([provider.folder], GRAPH).includes(q), `${q} needs ${provider.folder}`);
});
await t('one plugin changed: only that plugin\'s and its dependents\' tests, the checks that cover plugins, never every plugin', () => {
  const lone = GRAPH.find((p) => pluginsToTest([p.folder], GRAPH).length === 1);
  assert.ok(lone, 'a plugin nothing needs');
  const s = scope([`${PLUGINS_REL}/${lone.folder}/web/index.tsx`, `${PLUGINS_REL}/${lone.folder}/server/routes.py`]);
  assert.equal(s.all, false, s.why);
  assert.deepEqual(s.plugins, [lone.folder]);
  assert.deepEqual(s.touchedPlugins, [lone.folder]);
  for (const id of ['axf-data-postgres', 'init-templates', 'deploy-dryrun-host-services']) assert.ok(!s.checks.engine.includes(id), `${id} does not run for a plugin change`);
  for (const c of CHECKS.filter((x) => x.always)) assert.ok(s.checks[c.job].includes(c.id), `${c.id} (always) runs`);
  assert.ok(s.checks.engine.length < CHECKS.filter((c) => c.job === 'engine').length, 'the sweep is cut down');
  const o = testOutputs(s);
  assert.equal(o.plugins, ` ${lone.folder} `);
  const cmds = testCommands({ job: 'plugins', plugins: o.plugins, checks: CHECKS, folders: GRAPH.map((p) => p.folder), exists: (p) => /\/test\.py$/.test(p) });
  assert.deepEqual(cmds.map((c) => c.run), [`python3 ${PLUGINS_REL}/${lone.folder}/test.py`]);
  // a provider brings its dependents in
  const prov = GRAPH.find((p) => pluginsToTest([p.folder], GRAPH).length > 1);
  assert.deepEqual(scope([`${PLUGINS_REL}/${prov.folder}/plugin.json`]).plugins, pluginsToTest([prov.folder], GRAPH));
});
await t('shared framework code, CI itself, an unknown path or no file list: everything', () => {
  for (const f of ['framework/core/engines/x.ts', 'framework/react/x.tsx', 'framework/ui/axf.css', 'framework/schemas/asset-types.json', 'framework/libs/x/a.ts', 'framework/assets/theme/x.json', 'framework/spec/fixtures/a.json', '.github/workflows/android.yml']) {
    const s = scope([`${PLUGINS_REL}/x/a.ts`, f]);
    assert.equal(s.all, true, f); assert.equal(s.plugins, '*'); assert.deepEqual(testOutputs(s), { 'engine-checks': '*', 'console-checks': '*', plugins: '*' });
  }
  const u = scope(['somewhere/new/tool.mjs']);
  assert.equal(u.all, true); assert.deepEqual(u.unknown, ['somewhere/new/tool.mjs']);
  assert.equal(scope(null).all, true); assert.equal(scope(['*']).all, true);
  const all = testCommands({ job: 'engine', engine: '*', checks: CHECKS });
  assert.equal(all.length, CHECKS.filter((c) => c.job === 'engine').length, '* runs every engine check');
});
await t('a change outside the plugins: the checks covering it and every plugin\'s tests; docs only: nothing', () => {
  const s = scope(['deploy/host-services/axf-hostd.mjs']);
  assert.equal(s.all, false, s.why);
  assert.equal(s.plugins, '*');
  assert.ok(s.checks.engine.includes('deploy-host-services-test-hostd'));
  assert.ok(!s.checks.engine.includes('axf-data-postgres'));
  const d = scope(['_claude/THREADS.md', 'README.md', 'docs/guide.md']);
  assert.deepEqual([d.all, d.checks.engine, d.checks.console, d.plugins], [false, [], [], []]);
  assert.deepEqual(testOutputs(d), { 'engine-checks': '', 'console-checks': '', plugins: '' });
  assert.deepEqual(testOutputs(s, { mode: 'main-skip' }), { 'engine-checks': '', 'console-checks': '', plugins: '' });
  assert.deepEqual(testOutputs(s, { mode: 'everything' }), { 'engine-checks': '*', 'console-checks': '*', plugins: '*' });
  // the plugin template is no plugin of its own: it counts as outside, so every plugin's tests run
  assert.equal(scope([`${PLUGINS_REL}/_template/web/index.tsx`]).plugins, '*');
});
await t('plugin tests are found in the folder: test.py, toolbar.test.mjs, test.mts (what CI ran by glob)', () => {
  const has = new Set([`${PLUGINS_REL}/p/test.py`, `${PLUGINS_REL}/p/toolbar.test.mjs`, `${PLUGINS_REL}/p/test.mts`]);
  assert.deepEqual(pluginTestCommands('p', { exists: (f) => has.has(f) }).map((c) => c.run), [`python3 ${PLUGINS_REL}/p/test.py`, `node ${PLUGINS_REL}/p/toolbar.test.mjs`, `node --experimental-strip-types ${PLUGINS_REL}/p/test.mts`]);
  assert.deepEqual(pluginTestCommands('q', { exists: () => false }), []);
});

// ------------------------------------------------------------------ the new console's own part (build p-bfe46a13)

// PR 1301's file list (its second plugin swapped for one the old console has no folder of: the lifecycle scan): new-console server and plugin files, the files every build rewrites, one new ci-checks.d file
const PR1301 = ['apps/devconsole/server/host.ts', 'apps/devconsole/server/role.ts', 'apps/devconsole/plugins/pipeline/index.ts', 'apps/devconsole/plugins/sandbox/screen.ts',
  'tracker.json', 'framework/plan/plan.json', 'framework/catalog/libraries.json', 'framework/cli/ci-checks.d/devconsole-new-check.json'];
const OLD_CONSOLE = ['web', 'console', 'server', 'android', 'framework', 'molly', 'walkthrough'];   // the jobs and steps the new console never needs
const DEV_CHECKS = CHECKS.filter((c) => c.paths.some((p) => p.startsWith(DEVCONSOLE_REL))).map((c) => c.id);

await t('new console: apps/devconsole/ is part devconsole (output devconsole), apart from the old console', () => {
  assert.ok(PARTS.includes('devconsole') && CODE_PARTS.includes('devconsole'));
  for (const f of ['apps/devconsole/server/host.ts', 'apps/devconsole/plugins/pipeline/test.py', 'apps/devconsole/desktop.css']) assert.deepEqual(partsOf(f), ['devconsole'], f);
  assert.deepEqual(on(partsFor(['apps/devconsole/main.mjs'])), ['devconsole']);
  const o = partsOutputs({ event: 'workflow_dispatch', ref: 'claude/x', files: ['apps/devconsole/main.mjs'] });
  assert.equal(o.devconsole, true); assert.equal(o.cheap, true);
  for (const k of OLD_CONSOLE) assert.equal(o[k], false, k);
  assert.equal(scopeFor(['apps/devconsole/x.ts']).devconsole, true); assert.equal(scopeFor(['apps/devconsole/x.ts']).console, false);
  assert.ok(!lightCommands(['apps/devconsole/x.ts']).some((c) => c.includes('apps/console-web')), 'no old-console type-check');
  assert.deepEqual(on(partsOutputs({ event: 'workflow_dispatch', ref: 'main', files: ['_claude/x.md'] })), [...CODE_PARTS, 'molly', 'walkthrough']);   // everything still holds it
});
await t('new console: PR 1301\'s files turn on only the new console\'s part and its checks (no theme swap, no Android, no X Gallery)', () => {
  const p = partsFor(PR1301);
  assert.deepEqual(on(p), ['devconsole']);
  for (const k of OLD_CONSOLE) assert.equal(p[k], false, k);   // console/web/server off: no re-bake, theme swap, templates, Python smoke, X Gallery
  const s = scope(PR1301);
  assert.equal(s.all, false, s.why);
  assert.deepEqual(s.plugins, [], 'no old-console plugin tests');
  for (const id of ['devconsole-host', 'devconsole-server-role', 'devconsole-pipeline-plugin', 'devconsole-sandbox-plugin']) assert.ok(s.checks.console.includes(id), id);
  for (const c of CHECKS.filter((x) => x.always)) assert.ok(s.checks[c.job].includes(c.id), `${c.id} (always) runs`);
  for (const id of ['init-templates', 'check-plugin-catalog', 'check-axf-server', 'axf-data-postgres']) assert.ok(!s.checks.engine.includes(id), `${id} is not picked`);
  const picked = s.checks.engine.length + s.checks.console.length;
  assert.ok(picked < CHECKS.length / 2, `${picked} of ${CHECKS.length} checks`);
  // the CI job steps pick the same ids
  const o = testOutputs(s);
  assert.deepEqual(testCommands({ job: 'engine', engine: o['engine-checks'], checks: CHECKS }).map((c) => c.id), s.checks.engine);
  assert.deepEqual(testCommands({ job: 'console', console: o['console-checks'], checks: CHECKS }).map((c) => c.id), s.checks.console);
  assert.equal(o.plugins, '');
});
await t('new console: PR 1301\'s files plus one shared framework file run everything', () => {
  const files = [...PR1301, 'framework/core/engines/x.ts'];
  assert.deepEqual(on(partsFor(files)), [...CODE_PARTS, 'molly', 'walkthrough']);
  const s = scope(files);
  assert.equal(s.all, true); assert.deepEqual(testOutputs(s), { 'engine-checks': '*', 'console-checks': '*', plugins: '*' });
});
await t('new console: a path no new-console check lists runs every new-console check, not everything', () => {
  const fake = [
    { id: 'always-a', job: 'engine', always: true, paths: ['apps/'] },
    { id: 'dev-server', job: 'console', paths: ['apps/devconsole/server/'] },
    { id: 'dev-pipeline', job: 'engine', paths: ['apps/devconsole/plugins/pipeline/'] },
    { id: 'old-console', job: 'console', paths: ['apps/console-web/'] },
  ];
  const s = testScope(['apps/devconsole/brand-new/thing.ts'], { checks: fake, graph: GRAPH });
  assert.equal(s.all, false, s.why); assert.deepEqual(s.unknown, []);
  assert.deepEqual(s.checks, { engine: ['always-a', 'dev-pipeline'], console: ['dev-server'] });
  assert.deepEqual(s.plugins, []);
  const listed = testScope(['apps/devconsole/server/x.ts'], { checks: fake, graph: GRAPH });
  assert.deepEqual(listed.checks, { engine: ['always-a'], console: ['dev-server'] });
  // the real registry: every new-console path is listed by some new-console check, and never runs everything
  const r = scope(['apps/devconsole/brand-new/thing.ts']);
  assert.equal(r.all, false, r.why);
  assert.ok(r.checks.console.includes('devconsole-host'));
  assert.ok(DEV_CHECKS.length > 20, `${DEV_CHECKS.length} new-console checks`);
});
await t('generated files and a new ci-checks.d file alone: no heavy job (no theme swap, no old console build), the always-on checks still run', () => {
  for (const f of ['tracker.json', 'framework/plan/plan.json', 'framework/catalog/libraries.json', 'framework/cli/ci-checks.d/brand-new.json']) {
    assert.ok(GENERATED.test(f), f);
    assert.deepEqual(partsOf(f), [], f);
    const o = partsOutputs({ event: 'workflow_dispatch', ref: 'claude/x', files: [f] });
    for (const k of [...OLD_CONSOLE, 'devconsole']) assert.equal(o[k], false, `${k} for ${f}`);
    assert.equal(o.cheap, true, `the cheap job (validate, tracker --check, check-ci-scope) runs for ${f}`);
    const s = scope([f]);
    assert.equal(s.all, false, `${f}: ${s.why}`);
    for (const id of ['axf-validate', 'tracker-check']) assert.ok(s.checks.engine.includes(id), `${id} for ${f}`);
    assert.ok(!s.checks.engine.includes('init-templates'), `no library templates for ${f}`);
    assert.deepEqual(s.plugins, [], f);
  }
  assert.deepEqual(on(partsFor(['tracker.json', 'framework/plan/plan.json', 'framework/catalog/libraries.json'])), ['docs-only']);
  // a ci-checks.d file runs its own check
  assert.ok(scope(['framework/cli/ci-checks.d/devconsole-server-role.json']).checks.console.includes('devconsole-server-role'));
  // other framework data is not generated: still the sweep and the console job
  assert.deepEqual(partsOf('framework/catalog/status.json'), ['framework', 'console']);
  assert.deepEqual(partsOf('framework/cli/ci-checks.d/sub/x.json'), ['framework', 'console']);
});
await t('a new-console change with .github, shared framework code or a path in no rule runs everything', () => {
  for (const f of ['.github/workflows/android.yml', 'framework/react/x.tsx', 'framework/schemas/asset-types.json', 'framework/libs/x/a.ts', 'framework/assets/theme/x.json', 'framework/ui/axf.css', 'somewhere/new.txt']) {
    const files = ['apps/devconsole/server/host.ts', f];
    assert.deepEqual(on(partsFor(files)), [...CODE_PARTS, 'molly', 'walkthrough'], f);
    assert.equal(scope(files).all, true, f);
  }
  assert.equal(scope(['apps/devconsole/server/host.ts', 'somewhere/new.txt']).all, true);
});

// ------------------------------------------------------------------ the workflow

const y = readFileSync(join(ROOT, '.github/workflows/android.yml'), 'utf8');
const job = (id) => { const at = y.indexOf(`\n  ${id}:\n`); assert.ok(at >= 0, `job ${id}`); const next = y.slice(at + 1).search(/\n  [a-z][a-z0-9-]*:\n/); return y.slice(at, next < 0 ? y.length : at + 1 + next); };
const head = (id) => { const b = job(id); return b.slice(0, b.indexOf('\n    steps:')); };
await t('android.yml: no pull_request trigger; ci-scope checks out the repo (how deep is check-ci-shallow-clone.mjs\'s to say), runs `ci-scope.mjs parts` and has one output per part', () => {
  assert.match(y, /branches: \[main\]/);
  assert.doesNotMatch(y, /^\s*pull_request/m);
  const b = job('ci-scope');
  assert.match(b, /uses: actions\/checkout@v\d+/);
  assert.match(b, /node framework\/cli\/ci-scope\.mjs parts --event "\$\{\{ github\.event_name \}\}" --ref "\$\{\{ github\.ref_name \}\}" --before "\$\{\{ github\.event\.before \}\}" >> "\$GITHUB_OUTPUT"/);
  assert.match(b, /\n          AXF_CI_RUN_ON_MAIN: \$\{\{ vars\.AXF_CI_RUN_ON_MAIN \}\}/, 'parts reads the VPS switch through its copy, the repo variable');
  for (const k of [...PARTS, 'mode', 'cheap', 'light', 'molly', 'walkthrough']) assert.match(b, new RegExp(`\\n      ${k}: \\$\\{\\{ steps\\.s\\.outputs\\.${k} \\}\\}`), `output ${k}`);
  assert.match(y, /\n  actions: read/, 'the token may read workflow runs (already tested?)');
});
await t('android.yml: every heavy job waits on ci-scope and runs only on its parts', () => {
  const uses = (id) => [...head(id).matchAll(/needs\.ci-scope\.outputs\.([a-z-]+) == 'true'/g)].map((m) => m[1]).sort();
  for (const id of ['cheap', 'light', 'engine', 'console', 'android']) assert.match(head(id), /needs: ci-scope\n/, id);
  assert.deepEqual(uses('android'), ['android']);                          // Gradle: kernel tests, framework modules, every APK
  assert.deepEqual(uses('console'), ['console', 'devconsole', 'server', 'web']);   // console checks; the old console's own steps need console, web or server (below)
  assert.deepEqual(uses('engine'), [...CODE_PARTS].sort());   // the sweep: any code part, never docs-only
  assert.deepEqual(uses('cheap'), ['cheap']);
  assert.deepEqual(uses('light'), ['light']);
  for (const k of ['molly', 'walkthrough']) assert.match(job('console'), new RegExp(`if: \\$\\{\\{ needs\\.ci-scope\\.outputs\\.${k} == 'true' \\}\\}`), k);
  assert.match(job('console'), /Theme swap[^\n]*\n\s+if: \$\{\{ needs\.ci-scope\.outputs\.web == 'true' \|\| needs\.ci-scope\.outputs\.framework == 'true' \}\}/);
  assert.doesNotMatch(y, /needs\.scope\./);
  // Gradle runs nowhere else
  for (const id of ['cheap', 'light', 'engine', 'console']) assert.doesNotMatch(job(id), /assembleDebug|publishToMavenLocal|gradle [a-z:]/i, `${id} runs no Gradle`);
  assert.match(job('android'), /assembleDebug/); assert.match(job('android'), /publishToMavenLocal/);
});
await t('android.yml: the jobs run the tests ci-scope picked, the same pick as a build\'s test step', () => {
  const b = job('ci-scope');
  for (const k of ['engine-checks', 'console-checks', 'plugins']) assert.match(b, new RegExp(`\\n      ${k}: \\$\\{\\{ steps\\.s\\.outputs\\.${k} \\}\\}`), `output ${k}`);
  assert.ok(job('engine').includes('node framework/cli/ci-scope.mjs run --job engine --ids "${{ needs.ci-scope.outputs.engine-checks }}"'));
  assert.ok(job('console').includes('node framework/cli/ci-scope.mjs run --job console --ids "${{ needs.ci-scope.outputs.console-checks }}"'));
  assert.ok(job('console').includes('node framework/cli/ci-scope.mjs run --job plugins --plugins "${{ needs.ci-scope.outputs.plugins }}"'));
  // nothing of the registry runs twice: no workflow step repeats a registry command
  for (const c of CHECKS.filter((x) => !x.run.includes('\n'))) assert.ok(!new RegExp(`\\n\\s+(- )?run: ${c.run.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(#|\\n)`).test(job(c.job)), `${c.id} is also a workflow step`);
  // no glob over every plugin's tests is left in the workflow
  assert.doesNotMatch(y, /plugins\/\[!_\]\*\//);
  // every plugin step: run on one line, and either the plugin-scope condition or none (runs always), nothing else,
  // so the build's test step (which reads them from here) picks exactly what CI runs
  const steps = workflowPluginSteps(y);
  assert.ok(steps.length >= 10, `${steps.length} plugin steps`);
  for (const s of steps) assert.ok(s.scoped || s.if === '', `line ${s.line}: a plugin step's if must be ${pluginStepIf(s.folder)} or none (has ${s.if})`);
  const marked = y.split('\n').filter((l) => /^\s+(- )?run: .*axf-plugin:/.test(l)).length;
  assert.equal(steps.length, marked, 'every marked run line is a step the test step reads');
  // the test step = CI: for one plugin, run-mode commands (the jobs) plus the scoped workflow steps CI runs by if:
  const folder = steps.find((s) => s.scoped).folder;
  const o = testOutputs(scope([`${PLUGINS_REL}/${folder}/web/x.tsx`]));
  const local = testCommands({ job: 'all', engine: o['engine-checks'], console: o['console-checks'], plugins: o.plugins, checks: CHECKS, workflow: y, folders: GRAPH.map((p) => p.folder) });
  const ci = [...testCommands({ job: 'engine', engine: o['engine-checks'], checks: CHECKS }), ...testCommands({ job: 'console', console: o['console-checks'], checks: CHECKS }), ...testCommands({ job: 'plugins', plugins: o.plugins, checks: CHECKS, folders: GRAPH.map((p) => p.folder) })];
  const ciSteps = steps.filter((s) => s.if === '' || o.plugins.includes(` ${s.folder} `)).map((s) => s.run);
  assert.deepEqual(local.map((c) => c.run).sort(), [...ci.map((c) => c.run), ...ciSteps].sort());
});
// The workflow's conditions, evaluated: each job's `if` and each named step's `if` read with the outputs ci-scope
// gives a file list (partsOutputs + testOutputs), so what runs is what the map says.
const ifOf = (text) => { const m = /\n {4,8}(?:- )?if: \$\{\{ (.*) \}\}/.exec(text); return m ? m[1] : null; };
const evalIf = (expr, o) => {
  if (expr == null) return true;
  const js = expr
    .replace(/contains\(needs\.ci-scope\.outputs\.([a-z-]+), '([^']*)'\)/g, (_, k, v) => JSON.stringify(String(o[k] ?? '').includes(v)))
    .replace(/needs\.ci-scope\.outputs\.([a-z-]+) (==|!=) '([^']*)'/g, (_, k, op, v) => JSON.stringify((String(o[k]) === v) === (op === '==')))
    .replace(/!cancelled\(\)/g, 'true');
  assert.match(js, /^[truefals|&!() ]+$/, `a condition the test can read: ${expr}`);
  return Function(`return (${js});`)();
};
const stepOf = (id, name) => { const b = job(id); const at = b.indexOf(`- name: ${name}`); assert.ok(at >= 0, `${id}: step ${name}`); const next = b.slice(at + 1).search(/\n      - /); return b.slice(at, next < 0 ? b.length : at + 1 + next); };
const stepOn = (id, name, o) => evalIf(ifOf(head(id)), o) && evalIf(ifOf(stepOf(id, name)), o);
const OLD_STEPS = [
  ['console', 'Re-bake the framework into the console and build it'],
  ['console', 'Theme swap'],
  ['console', 'Library templates'],
  ['console', 'Python API + MCP smoke'],
  ['console', 'Console plugins\' own tests in scope'],
];
const ciOutputs = (files) => ({ ...partsOutputs({ event: 'workflow_dispatch', ref: 'claude/x', files }), ...testOutputs(scope(files)) });
await t('android.yml conditions match the map: PR 1301\'s files run only the new console\'s checks; plus a framework/core file runs everything', () => {
  const o = ciOutputs(PR1301);
  // the new console's checks: the engine sweep and the console checks step, conditioned on devconsole (or all)
  assert.ok(evalIf(ifOf(head('engine')), o) && evalIf(ifOf(head('console')), o), 'engine and console jobs run for the new console');
  assert.ok(stepOn('engine', 'Build engine sweep', o));
  assert.ok(stepOn('console', 'Web + Python checks in scope', o));
  assert.ok(evalIf(ifOf(head('engine')), { devconsole: 'true' }) && evalIf(ifOf(head('console')), { devconsole: 'true' }), 'devconsole alone turns both jobs on');
  assert.ok(!evalIf(ifOf(head('console')), { devconsole: 'false' }), 'and nothing else does for a docs-only change');
  // every old console step, X Gallery and Android off
  for (const [id, name] of OLD_STEPS) assert.equal(stepOn(id, name, o), false, `${name} is off for PR 1301`);
  for (const id of ['xgallery', 'android']) assert.equal(evalIf(ifOf(head(id)), o), false, `${id} is off for PR 1301`);
  // the old console's plugin steps (scoped by outputs.plugins) are off too
  assert.equal(o.plugins, '');
  for (const s of workflowPluginSteps(y).filter((x) => x.scoped)) assert.equal(evalIf(s.if.replace(/^\$\{\{ | \}\}$/g, ''), o), false, s.folder);
  // with one shared framework file: every job and every one of those steps is on
  const all = ciOutputs([...PR1301, 'framework/core/engines/x.ts']);
  for (const id of ['cheap', 'engine', 'console', 'xgallery', 'android']) assert.equal(evalIf(ifOf(head(id)), all), true, `${id} runs for all`);
  for (const [id, name] of OLD_STEPS) assert.equal(stepOn(id, name, all), true, `${name} runs for all`);
  assert.equal(all.plugins, '*');
  // every job's condition holds when every part is on (the map's 'all')
  const every = Object.fromEntries([...PARTS, 'cheap', 'molly', 'walkthrough'].map((k) => [k, 'true']));
  for (const id of ['cheap', 'engine', 'console', 'xgallery', 'android']) assert.equal(evalIf(ifOf(head(id)), every), true, id);
  // generated files and a ci-checks.d file alone: the cheap job only, never the theme swap or the old console's build
  const gen = ciOutputs(['tracker.json', 'framework/plan/plan.json', 'framework/catalog/libraries.json', 'framework/cli/ci-checks.d/brand-new.json']);
  assert.equal(evalIf(ifOf(head('cheap')), gen), true);
  for (const id of ['console', 'xgallery', 'android']) assert.equal(evalIf(ifOf(head(id)), gen), false, id);
});
await t('android.yml keeps every job main\'s ruleset requires (deploy/branch-protection.mjs REQUIRED_CHECKS)', async () => {
  const { REQUIRED_CHECKS } = await import(pathToFileURL(join(ROOT, 'deploy/branch-protection.mjs')).href);
  const names = [...y.matchAll(/\n  [a-z][a-z0-9-]*:\n    name: ([^\n]+)/g)].map((m) => m[1].trim());
  for (const c of REQUIRED_CHECKS) assert.ok(names.includes(c), `required check "${c}" is a job name`);
});
await t('ci-scope.mjs tests: the CLI picks what testScope picks (a build\'s test step)', () => {
  const lone = GRAPH.find((p) => pluginsToTest([p.folder], GRAPH).length === 1);
  const f = `${PLUGINS_REL}/${lone.folder}/web/x.tsx`;
  const r = spawnSync(process.execPath, [CLI, 'tests', '--json', f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  const s = scope([f]);
  assert.deepEqual([j.all, j.plugins, j.checks], [s.all, s.plugins, s.checks]);
  const l = spawnSync(process.execPath, [CLI, 'tests', f], { encoding: 'utf8' });
  assert.equal(l.status, 0, l.stderr);
  assert.ok(!l.stdout.split('\n').some((x) => x.startsWith('init-templates\t')), 'a plugin change does not init every template');
});
await t('android.yml: the always-on cheap checks stay light (Node only) and hold validate, tracker --check and this check', () => {
  const b = job('cheap');
  for (const c of ['node framework/cli/axf.mjs validate --framework', 'node framework/cli/tracker.mjs --check', 'node framework/spec/check-ci-scope.mjs']) assert.ok(b.includes(`- run: ${c}`), c);
  assert.doesNotMatch(b, /npm |pip |setup-python|gradle|playwright/);
  assert.equal([...b.matchAll(/\n      - run: /g)].length, 3);
});
await t('android.yml: no AmberX Capacitor APK job, step or artifact', () => {
  assert.doesNotMatch(y, /capacitor/i);
  assert.doesNotMatch(y, /\n  amberx[a-z-]*:\n/);
  assert.doesNotMatch(y, /name: amberx[^\n]*\.apk/i);
  assert.doesNotMatch(y, /apps\/amberx\//);
});

// ------------------------------------------------------------------ a step's own tests (tests --step; Brett Jan 1 2027)

const onDisk = {
  checks: CHECKS,
  exists: (p) => { try { readFileSync(join(ROOT, p)); return true; } catch { return false; } },
  list: (d) => { try { return readdirSync(join(ROOT, d), { withFileTypes: true }).filter((x) => x.isFile()).map((x) => x.name); } catch { return []; } },
  read: (p) => { try { return readFileSync(join(ROOT, p), 'utf8'); } catch { return ''; } },
};
const stepRuns = (files) => stepScope(files, onDisk).tests.map((x) => x.run);
const SKIN = `framework/assets/skin/${readdirSync(join(ROOT, 'framework/assets/skin')).filter((f) => f.endsWith('.json')).sort()[0]}`;
const LIB = 'framework/libs/windows/index.ts';
const PLUGIN = 'apps/devconsole/plugins/build-studio/contract.ts'; // axf-not-plugin:build-studio (the new console's plugin as test data)
const OLD_PLUGIN = `${PLUGINS_REL}/ui-review/review.mjs`;

await t('tests --step: a step that changes a skin file gets only the skin\'s own checks, never everything', () => {
  const s = stepScope([SKIN], onDisk);
  assert.ok(s.tests.length > 0 && s.tests.length < 10, JSON.stringify(s.tests.map((x) => x.id)));
  assert.ok(s.tests.some((x) => x.id === 'skins-library'), 'the skins library check lists framework/assets/skin/');
  for (const x of s.tests) {
    const c = CHECKS.find((k) => k.id === x.id);
    assert.ok(c && ((c.paths || []).includes('framework/assets/skin/') || (c.paths || []).includes(SKIN)), `${x.id} lists the skin folder or file`);
  }
  assert.equal(s.tests.some((x) => (CHECKS.find((k) => k.id === x.id) || {}).always), false, 'no repo-wide scanner');
  assert.deepEqual(s.uncovered, []);
});
await t('tests --step: a library with its own test gets that test (and its spec check), nothing of the rest of framework/libs', () => {
  const runs = stepRuns([LIB]);
  assert.ok(runs.includes('npx -y tsx framework/libs/windows/windows.test.ts'), runs.join(' | '));
  assert.ok(runs.length <= 3, runs.join(' | '));
  assert.ok(runs.every((r) => /windows/.test(r)), runs.join(' | '));
});
await t('tests --step: a plugin change gets only that plugin\'s own tests (new console and old), never another plugin\'s', () => {
  const runs = stepRuns([PLUGIN]);
  assert.ok(runs.includes('npx -y tsx apps/devconsole/plugins/build-studio/contract.test.ts'), runs.join(' | ')); // axf-not-plugin:build-studio (the new console's plugin as test data)
  assert.ok(runs.includes('npx -y tsx apps/devconsole/plugins/build-studio/build-studio.test.ts'), runs.join(' | ')); // axf-not-plugin:build-studio (the new console's plugin as test data)
  assert.ok(runs.every((r) => r.includes('apps/devconsole/plugins/build-studio/')), `only build-studio's tests: ${runs.join(' | ')}`); // axf-not-plugin:build-studio (the new console's plugin as test data)
  assert.ok(!runs.some((r) => r.includes('plugins/pipeline/test.py')), 'never the pipeline\'s long host test');
  const old = stepRuns([OLD_PLUGIN]);
  assert.ok(old.length > 0 && old.every((r) => r.includes(`${PLUGINS_REL}/ui-review/`)), old.join(' | '));
});
await t('tests --step: ci-scope.mjs runs this check; a file no test covers is named and runs nothing; docs and generated data run nothing', () => {
  assert.ok(stepRuns(['framework/cli/ci-scope.mjs']).includes('node framework/spec/check-ci-scope.mjs'));
  assert.deepEqual(stepRuns(['framework/spec/check-ci-scope.mjs']), ['node framework/spec/check-ci-scope.mjs'], 'a touched spec check runs itself');
  const s = stepScope(['framework/core/no-such-file-anywhere.mjs', '_claude/builds/notes/x/y.md', 'tracker.json'], onDisk);
  assert.deepEqual(s.tests, []);
  assert.deepEqual(s.uncovered, ['framework/core/no-such-file-anywhere.mjs']);
  assert.deepEqual(s.skipped, ['_claude/builds/notes/x/y.md', 'tracker.json']);
  const own = readdirSync(join(ROOT, 'framework/cli/ci-checks.d')).filter((f) => f.endsWith('.json')).sort()[0];
  assert.deepEqual(stepScope([`framework/cli/ci-checks.d/${own}`], onDisk).tests.map((x) => x.id), [own.replace(/\.json$/, '')]);
  assert.equal(testRun('a/test.py'), 'python3 a/test.py'); assert.equal(testRun('a/b.test.ts'), 'npx -y tsx a/b.test.ts');
  assert.equal(testRun(`${PLUGINS_REL}/x/test.mts`), `node --experimental-strip-types ${PLUGINS_REL}/x/test.mts`);
  assert.ok(STEP_TIMEOUT_S > 0);
});
await t('tests --step: a step\'s files are the ones it gives, else its own uncommitted ones (never a diff against origin/main)', () => {
  assert.deepEqual(stepFiles({ given: ['./a/b.ts', 'a/b.ts', 'c.ts'] }), ['a/b.ts', 'c.ts']);
  const repo = join(tmp, 'step-files'); mkdirSync(repo, { recursive: true });
  const g = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  g('init', '-q'); g('config', 'user.email', 'x@example.com'); g('config', 'user.name', 'x');
  writeFileSync(join(repo, 'old.txt'), '1'); g('add', '.'); g('commit', '-qm', 'base'); const start = g('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'committed.ts'), '1'); g('add', '.'); g('commit', '-qm', 'step');
  writeFileSync(join(repo, 'old.txt'), '2'); writeFileSync(join(repo, 'new.ts'), '1');
  assert.deepEqual(stepFiles({ root: repo }).sort(), ['new.ts', 'old.txt']);
  assert.deepEqual(stepFiles({ root: repo, since: start }).sort(), ['committed.ts', 'new.ts', 'old.txt']);
});
await t('the PR still gets everything for the same files (plain tests / CI unchanged)', () => {
  for (const f of [SKIN, LIB]) assert.equal(scope([f]).all, true, f);
  const p = scope([PLUGIN]);
  assert.equal(p.all, false);
  assert.ok(p.checks.console.includes('devconsole-pipeline-host') || p.checks.engine.includes('devconsole-pipeline-host'), 'CI still runs the pipeline host test for a Build Studio change');
});
await t('ci-scope.mjs tests --step: the CLI lists what stepScope picks and says when nothing covers a file', () => {
  const r = spawnSync(process.execPath, [CLI, 'tests', '--step', '--json', PLUGIN, 'framework/core/no-such-file-anywhere.mjs'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.deepEqual(j.tests.map((x) => x.run), stepRuns([PLUGIN, 'framework/core/no-such-file-anywhere.mjs']));
  assert.deepEqual(j.uncovered, ['framework/core/no-such-file-anywhere.mjs']);
  assert.equal(j.timeoutS, STEP_TIMEOUT_S);
  assert.match(r.stderr, /no test covers framework\/core\/no-such-file-anywhere\.mjs/);
  const none = spawnSync(process.execPath, [CLI, 'tests', '--step', '--run', '--timeout', '5', 'framework/core/no-such-file-anywhere.mjs'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /no tests of its own/);
});

rmSync(tmp, { recursive: true, force: true });
console.log(`ci-scope: ${n} checks passed`);
