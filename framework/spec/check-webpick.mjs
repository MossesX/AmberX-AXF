/**
 * webpick@1 (framework/spec/WEBPICK.md): the rules of framework/core/webpick.mjs, the bundle both Android apps inject
 * (framework/android/webpick/assets/axf-webpick.js) is what its sources make, and both apps wire it the one shared
 * way (their source sets take framework/android/webpick; their overlay WebViews inject it; the console app's Back asks
 * it first). The real-browser walk is framework/spec/webpick-walk.mts (run after this when Playwright is there).
 *
 *   node framework/spec/check-webpick.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import * as W from '../core/webpick.mjs';
import { BUNDLE, makeBundle } from '../cli/webpick-bundle.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(join(repo, p), 'utf8');
let failed = 0, passed = 0;
const eq = (what, got, want) => { if (isDeepStrictEqual(got, want)) passed += 1; else { failed += 1; console.error(`✗ ${what}\n   got  ${JSON.stringify(got)}\n   want ${JSON.stringify(want)}`); } };
const ok = (what, cond) => eq(what, Boolean(cond), true);

eq('contract', W.WEBPICK, 'webpick@1');
eq('global', W.WEBPICK_GLOBAL, 'axfWebPick');

// which controls it takes
const el = (tagName, o = {}) => ({ tagName, type: '', disabled: false, readOnly: false, getAttribute: (k) => o.attrs?.[k] ?? null, ...o });
eq('select', W.controlKind(el('SELECT')), 'select');
eq('disabled select: left alone', W.controlKind(el('SELECT', { disabled: true })), '');
for (const t of W.PICKER_TYPES) eq(`input ${t}`, W.controlKind(el('INPUT', { type: t })), t);
eq('read-only date: left alone', W.controlKind(el('INPUT', { type: 'date', readOnly: true })), '');
eq('text with a datalist', W.controlKind(el('INPUT', { type: 'text', attrs: { list: 'x' } })), 'datalist');
eq('text without one: left alone', W.controlKind(el('INPUT', { type: 'text' })), '');
eq('checkbox: left alone', W.controlKind(el('INPUT', { type: 'checkbox', attrs: { list: 'x' } })), '');
eq('button: left alone', W.controlKind(el('BUTTON')), '');
eq('nothing', W.controlKind(null), '');

// a <select>'s choices
const items = [
  { value: '', label: 'Pick one', selected: false },
  { value: 'apple', label: 'Apple' },
  { value: 'banana', label: 'Banana', selected: true },
  { value: 'cherry', label: 'Cherry', disabled: true },
  { value: 'secret', label: 'Hidden', hidden: true },
  { value: 'apple', label: 'Apple again' },
  { value: 'lemon', label: 'Lemon', group: 'Citrus' },
  { value: 'lime', label: '', group: 'Citrus', groupDisabled: true },
];
const c = W.selectChoices(items);
eq('choices: hidden out, duplicates once, empty label = value, disabled group', c.options, [
  { value: '', label: 'Pick one', group: '', disabled: false }, { value: 'apple', label: 'Apple', group: '', disabled: false },
  { value: 'banana', label: 'Banana', group: '', disabled: false }, { value: 'cherry', label: 'Cherry', group: '', disabled: true },
  { value: 'lemon', label: 'Lemon', group: 'Citrus', disabled: false }, { value: 'lime', label: 'lime', group: 'Citrus', disabled: true },
]);
eq('choices map back to the select', c.index, [0, 1, 2, 3, 6, 7]);
eq('current choice', c.value, 'banana');
eq('many', W.selectChoices([{ value: 'a', selected: true }, { value: 'b' }, { value: 'c', selected: true }], { multiple: true }).value, ['a', 'c']);
eq('groups after the loose ones (dropdown@1)', W.rowsOfChoices(items).filter((r) => r.kind === 'group').map((r) => r.label), ['Citrus']);

// date, month, week
eq('week of a day', W.weekOf('2026-12-31'), '2026-W53');
eq('week of a January day in the last year', W.weekOf('2027-01-01'), '2026-W53');
eq('week 1', W.weekOf('2027-01-04'), '2027-W01');
eq('monday of a week', W.mondayOf('2026-W53'), '2026-12-28');
eq('not a week', W.mondayOf('2026-53'), '');
eq('date input', W.dateOf('date', { value: '2026-12-24', min: '2026-12-01', max: '2027-01-31' }), { day: '2026-12-24', min: '2026-12-01', max: '2027-01-31' });
eq('datetime-local input', W.dateOf('datetime-local', { value: '2026-12-24T09:30', min: '2026-12-01T00:00' }), { day: '2026-12-24', min: '2026-12-01', max: '' });
eq('month input: first to last day', W.dateOf('month', { value: '2026-02', min: '2026-01', max: '2026-02' }), { day: '2026-02-01', min: '2026-01-01', max: '2026-02-28' });
eq('week input: monday to sunday', W.dateOf('week', { value: '2026-W52', max: '2026-W53' }), { day: '2026-12-21', min: '', max: '2027-01-03' });
eq('empty date', W.dateOf('date', {}), { day: '', min: '', max: '' });
eq('value: date', W.inputValue('date', { day: '2026-12-29' }), '2026-12-29');
eq('value: month', W.inputValue('month', { day: '2026-12-29' }), '2026-12');
eq('value: week', W.inputValue('week', { day: '2026-12-29' }), '2026-W53');
eq('value: date and time', W.inputValue('datetime-local', { day: '2026-12-30', time: '14:00' }), '2026-12-30T14:00');
eq('value: date and time needs both', W.inputValue('datetime-local', { day: '2026-12-30' }), '');
eq('value: time', W.inputValue('time', { time: '10:15' }), '10:15');

// time
const t15 = W.timeChoices({ value: '10:00', step: '900' });
eq('time: every 15 minutes', t15.options.length, 96);
eq('time: its value', t15.value, '10:00');
eq('time: no step = 15 minutes', W.timeChoices({}).options.length, 96);
eq('time: never under a minute', W.timeChoices({ step: '1', min: '10:00', max: '10:04' }).options.map((o) => o.value), ['10:00', '10:01', '10:02', '10:03', '10:04']);
eq('time: min and max', W.timeChoices({ step: '3600', min: '08:00', max: '11:00' }).options.map((o) => o.value), ['08:00', '09:00', '10:00', '11:00']);
const off = W.timeChoices({ value: '10:07', step: '900', min: '10:00', max: '10:30' });
eq('time: a value between steps stays in the list, in its place', off.options.map((o) => o.value), ['10:00', '10:07', '10:15', '10:30']);
eq('time: 12 hours', W.timeChoices({ step: '3600', min: '13:00', max: '13:00', hours: 12 }).options[0].label, '1:00 PM');

// datalist
const dl = [{ value: 'Amber' }, { value: 'Apricot', label: 'Apricot orange' }, { value: 'Blue' }, { value: 'Off', disabled: true }];
eq('suggestions: what is typed', W.suggestions(dl, 'ap').map((o) => o.value), ['Apricot']);
eq('suggestions: by label too', W.suggestions(dl, 'orange').map((o) => o.value), ['Apricot']);
eq('suggestions: nothing typed = all that are on', W.suggestions(dl, '').map((o) => o.value), ['Amber', 'Apricot', 'Blue']);
eq('suggestions: the exact one typed is not offered again', W.suggestions(dl, 'Blue'), []);
eq('suggestions: a label that differs is its hint', W.suggestions(dl, 'apr')[0].hint, 'Apricot orange');

// keys and names
for (const [k, alt, want] of [['Enter', false, true], [' ', false, true], ['F4', false, true], ['ArrowDown', true, true], ['ArrowDown', false, false], ['a', false, false], ['Tab', false, false]]) eq(`opens on ${JSON.stringify(k)}${alt ? ' + alt' : ''}`, W.opensOn(k, { alt }), want);
eq('name: aria-label first', W.nameOf({ ariaLabel: ' Fruit ', labels: ['Other'] }), 'Fruit');
eq('name: then its label', W.nameOf({ labels: ['  Country \n'] }), 'Country');
eq('name: then the rest', W.nameOf({ placeholder: 'Pick', name: 'x' }), 'Pick');
eq('name: none', W.nameOf({}), '');

// the bundle
let made = '';
try { made = makeBundle(); passed += 1; } catch (e) { failed += 1; console.error(`✗ bundle: ${e.message}`); }
ok('the bundle both apps ship is what its sources make (node framework/cli/webpick-bundle.mjs)', made && readFileSync(BUNDLE, 'utf8') === made);
ok('the bundle names its contract', made.includes("'webpick@1'"));
ok('the bundle carries the drop-down stylesheet', made.includes('fx-pick__panel'));
// it runs as a plain script and installs once (a page stand-in: enough of a window for installWebPick)
{
  const listeners = [];
  const win = { addEventListener: (t) => listeners.push(t), removeEventListener: (t) => { const i = listeners.lastIndexOf(t); if (i >= 0) listeners.splice(i, 1); }, document: {}, HTMLSelectElement: function () {}, HTMLInputElement: function () {} };
  win.window = win;
  // eslint-disable-next-line no-new-func
  new Function('window', `with (window) { ${made} }`)(win);
  ok('the bundle runs as a plain script and puts axfWebPick on the page', win.axfWebPick?.contract === 'webpick@1');
  const first = listeners.length;
  new Function('window', `with (window) { ${made} }`)(win);
  eq('a second injection adds nothing', listeners.length, first);
  eq('off until switched on', win.axfWebPick.state(), { active: false, keys: true, open: '' });
  ok('off: no listener that can hold up a scroll', !listeners.includes('touchstart'));
  eq('switched on, no typing', win.axfWebPick.set({ active: true, keys: false }), { active: true, keys: false, open: '' });
  eq('Back with nothing open is the page\'s', win.axfWebPick.back(), false);
  ok('it takes taps, the lifted finger, clicks and keys', ['pointerdown', 'pointerup', 'touchstart', 'mousedown', 'click', 'keydown', 'focusin', 'input', 'focusout'].every((t) => listeners.includes(t)));
  win.axfWebPick.set({ active: false });
  ok('switched off: the touch listener goes again', !listeners.includes('touchstart'));
}

// both apps, one copy
const pc = read('apps/phone-connect/app/build.gradle.kts');
const cd = read('apps/console-droid/app/build.gradle');
for (const [app, g] of [['phone-connect', pc], ['console-droid', cd]]) {
  ok(`${app}: takes the shared code`, g.includes('framework/android/webpick/java'));
  ok(`${app}: takes the shared script`, g.includes('framework/android/webpick/assets'));
  ok(`${app}: runs the shared tests`, g.includes('framework/android/webpick/test'));
}
const panel = read('apps/phone-connect/app/src/main/java/ai/amberx/phoneconnect/overlaymenu/OverlayWebPanel.kt');
const card = read('apps/phone-connect/app/src/main/kotlin/ai/amberx/axf/phoneconnect/watch/PopupOverlay.kt');
const host = read('apps/console-droid/app/src/main/java/ai/amberx/consoleapp/WebHost.java');
const leave = read('apps/console-droid/app/src/main/java/ai/amberx/consoleapp/Leave.java');
ok('phone-connect: the bubble panel injects it (no typing in that window)', panel.includes('WebPick.inject(view, false)'));
ok('phone-connect: an open list goes when the panel folds', /fun fold\(\)[\s\S]{0,120}WebPick\.close/.test(panel));
ok('phone-connect: the pop-up cards inject it', card.includes('WebPick.inject(view, false)'));
ok('console-droid: every tab injects it', host.includes('WebPick.inject(view, true)'));
ok('console-droid: it follows the pages between the activity and the overlay', (host.match(/WebPick\.set\(t\.view, true\)/g) ?? []).length === 2);
ok('console-droid: Back closes an open list first', leave.includes('WebPick.back(w, () -> pageBack(w))'));
ok('no app keeps a copy of its own', !/axf-webpick\.js/.test(read('apps/console-droid/app/src/main/java/ai/amberx/consoleapp/JsDialogs.java')));

console.log(`${failed ? '✗' : '✓'} webpick: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
