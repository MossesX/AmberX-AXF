/**
 * Writes spec/fixtures/dropdown.json (dropdown@1's shared cases) from the reference rules, framework/core/dropdown.mjs.
 * Run after changing those rules: node framework/spec/gen-dropdown-fixture.mjs. The web check (check-dropdown.mjs) and
 * the Kotlin kernel's DropdownConformanceTest replay the file.
 */
import { writeFileSync } from 'node:fs';
import * as D from '../core/dropdown.mjs';
const fruit = [
  { value: 'apple', label: 'Apple', group: 'Fruit', icon: 'leaf' }, { value: 'banana', label: 'Banana', group: 'Fruit', disabled: true },
  { value: 'cherry', label: 'Cherry', group: 'Fruit', hint: 'Small and red' }, { value: 'carrot', label: 'Carrot', group: 'Vegetables' },
  { value: 'creme', label: 'Crème brûlée' }, 'plain', { value: 'apple', label: 'Duplicate apple' },
];
const opts = D.normalizeOptions(fruit, { none: 'Nothing' });
const out = { $axf: 'fixture@1', contract: D.DROPDOWN, defaults: { ...D.DROPDOWN_DEFAULTS }, words: { ...D.DROPDOWN_WORDS }, source: fruit, none: 'Nothing', options: opts };
out.fold = ['  Crème   Brûlée ', 'ÅNGSTRÖM', ''].map((input) => ({ input, output: D.fold(input) }));
out.rows = ['', 'c', 'cr bru', 'small', 'zzz', 'FRUIT'].map((query) => ({ query, rows: D.rowsOf(opts, query) }));
const shown = D.shownIndexes(D.rowsOf(opts, ''));
out.moves = [];
for (const active of [-1, 0, 2, 5, 7]) for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp']) out.moves.push({ shown, active, key, page: 2, to: D.moveActive(opts, shown, active, key, 2) });
out.typeahead = [[-1, 'c'], [3, 'c'], [4, 'c'], [-1, 'ca'], [-1, 'cre'], [-1, 'x'], [-1, 'b']].map(([active, typed]) => ({ shown, active, typed, to: D.typeahead(opts, shown, active, typed) }));
out.keys = [];
for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Escape', 'Tab', 'Home', 'PageDown', 'a', 'F2']) for (const st of [{ open: false }, { open: true }, { open: true, multiple: true }, { open: true, inSearch: true }]) out.keys.push({ key, state: st, intent: D.keyIntent(key, st) });
out.keys.push({ key: 'ArrowUp', state: { open: true, alt: true }, intent: D.keyIntent('ArrowUp', { open: true, alt: true }) });
out.picks = [
  { value: '', index: 1, multiple: false }, { value: 'apple', index: 2, multiple: false }, { value: 'apple', index: 1, multiple: false },
  { value: [], index: 1, multiple: true }, { value: ['cherry'], index: 1, multiple: true }, { value: ['apple', 'cherry'], index: 1, multiple: true }, { value: ['apple'], index: 0, multiple: true }, { value: ['apple'], index: 99, multiple: true },
].map((c) => ({ ...c, result: D.pick(opts, c.value, c.index, { multiple: c.multiple }) }));
out.summaries = [
  { value: '', multiple: false }, { value: 'cherry', multiple: false }, { value: 'gone', multiple: false }, { value: [], multiple: true }, { value: ['apple'], multiple: true }, { value: ['apple', 'cherry'], multiple: true }, { value: ['apple', 'cherry', 'carrot'], multiple: true }, { value: 'x', multiple: false, placeholder: 'Pick a fruit' },
].map((c) => ({ ...c, result: D.summary(opts, c.value, c) }));
out.search = [[3, 'auto'], [8, 'auto'], [20, false], [2, true]].map(([count, search]) => ({ count, search, on: D.wantsSearch(count, search) }));
out.presentation = [{ width: 390, count: 3 }, { width: 390, count: 7 }, { width: 600, count: 30 }, { width: 601, count: 30 }, { width: 1280, count: 3, sheet: true }, { width: 390, count: 40, sheet: false }].map((c) => ({ ...c, mode: D.presentation(c) }));
const B = { top: 0, left: 0, width: 400, height: 800 };
out.places = [
  { anchor: { top: 100, left: 20, width: 200, height: 40 }, bounds: B, want: 300 },
  { anchor: { top: 700, left: 20, width: 200, height: 40 }, bounds: B, want: 300 },
  { anchor: { top: 700, left: 20, width: 200, height: 40 }, bounds: B, want: 40 },
  { anchor: { top: 600, left: 300, width: 200, height: 40 }, bounds: B, want: 900 },
  { anchor: { top: 300, left: 20, width: 200, height: 40 }, bounds: { top: 0, left: 0, width: 400, height: 420 }, want: 300 },
  { anchor: { top: 900, left: 20, width: 200, height: 40 }, bounds: B, want: 100 },
  { anchor: { top: 100, left: 20, width: 100, height: 40 }, bounds: B, want: 200, minWidth: 260 },
].map((c) => ({ ...c, place: D.placeList(c) }));
const a = D.ariaOf({ open: true, listId: 'l1', label: 'Fruit', multiple: true, activeId: 'o3' });
const b = D.ariaOf({ open: false, listId: 'l1', label: 'Fruit', disabled: true });
out.aria = [{ input: { open: true, listId: 'l1', label: 'Fruit', multiple: true, activeId: 'o3' }, field: a.field, list: a.list, option: { input: { selected: true, disabled: false, pos: 2, size: 5 }, attrs: a.option({ selected: true, disabled: false, pos: 2, size: 5 }) } },
  { input: { open: false, listId: 'l1', label: 'Fruit', disabled: true }, field: b.field, list: b.list, option: { input: { selected: false, disabled: true, pos: 1, size: 1 }, attrs: b.option({ selected: false, disabled: true, pos: 1, size: 1 }) } }];
out.voice = ['apple', 'Choose cherry', 'pick ca', 'c', 'banana', 'brulee', 'nothing', 'clear', 'small', 'kiwi', ''].map((spoken) => ({ spoken, result: D.voicePick(opts, spoken) }));
out.times = [{ step: 60, from: '08:00', to: '11:00' }, { step: 30, from: '11:30', to: '13:00', hours: 12 }, { step: 0, from: 'x', to: '00:40' }].map((input) => ({ input, options: D.timeOptions(input) }));
out.months = [{ year: 2026, month: 12, weekStart: 1 }, { year: 2027, month: 2, weekStart: 0, min: '2027-02-03', max: '2027-02-25' }].map((input) => ({ input, grid: D.monthGrid(input) }));
out.shiftMonth = [['2026-12', 1], ['2026-01', -1], ['2026-06', 0]].map(([ym, by]) => ({ ym, by, to: D.shiftMonth(ym, by) }));
out.questions = [{ kind: 'question' }, { kind: 'question', yes: 'Delete', no: 'Keep', danger: true }, { kind: 'message' }, { kind: 'message', ok: 'Got it' }].map((c) => ({ ...c, result: D.questionButtons(c.kind, c) }));
writeFileSync(new URL('./fixtures/dropdown.json', import.meta.url), JSON.stringify(out, null, 1) + '\n'); // axf-data: not data (a generated conformance fixture)
console.log('wrote framework/spec/fixtures/dropdown.json');
