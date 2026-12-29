/**
 * Build Studio's screen, as a page@1 document (the framework's page engine, taken from the shell: `ctx.engines`).
 *
 * The shell asks for it (`build-studio.screen`, with the window's size) and draws what this answers; nothing here
 * runs in a browser. Every press on it is one of Build Studio's own commands with its arguments, so what a tap does,
 * voice, REST and MCP do too.
 *
 *   navigation   a bar with drop-downs, never tabs: Plans (Plans, By app, App list, New plan), Orchestrator (Builds,
 *                Queue, Step slots, pause and resume), Testing (Test lane, Test runs, Fix Library), Archive, Settings
 *                (the plugin's settings page, where builds at once lives; who drives the builds; the pipeline)
 *   plans        made, edited, sorted, filtered, sent, recalled and archived by a tap; a plan opens in place with its
 *                editor and its steps as rows that open
 *   orchestrator the step slots as badges in one row (free, or what runs there scrolling across, animated as its
 *                build's status), the builds in the order they run, each row opening to everything about it
 *   slots        a tap on a badge opens the dialog: every slot in a grid, the tapped one open, in focus and flashing;
 *                a row opens to everything about that run
 *   testing      the test lane, the test runs, and the Fix Library
 *   archive      search, filter, open, bring back (as a plan, pending or queued), delete for good (asked first)
 *
 * What is kept: the filters and the sort of the lists are one part of Build Studio's document on axHub (`view`).
 * What is open (a plan, a step, a dialog, the section) belongs to the running screen and starts fresh after a restart.
 */
import type { PluginContext, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import * as A from './apps';
import { CONTRACT } from './contract';
import * as D from './driver';
import * as F from './fixes';
import * as M from './model';
import { defaultOrder, queuedAt, raisedLimit, shortStamp, timesLine } from './orchorder';
import * as P from './pipeline';
import { KNOBS, knobOf } from './rows';
import type { BuildStudioStore } from './store';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = M.Rec;
type Args = Record<string, unknown>;

export const PLUGIN = 'build-studio';
/** The app this plugin is a screen of (its manifest's `app`): the page's address is inside that app's window. */
export const APP = 'devconsole';
export const PAGE_ADDRESS = `view:amberx-desktop/panel:${APP}/tab:page=${PLUGIN}`;
export const PAGE_ASSET = 'page:build-studio.screen';
/** The part of the document that keeps the lists' filters and sort. */
export const VIEW_PART = 'view';

export const SECTIONS = Object.freeze([
  { id: 'plans', label: 'Plans', group: 'plans' }, { id: 'by-app', label: 'By app', group: 'plans' }, { id: 'apps', label: 'App list', group: 'plans' },
  { id: 'builds', label: 'Builds', group: 'orchestrator' }, { id: 'queue', label: 'Queue', group: 'orchestrator' },
  { id: 'test-lane', label: 'Test lane', group: 'testing' }, { id: 'test-runs', label: 'Test runs', group: 'testing' }, { id: 'fixes', label: 'Fix Library', group: 'testing' },
  { id: 'archive', label: 'Archive', group: 'archive' },
  { id: 'driver', label: 'Who drives the builds', group: 'settings' }, { id: 'pipeline', label: 'Pipeline and brake', group: 'settings' },
] as const);
export type Section = (typeof SECTIONS)[number]['id'];
const isSection = (v: unknown): v is Section => SECTIONS.some((s) => s.id === v);
/** What a section is called when it is said ("go to the fix library"). */
const SECTION_WORDS: Record<string, Section> = {
  plans: 'plans', 'the plans': 'plans', 'by app': 'by-app', 'plans by app': 'by-app', apps: 'apps', 'app list': 'apps', 'the app list': 'apps',
  builds: 'builds', 'the builds': 'builds', orchestrator: 'builds', 'the orchestrator': 'builds', queue: 'queue', 'the queue': 'queue',
  testing: 'test-lane', 'test lane': 'test-lane', 'the test lane': 'test-lane', 'test runs': 'test-runs', 'the test runs': 'test-runs', 'test log': 'test-runs', 'the test log': 'test-runs',
  fixes: 'fixes', 'fix library': 'fixes', 'the fix library': 'fixes', archive: 'archive', 'the archive': 'archive',
  driver: 'driver', 'the driver': 'driver', pipeline: 'pipeline', 'the pipeline': 'pipeline', brake: 'pipeline', 'the brake': 'pipeline',
};

const PLAN_FILTERS = ['planned', 'pending', 'queued', 'pipeline', 'done'] as const;
const BUILD_FILTERS = ['pending', 'queued', 'pipeline', 'done'] as const;
const FILTER_LABEL: Record<string, string> = { planned: 'Planned', pending: 'Pending', queued: 'Queued', pipeline: 'In the pipeline', done: 'Done' };
const SCOPES = [['ui', 'Screens'], ['app', 'An app'], ['plugin', 'A plugin'], ['server', 'A server'], ['data', 'Data']] as const;
const NONE = 'none';
/** The columns of the two big grids that can be hidden on a computer (a phone shows two columns whatever is picked). */
export const COLUMNS: Record<'plans' | 'builds', ReadonlyArray<readonly [string, string]>> = Object.freeze({
  plans: [['steps', 'Steps'], ['model', 'Model'], ['updated', 'Changed']],
  builds: [['steps', 'Steps'], ['time', 'Time'], ['pr', 'PR'], ['when', 'Since']],
});
const ARCHIVE_PAGE = 100;
const FLASH_MS = 2400;
const REFRESH_BUSY = 5;
const REFRESH_IDLE = 30;

/** The lists' filters and sort, as kept on axHub. */
export interface SavedView {
  plans: { status: string[]; type: string[]; app: string[]; sort: string; dir: 'asc' | 'desc'; hidden: string[] };
  builds: { status: string[]; hidden: string[] };
  archive: { kind: string; source: string };
}
export const defaultView = (): SavedView => ({ plans: { status: ['planned', 'pending'], type: [], app: [], sort: '', dir: 'asc', hidden: [] }, builds: { status: ['pending', 'queued', 'pipeline'], hidden: [] }, archive: { kind: '', source: '' } });

const list = (v: unknown, of: readonly string[] | null = null): string[] => [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && !!x && (!of || of.includes(x))))].slice(0, 60);

/** The saved view with every part there. Pure. */
export function savedView(doc: M.Doc): SavedView {
  const v: Rec = doc[VIEW_PART] && typeof doc[VIEW_PART] === 'object' ? doc[VIEW_PART] : {};
  const d = defaultView();
  const p: Rec = v.plans && typeof v.plans === 'object' ? v.plans : {};
  const b: Rec = v.builds && typeof v.builds === 'object' ? v.builds : {};
  const a: Rec = v.archive && typeof v.archive === 'object' ? v.archive : {};
  return {
    plans: {
      status: 'status' in p ? list(p.status, PLAN_FILTERS) : d.plans.status, type: list(p.type), app: list(p.app),
      sort: ['title', 'status', 'updated'].includes(p.sort) ? p.sort : '', dir: p.dir === 'desc' ? 'desc' : 'asc', hidden: list(p.hidden, COLUMNS.plans.map(([id]) => id)),
    },
    builds: { status: 'status' in b ? list(b.status, BUILD_FILTERS) : d.builds.status, hidden: list(b.hidden, COLUMNS.builds.map(([id]) => id)) },
    archive: { kind: CONTRACT.archiveKinds.includes(a.kind) ? a.kind : '', source: typeof a.source === 'string' ? a.source.slice(0, 80) : '' },
  };
}

/** What is open on the running screen. Never saved. */
interface Live {
  section: Section;
  /** the plan or build that is open in its list, and which of its steps are open */
  item: string | null;
  steps: Set<string>;
  apps: Set<string>;
  archived: string | null;
  run: string | null;
  fix: string | null;
  app: string | null;
  dialog: Rec | null;
  q: Record<string, string>;
  archiveLimit: number;
  /** what the new-plan form starts with (Add a feature on an app) */
  draft: { type: string; app: string } | null;
}
const lives = new WeakMap<PluginContext, Live>();
const liveOf = (ctx: PluginContext): Live => {
  let l = lives.get(ctx);
  if (!l) lives.set(ctx, (l = { section: 'plans', item: null, steps: new Set(), apps: new Set(), archived: null, run: null, fix: null, app: null, dialog: null, q: {}, archiveLimit: ARCHIVE_PAGE, draft: null }));
  return l;
};

/** What the screen takes from the plugin's commands file: how the document is read and changed, and the store. */
export interface ScreenDeps {
  read(ctx: PluginContext): Promise<M.Doc>;
  /** `own`: a change of Build Studio's own (the view, the Fix Library), made whoever drives the builds */
  change<T>(ctx: PluginContext, fn: (doc: M.Doc) => T, whose?: 'person' | 'pipeline' | 'driver' | 'own'): Promise<T>;
  store(ctx: PluginContext): BuildStudioStore;
  driverSaid(doc: M.Doc): string;
}

/* ------------------------------------------------------------------ small things */

const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v)).trim().slice(0, cap);
const s = (n: number) => (n === 1 ? '' : 's');
const cmd = (id: string) => `${PLUGIN}.${id}`;
const label = (status: string) => M.STATUS[status]?.label ?? status;
const stageOf = (it: Rec): string => M.STATUS[it.status]?.stage ?? '';
const safe = (id: string) => id.replace(/[^A-Za-z0-9._-]+/g, '-');
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
const firstLine = (t: unknown, n = 140) => cut(str(t, 2000).split('\n').find((x) => x.trim())?.trim() ?? '', n);
const ms = (iso: unknown): number => { const n = typeof iso === 'string' && iso ? Date.parse(iso) : NaN; return Number.isNaN(n) ? 0 : n; };

/** How long, in words a glance takes in: "under a minute", "12 min", "3 h 5 min", "2 d 4 h". */
export function span(msec: number): string {
  const m = Math.max(0, Math.floor(msec / 60000));
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/** One press of the page. */
function act(id: string, text: string, command: string, args: Args = {}, more: Rec = {}): Rec {
  return { id, label: text, command: cmd(command), ...(Object.keys(args).length ? { args } : {}), ...more };
}

/** How a status looks: its tone and what is going on (the page animates it; the word is always there). */
function statusChip(it: Rec, at: number): Rec {
  const st = it.status as string;
  const base = { label: label(st) };
  if (st === 'planned') return { ...base, tone: 'muted' };
  if (st === 'pending') return { ...base, tone: 'accent' };
  if (st === 'queued') return { ...base, label: it.emergency ? 'Queued, emergency' : base.label, tone: it.emergency ? 'warning' : 'accent' };
  if (st === 'splitting') return { ...base, anim: 'splitting' };
  if (st === 'building') return { ...base, label: it.stop ? 'Stopping' : base.label, anim: it.stop ? 'fixing' : 'building' };
  if (st === 'testing') return { ...base, label: 'Testing (CI)', anim: 'ci' };
  if (st === 'fix-pr') return { ...base, anim: 'fixing' };
  if (st === 'built') return { ...base, tone: 'success' };
  if (st === 'landing') return { ...base, label: 'Merging', anim: 'merging' };
  if (st === 'landed') return at - ms(it.finishedAt || it.statusAt) < 120_000 ? { ...base, anim: 'landed' } : { ...base, tone: 'success' };
  if (st === 'failed') return { ...base, anim: 'failed' };
  return base;
}
const STEP_LABEL: Record<string, string> = { todo: 'To do', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped' };
function stepChip(st: Rec): Rec {
  const status = (st.status as string) || 'todo';
  if (status === 'running') return { label: st.kill ? 'Stopping' : st.overtime ? 'Running long' : 'Running', anim: st.kill ? 'fixing' : 'running' };
  if (status === 'done') return { label: 'Done', tone: 'success' };
  if (status === 'failed') return { label: st.stuck ? 'Stuck, stopped' : 'Failed', anim: 'failed' };
  return { label: STEP_LABEL[status] ?? status, tone: 'muted' };
}
const RUN_CHIP: Record<string, Rec> = { running: { label: 'Running', anim: 'running' }, built: { label: 'Built', tone: 'success' }, landed: { label: 'Landed', tone: 'success' }, failed: { label: 'Failed', anim: 'failed' }, recalled: { label: 'Recalled', tone: 'muted' } };

/** How long a build has been at it, and what that time is. */
function timer(it: Rec, at: number): { head: string; sub: string } {
  if (stageOf(it) === 'done' && it.startedAt) return { head: span(ms(it.finishedAt || it.statusAt) - ms(it.startedAt)), sub: 'it took' };
  if (stageOf(it) === 'pipeline' && it.startedAt) return { head: span(at - ms(it.startedAt)), sub: 'running' };
  if (it.status === 'queued') return { head: span(at - ms(it.sentAt || it.statusAt)), sub: 'waiting in the queue' };
  if (it.status === 'pending') return { head: span(at - ms(it.statusAt)), sub: 'pending' };
  return { head: '', sub: '' };
}

const typeLabel = (id: string) => CONTRACT.types.list.find((t) => t.id === id)?.label ?? '';
const appName = (doc: M.Doc, id: string) => (id ? A.getApp(doc, id)?.name ?? id : '');
const modelWord = (m: string) => (m ? M.modelLabel(m) : 'Splitter picks');

/** A plan as words to copy: its title, notes and steps. */
export function planText(it: Rec): string {
  const steps: Rec[] = Array.isArray(it.steps) ? it.steps : [];
  return [`# ${it.title}`, str(it.notes, 100_000), ...steps.map((st, i) => `${i + 1}. ${st.title}${st.text ? `\n   ${String(st.text).replace(/\n/g, '\n   ')}` : ''}${(st.files ?? []).length ? `\n   Files: ${(st.files as string[]).join(', ')}` : ''}`)].filter(Boolean).join('\n\n');
}

/* ------------------------------------------------------------------ the screen */

export function createScreen(deps: ScreenDeps) {
  /** Change the saved view (filters, sort): Build Studio's own, whoever drives. */
  const saveView = (ctx: PluginContext, fn: (v: SavedView) => void) => deps.change(ctx, (doc) => { const v = savedView(doc); fn(v); doc[VIEW_PART] = v; return v; }, 'own');

  /* ---------------- parts every section shares ---------------- */

  interface Draw { ctx: PluginContext; doc: M.Doc; live: Live; view: SavedView; narrow: boolean; at: number; lock: string | undefined; apps: Rec[] }

  /** A press that changes the builds: while the old Build Studio drives it says so instead of doing it. */
  const mut = (d: Draw, a: Rec): Rec => (d.lock ? { ...a, disabled: d.lock } : a);

  const typeOptions = () => [{ id: '', label: 'No type yet' }, ...CONTRACT.types.list.map((t) => ({ id: t.id, label: t.label }))];
  const appOptions = (d: Draw) => [{ id: '', label: 'No app yet' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string }))];
  const modelOptions = (auto = 'Splitter picks') => [{ id: '', label: auto }, { id: 'fable', label: M.modelLabel('fable') }, { id: 'opus', label: M.modelLabel('opus') }];

  function nav(d: Draw): Rec {
    const { doc, live } = d;
    const n = (f: (it: M.Item) => boolean) => doc.items.filter(f).length;
    const inPipe = n((it) => M.IN_PIPELINE.has(it.status));
    const queued = n((it) => it.status === 'queued' && M.laneOf(it) === 'live');
    const testing = n((it) => M.laneOf(it) === 'test' && (it.status === 'queued' || M.IN_PIPELINE.has(it.status)));
    const brake = M.control(doc);
    const group = SECTIONS.find((x) => x.id === live.section)!.group;
    const go = (to: Section, text: string, more: Rec = {}) => ({ id: to, label: text, on: live.section === to, action: act(`go-${to}`, text, 'go', { to }), ...more });
    return {
      kind: 'nav', id: 'nav', label: 'Build Studio',
      items: [
        { id: 'plans', label: 'Plans', on: group === 'plans', badge: n((it) => it.status === 'planned' || it.status === 'pending') || undefined, items: [
          go('plans', 'Plans'), go('by-app', 'By app'), go('apps', 'App list'), { separator: true },
          { id: 'new-plan', label: 'New plan', action: act('new-plan', 'New plan', 'go', { to: 'plans', new: true }, { hint: 'Go to the plans, on the new plan line' }) },
        ] },
        { id: 'orchestrator', label: 'Orchestrator', on: group === 'orchestrator', badge: queued + inPipe || undefined, items: [
          go('builds', 'Builds'), go('queue', 'Queue', { badge: queued || undefined }),
          { id: 'slots', label: 'Step slots', action: act('slots', 'Step slots', 'slots', {}, { hint: 'Every step slot and what runs in it' }) }, { separator: true },
          brake.paused
            ? { id: 'resume', label: 'Resume the pipeline', action: mut(d, act('resume', 'Resume the pipeline', 'resume', {}, { say: true })) }
            : { id: 'pause', label: 'Pause the pipeline', action: mut(d, act('pause', 'Pause the pipeline', 'dialog', { dialog: 'pause' }, { hint: 'Nothing new starts; builds already started carry on' })) },
          { id: 'time-check', label: 'Check the step times', action: act('time-check', 'Check the step times', 'time-check', {}, { say: true }) },
        ] },
        { id: 'testing', label: 'Testing', on: group === 'testing', badge: testing || undefined, items: [go('test-lane', 'Test lane'), go('test-runs', 'Test runs'), go('fixes', 'Fix Library', { badge: F.fixes(doc).length || undefined })] },
        { id: 'archive', label: 'Archive', on: group === 'archive', action: act('go-archive', 'Archive', 'go', { to: 'archive' }) },
        { id: 'settings', label: 'Settings', on: group === 'settings', items: [
          // the plugin's own settings page (the shell makes it): builds at once, step slots, the queue limit and the rest
          { id: 'settings-page', label: 'Build Studio settings', hint: 'Builds at once, step slots, the queue limit, the step time cap and the loop check', action: { id: 'settings-page', label: 'Build Studio settings', command: 'amberx.settings.show', args: { owner: PLUGIN } } },
          go('driver', 'Who drives the builds'), go('pipeline', 'Pipeline and brake'),
          { id: 'columns', label: 'Columns…', action: act('columns', 'Columns…', 'dialog', { dialog: 'columns' }, { hint: 'Which columns the plans and the builds show' }) }, { separator: true },
          { id: 'reload', label: 'Read again from axHub', action: act('reload', 'Read again from axHub', 'reload', {}, { say: true }) },
        ] },
      ],
    };
  }

  /** What stands over every section: who drives, and a pipeline that is paused. */
  function notes(d: Draw): Rec[] {
    const out: Rec[] = [];
    if (d.lock && d.live.section !== 'driver') {
      out.push({ kind: 'note', id: 'driver-off', tone: 'warning', title: 'The old Build Studio drives the builds', text: 'Here they are shown, not changed: plans and builds are changed in the old one until the driver is switched over. The Fix Library is this one\'s own and can be changed now.', actions: [act('driver', 'Who drives the builds', 'go', { to: 'driver' })] });
    }
    const brake = M.control(d.doc);
    if (brake.paused && ['builds', 'queue', 'plans'].includes(d.live.section)) {
      out.push({ kind: 'note', id: 'paused', tone: 'warning', title: 'The pipeline is paused', text: `Nothing new starts; builds already started carry on.${brake.why ? ` Why: ${brake.why}.` : ''}${brake.by ? ` Paused by ${brake.by}${brake.at ? `, ${shortStamp(brake.at)}` : ''}.` : ''}`, actions: [mut(d, act('resume', 'Resume the pipeline', 'resume', {}, { tone: 'primary', say: true }))] });
    }
    return out;
  }

  /* ---------------- a plan or a build, opened in its list ---------------- */

  function sendItems(d: Draw, it: M.Item): Rec[] {
    const moves = M.allowedStudio(it.status);
    const out: Rec[] = [];
    if (moves.includes('pending')) out.push(mut(d, act('pend', 'To pending', 'pend', { id: it.id }, { say: true, hint: 'Ready, waiting for you to queue it' })));
    if (moves.includes('queued')) {
      out.push(mut(d, act('queue', 'To the queue', 'queue', { id: it.id, ask: true }, { say: true, tone: 'primary' })));
      out.push(mut(d, act('emergency', 'To the queue, as an emergency', 'emergency', { id: it.id, ask: true }, { say: true, hint: 'It goes to the front of the queue' })));
      out.push(mut(d, act('test-lane', 'To the test lane', 'test-lane', { id: it.id }, { say: true, hint: 'A real build that never lands on main' })));
    }
    return out;
  }
  function recallItems(d: Draw, it: M.Item): Rec[] {
    const out: Rec[] = [];
    if (it.status === 'queued') out.push(mut(d, act('recall-pending', 'Back to pending', 'recall', { id: it.id, to: 'pending' }, { say: true })));
    if (it.status === 'queued' || it.status === 'pending') out.push(mut(d, act('recall-planned', 'Back to planned', 'recall', { id: it.id, to: 'planned' }, { say: true })));
    if (it.status === 'failed') out.push(mut(d, act('replan', 'Plan it again', 'recall', { id: it.id, to: 'planned' }, { say: true, hint: 'A failed build goes back to planned' })));
    const canStop = M.IN_PIPELINE.has(it.status) && !M.endsOf(it).has(it.status) && !CONTRACT.pipelineControl.stop.never.includes(it.status) && !it.stop;
    if (canStop) out.push(mut(d, act('stop', 'Stop the build', 'recall', { id: it.id, to: 'planned' }, { say: true, tone: 'danger', confirm: `Stop "${cut(it.title, 60)}"? The pipeline stops its runs and clears what it left, then it goes back to planned.` })));
    return out;
  }

  /** The menu of a plan or build: only what works on it now, in groups. */
  function itemMenu(d: Draw, it: M.Item, where: Section): Rec[] {
    const open = d.live.item === it.id;
    const out: Rec[] = [act('open', open ? 'Close' : 'Open', 'plan', { id: it.id, in: where, toggle: true })];
    const send = sendItems(d, it);
    if (send.length) out.push({ id: 'send', label: 'Send', items: send });
    const back = recallItems(d, it);
    if (back.length === 1) out.push(back[0]!); else if (back.length) out.push({ id: 'recall', label: 'Recall', items: back });
    if (it.status === 'queued' && M.laneOf(it) === 'live') {
      out.push({ id: 'queue-move', label: 'Move in the queue', items: [
        mut(d, act('front', 'To the front', 'queue.move', { id: it.id, to: 'front' }, { say: true })), mut(d, act('earlier', 'Earlier', 'queue.move', { id: it.id, delta: -1 }, { say: true })),
        mut(d, act('later', 'Later', 'queue.move', { id: it.id, delta: 1 }, { say: true })), mut(d, act('back', 'To the back', 'queue.move', { id: it.id, to: 'back' }, { say: true })),
      ] });
    }
    if (!CONTRACT.modelAssignment.closed.includes(it.status)) {
      out.push({ id: 'model', label: 'Model', items: [
        act('models', 'Model assignment…', 'models', { id: it.id }, { hint: 'The model of the build and of every step' }),
        mut(d, act('model-fable', `${M.modelLabel('fable')} for the whole build`, 'model.set', { id: it.id, model: 'fable' }, { say: true, on: it.model === 'fable' })),
        mut(d, act('model-opus', `${M.modelLabel('opus')} for the whole build`, 'model.set', { id: it.id, model: 'opus' }, { say: true, on: it.model === 'opus' })),
        mut(d, act('model-auto', 'Let the splitter pick', 'model.set', { id: it.id, model: 'auto' }, { say: true, on: !it.model })),
      ] });
    }
    if (M.EDITABLE.has(it.status) && where === 'plans' && !d.view.plans.sort) {
      out.push({ id: 'move', label: 'Move in the list', items: [
        mut(d, act('top', 'To the top', 'plan.move', { id: it.id, index: 0 })), mut(d, act('up', 'Up', 'plan.move', { id: it.id, delta: -1 })),
        mut(d, act('down', 'Down', 'plan.move', { id: it.id, delta: 1 })), mut(d, act('bottom', 'To the bottom', 'plan.move', { id: it.id, index: 1e9 })),
      ] });
    }
    out.push({ id: 'copy', label: 'Copy', items: [mut(d, act('duplicate', 'Copy the plan', 'plan.duplicate', { id: it.id }, { say: true })), act('text', 'Copy as text', 'plan.text', { id: it.id }, { say: true })] });
    if (M.EDITABLE.has(it.status) || it.status === 'landed') out.push({ separator: true }, mut(d, act('archive', 'Archive', 'archive.add', { id: it.id }, { say: true, hint: 'It leaves the plans and is kept in the archive' })));
    if (M.EDITABLE.has(it.status)) out.push(mut(d, act('remove', 'Remove', 'plan.remove', { id: it.id }, { tone: 'danger', hint: 'It can be brought back with Undo' })));
    // the settings that go with these lists: one tap from any row
    out.push({ separator: true }, { id: 'settings', label: 'Settings', items: [
      { id: 'settings-page', label: 'Build Studio settings', command: 'amberx.settings.show', args: { owner: PLUGIN } },
      act('columns', 'Columns…', 'dialog', { dialog: 'columns' }, { hint: 'Which columns the plans and the builds show' }),
      act('brake', 'Pipeline and brake', 'go', { to: 'pipeline' }),
    ] });
    return out;
  }

  /**
   * A plan's or build's steps as rows that open. `kind`: `plan` = the plan's own steps (edited while the plan can be;
   * on a build the splitter made build steps for they are shown as they were written, each with the build steps that
   * do its work), `build` = the build steps the splitter made (what runs).
   */
  function stepsGrid(d: Draw, it: M.Item, kind: 'plan' | 'build' = 'plan'): Rec {
    const made = M.designView(it);
    const asWritten = kind === 'plan' && !!made; // the plan beside its build steps: it does not run
    const editable = kind === 'plan' && M.EDITABLE.has(it.status);
    const steps: Rec[] = kind === 'build' ? (it.buildSteps as Rec[]) : it.steps;
    const total = steps.length;
    const waits = asWritten ? new Map<string, string>() : M.waitLines(steps as M.Step[]);
    const planNo = new Map((it.steps as Rec[]).map((p, i) => [p.id as string, i + 1]));
    const rows = steps.map((st, i) => {
      const run = M.stepModel(it, st);
      const open = d.live.steps.has(st.id);
      const cover: Rec | null = asWritten ? ((made!.covers as Rec[])[i] ?? null) : null;
      const status = cover ? (cover.status as string) : (st.status as string) || 'todo';
      const running = !asWritten && status === 'running';
      const wait = waits.get(st.id) ?? '';
      const chip = cover ? stepChip({ status }) : stepChip(st);
      const builtBy = cover ? ((cover.by as number[]).length ? `built by build step${s((cover.by as number[]).length)} ${(cover.by as number[]).join(', ')} (${cover.done} of ${(cover.by as number[]).length} done)` : 'no build step does this') : '';
      const coversNos: number[] = kind === 'build' ? ((st.covers ?? []) as string[]).map((c) => planNo.get(c) ?? 0).filter(Boolean) : [];
      const covers = coversNos.length ? `does the plan's step${s(coversNos.length)} ${coversNos.join(', ')}` : '';
      const modelBit = asWritten ? (st.model ? `${M.modelLabel(st.model)} (set by hand)` : '') : `${M.modelLabel(run.model)} (${M.pickedBy(run.source)})`;
      const cap = (t: string) => (t ? t[0]!.toUpperCase() + t.slice(1) : '');
      const bits = [cap(builtBy), cap(covers), wait, modelBit, !asWritten && st.minutes ? `${st.minutes} min` : '', (st.files ?? []).length ? `${st.files.length} file${s(st.files.length)}` : '', running ? `running ${span(M.ranFor(st, d.at))}` : '', asWritten ? '' : firstLine(st.result, 90)].filter(Boolean).join(' · ');
      const menu: Rec[] = [act('open', open ? 'Close' : 'Open', 'step.show', { id: it.id, step: st.id })];
      if (editable) {
        menu.push(mut(d, act('done', st.done ? 'Mark not done' : 'Mark done', 'step.done', { id: it.id, step: st.id, done: !st.done })));
        menu.push({ id: 'add', label: 'Add a step', items: [act('above', 'Above this one', 'dialog', { dialog: 'step-new', id: it.id, step: st.id, where: 'before' }), act('below', 'Below this one', 'dialog', { dialog: 'step-new', id: it.id, step: st.id, where: 'after' })] });
        const moves: Rec[] = [];
        if (i > 0) moves.push(mut(d, act('first', 'To the start', 'step.move', { id: it.id, step: st.id, index: 0 })), mut(d, act('up', 'Up', 'step.move', { id: it.id, step: st.id, delta: -1 })));
        if (i < total - 1) moves.push(mut(d, act('down', 'Down', 'step.move', { id: it.id, step: st.id, delta: 1 })), mut(d, act('last', 'To the end', 'step.move', { id: it.id, step: st.id, index: 'end' })));
        moves.push(act('other', 'To another plan…', 'dialog', { dialog: 'step-move', id: it.id, step: st.id }));
        menu.push({ id: 'move', label: 'Move', items: moves });
        menu.push({ separator: true }, mut(d, act('archive', 'Archive this step', 'archive.add', { id: it.id, step: st.id }, { say: true })), mut(d, act('remove', 'Remove', 'step.remove', { id: it.id, step: st.id }, { tone: 'danger', hint: 'It can be brought back with Undo' })));
      }
      if (running && !st.kill) {
        menu.push({ separator: true });
        if (st.overtime) menu.push(mut(d, act('keep', 'Let it keep going', 'step.keep', { id: it.id, step: st.id }, { say: true })));
        menu.push(mut(d, act('kill', 'Stop this step', 'step.kill', { id: it.id, step: st.id }, { say: true, tone: 'danger', confirm: `Stop step ${i + 1}? It is reported failed and takes its normal fix or retry path.` })));
      }
      let detail: Rec[] = [];
      if (open) {
        const locked = !editable || M.IN_PIPELINE.has(it.status);
        if (editable) {
          const save = (field: string, text: string) => mut(d, act(`save-${field}`, text, 'step.edit', { id: it.id, step: st.id }));
          detail.push({ kind: 'form', id: `step-${safe(st.id)}`, label: `Step ${i + 1}`, fields: [
            { id: 'title', kind: 'text', label: 'Step', value: st.title, required: true, wide: true, max: 600, save: save('title', 'Save the step name'), ...(d.lock ? { disabled: d.lock } : {}) },
            { id: 'text', kind: 'area', label: 'What to do', value: st.text ?? '', rows: 5, max: 100_000, wide: true, save: save('text', 'Save what to do'), ...(d.lock ? { disabled: d.lock } : {}) },
            { id: 'files', kind: 'area', label: 'Files it may touch', hint: 'One path on a line. Steps that touch the same files never run side by side.', value: (st.files ?? []).join('\n'), rows: 3, save: save('files', 'Save the files'), ...(d.lock ? { disabled: d.lock } : {}) },
            { id: 'model', kind: 'select', label: 'Model', hint: `${modelWord(run.model)}: ${run.why}.`, value: st.model ?? '', options: modelOptions(`Not picked (${M.modelLabel(run.suggested)})`), save: mut(d, act('save-model', 'Set the model', 'model.set', { id: it.id, step: st.id })), ...(d.lock ? { disabled: d.lock } : {}) },
          ] });
        } else {
          detail.push({ kind: 'facts', items: [
            { label: 'Status', value: '', chip },
            ...(asWritten ? [{ label: 'Built by', value: cap(builtBy) }, ...(st.model ? [{ label: 'Model', value: `${M.modelLabel(st.model)}, set by hand: the build steps that do its work keep it` }] : [])]
              : [{ label: 'Model', value: `${M.modelLabel(run.model)}: ${run.why}` }]),
            ...(covers ? [{ label: 'From the plan', value: `It ${covers}: ${coversNos.map((n) => `${n}. ${str((it.steps as Rec[])[n - 1]?.title, 120)}`).join(' · ')}` }] : []),
            ...(kind === 'build' && st.minutes ? [{ label: 'Planned time', value: `${st.minutes} minute${s(st.minutes)}` }] : []),
            ...(wait ? [{ label: 'Waiting', value: st.waitWhy ? `${wait}: ${st.waitWhy}` : wait }] : []),
            ...(running ? [{ label: 'Running for', value: `${span(M.ranFor(st, d.at))}${st.overtime ? `, past the ${M.stepCap(d.doc).minutes} minute cap` : ''}` }] : []),
            ...(st.kill ? [{ label: 'Asked to stop', value: `${st.kill.reason === 'loop' ? 'Stuck in a loop' : `by ${st.kill.by || 'someone'}`}${st.kill.at ? `, ${shortStamp(st.kill.at)}` : ''}` }] : []),
            ...(st.stuck ? [{ label: 'Stuck', value: str(st.stuck.what, 300) }] : []),
            ...((st.files ?? []).length ? [{ label: 'Files', value: (st.files as string[]).join(', ') }] : []),
            ...((st.checks ?? []).length ? [{ label: 'Done means', value: (st.checks as string[]).join(' · ') }] : []),
          ] });
          if (st.text) detail.push({ kind: 'text', text: str(st.text, 20_000) });
          if (st.result && !asWritten) detail.push({ kind: 'section', id: `result-${safe(st.id)}`, title: 'Result', blocks: [{ kind: 'text', text: str(st.result, 4000), mono: true }] });
        }
        const acts = menu.filter((m) => !m.items && !m.separator && m.id !== 'open');
        if (acts.length && !locked) detail.push({ kind: 'actions', id: `step-acts-${safe(st.id)}`, items: acts });
        else if (running && !st.kill) detail.push({ kind: 'actions', id: `step-acts-${safe(st.id)}`, items: menu.filter((m) => m.id === 'keep' || m.id === 'kill') });
      }
      return {
        id: st.id, open, ...(open ? { detail } : {}), ...(running ? { anim: 'running' } : {}),
        cells: d.narrow ? [{ text: `${i + 1}. ${st.title}`, sub: bits }, { chip }]
          : [{ text: `${i + 1}. ${st.title}`, sub: bits }, asWritten ? { text: st.model ? M.modelLabel(st.model) : '', sub: st.model ? 'set by hand' : '' } : { text: M.modelLabel(run.model), sub: M.pickedBy(run.source) }, { chip }],
        action: act('open', open ? 'Close the step' : 'Open the step', 'step.show', { id: it.id, step: st.id }), menu,
      };
    });
    return {
      kind: 'grid', id: kind === 'build' ? 'build-steps' : 'steps', label: kind === 'build' ? `Build steps of ${it.title}` : made ? `The plan's own steps of ${it.title}` : `Steps of ${it.title}`,
      columns: d.narrow ? [{ id: 'step', label: 'Step', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'step', label: 'Step', size: 'main' }, { id: 'model', label: 'Model', size: 'narrow' }, { id: 'status', label: 'Status', size: 'narrow' }],
      rows,
      empty: { kind: 'state', state: 'empty', title: 'No steps yet', text: editable ? 'Add the first step on the line below. A plan with no steps can still be queued: the pipeline builds it as one step.' : 'This build has no steps.' },
    };
  }

  /** Everything about a plan or build, under its row. */
  function itemDetail(d: Draw, it: M.Item, where: Section): Rec[] {
    const editable = M.EDITABLE.has(it.status);
    const steps: Rec[] = it.steps;
    const made = M.designView(it);
    const shown: Rec[] = made ? [...(it.buildSteps as Rec[]), ...steps] : steps;
    const out: Rec[] = [];
    const b: Rec = it.build ?? {};
    if (editable) {
      const save = (field: string, text: string) => mut(d, act(`save-${field}`, text, 'plan.edit', { id: it.id }));
      const dis = d.lock ? { disabled: d.lock } : {};
      out.push({ kind: 'form', id: 'plan', label: `Plan: ${it.title}`, fields: [
        { id: 'title', kind: 'text', label: 'Plan', value: it.title, required: true, wide: true, max: 600, save: save('title', 'Save the name'), ...dis },
        { id: 'notes', kind: 'area', label: 'Notes', value: it.notes ?? '', rows: 5, max: 100_000, wide: true, placeholder: 'What it is for, and anything a build has to know', save: save('notes', 'Save the notes'), ...dis },
        { id: 'type', kind: 'select', label: 'Type', value: it.type ?? '', options: typeOptions(), save: save('type', 'Set the type'), ...dis },
        { id: 'app', kind: 'select', label: 'App', value: it.app ?? '', options: [...appOptions(d), ...(it.app && !d.apps.some((a) => a.id === it.app) ? [{ id: it.app as string, label: it.app as string }] : [])], save: save('app', 'Set the app'), ...dis },
        { id: 'priority', kind: 'select', label: 'Priority', value: it.priority ?? '', options: CONTRACT.priorities.map((p) => ({ id: p, label: p || 'No priority' })), save: save('priority', 'Set the priority'), ...dis },
        { id: 'model', kind: 'select', label: 'Build model', value: it.model ?? '', options: modelOptions(), hint: M.buildModel(it).suggestedWhy, save: save('model', 'Set the model'), ...dis },
      ] });
      const scopes: string[] = it.scopes ?? [];
      out.push({ kind: 'toolbar', id: 'plan-kind', label: 'Kind of build', groups: [{ label: 'Kind of build', items: [
        { kind: 'text', id: 'kind-label', text: scopes.length ? 'Kind of build (it reads the rules for these):' : 'Kind of build (none picked: it reads every rule):' },
        ...SCOPES.map(([id, text]) => mut(d, act(`scope-${id}`, text, 'plan.edit', { id: it.id, scopes: scopes.includes(id) ? scopes.filter((x) => x !== id) : [...scopes, id] }, { on: scopes.includes(id) }))),
      ] }] });
    } else {
      const t = timer(it, d.at);
      const pr = b.pr?.number ?? it.pr;
      out.push({ kind: 'facts', items: [
        { label: 'Status', value: it.stop ? `Being stopped: it goes back to ${it.stop.to} once the pipeline has cleared what it left` : '', chip: statusChip(it, d.at) },
        ...(t.head ? [{ label: t.sub === 'it took' ? 'It took' : t.sub === 'running' ? 'Running for' : 'Waiting for', value: t.head }] : []),
        ...timesLine(it as Rec).map((x) => ({ label: x.label, value: x.text })),
        { label: 'Lane', value: M.laneOf(it) === 'test' ? `Test lane${it.testLand ? ', then it lands' : ': it never lands on main'}` : `Live${it.emergency ? ', sent as an emergency' : ''}` },
        { label: 'Type and app', value: [typeLabel(it.type), appName(d.doc, it.app)].filter(Boolean).join(' · ') || 'Not said' },
        { label: 'Model', value: it.model ? `${M.modelLabel(it.model)} for the whole build` : M.buildModel(it).suggestedWhy },
        ...(pr ? [{ label: 'Pull request', value: `#${pr}${b.pr?.state ? ` (${b.pr.state})` : ''}${b.pr?.url ? ` · ${b.pr.url}` : ''}` }] : []),
        ...(b.ci?.state ? [{ label: 'CI', value: '', chip: { label: String(b.ci.state), ...(b.ci.state === 'green' || b.ci.state === 'passed' || b.ci.state === 'success' ? { tone: 'success' } : b.ci.state === 'red' || b.ci.state === 'failed' ? { tone: 'danger' } : { anim: 'ci' }) } }] : []),
        ...((b.fixPrs ?? []).length ? [{ label: 'Fix pull requests', value: (b.fixPrs as Rec[]).map((x) => `#${x.number} (${x.state})`).join(', ') }] : []),
        ...(made ? [{ label: 'Build steps', value: `The splitter made ${made.made} build step${s(made.made)} from the plan's ${made.from} step${s(made.from)}. ${made.atOnce} start${made.atOnce === 1 ? 's' : ''} at once${made.slots ? ` (cut for ${made.slots} step slot${s(made.slots)})` : ''}; they run in ${made.groups} group${s(made.groups)}.` }] : []),
        ...(b.pipeline?.note ? [{ label: 'The pipeline says', value: str(b.pipeline.note, 600) }] : []),
      ] });
      if (it.notes) out.push({ kind: 'text', text: str(it.notes, 20_000) });
    }
    const allOpen = shown.length > 0 && shown.every((st) => d.live.steps.has(st.id));
    const expand = shown.length > 1 ? [act('expand', allOpen ? 'Collapse all' : 'Expand all', 'steps.expand', { id: it.id, all: !allOpen }, { tone: 'quiet' })] : [];
    // the build steps the splitter made are what runs: they come first; the plan's own steps stay below, as written
    if (made) {
      out.push({ kind: 'section', id: 'build-steps', title: editable ? 'Build steps of the last run' : 'Build steps', badge: made.made, actions: expand,
        blocks: [{ kind: 'text', tone: 'muted', text: editable
          ? `The splitter made these ${made.made} from the plan's ${made.from} step${s(made.from)} for the run that failed. They are dropped when the plan is recalled; the next send makes new ones.`
          : `The splitter made these ${made.made} from the plan's ${made.from} step${s(made.from)}; ${made.atOnce} start${made.atOnce === 1 ? 's' : ''} at once. They are what runs. The plan below stays as it was written.` },
        stepsGrid(d, it, 'build')] });
    }
    out.push({ kind: 'section', id: 'steps', title: made ? "The plan's own steps" : 'Steps', badge: steps.length || undefined,
      actions: made ? [] : expand,
      blocks: [stepsGrid(d, it), ...(editable ? [{ kind: 'form', id: 'step-add', label: 'Add a step', inline: true, fields: [{ id: 'title', kind: 'text', label: 'New step', placeholder: 'What this step builds', required: true, wide: true, max: 600, ...(d.lock ? { disabled: d.lock } : {}) }], actions: [mut(d, act('add', 'Add step', 'step.add', { id: it.id }, { fields: ['title'] }))] }] : [])] });
    const splitLines: string[] = Array.isArray(b.split?.lines) ? b.split.lines : [];
    if (splitLines.length && where !== 'plans') {
      out.push({ kind: 'section', id: 'split-log', title: 'Split log', badge: splitLines.length,
        blocks: [{ kind: 'text', mono: true, text: str(splitLines.join('\n'), 20_000) }] });
    }
    const send = sendItems(d, it);
    const back = recallItems(d, it);
    const more: Rec[] = [];
    if (!CONTRACT.modelAssignment.closed.includes(it.status)) more.push(act('models', 'Model assignment', 'models', { id: it.id }));
    more.push(act('text', 'Copy as text', 'plan.text', { id: it.id }, { say: true }));
    if (M.EDITABLE.has(it.status) || it.status === 'landed') more.push(mut(d, act('archive', 'Archive', 'archive.add', { id: it.id }, { say: true })));
    if (editable) more.push(mut(d, act('remove', 'Remove', 'plan.remove', { id: it.id }, { tone: 'danger', hint: 'It can be brought back with Undo' })));
    out.push({ kind: 'actions', id: 'plan-acts', items: [...send, ...back, ...more] });
    const history: Rec[] = (it.history ?? []).slice(-12).reverse();
    if (history.length && where !== 'plans') {
      out.push({ kind: 'section', id: 'history', title: 'What happened', blocks: [{ kind: 'grid', id: 'history', label: `What happened to ${it.title}`,
        columns: [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
        rows: history.map((h, i) => ({ id: `h${i}`, cells: [{ text: `${label(h.from)} to ${label(h.to)}`, sub: [h.by ? `by ${h.by}` : '', str(h.why, 200)].filter(Boolean).join(' · ') }, { text: shortStamp(h.at) }] })) }] });
    }
    return out;
  }

  /** One plan or build as a row of a list. */
  function itemRow(d: Draw, it: M.Item, where: Section): Rec {
    const steps: Rec[] = M.runSteps(it); // what runs and is counted: the build steps the splitter made, when there are some
    const done = steps.filter((x) => x.status === 'done').length;
    const open = d.live.item === it.id;
    const sub = [typeLabel(it.type), appName(d.doc, it.app), it.priority, M.laneOf(it) === 'test' ? 'test lane' : '', M.designSaid(it) || `${steps.length} step${s(steps.length)}`].filter(Boolean).join(' · ');
    const chip = statusChip(it, d.at);
    const t = timer(it, d.at);
    const stepsCell = steps.length ? { text: `${done} of ${steps.length}`, meter: { value: done, max: steps.length } } : { text: 'None' };
    const pr = it.build?.pr?.number ?? it.pr;
    // (the cells follow the columns of the grid they are in: the ones he hid are left out, `shownColumns`)
    const hidden = where === 'plans' ? d.view.plans.hidden : d.view.builds.hidden;
    const all: Array<[string, Rec]> = where === 'plans'
      ? [['title', { text: it.title, sub }], ['status', { chip }], ['steps', stepsCell], ['model', { text: modelWord(it.model) }], ['updated', { text: shortStamp(it.updatedAt) }]]
      : [['build', { text: it.title, sub }], ['status', { chip }], ['steps', stepsCell], ['time', { text: t.head, sub: t.sub }], ['pr', { text: pr ? `#${pr}` : '' }], ['when', { text: shortStamp(it.statusAt) }]];
    const cells = d.narrow
      ? [{ text: it.title, sub: [sub, t.head ? `${t.sub} ${t.head}` : ''].filter(Boolean).join(' · ') }, { chip }]
      : all.filter(([id]) => !hidden.includes(id)).map(([, c]) => c);
    return {
      id: it.id, cells, open, ...(open ? { detail: itemDetail(d, it, where) } : {}), ...(chip.anim && chip.anim !== 'landed' ? { anim: chip.anim } : {}),
      action: act('open', open ? `Close` : `Open`, 'plan', { id: it.id, in: where, toggle: true }), menu: itemMenu(d, it, where),
    };
  }

  const inFilter = (it: M.Item, picked: string[]) => !picked.length || picked.some((f) => (f === 'pipeline' ? stageOf(it) === 'pipeline' : f === 'done' ? stageOf(it) === 'done' : it.status === f));

  /* ---------------- Plans ---------------- */

  function plansSection(d: Draw): Rec[] {
    const { doc, view, live } = d;
    const f = view.plans;
    const words = M.fold(live.q.plans ?? '').split(' ').filter(Boolean);
    let rows = doc.items.filter((it) => M.laneOf(it) !== 'test' || M.EDITABLE.has(it.status)).filter((it) => inFilter(it, f.status))
      .filter((it) => !f.type.length || f.type.includes(it.type || NONE)).filter((it) => !f.app.length || f.app.includes(it.app || NONE))
      .filter((it) => words.every((w) => M.fold(`${it.title} ${it.notes}`).includes(w)));
    if (f.sort) {
      const key = (it: M.Item): string | number => (f.sort === 'title' ? M.fold(it.title) : f.sort === 'status' ? M.STATUSES.indexOf(it.status) : ms(it.updatedAt));
      rows = [...rows].sort((a, b) => { const x = key(a); const y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * (f.dir === 'desc' ? -1 : 1); });
    }
    // an opened plan stays in the list while it is open, whatever the filters say
    const open = live.item ? doc.items.find((it) => it.id === live.item) : null;
    if (open && !rows.includes(open) && live.section === 'plans') rows = [open, ...rows];
    const count = (st: string) => doc.items.filter((it) => inFilter(it, [st])).length;
    const types = [...CONTRACT.types.list.map((t) => ({ id: t.id as string, label: t.label as string })), { id: NONE, label: 'No type' }];
    const appIds = [...new Set(doc.items.map((it) => (it.app as string) || NONE))];
    const appsHere = [...d.apps.filter((a) => appIds.includes(a.id)).map((a) => ({ id: a.id as string, label: a.name as string })), ...appIds.filter((id) => id !== NONE && !d.apps.some((a) => a.id === id)).map((id) => ({ id, label: id })), ...(appIds.includes(NONE) ? [{ id: NONE, label: 'No app' }] : [])];
    const filtered = f.type.length + f.app.length > 0 || words.length > 0 || f.status.join() !== defaultView().plans.status.join();
    const sortCol = (col: string, text: string, size?: string) => ({ id: col, label: text, ...(size ? { size } : {}), sort: act(`sort-${col}`, `Sort by ${text.toLowerCase()}`, 'sort', { list: 'plans', by: col }), ...(f.sort === col ? { sorted: f.dir } : {}) });
    const undo = (doc.undo ?? []).length;
    const draft = live.draft ?? { type: '', app: '' };
    // the search and what goes with it: at the end of the bar on a computer, first on a phone (the bar scrolls sideways there)
    const findGroup = { label: 'Find', items: [
      { kind: 'search', id: 'q', label: 'Search the plans', placeholder: 'Search the plans', value: live.q.plans ?? '', arg: 'q', action: act('search', 'Search the plans', 'search', { list: 'plans' }) },
      ...(filtered ? [act('clear', 'Clear filters', 'filter.clear', { list: 'plans' })] : []),
      ...(f.sort ? [act('my-order', 'My order', 'sort', { list: 'plans', by: '' }, { hint: 'Back to the order you gave the plans' })] : []),
      ...(undo ? [mut(d, act('undo', 'Undo removal', 'undo', {}, { say: true, hint: 'Bring the plan or step removed last back' }))] : []),
    ] };
    return [
      { kind: 'head', title: 'Plans', text: `${count('planned')} planned, ${count('pending')} pending. A new plan is planned; send it to pending, or straight to the queue.` },
      { kind: 'form', id: 'new-plan', label: 'New plan', inline: true, fields: [
        { id: 'title', kind: 'text', label: 'New plan', placeholder: 'What should be built', required: true, wide: true, max: 600, ...(d.lock ? { disabled: d.lock } : {}) },
        { id: 'type', kind: 'select', label: 'Type', value: draft.type, options: [{ id: '', label: 'Work it out from the name' }, ...CONTRACT.types.list.map((t) => ({ id: t.id, label: t.label }))], ...(d.lock ? { disabled: d.lock } : {}) },
        { id: 'app', kind: 'select', label: 'App', value: draft.app, options: [{ id: '', label: 'Work it out from the steps' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string }))], ...(d.lock ? { disabled: d.lock } : {}) },
      ], actions: [mut(d, act('add', 'Add plan', 'plan.add', {}, { tone: 'primary', fields: ['title', 'type', 'app'] }))] },
      { kind: 'toolbar', id: 'plans', label: 'Filter the plans', groups: [
        ...(d.narrow ? [findGroup] : []),
        { label: 'Status', caption: 'Status', items: PLAN_FILTERS.map((st) => act(`status-${st}`, `${FILTER_LABEL[st]} ${count(st)}`, 'filter', { list: 'plans', key: 'status', value: st }, { on: f.status.includes(st), hint: `Show the plans that are ${FILTER_LABEL[st]!.toLowerCase()}` })) },
        { label: 'Type', caption: 'Type', items: types.map((t) => act(`type-${t.id}`, t.label, 'filter', { list: 'plans', key: 'type', value: t.id }, { on: f.type.includes(t.id) })) },
        ...(appsHere.length > 1 ? [{ label: 'App', caption: 'App', items: appsHere.map((a) => act(`app-${safe(a.id)}`, a.label, 'filter', { list: 'plans', key: 'app', value: a.id }, { on: f.app.includes(a.id) })) }] : []),
        ...(d.narrow ? [] : [findGroup]),
      ] },
      { kind: 'grid', id: 'plans', label: 'Plans',
        columns: d.narrow ? [sortCol('title', 'Plan', 'main'), sortCol('status', 'Status', 'narrow')] : [sortCol('title', 'Plan', 'main'), sortCol('status', 'Status', 'narrow'), { id: 'steps', label: 'Steps', size: 'narrow' }, { id: 'model', label: 'Model', size: 'narrow' }, sortCol('updated', 'Changed', 'narrow')].filter((c) => !f.hidden.includes(c.id)),
        rows: rows.map((it) => itemRow(d, it, 'plans')),
        count: `${rows.length} of ${doc.items.length} plan${s(doc.items.length)} and build${s(doc.items.length)}`,
        empty: doc.items.length
          ? { kind: 'state', state: 'empty', title: 'Nothing matches', text: 'No plan fits these filters. Clear them to see every plan that is not sent yet.', actions: [act('clear', 'Clear filters', 'filter.clear', { list: 'plans' }, { tone: 'primary' })] }
          : { kind: 'state', state: 'empty', title: 'No plans yet', text: d.lock ? 'The old Build Studio has not been read yet, so its plans are not here.' : 'Type what should be built on the line above and press Add plan. Its steps come next, then you queue it.' },
      },
    ];
  }

  function byAppSection(d: Draw): Rec[] {
    const { doc, live } = d;
    const ids: string[] = [...d.apps.map((a) => a.id as string), ...doc.items.map((it) => it.app as string).filter(Boolean)];
    const groups = [...new Set(ids)].map((id) => ({ id, name: appName(doc, id), description: str(A.getApp(doc, id)?.description, 300), items: doc.items.filter((it) => it.app === id) }));
    const none = doc.items.filter((it) => !it.app);
    if (none.length) groups.push({ id: NONE, name: 'No app yet', description: 'Plans that name no app', items: none });
    const c = (items: M.Item[], f: string) => items.filter((it) => inFilter(it, [f])).length;
    return [
      { kind: 'head', title: 'Plans by app', text: 'Every app on the list with its plans and builds. Open an app to see them; Add a feature starts a plan for it.' },
      { kind: 'grid', id: 'by-app', label: 'Plans by app',
        columns: d.narrow ? [{ id: 'app', label: 'App', size: 'main' }, { id: 'plans', label: 'Plans', size: 'narrow', align: 'end' }] : [{ id: 'app', label: 'App', size: 'main' }, { id: 'waiting', label: 'Not sent', size: 'narrow', align: 'end' }, { id: 'queued', label: 'Queued', size: 'narrow', align: 'end' }, { id: 'pipeline', label: 'In the pipeline', size: 'narrow', align: 'end' }, { id: 'done', label: 'Done', size: 'narrow', align: 'end' }],
        rows: groups.map((g) => {
          const open = live.apps.has(g.id);
          const add = g.id === NONE ? [] : [act('feature', 'Add a feature', 'go', { to: 'plans', new: true, type: 'feature', app: g.id }, { hint: `Start a plan for ${g.name}` })];
          return {
            id: g.id, open,
            cells: d.narrow ? [{ text: g.name, sub: g.description }, { text: String(g.items.length) }] : [{ text: g.name, sub: g.description }, { text: String(c(g.items, 'planned') + c(g.items, 'pending')) }, { text: String(c(g.items, 'queued')) }, { text: String(c(g.items, 'pipeline')) }, { text: String(c(g.items, 'done')) }],
            action: act('open', open ? 'Close' : 'Open', 'app.show', { id: g.id }), menu: [act('open', open ? 'Close' : 'Open', 'app.show', { id: g.id }), ...add],
            ...(open ? { detail: [
              { kind: 'grid', id: `app-${safe(g.id)}`, label: `Plans of ${g.name}`, columns: [{ id: 'plan', label: 'Plan', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }],
                rows: g.items.map((it) => ({ id: it.id, cells: [{ text: it.title, sub: [typeLabel(it.type), M.designSaid(it) || `${(it.steps as Rec[]).length} step${s((it.steps as Rec[]).length)}`].filter(Boolean).join(' · ') }, { chip: statusChip(it, d.at) }], action: act('open', 'Open the plan', 'plan', { id: it.id }) })),
                empty: { kind: 'state', state: 'empty', title: 'No plans for this app', text: 'Add a feature starts one.', actions: add } },
              ...(add.length ? [{ kind: 'actions', id: `app-acts-${safe(g.id)}`, items: add }] : []),
            ] } : {}),
          };
        }),
        empty: { kind: 'state', state: 'empty', title: 'No apps yet', text: 'The app list is empty. Add an app on the App list page.', actions: [act('apps', 'App list', 'go', { to: 'apps' }, { tone: 'primary' })] },
      },
    ];
  }

  function appsSection(d: Draw): Rec[] {
    const { doc, live } = d;
    const dis = d.lock ? { disabled: d.lock } : {};
    return [
      { kind: 'head', title: 'App list', text: 'The apps a plan can be built in. A plan of the type New app adds its app here by itself.' },
      { kind: 'form', id: 'new-app', label: 'Add an app', inline: true, fields: [
        { id: 'name', kind: 'text', label: 'New app', placeholder: 'Its name', required: true, max: 80, ...dis }, { id: 'description', kind: 'text', label: 'What it is', placeholder: 'One line about it', max: 400, wide: true, ...dis },
      ], actions: [mut(d, act('add', 'Add app', 'app.add', {}, { tone: 'primary', fields: ['name', 'description'], say: true }))] },
      { kind: 'grid', id: 'apps', label: 'App list',
        columns: d.narrow ? [{ id: 'app', label: 'App', size: 'main' }, { id: 'plans', label: 'Plans', size: 'narrow', align: 'end' }] : [{ id: 'app', label: 'App', size: 'main' }, { id: 'id', label: 'Id', size: 'narrow' }, { id: 'plans', label: 'Plans', size: 'narrow', align: 'end' }],
        rows: d.apps.map((a) => {
          const open = live.app === a.id;
          const plans = doc.items.filter((it) => it.app === a.id).length;
          const remove = mut(d, act('remove', 'Take it off the list', 'app.remove', { id: a.id }, { tone: 'danger', say: true, confirm: `Take ${a.name} off the app list?${plans ? ` ${plans} plan${s(plans)} still name${plans === 1 ? 's' : ''} it and keep${plans === 1 ? 's' : ''} doing so.` : ''}` }));
          const feature = act('feature', 'Add a feature', 'go', { to: 'plans', new: true, type: 'feature', app: a.id });
          return {
            id: a.id, open, cells: d.narrow ? [{ text: a.name, sub: str(a.description, 300) }, { text: String(plans) }] : [{ text: a.name, sub: str(a.description, 300) }, { text: a.id, mono: true }, { text: String(plans) }],
            action: act('open', open ? 'Close' : 'Open', 'app.open', { id: a.id }), menu: [act('open', open ? 'Close' : 'Open', 'app.open', { id: a.id }), feature, { separator: true }, remove],
            ...(open ? { detail: [
              { kind: 'form', id: `app-${safe(a.id)}`, label: `App: ${a.name}`, fields: [
                { id: 'name', kind: 'text', label: 'Name', value: a.name, required: true, max: 80, save: mut(d, act('save-name', 'Save the name', 'app.edit', { id: a.id })), ...dis },
                { id: 'description', kind: 'area', label: 'What it is', value: a.description ?? '', rows: 2, max: 400, wide: true, save: mut(d, act('save-description', 'Save what it is', 'app.edit', { id: a.id })), ...dis },
              ] },
              { kind: 'actions', id: `app-acts-${safe(a.id)}`, items: [feature, remove] },
            ] } : {}),
          };
        }),
        empty: { kind: 'state', state: 'empty', title: 'No apps on the list', text: 'Add the first app on the line above.' },
      },
    ];
  }

  /* ---------------- Orchestrator ---------------- */

  /** What a step slot is doing, in words: the badge, its ticker and the dialog's row. */
  function slotViews(d: Draw): Rec[] {
    const slots: Rec[] = M.stepSlots(d.doc).slots;
    return slots.map((r) => {
      if (r.empty) return { slot: r.slot, free: true, text: 'free' };
      const it = d.doc.items.find((x) => x.id === r.id);
      const total = it ? M.runSteps(it).length : 0;
      const st = it ? M.runSteps(it).find((x) => x.id === r.step) : null;
      const chip = it ? statusChip(it, d.at) : { label: 'Running', anim: 'running' };
      const anim = st?.kill ? 'fixing' : chip.anim && chip.anim !== 'failed' ? chip.anim : 'running';
      const ran = span(d.at - ms(r.since));
      return {
        slot: r.slot, free: false, id: r.id, step: r.step, n: r.n, total, title: r.title, stepTitle: r.stepTitle, lane: r.lane, model: r.model, since: r.since, result: r.result, anim, st, it,
        text: `s${r.n}/${total} · ${cut(String(r.title), 28)}`,
        ticker: `step ${r.n} of ${total}: ${r.stepTitle} · ${r.title} · ${M.modelLabel(r.model)} · ${chip.label.toLowerCase()} · ${ran}${st?.overtime ? ' · running long' : ''}${st?.kill ? ' · asked to stop' : ''}`,
        ran,
      };
    });
  }
  const slotBadges = (d: Draw): Rec => ({
    kind: 'badges', id: 'slots', label: 'Step slots',
    items: slotViews(d).map((v) => ({
      id: `slot-${v.slot}`, label: `${v.slot}`, text: v.text, ...(v.free ? {} : { ticker: v.ticker, anim: v.anim }),
      action: act(`slot-${v.slot}`, 'Open the step slots', 'slots', { slot: v.slot }, { hint: v.free ? `Slot ${v.slot} is free` : `Slot ${v.slot}: ${v.ticker}` }),
    })),
  });

  function buildsSection(d: Draw, lane: 'live' | 'test'): Rec[] {
    const { doc, view } = d;
    const q = M.queue(doc, lane);
    const brake = M.control(doc, lane);
    const pipe = P.status(doc.pipeline);
    const picked = lane === 'live' ? view.builds.status : [];
    const all = M.inLane(doc, lane).filter((it) => it.status !== 'planned');
    const shown = defaultOrder(all.filter((it) => inFilter(it, picked)).map((it) => ({ ...it, id: it.id, status: it.status, queueRank: it.queueRank })), q.map((it) => it.id)) as unknown as M.Item[];
    const open = d.live.item ? doc.items.find((it) => it.id === d.live.item && M.laneOf(it) === lane && it.status !== 'planned') : null;
    const rows = open && !shown.some((it) => it.id === open.id) ? [open, ...shown] : shown;
    const count = (st: string) => all.filter((it) => inFilter(it, [st])).length;
    const going = all.filter((it) => M.IN_PIPELINE.has(it.status)).length;
    const slots = M.stepSlots(doc);
    const head = lane === 'live'
      ? { kind: 'head', title: 'Orchestrator', text: `${going} of ${brake.cap} build${s(brake.cap)} running, ${q.length} queued of ${brake.queueLimit.limit}. Step slots: ${slots.used} of ${slots.total} in use.${D.drives(doc) && pipe.state === 'off' ? ' No pipeline is running: queued builds wait in queue order.' : pipe.state !== 'off' ? ` ${pipe.label} is ${pipe.state}.` : ''}` }
      : { kind: 'head', title: 'Test lane', text: `${CONTRACT.lanes.list.find((x) => x.id === 'test')!.help} ${going} running, ${q.length} queued.`,
        actions: [brake.paused ? mut(d, act('resume', 'Resume the test lane', 'test-lane.resume', {}, { say: true, tone: 'primary' })) : mut(d, act('pause', 'Pause the test lane', 'test-lane.pause', {}, { say: true }))] };
    const cols = d.narrow
      ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }]
      : [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'steps', label: 'Steps', size: 'narrow' }, { id: 'time', label: 'Time', size: 'narrow' }, { id: 'pr', label: 'PR', size: 'narrow' }, { id: 'when', label: 'Since', size: 'narrow' }].filter((c) => !view.builds.hidden.includes(c.id));
    return [
      head,
      ...(lane === 'test' && brake.paused ? [{ kind: 'note', id: 'test-paused', tone: 'warning', title: 'The test lane is paused', text: `No test build starts; one already started carries on.${brake.why ? ` Why: ${brake.why}.` : ''}` }] : []),
      ...(lane === 'live' ? [slotBadges(d), { kind: 'toolbar', id: 'builds', label: 'Filter the builds', groups: [
        { label: 'Status', caption: 'Status', items: BUILD_FILTERS.map((st) => act(`status-${st}`, `${FILTER_LABEL[st]} ${count(st)}`, 'filter', { list: 'builds', key: 'status', value: st }, { on: picked.includes(st), hint: `Show the builds that are ${FILTER_LABEL[st]!.toLowerCase()}` })) },
        { label: 'Pipeline', items: [brake.paused ? mut(d, act('resume', 'Resume', 'resume', {}, { say: true, hint: 'Let builds start again' })) : mut(d, act('pause', 'Pause', 'dialog', { dialog: 'pause' }, { hint: 'Nothing new starts; builds already started carry on' }))] },
      ] }] : []),
      { kind: 'grid', id: lane === 'live' ? 'builds' : 'test-builds', label: lane === 'live' ? 'Builds' : 'Test builds', columns: cols, rows: rows.map((it) => itemRow(d, it, lane === 'live' ? 'builds' : 'test-lane')),
        count: `${rows.length} of ${all.length} build${s(all.length)}`,
        empty: all.length
          ? { kind: 'state', state: 'empty', title: 'Nothing matches', text: 'No build is in the statuses picked above. Pick another status to see the rest.', actions: [act('clear', 'Show what is going on', 'filter.clear', { list: 'builds' }, { tone: 'primary' })] }
          : { kind: 'state', state: 'empty', title: lane === 'live' ? 'No builds yet' : 'No test builds yet', text: lane === 'live' ? 'A plan becomes a build when it is sent to pending or to the queue. Send one from Plans.' : 'Send a plan to the test lane from its menu in Plans: a real build through the real pipeline that never lands on main.', actions: [act('plans', 'Go to the plans', 'go', { to: 'plans' }, { tone: 'primary' })] },
      },
    ];
  }

  function queueSection(d: Draw): Rec[] {
    const { doc } = d;
    const q = M.queue(doc);
    const limit = M.queueLimit(doc);
    const held: Rec[] = M.control(doc).held ?? [];
    return [
      { kind: 'head', title: 'Queue', text: `${limit.count} of ${limit.limit} queued. Builds start from the top; an emergency send goes to the front. The limit is in Build Studio settings.`,
        actions: [{ id: 'settings', label: 'Queue limit', command: 'amberx.settings.show', args: { owner: PLUGIN }, hint: 'The queue limit is one of Build Studio\'s settings' }] },
      { kind: 'grid', id: 'queue', label: 'Queue',
        columns: d.narrow ? [{ id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'place', label: 'Place', size: 'narrow', align: 'end' }, { id: 'build', label: 'Build', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'queued', label: 'Queued', size: 'narrow' }, { id: 'waiting', label: 'Waiting', size: 'narrow' }],
        rows: q.map((it, i) => {
          const why = held.find((h) => h.id === it.id);
          const sub = [typeLabel(it.type), appName(doc, it.app), why?.why ? `waits: ${str(why.why, 160)}` : ''].filter(Boolean).join(' · ');
          return {
            id: it.id, cells: d.narrow ? [{ text: `${i + 1}. ${it.title}`, sub }, { chip: statusChip(it, d.at) }] : [{ text: String(i + 1) }, { text: it.title, sub }, { chip: statusChip(it, d.at) }, { text: shortStamp(queuedAt(it as Rec)) }, { text: span(d.at - ms(it.sentAt || it.statusAt)) }],
            action: act('open', 'Open the build', 'plan', { id: it.id, in: 'builds' }), menu: itemMenu(d, it, 'queue').filter((m) => m.id !== 'open'),
          };
        }),
        empty: { kind: 'state', state: 'empty', title: 'Nothing is queued', text: 'Queue a plan from Plans and it waits here until the pipeline takes it.', actions: [act('plans', 'Go to the plans', 'go', { to: 'plans' }, { tone: 'primary' })] },
      },
    ];
  }

  /* ---------------- Testing ---------------- */

  async function testRunsSection(d: Draw): Promise<Rec[]> {
    const st = deps.store(d.ctx);
    const { rows, total } = await st.testLogList({ limit: 100 });
    const open = d.live.run ? await st.testLogGet(d.live.run) : null;
    return [
      { kind: 'head', title: 'Test runs', text: 'Every build that went through the test lane, the newest first. Open one for everything that happened in it.' },
      { kind: 'grid', id: 'test-runs', label: 'Test runs',
        columns: d.narrow ? [{ id: 'run', label: 'Run', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }] : [{ id: 'run', label: 'Run', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }, { id: 'steps', label: 'Steps', size: 'narrow', align: 'end' }, { id: 'started', label: 'Started', size: 'narrow' }, { id: 'finished', label: 'Finished', size: 'narrow' }],
        rows: rows.map((r) => {
          const id = String(r.id);
          const isOpen = open && String(open.id) === id;
          const chip = RUN_CHIP[String(r.state)] ?? { label: String(r.state || 'Unknown'), tone: 'muted' };
          const events: Rec[] = isOpen && Array.isArray(open.events) ? (open.events as Rec[]) : [];
          return {
            id, open: !!isOpen,
            cells: d.narrow ? [{ text: String(r.title), sub: `${shortStamp(String(r.startedAt))}${r.startedBy ? ` · by ${String(r.startedBy)}` : ''}` }, { chip }] : [{ text: String(r.title), sub: r.startedBy ? `sent by ${String(r.startedBy)}` : '' }, { chip }, { text: String(r.steps ?? 0) }, { text: shortStamp(String(r.startedAt)) }, { text: shortStamp(String(r.finishedAt || '')) }],
            action: act('open', isOpen ? 'Close' : 'Open', 'test-log.run', { id, toggle: true }),
            ...(isOpen ? { detail: [{ kind: 'grid', id: `run-${safe(id)}`, label: `What happened in ${String(r.title)}`, columns: [{ id: 'what', label: 'What happened', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
              rows: events.map((e, i) => ({ id: `e${i}`, cells: [{ text: str(e.text ?? e.note ?? e.status ?? e.kind, 600) || String(e.kind ?? 'event'), sub: [e.kind, e.by ? `by ${e.by}` : ''].filter(Boolean).join(' · ') }, { text: shortStamp(e.at) }] })),
              empty: { kind: 'state', state: 'empty', title: 'Nothing recorded', text: 'This run has no events.' } }] } : {}),
          };
        }),
        count: total > rows.length ? `The newest ${rows.length} of ${total} runs` : `${total} run${s(total)}`,
        empty: { kind: 'state', state: 'empty', title: 'No test run yet', text: 'A run shows up here when a plan is sent to the test lane.', actions: [act('test-lane', 'Go to the test lane', 'go', { to: 'test-lane' }, { tone: 'primary' })] },
      },
    ];
  }

  function fixesSection(d: Draw): Rec[] {
    const { doc, live } = d;
    const all = F.fixes(doc);
    const rows = F.searchFixes(doc, live.q.fixes ?? '');
    const undo = !!doc[F.FIXES_UNDO_PART];
    return [
      { kind: 'head', title: 'Fix Library', text: 'Failures that were seen before, each with what fixes it. A fix run of the pipeline reads it first, so a known failure is never worked out twice.' },
      { kind: 'form', id: 'new-fix', label: 'New fix', fields: [
        { id: 'title', kind: 'text', label: 'New fix', placeholder: 'What goes wrong, in a few words', required: true, wide: true, max: 200 },
        { id: 'fails', kind: 'area', label: 'What fails', placeholder: 'The words the log shows, and when it happens', rows: 3, max: 8000 },
        { id: 'fix', kind: 'area', label: 'What fixes it', placeholder: 'What to do about it', rows: 3, max: 8000 },
        { id: 'app', kind: 'select', label: 'App', value: '', options: [{ id: '', label: 'Every app' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string }))] },
      ], actions: [act('add', 'Add fix', 'fix.add', {}, { tone: 'primary', fields: ['title', 'fails', 'fix', 'app'] })] },
      ...(all.length || undo ? [{ kind: 'toolbar', id: 'fixes', label: 'Find a fix', groups: [{ label: 'Find', items: [
        { kind: 'search', id: 'q', label: 'Search the Fix Library', placeholder: 'Search the Fix Library', value: live.q.fixes ?? '', arg: 'q', action: act('search', 'Search the Fix Library', 'search', { list: 'fixes' }) },
        ...(undo ? [act('undo', 'Undo removal', 'fix.undo', {}, { say: true, hint: 'Bring the fix removed last back' })] : []),
      ] }] }] : []),
      { kind: 'grid', id: 'fixes', label: 'Fix Library',
        columns: d.narrow ? [{ id: 'fix', label: 'Fix', size: 'main' }] : [{ id: 'fix', label: 'Fix', size: 'main' }, { id: 'app', label: 'App', size: 'narrow' }, { id: 'changed', label: 'Changed', size: 'narrow' }],
        rows: rows.map((f) => {
          const open = live.fix === f.id;
          const remove = act('remove', 'Remove', 'fix.remove', { id: f.id }, { tone: 'danger', hint: 'It can be brought back with Undo' });
          return {
            id: f.id, open, cells: d.narrow ? [{ text: f.title, sub: [f.app ? appName(doc, f.app) : '', firstLine(f.fails, 100)].filter(Boolean).join(' · ') }] : [{ text: f.title, sub: firstLine(f.fails) }, { text: f.app ? appName(doc, f.app) : 'Every app' }, { text: shortStamp(f.updatedAt), sub: f.updatedBy ? `by ${f.updatedBy}` : '' }],
            action: act('open', open ? 'Close' : 'Open', 'fix.show', { id: f.id, toggle: true }), menu: [act('open', open ? 'Close' : 'Open', 'fix.show', { id: f.id, toggle: true }), act('text', 'Copy as text', 'fix.show', { id: f.id, copy: true }, { say: true }), { separator: true }, remove],
            ...(open ? { detail: [
              { kind: 'form', id: `fix-${safe(f.id)}`, label: `Fix: ${f.title}`, fields: [
                { id: 'title', kind: 'text', label: 'Name', value: f.title, required: true, wide: true, max: 200, save: act('save-title', 'Save the name', 'fix.edit', { id: f.id }) },
                { id: 'fails', kind: 'area', label: 'What fails', value: f.fails, rows: 4, max: 8000, save: act('save-fails', 'Save what fails', 'fix.edit', { id: f.id }) },
                { id: 'fix', kind: 'area', label: 'What fixes it', value: f.fix, rows: 4, max: 8000, save: act('save-fix', 'Save what fixes it', 'fix.edit', { id: f.id }) },
                { id: 'app', kind: 'select', label: 'App', value: f.app, options: [{ id: '', label: 'Every app' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string })), ...(f.app && !d.apps.some((a) => a.id === f.app) ? [{ id: f.app, label: f.app }] : [])], save: act('save-app', 'Set the app', 'fix.edit', { id: f.id }) },
              ] },
              { kind: 'facts', items: [{ label: 'Added', value: `${shortStamp(f.addedAt)}${f.addedBy ? ` by ${f.addedBy}` : ''}` }, { label: 'Changed', value: `${shortStamp(f.updatedAt)}${f.updatedBy ? ` by ${f.updatedBy}` : ''}` }] },
              { kind: 'actions', id: `fix-acts-${safe(f.id)}`, items: [remove] },
            ] } : {}),
          };
        }),
        count: rows.length === all.length ? `${all.length} fix${all.length === 1 ? '' : 'es'}` : `${rows.length} of ${all.length} fixes`,
        empty: all.length
          ? { kind: 'state', state: 'empty', title: 'Nothing found', text: 'No fix holds those words. Clear the search to see them all.', actions: [act('clear', 'Clear the search', 'search', { list: 'fixes', q: '' }, { tone: 'primary' })] }
          : { kind: 'state', state: 'empty', title: 'The Fix Library is empty', text: 'When a failure and its fix are worth keeping, write them on the lines above. The next fix run reads them before it starts.' },
      },
    ];
  }

  /* ---------------- Archive ---------------- */

  async function archiveSection(d: Draw): Promise<Rec[]> {
    const { live, view } = d;
    const st = deps.store(d.ctx);
    const got = await st.archiveList({ q: live.q.archive ?? '', kind: view.archive.kind, source: view.archive.source, limit: live.archiveLimit, offset: 0 });
    const open = live.archived ? await st.archiveGet(live.archived) : null;
    const KIND: Record<string, string> = { plan: 'Plan', step: 'Step', 'build-record': 'Build record' };
    const sources = Object.keys(got.counts.sourceSet ?? {}).sort();
    const filtered = !!(live.q.archive || view.archive.kind || view.archive.source);
    return [
      { kind: 'head', title: 'Archive', text: 'Archived plans, steps and old build records. They never come back by themselves: bring one back as a plan, or delete it for good.' },
      { kind: 'toolbar', id: 'archive', label: 'Find in the archive', groups: [{ label: 'Find', items: [
        { kind: 'search', id: 'q', label: 'Search the archive', placeholder: 'Search the archive', value: live.q.archive ?? '', arg: 'q', action: act('search', 'Search the archive', 'search', { list: 'archive' }) },
        { kind: 'select', id: 'kind', label: 'Kind', value: view.archive.kind, arg: 'value', options: [{ id: '', label: 'Every kind' }, ...CONTRACT.archiveKinds.map((k) => ({ id: k, label: `${KIND[k] ?? k}s${got.counts.kind?.[k] ? ` (${got.counts.kind[k]})` : ''}` }))], action: act('kind', 'Filter by kind', 'filter', { list: 'archive', key: 'kind' }) },
        ...(sources.length > 1 ? [{ kind: 'select', id: 'source', label: 'Where it came from', value: view.archive.source, arg: 'value', options: [{ id: '', label: 'Every source' }, ...sources.map((x) => ({ id: x, label: `${x} (${got.counts.sourceSet[x]})` }))], action: act('source', 'Filter by source', 'filter', { list: 'archive', key: 'source' }) }] : []),
        ...(filtered ? [act('clear', 'Clear filters', 'filter.clear', { list: 'archive' })] : []),
      ] }] },
      { kind: 'grid', id: 'archive', label: 'Archive',
        columns: d.narrow ? [{ id: 'title', label: 'Archived', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }] : [{ id: 'title', label: 'Archived', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }, { id: 'status', label: 'It was', size: 'narrow' }, { id: 'when', label: 'When', size: 'narrow' }],
        rows: got.rows.map((r) => {
          const id = String(r.id);
          const isOpen = open && String(open.id) === id;
          const item: Rec = isOpen && open.item && typeof open.item === 'object' ? (open.item as Rec) : {};
          const steps: Rec[] = Array.isArray(item.steps) ? item.steps : [];
          const acts = [
            mut(d, act('restore', 'Bring back as a plan', 'archive.restore', { id }, { say: true, tone: 'primary' })),
            mut(d, act('restore-pending', 'Bring back, pending', 'archive.restore', { id, to: 'pending' }, { say: true })),
            mut(d, act('restore-queued', 'Bring back and queue', 'archive.restore', { id, to: 'queued' }, { say: true })),
            act('text', 'Copy as text', 'archive.show', { id, copy: true }, { say: true }),
            mut(d, act('delete', 'Delete for good', 'archive.delete', { id }, { tone: 'danger', say: true, confirm: `Delete "${cut(String(r.title), 60)}" from the archive for good? It cannot be brought back.` })),
          ];
          return {
            id, open: !!isOpen,
            cells: d.narrow ? [{ text: String(r.title), sub: [`${shortStamp(String(r.archivedAt))} by ${String(r.archivedBy)}`, str(r.reason, 120)].filter(Boolean).join(' · ') }, { chip: { label: KIND[String(r.kind)] ?? String(r.kind), tone: 'muted' } }]
              : [{ text: String(r.title), sub: [r.plan && typeof r.plan === 'object' ? `from ${String((r.plan as Rec).title)}` : '', str(r.reason, 160)].filter(Boolean).join(' · ') }, { chip: { label: KIND[String(r.kind)] ?? String(r.kind), tone: 'muted' } }, { text: r.status ? label(String(r.status)) : '' }, { text: shortStamp(String(r.archivedAt)), sub: `by ${String(r.archivedBy)}` }],
            action: act('open', isOpen ? 'Close' : 'Open', 'archive.show', { id, toggle: true }),
            menu: [act('open', isOpen ? 'Close' : 'Open', 'archive.show', { id, toggle: true }), { id: 'restore', label: 'Bring back', items: acts.slice(0, 3) }, acts[3]!, { separator: true }, acts[4]!],
            ...(isOpen ? { detail: [
              { kind: 'facts', items: [
                { label: 'Archived', value: `${shortStamp(String(open.archivedAt))} by ${String(open.archivedBy)}` }, ...(open.reason ? [{ label: 'Why', value: str(open.reason, 2000) }] : []),
                { label: 'Came from', value: String(open.sourceSet ?? '') }, ...(item.type || item.app ? [{ label: 'Type and app', value: [typeLabel(String(item.type ?? '')), String(item.app ?? '')].filter(Boolean).join(' · ') }] : []),
              ] },
              ...(str(item.notes ?? item.text, 20_000) ? [{ kind: 'text', text: str(item.notes ?? item.text, 20_000) }] : []),
              ...(steps.length ? [{ kind: 'grid', id: `archived-steps-${safe(id)}`, label: `Steps of ${String(r.title)}`, columns: [{ id: 'step', label: 'Step', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }],
                rows: steps.map((x, i) => ({ id: String(x.id ?? i), cells: [{ text: `${i + 1}. ${str(x.title, 600)}`, sub: firstLine(x.text) }, { chip: stepChip(x) }] })) }] : []),
              { kind: 'actions', id: `archived-acts-${safe(id)}`, items: acts },
            ] } : {}),
          };
        }),
        count: got.total > got.rows.length ? `Showing ${got.rows.length} of ${got.total}` : `${got.total} archived`,
        ...(got.total > got.rows.length ? { more: act('more', 'Show more', 'archive.more', {}) } : {}),
        empty: filtered
          ? { kind: 'state', state: 'empty', title: 'Nothing found', text: 'Nothing in the archive fits. Clear the filters to see everything.', actions: [act('clear', 'Clear filters', 'filter.clear', { list: 'archive' }, { tone: 'primary' })] }
          : { kind: 'state', state: 'empty', title: 'The archive is empty', text: 'A plan or a step that is archived is kept here, apart from the live plans.' },
      },
    ];
  }

  /* ---------------- Settings: who drives, the pipeline and the brake ---------------- */

  function driverSection(d: Draw): Rec[] {
    const v = D.view(d.doc);
    const take = act('take', 'Switch the driver over', 'driver.take', {}, { tone: 'primary', say: true, confirm: 'Switch the driver over? From then on this Build Studio drives the builds, and the old pipeline must stay off.', ...(v.on || v.canSwitch ? {} : { disabled: String(v.blocked) }) });
    const release = act('release', 'Hand the driver back', 'driver.release', {}, { say: true, confirm: 'Hand the driver back to the old Build Studio? This one stops driving and only shows the builds.', ...(v.on && !v.canSwitch ? { disabled: String(v.blocked) } : {}) });
    const log: Rec[] = (v.log as Rec[]).slice(0, 20);
    return [
      { kind: 'head', title: 'Who drives the builds', text: 'Only one Build Studio drives the builds: the old one, or this one. One switch hands them over, and back.' },
      { kind: 'note', id: 'driver', tone: v.on ? 'success' : 'warning', title: v.on ? 'This Build Studio drives the builds' : 'The old Build Studio drives the builds', text: deps.driverSaid(d.doc), actions: [v.on ? release : take] },
      { kind: 'facts', items: [
        { label: 'Driver', value: String(v.name), chip: { label: v.on ? 'On here' : 'Off here', tone: v.on ? 'success' : 'warning' } },
        ...(v.at ? [{ label: 'Since', value: `${shortStamp(v.at)}${v.by ? ` (${v.by})` : ''}` }] : []),
        ...(v.sync ? [{ label: 'Last reading of the old one', value: `${shortStamp(v.sync.at)}: ${v.sync.plans} plan${s(v.sync.plans)} and build${s(v.sync.plans)}, ${v.sync.building} building, ${v.sync.queued} queued` }] : [{ label: 'Last reading of the old one', value: 'Not read yet' }]),
        ...(v.blocked ? [{ label: v.on ? 'Before handing back' : 'Before the switch', value: String(v.blocked) }] : []),
      ] },
      ...(log.length ? [{ kind: 'section', id: 'driver-log', title: 'Hand-overs', blocks: [{ kind: 'grid', id: 'driver-log', label: 'Hand-overs', columns: [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
        rows: log.map((e, i) => ({ id: `d${i}`, cells: [{ text: e.to === 'new' ? 'Switched over to this Build Studio' : 'Handed back to the old Build Studio', sub: [e.by ? `by ${e.by}` : '', str(e.why, 200)].filter(Boolean).join(' · ') }, { text: shortStamp(e.at) }] })) }] }] : []),
    ];
  }

  async function pipelineSection(d: Draw): Promise<Rec[]> {
    const { doc } = d;
    const pipe = P.status(doc.pipeline);
    const brake = M.control(doc);
    const log = await deps.store(d.ctx).knobLog();
    const settings = { id: 'settings', label: 'Change these in settings', command: 'amberx.settings.show', args: { owner: PLUGIN }, hint: 'Builds at once, step slots, the queue limit, the step time cap and the loop check are Build Studio\'s settings' };
    const loop = brake.loopCheck;
    return [
      { kind: 'head', title: 'Pipeline and brake', text: 'The pipeline builds what is queued. The brake says how much runs at once; its numbers are settings.' },
      { kind: 'section', id: 'pipeline', title: 'Pipeline', blocks: [
        { kind: 'facts', items: [
          { label: 'Pipeline', value: pipe.label, chip: pipe.state === 'off' ? { label: 'Off', tone: 'muted' } : { label: pipe.state[0]!.toUpperCase() + pipe.state.slice(1), ...(pipe.state === 'working' ? { anim: 'building' } : pipe.state === 'stuck' || pipe.state === 'error' ? { tone: 'danger' } : { tone: 'success' }) } },
          ...(pipe.note ? [{ label: 'It says', value: pipe.note }] : []), ...(pipe.at ? [{ label: 'Heard from', value: shortStamp(pipe.at) }] : []),
        ] },
        { kind: 'actions', id: 'pipeline-acts', items: [
          brake.paused ? mut(d, act('resume', 'Resume the pipeline', 'resume', {}, { tone: 'primary', say: true })) : mut(d, act('pause', 'Pause the pipeline', 'dialog', { dialog: 'pause' })),
          act('time-check', 'Check the step times', 'time-check', {}, { say: true, hint: 'Ask about steps over their time cap and stop one stuck in a loop' }),
        ] },
      ] },
      { kind: 'section', id: 'brake', title: 'The brake', actions: [settings], blocks: [{ kind: 'facts', items: [
        { label: 'Pipeline', value: brake.paused ? `Paused${brake.why ? `: ${brake.why}` : ''}` : 'Running', chip: brake.paused ? { label: 'Paused', tone: 'warning' } : { label: 'Running', tone: 'success' } },
        { label: 'Builds at once', value: `${brake.cap} (${brake.active} running, ${brake.room} more may start)` },
        { label: 'Step slots', value: `${brake.stepSlots.total} (${brake.stepSlots.used} in use)` },
        { label: 'Queue limit', value: `${brake.queueLimit.limit} (${brake.queueLimit.count} queued)` },
        { label: 'Step time cap', value: `${brake.stepCap.minutes} minutes, then a step is asked about; it is never stopped just for running long` },
        { label: 'Loop check', value: `Stopped after the same thing ${loop.repeats} times in a row, the same error ${loop.errors} times, or ${loop.stallMinutes} minutes with no progress` },
      ] }] },
      ...(log.length ? [{ kind: 'section', id: 'brake-log', title: 'Changes to the numbers', blocks: [{ kind: 'grid', id: 'brake-log', label: 'Changes to the numbers', columns: [{ id: 'what', label: 'What', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
        rows: [...log].reverse().slice(0, 20).map((c, i) => ({ id: `k${i}`, cells: [{ text: `${knobOf(c.key)?.label ?? c.key}: ${c.from} to ${c.to}`, sub: [c.by ? `by ${c.by}` : '', c.why].filter(Boolean).join(' · ') }, { text: shortStamp(c.at) }] })) }] }] : []),
      { kind: 'section', id: 'statuses', title: 'Statuses and who moves them', blocks: [{ kind: 'grid', id: 'statuses', label: 'Statuses', columns: [{ id: 'status', label: 'Status', size: 'narrow' }, { id: 'help', label: 'What it means', size: 'main' }],
        rows: CONTRACT.statuses.map((x) => ({ id: x.id, cells: [{ chip: statusChip({ status: x.id, finishedAt: '' }, d.at) }, { text: x.help, sub: x.by === 'studio' ? 'Moved by you' : 'Moved by the pipeline' }] })) }] },
    ];
  }

  /* ---------------- dialogs ---------------- */

  function dialogOf(d: Draw): Rec | null {
    const g = d.live.dialog;
    if (!g) return null;
    const close = act('close', 'Close', 'dialog.close');
    if (g.kind === 'slots') {
      const views = slotViews(d);
      const flash = typeof g.slot === 'number' && d.at - Number(g.at) < FLASH_MS ? g.slot : 0;
      const open: number[] = Array.isArray(g.open) ? g.open : [];
      return {
        id: 'slots', title: 'Step slots', size: 'wide', asset: 'dialog:build-studio.slots', close,
        text: `${views.filter((v) => !v.free).length} of ${views.length} in use. A step run starts only in a free slot; how many there are is in Build Studio settings.`,
        blocks: [{ kind: 'grid', id: 'slots', label: 'Step slots',
          columns: d.narrow ? [{ id: 'slot', label: 'Slot', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }] : [{ id: 'slot', label: 'Slot', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }, { id: 'model', label: 'Model', size: 'narrow' }, { id: 'time', label: 'Running for', size: 'narrow' }],
          rows: views.map((v) => {
            const isOpen = open.includes(v.slot);
            const chip = v.free ? { label: 'Free', tone: 'muted' } : { label: v.st ? stepChip(v.st).label : 'Running', anim: v.anim };
            const it: M.Item | undefined = v.it;
            const st: Rec | undefined = v.st;
            const detail: Rec[] = v.free
              ? [{ kind: 'text', tone: 'muted', text: 'Nothing runs in this slot. The next step that is due takes it.' }]
              : [
                { kind: 'facts', items: [
                  { label: 'Build', value: String(v.title), ...(it ? { chip: statusChip(it, d.at) } : {}) },
                  { label: 'Step', value: `${v.n} of ${v.total}: ${v.stepTitle}` },
                  { label: 'Lane', value: v.lane === 'test' ? 'Test lane' : 'Live' },
                  { label: 'Model', value: `${M.modelLabel(String(v.model))}${it && st ? ` (${M.pickedBy(M.stepModel(it, st).source)}): ${M.stepModel(it, st).why}` : ''}` },
                  { label: 'Running since', value: `${shortStamp(String(v.since))} (${v.ran})${st?.overtime ? `, past the ${M.stepCap(d.doc).minutes} minute cap` : ''}` },
                  ...(it ? [{ label: 'Steps done', value: `${M.runSteps(it).filter((x) => x.status === 'done').length} of ${v.total}` }] : []),
                  ...(st?.kill ? [{ label: 'Asked to stop', value: st.kill.reason === 'loop' ? 'Stuck in a loop' : `by ${st.kill.by || 'someone'}` }] : []),
                  ...((st?.files ?? []).length ? [{ label: 'Files', value: (st!.files as string[]).join(', ') }] : []),
                  ...(it?.build?.pipeline?.note ? [{ label: 'The pipeline says', value: str(it.build.pipeline.note, 600) }] : []),
                ] },
                ...(st?.text ? [{ kind: 'text', text: str(st.text, 6000) }] : []),
                ...(v.result ? [{ kind: 'section', id: `slot-result-${v.slot}`, title: 'What it said last', blocks: [{ kind: 'text', text: String(v.result), mono: true }] }] : []),
                { kind: 'actions', id: `slot-acts-${v.slot}`, items: [
                  act('build', 'Open the build', 'plan', { id: v.id, in: 'builds', step: v.step }, { tone: 'primary' }),
                  ...(st?.overtime && !st?.kill ? [mut(d, act('keep', 'Let it keep going', 'step.keep', { id: v.id, step: v.step }, { say: true }))] : []),
                  ...(!st?.kill ? [mut(d, act('kill', 'Stop this step', 'step.kill', { id: v.id, step: v.step }, { say: true, tone: 'danger', confirm: `Stop step ${v.n} of "${cut(String(v.title), 50)}"? It is reported failed and takes its normal fix or retry path.` }))] : []),
                ] },
              ];
            return {
              id: `slot-${v.slot}`, open: isOpen, detail, ...(flash === v.slot ? { flash: true } : {}), ...(v.free ? {} : { anim: v.anim }),
              cells: d.narrow ? [{ text: v.free ? `Slot ${v.slot}` : `Slot ${v.slot}: ${v.stepTitle}`, sub: v.free ? '' : `step ${v.n} of ${v.total} · ${v.title} · ${v.ran}` }, { chip }]
                : [{ text: v.free ? `Slot ${v.slot}` : `Slot ${v.slot}: ${v.stepTitle}`, sub: v.free ? '' : `step ${v.n} of ${v.total} · ${v.title}` }, { chip }, { text: v.free ? '' : M.modelLabel(String(v.model)) }, { text: v.free ? '' : String(v.ran) }],
              action: act('open', isOpen ? 'Close' : 'Open', 'slot.show', { slot: v.slot }),
            };
          }) }],
      };
    }
    const it = g.id ? d.doc.items.find((x) => x.id === g.id) : null;
    if (g.kind === 'models' && it) {
      const v = M.modelsView(it);
      const lock = v.closed ? 'This build has nothing left to run, so its models are not changed.' : d.lock;
      return {
        id: 'models', title: 'Model assignment', size: 'wide', asset: 'dialog:build-studio.models', close, text: `${v.title}. ${String(v.build.suggestedWhy)[0]!.toUpperCase()}${String(v.build.suggestedWhy).slice(1)}.${v.split ? ' It was split already: a change splits it again with these models.' : ''}`,
        blocks: [
          { kind: 'toolbar', id: 'models-build', label: 'For the whole build', groups: [{ label: 'For the whole build', items: [
            { kind: 'text', id: 'build-label', text: 'For the whole build:' },
            ...[['', 'Let the splitter pick'], ['fable', M.modelLabel('fable')], ['opus', M.modelLabel('opus')]].map(([id, text]) => ({ ...act(`build-${id || 'auto'}`, text!, 'model.set', { id: it.id, model: id || 'auto' }, { on: (it.model || '') === id }), ...(lock ? { disabled: lock } : {}) })),
          ] }] },
          { kind: 'form', id: 'models-steps', label: 'For each step', fields: (v.steps as Rec[]).map((st) => ({
            id: safe(String(st.id)), arg: 'model', kind: 'select', label: `${st.n}. ${cut(String(st.title), 80)}`, value: st.pick ?? '', hint: `Runs on ${M.modelLabel(String(st.model))}: ${st.why}.`,
            options: modelOptions(`Not picked (${st.source === 'build' ? 'the build\'s' : `suggested ${M.modelLabel(String(st.suggested))}`})`),
            save: act(`step-${safe(String(st.id))}`, `Set the model of step ${st.n}`, 'model.set', { id: it.id, step: st.id }),
            ...(st.locked ? { disabled: 'This step is running or has run: it keeps the model it ran on.' } : lock ? { disabled: lock } : {}),
          })) },
          ...((v.steps as Rec[]).length ? [] : [{ kind: 'text', tone: 'muted', text: 'It has no steps yet. The splitter picks a model for each step once there are some.' }]),
        ],
        actions: [act('done', 'Done', 'dialog.close', {}, { tone: 'primary' })],
      };
    }
    if (g.kind === 'queue-full' && it) {
      const limit = M.queueLimit(d.doc);
      const to = raisedLimit({ limit: limit.limit, count: limit.count, max: limit.max });
      return {
        id: 'queue-full', title: `Queue full (${limit.count} of ${limit.limit})`, size: 'small', asset: 'dialog:build-studio.queue-full', close: act('close', 'Cancel', 'dialog.close'),
        text: `"${cut(it.title, 80)}" was not queued. Raise the limit to queue it now, or cancel and leave it as it is.`,
        blocks: [{ kind: 'form', id: 'queue-full', label: 'Queue limit', fields: [{ id: 'limit', kind: 'number', label: `Queue limit (${limit.min} to ${limit.max})`, value: to, required: true }],
          actions: [mut(d, act('raise', 'Raise and queue', g.emergency ? 'emergency' : 'queue', { id: it.id }, { tone: 'primary', fields: ['limit'], say: true })), act('cancel', 'Cancel', 'dialog.close')] }],
      };
    }
    if (g.kind === 'step-new' && it) {
      const [i] = g.step ? (() => { try { return M.findStep(it, g.step); } catch { return [-1]; } })() : [-1];
      const where = g.where === 'before' ? 'before' : 'after';
      return {
        id: 'step-new', title: i >= 0 ? `New step ${where === 'before' ? 'above' : 'below'} step ${i + 1}` : 'New step', size: 'small', asset: 'dialog:build-studio.step-new', close: act('close', 'Cancel', 'dialog.close'),
        blocks: [{ kind: 'form', id: 'step-new', label: 'New step', fields: [
          { id: 'title', kind: 'text', label: 'Step', placeholder: 'What this step builds', required: true, wide: true, max: 600 }, { id: 'text', kind: 'area', label: 'What to do', rows: 4, max: 100_000, wide: true },
        ], actions: [mut(d, act('add', 'Add step', 'step.add', { id: it.id, ...(g.step ? { [where]: g.step } : {}) }, { tone: 'primary', fields: ['title', 'text'] })), act('cancel', 'Cancel', 'dialog.close')] }],
      };
    }
    if (g.kind === 'step-move' && it) {
      const targets = d.doc.items.filter((x) => x.id !== it.id && M.EDITABLE.has(x.status));
      let title = '';
      try { title = String(M.findStep(it, g.step)[1].title); } catch { return null; }
      return {
        id: 'step-move', title: 'Move the step to another plan', size: 'small', asset: 'dialog:build-studio.step-move', close: act('close', 'Cancel', 'dialog.close'),
        text: `"${cut(title, 80)}" leaves "${cut(it.title, 60)}" and goes to the end of the plan picked.`,
        blocks: targets.length
          ? [{ kind: 'form', id: 'step-move', label: 'Move the step', fields: [{ id: 'to', kind: 'select', label: 'Plan', value: targets[0]!.id, options: targets.map((x) => ({ id: x.id, label: `${cut(x.title, 70)} (${label(x.status).toLowerCase()})` })) }],
            actions: [mut(d, act('move', 'Move it', 'step.move', { id: it.id, step: g.step }, { tone: 'primary', fields: ['to'], say: true })), act('cancel', 'Cancel', 'dialog.close')] }]
          : [{ kind: 'state', state: 'empty', title: 'No other plan can take it', text: 'A step moves only to a plan that is not sent yet. Make another plan first.', actions: [act('cancel', 'Close', 'dialog.close', {}, { tone: 'primary' })] }],
      };
    }
    if (g.kind === 'columns') {
      const field = (which: 'plans' | 'builds', name: string) => COLUMNS[which].map(([id, text]) => ({
        id: `${which}-${id}`, arg: 'shown', kind: 'check', label: `${name}: ${text}`, value: !d.view[which].hidden.includes(id), save: act(`${which}-${id}`, `Show or hide ${text}`, 'column.show', { list: which, col: id }),
      }));
      return {
        id: 'columns', title: 'Columns', size: 'small', asset: 'dialog:build-studio.columns', close,
        text: 'Which columns the plans and the builds show on a computer. The name and the status always show; a phone shows those two.',
        blocks: [{ kind: 'form', id: 'columns', label: 'Columns', fields: [...field('plans', 'Plans'), ...field('builds', 'Builds')] }],
        actions: [act('reset', 'Show every column', 'column.show', { all: true }), act('done', 'Done', 'dialog.close', {}, { tone: 'primary' })],
      };
    }
    if (g.kind === 'pause') {
      return {
        id: 'pause', title: 'Pause the pipeline', size: 'small', asset: 'dialog:build-studio.pause', close: act('close', 'Cancel', 'dialog.close'),
        text: 'Nothing new starts while it is paused. Builds that already started carry on to the end.',
        blocks: [{ kind: 'form', id: 'pause', label: 'Pause the pipeline', fields: [{ id: 'why', kind: 'text', label: 'Why (shown to everyone while it is paused)', placeholder: 'main is red', wide: true, max: 400 }],
          actions: [mut(d, act('pause', 'Pause the pipeline', 'pause', {}, { tone: 'primary', fields: ['why'], say: true })), act('cancel', 'Cancel', 'dialog.close')] }],
      };
    }
    return null;
  }

  /* ---------------- the page ---------------- */

  const screen: PluginRun = async (args, ctx) => {
    const engine = ctx.engines.get('page');
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const at = Date.now();
    const d: Draw = {
      ctx, doc, live, view: savedView(doc), narrow: engine.pageNarrow(Number(args.width)), at,
      lock: D.drives(doc) ? undefined : 'The old Build Studio drives the builds, so this is changed there. To change it here, switch the driver over (Settings, Who drives the builds).',
      apps: Array.isArray(doc.apps) ? (doc.apps as Rec[]) : [],
    };
    // what was open and is gone (removed, archived, by anyone) closes by itself
    if (live.item && !doc.items.some((it) => it.id === live.item)) { live.item = null; live.steps.clear(); }
    if (live.dialog?.id && !doc.items.some((it) => it.id === live.dialog!.id)) live.dialog = null;
    let body: Rec[];
    switch (live.section) {
      case 'by-app': body = byAppSection(d); break;
      case 'apps': body = appsSection(d); break;
      case 'builds': body = buildsSection(d, 'live'); break;
      case 'queue': body = queueSection(d); break;
      case 'test-lane': body = buildsSection(d, 'test'); break;
      case 'test-runs': body = await testRunsSection(d); break;
      case 'fixes': body = fixesSection(d); break;
      case 'archive': body = await archiveSection(d); break;
      case 'driver': body = driverSection(d); break;
      case 'pipeline': body = await pipelineSection(d); break;
      default: body = plansSection(d);
    }
    const dialog = dialogOf(d);
    if (!dialog) live.dialog = null;
    const busy = doc.items.some((it) => M.IN_PIPELINE.has(it.status)) || dialog?.id === 'slots';
    const c = (st: string) => doc.items.filter((it) => it.status === st).length;
    const sectionLabel = SECTIONS.find((x) => x.id === live.section)!.label;
    return {
      $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'Build Studio', address: PAGE_ADDRESS, asset: PAGE_ASSET, section: live.section, narrow: d.narrow,
      refresh: busy ? REFRESH_BUSY : REFRESH_IDLE,
      blocks: [nav(d), ...notes(d), ...body], dialog,
      said: `Build Studio, ${sectionLabel}. ${c('planned') + c('pending')} plan${s(c('planned') + c('pending'))} not sent, ${c('queued')} queued, ${doc.items.filter((it) => M.IN_PIPELINE.has(it.status)).length} building.${dialog ? ` ${dialog.title} is open.` : ''}`,
    };
  };

  /* ---------------- the screen's own commands ---------------- */

  const go: PluginRun = async (args, ctx) => {
    const live = liveOf(ctx);
    const said = M.fold(args.to ?? args.words);
    const to = isSection(args.to) ? args.to : SECTION_WORDS[said] ?? SECTION_WORDS[said.replace(/^the /, '')];
    if (!to) throw new M.Refused(`Build Studio has no page called "${str(args.to ?? args.words)}". Its pages: ${SECTIONS.map((x) => x.label).join(', ')}.`, 'not_found');
    live.section = to;
    live.dialog = null;
    if (args.new === true) { live.draft = { type: str(args.type).toLowerCase(), app: M.appSlug(args.app) }; live.item = null; }
    return { section: to, said: `Build Studio shows ${SECTIONS.find((x) => x.id === to)!.label}.`, ...(args.new === true ? { focus: 'new-plan' } : {}) };
  };

  const filter: PluginRun = async (args, ctx) => {
    const which = str(args.list) || 'plans';
    let key = str(args.key);
    let value = str(args.value);
    if (!key && args.words !== undefined) { // "filter the plans by fixes" / "by planned" / "by media drop"
      const said = M.fold(args.words).replace(/^(?:the )?plans by /, '');
      const status = PLAN_FILTERS.find((x) => x === said || FILTER_LABEL[x]!.toLowerCase() === said);
      const type = said === 'no type' ? NONE : CONTRACT.types.list.find((t) => [t.id, t.label.toLowerCase(), `${t.label.toLowerCase()}s`, `${t.label.toLowerCase()}es`].includes(said) || t.id.replace(/-/g, ' ') === said)?.id;
      if (status) { key = 'status'; value = status; } else if (type) { key = 'type'; value = type; } else { key = 'app'; value = said === 'no app' ? NONE : M.appSlug(said); }
    }
    const flip = (have: string[]) => (args.on === false || (args.on !== true && have.includes(value)) ? have.filter((x) => x !== value) : [...new Set([...have, value])]);
    const v = await saveView(ctx, (view) => {
      if (which === 'plans' && key === 'status' && (PLAN_FILTERS as readonly string[]).includes(value)) view.plans.status = flip(view.plans.status);
      else if (which === 'plans' && key === 'type' && value) view.plans.type = flip(view.plans.type);
      else if (which === 'plans' && key === 'app' && value) view.plans.app = flip(view.plans.app);
      else if (which === 'builds' && key === 'status' && (BUILD_FILTERS as readonly string[]).includes(value)) view.builds.status = flip(view.builds.status);
      else if (which === 'archive' && key === 'kind') view.archive.kind = CONTRACT.archiveKinds.includes(value) ? value : '';
      else if (which === 'archive' && key === 'source') view.archive.source = value;
      else throw new M.Refused('say what to filter: the plans by status, type or app; the builds by status; the archive by kind or source', 'invalid');
    });
    if (which === 'archive') liveOf(ctx).archiveLimit = ARCHIVE_PAGE;
    return { view: v, said: `Filtered the ${which}.` };
  };

  const filterClear: PluginRun = async (args, ctx) => {
    const which = str(args.list) || 'plans';
    const live = liveOf(ctx);
    const d = defaultView();
    const v = await saveView(ctx, (view) => { if (which === 'builds') view.builds = d.builds; else if (which === 'archive') view.archive = d.archive; else view.plans = { ...d.plans, sort: view.plans.sort, dir: view.plans.dir }; });
    delete live.q[which === 'builds' ? 'builds' : which];
    if (which === 'archive') live.archiveLimit = ARCHIVE_PAGE;
    return { view: v, said: `The ${which} are back on their first filters.` };
  };

  const sort: PluginRun = async (args, ctx) => {
    const said = M.fold(args.by ?? args.words);
    const by = ({ name: 'title', title: 'title', status: 'status', changed: 'updated', updated: 'updated', 'when they changed': 'updated', 'my order': '', 'my own order': '', order: '', '': '' } as Record<string, string>)[said] ?? said;
    const v = await saveView(ctx, (view) => {
      if (!['', 'title', 'status', 'updated'].includes(by)) throw new M.Refused('the plans sort by title, status or updated', 'invalid');
      view.plans.dir = args.dir === 'desc' || args.dir === 'asc' ? args.dir : view.plans.sort === by && view.plans.dir === 'asc' ? 'desc' : by === 'updated' && view.plans.sort !== by ? 'desc' : 'asc';
      view.plans.sort = by;
    });
    return { view: v, said: by ? `The plans are sorted by ${by === 'updated' ? 'when they changed' : by}, ${v.plans.dir === 'asc' ? 'first to last' : 'last to first'}.` : 'The plans are in your own order again.' };
  };

  const search: PluginRun = async (args, ctx) => {
    let which = str(args.list) || 'plans';
    let q = str(args.q, 200);
    if (args.q === undefined && args.words !== undefined) { // "search build studio plans for login" / "archive for …" / "fixes for …"
      const m = str(args.words, 300).match(/^(?:the )?(plans|archive|fixes|fix library)\s+for\s+(.+)$/i);
      which = m ? (m[1]!.toLowerCase() === 'fix library' ? 'fixes' : m[1]!.toLowerCase()) : 'plans';
      q = m ? m[2]! : str(args.words, 200);
    }
    if (!['plans', 'archive', 'fixes'].includes(which)) throw new M.Refused('search the plans, the archive or the fixes', 'invalid');
    const live = liveOf(ctx);
    live.section = which === 'fixes' ? 'fixes' : which === 'archive' ? 'archive' : live.section === 'plans' || args.words !== undefined ? 'plans' : live.section;
    if (q) live.q[which] = q; else delete live.q[which];
    if (which === 'archive') live.archiveLimit = ARCHIVE_PAGE;
    return { list: which, q, said: q ? `Searching the ${which} for "${q}".` : `Showing all the ${which}.` };
  };

  const stepShow: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    let plan = str(args.id ?? args.plan);
    let step = str(args.step);
    if (!plan) { // "show step 3 of the port"
      const m = str(args.words).match(/^(?:step\s+)?(.+?)\s+(?:of|in)\s+(.+)$/i);
      if (!m) throw new M.Refused('say which step and its plan: "show step 3 of the port"', 'invalid');
      step = m[1]!; plan = m[2]!;
    }
    const it = M.find(doc, plan);
    // a step is looked for among the steps that run first (the build steps the splitter made), then in the plan's own
    let list: M.Step[] = M.runSteps(it);
    let found: [number, M.Step];
    try { found = M.findStep(it, step, list); } catch (e) { if (!M.designed(it)) throw e; list = it.steps as M.Step[]; found = M.findStep(it, step, list); }
    const [i, st] = found;
    const ofPlan = M.designed(it) && list === it.steps;
    const was = live.item === it.id && live.steps.has(st.id);
    if (live.item !== it.id) { live.item = it.id; live.steps.clear(); live.section = M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds'; }
    if (was && args.on !== true && args.words === undefined) live.steps.delete(st.id); else live.steps.add(st.id);
    return { plan: it.id, step: st.id, open: live.steps.has(st.id), said: ofPlan
      ? `Step ${i + 1} of the plan ${it.title}: ${st.title}. ${((M.designView(it)!.covers as Rec[])[i]!.by as number[]).length ? `Build step ${((M.designView(it)!.covers as Rec[])[i]!.by as number[]).join(', ')} of the splitter's do its work` : 'No build step does its work'}.${st.text ? ` ${cut(String(st.text), 300)}` : ''}`
      : `${M.designed(it) ? 'Build step' : 'Step'} ${i + 1} of ${it.title}: ${st.title}. It is ${(STEP_LABEL[st.status || 'todo'] ?? st.status).toLowerCase()}.${M.waitLines(list).get(st.id) ? ` ${M.waitLines(list).get(st.id)}.` : ''}${st.text ? ` ${cut(String(st.text), 300)}` : ''}` };
  };

  const stepsExpand: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const it = M.find(doc, str(args.id ?? args.plan ?? args.words));
    if (live.item !== it.id) { live.item = it.id; live.steps.clear(); live.section = M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds'; }
    if (args.all === false) live.steps.clear(); else for (const st of [...(M.designed(it) ? (it.buildSteps as Rec[]) : []), ...(it.steps as Rec[])]) live.steps.add(st.id);
    return { plan: it.id, open: live.steps.size, said: args.all === false ? `The steps of ${it.title} are closed.` : `Every step of ${it.title} is open.` };
  };
  const stepsCollapse: PluginRun = (args, ctx) => stepsExpand({ ...args, all: false }, ctx);

  const appShow: PluginRun = async (args, ctx) => {
    const live = liveOf(ctx);
    const id = str(args.id) || (args.words !== undefined ? M.appSlug(args.words) : '') || NONE;
    if (live.apps.has(id) && args.words === undefined) live.apps.delete(id); else live.apps.add(id);
    live.section = 'by-app';
    return { app: id, open: live.apps.has(id), said: live.apps.has(id) ? `Its plans are shown.` : 'Closed.' };
  };

  const appOpen: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const a = A.findApp(doc, str(args.id ?? args.app ?? args.words));
    live.app = live.app === a.id && args.words === undefined ? null : a.id;
    live.section = 'apps';
    return { app: A.appView(doc, a), open: live.app === a.id, said: `${a.name}${a.description ? `: ${a.description}` : ''}.` };
  };

  const slots: PluginRun = async (args, ctx) => {
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const all = M.stepSlots(doc);
    const said = str(args.words).match(/\d+/)?.[0];
    const n = Math.trunc(Number(args.slot ?? said)) || 0;
    const slot = n >= 1 && n <= all.total ? n : 0;
    live.dialog = { kind: 'slots', slot, at: Date.now(), open: slot ? [slot] : [] };
    const busy = (all.slots as Rec[]).filter((x) => !x.empty);
    const one = slot ? (all.slots as Rec[])[slot - 1] : null;
    return {
      slots: { total: all.total, used: all.used, free: all.free }, slot,
      said: one ? (one.empty ? `Slot ${slot} is free.` : `Slot ${slot}: step ${one.n} of ${one.title}, ${one.stepTitle}, running for ${span(Date.now() - ms(one.since))}.`)
        : `${all.used} of ${all.total} step slots in use${busy.length ? `: ${busy.map((x) => `${x.stepTitle} of ${x.title}`).join('; ')}` : ''}.`,
    };
  };

  const slotShow: PluginRun = async (args, ctx) => {
    const live = liveOf(ctx);
    const n = Math.trunc(Number(args.slot ?? str(args.words).match(/\d+/)?.[0])) || 0;
    if (live.dialog?.kind !== 'slots') live.dialog = { kind: 'slots', slot: 0, at: 0, open: [] };
    const open: number[] = live.dialog.open;
    live.dialog.open = open.includes(n) ? open.filter((x) => x !== n) : [...open, n];
    return { slot: n, open: live.dialog.open.includes(n), said: live.dialog.open.includes(n) ? `Slot ${n} is open.` : `Slot ${n} is closed.` };
  };

  const dialog: PluginRun = async (args, ctx) => {
    const kind = str(args.dialog ?? args.words).toLowerCase();
    if (!['step-new', 'step-move', 'pause', 'queue-full', 'columns'].includes(kind)) throw new M.Refused('that is not one of Build Studio\'s dialogs: say pause or columns', 'invalid');
    const doc = await deps.read(ctx);
    const id = kind === 'pause' || kind === 'columns' ? '' : M.find(doc, str(args.id)).id;
    liveOf(ctx).dialog = { kind, id, step: str(args.step), where: str(args.where), emergency: args.emergency === true };
    return { dialog: kind, said: kind === 'pause' ? 'Say why, then pause the pipeline.' : kind === 'columns' ? 'Tick the columns to show.' : kind === 'step-new' ? 'Type the new step.' : kind === 'step-move' ? 'Pick the plan it goes to.' : 'The queue is full.' };
  };

  const dialogClose: PluginRun = async (_args, ctx) => {
    liveOf(ctx).dialog = null;
    return { said: 'Closed.' };
  };

  /** Show or hide a column of the plans or the builds (`shown: false` hides; `all` shows every column again). */
  const columnSet = (shownByDefault: boolean): PluginRun => async (args, ctx) => {
    let which = str(args.list);
    let col = str(args.col);
    if (!col && args.words !== undefined) { // "hide the column model" / "show the column pr of the builds"
      const m = M.fold(args.words).match(/^(.+?)(?: (?:of|in) (?:the )?(plans|builds))?$/);
      const said = m?.[1] ?? '';
      which = m?.[2] ?? '';
      const lists = (which ? [which] : liveOf(ctx).section === 'builds' ? ['builds', 'plans'] : ['plans', 'builds']) as Array<'plans' | 'builds'>;
      for (const l of lists) { const hit = COLUMNS[l].find(([id, text]) => id === said || text.toLowerCase() === said); if (hit) { which = l; col = hit[0]; break; } }
    }
    const shown = args.shown === undefined ? shownByDefault : args.shown === true;
    const v = await saveView(ctx, (view) => {
      if (args.all === true) { view.plans.hidden = []; view.builds.hidden = []; return; }
      if ((which !== 'plans' && which !== 'builds') || !COLUMNS[which].some(([id]) => id === col)) throw new M.Refused(`say which column: ${COLUMNS.plans.map(([, t]) => t).join(', ')} of the plans; ${COLUMNS.builds.map(([, t]) => t).join(', ')} of the builds`, 'invalid');
      const have = view[which].hidden;
      view[which].hidden = shown ? have.filter((x) => x !== col) : [...new Set([...have, col])];
    });
    const name = which === 'plans' || which === 'builds' ? COLUMNS[which].find(([id]) => id === col)?.[1] : '';
    return { view: v, said: args.all === true ? 'Every column is shown again.' : `${name} of the ${which} is ${shown ? 'shown' : 'hidden'}.` };
  };

  const archiveMore: PluginRun = async (_args, ctx) => {
    const live = liveOf(ctx);
    live.archiveLimit = Math.min(2000, live.archiveLimit + ARCHIVE_PAGE);
    live.section = 'archive';
    return { limit: live.archiveLimit, said: `Showing up to ${live.archiveLimit} archived rows.` };
  };

  /**
   * What a command of the plugin does to the screen once it ran: a person's command (no `by`: a tap, voice) shows
   * what it is about; a dialog whose press went through closes. A command that names who asked (`by`: a pipeline, an
   * agent over REST) never moves his screen.
   */
  function after(ctx: PluginContext, id: string, args: Args, result: Rec): void {
    const live = liveOf(ctx);
    const person = !str(args.by);
    const closeIf = (...kinds: string[]) => { if (live.dialog && kinds.includes(live.dialog.kind)) live.dialog = null; };
    switch (id) {
      case 'plans': if (person) live.section = 'plans'; break;
      case 'by-app': if (person) live.section = 'by-app'; break;
      case 'apps': if (person) live.section = 'apps'; break;
      case 'orchestrator': if (person) live.section = M.laneName(args.lane) === 'test' ? 'test-lane' : 'builds'; break;
      case 'queue.show': if (person) live.section = M.laneName(args.lane) === 'test' ? 'test-lane' : 'queue'; break;
      case 'test-log': if (person) live.section = 'test-runs'; break;
      case 'archive': if (person) { live.section = 'archive'; if (args.q !== undefined || args.words !== undefined) { const q = str(args.q ?? args.words, 200); if (q) live.q.archive = q; else delete live.q.archive; } } break;
      case 'driver': if (person) live.section = 'driver'; break;
      case 'brake': if (person) live.section = 'pipeline'; break;
      case 'fix-library': if (person) live.section = 'fixes'; break;
      case 'plan': {
        if (!person) break;
        const it: Rec = result.plan ?? {};
        const where = isSection(args.in) ? args.in : M.EDITABLE.has(it.status) ? 'plans' : M.laneOf(it) === 'test' ? 'test-lane' : 'builds';
        if (args.toggle === true && live.item === it.id) { live.item = null; live.steps.clear(); break; }
        if (live.item !== it.id) live.steps.clear();
        live.item = it.id;
        live.section = where === 'queue' ? 'builds' : where;
        if (args.step) live.steps.add(str(args.step));
        live.dialog = null;
        break;
      }
      case 'plan.add': if (person && result.plan?.id) { live.item = result.plan.id; live.steps.clear(); live.section = 'plans'; live.draft = null; } break;
      case 'archive.restore': if (person && result.plan?.id) { live.archived = null; live.item = result.plan.id; live.steps.clear(); live.section = M.EDITABLE.has(result.plan.status) ? 'plans' : 'builds'; } break;
      case 'plan.duplicate': if (person && result.plan?.id) { live.item = result.plan.id; live.steps.clear(); } break;
      case 'models': if (person && result.models?.id) live.dialog = { kind: 'models', id: result.models.id }; break;
      case 'archive.show': if (person && result.row?.id) { live.section = 'archive'; live.archived = args.toggle === true && live.archived === result.row.id ? null : String(result.row.id); } break;
      case 'archive.delete': if (result.deleted && live.archived === result.deleted) live.archived = null; break;
      case 'test-log.run': if (person && result.run?.id) { live.section = 'test-runs'; live.run = args.toggle === true && live.run === result.run.id ? null : String(result.run.id); } break;
      case 'fix.show': if (person && result.fix?.id && args.copy !== true) { live.section = 'fixes'; live.fix = args.toggle === true && live.fix === result.fix.id ? null : String(result.fix.id); } break;
      case 'fix.add': if (person && result.fix?.id) { live.fix = String(result.fix.id); live.section = 'fixes'; } break;
      case 'fix.remove': if (live.fix === result.removed?.id) live.fix = null; break;
      case 'app.add': if (person && result.app?.id) live.app = String(result.app.id); break;
      case 'step.add': closeIf('step-new'); if (person && result.step?.id) live.steps.add(String(result.step.id)); break;
      case 'step.move': closeIf('step-move'); break;
      case 'pause': closeIf('pause'); break;
      case 'queue': case 'emergency': if (result.plan) closeIf('queue-full'); break;
      default:
    }
  }

  return {
    commands: { screen, go, filter, 'filter.clear': filterClear, sort, search, 'step.show': stepShow, 'steps.expand': stepsExpand, 'steps.collapse': stepsCollapse, 'app.show': appShow, 'app.open': appOpen, slots, 'slot.show': slotShow, dialog, 'dialog.close': dialogClose, 'archive.more': archiveMore, 'column.show': columnSet(true), 'column.hide': columnSet(false) } as Record<string, PluginRun>,
    after,
    /** The queue was full when a tap asked to queue: the little pop-up comes up instead of a refusal. */
    queueFull: (ctx: PluginContext, id: string, emergency: boolean) => { liveOf(ctx).dialog = { kind: 'queue-full', id, emergency }; },
    live: liveOf,
  };
}

export type Screen = ReturnType<typeof createScreen>;
/** The knobs a settings page lists, by name (so the screen's words and the settings' are the same). */
export const KNOB_LABELS = Object.freeze(Object.fromEntries(KNOBS.map((k) => [k.key, k.label])));
