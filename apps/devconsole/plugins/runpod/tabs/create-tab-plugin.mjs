#!/usr/bin/env node
/**
 * create-tab-plugin: the start of a new tab plugin of the RunPod app (runpod-tab@1).
 *
 *   node apps/devconsole/plugins/runpod/tabs/create-tab-plugin.mjs <name> [--label "AI Girlfriend"]
 *        [--description "…"] [--icon <icon name>] [--into <plugins folder>]
 *
 * It copies `template/` (plugin.json, index.ts, README.md) into a new plugin folder named <name>, next to the
 * RunPod app's own folder (or in `--into`), with the name filled in. The folder's name is the plugin's id. Nothing
 * else is touched: the host loads a new folder by itself, and the RunPod app finds it and lists it under Add tab.
 *
 * A developer's command, run from a terminal. The plugin never loads it, and it keeps no data: it makes the new
 * plugin's three files once, from the template, and is done.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const TEMPLATE_DIR = join(HERE, 'template');
/** Where a new tab plugin goes unless `into` says otherwise: the plugins folder the RunPod app's own folder is in. */
export const PLUGINS_DIR = resolve(HERE, '..', '..');
export const TEMPLATE_FILES = Object.freeze(['plugin.json', 'index.ts', 'README.md']);
/** The commands that make a plugin a tab (tabs/contract.ts, TAB_COMMANDS). */
const TAB_COMMANDS = ['tab', 'tab.screen', 'tab.open', 'tab.close'];
const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ICON_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** Ids that are taken: the shell's own and the app's. */
const TAKEN = ['amberx', 'runpod'];
const NAME_MAX = 60;
const LINE_MAX = 200;

const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
/** Words as they sit inside a quoted string of a code file: a quote in a name stays a name. */
const inCode = (v) => v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/`/g, '\\`').replace(/\$/g, '\\$');
const fillText = (text, tokens, how = (v) => v) => Object.entries(tokens).reduce((t, [k, v]) => t.replaceAll(`{{${k}}}`, how(v)), text);
const fillJson = (v, tokens) => (typeof v === 'string' ? fillText(v, tokens) : Array.isArray(v) ? v.map((x) => fillJson(x, tokens)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillJson(x, tokens)])) : v);

/** Put one new file down. It refuses a file that is already there: nothing is ever written over. */
function putFile(file, text) {
  const fd = openSync(file, 'wx');
  try { writeSync(fd, text); } finally { closeSync(fd); }
}

/**
 * Make a new tab plugin from the template. Answers `{ dir, id, label, files }`; throws a plain reason when it
 * cannot (a name that cannot be an id, a folder that is already there).
 */
export function createTabPlugin({ name, label, description, icon, into } = {}) {
  const id = oneLine(name);
  if (!id) throw new Error('Give the new tab plugin a name: it becomes its folder and its id (for example ai-girlfriend).');
  if (!ID_RE.test(id)) throw new Error(`"${id}" cannot be a plugin's name: use lower case letters, digits and dashes, starting with a letter (for example ai-girlfriend).`);
  if (TAKEN.includes(id)) throw new Error(`"${id}" is taken: pick another name.`);
  const shown = oneLine(label) || id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  if (shown.length > NAME_MAX) throw new Error(`Its name on screen is ${NAME_MAX} characters at most.`);
  const about = oneLine(description) || `${shown}: a RunPod tab with its own pod.`;
  if (about.length > LINE_MAX) throw new Error(`Its description is one line, ${LINE_MAX} characters at most.`);
  const glyph = oneLine(icon) || 'server';
  if (!ICON_RE.test(glyph)) throw new Error(`"${glyph}" is not an icon name: pick one from the framework's icon name list.`);
  const spoken = shown.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim() || id.replace(/-/g, ' ');

  const root = resolve(into ?? PLUGINS_DIR);
  if (!existsSync(root)) throw new Error(`There is no plugins folder at ${root}.`);
  const dest = join(root, id);
  if (existsSync(dest) && readdirSync(dest).length) throw new Error(`There is already a "${id}" folder in ${root}: pick another name.`);

  const tokens = { PLUGIN_ID: id, PLUGIN_NAME: shown, PLUGIN_SPOKEN: spoken, PLUGIN_DESCRIPTION: about, PLUGIN_ICON: glyph };
  // the manifest is filled as JSON, never as text: a quote in a name stays a name
  const manifest = fillJson(JSON.parse(readFileSync(join(TEMPLATE_DIR, 'plugin.json'), 'utf8')), tokens);
  const ids = new Set((manifest.commands ?? []).map((c) => c.id));
  const missing = TAB_COMMANDS.filter((c) => !ids.has(c));
  if (manifest.id !== id || missing.length) throw new Error(`The template is broken: its plugin.json ${manifest.id !== id ? 'does not take the new id' : `has no ${missing.join(', ')} command`}.`);

  mkdirSync(dest, { recursive: true });
  putFile(join(dest, 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`); // axf-data: not data (a new plugin's manifest, made once from the template)
  putFile(join(dest, 'index.ts'), fillText(readFileSync(join(TEMPLATE_DIR, 'index.ts'), 'utf8'), tokens, inCode));
  putFile(join(dest, 'README.md'), fillText(readFileSync(join(TEMPLATE_DIR, 'README.md'), 'utf8'), tokens));
  return { dir: dest, id, label: shown, files: [...TEMPLATE_FILES] };
}

const USAGE = 'Usage: node create-tab-plugin.mjs <name> [--label "Name on screen"] [--description "One line"] [--icon <icon name>] [--into <plugins folder>]';

function main(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { console.log(USAGE); return 0; }
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (!['label', 'description', 'icon', 'into'].includes(k)) { console.error(`--${k} is not an option.\n${USAGE}`); return 2; }
      if (argv[i + 1] === undefined) { console.error(`--${k} needs a value.\n${USAGE}`); return 2; }
      flags[k] = argv[++i];
    } else rest.push(a);
  }
  if (rest.length !== 1) { console.error(USAGE); return 2; }
  try {
    const made = createTabPlugin({ name: basename(rest[0]), ...flags });
    console.log(`Made the tab plugin "${made.label}" in ${made.dir}`);
    console.log(`  ${made.files.join(', ')}`);
    console.log('Next: say what its pod needs in index.ts (manifest), then draw its page (tab.screen).');
    console.log('It shows under Add tab in RunPod once the console has this folder. Nothing in the RunPod app changes.');
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
