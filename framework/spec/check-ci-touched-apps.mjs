// ci-touched-apps self-test: the changed-file → app map (own folder, the baked framework, the shared assets, archived
// apps, no file list = every app), the build matrix (what the console job builds is left out), the apps in this repo
// (the demo site and the X Gallery mockup are covered) and the workflow wiring of the app-builds job.
// Run: node framework/spec/check-ci-touched-apps.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BAKED, BUILT_BY, SELF, listApps, touches, touchedApps, buildMatrix } from '../cli/ci-touched-apps.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = join(ROOT, 'framework/cli/ci-touched-apps.mjs');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok ${name}`); };
const names = (list) => list.map((a) => a.app).sort();

// ------------------------------------------------------------------ a sample repo

const tmp = mkdtempSync(join(tmpdir(), 'axf-ci-touched-apps-'));
const put = (rel, text = '') => { const p = join(tmp, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
const pkg = (scripts) => JSON.stringify({ name: 'x', scripts });
put('apps/baked/package.json', pkg({ build: 'vite build' }));
for (const d of BAKED) put(`apps/baked/src/axf/${d}/x.ts`);
put('apps/with-assets/package.json', pkg({ build: 'vite build' }));
for (const d of [...BAKED, 'assets']) put(`apps/with-assets/src/axf/${d}/x.ts`);
put('apps/partial/package.json', pkg({ build: 'vite build' }));           // a partial copy is never re-baked
for (const d of ['core', 'react', 'ui', 'schemas']) put(`apps/partial/src/axf/${d}/x.ts`);
put('apps/plain/package.json', pkg({ build: 'next build' }));             // no baked framework at all
put('apps/retired/package.json', pkg({ build: 'vite build' }));
for (const d of BAKED) put(`apps/retired/src/axf/${d}/x.ts`);
put('apps/retired/ARCHIVED.md', '# retired');
put('apps/no-build/package.json', pkg({ test: 'node t.mjs' }));           // no build script: not an app CI builds
put('apps/gradle-app/build.gradle.kts');                                  // no package.json: the android job's
put('apps/broken/package.json', '{ not json');
const apps = listApps({ root: tmp });
const by = Object.fromEntries(apps.map((a) => [a.app, a]));

t('listApps: the folders under apps/ with an npm build script, with what each bakes', () => {
  assert.deepEqual(names(apps), ['baked', 'partial', 'plain', 'retired', 'with-assets']);
  assert.deepEqual(by.baked, { app: 'baked', dir: 'apps/baked', bake: true, assets: false, archived: false, builtBy: '' });
  assert.deepEqual([by['with-assets'].bake, by['with-assets'].assets], [true, true]);
  assert.equal(by.partial.bake, false);
  assert.equal(by.plain.bake, false);
  assert.equal(by.retired.archived, true);
  assert.deepEqual(listApps({ root: join(tmp, 'nowhere') }), []);
});

t('an app is touched by a file under its own folder, and only its own', () => {
  assert.deepEqual(names(touchedApps(['apps/plain/app/page.tsx'], apps)), ['plain']);
  assert.deepEqual(names(touchedApps(['apps/partial/src/main.tsx', './apps/baked/index.html'], apps)), ['baked', 'partial']);
  assert.deepEqual(names(touchedApps(['apps/baked-not/x.ts', 'apps/no-build/t.mjs', 'apps/gradle-app/build.gradle.kts'], apps)), []);
  assert.equal(touches('apps/plain/x', by.plain), 'own');
  assert.equal(touches('apps/plain', by.plain), '');
});

t('a change to framework/core|react|ui|schemas|libs touches every app that bakes the framework', () => {
  for (const d of BAKED) assert.deepEqual(names(touchedApps([`framework/${d}/deep/x.ts`], apps)), ['baked', 'with-assets'], d);
  const [a] = touchedApps(['README.md', 'framework/schemas/a.json'], apps);
  assert.deepEqual([a.how, a.why], ['framework', 'framework/schemas/a.json']);
});

t('framework/assets touches only the apps that ship the shared assets; the rest of framework/ touches none', () => {
  assert.deepEqual(names(touchedApps(['framework/assets/icons/a.svg'], apps)), ['with-assets']);
  for (const f of ['framework/cli/axf.mjs', 'framework/spec/check-x.mjs', 'framework/android/a.kt', 'framework/corelike/x.ts', 'deploy/x.sh', '_claude/x.md', 'docs/a.md'])
    assert.deepEqual(touchedApps([f], apps), [], f);
});

t('an archived app is built only for its own files', () => {
  assert.deepEqual(names(touchedApps(['apps/retired/src/App.tsx'], apps)), ['retired']);
  assert.ok(!names(touchedApps(['framework/core/x.ts', ...SELF, '*'], apps)).includes('retired'));
  assert.ok(!names(touchedApps(['*'], apps)).includes('retired'));
});

t('no changed-file list, or a change to the job or this tool: every app', () => {
  const all = ['baked', 'partial', 'plain', 'with-assets'];
  assert.deepEqual(names(touchedApps(['*'], apps)), all);
  for (const f of SELF) assert.deepEqual(names(touchedApps([f], apps)), all, f);
  assert.deepEqual(touchedApps([], apps), []);
  assert.deepEqual(touchedApps(null, apps), []);
});

t('own files win as the reason over the framework', () => {
  const [a] = touchedApps(['framework/core/x.ts', 'apps/baked/src/App.tsx'], apps.filter((x) => x.app === 'baked'));
  assert.deepEqual([a.how, a.why], ['own', 'apps/baked/src/App.tsx']);
});

t('buildMatrix: { app, dir, bake, assets } per app, without the apps another job builds', () => {
  assert.deepEqual(buildMatrix(['framework/libs/x.ts', 'apps/plain/a.ts'], apps), [
    { app: 'baked', dir: 'apps/baked', bake: true, assets: false },
    { app: 'plain', dir: 'apps/plain', bake: false, assets: false },
    { app: 'with-assets', dir: 'apps/with-assets', bake: true, assets: true },
  ]);
  const elsewhere = apps.map((a) => (a.app === 'baked' ? { ...a, builtBy: 'console' } : a));
  assert.deepEqual(names(buildMatrix(['*'], elsewhere)), ['partial', 'plain', 'with-assets']);
  assert.deepEqual(names(touchedApps(['*'], elsewhere)), ['baked', 'partial', 'plain', 'with-assets']);
});

rmSync(tmp, { recursive: true, force: true });

// ------------------------------------------------------------------ this repo

const real = listApps();
t('this repo: the X Gallery mockup and the demo site are built before a change lands', () => {
  const m = (files) => names(buildMatrix(files, real));
  assert.ok(m(['apps/xgallery-mockup/src/sample/index.ts']).includes('xgallery-mockup'));
  assert.deepEqual(m(['apps/xgallery-mockup/src/sample/index.ts']), ['xgallery-mockup']);
  for (const d of BAKED) assert.ok(m([`framework/${d}/x.ts`]).includes('xgallery-mockup'), `framework/${d} → the mockup`);
  assert.deepEqual(m(['apps/demo/src/App.tsx']), ['demo']);
  assert.ok(m(['*']).includes('xgallery-mockup') && m(['*']).includes('demo'));
  const mockup = real.find((a) => a.app === 'xgallery-mockup');
  assert.equal(mockup.bake, true, 'the mockup is re-baked first, as xgallery-mockup.yml does before it publishes');
});

t('this repo: every app with an npm build is built by this job or by the job BUILT_BY names', () => {
  assert.ok(real.length >= 5);
  for (const [app] of Object.entries(BUILT_BY)) assert.ok(real.some((a) => a.app === app), `${app} is an app`);
  for (const a of real) assert.equal(buildMatrix([`${a.dir}/package.json`], real).some((x) => x.app === a.app), !a.builtBy, a.app);
  // npm ci needs a lockfile
  for (const a of real.filter((x) => !x.builtBy)) assert.doesNotThrow(() => readFileSync(join(ROOT, a.dir, 'package-lock.json')), `${a.app} has a package-lock.json`);
});

t('CLI: a dry run lists the touched apps; matrix prints one apps=<json> line', () => {
  const run = (...args) => spawnSync('node', [CLI, ...args], { cwd: ROOT, encoding: 'utf8' });
  const dry = run('apps/xgallery-mockup/index.html');
  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual(names(JSON.parse(dry.stdout)), ['xgallery-mockup']);
  const mx = run('matrix', '--event', 'workflow_dispatch', '--ref', 'main');   // by hand on main: every app
  assert.equal(mx.status, 0, mx.stderr);
  const lines = mx.stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^apps=\[/);
  assert.deepEqual(JSON.parse(lines[0].slice(5)), buildMatrix(['*'], real));
});

// ------------------------------------------------------------------ the workflow

const y = readFileSync(join(ROOT, '.github/workflows/android.yml'), 'utf8');
const job = (id) => { const at = y.indexOf(`\n  ${id}:\n`); assert.ok(at >= 0, `job ${id}`); const next = y.slice(at + 1).search(/\n  [a-z][a-z0-9-]*:\n/); return y.slice(at, next < 0 ? y.length : at + 1 + next); };

t('android.yml: ci-scope lists the touched apps as its `apps` output', () => {
  const b = job('ci-scope');
  assert.match(b, /\n      apps: \$\{\{ steps\.apps\.outputs\.apps \}\}/);
  assert.match(b, /- id: apps\n\s+run: node framework\/cli\/ci-touched-apps\.mjs matrix --event "\$\{\{ github\.event_name \}\}" --ref "\$\{\{ github\.ref_name \}\}" --before "\$\{\{ github\.event\.before \}\}" >> "\$GITHUB_OUTPUT"/);
});

t('android.yml: app-builds re-bakes, installs with npm ci and builds each touched app; one failed app fails the run', () => {
  const b = job('app-builds');
  assert.match(b, /needs: ci-scope\n/);
  assert.match(b, /if: \$\{\{ needs\.ci-scope\.outputs\.mode != 'main-skip' && needs\.ci-scope\.outputs\.apps != '' && needs\.ci-scope\.outputs\.apps != '\[\]' \}\}/);
  assert.match(b, /include: \$\{\{ fromJSON\(needs\.ci-scope\.outputs\.apps\) \}\}/);
  assert.match(b, /fail-fast: false/);
  assert.doesNotMatch(b, /continue-on-error/);
  const bake = b.indexOf(`for d in ${BAKED.join(' ')}; do cp -r ../../framework/$d src/axf/; done`);
  const install = b.indexOf('run: npm ci'); const build = b.indexOf('run: npm run build');
  assert.ok(bake > 0 && bake < install && install < build, 're-bake, then npm ci, then npm run build');
  assert.match(b, /if: \$\{\{ matrix\.bake \}\}/);
  assert.match(b, /matrix\.assets[^\n]*shared-assets\.mjs bake \./);
  assert.equal([...b.matchAll(/working-directory: \$\{\{ matrix\.dir \}\}/g)].length, 3);
});

t('android.yml: the apps left out of the matrix are built by the job BUILT_BY names', () => {
  for (const [app, id] of Object.entries(BUILT_BY)) {
    const steps = job(id).split(/\n      - /).filter((s) => s.includes(`working-directory: apps/${app}\n`) && /npm run build/.test(s));
    assert.ok(steps.length >= 1, `the ${id} job builds apps/${app}`);
  }
});

console.log(`ci-touched-apps: ${n} checks passed`);
