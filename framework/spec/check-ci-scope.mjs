// ci-scope@1 self-test (build rule ci-only-what-changed): the path → part map on sample file lists, the modes (a build's
// branch, main after a merge with the switch off and on, code with no green run), the runOnMainAfterMerge switch read,
// written and copied to GitHub (never committed), the light checks, and the workflow wiring (every heavy job waits on ci-scope and reads its
// part), and the changed-file list on shallow and partial clones (merge-base diff, two-dot fallback, unreadable =
// everything, nothing fetched or deepened). Run: node framework/spec/check-ci-scope.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PARTS, CODE_PARTS, FLAG_KEY, FLAG_REL, FLAG_VAR, partsOf, partsFor, partsOutputs, readFlag, ciFlag, flagFile, writeFlag, flagText, setFlag, mirrorFlag, mirroredFlag, testedCandidates,
  scopeFor, sameCode, lightCommands, touchedPlugins, queueIsOn, diffFiles, diffEnds, changedFiles,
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
  assert.deepEqual(on(partsFor(['deploy/lander/run.mjs', 'services/axf-data/store.py'])), ['console', 'framework']);
  assert.deepEqual(on(partsFor(['apps/demo/src/App.tsx', './project.manifest.json'])), ['framework']);
  assert.deepEqual(on(partsFor(['framework/templates/android-compose/app/build.gradle.kts'])), ['android', 'console', 'framework']);
  assert.deepEqual(on(partsFor(['framework/boilerplates/x/Screen.kt'])), ['android', 'console', 'framework']);
});

// ------------------------------------------------------------------ modes

const web = ['apps/console-web/src/x.tsx'];
await t('a build branch (workflow_dispatch) and a queue branch run the touched parts only', () => {
  for (const [event, ref] of [['workflow_dispatch', 'lander/some-build'], ['push', 'queue/pr-12']]) {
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
await t('already tested = the merged branch head (or a queue branch) holds the same code; only _claude/ may differ', () => {
  assert.deepEqual(testedCandidates({ parents: [['m1', 'head1'], ['m0'], ['m2', 'head2', 'head3']], queueRefs: ['q1', 'head1'] }), ['head1', 'head2', 'head3', 'q1']);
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
    assert.deepEqual(diffEnds({ event: 'push', ref: 'queue/pr-1', before: m3, env: {} }), { base: 'origin/main', head: 'HEAD' });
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
    // the one history fetch (the queue heads, main pushes only) takes tips only on a shallow clone
    assert.match(cli, /is-shallow-repository'\]\)\.out === 'true' \? \['--depth=1'\] : \[\]/);
  });
}

// ------------------------------------------------------------------ light checks (by hand: ci-scope.mjs light --run)

await t('light checks: validators always, console type-check, the touched plugin tests', () => {
  const files = ['apps/console-web/plugins/demo/land/land.mjs'];
  assert.deepEqual(touchedPlugins([...files, 'apps/console-web/plugins/_template/x']), ['demo']);
  const cmds = lightCommands(files, { exists: (p) => p.endsWith('demo/test.py'), list: () => ['land/land.test.mjs', 'plugin.json'] });
  assert.ok(!cmds.some((c) => c.includes('tracker.mjs')), 'the feature tracker is gone: no tracker step');
  assert.ok(cmds.some((c) => c.includes('npx tsc --noEmit')));
  assert.ok(cmds.includes('python apps/console-web/plugins/demo/test.py'));
  assert.ok(cmds.includes('node apps/console-web/plugins/demo/land/land.test.mjs'));
  assert.ok(!lightCommands(['_claude/x.md']).some((c) => c.includes('tsc')));
  assert.equal(scopeFor(['apps/console-web/x.ts']).console, true);
});
await t('the queue switch: the repo variable wins, else the committed .github/merge-queue.json', () => {
  const f = join(ROOT, '.github/merge-queue.json');
  const committed = JSON.parse(readFileSync(f, 'utf8')).on;
  assert.equal(typeof committed, 'boolean');
  assert.equal(queueIsOn({}, f), committed);
  assert.equal(queueIsOn({ AXF_MERGE_QUEUE: 'off' }, f), false);
  assert.equal(queueIsOn({ AXF_MERGE_QUEUE: 'on' }, '/nonexistent'), true);
  assert.equal(queueIsOn({}, '/nonexistent'), false);
});

// ------------------------------------------------------------------ the workflow

const y = readFileSync(join(ROOT, '.github/workflows/android.yml'), 'utf8');
const job = (id) => { const at = y.indexOf(`\n  ${id}:\n`); assert.ok(at >= 0, `job ${id}`); const next = y.slice(at + 1).search(/\n  [a-z][a-z0-9-]*:\n/); return y.slice(at, next < 0 ? y.length : at + 1 + next); };
const head = (id) => { const b = job(id); return b.slice(0, b.indexOf('\n    steps:')); };
await t('android.yml: no pull_request trigger; ci-scope checks out the repo (how deep is check-ci-shallow-clone.mjs\'s to say), runs `ci-scope.mjs parts` and has one output per part', () => {
  assert.match(y, /branches: \[main, 'queue\/\*\*'\]/);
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
  assert.deepEqual(uses('console'), ['console', 'server', 'web']);         // console build, TS checks, Python API
  assert.deepEqual(uses('engine'), [...CODE_PARTS].sort());                // the sweep: any code part, never docs-only
  assert.deepEqual(uses('cheap'), ['cheap']);
  assert.deepEqual(uses('light'), ['light']);
  for (const k of ['molly', 'walkthrough']) assert.match(job('console'), new RegExp(`if: \\$\\{\\{ needs\\.ci-scope\\.outputs\\.${k} == 'true' \\}\\}`), k);
  assert.match(job('console'), /Theme swap[^\n]*\n\s+if: \$\{\{ needs\.ci-scope\.outputs\.web == 'true' \|\| needs\.ci-scope\.outputs\.framework == 'true' \}\}/);
  assert.doesNotMatch(y, /needs\.scope\./);
  // Gradle runs nowhere else
  for (const id of ['cheap', 'light', 'engine', 'console']) assert.doesNotMatch(job(id), /assembleDebug|publishToMavenLocal|gradle [a-z:]/i, `${id} runs no Gradle`);
  assert.match(job('android'), /assembleDebug/); assert.match(job('android'), /publishToMavenLocal/);
});
await t('android.yml: the always-on cheap checks stay light (Node only) and hold validate and this check (the tracker step went with the tracker)', () => {
  const b = job('cheap');
  for (const c of ['node framework/cli/axf.mjs validate --framework', 'node framework/spec/check-ci-scope.mjs']) assert.ok(b.includes(`- run: ${c}`), c);
  assert.doesNotMatch(y, /tracker\.mjs/);
  assert.doesNotMatch(b, /npm |pip |setup-python|gradle|playwright/);
  assert.equal([...b.matchAll(/\n      - run: /g)].length, 2);
});
await t('android.yml: no AmberX Capacitor APK job, step or artifact', () => {
  assert.doesNotMatch(y, /capacitor/i);
  assert.doesNotMatch(y, /\n  amberx[a-z-]*:\n/);
  assert.doesNotMatch(y, /name: amberx[^\n]*\.apk/i);
  assert.doesNotMatch(y, /apps\/amberx\//);
});

rmSync(tmp, { recursive: true, force: true });
console.log(`ci-scope: ${n} checks passed`);
