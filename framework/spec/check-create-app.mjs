#!/usr/bin/env node
/**
 * create-app (app shell): `axf create-app` makes a new app from the app-shell template and refuses to finish unless it
 * has the whole shell: landing + loading screen, settings (lib-settings), its own default app menu and nav named in the
 * manifest (app-menus@1), the default colour theme with its light / dark pair, and a voice-command registry.
 *
 *   node framework/spec/check-create-app.mjs     makes an app in a temp folder, checks every shell part, then checks
 *                                                that appShellReport names each part once it is taken away
 */
import { mkdtempSync, rmSync, readFileSync, writeFileSync, unlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_SHELL_NEEDS, appShellReport, createApp } from '../cli/build-engine.mjs';
import { auditAppMenus } from '../core/engines/app-menus-rules.mjs';

const FRAMEWORK = join(dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log(`  ✓ ${msg}`); else { failed++; console.error(`  ✗ ${msg}`); } };
const tmp = mkdtempSync(join(tmpdir(), 'axf-create-app-'));
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

try {
  const dir = join(tmp, 'app');
  const res = createApp({ dir, name: 'Shell Check', log: () => {} });
  ok(res.report.ok, 'the new app validates');
  ok(res.shell.applies && res.shell.missing.length === 0, `the new app has the whole shell (${APP_SHELL_NEEDS.join(', ')})`);

  const m = readJson(join(dir, 'axf.manifest.json'));
  ok(m.defaults['nav-menu'] === 'default-shell-check-nav' && m.defaults['app-menu'] === 'default-shell-check-appmenu', 'the manifest names its own nav + app menu');
  const own = ['nav-menu', 'app-menu'].flatMap((t) => readdirSync(join(dir, 'src/assets', t)).map((n) => readJson(join(dir, 'src/assets', t, n))));
  // The shared menus baked with every app are the framework's (never offered), not the app's own.
  const sharedIds = ['nav-menu', 'app-menu'].flatMap((t) => readdirSync(join(FRAMEWORK, 'assets', t)).map((n) => `${t}/${n.slice(0, -5)}`));
  const audit = auditAppMenus('shell-check', { defaults: m.defaults, ownAssets: own, sharedIds });
  ok(audit.errors.length === 0, `app-menus@1 audit passes${audit.errors.length ? `: ${audit.errors.join('; ')}` : ''}`);
  ok(m.defaults['color-theme'] === 'fresh-light' && m.defaults['theme-switch'] === 'fresh-day-night', 'starts on the framework default theme with its light / dark switch');

  let threw = false;
  try { createApp({ dir: join(tmp, 'other'), name: 'X', template: 'android-compose', log: () => {} }); } catch { threw = true; }
  ok(threw, 'create-app refuses a template without the app shell');

  // Take each part away and the report names it.
  const cut = (need, fn) => { const undo = fn(); const r = appShellReport(dir); ok(r.missing.some((x) => x.need === need), `missing ${need} is reported`); undo(); };
  const edit = (f, from, to) => () => { const p = join(dir, f); const t = readFileSync(p, 'utf8'); writeFileSync(p, t.replace(from, to)); return () => writeFileSync(p, t); };
  cut('loading', edit('src/App.tsx', '<Loading />', 'null'));
  cut('commands', () => { const p = join(dir, 'src/commands.ts'); const t = readFileSync(p, 'utf8'); unlinkSync(p); return () => writeFileSync(p, t); });
  cut('appMenu', edit('axf.manifest.json', '"default-shell-check-appmenu"', '"standard-desktop"'));
  cut('themes', edit('axf.manifest.json', '"color-theme": "fresh-light"', '"color-theme": "nebula"'));
  cut('settings', edit('src/App.tsx', "'./axf/libs/settings'", "'./axf/libs/other'"));
  ok(appShellReport(dir).missing.length === 0, 'restored app has the whole shell again');
} catch (e) {
  failed++;
  console.error(`  ✗ ${e.message}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `create-app: ${failed} failure(s)` : 'create-app: every new app is born with the app shell');
process.exit(failed ? 1 : 0);
