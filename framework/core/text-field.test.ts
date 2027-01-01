/**
 * text-field@1: the one text field every page uses, and text that is only read.
 *
 *   npx -y tsx framework/core/text-field.test.ts
 *   AXF_PLAYWRIGHT=<a playwright-core folder> npx -y tsx framework/core/text-field.test.ts [--shots <dir>] [--must-run]
 *
 * Pure: which kind a field is (one value, lines, one line), what each kind holds (a pasted line break is a space in
 * one value and is kept in lines), where the cursor is after a paste, what Enter does, how high a field is, where the
 * cursor and the scroll are after a redraw, and the finder of text fields a page draws by itself.
 * The same: the desktop's piece (apps/devconsole/desk/text-field.mjs) carries the rules in plain script (a part of
 * the page's script imports nothing); it is run here over the same cases and must answer the same.
 * The piece, on a stand-in page (no browser): Enter saves a name and makes a new line in a step's text, a pasted
 * paragraph, line breaks after a reload, typing during a live update, the Wrap switch, read-only names.
 * In a browser (when this machine has Playwright; `--must-run` fails without one): the real field with the real
 * stylesheets and the starter skin, light and dark, on a phone and wide: a 300 character plan name, a long link and a
 * pasted paragraph wrap and never push the page sideways; the field is as high as today's when empty, grows to eight
 * lines and then scrolls inside; Enter; a reload; typing during a live update; code with its Wrap switch; names.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time; the framework has no @types/node
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOK_ASSET_TYPES, STARTER_SKIN, lookCss, previewLook, type LookAsset } from './amberx-look';
import {
  LINES_KINDS, ONE_LINE_KINDS, READ_NAME_LINES, TEXT_FIELD, TEXT_FIELD_MAX_LINES,
  cleanText, fitPlace, linesShown, ownTextFields, readNameLines, settleText, textFieldKind, textKeyAnswer, wrapWanted,
  type TextFieldKind,
} from './text-field';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const MUST = argv.includes('--must-run');
const SHOTS = arg('--shots');

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const NAME_300 = 'Rebuild the plans list so every long plan name wraps on a phone and nothing runs off the side of the screen '.repeat(3).slice(0, 300);
const LINK = `https://devconsole.amberxai.com/plans/p-e33c2e88/steps/s-13763e39?${'filter=waiting-for-approval&'.repeat(12)}end`;
const PARAGRAPH = 'First line of what was copied.\r\nSecond line, after a break.\n\n   Third, after an empty line.\rLast one.';

/* ------------------------------------------------------------------ the rules */

check('the frame has its name', TEXT_FIELD === 'text-field@1' && TEXT_FIELD_MAX_LINES === 8 && READ_NAME_LINES === 3);
check('a name or a title is one value', ['text', 'name', 'title', 'url', 'email', '', 'whatever'].every((k) => textFieldKind(k) === 'value') && textFieldKind(null) === 'value' && textFieldKind({}) === 'value');
check('step text, notes, descriptions, rules, reasons, messages and prompts are lines', ['area', 'step', 'notes', 'description', 'rule', 'reason', 'message', 'prompt', 'textarea', 'AREA '].every((k) => textFieldKind(k) === 'lines'));
check('search boxes, numbers, dates and passwords stay one line', ['search', 'number', 'date', 'time', 'password', 'datetime-local'].every((k) => textFieldKind(k) === 'line') && textFieldKind({ kind: 'text', type: 'password' }) === 'line');
check('said outright wins over the name, and never over what must stay one line', textFieldKind({ kind: 'text', multiline: true }) === 'lines' && textFieldKind({ kind: 'area', multiline: false }) === 'value' && textFieldKind({ kind: 'search', multiline: true }) === 'line');
check('no kind is in both lists', ONE_LINE_KINDS.every((k) => !LINES_KINDS.includes(k)));

check('one value: a pasted paragraph is one line, each run of breaks one space', cleanText('value', PARAGRAPH) === 'First line of what was copied. Second line, after a break. Third, after an empty line. Last one.');
check('one value: every kind of line break goes', !/[\n\r\u000b\u000c\u0085\u2028\u2029]/.test(cleanText('value', 'a\nb\rc\r\nd\u2028e\u2029f\u0085g\u000bh\u000ci')) && cleanText('value', 'a\nb\rc\r\nd\u2028e\u2029f\u0085g\u000bh\u000ci') === 'a b c d e f g h i');
check('one value: spaces that are typed stay, the ends too', cleanText('value', '  two  spaces ') === '  two  spaces ' && cleanText('value', 'tab\there') === 'tab\there');
check('lines: the breaks are kept, each as one \\n', cleanText('lines', PARAGRAPH) === 'First line of what was copied.\nSecond line, after a break.\n\n   Third, after an empty line.\nLast one.');
check('one line: no break either', cleanText('line', '12\n34') === '12 34');
check('text is cut to its most characters', cleanText('value', 'abcdef', 4) === 'abcd' && cleanText('lines', 'ab\r\ncd', 4) === 'ab\nc' && cleanText('value', 'abc', 0) === 'abc' && cleanText('value', null) === '' && cleanText('value', 42) === '42');
check('a 300 character name and a long link are held whole', cleanText('value', NAME_300) === NAME_300 && NAME_300.length === 300 && cleanText('value', LINK) === LINK);

{
  const pasted = `Plan ${PARAGRAPH}`;
  const s = settleText('value', pasted, { start: pasted.length, end: pasted.length });
  check('after a paste the cursor is at the end of what was pasted', s.changed && s.value === cleanText('value', pasted) && s.start === s.value.length && s.end === s.value.length);
  const mid = settleText('value', 'ab\n\ncd|ef', { start: 6, end: 9 });
  check('the cursor stays on the letter it was on', mid.value === 'ab cd|ef' && mid.value.slice(mid.start, mid.end) === '|ef' && mid.start === 5);
  const none = settleText('value', 'plain', { start: 2, end: 2 });
  check('text with nothing to clean is not touched', !none.changed && none.start === 2 && none.end === 2);
  const lines = settleText('lines', 'a\nb', { start: 3, end: 3 });
  check('lines keep their breaks when settled', !lines.changed && lines.value === 'a\nb' && lines.start === 3);
  const cut = settleText('value', 'abcdef', { start: 6, end: 6 }, 4);
  check('a cursor past a cut is at the end', cut.value === 'abcd' && cut.start === 4 && cut.end === 4);
}

check('Enter in a name saves or sends, with Shift too, and never makes a line', textKeyAnswer('value', { key: 'Enter' }) === 'send' && textKeyAnswer('value', { key: 'Enter', shift: true }) === 'send' && textKeyAnswer('line', { key: 'Enter' }) === 'send');
check('Enter in a step\'s text makes a new line; with Ctrl or the command key it sends', textKeyAnswer('lines', { key: 'Enter' }) === 'line' && textKeyAnswer('lines', { key: 'Enter', shift: true }) === 'line' && textKeyAnswer('lines', { key: 'Enter', ctrl: true }) === 'send' && textKeyAnswer('lines', { key: 'Enter', meta: true }) === 'send');
check('Enter while a word is put together is the input method\'s, and other keys are their own', textKeyAnswer('value', { key: 'Enter', composing: true }) === 'pass' && textKeyAnswer('lines', { key: 'a' }) === 'pass' && textKeyAnswer('value', { key: 'Tab' }) === 'pass');

check('a field starts one line high, grows with its text and stops at eight lines, then scrolls', same(linesShown(0), { rows: 1, scrolls: false }) && same(linesShown(1), { rows: 1, scrolls: false }) && same(linesShown(3), { rows: 3, scrolls: false }) && same(linesShown(8), { rows: 8, scrolls: false }) && same(linesShown(9), { rows: 8, scrolls: true }) && same(linesShown(2.2), { rows: 3, scrolls: false }) && same(linesShown(NaN), { rows: 1, scrolls: false }) && same(linesShown(5, 4), { rows: 4, scrolls: true }));
check('the cursor and the scroll place are the same after a redraw, and never past the text', same(fitPlace({ start: 5, end: 9, direction: 'backward', scrollTop: 120 }, 40), { start: 5, end: 9, direction: 'backward', scrollTop: 120 }) && same(fitPlace({ start: 50, end: 90, scrollTop: -3 }, 40), { start: 40, end: 40, direction: 'none', scrollTop: 0 }) && same(fitPlace({ start: 9, end: 2, scrollTop: 0 }, 40), { start: 9, end: 9, direction: 'none', scrollTop: 0 }));
check('code and logs wrap unless switched off', wrapWanted(undefined) && wrapWanted(true) && wrapWanted('on') && !wrapWanted(false) && !wrapWanted('off'));
check('a name is shown whole; in a compact list it may stop after three lines', readNameLines() === null && readNameLines({ compact: false }) === null && readNameLines({ compact: true }) === 3);

/* ------------------------------------------------------------------ a page that draws a text field of its own */

{
  const found = ownTextFields([
    "node = el('input', 'fx-input fx-field__input', { ...common, type: f.kind === 'number' ? 'number' : 'text', placeholder: f.placeholder });",
    "node = el('textarea', 'fx-input', { rows: '4' });",
    "const box = el('input', 'fx-check', { type: 'checkbox' });",
    "const q = el('input', 'fx-input', { type: 'search' });",
    "const n = el('input', 'fx-input', { type: 'number' });",
    "const p = el('input', 'fx-input', { type: 'password' });",
    "// el('input', 'fx-input', { type: 'text' }) in a comment",
    "const t = el('input', 'fx-input', {});",
    "const made = deskField({ kind: 'text', value });",
    '<input type="text" name="title">',
    '<input type="file">',
    '<textarea rows="3"></textarea>',
    "const u = document.createElement('input');",
    "const m = el('input', 'fx-check', {",
    "  id, type: 'checkbox',",
    "});",
    "const k = el('input', 'fx-input', {",
    "  id, type: item.kind,",
    "});",
    "const v = el('input', cls, { type, inputmode: type === 'number' ? 'numeric' : undefined });",
    "const s = el('input', '', { type: 'text', role: 'searchbox', autocomplete: 'off' });",
    '<input type="text" role="searchbox">',
  ].join('\n'));
  check('a text field a page draws by itself is found, with its line', same(found.map((f) => f.line), [1, 2, 8, 10, 12, 13, 17, 20]), JSON.stringify(found));
  check('what is found says to use the shared field', found.every((f) => /shared text field/.test(f.what)));
  check('nothing to find is an empty list', ownTextFields('').length === 0 && ownTextFields("deskField({ kind: 'area' })").length === 0);
}

/* ------------------------------------------------------------------ the desktop's piece carries the same rules */

const PART = 'apps/devconsole/desk/text-field.mjs';
const SHEET = 'apps/devconsole/desk/text-field.css';
const partText = read(PART);
const sheetText = read(SHEET);

/** A stand-in page for the piece: elements that hold attributes, listeners, a value, a cursor and a scroll place. */
function standIn() {
  class Node {
    tag: string; attrs = new Map<string, string>(); kids: Array<Node | string> = []; parentElement: Node | null = null; listeners = new Map<string, Array<(e: any) => void>>();
    className = ''; disabled = false; rows = 2; scrollTop = 0; scrollHeight = 0; clientHeight = 0; scrollWidth = 0; clientWidth = 0; selectionStart = 0; selectionEnd = 0; selectionDirection = 'none'; checked = false; id = '';
    constructor(tag: string) { this.tag = tag; }
    get isConnected(): boolean { let n: Node | null = this; while (n) { if (n === doc.body) return true; n = n.parentElement; } return false; }
    get textContent(): string { return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); }
    get classList() { return { add: (c: string) => { if (!this.className.split(' ').includes(c)) this.className = `${this.className} ${c}`.trim(); }, contains: (c: string) => this.className.split(' ').includes(c) }; }
    setAttribute(k: string, v: string) { this.attrs.set(k, String(v)); if (k === 'id') this.id = String(v); if (k === 'rows') this.rows = Number(v); }
    getAttribute(k: string) { return this.attrs.has(k) ? this.attrs.get(k)! : null; }
    hasAttribute(k: string) { return this.attrs.has(k); }
    removeAttribute(k: string) { this.attrs.delete(k); }
    toggleAttribute(k: string) { if (this.attrs.has(k)) this.attrs.delete(k); else this.attrs.set(k, ''); }
    append(...c: Array<Node | string>) { for (const k of c) { if (typeof k !== 'string') k.parentElement = this; this.kids.push(k); } }
    replaceWith(n: Node) { const p = this.parentElement!; p.kids[p.kids.indexOf(this)] = n; n.parentElement = p; this.parentElement = null; }
    closest() { return null; }
    addEventListener(name: string, fn: (e: any) => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); }
    fire(name: string, e: Record<string, unknown> = {}) { const ev = { type: name, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...e }; for (const fn of this.listeners.get(name) ?? []) fn(ev); return ev; }
    setSelectionRange(a: number, b: number, d = 'none') { this.selectionStart = a; this.selectionEnd = b; this.selectionDirection = d; }
    focus() { if (doc.activeElement === this) return; doc.activeElement = this; this.fire('focus'); }
  }
  class Area extends Node { raw = ''; get value() { return this.raw.replace(/\r\n?/g, '\n'); } set value(v: string) { this.raw = String(v); } }
  class Input extends Node { raw = ''; get value() { return this.raw; } set value(v: string) { this.raw = String(v); } }
  const doc: any = { body: null as unknown as Node, activeElement: null as Node | null, addEventListener() {}, createElement: (tag: string) => (tag === 'textarea' ? new Area(tag) : tag === 'input' ? new Input(tag) : new Node(tag)) };
  doc.body = new Node('body');
  const el = (tag: string, className: string, attrs: Record<string, unknown> = {}, ...children: Array<Node | string>) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    node.append(...children);
    return node;
  };
  const said: string[] = [];
  const names = ['textFieldKind', 'textFieldClean', 'textFieldSettle', 'textFieldKey', 'textFieldRows', 'textFieldPlace', 'deskField', 'deskCode', 'deskName', 'deskShort', 'deskTyping', 'TEXT_FIELD_MAX_LINES', 'TEXT_ONE_LINE_KINDS', 'TEXT_LINES_KINDS'];
  // (the page has no ResizeObserver or CSS here: the piece must do without, as on a browser that has neither)
  const made = new Function('el', 'document', 'toast', 'getComputedStyle', 'queueMicrotask', `${partText}\nreturn { ${names.join(', ')} };`)(el, doc, (m: string) => said.push(m), () => ({ lineHeight: '20px', fontSize: '13px', paddingTop: '6px', paddingBottom: '6px' }), (fn: () => void) => fn());
  return { doc, el, said, piece: made as Record<string, any> };
}

{
  const { piece } = standIn();
  const kinds: TextFieldKind[] = ['value', 'lines', 'line'];
  const texts = ['', 'plain', NAME_300, LINK, PARAGRAPH, 'a\nb\rc\r\nd\u2028e\u2029f\u0085g\u000bh\u000ci', '  two  spaces ', '\n\nstart', 'end\n', 'a \n b', null, undefined, 42];
  check('the piece knows the same kinds', same(piece.TEXT_ONE_LINE_KINDS, ONE_LINE_KINDS) && same(piece.TEXT_LINES_KINDS, LINES_KINDS) && piece.TEXT_FIELD_MAX_LINES === TEXT_FIELD_MAX_LINES);
  const asks: unknown[] = [...ONE_LINE_KINDS, ...LINES_KINDS, 'text', 'name', '', null, undefined, {}, { kind: 'text', multiline: true }, { kind: 'area', multiline: false }, { kind: 'search', multiline: true }, { type: 'password' }, { kind: ' AREA ' }];
  check('the piece answers the same kind for every ask', asks.every((a) => piece.textFieldKind(a) === textFieldKind(a as never)));
  const diff: string[] = [];
  for (const k of kinds) for (const t of texts) for (const max of [undefined, 0, 7, 1000]) {
    if (piece.textFieldClean(k, t, max) !== cleanText(k, t, max)) diff.push(`clean ${k} ${JSON.stringify(t)} ${max}`);
    const len = String(t ?? '').length;
    for (const [a, b] of [[0, 0], [len, len], [2, 5], [len + 4, len + 9]]) if (!same(piece.textFieldSettle(k, t, { start: a, end: b }, max), settleText(k, t, { start: a, end: b }, max))) diff.push(`settle ${k} ${JSON.stringify(t)} ${a}-${b} ${max}`);
  }
  check('the piece cleans and settles every text the same way', diff.length === 0, diff.slice(0, 5).join('; '));
  const keys = [{ key: 'Enter' }, { key: 'Enter', shift: true }, { key: 'Enter', ctrl: true }, { key: 'Enter', meta: true }, { key: 'Enter', composing: true }, { key: 'a' }, { key: 'Tab' }];
  check('the piece answers every key the same way', kinds.every((k) => keys.every((key) => piece.textFieldKey(k, key) === textKeyAnswer(k, key))));
  check('the piece shows the same lines', [0, 1, 2.2, 3, 8, 9, 400, NaN].every((n) => same(piece.textFieldRows(n), linesShown(n))) && same(piece.textFieldRows(5, 4), linesShown(5, 4)));
  check('the piece keeps the same place', [[{ start: 5, end: 9, direction: 'backward', scrollTop: 120 }, 40], [{ start: 50, end: 90, scrollTop: -3 }, 40], [{ start: 9, end: 2, scrollTop: 0 }, 40]].every(([p, n]) => same(piece.textFieldPlace(p, n), fitPlace(p as never, n as number))));
}

/* ------------------------------------------------------------------ the piece on a stand-in page */

{
  const { doc, piece, said } = standIn();
  const put = (n: any) => { doc.body.append(n); return n; };
  // a plan's name: one value
  let sent = 0;
  const name = put(piece.deskField({ kind: 'text', value: 'Plan A', id: 'f1', address: 'view:plans/setting:name', command: 'plans.rename', label: 'Name', max: 400, required: true, enterHint: 'done', onEnter: () => { sent++; } }));
  check('a name is drawn as a box that wraps, one line to start with, with the framework\'s field classes', name.tag === 'textarea' && name.getAttribute('rows') === '1' && name.className === 'fx-input fx-field__input amberx-textfield' && name.getAttribute('data-axf-textfield') === 'value' && name.getAttribute('aria-multiline') === 'false');
  check('it carries what every control carries', name.getAttribute('data-axf-target') === 'view:plans/setting:name' && name.getAttribute('data-axf-command') === 'plans.rename' && name.getAttribute('aria-label') === 'Name' && name.getAttribute('aria-required') === 'true' && name.getAttribute('maxlength') === '400' && name.getAttribute('enterkeyhint') === 'done' && name.id === 'f1');
  name.focus();
  const enter = name.fire('keydown', { key: 'Enter' });
  check('Enter saves a name: the page\'s own Enter runs once and no line break is made', sent === 1 && enter.defaultPrevented && name.value === 'Plan A');
  const composing = name.fire('keydown', { key: 'Enter', isComposing: true });
  check('Enter while a word is put together is left to the input method', sent === 1 && !composing.defaultPrevented);
  // a paragraph pasted into the name: the browser puts it in, then says `input`
  name.raw = `Plan A ${PARAGRAPH}`; name.setSelectionRange(name.raw.length, name.raw.length);
  let heard = '';
  name.addEventListener('input', () => { heard = name.value; });
  name.fire('input');
  check('a pasted paragraph is one value: its line breaks are spaces, and whoever listens reads it clean', name.value === `Plan A ${cleanText('value', PARAGRAPH)}` && !/[\r\n]/.test(name.raw) && heard === name.value && name.selectionStart === name.value.length);
  name.value = 'set\nby the page';
  check('a value the page sets is cleaned too', name.value === 'set by the page' && name.raw === 'set by the page');
  name.value = NAME_300;
  check('a 300 character name is held whole', name.value === NAME_300);
  const long = put(piece.deskField({ kind: 'text', value: 'x'.repeat(50), max: 10 }));
  check('a value is cut to its most characters', long.value === 'x'.repeat(10));

  // a step's text: lines
  let stepSent = 0;
  const step = put(piece.deskField({ kind: 'area', value: 'Do this.\r\nThen that.', address: 'view:plans/setting:step', onEnter: () => { stepSent++; } }));
  check('a step\'s text is a real multi-line box that grows, not a fixed number of rows', step.tag === 'textarea' && step.getAttribute('rows') === '1' && step.getAttribute('data-axf-textfield') === 'lines' && step.getAttribute('aria-multiline') === 'true' && step.value === 'Do this.\nThen that.');
  step.focus();
  const stepEnter = step.fire('keydown', { key: 'Enter' });
  check('Enter makes a new line in a step\'s text: the key is the box\'s own and nothing is sent', !stepEnter.defaultPrevented && stepSent === 0);
  const stepSend = step.fire('keydown', { key: 'Enter', ctrlKey: true });
  check('Ctrl and Enter sends from a step\'s text', stepSend.defaultPrevented && stepSent === 1);
  step.raw = 'Do this.\nThen that.\n\nAnd a third thing.'; step.fire('input');
  const saved = step.value;
  // a reload: the page is made again from what was saved
  const again = standIn();
  const stepAgain = again.piece.deskField({ kind: 'area', value: saved });
  check('line breaks are still there after a reload', stepAgain.value === 'Do this.\nThen that.\n\nAnd a third thing.' && stepAgain.value.split('\n').length === 4);

  // what stays one line
  const search = put(piece.deskField({ kind: 'search', value: 'find me', placeholder: 'Search' }));
  const number = put(piece.deskField({ kind: 'number', value: 12 }));
  const secret = put(piece.deskField({ kind: 'password' }));
  const day = put(piece.deskField({ kind: 'date', value: '2026-12-31' }));
  check('a search box, a number and a password stay a one-line field', [search, number, secret, day].every((n) => n.tag === 'input' && !n.className.includes('amberx-textfield')) && search.getAttribute('type') === 'search' && number.getAttribute('type') === 'number' && number.getAttribute('inputmode') === 'numeric' && secret.getAttribute('type') === 'password' && search.value === 'find me' && number.value === '12');
  check('a date is typed as text: never the browser\'s own picker', day.getAttribute('type') === 'text');
  let found = 0;
  const q = put(piece.deskField({ kind: 'search', onEnter: () => { found++; } }));
  q.fire('keydown', { key: 'Enter' });
  check('Enter in a one-line field runs the page\'s own Enter', found === 1);
  let typed = ''; let changed = '';
  const both = put(piece.deskField({ kind: 'text', onInput: (v: string) => { typed = v; }, onChange: (v: string) => { changed = v; } }));
  both.raw = 'a\nb'; both.fire('input'); both.fire('change');
  check('what listens for typing and for a change is given the cleaned value', typed === 'a b' && changed === 'a b');
  const off = piece.deskField({ kind: 'text', disabled: true, size: 'sm' });
  check('a field can be off, and small', off.disabled === true && off.className.includes('fx-input--sm'));

  // typing during a live update: the page draws the field again while it has the keyboard
  const live = put(piece.deskField({ kind: 'area', value: `${'line\n'.repeat(30)}end`, address: 'view:plans/setting:notes' }));
  live.focus();
  live.setSelectionRange(42, 47, 'backward'); live.scrollTop = 180; live.fire('keyup'); live.fire('scroll');
  const redrawn = piece.deskField({ kind: 'area', value: live.value, address: 'view:plans/setting:notes' });
  live.replaceWith(redrawn);   // the draw takes the old field away…
  redrawn.focus();             // …and hands the keyboard to the one drawn in its place
  check('typing during a live update: the cursor and the scroll place are where they were', redrawn.selectionStart === 42 && redrawn.selectionEnd === 47 && redrawn.selectionDirection === 'backward' && redrawn.scrollTop === 180, `${redrawn.selectionStart}-${redrawn.selectionEnd} ${redrawn.scrollTop}`);
  redrawn.setSelectionRange(60, 60); redrawn.scrollTop = 240; redrawn.fire('keyup');
  const third = piece.deskField({ kind: 'area', value: redrawn.value, address: 'view:plans/setting:notes' });
  redrawn.replaceWith(third); third.focus();
  check('and again on the next update', third.selectionStart === 60 && third.scrollTop === 240);
  // a field that was left, then tapped: the tap's place counts, not an old one
  const other = put(piece.deskField({ kind: 'text', value: 'other', address: 'view:plans/setting:other' }));
  other.focus(); other.setSelectionRange(3, 3); other.fire('keyup');
  doc.activeElement = null; other.fire('blur');
  check('a field the person left forgets its place', ![...piece.deskTyping.values()].some((p: any) => p.node === other));
  const tapped = piece.deskField({ kind: 'area', value: third.value, address: 'view:plans/setting:notes' });
  third.replaceWith(tapped); tapped.fire('pointerdown'); tapped.focus();
  check('a field that is tapped takes the tap\'s place, not the old one', tapped.selectionStart === 0 && tapped.scrollTop === 0);

  // where the browser does not grow a field by itself, the lines are counted
  const grow = put(piece.deskField({ kind: 'area', value: 'x' }));
  grow.scrollHeight = 20 * 5 + 12; grow.fire('input');
  const five = grow.rows;
  grow.scrollHeight = 20 * 30 + 12; grow.fire('input');
  check('a field grows with its lines and stops at eight', five === 5 && grow.rows === 8);

  // code and logs
  const code = put(piece.deskCode('const a = 1;\n' + 'x'.repeat(400), { label: 'Log', address: 'view:builds/code:log' }));
  const pre = code.kids[1] as any; const flip = (code.kids[0] as any).kids[0].kids[1].kids[0];
  check('code wraps to start with, with a small Wrap switch that says what it is', code.getAttribute('data-wrap') === 'on' && pre.tag === 'pre' && pre.className === 'fx-code' && pre.getAttribute('aria-label') === 'Log' && flip.getAttribute('role') === 'switch' && flip.checked === true && flip.getAttribute('aria-label') === 'Wrap the lines of Log' && flip.getAttribute('data-axf-target') === 'view:builds/code:log/switch:wrap' && (code.kids[0] as any).textContent === 'Wrap');
  flip.checked = false; flip.fire('change');
  const codeAgain = piece.deskCode('x', { label: 'Log', address: 'view:builds/code:log' });
  check('the switch shows the lines whole, and stays as it was switched through a draw', code.getAttribute('data-wrap') === 'off' && codeAgain.getAttribute('data-wrap') === 'off' && piece.deskCode('x', { address: 'view:builds/code:other' }).getAttribute('data-wrap') === 'on' && piece.deskCode('x', { wrap: false }).getAttribute('data-wrap') === 'off');

  // names that are only read
  const whole = piece.deskName(NAME_300, { className: 'fx-panes__name' });
  const compact = piece.deskName(NAME_300, { compact: true, tag: 'p' });
  check('a read-only name is shown whole and wraps; in a compact list it may stop after three lines', whole.className === 'fx-panes__name amberx-wrap' && whole.getAttribute('data-lines') === null && whole.textContent === NAME_300 && compact.tag === 'p' && compact.getAttribute('data-lines') === '3' && compact.textContent === NAME_300);
  const chip = again.el('span', 'fx-chip', {}, 'Build Studio: Polish library');
  piece.deskShort(chip, 'Build Studio: Polish library');
  check('a tab, a dock item or a chip may shorten, and carries its whole name', chip.classList.contains('amberx-short') && chip.getAttribute('title') === 'Build Studio: Polish library' && chip.getAttribute('data-axf-whole') === 'Build Studio: Polish library');
  check('nothing was said by itself', said.length === 0);
}

/* ------------------------------------------------------------------ the piece and its stylesheet, as files */

{
  const mainText = read('apps/devconsole/main.mjs');
  const layout = read('apps/devconsole/desktop.css');
  check('the page\'s script and the desktop\'s layout name the piece and its stylesheet', /^\/\/@part desk\/text-field\.mjs$/m.test(mainText) && /^\/\*@part desk\/text-field\.css \*\/$/m.test(layout));
  check('the piece is a part: it imports and exports nothing', !/^\s*(?:import\s*[\w{*'"]|export\s)/m.test(partText) && partText.endsWith('\n') && sheetText.endsWith('\n'));
  check('the piece keeps nothing in the browser and asks nothing of it', !/localStorage|sessionStorage|indexedDB|document\.cookie|\balert\(|\bconfirm\(|\bprompt\(|<select|fetch\(/.test(partText));
  check('the piece sets no colour and no size on an element', !/\.style\b|#[0-9a-f]{3,8}\b|\d(?:px|rem|em)\b/i.test(partText.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')));
  const rules = sheetText.replace(/\/\*[\s\S]*?\*\//g, '');
  check('the stylesheet grows a field to the same eight lines', new RegExp(`--amberx-tf-lines:\\s*${TEXT_FIELD_MAX_LINES};`).test(rules) && /field-sizing:\s*content/.test(rules) && /max-block-size:\s*calc\(var\(--amberx-tf-lines\) \* 1lh/.test(rules));
  check('a field wraps and breaks long words, links, paths and ids', /textarea\.fx-input\.amberx-textfield \{[^}]*white-space:\s*pre-wrap;[^}]*overflow-wrap:\s*anywhere;/.test(rules) && /\.amberx-wrap \{[^}]*overflow-wrap:\s*anywhere;/.test(rules) && /\.amberx-code\[data-wrap='on'\] > \.fx-code \{[^}]*white-space:\s*pre-wrap;[^}]*overflow-wrap:\s*anywhere;/.test(rules));
  check('the stylesheet takes every colour and size from the look: no colour, no px, no token of its own making, no fallback', !/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i.test(rules) && !/\d(?:px|rem|em|pt)\b/.test(rules) && !/--fx-[\w-]+\s*:/.test(rules) && !/var\([^()]*,/.test(rules));
  check('a compact name stops after three lines', new RegExp(`line-clamp:\\s*${READ_NAME_LINES};`).test(rules));
  check('the shared field is not a text field of its own making to itself, and uses the page\'s `el`', ownTextFields(partText).length === 2 && /el\('textarea'/.test(partText) && /el\('input'/.test(partText));

  // the desktop's other parts still draw text fields of their own; the steps that put the shared field in take them
  // out. The count may only go down: a part that draws a new one fails here.
  const OWN_FIELDS_LEFT = Number(arg('--own-fields') ?? 10);
  const left = readdirSync(join(ROOT, 'apps/devconsole/desk')).filter((n) => n.endsWith('.mjs') && n !== 'text-field.mjs').sort()
    .flatMap((n) => ownTextFields(read(`apps/devconsole/desk/${n}`)).map((f) => `desk/${n}:${f.line}`));
  const startOwn = ownTextFields(mainText).map((f) => `main.mjs:${f.line}`);
  const all = [...left, ...startOwn];
  check(`the desktop draws no new text field of its own (at most ${OWN_FIELDS_LEFT} are left to move to the shared one)`, all.length <= OWN_FIELDS_LEFT, `${all.length}: ${all.join(', ')}`);
  if (all.length < OWN_FIELDS_LEFT) console.log(`note: ${all.length} text fields of the desktop's own are left (the test allows ${OWN_FIELDS_LEFT}): lower OWN_FIELDS_LEFT in framework/core/text-field.test.ts`);
}

/* ------------------------------------------------------------------ in a browser */

async function browser(): Promise<void> {
  const require = createRequire(import.meta.url);
  let pw: any = null;
  for (const name of [process.env.AXF_PLAYWRIGHT, 'playwright-core', 'playwright'].filter(Boolean)) { try { const m = require(name as string); if (m?.chromium) { pw = m; break; } } catch { /* the next one */ } }
  if (!pw) {
    console.log('SKIPPED the browser part: no Playwright on this machine (set AXF_PLAYWRIGHT to a playwright-core folder).');
    if (MUST) failed++;
    return;
  }
  const byRef = new Map<string, LookAsset>();
  for (const type of LOOK_ASSET_TYPES) {
    const dir = join(ROOT, 'framework/assets', type);
    if (!existsSync(dir)) continue;
    for (const n of readdirSync(dir)) { if (!n.endsWith('.json')) continue; const a = JSON.parse(readFileSync(join(dir, n), 'utf8')) as LookAsset; if (a && a.type === type && typeof a.id === 'string') byRef.set(`${type}/${a.id}`, a); }
  }
  const assets = (type: string, id: string) => byRef.get(`${type}/${id}`) ?? null;
  const base = read('framework/ui/axf.css');
  const harness = `
    const el = (tag, className, attrs = {}, ...children) => { const node = document.createElement(tag); if (className) node.className = className; for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v)); for (const c of children) node.append(c); return node; };
    // (the runner names the functions it sends to the page with a helper of its own: the page has one that does nothing)
    globalThis.__name = (fn) => fn;
    window.said = [];
    const toast = (m) => window.said.push(m);
    var painting = false;
    __SIZES__
    ${partText}
    window.T = { deskField, deskCode, deskName, deskShort, el };
    // a live update: the page makes the field again while it has the keyboard, as the desktop's draw does
    window.redraw = (make, caretToo) => { const old = document.activeElement; const caret = [old.selectionStart, old.selectionEnd]; const next = make(old.value); painting = true; old.replaceWith(next); painting = false; next.focus({ preventScroll: true }); if (caretToo) next.setSelectionRange(caret[0], caret[1]); return next; };
  `;
  const b = await pw.chromium.launch({ args: ['--no-sandbox'] });
  try {
    const screens = [
      { id: 'phone', viewport: { width: 412, height: 915 }, touch: true },
      { id: 'wide', viewport: { width: 1920, height: 1080 }, touch: false },
    ];
    for (const screen of screens) for (const scheme of ['light', 'dark'] as const) for (const grows of ['css', 'counted'] as const) {
      // (counted: a browser that does not size a field by what is in it; the piece counts the lines itself)
      if (grows === 'counted' && scheme === 'dark') continue;
      const tag = `${screen.id} ${scheme}${grows === 'counted' ? ' (lines counted)' : ''}`;
      const look = previewLook(assets, STARTER_SKIN, scheme);
      if (!look) { check(`${tag}: the starter skin compiles`, false); continue; }
      const sheet = grows === 'counted' ? sheetText.replace(/field-sizing:\s*content;/, '') : sheetText;
      const ctx = await b.newContext({ viewport: screen.viewport, hasTouch: screen.touch, isMobile: screen.touch, deviceScaleFactor: screen.touch ? 2 : 1, colorScheme: scheme });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(String(e)));
      await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${base}</style><style>${lookCss(look)}</style><style>${sheet}</style></head><body><div id="root" class="fx-frame"><div class="fx-page"><div class="fx-page__body"><div class="fx-card"><div class="fx-card__body fx-pageform" id="stage"></div></div></div></div></div></body></html>`);
      await page.addScriptTag({ content: harness.replace('__SIZES__', grows === 'counted' ? 'CSS.supports = () => false;' : '') });
      const m = await page.evaluate(({ NAME_300, LINK }: { NAME_300: string; LINK: string }) => {
        const T = (window as any).T;
        const stage = document.getElementById('stage')!;
        const field = (label: string, node: HTMLElement) => { const id = `f${stage.childElementCount}`; node.id = id; stage.append(T.el('div', 'fx-field', {}, T.el('label', 'fx-field__label', { for: id }, label), node)); return node as HTMLTextAreaElement; };
        const today = T.el('input', 'fx-input fx-field__input', { type: 'text' }); field('The field of today', today);
        const empty = field('Empty', T.deskField({ kind: 'text', placeholder: 'A name' }));
        const name = field('Plan name', T.deskField({ kind: 'text', value: NAME_300, address: 'a/setting:name' }));
        const link = field('Link', T.deskField({ kind: 'text', value: LINK, address: 'a/setting:link' }));
        const huge = field('Notes', T.deskField({ kind: 'area', value: `${NAME_300}\n`.repeat(12), address: 'a/setting:notes' }));
        const step = field('Step', T.deskField({ kind: 'area', value: 'Do this.', address: 'a/setting:step' }));
        const search = field('Search', T.deskField({ kind: 'search', value: NAME_300 }));
        return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
          const cs = (n: Element) => getComputedStyle(n);
          const lh = parseFloat(cs(name).lineHeight);
          const box = (n: HTMLElement) => ({ h: n.getBoundingClientRect().height, w: n.getBoundingClientRect().width, sh: n.scrollHeight, ch: n.clientHeight, sw: n.scrollWidth, cw: n.clientWidth });
          const pad = parseFloat(cs(huge).paddingTop) + parseFloat(cs(huge).paddingBottom);
          done({
            lh, pad, today: box(today), empty: box(empty), name: box(name), link: box(link), huge: box(huge), step: box(step), search: box(search),
            page: { sw: document.documentElement.scrollWidth, w: innerWidth },
            same: ['borderTopColor', 'backgroundColor', 'color', 'borderTopLeftRadius', 'fontSize', 'fontFamily', 'paddingLeft', 'borderTopWidth'].filter((p) => (cs(empty) as any)[p] !== (cs(today) as any)[p]),
            resize: cs(name).resize, ws: cs(name).whiteSpace, sizes: CSS.supports('field-sizing', 'content'),
          });
        })));
      }, { NAME_300, LINK }) as any;
      check(`${tag}: an empty field is as high as the field of today and looks like it, from the theme`, Math.abs(m.empty.h - m.today.h) <= 1 && m.same.length === 0, `${m.empty.h} vs ${m.today.h}; differs: ${m.same.join()}`);
      if (screen.touch) check(`${tag}: a finger has 44 px`, m.empty.h >= 44, String(m.empty.h));
      check(`${tag}: a 300 character plan name wraps and the field grows with it`, m.name.h >= m.lh * (screen.touch ? 5 : 2) && m.name.sh <= m.name.ch + 1 && m.name.sw <= m.name.cw && m.ws === 'pre-wrap' && m.resize === 'none', JSON.stringify(m.name));
      check(`${tag}: a long link breaks instead of pushing the page sideways`, m.link.h >= m.lh * 2 && m.link.sw <= m.link.cw && m.page.sw <= m.page.w, JSON.stringify([m.link, m.page]));
      check(`${tag}: a field stops at eight lines and scrolls inside`, Math.abs(m.huge.ch - (8 * m.lh + m.pad)) <= 2 && m.huge.sh > m.huge.ch + m.lh, JSON.stringify([m.huge, m.lh, m.pad]));
      check(`${tag}: a short step is one line high`, Math.abs(m.step.h - m.today.h) <= 1, `${m.step.h}`);
      check(`${tag}: a search box stays one line`, Math.abs(m.search.h - m.today.h) <= 1, `${m.search.h}`);
      if (grows === 'counted') check(`${tag}: this pass really counts the lines`, m.sizes === false);

      // Enter saves a name
      await page.evaluate(() => { const T = (window as any).T; (window as any).sent = 0; const n = T.deskField({ kind: 'text', value: 'Plan A', address: 'a/setting:enter', onEnter: () => { (window as any).sent++; } }); n.id = 'enter'; document.getElementById('stage')!.append(n); n.focus(); n.setSelectionRange(6, 6); });
      await page.keyboard.type(' renamed');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Shift+Enter');
      const named = await page.evaluate(() => ({ v: (document.getElementById('enter') as HTMLTextAreaElement).value, sent: (window as any).sent }));
      check(`${tag}: Enter saves a name and never puts a line break in it`, named.v === 'Plan A renamed' && named.sent === 2, JSON.stringify(named));
      // a pasted paragraph
      await page.keyboard.insertText(` ${PARAGRAPH}`);
      await page.keyboard.type('!');
      const pasted = await page.evaluate(() => { const n = document.getElementById('enter') as HTMLTextAreaElement; return { v: n.value, at: n.selectionStart, page: document.documentElement.scrollWidth <= innerWidth }; });
      check(`${tag}: a pasted paragraph becomes one value, the cursor after it`, pasted.v === `Plan A renamed ${cleanText('value', PARAGRAPH)}!` && pasted.at === pasted.v.length && pasted.page, JSON.stringify(pasted));

      // Enter makes a new line in a step's text, and the box grows
      const before = await page.evaluate(() => { const n = document.getElementById('f5') as HTMLTextAreaElement; (window as any).stepSent = 0; n.focus(); n.setSelectionRange(n.value.length, n.value.length); return n.getBoundingClientRect().height; });
      await page.keyboard.press('Enter');
      await page.keyboard.type('Then that.');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('And a third thing.');
      const stepNow = await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => { const n = document.getElementById('f5') as HTMLTextAreaElement; done({ v: n.value, h: n.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(n).lineHeight), fits: n.scrollHeight <= n.clientHeight + 1 }); }))) as any;
      check(`${tag}: Enter makes a new line in a step's text and the box grows with it`, stepNow.v === 'Do this.\nThen that.\n\nAnd a third thing.' && stepNow.h >= before + stepNow.lh && stepNow.h >= 4 * stepNow.lh && stepNow.fits, JSON.stringify([stepNow, before]));

      // typing during a live update
      const live = await page.evaluate(() => {
        const T = (window as any).T;
        const n = document.getElementById('f4') as HTMLTextAreaElement;
        n.focus(); n.setSelectionRange(1500, 1500); n.scrollTop = Math.round((n.scrollHeight - n.clientHeight) / 2); n.dispatchEvent(new Event('scroll'));
        return { top: n.scrollTop, max: n.scrollHeight - n.clientHeight };
      });
      await page.keyboard.type('abc');
      const mid = await page.evaluate(() => { const T = (window as any).T; const old = document.activeElement as HTMLTextAreaElement; const top = old.scrollTop; const next = (window as any).redraw((v: string) => { const n = T.deskField({ kind: 'area', value: v, address: 'a/setting:notes' }); n.id = 'f4'; return n; }, true); return { top, now: next.scrollTop, focused: document.activeElement === next, at: next.selectionStart }; });
      await page.keyboard.type('def');
      const after = await page.evaluate(() => new Promise((done) => setTimeout(() => { const T = (window as any).T; const old = document.activeElement as HTMLTextAreaElement; const top = old.scrollTop; const at = old.selectionStart; const next = (window as any).redraw((v: string) => { const n = T.deskField({ kind: 'area', value: v, address: 'a/setting:notes' }); n.id = 'f4'; return n; }, false); setTimeout(() => done({ v: next.value.slice(1494, 1512), top, now: next.scrollTop, at, atNow: next.selectionStart, h: next.clientHeight }), 50); }, 50))) as any;
      check(`${tag}: typing during a live update: the letters stay together, the cursor and the scroll place where they were`, live.top > 0 && mid.focused && mid.at === 1503 && Math.abs(mid.now - mid.top) <= 1 && after.v.includes('abcdef') && after.atNow === 1506 && after.at === 1506 && Math.abs(after.now - after.top) <= 1 && after.top > 0, JSON.stringify([live, mid, after]));

      if (SHOTS && grows === 'css') { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `text-field-${screen.id}-${scheme}-fields.png`), fullPage: true }); }
      // a reload: the page made again from what was saved
      const saved = stepNow.v as string;
      await page.reload();
      await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${base}</style><style>${lookCss(look)}</style><style>${sheet}</style></head><body><div id="root" class="fx-frame"><div class="fx-page"><div class="fx-page__body"><div class="fx-card"><div class="fx-card__body fx-pageform" id="stage"></div></div></div></div></div></body></html>`);
      await page.addScriptTag({ content: harness.replace('__SIZES__', grows === 'counted' ? 'CSS.supports = () => false;' : '') });
      const back = await page.evaluate(({ saved, NAME_300, LINK }: { saved: string; NAME_300: string; LINK: string }) => {
        const T = (window as any).T;
        const stage = document.getElementById('stage')!;
        const step = T.deskField({ kind: 'area', value: saved, address: 'a/setting:step' });
        const one = T.deskField({ kind: 'area', value: 'one' });
        const log = `GET ${LINK}\n${'12:00:01 build step s-13763e39 wrote framework/core/text-field.ts and apps/devconsole/desk/text-field.mjs; '.repeat(4)}\n\tindented\n`;
        const code = T.deskCode(log, { label: 'Log', address: 'a/code:log' });
        const whole = T.deskName(NAME_300, { tag: 'p' });
        const compact = T.deskName(NAME_300, { tag: 'p', compact: true });
        const path = T.deskName(`/root/axf-builds/pv1/worktrees/${'p-e33c2e88-step-s-13763e39/'.repeat(8)}text-field.mjs`, { tag: 'p' });
        const row = T.el('button', 'fx-btn', { type: 'button' }, T.deskName(NAME_300, { compact: true }));
        const chipBox = T.el('div', 'fx-row', {});
        const chip = T.deskShort(T.el('span', 'fx-chip', {}, NAME_300), NAME_300);
        chipBox.append(chip);
        stage.append(step, one, code, whole, compact, path, row, chipBox);
        return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => {
          const pre = code.querySelector('pre')!; const sw = code.querySelector('input')! as HTMLInputElement;
          const lhOf = (n: Element) => parseFloat(getComputedStyle(n).lineHeight) || parseFloat(getComputedStyle(n).fontSize) * 1.5;
          const on = { sw: pre.scrollWidth, cw: pre.clientWidth, page: document.documentElement.scrollWidth <= innerWidth, switchH: sw.closest('label')!.getBoundingClientRect().height };
          sw.click();
          const off = { sw: pre.scrollWidth, cw: pre.clientWidth, page: document.documentElement.scrollWidth <= innerWidth, wrap: code.getAttribute('data-wrap') };
          const cut = { h: compact.getBoundingClientRect().height, lh: lhOf(compact), mark: compact.hasAttribute('data-cut'), role: compact.getAttribute('role'), tab: compact.getAttribute('tabindex') };
          compact.click();
          requestAnimationFrame(() => requestAnimationFrame(() => done({
            v: step.value, h: step.getBoundingClientRect().height, fits: step.scrollHeight <= step.clientHeight + 1, oneH: one.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(step).lineHeight),
            on, off, cut,
            open: { h: compact.getBoundingClientRect().height, expanded: compact.getAttribute('aria-expanded'), whole: compact.scrollHeight <= compact.clientHeight + 1 },
            whole: { h: whole.getBoundingClientRect().height, lh: lhOf(whole), sw: whole.scrollWidth, cw: whole.clientWidth, over: getComputedStyle(whole).textOverflow },
            path: { sw: path.scrollWidth, cw: path.clientWidth },
            inRow: { mark: row.firstElementChild!.hasAttribute('data-cut') },
            chip: { h: chip.getBoundingClientRect().height, lh: lhOf(chip), title: chip.getAttribute('title'), over: getComputedStyle(chip).textOverflow, cutOff: chip.scrollWidth > chip.clientWidth },
            page: document.documentElement.scrollWidth <= innerWidth,
          })));
        }, 60))));
      }, { saved, NAME_300, LINK }) as any;
      check(`${tag}: line breaks are still there after a reload, and shown`, back.v === saved && back.h >= back.oneH + back.lh && back.h >= 4 * back.lh && back.fits, JSON.stringify([back.v, back.h, back.oneH, back.lh]));
      check(`${tag}: code and logs wrap`, back.on.sw <= back.on.cw && back.on.page, JSON.stringify(back.on));
      check(`${tag}: the Wrap switch shows the lines whole, scrolled inside the block and never the page`, back.off.wrap === 'off' && back.off.sw > back.off.cw && back.off.page, JSON.stringify(back.off));
      if (screen.touch) check(`${tag}: the Wrap switch has 44 px for a finger`, back.on.switchH >= 44, String(back.on.switchH));
      check(`${tag}: a read-only name is shown whole, wrapped, not cut off with dots`, back.whole.h >= back.whole.lh * 2 && back.whole.sw <= back.whole.cw && back.whole.over === 'clip' && back.path.sw <= back.path.cw && back.page, JSON.stringify([back.whole, back.path]));
      if (screen.touch) {
        check(`${tag}: in a compact list a name stops after three lines and says it can be opened`, Math.abs(back.cut.h - 3 * back.cut.lh) <= 2 && back.cut.mark && back.cut.role === 'button' && back.cut.tab === '0', JSON.stringify(back.cut));
        check(`${tag}: a tap opens it whole`, back.open.h > back.cut.h + back.cut.lh && back.open.expanded === 'true' && back.open.whole, JSON.stringify(back.open));
        check(`${tag}: in a row that is pressed itself the name takes no press of its own`, back.inRow.mark === false);
      }
      check(`${tag}: a chip may still shorten to one line, with its whole name as its tip`, back.chip.over === 'ellipsis' && (back.chip.cutOff || !screen.touch) && back.chip.title === NAME_300 && back.chip.h <= back.chip.lh * 2, JSON.stringify(back.chip));
      if (screen.touch && grows === 'css') {
        // a finger held on the shortened chip says the whole name
        const at = await page.evaluate(() => { const r = document.querySelector('[data-axf-whole]')!.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; });
        await page.evaluate(({ x, y }: { x: number; y: number }) => { document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: x, clientY: y, isPrimary: true })); }, at);
        await page.waitForTimeout(750);
        const heard = await page.evaluate(() => (window as any).said);
        check(`${tag}: a finger held on a shortened name says the whole of it`, heard.length === 1 && heard[0] === NAME_300, JSON.stringify(heard).slice(0, 200));
      }
      check(`${tag}: the page threw nothing`, errors.length === 0, errors.join('; '));
      if (SHOTS && grows === 'css') { mkdirSync(SHOTS, { recursive: true }); await page.evaluate(() => { const c = document.querySelector('p[data-open]'); c?.removeAttribute('data-open'); }); await page.screenshot({ path: join(SHOTS, `text-field-${screen.id}-${scheme}.png`), fullPage: true }); }
      await ctx.close();
    }
  } finally { await b.close(); }
}

browser().then(() => {
  if (failed) { console.error(`\n✗ ${TEXT_FIELD}: ${failed} failed, ${passed} passed`); process.exit(1); }
  console.log(`✓ ${TEXT_FIELD}: ${passed} checks`);
}, (e) => { console.error(e); process.exit(1); });
