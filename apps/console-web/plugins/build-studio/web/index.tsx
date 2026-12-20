/**
 * Build Studio console plugin (ai.amberx.axf.console.build-studio): Plans, the Orchestrator, the Archive and the Rules in one
 * plugin and one store, with the pipeline wired (build-pipeline@1) but not built. Every menu item and button is a
 * registered action (`build-studio.<verb>:<args…>`), so each is also a console-control@1 function: REST
 * /api/console-control, MCP console_control_*, `axf console`, and voice. Deep link: `build-studio.focus:<id or words>`.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import {
  DIALOGS, FOLDER, ID, TITLE, VIEW, addPlan, addStep, archivePlan, archiveSend, archiveStep, bindRuntime, byId, copyText, duplicatePlan, editPlan, getStore,
  assignModels, movePlan, moveStep, openArchiveRow, patchStore, planText, queueMove, recall, reload, reloadArchive, removePlan, removeStep, say, send, sendRaised, queueTo, setQueueLimit, toggleFilter, toggleStep, undo, unarchive,
  addRule, moveRule, removeRule, ruleById, ruleOn, ruleScope, ruleText, setShowOff, undoRule, editRule, TABS,
  MODELS, pausePipeline, resumePipeline, setBuildsAtOnce, setStepSlots, setStepCap, setLoopCheck, killStep, keepStep, api, NONE, clearPlanFilter, togglePlanFilter, addFeature, setByApp, toggleAppOpen, toggleStepRow, setStepRows, showStepRow, setQuick, type ArchiveFull, type Tab,
} from './api';
import { GRIDS, lastText, openMenuFor } from './ctxmenu';
import { nextHidden, raisedLimit } from './orchorder';
import { QueueFullDialog } from './queuefull';
import { ruleDraft } from './rules';
import { ConfirmDeleteDialog, MoveStepDialog, QuickSettingsDialog, BuildStudioPage } from './page';
import { QUICK_DIALOG, quickById } from './settingsmenu';
import { appMenu } from './menu';
import { provideMenus } from './anim';
import { AUTO, findStep } from './steprows';
import { ModelDialog, applyModels, getModelsUi, pickModel, setModelsScope, startModels } from './steps';
import { SLOTS_DIALOG, SlotsDialog, focusSlot, slotNow, toggleSlot } from './slots';
import './build-studio.css';

const d = (v = '') => { try { return decodeURIComponent(v); } catch { return v; } };

export const plugin: AxfWebLibrary = {
  id: ID, // equals plugin.json "id"
  label: TITLE,
  version: '0.1.0',
  appMenu,
  provides: ['build-studio@1'],
  builtWith: { model: 'opus', builtAt: '2026-12-12' },
  register(rt) {
    bindRuntime(rt);
    // Build Studio's menus take other plugins' items (anim.ts, build-studio.menus@1)
    provideMenus();
    const need = (id: string) => { const it = byId(id); if (!it) rt.toast(`No plan ${id || '(none named)'} in Build Studio.`, 'warning', TITLE); return it; };
    const find = (ref: string) => {
      const it = byId(ref);
      if (it) return it;
      const w = ref.toLowerCase().split(/\s+/).filter(Boolean);
      return getStore().state?.items.find((x) => w.every((t) => x.title.toLowerCase().includes(t))) ?? null;
    };
    // model assignment (Brett, Dec 19 2026): the splitter picks Fable or Opus per step; these assign by hand. A step's
    // pick wins over the build's, any pick by hand over the splitter's; a build already split is split again with it.
    const modelWord = (m: string) => { const v = (m || AUTO).toLowerCase(); return v === 'any' || v === 'none' || v === 'automatic' ? AUTO : v; };
    const modelOk = (m: string) => { if (m === AUTO || MODELS.includes(m)) return true; rt.toast('A model is fable, opus or auto (the splitter picks). Never Sonnet or Haiku.', 'warning', TITLE); return false; };
    const planOf = (ref: string) => { const it = find(ref); if (!it) rt.toast(`No plan or build ${ref || '(none named)'} in Build Studio.`, 'warning', TITLE); return it; };
    // every action is literal here so the console-control inventory knows it before the page loads (REST, MCP, voice)
    const actions = { register: (id: string, fn: (args: string[]) => unknown, meta: Record<string, unknown>) => rt.actions.register(id, (args: string[]) => fn((args ?? []).map((a) => d(a))), { params: true, ...meta } as never) };

    // pages and focus
    actions.register('build-studio.open', () => rt.navigate(VIEW), { label: 'Build Studio: open', params: false });
    actions.register('build-studio.tab', ([t = 'plans']) => { rt.navigate(VIEW); patchStore({ tab: (TABS.includes(t as Tab) ? t : 'plans') as Tab }); if (t === 'archive') void reloadArchive(); }, { label: 'Build Studio: show a tab (plans, orchestrator, archive, rules)', effect: 'navigate' });
    actions.register('build-studio.focus', ([ref = '']) => { rt.navigate(VIEW); void reload().then(() => { const it = find(ref); if (it) patchStore(it.stage === 'plan' ? { tab: 'plans', selected: it.id } : { tab: 'orchestrator', build: it.id }); }); }, { label: 'Build Studio: open one plan or build (id or words)', effect: 'navigate' });
    actions.register('build-studio.select', ([id = '']) => { rt.navigate(VIEW); patchStore({ tab: 'plans', selected: id }); }, { label: 'Build Studio: open a plan in the editor', searchable: false });
    actions.register('build-studio.details', ([id = '']) => { rt.navigate(VIEW); patchStore({ tab: 'orchestrator', build: id }); }, { label: 'Build Studio: open a build\'s details', searchable: false });
    actions.register('build-studio.reload', () => { void reload(); if (getStore().tab === 'archive') void reloadArchive(); }, { label: 'Build Studio: reload', params: false });

    // plans
    actions.register('build-studio.new-plan', ([title = '', type = '', app = '']) => { rt.navigate(VIEW); if (title) void addPlan({ title, ...(type ? { type } : {}), ...(app ? { app } : {}) }); else { patchStore({ tab: 'plans' }); setTimeout(() => window.dispatchEvent(type || app ? new CustomEvent('build-studio:new-plan', { detail: { type: type === NONE ? '' : type, app: app === NONE ? '' : app } }) : new Event('build-studio:new-plan')), 50); } }, { label: 'Build Studio: new plan (a title makes it at once; then its type and app, optional; no title sets the Type and App pickers)' });
    actions.register('build-studio.duplicate', ([id = '']) => { if (need(id)) void duplicatePlan(id); }, { label: 'Build Studio: duplicate a plan', searchable: false });
    actions.register('build-studio.remove', ([id = '']) => { if (need(id)) void removePlan(id); }, { label: 'Build Studio: remove a plan (undo brings it back)', searchable: false });
    actions.register('build-studio.undo', () => void undo(), { label: 'Build Studio: undo the last removal', params: false });
    actions.register('build-studio.plan-move', ([id = '', how = '']) => {
      if (!need(id)) return;
      const n = getStore().state?.items.length ?? 0;
      void movePlan(id, how === 'top' ? { index: 0 } : how === 'bottom' ? { index: n } : { delta: Number(how) || 0 });
    }, { label: 'Build Studio: move a plan (-1, 1, top, bottom)', searchable: false });
    actions.register('build-studio.priority', ([id = '', p = '']) => { if (need(id)) void editPlan(id, { priority: p === 'none' ? '' : p }); }, { label: 'Build Studio: set a plan\'s priority', searchable: false });
    actions.register('build-studio.model', ([ref = '', m = '']) => { const it = planOf(ref); const v = modelWord(m); if (it && modelOk(v)) void assignModels(it.id, { build: v }); }, { label: 'Build Studio: set the model for an entire plan or build (id or words; fable, opus or auto = the splitter picks per step)' });
    actions.register('build-studio.type', ([id = '', t = '']) => { if (need(id)) void editPlan(id, { type: t === NONE ? '' : t }); }, { label: 'Build Studio: set a plan\'s type (fix, feature, new-app, none)', searchable: false });
    actions.register('build-studio.app', ([id = '', a = '']) => { if (need(id)) void editPlan(id, { app: a === NONE ? '' : a }); }, { label: 'Build Studio: set a plan\'s app (framework, console, an app name, none)', searchable: false });
    actions.register('build-studio.scope', ([id = '', scope = '', how = '']) => {
      const it = need(id); if (!it || !scope) return;
      const on = how === 'on' ? true : how === 'off' ? false : !it.scopes.includes(scope);
      void editPlan(id, { scopes: on ? [...new Set([...it.scopes, scope])] : it.scopes.filter((x) => x !== scope) });
    }, { label: 'Build Studio: mark a plan as a UI, server or data build (picks the rules it reads; on, off or flip)', searchable: false });
    actions.register('build-studio.copy', ([id = '']) => { const it = need(id); if (it) void copyText(planText(it), 'Copied the plan as text.'); }, { label: 'Build Studio: copy a plan as text', searchable: false });
    actions.register('build-studio.open-pr', ([id = '']) => { const u = byId(id)?.build?.pr?.url; if (u) window.open(u, '_blank', 'noopener'); }, { label: 'Build Studio: open a build\'s PR', searchable: false });

    // status
    actions.register('build-studio.send', ([id = '', to = '']) => { if (need(id)) void send(id, to === 'pending' ? 'pending' : 'queued', to === 'emergency'); }, { label: 'Build Studio: send a plan to pending, queued or emergency', searchable: false });
    actions.register('build-studio.recall', ([id = '', to = 'planned']) => { if (need(id)) void recall(id, to === 'pending' ? 'pending' : 'planned'); }, { label: 'Build Studio: recall a plan (to planned or pending)', searchable: false });
    actions.register('build-studio.queue-move', ([id = '', delta = '']) => { if (need(id)) void queueMove(id, Number(delta) < 0 ? -1 : 1); }, { label: 'Build Studio: move a build earlier or later in the queue', searchable: false });
    // queue control (Brett, Dec 18 2026): a place in the queue (1 to N), its front or back; the queue limit and its pop-up
    actions.register('build-studio.queue-to', ([id = '', where = '']) => {
      const it = need(id); if (!it) return;
      if (it.status !== 'queued') { rt.toast(`${it.title} is ${it.status}: only a queued build moves in the queue.`, 'warning', TITLE); return; }
      if (where === 'front' || where === 'back') { void queueTo(id, { to: where }); return; }
      const v = Number(where);
      if (!Number.isInteger(v) || v < 1) rt.toast('Queue order takes a place (1 to the builds in the queue), front or back.', 'warning', TITLE); else void queueTo(id, { place: v });
    }, { label: 'Build Studio: move a queued build to a place in the queue (a number, front or back)', searchable: false });
    actions.register('build-studio.queue-limit', ([n = '', why = '']) => { const ql = getStore().state?.control?.queueLimit; const v = Number(n); if (!Number.isInteger(v) || (ql && (v < ql.min || v > ql.max))) rt.toast(`The queue limit is a whole number from ${ql?.min ?? 1} to ${ql?.max ?? 100}.`, 'warning', TITLE); else void setQueueLimit(v, why); }, { label: 'Build Studio: set how many builds may sit in the queue at once (a send past it shows Queue full)' });
    actions.register('build-studio.queue-raise', ([id = '', n = '', em = '']) => {
      if (!need(id)) return;
      const ql = getStore().state?.control?.queueLimit; const v = n ? Number(n) : ql ? raisedLimit(ql) : NaN;
      if (!Number.isInteger(v) || (ql && (v < ql.min || v > ql.max))) { rt.toast(`The queue limit is a whole number from ${ql?.min ?? 1} to ${ql?.max ?? 100}.`, 'warning', TITLE); return; }
      void sendRaised(id, v, em === 'emergency').then((r) => { if (r) rt.closeDialog(); });
    }, { label: 'Build Studio: Queue full → raise the queue limit (to a number, else one more) and queue the build', searchable: false });
    actions.register('build-studio.queue-full-cancel', () => rt.closeDialog(), { label: 'Build Studio: Queue full → cancel (the build stays unqueued)', params: false, searchable: false });
    actions.register('build-studio.filter', ([tab = 'plans', f = '', on = '']) => toggleFilter(tab === 'orchestrator' ? 'orchestrator' : 'plans', f, on === '' ? undefined : on === 'on'), { label: 'Build Studio: show or hide a status group' });

    const onOff = (how: string) => (how === 'on' ? true : how === 'off' ? false : undefined);
    actions.register('build-studio.filter-type', ([t = '', how = '']) => { if (t) togglePlanFilter('type', t, onOff(how)); }, { label: 'Build Studio: show only the plans of a type (fix, feature, new-app, none; all clears it; on, off or flip)' });
    actions.register('build-studio.filter-app', ([a = '', how = '']) => { if (a) togglePlanFilter('app', a, onOff(how)); }, { label: 'Build Studio: show only the plans for an app (an app name, none; all clears it; on, off or flip)' });
    actions.register('build-studio.filter-clear', () => clearPlanFilter(), { label: 'Build Studio: show the plans of every type and app', params: false });

    // the By app view: apps as rows that open to their plans and builds
    actions.register('build-studio.by-app', ([how = '']) => { rt.navigate(VIEW); patchStore({ tab: 'plans' }); setByApp(onOff(how)); }, { label: 'Build Studio: show the plans by app (on, off or flip)' });
    actions.register('build-studio.app-open', ([a = '', how = '']) => { if (a) toggleAppOpen(a, how === 'open' || how === 'on' ? true : how === 'closed' || how === 'off' ? false : undefined); }, { label: 'Build Studio: open or close an app\'s row in the By app view (an app name, none, all; open, closed or flip)' });
    actions.register('build-studio.add-feature', ([a = '', title = '']) => { rt.navigate(VIEW); addFeature(a, title); }, { label: 'Build Studio: add a feature to an app (a new plan with that app; a title makes it at once)' });

    // steps
    actions.register('build-studio.step-add', ([id = '', where = 'end', step = '', title = '']) => {
      if (!need(id)) return;
      rt.navigate(VIEW); patchStore({ tab: 'plans', selected: id });
      void addStep(id, { title: title || 'New step', ...(where === 'before' ? { before: step } : where === 'after' ? { after: step } : { at: 'end' }) });
    }, { label: 'Build Studio: add a step (end, before or after a step)', searchable: false });
    actions.register('build-studio.step-edit', ([id = '', step = '']) => { rt.navigate(VIEW); patchStore({ tab: 'plans', selected: id, editStep: step }); }, { label: 'Build Studio: edit a step', searchable: false });
    actions.register('build-studio.step-done', ([id = '', step = '']) => { if (need(id)) void toggleStep(id, step); }, { label: 'Build Studio: mark a step done or not done', searchable: false });
    actions.register('build-studio.step-move', ([id = '', step = '', delta = '']) => { if (need(id)) void moveStep(id, step, { delta: Number(delta) < 0 ? -1 : 1 }); }, { label: 'Build Studio: move a step up or down', searchable: false });
    actions.register('build-studio.step-move-to', ([id = '', step = '', to = '']) => { if (!need(id)) return; if (to) void moveStep(id, step, { to }); else rt.openDialog(DIALOGS.moveStep, { plan: id, step }); }, { label: 'Build Studio: move a step to another plan', searchable: false });
    actions.register('build-studio.step-model', ([ref = '', step = '', m = '']) => {
      const it = planOf(ref); if (!it) return;
      const st = findStep(it, step); if (!st) { rt.toast(`No step ${step || '(none named)'} in ${it.title}.`, 'warning', TITLE); return; }
      const v = modelWord(m); if (modelOk(v)) void assignModels(it.id, { steps: { [st.id]: v } });
    }, { label: 'Build Studio: set the model for one step (a plan or build, a step number or id; fable, opus or auto = no pick of its own)' });
    actions.register('build-studio.step-remove', ([id = '', step = '']) => { if (need(id)) void removeStep(id, step); }, { label: 'Build Studio: remove a step (undo brings it back)', searchable: false });
    actions.register('build-studio.step-archive', ([id = '', step = '']) => { if (need(id)) void archiveStep(id, step); }, { label: 'Build Studio: archive one step', searchable: false });
    // steps as expandable rows (steps.tsx): open / close one, expand all / collapse all, show one (opens and scrolls to it)
    actions.register('build-studio.step-row', ([id = '', step = '', how = '']) => {
      const it = need(id); if (!it) return;
      const st = findStep(it, step); if (!st) { rt.toast(`No step ${step || '(none named)'} in ${it.title}.`, 'warning', TITLE); return; }
      toggleStepRow(it.id, st.id, how === 'open' || how === 'on' ? true : how === 'closed' || how === 'off' ? false : undefined);
    }, { label: 'Build Studio: open or close one step\'s row (a plan or build, a step number or id; open, closed or flip)', searchable: false });
    actions.register('build-studio.steps-rows', ([id = '', how = 'open']) => { if (need(id)) setStepRows(id, !(how === 'closed' || how === 'off' || how === 'collapse')); }, { label: 'Build Studio: expand all or collapse all of a plan\'s or build\'s steps (open or closed)', searchable: false });
    actions.register('build-studio.step-show', ([ref = '', step = '']) => {
      rt.navigate(VIEW);
      void reload().then(() => {
        const it = find(ref); if (!it) { rt.toast(`No plan or build ${ref || '(none named)'} in Build Studio.`, 'warning', TITLE); return; }
        const st = findStep(it, step); if (!st) { rt.toast(`No step ${step || '(none named)'} in ${it.title}.`, 'warning', TITLE); return; }
        patchStore(it.stage === 'plan' ? { tab: 'plans', selected: it.id } : { tab: 'orchestrator', build: it.id });
        showStepRow(it.id, st.id);
      });
    }, { label: 'Build Studio: show one step of a plan or build (opens its row and scrolls to it: "show step 3 of <plan>")', effect: 'navigate' });
    actions.register('build-studio.copy-step', ([id = '', step = '']) => { const st = byId(id)?.steps.find((x) => x.id === step); if (st) void copyText(`${st.title}${st.text ? `\n\n${st.text}` : ''}`, 'Copied the step.'); }, { label: 'Build Studio: copy a step as text', searchable: false });

    // the archive
    actions.register('build-studio.archive', ([id = '']) => { if (need(id)) void archivePlan(id); }, { label: 'Build Studio: archive a plan', searchable: false });
    actions.register('build-studio.archive-open', ([row = '']) => { rt.navigate(VIEW); patchStore({ tab: 'archive' }); void openArchiveRow(row); }, { label: 'Build Studio: open an archived item (read-only)', searchable: false });
    actions.register('build-studio.unarchive', ([row = '']) => void unarchive(row), { label: 'Build Studio: unarchive (back to Plans as planned)', searchable: false });
    actions.register('build-studio.archive-send', ([row = '', to = '']) => void archiveSend(row, to === 'pending' ? 'pending' : 'queued', to === 'emergency'), { label: 'Build Studio: send from the archive to pending, queued or emergency', searchable: false });
    actions.register('build-studio.archive-delete', ([row = '']) => { const r = getStore().archive?.rows.find((x) => x.id === row); rt.openDialog(DIALOGS.confirm, { id: row, title: r?.title ?? row }); }, { label: 'Build Studio: delete an archived item forever (asks first)', searchable: false });
    actions.register('build-studio.archive-copy', ([row = '']) => { void api.call<{ row: ArchiveFull }>(`archive/${encodeURIComponent(row)}`).then((r) => copyText(planText({ title: r.row.title, notes: String(r.row.item?.notes ?? ''), steps: (r.row.item?.steps ?? []) as never, status: r.row.status }), 'Copied.')); }, { label: 'Build Studio: copy an archived item as text', searchable: false });
    actions.register('build-studio.archive-filter', ([what = '', v = '']) => void reloadArchive(what === 'clear' ? { q: '', source: '', kind: '' } : { [what === 'kind' ? 'kind' : 'source']: v === 'all' ? '' : v }), { label: 'Build Studio: filter the archive (source / kind / clear)', searchable: false });
    actions.register('build-studio.archive-search', ([q = '']) => { rt.navigate(VIEW); patchStore({ tab: 'archive' }); void reloadArchive({ q }); }, { label: 'Build Studio: search the archive' });

    // columns and text boxes
    actions.register('build-studio.sort', ([grid = '', col = '', how = '']) => { rt.settings.set(`build-studio.grid.${grid.replace(/^build-studio\./, '')}.sort`, how === 'none' ? 'none' : `${col}:${how === 'desc' ? -1 : 1}`); }, { label: 'Build Studio: sort a grid by a column (asc, desc, none)', searchable: false });
    actions.register('build-studio.col', ([grid = '', col = '', how = '']) => {
      const key = `build-studio.grid.${grid.replace(/^build-studio\./, '')}.hidden`;
      const hidden = GRIDS.get(grid)?.hidden ?? (rt.settings.get(key) as string[] | undefined) ?? [];
      if (how === 'reset') { rt.settings.clear(key); return; } // back to the grid's default columns
      rt.settings.set(key, nextHidden(hidden, col, how));
    }, { label: 'Build Studio: hide or show a grid column (hide, show, toggle, all)', searchable: false });
    actions.register('build-studio.text', ([what = '']) => {
      const el = lastText(); if (!el) return;
      el.focus();
      const sel = el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0);
      if (what === 'select-all') el.select();
      else if (what === 'copy') void navigator.clipboard?.writeText(sel);
      else if (what === 'cut') { void navigator.clipboard?.writeText(sel); el.setRangeText('', el.selectionStart ?? 0, el.selectionEnd ?? 0, 'end'); el.dispatchEvent(new Event('input', { bubbles: true })); }
      else if (what === 'paste') void navigator.clipboard?.readText().then((t) => { el.setRangeText(t, el.selectionStart ?? 0, el.selectionEnd ?? 0, 'end'); el.dispatchEvent(new Event('input', { bubbles: true })); });
    }, { label: 'Build Studio: cut, copy, paste or select all in a text box', searchable: false });

    // the rules table: the rules every build reads (each is the server route of the same name)
    const rule = (ref: string) => {
      const all = getStore().state?.rules ?? [];
      const r = ruleById(ref) ?? (/^\d+$/.test(ref) ? all[Number(ref) - 1] : null) ?? all.find((x) => ref.toLowerCase().split(/\s+/).filter(Boolean).every((w) => x.title.toLowerCase().includes(w)));
      if (!r) rt.toast(`No rule ${ref || '(none named)'} in Build Studio.`, 'warning', TITLE);
      return r ?? null;
    };
    actions.register('build-studio.new-rule', ([title = '']) => { rt.navigate(VIEW); if (title) void addRule({ title }); else { patchStore({ tab: 'rules' }); setTimeout(() => window.dispatchEvent(new Event('build-studio:new-rule')), 50); } }, { label: 'Build Studio: new rule (a title makes it at once: on, all builds)' });
    actions.register('build-studio.rule-select', ([ref = '']) => { rt.navigate(VIEW); void reload().then(() => { const r = rule(ref); if (r) patchStore({ tab: 'rules', rule: r.id }); }); }, { label: 'Build Studio: open a rule in the editor (id, number or words)', effect: 'navigate' });
    actions.register('build-studio.rule-on', ([ref = '', how = '']) => { const r = rule(ref); if (r) void ruleOn(r.id, how === 'on' ? true : how === 'off' ? false : undefined); }, { label: 'Build Studio: turn a rule on or off (on, off, or flip)' });
    actions.register('build-studio.rule-scope', ([ref = '', scope = '', how = '']) => { const r = rule(ref); if (r && scope) void ruleScope(r.id, scope, how === 'on' ? true : how === 'off' ? false : undefined); }, { label: 'Build Studio: what a rule applies to (all, ui, server, data; on, off or flip)', searchable: false });
    actions.register('build-studio.rule-edit', ([ref = '', field = '', ...text]) => { const r = rule(ref); if (r && ['title', 'text', 'why'].includes(field) && text.length) void editRule(r.id, { [field]: text.join(':') }); else if (r) { rt.navigate(VIEW); patchStore({ tab: 'rules', rule: r.id }); } }, { label: 'Build Studio: change a rule\'s title, text or why (or open it)', searchable: false });
    actions.register('build-studio.rule-move', ([ref = '', how = '']) => {
      const r = rule(ref); if (!r) return;
      const n = getStore().state?.rules.length ?? 0;
      void moveRule(r.id, how === 'top' ? { index: 0 } : how === 'bottom' ? { index: n } : { delta: Number(how) < 0 ? -1 : 1 });
    }, { label: 'Build Studio: move a rule (-1, 1, top, bottom)', searchable: false });
    actions.register('build-studio.rule-remove', ([ref = '']) => { const r = rule(ref); if (r) void removeRule(r.id); }, { label: 'Build Studio: delete a rule (undo brings it back)' });
    actions.register('build-studio.rule-undo', () => void undoRule(), { label: 'Build Studio: bring back the last deleted rule', params: false });
    actions.register('build-studio.rule-copy', ([ref = '']) => { const r = rule(ref); if (r) void copyText(ruleText(r), 'Copied the rule.'); }, { label: 'Build Studio: copy a rule as text', searchable: false });
    actions.register('build-studio.rule-close', () => patchStore({ rule: null }), { label: 'Build Studio: close the rule editor', params: false });
    actions.register('build-studio.rule-menu', ([ref = '']) => {
      const r = rule(ref); if (!r) return;
      rt.navigate(VIEW); patchStore({ tab: 'rules', rule: r.id });
      setTimeout(() => { const b = document.querySelector<HTMLElement>(`[data-bs-ctx="rule|${CSS.escape(r.id)}"] .axp-bs-editor__head [aria-label="Everything you can do to this rule"]`); if (b) openMenuFor(b); }, 50);
    }, { label: 'Build Studio: open everything you can do to a rule (its menu)', searchable: false });
    actions.register('build-studio.rule-add', () => { const t = ruleDraft.get().trim(); if (t) { ruleDraft.set(''); void addRule({ title: t }); } else rt.toast('Type the new rule\'s title first (or say "new rule" with its title).', 'warning', TITLE); }, { label: 'Build Studio: add the rule typed in the new-rule box', params: false });
    actions.register('build-studio.rules-show-off',([how = '']) => setShowOff(how === 'on' ? true : how === 'off' ? false : undefined), { label: 'Build Studio: list the rules that are off too (on, off, or flip)' });

    // the brake: pause / resume the pipeline, and builds at once (a setting: 1 to 5, contract.json keeps the default and range)
    actions.register('build-studio.pipeline-pause', ([why = '']) => void pausePipeline(why), { label: 'Build Studio: pause the pipeline (nothing new starts; why optional)' });
    actions.register('build-studio.pipeline-resume', () => void resumePipeline(), { label: 'Build Studio: resume the pipeline', params: false });
    actions.register('build-studio.builds-at-once', ([n = '', why = '']) => { const c = getStore().state?.control; const v = Number(n); if (!Number.isInteger(v) || (c && (v < c.capMin || v > c.capMax))) rt.toast(`Builds at once is a whole number from ${c?.capMin ?? 1} to ${c?.capMax ?? 5}.`, 'warning', TITLE); else void setBuildsAtOnce(v, why); }, { label: 'Build Studio: set how many builds run at once (1 to 5; running builds are never stopped)' });
    // the step time cap and the loop check (Orchestrator → beside step slots); Kill it / Keep going on a running step
    actions.register('build-studio.step-cap', ([n = '', why = '']) => { const sc = getStore().state?.control?.stepCap; const v = Number(n); if (!Number.isInteger(v) || (sc && (v < sc.min || v > sc.max))) rt.toast(`The step time cap is a whole number of minutes from ${sc?.min ?? 5} to ${sc?.max ?? 240}.`, 'warning', TITLE); else void setStepCap(v, why); }, { label: 'Build Studio: set the step time cap in minutes (a step past it is asked about on the phone, never stopped for it)' });
    actions.register('build-studio.loop-check', ([limit = '', n = '', why = '']) => { const lc = getStore().state?.control?.loopCheck; const key = (['repeats', 'errors', 'stallMinutes'] as const).find((k) => k.toLowerCase() === limit.toLowerCase()); const d = key && lc?.limits[key]; const v = Number(n); if (!key || !Number.isInteger(v) || (d && (v < d.min || v > d.max))) rt.toast('Loop check: repeats, errors or stallMinutes, then a whole number in its range.', 'warning', TITLE); else void setLoopCheck(key, v, why); }, { label: 'Build Studio: set a loop-check limit (repeats, errors or stallMinutes, then the number)' });
    const runStep = (id: string, step: string) => { const it = byId(id); const st = it?.steps.find((x) => x.id === step) ?? (it ? findStep(it, step) : null); if (!it || !st) { rt.toast(`No step ${step || '(none named)'} in that build.`, 'warning', TITLE); return null; } return { it, st }; };
    actions.register('build-studio.step-kill', ([id = '', step = '', why = '']) => { const r = runStep(id, step); if (r) void killStep(r.it.id, r.st.id, why); }, { label: 'Build Studio: Kill it: stop a running step (it goes to its normal fix or retry path)' });
    actions.register('build-studio.step-keep', ([id = '', step = '']) => { const r = runStep(id, step); if (r) void keepStep(r.it.id, r.st.id); }, { label: 'Build Studio: Keep going: let a step over its time cap run (asked again a cap later)' });
    actions.register('build-studio.step-slots', ([n = '', why = '']) => { const sl = getStore().state?.control?.stepSlots; const v = Number(n); if (!Number.isInteger(v) || (sl && (v < sl.min || v > sl.max))) rt.toast(`Step slots is a whole number from ${sl?.min ?? 1} to ${sl?.max ?? 12}.`, 'warning', TITLE); else void setStepSlots(v, why); }, { label: 'Build Studio: set how many step runs go at once across every build (1 to 12; running steps are never stopped)' });

    // step slots: the badges on the Orchestrator tab and the slots dialog (slots.tsx); every tap is one of these
    const slotNo = (n: string) => { const v = Number(n); const sl = getStore().state?.control?.stepSlots; if (!Number.isInteger(v) || v < 1 || (sl && v > sl.total)) { rt.toast(`No step slot ${n || '(none named)'}${sl ? `: slots are 1 to ${sl.total}` : ''}.`, 'warning', TITLE); return 0; } return v; };
    actions.register('build-studio.slots', ([n = '']) => { const v = n ? slotNo(n) : 0; if (n && !v) return; rt.openDialog(SLOTS_DIALOG, v ? { slot: v } : {}); if (v) focusSlot(v); }, { label: 'Build Studio: open the step slots dialog (a slot number opens on that slot, expanded and flashing)', effect: 'navigate' });
    actions.register('build-studio.slot-expand', ([n = '', how = 'flip']) => { const v = slotNo(n); if (v) toggleSlot(v, how === 'open' || how === 'closed' ? how : 'flip'); }, { label: 'Build Studio: open or fold a slot\'s row in the slots dialog (slot, open / closed / flip)', searchable: false });
    actions.register('build-studio.slot-build', ([n = '']) => { const v = slotNo(n); const sv = v ? slotNow(v) : null; if (!v) return; if (!sv || sv.free) { rt.toast(`Step slot ${v} is free.`, 'info', TITLE); return; } rt.navigate(VIEW); patchStore({ tab: 'orchestrator', build: sv.id }); }, { label: 'Build Studio: open the build running in a step slot', effect: 'navigate' });

    // the right-click Settings submenu (settingsmenu.ts): Customize menu opens the picker; a pick checks one quick setting
    actions.register('build-studio.quick-settings', () => rt.openDialog(QUICK_DIALOG), { label: 'Build Studio: customize the Settings submenu (pick its quick settings)', params: false });
    actions.register('build-studio.quick-pick', ([id = '', how = '']) => { if (id === 'reset') { setQuick('reset'); return; } if (!quickById(id)) { rt.toast(`No quick setting ${id || '(none named)'} in Build Studio.`, 'warning', TITLE); return; } setQuick(id, how === 'on' ? true : how === 'off' ? false : undefined); }, { label: 'Build Studio: show a quick setting in the Settings submenu or not (an id, or reset; on, off or flip)' });

    // voice: one sentence → the change it means (the server's `say`, the same parser MCP and REST use)
    actions.register('build-studio.say', ([text = '']) => { if (text) void say(text); }, { label: 'Build Studio: say a plan command (new plan X, queue X, archive X, …)' });

    // the Model dialog (steps.tsx): open it on a plan, a build or one step; stage picks; assign them
    actions.register('build-studio.models', ([ref = '', step = '']) => {
      void reload().then(() => { const it = planOf(ref); if (!it) return; startModels(it, step); rt.openDialog(DIALOGS.models, { id: it.id, ...(step ? { step } : {}) }); });
    }, { label: 'Build Studio: open the Model dialog of a plan or build (every step with the suggested model and why; a step number opens on that step)', effect: 'navigate' });
    actions.register('build-studio.models-scope', ([scope = 'build']) => setModelsScope(scope), { label: 'Build Studio: Model dialog → Select for entire build, or Select for step (build or step)', searchable: false });
    actions.register('build-studio.models-pick', ([target = '', m = '']) => {
      if (!getModelsUi().id) { rt.toast('Open the Model dialog first (build-studio.models), or set a model directly with build-studio.model / step-model.', 'warning', TITLE); return; }
      const v = modelWord(m); if (modelOk(v) && !pickModel(target || 'build', v)) rt.toast(`No step ${target} in that build.`, 'warning', TITLE);
    }, { label: 'Build Studio: Model dialog → pick a model for the entire build or one step (build or a step number or id; fable, opus or auto)', searchable: false });
    actions.register('build-studio.models-apply', () => { if (!getModelsUi().id) return; void applyModels().then((ok) => { if (ok) rt.closeDialog(); }); }, { label: 'Build Studio: Model dialog → assign the picks (a build already split is split again with them)', params: false, searchable: false });
    actions.register('build-studio.models-cancel', () => rt.closeDialog(), { label: 'Build Studio: Model dialog → cancel (nothing is assigned)', params: false, searchable: false });
  },
  dialogs: {
    [DIALOGS.moveStep]: { title: 'Move the step to another plan', icon: 'move', searchable: false, render: (props, close) => <MoveStepDialog props={props} close={close} /> },
    [SLOTS_DIALOG]: { title: 'Step slots', icon: 'layers', searchable: false, render: (props, close) => <SlotsDialog props={props} close={close} /> },
    [QUICK_DIALOG]: { title: 'Customize the Settings menu', icon: 'sliders', searchable: false, render: (_props, close) => <QuickSettingsDialog close={close} /> },
    [DIALOGS.models]: { title: 'Model assignment', icon: 'sparkles', searchable: false, render: (props, close) => <ModelDialog props={props} close={close} /> },
    [DIALOGS.queueFull]: { title: 'Queue full', icon: 'alert', searchable: false, render: (props, close) => <QueueFullDialog props={props} close={close} /> },
    [DIALOGS.confirm]: { title: 'Delete forever', icon: 'trash', searchable: false, render: (props, close) => <ConfirmDeleteDialog props={props} close={close} /> },
  },
  views: { 'build-studio': { title: TITLE, icon: 'hammer', keywords: ['build studio', 'plan studio', 'plans', 'planning', 'orchestrator', 'builds', 'pipeline', 'queue', 'archive', 'steps', 'rules', 'build rules'], render: () => <BuildStudioPage /> } },
  nav: { label: 'Plan', items: [{ id: 'build-studio', label: TITLE, icon: 'hammer', view: VIEW }] },
  settingsTabs: [{ id: FOLDER, label: 'Build Studio', icon: 'hammer', parent: 'plugins', order: 43, description: 'Plans, the orchestrator, the archive, the rules every build reads and the pipeline hook.' }],
  settingsPanels: [{ id: 'build-studio.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
