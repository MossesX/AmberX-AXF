/**
 * The Build orchestrator's context menus (Brett, Dec 7 2026: "New context menus for the Build orchestrator and Plan
 * Studio: every action, only what fits where you right-click. Use submenus where they make sense, like Move to,
 * Orchestrator, Emergency").
 *
 * The menus are data: a context-menu asset in ../assets/context-menu/ with one target per thing that can be
 * right-clicked (or long-pressed):
 *   axf-orchestrator-build   a build: a row of the builds table or the merge queue, its detail, its card
 *   axf-orchestrator-step    a step of a build (payload `<build>/<step>`)
 *   axf-orchestrator-queue   the table itself (payload = the grid's id): what is done to the line, not to one build
 * Three assets ship (UI Review options, ui-choices@1): `grouped` (short list, submenus), `strip` (icon strip on top) and
 * `sections` (everything in ruled sections). The one in use is the setting `build-orchestrator.contextMenu`
 * (action `build-orchestrator.menu-layout:<grouped|strip|sections>`).
 *
 * This file is the runtime contribution: when a menu opens it reads the thing's state from the rows the table already
 * loaded and keeps only what fits (`resolveMenu`):
 *   - an item's `when` is a list of facts that must all hold (`p2 failed`, `!landed`, `pending|split`); the facts of a
 *     build, a step and the table are `buildFacts`, `stepFacts` and `queueFacts` below
 *   - `{build}` and `{step}` in an action are filled in from what was right-clicked
 *   - an item whose action is not registered here (a plugin that is switched off) is left out
 *   - a submenu left empty, and a rule with nothing on one side, is left out
 * The server still decides: an action that does not fit where the build is by then is refused with the reason.
 *
 * Person-only actions (menus and buttons run them on Brett's own tap; no console command, MCP tool, CLI or voice call
 * can, and the server refuses anything but his signed-in session):
 *   gate.ci-skip:<build>                          Skip CI for the head the build's open PR has now (ci-skip@1,
 *                                                 framework/spec/CI-SKIP.md: one head, asked for by a person)
 *   build-orchestrator.emergency:<send|clear|list>:<build>
 * Other actions this file adds (the same calls as the table's buttons, REST and MCP):
 *   build-orchestrator.act:<queue|hold|stop|release|retry|rebuild|run-ci|land|cancel|archive>:<build>[:<step>]
 *   build-orchestrator.clash:<run-all|defer>:<build>   .step-model:<build>:<step>:<Fable|Opus>
 *   build-orchestrator.step-done:<build>:<step>:<1|0>   .open-pr:<build>[:<step>]   .copy-id:<build>[:<step>]
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { pluginApi, pluginProviding } from '@console/plugins';
import grouped from '../assets/context-menu/build-orchestrator-menu-grouped.json';
import strip from '../assets/context-menu/build-orchestrator-menu-strip.json';
import sections from '../assets/context-menu/build-orchestrator-menu-sections.json';
import { MERGE_QUEUE, canSendEmergency, type StepRow, type TableRow } from './status-table-core.mjs';
import { waitingToMerge } from './pipeline-view-core.mjs';

type Rt = Parameters<NonNullable<AxfWebLibrary['register']>>[0];
type Contribution = NonNullable<AxfWebLibrary['contextMenu']>[number];
export type MenuEntry = Contribution['items'][number];
/** A menu item as the asset writes it: a menu entry plus `when` (the facts it needs). */
export type MenuSource = { id: string; label?: string; icon?: string; action?: string; separator?: boolean; place?: string; when?: string; items?: MenuSource[] };
type MenuAsset = { data: { targets: Record<string, MenuSource[]> } };
type Api = { call<T>(path: string): Promise<T>; post<T>(path: string, body?: unknown): Promise<T> };

export const BUILD_TARGET = 'axf-orchestrator-build';
export const STEP_TARGET = 'axf-orchestrator-step';
export const QUEUE_TARGET = 'axf-orchestrator-queue';
export const MENU_KEY = 'build-orchestrator.contextMenu';
/** The capability of the plugin that takes a CI skip request (ci-skip@1: POST ci-skip/<build>). */
export const GATE_SERVICE = 'service:axf.gate@1';
export const MENU_LAYOUTS = ['grouped', 'strip', 'sections'] as const;
export type MenuLayout = (typeof MENU_LAYOUTS)[number];
export const MENU_LAYOUT_LABEL: Record<MenuLayout, string> = { grouped: 'Short list, submenus', strip: 'Icon strip on top', sections: 'Everything in sections' };
const ASSETS: Record<MenuLayout, MenuAsset> = { grouped: grouped as MenuAsset, strip: strip as MenuAsset, sections: sections as MenuAsset };
export const menuLayout = (v: unknown): MenuLayout => ((MENU_LAYOUTS as readonly string[]).includes(String(v)) ? (v as MenuLayout) : 'grouped');
/** The items a layout's asset lists for one target, as written (before anything is left out). */
export const menuSource = (layout: MenuLayout, target: string): MenuSource[] => ASSETS[layout].data.targets[target] ?? [];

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
 * The menu of one thing: the asset's items that fit its facts, with `{name}` in each action filled in from `vars`,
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

const WAITING = ['pending', 'splitting', 'split', 'pulling-main', 'assigning-models', 'ready'];
const STARTED = ['sending', 'building', 'build-complete', ...MERGE_QUEUE];

/** The facts of a build row (`unknown` alone when the table has not loaded it: an archived or deleted build). */
export function buildFacts(r: TableRow | null | undefined): Set<string> {
  if (!r) return new Set(['unknown']);
  const f = new Set<string>(['known', r.status]);
  if (r.flow === 'pipeline-2') f.add('p2');
  if (WAITING.includes(r.status)) f.add('waiting');
  if (STARTED.includes(r.status)) f.add('started');
  if ((MERGE_QUEUE as readonly string[]).includes(r.status)) f.add('merge');
  if (r.status !== 'landed') f.add('open');
  if (r.prNumber > 0) f.add('pr');
  if (r.fix?.chain.length || r.fix?.fixFor) f.add('fix');
  if (r.clash?.canAnswer) f.add('clash');
  if (r.emergency) f.add('emergency');
  if (canSendEmergency(r)) f.add('can-emergency');
  return f;
}

/** The facts of one step: its build's, plus `step-<status>` and what that means for the menu. */
export function stepFacts(r: TableRow | null | undefined, s: StepRow | null | undefined): Set<string> {
  const f = buildFacts(r);
  if (!s) return f;
  f.add(`step-${s.status}`);
  if (['pending', 'pulling-main', 'ready'].includes(s.status)) f.add('step-waiting');
  if (['sending', 'building'].includes(s.status)) f.add('step-running');
  if (['completed', 'in-pr'].includes(s.status)) f.add('step-done');
  if (s.prNumber > 0) f.add('step-pr');
  if (s.model) f.add(`step-${s.model.toLowerCase()}`);
  return f;
}

/** The facts of the table itself: which grid it is and whether two builds wait to merge. */
export function queueFacts(rows: TableRow[], grid: string): Set<string> {
  const f = new Set<string>(['queue']);
  if (grid === 'orch-merge-queue') f.add('merge-queue');
  if (waitingToMerge(rows).length >= 2) f.add('can-merge-together');
  return f;
}

/** `<build>/<step>` (a step's payload) → its parts. Build ids carry no slash. */
export function stepRef(payload: string): { build: string; step: string } {
  const at = payload.indexOf('/');
  return at < 0 ? { build: payload, step: '' } : { build: payload.slice(0, at), step: payload.slice(at + 1) };
}

/** The PR of a build's landing line a CI skip is asked for: the newest one not merged yet that has a full head. */
export function skipHead(prs: { number?: number; head?: string; state?: string }[] | null | undefined): { pr: number; head: string } | null {
  const full = (prs ?? []).filter((p) => /^[0-9a-f]{40}$/.test(p.head ?? ''));
  const open = full.filter((p) => !/merged|landed|closed/.test(p.state ?? ''));
  const p = open[open.length - 1] ?? null;
  return p ? { pr: Number(p.number) || 0, head: String(p.head) } : null;
}

/* ------------------------------------------------------------------ the thing under the pointer */

/** The grids of this plugin whose rows are builds, and (by prefix) the ones whose rows are steps. */
const BUILD_GRID = /^(orch-status-table|orch-merge-queue|build-orchestrator\.(?!steps$).+)$/;
const STEP_GRID = /^(orch-status-steps-.+|build-orchestrator\.steps)$/;
const MARK = 'data-axp-orchestrator-menu';

function mark(el: Element, target: string, payload: string): void {
  const own = el.getAttribute('data-fx-ctx-target');
  if (own && !el.hasAttribute(MARK)) return; // the element names its own menu
  el.setAttribute(MARK, ''); el.setAttribute('data-fx-ctx-target', target); el.setAttribute('data-fx-ctx-payload', payload);
}

/**
 * Names what a press landed on, so the framework's menu host (right-click and long-press alike) opens the menu of
 * that thing: a build row, a build's detail, a step row, or the table around them. Only this plugin's grids.
 */
export function tagPressed(t: Element | null): void {
  if (!t?.closest) return;
  const detail = t.closest('[data-build-detail]');
  if (detail) mark(detail, BUILD_TARGET, detail.getAttribute('data-build-detail') ?? '');
  const grid = t.closest('[data-axf-grid]');
  const id = grid?.getAttribute('data-axf-grid') ?? '';
  if (!grid || !(BUILD_GRID.test(id) || STEP_GRID.test(id))) return;
  const row = t.closest('[data-axf-row]');
  if (BUILD_GRID.test(id)) {
    mark(grid, QUEUE_TARGET, id);
    if (row && grid.contains(row)) mark(row, BUILD_TARGET, row.getAttribute('data-axf-row') ?? '');
    return;
  }
  const build = grid.parentElement?.closest(`[data-build-detail], [data-fx-ctx-target="${BUILD_TARGET}"]`);
  const buildId = build?.getAttribute('data-build-detail') ?? build?.getAttribute('data-fx-ctx-payload') ?? '';
  if (row && grid.contains(row) && buildId) mark(row, STEP_TARGET, `${buildId}/${row.getAttribute('data-axf-row') ?? ''}`);
}

/* ------------------------------------------------------------------ registration */

/** Links this plugin adds to other menus (they leave with the plugin). */
export const contextMenu: Contribution[] = [
  { id: 'build-orchestrator.pending', target: 'axf-pending-item', items: [{ id: 'build-orchestrator.open', label: 'Open in Build orchestrator', icon: 'layers', action: 'build-orchestrator.open' }] },
  { id: 'build-orchestrator.default', target: 'default', order: 91, items: [{ id: 'build-orchestrator', label: 'Build orchestrator', icon: 'layers', action: 'nav:build-orchestrator' }] },
];

const T = 'Build orchestrator';
const ASK: Record<string, (id: string) => string> = {
  stop: (id) => `Stop ${id}? It is held where it is and gives up the active place until it is released or archived.`,
  cancel: (id) => `Cancel ${id}? It is archived: a session still running is stopped and nothing of it lands.`,
  archive: (id) => `Archive ${id}? A session still running is stopped and nothing of it lands.`,
};
const dec = (v = ''): string => { try { return decodeURIComponent(v).trim(); } catch { return v.trim(); } };
type Res = { ok?: boolean; error?: string; say?: string; label?: string; already?: boolean };

/**
 * Registers the menus and their actions. `src` is the table's own row cache (never a second read of the store):
 * `rows()` the rows loaded now, `reload()` after something changed.
 */
export function registerContextMenu(rt: Rt, src: { api: Api; rows: () => TableRow[]; reload?: () => void }): void {
  const row = (id: string) => src.rows().find((r) => r.id === id);
  const fail = (e: unknown) => rt.toast((e as Error).message, 'danger', T);
  const done = (line: string) => { rt.toast(line, 'success', T); src.reload?.(); };
  const has = (id: string) => !!rt.actions.get(id);
  const layout = () => menuLayout(rt.settings.get(MENU_KEY));

  rt.actions.register('build-orchestrator.menu-layout', ([arg = '']) => {
    const id = dec(arg);
    if (!(MENU_LAYOUTS as readonly string[]).includes(id)) { rt.toast(`Menu layouts: ${MENU_LAYOUTS.join(', ')}.`, 'warning', T); return; }
    rt.settings.set(MENU_KEY, id); rt.toast(`Build menus: ${MENU_LAYOUT_LABEL[id as MenuLayout]}`, 'success', T);
  }, { label: 'Build orchestrator: how the right-click menus are laid out (grouped, strip, sections)', params: true });

  // One tap on a build or one of its steps: the orchestrator's POST pipeline/act. The VPS decides whether it fits.
  rt.actions.register('build-orchestrator.act', ([a = '', b = '', s = '']) => {
    const action = dec(a); const id = dec(b); const step = dec(s);
    if (!action || !id) { rt.toast('Say it as build-orchestrator.act:<action>:<build>[:<step>]', 'warning', T); return; }
    if (ASK[action] && !window.confirm(ASK[action](id))) return;
    void src.api.post<Res>('pipeline/act', { id, action, ...(step ? { step } : {}), ...(ASK[action] ? { confirm: true } : {}) })
      .then((r) => { if (r.ok === false) throw new Error(r.error ?? 'The orchestrator refused.'); done(r.say ?? `${id}${step ? ` ${step}` : ''}: ${action}`); })
      .catch(fail);
  }, { label: 'Build orchestrator: one action on a build or a step (queue, hold, stop, release, retry, rebuild, run-ci, land, cancel)', params: true, searchable: false, effect: 'write' });

  rt.actions.register('build-orchestrator.clash', ([a = '', b = '']) => {
    const answer = dec(a); const id = dec(b);
    if (!['run-all', 'defer'].includes(answer) || !id) { rt.toast('Say it as build-orchestrator.clash:<run-all|defer>:<build>', 'warning', T); return; }
    void src.api.post<Res>('pipeline/clash-answer', { id, answer })
      .then((r) => { if (r.ok === false) throw new Error(r.error ?? 'The orchestrator refused.'); done(r.say ?? `${id}: ${answer === 'defer' ? 'the clashing steps wait for the other build' : 'every step runs'}`); })
      .catch(fail);
  }, { label: 'Build orchestrator: answer a build clash (run-all, defer)', params: true, searchable: false, effect: 'write' });

  rt.actions.register('build-orchestrator.step-model', ([b = '', s = '', m = '']) => {
    const id = dec(b); const step = dec(s); const model = dec(m);
    if (!id || !step || !['Fable', 'Opus'].includes(model)) { rt.toast('Say it as build-orchestrator.step-model:<build>:<step>:<Fable|Opus>', 'warning', T); return; }
    void src.api.post<Res>('act', { action: 'edit-step', id, step, stepData: { model } })
      .then((r) => { if (r.ok === false) throw new Error(r.error ?? 'The orchestrator refused.'); done(`${id} ${step} → ${model}`); })
      .catch(fail);
  }, { label: 'Build orchestrator: the model of a waiting step (Fable, Opus)', params: true, searchable: false, effect: 'write' });

  rt.actions.register('build-orchestrator.step-done', ([b = '', s = '', d = '1']) => {
    const id = dec(b); const step = dec(s); const isDone = dec(d) !== '0';
    if (!id || !step) { rt.toast('Say it as build-orchestrator.step-done:<build>:<step>:<1|0>', 'warning', T); return; }
    void src.api.post<Res>('act', { action: 'step', id, step, done: isDone })
      .then((r) => { if (r.ok === false) throw new Error(r.error ?? 'The orchestrator refused.'); done(`${id} ${step}: ${isDone ? 'done' : 'not done'}`); })
      .catch(fail);
  }, { label: 'Build orchestrator: mark a step done or not done', params: true, searchable: false, effect: 'write' });

  rt.actions.register('build-orchestrator.open-pr', ([b = '', s = '']) => {
    const r = row(dec(b)); const step = r?.steps.find((x) => x.id === dec(s));
    const base = /^https:\/\/[^\s]+\/pull\/\d+$/.test(r?.pr ?? '') ? r!.pr : '';
    const url = step?.prNumber && base ? base.replace(/\d+$/, String(step.prNumber)) : base;
    if (!url) { rt.toast(r ? `${r.title} has no PR yet.` : 'That build is not loaded.', 'warning', T); return; }
    window.open(url, '_blank', 'noopener');
  }, { label: 'Build orchestrator: open the PR of a build or a step', params: true, searchable: false, effect: 'navigate' });

  rt.actions.register('build-orchestrator.copy-id', ([b = '', s = '']) => {
    const text = [dec(b), dec(s)].filter(Boolean).join(' ');
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => rt.toast(`Copied ${text}`, 'info', T), () => rt.toast(text, 'info', T));
  }, { label: 'Build orchestrator: copy a build or step id', params: true, searchable: false, effect: 'read' });

  // personOnly: Brett's own tap. The server takes it from his signed-in console session only (403 for anything else).
  rt.actions.register('build-orchestrator.emergency', ([o = '', b = '']) => {
    const op = dec(o); const id = dec(b);
    if (op === 'list') {
      void src.api.call<{ builds?: { id: string }[] }>('pipeline/emergency')
        .then((r) => rt.toast(r.builds?.length ? `Emergency builds: ${r.builds.map((x) => x.id).join(', ')}` : 'No emergency build right now.', 'info', T))
        .catch(fail);
      return;
    }
    if (!['send', 'clear'].includes(op) || !id) return;
    if (op === 'send' && !window.confirm(`Send ${id} to emergency? It skips the line, builds in the 2 emergency slots and lands first.`)) return;
    void src.api.post<Res>(op === 'send' ? 'pipeline/emergency' : 'pipeline/emergency/clear', { id })
      .then((r) => { if (r.ok === false) throw new Error(r.error ?? 'The orchestrator refused.'); done(op === 'clear' ? `${id} is an ordinary build again` : r.already ? `${id} is already an emergency build` : `${id} sent to emergency`); })
      .catch(fail);
  }, { label: 'Send a build to emergency, or back', params: true, searchable: false, personOnly: true, effect: 'write' });

  // Skip CI (ci-skip@1): a person's request for one head of one build. The id is the gate's (framework/spec/CI-SKIP.md);
  // whoever registered it first keeps it, so the gate's own handler wins when it brings one.
  // The gate is found by its capability, never by name: without it there is no Skip CI in the menu.
  const gateFolder = pluginProviding(GATE_SERVICE);
  if (gateFolder && !has('gate.ci-skip')) {
    const gate = pluginApi(gateFolder, 'Gate', { unavailable: 'The gate is switched off or its server part is not running.' });
    rt.actions.register('gate.ci-skip', ([b = ''], ctx) => {
      const id = dec(b) || stepRef(String(ctx?.payload ?? '')).build;
      if (!id) { rt.toast('Right-click a build to skip CI for its head.', 'warning', T); return; }
      void src.api.call<{ prs?: { number?: number; head?: string; state?: string }[] }>(`landing/${encodeURIComponent(id)}/prs`).then((r) => {
        const at = skipHead(r.prs);
        if (!at) { rt.toast(`${id} has no open PR with a head to skip CI for.`, 'warning', T); return undefined; }
        if (!window.confirm(`Skip CI for ${id}${at.pr ? `, PR #${at.pr}` : ''}, head ${at.head.slice(0, 12)}?\n\nIt lands without CI, for this head only. Main is held until it is green again; if main goes red it is fixed forward.`)) return undefined;
        return gate.post<Res>(`ci-skip/${encodeURIComponent(id)}`, { head: at.head, ...(at.pr ? { pr: at.pr } : {}) })
          .then((x) => { if (x.ok === false) throw new Error(x.error ?? 'The gate refused.'); done(x.already ? `CI skip for ${id} at ${at.head.slice(0, 12)} was already asked for.` : `CI skip asked for ${id} at ${at.head.slice(0, 12)}: the lander lands that head without CI.`); });
      }).catch(fail);
    }, { label: 'Skip CI for one head of a build', params: true, searchable: false, personOnly: true, effect: 'write' });
  }

  rt.contextExtras.set(BUILD_TARGET, (_t, payload) => {
    const id = String(payload ?? '').replace(/^pending:/, '');
    return id ? resolveMenu(menuSource(layout(), BUILD_TARGET), buildFacts(row(id)), { build: id }, has) : [];
  });
  rt.contextExtras.set(STEP_TARGET, (_t, payload) => {
    const { build, step } = stepRef(String(payload ?? ''));
    const r = row(build);
    return build && step ? resolveMenu(menuSource(layout(), STEP_TARGET), stepFacts(r, r?.steps.find((s) => s.id === step)), { build, step }, has) : [];
  });
  rt.contextExtras.set(QUEUE_TARGET, (_t, payload) => resolveMenu(menuSource(layout(), QUEUE_TARGET), queueFacts(src.rows(), String(payload ?? '')), {}, has));

  if (typeof document !== 'undefined') {
    const onPress = (e: Event) => tagPressed(e.target as Element | null);
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('contextmenu', onPress, true);
  }
}
