#!/usr/bin/env node
/**
 * settings-check@1 proven: for each thing the rule forbids, one example that passes and one that must fail.
 *
 *   npx -y tsx framework/core/settings-check.test.mjs
 *
 * Fails when:
 *   - an app or plugin that lists no settings and does not say why passes, or one that says why fails
 *   - a setting without a plain name, a default or a level passes
 *   - a plugin that draws a settings page of its own (a command, or code) passes; a word in a comment must not fail
 *   - a finding does not name the rule, what broke it, where, and how to fix it
 *   - a manifest that is not JSON is skipped instead of failed
 *   - this checkout itself breaks the rule: every app and plugin of the new console lists its settings or says why
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'; // axf-data: not data (a temporary checkout the test reads back and removes)
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FRAME, RULE, RULE_TITLE, check, manifestFindings, repoOwners, resultWords } from './settings-check.mjs';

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
ok('fails: a setting named after the framework\'s own Opens in', kinds(plugin({ settings: [setting({ key: 'placement' })] })).join() === 'no-list');
ok('an app is held to the same', kinds({ $axf: 'amberx-app@1', id: 'notes', name: 'Notes', plugins: [] }).join() === 'no-list' && kinds({ $axf: 'amberx-app@1', id: 'notes', name: 'Notes', plugins: [], settings: [setting()] }).length === 0);

/* ---- every setting has a plain name, a default and a level ---- */
ok('fails: no plain name', kinds(plugin({ settings: [setting({ label: 'rowHeight' })] })).join() === 'entry' && kinds(plugin({ settings: [setting({ label: '' })] })).join() === 'entry' && kinds(plugin({ settings: [setting({ label: 'row_height' })] })).join() === 'entry');
ok('fails: no default', (() => { const s = setting(); delete s.default; return kinds(plugin({ settings: [s] })).join() === 'entry'; })());
ok('fails: a default of another kind', kinds(plugin({ settings: [setting({ default: 'huge' })] })).join() === 'entry');
ok('fails: no level', (() => { const s = setting(); delete s.level; return kinds(plugin({ settings: [s] })).join() === 'entry'; })());
ok('fails: a level that is not one', kinds(plugin({ settings: [setting({ level: 'expert' })] })).join() === 'entry');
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
  const cli = spawnSync('npx', ['-y', 'tsx', fileURLToPath(new URL('./settings-check.mjs', import.meta.url)), '--root', dir], { encoding: 'utf8' });
  ok('the command ends 1 on a broken checkout and says why', cli.status === 1 && cli.stdout.includes('Rule broken'), `${cli.status} ${cli.stdout} ${cli.stderr}`);
} finally { rmSync(dir, { recursive: true, force: true }); }

/* ---- this checkout ---- */
const here = check(repoOwners());
ok('every app and plugin of the new console lists its settings or says why it has none', here.ok && here.checked >= 3, resultWords(here));

console.log(`settings-check: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
