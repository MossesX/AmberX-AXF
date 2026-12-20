/**
 * Build Studio's right-click / long-press menu (Brett, Dec 12 2026: "I only want actions that are available where the
 * mouse is clicked … The menu is way too bloated."). The page takes the menu over inside its own root
 * (`data-fx-ctx-ignore`, so the console's menu with its app-wide items never opens here) and shows only what can be
 * done to the exact thing under the pointer: a plan, a step, a build, a build's step, an archive row, a rule, an app row, a column header,
 * a text box, the tab bar or the empty background. Nothing greyed out: what can't be done isn't listed.
 *
 * Every item is a registered action (`build-studio.<verb>:<args…>`, index.tsx), so each is also a console-control@1
 * function (REST /api/console-control, MCP console_control_*, `axf console`, voice).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { MenuItem } from '@console/axf/core';
import { MenuList, MenuScroll, useMenuFit, useRuntime } from '@console/axf/react';
import { buildKey, contributedItems, stepKey } from './anim';
import { slotNow } from './slots';
import { columnsChanged } from './parts';
import { queuePlaces } from './orchorder';
import { modelMenu, openSteps, overTime } from './steprows';
import { settingsSubmenu } from './settingsmenu';
import { MODELS, NONE, PRIORITIES, RULE_SCOPES, STATUSES, STUDIO_MOVES, TYPES, appOptions, byId, getStore, ruleById, type FilterDim, type Item, type Rule, type Status } from './api';

const enc = encodeURIComponent;
export const act = (verb: string, ...args: (string | number)[]) => `build-studio.${verb}${args.length ? ':' + args.map((a) => enc(String(a))).join(':') : ''}`;
type Entry = MenuItem;
const item = (id: string, label: string, icon: string, action: string): Entry => ({ id, label, icon, action } as Entry);
const sub = (id: string, label: string, icon: string, items: Entry[]): Entry[] => (items.length ? [{ id, label, icon, items } as Entry] : []);
const sep = (id: string): Entry => ({ id, separator: true } as Entry);

/** Separators only between groups that have something (never leading, trailing or doubled). */
function groups(...gs: Entry[][]): Entry[] {
  const out: Entry[] = [];
  gs.filter((g) => g.length).forEach((g, i) => { if (i) out.push(sep(`sep-${i}`)); out.push(...g); });
  return out;
}

/* ---------------------------------------------------------------- the grids on screen (for column-header menus) */

export interface GridInfo { label: string; columns: { id: string; label: string; fixed?: boolean; sortable?: boolean }[]; hidden: string[]; sort: { col: string; dir: 1 | -1 } | null }
export const GRIDS = new Map<string, GridInfo>();

/* ---------------------------------------------------------------- what each target offers */

const ARCHIVABLE = new Set<Status>(['planned', 'pending', 'queued', 'failed', 'landed']);

function sendItems(it: Item): Entry[] {
  const next = STUDIO_MOVES[it.status] ?? [];
  const out: Entry[] = [];
  if (next.includes('pending')) out.push(item('send-pending', 'Pending', 'clock', act('send', it.id, 'pending')));
  if (next.includes('queued')) out.push(item('send-queued', 'Queued', 'list', act('send', it.id, 'queued')));
  if (next.includes('queued') || (it.status === 'queued' && !it.emergency)) out.push(item('send-emergency', 'Queued as emergency (front of the queue)', 'zap', act('send', it.id, 'emergency')));
  return it.steps.length || !out.some((x) => x.id !== 'send-pending') ? out : out.filter((x) => x.id === 'send-pending');
}

function recallItems(it: Item): Entry[] {
  const next = STUDIO_MOVES[it.status] ?? [];
  return [
    ...(next.includes('planned') ? [item('recall-planned', it.status === 'failed' ? 'Re-plan (back to planned)' : 'To planned', 'undo', act('recall', it.id, 'planned'))] : []),
    ...(next.includes('pending') && it.status === 'queued' ? [item('recall-pending', 'To pending', 'clock', act('recall', it.id, 'pending'))] : []),
  ];
}

/**
 * A queued build's Queue order submenu (Brett, Dec 18 2026; same idea as Group order): the places 1 to N it may take
 * (N = builds in its queue; emergency sends stay ahead of the rest, so only its own group's places are listed), its
 * place checked, then Move to front / Move to back when it isn't there already. Only on queued builds.
 */
export function queueOrderItems(it: Pick<Item, 'id' | 'status'>, state = getStore().state): Entry[] {
  if (it.status !== 'queued' || !state) return [];
  const live = state.queue.includes(it.id);
  const pl = queuePlaces(live ? state.queue : state.testQueue ?? [], state.items, it.id);
  if (!pl || pl.size < 2) return [];
  const nums = Array.from({ length: pl.last - pl.first + 1 }, (_, i) => pl.first + i)
    .map((n) => item(`q-${n}`, `${n}${n === pl.place ? ' (now)' : ''}`, n === pl.place ? 'check' : 'list', act('queue-to', it.id, n)));
  return sub('queue', 'Queue order', 'list', groups(nums, [
    ...(pl.place > pl.first ? [item('q-front', 'Move to front', 'chevron-up', act('queue-to', it.id, 'front'))] : []),
    ...(pl.place < pl.last ? [item('q-back', 'Move to back', 'chevron-down', act('queue-to', it.id, 'back'))] : []),
  ]));
}

/**
 * Model assignment (Brett, Dec 19 2026), on a plan, a build and every step of either: the Model dialog (every step with
 * the splitter's pick and why; "Select for entire build" / "Select for step"), then the quick picks for what was
 * clicked. Not offered once nothing is left to run (landing, landed), and no quick pick for a step that is running or
 * has run (it keeps its model).
 */
export function modelItems(it: Pick<Item, 'id' | 'model' | 'stage' | 'canAssign'>, st?: Pick<Item['steps'][number], 'id' | 'model' | 'status'>): Entry[] {
  const [open, ...picks] = modelMenu(it, st, MODELS).map((e) => item(e.id, e.label, e.icon, e.action));
  return open ? sub('models', 'Model assignment', 'sparkles', groups([open], picks)) : [];
}

function planMenu(it: Item, where: 'plans' | 'orchestrator'): Entry[] {
  const ed = it.editable;
  const q = it.status === 'queued';
  return groups(
    [where === 'plans' ? item('open', 'Open in the editor', 'edit', act('select', it.id)) : item('details', 'Details', 'info', act('details', it.id)),
      ...(where === 'orchestrator' && ed ? [item('edit', 'Edit in Plans', 'edit', act('select', it.id))] : []),
      ...(where === 'plans' && it.stage !== 'plan' ? [item('details', 'Show in the Orchestrator', 'layers', act('details', it.id))] : [])],
    [...sub('arrow-right', 'Send to…', 'arrow-right', sendItems(it)), ...sub('recall', 'Recall', 'undo', recallItems(it)),
      ...(q ? queueOrderItems(it) : [])],
    modelItems(it),
    ed ? [item('add-step', 'Add a step', 'plus', act('step-add', it.id, 'end')),
      ...sub('type', 'Type', 'list', [...TYPES.map((t) => ({ id: t.id, label: t.label })), { id: NONE, label: 'Not set' }].filter((t) => t.id !== (it.type || NONE)).map((t) => item(`t-${t.id}`, t.label, 'list', act('type', it.id, t.id)))),
      ...sub('app', 'App', 'box', [...appOptions(), { id: NONE, label: 'Not set' }].filter((a) => a.id !== (it.app || NONE)).map((a) => item(`a-${a.id}`, a.label, 'box', act('app', it.id, a.id)))),
      ...sub('priority', 'Priority', 'star', PRIORITIES.filter((p) => p !== it.priority).map((p) => item(`p-${p || 'none'}`, p || 'No priority', 'star', act('priority', it.id, p || 'none')))),
      ...sub('kind', 'Kind of build (rules it reads)', 'shield', RULE_SCOPES.filter((x) => x.id !== 'all').map((x) => item(`k-${x.id}`, x.label, it.scopes.includes(x.id) ? 'check' : 'minus', act('scope', it.id, x.id))))] : [],
    where === 'plans' ? sub('move', 'Move', 'move', [item('up', 'Up', 'chevron-up', act('plan-move', it.id, -1)), item('down', 'Down', 'chevron-down', act('plan-move', it.id, 1)),
      item('top', 'To the top', 'chevron-up', act('plan-move', it.id, 'top')), item('bottom', 'To the bottom', 'chevron-down', act('plan-move', it.id, 'bottom'))]) : [],
    [item('duplicate', 'Duplicate', 'copy', act('duplicate', it.id)), item('copy', 'Copy text', 'copy', act('copy', it.id)),
      ...(it.build?.pr?.url ? [item('pr', `Open PR ${it.build.pr.number ?? ''}`.trim(), 'external', act('open-pr', it.id))] : [])],
    [...(ARCHIVABLE.has(it.status) ? [item('archive', 'Archive', 'box', act('archive', it.id))] : []),
      ...(ed ? [item('remove', 'Remove (undo brings it back)', 'trash', act('remove', it.id))] : [])],
  );
}

function stepMenu(it: Item, stepId: string, where: 'plans' | 'orchestrator'): Entry[] {
  const i = it.steps.findIndex((s) => s.id === stepId);
  const st = it.steps[i];
  if (!st) return [];
  // the step's row: open or close it, or every row of this plan / build (steps.tsx)
  const open = openSteps(getStore().stepsOpen, it.id);
  const rows = sub('rows', 'Rows', 'list', [
    open.includes(st.id) ? item('row-close', 'Collapse this step', 'chevron-up', act('step-row', it.id, st.id, 'closed')) : item('row-open', 'Expand this step', 'chevron-down', act('step-row', it.id, st.id, 'open')),
    ...(open.length < it.steps.length ? [item('rows-open', 'Expand all steps', 'chevron-down', act('steps-rows', it.id, 'open'))] : []),
    ...(open.length ? [item('rows-close', 'Collapse all steps', 'chevron-up', act('steps-rows', it.id, 'closed'))] : []),
  ]);
  // a running step: Kill it, and Keep going once it is over the time cap (the same as the phone pop-up and voice)
  const capMin = getStore().state?.control?.stepCap?.minutes;
  const run = st.status === 'running' && !st.kill ? sub('run', 'This run', 'clock', [
    item('kill', 'Kill it (normal fix or retry path)', 'x', act('step-kill', it.id, st.id)),
    ...(overTime(st, capMin) !== null ? [item('keep', 'Keep going (ask again a cap later)', 'play', act('step-keep', it.id, st.id))] : []),
  ]) : [];
  if (!it.editable || where === 'orchestrator') {
    return groups(run, rows, modelItems(it, st), [item('copy-step', 'Copy text', 'copy', act('copy-step', it.id, st.id))],
      it.editable ? [item('edit-in-plans', 'Edit in Plans', 'edit', act('select', it.id))] : [item('details', 'Build details', 'info', act('details', it.id))]);
  }
  const others = (getStore().state?.items ?? []).filter((x) => x.id !== it.id && x.editable);
  return groups(
    rows,
    [item('edit', 'Edit', 'edit', act('step-edit', it.id, st.id)), item('done', st.done ? 'Mark not done' : 'Mark done', st.done ? 'minus' : 'check-circle', act('step-done', it.id, st.id))],
    sub('add', 'Add a step', 'plus', [item('above', 'Above this one', 'chevron-up', act('step-add', it.id, 'before', st.id)), item('below', 'Below this one', 'chevron-down', act('step-add', it.id, 'after', st.id))]),
    sub('move', 'Move', 'move', [...(i > 0 ? [item('up', 'Up', 'chevron-up', act('step-move', it.id, st.id, -1))] : []),
      ...(i < it.steps.length - 1 ? [item('down', 'Down', 'chevron-down', act('step-move', it.id, st.id, 1))] : []),
      ...(others.length ? [item('to-plan', 'To another plan…', 'move', act('step-move-to', it.id, st.id))] : [])]),
    modelItems(it, st),
    [item('copy-step', 'Copy text', 'copy', act('copy-step', it.id, st.id))],
    [item('archive-step', 'Archive this step', 'box', act('step-archive', it.id, st.id)), item('remove-step', 'Remove (undo brings it back)', 'trash', act('step-remove', it.id, st.id))],
  );
}

function archiveMenu(rowId: string, kind: string): Entry[] {
  return groups(
    [item('open', 'Open (read-only)', 'eye', act('archive-open', rowId))],
    [item('unarchive', 'Unarchive (back to Plans as planned)', 'undo', act('unarchive', rowId)),
      ...sub('arrow-right', 'Send to…', 'arrow-right', [item('pending', 'Pending', 'clock', act('archive-send', rowId, 'pending')), item('queued', 'Queued', 'list', act('archive-send', rowId, 'queued')),
        item('emergency', 'Queued as emergency (front of the queue)', 'zap', act('archive-send', rowId, 'emergency'))])],
    [item('copy', 'Copy text', 'copy', act('archive-copy', rowId))],
    [item('delete', `Delete this ${kind === 'build-record' ? 'build record' : kind} forever…`, 'trash', act('archive-delete', rowId))],
  );
}

function ruleMenu(r: Rule): Entry[] {
  const n = getStore().state?.rules.length ?? 0;
  const scopes = [...RULE_SCOPES.map((x) => ({ id: x.id, label: x.label })), ...r.appliesTo.filter((x) => !RULE_SCOPES.some((k) => k.id === x)).map((x) => ({ id: x, label: x }))];
  return groups(
    [item('edit', 'Edit', 'edit', act('rule-select', r.id)), item('on', r.on ? 'Turn off (builds skip it)' : 'Turn on (builds read it)', r.on ? 'minus' : 'check-circle', act('rule-on', r.id, r.on ? 'off' : 'on'))],
    sub('applies', 'Applies to', 'layers', scopes.map((x) => item(`s-${x.id}`, x.label, r.appliesTo.includes(x.id) ? 'check' : 'minus', act('rule-scope', r.id, x.id)))),
    sub('move', 'Move', 'move', [...(r.order > 1 ? [item('up', 'Earlier', 'chevron-up', act('rule-move', r.id, -1)), item('top', 'First', 'chevron-up', act('rule-move', r.id, 'top'))] : []),
      ...(r.order < n ? [item('down', 'Later', 'chevron-down', act('rule-move', r.id, 1)), item('bottom', 'Last', 'chevron-down', act('rule-move', r.id, 'bottom'))] : [])]),
    [item('copy', 'Copy text', 'copy', act('rule-copy', r.id))],
    [item('remove', 'Delete (undo brings it back)', 'trash', act('rule-remove', r.id))],
  );
}

function filterItems(tab: 'plans' | 'orchestrator'): Entry[] {
  const f = getStore().filters[tab] as string[];
  const opts = tab === 'plans' ? STATUSES.map((s) => ({ id: s.id as string, label: s.label })) : [{ id: 'pending', label: 'Pending' }, { id: 'queued', label: 'Queued' }, { id: 'pipeline', label: 'In the pipeline' }, { id: 'done', label: 'Landed and failed' }];
  return opts.map((o) => item(`f-${o.id}`, o.label, f.includes(o.id) ? 'check' : 'minus', act('filter', tab, o.id)));
}

/** The Plans grid's Type or App filter as check items (nothing checked = every plan passes it). */
function planFilterItems(dim: FilterDim): Entry[] {
  const f = getStore().planFilter[dim];
  const opts = [...(dim === 'type' ? TYPES.map((t) => ({ id: t.id, label: t.label })) : appOptions()), { id: NONE, label: dim === 'type' ? 'No type yet' : 'No app yet' }];
  return [...opts.map((o) => item(`${dim}-${o.id}`, o.label, f.includes(o.id) ? 'check' : 'minus', act(`filter-${dim}`, o.id))),
    ...(f.length ? [item(`${dim}-all`, dim === 'type' ? 'Every type' : 'Every app', 'x', act(`filter-${dim}`, 'all'))] : [])];
}

/** An app row of the By app view: add a feature to it, open or close it, narrow the tab to it. */
function appMenu(id: string): Entry[] {
  const s = getStore();
  const open = s.appsOpen.includes(id);
  const only = s.planFilter.app.includes(id);
  return groups(
    id === NONE ? [] : [item('add-feature', 'Add feature', 'plus', act('add-feature', id))],
    [item('open', open ? 'Close (hide its plans and builds)' : 'Open (its plans and builds)', open ? 'chevron-right' : 'chevron-down', act('app-open', id, open ? 'closed' : 'open'))],
    [item('only', only ? 'Show every app again' : 'Show only this app', only ? 'x' : 'box', only ? act('filter-app', 'all') : act('filter-app', id, 'on'))],
  );
}

function backgroundMenu(tab: string): Entry[] {
  const s = getStore();
  if (tab === 'plans') return groups([item('new', 'New plan', 'plus', act('new-plan'))], s.state?.undo ? [item('undo', `Undo: bring back ${s.state.undoLabel || 'the last removal'}`, 'undo', act('undo'))] : [], [...sub('sliders', 'Show', 'sliders', filterItems('plans')), ...sub('f-type', 'Only the type', 'list', planFilterItems('type')), ...sub('f-app', 'Only the app', 'box', planFilterItems('app')),
    item('by-app', s.byApp ? 'Back to the flat list' : 'By app', s.byApp ? 'list' : 'box', act('by-app', s.byApp ? 'off' : 'on'))], [item('reload', 'Reload', 'refresh', act('reload'))]);
  if (tab === 'orchestrator') {
    const g = GRIDS.get(ORCH);
    return groups([...sub('sliders', 'Show', 'sliders', filterItems('orchestrator')), ...columnsSub(ORCH)],
      g?.sort ? [item('unsort', 'Default order (by status)', 'list', act('sort', ORCH, g.sort.col, 'none'))] : [], [item('reload', 'Reload', 'refresh', act('reload'))]);
  }
  if (tab === 'rules') return groups([item('new', 'New rule', 'plus', act('new-rule'))], s.state?.ruleUndo ? [item('undo', `Undo: bring back ${s.state.ruleUndoLabel || 'the last deleted rule'}`, 'undo', act('rule-undo'))] : [],
    [item('off', s.showOff ? 'Hide the rules that are off' : 'Show the rules that are off too', s.showOff ? 'check' : 'minus', act('rules-show-off'))], [item('reload', 'Reload', 'refresh', act('reload'))]);
  const q = s.query;
  return groups(
    sub('set', 'Source set', 'folder', [{ id: '', label: 'Every set' }, ...(s.archive ? Object.keys(s.archive.counts.sourceSet).map((x) => ({ id: x, label: x })) : [])].map((o) => item(`s-${o.id || 'all'}`, o.label, q.source === o.id ? 'check' : 'minus', act('archive-filter', 'source', o.id || 'all')))),
    sub('kind', 'Kind', 'layers', [['', 'Every kind'], ['plan', 'Plans'], ['step', 'Steps'], ['build-record', 'Build records']].map(([id, label]) => item(`k-${id || 'all'}`, label!, q.kind === id ? 'check' : 'minus', act('archive-filter', 'kind', id || 'all')))),
    q.q || q.source || q.kind ? [item('clear', 'Clear the search and filters', 'x', act('archive-filter', 'clear', 'all'))] : [],
    [item('reload', 'Reload', 'refresh', act('reload'))],
  );
}

const ORCH = 'build-studio.orchestrator';

/** A grid's Columns submenu: every column that can be hidden with a check mark, then Show all and Reset (when they'd change something). */
function columnsSub(grid: string): Entry[] {
  const g = GRIDS.get(grid);
  if (!g) return [];
  const can = g.columns.filter((x) => !x.fixed);
  const hidden = can.filter((x) => g.hidden.includes(x.id));
  const extra = [...(hidden.length ? [item('all', `Show all columns (${hidden.length} hidden)`, 'eye', act('col', grid, '*', 'all'))] : []),
    ...(columnsChanged(grid, g.hidden) ? [item('reset', 'Reset columns', 'undo', act('col', grid, '*', 'reset'))] : [])];
  return sub('cols', 'Columns', 'layout', [...can.map((x) => item(`c-${x.id}`, x.label, g.hidden.includes(x.id) ? 'minus' : 'check', act('col', grid, x.id, 'toggle'))),
    ...(extra.length ? [sep('cols-sep'), ...extra] : [])]);
}

function columnMenu(grid: string, col: string): Entry[] {
  const g = GRIDS.get(grid);
  const c = g?.columns.find((x) => x.id === col);
  if (!g) return [];
  const sorted = g.sort?.col === col ? g.sort.dir : 0;
  const dflt = grid === ORCH ? 'Default order (by status)' : 'Default order';
  return groups(
    c?.sortable ? [...(sorted !== 1 ? [item('asc', `Sort by ${c.label}, A→Z / oldest first`, 'chevron-up', act('sort', grid, col, 'asc'))] : []),
      ...(sorted !== -1 ? [item('desc', `Sort by ${c.label}, Z→A / newest first`, 'chevron-down', act('sort', grid, col, 'desc'))] : []),
      ...(g.sort ? [item('unsort', dflt, 'list', act('sort', grid, col, 'none'))] : [])] : g.sort ? [item('unsort', dflt, 'list', act('sort', grid, g.sort.col, 'none'))] : [],
    [...(c && !c.fixed ? [item('hide', `Hide ${c.label}`, 'minus', act('col', grid, col, 'hide'))] : []), ...columnsSub(grid)],
  );
}

const TEXT = 'textarea, input[type="text"], input[type="search"], input:not([type])';
let textEl: HTMLTextAreaElement | HTMLInputElement | null = null;
export const lastText = () => textEl;
function textMenu(el: HTMLTextAreaElement | HTMLInputElement): Entry[] {
  textEl = el;
  const selected = (el.selectionEnd ?? 0) > (el.selectionStart ?? 0);
  const editable = !el.readOnly && !el.disabled;
  return groups(
    [...(selected && editable ? [item('cut', 'Cut', 'cut', act('text', 'cut'))] : []), ...(selected ? [item('copy', 'Copy', 'copy', act('text', 'copy'))] : []),
      ...(editable && typeof navigator.clipboard?.readText === 'function' ? [item('paste', 'Paste', 'paste', act('text', 'paste'))] : [])],
    el.value ? [item('all', 'Select all', 'type', act('text', 'select-all'))] : [],
  );
}

/** A step slot (its badge or its row in the slots dialog): open it in the dialog, fold it, open its build. */
function slotMenu(n: number, inDialog: boolean): Entry[] {
  const v = slotNow(n);
  if (!v) return [];
  return groups(
    [inDialog ? item('slot-fold', 'Open or fold this slot', 'chevron-down', act('slot-expand', n)) : item('slots', 'Every slot (this one open)', 'layers', act('slots', n))],
    v.free ? [] : [item('slot-build', `Open ${v.title}`, 'info', act('slot-build', n))],
  );
}

/** Items other plugins add for what was clicked (anim.ts: build-studio.menus@1 and the animations provider). */
const statusOf = (kind: string, a: string, b: string): string | null => {
  if (kind === 'plan' || kind === 'build') { const it = byId(a); return it ? buildKey(it.status) : null; }
  if (kind === 'step' || kind === 'bstep') { const st = byId(a)?.steps.find((x) => x.id === b); return st ? stepKey(st.status) : null; }
  if (kind === 'slot') return slotNow(Number(a))?.status ?? null;
  return null;
};
function withContributions(own: Entry[], kind: string, a: string, b: string): Entry[] {
  const status = statusOf(kind, a, b);
  const extra = (status ? contributedItems({ kind: 'status', status }) : kind === 'bg' ? contributedItems({ kind: 'page', page: a }) : []) as Entry[];
  return extra.length ? groups(own, extra) : own;
}

const TABS: [string, string, string][] = [['plans', 'Plans', 'branch'], ['orchestrator', 'Orchestrator', 'layers'], ['archive', 'Archive', 'box'], ['rules', 'Rules', 'shield']];

/** The Settings submenu every menu ends with (settingsmenu.ts): the quick settings picked, the settings screens, Customize menu. */
function settingsGroup(): Entry[] {
  const s = getStore();
  return [settingsSubmenu({ tab: s.tab, control: s.state?.control, showOff: s.showOff, byApp: s.byApp, pipeline: s.state?.pipeline }, s.quick)];
}

/** The menu for the element under the pointer (the closest target wins), with the Settings submenu last. */
export function menuFor(el: Element): Entry[] {
  return groups(targetMenu(el), settingsGroup());
}

function targetMenu(el: Element): Entry[] {
  const text = el.closest(TEXT) as HTMLTextAreaElement | HTMLInputElement | null;
  if (text) return textMenu(text);
  const head = el.closest('[data-fx-ctx-target^="axf-grid-header:"]');
  if (head) return columnMenu(head.getAttribute('data-fx-ctx-target')!.slice('axf-grid-header:'.length), head.getAttribute('data-fx-ctx-payload') ?? '');
  // a page element names its target (`data-bs-ctx="plan|<id>"`); a grid row names it through the grid (`bs-plan` + payload)
  const own = el.closest('[data-bs-ctx], [data-fx-ctx-target^="bs-"]');
  const t = !own ? '' : own.hasAttribute('data-bs-ctx') ? own.getAttribute('data-bs-ctx') ?? '' : `${own.getAttribute('data-fx-ctx-target')!.slice(3)}|${own.getAttribute('data-fx-ctx-payload') ?? ''}`;
  const [kind = '', a = '', b = ''] = t.split('|');
  return withContributions(ownMenu(kind, a, b, el), kind, a, b);
}

function ownMenu(kind: string, a: string, b: string, el: Element): Entry[] {
  switch (kind) {
    case 'plan': { const it = byId(a); return it ? planMenu(it, 'plans') : []; }
    case 'build': { const it = byId(a); return it ? planMenu(it, 'orchestrator') : []; }
    case 'step': { const it = byId(a); return it ? stepMenu(it, b, 'plans') : []; }
    case 'bstep': { const it = byId(a); return it ? stepMenu(it, b, 'orchestrator') : []; }
    case 'slot': return slotMenu(Number(a), !!el.closest('.axp-bs-slotsdlg'));
    case 'archive': return archiveMenu(a, b);
    case 'app': return appMenu(a);
    case 'rule': { const r = ruleById(a); return r ? ruleMenu(r) : []; }
    case 'tabs': return TABS.filter(([id]) => id !== getStore().tab).map(([id, label, icon]) => item(`tab-${id}`, `Go to ${label}`, icon, act('tab', id)));
    case 'bg': return a === 'slots' ? [] : backgroundMenu(a);
    default: return [];
  }
}

/* ---------------------------------------------------------------- the menu host */

interface Open { x: number; y: number; items: Entry[] }

let opener: ((el: Element, x: number, y: number) => void) | null = null;
/** Open the menu of `el`'s target under a button (the "more" buttons on a row or a step). */
export function openMenuFor(el: Element) { const r = el.getBoundingClientRect(); opener?.(el, r.left, r.bottom); }

/**
 * The page's root: takes the right-click and the touch long-press inside it and shows the target's menu. The console's
 * own menu never opens in here; outside it, nothing changes.
 */
export function ContextRoot({ children, className }: { children: ReactNode; className?: string }) {
  const rt = useRuntime();
  const [open, setOpen] = useState<Open | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const press = useRef<{ t: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean } | null>(null);
  useMenuFit(box, 'point', () => open && { left: open.x, right: open.x, top: open.y, bottom: open.y }, {}, [open]);

  const show = (el: Element, x: number, y: number) => {
    const items = menuFor(el);
    setOpen(items.length ? { x, y, items } : null);
    return items.length > 0;
  };
  useEffect(() => { opener = (el, x, y) => { show(el, x, y); }; return () => { opener = null; }; });
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    const gone = () => setOpen(null);
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key);
    window.addEventListener('blur', gone);
    window.addEventListener('resize', gone);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key); window.removeEventListener('blur', gone); window.removeEventListener('resize', gone); };
  }, [open]);

  return (
    <div ref={ref} className={className} data-fx-ctx-ignore=""
      onContextMenu={(e) => {
        if (press.current?.fired) { e.preventDefault(); return; }
        const el = e.target as Element;
        // a text box keeps the browser's own menu only when there's nothing of ours to offer
        if (show(el, e.clientX, e.clientY) || !el.closest(TEXT)) e.preventDefault();
      }}
      onPointerDown={(e) => {
        if (e.pointerType !== 'touch') return;
        const el = e.target as Element, x = e.clientX, y = e.clientY;
        if (press.current) clearTimeout(press.current.t);
        press.current = { x, y, fired: false, t: setTimeout(() => { if (press.current) press.current.fired = show(el, x, y); }, rt.behavior().interaction.longPressMs) };
      }}
      onPointerMove={(e) => { const p = press.current; if (p && !p.fired && Math.hypot(e.clientX - p.x, e.clientY - p.y) > Math.max(6, rt.behavior().interaction.dragThreshold)) { clearTimeout(p.t); press.current = null; } }}
      onPointerUp={() => { const p = press.current; if (p && !p.fired) { clearTimeout(p.t); press.current = null; } }}
      onPointerCancel={() => { if (press.current) clearTimeout(press.current.t); press.current = null; }}
      onClickCapture={(e) => {
        // the long-press that opened a menu must not also click what was under the finger
        if (press.current?.fired) { e.preventDefault(); e.stopPropagation(); press.current = null; return; }
        // a grid's own "Columns" button opens this page's column menu, not the console's
        const more = (e.target as Element).closest('.axf-grid-head > .fx-iconbtn');
        if (more) {
          e.preventDefault(); e.stopPropagation();
          const grid = more.closest('[data-axf-grid]')?.getAttribute('data-axf-grid') ?? '';
          const items = columnMenu(grid, '');
          const r = more.getBoundingClientRect();
          setOpen(items.length ? { x: r.left, y: r.bottom, items } : null);
        }
      }}>
      {children}
      {open && (
        <div ref={box} className="fx-ctx fx-popover axp-bs-ctx" style={{ left: open.x, top: open.y }} role="presentation" onContextMenu={(e) => e.preventDefault()}>
          <MenuScroll box={box}><MenuList items={open.items} onDone={() => setOpen(null)} /></MenuScroll>
        </div>
      )}
    </div>
  );
}
