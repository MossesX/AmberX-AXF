/**
 * Page engine (page@1): a plugin's or an app's own page, as data.
 *
 * A plugin ships no code that runs in a browser. Its page is a document: the shell asks the plugin for it
 * (`<plugin id>.screen`, with the size of the window it is drawn in) and the port draws it with the framework's
 * controls and the look in force. So one plugin's page works by a tap, by voice, by REST and by MCP alike: every
 * press on it is an action, and an action is one of the shell's registered commands with its arguments.
 *
 * What a page is made of (`PAGE_BLOCKS`):
 *
 *   nav       the page's own navigation, laid out as a bar with drop-down submenus (never a row of tabs)
 *   head      a title, a line under it, and the presses that go with the whole page
 *   note      something the person has to know (what is paused, who drives), with its presses
 *   toolbar   groups of presses; a press that is on or off; a search; a pick of one
 *   badges    a row of badges, each a word (never a colour alone), what it is doing scrolling across, a status
 *             animation, and the press that opens it
 *   grid      rows in columns: a row opens in place (its own blocks under it), has a menu (only what works on that
 *             row) and can flash once when it was asked for
 *   facts     names and what they say
 *   section   a card with a heading that holds more blocks; it can be folded
 *   form      fields and the presses that send what was typed; a field can also save by itself when it is left
 *   state     nothing here, nothing found, an error, not allowed, loading: what happened, what it means, the way on
 *   text      a paragraph
 *   actions   a row of presses
 *   skins     skin cards in groups: each a small live picture of a desktop drawn from that skin's own tokens (the port
 *             loads `sheet`, the host's stylesheet of every listed skin scoped to its card, and draws the picture with
 *             the framework's classes inside the card), its name, its line, its marks and its presses. `size: large`
 *             is one card's bigger look: windows, a table with its rows, a menu, a dialog, fields and icons, light
 *             and dark side by side
 *
 * and, over the page, one `dialog` (blocks again) at a time.
 *
 * A status animation (`PAGE_ANIMS`) names what is going on, not how it moves: the stylesheet of the port draws each
 * (and stops them all under reduced motion; the word of the status always stays).
 *
 * `pageProblems` says what is wrong with a document, so a port never has to guess: a page that is not a page@1
 * document is refused by the host with those words, in the window, and nothing else breaks. `pageActions` lists every
 * press of a page: a test holds a plugin to "every action is a command" with it.
 *
 * Pure: no DOM, no storage, no clock. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

export const PAGE_CONTRACT = 'page@1';
/** What a screen answer says it is (`kind`), so a port knows how to draw it. */
export const PAGE_KIND = 'page';
/** The command an app or a plugin answers its page with (registered as `<id>.screen`). */
export const PAGE_COMMAND = 'screen';

export const PAGE_BLOCKS = Object.freeze(['nav', 'head', 'note', 'toolbar', 'badges', 'grid', 'facts', 'section', 'form', 'state', 'text', 'actions', 'skins'] as const);
/** The stylesheet a skins block's pictures wear: a path of the host, never another site. */
export const PAGE_SKIN_SHEET_RE = /^skins\.css(?:\?k=[A-Za-z0-9._-]{1,40})?$/;
export type PageBlockKind = (typeof PAGE_BLOCKS)[number];
export const PAGE_TONES = Object.freeze(['', 'accent', 'success', 'warning', 'danger', 'muted'] as const);
export type PageTone = (typeof PAGE_TONES)[number];
/** What is going on, for a badge, a chip or a row: the port animates each its own way. */
export const PAGE_ANIMS = Object.freeze(['', 'waiting', 'splitting', 'building', 'ci', 'fixing', 'merging', 'landed', 'running', 'failed'] as const);
export type PageAnim = (typeof PAGE_ANIMS)[number];
export const PAGE_STATES = Object.freeze(['empty', 'error', 'denied', 'away', 'loading'] as const);
export const PAGE_FIELDS = Object.freeze(['text', 'area', 'number', 'select', 'check'] as const);
/** How often a page may ask to be read again by itself, in seconds (a page that shows something moving). */
export const PAGE_REFRESH = Object.freeze({ min: 2, max: 300 });
/** A window narrower than this many CSS pixels is drawn as a phone draws it: fewer columns, everything stacked. */
export const PAGE_NARROW = 720;

/** One press: a registered command and what it is run with. */
export interface PageAction {
  /** unique among the presses of its block */
  id: string;
  label: string;
  /** the full id of a registered command */
  command: string;
  args?: Record<string, unknown>;
  /** console-control@1 address of this very press; none = the command's own */
  address?: string;
  /** what it does, in a sentence (the tooltip, and what a screen reader adds) */
  hint?: string;
  icon?: string;
  /** primary = the one press that matters most here; danger = it destroys; quiet = no chrome */
  tone?: 'primary' | 'danger' | 'quiet';
  /** it is a switch, and this is how it stands */
  on?: boolean;
  /** asked first: the first press says this and arms it, the second sends the command with `confirm: true` */
  confirm?: string;
  /** it cannot be pressed now, and why */
  disabled?: string;
  /** what the shell says back is shown (a change the page alone does not show) */
  say?: boolean;
  /** ids of fields of the form it sits in: what is typed there goes with the command, each under its field's `arg` */
  fields?: string[];
}

export interface PageNavItem {
  id: string;
  label: string;
  icon?: string;
  /** this is where the person is */
  on?: boolean;
  /** a count beside it */
  badge?: number;
  hint?: string;
  /** a press… */
  action?: PageAction;
  /** …or a drop-down of them (one level; `separator` draws a line) */
  items?: Array<PageNavItem | { separator: true }>;
}

export interface PageChip { label: string; tone?: PageTone; anim?: PageAnim }

export interface PageCell {
  text?: string;
  /** a smaller line under it */
  sub?: string;
  chip?: PageChip;
  /** more chips after it */
  chips?: PageChip[];
  mono?: boolean;
  /** done of total, drawn as a bar with its numbers */
  meter?: { value: number; max: number };
}

/** An item of a row's menu: a press, a group of them, or a line. */
export type PageMenuItem = (PageAction & { items?: undefined }) | { id: string; label: string; items: PageMenuItem[] } | { separator: true };

export interface PageColumn {
  id: string;
  label: string;
  /** main = it takes the room that is left (one per grid) */
  size?: 'main' | 'narrow' | 'wide';
  align?: 'end';
  /** a press on the heading sorts by it */
  sort?: PageAction;
  sorted?: 'asc' | 'desc';
}

export interface PageRow {
  id: string;
  /** one cell per column, in order */
  cells: PageCell[];
  /** a press on the row (open it) */
  action?: PageAction;
  /** what works on this row and nothing else */
  menu?: PageMenuItem[];
  /** it is opened: these blocks are drawn under it */
  open?: boolean;
  detail?: PageBlock[];
  /** it was just asked for: it is scrolled into view, takes the keyboard and flashes once */
  flash?: boolean;
  selected?: boolean;
  anim?: PageAnim;
}

export interface PageField {
  id: string;
  kind: (typeof PAGE_FIELDS)[number];
  label: string;
  /** the argument the value is sent under; none = the field's id */
  arg?: string;
  value?: string | number | boolean;
  placeholder?: string;
  hint?: string;
  options?: Array<{ id: string; label: string }>;
  rows?: number;
  max?: number;
  required?: boolean;
  /** it takes the whole width of its form */
  wide?: boolean;
  /** saved by itself when the field is left (or Enter): this command, with the value under `arg` */
  save?: PageAction;
  disabled?: string;
}

export type PageToolbarItem =
  | (PageAction & { kind?: undefined })
  | { kind: 'search'; id: string; label: string; placeholder?: string; value: string; arg?: string; action: PageAction }
  | { kind: 'select'; id: string; label: string; value: string; arg?: string; options: Array<{ id: string; label: string }>; action: PageAction }
  | { kind: 'text'; id: string; text: string };

export interface PageBadge {
  id: string;
  /** its name ("Slot 3") */
  label: string;
  /** what it says ("free", "s2/8 · Build Studio's screen") */
  text: string;
  /** the same in full, scrolled across the badge when it does not fit */
  ticker?: string;
  tone?: PageTone;
  anim?: PageAnim;
  action?: PageAction;
}

/** One skin card of a `skins` block. */
export interface PageSkinCard {
  /** the skin's id: the picture wears its tokens (`[data-axf-skin-card="<id>"][data-axf-skin-side="<side>"]`) */
  id: string;
  name: string;
  /** its line, under the name */
  line?: string;
  /** the side the picture is drawn in; `system` follows the device */
  side: 'light' | 'dark' | 'system';
  /** what it is (In use, Favorite, Trying on…): a word each, never a colour alone */
  chips?: PageChip[];
  /** it is the one in use */
  on?: boolean;
  /** a press on the card (its bigger look) */
  action?: PageAction;
  /** the presses under it */
  actions?: PageAction[];
  /** what works on this card and nothing else (right-click, a held finger) */
  menu?: PageMenuItem[];
}

export type PageBlock =
  | { kind: 'nav'; id: string; label: string; items: PageNavItem[] }
  | { kind: 'head'; id?: string; title: string; eyebrow?: string; text?: string; actions?: PageAction[] }
  | { kind: 'note'; id?: string; tone?: PageTone; title?: string; text: string; actions?: PageAction[] }
  | { kind: 'toolbar'; id: string; label: string; groups: Array<{ label: string; /** a word shown in front of the group's presses */ caption?: string; items: PageToolbarItem[] }> }
  | { kind: 'badges'; id: string; label: string; items: PageBadge[] }
  | { kind: 'grid'; id: string; label: string; columns: PageColumn[]; rows: PageRow[]; empty?: PageStateBlock; more?: PageAction; count?: string }
  | { kind: 'facts'; id?: string; items: Array<{ label: string; value: string; chip?: PageChip }> }
  | { kind: 'section'; id: string; title: string; text?: string; actions?: PageAction[]; blocks: PageBlock[]; fold?: PageAction; folded?: boolean; badge?: number }
  | { kind: 'form'; id: string; label: string; /** one line: the fields side by side, the presses at its end */ inline?: boolean; fields: PageField[]; actions?: PageAction[] }
  | PageStateBlock
  | { kind: 'text'; id?: string; text: string; tone?: PageTone; mono?: boolean }
  | { kind: 'actions'; id?: string; items: PageAction[]; align?: 'end' }
  | { kind: 'skins'; id: string; label: string; sheet: string; size?: 'small' | 'large'; groups: Array<{ id: string; label: string; hint?: string; cards: PageSkinCard[] }>; empty?: PageStateBlock };

export interface PageStateBlock { kind: 'state'; id?: string; state: (typeof PAGE_STATES)[number]; title: string; text: string; actions?: PageAction[]; detail?: string }

export interface PageDialog {
  id: string;
  title: string;
  text?: string;
  /** small = a little pop-up for one question; wide = room for a grid */
  size?: 'small' | 'wide';
  blocks: PageBlock[];
  actions?: PageAction[];
  /** the press that closes it (its ✕, Escape, a press beside it) */
  close: PageAction;
}

export interface PageDoc {
  /** `page@1` as the plugin makes it; an answer that came through the shell carries the shell's frame here instead, so a port goes by `kind` */
  $axf?: string;
  kind: typeof PAGE_KIND;
  /** the id of the app or plugin whose page it is */
  screen: string;
  title: string;
  /** console-control@1 address of the page */
  address: string;
  /** the asset this page is in the asset map (`page:<id>`), stamped on what is drawn */
  asset?: string;
  /** drawn as a phone draws it */
  narrow?: boolean;
  /** read again by itself this often, in seconds, while it is on screen */
  refresh?: number;
  blocks: PageBlock[];
  dialog?: PageDialog | null;
  /** what the page says, read out */
  said?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown, max = 4000): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const COMMAND_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

/** The address of a piece of a page: `<page address>/<kind>:<id>`. An id is made safe for an address. */
export const pageAddress = (base: string, kind: 'button' | 'row' | 'grid' | 'toolbar' | 'setting' | 'tab' | 'step' | 'function', id: string): string =>
  `${base}/${kind}:${String(id).replace(/[^A-Za-z0-9._=-]+/g, '-').replace(/^-+|-+$/g, '') || 'x'}`;

/** Whether a width (CSS pixels) is drawn as a phone draws it. */
export const pageNarrow = (width: unknown): boolean => typeof width === 'number' && Number.isFinite(width) && width > 0 && width < PAGE_NARROW;

/** A refresh a page asked for, kept inside what a port allows; none asked = none. */
export function pageRefresh(seconds: unknown): number | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.min(PAGE_REFRESH.max, Math.max(PAGE_REFRESH.min, Math.round(seconds)));
}

function actionProblems(a: unknown, where: string, out: string[]): void {
  if (!isObj(a)) { out.push(`${where}: a press is an object with an id, a label and a command`); return; }
  if (typeof a.id !== 'string' || !ID_RE.test(a.id)) out.push(`${where}: a press needs an id`);
  if (!isText(a.label, 200)) out.push(`${where}: press "${String(a.id ?? '')}" needs a label`);
  if (typeof a.command !== 'string' || !COMMAND_RE.test(a.command) || !a.command.includes('.')) out.push(`${where}: press "${String(a.id ?? '')}" needs the full id of a registered command`);
  if (a.args !== undefined && !isObj(a.args)) out.push(`${where}: press "${String(a.id ?? '')}": args is an object`);
  if (a.tone !== undefined && !['primary', 'danger', 'quiet'].includes(a.tone as string)) out.push(`${where}: press "${String(a.id ?? '')}": tone is primary, danger or quiet`);
  for (const k of ['hint', 'confirm', 'disabled', 'address', 'icon'] as const) if (a[k] !== undefined && typeof a[k] !== 'string') out.push(`${where}: press "${String(a.id ?? '')}": ${k} is text`);
  if (a.fields !== undefined && (!Array.isArray(a.fields) || a.fields.some((f) => typeof f !== 'string'))) out.push(`${where}: press "${String(a.id ?? '')}": fields is a list of field ids`);
}

function chipProblems(c: unknown, where: string, out: string[]): void {
  if (!isObj(c) || !isText(c.label, 120)) { out.push(`${where}: a chip says a word (its label), never a colour alone`); return; }
  if (c.tone !== undefined && !(PAGE_TONES as readonly unknown[]).includes(c.tone)) out.push(`${where}: chip tone is one of ${PAGE_TONES.filter(Boolean).join(', ')}`);
  if (c.anim !== undefined && !(PAGE_ANIMS as readonly unknown[]).includes(c.anim)) out.push(`${where}: chip anim is one of ${PAGE_ANIMS.filter(Boolean).join(', ')}`);
}

function menuProblems(items: unknown, where: string, out: string[], depth = 0): void {
  if (!Array.isArray(items)) { out.push(`${where}: a menu is a list`); return; }
  for (const it of items) {
    if (isObj(it) && it.separator === true) continue;
    if (isObj(it) && Array.isArray(it.items)) {
      if (typeof it.id !== 'string' || !ID_RE.test(it.id) || !isText(it.label, 200)) out.push(`${where}: a submenu needs an id and a label`);
      if (depth >= 1) out.push(`${where}: a submenu holds presses, not another submenu`);
      else menuProblems(it.items, `${where} > ${String(it.label ?? '')}`, out, depth + 1);
      continue;
    }
    actionProblems(it, where, out);
  }
}

function blocksProblems(blocks: unknown, where: string, out: string[], depth: number): void {
  if (!Array.isArray(blocks)) { out.push(`${where}: blocks is a list`); return; }
  if (depth > 4) { out.push(`${where}: blocks are nested too deep`); return; }
  blocks.forEach((b, i) => {
    const at = `${where}[${i}]`;
    if (!isObj(b) || !(PAGE_BLOCKS as readonly unknown[]).includes(b.kind)) { out.push(`${at}: a block's kind is one of ${PAGE_BLOCKS.join(', ')}`); return; }
    const here = `${at} ${b.kind}`;
    const needsId = ['nav', 'toolbar', 'badges', 'grid', 'section', 'form', 'skins'].includes(b.kind as string);
    if (needsId && (typeof b.id !== 'string' || !ID_RE.test(b.id))) out.push(`${here}: needs an id`);
    if (['nav', 'toolbar', 'badges', 'grid', 'form', 'skins'].includes(b.kind as string) && !isText(b.label, 200)) out.push(`${here}: needs a label (what a screen reader calls it)`);
    for (const a of Array.isArray(b.actions) ? b.actions : []) actionProblems(a, here, out);
    switch (b.kind) {
      case 'nav':
        if (!Array.isArray(b.items) || !b.items.length) { out.push(`${here}: items is a list of entries`); break; }
        for (const it of b.items) {
          if (!isObj(it) || typeof it.id !== 'string' || !ID_RE.test(it.id) || !isText(it.label, 120)) { out.push(`${here}: an entry needs an id and a label`); continue; }
          if (it.action !== undefined) actionProblems(it.action, here, out);
          if (it.items !== undefined) {
            if (!Array.isArray(it.items)) { out.push(`${here}: "${it.label}": items is a list`); continue; }
            for (const sub of it.items) {
              if (isObj(sub) && sub.separator === true) continue;
              if (!isObj(sub) || typeof sub.id !== 'string' || !isText(sub.label, 120)) { out.push(`${here}: "${it.label}": an entry needs an id and a label`); continue; }
              if (sub.items !== undefined) out.push(`${here}: "${it.label}": a drop-down holds presses, not another drop-down`);
              if (sub.action === undefined) out.push(`${here}: "${it.label}" > "${sub.label}" needs its press`); else actionProblems(sub.action, here, out);
            }
          } else if (it.action === undefined) out.push(`${here}: "${it.label}" needs a press or a drop-down`);
        }
        break;
      case 'head':
        if (!isText(b.title, 300)) out.push(`${here}: needs a title`);
        break;
      case 'note': case 'text':
        if (!isText(b.text, 20_000)) out.push(`${here}: needs its words`);
        if (b.tone !== undefined && !(PAGE_TONES as readonly unknown[]).includes(b.tone)) out.push(`${here}: tone is one of ${PAGE_TONES.filter(Boolean).join(', ')}`);
        break;
      case 'toolbar':
        if (!Array.isArray(b.groups)) { out.push(`${here}: groups is a list`); break; }
        for (const g of b.groups) {
          if (!isObj(g) || !isText(g.label, 120) || !Array.isArray(g.items)) { out.push(`${here}: a group needs a label and its items`); continue; }
          for (const it of g.items) {
            if (isObj(it) && (it.kind === 'search' || it.kind === 'select')) {
              if (typeof it.id !== 'string' || !isText(it.label, 200)) out.push(`${here}: a ${it.kind} needs an id and a label`);
              if (typeof it.value !== 'string') out.push(`${here}: a ${it.kind} needs its value (text)`);
              if (it.kind === 'select' && (!Array.isArray(it.options) || it.options.some((o) => !isObj(o) || typeof o.id !== 'string' || !isText(o.label, 200)))) out.push(`${here}: a select needs its options`);
              actionProblems(it.action, here, out);
            } else if (isObj(it) && it.kind === 'text') {
              if (!isText(it.text, 400)) out.push(`${here}: a text needs its words`);
            } else actionProblems(it, here, out);
          }
        }
        break;
      case 'badges':
        if (!Array.isArray(b.items)) { out.push(`${here}: items is a list of badges`); break; }
        for (const it of b.items) {
          if (!isObj(it) || typeof it.id !== 'string' || !isText(it.label, 120) || !isText(it.text, 400)) { out.push(`${here}: a badge needs an id, a label and what it says`); continue; }
          chipProblems({ label: it.text, tone: it.tone, anim: it.anim }, here, out);
          if (it.action !== undefined) actionProblems(it.action, here, out);
        }
        break;
      case 'grid': {
        const cols = Array.isArray(b.columns) ? b.columns : [];
        if (!cols.length) out.push(`${here}: needs its columns`);
        for (const c of cols) {
          if (!isObj(c) || typeof c.id !== 'string' || !isText(c.label, 120)) { out.push(`${here}: a column needs an id and a label`); continue; }
          if (c.sort !== undefined) actionProblems(c.sort, here, out);
        }
        if (cols.filter((c) => isObj(c) && c.size === 'main').length > 1) out.push(`${here}: one column takes the room that is left, not two`);
        if (!Array.isArray(b.rows)) { out.push(`${here}: rows is a list`); break; }
        const seen = new Set<string>();
        for (const r of b.rows) {
          if (!isObj(r) || typeof r.id !== 'string' || !r.id) { out.push(`${here}: a row needs an id`); continue; }
          if (seen.has(r.id)) out.push(`${here}: row "${r.id}" is there twice`);
          seen.add(r.id);
          if (!Array.isArray(r.cells) || r.cells.length !== cols.length) out.push(`${here}: row "${r.id}" needs one cell per column (${cols.length})`);
          for (const c of Array.isArray(r.cells) ? r.cells : []) {
            if (!isObj(c)) { out.push(`${here}: row "${r.id}": a cell is an object`); continue; }
            if (c.chip !== undefined) chipProblems(c.chip, `${here} row "${r.id}"`, out);
            for (const x of Array.isArray(c.chips) ? c.chips : []) chipProblems(x, `${here} row "${r.id}"`, out);
          }
          if (r.action !== undefined) actionProblems(r.action, `${here} row "${r.id}"`, out);
          if (r.menu !== undefined) menuProblems(r.menu, `${here} row "${r.id}" menu`, out);
          if (r.detail !== undefined) blocksProblems(r.detail, `${here} row "${r.id}"`, out, depth + 1);
          if (r.anim !== undefined && !(PAGE_ANIMS as readonly unknown[]).includes(r.anim)) out.push(`${here}: row "${r.id}": anim is one of ${PAGE_ANIMS.filter(Boolean).join(', ')}`);
        }
        if (b.empty !== undefined) blocksProblems([b.empty], `${here} empty`, out, depth + 1);
        if (b.more !== undefined) actionProblems(b.more, here, out);
        break;
      }
      case 'facts':
        if (!Array.isArray(b.items) || b.items.some((f) => !isObj(f) || !isText(f.label, 200) || typeof f.value !== 'string')) out.push(`${here}: items is a list of { label, value }`);
        break;
      case 'section':
        if (!isText(b.title, 300)) out.push(`${here}: needs a title`);
        if (b.fold !== undefined) actionProblems(b.fold, here, out);
        blocksProblems(b.blocks, here, out, depth + 1);
        break;
      case 'form': {
        const fields = Array.isArray(b.fields) ? b.fields : [];
        if (!Array.isArray(b.fields)) out.push(`${here}: fields is a list`);
        const ids = new Set<string>();
        for (const f of fields) {
          if (!isObj(f) || typeof f.id !== 'string' || !ID_RE.test(f.id) || !isText(f.label, 200)) { out.push(`${here}: a field needs an id and a label`); continue; }
          ids.add(f.id);
          if (!(PAGE_FIELDS as readonly unknown[]).includes(f.kind)) out.push(`${here}: field "${f.id}": kind is one of ${PAGE_FIELDS.join(', ')}`);
          if (f.kind === 'select' && (!Array.isArray(f.options) || f.options.some((o) => !isObj(o) || typeof o.id !== 'string' || typeof o.label !== 'string'))) out.push(`${here}: field "${f.id}" needs its options`);
          if (f.save !== undefined) actionProblems(f.save, here, out);
        }
        for (const a of Array.isArray(b.actions) ? b.actions : []) for (const f of isObj(a) && Array.isArray(a.fields) ? a.fields : []) if (!ids.has(f as string)) out.push(`${here}: press "${String((a as { id?: unknown }).id)}" sends field "${String(f)}", which the form does not have`);
        break;
      }
      case 'state':
        if (!(PAGE_STATES as readonly unknown[]).includes(b.state)) out.push(`${here}: state is one of ${PAGE_STATES.join(', ')}`);
        if (!isText(b.title, 300) || !isText(b.text, 4000)) out.push(`${here}: says what happened (title) and what it means and what to do (text)`);
        break;
      case 'actions':
        if (!Array.isArray(b.items)) out.push(`${here}: items is a list of presses`); else for (const a of b.items) actionProblems(a, here, out);
        break;
      case 'skins': {
        if (typeof b.sheet !== 'string' || !PAGE_SKIN_SHEET_RE.test(b.sheet)) out.push(`${here}: sheet is the host's skins.css (with its key)`);
        if (b.size !== undefined && b.size !== 'small' && b.size !== 'large') out.push(`${here}: size is small or large`);
        if (!Array.isArray(b.groups)) { out.push(`${here}: groups is a list`); break; }
        const seen = new Set<string>();
        for (const g of b.groups) {
          if (!isObj(g) || typeof g.id !== 'string' || !ID_RE.test(g.id) || !isText(g.label, 120) || !Array.isArray(g.cards)) { out.push(`${here}: a group needs an id, a label and its cards`); continue; }
          for (const c of g.cards) {
            if (!isObj(c) || typeof c.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(c.id) || !isText(c.name, 120)) { out.push(`${here}: a card needs the skin's id and its name`); continue; }
            if (seen.has(c.id)) out.push(`${here}: card "${c.id}" is there twice`);
            seen.add(c.id);
            if (!['light', 'dark', 'system'].includes(c.side as string)) out.push(`${here}: card "${c.id}": side is light, dark or system`);
            for (const x of Array.isArray(c.chips) ? c.chips : []) chipProblems(x, `${here} card "${c.id}"`, out);
            if (c.action !== undefined) actionProblems(c.action, `${here} card "${c.id}"`, out);
            for (const a of Array.isArray(c.actions) ? c.actions : []) actionProblems(a, `${here} card "${c.id}"`, out);
            if (c.menu !== undefined) menuProblems(c.menu, `${here} card "${c.id}" menu`, out);
          }
        }
        if (b.size === 'large' && b.groups.reduce((n: number, g: unknown) => n + (isObj(g) && Array.isArray(g.cards) ? g.cards.length : 0), 0) !== 1) out.push(`${here}: a large look shows one card`);
        if (b.empty !== undefined) blocksProblems([b.empty], `${here} empty`, out, depth + 1);
        break;
      }
      default:
    }
  });
}

/** What is wrong with a page document (empty = a port can draw it). Pure. */
export function pageProblems(doc: unknown): string[] {
  if (!isObj(doc)) return ['a page is an object'];
  const out: string[] = [];
  // (the frame, `$axf`, is not asked for: a page answered through the shell carries the shell's own answer frame)
  if (doc.kind !== PAGE_KIND) out.push(`kind must be "${PAGE_KIND}"`);
  if (typeof doc.screen !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(doc.screen)) out.push('screen is the id of the app or plugin whose page it is');
  if (!isText(doc.title, 200)) out.push('a page needs a title');
  if (!isText(doc.address, 400)) out.push('a page needs its console-control address');
  if (doc.asset !== undefined && (typeof doc.asset !== 'string' || !/^[a-z-]+:[A-Za-z0-9._-]+$/.test(doc.asset))) out.push('asset is a ref into the asset map ("page:<id>")');
  if (doc.refresh !== undefined && pageRefresh(doc.refresh) !== doc.refresh) out.push(`refresh is a whole number of seconds from ${PAGE_REFRESH.min} to ${PAGE_REFRESH.max}`);
  blocksProblems(doc.blocks, 'blocks', out, 0);
  if (doc.dialog !== undefined && doc.dialog !== null) {
    const d = doc.dialog;
    if (!isObj(d) || typeof d.id !== 'string' || !ID_RE.test(d.id) || !isText(d.title, 300)) out.push('dialog: needs an id and a title');
    else {
      if (d.size !== undefined && d.size !== 'small' && d.size !== 'wide') out.push('dialog: size is small or wide');
      blocksProblems(d.blocks, 'dialog', out, 1);
      for (const a of Array.isArray(d.actions) ? d.actions : []) actionProblems(a, 'dialog', out);
      if (d.close === undefined) out.push('dialog: needs the press that closes it'); else actionProblems(d.close, 'dialog', out);
    }
  }
  return out.slice(0, 20);
}

/** Every press of a page (its blocks, rows, menus, opened rows and dialog), in the order they are drawn. Pure. */
export function pageActions(doc: PageDoc): PageAction[] {
  const out: PageAction[] = [];
  const menu = (items: readonly PageMenuItem[] | undefined) => {
    for (const it of items ?? []) {
      if ('separator' in it) continue;
      if (Array.isArray((it as { items?: unknown }).items)) menu((it as { items: PageMenuItem[] }).items); else out.push(it as PageAction);
    }
  };
  const walk = (blocks: readonly PageBlock[] | undefined) => {
    for (const b of blocks ?? []) {
      if ('actions' in b && Array.isArray(b.actions)) out.push(...b.actions);
      switch (b.kind) {
        case 'nav':
          for (const it of b.items) {
            if (it.action) out.push(it.action);
            for (const sub of it.items ?? []) if (!('separator' in sub) && sub.action) out.push(sub.action);
          }
          break;
        case 'toolbar':
          for (const g of b.groups) for (const it of g.items) { if (it.kind === 'search' || it.kind === 'select') out.push(it.action); else if (it.kind !== 'text') out.push(it); }
          break;
        case 'badges': for (const it of b.items) if (it.action) out.push(it.action); break;
        case 'grid':
          for (const c of b.columns) if (c.sort) out.push(c.sort);
          for (const r of b.rows) { if (r.action) out.push(r.action); menu(r.menu); walk(r.detail); }
          if (b.empty) walk([b.empty]);
          if (b.more) out.push(b.more);
          break;
        case 'section': if (b.fold) out.push(b.fold); walk(b.blocks); break;
        case 'form': for (const f of b.fields) if (f.save) out.push(f.save); break;
        case 'actions': out.push(...b.items); break;
        case 'skins':
          for (const g of b.groups) for (const c of g.cards) { if (c.action) out.push(c.action); out.push(...(c.actions ?? [])); menu(c.menu); }
          if (b.empty) walk([b.empty]);
          break;
        default:
      }
    }
  };
  walk(doc.blocks);
  if (doc.dialog) { walk(doc.dialog.blocks); out.push(...(doc.dialog.actions ?? []), doc.dialog.close); }
  return out;
}
