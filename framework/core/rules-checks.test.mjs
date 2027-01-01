#!/usr/bin/env node
/**
 * rules-checks@1 proven (framework/core/rules-checks.mjs). Fails when:
 *
 *   - a rule check passes an example that breaks its rule, or fails one that keeps it (each check: one of each)
 *   - a failure does not name the rule it belongs to, what broke it, where, and how to fix it
 *   - a rule that is Off still runs its check, a rule on Watch stops a build, or a check that crashes counts as passed
 *   - a known gap blocks a build, a new one gets through, or the gaps list can grow
 *   - a shipped framework rule neither names checks that CI runs nor says why it is words only
 *   - this checkout itself breaks one of the checks
 *   - a kind of check that is data passes a small tree that breaks it, or fails one that keeps it (each kind: both)
 *   - a check tried on the code as it is today does not say what it looks for and what it would catch now
 *   - an On rule that is broken does not stop, or does not say which rule, where and how to fix it; Watch stops
 *   - the one runner reads the shipped copy of the rules instead of the rules it is handed
 *
 *   node framework/core/rules-checks.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CHECKS, GAPS_FRAME, GAPS_REL, RULE_TIES, applyGaps, enforcement, frameworkRows, gapsGrew, gapsOf, gapsProblems, memTree, modeOf, repoTree, reportOf, resultWords, runCheck, tieProblems,
  CHECK_KINDS, DATA_FRAME, checkLooksFor, checkProblems, globTest, lookData, runRuleChecks, tryCheck,
} from './rules-checks.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
let n = 0; const failed = [];
const check = (name, ok, detail) => { n++; if (!ok) { failed.push(name); console.error(`✗ ${name}${detail === undefined ? '' : `\n    ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`); } };

const doc = JSON.parse(readFileSync(`${ROOT}framework/schemas/framework-rules.json`, 'utf8'));
const rows = frameworkRows(doc);
const withState = (id, state) => rows.map((r) => (r.id === id ? { ...r, state } : r));
const P = 'apps/devconsole/plugins/';
const CONTRACT_IMPORT = "import type { PluginModule } from '../../../../framework/core/amberx-plugin-contract';\n";
const manifest = (id, commands = [{ id: 'open', phrases: ['open the notes'] }]) => JSON.stringify({ $axf: 'amberx-plugin@1', id, commands });
/** A plugin that keeps every rule: its manifest, the contract only, a test that uninstalls it and says a phrase. */
const goodPlugin = {
  [`${P}notes/plugin.json`]: manifest('notes'),
  [`${P}notes/index.ts`]: `${CONTRACT_IMPORT}import { rows } from './rows';\nexport const plugin = { run: async (ctx) => ctx.db.table('notes') };\n`,
  [`${P}notes/rows.ts`]: 'export const rows = [];\n',
  [`${P}notes/notes.test.ts`]: "const said = await shell.voice('open the notes');\nconst un = await loader.uninstall('notes');\n",
};
const ci = [{ id: 'devconsole-notes-plugin', run: `npx -y tsx ${P}notes/notes.test.ts` }];
// made of pieces so this file holds no key of its own
const fakeToken = `${'gh'}p_${'a1B2c3D4e5F6'.repeat(3)}`;

// rule-own-pickers: the framework's own pieces and what Android insists on showing itself pass; each forbidden one fails
const WEB_BAD = 'apps/demo/src/Bad.tsx';
const PAGE_BAD = 'apps/demo/public/old.html';
const KT_BAD = 'apps/phone-connect/app/src/main/java/ai/amberx/x/Bad.kt';
const JAVA_BAD = 'apps/console-droid/app/src/main/java/ai/amberx/x/Bad.java';
const LAYOUT_BAD = 'apps/console-droid/app/src/main/res/layout/bad.xml';
const PICKERS_OK = {
  'apps/demo/src/Good.tsx': [
    "import { Select, Dropdown, askYesNo, tellMessage } from '../axf/react';",
    "const ok = await askYesNo({ title: 'Delete it?', danger: true }); await tellMessage({ title: 'Saved' });",
    '<Select options={sizes} value={size} onChange={setSize} />',
    '<Dropdown kind="date" value={day} onChange={setDay} /> <Dropdown kind="time" value={at} />',
    '<input type="text" value={q} /> <input type="checkbox" />',
    "if (await rt.confirm('x')) ui.alert('y'); dialogs.prompt('z');",
    "const link = 'javascript:alert(1)';   // a link that is refused, not a call",
    '// no <select> here, and no alert() or confirm()',
    '/* <datalist> was here */',
    '<select value={v}>   {/* axf-own-pickers: allowed (a picture of the old screen in the guide) */}',
  ].join('\n'),
  'apps/demo/src/Shadow.ts': "const confirm = (m: string) => askYesNo({ message: m });\nexport async function go() { if (await confirm('Go?')) prompt2(); }\nclass Box { alert(x: string) { return x; } }\n",
  'apps/demo/src/Bad.test.tsx': '<select></select>; alert(1);\n',
  'apps/demo/public/ok.html': '<label>Size <input class="fx-input" type="number"></label>\n',
  'framework/spec/check-own.mjs': "ok('no <select>', !/<select\\b/.test(src));\n",
  'apps/phone-connect/app/src/main/java/ai/amberx/x/Good.kt': [
    'package ai.amberx.x',
    'import ai.amberx.axf.ui.components.AxfDropdown',
    'import ai.amberx.axf.ui.components.AxfQuestion',
    'import ai.amberx.axf.ui.components.AxfDropdownView',
    'import ai.amberx.axf.ui.components.AxfQuestionView',
    'import android.content.Intent',
    'import androidx.compose.ui.window.PopupProperties',
    'fun screen() {',
    '  AxfDropdown(open, options, value) { }',
    '  AxfQuestion("Delete it?", "It cannot be brought back.", onAnswer = { }, danger = true)',
    '  val dd = AxfDropdownView(context, theme, label = "Size")',
    '  AxfQuestionView.ask(root, theme, "Leave?", "…") { }',
    '  info.className = "android.widget.Spinner"   // what TalkBack hears, not a Spinner',
    '  requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)   // the permission question',
    '  startActivity(Intent(Intent.ACTION_OPEN_DOCUMENT))   // the file picker',
    '  startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(apk, "application/vnd.android.package-archive"))   // the installer',
    '  imm.showSoftInput(field, 0)   // the keyboard',
    '  startActivity(Intent.createChooser(send, "Share"))   // the share sheet',
    '  // an AlertDialog in a comment, and a Dialog( in a comment',
    '}',
    'fun Spinner(on: Boolean) {}   // our own busy circle, not android.widget.Spinner',
  ].join('\n'),
  'apps/phone-connect/app/src/test/java/ai/amberx/x/BadTest.kt': 'import android.app.AlertDialog\nval d = AlertDialog.Builder(ctx)\n',
  'apps/console-droid/app/src/main/res/layout/ok.xml': '<LinearLayout><TextView android:text="Spinner" /></LinearLayout>\n',
};
const PICKERS_BAD = {
  [WEB_BAD]: [
    '<select value={v} onChange={(e) => set(e.target.value)}><option>A</option></select>',
    '<input list="names" /><datalist id="names"><option value="A" /></datalist>',
    '<input type="date" value={day} />',
    "alert('Saved');",
    "if (window.confirm('Delete it?')) go();",
    "const name = prompt('Name');",
    "const s = document.createElement('select');",
  ].join('\n'),
  [PAGE_BAD]: '<input type="time" step="900"><button onclick="confirm(\'Sure?\')">Go</button>\n',
  [KT_BAD]: [
    'package ai.amberx.x',
    'import android.widget.Spinner',
    'import android.widget.PopupMenu',
    'import android.widget.ListPopupWindow',
    'import androidx.compose.material3.*',
    'import androidx.compose.ui.window.Dialog',
    'import androidx.compose.ui.window.Popup',
    'fun a() {',
    '  val s = Spinner(context)',
    '  PopupMenu(context, anchor).show()',
    '  ListPopupWindow(context).show()',
    '  DropdownMenu(expanded, onDismissRequest = { }) { }',
    '  AlertDialog(onDismissRequest = { }, confirmButton = { })',
    '  Dialog(onDismissRequest = { }) { }',
    '  Popup(alignment = Alignment.Center) { }',
    '  ModalBottomSheet(onDismissRequest = { }) { }',
    '}',
  ].join('\n'),
  [JAVA_BAD]: [
    'package ai.amberx.x;',
    'import android.app.DatePickerDialog;',
    'import android.app.TimePickerDialog;',
    'import android.widget.PopupWindow;',
    'class Bad {',
    '  void a() {',
    '    new DatePickerDialog(ctx, l, 2026, 11, 26).show();',
    '    new TimePickerDialog(ctx, l, 10, 0, true).show();',
    '    new PopupWindow(view).showAsDropDown(anchor);',
    '    new android.app.AlertDialog.Builder(ctx).setMessage("Sure?").show();',
    '  }',
    '}',
  ].join('\n'),
  [LAYOUT_BAD]: '<LinearLayout>\n  <Spinner android:id="@+id/size" />\n</LinearLayout>\n',
};
const PICKER_KINDS = [
  ['select', WEB_BAD], ['datalist', WEB_BAD], ['date-time', PAGE_BAD], ['alert', WEB_BAD], ['confirm', PAGE_BAD], ['prompt', WEB_BAD],
  ['spinner', LAYOUT_BAD], ['popup-menu', KT_BAD], ['list-popup', KT_BAD], ['popup-window', JAVA_BAD], ['alert-dialog', JAVA_BAD], ['date-picker', JAVA_BAD],
  ['time-picker', JAVA_BAD], ['dropdown-menu', KT_BAD], ['compose-dialog', KT_BAD], ['compose-popup', KT_BAD], ['dialog', KT_BAD],
];

/**
 * Each check: an example that keeps its rule and one that must fail, with the kind of finding and where it is.
 */
const EXAMPLES = {
  'rule-new-console-only': {
    pass: memTree({ files: { 'apps/devconsole/main.mjs': "import { shell } from '../../framework/core/amberx-shell';\n", 'apps/console-web/src/App.tsx': 'export {};\n' }, changed: ['apps/devconsole/main.mjs', 'framework/core/rules-checks.mjs'] }),
    fail: memTree({ files: { 'apps/devconsole/main.mjs': `import { grid } from '../console-${'web'}/src/grid';\n`, 'apps/console-web/plugins/zz-example/web/page.tsx': 'export {};\n' }, changed: ['apps/console-web/plugins/zz-example/web/page.tsx', 'apps/devconsole/main.mjs'] }),
    kinds: { changed: 'apps/console-web/plugins/zz-example/web/page.tsx', 'shares-code': 'apps/devconsole/main.mjs' },
  },
  'rule-stored-on-axhub': {
    pass: memTree({ files: { 'apps/devconsole/server/host.ts': "// localStorage is never used here\nawait ctx.settings.set('theme', v);\nwriteFileSync(out, bundle);   // axf-data: not data (the built page, made at build time)\n", 'apps/devconsole/server/host.test.ts': "writeFileSync(tmp, 'x');\n", 'apps/demo/src/a.ts': "localStorage.setItem('a', '1');\n" } }),
    fail: memTree({ files: { 'apps/devconsole/main.mjs': "localStorage.setItem('theme', v);\n", 'apps/devconsole/server/host.ts': "import { writeFileSync } from 'node:fs';\nwriteFileSync('/data/state.json', JSON.stringify(state));\n" } }),
    kinds: { browser: 'apps/devconsole/main.mjs', file: 'apps/devconsole/server/host.ts' },
  },
  'rule-credentials-on-axhub': {
    pass: memTree({ files: { 'apps/devconsole/server/host.ts': "export const ENV = { secret: 'AMBERX_WALL_SECRET' };\nconst token = process.env.AXHUB_TOKEN;\nconst session = await hub.session(cookie);\n", '.env.example': 'AXHUB_TOKEN=\n', 'deploy/x.sh': 'psql "$AMBERX_DATABASE_URL"\n' } }),
    fail: memTree({ files: { 'apps/devconsole/server/host.ts': `const password = 'hunter2-hunter2';\nlocalStorage.setItem('session', token);\n`, 'deploy/x.sh': `GITHUB_TOKEN=${fakeToken}\n`, 'deploy/.env': 'A=1\n' } }),
    kinds: { 'hard-coded': 'apps/devconsole/server/host.ts', 'kept-locally': 'apps/devconsole/server/host.ts', secret: 'deploy/x.sh', 'secret-file': 'deploy/.env' },
  },
  'rule-plugin-contract-only': {
    pass: memTree({ files: { ...goodPlugin, 'framework/libs/datagrid/index.ts': 'export {};\n', [`${P}notes/grid.ts`]: "import { grid } from '../../../../framework/libs/datagrid/index';\n" } }),
    fail: memTree({ files: { ...goodPlugin,
      [`${P}notes/index.ts`]: `${CONTRACT_IMPORT}import { book } from '../rules/index';\nimport { host } from '../../server/host';\nimport { shell } from '../../../../framework/core/amberx-shell';\nimport pg from 'pg';\n`,
      [`${P}rules/plugin.json`]: manifest('rulez'), [`${P}rules/index.ts`]: 'export const book = 1;\n' } }),
    kinds: { 'other-plugin': `${P}notes/index.ts`, 'shell-internals': `${P}notes/index.ts`, 'own-connection': `${P}notes/index.ts`, manifest: `${P}rules/plugin.json` },
  },
  'rule-uninstall-leaves-nothing': {
    pass: memTree({ files: goodPlugin, ci }),
    fail: memTree({ files: { ...goodPlugin, [`${P}todo/plugin.json`]: manifest('todo'), [`${P}todo/index.ts`]: 'export {};\n', [`${P}todo/todo.test.ts`]: '// uninstall( is only mentioned in a comment\nawait shell.voice("open todo");\n' }, ci: [] }),
    kinds: { 'no-uninstall-test': `${P}todo/`, 'test-not-in-ci': `${P}notes/notes.test.ts` },
  },
  'rule-voice-commands': {
    pass: memTree({ files: goodPlugin, ci }),
    fail: memTree({ files: { ...goodPlugin, [`${P}notes/plugin.json`]: manifest('notes', [{ id: 'open', phrases: ['open the notes'] }, { id: 'wipe', phrases: [] }, { id: 'pin' }]), [`${P}notes/notes.test.ts`]: "await loader.uninstall('notes');\n" } }),
    kinds: { 'no-voice': `${P}notes/plugin.json`, 'voice-not-tested': `${P}notes/` },
  },
  'rule-own-pickers': {
    pass: memTree({ files: PICKERS_OK }),
    fail: memTree({ files: PICKERS_BAD }),
    kinds: Object.fromEntries(PICKER_KINDS.map(([kind, where]) => [kind, where])),
  },
};

/* ------------------------------------------------------------------ each check: one that passes, one that must fail */

for (const c of CHECKS.filter((x) => x.rules.length)) {
  const ex = EXAMPLES[c.id];
  check(`${c.id} has an example that passes and one that must fail`, !!ex);
  if (!ex) continue;
  const good = runCheck(c.id, { tree: ex.pass, rows });
  check(`${c.id}: the example that keeps the rule passes`, good.result === 'passed' && !good.findings.length, good.findings);
  const bad = runCheck(c.id, { tree: ex.fail, rows });
  check(`${c.id}: the example that breaks the rule fails`, bad.result === 'broke' && bad.findings.length > 0, bad);
  for (const [kind, where] of Object.entries(ex.kinds)) check(`${c.id}: it finds ${kind} in ${where}`, bad.findings.some((f) => f.kind === kind && f.where === where), bad.findings.map((f) => `${f.kind} ${f.where}`));
  const rule = rows.find((r) => r.id === c.rules[0]);
  const words = resultWords(bad);
  check(`${c.id}: the failure names its rule, what broke it, where, and how to fix it`, !!rule && words.includes(`Breaks rule ${rule.order}, "${rule.title}" (${rule.id})`) && bad.findings.every((f) => f.what && f.where && f.fix && words.includes(`What broke it: ${f.what}.`) && words.includes(`Where: ${f.where}`) && words.includes(`How to fix it: ${f.fix}`)) && words.includes(`Run it again: node framework/core/rules-checks.mjs run ${c.id}`), words);
  check(`${c.id}: every rule it belongs to is a framework rule that names it`, c.rules.every((id) => rows.find((r) => r.id === id)?.checks.includes(c.id)));

  // the rule's state: Off = not run, Watch = says so and stops nothing
  const off = c.rules.reduce((rs, id) => rs.map((r) => (r.id === id ? { ...r, state: 'off' } : r)), rows);
  const offRun = runCheck(c.id, { tree: ex.fail, rows: off });
  check(`${c.id}: its rule turned off turns the check off`, offRun.result === 'off' && !offRun.findings.length && /not run/.test(resultWords(offRun)) && !reportOf(offRun, off, 'b1').length);
  const watch = c.rules.reduce((rs, id) => rs.map((r) => (r.id === id ? { ...r, state: 'watch' } : r)), rows);
  const watched = runCheck(c.id, { tree: ex.fail, rows: watch });
  check(`${c.id}: on Watch it says what it would have stopped and stops nothing`, watched.result === 'would-break' && watched.findings.length === bad.findings.length && /^! Would break rule/.test(resultWords(watched)) && reportOf(watched, watch, 'b1').every((x) => x.result === 'would-break'));
  check(`${c.id}: a result is reported per rule, as the rules book takes it`, reportOf(bad, rows, 'b1').length === c.rules.filter((id) => rows.find((r) => r.id === id)?.state !== 'off').length && reportOf(bad, rows, 'b1').every((x) => x.result === 'broke' && x.build === 'b1' && x.check === c.id && x.note) && reportOf(good, rows, 'b1').every((x) => x.result === 'passed'));
}

// the two old-console rules share one check: it runs while either is on
check('a check of two rules runs while one of them is on', modeOf(CHECKS[0], withState('r-2fce2d5c', 'off')) === 'on' && modeOf(CHECKS[0], withState('r-2fce2d5c', 'off').map((r) => (r.id === 'r-712b8573' ? { ...r, state: 'watch' } : r))) === 'watch');
const noDiff = runCheck('rule-new-console-only', { tree: memTree({ files: {}, changed: null, changedHow: 'no base commit here (origin/main)' }), rows });
check('with no diff to read the old-console check says so instead of guessing', noDiff.result === 'passed' && /could not be read/.test(noDiff.note) && /Note:/.test(resultWords(noDiff)));
const blind = runCheck('rule-new-console-only', { tree: memTree({ files: {}, changed: null, changedHow: 'no base commit here (origin/main)', inCi: true }), rows });
check('in CI, not being able to tell what changed counts as failed', blind.result === 'broke' && blind.findings[0]?.kind === 'no-diff' && /counts as failed/.test(resultWords(blind)) && gapsProblems({ $axf: GAPS_FRAME, gaps: { 'rule-new-console-only': [{ where: '.git', kind: 'no-diff', count: 1 }] } }).length === 1);
check('a comment or a test never counts as storing something', runCheck('rule-stored-on-axhub', { tree: memTree({ files: { 'apps/devconsole/a.ts': '/* localStorage\n writeFileSync( */\n// sessionStorage\nconst url = "https://x/y"; // indexedDB\n' } }), rows }).result === 'passed');

// rule-own-pickers: every forbidden one is found on its own line, web and Android, and named with the piece to use
{
  const bad = runCheck('rule-own-pickers', { tree: memTree({ files: PICKERS_BAD }), rows });
  const at = (where, line) => bad.findings.filter((f) => f.where === where && f.line === line).map((f) => f.kind).sort().join(',');
  check('rule-own-pickers: each web one is found on its line', at(WEB_BAD, 1) === 'select' && at(WEB_BAD, 2) === 'datalist' && at(WEB_BAD, 3) === 'date-time' && at(WEB_BAD, 4) === 'alert' && at(WEB_BAD, 5) === 'confirm' && at(WEB_BAD, 6) === 'prompt' && at(WEB_BAD, 7) === 'select' && at(PAGE_BAD, 1) === 'confirm,date-time', bad.findings.map((f) => `${f.kind} ${f.where}:${f.line}`));
  check('rule-own-pickers: each Android one is found on its line (an import alone is not a use)', at(KT_BAD, 9) === 'spinner' && at(KT_BAD, 10) === 'popup-menu' && at(KT_BAD, 11) === 'list-popup' && at(KT_BAD, 12) === 'dropdown-menu' && at(KT_BAD, 13) === 'alert-dialog' && at(KT_BAD, 14) === 'compose-dialog' && at(KT_BAD, 15) === 'compose-popup' && at(KT_BAD, 16) === 'dialog'
    && at(JAVA_BAD, 7) === 'date-picker' && at(JAVA_BAD, 8) === 'time-picker' && at(JAVA_BAD, 9) === 'popup-window' && at(JAVA_BAD, 10) === 'alert-dialog' && at(LAYOUT_BAD, 2) === 'spinner' && !bad.findings.some((f) => f.where === KT_BAD && f.line < 9), bad.findings.map((f) => `${f.kind} ${f.where}:${f.line}`));
  check('rule-own-pickers: every finding names the framework piece to use, with a good and a bad example', bad.findings.every((f) => /Good: .+ Bad: /.test(f.fix) && /(Select|Dropdown|askYesNo|tellMessage|DialogHost|AxfDropdown|AxfSelectField|AxfQuestion|AxfMessage|AxfDropdownView|AxfQuestionView)/.test(f.fix)));
  const words = resultWords(bad);
  check('rule-own-pickers: the failure says the file and the line', words.includes(`Where: ${WEB_BAD}:1`) && words.includes(`Where: ${KT_BAD}:13`) && words.includes(`Where: ${LAYOUT_BAD}:2`), words);
  const ok = runCheck('rule-own-pickers', { tree: memTree({ files: PICKERS_OK }), rows });
  check('rule-own-pickers: the framework\'s own pieces, the permission question, file picker, installer, keyboard and share sheet pass', ok.result === 'passed', ok.findings.map((f) => `${f.kind} ${f.where}:${f.line}`));
  const marked = runCheck('rule-own-pickers', { tree: memTree({ files: { 'apps/demo/src/x.tsx': '// axf-own-pickers: allowed ()\n<select />\n' } }), rows });
  check('rule-own-pickers: a marker without a reason lets nothing through', marked.result === 'broke');
  const fileOk = runCheck('rule-own-pickers', { tree: memTree({ files: { 'framework/spec/page/index.html': '<!doctype html>\n<!-- axf-own-pickers: allowed file (a test page that holds the browser\'s pickers on purpose) -->\n<select></select>\n' } }), rows });
  check('rule-own-pickers: a test page that says why in its first lines is let through', fileOk.result === 'passed');
}
const firstList = { $axf: GAPS_FRAME, gaps: { 'rule-own-pickers': [{ where: 'apps/demo/src/a.tsx', kind: 'select', count: 4 }] } };
check('a new check brings its first gaps list; once main lists it, it only gets shorter', !gapsGrew({ $axf: GAPS_FRAME, gaps: {} }, firstList).length
  && gapsGrew({ $axf: GAPS_FRAME, gaps: { 'rule-own-pickers': [] } }, firstList).some((p) => /was added/.test(p)));

/* ------------------------------------------------------------------ a crash counts as failed */

const broken = { files: ['apps/devconsole/main.mjs'], read: () => { throw new Error('disk gone'); }, changed: [], ci: [], base: () => null };
const crash = runCheck('rule-stored-on-axhub', { tree: broken, rows });
check('a check that crashes counts as failed, not as passed', crash.result === 'broke' && crash.crashed && /crashed \(disk gone\)/.test(resultWords(crash)) && reportOf(crash, rows, 'b1')[0]?.result === 'broke');
check('a crash on Watch still stops nothing', runCheck('rule-stored-on-axhub', { tree: broken, rows: withState('r-f29653b0', 'watch') }).result === 'would-break');
check('a check nobody wrote counts as failed', runCheck('rule-nope', { tree: memTree(), rows }).result === 'broke');

/* ------------------------------------------------------------------ gaps: old code does not block, the list only gets shorter */

const storeFail = EXAMPLES['rule-stored-on-axhub'].fail;
const found = CHECKS.find((c) => c.id === 'rule-stored-on-axhub').look(storeFail);
const gaps = { $axf: GAPS_FRAME, gaps: { 'rule-stored-on-axhub': gapsOf(found) } };
const known = runCheck('rule-stored-on-axhub', { tree: storeFail, rows, gaps });
check('a gap that was there when the check was written does not block a build', known.result === 'passed' && known.known === found.length && /known gap/.test(resultWords(known)), known);
const more = memTree({ files: { 'apps/devconsole/main.mjs': "localStorage.setItem('theme', v);\nsessionStorage.setItem('x', v);\n", 'apps/devconsole/server/host.ts': storeFail.read('apps/devconsole/server/host.ts'), 'apps/devconsole/new.ts': "indexedDB.open('x');\n" } });
const grew = runCheck('rule-stored-on-axhub', { tree: more, rows, gaps });
check('one more in a listed file, or a new file, fails', grew.result === 'broke' && grew.findings.some((f) => f.where === 'apps/devconsole/new.ts') && grew.findings.some((f) => f.where === 'apps/devconsole/main.mjs' && /2 here now, 1 when the check was written/.test(f.what)) && !grew.findings.some((f) => f.where === 'apps/devconsole/server/host.ts'), grew.findings);
const fixed = runCheck('rule-stored-on-axhub', { tree: memTree({ files: { 'apps/devconsole/server/host.ts': storeFail.read('apps/devconsole/server/host.ts') } }), rows, gaps });
check('a gap that was fixed fails until it is taken off the list', fixed.result === 'broke' && fixed.stale.some((s) => s.where === 'apps/devconsole/main.mjs' && s.now === 0) && /gaps --shrink/.test(resultWords(fixed)), fixed);
check('applyGaps counts what the list still covers', applyGaps('rule-stored-on-axhub', found, gaps).known === found.length && applyGaps('rule-stored-on-axhub', found, null).broke.length === found.length);
check('a change to the old console can never be a gap', gapsProblems({ $axf: GAPS_FRAME, gaps: { 'rule-new-console-only': [{ where: 'apps/console-web/x.ts', kind: 'changed', count: 1 }] } }).some((p) => /can never be a gap/.test(p))
  && runCheck('rule-new-console-only', { tree: EXAMPLES['rule-new-console-only'].fail, rows, gaps: { $axf: GAPS_FRAME, gaps: { 'rule-new-console-only': [{ where: 'apps/console-web/plugins/zz-example/web/page.tsx', kind: 'changed', count: 1 }] } } }).findings.some((f) => f.kind === 'changed'));
check('a gaps list is refused when it is not one', gapsProblems(null).length === 1 && gapsProblems({ $axf: 'x', gaps: {} }).length === 1 && gapsProblems({ $axf: GAPS_FRAME, gaps: { nope: [] } }).length === 1 && gapsProblems({ $axf: GAPS_FRAME, gaps: { 'rule-stored-on-axhub': [{ where: 'a', kind: 'file' }] } }).length === 1 && !gapsProblems(gaps).length);
const one = { $axf: GAPS_FRAME, gaps: { 'rule-stored-on-axhub': [{ where: 'a.ts', kind: 'file', count: 2 }] } };
check('the list may get shorter', !gapsGrew(one, { ...one, gaps: {} }).length && !gapsGrew(one, { ...one, gaps: { 'rule-stored-on-axhub': [{ where: 'a.ts', kind: 'file', count: 1 }] } }).length && !gapsGrew(null, one).length);
check('the list may not get longer: no new entry, no higher count', gapsGrew(one, { ...one, gaps: { 'rule-stored-on-axhub': [{ where: 'a.ts', kind: 'file', count: 3 }] } }).some((p) => /from 2 to 3/.test(p)) && gapsGrew(one, { ...one, gaps: { 'rule-stored-on-axhub': [{ where: 'a.ts', kind: 'file', count: 2 }, { where: 'b.ts', kind: 'file', count: 1 }] } }).some((p) => /b\.ts .*was added/.test(p)));

/* ------------------------------------------------------------------ every rule says whether CI enforces it */

const real = await repoTree(ROOT);
const tied = (files, base) => runCheck('rule-checks-tied', { tree: memTree({ files: { 'framework/schemas/framework-rules.json': JSON.stringify(doc), [GAPS_REL]: JSON.stringify({ $axf: GAPS_FRAME, gaps: {} }), ...files }, ci: real.ci, base }), rows });
check('rule-checks-tied: the shipped rules pass', tied({}).result === 'passed', tied({}).findings.map((f) => f.what));
const wordless = structuredClone(doc); wordless.store.rows.push({ id: 'r-new-one', owner: 'framework', kind: 'rule', title: 'A new rule', text: 'New.', why: '', appliesTo: ['all'], state: 'on', checks: [] }); wordless.store.order.push('r-new-one');
const t1 = tied({ 'framework/schemas/framework-rules.json': JSON.stringify(wordless) });
check('rule-checks-tied: a rule with no check and no reason must fail', t1.result === 'broke' && t1.findings.some((f) => /"A new rule" \(r-new-one\) has no check and does not say why/.test(f.what)) && /How to fix it: Name the rule's checks/.test(resultWords(t1)), t1.findings.map((f) => f.what));
const ghost = structuredClone(doc); ghost.store.rows.find((r) => r.id === 'r-268b714b').checks = ['no-such-check'];
check('rule-checks-tied: a rule that names a check CI does not run must fail', tied({ 'framework/schemas/framework-rules.json': JSON.stringify(ghost) }).findings.some((f) => /names the check no-such-check, which CI does not run/.test(f.what)));
const dropped = structuredClone(doc); dropped.store.rows.find((r) => r.id === 'r-2fce2d5c').checks = [];
check('rule-checks-tied: taking a check off a protecting rule must fail', tied({ 'framework/schemas/framework-rules.json': JSON.stringify(dropped) }).findings.some((f) => /r-2fce2d5c/.test(f.what)));
check('rule-checks-tied: a gaps list that grew against main must fail', tied({ [GAPS_REL]: JSON.stringify(one) }, { [GAPS_REL]: JSON.stringify({ $axf: GAPS_FRAME, gaps: { 'rule-stored-on-axhub': [] } }) }).findings.some((f) => f.kind === 'gaps-grew')
  && tied({ [GAPS_REL]: JSON.stringify(one) }, { [GAPS_REL]: JSON.stringify(one) }).result === 'passed' && tied({ [GAPS_REL]: '{' }).findings.some((f) => f.kind === 'gaps'));
check('rule-checks-tied is not tied to a rule a person can switch off', modeOf(CHECKS.find((c) => c.id === 'rule-checks-tied'), rows.map((r) => ({ ...r, state: 'off' }))) === 'on');

const table = enforcement(rows, real.ci);
check('every framework rule is checked by CI or says why it is words only', table.length === rows.length && table.every((r) => (r.checked ? r.checks.every((c) => c.inCi) && !r.wordsOnly : r.wordsOnly.length > 20)), table.filter((r) => !(r.checked ? r.checks.every((c) => c.inCi) : r.wordsOnly)).map((r) => r.id));
// a rule added after the old table was brought over ships with its checks on its own row: it never was words only
const CAME_WITH_CHECKS = ['settings-page-from-the-list'];
const before = Object.keys(RULE_TIES).length;
check('the rules that had no check: each is now checked or marked words only', before === rows.filter((r) => !doc.rules.some((x) => x.id === r.id) && !CAME_WITH_CHECKS.includes(r.id)).length && Object.values(RULE_TIES).every((t) => !!t.checks !== !!t.wordsOnly));
for (const id of ['r-2fce2d5c', 'r-f29653b0', 'r-268b714b', 'r-6e21b2e3', 'r-a63d3f30']) check(`the protecting rule ${id} is checked by a check written for it`, table.find((r) => r.id === id)?.checks.some((c) => c.inCi && CHECKS.some((x) => x.id === c.id)));
check('tieProblems is empty for what ships', !tieProblems(doc, real.ci).length, tieProblems(doc, real.ci));

/* ------------------------------------------------------------------ checks as data: each kind, on a small tree of files */

const SMALL = {
  'apps/notes/project.manifest.json': JSON.stringify({ name: 'notes', repo: 'x' }),
  'apps/notes/src/main.ts': "import { rows } from './rows';\n// localStorage is not used here\nexport const start = () => rows.length;\n",
  'apps/notes/src/rows.ts': 'export const rows = [];\n',
  'apps/notes/src/rows.test.ts': "localStorage.setItem('in a test', '1');\n",
  'apps/notes/README.md': '# Notes\n',
  'apps/lists/project.manifest.json': JSON.stringify({ name: '', repo: 'x' }),
  'apps/lists/src/main.ts': "export const keep = () => localStorage.setItem('lists', '1');\nconst again = localStorage.getItem('lists');\n",
  'apps/lists/src/long.ts': `${Array.from({ length: 12 }, (_, i) => `export const v${i} = ${i};`).join('\n')}\n`,
  'apps/bare/src/main.ts': 'const nothing = 1;\n',
  'apps/console-web/src/old.ts': "localStorage.setItem('old', '1');\n",
  [`${P}notes/plugin.json`]: JSON.stringify({ $axf: 'amberx-plugin@1', id: 'notes', commands: [{ id: 'open', phrases: ['open the notes'] }], settings: [{ key: 'rowHeight', label: 'Row height' }] }),
  [`${P}notes/index.ts`]: 'export const plugin = {};\n',
  [`${P}lists/plugin.json`]: JSON.stringify({ $axf: 'amberx-plugin@1', id: 'lists', commands: [{ id: 'show', phrases: ['show the lists'] }] }),
  [`${P}lists/index.ts`]: 'export const plugin = {};\n',
  'apps/devconsole/README.md': '# The console\n',
  'apps/devconsole/project.manifest.json': JSON.stringify({ name: 'devconsole', repo: 'x' }),
  'node_modules/x/index.ts': "localStorage.clear();\n",
};
const small = (extra = {}, gone = []) => memTree({ files: Object.fromEntries(Object.entries({ ...SMALL, ...extra }).filter(([k]) => !gone.includes(k))) });
const at = (list) => list.map((f) => `${f.where}${f.line ? `:${f.line}` : ''}`);

check('the kinds of check that are data', CHECK_KINDS.join() === 'files,each,count,exists' && DATA_FRAME === 'rules-data-checks@1');
check('a file pattern: * stays in one folder, ** crosses folders, {a,b}, and a bare name is the file\'s name', globTest('apps/*/src/*.ts')('apps/notes/src/main.ts') && !globTest('apps/*/*.ts')('apps/notes/src/main.ts') && globTest('apps/**/*.ts')('apps/notes/src/main.ts')
  && globTest('apps/**/*.ts')('apps/main.ts') && globTest('*.{ts,tsx}')('a/b/c.tsx') && !globTest('*.{ts,tsx}')('a/b/c.mjs') && globTest('README.md')('apps/notes/README.md') && !globTest('apps/*.md')('apps/notes/README.md'));

// files: this must or must not be in files like these
const noStorage = { kind: 'files', in: 'apps/**/*.ts', except: 'apps/console-web/**', must: 'not-have', text: 'localStorage' };
check('files, must not have: fails on the lines that have it, and says where', at(lookData(noStorage, small())).join() === 'apps/lists/src/main.ts:1,apps/lists/src/main.ts:2', at(lookData(noStorage, small())));
check('files, must not have: a comment, a test, a vendored copy and an excepted folder are not counted', !lookData(noStorage, small()).some((f) => /notes|node_modules|console-web/.test(f.where)));
check('files, must not have: passes once it is gone', lookData(noStorage, small({ 'apps/lists/src/main.ts': 'export const keep = () => 1;\n' })).length === 0);
check('files, must not have: tests are looked at when asked, comments too', at(lookData({ ...noStorage, tests: true }, small())).includes('apps/notes/src/rows.test.ts:1') && at(lookData({ ...noStorage, comments: true }, small())).includes('apps/notes/src/main.ts:2'));
check('files, must not have, by pattern', at(lookData({ kind: 'files', in: 'apps/**/*.ts', must: 'not-have', pattern: 'localStorage\\.(set|get)Item', except: 'apps/console-web/**' }, small())).length === 2
  && lookData({ kind: 'files', in: 'apps/**/*.ts', must: 'not-have', pattern: 'sessionStorage' }, small()).length === 0);
const mustExport = { kind: 'files', in: 'apps/*/src/main.ts', must: 'have', pattern: '^export ' };
check('files, must have: fails on each file without it', at(lookData(mustExport, small())).join() === 'apps/bare/src/main.ts', at(lookData(mustExport, small())));
check('files, must have: passes once every file has it', lookData(mustExport, small({ 'apps/bare/src/main.ts': 'export const nothing = 1;\n' })).length === 0);
check('files with no words: a file like this must not be there / must be there', at(lookData({ kind: 'files', in: 'apps/*/README.md', must: 'not-have' }, small())).join() === 'apps/devconsole/README.md,apps/notes/README.md' && lookData({ kind: 'files', in: 'apps/*/secrets.txt', must: 'not-have' }, small()).length === 0
  && lookData({ kind: 'files', in: 'apps/*/CHANGELOG.md', must: 'have' }, small()).length === 1 && lookData({ kind: 'files', in: 'apps/*/README.md', must: 'have' }, small()).length === 0);

// each: every app or plugin must have this
const eachReadme = { kind: 'each', of: 'app', has: 'README.md' };
check('each: fails on every app without it (the old console is not an app a build may change)', at(lookData(eachReadme, small())).join() === 'apps/bare,apps/lists', at(lookData(eachReadme, small())));
check('each: passes once every app has it', lookData(eachReadme, small({ 'apps/bare/README.md': '# Bare\n', 'apps/lists/README.md': '# Lists\n' })).length === 0);
check('each: a value that must be filled in, in a file each must have', at(lookData({ kind: 'each', of: 'app', has: 'project.manifest.json', key: 'name' }, small())).join() === 'apps/bare,apps/lists/project.manifest.json'
  && lookData({ kind: 'each', of: 'app', has: 'project.manifest.json', key: 'repo', except: 'apps/bare' }, small()).length === 0);
check('each: words that must be in the file, every plugin, and folders by pattern', at(lookData({ kind: 'each', of: 'plugin', has: 'plugin.json', text: '"settings"' }, small())).join() === `${P}lists/plugin.json`
  && lookData({ kind: 'each', of: 'plugin', has: 'index.ts' }, small()).length === 0 && at(lookData({ kind: 'each', of: 'apps/*/src', has: 'rows.ts' }, small())).join() === 'apps/bare/src,apps/console-web/src,apps/lists/src');

// count: this number at most
const shortFiles = { kind: 'count', of: 'lines', in: 'apps/**/*.ts', max: 10 };
check('count, lines: fails on the file that is over', at(lookData(shortFiles, small())).join() === 'apps/lists/src/long.ts' && /12 lines \(at most 10\)/.test(lookData(shortFiles, small())[0].what), lookData(shortFiles, small()));
check('count, lines: passes at the number itself', lookData({ ...shortFiles, max: 12 }, small()).length === 0);
check('count, files and matches: at most so many, in one file or in all together', lookData({ kind: 'count', of: 'files', in: 'apps/*/src/*.ts', except: 'apps/console-web/**', max: 4 }, small()).length === 1 && lookData({ kind: 'count', of: 'files', in: 'apps/*/src/*.ts', except: 'apps/console-web/**', max: 5 }, small()).length === 0
  && at(lookData({ kind: 'count', of: 'matches', in: 'apps/**/*.ts', except: 'apps/console-web/**', text: 'localStorage', max: 1 }, small())).join() === 'apps/lists/src/main.ts' && lookData({ kind: 'count', of: 'matches', in: 'apps/**/*.ts', except: 'apps/console-web/**', text: 'localStorage', max: 2, per: 'all' }, small()).length === 0
  && lookData({ kind: 'count', of: 'matches', in: 'apps/**/*.ts', text: 'export', max: 3, per: 'all' }, small()).length === 1);

// exists: this command or setting must exist
check('exists, a setting: passes when a plugin lists it, fails when none does', lookData({ kind: 'exists', what: 'setting', id: 'rowHeight' }, small()).length === 0 && at(lookData({ kind: 'exists', what: 'setting', id: 'density' }, small())).join() === `${P}*`);
check('exists, a command: by its own name or with its plugin\'s, and in every plugin when asked', lookData({ kind: 'exists', what: 'command', id: 'open' }, small()).length === 0 && lookData({ kind: 'exists', what: 'command', id: 'notes.open' }, small()).length === 0
  && lookData({ kind: 'exists', what: 'command', id: 'lists.open' }, small()).length === 1 && at(lookData({ kind: 'exists', what: 'command', id: 'open', every: true }, small())).join() === `${P}lists`
  && lookData({ kind: 'exists', what: 'command', id: 'open', every: true }, small({ [`${P}lists/plugin.json`]: JSON.stringify({ id: 'lists', commands: [{ id: 'open' }] }) })).length === 0);
check('exists, a file: anywhere, or in every app', lookData({ kind: 'exists', what: 'file', id: 'apps/notes/README.md' }, small()).length === 0 && lookData({ kind: 'exists', what: 'file', id: 'LICENSE' }, small()).length === 1
  && at(lookData({ kind: 'exists', what: 'file', id: 'README.md', in: 'app' }, small())).join() === 'apps/bare,apps/lists' && lookData({ kind: 'exists', what: 'file', id: 'README.md', in: 'app', every: false }, small()).length === 0);
check('every finding says what, where and how to fix it', [noStorage, mustExport, eachReadme, shortFiles, { kind: 'exists', what: 'setting', id: 'density' }].every((c) => lookData(c, small()).every((f) => f.what && f.where && f.fix && f.kind === c.kind)));
check('a check that cannot be read is named, not run', checkProblems({ kind: 'ask-claude' }).length === 1 && checkProblems({ kind: 'files', in: 'a', must: 'have', pattern: '(' }).length === 1 && checkProblems(noStorage).length === 0
  && (() => { try { lookData({ kind: 'files', must: 'have' }, small()); return false; } catch (e) { return /cannot be read/.test(e.message); } })());

// tried on the code as it is today: what it looks for and what it would catch now
const tried = tryCheck(eachReadme, small());
check('a try says what the check looks for and what it would catch now', tried.ok && tried.looksFor === 'Looks at every app: each must have README.md.' && tried.words === '2 apps break this today.' && tried.count === 2 && at(tried.findings).join() === 'apps/bare,apps/lists', tried);
check('a try in the words of what it looks at: lines and files, one plugin, nothing', tryCheck(noStorage, small()).words === '2 lines in 1 file break this today.' && tryCheck({ kind: 'exists', what: 'command', id: 'open', every: true }, small()).words === '1 plugin breaks this today.'
  && tryCheck(shortFiles, small()).words === '1 file breaks this today.' && tryCheck({ ...shortFiles, max: 99 }, small()).words === 'Nothing breaks this today.' && tryCheck({ kind: 'exists', what: 'setting', id: 'density' }, small()).words === 'It is not there today: this is broken now.');
check('what each kind looks for, in plain words', checkLooksFor(noStorage) === 'Looks in files like apps/**/*.ts (not apps/console-web/**): none may have "localStorage".' && checkLooksFor(shortFiles) === 'Counts the lines of files like apps/**/*.ts: each file has at most 10.'
  && checkLooksFor({ kind: 'exists', what: 'setting', id: 'rowHeight' }) === 'Looks for the setting "rowHeight" in the plugins\' own lists: at least one plugin must have it.' && checkLooksFor(mustExport) === 'Looks in files like apps/*/src/main.ts: every one must have the pattern ^export .');
check('a wrong check is seen before it stops a build: a try never throws and says why it cannot run', tryCheck({ kind: 'files', in: 'a', must: 'maybe' }, small()).ok === false && /cannot be run/.test(tryCheck({ kind: 'files', in: 'a', must: 'maybe' }, small()).words) && tryCheck(null, small()).ok === false);
const today = tryCheck({ kind: 'each', of: 'plugin', has: 'plugin.json', key: 'commands' }, real);
check('a check tried on this checkout says what it would catch today', today.ok && /^Looks at every plugin/.test(today.looksFor) && (today.words === 'Nothing breaks this today.' || /^\d+ plugins? breaks? this today\.$/.test(today.words)) && today.count === today.findings.length, today);
const todayLong = tryCheck({ kind: 'count', of: 'lines', in: 'framework/core/rules-*.ts', max: 50 }, real);
check('and one that today\'s code does break names the files', todayLong.ok && /^\d+ files break this today\.$/.test(todayLong.words) && todayLong.findings.some((f) => f.where === 'framework/core/rules-store.ts' && /at most 50/.test(f.what)), todayLong.words);

// the one runner: the rules it is handed, On stops, Watch only says so
const rule = (id, over = {}) => ({ id, owner: 'framework', kind: 'rule', title: `Rule ${id}`, text: 'words', state: 'on', order: 1, checks: [], fix: '', origin: 'mine', check: null, waits: '', ...over });
const HANDED = [
  rule('no-browser-storage', { order: 3, title: 'Nothing is kept in the browser', check: noStorage, fix: 'Keep it on axHub: ctx.settings or the plugin\'s own table.' }),
  rule('every-app-has-a-readme', { order: 4, title: 'Every app has a README', state: 'watch', check: eachReadme }),
  rule('short-files', { order: 5, title: 'Files stay short', state: 'off', check: shortFiles }),
  rule('a-judgment-call', { order: 6, title: 'Words are plain' }),
  rule('checked-by-ci', { order: 7, checks: ['check-theme'] }),
  rule('settings-exist', { order: 8, title: 'The row height can be set', check: { kind: 'exists', what: 'setting', id: 'rowHeight' } }),
];
const ran = runRuleChecks({ rules: HANDED, tree: small(), build: 'b-1' });
const byRule = (out, id) => out.results.find((r) => r.rule.id === id);
check('On stops the build', ran.ok === false && byRule(ran, 'no-browser-storage').result === 'broke' && byRule(ran, 'no-browser-storage').mode === 'on');
const broke = byRule(ran, 'no-browser-storage');
check('and says which rule, where and how to fix it', broke.findings.length === 2 && broke.findings.every((f) => f.rule === 'no-browser-storage' && f.state === 'on' && f.where === 'apps/lists/src/main.ts' && f.line > 0 && f.fix === 'Keep it on axHub: ctx.settings or the plugin\'s own table.')
  && /✗ Breaks rule 3, "Nothing is kept in the browser" \(no-browser-storage\), which is On: this build is stopped\./.test(broke.words) && /Where: apps\/lists\/src\/main\.ts:1/.test(broke.words) && /How to fix it: Keep it on axHub/.test(broke.words) && /What broke it: it has "localStorage"\./.test(broke.words), broke.words);
check('the fix run gets the same words', ran.fixWords === broke.words && ran.words.includes(broke.words));
const watched = byRule(ran, 'every-app-has-a-readme');
check('Watch only says so: it is told, and does not stop', watched.result === 'would-break' && watched.mode === 'watch' && /! Would break rule 4, "Every app has a README" \(every-app-has-a-readme\), which is on Watch: nothing is stopped\./.test(watched.words) && /Where: apps\/bare/.test(watched.words)
  && watched.findings.every((f) => f.state === 'watch' && f.fix) && !ran.fixWords.includes('every-app-has-a-readme')
  && runRuleChecks({ rules: HANDED.filter((r) => r.id !== 'no-browser-storage'), tree: small() }).ok === true);
check('a rule with no fix of its own gets the fix of its kind of check', watched.findings[0].fix === 'Add README.md to apps/bare/.');
check('Off does not run, a kept rule passes, and rules with no check as data are left to CI\'s checks and the build', byRule(ran, 'short-files').result === 'off' && byRule(ran, 'short-files').findings.length === 0 && byRule(ran, 'settings-exist').result === 'passed'
  && ran.checked === 4 && ran.read === 2 && ran.handed === 6 && !byRule(ran, 'a-judgment-call') && !byRule(ran, 'checked-by-ci'));
check('the results are in the shape the rules book takes', ran.frame === DATA_FRAME && ran.report.length === 3 && ran.report.every((x) => x.build === 'b-1' && x.rule && ['passed', 'broke', 'would-break'].includes(x.result) && /^data:/.test(x.check))
  && /apps\/lists\/src\/main\.ts:1: it has "localStorage"/.test(ran.report.find((x) => x.rule === 'no-browser-storage').note));
check('once it is fixed the build goes on', runRuleChecks({ rules: HANDED, tree: small({ 'apps/lists/src/main.ts': 'export const keep = () => 1;\n' }) }).ok === true);
const badCheck = runRuleChecks({ rules: [rule('broken-check', { check: { kind: 'files', in: 'a', must: 'have', pattern: '(' } }), rule('watched-broken-check', { state: 'watch', check: { kind: 'no-such-kind' } })], tree: small() });
check('a check that cannot be run counts as failed, never as passed', badCheck.ok === false && byRule(badCheck, 'broken-check').crashed && byRule(badCheck, 'broken-check').result === 'broke' && byRule(badCheck, 'watched-broken-check').result === 'would-break'
  && /save it again/.test(byRule(badCheck, 'broken-check').findings[0].fix));

// the runner uses the rules it is handed, never the shipped copy
const reads = [];
const watching = { ...small(), read: (p) => { reads.push(p); return small().read(p); } };
const handedOnly = runRuleChecks({ rules: [rule('only-in-the-store', { title: 'A rule the shipped copy has never heard of', check: noStorage })], tree: watching });
check('a rule only the store holds is run, and no shipped rule is', handedOnly.handed === 1 && handedOnly.results.length === 1 && byRule(handedOnly, 'only-in-the-store').result === 'broke' && !handedOnly.results.some((r) => rows.some((x) => x.id === r.rule.id)));
check('it never reads the shipped copy of the rules', reads.length > 0 && !reads.some((p) => /framework-rules\.json|rules-check-gaps\.json/.test(p)), reads.filter((p) => /rules/.test(p)));
check('the state is the one handed in, not the shipped one', runRuleChecks({ rules: [rule('token-driven-styling', { state: 'watch', check: noStorage })], tree: small() }).ok === true
  && runRuleChecks({ rules: [rule('token-driven-styling', { state: 'off', check: noStorage })], tree: small() }).results[0].result === 'off' && rows.find((r) => r.id === 'token-driven-styling').state === 'on');
check('the shipped rules carry no check as data: handed the shipped copy there is nothing for it to run', runRuleChecks({ rules: rows, tree: small() }).checked === 0);
const refuses = (fn) => { try { fn(); return false; } catch (e) { return /never reads the shipped copy/.test(e.message) || /handed the tree/.test(e.message); } };
check('handed no rules it refuses: it does not fall back on the shipped copy', refuses(() => runRuleChecks({ tree: small() })) && refuses(() => runRuleChecks()) && refuses(() => runRuleChecks({ rules: null, tree: small() })) && refuses(() => runRuleChecks({ rules: HANDED })));
check('handed an empty list it runs nothing and stops nothing', runRuleChecks({ rules: [], tree: small() }).ok === true && runRuleChecks({ rules: [], tree: small() }).checked === 0);
const runnerCode = readFileSync(`${ROOT}framework/core/rules-checks.mjs`, 'utf8');
const runnerBody = runnerCode.slice(runnerCode.indexOf('export function runRuleChecks('), runnerCode.indexOf('/* ================================================================== the command line */'));
check('the runner\'s own code names no rules file and imports nothing', runnerBody.length > 500 && !/framework-rules|rulesThroughDoor|readFileSync|import\(|GAPS_REL/.test(runnerBody));
const dataPart = runnerCode.slice(runnerCode.indexOf('checks as data: one runner, no AI'), runnerCode.indexOf('export function runRuleChecks('));
check('the checks as data name no rules file either', dataPart.length > 2000 && !/framework-rules|rulesThroughDoor|readFileSync|import\(/.test(dataPart));

/* ------------------------------------------------------------------ this checkout keeps them */

const realGaps = JSON.parse(real.read(GAPS_REL));
check('the shipped gaps list is valid', !gapsProblems(realGaps).length, gapsProblems(realGaps));
for (const c of CHECKS) {
  const r = runCheck(c.id, { tree: real, rows, gaps: realGaps });
  check(`this checkout: ${c.id}`, r.result === 'passed', resultWords(r));
}

if (failed.length) { console.error(`rules-checks.test: ${failed.length} of ${n} failed`); process.exit(1); }
console.log(`rules-checks.test: ${n} checks passed (${CHECKS.length} rule checks, ${table.filter((r) => r.checked).length} of ${table.length} rules checked by CI, ${table.filter((r) => !r.checked).length} words only)`);
