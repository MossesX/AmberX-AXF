/**
 * plugin-wiring@1 on made-up plugins in a scratch folder: an unused exported manifest, command, tab and table each
 * fail and are named; a press whose command is not registered fails and is named; a fully wired plugin passes; a
 * still-open line never excuses RunPod or Build Studio; the real plugins folder is read without a crash.
 *
 *   node framework/cli/plugin-wiring-check.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAll, checkPlugin, isFlatMap, kindOf, readPlugin, stripComments, withoutImports } from './plugin-wiring-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'plugin-wiring-'));
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  ok  ${name}`); };

function plugin(folder, manifest, files) {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ $axf: 'amberx-plugin@1', id: folder, label: folder, version: '0.1.0', ...manifest }, null, 2));
  for (const [name, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), body.replaceAll("'wired.", `'${folder}.`)); }
  return dir;
}
const SHELL = new Set(['amberx.open', 'amberx.settings.show']);
const findings = (folder, others = new Map()) => checkPlugin(readPlugin(join(root, folder)), { others, shell: SHELL });
const named = (list, kind, piece) => list.some((f) => f.kind === kind && f.piece === piece);

const WIRED_MANIFEST = {
  commands: [{ id: 'open', label: 'Open' }, { id: 'items.add', label: 'Add an item' }, { id: 'items.remove', label: 'Remove an item' }],
  tables: [{ id: 'items', label: 'Items' }],
  nav: { label: 'Wired', command: 'open' },
};
const WIRED = {
  'index.ts': [
    "import { ITEM_MANIFEST, ITEM_COMMANDS } from './items';",
    "import { createListTab } from './tabs/list';",
    "import { T_ITEMS } from './store';",
    '// ITEM_MANIFEST in a comment is not a use, nor is the import line above',
    'export const manifestCheck = () => ITEM_MANIFEST.length;',
    'export default { commands: { [ITEM_COMMANDS.add]: async (_a, ctx) => ctx.table(T_ITEMS), open: async () => createListTab() } };',
  ].join('\n'),
  'items.ts': [
    "export const ITEM_COMMANDS = Object.freeze({ add: 'items.add', remove: 'items.remove' });",
    "export const ITEM_MANIFEST = Object.freeze([",
    "  { id: 'items.add', label: 'Add an item', effect: 'change' },",
    "  { id: 'items.remove', label: 'Remove an item', effect: 'remove' },",
    ']);',
  ].join('\n'),
  'store.ts': "export const T_ITEMS = 'items';\n",
  'tabs/list.ts': [
    'export function createListTab() {',
    "  return { actions: [{ id: 'add', label: 'Add', command: 'wired.items.add' }, { id: 'open', label: 'Open', command: 'amberx.open' }, { id: 'gear', label: 'Settings', command: 'settings' }] };",
    '}',
  ].join('\n'),
  'items.test.ts': "export const UNUSED_TEST_MANIFEST = [{ id: 'nothing', label: 'x' }];\n",
};

console.log('plugin-wiring@1');

test('a fully wired plugin passes', () => {
  plugin('wired', WIRED_MANIFEST, WIRED);
  assert.deepEqual(findings('wired'), []);
});

test('an unused exported manifest fails and is named', () => {
  plugin('loose-manifest', WIRED_MANIFEST, { ...WIRED, 'extra.ts': "export const EXTRA_MANIFEST = Object.freeze([{ id: 'open', label: 'Open' }]);\n", 'index.ts': `${WIRED['index.ts']}\nimport './extra';` });
  const f = findings('loose-manifest');
  assert.ok(named(f, 'manifest', 'EXTRA_MANIFEST'), JSON.stringify(f));
  assert.equal(f.length, 1, JSON.stringify(f));
  assert.match(f[0].file, /loose-manifest\/extra\.ts$/);
});

test('a manifest in a file index.ts never imports fails and is named', () => {
  plugin('orphan-file', WIRED_MANIFEST, { ...WIRED, 'orphan.ts': "export const ORPHAN_MANIFEST = [];\n" });
  const f = findings('orphan-file');
  assert.ok(f.some((x) => x.piece === 'ORPHAN_MANIFEST' && /never imports/.test(x.why)), JSON.stringify(f));
});

test('an unused exported command list fails and is named', () => {
  plugin('loose-command', WIRED_MANIFEST, { ...WIRED, 'index.ts': `${WIRED['index.ts']}\nimport { MORE_COMMANDS } from './more';`, 'more.ts': "export const MORE_COMMANDS = Object.freeze({ add: 'items.add' });\n" });
  const f = findings('loose-command');
  assert.ok(named(f, 'command', 'MORE_COMMANDS'), JSON.stringify(f));
  assert.equal(f.length, 1, JSON.stringify(f));
});

test('a command in an exported manifest that plugin.json does not declare fails and is named', () => {
  const items = WIRED['items.ts'].replace("]);", "  { id: 'items.rename', label: 'Rename', effect: 'change' },\n]);");
  plugin('undeclared-command', WIRED_MANIFEST, { ...WIRED, 'items.ts': items });
  const f = findings('undeclared-command');
  assert.ok(named(f, 'command', 'undeclared-command.items.rename'), JSON.stringify(f));
  assert.equal(f.length, 1, JSON.stringify(f));
});

test('a flat command map with an undeclared id fails; a list documented as other plugins\' commands does not', () => {
  const items = WIRED['items.ts'].replace("remove: 'items.remove' }", "remove: 'items.remove', move: 'items.move' }");
  plugin('flat-map', WIRED_MANIFEST, {
    ...WIRED, 'items.ts': items,
    'index.ts': `${WIRED['index.ts']}\nimport { TAB_COMMANDS } from './contract';\nexport const tabScreen = (p) => \`\${p}.\${TAB_COMMANDS.screen}\`;`,
    'contract.ts': "/** The commands (local ids) every tab plugin has. */\nexport const TAB_COMMANDS = Object.freeze({ screen: 'tab.screen' });\n",
  });
  const f = findings('flat-map');
  assert.ok(named(f, 'command', 'flat-map.items.move'), JSON.stringify(f));
  assert.equal(f.length, 1, JSON.stringify(f));
});

test('an unused exported tab fails and is named', () => {
  plugin('loose-tab', WIRED_MANIFEST, { ...WIRED, 'tabs/chat.ts': "export const CHAT_TAB_MANIFEST = [];\nexport function createChatTab() { return {}; }\n", 'index.ts': `${WIRED['index.ts']}\nimport { createChatTab } from './tabs/chat';` });
  const f = findings('loose-tab');
  assert.ok(named(f, 'tab', 'createChatTab'), JSON.stringify(f));
  assert.ok(named(f, 'tab', 'CHAT_TAB_MANIFEST'), JSON.stringify(f));
  assert.equal(f.length, 2, JSON.stringify(f));
});

test('an unused exported table, an undeclared one and a declared one nobody names each fail and are named', () => {
  plugin('loose-table', { ...WIRED_MANIFEST, tables: [...WIRED_MANIFEST.tables, { id: 'ghost', label: 'Nobody reads this' }] }, {
    ...WIRED,
    'store.ts': "export const T_ITEMS = 'items';\nexport const NOTES_TABLE = 'notes';\nexport const readLog = (ctx) => ctx.table('log');\n",
    'index.ts': `${WIRED['index.ts']}\nimport { readLog } from './store';\nexport const log = readLog;`,
  });
  const f = findings('loose-table');
  assert.ok(named(f, 'table', 'NOTES_TABLE'), JSON.stringify(f));            // exported, never used
  assert.ok(named(f, 'table', "NOTES_TABLE = 'notes'"), JSON.stringify(f));   // and not in plugin.json
  assert.ok(named(f, 'table', 'log'), JSON.stringify(f));                     // table('log') not declared
  assert.ok(named(f, 'table', 'ghost'), JSON.stringify(f));                   // declared, never named
  assert.equal(f.length, 4, JSON.stringify(f));
});

test('a press whose command is not registered fails and is named (code and plugin.json)', () => {
  const tab = WIRED['tabs/list.ts'].replace("command: 'settings' }", "command: 'settings' }, { id: 'x', label: 'Export', command: 'wired2.items.export' }, { id: 's', label: 'Shell', command: 'amberx.nothing' }");
  plugin('wired2', { ...WIRED_MANIFEST, nav: { label: 'Wired', command: 'items.gone' } }, { ...WIRED, 'tabs/list.ts': tab.replace("'wired.items.add'", "'wired2.items.add'") });
  const f = findings('wired2');
  assert.ok(named(f, 'button', 'wired2.items.export'), JSON.stringify(f));
  assert.ok(named(f, 'button', 'amberx.nothing'), JSON.stringify(f));
  assert.ok(f.some((x) => x.kind === 'button' && x.piece === 'items.gone' && /^plugin\.json/.test(x.why)), JSON.stringify(f));
  assert.equal(f.length, 3, JSON.stringify(f));
});

test("a press on another plugin's command is checked against that plugin", () => {
  const tab = WIRED['tabs/list.ts'].replace("command: 'settings' }", "command: 'settings' }, { id: 'o', label: 'Other', command: 'other.show' }, { id: 'p', label: 'Other gone', command: 'other.gone' }");
  plugin('crosser', WIRED_MANIFEST, { ...WIRED, 'tabs/list.ts': tab.replace("'wired.items.add'", "'crosser.items.add'") });
  const f = findings('crosser', new Map([['other', new Set(['show'])]]));
  assert.ok(named(f, 'button', 'other.gone'), JSON.stringify(f));
  assert.equal(f.length, 1, JSON.stringify(f));
});

test('the still-open list excuses a named piece but never RunPod or Build Studio', () => {
  const only = mkdtempSync(join(tmpdir(), 'plugin-wiring-open-'));
  const mk = (folder) => { const d = join(only, folder); mkdirSync(d); for (const [n, b] of Object.entries({ 'plugin.json': JSON.stringify({ id: folder, commands: [] }), 'index.ts': "export const X_MANIFEST = [];\n" })) writeFileSync(join(d, n), b); };
  mk('elsewhere'); mk('runpod'); mk('build-studio');
  const r = checkAll(only, { shell: SHELL, stillOpen: [
    { key: 'elsewhere:manifest:X_MANIFEST', reason: 'left for its own step' },
    { key: 'runpod:manifest:X_MANIFEST', reason: 'must not excuse' },
    { key: 'build-studio:manifest:X_MANIFEST', reason: 'must not excuse' },
  ] });
  assert.deepEqual(r.findings.map((x) => x.plugin).sort(), ['build-studio', 'runpod']);
  assert.deepEqual(r.excused.map((x) => x.plugin), ['elsewhere']);
  assert.deepEqual(r.open.map((x) => x.key), ['elsewhere:manifest:X_MANIFEST']);
  rmSync(only, { recursive: true, force: true });
});

test('helpers: comments blanked with offsets kept, imports are not uses, kinds by name, flat maps', () => {
  const src = "a // X_MANIFEST\nb /* Y */ c 'http://x'";
  assert.equal(stripComments(src).length, src.length);
  assert.ok(!stripComments(src).includes('X_MANIFEST') && stripComments(src).includes("'http://x'"));
  assert.ok(!withoutImports("import { A_MANIFEST } from './a';\nexport { B } from './b';").includes('MANIFEST'));
  assert.equal(kindOf('POD_MANIFEST'), 'manifest');
  assert.equal(kindOf('PODS_TAB_MANIFEST'), 'tab');
  assert.equal(kindOf('createPowerTab'), 'tab');
  assert.equal(kindOf('TAB_COMMANDS'), 'command');
  assert.equal(kindOf('T_SETUPS'), 'table');
  assert.equal(kindOf('createStore'), null);
  assert.ok(isFlatMap(" Object.freeze({ a: 'x.y', b: '{' })"));
  assert.ok(!isFlatMap(' Object.freeze([{ id: I.a }])'));
});

test('the CLI names a failure and exits 1, and passes a wired root with exit 0', () => {
  const cli = join(HERE, 'plugin-wiring-check.mjs');
  const good = mkdtempSync(join(tmpdir(), 'plugin-wiring-good-'));
  const d = join(good, 'wired'); mkdirSync(join(d, 'tabs'), { recursive: true });
  writeFileSync(join(d, 'plugin.json'), JSON.stringify({ id: 'wired', ...WIRED_MANIFEST }));
  for (const [n, b] of Object.entries(WIRED)) writeFileSync(join(d, n), b);
  assert.match(execFileSync(process.execPath, [cli, '--root', good], { encoding: 'utf8' }), /Every plugin is wired/);
  let out = ''; let code = 0;
  try { execFileSync(process.execPath, [cli, '--root', root], { encoding: 'utf8' }); } catch (e) { out = String(e.stdout); code = e.status; }
  assert.equal(code, 1);
  assert.match(out, /loose-manifest: manifest EXTRA_MANIFEST/);
  rmSync(good, { recursive: true, force: true });
});

test('the real plugins folder is read without a crash and every finding names a plugin and a piece', () => {
  const r = checkAll();
  assert.ok(r.plugins.length > 0);
  for (const f of r.findings) assert.ok(f.plugin && f.kind && f.piece && f.why, JSON.stringify(f));
});

rmSync(root, { recursive: true, force: true });
console.log(`plugin-wiring@1: ${passed} passed`);
