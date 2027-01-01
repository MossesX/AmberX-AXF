/**
 * Build Studio's screen: what every piece of it shares (`../screen.ts` puts the pieces together).
 *
 * The names and the sections, the saved view (the lists' filters and sort, kept on axHub), what is open on the
 * running screen (`Live`), the small helpers, the chips, the option lists and `Draw`.
 *
 * How a piece is written: a plain function in a file of this folder, `(d: Draw, …what it is about)`, that answers
 * page@1 blocks. A piece that needs what `createScreen` was given (the store, how the document is read and changed)
 * takes it as one more argument, `deps: ScreenDeps`; nothing in this folder closes over it. The files here import
 * this one and each other in one direction only, and never `../screen.ts`.
 */
import type { PluginContext } from '../../../../../framework/core/amberx-plugin-contract';
import * as A from '../apps';
import { CONTRACT } from '../contract';
import * as M from '../model';
import * as R from '../rows';
import type { BuildStudioStore } from '../store';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Rec = M.Rec;
export type Args = Record<string, unknown>;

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
export const isSection = (v: unknown): v is Section => SECTIONS.some((s) => s.id === v);
/** What a section is called when it is said ("go to the fix library"). */
export const SECTION_WORDS: Record<string, Section> = {
  plans: 'plans', 'the plans': 'plans', 'by app': 'by-app', 'plans by app': 'by-app', apps: 'apps', 'app list': 'apps', 'the app list': 'apps',
  builds: 'builds', 'the builds': 'builds', orchestrator: 'builds', 'the orchestrator': 'builds', queue: 'queue', 'the queue': 'queue',
  testing: 'test-lane', 'test lane': 'test-lane', 'the test lane': 'test-lane', 'test runs': 'test-runs', 'the test runs': 'test-runs', 'test log': 'test-runs', 'the test log': 'test-runs',
  fixes: 'fixes', 'fix library': 'fixes', 'the fix library': 'fixes', archive: 'archive', 'the archive': 'archive',
  driver: 'driver', 'the driver': 'driver', pipeline: 'pipeline', 'the pipeline': 'pipeline', brake: 'pipeline', 'the brake': 'pipeline',
};

export const PLAN_FILTERS = ['planned', 'pending', 'queued', 'pipeline', 'done'] as const;
export const BUILD_FILTERS = ['pending', 'queued', 'pipeline', 'done'] as const;
export const FILTER_LABEL: Record<string, string> = { planned: 'Planned', pending: 'Pending', queued: 'Queued', pipeline: 'In the pipeline', done: 'Done' };
export const SCOPES = [['ui', 'Screens'], ['app', 'An app'], ['plugin', 'A plugin'], ['server', 'A server'], ['data', 'Data']] as const;
export const NONE = 'none';
/** The columns of the two big grids that can be hidden on a computer (a phone shows two columns whatever is picked). */
export const COLUMNS: Record<'plans' | 'builds', ReadonlyArray<readonly [string, string]>> = Object.freeze({
  plans: [['steps', 'Steps'], ['model', 'Model'], ['updated', 'Changed']],
  builds: [['steps', 'Steps'], ['time', 'Time'], ['pr', 'PR'], ['when', 'Since']],
});
export const ARCHIVE_PAGE = 100;
export const FLASH_MS = 2400;
export const REFRESH_BUSY = 5;
export const REFRESH_IDLE = 30;

/** The lists' filters and sort, as kept on axHub. */
export interface SavedView {
  plans: { status: string[]; type: string[]; app: string[]; sort: string; dir: 'asc' | 'desc'; hidden: string[] };
  builds: { status: string[]; hidden: string[] };
  archive: { kind: string; source: string };
}
export const defaultView = (): SavedView => ({ plans: { status: ['planned', 'pending'], type: [], app: [], sort: '', dir: 'asc', hidden: [] }, builds: { status: ['pending', 'queued', 'pipeline'], hidden: [] }, archive: { kind: '', source: '' } });

export const list = (v: unknown, of: readonly string[] | null = null): string[] => [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && !!x && (!of || of.includes(x))))].slice(0, 60);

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

/**
 * What is open on the running screen. Never saved.
 *
 * How anything on this screen stays open, or half done, through a live update (the page being read again by itself,
 * a change by the pipeline, an agent or another device). It is one rule, in two halves, and a new piece of the
 * screen (a container that folds, a reading view, a sub-step) gets it by following it, with no code of its own:
 *
 *   1. What is open is kept here, never in the page that is answered. A drawing (`../screen.ts`) is made from the
 *      document on axHub and this, and changes nothing of this except to close what is gone (its plan was removed).
 *      Only a person's own command (one with no `by`: a tap, voice) opens, closes or moves anything here; a command
 *      that names who asked never does (`after` in `commands.ts`). So a piece that opens and closes keeps that in
 *      `open` below (`isOpen`, `setOpen`), or in a field of its own here, and reads it when it draws.
 *   2. Everything the page draws keeps the same id from one drawing to the next (a block's `id`, a field's, a row's:
 *      made from what it is about, a plan's or a step's id, never from its place in a list or the time). The desktop's
 *      page finds things again by the address made from those ids, and so keeps through a draw what only it knows:
 *      the open drop-down and its list, an open menu, the words typed in a field with the caret, the keyboard's
 *      place, and where the page is scrolled (`apps/devconsole/desk/pick.mjs` `keepOpenPick`, `desk/draw.mjs`
 *      `keepPlace`). A drop-down is a `select` field or toolbar item of the page: it has this by being one.
 *
 * `../screen.test.ts` (live updates) and `../dropdown.clickthrough.test.ts` fail when either half is broken.
 */
export interface Live {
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
  /** anything else that is open, by a name of its own (`openKey`): what a new piece of the screen opens and closes */
  open: Set<string>;
}
export const lives = new WeakMap<PluginContext, Live>();
export const liveOf = (ctx: PluginContext): Live => {
  let l = lives.get(ctx);
  if (!l) lives.set(ctx, (l = { section: 'plans', item: null, steps: new Set(), apps: new Set(), archived: null, run: null, fix: null, app: null, dialog: null, q: {}, archiveLimit: ARCHIVE_PAGE, draft: null, open: new Set() }));
  return l;
};
/** The name a thing that opens is kept by: what kind of thing it is, and the id of what it is about (`container:p-12`, `reading:p-12/s-3`). */
export const openKey = (kind: string, id: string) => `${kind}:${id}`;
export const isOpen = (live: Live, kind: string, id: string): boolean => live.open.has(openKey(kind, id));
/** Opens or closes a thing (no `on`: the other way round); answers whether it is open now. Only for a person's own command. */
export function setOpen(live: Live, kind: string, id: string, on?: boolean): boolean {
  const key = openKey(kind, id);
  const next = on ?? !live.open.has(key);
  if (next) live.open.add(key); else live.open.delete(key);
  return next;
}
/**
 * Closes what was open about things that are gone: `has(id, kind)` says whether what a name is about is still there.
 * For the piece that opened them to call when it draws, with what it knows to be there (a name left behind does no
 * harm: nothing is drawn for a thing that is gone).
 */
export function closeGone(live: Live, has: (id: string, kind: string) => boolean): void {
  for (const key of [...live.open]) { const at = key.indexOf(':'); if (!has(key.slice(at + 1), key.slice(0, at))) live.open.delete(key); }
}

/* ------------------------------------------------------------------ containers that fold */

/**
 * The parts of the screen that fold, each a container (a page@1 `section` with its `fold` press): what it is called
 * when it is said, and whether it starts open. `new-plan` is on the Plans screen (one, `id` = `plans`); the others are
 * an open plan's, one per plan (`id` = the plan's id). Kept by the rule at `Live`: in `open`, by `openKey`, as the way
 * a person left it (`container-open` or `container-shut`); nothing kept = how it starts.
 */
export const CONTAINERS = Object.freeze({
  'new-plan': { label: 'New plan', open: false, section: 'plan-new' },
  details: { label: "The plan's details", open: false, section: 'plan-details' },
  steps: { label: 'Steps', open: true, section: 'steps' },
  'new-step': { label: 'New step', open: false, section: 'step-new' },
} as const);
export type ContainerPart = keyof typeof CONTAINERS;
export const isContainerPart = (v: unknown): v is ContainerPart => typeof v === 'string' && Object.prototype.hasOwnProperty.call(CONTAINERS, v);
/** What a container's state is kept by in `Live.open`: its part and what it is about (`container-open:steps/p-12`). */
const containerKey = (part: ContainerPart, id: string) => `${part}/${id}`;
/** Whether a container is open now: as a person left it, else how it starts. */
export function containerOpen(live: Live, part: ContainerPart, id: string): boolean {
  if (isOpen(live, 'container-shut', containerKey(part, id))) return false;
  if (isOpen(live, 'container-open', containerKey(part, id))) return true;
  return CONTAINERS[part].open;
}
/** Opens or closes one container (no `on`: the other way round); answers whether it is open now. Only for a person's own command. */
export function setContainer(live: Live, part: ContainerPart, id: string, on?: boolean): boolean {
  const next = on ?? !containerOpen(live, part, id);
  setOpen(live, 'container-open', containerKey(part, id), next);
  setOpen(live, 'container-shut', containerKey(part, id), !next);
  return next;
}
/** The id of the plan a kept container state is about (null for the Plans screen's own, or a name of another kind). */
export function containerPlanOf(kind: string, rest: string): string | null {
  if (kind !== 'container-open' && kind !== 'container-shut') return null;
  const at = rest.indexOf('/');
  return at > 0 && rest.slice(0, at) !== 'new-plan' ? rest.slice(at + 1) : null;
}

/**
 * A container that folds: a card with its header (the title, a count, its own presses) and the press that opens and
 * closes it (a real button with `aria-expanded`, drawn by the port; the same `fold` command by voice, REST and MCP).
 * Folded, the port draws only the header; the blocks stay in the document, so what a field holds, and what was typed
 * in it (kept by the field's address, which does not change), is there again when it opens.
 */
export function container(d: Draw, part: ContainerPart, id: string, title: string, blocks: Rec[], more: { badge?: number; actions?: Rec[]; hint?: string } = {}): Rec {
  const open = containerOpen(d.live, part, id);
  const args: Args = part === 'new-plan' ? { part } : { part, id };
  const what = more.hint ?? title;
  return {
    kind: 'section', id: CONTAINERS[part].section, title, ...(more.badge ? { badge: more.badge } : {}), ...(more.actions?.length ? { actions: more.actions } : {}),
    fold: act(`${CONTAINERS[part].section}-fold`, open ? `Close ${what}` : `Open ${what}`, 'fold', { ...args, open: !open }, { hint: open ? `Close ${what}` : `Open ${what}` }),
    folded: !open, blocks,
  };
}

/** What the screen takes from the plugin's commands file: how the document is read and changed, and the store. */
export interface ScreenDeps {
  read(ctx: PluginContext): Promise<M.Doc>;
  /** `own`: a change of Build Studio's own (the view, the Fix Library), made whoever drives the builds */
  change<T>(ctx: PluginContext, fn: (doc: M.Doc) => T, whose?: 'person' | 'pipeline' | 'driver' | 'own'): Promise<T>;
  store(ctx: PluginContext): BuildStudioStore;
  driverSaid(doc: M.Doc): string;
}

/* ------------------------------------------------------------------ small things */

export const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v)).trim().slice(0, cap);
export const s = (n: number) => (n === 1 ? '' : 's');
export const cmd = (id: string) => `${PLUGIN}.${id}`;
export const label = (status: string) => M.STATUS[status]?.label ?? status;
export const stageOf = (it: Rec): string => M.STATUS[it.status]?.stage ?? '';
export const safe = (id: string) => id.replace(/[^A-Za-z0-9._-]+/g, '-');
export const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
export const firstLine = (t: unknown, n = 140) => cut(str(t, 2000).split('\n').find((x) => x.trim())?.trim() ?? '', n);
export const ms = (iso: unknown): number => { const n = typeof iso === 'string' && iso ? Date.parse(iso) : NaN; return Number.isNaN(n) ? 0 : n; };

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
export function act(id: string, text: string, command: string, args: Args = {}, more: Rec = {}): Rec {
  return { id, label: text, command: cmd(command), ...(Object.keys(args).length ? { args } : {}), ...more };
}

/** How a status looks: its tone and what is going on (the page animates it; the word is always there). */
export function statusChip(it: Rec, at: number): Rec {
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
export const STEP_LABEL: Record<string, string> = { todo: 'To do', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped' };
export function stepChip(st: Rec): Rec {
  const status = (st.status as string) || 'todo';
  if (status === 'running') return { label: st.kill ? 'Stopping' : st.overtime ? 'Running long' : 'Running', anim: st.kill ? 'fixing' : 'running' };
  if (status === 'done') return { label: 'Done', tone: 'success' };
  if (status === 'failed') return { label: st.stuck ? 'Stuck, stopped' : 'Failed', anim: 'failed' };
  return { label: STEP_LABEL[status] ?? status, tone: 'muted' };
}
export const RUN_CHIP: Record<string, Rec> = { running: { label: 'Running', anim: 'running' }, built: { label: 'Built', tone: 'success' }, landed: { label: 'Landed', tone: 'success' }, failed: { label: 'Failed', anim: 'failed' }, recalled: { label: 'Recalled', tone: 'muted' } };

/** How long a build has been at it, and what that time is. */
export function timer(it: Rec, at: number): { head: string; sub: string } {
  if (stageOf(it) === 'done' && it.startedAt) return { head: span(ms(it.finishedAt || it.statusAt) - ms(it.startedAt)), sub: 'it took' };
  if (stageOf(it) === 'pipeline' && it.startedAt) return { head: span(at - ms(it.startedAt)), sub: 'running' };
  if (it.status === 'queued') return { head: span(at - ms(it.sentAt || it.statusAt)), sub: 'waiting in the queue' };
  if (it.status === 'pending') return { head: span(at - ms(it.statusAt)), sub: 'pending' };
  return { head: '', sub: '' };
}

export const typeLabel = (id: string) => CONTRACT.types.list.find((t) => t.id === id)?.label ?? '';
export const appName = (doc: M.Doc, id: string) => (id ? A.getApp(doc, id)?.name ?? id : '');
export const modelWord = (m: string) => (m ? M.modelLabel(m) : 'Splitter picks');

/** A plan as words to copy: its title, notes and steps. */
export function planText(it: Rec): string {
  const steps: Rec[] = Array.isArray(it.steps) ? it.steps : [];
  return [`# ${it.title}`, str(it.notes, 100_000), ...steps.map((st, i) => `${i + 1}. ${st.title}${st.text ? `\n   ${String(st.text).replace(/\n/g, '\n   ')}` : ''}${(st.files ?? []).length ? `\n   Files: ${(st.files as string[]).join(', ')}` : ''}`)].filter(Boolean).join('\n\n');
}

/* ------------------------------------------------------------------ parts every section shares */

/** What one drawing of the page works from. Every piece of the screen takes it first. */
export interface Draw { ctx: PluginContext; doc: M.Doc; live: Live; view: SavedView; narrow: boolean; at: number; lock: string | undefined; apps: Rec[] }

/** A press that changes the builds: while the old Build Studio drives it says so instead of doing it. */
export const mut = (d: Draw, a: Rec): Rec => (d.lock ? { ...a, disabled: d.lock } : a);

export const typeOptions = () => [{ id: '', label: 'No type yet' }, ...CONTRACT.types.list.map((t) => ({ id: t.id, label: t.label }))];
export const appOptions = (d: Draw) => [{ id: '', label: 'No app yet' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string }))];
export const modelOptions = (auto = 'Splitter picks') => [{ id: '', label: auto }, { id: 'fable', label: M.modelLabel('fable') }, { id: 'opus', label: M.modelLabel('opus') }];

/** Whether a plan or build is in the picked status filters (none picked = all). */
export const inFilter = (it: M.Item, picked: string[]) => !picked.length || picked.some((f) => (f === 'pipeline' ? stageOf(it) === 'pipeline' : f === 'done' ? stageOf(it) === 'done' : it.status === f));

/* ------------------------------------------------------------------ sub builds and the splitter's pieces, drawn (every table) */

/*
 * The drawn parts every table of Build Studio reuses for sub builds and pieces, on the page@1 grid the port draws
 * (phone and wide alike: the port lays the cells out; a narrow drawing has two columns). They wear the row data of
 * `../rows.ts` (`buildRows`, `stepRows`) and never decide anything of their own.
 *
 *   buildRow         a build's row: a sub build set in under its build, joined to it by a line, with a Sub build chip;
 *                    the build's own row with the arrow that folds its sub builds away and the fold line, its status
 *                    words ("Landed, 2 steps moved to a sub build") and its pieces line
 *   stepTableRows    a plan step's row with its count, fold arrow and tick (a moved step greyed, a tap opens the sub
 *                    build), and the splitter's pieces set in under it, read only: no edit, move or drag on them
 *   piecesLineNote   the pieces line as a block of a build's page
 *
 * The fold presses are commands: `SUBS_FOLD` ({ id, open }) and `PIECES_FOLD_COMMAND` ({ id, step, open }, the one
 * screen/steps.ts names). commands.ts registers them (a later step of the build that made these).
 */

/** The command that folds a build's sub builds away or opens them: { id: the build's id, open }. */
export const SUBS_FOLD = 'subs.fold';
/** The command that folds a plan step's pieces: { id: the build's id, step: the plan step's id or "getting-ready", open }. */
export const PIECES_FOLD_COMMAND = 'pieces.fold';
export const SUB_BUILD_CHIP: Rec = Object.freeze({ label: 'Sub build', tone: 'accent' });
export const PIECES_TICKED_CHIP: Rec = Object.freeze({ label: 'All pieces done', tone: 'success' });
export const MOVED_CHIP: Rec = Object.freeze({ label: 'Moved to the sub build', tone: 'muted' });
/** The arrow of a fold: open or folded, as words a screen reader and a phone both read. */
export const foldArrow = (open: boolean) => (open ? '▾' : '▸');
/** The line that joins a sub build to its build: the last one under it ends the line. */
export const joinLine = (last: boolean) => (last ? '└─' : '├─');
const joinSub = (...bits: unknown[]) => bits.filter((x) => typeof x === 'string' && x).join(' · ');

/** The arrow press that folds a build's sub builds away, or opens them; it says the fold line. */
export function subsFoldPress(r: R.BuildRowData): Rec {
  const what = r.foldLine || 'its sub builds';
  return act('subs-fold', r.subsOpen ? `Fold away ${what}` : `Show ${what}`, SUBS_FOLD, { id: r.id, open: !r.subsOpen }, { hint: r.subsOpen ? 'Hide the sub builds under it' : 'Show the sub builds under it' });
}

/**
 * A build's row in Plans, Builds, the queue or the Pipeline page, with what sub builds and pieces add to it.
 *
 * A screen passes the row it already made for the build (`itemRow(d, it, where)`), that build's row data (the one of
 * `R.buildRows(items, { doc: d.doc, match, compare })` with its id) and the section it is in (what a tap opens in).
 * It answers the row to draw: a sub build set in under its build (joined by a line, the Sub build chip, a press to
 * open the build it came from); a build with sub builds with its fold arrow and fold line first on its row and the
 * arrow press in its menu; the status chip saying the status words; the pieces line on the row. A row shown only
 * because its partner was a search hit is drawn folded. The cells keep the grid's columns as the screen made them.
 */
export function buildRow(d: Draw, row: Rec, r: R.BuildRowData, where: Section = 'builds'): Rec {
  const cells: Rec[] = (Array.isArray(row.cells) ? row.cells : []).map((c: Rec) => ({ ...c }));
  const head: Rec = cells[0] ?? { text: r.item.title };
  const pieces = r.pieces.totals.pieces || r.pieces.splitting ? r.pieces.line : '';
  if (r.sub) {
    head.text = `${r.joined ? `${joinLine(r.last)} ` : ''}${str(head.text, 400)}`;
    head.chips = [...(Array.isArray(head.chips) ? head.chips : []), SUB_BUILD_CHIP];
    head.sub = joinSub(r.joined ? '' : `sub build of ${r.parentId}`, head.sub, pieces);
  } else {
    head.sub = joinSub(r.subs.length ? `${foldArrow(r.subsOpen)} ${r.foldLine}` : '', head.sub, pieces);
  }
  cells[0] = head;
  // the status chip says the status words ("Landed, 2 steps moved to a sub build"), never just the label
  if (r.statusWords !== r.statusLabel) for (const c of cells) if (c.chip && c.chip.label === r.statusLabel) c.chip = { ...c.chip, label: r.statusWords };
  const menu: Rec[] = Array.isArray(row.menu) ? [...row.menu] : [];
  if (r.subs.length) menu.unshift(subsFoldPress(r));
  if (r.sub && r.joined) menu.unshift(act('parent-open', 'Open the build it came from', 'plan', { id: r.parentId!, in: where }, { hint: 'Open the build this sub build came from' }));
  const out: Rec = {
    ...row, cells, menu, kind: r.kind, depth: r.depth, ...(r.sub ? { sub: true, parentId: r.parentId, joined: r.joined } : {}),
    ...(r.subs.length ? { subs: { count: r.subs.length, open: r.subsOpen, line: r.foldLine } } : {}),
  };
  if (r.partner) { delete out.detail; out.open = false; out.folded = true; }
  return out;
}

/** The arrow press that folds a plan step's pieces (or "Getting ready"). */
export function piecesFoldPress(buildId: string, st: R.StepRowData): Rec {
  const where = st.gettingReady ? '"Getting ready"' : `step ${st.n}`;
  const open = !!st.pieces?.open;
  return act('pieces-fold', open ? `Fold the pieces of ${where}` : `Show the pieces of ${where}`, PIECES_FOLD_COMMAND, { id: buildId, step: st.id, open: !open }, { hint: open ? 'Hide the pieces under it' : 'Show the pieces under it' });
}

/** What a plan step's row says about its pieces: the arrow and the count, ticked off when all are done. */
export function piecesCountWords(st: R.StepRowData): string {
  const c = st.pieces;
  if (!c) return '';
  if (!c.total) return `${foldArrow(c.open)} no pieces of its own, ${c.named} named here`;
  return `${foldArrow(c.open)} ${c.ticked ? '✓ ' : ''}${c.count}`;
}

/** Cells for a row of a grid with `columns` columns: the head first, the chip last, what is between in the middle. */
function fitCells(d: Draw, columns: number, head: Rec, middle: Rec, chip: Rec): Rec[] {
  const n = d.narrow ? Math.min(2, Math.max(1, columns)) : Math.max(1, columns);
  if (n === 1) return [{ ...head, chips: [...(head.chips ?? []), chip] }];
  if (n === 2) return [head, { chip }];
  return [head, middle, ...Array.from({ length: n - 3 }, () => ({ text: '' })), { chip }];
}

/**
 * The rows the splitter's pieces set in under one plan step (or "Getting ready"), the way the sub-steps look there:
 * "↳ Piece 2: …" with its state, what it waits for, its slot, model and minutes, and how it ended. Read only: the
 * only press is the fold. A screen passes the build's id, the step's row data (one of `R.stepRows(it, …).rows`) and
 * how many columns its grid has. Nothing while the step is folded.
 */
export function pieceRows(d: Draw, buildId: string, st: R.StepRowData, columns: number): Rec[] {
  if (!st.pieceRows.length) return [];
  const fold = piecesFoldPress(buildId, st);
  return st.pieceRows.map((p) => {
    const chip = stepChip({ status: p.state });
    if (p.named) {
      const head = { text: `↳ Piece ${p.n}: ${p.title}`, sub: `Also does this step; it stands under plan step ${p.standsUnderN} and is counted there` };
      return { id: p.id, kind: p.kind, readOnly: true, named: true, piece: p.piece, under: p.under, cells: fitCells(d, columns, head, { text: '' }, chip), menu: [fold] };
    }
    const sub = joinSub(p.waits, p.slot ? `slot ${p.slot}` : '', d.narrow || columns < 3 ? M.modelLabel(p.model) : '', p.minutes ? `${p.minutes} min` : '',
      p.alsoFor.length ? `also does plan step${s(p.alsoFor.length)} ${p.alsoFor.join(', ')}` : '', p.ended ? `ended: ${p.ended}` : '');
    const head = { text: `↳ Piece ${p.n}: ${p.title}`, sub };
    return {
      id: p.id, kind: p.kind, readOnly: true, piece: p.piece, under: p.under, ...(p.state === 'running' && !p.ended ? { anim: 'running' } : {}),
      cells: fitCells(d, columns, head, { text: M.modelLabel(p.model), sub: p.slot ? `slot ${p.slot}` : 'piece' }, chip), menu: [fold],
    };
  });
}

/**
 * A plan step's row with what the pieces and a sub build add: the count and the fold arrow first on its row (ticked
 * off when all are done, the arrow press in its menu); a step that moved stays, greyed, saying "Moved to the sub
 * build" and why it failed, and a tap on it opens the sub build. A screen passes the row it made for the step, the
 * step's row data and the build's id. The "Getting ready" row has no row of the screen's: pass null and the grid's
 * column count, and it is made here.
 */
export function stepRow(d: Draw, row: Rec | null, st: R.StepRowData, buildId: string, columns = 2): Rec {
  if (!row) {
    const head = { text: st.title, sub: joinSub(piecesCountWords(st), 'pieces the splitter made by itself'), ...(st.pieces?.ticked ? { chips: [PIECES_TICKED_CHIP] } : {}) };
    return { id: `${R.GROUP_ROW_KIND}-${safe(st.id)}`, kind: st.kind, readOnly: true, cells: fitCells(d, columns, head, { text: '' }, stepChip({ status: st.status })), menu: st.pieces ? [piecesFoldPress(buildId, st)] : [] };
  }
  const cells: Rec[] = (Array.isArray(row.cells) ? row.cells : []).map((c: Rec) => ({ ...c }));
  const head: Rec = cells[0] ?? { text: st.title };
  const chips: Rec[] = Array.isArray(head.chips) ? [...head.chips] : [];
  if (st.pieces?.ticked) chips.push(PIECES_TICKED_CHIP);
  if (st.moved) chips.push(MOVED_CHIP);
  head.sub = joinSub(st.moved ? `${st.moved.label} · ${st.moved.why}` : '', piecesCountWords(st), head.sub);
  if (chips.length) head.chips = chips;
  cells[0] = head;
  const menu: Rec[] = Array.isArray(row.menu) ? [...row.menu] : [];
  if (st.pieces) menu.unshift(piecesFoldPress(buildId, st));
  const out: Rec = { ...row, cells, menu, kind: st.kind, ...(st.pieces ? { pieces: { ...st.pieces } } : {}) };
  if (st.moved) {
    out.greyed = true;
    out.movedTo = st.moved.opens;
    out.action = act('open-sub', 'Open the sub build', 'plan', { id: st.moved.opens, in: 'builds' }, { hint: `${st.moved.label}. ${st.moved.why}` });
    menu.unshift(out.action);
  }
  return out;
}

/**
 * Every row of a build's steps table with the pieces set in: for each step of `R.stepRows(it, …)` its own row
 * (`rowFor(step)` is the row the screen makes for a plan step; "Getting ready" is made here) followed by its piece
 * rows while it is open. A screen passes the build's id, the step table, its row maker and its grid's column count.
 */
export function stepTableRows(d: Draw, buildId: string, table: R.StepTable, rowFor: (st: R.StepRowData) => Rec | null, columns: number): Rec[] {
  const out: Rec[] = [];
  for (const st of table.rows) {
    out.push(stepRow(d, st.gettingReady ? null : rowFor(st), st, buildId, columns));
    out.push(...pieceRows(d, buildId, st, columns));
  }
  return out;
}

/** The pieces line as a block of a build's page ("7 plan steps, 25 pieces: 8 done, 6 running, 11 to go"). A screen passes the line data (`R.piecesLineOf(it, d.doc)`) and the build's id. */
export function piecesLineNote(line: R.PiecesLineData, buildId: string): Rec {
  return { kind: 'note', id: `pieces-line-${safe(buildId)}`, text: line.line, ...(line.splitting ? { tone: 'accent' } : {}) };
}
