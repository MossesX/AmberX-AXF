/**
 * Fixer watch: what the page remembers about the plan tree, the actions that change it, and the row's right-click menu.
 *
 * The page's own state is keyed by node id and lives outside the folded document, so it survives a snapshot and a
 * reconnect: which branches are collapsed, which rows have their details open, which row is selected, which tab is
 * shown. One small store holds it (`tree`), the tree and the toolbar read it with `useTree`, and every change goes
 * through an action, so the same press works from the screen, the right-click menu, the toolbar asset, the API, MCP
 * and the CLI (plugin-commands@1 exposes every registered action):
 *
 *   fixer-watch.open                      open the page
 *   fixer-watch.tab:<terminal|plain|tree> show a tab
 *   fixer-watch.expand:<id>               open a branch            fixer-watch.collapse:<id>      close it
 *   fixer-watch.expand-below:<id>         open it and all under it
 *   fixer-watch.expand-all                open every branch        fixer-watch.collapse-all       close every branch
 *   fixer-watch.select:<id>               select a row (and bring it into view; '' clears)
 *   fixer-watch.details:<id>              open or close a row's inline details
 *   fixer-watch.show-in-terminal:<id>     the Terminal tab, scrolled to where the row started
 *   fixer-watch.copy:<title|commands|output|id>:<id>
 *
 * From the right-click menu the row id arrives as the context payload instead of an argument.
 */
import { useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import type { MenuEntry } from '@console/axf/core/engines/windows';
import { branchIds, emptyState, type FixerNode, type FixerState } from './fixerRun';

export const VIEW_ID = 'fixer-watch';
export const ROW_TARGET = 'fixer-watch-row';
export const TABS = ['terminal', 'plain', 'tree'] as const;
export type Tab = (typeof TABS)[number];
export const isTab = (v: unknown): v is Tab => typeof v === 'string' && (TABS as readonly string[]).includes(v);

export interface TreeState {
  collapsed: ReadonlySet<string>;
  open: ReadonlySet<string>;
  selected: string;
  tab: Tab;
  /** the terminal position asked for by "Show in terminal": a seq, and a counter so asking twice scrolls twice */
  jump: { seq: number; n: number } | null;
  /** the row to bring into view, with the same counter */
  reveal: { id: string; n: number } | null;
}

let state: TreeState = { collapsed: new Set(), open: new Set(), selected: '', tab: 'tree', jump: null, reveal: null };
/** The folded document the page shows now: the actions read rows from it. */
let doc: FixerState = emptyState();
const listeners = new Set<() => void>();
let counter = 0;

function set(next: Partial<TreeState>): void {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn());
}

const withId = (s: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> => {
  if (s.has(id) === on) return s;
  const out = new Set(s);
  if (on) out.add(id); else out.delete(id);
  return out;
};

const nodeOf = (id: string): FixerNode | undefined => doc.nodes.find((n) => n.id === id);

/** `id` and every row under it. */
function branch(id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i += 1) for (const n of doc.nodes) if (n.parent === out[i]) out.push(n.id);
  return out;
}

/** Every row above `id`, nearest first. */
function ancestors(id: string): string[] {
  const out: string[] = [];
  let at = nodeOf(id)?.parent ?? '';
  while (at && !out.includes(at)) { out.push(at); at = nodeOf(at)?.parent ?? ''; }
  return out;
}

export const tree = {
  get: (): TreeState => state,
  subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  /** The page hands over the document it shows; ids that are gone are forgotten when the run changes. */
  setDoc(next: FixerState): void {
    const other = next.run.id !== doc.run.id;
    doc = next;
    if (other && (state.collapsed.size || state.open.size || state.selected)) set({ collapsed: new Set(), open: new Set(), selected: '', jump: null, reveal: null });
  },
  setTab(tab: Tab): void { if (tab !== state.tab) set({ tab }); },
  expand(id: string): void { set({ collapsed: withId(state.collapsed, id, false) }); },
  collapse(id: string): void { set({ collapsed: withId(state.collapsed, id, true) }); },
  toggle(id: string): void { set({ collapsed: withId(state.collapsed, id, !state.collapsed.has(id)) }); },
  expandBelow(id: string): void {
    const out = new Set(state.collapsed);
    for (const b of branch(id)) out.delete(b);
    set({ collapsed: out });
  },
  expandAll(): void { if (state.collapsed.size) set({ collapsed: new Set() }); },
  collapseAll(): void { set({ collapsed: new Set(branchIds(doc)) }); },
  /** Select a row and make sure it can be seen: every branch above it opens. */
  select(id: string): boolean {
    if (!id) { set({ selected: '' }); return true; }
    if (!nodeOf(id)) return false;
    const out = new Set(state.collapsed);
    for (const a of ancestors(id)) out.delete(a);
    counter += 1;
    set({ selected: id, collapsed: out, tab: 'tree', reveal: { id, n: counter } });
    return true;
  },
  details(id: string, on?: boolean): void { set({ open: withId(state.open, id, on ?? !state.open.has(id)), selected: id }); },
  showInTerminal(id: string): boolean {
    const n = nodeOf(id);
    if (!n) return false;
    counter += 1;
    set({ tab: 'terminal', jump: { seq: n.seq, n: counter }, selected: id });
    return true;
  },
  /** What a copy action puts on the clipboard, '' when the row has none of it. */
  textOf(what: string, id: string): string {
    const n = nodeOf(id);
    if (!n) return '';
    if (what === 'title') return n.title;
    if (what === 'commands') return n.detail.commands.join('\n');
    if (what === 'output') return n.detail.output;
    return what === 'id' ? n.id : '';
  },
};

/** The tree's state, live. */
export function useTree(): TreeState {
  return useSyncExternalStore(tree.subscribe, tree.get, tree.get);
}

/** The row's right-click menu (context target `fixer-watch-row`, payload = the row id). */
export const rowMenu: MenuEntry[] = [
  { id: 'fixer-watch.row.details', label: 'Show or hide details', icon: 'info', action: 'fixer-watch.details' },
  { id: 'fixer-watch.row.terminal', label: 'Show in terminal', icon: 'terminal', action: 'fixer-watch.show-in-terminal' },
  { id: 'fixer-watch.row.sep-1', separator: true },
  { id: 'fixer-watch.row.expand', label: 'Expand this branch', icon: 'chevron-down', action: 'fixer-watch.expand' },
  { id: 'fixer-watch.row.expand-below', label: 'Expand everything under it', icon: 'layers', action: 'fixer-watch.expand-below' },
  { id: 'fixer-watch.row.collapse', label: 'Collapse this branch', icon: 'chevron-right', action: 'fixer-watch.collapse' },
  { id: 'fixer-watch.row.sep-2', separator: true },
  { id: 'fixer-watch.row.expand-all', label: 'Expand all', icon: 'maximize', action: 'fixer-watch.expand-all' },
  { id: 'fixer-watch.row.collapse-all', label: 'Collapse all', icon: 'minimize', action: 'fixer-watch.collapse-all' },
  { id: 'fixer-watch.row.sep-3', separator: true },
  { id: 'fixer-watch.row.copy', label: 'Copy', icon: 'copy', items: [
    { id: 'fixer-watch.row.copy-title', label: 'Title', action: 'fixer-watch.copy:title' },
    { id: 'fixer-watch.row.copy-commands', label: 'Commands', action: 'fixer-watch.copy:commands' },
    { id: 'fixer-watch.row.copy-output', label: 'Output', action: 'fixer-watch.copy:output' },
    { id: 'fixer-watch.row.copy-id', label: 'Row id', action: 'fixer-watch.copy:id' },
  ] },
];

const COPY_WORDS: Record<string, string> = { title: 'title', commands: 'commands', output: 'output', id: 'row id' };

/** Register the page's actions (called once, from the plugin's `register`). */
export function registerActions(rt: AxfRuntime): void {
  const TITLE = 'Fixer Watch';
  /** The row an action is about: its argument, else the right-click payload. */
  const row = (args: string[], payload?: string): string => (args[0] ?? payload ?? '').trim();
  const known = (id: string): boolean => { if (id && nodeOf(id)) return true; rt.toast(id ? `No row ${id} in this run.` : 'Name a row id.', 'warning', TITLE); return false; };

  rt.actions.register('fixer-watch.open', () => rt.navigate(VIEW_ID), { label: 'Open Fixer Watch' });
  rt.actions.register('fixer-watch.tab', ([tab]) => { if (isTab(tab)) { tree.setTab(tab); rt.navigate(VIEW_ID); } else rt.toast('Tabs: terminal, plain or tree.', 'warning', TITLE); },
    { label: 'Fixer Watch: show a tab (terminal, plain or tree)', params: true });
  rt.actions.register('fixer-watch.expand', (args, ctx) => { const id = row(args, ctx.payload); if (known(id)) tree.expand(id); }, { label: 'Fixer Watch: expand a branch of the plan tree', params: true });
  rt.actions.register('fixer-watch.collapse', (args, ctx) => { const id = row(args, ctx.payload); if (known(id)) tree.collapse(id); }, { label: 'Fixer Watch: collapse a branch of the plan tree', params: true });
  rt.actions.register('fixer-watch.expand-below', (args, ctx) => { const id = row(args, ctx.payload); if (known(id)) tree.expandBelow(id); }, { label: 'Fixer Watch: expand a branch and everything under it', params: true });
  rt.actions.register('fixer-watch.expand-all', () => tree.expandAll(), { label: 'Fixer Watch: expand all' });
  rt.actions.register('fixer-watch.collapse-all', () => tree.collapseAll(), { label: 'Fixer Watch: collapse all' });
  rt.actions.register('fixer-watch.select', (args, ctx) => { const id = row(args, ctx.payload); if (!id) tree.select(''); else if (known(id)) tree.select(id); }, { label: 'Fixer Watch: select a row of the plan tree', params: true });
  rt.actions.register('fixer-watch.details', (args, ctx) => { const id = row(args, ctx.payload); if (known(id)) tree.details(id); }, { label: 'Fixer Watch: show or hide a row\'s details', params: true });
  rt.actions.register('fixer-watch.show-in-terminal', (args, ctx) => { const id = row(args, ctx.payload); if (known(id)) tree.showInTerminal(id); }, { label: 'Fixer Watch: show a row in the terminal', params: true });
  rt.actions.register('fixer-watch.copy', (args, ctx) => {
    const what = args[0] ?? 'title';
    const id = (args[1] ?? ctx.payload ?? '').trim();
    if (!known(id)) return;
    const text = tree.textOf(what, id);
    if (!text) { rt.toast(`This row has no ${COPY_WORDS[what] ?? what}.`, 'info', TITLE); return; }
    void navigator.clipboard?.writeText(text).then(() => rt.toast(`Copied the ${COPY_WORDS[what] ?? what}.`, 'success', TITLE), () => rt.toast('Could not copy: the browser refused the clipboard.', 'danger', TITLE));
  }, { label: 'Fixer Watch: copy a row\'s title, commands, output or id', params: true });
}
