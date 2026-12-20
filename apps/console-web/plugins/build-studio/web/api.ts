/**
 * Build Studio: the server calls (pluginApi: console token + standard messages) and the page's one store. Every write is
 * the server route of the same name (so REST, MCP, the CLI, voice and a click share one set of rules), then the live
 * state reloads; the archive list reloads only when a write touched the archive.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { pluginApi } from '@console/plugins';
import type { AxfRuntime } from '@console/axf/core';
import contract from '../contract.json';
import type { BuildModels, LoopLimit, PipelineControl, StepKill, StepModel, StepOverTime } from './pipeline';
import { openKey, rowClick, setAll, setOpen } from './steprows';
import { QUICK_KEY, bindQuickSource, nextPicked, pickedQuick, registryQuick, type SettingsSource } from './settingsmenu';

export const FOLDER = 'build-studio';
export const VIEW = 'build-studio';
export const ID = 'ai.amberx.axf.console.build-studio';
export const TITLE = 'Build Studio';
export const DIALOGS = { moveStep: 'build-studio.move-step', confirm: 'build-studio.confirm', queueFull: 'build-studio.queue-full', models: 'build-studio.models' } as const;
/** How the server refuses a send past the queue limit (model.QUEUE_FULL): the page opens the Queue full pop-up on it. */
export const QUEUE_FULL = 'Queue full';
export const api = pluginApi(FOLDER, TITLE, { unavailable: 'Build Studio is switched off or its server part is not running.' });

export type Status = 'planned' | 'pending' | 'queued' | 'splitting' | 'building' | 'testing' | 'built' | 'fix-pr' | 'landing' | 'landed' | 'failed';
export type Tab = 'plans' | 'orchestrator' | 'archive' | 'rules';
export const TABS: Tab[] = ['plans', 'orchestrator', 'archive', 'rules'];
export interface StatusDef { id: Status; label: string; tone: string; stage: 'plan' | 'queue' | 'pipeline' | 'done'; by: string; notStarted?: boolean; help: string }
export const STATUSES = contract.statuses as StatusDef[];
export const STATUS = Object.fromEntries(STATUSES.map((s) => [s.id, s])) as Record<Status, StatusDef>;
export const STUDIO_MOVES = contract.studio as Partial<Record<Status, Status[]>>;
export const SOURCE_SETS = contract.sourceSets as { id: string; label: string }[];
export const PRIORITIES = contract.priorities as string[];
export const MODELS = contract.models as string[];
/** A plan's Type (contract.json → types): '' = not said yet. */
export interface TypeDef { id: string; label: string; help?: string }
export const TYPES = contract.types.list as TypeDef[];
/** The apps a plan's App is usually one of (contract.json → apps.known); the list is open, any short slug is an app. */
export interface AppDef { id: string; label: string }
export const APPS = contract.apps.known as AppDef[];
export interface RuleScope { id: string; label: string; help?: string }
export const RULE_SCOPES = contract.ruleScopes as RuleScope[];
export const typeLabel = (id: string) => TYPES.find((x) => x.id === id)?.label ?? id;
/** What a Type or App filter (and a picker's command) calls "nothing set". */
export const NONE = 'none';
export const scopeLabel = (id: string) => RULE_SCOPES.find((x) => x.id === id)?.label ?? id;

export interface Step { id: string; title: string; text: string; done: boolean; status: string; model: string; files: string[]; /** the step's own 'Done means' lines (the brief adds contract.json → stepBrief.doneMeans after them) */ checks?: string[]; result: string; createdAt: string; updatedAt: string;
  /** when this run started; over the time cap; asked to stop; marked stuck in a loop (server model.step_watch / time_check) */
  runAt?: string; overtime?: StepOverTime; kill?: StepKill; stuck?: { what: string; at: string };
  /** `model` above is the pick made by hand ('' = none); this is the model the step runs on, who decided and why (server model.step_model) */
  runsOn?: StepModel }
export interface History { at: string; by: string; from: string; to: string; why: string }
export interface Build {
  pipeline?: { adapter?: string; state?: string; note?: string; at?: string };
  branch?: string; pr?: { number?: number; url?: string; base?: string; stackedOn?: number; state?: string };
  ci?: { state?: string; url?: string; at?: string };
  fixPrs?: { number?: number; url?: string; state?: string; touches?: string[]; retest?: string[]; at?: string }[];
  merged?: { sha?: string; at?: string };
}
export interface Item {
  id: string; kind: 'plan'; title: string; notes: string; status: Status; /** fix | feature | new-app, '' = not said */ type: string; /** framework, console, a plugin or app folder name, '' = not said */ app: string; priority: string; model: string; tags: string[]; scopes: string[];
  emergency: boolean; queueRank: number; createdAt: string; updatedAt: string; statusAt: string; sentAt: string; startedAt: string; finishedAt: string; by: string;
  steps: Step[]; build: Build; history: History[]; pr?: number;
  label: string; tone: string; stage: StatusDef['stage']; next: Status[]; editable: boolean; stepsDone: number;
  /** recall on a running build: the pipeline stops it, clears its PRs, branches and worktrees, then reports it back to `to` */
  stop?: { to: 'planned' | 'pending'; by: string; at: string; why: string; from: string }; /** recall may stop it now (running, not landing) */ canStop?: boolean;
  /** model assignment: `model` above is the build's pick by hand ('' = the splitter picks per step); the build's line of
   *  the Model dialog, and whether models can still be assigned (not once it is landing or landed) */
  models?: BuildModels; canAssign?: boolean; /** the pipeline's splitter has been over it: assigning models splits it again */ wasSplit?: boolean;
}
export interface Pipeline { id: string; label?: string; built: boolean; state: string; note: string }
/** One row of the rules table (server/rules.py): only rules that are on reach a build, in this order. */
export interface Rule {
  id: string; title: string; text: string; why: string; appliesTo: string[]; on: boolean;
  /** 'framework' = one of framework/schemas/framework-rules.json's rules (one list: the pipeline reads these rows); '' = added here */
  source: '' | 'framework'; /** the CI checks that enforce it (a framework rule's, from the file) */ checks: string[];
  /** fields changed here on a framework rule; the rest follow the file */ edited: string[];
  createdAt: string; createdBy: string; updatedAt: string; updatedBy: string; order: number; scopeLabels: string[];
}
/** One row of the app list (server/apps.py): an app a plan can be built in; `id` is what a plan's `app` holds. */
export interface AppRow {
  id: string; name: string; description: string; /** seed | plan:<plan id> | '' (added by hand) */ source: string;
  createdAt: string; createdBy: string; updatedAt: string; updatedBy: string; /** live plans that name it */ plans: number;
}
export interface State {
  ok: boolean; rev: number; items: Item[]; queue: string[]; /** the test lane's queue, in order */ testQueue?: string[]; counts: Partial<Record<Status, number>>; undo: number; undoLabel: string; pipeline: Pipeline;
  /** the brake: pause switch and cap (pipeline.ts PipelineControl) */
  control?: PipelineControl;
  rules: Rule[]; ruleUndo: number; ruleUndoLabel: string; ruleScopes: RuleScope[];
  /** the app list: seeded with the framework, the console and Media Drop; a 'new app' plan adds its app */
  apps: AppRow[];
}
export interface ArchiveRow { id: string; kind: 'plan' | 'step' | 'build-record'; title: string; status: string; sourceSet: string; sourceId?: string; archivedAt: string; archivedBy: string; reason: string; plan?: { id: string; title: string } }
export interface ArchiveFull extends ArchiveRow { item: Partial<Item> & { source?: Record<string, unknown>; text?: string } }
export interface ArchivePage { rows: ArchiveRow[]; total: number; offset: number; limit: number; counts: { sourceSet: Record<string, number>; kind: Record<string, number> } }

/* ---------------------------------------------------------------- the store */

export interface ArchiveQuery { q: string; source: string; kind: string; limit: number }
interface Store {
  state: State | null; error: string; busy: boolean;
  tab: Tab; selected: string | null; build: string | null;
  archive: ArchivePage | null; archiveError: string; query: ArchiveQuery; openRow: ArchiveFull | null;
  filters: { plans: string[]; orchestrator: string[] };
  /** the Plans grid's Type and App filters: nothing picked in one = every plan passes it; both narrow together ('none' = not set) */
  planFilter: PlanFilter;
  /** the Plans tab's By app view: apps as rows that open to their plans and builds; `appsOpen` = the app rows that are open */
  byApp: boolean; appsOpen: string[];
  /** the Rules tab: the rule open in its editor, and whether rules that are off are listed */
  rule: string | null; showOff: boolean;
  editStep: string | null;
  expanded: string[];
  /** step rows that are open (steprows.ts openKey `<plan>|<step>`); kept while Build Studio is on screen */
  stepsOpen: string[];
  /** a step to scroll to once its row is drawn (focus / voice "show step 3 of X") */
  stepFocus: string | null;
  /** the quick settings checked for the right-click Settings submenu, in order (settingsmenu.ts; remembered per device) */
  quick: string[];
}
let store: Store = {
  state: null, error: '', busy: false, tab: 'plans', selected: null, build: null,
  archive: null, archiveError: '', query: { q: '', source: '', kind: '', limit: 100 }, openRow: null,
  filters: { plans: ['planned', 'pending'], orchestrator: ['pending', 'queued', 'pipeline'] }, planFilter: { type: [], app: [] }, byApp: false, appsOpen: [], rule: null, showOff: true, editStep: null, expanded: [], stepsOpen: [], stepFocus: null, quick: pickedQuick(undefined),
};
const subs = new Set<() => void>();
const set = (p: Partial<Store>) => { store = { ...store, ...p }; subs.forEach((f) => f()); };
const snap = () => store;
let rt: AxfRuntime | null = null;
export const bindRuntime = (r: AxfRuntime) => {
  rt = r;
  // the status filters are remembered (per device, like the grids' columns)
  const read = (tab: 'plans' | 'orchestrator') => { const v = r.settings.get(`build-studio.filters.${tab}`); return Array.isArray(v) ? (v as string[]) : store.filters[tab]; };
  const picked = (dim: FilterDim) => { const v = r.settings.get(`build-studio.filters.plans.${dim}`); return Array.isArray(v) ? (v as unknown[]).map(String) : []; };
  set({ filters: { plans: read('plans'), orchestrator: read('orchestrator') }, planFilter: { type: picked('type'), app: picked('app') },
    byApp: r.settings.get('build-studio.plans.byApp') === true, appsOpen: ((v) => (Array.isArray(v) ? (v as unknown[]).map(String) : []))(r.settings.get('build-studio.plans.appsOpen')), showOff: r.settings.get('build-studio.rules.showOff') !== false,
    quick: pickedQuick(r.settings.get(QUICK_KEY)) });
  bindQuickSource(() => registryQuick(settingsSource(r)));
};

/** Every settings group registered now, for the Customize menu picker (menupicker.tsx), read fresh each time. */
export function settingsSource(r: AxfRuntime): SettingsSource {
  const tabs = ['general', ...r.settings.listTabs().map((t) => t.id)];
  const groups = [...new Map(tabs.flatMap((t) => r.settings.groupsIn(t)).map((g) => [g.id, g])).values()];
  const own = [FOLDER, ...r.settings.subTabs(FOLDER).map((t) => t.id)];
  return { groups, tabs: own, pipeline: store.state?.pipeline?.id ?? '', get: (k) => r.settings.get(k) };
}

/** Who changed the Settings submenu, when and what (newest last, the last 20; shown in the picker, also on the terminal). */
export const QUICK_LOG_KEY = 'build-studio.menu.quick.log';
export const quickLog = (): string[] => { const v = rt?.settings.get(QUICK_LOG_KEY); return Array.isArray(v) ? (v as unknown[]).map(String) : []; };
function logQuick(what: string, via: string) {
  if (!rt) return;
  const who = rt.boundPrincipal()?.label || 'this device';
  const line = `${new Date().toISOString()} · ${who} · ${what}${via ? ` · ${via}` : ''}`;
  rt.settings.set(QUICK_LOG_KEY, [...quickLog(), line].slice(-20));
  rt.terminal.log(FOLDER, `Settings submenu: ${what} (${who}${via ? `, ${via}` : ''})`);
}

/** Check or uncheck a quick setting for the Settings submenu (`reset` = back to the default list). */
export function setQuick(id: string, on?: boolean, via = '') {
  const next = id === 'reset' ? pickedQuick(undefined) : nextPicked(store.quick, id, on);
  if (id !== 'reset' && next.join() === store.quick.join()) return;
  const what = id === 'reset' ? 'back to the default' : `${next.includes(id) ? 'checked' : 'unchecked'} ${id}`;
  set({ quick: next });
  if (id === 'reset') rt?.settings.clear(QUICK_KEY); else rt?.settings.set(QUICK_KEY, next);
  logQuick(what, via);
}

/** List the rules that are off too, or only the ones that are on (remembered per device). */
export function setShowOff(on?: boolean) {
  const v = on ?? !store.showOff;
  set({ showOff: v });
  rt?.settings.set('build-studio.rules.showOff', v);
}

/** Show or hide one status group in a tab's grid (the toolbar toggles, the menu's Show submenu, voice). */
export function toggleFilter(tab: 'plans' | 'orchestrator', f: string, on?: boolean) {
  const cur = store.filters[tab];
  const next = (on ?? !cur.includes(f)) ? [...new Set([...cur, f])] : cur.filter((x) => x !== f);
  set({ filters: { ...store.filters, [tab]: next } });
  rt?.settings.set(`build-studio.filters.${tab}`, next);
}

/* ---------------------------------------------------------------- the Plans grid's Type and App filters */

export type FilterDim = 'type' | 'app';
export interface PlanFilter { type: string[]; app: string[] }

/**
 * Narrow the Plans grid to a type or an app (the toolbar toggles, the menu's Show submenu, voice). `all` clears that
 * one filter; `none` is the plans with nothing set. The two combine: every fix for Media Drop = type fix + app media-drop.
 */
export function togglePlanFilter(dim: FilterDim, id: string, on?: boolean) {
  const cur = store.planFilter[dim];
  const v = dim === 'app' && id !== NONE ? appSlug(id) : id.trim().toLowerCase();
  if (!v) return;
  const next = v === 'all' ? [] : (on ?? !cur.includes(v)) ? [...new Set([...cur, v])] : cur.filter((x) => x !== v);
  set({ planFilter: { ...store.planFilter, [dim]: next } });
  rt?.settings.set(`build-studio.filters.plans.${dim}`, next);
}
export function clearPlanFilter() { togglePlanFilter('type', 'all'); togglePlanFilter('app', 'all'); }
/** Whether a plan passes the Type and App filters (an empty filter passes everything). */
export const passesPlanFilter = (it: Pick<Item, 'type' | 'app'>, f: PlanFilter) =>
  (!f.type.length || f.type.includes(it.type || NONE)) && (!f.app.length || f.app.includes(it.app || NONE));

/** An app name as a plan stores it ("Media Drop" → media-drop), the server's app_slug. */
export const appSlug = (v: string) => v.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/** The apps a picker or the App filter offers: the app list, then any app a plan names that isn't on it (the field is open). */
export function appOptions(state: State | null = store.state): { id: string; label: string }[] {
  const out = (state?.apps ?? []).map((a) => ({ id: a.id, label: a.name || a.id }));
  const known = new Set(out.map((a) => a.id));
  for (const it of state?.items ?? []) if (it.app && !known.has(it.app)) { known.add(it.app); out.push({ id: it.app, label: APPS.find((a) => a.id === it.app)?.label ?? it.app }); }
  return out;
}
export const appLabel = (id: string) => appOptions().find((a) => a.id === id)?.label ?? id;

/* ---------------------------------------------------------------- the Plans tab's By app view */

/** One app row of the By app view: the app, its plans (planned, pending) and its builds (queued and on), counted by status. */
export interface AppGroup { id: string; name: string; description: string; plans: Item[]; builds: Item[]; counts: Partial<Record<Status, number>> }

/**
 * Every app with what is planned and built for it: the app list, then any app a plan names that isn't on it, then
 * "No app yet" when a plan has none. The App filter narrows the apps, the Type filter what is under them; every status
 * counts (the status toggles are the flat grid's).
 */
export function appGroups(state: State | null = store.state, by: PlanFilter = store.planFilter): AppGroup[] {
  const items = (state?.items ?? []).filter((it) => !by.type.length || by.type.includes(it.type || NONE));
  const about = new Map((state?.apps ?? []).map((a) => [a.id, a.description]));
  const rows = [...appOptions(state).map((a) => ({ id: a.id, name: a.label })), ...(items.some((it) => !it.app) ? [{ id: NONE, name: 'No app yet' }] : [])];
  return rows.filter((a) => !by.app.length || by.app.includes(a.id)).map((a) => {
    const mine = items.filter((it) => (it.app || NONE) === a.id);
    const counts: Partial<Record<Status, number>> = {};
    for (const it of mine) counts[it.status] = (counts[it.status] ?? 0) + 1;
    return { ...a, description: a.id === NONE ? 'Plans that don\'t say what they are built in.' : about.get(a.id) ?? '', plans: mine.filter((it) => it.stage === 'plan'), builds: mine.filter((it) => it.stage !== 'plan'), counts };
  });
}
/** Counts by status in words, in the contract's order ("2 planned · 1 building"); only `of` when given. */
export const countText = (counts: Partial<Record<Status, number>>, of?: (s: StatusDef) => boolean) =>
  STATUSES.filter((s) => counts[s.id] && (!of || of(s))).map((s) => `${counts[s.id]} ${s.label.toLowerCase()}`).join(' · ');

/** Show the Plans tab by app, or as the flat grid (the toolbar toggle, the menu, voice; remembered per device). */
export function setByApp(on?: boolean) {
  const v = on ?? !store.byApp;
  set({ byApp: v });
  rt?.settings.set('build-studio.plans.byApp', v);
}
/** An app as its id: an id, a name on the list ("Media Drop"), `none`, or a new name as its slug. */
export const appRef = (ref: string) => (ref.trim().toLowerCase() === NONE ? NONE : appOptions().find((a) => a.id === appSlug(ref) || a.label.toLowerCase() === ref.trim().toLowerCase())?.id ?? appSlug(ref));
/** Open or close an app row of the By app view (`all` = every app). */
export function toggleAppOpen(ref: string, on?: boolean) {
  const ids = ref === 'all' ? appGroups(store.state, { type: [], app: [] }).map((a) => a.id) : [appRef(ref)].filter(Boolean);
  if (!ids.length) return;
  const open = on ?? !ids.every((id) => store.appsOpen.includes(id));
  const next = open ? [...new Set([...store.appsOpen, ...ids])] : store.appsOpen.filter((x) => !ids.includes(x));
  set({ appsOpen: next });
  rt?.settings.set('build-studio.plans.appsOpen', next);
}
/** Add feature on an app row: a title makes the plan at once (type feature, that app); none puts both on the new-plan row to type one. */
export function addFeature(ref: string, title = '') {
  const app = appRef(ref) === NONE ? '' : appRef(ref);
  if (title.trim()) return void addPlan({ title: title.trim(), type: 'feature', ...(app ? { app } : {}) });
  set({ tab: 'plans' });
  setTimeout(() => window.dispatchEvent(new CustomEvent('build-studio:new-plan', { detail: { type: 'feature', app } })), 50);
}
export const getStore = () => store;
export const patchStore = set;

let wire = '';
let loading: Promise<void> | null = null;
export async function reload(): Promise<void> {
  loading ??= (async () => {
    try {
      const r = await api.call<State>('state');
      if (!r.ok) throw new Error('no data');
      const next = JSON.stringify([r.rev, r.items, r.pipeline, r.control, r.rules, r.apps]);   // control too: the step slots' used / free and who sits where
      if (next !== wire || !store.state) { wire = next; set({ state: r, error: '' }); } else if (store.error) set({ error: '' });
    } catch (e) { set({ error: (e as Error).message }); } finally { loading = null; }
  })();
  return loading;
}

let archiveSeq = 0;
export async function reloadArchive(q: Partial<ArchiveQuery> = {}): Promise<void> {
  const query = { ...store.query, ...q };
  const seq = ++archiveSeq;
  set({ query });
  const qs = new URLSearchParams({ q: query.q, source: query.source, kind: query.kind, limit: String(query.limit) });
  try {
    const r = await api.call<ArchivePage & { ok: boolean }>(`archive?${qs}`);
    if (seq === archiveSeq) set({ archive: r, archiveError: '' });
  } catch (e) { if (seq === archiveSeq) set({ archiveError: (e as Error).message }); }
}

export async function openArchiveRow(id: string | null): Promise<void> {
  if (!id) { set({ openRow: null }); return; }
  try { const r = await api.call<{ row: ArchiveFull }>(`archive/${encodeURIComponent(id)}`); set({ openRow: r.row }); } catch (e) { toast((e as Error).message, 'danger'); }
}

export function useStudio(): Store {
  const s = useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, snap, snap);
  useEffect(() => {
    if (!store.state && !loading) void reload();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, 15000);
    return () => clearInterval(t);
  }, []);
  return s;
}
export const ruleById = (id: string | null | undefined) => (id ? store.state?.rules.find((r) => r.id === id) ?? null : null);
export const byId = (id: string | null | undefined) => (id ? store.state?.items.find((i) => i.id === id) ?? null : null);

/* ---------------------------------------------------------------- step rows: open, close, all (steprows.ts) */

/** Open or close one step row (`on` undefined = flip). */
export const toggleStepRow = (item: string, step: string, on?: boolean) => set({ stepsOpen: setOpen(store.stepsOpen, item, step, on) });
/** A tap on a step row flips it; focus (a programmatic click) only opens it. */
export const clickStepRow = (item: string, step: string, programmatic: boolean) => set({ stepsOpen: rowClick(store.stepsOpen, item, step, programmatic) });
/** Expand all or collapse all of one plan's or build's steps. */
export function setStepRows(item: string, on: boolean) { const it = byId(item); if (it) set({ stepsOpen: setAll(store.stepsOpen, it, on) }); }
/** Open one step's row and scroll to it once it is drawn (the row reads `stepFocus`). */
export const showStepRow = (item: string, step: string) => set({ stepsOpen: setOpen(store.stepsOpen, item, step, true), stepFocus: openKey(item, step) });

/* ---------------------------------------------------------------- writes */

export function toast(message: string, kind: 'success' | 'info' | 'warning' | 'danger' = 'success') { rt?.toast(message, kind, TITLE); }

interface OpResult { ok: boolean; say?: string; item?: Item; step?: Step; row?: ArchiveRow; deleted?: string; rule?: Rule; added?: string[] }
async function op(path: string, body: Record<string, unknown>, opts: { archive?: boolean; quiet?: boolean; refused?: (message: string) => boolean } = {}): Promise<OpResult | null> {
  set({ busy: true });
  try {
    const r = await api.post<OpResult>(path, body);
    await reload();
    if (opts.archive) void reloadArchive();
    if (!opts.quiet && r.say) toast(r.say, 'success');
    return r;
  } catch (e) {
    if (!opts.refused?.((e as Error).message)) toast((e as Error).message, 'danger');
    return null;
  } finally { set({ busy: false }); }
}

export const addPlan = (o: { title: string; notes?: string; type?: string; app?: string; index?: number; steps?: string[] }) => op('add', o).then((r) => { if (r?.item) set({ selected: r.item.id, tab: 'plans' }); return r; });
export const editPlan = (id: string, patch: Partial<Pick<Item, 'title' | 'notes' | 'type' | 'app' | 'priority' | 'model' | 'tags' | 'scopes'>>) => op('edit', { id, patch }, { quiet: true });
export const removePlan = (id: string) => op('remove', { id });
export const undo = () => op('undo', {});
export const duplicatePlan = (id: string) => op('duplicate', { id }).then((r) => { if (r?.item) set({ selected: r.item.id }); return r; });
export const movePlan = (id: string, o: { index?: number; delta?: number }) => op('move', { id, ...o }, { quiet: true });
export const addStep = (id: string, o: { title: string; text?: string; before?: string; after?: string; at?: number | 'end' }) =>
  op('step-add', { id, ...o }, { quiet: true }).then((r) => { if (r?.step) set({ editStep: r.step.id }); return r; });
export const editStep = (id: string, step: string, patch: Partial<Pick<Step, 'title' | 'text' | 'model' | 'done' | 'files'>>) => op('step-edit', { id, step, patch }, { quiet: true });
export const removeStep = (id: string, step: string) => op('step-remove', { id, step });
export const moveStep = (id: string, step: string, o: { to?: string; index?: number; delta?: number }) => op('step-move', { id, step, ...o }, { quiet: !o.to });
export const toggleStep = (id: string, step: string) => op('step-done', { id, step }, { quiet: true });
/** Assign models by hand (server models-assign): `build` = the default for the whole build, `steps` = {step id: model};
 *  a model is fable, opus or auto (no pick: the splitter decides). A step's pick wins over the build's, any pick by
 *  hand wins over the splitter's, and a build that was already split is split again with the assignments. */
export const assignModels = (id: string, o: { build?: string; steps?: Record<string, string> }) => op('models-assign', { id, ...o });
/** Send a plan on. A send to queued that finds the live queue full isn't sent: the small Queue full pop-up opens instead
 *  (raise the limit and queue it, or cancel); the server's refusal opens it too when the page's state was behind. */
export async function send(id: string, to: 'pending' | 'queued', emergency = false): Promise<OpResult | null> {
  const it = byId(id);
  const full = () => { rt?.openDialog(DIALOGS.queueFull, { id, emergency }); return true; };
  if (to === 'queued' && it && it.status !== 'queued' && store.state?.control?.queueLimit?.full) { full(); return null; }
  return op('send', { id, to, emergency }, { refused: (m) => m.startsWith(QUEUE_FULL) && full() });
}
/** The Queue full pop-up's Raise and queue: the new limit is saved and the build queued in one write (server send + limit). */
export const sendRaised = (id: string, limit: number, emergency = false) => op('send', { id, to: 'queued', emergency, limit: Number(limit) });
export const recall = (id: string, to: 'planned' | 'pending' = 'planned') => op('recall', { id, to });
export const queueMove = (id: string, delta: -1 | 1) => op('queue-move', { id, delta }, { quiet: true });
/** Move a queued build to a place in its queue (1 to N), or to its front / back (server queue-move); only queued builds move. */
export const queueTo = (id: string, o: { place: number } | { to: 'front' | 'back' }) => op('queue-move', { id, ...o });
export const archivePlan = (id: string, reason = '') => op('archive-item', { id, reason }, { archive: true }).then((r) => { if (r && store.selected === id) set({ selected: null }); return r; });
export const archiveStep = (id: string, step: string) => op('archive-item', { id, step }, { archive: true });
export const unarchive = (rowId: string) => op('unarchive', { id: rowId }, { archive: true }).then((r) => { if (r) set({ openRow: null }); return r; });
export const archiveSend = (rowId: string, to: 'pending' | 'queued', emergency = false) => op('archive-send', { id: rowId, to, emergency }, { archive: true }).then((r) => { if (r) set({ openRow: null }); return r; });
export async function archiveDelete(rowId: string) {
  set({ busy: true });
  try { const r = await api.del<OpResult>(`archive/${encodeURIComponent(rowId)}`); toast(r.say ?? 'Deleted forever.', 'info'); set({ openRow: null }); await reloadArchive(); return r; }
  catch (e) { toast((e as Error).message, 'danger'); return null; } finally { set({ busy: false }); }
}
export const say = (text: string) => op('say', { text }, { archive: true });

/* ---------------------------------------------------------------- the brake (server pipeline/pause | pipeline/resume) */

/** Pause the pipeline: nothing new starts (builds already started keep reporting). */
export const pausePipeline = (why = '') => op('pipeline/pause', { why: why || 'paused from Build Studio' });
export const resumePipeline = () => op('pipeline/resume', {});
/** The Orchestrator toolbar's Pause the pipeline toggle: paused → resume, else pause. */
export const toggleBrake = () => (store.state?.control?.paused ? resumePipeline() : pausePipeline());
/** Builds at once (server pipeline/cap): 1 to 5; the driver's next pass uses it, running builds are never stopped. */
export const setBuildsAtOnce = (cap: number | string, why = '') => op('pipeline/cap', { cap: Number(cap), why: why || 'set from Build Studio' });
/** Step slots (server pipeline/step-slots): how many step runs go at once across every build, 1 to 12 (default 6); a
 *  step starts only in a free slot, lowering it never stops a running step. */
export const setStepSlots = (slots: number | string, why = '') => op('pipeline/step-slots', { slots: Number(slots), why: why || 'set from Build Studio' });
/** Step time cap (server pipeline/step-cap): minutes a step runs before Brett is asked Kill it / Keep going on his phone
 *  (5 to 240, default 30); a step is never stopped just for being over it. */
export const setStepCap = (minutes: number | string, why = '') => op('pipeline/step-cap', { minutes: Number(minutes), why: why || 'set from Build Studio' });
/** Queue limit (server pipeline/queue-limit): how many builds may sit in the queue at once (1 to 100, default 20); a send
 *  past it is refused and the Queue full pop-up opens. Lowering it never unqueues a build. */
export const setQueueLimit = (limit: number | string, why = '') => op('pipeline/queue-limit', { limit: Number(limit), why: why || 'set from Build Studio' });
/** One loop-check limit (server pipeline/loop-check): repeats, errors or stallMinutes. */
export const setLoopCheck = (limit: LoopLimit, n: number | string, why = '') => op('pipeline/loop-check', { [limit]: Number(n), why: why || 'set from Build Studio' });
/** Kill it (server step-kill): the pipeline stops the running step; it takes its normal fix or retry path. */
export const killStep = (id: string, step: string, why = '') => op('step-kill', { id, step, why: why || 'Kill it (Build Studio)' });
/** Keep going (server step-keep): a step over its time cap runs on; asked again a cap later. */
export const keepStep = (id: string, step: string) => op('step-keep', { id, step });

/* ---------------------------------------------------------------- the rules table (each is the server route of the same name) */

export type RulePatch = Partial<Pick<Rule, 'title' | 'text' | 'why' | 'appliesTo' | 'on'>>;
export const addRule = (o: { title: string; text?: string; why?: string; appliesTo?: string[]; index?: number }) =>
  op('rule-add', o).then((r) => { if (r?.rule) set({ rule: r.rule.id, tab: 'rules' }); return r; });
export const editRule = (id: string, patch: RulePatch) => op('rule-edit', { id, patch }, { quiet: true });
export const ruleOn = (id: string, on?: boolean) => op('rule-on', { id, ...(on === undefined ? {} : { on }) });
export const ruleScope = (id: string, scope: string, on?: boolean) => op('rule-scope', { id, scope, ...(on === undefined ? {} : { on }) }, { quiet: true });
export const moveRule = (id: string, o: { index?: number; delta?: number }) => op('rule-move', { id, ...o }, { quiet: true });
export const removeRule = (id: string) => op('rule-remove', { id }).then((r) => { if (r && store.rule === id) set({ rule: null }); return r; });
export const undoRule = () => op('rule-undo', {}).then((r) => { if (r?.rule) set({ rule: r.rule.id }); return r; });

/** A rule as text (Copy text): its title, text, why and scopes. */
export function ruleText(r: Pick<Rule, 'title' | 'text' | 'why' | 'scopeLabels' | 'on'>): string {
  return [`${r.title}${r.on ? '' : ' (off)'}`, r.text, r.why ? `Why: ${r.why}` : '', `Applies to: ${r.scopeLabels.join(', ')}`].filter(Boolean).join('\n\n');
}

/** A plan as Markdown (Copy text): title, status, notes, steps. */
export function planText(it: Pick<Item, 'title' | 'notes' | 'steps'> & { status?: string }): string {
  return [`# ${it.title}`, it.status ? `Status: ${it.status}` : '', it.notes, ...(it.steps ?? []).map((s, i) => `${i + 1}. [${s.done ? 'x' : ' '}] ${s.title}${s.text ? `\n   ${s.text.replace(/\n/g, '\n   ')}` : ''}`)].filter(Boolean).join('\n\n');
}
export async function copyText(text: string, what = 'Copied.') {
  try { await navigator.clipboard.writeText(text); toast(what, 'info'); } catch { toast('The clipboard is not available here.', 'warning'); }
}
