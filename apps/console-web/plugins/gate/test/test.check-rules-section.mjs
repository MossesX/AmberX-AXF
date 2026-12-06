#!/usr/bin/env node
/**
 * CI conventions in the Build rules tab (web/CheckRulesSection.tsx + web/check-rules-core.mjs). The check-rules route
 * (GET /api/plugins/build-orchestrator/check-rules, check-rules@1) is mocked here: a full list and a path-cut answer
 * (?paths=, selectFor's shape). Checks the rows, the grouping by path, the search, what a path must pass, and that the
 * section is mounted in the Build rules view, reads only that route, uses the DataGrid and framework controls, tokens
 * only, and carries its console-control targets.
 *   node apps/console-web/plugins/gate/test/test.check-rules-section.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '../web');
const core = await import('../web/check-rules-core.mjs');

const LIST = {
  ok: true, paths: [], $axf: 'check-rules@1',
  checks: [
    { id: 'plugin-pages', file: 'framework/cli/check-plugin-pages.mjs', command: 'node framework/cli/check-plugin-pages.mjs', applies: ['apps/console-web/plugins/**'], rules: [{ text: "A console plugin's page lives under its web/ folder.", pattern: 'apps/console-web/plugins/*/web/**' }], generates: [] },
    { id: 'settings-interface', file: 'framework/spec/check-settings-interface.mjs', command: 'node framework/spec/check-settings-interface.mjs', applies: ['apps/console-web/plugins/*/settings.json'], rules: [{ text: 'Every setting has a generated default.', pattern: 'apps/console-web/plugins/*/settings.json' }, { text: 'Defaults are regenerated, never hand-written.', pattern: 'apps/console-web/plugins/*/settings.json' }], generates: [{ command: 'node framework/cli/settings-defaults.mjs', outputs: ['apps/console-web/plugins/*/assets/settings/**'] }] },
    { id: 'theme', file: 'framework/cli/check-theme.mjs', command: 'node framework/cli/check-theme.mjs', applies: ['**/*.css', '**/*.tsx'], rules: [{ text: 'Colours and sizes come from --fx-* tokens.', pattern: '' }, { text: 'No var() fallbacks.', pattern: '**/*.css' }], generates: [], heavy: true },
  ],
  generators: [{ command: 'node framework/cli/settings-defaults.mjs', outputs: ['apps/console-web/plugins/*/assets/settings/**'], checks: ['settings-interface'] }],
  missing: [], problems: [],
};
const FOR_PAGE = {
  ok: true, $axf: 'check-rules@1', paths: ['apps/console-web/plugins/x-gallery/Page.tsx'],
  checks: [{ ...LIST.checks[0], paths: ['apps/console-web/plugins/x-gallery/Page.tsx'] }, { ...LIST.checks[2], paths: ['apps/console-web/plugins/x-gallery/Page.tsx'] }],
  generators: [],
  rules: [
    { text: 'Colours and sizes come from --fx-* tokens.', pattern: '', check: 'theme', command: 'node framework/cli/check-theme.mjs', direct: false },
    { text: "A console plugin's page lives under its web/ folder.", pattern: 'apps/console-web/plugins/*/web/**', check: 'plugin-pages', command: 'node framework/cli/check-plugin-pages.mjs', direct: false },
  ],
};

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t('one row per rule: text, path or pattern, check id, command', () => {
  const rows = core.ruleRows(LIST);
  assert.equal(rows.length, 5);
  const page = rows.find((r) => r.check === 'plugin-pages');
  assert.deepEqual({ text: page.text, pattern: page.pattern, check: page.check, command: page.command }, { text: LIST.checks[0].rules[0].text, pattern: 'apps/console-web/plugins/*/web/**', check: 'plugin-pages', command: 'node framework/cli/check-plugin-pages.mjs' });
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, 'row ids are unique');
  for (const r of rows) assert.match(r.id, /^[a-z0-9.-]+$/, 'row ids are console-control safe');
  assert.deepEqual(core.ruleRows(null), []);
});

t('heavy checks show the command the pre-flight runs (through the heavy lock)', () => {
  const theme = core.ruleRows(LIST).find((r) => r.check === 'theme');
  assert.equal(core.runCommand(theme), 'node framework/cli/agent-slots.mjs heavy -- node framework/cli/check-theme.mjs');
  assert.equal(core.runCommand({ command: 'node a.mjs' }), 'node a.mjs');
});

t('grouped by path or pattern, "Every change" last', () => {
  const groups = core.groupRows(core.ruleRows(LIST));
  assert.deepEqual(groups.map((g) => g.title), ['**/*.css', 'apps/console-web/plugins/*/settings.json', 'apps/console-web/plugins/*/web/**', 'Every change']);
  assert.equal(groups[1].rows.length, 2);
  assert.equal(new Set(groups.map((g) => g.id)).size, groups.length);
});

t('search matches every word across text, path, check and command', () => {
  const rows = core.ruleRows(LIST);
  assert.deepEqual(core.searchRows(rows, 'under its web').map((r) => r.check), ['plugin-pages']);
  assert.deepEqual(core.searchRows(rows, 'SETTING HAS default').map((r) => r.text), ['Every setting has a generated default.']);
  assert.equal(core.searchRows(rows, '').length, rows.length);
  assert.equal(core.searchRows(rows, 'nothing-like-this').length, 0);
});

t('a path shows what a step touching it must pass (the server\'s selection, as given)', () => {
  const rows = core.ruleRows(FOR_PAGE);
  assert.deepEqual(rows.map((r) => r.check), ['theme', 'plugin-pages']);
  assert.equal(rows.find((r) => r.check === 'theme').heavy, true, 'heavy comes from the check');
  assert.equal(rows.find((r) => r.check === 'plugin-pages').file, 'framework/cli/check-plugin-pages.mjs');
  const must = core.mustPass(FOR_PAGE);
  assert.deepEqual(must.checks.map((c) => c.id), ['plugin-pages', 'theme']);
  assert.match(must.checks[1].command, /agent-slots\.mjs heavy -- /);
  const settings = core.mustPass({ ...FOR_PAGE, generators: LIST.generators });
  assert.deepEqual(settings.generators, [{ command: 'node framework/cli/settings-defaults.mjs', outputs: ['apps/console-web/plugins/*/assets/settings/**'] }]);
});

t('the Path box sends only repo paths', () => {
  assert.equal(core.cleanPath(' ./apps/console-web/plugins/x/web/Page.tsx '), 'apps/console-web/plugins/x/web/Page.tsx');
  assert.equal(core.cleanPath('/framework/cli'), 'framework/cli');
  assert.equal(core.cleanPath('--all'), '');
  assert.equal(core.cleanPath('../etc/passwd'), '');
  assert.equal(core.cleanPath(''), '');
});

const tsx = readFileSync(join(WEB, 'CheckRulesSection.tsx'), 'utf8');
const tab = readFileSync(join(WEB, 'BuildRulesTab.tsx'), 'utf8');
const code = tsx.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

t('mounted in the Build rules view', () => {
  assert.match(tab, /import \{ CheckRulesSection \} from '\.\/CheckRulesSection';/);
  assert.match(tab, /<CheckRulesSection \/>/);
});

t('reads only GET check-rules of the build orchestrator, with ?paths= for the Path box', () => {
  assert.match(code, /pluginFetch\(RULES_PLUGIN, path \? `check-rules\?paths=\$\{encodeURIComponent\(path\)\}` : 'check-rules'\)/);
  assert.match(tsx, /const RULES_PLUGIN = 'build-orchestrator'; \/\/ axf-plugin:build-orchestrator/);
  assert.doesNotMatch(code, /method:\s*'(POST|PUT|DELETE)'/, 'read-only');
});

t('DataGrid and framework controls only, tokens only', () => {
  assert.match(code, /<DataGrid<CheckRuleRow>/);
  assert.match(code, /from '@console\/axf\/libs\/datagrid'/);
  assert.doesNotMatch(code, /<(button|input|select|textarea|table)\b/, 'no raw controls');
  assert.doesNotMatch(code, /style=\{/, 'no inline styles');
  assert.doesNotMatch(code, /#[0-9a-fA-F]{3,8}\b|\b\d+px\b|rgba?\(|hsla?\(/, 'no literal colours or sizes');
  for (const m of code.matchAll(/var\((--[a-z0-9-]+)([^)]*)\)/g)) { assert.match(m[1], /^--fx-/); assert.equal(m[2], '', 'no var() fallbacks'); }
});

t('console-control targets: the section and each row', () => {
  assert.match(code, /data-axf-target="panel:gate\.check-rules"/);
  assert.match(code, /data-axf-target=\{`row:\$\{r\.id\}`\}/);
  assert.match(code, /data-axf-scope=\{`grid:\$\{GRID\}`\}/);
  assert.match(code, /const GRID = 'gate\.check-rules'/);
  assert.match(code, /address: 'setting:check-rules\.q'/);
  assert.match(code, /address: 'setting:check-rules\.path'/);
  assert.match(code, /role="toolbar" aria-label="CI conventions"/);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`not ok - ${name}\n  ${e.message}`); }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
