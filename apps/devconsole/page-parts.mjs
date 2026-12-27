/**
 * amberx-page-parts@1: the page's script and the desktop's layout are each kept as parts, a file of its own per job
 * (`desk/<name>.mjs`, `desk/<name>.css`), and served whole.
 *
 * `main.mjs` and `desktop.css` are the short files that start them. A line of theirs that reads
 *
 *   //@part desk/dock.mjs            (in the script)
 *   the same in a one-line comment   (in the layout: slash, star, `@part desk/dock.css`, star, slash)
 *
 * is where that part goes: the host reads the part and puts its text in place of the line, once, when it starts
 * (`server/files.ts`), and serves the result as `/main.mjs` and `/desktop.css`. The browser asks for the same two
 * files as before and gets one script and one stylesheet: no new path, no extra request. A line that starts `//@`
 * (in the layout: a one-line comment that starts with `@`) and is not a part line is a note for whoever reads the source and is left out.
 *
 * The parts of the script are not modules of their own: put together they are one module, in the order the start
 * file names them, so they share its names exactly as they did when they were one file. A part therefore imports
 * nothing and names no part itself. What is in each part: `desk/README.md`.
 *
 * Nothing here opens a file: the caller hands in how a part is read, so the host (`server/files.ts`) and the tests
 * use the same joining.
 */

export const PAGE_PARTS = 'amberx-page-parts@1';

/** The folder the parts are in, beside the start files. */
export const PARTS_DIR = 'desk';

/** A part's path as a start file may name it: one file of the parts folder, small letters, digits and dashes. */
const PART_PATH = /^desk\/[a-z0-9]+(?:-[a-z0-9]+)*\.(?:mjs|css)$/;

/** A whole line that is the joiner's: `//@…` in a script, a one-line comment that starts with `@` in a stylesheet. */
const LINE = /^(?:\/\/@([^\n]*)|\/\*@([^\n]*?)\*\/)[ \t]*\n/gm;

const partOf = (rest) => /^part\s+(\S+)\s*$/.exec(rest)?.[1] ?? null;

/** The parts a start file names, in order. */
export function partsOf(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(LINE)) { const p = partOf(m[1] ?? m[2] ?? ''); if (p) out.push(p); }
  return out;
}

/**
 * What is wrong with a start file and its parts, in plain words; none is an empty list. `read(path)` answers a part's
 * text (or throws / answers nothing when there is no such file); `files` is every file of the parts folder with the
 * start file's kind (`desk/<name>.mjs` for a script), when the caller can list them: a part nobody names is said.
 */
export function partProblems(text, read, files = null) {
  const out = [];
  const named = partsOf(text);
  const kind = named[0]?.split('.').pop();
  const seen = new Set();
  for (const p of named) {
    if (!PART_PATH.test(p)) { out.push(`${p} is not a part's path: a part is one file of ${PARTS_DIR}/ (small letters, digits and dashes, .mjs or .css)`); continue; }
    if (seen.has(p)) out.push(`${p} is named twice: a part goes in once`);
    seen.add(p);
    let part = null;
    try { part = read(p); } catch { part = null; }
    if (typeof part !== 'string') { out.push(`${p} is named and is not there`); continue; }
    if (!part.endsWith('\n')) out.push(`${p} does not end with a new line: the next part would start on its last line`);
    if (partsOf(part).length) out.push(`${p} names a part itself: only the start file does`);
    if (p.endsWith('.mjs') && /^\s*(?:import\s*[\w{*'"]|export\s)/m.test(part)) out.push(`${p} imports or exports: a part is not a module of its own; the start file imports for all of them`);
  }
  for (const f of files ?? []) if (f.endsWith(`.${kind}`) && !seen.has(f)) out.push(`${f} is in ${PARTS_DIR}/ and the start file does not name it: it would not be served`);
  return out;
}

/**
 * A start file with every part in place of its line, and the joiner's notes left out: what is served. A part that
 * is not there, or a path that is not a part's, throws: a page with a piece missing is never served.
 */
export function joinParts(text, read) {
  return String(text ?? '').replace(LINE, (line, js, css) => {
    const p = partOf(js ?? css ?? '');
    if (!p) return '';
    if (!PART_PATH.test(p)) throw new Error(`${PAGE_PARTS}: ${p} is not a part's path`);
    const part = read(p);
    if (typeof part !== 'string') throw new Error(`${PAGE_PARTS}: the part ${p} is not there`);
    return part.endsWith('\n') ? part : `${part}\n`;
  });
}
