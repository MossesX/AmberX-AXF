/**
 * text-field@1: the one text field every page uses, and the rules for text that is only read.
 *
 * A one-line `<input>` never wraps: a long name runs off its side. So a field is one of three kinds, and what it is
 * drawn as follows from the kind alone:
 *
 *   value   one value (a name, a title, a link, a path). It wraps on the screen and grows with what is in it, and it
 *           stays one value: Enter saves or sends, and a line break can never get into it (a pasted one is a space).
 *   lines   text that can be more than one line (a step's text, notes, a description, a rule, a reason, a message, a
 *           prompt). Enter makes a new line, line breaks are kept, and the box grows with the text.
 *   line    what wrapping does nothing for (a search box, a number, a date, a time, a password): one line, as before.
 *
 * A `value` or `lines` field starts one line high and grows to `TEXT_FIELD_MAX_LINES`, then scrolls inside.
 *
 * Everything here is pure (no page, no clock, nothing kept), so it is tested without a browser
 * (`text-field.test.ts`). The desktop's piece that draws the field (`apps/devconsole/desk/text-field.mjs`) is a part
 * of the page's script and can import nothing, so it carries these same rules in plain script; the test runs both
 * over the same cases and fails when they differ.
 */

export const TEXT_FIELD = 'text-field@1';

/** How many lines a field grows to before it scrolls inside. */
export const TEXT_FIELD_MAX_LINES = 8;

/** How many lines a name may take in a compact list before it stops (it opens whole on a tap). */
export const READ_NAME_LINES = 3;

export type TextFieldKind = 'value' | 'lines' | 'line';

/** What stays one line: wrapping does nothing for these. */
export const ONE_LINE_KINDS: readonly string[] = Object.freeze(['search', 'number', 'date', 'time', 'datetime', 'datetime-local', 'month', 'week', 'password', 'color', 'range']);

/** What is more than one line by its nature: the box is a real multi-line one. */
export const LINES_KINDS: readonly string[] = Object.freeze(['lines', 'area', 'textarea', 'multiline', 'text-long', 'step', 'steps', 'note', 'notes', 'description', 'rule', 'rules', 'reason', 'message', 'prompt', 'body', 'comment', 'code', 'log']);

export interface TextFieldAsk {
  /** a field's kind as a page or a settings list names it (`text`, `area`, `number`, `search`, …) */
  kind?: string | null;
  /** an `<input>`'s type, where that is what is known */
  type?: string | null;
  /** said outright: this text can be more than one line */
  multiline?: boolean | null;
}

/**
 * The kind of field something is drawn as. A plain name (`'text'`, `'area'`, `'search'`) or what is known about it.
 * What is not known to be one line or many is one value: it wraps and stays one value.
 */
export function textFieldKind(ask: string | TextFieldAsk | null | undefined): TextFieldKind {
  const a: TextFieldAsk = typeof ask === 'string' ? { kind: ask } : ask ?? {};
  const names = [a.kind, a.type].map((n) => String(n ?? '').trim().toLowerCase()).filter(Boolean);
  if (names.some((n) => ONE_LINE_KINDS.includes(n))) return 'line';
  if (a.multiline === true) return 'lines';
  if (a.multiline === false) return 'value';
  if (names.some((n) => LINES_KINDS.includes(n))) return 'lines';
  return 'value';
}

/** A run of line breaks, with the blanks around it. */
const BREAKS = /[ \t]*(?:\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029])+[ \t]*/g;

/**
 * Text as a field of this kind holds it. One value: every run of line breaks is one space (so two pasted lines are
 * two words, never one). Lines: the breaks are kept, each as one `\n`. Nothing is trimmed: the ends are the typist's
 * until the value is read. `max` cuts it to that many characters.
 */
export function cleanText(kind: TextFieldKind, text: unknown, max?: number | null): string {
  let t = text === null || text === undefined ? '' : String(text);
  if (kind === 'lines') t = t.replace(/\r\n?/g, '\n');
  else t = t.replace(BREAKS, ' ');
  if (typeof max === 'number' && max > 0 && t.length > max) t = t.slice(0, max);
  return t;
}

export interface TextPlace { start: number; end: number }
export interface SettledText extends TextPlace { value: string; changed: boolean }

/**
 * What a field holds after something was typed, pasted or dropped into it, and where the cursor is then: the text
 * cleaned for its kind, and the cursor moved by exactly what was taken out before it, so it stays on the letter it
 * was on.
 */
export function settleText(kind: TextFieldKind, text: unknown, place: TextPlace, max?: number | null): SettledText {
  const raw = text === null || text === undefined ? '' : String(text);
  const value = cleanText(kind, raw, max);
  const at = (n: number) => Math.min(value.length, cleanText(kind, raw.slice(0, Math.max(0, Math.min(raw.length, n)))).length);
  return { value, start: at(place.start), end: at(place.end), changed: value !== raw };
}

export interface TextKey { key: string; shift?: boolean; ctrl?: boolean; meta?: boolean; alt?: boolean; composing?: boolean }
/** What a key does in a field: `send` (save or send, as its page does), `line` (a new line) or `pass` (the key's own). */
export type TextKeyAnswer = 'send' | 'line' | 'pass';

/**
 * Enter in a field. One value or one line: it saves or sends and never makes a line break. Lines: it makes a new line,
 * and with Ctrl or the command key it sends. While a word is being put together (an input method), Enter is the
 * input method's own.
 */
export function textKeyAnswer(kind: TextFieldKind, k: TextKey): TextKeyAnswer {
  if (k.key !== 'Enter' || k.composing) return 'pass';
  if (kind === 'lines') return k.ctrl || k.meta ? 'send' : 'line';
  return 'send';
}

/** How high a field is for text that takes `lines` lines on the screen: at least one, at most `max`, and whether it scrolls inside. */
export function linesShown(lines: number, max: number = TEXT_FIELD_MAX_LINES): { rows: number; scrolls: boolean } {
  const top = Math.max(1, Math.floor(Number.isFinite(max) ? max : TEXT_FIELD_MAX_LINES));
  const n = Math.max(1, Math.ceil(Number.isFinite(lines) ? lines : 1));
  return { rows: Math.min(n, top), scrolls: n > top };
}

export interface FieldPlace extends TextPlace { direction?: 'forward' | 'backward' | 'none'; scrollTop: number }

/**
 * Where the cursor and the scroll were, fitted to the field a redraw made: the same place when the text is the same
 * length, never past its end, never a negative scroll.
 */
export function fitPlace(place: FieldPlace, length: number): FieldPlace {
  const len = Math.max(0, Math.floor(length));
  const clamp = (n: number) => Math.max(0, Math.min(len, Math.floor(Number.isFinite(n) ? n : 0)));
  const start = clamp(place.start);
  return { start, end: Math.max(start, clamp(place.end)), direction: place.direction ?? 'none', scrollTop: Math.max(0, Number.isFinite(place.scrollTop) ? place.scrollTop : 0) };
}

/** Code and logs wrap unless their Wrap switch was turned off. */
export const wrapWanted = (saved: unknown): boolean => saved !== false && saved !== 'off';

/** The lines a name that is only read may take: all of them, or `READ_NAME_LINES` in a compact list. */
export const readNameLines = (o: { compact?: boolean } = {}): number | null => (o.compact ? READ_NAME_LINES : null);

/**
 * The text fields a piece of page script or markup draws by itself instead of through the shared one: an `<input>`
 * that holds text and is not one of the one-line kinds (a search box is one by its type or its `searchbox` role), or
 * a `<textarea>`. Each is named with its line. A file that
 * is the shared field itself is not asked. None is an empty list.
 */
export function ownTextFields(source: string): Array<{ line: number; what: string }> {
  const out: Array<{ line: number; what: string }> = [];
  const lines = String(source ?? '').split('\n');
  const oneLine = (rest: string) => {
    const type = /\btype\s*(?::|=(?!=))\s*(?:[^,}>]*?\?\s*)?['"]([a-z-]+)['"]/i.exec(rest)?.[1]?.toLowerCase();
    // a conditional type (`number` or `text`) still draws a one-line text field for the other answer
    const other = /\btype\s*(?::|=(?!=))\s*[^,}>]*?\?\s*['"][a-z-]+['"]\s*:\s*['"]([a-z-]+)['"]/i.exec(rest)?.[1]?.toLowerCase();
    const holdsText = (t: string | undefined) => t === undefined || t === 'text' || t === 'url' || t === 'email' || t === 'tel';
    if (other !== undefined) return !(holdsText(type) || holdsText(other));
    return !holdsText(type);
  };
  lines.forEach((text, i) => {
    if (/^\s*(?:\/\/|\*|\/\*)/.test(text)) return;
    for (const m of text.matchAll(/(?:el\(\s*|createElement\(\s*)['"](input|textarea)['"]([^\n]*)|<(input|textarea)\b([^>\n]*)/g)) {
      const tag = (m[1] ?? m[3] ?? '').toLowerCase();
      // (what is made may go on over the next lines: its type is looked for there too)
      const rest = `${m[2] ?? m[4] ?? ''}${/[{(,]\s*$/.test(text) ? ` ${lines.slice(i + 1, i + 4).join(' ')}` : ''}`;
      if (tag === 'textarea') { out.push({ line: i + 1, what: 'a text box of its own (textarea): use the shared text field' }); continue; }
      if (/\btype\s*(?::|=(?!=))\s*['"](?:checkbox|radio|file|hidden|button|submit|image|reset)['"]/i.test(rest)) continue;
      // a search box stays one line whatever its type says (the toolbar's is a text input with the search role)
      if (/\brole\s*(?::|=)\s*['"]searchbox['"]/i.test(rest)) continue;
      if (!oneLine(rest)) out.push({ line: i + 1, what: 'a one-line text field of its own (input): it never wraps; use the shared text field' });
    }
  });
  return out;
}
