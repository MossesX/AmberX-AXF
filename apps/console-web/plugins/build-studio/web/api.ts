/**
 * Build Studio: the server calls (pluginApi: console token + standard messages) and the page's one store. Every write is
 * the server route of the same name (so REST, MCP, the CLI, voice and a click share one set of rules), then the live
 * state reloads; the archive list reloads only when a write touched the archive.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { pluginApi } from '@console/plugins';
import type { AxfRuntime } from '@console/axf/core';
import contract from '../contract.json';
import type { PipelineControl } from './pipeline';

export const FOLDER = 'build-studio';
export const VIEW = 'build-studio';
export const ID = 'ai.amberx.axf.console.build-studio';
export const TITLE = 'Build Studio';
export const DIALOGS = { moveStep: 'build-studio.move-step', confirm: 'build-studio.confirm' } as const;
export const api = pluginApi(FOLDER, TITLE, { unavailable: 'Build Studio is switched off or its server part is not running.' });

export type Status = 'planned' | 'pending' | 'queued' | 'tester' | 'splitting' | 'building' | 'testing' | 'built' | 'fix-pr' | 'landing' | 'landed' | 'failed';
export type Tab = 'plans' | 'orchestrator' | 'tester' | 'archive' | 'rules';
export const TABS: Tab[] = ['plans', 'orchestrator', 'tester', 'archive', 'rules'];
export interface StatusDef { id: Status; label: string; tone: string; stage: 'plan' | 'queue' | 'tester' | 'pipeline' | 'done'; by: string; notStarted?: boolean; help: string }
export const STATUSES = contract.statuses as StatusDef[];
export const STATUS = Object.fromEntries(STATUSES.map((s) => [s.id, s])) as Record<Status, StatusDef>;
export const STUDIO_MOVES = contract.studio as Partial<Record<Status, Status[]>>;
export const SOURCE_SETS = contract.sourceSets as { id: string; label: string }[];
export const PRIORITIES = contract.priorities as string[];
export const MODELS = contract.models as string[];
export interface RuleScope { id: string; label: string; help?: string }
export const RULE_SCOPES = contract.ruleScopes as RuleScope[];
export const scopeLabel = (id: string) => RULE_SCOPES.find((x) => x.id === id)?.label ?? id;

export interface Step { id: string; title: string; text: string; done: boolean; status: string; model: string; files: string[]; /** the step's own 'Done means' lines (the brief adds contract.json → stepBrief.doneMeans after them) */ checks?: string[]; result: string; createdAt: string; updatedAt: string }
export interface History { at: string; by: string; from: string; to: string; why: string }
export interface Build {
  pipeline?: { adapter?: string; state?: string; note?: string; at?: string };
  branch?: string; pr?: { number?: number; url?: string; base?: string; stackedOn?: number; state?: string };
  ci?: { state?: string; url?: string; at?: string };
  fixPrs?: { number?: number; url?: string; state?: string; touches?: string[]; retest?: string[]; at?: string }[];
  merged?: { sha?: string; at?: string };
  /** every Tester run this build had, oldest first (server model.tester_runs; PIPELINE.md 2d) */
  testerRuns?: TesterRun[];
}
/** One line of a Tester run's record: what the pipeline did, a status move, a rule change or a fix build it made. */
export interface RunMove { at: string; what: string; from: string; to: string; why?: string }
/** The record of one Tester run (build.testerRuns; server model._new_record / _log_into; PIPELINE.md 2d). */
export interface TesterRun {
  run: number; state: 'running' | 'passed' | 'failed' | 'stopped' | string; note: string; by: string;
  startedAt: string; endedAt: string; seconds: number; agent: { agent: string; model: string };
  test: string; planted: string; plantedSteps: { id: string; title: string; files: string[] }[];
  statusAtStart: string; statusAtEnd: string;
  pipeline: { at: string; what: string }[]; moves: RunMove[]; steps: Record<string, { status: string; result: string; at: string }>;
  logs: string[]; pr: { number?: number; url?: string }; ci: { state?: string; url?: string; note?: string; at?: string };
  rules: { at: string; op: string; rule: string; title: string; test: string; why: string }[];
  fixes: { at: string; id: string; title: string; test: string; why: string }[];
  cost: { usd: number; runs: number };
}
/** The Tester run states (contract: server model.TESTER_RUN_STATES), in the order the Tester tab's filters list them. */
export const RUN_STATES = ['running', 'passed', 'failed', 'stopped'] as const;
/** A run's key on the page and in its commands: `<build id>#<run number>`. */
export const runKey = (build: string, run: number | string) => `${build}#${run}`;
export interface Item {
  id: string; kind: 'plan'; title: string; notes: string; status: Status; priority: string; model: string; tags: string[]; scopes: string[];
  emergency: boolean; queueRank: number; createdAt: string; updatedAt: string; statusAt: string; sentAt: string; startedAt: string; finishedAt: string; by: string;
  steps: Step[]; build: Build; history: History[]; pr?: number;
  label: string; tone: string; stage: StatusDef['stage']; next: Status[]; editable: boolean; stepsDone: number;
}
export interface Pipeline { id: string; label?: string; built: boolean; state: string; note: string }
/** One row of the rules table (server/rules.py): only rules that are on reach a build, in this order. */
export interface Rule {
  id: string; title: string; text: string; why: string; appliesTo: string[]; on: boolean;
  createdAt: string; createdBy: string; updatedAt: string; updatedBy: string; order: number; scopeLabels: string[];
}
export interface State {
  ok: boolean; rev: number; items: Item[]; queue: string[];
  /** the Tester lane in the order sent (apart from the live queue: the live pipeline never takes these) */
  tester?: string[];
  counts: Partial<Record<Status, number>>; undo: number; undoLabel: string; pipeline: Pipeline;
  /** the brake: pause switch and cap (pipeline.ts PipelineControl) */
  control?: PipelineControl;
  rules: Rule[]; ruleUndo: number; ruleUndoLabel: string; ruleScopes: RuleScope[];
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
  /** the Rules tab: the rule open in its editor, and whether rules that are off are listed */
  rule: string | null; showOff: boolean;
  editStep: string | null;
  expanded: string[];
  /** the Tester tab: run states shown, timelines open (runKey), one build's runs only (null = every build's) */
  testerShow: string[]; testerOpen: string[]; testerBuild: string | null;
}
let store: Store = {
  state: null, error: '', busy: false, tab: 'plans', selected: null, build: null,
  archive: null, archiveError: '', query: { q: '', source: '', kind: '', limit: 100 }, openRow: null,
  filters: { plans: ['planned', 'pending'], orchestrator: ['pending', 'queued', 'tester', 'pipeline'] }, rule: null, showOff: true, editStep: null, expanded: [],
  testerShow: [...RUN_STATES], testerOpen: [], testerBuild: null,
};
const subs = new Set<() => void>();
const set = (p: Partial<Store>) => { store = { ...store, ...p }; subs.forEach((f) => f()); };
const snap = () => store;
let rt: AxfRuntime | null = null;
export const bindRuntime = (r: AxfRuntime) => {
  rt = r;
  // the status filters are remembered (per device, like the grids' columns)
  const read = (tab: 'plans' | 'orchestrator') => { const v = r.settings.get(`build-studio.filters.${tab}`); return Array.isArray(v) ? (v as string[]) : store.filters[tab]; };
  const shown = r.settings.get('build-studio.tester.show');
  set({ filters: { plans: read('plans'), orchestrator: read('orchestrator') }, showOff: r.settings.get('build-studio.rules.showOff') !== false,
    testerShow: Array.isArray(shown) ? (shown as string[]) : store.testerShow });
};

/* ---------------------------------------------------------------- the Tester tab (records come with GET state: build.testerRuns) */

/** Every Tester run record, newest first, each with its build's id and title (the same list GET tester-runs gives). */
export function allRuns(items: Item[] = store.state?.items ?? []): (TesterRun & { build: string; title: string })[] {
  return items.flatMap((it) => (it.build?.testerRuns ?? []).map((r) => ({ ...r, build: it.id, title: it.title })))
    .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
}
/** One run's record by build and run number (the newest run when `run` is empty). */
export function runOf(build: string, run?: string | number) {
  const rs = allRuns().filter((r) => r.build === build);
  return (run === undefined || run === '' ? rs[0] : rs.find((r) => String(r.run) === String(run))) ?? null;
}
/** Show or hide one run state in the Tester tab (remembered per device, like the other filters). */
export function toggleRunState(state: string, on?: boolean) {
  const cur = store.testerShow;
  const next = (on ?? !cur.includes(state)) ? [...new Set([...cur, state])] : cur.filter((x) => x !== state);
  set({ testerShow: next });
  rt?.settings.set('build-studio.tester.show', next);
}
/** Open, close or flip one run's timeline. */
export function toggleRun(key: string, open?: boolean) {
  const cur = store.testerOpen;
  set({ testerOpen: (open ?? !cur.includes(key)) ? [...new Set([...cur, key])] : cur.filter((x) => x !== key) });
}
/** Open every shown run's timeline, or close them all. */
export function expandRuns(open: boolean) {
  set({ testerOpen: open ? allRuns().filter((r) => store.testerShow.includes(r.state) && (!store.testerBuild || r.build === store.testerBuild)).map((r) => runKey(r.build, r.run)) : [] });
}
/** A run's record as text (Copy text): what it tested, its state, time, cost, PR, CI and its timeline. */
export function runText(r: TesterRun & { title: string }): string {
  const line = (at: string, t: string) => `- ${at} ${t}`;
  return [`# Tester run ${r.run}: ${r.title}`, `State: ${r.state}${r.note ? ` (${r.note})` : ''}`, `Agent: ${r.agent?.agent || 'default'} on ${r.agent?.model || 'opus'}`,
    `Started: ${r.startedAt || '-'} · ended: ${r.endedAt || 'still running'} · ${r.seconds || 0}s · $${(r.cost?.usd ?? 0).toFixed(2)}`,
    r.pr?.url ? `PR: ${r.pr.url}` : '', r.ci?.state ? `CI: ${r.ci.state}${r.ci.url ? ` ${r.ci.url}` : ''}` : '',
    r.planted ? `Planted: ${r.planted}` : '', ...(r.plantedSteps ?? []).map((s, i) => `${i + 1}. ${s.title}${s.files.length ? ` (${s.files.join(', ')})` : ''}`),
    'Timeline:', ...timeline(r).map((e) => line(e.at, e.text)), r.logs?.length ? `Logs: ${r.logs.join(', ')}` : ''].filter(Boolean).join('\n');
}

export interface TimelineEvent { at: string; kind: 'start' | 'end' | 'move' | 'step' | 'did' | 'rule' | 'fix' | 'ci'; tone: string; text: string; why?: string }
const RUN_TONE: Record<string, string> = { running: 'accent', passed: 'success', failed: 'danger', stopped: 'warning', done: 'success', skipped: 'muted', todo: 'muted' };
export const runTone = (state: string) => RUN_TONE[state] ?? 'info';
/** One run's timeline, oldest first: start, what the pipeline did, the run's and each step's status moves, rule changes,
 *  fix builds, CI and the end (the record's lists merged by time; equal times keep the record's order). */
export function timeline(r: TesterRun): TimelineEvent[] {
  const title = (id: string) => r.plantedSteps?.find((s) => s.id === id)?.title ?? id;
  const ev: TimelineEvent[] = [{ at: r.startedAt, kind: 'start', tone: 'accent', text: `Run ${r.run} started as ${r.agent?.agent || 'default'} on ${r.agent?.model || 'opus'}${r.by ? ` (sent by ${r.by})` : ''}; the build was ${r.statusAtStart || '—'}` }];
  for (const m of r.moves ?? []) {
    if (m.what === 'run' && m.from === 'none' && m.to === 'running') continue;   // the start line says it
    if (m.what === 'run') ev.push({ at: m.at, kind: 'move', tone: runTone(m.to), text: `Run: ${m.from} → ${m.to}`, why: m.why });
    else ev.push({ at: m.at, kind: 'step', tone: runTone(m.to), text: `Step ${title(m.what.replace(/^step /, ''))}: ${m.from} → ${m.to}`, why: m.why });
  }
  for (const d of r.pipeline ?? []) ev.push({ at: d.at, kind: 'did', tone: 'info', text: d.what });
  for (const x of r.rules ?? []) ev.push({ at: x.at, kind: 'rule', tone: 'warning', text: `Rule ${x.op === 'add' ? 'added' : x.op === 'remove' ? 'removed' : 'changed'}: ${x.title}`, why: `${x.why} (test: ${x.test})` });
  for (const f of r.fixes ?? []) ev.push({ at: f.at, kind: 'fix', tone: 'warning', text: `Fix build launched: ${f.title}`, why: `${f.why} (test: ${f.test})` });
  if (r.ci?.state) ev.push({ at: r.ci.at || r.endedAt || r.startedAt, kind: 'ci', tone: /green|success|pass/i.test(r.ci.state) ? 'success' : /red|fail/i.test(r.ci.state) ? 'danger' : 'info', text: `CI: ${r.ci.state}`, why: r.ci.note });
  if (r.endedAt) ev.push({ at: r.endedAt, kind: 'end', tone: runTone(r.state), text: `Run ${r.run} ended ${r.state} after ${r.seconds || 0}s; the build is ${r.statusAtEnd || '—'}`, why: r.note });
  return ev.map((e, i) => ({ e, i })).sort((a, b) => String(a.e.at || '').localeCompare(String(b.e.at || '')) || a.i - b.i).map((x) => x.e);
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
export const getStore = () => store;
export const patchStore = set;

let wire = '';
let loading: Promise<void> | null = null;
export async function reload(): Promise<void> {
  loading ??= (async () => {
    try {
      const r = await api.call<State>('state');
      if (!r.ok) throw new Error('no data');
      const next = JSON.stringify([r.rev, r.items, r.pipeline, r.rules]);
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

/* ---------------------------------------------------------------- writes */

export function toast(message: string, kind: 'success' | 'info' | 'warning' | 'danger' = 'success') { rt?.toast(message, kind, TITLE); }

interface OpResult { ok: boolean; say?: string; item?: Item; step?: Step; row?: ArchiveRow; deleted?: string; rule?: Rule; added?: string[] }
async function op(path: string, body: Record<string, unknown>, opts: { archive?: boolean; quiet?: boolean } = {}): Promise<OpResult | null> {
  set({ busy: true });
  try {
    const r = await api.post<OpResult>(path, body);
    await reload();
    if (opts.archive) void reloadArchive();
    if (!opts.quiet && r.say) toast(r.say, 'success');
    return r;
  } catch (e) {
    toast((e as Error).message, 'danger');
    return null;
  } finally { set({ busy: false }); }
}

export const addPlan = (o: { title: string; notes?: string; index?: number; steps?: string[] }) => op('add', o).then((r) => { if (r?.item) set({ selected: r.item.id, tab: 'plans' }); return r; });
export const editPlan = (id: string, patch: Partial<Pick<Item, 'title' | 'notes' | 'priority' | 'model' | 'tags' | 'scopes'>>) => op('edit', { id, patch }, { quiet: true });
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
/** `tester` = the Tester lane, apart from the live queue (the live pipeline never takes it). */
export type SendTo = 'pending' | 'queued' | 'tester';
export const send = (id: string, to: SendTo, emergency = false) => op('send', { id, to, emergency });
export const recall = (id: string, to: 'planned' | 'pending' = 'planned') => op('recall', { id, to });
export const queueMove = (id: string, delta: -1 | 1) => op('queue-move', { id, delta }, { quiet: true });
export const archivePlan = (id: string, reason = '') => op('archive-item', { id, reason }, { archive: true }).then((r) => { if (r && store.selected === id) set({ selected: null }); return r; });
export const archiveStep = (id: string, step: string) => op('archive-item', { id, step }, { archive: true });
export const unarchive = (rowId: string) => op('unarchive', { id: rowId }, { archive: true }).then((r) => { if (r) set({ openRow: null }); return r; });
export const archiveSend = (rowId: string, to: SendTo, emergency = false) => op('archive-send', { id: rowId, to, emergency }, { archive: true }).then((r) => { if (r) set({ openRow: null }); return r; });
export async function archiveDelete(rowId: string) {
  set({ busy: true });
  try { const r = await api.del<OpResult>(`archive/${encodeURIComponent(rowId)}`); toast(r.say ?? 'Deleted forever.', 'info'); set({ openRow: null }); await reloadArchive(); return r; }
  catch (e) { toast((e as Error).message, 'danger'); return null; } finally { set({ busy: false }); }
}
export const say = (text: string) => op('say', { text }, { archive: true });

/* ---------------------------------------------------------------- the brake (server pipeline/pause | pipeline/resume) */

/** Pause the pipeline: nothing new starts (builds already started keep reporting). Raising the cap stays a PR (contract.json). */
export const pausePipeline = (why = '') => op('pipeline/pause', { why: why || 'paused from Build Studio' });
export const resumePipeline = () => op('pipeline/resume', {});
/** The Orchestrator toolbar's Pause the pipeline toggle: paused → resume, else pause. */
export const toggleBrake = () => (store.state?.control?.paused ? resumePipeline() : pausePipeline());
/** Assign an agent to the Tester (server tester-agent): empty agent = none yet, empty model = the default (Opus). */
export const setTesterAgent = (agent: string, model = '') => op('tester-agent', { agent: agent.trim(), model });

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
