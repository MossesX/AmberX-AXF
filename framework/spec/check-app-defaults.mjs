#!/usr/bin/env node
/**
 * Build rule app-defaults: every app the build engine compiles has its landing screen and its settings interface
 * (framework/cli/build-engine.mjs appDefaultsReport; init refuses a new app without them).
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

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = join(dirname(fileURLToPath(import.meta.url)), 'app-defaults.baseline.json');
const json = process.argv.includes('--json');
const problems = [];

// self-test: the report sees a missing settings interface and a startView no view answers to
{
  const t = mkdtempSync(join(tmpdir(), 'axf-app-defaults-'));
  try {
    mkdirSync(join(t, 'src/views'), { recursive: true });
    const manifest = (start) => writeFileSync(join(t, 'axf.manifest.json'), JSON.stringify({ $axf: 'manifest@1', app: { id: 't' }, framework: { template: 'react-ts' }, startView: start }));
    manifest('home');
    writeFileSync(join(t, 'src/App.tsx'), "const views = { home: { title: 'Home' } };\n");
    let r = appDefaultsReport(t);
    if (r.missing.map((x) => x.need).join() !== 'settings') problems.push(`self-test: missing lib-settings not caught (${JSON.stringify(r.missing)})`);
    writeFileSync(join(t, 'src/App.tsx'), "import { library } from './axf/libs/settings';\nconst views = { home: { title: 'Home' } };\n");
    r = appDefaultsReport(t);
    if (r.missing.length) problems.push(`self-test: a complete app reported ${JSON.stringify(r.missing)}`);
    manifest('nowhere');
    r = appDefaultsReport(t);
    if (r.missing.map((x) => x.need).join() !== 'landing') problems.push(`self-test: unknown startView not caught (${JSON.stringify(r.missing)})`);
    manifest('');
    r = appDefaultsReport(t);
    if (r.missing.map((x) => x.need).join() !== 'landing') problems.push('self-test: an empty startView not caught');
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
const results = appDirs(join(ROOT, 'apps')).map((d) => ({ ...appDefaultsReport(d), dir: relative(ROOT, d) }));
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
  if (!problems.length) console.log(`✓ app-defaults: ${checked.length} compiled app(s) have a landing screen and a settings interface (${Object.keys(known).length} known gap(s) in the baseline, ${results.length - checked.length} not compiled by the engine)`);
}
process.exitCode = problems.length ? 1 : 0;
