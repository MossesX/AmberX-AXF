/**
 * dropdown@1 conformance, web half: replays spec/fixtures/dropdown.json against framework/core/dropdown.mjs (the Kotlin
 * kernel's DropdownConformanceTest replays the same file), and checks that what uses the drop-down still names it:
 * the React SelectField, the settings library's fields, the AmberX desktop's parts and the app templates.
 *
 *   node framework/spec/check-dropdown.mjs
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import * as D from '../core/dropdown.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const f = JSON.parse(readFileSync(join(here, 'fixtures/dropdown.json'), 'utf8'));
let failed = 0, passed = 0;
const eq = (what, got, want) => { if (isDeepStrictEqual(got, want)) passed += 1; else { failed += 1; console.error(`✗ ${what}\n   got  ${JSON.stringify(got)}\n   want ${JSON.stringify(want)}`); } };
const ok = (what, cond) => eq(what, Boolean(cond), true);

eq('contract', D.DROPDOWN, f.contract);
eq('defaults', { ...D.DROPDOWN_DEFAULTS }, f.defaults);
eq('words', { ...D.DROPDOWN_WORDS }, f.words);
const opts = D.normalizeOptions(f.source, { none: f.none });
eq('normalizeOptions', opts, f.options);
for (const c of f.fold) eq(`fold ${JSON.stringify(c.input)}`, D.fold(c.input), c.output);
for (const c of f.rows) eq(`rows "${c.query}"`, D.rowsOf(opts, c.query), c.rows);
for (const c of f.moves) eq(`move ${c.active} ${c.key}`, D.moveActive(opts, c.shown, c.active, c.key, c.page), c.to);
for (const c of f.typeahead) eq(`typeahead ${c.active} "${c.typed}"`, D.typeahead(opts, c.shown, c.active, c.typed), c.to);
for (const c of f.keys) eq(`key ${JSON.stringify(c.key)} ${JSON.stringify(c.state)}`, D.keyIntent(c.key, c.state), c.intent);
for (const c of f.picks) eq(`pick ${JSON.stringify(c.value)} #${c.index}`, D.pick(opts, c.value, c.index, { multiple: c.multiple }), c.result);
for (const c of f.summaries) eq(`summary ${JSON.stringify(c.value)}`, D.summary(opts, c.value, c), c.result);
for (const c of f.search) eq(`search ${c.count} ${c.search}`, D.wantsSearch(c.count, c.search), c.on);
for (const c of f.presentation) eq(`presentation ${c.width} ${c.count}`, D.presentation(c), c.mode);
for (const c of f.places) eq(`place ${JSON.stringify(c.anchor)}`, D.placeList(c), c.place);
for (const c of f.aria) {
  const a = D.ariaOf(c.input);
  eq('aria field', a.field, c.field); eq('aria list', a.list, c.list); eq('aria option', a.option(c.option.input), c.option.attrs);
}
for (const c of f.voice) eq(`voice "${c.spoken}"`, D.voicePick(opts, c.spoken), c.result);
for (const c of f.times) eq(`times ${JSON.stringify(c.input)}`, D.timeOptions(c.input), c.options);
for (const c of f.months) eq(`month ${JSON.stringify(c.input)}`, D.monthGrid(c.input), c.grid);
for (const c of f.shiftMonth) eq(`shiftMonth ${c.ym} ${c.by}`, D.shiftMonth(c.ym, c.by), c.to);
for (const c of f.questions) eq(`question ${JSON.stringify(c)}`, D.questionButtons(c.kind, c), c.result);

// the rules file stays a plain module every host can serve as it is: no imports
ok('core/dropdown.mjs imports nothing (the desktop serves it as it is)', !/^\s*import\s/m.test(readFileSync(join(repo, 'framework/core/dropdown.mjs'), 'utf8')));

// what is put under the components that exist (their names and inputs stay the same)
const read = (p) => (existsSync(join(repo, p)) ? readFileSync(join(repo, p), 'utf8') : '');
const forms = read('framework/react/components/Forms.tsx');
ok('SelectField draws the framework drop-down, not a <select>', /export function SelectField\(/.test(forms) && !/<select\b/.test(forms) && /<Dropdown\b/.test(forms));
for (const p of ['framework/libs/settings/index.tsx', 'framework/libs/settings/skinwhere.tsx']) ok(`${p}: the settings fields are the framework drop-down`, read(p) && !/<select\b/.test(read(p)));
const desk = join(repo, 'apps/devconsole/desk');
if (existsSync(desk)) {
  for (const n of readdirSync(desk).filter((x) => x.endsWith('.mjs'))) ok(`apps/devconsole/desk/${n}: no <select> of its own (the desktop's drop-downs are the framework's)`, !/el\(\s*'select'/.test(read(`apps/devconsole/desk/${n}`)));
  ok("the desktop's script imports the drop-down from /dropdown.mjs", /from '\.\/dropdown\.mjs'/.test(read('apps/devconsole/main.mjs')));
}
ok('the Android field opens the framework drop-down, not DropdownMenu', !/DropdownMenu\(/.test(read('framework/android/axf-ui/src/main/kotlin/ai/amberx/axf/ui/components/Forms.kt')));

console.log(failed ? `✗ dropdown@1: ${failed} failed, ${passed} passed` : `✓ dropdown@1: ${passed} checks passed`);
process.exit(failed ? 1 : 0);
