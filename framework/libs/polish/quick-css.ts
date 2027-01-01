/**
 * lib-polish: the pieces' stylesheet, written so a browser finds its rules fast.
 *
 * A browser sorts a stylesheet's rules by the last part of each selector (a class, an attribute, a tag), so that an
 * element is only tried against the rules that could be about it. A rule whose last part is a choice,
 * `:is(.axf-depth-card, [data-fx-depth='card'])`, cannot be sorted that way: it is tried against every element of
 * the page at every draw. The pieces write many of their rules like that (a class, or the attribute that does the
 * same), and a page that draws a long list again pays for it on every draw.
 *
 * `quickCss(css)` gives the same rules with each such choice written out, one selector per part:
 *
 *   :is(.a, [b]) { … }                →  .a, [b] { … }
 *   x :is(.a, [b]):hover::after { … } →  x .a:hover::after, x [b]:hover::after { … }
 *   :is(.a:focus-visible, [b]) { … }  →  .a:focus-visible, [b][b] { … }   (the lighter part says itself again, so
 *                                                                         both weigh what the choice weighed)
 *   :where(:is(.a, [b])) { … }        →  @layer axf-polish-quiet { .a, [b] { … } }
 *
 * The last line: a rule written `:where(…)` weighs nothing, so that anything else about the element wins; a browser
 * cannot sort it either. It goes in a layer of its own as the plain selector: a layer loses to every rule outside
 * it (the page's own and the other pieces'), exactly as a rule that weighs nothing does, and the rules inside it keep
 * their order. (No piece uses `!important`, which is the one thing a layer turns around.)
 *
 * Nothing else changes: the declarations, the order of the rules, what each rule matches and how strongly. Rules
 * inside `@media` and `@supports` are done too; `@keyframes` are left alone.
 *
 *   sheet.replaceSync(quickCss(polishCss()));
 *
 * Kotlin twin deferred (Android on hold, framework/spec/PORTING.md).
 */

/** Go through a text outside quotes: `on(ch, i, depth)` for every character, with how deep in brackets it is. */
function walk(text: string, on: (ch: string, i: number, depth: number) => boolean | void, from = 0): void {
  let depth = 0;
  let quote = '';
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (on(ch, i, depth) === true) return;
  }
}

/** Split at the commas that are not inside brackets. */
function parts(list: string): string[] {
  const out: string[] = [];
  let start = 0;
  walk(list, (ch, i, depth) => { if (ch === ',' && depth === 0) { out.push(list.slice(start, i).trim()); start = i + 1; } });
  const last = list.slice(start).trim();
  if (last) out.push(last);
  return out;
}

/** Where the last part of a selector starts (after its last space, `>`, `+` or `~` outside brackets). */
function lastPartAt(sel: string): number {
  let at = 0;
  walk(sel, (ch, i, depth) => { if (depth === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) at = i + 1; });
  return at;
}

/** The index of the `)` that closes the `(` at `open`, or -1. */
function closeOf(text: string, open: number): number {
  let close = -1;
  let round = 0;
  walk(text, (ch, i) => { if (ch === '(') round += 1; if (ch === ')') { round -= 1; if (round === 0) { close = i; return true; } } return false; }, open);
  return close;
}

/** How strongly a selector weighs, near enough to tell the parts of a choice apart: ids, classes and their like, tags. */
export function weightOf(sel: string): [number, number, number] {
  let s = sel;
  const w: [number, number, number] = [0, 0, 0];
  // what is inside :where() weighs nothing; :is() and :not() weigh as their heaviest part
  for (;;) {
    const m = /:(where|is|not|has)\(/.exec(s);
    if (!m) break;
    const open = m.index + m[0].length - 1;
    const close = closeOf(s, open);
    if (close < 0) break;
    if (m[1] !== 'where') {
      const inner = parts(s.slice(open + 1, close)).map(weightOf).sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])[0];
      if (inner) { w[0] += inner[0]; w[1] += inner[1]; w[2] += inner[2]; }
    }
    s = s.slice(0, m.index) + s.slice(close + 1);
  }
  w[0] += (s.match(/#[\w-]+/g) ?? []).length;
  const noAttr = s.replace(/\[[^\]]*\]/g, () => { w[1] += 1; return ''; });
  w[1] += (noAttr.match(/\.[\w-]+/g) ?? []).length;
  const noElements = noAttr.replace(/::[\w-]+/g, () => { w[2] += 1; return ''; });
  w[1] += (noElements.match(/:[\w-]+/g) ?? []).length;
  w[2] += (noElements.replace(/[.#:][\w-]+/g, ' ').match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length;
  return w;
}

/**
 * The parts of a choice, each made to weigh what the heaviest of them weighs (inside `:is()` they all did): a lighter
 * part says its own class or attribute again, which matches the very same elements and adds the weight it lacks.
 * Null when that cannot be done (they differ by an id or a tag, or a lighter part has no class or attribute to repeat).
 */
function evened(list: string[]): string[] | null {
  const w = list.map(weightOf);
  const most = Math.max(...w.map((x) => x[1]));
  if (!w.every((x) => x[0] === w[0]![0] && x[2] === w[0]![2])) return null;
  const out: string[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const lacks = most - w[i]![1];
    if (!lacks) { out.push(list[i]!); continue; }
    const attr = /\[([\w-]+)/.exec(list[i]!);
    const again = /\.[\w-]+/.exec(list[i]!)?.[0] ?? (attr ? `[${attr[1]}]` : '');
    if (!again) return null;
    out.push(`${list[i]}${again.repeat(lacks)}`);
  }
  return out;
}

/** One selector, with a choice at the start of its last part written out (as many selectors as the choice has parts). */
export function quickSelector(sel: string): string[] {
  const at = lastPartAt(sel);
  const before = sel.slice(0, at);
  const last = sel.slice(at);
  const wrapped = last.startsWith(':where(:is(');
  if (!wrapped && !last.startsWith(':is(')) return [sel];
  const open = wrapped ? ':where(:is'.length : ':is'.length;
  const close = closeOf(last, open);
  if (close < 0) return [sel];
  // `:where(:is(a, b))` has to end right there: `:where(:is(a, b) c)` is another thing
  if (wrapped && last[close + 1] !== ')') return [sel];
  const said = parts(last.slice(open + 1, close));
  const rest = last.slice(close + (wrapped ? 2 : 1));
  // (inside `:where()` nothing weighs anything, so its parts are written out as they are)
  const choice = wrapped ? said : evened(said);
  if (!choice || choice.length < 2) return [sel];
  return choice.flatMap((c) => quickSelector(`${before}${wrapped ? `:where(${c})` : c}${rest}`));
}

/** The layer the rules that weigh nothing are put in (see `quickCss`). */
export const QUIET_LAYER = 'axf-polish-quiet';
/** `:where(x)` and nothing else: the `x`, or null. */
function quietOf(sel: string): string | null {
  if (!sel.startsWith(':where(')) return null;
  const close = closeOf(sel, ':where'.length);
  return close === sel.length - 1 ? sel.slice(':where('.length, close) : null;
}

/** The same stylesheet, with every rule a browser can find by a class, an attribute or a tag (see the top of this file). */
export function quickCss(css: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) { out += css.slice(i); break; }
    // the block this brace opens, whole
    let depth = 0;
    let close = -1;
    for (let k = open; k < css.length; k += 1) { if (css[k] === '{') depth += 1; else if (css[k] === '}') { depth -= 1; if (depth === 0) { close = k; break; } } }
    if (close < 0) { out += css.slice(i); break; }
    const head = css.slice(i, open);
    const body = css.slice(open + 1, close);
    const name = head.trim();
    if (name.startsWith('@')) {
      // rules inside a condition are done too; keyframes and anything else with no selectors are left alone
      out += /^@(media|supports|layer|container)\b/.test(name) ? `${head}{${quickCss(body)}}` : css.slice(i, close + 1);
    } else {
      const lead = head.slice(0, head.length - head.trimStart().length);
      const written = parts(name).flatMap(quickSelector);
      const quiet = written.map(quietOf);
      // a rule that is all `:where(x)` goes in the quiet layer as plain `x` (see the top of this file)
      out += quiet.every((q) => q !== null && !q.includes(':where(') && !/^(:is|:not)\(/.test(q))
        ? `${lead}@layer ${QUIET_LAYER} { ${quiet.join(', ')} {${body}} }`
        : `${lead}${written.join(', ')} {${body}}`;
    }
    i = close + 1;
  }
  return out;
}
