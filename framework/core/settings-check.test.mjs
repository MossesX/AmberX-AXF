#!/usr/bin/env node
/**
 * settings-check@1 proven: for each thing the rule forbids, one example that passes and one that must fail.
 *
 *   npx -y tsx framework/core/settings-check.test.mjs
 *
 * Fails when:
 *   - an app or plugin that lists no settings and does not say why passes, or one that says why fails
 *   - a setting without a plain name or a default passes, or one with no level, or with one of the old four, fails
 *   - a plugin that draws a settings page of its own (a command, or code) passes; a word in a comment must not fail
 *   - a finding does not name the rule, what broke it, where, and how to fix it
 *   - a manifest that is not JSON is skipped instead of failed
 *   - an app or plugin that puts the shared look back on its page (a section called Appearance, a setting that is
 *     the skin or light or dark itself) passes, or a setting of its own that is only about looks fails; a host of
 *     the desktop that makes app settings that are not the desktop's passes
 *   - this checkout itself breaks the rule: every app and plugin of the new console lists its settings or says why
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'; // axf-data: not data (a temporary checkout the test reads back and removes)
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FRAME, RULE, RULE_TITLE, check, hostFindings, manifestFindings, repoHosts, repoOwners, resultWords } from './settings-check.mjs';

let failed = 0;
let passed = 0;
function ok(name, cond, detail = '') {
  if (cond) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

const setting = (more = {}) => ({ key: 'rowHeight', label: 'Row height', type: 'choice', options: ['compact', 'comfortable'], default: 'compact', level: 'simple', ...more });
const plugin = (more = {}) => ({ $axf: 'amberx-plugin@1', id: 'timer', label: 'Timer', version: '1.0.0', commands: [{ id: 'open', label: 'Open the timer' }], ...more });
const kinds = (m, code) => manifestFindings('apps/x/plugins/timer/plugin.json', m, code).map((f) => f.kind);

/* ---- lists its settings, or says why it has none ---- */
ok('passes: a plugin that lists its settings', kinds(plugin({ settings: [setting()] })).length === 0);
ok('passes: a plugin that says why it has none', kinds(plugin({ noSettings: 'It only shows the time and has nothing to choose.' })).length === 0);
ok('fails: no settings and no reason', kinds(plugin()).join() === 'no-list');
ok('fails: an empty list and no reason', kinds(plugin({ settings: [] })).join() === 'no-list');
ok('fails: a reason that is not a sentence', kinds(plugin({ noSettings: 'n/a' })).join() === 'no-list');
ok('fails: a list and a reason at once', kinds(plugin({ settings: [setting()], noSettings: 'It only shows the time and has nothing to choose.' })).join() === 'no-list');
ok('fails: a setting for where it opens (there is none any more), and one named after the framework\'s own Show on desktop', kinds(plugin({ settings: [setting({ key: 'placement' })] })).join() === 'entry' && kinds(plugin({ settings: [setting({ key: 'desktopIcon' })] })).join() === 'no-list');
ok('an app is held to the same', kinds({ $axf: 'amberx-app@1', id: 'notes', name: 'Notes', plugins: [] }).join() === 'no-list' && kinds({ $axf: 'amberx-app@1', id: 'notes', name: 'Notes', plugins: [], settings: [setting()] }).length === 0);

/* ---- every setting has a plain name and a default; a level is never asked for, and one from before is ignored ---- */
ok('fails: no plain name', kinds(plugin({ settings: [setting({ label: 'rowHeight' })] })).join() === 'entry' && kinds(plugin({ settings: [setting({ label: '' })] })).join() === 'entry' && kinds(plugin({ settings: [setting({ label: 'row_height' })] })).join() === 'entry');
ok('fails: no default', (() => { const s = setting(); delete s.default; return kinds(plugin({ settings: [s] })).join() === 'entry'; })());
ok('fails: a default of another kind', kinds(plugin({ settings: [setting({ default: 'huge' })] })).join() === 'entry');
ok('passes: no level (a new manifest names none)', (() => { const s = setting(); delete s.level; return kinds(plugin({ settings: [s] })).length === 0; })());
ok('passes: a level from before is read and ignored; one that never was a level fails', kinds(plugin({ settings: [setting({ level: 'administrator' })] })).length === 0 && kinds(plugin({ settings: [setting({ level: 'expert' })] })).join() === 'entry');
ok('fails: a key shipped in the manifest', kinds(plugin({ settings: [{ key: 'apiKey', label: 'Service key', type: 'secret', default: 'sk-abc', level: 'administrator' }] })).join() === 'entry');
ok('passes: one of every kind', kinds(plugin({ settings: [
  { key: 'a', label: 'Sound', type: 'boolean', default: true, level: 'simple' }, setting(),
  { key: 'c', label: 'Minutes', type: 'number', default: 5, min: 1, max: 60, level: 'basic' }, { key: 'd', label: 'Title', type: 'text', default: '', level: 'basic' },
  { key: 'e', label: 'Tint', type: 'color', default: '#2266cc', level: 'developer' }, { key: 'f', label: 'Quiet from', type: 'time', default: '22:00', level: 'developer' },
  { key: 'g', label: 'Days', type: 'list', default: [], level: 'developer' }, { key: 'h', label: 'Sound file', type: 'file', default: '', level: 'administrator' },
  { key: 'i', label: 'Service key', type: 'secret', default: '', level: 'administrator' },
] })).length === 0);

/* ---- no settings page of its own ---- */
const listed = plugin({ settings: [setting()] });
ok('passes: code that only reads its settings', kinds(listed, { 'index.ts': 'export const commands = { open: async (_a, ctx) => ({ rows: await ctx.settings.get("rowHeight") }) };\n' }).length === 0);
ok('passes: the words in a comment', kinds(listed, { 'index.ts': '// no SettingsPage here: the framework draws data-axf-settings\n/* drawSettings( is the page\'s */\nexport const commands = {};\n' }).length === 0);
ok('fails: a command that is a settings screen', kinds(plugin({ settings: [setting()], commands: [{ id: 'preferences', label: 'Preferences' }] })).join() === 'own-page' && kinds(plugin({ settings: [setting()], commands: [{ id: 'screen.options', label: 'Options' }] })).join() === 'own-page');
ok('fails: code that draws a settings screen', kinds(listed, { 'index.ts': 'export function SettingsPanel() { return null; }\n' }).join() === 'own-page' && kinds(listed, { 'ui/page.mjs': 'el.setAttribute("data-axf-settings", id);\n' }).join() === 'own-page');
ok('a test file of the plugin is not its code', kinds(listed, { 'timer.test.ts': 'const SettingsPanel = 1;\n' }).length === 0);
const f = manifestFindings('apps/x/plugins/timer/plugin.json', listed, { 'ui/page.mjs': '\n\nconst a = 1; drawSettings(a);\n' })[0];
ok('a finding names the rule, what broke it, where (file and line) and how to fix it', f.rule === RULE && f.where === 'apps/x/plugins/timer/ui/page.mjs:3' && /settings page of its own/.test(f.what) && /list the settings/.test(f.fix));

/* ---- on the desktop no page has Appearance ---- */
ok('passes: a setting of its own that only happens to be about looks', kinds(plugin({ settings: [setting(), setting({ key: 'chartColors', label: 'Chart colours', type: 'choice', options: ['warm', 'cool'], default: 'warm', section: 'Charts' }), { key: 'tint', label: 'Tint', type: 'color', default: '#2266cc', level: 'simple' }] })).length === 0);
ok('fails: a setting in a section called Appearance', kinds(plugin({ settings: [setting({ section: 'Appearance' })] })).join() === 'desktop-look' && kinds(plugin({ settings: [setting({ section: ' appearance ' })] })).join() === 'desktop-look');
ok('fails: a setting that is the skin, or light or dark, itself', kinds(plugin({ settings: [setting({ key: 'skin', label: 'Skin', options: ['harbor', 'meadow'], default: 'harbor' })] })).join() === 'desktop-look'
  && kinds(plugin({ settings: [setting({ key: 'side', label: 'Light or dark', options: ['light', 'dark'], default: 'light' })] })).join() === 'desktop-look'
  && kinds(plugin({ settings: [{ key: 'darkMode', label: 'Night colours', type: 'boolean', default: false, level: 'simple' }] })).join() === 'desktop-look');
ok('an app is held to the same', kinds({ $axf: 'amberx-app@1', id: 'notes', name: 'Notes', plugins: [], settings: [setting({ key: 'theme', label: 'Theme' })] }).join() === 'desktop-look');
const lookFinding = manifestFindings('apps/x/plugins/timer/plugin.json', plugin({ settings: [setting({ section: 'Appearance' })] }))[0];
ok('the finding says where the look is set instead', lookFinding.rule === RULE && /section called Appearance/.test(lookFinding.what) && /at the top of Settings/.test(lookFinding.fix));
const hostKinds = (code) => hostFindings('apps/x/server/', code).map((f) => f.kind);
ok('passes: a host that makes its app settings as the desktop\'s', hostKinds({ 'main.ts': 'const defaults = createAppSettings({ shell, desktop: true, assets });\n', 'desks.ts': 'const d = createAppSettings({\n  shell, desktop: true, assets: o.assets,\n  sections: async () => [],\n});\n' }).length === 0);
ok('fails: a host that makes app settings that are not the desktop\'s', hostKinds({ 'main.ts': 'const defaults = createAppSettings({ shell, assets });\n' }).join() === 'desktop-look' && hostKinds({ 'main.ts': 'const a = createAppSettings({ shell, desktop: true });\nconst b = createAppSettings({ shell });\n' }).join() === 'desktop-look' && hostKinds({ 'main.ts': 'const a = createAppSettings({ shell, desktop: false });\n' }).join() === 'desktop-look');
ok('a host\'s test, and the words in a comment, are not its code', hostKinds({ 'host.test.ts': 'createAppSettings({ shell });\n', 'main.ts': '// createAppSettings({ shell }) was how it was made\n' }).length === 0);
const hostFinding = hostFindings('apps/x/server/', { 'main.ts': '\nconst defaults = createAppSettings({ shell, assets });\n' })[0];
ok('the finding names the file and the line', hostFinding.where === 'apps/x/server/main.ts:2' && /Appearance on the desktop/.test(hostFinding.what) && /desktop: true/.test(hostFinding.fix));

/* ---- a checkout ---- */
const dir = mkdtempSync(join(tmpdir(), 'settings-check-'));
try {
  const put = (rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), typeof text === 'string' ? text : JSON.stringify(text)); }; // axf-data: not data (the temporary checkout)
  put('apps/shop/app.manifest.json', { $axf: 'amberx-app@1', id: 'shop', name: 'Shop', plugins: ['cart'], noSettings: 'Its screens are plugins, and each lists its own settings.' });
  put('apps/shop/plugins/cart/plugin.json', plugin({ id: 'cart', settings: [setting()] }));
  put('apps/shop/plugins/cart/index.ts', 'export const commands = {};\n');
  put('apps/old/plugins/legacy/plugin.json', { $axf: 'plugin@1', id: 'legacy' });
  let r = check(repoOwners(dir));
  ok('a sound checkout passes, and a plugin of another contract is not this rule\'s', r.ok && r.checked === 2 && r.$axf === FRAME, JSON.stringify(r));
  ok('passing says how many were checked', /2 app\(s\) and plugin\(s\)/.test(resultWords(r)));
  put('apps/shop/plugins/wish/plugin.json', plugin({ id: 'wish' }));
  put('apps/shop/plugins/broken/plugin.json', '{ not json');
  r = check(repoOwners(dir));
  ok('a plugin that lists none fails the checkout; one that is not JSON fails too, never skipped', !r.ok && r.checked === 4 && r.findings.length === 2 && r.findings.some((x) => /wish/.test(x.where)) && r.findings.some((x) => /broken/.test(x.where) && /not JSON/.test(x.what)));
  const said = resultWords(r);
  ok('failing names the rule in plain words, where, and the fix', said.includes(`Rule broken: ${RULE_TITLE}.`) && said.includes('apps/shop/plugins/wish/plugin.json') && said.includes('Fix: '));
  // a host of the desktop is part of the checkout: one that makes app settings that are not the desktop's fails it
  put('apps/shop/plugins/wish/plugin.json', plugin({ id: 'wish', settings: [setting()] }));
  put('apps/shop/plugins/broken/plugin.json', plugin({ id: 'broken', settings: [setting()] }));
  put('apps/shop/server/main.ts', 'const defaults = createAppSettings({ shell, desktop: true });\n');
  ok('a checkout whose host makes the desktop\'s app settings passes', check(repoOwners(dir), repoHosts(dir)).ok && repoHosts(dir).length === 1);
  put('apps/shop/server/main.ts', 'const defaults = createAppSettings({ shell });\n');
  r = check(repoOwners(dir), repoHosts(dir));
  ok('a checkout whose host does not fails, naming the host\'s file', !r.ok && r.findings.length === 1 && r.findings[0].kind === 'desktop-look' && r.findings[0].where === 'apps/shop/server/main.ts:1', JSON.stringify(r.findings));
  const cli = spawnSync('npx', ['-y', 'tsx', fileURLToPath(new URL('./settings-check.mjs', import.meta.url)), '--root', dir], { encoding: 'utf8' });
  ok('the command ends 1 on a broken checkout and says why', cli.status === 1 && cli.stdout.includes('Rule broken'), `${cli.status} ${cli.stdout} ${cli.stderr}`);
} finally { rmSync(dir, { recursive: true, force: true }); }

/* ---- this checkout ---- */
const here = check(repoOwners(), repoHosts());
ok('every app and plugin of the new console lists its settings or says why it has none, and none puts Appearance on a page on the desktop', here.ok && here.checked >= 3 && repoHosts().some((h) => h.where === 'apps/devconsole/server/'), resultWords(here));

console.log(`settings-check: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
