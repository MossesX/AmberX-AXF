#!/usr/bin/env node
/**
 * Build rule app-defaults: the one thing every app must have is its settings interface (Brett, Dec 24 2026: an app
 * can be nothing but its settings interface). A landing screen is the app's choice: it is checked only when the app
 * names one (manifest startView), and then it has to be a view the app really registers. What counts is decided by
 * core/engines/settings-iface-rules.mjs appDefaultsMissing over what framework/cli/build-engine.mjs appDefaultsReport finds.
 *
 * Checks every app in the repo (apps/**\/axf.manifest.json). Gaps that predate the check are listed in
 * app-defaults.baseline.json; a new gap fails, and so does a baseline entry that is fixed (take it out of the list),
 * so the list only ever shrinks.
 *
 *   node framework/spec/check-app-defaults.mjs [--json]
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appDefaultsReport } from '../cli/build-engine.mjs';
import { appDefaultsMissing } from '../core/engines/settings-iface-rules.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = join(dirname(fileURLToPath(import.meta.url)), 'app-defaults.baseline.json');
const json = process.argv.includes('--json');
const problems = [];

/** The app's gaps that count: no settings interface always; a landing screen only when the app names one. */
function report(dir) {
  const r = appDefaultsReport(dir);
  if (!r.applies) return r;
  let manifest = {};
  try { manifest = JSON.parse(readFileSync(join(dir, 'axf.manifest.json'), 'utf8')); } catch { /* validate reports it */ }
  return { ...r, missing: appDefaultsMissing(r.missing, manifest) };
}

// self-test: only the settings interface is asked of every app; a landing screen is checked when the app names one
{
  const t = mkdtempSync(join(tmpdir(), 'axf-app-defaults-'));
  try {
    mkdirSync(join(t, 'src/views'), { recursive: true });
    const manifest = (start) => writeFileSync(join(t, 'axf.manifest.json'), JSON.stringify({ $axf: 'manifest@1', app: { id: 't' }, framework: { template: 'react-ts' }, ...(start === undefined ? {} : { startView: start }) }));
    const needs = () => report(t).missing.map((x) => x.need).join();
    manifest('home');
    writeFileSync(join(t, 'src/App.tsx'), "const views = { home: { title: 'Home' } };\n");
    if (needs() !== 'settings') problems.push(`self-test: an app with no settings interface not caught (${needs()})`);
    manifest(undefined);
    writeFileSync(join(t, 'src/App.tsx'), 'export const App = () => null;\n');
    if (needs() !== 'settings') problems.push(`self-test: an app with no settings interface and no landing screen must fail for settings only (${needs()})`);
    writeFileSync(join(t, 'src/App.tsx'), "import { library } from './axf/libs/settings';\n");
    if (needs() !== '') problems.push(`self-test: an app that is only a settings interface must pass (${needs()})`);
    manifest('');
    if (needs() !== '') problems.push(`self-test: an empty startView is no landing screen, so nothing to check (${needs()})`);
    writeFileSync(join(t, 'src/App.tsx'), "import { library } from './axf/libs/settings';\nconst views = { home: { title: 'Home' } };\n");
    manifest('home');
    if (needs() !== '') problems.push(`self-test: a complete app reported ${needs()}`);
    manifest('nowhere');
    if (needs() !== 'landing') problems.push(`self-test: a landing screen the app does not have not caught (${needs()})`);
  } finally { rmSync(t, { recursive: true, force: true }); }
}

function appDirs(dir, depth = 0, out = []) {
  if (existsSync(join(dir, 'axf.manifest.json'))) { out.push(dir); return out; }
  if (depth >= 2) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'src') appDirs(join(dir, e.name), depth + 1, out);
  return out;
}

const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
const known = baseline.gaps ?? {};
const results = appDirs(join(ROOT, 'apps')).map((d) => ({ ...report(d), dir: relative(ROOT, d) }));
for (const r of results) {
  const allowed = known[r.dir] ?? [];
  for (const x of r.missing) if (!allowed.includes(x.need)) problems.push(`${r.dir}: ${x.message}`);
  for (const need of allowed) if (!r.missing.some((x) => x.need === need)) problems.push(`${r.dir}: has its ${need} now; take it out of framework/spec/app-defaults.baseline.json`);
}
for (const dir of Object.keys(known)) if (!results.some((r) => r.dir === dir)) problems.push(`${dir}: in app-defaults.baseline.json but not an app any more`);

if (json) console.log(JSON.stringify({ ok: !problems.length, problems, apps: results }, null, 2));
else {
  for (const p of problems) console.error(`✗ ${p}`);
  const checked = results.filter((r) => r.applies);
  if (!problems.length) console.log(`✓ app-defaults: ${checked.length} compiled app(s) have a settings interface, and a real landing screen where they name one (${Object.keys(known).length} known gap(s) in the baseline, ${results.length - checked.length} not compiled by the engine)`);
}
process.exitCode = problems.length ? 1 : 0;
