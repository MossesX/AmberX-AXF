#!/usr/bin/env node
/**
 * Every action is a command (Build Studio rule "Every action is a command", Brett, Dec 12 2026): every menu item,
 * right-click item and row action the console draws runs a registered action, so console-control@1 can reach it as
 * `function:<id>` (REST /api/console-control, MCP console_control_*, `axf console`, voice). An item whose action id no
 * code registers is a dead click for a finger and unreachable for voice.
 *
 * What is checked (the rest is covered elsewhere: page toolbars by framework/spec/check-page-toolbars.mts, the app
 * menu by apps/console-web/scripts/menu-reach.mts, buttons and settings by check-console-control.mjs):
 *   - `action: '<id>[:args]'` literals in the console's code (its src, its plugins' web parts, framework/react and
 *     framework/libs);
 *   - a file's own action helper: `const act = (verb, …) => \`<prefix>.${verb}…\`` makes every `act('<verb>'` call
 *     the action `<prefix>.<verb>`;
 *   - `action` fields of context-menu and app-menu assets (the console's and its plugins').
 * Each must name an action some code registers with a literal id (`….register('<id>'`), a standard action
 * (framework/core/engines/actions.ts) or an action ref the toolbars resolve (`handler:`, `command:`, `control:`).
 *
 *   node framework/cli/check-action-commands.mjs              check (CI): fails on any menu / row action with no command
 *   --json                                                     the findings as JSON;  --self-test   only the self-test
 * No baseline: there were none left when it landed (Dec 12 2026), so every finding is new.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const APP = join(ROOT, 'apps/console-web');
const CODE_DIRS = [join(APP, 'src'), join(APP, 'plugins'), join(ROOT, 'framework/react'), join(ROOT, 'framework/libs')];
/** Where actions are registered: the console's code plus the framework core (nav, dialog, swap… are the runtime's own). */
const REGISTER_DIRS = [...CODE_DIRS, join(ROOT, 'framework/core')];
const INVENTORY = join(APP, 'src/control/inventory.json');
const SKIP = new Set(['node_modules', 'dist', 'axf', 'server', '__tests__', 'shots', 'test-results']);
/** Action refs other checks resolve (toolbars) or that are not action ids. */
const REF_PREFIXES = ['handler:', 'command:', 'control:', 'http:', 'https:', 'mailto:'];

const rel = (p) => relative(ROOT, p).split('\\').join('/');
const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };

function* walk(dir, re) {
  if (!existsSync(dir)) return;
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n) || n.startsWith('.')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) yield* walk(p, re);
    else if (re.test(n) && !/\.(test|spec)\.tsx?$/.test(n) && !/\.d\.ts$/.test(n)) yield p;
  }
}

const lineOf = (src, i) => src.slice(0, i).split('\n').length;

/** Ids registered with a literal: `actions.register('id'`, `rt.actions.register("id"`, a local `on('id'` wrapper. */
export function registeredIn(src) {
  const out = new Set();
  for (const m of src.matchAll(/(?:\.register|\bon)\(\s*(['"])([\w.:-]+)\1/g)) out.add(m[2]);
  return out;
}

/** The standard action vocabulary (framework/core/engines/actions.ts → STANDARD_ACTIONS). */
export function standardActions(src = read(join(ROOT, 'framework/core/engines/actions.ts'))) {
  const block = src.slice(src.indexOf('STANDARD_ACTIONS'));
  return new Set([...block.slice(0, block.indexOf('\n};')).matchAll(/^\s+'([\w.-]+)':/gm)].map((m) => m[1]));
}

/** The action id a spec names (`id:arg:arg` → `id`); null for refs other checks own or that are not literal ids. */
export function actionId(spec) {
  if (!spec || REF_PREFIXES.some((p) => spec.startsWith(p)) || /[${}]/.test(spec)) return null;
  return spec.split(':')[0] || null;
}

/** The object literal `{ … }` that holds position `i` (bounded, so a stray brace never scans a whole file). */
function enclosingObject(src, i) {
  let a = i, depth = 0;
  for (; a > 0 && i - a < 600; a--) { const c = src[a]; if (c === '}') depth++; else if (c === '{') { if (!depth) break; depth--; } }
  let b = i; depth = 0;
  for (; b < src.length && b - i < 600; b++) { const c = src[b]; if (c === '{') depth++; else if (c === '}') { if (!depth) break; depth--; } }
  return src.slice(a, b + 1);
}

/** Every action a source file uses as a menu / row action: [{ id, spec, line }]. */
export function usedIn(src) {
  const out = [];
  for (const m of src.matchAll(/\baction:\s*(['"])([^'"\n]+)\1/g)) {
    // a menu or row item: the object literal around it has a label (bulk payloads, wire bodies and props don't)
    if (!/\blabel\b/.test(enclosingObject(src, m.index))) continue;
    const id = actionId(m[2]);
    if (id) out.push({ id, spec: m[2], line: lineOf(src, m.index) });
  }
  // a file's own helper: const act = (verb, …) => `prefix.${verb}…`
  const helper = /const\s+(\w+)\s*=\s*\(\s*(\w+)\b[^=]*?=>\s*`([\w.-]+)\.\$\{\2\}/.exec(src);
  if (helper) {
    const [, fn, , prefix] = helper;
    for (const m of src.matchAll(new RegExp(`\\b${fn}\\(\\s*(['"])([\\w-]+)\\1`, 'g'))) out.push({ id: `${prefix}.${m[2]}`, spec: `${fn}('${m[2]}', …)`, line: lineOf(src, m.index) });
  }
  return out;
}

/** `action` fields anywhere in a context-menu / app-menu asset. */
function assetActions(file) {
  const out = [];
  let doc;
  try { doc = JSON.parse(read(file)); } catch { return out; }
  if (!['context-menu', 'app-menu'].includes(doc?.type)) return out;
  const visit = (v) => {
    if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') {
      if (typeof v.action === 'string') { const id = actionId(v.action); if (id) out.push({ id, spec: v.action, line: 1 }); }
      Object.values(v).forEach(visit);
    }
  };
  visit(doc.data);
  return out;
}

export function scan() {
  const code = CODE_DIRS.flatMap((d) => [...walk(d, /\.tsx?$/)]);
  const known = standardActions();
  for (const f of REGISTER_DIRS.flatMap((d) => [...walk(d, /\.(tsx?|mjs)$/)])) for (const id of registeredIn(read(f))) known.add(id);
  // what the console-control inventory already reaches as function:<id>
  try { for (const t of JSON.parse(read(INVENTORY)).targets ?? []) if (t.kind === 'function' && t.id) known.add(t.id); } catch { /* no inventory yet */ }
  const findings = [];
  for (const f of code) for (const u of usedIn(read(f))) if (!known.has(u.id)) findings.push({ file: rel(f), line: u.line, id: u.id, spec: u.spec });
  const assets = [...walk(join(APP, 'src/assets'), /\.json$/), ...[...walk(join(APP, 'plugins'), /\.json$/)].filter((p) => /\/assets\/(context-menu|app-menu)\//.test(p))];
  for (const f of assets) for (const u of assetActions(f)) if (!known.has(u.id)) findings.push({ file: rel(f), line: u.line, id: u.id, spec: u.spec });
  return { known: known.size, findings };
}

/** A few sources the check must judge right (run with --self-test, and by CI before the scan). */
export function selfTest() {
  const bad = [];
  const expect = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
  expect('menu item', usedIn(`const items = [{ id: 'a', label: 'A', icon: 'x', action: 'demo.run:1' }];`).map((u) => u.id), ['demo.run']);
  expect('wire body is not a menu item', usedIn(`post('x', { action: 'delete', ids })`).map((u) => u.id), []);
  expect('toolbar refs belong to the toolbar check', usedIn(`[{ label: 'A', action: 'handler:demo.a' }, { label: 'B', action: 'nav:home' }]`).map((u) => u.id), ['nav']);
  expect('helper', usedIn("export const act = (verb: string, ...args: (string | number)[]) => `demo.${verb}${args.join(':')}`;\nitem('x', 'X', 'zap', act('send', id));").map((u) => u.id), ['demo.send']);
  expect('registered', [...registeredIn(`rt.actions.register('demo.send', fn, {}); on('demo.b', fn); bus.register("demo.c", f)`)], ['demo.send', 'demo.b', 'demo.c']);
  expect('standard', standardActions().has('edit.undo'), true);
  return bad;
}

function main(argv) {
  const bad = selfTest();
  if (bad.length) { console.error(`action-commands self-test failed:\n  ${bad.join('\n  ')}`); return 2; }
  if (argv.includes('--self-test')) { console.log('action-commands: self-test ok'); return 0; }
  const { known, findings } = scan();
  if (argv.includes('--json')) { console.log(JSON.stringify({ known, findings }, null, 2)); return findings.length ? 1 : 0; }
  for (const f of findings) console.log(`${f.file}:${f.line}  ${f.spec} → no registered action "${f.id}": register it (actions.register('${f.id}', …)) so console-control reaches it as function:${f.id}`);
  console.log(`action-commands: ${known} registered actions, ${findings.length} menu / row action${findings.length === 1 ? '' : 's'} with no command`);
  return findings.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
