#!/usr/bin/env node
// The apps a change touches, for CI to build before the change lands (android.yml, job `app-builds`).
//
// An app here is a folder under apps/ whose package.json has a `build` script (the Gradle apps are the android job's).
// A change touches an app when it changes a file under the app's folder, or when it changes the shared framework the
// app bakes: framework/core|react|ui|schemas|libs for an app whose src/axf holds a full copy of them, plus
// framework/assets for an app that also ships the shared assets (src/axf/assets). CI re-bakes src/axf in those apps
// before it builds, so a framework change that breaks an app fails the change, not the publish run after the merge.
//
// The changed-file list is ci-scope's (framework/cli/ci-scope.mjs changedFiles): the same base, the same shallow-clone
// rules, and "no answer" means every app. The apps the console job already builds (BUILT_BY) are listed but left out
// of the build matrix, so nothing is built twice.
//
//   ci-touched-apps.mjs matrix --event <e> --ref <r> [--before <sha>] [--base <sha>] [--head <sha>]
//                                   prints `apps=<json>` for $GITHUB_OUTPUT: [{ app, dir, bake, assets }]
//   ci-touched-apps.mjs list        every app CI can build: { app, dir, bake, assets, archived, builtBy }
//   ci-touched-apps.mjs <file>…     dry run: the apps those files touch (every app, with `why`)
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFiles } from './ci-scope.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

/** The framework folders an app bakes into src/axf (the copy CI re-makes before a build). */
export const BAKED = Object.freeze(['core', 'react', 'ui', 'schemas', 'libs']);
/** Apps another job of the workflow already builds, on the same change: app → job id. check-ci-touched-apps.mjs holds the workflow to it. */
export const BUILT_BY = Object.freeze({ 'console-web': 'console', molly: 'console', 'walkthrough-studio': 'console' });
/** A change to how the apps are listed or built is tried on every app. */
export const SELF = Object.freeze(['.github/workflows/android.yml', 'framework/cli/ci-touched-apps.mjs']);

const clean = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * Every app CI can build with `npm ci && npm run build`, by folder name:
 *   bake      src/axf holds all of BAKED: CI re-bakes it from framework/ first, and a framework change touches the app;
 *   assets    it also ships the shared assets (src/axf/assets): CI re-bakes them too;
 *   archived  ARCHIVED.md in the folder: built only when its own files change, never for a framework change;
 *   builtBy   the job that already builds it ('' = the app-builds job).
 */
export function listApps({ root = ROOT } = {}) {
  const base = join(root, 'apps');
  let names = [];
  try { names = readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return []; }
  const out = [];
  for (const app of names) {
    const dir = join(base, app);
    let pkg = null;
    try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')); } catch { continue; }
    if (!pkg?.scripts?.build) continue;
    const axf = join(dir, 'src/axf');
    out.push({
      app,
      dir: `apps/${app}`,
      bake: BAKED.every((d) => existsSync(join(axf, d))),
      assets: existsSync(join(axf, 'assets')),
      archived: existsSync(join(dir, 'ARCHIVED.md')),
      builtBy: BUILT_BY[app] || '',
    });
  }
  return out;
}

/** Why one file touches one app ('' = it does not): its own folder, the framework it bakes, or the app build job itself. */
export function touches(file, app) {
  const f = clean(file);
  if (f.startsWith(`${app.dir}/`)) return 'own';
  if (app.archived) return '';
  if (SELF.includes(f)) return 'ci';
  if (!app.bake) return '';
  const m = /^framework\/([^/]+)\//.exec(f);
  if (!m) return '';
  if (BAKED.includes(m[1])) return 'framework';
  return m[1] === 'assets' && app.assets ? 'framework' : '';
}

/**
 * The apps a list of changed files touches: each app with `why` (the first file that touched it) and `how`
 * (own | framework | ci | all). files ['*'] = no changed-file list: every app that is not archived.
 */
export function touchedApps(files, apps = listApps()) {
  const list = (files || []).map(clean).filter(Boolean);
  if (list[0] === '*') return apps.filter((a) => !a.archived).map((a) => ({ ...a, how: 'all', why: '*' }));
  const out = [];
  for (const a of apps) {
    let hit = null;
    for (const f of list) {
      const how = touches(f, a);
      if (how === 'own') { hit = { how, why: f }; break; }
      if (how && !hit) hit = { how, why: f };
    }
    if (hit) out.push({ ...a, ...hit });
  }
  return out;
}

/** The build matrix of the app-builds job: the touched apps no other job builds, as { app, dir, bake, assets }. */
export function buildMatrix(files, apps = listApps()) {
  return touchedApps(files, apps).filter((a) => !a.builtBy).map(({ app, dir, bake, assets }) => ({ app, dir, bake, assets: bake && assets }));
}

function main(argv) {
  const opt = (n, d = '') => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] ?? d : d; };
  const [cmd = 'help', ...rest] = argv;
  if (cmd === 'list') return console.log(JSON.stringify(listApps(), null, 2));
  if (cmd === 'matrix') {
    const event = opt('event'); const ref = opt('ref');
    // run by hand on main, or no base to compare with: every app (the same rule as ci-scope's parts)
    const everything = event === 'workflow_dispatch' && ref === 'main';
    const files = (everything ? null : changedFiles({ event, ref, before: opt('before'), base: opt('base'), head: opt('head'), say: (m) => console.error(`ci-touched-apps: ${m}`) })) || ['*'];
    const touched = touchedApps(files);
    for (const a of touched) console.error(`  ${a.app}: ${a.how}${a.why === '*' ? '' : ` (${a.why})`}${a.builtBy ? `; built by the ${a.builtBy} job` : ''}`);
    const matrix = buildMatrix(files);
    console.error(`ci-touched-apps: ${touched.length} app(s) touched, ${matrix.length} to build here: ${matrix.map((a) => a.app).join(', ') || 'none'}`);
    return console.log(`apps=${JSON.stringify(matrix)}`);
  }
  if (cmd === 'help' || cmd.startsWith('--')) return console.log('usage: ci-touched-apps.mjs matrix --event <e> --ref <r> [--before <sha>] [--base <sha>] [--head <sha>] | list | <file>…');
  console.log(JSON.stringify(touchedApps(argv), null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
