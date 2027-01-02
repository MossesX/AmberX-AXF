#!/usr/bin/env node
/**
 * Plugin wiring check (plugin-wiring@1): a piece a plugin made but never hooked up fails CI, named.
 *
 * Brett, Jan 2 2027: "What good is an app that doesn't work?" Build p-02640dac landed the RunPod app with its pieces
 * built and tested, but several were never called by the live console. This check stops that landing again. It runs
 * over every plugin of the new console (apps/devconsole/plugins/<folder>/plugin.json) and fails, naming the plugin and
 * the piece, for:
 *
 *   manifest  an exported `…MANIFEST` the plugin's own code, starting from its index.ts, never uses
 *   command   an exported command list (`…COMMANDS`, `…COMMAND_IDS`) nothing uses, or a command id in an exported
 *             manifest or command list that plugin.json does not declare (it would never be registered)
 *   tab       an exported tab (`create…Tab`, `…_TAB`, `…TAB_MANIFEST`) nothing uses
 *   table     an exported table name (`T_…`, `…_TABLE`) that plugin.json does not declare or nothing uses, a
 *             `table('x')` call on a table plugin.json does not declare, or a table plugin.json declares that no code
 *             names
 *   button    a press (`command: '…'` in code, `"command": "…"` in plugin.json) whose command is not registered: not
 *             in the plugin's plugin.json (nor the settings commands the loader makes), not another plugin's declared
 *             command, not one of the shell's own (`amberx.…`)
 *
 * "Uses" means: named in a file reached from index.ts through its imports (import lines and re-exports do not count as
 * a use), other than its own declaration. Tests (`*.test.*`, `*.proof.*`), `.ref` copies and node_modules are not
 * plugin code and are not read.
 *
 * It is static and reads only what is written as a literal: an id put together at run time is not checked (the
 * plugin's own tests cover that). It changes nothing.
 *
 *   node framework/cli/plugin-wiring-check.mjs [--root <plugins dir>] [--json]
 *
 * Exit 0 = every plugin wired (the still-open list below is printed on every run), 1 = a piece is not wired.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, '..', '..');
export const DEFAULT_ROOT = join(REPO, 'apps', 'devconsole', 'plugins');

/**
 * Pieces of plugins other than RunPod and Build Studio that this check named when it landed and that are still open.
 * Each is printed on every run with its reason and does not fail the run; remove a line once it is wired. RunPod and
 * Build Studio never get a line here. Key: `<plugin>:<kind>:<piece>`.
 */
export const STILL_OPEN = Object.freeze([
  // xgallery's upload screen (xgallery/upload.ts UPLOAD_COMMANDS) draws its presses, but plugin.json declares none of
  // their commands yet, so a press there runs nothing: its own code says "a later step registers them"
  ...['upload-pick', 'upload-start', 'upload-retry', 'upload-remove', 'upload-select', 'upload-select-all', 'upload-album', 'upload-close'].map((c) => Object.freeze({
    key: `xgallery:command:xgallery.${c}`,
    reason: 'xgallery upload screen: the press is drawn but the command is not in xgallery/plugin.json yet (left for a later xgallery step)',
  })),
]);
export const NEVER_EXCUSED = Object.freeze(['runpod', 'build-studio']);

/** Local ids the loader makes for every plugin's settings (framework/core/amberx-plugin-contract.ts SETTINGS_COMMANDS). */
const LOADER_COMMANDS = Object.freeze(['settings', 'settings.set', 'settings.reset']);
const SOURCE_RE = /\.(ts|tsx|mts|mjs|js)$/;
const NOT_CODE_RE = /\.(test|proof)\.|\.ref$|\.d\.ts$/;
const ID_RE = /^[a-z][a-z0-9.-]*$/;

/* ------------------------------------------------------------------ reading source */

/** The text with comments blanked (strings kept), so a name in a comment is not a use. Pure. */
export function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]; const d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const stop = e < 0 ? n : e + 2; out += src.slice(i, stop).replace(/[^\n]/g, ' '); i = stop; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; let j = i + 1;
      while (j < n && src[j] !== q) { if (src[j] === '\\') j++; if (q !== '`' && src[j] === '\n') break; j++; }
      out += src.slice(i, j + 1); i = j + 1; continue;
    }
    out += c; i++;
  }
  return out;
}

/** Import and re-export statements, taken out so naming a piece there is not a use. Pure. */
const IMPORT_STMT_RE = /\bimport\s+(?:type\s+)?[\s\S]*?\bfrom\s*['"][^'"]+['"]\s*;?|\bexport\s+(?:type\s+)?\{[^}]*\}\s*from\s*['"][^'"]+['"]\s*;?|\bexport\s+\*\s*(?:as\s+\w+\s*)?from\s*['"][^'"]+['"]\s*;?/g;
export const withoutImports = (text) => text.replace(IMPORT_STMT_RE, (m) => m.replace(/[^\n]/g, ' '));

const SPEC_RE = /\b(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

function resolveSpec(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec);
  const stem = base.replace(/\.(m?js)$/, '');
  for (const c of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${base}.mjs`, `${base}.js`, join(base, 'index.ts'), join(base, 'index.tsx'), join(base, 'index.mjs')]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (SOURCE_RE.test(e.name) && !NOT_CODE_RE.test(e.name)) out.push(p);
  }
  return out;
}

const lineOf = (text, at) => text.slice(0, at).split('\n').length;

/** The text of a `const NAME = …` body, up to its closing bracket at depth 0 or the end of the statement. Pure. */
export function bodyAt(text, from) {
  let depth = 0; let i = from; let q = null;
  for (; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth < 0) break; }
    else if ((c === ';' || c === '\n') && depth === 0 && i > from + 1 && /\S/.test(text.slice(from, i))) {
      // a new statement at depth 0 ends it (a line break only when the next line does not continue the expression)
      if (c === ';') break;
      const rest = text.slice(i + 1).match(/^\s*(\S)/);
      if (!rest || !/[.?:+\-*/|&,)\]}]/.test(rest[1])) break;
    }
  }
  return text.slice(from, i);
}

/* ------------------------------------------------------------------ one plugin */

/**
 * Read one plugin folder: its manifest, its code files, what index.ts reaches, and its exported pieces.
 * Returns null for a folder with no plugin.json.
 */
export function readPlugin(dir) {
  const mf = join(dir, 'plugin.json');
  if (!existsSync(mf)) return null;
  let manifest;
  try { manifest = JSON.parse(readFileSync(mf, 'utf8')); } catch (e) { return { dir, folder: dir.split(/[\\/]/).pop(), id: dir.split(/[\\/]/).pop(), broken: `plugin.json does not parse: ${e.message}` }; }
  const folder = dir.split(/[\\/]/).pop();
  const id = typeof manifest.id === 'string' && manifest.id ? manifest.id : folder;
  const files = walk(dir);
  const raw = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));
  const text = new Map(files.map((f) => [f, stripComments(raw.get(f))]));
  const entryName = typeof manifest.entry === 'string' && manifest.entry ? manifest.entry : 'index.ts';
  const entry = [join(dir, entryName), join(dir, 'index.ts'), join(dir, 'index.tsx'), join(dir, 'index.mjs')].find((f) => text.has(f)) ?? null;
  const reach = new Set();
  const todo = entry ? [entry] : [];
  while (todo.length) {
    const f = todo.pop();
    if (reach.has(f) || !text.has(f)) continue;
    reach.add(f);
    for (const m of text.get(f).matchAll(SPEC_RE)) { const r = resolveSpec(f, m[1]); if (r && text.has(r) && !reach.has(r)) todo.push(r); }
  }
  const commands = new Set((Array.isArray(manifest.commands) ? manifest.commands : []).map((c) => c && c.id).filter((x) => typeof x === 'string'));
  const tables = new Set((Array.isArray(manifest.tables) ? manifest.tables : []).map((t) => (typeof t === 'string' ? t : t && t.id)).filter((x) => typeof x === 'string'));
  return { dir, folder, id, manifest, files, raw, text, entry, reach, commands, tables };
}

const EXPORT_RE = /\bexport\s+(?:declare\s+)?(?:async\s+)?(const|let|function\*?|class)\s+([A-Za-z_$][\w$]*)/g;

/** What kind of piece an exported name is, by its name (null = not one this check follows). Pure. */
export function kindOf(name) {
  if (/^create\w*Tab$/.test(name) || /(^|_)TAB(_MANIFEST)?$/.test(name)) return 'tab';
  if (/MANIFEST$/.test(name)) return 'manifest';
  if (/(^|_)COMMANDS$|(^|_)COMMAND_IDS$/.test(name)) return 'command';
  if (/^T_[A-Z0-9_]+$|(^|_)TABLE$/.test(name)) return 'table';
  return null;
}

function usedOutsideDeclaration(p, name, declFile) {
  const re = new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g');
  for (const f of p.reach) {
    const count = (withoutImports(p.text.get(f)).match(re) || []).length;
    if (count > (f === declFile ? 1 : 0)) return true;
  }
  return false;
}

/**
 * Every piece of one plugin that is not wired: [{ plugin, kind, piece, file, line, why }]. `others` maps every plugin
 * id under the same root to its declared commands; `shell` is the set of the shell's own command ids. Pure on its input.
 */
export function checkPlugin(p, { others = new Map(), shell = new Set() } = {}) {
  const out = [];
  const add = (kind, piece, file, line, why) => out.push({ plugin: p.folder, kind, piece, file: file ? relative(REPO, file) : relative(REPO, join(p.dir, 'plugin.json')), line: line ?? 0, why });
  if (p.broken) { add('manifest', 'plugin.json', null, 0, p.broken); return out; }
  if (!p.entry) add('manifest', 'index.ts', null, 0, 'the plugin has no index.ts (or the entry its plugin.json names): nothing of it is loaded');
  const own = (cmd) => p.commands.has(cmd) || LOADER_COMMANDS.includes(cmd);
  const local = (cmd) => (cmd.startsWith(`${p.id}.`) ? cmd.slice(p.id.length + 1) : cmd);

  for (const [file, text] of p.text) {
    // exported pieces
    for (const m of text.matchAll(EXPORT_RE)) {
      const name = m[2]; const kind = kindOf(name);
      if (!kind) continue;
      const line = lineOf(text, m.index);
      const reached = p.reach.has(file);
      if (!reached || !usedOutsideDeclaration(p, name, file)) {
        add(kind, name, file, line, reached ? `exported but the plugin's own code (from index.ts) never uses it` : `exported from a file index.ts never imports`);
      }
      if (m[1] !== 'const') continue;
      const eq = text.indexOf('=', m.index + m[0].length);
      if (eq < 0) continue;
      const body = bodyAt(text, eq + 1);
      if (kind === 'table') {
        const v = body.match(/^\s*['"]([^'"]+)['"]\s*(?:as\s+const\s*)?$/);
        if (v && !p.tables.has(v[1])) add('table', `${name} = '${v[1]}'`, file, line, 'a table plugin.json does not declare (the shell refuses it)');
      }
      if (kind === 'manifest' || kind === 'command' || (kind === 'tab' && /MANIFEST$/.test(name))) {
        if (othersContract(p.raw?.get(file), m.index)) continue;
        const ids = [...body.matchAll(/\bid\s*:\s*['"]([a-z][a-z0-9.-]*)['"]/g)].map((x) => x[1]);
        // a flat map of names to ids (`{ open: 'tab.open', … }`): its values are the ids
        if (!ids.length && kind === 'command' && isFlatMap(body)) for (const x of body.matchAll(/[\w$'"]+\s*:\s*['"]([a-z][a-z0-9.-]*)['"]/g)) ids.push(x[1]);
        for (const cid of new Set(ids)) if (!own(local(cid))) add('command', `${p.id}.${local(cid)}`, file, line, `in ${name} but not a command in plugin.json, so it is never registered`);
      }
    }
    // table('x') on a table plugin.json does not declare
    for (const m of text.matchAll(/\.table\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (!p.tables.has(m[1])) add('table', m[1], file, lineOf(text, m.index), 'reached with table() but plugin.json does not declare it (the shell refuses it)');
    }
    // presses in code
    for (const m of text.matchAll(/(?<![\w$])command\s*:\s*(['"`])([^'"`$\n]+)\1/g)) {
      const why = unregistered(m[2], p, others, shell);
      if (why) add('button', m[2], file, lineOf(text, m.index), why);
    }
  }
  // presses in plugin.json (nav, desktop, widgets, tips, title bar…)
  for (const cmd of jsonCommands(p.manifest)) {
    const why = unregistered(cmd, p, others, shell);
    if (why) add('button', cmd, null, 0, `plugin.json: ${why}`);
  }
  // tables plugin.json declares that no code names
  const all = [...p.text.values()].join('\n');
  for (const t of p.tables) {
    if (!new RegExp(`['"\`]${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`).test(all)) add('table', t, null, 0, 'declared in plugin.json but no code of the plugin names it');
  }
  return out;
}

/** A body that is one flat object of plain values (no nested object or list). Pure. */
export function isFlatMap(body) {
  const code = body.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, "''");
  return (code.match(/\{/g) || []).length === 1 && !/\[/.test(code);
}

/**
 * The doc comment right above an export says the list names commands every (each, another, other) plugin has: it is
 * another plugin's contract (a tab plugin's own commands), so its ids are not this plugin.json's. The list itself must
 * still be used. Reads the original source, since comments are blanked in `text`. Pure on its input.
 */
const OTHERS_RE = /\b(?:every|each|another|other)\b[^.]*\bplugins?\b[^.]*\b(?:has|have|declares?|registers?)\b/i;
export function othersContract(raw, at) {
  if (typeof raw !== 'string') return false;
  const before = raw.slice(0, at).replace(/\s+$/, '');
  if (!before.endsWith('*/')) return false;
  const open = before.lastIndexOf('/**');
  return open >= 0 && OTHERS_RE.test(before.slice(open));
}

/** Every string under a `command` key anywhere in a manifest. Pure. */
export function jsonCommands(v, out = []) {
  if (Array.isArray(v)) { for (const x of v) jsonCommands(x, out); return out; }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (k === 'command' && typeof x === 'string') out.push(x);
      else if (k !== 'commands') jsonCommands(x, out);
    }
  }
  return out;
}

/** Why a press's command is not registered (null = it is). */
export function unregistered(cmd, p, others, shell) {
  if (!ID_RE.test(cmd)) return null; // not a command id (a label or a shell line): not a press this check reads
  const dot = cmd.indexOf('.');
  const head = dot < 0 ? '' : cmd.slice(0, dot);
  const tail = cmd.slice(dot + 1);
  if (head === 'amberx') return shell.has(cmd) ? null : `"${cmd}" is not one of the shell's commands`;
  if (head === p.id) return p.commands.has(tail) || LOADER_COMMANDS.includes(tail) ? null : `"${cmd}" is not a command in plugin.json`;
  if (head && others.has(head)) return others.get(head).has(tail) || LOADER_COMMANDS.includes(tail) ? null : `"${cmd}" is not a command of the plugin ${head}`;
  return p.commands.has(cmd) || LOADER_COMMANDS.includes(cmd) ? null : `"${cmd}" is not a command in plugin.json`;
}

/** The shell's own command ids: every `amberx.…` literal the framework core names, and `id:` entries the shell registers. */
export function shellCommands(core = join(REPO, 'framework', 'core')) {
  const out = new Set();
  if (!existsSync(core)) return out;
  for (const f of readdirSync(core)) {
    if (!SOURCE_RE.test(f) || NOT_CODE_RE.test(f)) continue;
    const t = stripComments(readFileSync(join(core, f), 'utf8'));
    for (const m of t.matchAll(/['"`](amberx\.[a-z0-9.-]+)['"`]/g)) out.add(m[1]);
    if (f.startsWith('amberx-')) for (const m of t.matchAll(/\bid\s*:\s*['"]([a-z][a-z0-9.-]*)['"]/g)) out.add(`amberx.${m[1]}`);
  }
  return out;
}

/** Check every plugin under a root. { plugins, findings, open, excused }. */
export function checkAll(root = DEFAULT_ROOT, { shell = shellCommands(), stillOpen = STILL_OPEN } = {}) {
  const dirs = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(root, e.name)) : [];
  const plugins = dirs.map(readPlugin).filter(Boolean);
  const others = new Map(plugins.filter((p) => !p.broken).map((p) => [p.id, p.commands]));
  const open = new Map(stillOpen.filter((o) => !NEVER_EXCUSED.includes(String(o.key).split(':')[0])).map((o) => [o.key, o.reason]));
  const findings = []; const excused = [];
  for (const p of plugins) {
    for (const f of checkPlugin(p, { others, shell })) {
      const key = `${f.plugin}:${f.kind}:${f.piece}`;
      if (open.has(key)) excused.push({ ...f, reason: open.get(key) }); else findings.push(f);
    }
  }
  return { plugins: plugins.map((p) => p.folder), findings, open: [...open].map(([key, reason]) => ({ key, reason })), excused };
}

function main(argv) {
  const at = argv.indexOf('--root');
  const root = at >= 0 ? resolve(argv[at + 1]) : DEFAULT_ROOT;
  const r = checkAll(root);
  if (argv.includes('--json')) { console.log(JSON.stringify(r, null, 2)); return r.findings.length ? 1 : 0; }
  console.log(`plugin-wiring@1: ${r.plugins.length} plugin(s) under ${relative(REPO, root) || root}`);
  if (r.open.length) {
    console.log(`Still open (${r.open.length}, listed in framework/cli/plugin-wiring-check.mjs STILL_OPEN):`);
    for (const o of r.open) console.log(`  - ${o.key}: ${o.reason}`);
  }
  if (!r.findings.length) { console.log('Every plugin is wired: no unused manifest, command, tab or table, and every press runs a registered command.'); return 0; }
  console.log(`Not wired (${r.findings.length}):`);
  for (const f of r.findings) console.log(`  ✗ ${f.plugin}: ${f.kind} ${f.piece} (${f.file}${f.line ? `:${f.line}` : ''}): ${f.why}`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
