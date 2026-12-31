/**
 * The AmberX test plugin: a small, real plugin that plugs in only through the plugin contract (amberx-plugin@1), so
 * the whole way in and out can be walked end to end: install, commands by tap and by voice, settings, a data table,
 * an event, asking for a plugin that is not there, turn off, uninstall with nothing left.
 *
 * It is one folder as a host would find it (`testPluginFolder()`): a manifest (`plugin.json`), one code file
 * (`index.ts`) and a way to load that code. The text of the code file is made from the very functions that run
 * (`testPluginFiles()`), so the contract check reads what is run and not a copy that could drift from it.
 *
 * What it uses is everything a plugin gets and nothing else: its settings, its one table (`notes`), its event
 * (`note.added`) and the shell's commands (`ask` runs any registered command and says what came back). It imports no
 * code (the contract's types only) and stores nothing by itself. It draws no frame: its manifest says what goes in
 * its title bar, the smallest its window may be, what must stay where it is and the settings style it starts with,
 * and its settings name no level.
 *
 * Used by `amberx-e2e.test.ts`. It is not installed anywhere by default: a host loads it only when asked to.
 *
 * Pure: no DOM, no React, no file system. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import type { PluginContext, PluginFolder, PluginManifest, PluginModule, PluginRun, PluginSource } from './amberx-plugin-contract';

/** The plugin's id, and so the name of its folder. */
export const TEST_PLUGIN_ID = 'amberx-test-plugin';
/** Its owner in the store on axHub: every row it saves is under this. */
export const TEST_PLUGIN_OWNER = `plugins/${TEST_PLUGIN_ID}`;
export const TEST_PLUGIN_TABLE = 'notes';
/** Heard by others as `amberx-test-plugin.note.added`. */
export const TEST_PLUGIN_EVENT = 'note.added';

/** Its `plugin.json`: everything it adds. Frozen, so no run can change what the next one installs. */
export const TEST_PLUGIN_MANIFEST: PluginManifest = deepFreeze({
  $axf: 'amberx-plugin@1',
  id: TEST_PLUGIN_ID,
  label: 'Test plugin',
  version: '1.0.0',
  description: 'Walks the plugin contract end to end: commands, settings, a data table, an event. Safe to install and remove.',
  icon: 'flask',
  // its frame, said and never drawn: the title bar's slots, the smallest its window may be, what stays where it is
  titleBar: {
    left: ['logo-name'],
    middle: [{ kind: 'title', value: 'Test notes' }],
    right: [{ kind: 'count', id: 'notes', label: 'Notes', value: 0, command: 'amberx-test-plugin.note.list' }, 'clock', 'account', 'gear'],
    looksOnly: ['account'],
  },
  window: { minSize: { w: 320, h: 240 } },
  layout: { keep: [{ piece: 'toolbar', reason: 'Add a note has to stay above the list it adds to.' }] },
  settingsStyle: 'agent-x',
  nav: { label: 'Test plugin', command: 'open', icon: 'flask', group: 'Tools' },
  commands: [
    { id: 'open', label: 'Open the test plugin', phrases: ['test plugin', 'open test plugin', 'show test plugin'], group: 'Test plugin' },
    { id: 'note.add', label: 'Add a test note', phrases: ['test plugin add note *', 'add test note *'], group: 'Notes' },
    { id: 'note.list', label: 'List the test notes', phrases: ['test plugin notes', 'list test notes', 'show test notes'], group: 'Notes' },
    { id: 'note.remove', label: 'Remove a test note', phrases: ['test plugin remove note *', 'remove test note *'], group: 'Notes' },
    { id: 'note.clear', label: 'Clear the test notes', phrases: ['clear test plugin notes', 'clear test notes'], group: 'Notes' },
    { id: 'ask', label: 'Ask another command', phrases: ['test plugin ask *'], group: 'Test plugin' },
  ],
  settings: [
    { key: 'greeting', label: 'Greeting', type: 'text', default: 'hello' },
    { key: 'loud', label: 'Loud', type: 'boolean', default: false },
    { key: 'limit', label: 'Note limit', type: 'number', default: 5 },
    { key: 'mode', label: 'Mode', type: 'choice', options: ['quiet', 'chatty'], default: 'quiet' },
  ],
  tables: [{ id: TEST_PLUGIN_TABLE, label: 'Test notes' }],
  events: [{ id: TEST_PLUGIN_EVENT, label: 'A test note was added' }],
  builtWith: { model: 'claude-fable-5-2', builtAt: '2026-12-22' },
});

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') { for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x); Object.freeze(v); }
  return v;
}

/* ================================================================== its code (what `index.ts` holds)
 *
 * Every function stands alone: it names nothing outside itself (the table and event names are written out), because
 * its own text is what the folder's code file is made of.
 */

const open: PluginRun = async (_args, ctx: PluginContext) => {
  const ids = await ctx.table('notes').rows();
  const s = await ctx.settings.all();
  return { screen: ctx.id, greeting: s.loud ? String(s.greeting).toUpperCase() : s.greeting, notes: ids.length, mode: s.mode };
};

const noteAdd: PluginRun = async (args, ctx: PluginContext) => {
  const text = String(args.text ?? args.words ?? '').trim();
  if (!text) throw Object.assign(new Error('a note needs words'), { code: 'invalid' });
  const table = ctx.table('notes');
  const ids = await table.rows();
  const limit = Number(await ctx.settings.get('limit'));
  if (ids.length >= limit) throw Object.assign(new Error(`the test plugin keeps ${limit} notes at most`), { code: 'invalid' });
  const next = ids.reduce((n, id) => Math.max(n, Number(id.slice(1)) || 0), 0) + 1;
  const id = `n${next}`;
  await table.put(id, { text });
  ctx.emit('note.added', { id, text });
  return { id, text, notes: ids.length + 1 };
};

const noteList: PluginRun = async (_args, ctx: PluginContext) => {
  const table = ctx.table('notes');
  const notes: Array<{ id: string; text: string }> = [];
  for (const id of await table.rows()) {
    const row = (await table.get(id)) as { text?: unknown } | null;
    notes.push({ id, text: String(row?.text ?? '') });
  }
  return { notes };
};

const noteRemove: PluginRun = async (args, ctx: PluginContext) => {
  const table = ctx.table('notes');
  const want = String(args.id ?? args.words ?? '').trim().toLowerCase();
  for (const id of await table.rows()) {
    const row = (await table.get(id)) as { text?: unknown } | null;
    if (id !== want && String(row?.text ?? '').toLowerCase() !== want) continue;
    await table.delete(id);
    return { removed: id };
  }
  throw Object.assign(new Error(`there is no test note "${want}"`), { code: 'not_available' });
};

const noteClear: PluginRun = async (_args, ctx: PluginContext) => {
  const table = ctx.table('notes');
  const ids = await table.rows();
  for (const id of ids) await table.delete(id);
  return { cleared: ids.length };
};

const ask: PluginRun = async (args, ctx: PluginContext) => {
  // the only way to anything that is not its own: a registered command, through the shell
  const command = String(args.command ?? args.words ?? '').trim();
  const r = await ctx.run(command, (args.args ?? {}) as Record<string, unknown>);
  return { asked: command, answered: r.ok, ...(r.ok ? {} : { code: r.code }) };
};

const RUNS: Readonly<Record<string, PluginRun>> = Object.freeze({
  open, 'note.add': noteAdd, 'note.list': noteList, 'note.remove': noteRemove, 'note.clear': noteClear, ask,
});

/** What the plugin's code exports: what each command of its manifest runs. A new object every load. */
export function testPluginModule(): PluginModule {
  return { commands: { ...RUNS } };
}

/** The text of the folder's code files, made from the functions that run, so the contract reads the real thing. */
export function testPluginFiles(): Record<string, string> {
  const runs = Object.entries(RUNS).map(([id, fn]) => `  ${JSON.stringify(id)}: ${fn.toString()},`);
  return {
    'index.ts': [
      '// The AmberX test plugin (amberx-plugin@1). Everything it adds is in plugin.json.',
      'export const commands = {',
      ...runs,
      '};',
      '',
    ].join('\n'),
  };
}

/** The plugin's folder as a host finds it: the manifest, the text of its code, and a way to load it. */
export function testPluginFolder(): PluginFolder {
  return { folder: TEST_PLUGIN_ID, manifest: TEST_PLUGIN_MANIFEST, files: testPluginFiles(), load: () => testPluginModule() };
}

/** A host's folders holding just the test plugin: what a plugin loader is given to load it. */
export const testPluginSource: PluginSource = () => [testPluginFolder()];
