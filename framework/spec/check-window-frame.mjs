#!/usr/bin/env node
/**
 * No app draws its own frame (window-frame@1; Brett, Dec 31 2026: windows and dialogs are one framework library, so
 * every app has the same title bar banner).
 *
 *   node framework/spec/check-window-frame.mjs                    # the apps and plugins on the new desktop
 *   node framework/spec/check-window-frame.mjs --dir <folder>     # another folder of plugins (one folder per plugin)
 *   node framework/spec/check-window-frame.mjs --json
 *
 * It looks at every app and plugin on the new desktop (apps/devconsole/plugins, one folder each) for a window frame,
 * a title bar or a dialog frame of its own instead of the window and dialog library (framework/libs/windows), and
 * names each one by file and line, with what to do instead. A plugin says what it wants in its manifest (`titleBar`,
 * `dialog`, `window`) and the library draws it; a dialog is data its page answers, or `windows.dialog(...)`.
 *
 * What counts as a frame of its own:
 *   - the frame's classes (fx-window, fx-titlebar, fx-dialog, fx-backdrop, the window buttons, the library's own)
 *   - a dialog made by hand: role="dialog" or "alertdialog", aria-modal, a <dialog> element, showModal()
 *   - the frame's engines used directly: the windows engine's WindowManager, the title bar's drawTitleBar
 *   - a manifest that names a title bar, window frame or dialog asset the framework does not have
 * Tests, proofs and kept reference copies are not the plugin's own screen and are not looked at. There is no way to
 * switch the check off for a line: a plugin that needs something the frame does not do asks for it in the library.
 *
 * Exit 1 when anything is found. `windowFrameFindings(dir, opts)` is the same as a function (the library's tests use it).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Where the apps and plugins on the new desktop are. */
export const WINDOW_FRAME_DIRS = Object.freeze(['apps/devconsole/plugins']);
const SOURCE = /\.(?:ts|tsx|mts|mjs|js|jsx|css|html)$/;
const NOT_ITS_SCREEN = /(?:\.test\.[a-z]+|\.proof\.[a-z]+|\.d\.ts|\.ref)$/;
const SKIP_DIRS = new Set(['node_modules', 'reference', 'dist', '.git', '__pycache__']);

const USE = 'the window and dialog library draws it (framework/libs/windows)';
/** What a frame of its own looks like, and what to do instead. */
export const WINDOW_FRAME_RULES = Object.freeze([
  { id: 'window-class', re: /\b(?:fx-window(?:__[a-z-]+)?|axf-windows-(?:frame|body|grips))\b/g, what: 'a window frame of its own', fix: `draw only what is inside the window; ${USE}` },
  { id: 'titlebar-class', re: /\b(?:fx-titlebar(?:__[a-z-]+)?|amberx-titlebar|amberx-lights?(?:--[a-z]+)?|amberx-winbtns)\b/g, what: 'a title bar or window buttons of its own', fix: `say what goes in the title bar in the manifest ("titleBar") and send live values; ${USE}` },
  { id: 'dialog-class', re: /\b(?:fx-dialog(?:__[a-z-]+)?|fx-backdrop|axf-windows-dialog(?:-[a-z]+)?)\b/g, what: 'a dialog frame of its own', fix: `answer the dialog as data of the page, or open it with windows.dialog(...); ${USE}` },
  { id: 'dialog-role', re: /\brole\s*(?:=|:|['"]\s*,)\s*\\?['"](?:alert)?dialog\\?['"]|\baria-modal\b|\bariaModal\b/g, what: 'a dialog made by hand', fix: `answer the dialog as data of the page, or open it with windows.dialog(...); ${USE}` },
  { id: 'dialog-element', re: /<dialog\b|createElement\(\s*['"]dialog['"]\s*\)|\.showModal\s*\(/g, what: 'the browser\'s own dialog', fix: `open it with windows.dialog(...); ${USE}` },
  { id: 'engine', re: /\bnew\s+WindowManager\s*\(|\bdrawTitleBar\s*\(|\bcreateWindows\s*\(/g, what: 'a window layer or title bar of its own', fix: `the desktop has the one window layer; a plugin draws only what is inside its window; ${USE}` },
]);

/** Comments blanked out, line for line, so a line that only talks about a frame is not one. */
function withoutComments(text, file) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  let out = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  if (!/\.(?:css|html)$/.test(file)) out = out.replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, lead) => lead + ' '.repeat(m.length - lead.length));
  if (/\.html$/.test(file)) out = out.replace(/<!--[\s\S]*?-->/g, blank);
  return out;
}

function filesOf(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) { if (!SKIP_DIRS.has(name)) out.push(...filesOf(path)); } else if (SOURCE.test(name) && !NOT_ITS_SCREEN.test(name)) out.push(path);
  }
  return out;
}

const NAME = /^[a-z0-9][a-z0-9-]{1,47}$/;
/** A manifest's frame assets: each one it names must be there. */
function manifestFindings(file, assetsDir, show) {
  let m;
  try { m = JSON.parse(readFileSync(file, 'utf8')); } catch { return []; }
  const out = [];
  const named = [
    ['title-bar', m?.titleBar && typeof m.titleBar === 'object' ? m.titleBar.asset : undefined, 'titleBar.asset'],
    ['window-frame', m?.window && typeof m.window === 'object' ? m.window.frame : undefined, 'window.frame'],
    ['dialog', m?.dialog, 'dialog'],
  ];
  for (const [type, name, field] of named) {
    if (name === undefined) continue;
    if (typeof name !== 'string' || !NAME.test(name) || !existsSync(join(assetsDir, type, `${name}.json`))) {
      out.push({ file: show(file), line: 1, rule: 'asset', found: `${field}: ${JSON.stringify(name)}`, what: `a ${type} asset the framework does not have`, fix: `name one of framework/assets/${type}, or leave ${field} out for the default` });
    }
  }
  return out;
}

/**
 * Every frame of its own under `dir` (a folder with one folder per app or plugin).
 * Answers `{ plugins, files, findings: [{ plugin, file, line, rule, found, what, fix }] }`.
 */
export function windowFrameFindings(dir, { root = ROOT, assetsDir = join(ROOT, 'framework/assets') } = {}) {
  const at = resolve(root, dir);
  const show = (f) => relative(root, f).split('\\').join('/');
  const result = { dir: show(at), plugins: [], files: 0, findings: [] };
  if (!existsSync(at)) return result;
  for (const plugin of readdirSync(at).sort()) {
    const folder = join(at, plugin);
    if (!statSync(folder).isDirectory()) continue;
    result.plugins.push(plugin);
    for (const manifest of ['plugin.json', 'app.manifest.json']) {
      const f = join(folder, manifest);
      if (existsSync(f)) for (const x of manifestFindings(f, assetsDir, show)) result.findings.push({ plugin, ...x });
    }
    for (const file of filesOf(folder)) {
      result.files += 1;
      const lines = withoutComments(readFileSync(file, 'utf8'), file).split('\n');
      lines.forEach((text, i) => {
        for (const rule of WINDOW_FRAME_RULES) {
          rule.re.lastIndex = 0;
          const hit = rule.re.exec(text);
          if (hit) result.findings.push({ plugin, file: show(file), line: i + 1, rule: rule.id, found: hit[0], what: rule.what, fix: rule.fix });
        }
      });
    }
  }
  return result;
}

function main() {
  const args = process.argv.slice(2);
  const dirs = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '--dir' && args[i + 1]) dirs.push(args[++i]);
  const asJson = args.includes('--json');
  const results = (dirs.length ? dirs : WINDOW_FRAME_DIRS).map((d) => windowFrameFindings(d, dirs.length ? { root: process.cwd() } : {}));
  const findings = results.flatMap((r) => r.findings);
  if (asJson) { console.log(JSON.stringify({ ok: findings.length === 0, results }, null, 2)); process.exit(findings.length ? 1 : 0); }
  // the library itself must be there: the frame every one of them gets
  const library = join(ROOT, 'framework/libs/windows/library.json');
  const missing = ['framework/libs/windows/library.json', 'framework/libs/windows/index.ts', 'framework/assets/window-frame/default.json', 'framework/assets/dialog/default.json', 'framework/assets/title-bar/default.json'].filter((f) => !existsSync(join(ROOT, f)));
  for (const f of missing) console.error(`✗ ${f} is missing: the window and dialog library is not whole`);
  for (const f of findings) {
    console.error(`✗ ${f.file}:${f.line}  ${f.what} (${f.found})`);
    console.error(`    ${f.fix}`);
  }
  const plugins = results.reduce((n, r) => n + r.plugins.length, 0);
  const files = results.reduce((n, r) => n + r.files, 0);
  if (findings.length || missing.length) {
    console.error(`\n✗ window frame: ${findings.length} frame(s) of its own in ${new Set(findings.map((f) => f.plugin)).size} app(s) or plugin(s). No app draws its own frame: windows and dialogs are the framework's library (${relative(ROOT, dirname(library))}).`);
    process.exit(1);
  }
  console.log(`✓ window frame: ${plugins} app(s) and plugin(s), ${files} file(s): none draws a window frame, a title bar or a dialog frame of its own`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
