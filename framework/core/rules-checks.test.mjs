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
 *
 *   node framework/core/rules-checks.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CHECKS, GAPS_FRAME, GAPS_REL, RULE_TIES, applyGaps, enforcement, frameworkRows, gapsGrew, gapsOf, gapsProblems, memTree, modeOf, repoTree, reportOf, resultWords, runCheck, tieProblems,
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

/* ------------------------------------------------------------------ this checkout keeps them */

const realGaps = JSON.parse(real.read(GAPS_REL));
check('the shipped gaps list is valid', !gapsProblems(realGaps).length, gapsProblems(realGaps));
for (const c of CHECKS) {
  const r = runCheck(c.id, { tree: real, rows, gaps: realGaps });
  check(`this checkout: ${c.id}`, r.result === 'passed', resultWords(r));
}

if (failed.length) { console.error(`rules-checks.test: ${failed.length} of ${n} failed`); process.exit(1); }
console.log(`rules-checks.test: ${n} checks passed (${CHECKS.length} rule checks, ${table.filter((r) => r.checked).length} of ${table.length} rules checked by CI, ${table.filter((r) => !r.checked).length} words only)`);
