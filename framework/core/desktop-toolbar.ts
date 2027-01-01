/**
 * desktop-toolbar@1: the one shared toolbar of the AmberX desktop. An app only lists its tools in groups; this file
 * says what is on the bar, in which order, what each tool shows now and what goes into More when the window is narrow.
 * Nothing here draws: `apps/devconsole/desk/toolbar.mjs` draws exactly what `toolbarView` answers.
 *
 * It stands on the framework's toolbar rules (page-toolbar@1, `engines/toolbar-rules.mjs`, the toolbar assets in
 * `spec/TOOLBARS.md`) and starts nothing over: a tool's `when` and `enabledWhen` are that file's terms (`key`, `!key`,
 * `key=value`, `key>n` over the page's state), a badge is its `state:<key>` or a number, `priority` and `overflow`
 * (auto | never | always) mean what they mean there (the lower priority goes into More first), More is called what
 * its defaults call it, and a tool's address is its `toolbar:<id>/button:<tool>`.
 *
 * What an app hands in (`ToolbarInput`): groups of tools. A tool is one of
 *   button   an icon from the skin's icon pack and a name
 *   choice   a button group where the one in use is marked (Compact, Comfortable)
 *   value    a button that says its value (Sort: Name); with `options` it opens their list
 *   toggle   on or off
 *   menu     a list of things to do
 *   search   a search box that sits in the same bar
 * Each has a command (the shell's registered command its press runs), so voice, REST and MCP press the same thing.
 *
 * What this piece never decides:
 *   where the bar sits   `place` (top | bottom | none) is an input: the layout engine gives it;
 *   how it looks         `show` (icons | names | both) and the spacing are the skin's: the look stamps the skin's
 *                        toolbar asset on the page (`data-fx-toolbar`, `--fx-toolbar-py`, `--fx-toolbtn-h`) and the
 *                        stylesheet reads it, light and dark. `toolbarShow` only names it for whoever asks.
 *
 * Narrow windows: `fitToolbar` takes the width of the window's bar (never the screen's) and each tool's width as it was
 * measured, and answers which tools stay and which go into More. `view.fold` is the order they go in, so the page
 * folds the same way with its own measuring. A search box never goes into More; it gives way down to its least width.
 */
import { TOOLBAR_DEFAULTS, TOOLBAR_LIMITS, TOOLBAR_OVERFLOW, parseBadge, parseWhen, stateAt, whenHolds } from './engines/toolbar-rules.mjs';

export const DESKTOP_TOOLBAR = 'desktop-toolbar@1';

/** The kinds of tool (append-only). */
export const TOOL_KINDS = Object.freeze(['button', 'choice', 'value', 'toggle', 'menu', 'search'] as const);
export type ToolKind = (typeof TOOL_KINDS)[number];

/** Where a bar can sit. The layout engine says which; `none` = not shown. */
export const TOOLBAR_PLACES = Object.freeze(['top', 'bottom', 'none'] as const);
export type ToolbarPlace = (typeof TOOLBAR_PLACES)[number];

/** How a skin shows a tool: its icon, its name, or both. */
export const TOOLBAR_SHOWS = Object.freeze(['icons', 'names', 'both'] as const);
export type ToolbarShow = (typeof TOOLBAR_SHOWS)[number];

/** The words this piece says itself. More is the framework's own word for it (page-toolbar@1). */
export const TOOLBAR_WORDS = Object.freeze({
  more: TOOLBAR_DEFAULTS.overflow.label as string,
  moreTitle: 'More tools: what does not fit on the bar',
  on: 'On',
  off: 'Off',
  inUse: 'In use',
  search: 'Search',
  clear: 'Clear the search',
});

export type ToolOverflow = 'auto' | 'never' | 'always';
type When = string | string[];

interface ToolBase {
  /** the tool's id: unique on its bar (small letters, digits, dashes) */
  id: string;
  /** its plain name: shown, read to a screen reader, and what voice calls it */
  label: string;
  /** a glyph of the skin's icon pack */
  icon?: string;
  /** what it does, in a sentence (the tip) */
  title?: string;
  /** shown only while every term holds over the page's state (`selection.count>0`) */
  when?: When;
  /** can be pressed only while every term holds */
  enabledWhen?: When;
  /** a small count on it: a number, or `state:<key>` read from the page's state; nothing at 0 */
  badge?: number | string;
  /** which goes into More first: the lower one (default 100) */
  priority?: number;
  /** auto (default) | never (always on the bar) | always (only in More) */
  overflow?: ToolOverflow;
  /** it destroys something: drawn in the danger tone (the command asks before it does it) */
  danger?: boolean;
}
export interface ToolAction { command: string; args?: Record<string, unknown> }
export interface ButtonTool extends ToolBase, ToolAction { kind: 'button' }
export interface ToolOption { id: string; label: string; icon?: string; hint?: string; disabled?: boolean; /** its own command; else the tool's with `{ [arg]: id }` */ command?: string; args?: Record<string, unknown> }
export interface ChoiceTool extends ToolBase, Partial<ToolAction> { kind: 'choice'; options: ToolOption[]; /** the one in use: an option's id, or `state:<key>` */ value: string; /** the argument an option's id goes in (default `value`) */ arg?: string }
export interface ValueTool extends ToolBase, Partial<ToolAction> { kind: 'value'; /** what it says now: the words, or `state:<key>`; with options, the id of the one in use */ value: string; options?: ToolOption[]; arg?: string }
export interface ToggleTool extends ToolBase, ToolAction { kind: 'toggle'; /** on or off: true, false, or `state:<key>` */ on: boolean | string; /** the argument the new state goes in (default `on`) */ arg?: string }
export interface MenuItem extends ToolAction { id: string; label: string; icon?: string; hint?: string; when?: When; enabledWhen?: When; danger?: boolean }
export interface MenuTool extends ToolBase { kind: 'menu'; items: MenuItem[] }
export interface SearchTool extends ToolBase, ToolAction { kind: 'search'; /** what is searched for now: the words, or `state:<key>` */ value?: string; placeholder?: string; /** the argument the words go in (default `text`) */ arg?: string }
export type ToolInput = ButtonTool | ChoiceTool | ValueTool | ToggleTool | MenuTool | SearchTool;

export interface ToolGroupInput { id: string; label?: string; when?: When; tools: ToolInput[] }
export interface ToolbarInput {
  /** the bar's id on its page (`main` when a page has one) */
  id: string;
  /** what the bar is, for a screen reader: "Rules tools" */
  label: string;
  /** the address of the page it is on (`view:rules`): the bar is `<address>/toolbar:<id>` */
  address: string;
  groups: ToolGroupInput[];
}

/** One row of a list a tool opens (a menu's items, a value's options, and every tool's rows in More). */
export interface ToolRow { value: string; label: string; hint?: string; icon?: string; group?: string; disabled: boolean; danger?: boolean; command: string; args: Record<string, unknown> }
export interface ToolOptionView { id: string; label: string; icon: string; on: boolean; enabled: boolean; address: string; command: string; args: Record<string, unknown> }
export interface ToolView {
  id: string;
  kind: ToolKind;
  group: string;
  label: string;
  icon: string;
  title: string;
  /** where console-control@1 reaches it */
  address: string;
  /** the command its press runs ('' for a menu and for options with commands of their own: each row has one) */
  command: string;
  args: Record<string, unknown>;
  /** the argument a search's words, a toggle's new state or an option's id goes in */
  arg: string;
  enabled: boolean;
  danger: boolean;
  /** the count on it; 0 = no badge */
  badge: number;
  /** what the badge says to a screen reader: "3" */
  badgeLabel: string;
  priority: number;
  overflow: ToolOverflow;
  /** toggle: on or off */
  on?: boolean;
  /** value: what it says; choice: the id in use; search: the words */
  value?: string;
  /** value: the words of what it says ("Name") */
  valueLabel?: string;
  placeholder?: string;
  /** choice: its buttons */
  options?: ToolOptionView[];
  /** menu, and a value with options: the list it opens */
  rows?: ToolRow[];
  /** what it is in More: its rows there (a search has none) */
  more: ToolRow[];
}
export interface ToolGroupView { id: string; label: string; tools: ToolView[] }
export interface ToolbarView {
  contract: typeof DESKTOP_TOOLBAR;
  id: string;
  label: string;
  address: string;
  /** where the layout engine put it */
  place: ToolbarPlace;
  /** false = nothing is drawn: the layout engine said none, or no tool shows now */
  shown: boolean;
  groups: ToolGroupView[];
  /** tool ids in the order they go into More as the window narrows */
  fold: string[];
  more: { label: string; title: string; address: string };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const [PRIORITY_MIN, PRIORITY_MAX] = TOOLBAR_LIMITS.priority as [number, number];
const DEFAULT_PRIORITY = TOOLBAR_DEFAULTS.priority as number;
const OVERFLOWS: readonly string[] = TOOLBAR_OVERFLOW;

/** The place the layout engine gave, as one of the three. Anything else is `top` (and `toolbarProblems` says so to whoever checks). */
export function toolbarPlace(place: unknown): ToolbarPlace {
  return (TOOLBAR_PLACES as readonly string[]).includes(str(place)) ? (place as ToolbarPlace) : 'top';
}

/**
 * How the skin shows tools, named from its toolbar asset's `variant` (icons | labels | icons-labels: the value the
 * look stamps as `data-fx-toolbar`). The stylesheet reads the stamp itself; this is for whoever has to say it.
 */
export function toolbarShow(variant: unknown): ToolbarShow {
  return variant === 'icons' ? 'icons' : variant === 'labels' || variant === 'names' ? 'names' : 'both';
}

/** The address of a bar on its page, and of a tool on it (page-toolbar@1's shape). */
export const toolbarAddress = (page: string, id: string): string => `${page}/toolbar:${id}`;
export const toolAddress = (bar: string, kind: ToolKind, id: string): string => `${bar}/${kind === 'search' ? 'field' : kind === 'menu' ? 'menu' : 'button'}:${id}`;

/** A value that may be read from the page's state: `state:<key>` → what is there; anything else is itself. */
function fromState(v: unknown, state: unknown): unknown {
  return typeof v === 'string' && v.startsWith('state:') ? stateAt(state ?? {}, v.slice(6)) : v;
}

/** A tool's count: a number as it is, `state:<key>` from the page's state (a list counts its items); never below 0. */
export function toolBadge(badge: unknown, state: unknown): number {
  let v: unknown = badge;
  if (typeof badge === 'string') { const b = parseBadge(badge); v = b ? stateAt(state ?? {}, b.ref) : 0; }
  if (Array.isArray(v)) v = v.length;
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

const holds = (when: unknown, state: unknown): boolean => { const terms = parseWhen(when as never); return terms === null ? false : whenHolds(terms, state ?? {}); };

/**
 * What is wrong with what an app listed, in plain words; none is an empty list. A tool with something wrong is still
 * left out of the bar by `toolbarView`, never drawn half.
 */
export function toolbarProblems(input: unknown, o: { place?: unknown; commands?: Iterable<string> } = {}): string[] {
  const out: string[] = [];
  if (!isObj(input)) return ['a toolbar is a list of tools in groups: { id, label, address, groups }'];
  if (!ID.test(str(input.id))) out.push('the toolbar needs an id (small letters, digits and dashes)');
  if (!str(input.label).trim()) out.push('the toolbar needs a label: what it is, for a screen reader');
  if (!str(input.address).trim()) out.push('the toolbar needs the address of the page it is on');
  if ('place' in o && !(TOOLBAR_PLACES as readonly string[]).includes(str(o.place))) out.push(`where the bar sits must be one of: ${TOOLBAR_PLACES.join(', ')} (the layout engine says which)`);
  if (!Array.isArray(input.groups)) return [...out, 'the toolbar needs its groups: a list'];
  if (input.groups.length > TOOLBAR_LIMITS.groups) out.push(`the toolbar holds more than ${TOOLBAR_LIMITS.groups} groups`);
  const known = o.commands ? new Set(o.commands) : null;
  const command = (c: unknown, what: string) => {
    if (!str(c).trim()) out.push(`${what} has no command: every tool has one, so voice can press it`);
    else if (known && !known.has(str(c))) out.push(`${what} names the command ${str(c)}, which is not registered`);
  };
  const whens = (t: Record<string, unknown>, what: string) => { for (const k of ['when', 'enabledWhen']) if (k in t && parseWhen(t[k] as never) === null) out.push(`${what}: ${k} must be a term or a list of terms (key, !key, key=value, key!=value, key>n, key<n)`); };
  const groups = new Set<string>();
  const tools = new Set<string>();
  let search = 0;
  input.groups.forEach((g, i) => {
    if (!isObj(g)) { out.push(`group ${i + 1} is not a group`); return; }
    const gid = str(g.id);
    if (!ID.test(gid)) out.push(`group ${i + 1} needs an id (small letters, digits and dashes)`);
    else if (groups.has(gid)) out.push(`the group ${gid} is listed twice`);
    groups.add(gid);
    whens(g, `the group ${gid || i + 1}`);
    if (!Array.isArray(g.tools)) { out.push(`the group ${gid || i + 1} needs its tools: a list`); return; }
    if (g.tools.length > TOOLBAR_LIMITS.items) out.push(`the group ${gid} holds more than ${TOOLBAR_LIMITS.items} tools`);
    g.tools.forEach((t, j) => {
      if (!isObj(t)) { out.push(`tool ${j + 1} of the group ${gid} is not a tool`); return; }
      const id = str(t.id);
      const what = `the tool ${id || `${j + 1} of the group ${gid}`}`;
      if (!ID.test(id)) out.push(`${what} needs an id (small letters, digits and dashes)`);
      else if (tools.has(id)) out.push(`${what} is listed twice: a tool's id is its address on the bar`);
      tools.add(id);
      if (!(TOOL_KINDS as readonly string[]).includes(str(t.kind))) { out.push(`${what} must be one of: ${TOOL_KINDS.join(', ')}`); return; }
      if (!str(t.label).trim()) out.push(`${what} needs a name`);
      whens(t, what);
      if ('overflow' in t && !OVERFLOWS.includes(str(t.overflow))) out.push(`${what}: overflow must be one of: ${OVERFLOWS.join(', ')}`);
      if ('priority' in t && !(typeof t.priority === 'number' && t.priority >= PRIORITY_MIN && t.priority <= PRIORITY_MAX)) out.push(`${what}: priority must be a number ${PRIORITY_MIN} to ${PRIORITY_MAX}`);
      if ('badge' in t && !(typeof t.badge === 'number' || (typeof t.badge === 'string' && parseBadge(t.badge)?.kind === 'state'))) out.push(`${what}: a badge is a number or state:<key>`);
      const options = (need: boolean) => {
        if (!Array.isArray(t.options)) { if (need) out.push(`${what} needs its options: a list`); return; }
        if (need && t.options.length < 2) out.push(`${what} needs at least two options`);
        const seen = new Set<string>();
        for (const x of t.options) {
          if (!isObj(x) || !ID.test(str(x.id)) || !str(x.label).trim()) { out.push(`${what}: every option needs an id and a name`); continue; }
          if (seen.has(str(x.id))) out.push(`${what}: the option ${str(x.id)} is listed twice`);
          seen.add(str(x.id));
          if (!str(t.command).trim() || 'command' in x) command(x.command, `the option ${str(x.id)} of ${what}`);
        }
        if (str(t.command).trim()) command(t.command, what);
      };
      switch (t.kind) {
        case 'button': case 'toggle': command(t.command, what); break;
        case 'search':
          command(t.command, what);
          search += 1;
          if (t.overflow === 'always') out.push(`${what}: a search box sits in the bar and never goes into More`);
          break;
        case 'choice': options(true); break;
        case 'value': if (Array.isArray(t.options)) options(false); else command(t.command, what); break;
        case 'menu':
          if (!Array.isArray(t.items) || !t.items.length) { out.push(`${what} needs its items: a list`); break; }
          for (const x of t.items) {
            if (!isObj(x) || !ID.test(str(x.id)) || !str(x.label).trim()) { out.push(`${what}: every item needs an id and a name`); continue; }
            whens(x, `the item ${str(x.id)} of ${what}`);
            command(x.command, `the item ${str(x.id)} of ${what}`);
          }
          break;
        default: break;
      }
    });
  });
  if (search > 1) out.push('the toolbar lists more than one search box: a bar has one');
  return out;
}

/**
 * What the bar is now: the groups in the order they were listed, each with the tools that show (a tool whose `when`
 * does not hold is not there at all, and a group left with none goes too), what each says, and the order they go into
 * More. `state` is the page's state the terms read (`{ selection: { count: 2 } }`); `place` is the layout engine's.
 */
export function toolbarView(input: ToolbarInput, o: { place: ToolbarPlace; state?: unknown }): ToolbarView {
  const state = o.state ?? {};
  const place = toolbarPlace(o.place);
  const bar = toolbarAddress(str(input?.address), str(input?.id));
  const groups: ToolGroupView[] = [];
  const seen = new Set<string>();
  for (const g of Array.isArray(input?.groups) ? input.groups : []) {
    if (!isObj(g) || !ID.test(str(g.id)) || !Array.isArray(g.tools) || !holds(g.when, state)) continue;
    const tools: ToolView[] = [];
    for (const t of g.tools as ToolInput[]) {
      if (!isObj(t) || !ID.test(str(t.id)) || seen.has(t.id) || !(TOOL_KINDS as readonly string[]).includes(t.kind) || !str(t.label).trim() || !holds(t.when, state)) continue;
      const tool = toolView(t, str(g.id), bar, state);
      if (!tool) continue;
      seen.add(t.id);
      tools.push(tool);
    }
    if (tools.length) groups.push({ id: str(g.id), label: str(g.label) || str(g.id), tools });
  }
  const all = groups.flatMap((g) => g.tools);
  // into More first: what is only ever there, then the lower priority, then the one further along the bar
  const order = new Map(all.map((t, i) => [t.id, i]));
  const fold = all.filter((t) => t.kind !== 'search' && t.overflow !== 'never')
    .sort((a, b) => Number(b.overflow === 'always') - Number(a.overflow === 'always') || a.priority - b.priority || (order.get(b.id) ?? 0) - (order.get(a.id) ?? 0))
    .map((t) => t.id);
  return {
    contract: DESKTOP_TOOLBAR, id: str(input?.id), label: str(input?.label), address: bar, place,
    shown: place !== 'none' && all.length > 0,
    groups, fold,
    more: { label: TOOLBAR_WORDS.more, title: TOOLBAR_WORDS.moreTitle, address: `${bar}/menu:more` },
  };
}

function toolView(t: ToolInput, group: string, bar: string, state: unknown): ToolView | null {
  const enabled = holds(t.enabledWhen, state);
  const badge = toolBadge(t.badge, state);
  const base: ToolView = {
    id: t.id, kind: t.kind, group, label: t.label.trim(), icon: str(t.icon), title: str(t.title) || t.label.trim(),
    address: toolAddress(bar, t.kind, t.id), command: str((t as Partial<ToolAction>).command), args: { ...((t as Partial<ToolAction>).args ?? {}) }, arg: '',
    enabled, danger: t.danger === true, badge, badgeLabel: badge ? String(badge) : '',
    priority: typeof t.priority === 'number' && t.priority >= PRIORITY_MIN && t.priority <= PRIORITY_MAX ? t.priority : DEFAULT_PRIORITY,
    overflow: t.kind === 'search' ? 'never' : OVERFLOWS.includes(str(t.overflow)) ? (t.overflow as ToolOverflow) : 'auto',
    more: [],
  };
  const count = badge ? ` (${badge})` : '';
  const optionAction = (x: ToolOption, arg: string): ToolAction | null => {
    const command = str(x.command) || base.command;
    return command ? { command, args: x.command ? { ...(x.args ?? {}) } : { ...base.args, [arg]: x.id } } : null;
  };
  const optionsOf = (list: unknown): ToolOption[] => (Array.isArray(list) ? list : []).filter((x): x is ToolOption => isObj(x) && ID.test(str(x.id)) && Boolean(str(x.label).trim()));
  switch (t.kind) {
    case 'button':
      if (!base.command) return null;
      base.more = [{ value: t.id, label: `${base.label}${count}`, icon: base.icon || undefined, disabled: !enabled, danger: base.danger || undefined, command: base.command, args: base.args }];
      return base;
    case 'toggle': {
      if (!base.command) return null;
      base.on = Boolean(fromState(t.on, state));
      base.arg = str(t.arg) || 'on';
      base.args = { ...base.args, [base.arg]: !base.on };
      base.more = [{ value: t.id, label: base.label, hint: base.on ? TOOLBAR_WORDS.on : TOOLBAR_WORDS.off, icon: base.icon || undefined, disabled: !enabled, command: base.command, args: base.args }];
      return base;
    }
    case 'choice': case 'value': {
      const options = optionsOf(t.options);
      base.arg = str(t.arg) || 'value';
      base.value = str(fromState(t.value, state));
      if (t.kind === 'value' && !options.length) {
        if (!base.command) return null;
        base.valueLabel = base.value;
        base.more = [{ value: t.id, label: base.label, hint: base.value || undefined, icon: base.icon || undefined, disabled: !enabled, command: base.command, args: base.args }];
        return base;
      }
      const rows: ToolRow[] = [];
      const views: ToolOptionView[] = [];
      for (const x of options) {
        const action = optionAction(x, base.arg);
        if (!action) continue;
        const on = x.id === base.value;
        const off = !enabled || x.disabled === true;
        views.push({ id: x.id, label: x.label.trim(), icon: str(x.icon), on, enabled: !off, address: `${bar}/button:${t.id}-${x.id}`, command: action.command, args: action.args ?? {} });
        rows.push({ value: `${t.id}:${x.id}`, label: x.label.trim(), hint: on ? TOOLBAR_WORDS.inUse : str(x.hint) || undefined, icon: str(x.icon) || undefined, group: base.label, disabled: off, command: action.command, args: action.args ?? {} });
      }
      if (rows.length < (t.kind === 'choice' ? 2 : 1)) return null;
      if (t.kind === 'choice') base.options = views;
      else { base.rows = rows.map(({ group: _group, ...row }) => row); base.valueLabel = views.find((x) => x.on)?.label ?? base.value; }
      base.more = rows;
      return base;
    }
    case 'menu': {
      const rows: ToolRow[] = [];
      for (const x of Array.isArray(t.items) ? t.items : []) {
        if (!isObj(x) || !ID.test(str(x.id)) || !str(x.label).trim() || !str(x.command) || !holds(x.when, state)) continue;
        rows.push({ value: `${t.id}:${x.id}`, label: x.label.trim(), hint: str(x.hint) || undefined, icon: str(x.icon) || undefined, group: base.label, disabled: !enabled || !holds(x.enabledWhen, state), danger: x.danger === true || undefined, command: x.command, args: { ...(x.args ?? {}) } });
      }
      if (!rows.length) return null;
      base.command = '';
      base.rows = rows.map(({ group: _group, ...row }) => row);
      base.more = rows;
      return base;
    }
    case 'search':
      if (!base.command) return null;
      base.arg = str(t.arg) || 'text';
      base.value = str(fromState(t.value, state));
      base.placeholder = str(t.placeholder) || base.label;
      return base;
    default: return null;
  }
}

/** Every tool of a bar, in the order it is drawn. */
export const toolsOf = (view: ToolbarView): ToolView[] => view.groups.flatMap((g) => g.tools);

/**
 * What a press runs: a button or a toggle by its id, an option or a menu's item by `<tool>:<row>` (a row's `value`),
 * a search by its id with the words. Null when there is no such thing on the bar now, or it cannot be pressed now.
 */
export function toolbarPress(view: ToolbarView, what: string, text?: string): ToolAction | null {
  const [id, row] = str(what).split(':');
  const tool = toolsOf(view).find((t) => t.id === id);
  if (!tool || !tool.enabled) return null;
  if (row !== undefined) {
    const r = tool.more.find((x) => x.value === what) ?? tool.rows?.find((x) => x.value === what);
    return r && !r.disabled ? { command: r.command, args: r.args } : null;
  }
  if (tool.kind === 'search') return { command: tool.command, args: { ...tool.args, [tool.arg]: str(text) } };
  if (tool.kind === 'menu' || tool.options || tool.rows) return null;
  return { command: tool.command, args: tool.args };
}

export interface ToolbarFit {
  /** tool ids on the bar, in the order they are drawn */
  bar: string[];
  /** tool ids in More, in the order they are listed there (the bar's order) */
  more: string[];
  /** whether the More button is there */
  hasMore: boolean;
}

/**
 * What fits. `width` is the room the bar has in its window (never the screen's); `widths` is each tool's width as it
 * was measured (a search box: the least it can be); `more` the More button's; `gap` the room between two tools and
 * `groupGap` the extra between two groups. Everything fits: no More. Else tools go into More in `view.fold`'s order
 * until the rest and the More button fit. A tool whose overflow is `always` is in More whatever the width. A wider
 * window brings them back in the opposite order: the answer depends on the width alone, never on what it was before.
 */
export function fitToolbar(view: ToolbarView, m: { width: number; widths: Record<string, number>; more: number; gap?: number; groupGap?: number }): ToolbarFit {
  const tools = toolsOf(view);
  const gap = Math.max(0, Number(m.gap) || 0);
  const groupGap = Math.max(0, Number(m.groupGap) || 0);
  const folded = new Set(tools.filter((t) => t.overflow === 'always').map((t) => t.id));
  const need = () => {
    const on = tools.filter((t) => !folded.has(t.id));
    let w = 0;
    let groups = 0;
    let last = '';
    for (const t of on) { w += Math.max(0, Number(m.widths[t.id]) || 0); if (t.group !== last) { groups += 1; last = t.group; } }
    const pieces = on.length + (folded.size ? 1 : 0);
    if (folded.size) w += Math.max(0, Number(m.more) || 0);
    return w + Math.max(0, pieces - 1) * gap + Math.max(0, groups - 1 + (folded.size && groups ? 1 : 0)) * groupGap;
  };
  for (const id of view.fold) {
    if (need() <= m.width) break;
    folded.add(id);
  }
  return { bar: tools.filter((t) => !folded.has(t.id)).map((t) => t.id), more: tools.filter((t) => folded.has(t.id)).map((t) => t.id), hasMore: folded.size > 0 };
}

/** The rows of More for the tools that went into it, in the bar's order: each tool's own rows, under its name where it has several. */
export function moreRows(view: ToolbarView, ids: Iterable<string>): ToolRow[] {
  const inMore = new Set(ids);
  return toolsOf(view).filter((t) => inMore.has(t.id)).flatMap((t) => t.more);
}
