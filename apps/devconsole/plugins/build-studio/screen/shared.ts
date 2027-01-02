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
import type { BuildStudioStore } from '../store';
import type { SlotsSwitchEngine } from '../switch';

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

/* ------------------------------------------------------------------ the shared pieces: the page's header and its cards */

/**
 * How a screen of Build Studio looks is the page engine's and the polish library's (framework/libs/polish), never its
 * own: the desktop draws a page@1 `head` as the page header (eyebrow, title, line, presses; the library's header look),
 * a `section` as a card (the library's card layer and depth), a grid with its `empty` state in the library's words,
 * and a `state` of `loading` as the library's shimmer. A plugin imports nothing outside its folder (the plugin
 * contract), so these are the shared pieces a piece of the screen answers; nothing here says how anything looks.
 */

/** What the eyebrow over a page's title names: the group of the bar the section is in. */
export const GROUP_LABEL: Record<string, string> = { plans: 'Plans', orchestrator: 'Orchestrator', testing: 'Testing', archive: 'Archive', settings: 'Settings' };
/** The eyebrow over a section's title: where he is ("Build Studio · Plans"). */
export const eyebrowOf = (section: Section): string => `Build Studio · ${GROUP_LABEL[SECTIONS.find((x) => x.id === section)?.group ?? 'plans'] ?? 'Plans'}`;

/**
 * The page's header: the eyebrow (where he is), the title, one line under it and the presses of the whole page. A page
 * whose state matters at a glance ("2 queued", "Paused", "Empty") gives it as `state`: the line starts with that word.
 */
export function pageHead(d: Draw, title: string, text: string, actions: Rec[] = [], state?: string): Rec {
  return { kind: 'head', id: 'head', eyebrow: eyebrowOf(d.live.section), title, text: state ? `${state}. ${text}` : text, ...(actions.length ? { actions } : {}) };
}

/** A card that does not fold: a heading, an optional line under it, and its blocks (a page@1 `section`). */
export function card(id: string, title: string, blocks: Rec[], more: { text?: string; badge?: number; actions?: Rec[] } = {}): Rec {
  return { kind: 'section', id, title, ...(more.text ? { text: more.text } : {}), ...(more.badge ? { badge: more.badge } : {}), ...(more.actions?.length ? { actions: more.actions } : {}), blocks };
}

/** What the screen takes from the plugin's commands file: how the document is read and changed, and the store. */
export interface ScreenDeps {
  read(ctx: PluginContext): Promise<M.Doc>;
  /** `own`: a change of Build Studio's own (the view, the Fix Library), made whoever drives the builds */
  change<T>(ctx: PluginContext, fn: (doc: M.Doc) => T, whose?: 'person' | 'pipeline' | 'driver' | 'own'): Promise<T>;
  store(ctx: PluginContext): BuildStudioStore;
  driverSaid(doc: M.Doc): string;
  /**
   * The switch for RunPod slots or VPS slots (`../switch.ts`), the one the pipeline's dispatch and the pool of build
   * pods use, so the screens show what they go by. Not given = one made on the store by itself
   * (`screen/settings.ts` → `switchOf`), which knows the setting but not how RunPod is answering.
   */
  slotsSwitch?(ctx: PluginContext): SlotsSwitchEngine;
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
