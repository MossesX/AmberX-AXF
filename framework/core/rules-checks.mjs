#!/usr/bin/env node
/**
 * rules-checks@1: which rules a machine checks, and the checks for the rules that were only words.
 *
 * Brett, Dec 24 2026: "A rule that is only words can be missed by a build." Every framework rule in the rules store
 * (rules-store@1) is one of two things, and this file says which:
 *
 *   checked     `RULE_TIES[rule].checks` names the CI checks (framework/cli/ci-checks.mjs) that enforce it. The row's
 *               own `checks` in framework/schemas/framework-rules.json carry the same ids, so the Rules screen shows
 *               Checked. `partly` says in plain words what of the rule a machine still cannot tell.
 *   words only  `RULE_TIES[rule].wordsOnly` is the reason no machine can tell.
 *
 * The checks written here (`CHECKS`) each belong to a rule and read the repo:
 *
 *   rule-new-console-only           nothing touches the old console: no change under it, no code shared with it
 *   rule-stored-on-axhub            the new console keeps nothing in the browser or in a file
 *   rule-credentials-on-axhub       no credential in the repo or kept by the new console
 *   rule-plugin-contract-only       a plugin of the new console reaches nothing but the plugin contract
 *   rule-uninstall-leaves-nothing   every plugin of the new console has a test, run by CI, that uninstalls it
 *   rule-voice-commands             every command of every plugin has words to say, and a test says some
 *   rule-own-pickers                every drop-down, picker and question is the framework's own, on the web and Android
 *   rule-checks-tied                every rule says whether CI enforces it; the gaps list only gets shorter
 *
 * A check follows its rule's state: On = a finding fails the build, Watch = it says what it would have stopped and
 * stops nothing, Off = the check does not run. A check that crashes counts as failed, never as passed.
 *
 * Gaps (framework/schemas/rules-check-gaps.json): what already broke a rule when its check was written, so old code
 * does not block new builds. One entry = { where, kind, count }. Nothing may be added and no count may rise (compared
 * with main), and an entry that is no longer true fails until it is lowered or removed: the list only gets shorter.
 *
 *   node framework/core/rules-checks.mjs [list]            every rule: checked by CI (which checks) or words only (why)
 *   node framework/core/rules-checks.mjs run <check>|--all run the checks here against this checkout (exit 1 = broke)
 *   node framework/core/rules-checks.mjs gaps              what the gaps list would be now (prints; never writes)
 *   node framework/core/rules-checks.mjs gaps --shrink     lower or remove entries that are no longer true
 *   add --json for JSON (run: results in the shape rules-book@1 `report` takes)
 */
// axf-own-pickers: allowed file (the check of the rule: it names what it looks for and how to fix it)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const FRAME = 'rules-checks@1';
export const GAPS_FRAME = 'rules-check-gaps@1';
export const GAPS_REL = 'framework/schemas/rules-check-gaps.json';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SELF = 'node framework/core/rules-checks.mjs';

/* ================================================================== which rule is checked by what, or why not */

/**
 * Every framework rule that came without a check: the CI checks that enforce it, or why it stays words only.
 * The eight rules of `rules` in framework-rules.json name their checks there and are not repeated here.
 */
export const RULE_TIES = Object.freeze({
  'r-2fce2d5c': { checks: ['rule-new-console-only'] },
  'r-712b8573': { checks: ['rule-new-console-only'] },
  'r-f29653b0': { checks: ['rule-stored-on-axhub', 'storage-guard-test', 'amberx-db-walls', 'check-json-data-writes'] },
  'r-268b714b': { checks: ['rule-credentials-on-axhub'], partly: 'That every sign-in is checked against axHub is proven by each sign-in\'s own tests, not by this scan.' },
  'r-6e21b2e3': { checks: ['rule-plugin-contract-only'], partly: 'That a missing plugin answers "not available" is proven by each plugin\'s own test.' },
  'r-a63d3f30': { checks: ['rule-uninstall-leaves-nothing', 'plugin-lifecycle'] },
  'r-6016538a': { checks: ['rule-voice-commands'], partly: 'That the words reach the phone through Phone Connect is tried on the phone, not by a machine.' },
  'r-c92531d9': { checks: ['asset-map-rules-test', 'asset-map-e2e'] },
  'r-2e103900': { checks: ['check-skin-coverage', 'amberx-skins'] },
  'r-b6a4ea5b': { checks: ['deploy-sandbox-gate-test', 'deploy-sandbox-gate-drill'] },
  'r-c6fedf27': { checks: ['check-app-menus'], partly: 'A machine can tell that a navigation menu is the app\'s own and named in its manifest. It cannot tell whether Brett asked for it.' },
  'r-bc085183': { wordsOnly: 'Whether a menu item works on the thing that was clicked can only be told by opening the menu on each kind of thing. Each app\'s own click-through test does that; no one check can do it for every app.' },
  'r-f9d94385': { wordsOnly: 'Which items belong together in a submenu is a judgement. The new console builds its menus while it runs, so there is no menu file to count.' },
  'r-4da0e4f2': { wordsOnly: 'A machine cannot tell a private copy of a grid or a dialog from a new piece. It is looked at in the second review of each build.' },
  'r-7a2a4dff': { wordsOnly: 'The Library Manager is not built on AmberX yet, so there is nothing to register a settings panel with. The check is written with the Library Manager.' },
  'r-5b63bbfe': { wordsOnly: 'What Phone Connect needs from a change cannot be read from the files that changed. It is tried on the phone.' },
  'r-40df8d2f': { wordsOnly: 'Professional grade is judged by Brett and by the second review of the running screens. The parts a machine can tell (tokens, contrast, commands, storage) are checked under their own rules.' },
  'r-0db70d6e': { wordsOnly: 'Finished means Brett has said it is done. Only he can say that.' },
});

/* ================================================================== the tree a check reads */

const CODE = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;
const TEST = /(^|\/)(test\.[^/]+|[^/]+[._-](test|bench|drill)\.[^/]+)$|\.d\.(ts|mts|cts)$/;
const SKIP = /(^|\/)(node_modules|dist|build|fixtures)\//;
const NEW_CONSOLE = 'apps/devconsole/';
const NEW_PLUGINS = 'apps/devconsole/plugins/';
const CONTRACT = 'framework/core/amberx-plugin-contract';
/** The old console: its code and plugins, and the scripts that deploy or restart it. */
const OLD_CONSOLE = /^(apps\/console-web\/|deploy\/install-console\.sh$|deploy\/console-nightly\.mjs$)/;

const isCode = (p) => CODE.test(p) && !SKIP.test(p);
const isSource = (p) => isCode(p) && !TEST.test(p);
/** One line without its comments (`://` in a URL is kept). */
const bare = (line) => line.replace(/\/\*.*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/.*$/, '$1');
/** The lines of a source text that are code: [{ n, text }], block comments dropped. */
function codeLines(text) {
  const out = []; let inBlock = false;
  String(text).split('\n').forEach((raw, i) => {
    let line = raw;
    if (inBlock) { const end = line.indexOf('*/'); if (end < 0) return; line = line.slice(end + 2); inBlock = false; }
    line = bare(line);
    const open = line.indexOf('/*');
    if (open >= 0) { line = line.slice(0, open); inBlock = true; }
    if (line.trim()) out.push({ n: i + 1, text: line, raw });
  });
  return out;
}

/** A tree made of texts, for the examples in the test: { files: { path: text }, changed, ci, base }. */
export function memTree({ files = {}, changed = null, ci = [], base = null, changedHow = '', inCi = false } = {}) {
  return { inCi, files: Object.keys(files).sort(), read: (p) => (p in files ? String(files[p]) : ''), changed, changedHow, ci, base: (p) => (base && p in base ? String(base[p]) : null) };
}

/** This checkout: tracked and new files, what the change touches (against AXF_CI_BASE or origin/main), CI's registry. */
export async function repoTree(root = ROOT, env = process.env) {
  const git = (a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 256 << 20 });
  const lines = (r) => (r.status === 0 ? r.stdout.split('\n').map((x) => x.trim()).filter(Boolean) : []);
  const files = [...new Set(lines(git(['ls-files', '-co', '--exclude-standard'])))].filter((f) => existsSync(join(root, f))).sort();
  const baseRef = env.AXF_CI_BASE || 'origin/main';
  let changed = null; let changedHow = ''; let baseSha = '';
  const readDiff = () => {
    const b = git(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
    if (b.status !== 0 || !b.stdout.trim()) { changedHow = `no base commit here (${baseRef})`; return; }
    baseSha = b.stdout.trim();
    const head = env.AXF_CI_HEAD || 'HEAD';
    if (git(['merge-base', baseSha, head]).status !== 0) { changedHow = 'no merge base in this clone'; return; }
    const d = git(['diff', '--name-only', '--no-renames', `${baseSha}...${head}`]);
    if (d.status !== 0) { changedHow = 'git could not read the diff'; return; }
    changed = [...new Set([...lines(d), ...lines(git(['diff', '--name-only', '--no-renames', 'HEAD'])), ...lines(git(['ls-files', '--others', '--exclude-standard']))])].sort();
    changedHow = '';
  };
  readDiff();
  // CI checks a branch out one commit deep, with no main to compare with: bring in the commits of main and of this
  // branch (no files), then read again
  const inCi = env.GITHUB_ACTIONS === 'true' || env.AXF_RULES_FETCH === '1';
  if (!changed && inCi && !env.AXF_CI_BASE) {
    const shallow = git(['rev-parse', '--is-shallow-repository']).stdout.trim() === 'true';
    spawnSync('git', ['fetch', '--quiet', '--no-tags', '--filter=tree:0', ...(shallow ? ['--unshallow'] : []), 'origin', '+refs/heads/main:refs/remotes/origin/main', git(['rev-parse', 'HEAD']).stdout.trim()], { cwd: root, encoding: 'utf8', timeout: 240000 });
    readDiff();
  }
  const { CHECKS: ci } = await import(pathToFileURL(join(root, 'framework/cli/ci-checks.mjs')).href);
  return {
    files, changed, changedHow, ci, inCi,
    read: (p) => { try { return readFileSync(join(root, p), 'utf8'); } catch { return ''; } },
    base: (p) => { if (!baseSha) return null; const r = git(['show', `${baseSha}:${p}`]); return r.status === 0 ? r.stdout : null; },
  };
}

/* ================================================================== the checks */

// axf-data: not data (the pattern the check looks for, not a use of it)
const BROWSER = /\b(localStorage|sessionStorage|indexedDB)\b|\bcaches\s*\.\s*open\s*\(|\bdocument\s*\.\s*cookie\s*[-+]?=(?!=)/;
const FILE = /\b(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|copyFileSync|copyFile)\s*\(/;
const NOT_DATA = /axf-data: not data \(\s*\S[^)]*\)/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(['"])([^'"\n]+)\1/g;
const importsOf = (text) => codeLines(text).flatMap((l) => [...l.text.matchAll(IMPORT)].map((m) => ({ n: l.n, spec: m[2] })));
const resolveRel = (from, spec) => posix.normalize(posix.join(posix.dirname(from), spec));
const pluginFolders = (tree) => [...new Set(tree.files.filter((f) => f.startsWith(NEW_PLUGINS)).map((f) => f.slice(NEW_PLUGINS.length).split('/')).filter((x) => x.length > 1).map((x) => x[0]))].sort();
const manifestOf = (tree, folder) => { try { return JSON.parse(tree.read(`${NEW_PLUGINS}${folder}/plugin.json`) || 'null'); } catch { return null; } };

const SECRET_FILE = /(^|\/)(\.env(\.(?!example$|sample$|template$)[^/]+)?|id_(rsa|dsa|ecdsa|ed25519)|[^/]*\.(pem|p12|pfx|jks|keystore)|[^/]*credentials?\.json)$/i;
const SECRETS = [
  ['a GitHub token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{50,}\b/],
  ['an Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{24,}/],
  ['an API key', /\bsk-[A-Za-z0-9]{40,}\b|\bAKIA[0-9A-Z]{16}\b|\bxox[abp]-[0-9A-Za-z-]{20,}/],
  ['a private key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ['a database address with its password', /\bpostgres(?:ql)?:\/\/[A-Za-z0-9_.-]+:[^@\s'"`$<{}:/]{6,}@/],
];
const SECRET_TEXT = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx|json|py|sh|yml|yaml|toml|env|html|css|kt|kts|gradle|sql|conf|ini|cfg|properties)$/;
const HARD_CODED = /\b(pass(?:word|wd)?|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*(['"`])(?![$<{])(?![A-Z][A-Z0-9_]*['"`])[^'"`\s]{8,}\2/i;
const CRED_WORD = /pass(word|wd)|secret|token|api[_-]?key|credential|session/i;

/* ------------------------------------------------------------------ rule-own-pickers: the browser's and the phone's own lists */

/** A line (or the one above it) that says why a native one has to stay: `axf-own-pickers: allowed (<reason>)`. */
const PICKER_OK = /axf-own-pickers: allowed \(\s*\S[^)]*\)/;
/** A file that names them only to find or explain them (a check, a spec), saying so in its first lines: `axf-own-pickers: allowed file (<reason>)`. */
const PICKER_FILE_OK = /axf-own-pickers: allowed file \(\s*\S[^)]*\)/;
const pickerFileOk = (text) => PICKER_FILE_OK.test(String(text).split('\n').slice(0, 40).join('\n'));
const WEB_PAGE = /\.(html?|vue|svelte)$/;
/** Generated or vendored copies (made from a source the check reads): not read twice. */
const PICKER_SKIP = /(^|\/)(vendor|third_party)\/|^framework\/spec\/(check|gen)-[^/]+$|\.min\.(js|mjs|css)$|^framework\/android\/webpick\/assets\//;
const ANDROID_CODE = /\.(kt|kts|java)$/;
const ANDROID_TEST = /(^|\/)src\/(test|androidTest|testDebug|testRelease)\//;
const ANDROID_LAYOUT = /(^|\/)res\/layout[^/]*\/[^/]+\.xml$/;

const WEB_FIX = {
  select: 'Use the framework\'s drop-down: web `createDropdown` (framework/core/dropdown.mjs), React `<Select>` / `<Dropdown>` (framework/react/components/Dropdown.tsx). Good: <Select options={sizes} value={size} onChange={setSize} />. Bad: <select onChange={…}><option>…</option></select>.',
  datalist: 'Use the framework\'s drop-down with search (`search: true`) on the field instead of a <datalist>. Good: <Dropdown search options={names} …/>. Bad: <input list="names"><datalist id="names">…</datalist>.',
  'date-time': 'Use the framework\'s drop-down of kind date or time (`kind: \'date\'` opens a month to tap a day in, `kind: \'time\'` lists the times). Good: <Dropdown kind="date" value={day} onChange={setDay} />. Bad: <input type="date">.',
  alert: 'Use the framework\'s message box: `await tellMessage({ title, message })` (framework/core/dropdown.mjs), or the app\'s DialogHost. Good: await tellMessage({ title: \'Saved\', message: \'…\' }). Bad: alert(\'Saved\').',
  confirm: 'Use the framework\'s yes-or-no question: `if (await askYesNo({ title, message, danger }))` (framework/core/dropdown.mjs), or the app\'s DialogHost. Good: if (await askYesNo({ title: \'Delete it?\', danger: true })) …. Bad: if (confirm(\'Delete it?\')) ….',
  prompt: 'Ask in a dialog with a field of the framework (the app\'s DialogHost, or a dialog asset with a TextField). Good: const name = await dialogs.ask({ title: \'Name\', field: \'text\' }). Bad: const name = prompt(\'Name\').',
};
const WEB_SAYS = { select: 'a <select> (the browser draws its list)', datalist: 'a <datalist> (the browser draws its list)', 'date-time': 'a native date or time input (the browser or phone draws its picker)', alert: 'alert() (the browser\'s own message box)', confirm: 'confirm() (the browser\'s own question)', prompt: 'prompt() (the browser\'s own question)' };
const DIALOG_NAMES = ['alert', 'confirm', 'prompt'];
const CALL = /(^|[^\w$.:])(?:(?:window|globalThis|self)\s*\.\s*)?(alert|confirm|prompt)\(/g;
const DEFINES = (name) => new RegExp(`\\b(?:const|let|var|function)\\s+${name}\\b|[{,(]\\s*${name}\\s*[,})=:]|\\bas\\s+${name}\\b`);
/** After the name: a definition (`confirm(msg: string) {`), not a call. */
const DEF_AFTER = /^\([^)]*\)\s*(?::\s*[^={;()]+)?\{/;

/** Web code: findings { kind, where, line, what, fix }. */
function webPickerFindings(f, text) {
  const out = [];
  const raw = String(text).split('\n');
  const local = new Set(DIALOG_NAMES.filter((n) => DEFINES(n).test(text)));
  for (const l of codeLines(text)) {
    if (PICKER_OK.test(l.raw) || PICKER_OK.test(raw[l.n - 2] || '')) continue;
    const t = l.text;
    const kinds = new Set();
    if (/<select(?=[\s>/]|$)/.test(t) || /createElement\(\s*(['"`])select\1/.test(t)) kinds.add('select');
    if (/<datalist(?=[\s>/]|$)/.test(t) || /createElement\(\s*(['"`])datalist\1/.test(t)) kinds.add('datalist');
    if (/\btype\s*=\s*\{?\s*(['"`])(date|time|datetime-local|month|week)\1/.test(t) || /setAttribute\(\s*(['"`])type\1\s*,\s*(['"`])(date|time|datetime-local|month|week)\2/.test(t)) kinds.add('date-time');
    for (const m of t.matchAll(CALL)) {
      const end = m.index + m[0].length - 1;   // at the "("
      if (!local.has(m[2]) && !/function\s*$/.test(t.slice(0, m.index + m[1].length)) && !DEF_AFTER.test(t.slice(end))) kinds.add(m[2]);
    }
    for (const kind of kinds) out.push({ kind, where: f, line: l.n, what: `it uses ${WEB_SAYS[kind]}`, fix: WEB_FIX[kind] });
  }
  return out;
}

/** The Android pieces that open a window of their own, by what they are and where they are imported from. */
const ANDROID_PIECES = [
  ['spinner', 'a Spinner', ['android.widget.Spinner', 'androidx.appcompat.widget.AppCompatSpinner']],
  ['popup-menu', 'a PopupMenu', ['android.widget.PopupMenu', 'androidx.appcompat.widget.PopupMenu']],
  ['list-popup', 'a ListPopupWindow', ['android.widget.ListPopupWindow', 'androidx.appcompat.widget.ListPopupWindow']],
  ['popup-window', 'a PopupWindow', ['android.widget.PopupWindow']],
  ['alert-dialog', 'an AlertDialog', ['android.app.AlertDialog', 'androidx.appcompat.app.AlertDialog', 'com.google.android.material.dialog.MaterialAlertDialogBuilder', 'androidx.compose.material3.AlertDialog', 'androidx.compose.material.AlertDialog', 'androidx.compose.material3.BasicAlertDialog']],
  ['date-picker', 'a DatePickerDialog', ['android.app.DatePickerDialog', 'androidx.compose.material3.DatePickerDialog', 'com.google.android.material.datepicker.MaterialDatePicker']],
  ['time-picker', 'a TimePickerDialog', ['android.app.TimePickerDialog', 'androidx.compose.material3.TimePickerDialog', 'com.google.android.material.timepicker.MaterialTimePicker']],
  ['dropdown-menu', 'Compose\'s DropdownMenu', ['androidx.compose.material3.DropdownMenu', 'androidx.compose.material.DropdownMenu', 'androidx.compose.material3.ExposedDropdownMenuBox', 'androidx.compose.material.ExposedDropdownMenuBox']],
  ['compose-dialog', 'Compose\'s Dialog', ['androidx.compose.ui.window.Dialog']],
  ['compose-popup', 'Compose\'s Popup', ['androidx.compose.ui.window.Popup']],
  ['dialog', 'a dialog in a window of its own', ['android.app.Dialog', 'androidx.appcompat.app.AppCompatDialog', 'androidx.fragment.app.DialogFragment', 'com.google.android.material.bottomsheet.BottomSheetDialog', 'com.google.android.material.bottomsheet.BottomSheetDialogFragment', 'androidx.compose.material3.ModalBottomSheet']],
];
const ANDROID_FIX = {
  spinner: 'Use the framework\'s drop-down: Compose `AxfDropdown` / `AxfSelectField` (in AxfRoot\'s layer), a plain View `AxfDropdownView` (overlay windows). Good: AxfSelectField("Size", options, value) { … }. Bad: Spinner(context).adapter = ….',
  'popup-menu': 'Use the framework\'s drop-down or the app\'s context-menu asset, drawn in the window it is in: Compose `AxfDropdown`, a plain View `AxfDropdownView`. Good: AxfDropdown(open, options, …). Bad: PopupMenu(context, anchor).show().',
  'list-popup': 'Use the framework\'s drop-down: Compose `AxfDropdown`, a plain View `AxfDropdownView`. Good: AxfDropdownView(context, theme, options = …). Bad: ListPopupWindow(context).show().',
  'popup-window': 'Draw it in the window it is in: Compose `AxfDropdown` / `AxfQuestion`, plain Views `AxfDropdownView` / `AxfQuestionView`. Good: AxfDropdownView(context, theme, …). Bad: PopupWindow(view).showAsDropDown(anchor).',
  'alert-dialog': 'Use the framework\'s question: Compose `AxfQuestion` / `AxfMessage`, a plain View `AxfQuestionView.ask(root, theme, …)`. Good: AxfQuestion("Delete it?", "…", onAnswer = { … }, danger = true). Bad: AlertDialog.Builder(context).setMessage("Delete it?").show().',
  'date-picker': 'Use the framework\'s drop-down of kind date (the kernel\'s DropdownRules.monthGrid, drawn by AxfDropdown). Good: a date AxfDropdown. Bad: DatePickerDialog(context, …).show().',
  'time-picker': 'Use the framework\'s drop-down of kind time (DropdownRules.timeOptions, drawn by AxfDropdown / AxfDropdownView). Good: AxfDropdownView(context, theme, options = times). Bad: TimePickerDialog(context, …).show().',
  'dropdown-menu': 'Use the framework\'s drop-down: `AxfDropdown` / `AxfSelectField` (drawn in AxfRoot\'s layer, never a window of its own). Good: AxfSelectField("Size", options, value) { … }. Bad: DropdownMenu(expanded, onDismissRequest) { … }.',
  'compose-dialog': 'Draw it in the window it is in: `AxfQuestion` / `AxfMessage`, or the app\'s dialog in AxfRoot\'s layer. Good: if (asking) AxfQuestion(…). Bad: Dialog(onDismissRequest) { … }.',
  'compose-popup': 'Draw it in the window it is in: `AxfDropdown` (AxfDropdownHost layer). Good: AxfDropdown(…). Bad: Popup(alignment) { … }.',
  dialog: 'Draw it in the window it is in: Compose `AxfQuestion` / `AxfMessage` or a dialog in AxfRoot\'s layer, plain Views `AxfQuestionView`. Good: AxfQuestionView.ask(root, theme, "Leave?", "…") { … }. Bad: Dialog(context).show().',
};
const stripStrings = (t) => t.replace(/"(?:[^"\\\n]|\\.)*"/g, '""').replace(/'(?:[^'\\\n]|\\.)'/g, "''");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Android code and layouts: findings { kind, where, line, what, fix }. */
function androidPickerFindings(f, text) {
  const out = [];
  const raw = String(text).split('\n');
  const ok = (n) => PICKER_OK.test(raw[n - 1] || '') || PICKER_OK.test(raw[n - 2] || '');
  if (ANDROID_LAYOUT.test(f)) {
    raw.forEach((line, i) => {
      if (ok(i + 1) || !/<(Spinner|androidx\.appcompat\.widget\.AppCompatSpinner)\b/.test(line)) return;
      out.push({ kind: 'spinner', where: f, line: i + 1, what: 'it uses a Spinner (Android opens its list in a window of its own)', fix: ANDROID_FIX.spinner });
    });
    return out;
  }
  const lines = codeLines(text);
  const imports = lines.map((l) => l.text.match(/^\s*import\s+([\w.]+(?:\.\*)?)\s*;?\s*$/)).filter(Boolean).map((m) => m[1]);
  const named = (fq) => imports.includes(fq) || imports.includes(fq.replace(/\.\w+$/, '.*'));
  const looks = ANDROID_PIECES.flatMap(([kind, says, fqs]) => fqs.map((fq) => ({ kind, says, fq, simple: named(fq) ? new RegExp(`(^|[^\\w.$])${esc(fq.split('.').pop())}\\b`) : null, full: new RegExp(`\\b${esc(fq)}\\b`) })));
  for (const l of lines) {
    if (/^\s*(import|package)\s/.test(l.text) || ok(l.n)) continue;
    const t = stripStrings(l.text);
    const kinds = new Map();
    for (const x of looks) if ((x.simple && x.simple.test(t)) || x.full.test(t)) kinds.set(x.kind, x.says);
    for (const [kind, says] of kinds) out.push({ kind, where: f, line: l.n, what: `it uses ${says} (Android opens it in a window of its own, which does nothing in an overlay window)`, fix: ANDROID_FIX[kind] });
  }
  return out;
}

/** rule-own-pickers over a tree: web code and pages, Android code and layouts. */
function ownPickerFindings(tree) {
  const out = [];
  for (const f of tree.files) {
    if (SKIP.test(f) || PICKER_SKIP.test(f)) continue;
    const text = (ANDROID_CODE.test(f) || ANDROID_LAYOUT.test(f) || isSource(f) || WEB_PAGE.test(f)) ? tree.read(f) : '';
    if (!text || pickerFileOk(text)) continue;
    if (ANDROID_CODE.test(f) || ANDROID_LAYOUT.test(f)) {
      if (ANDROID_TEST.test(f) || TEST.test(f)) continue;
      out.push(...androidPickerFindings(f, text));
    } else if ((isSource(f) || (WEB_PAGE.test(f) && !TEST.test(f)))) {
      out.push(...webPickerFindings(f, text));
    }
  }
  return out;
}

/** What breaks rule-own-pickers, counted per app or framework part (apps/<app>, framework/<part>, else the top folder). */
export function pickerCounts(findings) {
  const by = new Map();
  for (const f of findings) {
    const p = f.where.split('/');
    const at = p[0] === 'apps' || p[0] === 'framework' || p[0] === 'services' ? p.slice(0, 2).join('/') : p[0];
    const k = by.get(at) || { at, web: 0, android: 0 };
    if (ANDROID_CODE.test(f.where) || ANDROID_LAYOUT.test(f.where)) k.android++; else k.web++;
    by.set(at, k);
  }
  return [...by.values()].sort((a, b) => (b.web + b.android) - (a.web + a.android) || (a.at < b.at ? -1 : 1));
}

/**
 * The checks written here. `rules` are the rules a check belongs to (first = the one a failure names). `look(tree)`
 * answers findings: { kind, where, line?, what, fix }. `noGaps` = kinds that can never be put on the gaps list.
 */
export const CHECKS = Object.freeze([
  {
    id: 'rule-new-console-only', rules: ['r-2fce2d5c', 'r-712b8573'], noGaps: ['changed', 'no-diff'],
    what: 'nothing touches the old console: no change to its code, plugins or deploy scripts, and no code shared between it and the new console',
    look(tree) {
      const out = [];
      if (!tree.changed && tree.inCi) out.push({ kind: 'no-diff', where: '.git', what: `CI could not read which files this change touches (${tree.changedHow || 'no diff'}), so it cannot tell that the old console was left alone; that counts as failed`,
        fix: 'Run the job again. If it stays, the checkout has no main to compare with: fetch it (git fetch origin main) or name the base commit in AXF_CI_BASE.' });
      for (const f of tree.changed || []) {
        if (OLD_CONSOLE.test(f)) out.push({ kind: 'changed', where: f, what: 'this change adds to, changes or removes a file of the old console',
          fix: 'Take the change out of this build (git checkout origin/main -- <file>). Build it in the new console (apps/devconsole) instead; if it can only be done in the old console, stop and say so.' });
      }
      for (const f of tree.files) {
        const mine = f.startsWith(NEW_CONSOLE) || /^framework\/(core|libs|react)\//.test(f);
        if (!mine || !isCode(f)) continue;
        for (const i of importsOf(tree.read(f))) {
          if (/(^|\/)console-web(\/|$)/.test(i.spec)) out.push({ kind: 'shares-code', where: f, line: i.n, what: `it imports code of the old console (${i.spec})`,
            fix: 'Bring the code over: copy what is needed into the new console or a framework library, and leave the original as it is.' });
        }
      }
      for (const f of tree.files) {
        if (!f.startsWith('apps/console-web/') || !isCode(f) || !(tree.changed || []).includes(f)) continue;
        for (const i of importsOf(tree.read(f))) {
          if (/(^|\/)devconsole(\/|$)/.test(i.spec)) out.push({ kind: 'shares-code', where: f, line: i.n, what: `the old console imports code of the new console (${i.spec})`, fix: 'Take the import out: no code is shared between the two consoles.' });
        }
      }
      return out;
    },
    note: (tree) => (tree.changed || tree.inCi ? '' : `which files this change touches could not be read (${tree.changedHow || 'no diff'}); only shared code was looked at`),
  },
  {
    id: 'rule-stored-on-axhub', rules: ['r-f29653b0'],
    what: 'the new console keeps nothing in the app: no browser storage and no file written by its shell, server or plugins',
    look(tree) {
      const out = [];
      for (const f of tree.files) {
        if (!f.startsWith(NEW_CONSOLE) || !(isSource(f) || (/\.html$/.test(f) && !SKIP.test(f)))) continue;
        const lines = codeLines(tree.read(f));
        const marked = (l) => NOT_DATA.test(l.raw) || NOT_DATA.test(String(tree.read(f)).split('\n')[l.n - 2] || '');
        for (const l of lines) {
          if (marked(l)) continue;
          const b = l.text.match(BROWSER); const w = l.text.match(FILE);
          if (b) out.push({ kind: 'browser', where: f, line: l.n, what: `it keeps something in the browser (${b[0].replace(/\s+/g, '').replace(/[-+]?=$/, '')})`,
            fix: 'Keep it on axHub: the plugin\'s own tables and settings (ctx.db, ctx.settings) or the shell\'s settings store.' });
          if (w) out.push({ kind: 'file', where: f, line: l.n, what: `it writes a file (${w[1]})`,
            fix: 'Keep it on axHub: rows through amberx-db@1, files through amberx-files@1. If the line writes something that is not data, mark it `axf-data: not data (<reason>)`.' });
        }
      }
      return out;
    },
  },
  {
    id: 'rule-credentials-on-axhub', rules: ['r-268b714b'],
    what: 'no credential in the repo, hard-coded in the new console or kept by it: accounts, passwords, sessions, tokens and keys live on axHub',
    look(tree) {
      const out = [];
      for (const f of tree.files) {
        if (SKIP.test(f)) continue;
        if (SECRET_FILE.test(f)) out.push({ kind: 'secret-file', where: f, what: 'a file that holds credentials is in the repo',
          fix: 'Take it out of the repo (git rm --cached) and keep what it held on axHub; if it was ever pushed, make a new key.' });
        if (TEST.test(f) || !SECRET_TEXT.test(f)) continue;
        const text = tree.read(f);
        if (text.length > 1_500_000) continue;
        const inConsole = f.startsWith(NEW_CONSOLE) && isSource(f);
        text.split('\n').forEach((line, i) => {
          for (const [name, re] of SECRETS) if (re.test(line)) out.push({ kind: 'secret', where: f, line: i + 1, what: `${name} is written in the file`, fix: 'Take it out, make a new one (a real one is burned once it is pushed) and keep it on axHub; code reads it from there.' });
          if (!inConsole) return;
          const code = bare(line);
          if (HARD_CODED.test(code)) out.push({ kind: 'hard-coded', where: f, line: i + 1, what: `a ${code.match(HARD_CODED)[1].toLowerCase()} is written into the code`, fix: 'Read it from axHub (the host hands it in); never a value in the code.' });
          if (CRED_WORD.test(code) && (BROWSER.test(code) || FILE.test(code)) && !NOT_DATA.test(line)) out.push({ kind: 'kept-locally', where: f, line: i + 1, what: 'a credential is kept in the browser or in a file', fix: 'Keep it on axHub; every sign-in checks against axHub.' });
        });
      }
      return out;
    },
  },
  {
    id: 'rule-plugin-contract-only', rules: ['r-6e21b2e3'],
    what: 'a plugin of the new console plugs in through the plugin contract only: its own folder and manifest, no other plugin\'s code, none of the shell\'s internals, no database connection of its own',
    look(tree) {
      const out = [];
      for (const folder of pluginFolders(tree)) {
        const dir = `${NEW_PLUGINS}${folder}/`;
        const m = manifestOf(tree, folder);
        if (!m || m.$axf !== 'amberx-plugin@1' || m.id !== folder) out.push({ kind: 'manifest', where: `${dir}plugin.json`, what: !m ? 'the plugin has no manifest that can be read' : m.$axf !== 'amberx-plugin@1' ? 'the manifest is not amberx-plugin@1' : `the manifest's id (${m.id}) is not its folder (${folder})`,
          fix: 'Give the plugin a plugin.json: { "$axf": "amberx-plugin@1", "id": "<its folder>", … } (framework/core/amberx-plugin-contract.ts).' });
        for (const f of tree.files) {
          if (!f.startsWith(dir) || !isSource(f)) continue;
          for (const i of importsOf(tree.read(f))) {
            if (i.spec === 'pg' || i.spec.startsWith('pg/')) { out.push({ kind: 'own-connection', where: f, line: i.n, what: 'it opens a database connection of its own (pg)', fix: 'Use the tables the shell hands in (ctx.db); a plugin never connects by itself.' }); continue; }
            if (!i.spec.startsWith('.')) continue;
            const to = resolveRel(f, i.spec);
            if (to.startsWith(dir) || to === CONTRACT || to.startsWith(`${CONTRACT}.`)) continue;
            const other = to.startsWith(NEW_PLUGINS) ? to.slice(NEW_PLUGINS.length).split('/')[0] : '';
            if (other) out.push({ kind: 'other-plugin', where: f, line: i.n, what: `it imports the code of another plugin (${other})`, fix: `Ask ${other} through one of its registered commands or events (ctx.run / ctx.on); when it is not installed the answer is "not available".` });
            else if (to.startsWith('apps/') || /^framework\/core\/amberx-/.test(to)) out.push({ kind: 'shell-internals', where: f, line: i.n, what: `it reaches into the shell's internals (${to})`, fix: 'Use what the contract hands in (ctx: db, settings, files, run, on) and import only framework/core/amberx-plugin-contract.' });
          }
        }
      }
      return out;
    },
  },
  {
    id: 'rule-uninstall-leaves-nothing', rules: ['r-a63d3f30'],
    what: 'every plugin of the new console has a test that uninstalls it and checks nothing is left, and CI runs that test',
    look(tree) {
      const out = [];
      for (const folder of pluginFolders(tree)) {
        const dir = `${NEW_PLUGINS}${folder}/`;
        const tests = tree.files.filter((f) => f.startsWith(dir) && isCode(f) && TEST.test(f));
        const un = tests.filter((f) => /\buninstall\s*\(/.test(codeLines(tree.read(f)).map((l) => l.text).join('\n')));
        if (!un.length) { out.push({ kind: 'no-uninstall-test', where: dir, what: 'no test of the plugin uninstalls it', fix: `Add a test in ${dir} that installs the plugin, uses it, uninstalls it (loader.uninstall) and checks that no command, tile, window, setting or row of it is left.` }); continue; }
        if (!un.some((f) => tree.ci.some((c) => String(c.run).includes(f)))) out.push({ kind: 'test-not-in-ci', where: un[0], what: 'CI does not run the test that uninstalls the plugin', fix: `Add an entry to framework/cli/ci-checks.mjs whose run is the test (npx -y tsx ${un[0]}).` });
      }
      return out;
    },
  },
  {
    id: 'rule-voice-commands', rules: ['r-6016538a'],
    what: 'every command of every plugin of the new console has words to say, and the plugin\'s test does at least one by voice',
    look(tree) {
      const out = [];
      for (const folder of pluginFolders(tree)) {
        const dir = `${NEW_PLUGINS}${folder}/`;
        const m = manifestOf(tree, folder);
        if (!m) continue;   // the contract check says so
        for (const c of Array.isArray(m.commands) ? m.commands : []) {
          const said = Array.isArray(c.phrases) && c.phrases.some((p) => typeof p === 'string' && p.trim());
          if (!said) out.push({ kind: 'no-voice', where: `${dir}plugin.json`, what: `the command "${c.id}" has no words to say`, fix: `Give it phrases in plugin.json: { "id": "${c.id}", "phrases": ["…"] }.` });
        }
        const tests = tree.files.filter((f) => f.startsWith(dir) && isCode(f) && TEST.test(f));
        const byVoice = tests.some((f) => /\b(say|voice)\s*\(/.test(codeLines(tree.read(f)).map((l) => l.text).join('\n')));
        if ((m.commands || []).length && !byVoice) out.push({ kind: 'voice-not-tested', where: dir, what: 'no test of the plugin does one of its commands by voice', fix: `In the plugin's test, say one of its phrases (shell.voice('…')) and check the command it ran.` });
      }
      return out;
    },
  },
  {
    id: 'rule-own-pickers', rules: ['own-dropdowns-and-popups'],
    what: 'every drop-down, picker and yes-or-no question is the framework\'s own, drawn by the page or the app: no <select>, <datalist>, native date or time input, alert(), confirm() or prompt() in web code, and no Spinner, PopupMenu, ListPopupWindow, PopupWindow, AlertDialog, DatePickerDialog, TimePickerDialog, DropdownMenu or a Compose dialog or popup in a window of its own in Android code',
    look: ownPickerFindings,
  },
  {
    id: 'rule-checks-tied', rules: [], noGaps: ['tie', 'gaps', 'gaps-grew'],
    what: 'every framework rule says whether CI enforces it (the checks it names run in CI) or why it is words only; the gaps list only gets shorter',
    look(tree) {
      let doc; let gaps;
      try { doc = JSON.parse(tree.read('framework/schemas/framework-rules.json')); } catch { doc = null; }
      try { gaps = JSON.parse(tree.read(GAPS_REL)); } catch { gaps = null; }
      let before = null;
      try { const b = tree.base(GAPS_REL); before = b ? JSON.parse(b) : null; } catch { before = null; }
      return [
        ...tieProblems(doc, tree.ci).map((what) => ({ kind: 'tie', where: 'framework/schemas/framework-rules.json', what, fix: `Name the rule's checks in its row and in RULE_TIES (framework/core/rules-checks.mjs), or give it a wordsOnly reason there. ${SELF} list shows every rule.` })),
        ...gapsProblems(gaps).map((what) => ({ kind: 'gaps', where: GAPS_REL, what, fix: 'Fix the entry: { "where": "<path>", "kind": "<kind>", "count": <number> } under the id of one of the checks.' })),
        ...gapsGrew(before, gaps).map((what) => ({ kind: 'gaps-grew', where: GAPS_REL, what, fix: 'Take the new entry out and fix what the check found: the list holds only what was there when the check was written.' })),
      ];
    },
  },
]);

const BY_ID = new Map(CHECKS.map((c) => [c.id, c]));

/* ================================================================== ties: every rule says how it is enforced */

/** The framework's rules as rows { id, title, state, order, checks }, from a framework-rules.json document. */
export function frameworkRows(doc) {
  const order = new Map(((doc?.store?.order) || []).map((id, i) => [id, i]));
  const rows = [
    ...((doc?.rules) || []).map((r) => ({ id: r.id, title: r.title, state: r.on === false ? 'off' : 'on', checks: r.checks || [] })),
    ...((doc?.store?.rows) || []).filter((r) => r.owner === 'framework' && r.kind === 'rule').map((r) => ({ id: r.id, title: r.title, state: r.state, checks: r.checks || [] })),
  ].map((r) => ({ ...r, title: doc?.store?.edits?.[r.id]?.title || r.title }));
  rows.sort((a, b) => (order.has(a.id) ? order.get(a.id) : 1e9) - (order.has(b.id) ? order.get(b.id) : 1e9));
  return rows.map((r, i) => ({ ...r, order: i + 1 }));
}

/**
 * How each rule is enforced: [{ id, order, title, state, checked, checks: [{ id, inCi, what }], partly, wordsOnly }].
 * `ci` = the ci-checks registry.
 */
export function enforcement(rows, ci = []) {
  const reg = new Map(ci.map((c) => [c.id, c]));
  return rows.map((r) => {
    const tie = RULE_TIES[r.id] || {};
    return { id: r.id, order: r.order, title: r.title, state: r.state, checked: r.checks.length > 0,
      checks: r.checks.map((id) => ({ id, inCi: reg.has(id), what: reg.get(id)?.what || BY_ID.get(id)?.what || '' })), partly: tie.partly || '', wordsOnly: r.checks.length ? '' : tie.wordsOnly || '' };
  });
}

/** What is wrong with how the shipped rules say they are enforced; [] = every rule is checked by CI or says why not. */
export function tieProblems(doc, ci = []) {
  if (!doc || !Array.isArray(doc.rules)) return ['the rules file cannot be read'];
  const out = [];
  const reg = new Set(ci.map((c) => c.id));
  const rows = frameworkRows(doc);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  for (const r of rows) {
    const at = `rule ${r.order}, "${r.title}" (${r.id})`;
    const tie = RULE_TIES[r.id];
    for (const c of r.checks) if (!reg.has(c)) out.push(`${at} names the check ${c}, which CI does not run (it is not in framework/cli/ci-checks.mjs)`);
    if (tie?.checks && tie.wordsOnly) out.push(`${at} is said to be both checked and words only`);
    if (tie?.checks && !same(tie.checks, r.checks)) out.push(`${at}: its row names ${r.checks.join(', ') || 'no check'}, RULE_TIES names ${tie.checks.join(', ')}; the two must be the same`);
    if (!r.checks.length && !tie?.checks && !tie?.wordsOnly) out.push(`${at} has no check and does not say why: it is only words, and nothing says so`);
    if (r.checks.length && tie?.wordsOnly) out.push(`${at} names a check and is also marked words only`);
  }
  for (const id of Object.keys(RULE_TIES)) if (!rows.some((r) => r.id === id)) out.push(`RULE_TIES names ${id}, which is not a framework rule any more`);
  for (const c of CHECKS) {
    if (!reg.has(c.id)) out.push(`the check ${c.id} is not in framework/cli/ci-checks.mjs, so CI does not run it`);
    // a rule of `rules` names its checks on its own row; the store's rows that came without one name them in RULE_TIES
    for (const id of c.rules) if (!(RULE_TIES[id]?.checks || doc.rules.find((r) => r.id === id)?.checks || []).includes(c.id)) out.push(`the check ${c.id} belongs to ${id}, which does not name it`);
  }
  return out;
}

/* ================================================================== gaps: a list that only gets shorter */

const gapKey = (g) => `${g.where}\u0000${g.kind}`;
const gapList = (doc, check) => (doc && doc.gaps && Array.isArray(doc.gaps[check]) ? doc.gaps[check] : []);

/** What is wrong with a gaps document itself; [] = valid. */
export function gapsProblems(doc) {
  if (!doc || typeof doc !== 'object') return ['the gaps list cannot be read'];
  const out = [];
  if (doc.$axf !== GAPS_FRAME) out.push(`$axf must be "${GAPS_FRAME}"`);
  if (!doc.gaps || typeof doc.gaps !== 'object' || Array.isArray(doc.gaps)) return [...out, 'gaps must be { "<check id>": [ … ] }'];
  for (const [id, list] of Object.entries(doc.gaps)) {
    const c = BY_ID.get(id);
    if (!c) { out.push(`${id} is not one of the checks`); continue; }
    if (!Array.isArray(list)) { out.push(`${id}: its gaps must be a list`); continue; }
    const seen = new Set();
    for (const g of list) {
      if (!g || typeof g.where !== 'string' || !g.where || typeof g.kind !== 'string' || !g.kind || !Number.isInteger(g.count) || g.count < 1) { out.push(`${id}: an entry is not { where, kind, count }`); continue; }
      if ((c.noGaps || []).includes(g.kind)) out.push(`${id}: ${g.where} (${g.kind}) can never be a gap`);
      if (seen.has(gapKey(g))) out.push(`${id}: ${g.where} (${g.kind}) is listed twice`);
      seen.add(gapKey(g));
    }
  }
  return out;
}

/**
 * What a gaps document holds that the one before it (main's) did not: a new entry or a higher count. No `before` = the
 * first list. A check main's list has never named (a new check) brings its first list with it; once named, its key
 * stays (an emptied list is kept as []), so a list can never be filled again.
 */
export function gapsGrew(before, now) {
  if (!before || !now || !now.gaps) return [];
  const out = [];
  for (const [id, list] of Object.entries(now.gaps)) {
    if (!Array.isArray(list)) continue;
    if (!before.gaps || !Object.prototype.hasOwnProperty.call(before.gaps, id)) continue;   // a new check's first list
    const old = new Map(gapList(before, id).map((g) => [gapKey(g), g.count]));
    for (const g of list) {
      if (!g || typeof g.where !== 'string') continue;
      const was = old.get(gapKey(g));
      if (was === undefined) out.push(`${id}: ${g.where} (${g.kind}) was added to the list; the list only gets shorter`);
      else if (g.count > was) out.push(`${id}: ${g.where} (${g.kind}) went from ${was} to ${g.count}; a count never rises`);
    }
  }
  return out;
}

/** Findings grouped the way the gaps list counts them: [{ where, kind, count }], sorted. */
export function gapsOf(findings) {
  const m = new Map();
  for (const f of findings) { const k = gapKey(f); m.set(k, { where: f.where, kind: f.kind, count: (m.get(k)?.count || 0) + 1 }); }
  return [...m.values()].sort((a, b) => (a.where < b.where ? -1 : a.where > b.where ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}

/**
 * Findings against the gaps list: `broke` = what is not allowed (a finding off the list, or more of them than its
 * count: the whole group is shown), `stale` = entries that are no longer true (lower or remove them), `known` = how
 * many findings the list still covers.
 */
export function applyGaps(check, findings, gapsDoc) {
  const c = BY_ID.get(check);
  const allowed = new Map(gapList(gapsDoc, check).filter((g) => !(c?.noGaps || []).includes(g.kind)).map((g) => [gapKey(g), g]));
  const groups = new Map();
  for (const f of findings) { const k = gapKey(f); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
  const broke = []; const stale = []; let known = 0;
  for (const [k, list] of groups) {
    const g = allowed.get(k);
    if (!g) broke.push(...list);
    else if (list.length > g.count) broke.push(...list.map((f) => ({ ...f, what: `${f.what} (${list.length} here now, ${g.count} when the check was written)` })));
    else { known += list.length; if (list.length < g.count) stale.push({ where: g.where, kind: g.kind, was: g.count, now: list.length }); }
  }
  for (const [k, g] of allowed) if (!groups.has(k)) stale.push({ where: g.where, kind: g.kind, was: g.count, now: 0 });
  return { broke, stale, known };
}

/* ================================================================== running a check */

const STATES = ['on', 'watch', 'off'];
/** The state a check runs in: on when one of its rules is on, else watch when one is watched, else off. A check with no rule of its own is always on. */
export function modeOf(check, rows) {
  if (!check.rules.length) return 'on';
  const states = check.rules.map((id) => rows.find((r) => r.id === id)?.state).filter((s) => STATES.includes(s));
  return states.includes('on') ? 'on' : states.includes('watch') ? 'watch' : 'off';
}

/**
 * Run one check: { check, what, rule: { id, order, title } | null, mode, result: passed | broke | would-break | off,
 * crashed, findings (what breaks the rule), stale (gap entries no longer true), known, note }.
 * `rows` = the framework rules with their state (frameworkRows, or the store's rows). Never throws.
 */
export function runCheck(id, { tree, rows = [], gaps = null } = {}) {
  const c = BY_ID.get(id);
  if (!c) return { check: id, what: '', rule: null, mode: 'on', result: 'broke', crashed: true, findings: [{ kind: 'crash', where: 'framework/core/rules-checks.mjs', what: `there is no check "${id}"`, fix: `${SELF} list names the checks.` }], stale: [], known: 0, note: '' };
  const first = c.rules.map((r) => rows.find((x) => x.id === r)).find((r) => r && r.state !== 'off') || rows.find((x) => x.id === c.rules[0]) || null;
  const rule = first ? { id: first.id, order: first.order, title: first.title } : null;
  const mode = modeOf(c, rows);
  const base = { check: c.id, what: c.what, rule, mode, crashed: false, findings: [], stale: [], known: 0, note: '' };
  if (mode === 'off') return { ...base, result: 'off', note: 'its rule is off, so the check did not run' };
  let found; let note = '';
  try { found = c.look(tree); note = c.note ? c.note(tree) : ''; if (!Array.isArray(found)) throw new Error('the check answered something that is not a list of findings'); }
  catch (e) {
    return { ...base, crashed: true, result: mode === 'on' ? 'broke' : 'would-break',
      findings: [{ kind: 'crash', where: 'framework/core/rules-checks.mjs', what: `the check crashed (${(e && e.message) || e}); a check that crashes counts as failed`, fix: `Run it again (${SELF} run ${c.id}) and fix what it could not read, or the check itself.` }] };
  }
  const { broke, stale, known } = applyGaps(c.id, found, gaps);
  const bad = broke.length || stale.length;
  return { ...base, findings: broke, stale, known, note, result: !bad ? 'passed' : mode === 'on' ? 'broke' : 'would-break' };
}

/** One result in plain words: the rule it belongs to, what broke it, where, and how to fix it. */
export function resultWords(r) {
  const of = r.rule ? `rule ${r.rule.order}, "${r.rule.title}" (${r.rule.id})` : 'the rules\' own checks';
  if (r.result === 'off') return `– ${r.check}: not run, ${of} is off.`;
  if (r.result === 'passed') return `✓ ${r.check}: ${of} ${r.rule ? 'is kept' : 'are in order'}${r.known ? ` (${r.known} known gap${r.known === 1 ? '' : 's'} still on the list)` : ''}.${r.note ? ` Note: ${r.note}.` : ''}`;
  const head = r.result === 'broke' ? `✗ Breaks ${of}: the check ${r.check} failed.` : `! Would break ${of} (the rule is on Watch, so nothing is stopped): the check ${r.check} found something.`;
  const lines = [head, `  It checks: ${r.what}.`];
  for (const f of r.findings) {
    lines.push(`  What broke it: ${f.what}.`, `    Where: ${f.where}${f.line ? `:${f.line}` : ''}`, `    How to fix it: ${f.fix}`);
  }
  for (const s of r.stale) {
    lines.push(`  The gaps list is out of date: ${s.where} (${s.kind}) is listed with ${s.was}, there ${s.now === 1 ? 'is' : 'are'} ${s.now} now.`,
      `    Where: ${GAPS_REL}`, `    How to fix it: ${SELF} gaps --shrink (the list only gets shorter).`);
  }
  if (r.note) lines.push(`  Note: ${r.note}.`);
  lines.push(`  Run it again: ${SELF} run ${r.check}`);
  return lines.join('\n');
}

/** A result as rules-book@1 `report` takes it (one per rule the check belongs to that is not off). */
export function reportOf(r, rows, build) {
  if (r.result === 'off') return [];
  const c = BY_ID.get(r.check);
  const note = r.findings.concat(r.stale.map((s) => ({ where: GAPS_REL, what: `${s.where} is no longer a gap` }))).slice(0, 5).map((f) => `${f.where}${f.line ? `:${f.line}` : ''}: ${f.what}`).join('; ').slice(0, 1000);
  return (c?.rules || []).map((id) => rows.find((x) => x.id === id)).filter((x) => x && x.state !== 'off')
    .map((x) => ({ rule: x.id, result: r.result === 'passed' ? 'passed' : x.state === 'on' ? 'broke' : 'would-break', build, check: r.check, note }));
}

/* ================================================================== the command line */

async function liveRows(doc) {
  const rows = frameworkRows(doc);
  try {
    const { rulesThroughDoor } = await import('./framework-rules.mjs');
    const slice = await rulesThroughDoor({ owner: 'framework', kind: 'rule', state: 'any' }, { doc });
    if (slice.source !== 'store') return { rows, source: 'defaults', reason: slice.reason || '' };
    // the store's states and titles, on the shipped order; a rule the store does not hold keeps its shipped state
    const by = new Map(slice.rules.map((r) => [r.id, r]));
    return { rows: rows.map((r) => (by.has(r.id) ? { ...r, state: by.get(r.id).state, title: by.get(r.id).title, order: by.get(r.id).order } : r)), source: 'store', reason: '' };
  } catch (e) { return { rows, source: 'defaults', reason: String((e && e.message) || e) }; }
}

async function main(argv) {
  const json = argv.includes('--json');
  const pos = argv.filter((a) => !a.startsWith('--'));
  const [cmd = 'list', ref] = pos;
  const tree = await repoTree();
  const doc = JSON.parse(tree.read('framework/schemas/framework-rules.json'));
  let gaps = null;
  try { gaps = JSON.parse(tree.read(GAPS_REL)); } catch { gaps = null; }

  if (cmd === 'list') {
    const table = enforcement(frameworkRows(doc), tree.ci);
    const words = table.filter((r) => !r.checked).length;
    if (json) return void console.log(JSON.stringify({ ok: true, frame: FRAME, rules: table }, null, 2));
    console.log(table.map((r) => `${String(r.order).padStart(2)}. ${r.title} (${r.id})\n    ${r.checked ? `Checked by CI: ${r.checks.map((c) => `${c.id}${c.inCi ? '' : ' [NOT IN CI]'}`).join(', ')}${r.partly ? `\n    Still words: ${r.partly}` : ''}` : `Words only: ${r.wordsOnly || '(no reason given)'}`}`).join('\n'));
    console.log(`rules-checks: ${table.length} rules, ${table.length - words} checked by CI, ${words} words only`);
    return;
  }
  if (cmd === 'gaps') {
    const now = { $axf: GAPS_FRAME, gaps: {} };
    for (const c of CHECKS) {
      let found = [];
      try { found = c.look(tree); } catch (e) { console.error(`rules-checks: ${c.id} crashed (${e.message})`); process.exitCode = 1; continue; }
      const list = gapsOf(found.filter((f) => !(c.noGaps || []).includes(f.kind)));
      if (argv.includes('--shrink')) {
        const have = new Map(list.map((g) => [gapKey(g), g.count]));
        const kept = gapList(gaps, c.id).map((g) => ({ ...g, count: Math.min(g.count, have.get(gapKey(g)) || 0) })).filter((g) => g.count > 0);
        if (kept.length || Object.prototype.hasOwnProperty.call(gaps?.gaps || {}, c.id)) now.gaps[c.id] = kept;   // a listed check keeps its key: an emptied list is never filled again
      } else if (list.length) now.gaps[c.id] = list;
    }
    if (argv.includes('--shrink')) {
      const out = { ...(gaps || {}), $axf: GAPS_FRAME, gaps: now.gaps };
      writeFileSync(join(ROOT, GAPS_REL), `${JSON.stringify(out, null, 2)}\n`);   // axf-data: not data (the checked-in list of known gaps, a contract file)
      console.log(`rules-checks: ${GAPS_REL} shortened to ${Object.values(now.gaps).flat().length} entr${Object.values(now.gaps).flat().length === 1 ? 'y' : 'ies'}`);
    } else console.log(JSON.stringify(now, null, 2));
    return;
  }
  if (cmd === 'run') {
    const ids = argv.includes('--all') ? CHECKS.map((c) => c.id) : ref ? [ref] : null;
    if (!ids) { console.error(`rules-checks: say which check: run <${CHECKS.map((c) => c.id).join(' | ')}> or --all`); process.exitCode = 1; return; }
    const live = await liveRows(doc);
    const results = ids.map((id) => runCheck(id, { tree, rows: live.rows, gaps }));
    const bad = results.filter((r) => r.result === 'broke');
    const build = process.env.AXF_BUILD_ID || process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || 'local';
    if (json) console.log(JSON.stringify({ ok: !bad.length, frame: FRAME, states: live.source, results, report: results.flatMap((r) => reportOf(r, live.rows, build)) }, null, 2));
    else {
      console.log(results.map(resultWords).join('\n'));
      console.log(`rules-checks: ${results.length} check${results.length === 1 ? '' : 's'}, ${bad.length} failed, ${results.filter((r) => r.result === 'would-break').length} would fail on Watch, ${results.filter((r) => r.result === 'off').length} off (rule states from ${live.source === 'store' ? 'the rules store' : `the shipped defaults${live.reason ? `: ${live.reason}` : ''}`})`);
    }
    if (bad.length) process.exitCode = 1;
    return;
  }
  console.error(`rules-checks: unknown command "${cmd}" (list | run | gaps)`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`rules-checks: crashed, which counts as failed (${(e && e.stack) || e})`); process.exit(1); });
}
