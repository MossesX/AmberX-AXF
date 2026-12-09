/**
 * Plan Studio 2.0's context menus (Brett, Dec 7 2026: "New context menus for the Build orchestrator and Plan Studio:
 * every action, only what fits where you right-click. Use submenus where they make sense, like Move to, Orchestrator,
 * Emergency").
 *
 * The menus are data: a context-menu asset in ../assets/context-menu/ with one list per thing that can be
 * right-clicked (or long-pressed):
 *   axp-plan-studio-2-plan   a plan
 *   axp-plan-studio-2-item   anything else in the tree: a section, a step, a note, a list, a list item, and the rows
 *                            the orchestrator filed under a sent plan
 * Every row carries the one target `axp-plan-studio-2-item` (payload = the item's id); which list it gets is decided
 * here from the item's kind. Three assets ship (UI Review options, ui-choices@1): `grouped` (short list, submenus),
 * `strip` (icon strip on top) and `sections` (everything in ruled sections). The one in use is the setting
 * `plan-studio-2.contextMenu` (action `plan-studio-2.menu-layout:<grouped|strip|sections>`).
 *
 * This file is the runtime contribution: when a menu opens it reads the item from the tree the page already holds
 * and keeps only what fits (`resolveMenu`):
 *   - an item's `when` is a list of facts that must all hold (`checkable !done`, `live-failed|live-ci`); the facts of
 *     a row are `itemFacts` below
 *   - `{build}` in an action is the build the row's plan was sent as
 *   - an item whose action is not registered here (the orchestrator or the gate switched off) is left out
 *   - a submenu left empty, and a rule with nothing on one side, is left out
 * The server still decides: an action that no longer fits is refused with the reason.
 *
 * Actions this file adds (each also runs on the selected row, or on `:<item>`):
 *   plan-studio-2.set-status:<idea|draft|active|parked|done>   plan-studio-2.set-model:<Fable|Opus|empty = any>
 *   plan-studio-2.move-top   plan-studio-2.collapse-item:<1|0>
 *   plan-studio-2.emergency  person-only: menus and buttons run it on Brett's own tap; no console command, MCP tool,
 *                            CLI or voice call can, and the server refuses anything but his signed-in session.
 * Skip CI (`gate.ci-skip`) and the build's emergency actions belong to the gate and the orchestrator: the menu shows
 * them on a sent plan while those are installed.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import grouped from '../assets/context-menu/plan-studio-2-menu-grouped.json';
import strip from '../assets/context-menu/plan-studio-2-menu-strip.json';
import sections from '../assets/context-menu/plan-studio-2-menu-sections.json';
import { CTX_TARGET, editItem, moveItem, selectedId, sendToEmergency, setCollapsed, treeState } from './api';
import * as tc from './tree-core.mjs';
import type { Item, Live, State } from './tree-core.mjs';

type Rt = Parameters<NonNullable<AxfWebLibrary['register']>>[0];
type Contribution = NonNullable<AxfWebLibrary['contextMenu']>[number];
export type MenuEntry = Contribution['items'][number];
/** A menu item as the asset writes it: a menu entry plus `when` (the facts it needs). */
export type MenuSource = { id: string; label?: string; icon?: string; action?: string; separator?: boolean; place?: string; when?: string; items?: MenuSource[] };
type MenuAsset = { data: { targets: Record<string, MenuSource[]> } };

export const PLAN_LIST = 'axp-plan-studio-2-plan';
export const ITEM_LIST = CTX_TARGET;
export const MENU_KEY = 'plan-studio-2.contextMenu';
export const MENU_LAYOUTS = ['grouped', 'strip', 'sections'] as const;
export type MenuLayout = (typeof MENU_LAYOUTS)[number];
export const MENU_LAYOUT_LABEL: Record<MenuLayout, string> = { grouped: 'Short list, submenus', strip: 'Icon strip on top', sections: 'Everything in sections' };
const ASSETS: Record<MenuLayout, MenuAsset> = { grouped: grouped as MenuAsset, strip: strip as MenuAsset, sections: sections as MenuAsset };
export const menuLayout = (v: unknown): MenuLayout => ((MENU_LAYOUTS as readonly string[]).includes(String(v)) ? (v as MenuLayout) : 'grouped');
/** The items a layout's asset lists for a plan or for any other row, as written (before anything is left out). */
export const menuSource = (layout: MenuLayout, list: string): MenuSource[] => ASSETS[layout].data.targets[list] ?? [];

/* ------------------------------------------------------------------ what fits (pure) */

/** Does `when` hold? Words are facts that must all be there; `a|b` is either; `!a` is not there. Empty = always. */
export function fits(when: string | undefined, facts: ReadonlySet<string>): boolean {
  return (when ?? '').split(/\s+/).filter(Boolean).every((word) => {
    const not = word.startsWith('!');
    const any = (not ? word.slice(1) : word).split('|').some((f) => facts.has(f));
    return not ? !any : any;
  });
}

/**
 * The menu of one row: the asset's items that fit its facts, with `{name}` in each action filled in from `vars`,
 * without items whose action `has` does not know, without empty submenus and without stray rules.
 */
export function resolveMenu(items: MenuSource[], facts: ReadonlySet<string>, vars: Record<string, string>, has: (action: string) => boolean): MenuEntry[] {
  const out: MenuSource[] = [];
  for (const { when, ...item } of items) {
    if (!fits(when, facts)) continue;
    if (item.separator) { out.push(item); continue; }
    if (item.items) {
      const kids = resolveMenu(item.items, facts, vars, has) as MenuSource[];
      if (kids.length) out.push({ ...item, items: kids });
      continue;
    }
    const action = (item.action ?? '').replace(/\{(\w+)\}/g, (_, k: string) => encodeURIComponent(vars[k] ?? ''));
    if (!action || !has(action.split(':')[0] ?? '')) continue;
    out.push({ ...item, action });
  }
  // a rule only between two items: none first, none last, never two in a row
  const tidy = out.filter((x, i) => !x.separator || (i > 0 && !out[i - 1]?.separator));
  while (tidy[tidy.length - 1]?.separator) tidy.pop();
  return tidy as MenuEntry[];
}

/** The sent state a row shows: its own, else that of the nearest item above it that was sent. */
export function sentOf(state: State, item: Item): Live | null {
  if (item.live) return item.live;
  for (const a of [...tc.ancestors(state, item.id)].reverse()) if (a.live) return a.live;
  return null;
}

/** The facts of one row of the tree. */
export function itemFacts(state: State, item: Item): Set<string> {
  const f = new Set<string>([item.kind]);
  const sibs = tc.children(state, item.parent);
  const at = sibs.findIndex((x) => x.id === item.id);
  if (at <= 0) f.add('first');
  if (at === sibs.length - 1) f.add('last');
  if (item.parent) f.add('child');
  if (tc.children(state, item.id).length) f.add('parent');
  if (item.collapsed) f.add('collapsed');
  if (tc.CHECKABLE.has(item.kind)) f.add('checkable');
  if (item.done) f.add('done');
  if (item.locked) f.add('locked');
  if (item.origin === 'orchestrator') f.add('orch');
  if (item.status) f.add(`status-${item.status}`);
  f.add(`model-${item.model || 'any'}`);
  const live = sentOf(state, item);
  if (live) {
    f.add('sent'); f.add(`live-${live.state}`);
    if (live.held) f.add('held');
    if (live.emergency) f.add('emergency');
  }
  return f;
}

/* ------------------------------------------------------------------ registration */

/** Links this plugin adds to other menus (they leave with the plugin). The rows' own menu is `registerContextMenu`. */
export const contextMenu: Contribution[] = [
  { id: 'plan-studio-2.ctx.default', target: 'default', order: 41, items: [{ id: 'plan-studio-2.ctx.open', label: 'Plan Studio 2.0', icon: 'branch', action: 'nav:plan-studio-2' }] },
];

const T = 'Plan Studio 2.0';
type Said = { say?: string; ok: boolean; error?: string };

/** Registers the rows' menu and the actions it adds. */
export function registerContextMenu(rt: Rt): void {
  const has = (id: string) => !!rt.actions.get(id);
  const say = (p: Promise<Said>, kind: 'success' | 'info' = 'success') => p.then((r) => rt.toast(r.say ?? (r.ok ? 'Done.' : r.error ?? 'That did not work.'), r.ok ? kind : 'danger', T), (e: Error) => rt.toast(e.message, 'danger', T));
  /** The item an action is about: the context-menu payload, else the action's argument, else the selected row. */
  const need = (args: string[], ctx?: { payload?: string }): Item | null => {
    const s = treeState();
    let ref = ctx?.payload ?? '';
    if (!ref && args.length) { try { ref = decodeURIComponent(args.join(':')); } catch { ref = args.join(':'); } }
    const it = s ? (ref.trim() ? tc.resolve(s, ref.trim()) : tc.byId(s, selectedId() ?? '')) : null;
    if (!it) rt.toast('Say which item (right-click a row, or give its name).', 'warning', T);
    return it;
  };

  rt.actions.register('plan-studio-2.menu-layout', ([arg = '']) => {
    const id = decodeURIComponent(arg).trim();
    if (!(MENU_LAYOUTS as readonly string[]).includes(id)) { rt.toast(`Menu layouts: ${MENU_LAYOUTS.join(', ')}.`, 'warning', T); return; }
    rt.settings.set(MENU_KEY, id); rt.toast(`Plan menus: ${MENU_LAYOUT_LABEL[id as MenuLayout]}`, 'success', T);
  }, { label: 'Plan Studio 2.0: how the right-click menus are laid out (grouped, strip, sections)', params: true });

  rt.actions.register('plan-studio-2.set-status', ([status = '', ...rest], ctx) => {
    const st = decodeURIComponent(status) as tc.Status;
    if (!st || !(tc.STATUSES as readonly string[]).includes(st)) { rt.toast(`Statuses: ${tc.STATUSES.filter(Boolean).join(', ')}.`, 'warning', T); return; }
    const it = need(rest, ctx); if (it) void say(editItem(it.id, { status: st }));
  }, { label: 'Plan Studio 2.0: set an item\'s status (idea, draft, active, parked, done)', params: true, searchable: false, effect: 'write' });

  rt.actions.register('plan-studio-2.set-model', ([model = '', ...rest], ctx) => {
    const m = decodeURIComponent(model);
    if (m && !(tc.MODELS as readonly string[]).includes(m)) { rt.toast(`Models: ${tc.MODELS.filter(Boolean).join(', ')}, or none for any.`, 'warning', T); return; }
    const it = need(rest, ctx); if (it) void say(editItem(it.id, { model: m }));
  }, { label: 'Plan Studio 2.0: set a step\'s model (Fable, Opus, or none for any)', params: true, searchable: false, effect: 'write' });

  rt.actions.register('plan-studio-2.move-top', (args, ctx) => { const it = need(args, ctx); if (it) void say(moveItem(it.id, null), 'info'); },
    { label: 'Plan Studio 2.0: move the item to the top level', searchable: false, effect: 'write' });

  rt.actions.register('plan-studio-2.collapse-item', ([fold = '1', ...rest], ctx) => { const it = need(rest, ctx); if (it) setCollapsed([it.id], fold !== '0'); },
    { label: 'Plan Studio 2.0: collapse or expand one item', params: true, searchable: false, effect: 'write' });

  // personOnly: Brett's own tap. The server takes it from his signed-in console session only (403 for anything else).
  rt.actions.register('plan-studio-2.emergency', (args, ctx) => {
    const it = need(args, ctx);
    if (!it || !window.confirm(`Send “${it.title}” as an emergency build? It skips the line, builds in the 2 emergency slots and lands first.`)) return;
    void say(sendToEmergency(it.id));
  }, { label: 'Send a plan as an emergency build', searchable: false, personOnly: true, effect: 'write' });

  rt.contextExtras.set(CTX_TARGET, (_t, payload) => {
    const s = treeState();
    const it = s && payload ? tc.byId(s, payload) : null;
    if (!s || !it) return [];
    const layout = menuLayout(rt.settings.get(MENU_KEY));
    return resolveMenu(menuSource(layout, it.kind === 'plan' ? PLAN_LIST : ITEM_LIST), itemFacts(s, it), { build: sentOf(s, it)?.build ?? '' }, has);
  });
}
