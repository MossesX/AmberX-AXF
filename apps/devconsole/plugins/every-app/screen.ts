/**
 * The Every App page, as a page@1 document (the framework's page engine, taken from the shell: `ctx.engines`).
 *
 * Top to bottom:
 *
 *   toolbar   the plugin's tools, and nothing else above the list: Add, Undo (after a delete), Search, Group (by
 *             group or one list), Check and Plan the missing ones. They are one desktop-toolbar@1 list (`toolsOf`),
 *             the shared toolbar piece's input; the page carries the same list as its toolbar block (`toolbarBlock`),
 *             so the desktop draws them where the skin puts the bar.
 *   note      what the last Check said, or that one is waiting for its run, or why it failed; that the list could not
 *             be read, when it could not
 *   sections  one per group, in the list's order, each folding, each a grid of its lines: the number, the line (its
 *             name and what it is), who it is for, On or Off as a word, and who has it. A line opens in place with
 *             everything it says, which apps have it and which do not, and every press that works on it; its menu
 *             holds the same presses in submenus.
 *
 * and one dialog at a time: the form to add or change a line (every field wraps its words), or what a line said
 * before, with Put this back on each older version.
 *
 * The shared pieces it wears (the polish library through the desktop's page drawing, framework/libs/polish), and no
 * bare part of its own:
 *   header    the window's banner title bar (`titleBarValues`: title, lines on, what the check says), never a head
 *             drawn on the page, so nothing but the toolbar sits above the list
 *   cards     every grid sits in a section card: one per group, or one "All lines" card in One list
 *   loading   every grid names its own empty state (never a blank grid); while a check waits or runs, each line it
 *             reads carries the shared status animation (waiting, running) and its word as a chip
 *
 * Every press is one of the plugin's registered commands. Nothing here decides a colour or a size: the page is data
 * and the desktop draws it from the skin.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';
import { FOR, FOR_WORDS, LIMITS, PLUGIN, resultOf, targetsFor, type Check, type Line, type Version } from './store';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Rec = Record<string, any>;
export const PAGE_ADDRESS = `view:amberx-desktop/panel:${PLUGIN}`;
export const PAGE_ASSET = `page:${PLUGIN}.list`;
export const TITLE = 'What every app gets';

export type Dialog = { kind: 'add' } | { kind: 'edit'; line: string } | { kind: 'history'; line: string };
export interface Ui { open: string; search: string; groupBy: 'group' | 'none'; folded: string[]; dialog: Dialog | null; said: string }
export const GROUP_BY = Object.freeze([{ id: 'group', label: 'By group' }, { id: 'none', label: 'One list' }] as const);

export interface View {
  ui: Ui;
  /** null when the list could not be read */
  lines: Line[] | null;
  error: string;
  /** the last check of any state, and the last one that finished */
  latest: Check | null;
  done: Check | null;
  /** the line deleted last (Undo brings it back) */
  deleted: Line | null;
  history: { line: Line; versions: Version[] } | null;
  settings: Rec;
  now: number;
}

export const HELP = Object.freeze([
  'Every App is the list of what every app and every plugin gets, in plain words. Builds read it when they build an app or a plugin.',
  'Each line has a name, what it is, who it is for (every app, every plugin, both, or picked ones), a group, and On or Off. A line that is off stays in the list and no build gets it.',
  'Add a line with Add, or say it: "every app gets a search box", "every plugin gets a help page".',
  'Check asks Claude, on your subscription like the builds, which apps have each line and which do not. Plan the missing ones puts those into a Build Studio plan, saved and not queued. Adding a line never starts a build.',
  'Deleting a line can be undone, and every line keeps what it said before: "what did line 3 say before".',
]);

const cmd = (c: string) => `${PLUGIN}.${c}`;
const act = (id: string, label: string, command: string, args: Rec = {}, more: Rec = {}): Rec => ({ id, label, command: cmd(command), ...(Object.keys(args).length ? { args } : {}), ...more });
const cut = (v: unknown, n: number): string => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const gid = (g: string) => `g-${g.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x'}`;

/** When something happened, in plain words. */
export function ago(iso: string | undefined, at: number): string {
  const t = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(t)) return 'never';
  const s = Math.max(0, Math.round((at - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return plural(Math.round(s / 60), 'minute') + ' ago';
  if (s < 86400) return plural(Math.round(s / 3600), 'hour') + ' ago';
  if (s < 86400 * 30) { const d = Math.round(s / 86400); return d === 1 ? 'yesterday' : `${d} days ago`; }
  return `on ${String(iso).slice(0, 10)}`;
}

const forWords = (l: Line) => (l.for === 'picked' ? `Only ${l.picked.join(', ')}` : FOR_WORDS[l.for]);

export function matches(l: Line, q: string): boolean {
  const w = q.trim().toLowerCase();
  return !w || `${l.name}\n${l.text}\n${l.group}\n${forWords(l)}`.toLowerCase().includes(w);
}

/** How many of the checked apps and plugins miss each line that is on (from the last finished check). */
export function missingCount(lines: Line[], done: Check | null): number {
  return lines.filter((l) => l.on).reduce((n, l) => n + resultOf(l, done).missing.length, 0);
}

/* ------------------------------------------------------------------ the tools (desktop-toolbar@1) */

/**
 * The plugin's tools as the shared toolbar piece takes them (framework/core/desktop-toolbar.ts `ToolbarInput`): groups
 * of tools, each with the command its press runs. Undo is there only after a delete; Plan the missing ones only when a
 * check found something missing.
 */
export function toolsOf(v: Pick<View, 'ui' | 'lines' | 'done' | 'deleted'>): Rec {
  const lines = v.lines ?? [];
  const missing = missingCount(lines, v.done);
  const edit: Rec[] = [{ kind: 'button', id: 'add', label: 'Add', icon: 'plus', title: 'Add a line: what every app or plugin gets', command: cmd('new'), priority: 900, overflow: 'never' }];
  if (v.deleted) edit.push({ kind: 'button', id: 'undo', label: 'Undo', icon: 'undo', title: `Bring back "${cut(v.deleted.name, 60)}"`, command: cmd('undo'), priority: 800 });
  const check: Rec[] = [{ kind: 'button', id: 'check', label: 'Check', icon: 'check', title: 'Ask Claude which apps have each line and which do not', command: cmd('check'), priority: 700, ...(missing ? { badge: missing } : {}) }];
  if (missing) check.push({ kind: 'button', id: 'plan', label: 'Plan the missing ones', icon: 'build-studio', title: 'Put the missing ones into a Build Studio plan, saved and not queued', command: cmd('plan'), priority: 300 });
  return {
    id: 'main', label: 'Every App tools', address: PAGE_ADDRESS,
    groups: [
      { id: 'lines', label: 'Lines', tools: edit },
      { id: 'find', label: 'Find', tools: [{ kind: 'search', id: 'search', label: 'Search', icon: 'search', placeholder: 'Search the lines', value: v.ui.search, command: cmd('search'), arg: 'text' }] },
      { id: 'view', label: 'Group', tools: [{ kind: 'choice', id: 'group-by', label: 'Group', icon: 'list', options: GROUP_BY.map((g) => ({ id: g.id, label: g.label })), value: v.ui.groupBy, command: cmd('group.by'), arg: 'by', priority: 400 }] },
      { id: 'check', label: 'Check', tools: check },
    ],
  };
}

/** The same tools as the page's toolbar block (page@1), so the page carries one list. */
export function toolbarBlock(tools: Rec): Rec {
  return {
    kind: 'toolbar', id: tools.id, label: tools.label,
    groups: tools.groups.map((g: Rec) => ({
      label: g.label,
      items: g.tools.flatMap((t: Rec): Rec[] => {
        if (t.kind === 'search') return [{ kind: 'search', id: t.id, label: t.label, placeholder: t.placeholder, value: t.value, arg: t.arg, action: { id: `${t.id}-go`, label: t.label, command: t.command } }];
        if (t.kind === 'choice') return t.options.map((o: Rec) => ({ id: `${t.id}-${o.id}`, label: o.label, command: t.command, args: { [t.arg]: o.id }, on: o.id === t.value, hint: `${t.label}: ${o.label}` }));
        return [{ id: t.id, label: t.badge ? `${t.label} (${t.badge})` : t.label, command: t.command, icon: t.icon, hint: t.title, ...(t.id === 'add' ? { tone: 'primary' } : {}), ...(t.id === 'check' || t.id === 'plan' || t.id === 'undo' ? { say: true } : {}) }];
      }),
    })),
  };
}

/* ------------------------------------------------------------------ the title bar's live values */

/** What the title bar shows while the window is open: the title, how many lines are on, what the last check said. */
export function titleBarValues(v: Pick<View, 'lines' | 'latest' | 'done' | 'ui'>): Rec {
  const lines = v.lines ?? [];
  const on = lines.filter((l) => l.on).length;
  const missing = missingCount(lines, v.done);
  const c = v.latest;
  const check = !v.lines ? { text: 'Not read', tone: 'danger' }
    : c?.state === 'waiting' ? { text: 'Check waiting', tone: 'accent' }
      : c?.state === 'running' ? { text: 'Checking', tone: 'accent' }
        : c?.state === 'failed' ? { text: 'Check failed', tone: 'danger' }
          : !v.done ? { text: 'Not checked', tone: 'neutral' }
            : missing ? { text: `${missing} missing`, tone: 'warning' } : { text: 'All have them', tone: 'success' };
  return { title: v.ui.search ? `Lines matching "${cut(v.ui.search, 40)}"` : TITLE, on: { value: on, label: `${plural(on, 'line')} on` }, check };
}

/* ------------------------------------------------------------------ the rows */

function menuOf(l: Line, at: number, count: number, missing: number): Rec[] {
  const L = { line: l.id };
  return [
    { id: `m-change-${l.id}`, label: 'Change', items: [
      act(`edit-${l.id}`, 'Edit…', 'edit', L),
      ...(at > 1 ? [act(`up-${l.id}`, 'Move up', 'move', { ...L, delta: -1 }, { say: true })] : []),
      ...(at < count ? [act(`down-${l.id}`, 'Move down', 'move', { ...L, delta: 1 }, { say: true })] : []),
      ...(at > 1 ? [act(`first-${l.id}`, 'Move to the top', 'move', { ...L, to: 1 }, { say: true })] : []),
    ] },
    { id: `m-state-${l.id}`, label: 'On or off', items: [
      l.on ? act(`off-${l.id}`, 'Switch off', 'off', L, { say: true, hint: 'It stays in the list; no build gets it' }) : act(`on-${l.id}`, 'Switch on', 'on', L, { say: true }),
    ] },
    { id: `m-check-${l.id}`, label: 'Apps', items: [
      act(`plan-${l.id}`, 'Plan the missing ones', 'plan', L, { say: true, ...(missing ? {} : { disabled: 'No app or plugin is missing it in the last check.' }) }),
    ] },
    act(`history-${l.id}`, 'What it said before…', 'history', L),
    { separator: true },
    act(`delete-${l.id}`, 'Delete', 'remove', L, { tone: 'danger', say: true, hint: 'Undo brings it back' }),
  ];
}

function detailOf(l: Line, at: number, count: number, v: View): Rec[] {
  const r = resultOf(l, v.done);
  const mine = v.done ? targetsFor(l, v.done.targets) : [];
  const facts = {
    kind: 'facts', id: `facts-${l.id}`, items: [
      { label: 'For', value: forWords(l) },
      { label: 'Group', value: l.group },
      { label: 'State', value: l.on ? 'On' : 'Off', chip: { label: l.on ? 'On' : 'Off', tone: l.on ? 'success' : 'muted' } },
      { label: 'Changed', value: `${ago(l.updatedAt, v.now)} by ${l.by || 'Brett'} (version ${l.version})` },
    ],
  };
  const apps = !r.checked
    ? { kind: 'text', id: `apps-${l.id}`, text: v.done ? 'This line was not in the last check. Press Check to see which apps have it.' : 'Not checked yet. Press Check to see which apps have it.' }
    : { kind: 'text', id: `apps-${l.id}`, tone: r.missing.length ? 'warning' : 'success', text: [
      `Has it (${r.has.length} of ${mine.length || r.has.length + r.missing.length}): ${r.has.map((t) => t.label).join(', ') || 'none'}.`,
      `Missing it (${r.missing.length}): ${r.missing.map((t) => t.label).join(', ') || 'none'}.`,
      ...(r.notes ? [r.notes] : []),
      `Checked ${ago(v.done!.doneAt, v.now)}.${r.stale ? ' The line changed since: press Check again.' : ''}`,
    ].join('\n') };
  const actions = {
    kind: 'actions', id: `do-${l.id}`, items: [
      act(`d-edit-${l.id}`, 'Edit', 'edit', { line: l.id }, { icon: 'edit' }),
      l.on ? act(`d-off-${l.id}`, 'Switch off', 'off', { line: l.id }, { say: true }) : act(`d-on-${l.id}`, 'Switch on', 'on', { line: l.id }, { say: true }),
      act(`d-plan-${l.id}`, 'Plan the missing ones', 'plan', { line: l.id }, { say: true, icon: 'build-studio', ...(r.missing.length ? {} : { disabled: r.checked ? 'Nothing is missing it.' : 'Check first.' }) }),
      act(`d-history-${l.id}`, 'What it said before', 'history', { line: l.id }, { icon: 'undo' }),
      act(`d-delete-${l.id}`, 'Delete', 'remove', { line: l.id }, { tone: 'danger', say: true, icon: 'trash', hint: 'Undo brings it back' }),
    ],
  };
  void at; void count;
  return [{ kind: 'text', id: `text-${l.id}`, text: l.text }, facts, apps, actions];
}

/** What a check that is asked and not answered yet is doing to a line it reads (only lines that are on are read). */
export function checkingOf(l: Line, latest: Check | null): Rec | null {
  if (!l.on || !latest) return null;
  if (latest.state === 'waiting') return { label: 'Check waiting', tone: 'accent', anim: 'waiting' };
  if (latest.state === 'running') return { label: 'Checking', tone: 'accent', anim: 'running' };
  return null;
}

function rowOf(l: Line, at: number, count: number, v: View, withGroup: boolean): Rec {
  const r = resultOf(l, v.done);
  const checking = checkingOf(l, v.latest);
  const chips = [
    ...(checking ? [checking] : []),
    ...(!r.checked ? (checking ? [] : [{ label: 'Not checked', tone: 'muted' }])
      : [{ label: `Has ${r.has.length}`, tone: 'success' }, ...(r.missing.length ? [{ label: `Missing ${r.missing.length}`, tone: 'warning' }] : []), ...(r.stale ? [{ label: 'Changed since', tone: 'muted' }] : [])]),
  ];
  const open = v.ui.open === l.id;
  return {
    id: l.id,
    ...(checking ? { anim: checking.anim } : {}),
    cells: [
      { text: String(at) },
      { text: l.name, sub: cut(l.text, 180) },
      ...(withGroup ? [{ text: l.group }] : []),
      { text: forWords(l) },
      { chip: { label: l.on ? 'On' : 'Off', tone: l.on ? 'success' : 'muted' } },
      { chip: chips[0], ...(chips.length > 1 ? { chips: chips.slice(1) } : {}) },
    ],
    action: act(`open-${l.id}`, open ? `Close ${cut(l.name, 60)}` : `Open ${cut(l.name, 60)}`, 'show', { line: l.id, toggle: true }),
    menu: menuOf(l, at, count, r.missing.length),
    ...(open ? { open: true, detail: detailOf(l, at, count, v) } : {}),
  };
}

const columns = (narrow: boolean, withGroup: boolean): Rec[] => [
  { id: 'n', label: 'No.', size: 'narrow' },
  { id: 'line', label: 'Line', size: 'main' },
  ...(withGroup && !narrow ? [{ id: 'group', label: 'Group' }] : []),
  ...(narrow ? [] : [{ id: 'for', label: 'For' }]),
  { id: 'state', label: 'State', size: 'narrow' },
  ...(narrow ? [] : [{ id: 'apps', label: 'Apps' }]),
];
/** A narrow window gets fewer columns: the cells follow the columns. */
function fitRow(row: Rec, narrow: boolean, withGroup: boolean): Rec {
  if (!narrow) return row;
  const [n, line, ...rest] = row.cells;
  const state = rest[rest.length - 2];
  void withGroup;
  return { ...row, cells: [n, line, state] };
}

/* ------------------------------------------------------------------ the dialogs */

function formDialog(v: View, line: Line | null): Rec {
  const s = v.settings;
  const value = (k: keyof Line, d: unknown) => (line ? line[k] : d);
  const fields: Rec[] = [
    { id: 'name', kind: 'area', label: 'Name', rows: 2, max: LIMITS.name, required: true, wide: true, value: String(value('name', '')), placeholder: 'What every app gets, in a few words', hint: 'Its words wrap onto the next line.' },
    { id: 'text', kind: 'area', label: 'What it is', rows: 5, max: LIMITS.text, wide: true, value: String(value('text', '')), placeholder: 'In plain English, the way a build should read it' },
    { id: 'for', kind: 'select', label: 'Who it is for', value: String(value('for', s.newFor ?? 'both')), options: FOR.map((f) => ({ id: f, label: FOR_WORDS[f] })) },
    { id: 'group', kind: 'area', label: 'Group', rows: 1, max: LIMITS.group, value: String(value('group', s.newGroup ?? 'General')), hint: 'The heading it sits under' },
    { id: 'picked', kind: 'area', label: 'Picked apps and plugins', rows: 2, wide: true, value: line ? line.picked.join(', ') : '', placeholder: 'build-studio, rules', hint: 'Only for "Picked ones": their ids, with commas between' },
  ];
  const send = fields.map((f) => f.id);
  const save = line
    ? act('save', 'Save the changes', 'change', { line: line.id }, { tone: 'primary', fields: send, say: true })
    : act('save', 'Add the line', 'add', {}, { tone: 'primary', fields: send, say: true });
  return {
    id: line ? 'edit' : 'add', title: line ? `Change "${cut(line.name, 60)}"` : 'Add a line',
    text: line ? 'Change what it says. What it said before is kept.' : 'What every app or plugin gets. Adding a line never starts a build.',
    blocks: [{ kind: 'form', id: 'line-form', label: line ? 'The line' : 'The new line', fields, actions: [save] }],
    close: act('close', 'Cancel', 'dialog.close'),
  };
}

const ACTION_WORDS: Readonly<Record<string, string>> = Object.freeze({
  added: 'Added', changed: 'Changed', moved: 'Moved', grouped: 'Put in another group', on: 'Switched on', off: 'Switched off',
  deleted: 'Deleted', restored: 'Brought back', reverted: 'Put back to an older version', started: 'Started the list',
});

function historyDialog(v: View): Rec {
  const h = v.history!;
  const rows = h.versions.map((x) => ({
    id: `v${x.v}`,
    cells: [{ text: String(x.v) }, { text: `${ACTION_WORDS[x.action] ?? 'Changed'} ${ago(x.at, v.now)}`, sub: x.by }, { text: x.snap.name, sub: cut(x.snap.text, 400) }],
    ...(x.v === h.line.version ? {} : { menu: [act(`revert-${x.v}`, 'Put this back', 'revert', { line: h.line.id, version: x.v }, { say: true })], action: act(`revert-row-${x.v}`, `Put version ${x.v} back`, 'revert', { line: h.line.id, version: x.v }, { say: true, confirm: `Put "${cut(h.line.name, 40)}" back to what version ${x.v} said? What it says now is kept as a version too. Press again to do it.` }) }),
  }));
  return {
    id: 'history', size: 'wide', title: `What "${cut(h.line.name, 60)}" said before`,
    text: `${plural(h.versions.length, 'version')}, newest first. Press an older one to put it back.`,
    blocks: [{ kind: 'grid', id: 'versions', label: 'Versions', empty: { kind: 'state', state: 'empty', title: 'No versions kept', text: 'This line has no older versions yet. Each change keeps one.' }, columns: [{ id: 'v', label: 'Version', size: 'narrow' }, { id: 'when', label: 'What and when' }, { id: 'said', label: 'What it said', size: 'main' }], rows }],
    close: act('close', 'Close', 'dialog.close'),
  };
}

/* ------------------------------------------------------------------ the page */

function checkNote(v: View): Rec | null {
  const c = v.latest;
  if (!c) return null;
  const lines = v.lines ?? [];
  if (c.state === 'waiting') return { kind: 'note', id: 'check', tone: 'accent', title: 'Check waiting for its run', text: `Asked ${ago(c.askedAt, v.now)}. It runs on your subscription, like the builds, and this page fills in when it answers. Nothing is built by a check.` };
  if (c.state === 'running') return { kind: 'note', id: 'check', tone: 'accent', title: 'Checking', text: `Claude is reading the apps and plugins (started ${ago(c.takenAt, v.now)}). This page fills in when it answers.` };
  if (c.state === 'failed') return { kind: 'note', id: 'check', tone: 'danger', title: 'The check did not finish', text: `${c.why || 'It gave no reason.'} Press Check to ask again.` };
  if (!v.done) return null;
  const missing = missingCount(lines, v.done);
  return {
    kind: 'note', id: 'check', tone: missing ? 'warning' : 'success', title: missing ? `${plural(missing, 'thing')} missing` : 'Every app has every line',
    text: `Checked ${ago(v.done.doneAt, v.now)}: ${plural(v.done.targets.length, 'app and plugin', 'apps and plugins')}.${missing ? ' Open a line to see which apps miss it, or plan all the missing ones from the toolbar.' : ''}${v.done.plans?.length ? ` Last planned: ${cut(v.done.plans[v.done.plans.length - 1]!.title, 80)}, in Build Studio, not queued.` : ''}`,
  };
}

/** What a grid says when it has no rows (it never shows blank): the shared empty state. */
const emptyGrid = (group?: string): Rec => ({ kind: 'state', state: 'empty', title: group ? `No lines in ${cut(group, 60)}` : 'No lines', text: 'Add one with Add in the toolbar, or say it: "every app gets a search box".' });

export function pageOf(args: Rec, ctx: PluginContext, v: View): Rec {
  const page = ctx.engines.get('page') as Rec;
  const narrow = Boolean(page.pageNarrow(Number(args.width)));
  const tools = toolsOf(v);
  const base = {
    $axf: page.PAGE_CONTRACT, kind: page.PAGE_KIND, screen: PLUGIN, title: 'Every App', address: PAGE_ADDRESS, asset: PAGE_ASSET, narrow,
    titleBar: titleBarValues(v),
  };
  if (!v.lines) {
    return { ...base, blocks: [toolbarBlock(tools), { kind: 'state', id: 'error', state: 'error', title: 'The list could not be read', text: `${v.error || 'axHub did not answer.'} Nothing was changed. It is read again when you open it or press a tool.`, actions: [act('retry', 'Try again', 'open', {}, { say: true })] }], said: 'The Every App list could not be read.' };
  }
  const all = v.lines;
  const shown = all.filter((l) => matches(l, v.ui.search));
  const blocks: Rec[] = [toolbarBlock(tools)];
  const note = checkNote(v);
  if (note) blocks.push(note);
  if (v.ui.said) blocks.push({ kind: 'note', id: 'said', text: v.ui.said });
  const at = new Map(all.map((l, i) => [l.id, i + 1]));

  if (!all.length) {
    blocks.push({ kind: 'state', id: 'empty', state: 'empty', title: 'No lines yet', text: 'Add what every app and plugin gets with Add in the toolbar, or say it: "every app gets a search box".' + (v.deleted ? ' Undo brings the last deleted line back.' : '') });
  } else if (!shown.length) {
    blocks.push({ kind: 'state', id: 'none-found', state: 'empty', title: `No line matches "${cut(v.ui.search, 60)}"`, text: 'Search looks in the name, what a line is, its group and who it is for.', actions: [act('clear', 'Clear the search', 'search', { text: '' }, { say: true })] });
  } else if (v.ui.groupBy === 'none') {
    blocks.push({
      kind: 'section', id: 'all', title: 'All lines', badge: shown.length,
      blocks: [{ kind: 'grid', id: 'lines', label: 'The lines', empty: emptyGrid(), columns: columns(narrow, true), rows: shown.map((l) => fitRow(rowOf(l, at.get(l.id)!, all.length, v, true), narrow, true)), count: `${plural(shown.length, 'line')}${shown.length < all.length ? ` of ${all.length}` : ''}` }],
    });
  } else {
    const groups: string[] = [];
    for (const l of shown) if (!groups.includes(l.group)) groups.push(l.group);
    for (const g of groups) {
      const mine = shown.filter((l) => l.group === g);
      const folded = v.ui.folded.includes(g) && !v.ui.search;
      blocks.push({
        kind: 'section', id: gid(g), title: g, badge: mine.length, folded,
        fold: act(`fold-${gid(g)}`, folded ? `Unfold ${g}` : `Fold ${g}`, folded ? 'unfold' : 'fold', { group: g }),
        blocks: folded ? [] : [{ kind: 'grid', id: `lines-${gid(g)}`, label: `${g} lines`, empty: emptyGrid(g), columns: columns(narrow, false), rows: mine.map((l) => fitRow(rowOf(l, at.get(l.id)!, all.length, v, false), narrow, false)) }],
      });
    }
  }

  const line = (id: string) => all.find((l) => l.id === id) ?? null;
  const d = v.ui.dialog;
  const dialog = d?.kind === 'add' ? formDialog(v, null)
    : d?.kind === 'edit' && line(d.line) ? formDialog(v, line(d.line))
      : d?.kind === 'history' && v.history ? historyDialog(v) : null;
  const on = all.filter((l) => l.on).length;
  return { ...base, blocks, dialog, said: `${plural(all.length, 'line')}, ${on} on.${note ? ` ${note.title}.` : ''}` };
}
