/**
 * Build Studio's rows, as they are kept (build-studio-store@1). Pure: names, shapes and small functions; no I/O.
 *
 * Everything Build Studio saves is a row in Postgres on axHub, in the plugin's own part of the store
 * (`plugins/build-studio`), reached only through the tables and settings the shell hands it. `store.ts` reads and
 * writes the rows; this file says what they are (`model.ts` says what a plan, a build and a step are).
 *
 *   tables     items        one row per plan or build, its steps inside it
 *              state        the head (revision, the order of the items), one row per other part of the document
 *                           (the brake, the undo list, the app list, …), the two indexes and the write journal
 *              archive      one row per archived plan, step or old build record; never read with the live data
 *              test-log     one row per run of a test-lane build (build-studio-test-run@1)
 *   settings   the numbers Brett sets (builds at once, step slots, the step time cap, the queue limit, the loop
 *              check): settings of the plugin, stored by the shell, each with the contract's default and range
 *
 * `TABLES` and `SETTINGS` are what the plugin's `plugin.json` names for them (the store's test fails when it does
 * not).
 *
 * Whose row it is. Every row of every table is an object, and the field `owner` at its top is kept free in all of
 * them (`OWNER_FIELD`): no plan, part, archived row, test run, index or journal uses that name for anything of its
 * own. A store that is given an owner's user id writes it there on every row and takes it off as it reads, so the
 * user accounts work adds it without moving a row or renaming a field.
 *
 * The rows every table draws (build-studio-rows@1, at the end of this file): a build's row with its sub builds set in
 * under it and its pieces line, and a plan step's row with the splitter's pieces set in under it. Pure row data; the
 * drawn parts that wear it are in `screen/shared.ts`.
 */
import { CONTRACT } from './contract';
import type * as M from './model';
import * as P from './pieces';
import * as SB from './subbuilds';

export const SCHEMA = 'build-studio-store@1';

export const T_ITEMS = 'items';
export const T_STATE = 'state';
export const T_ARCHIVE = 'archive';
export const T_TEST_LOG = 'test-log';

/** The tables of the plugin, as its manifest names them. */
export const TABLES = Object.freeze([
  Object.freeze({ id: T_ITEMS, label: 'Plans and builds' }),
  Object.freeze({ id: T_STATE, label: 'Build Studio state' }),
  Object.freeze({ id: T_ARCHIVE, label: 'Archived plans and builds' }),
  Object.freeze({ id: T_TEST_LOG, label: 'Test lane runs' }),
]);

/** Rows of the state table that are not a part of the document. */
export const ROW_HEAD = 'head';
export const ROW_JOURNAL = 'journal';
export const ROW_ARCHIVE_INDEX = 'archive-index';
export const ROW_TEST_LOG_INDEX = 'test-log-index';
export const ROW_KNOB_LOG = 'knob-log';
/** A part of the document (`control`, `undo`, …) is the state row `k-<its name>`. */
export const PART_PREFIX = 'k-';

/**
 * Keys of the document that are not parts: the frame, the revision, the items (their own table), and what a command
 * leaves on it for one write only (`_log`: test-log events, written as their rows; `_notify`: what the plugin tells
 * others). Nothing whose name starts with `_` is ever kept.
 */
export const NOT_PARTS = Object.freeze(['$axf', 'rev', 'items']);

export const KNOB_LOG_MAX = 50;
/** What a list of archived rows holds: a row without its item (`mirror`: it was read from the old Build Studio). */
export const ARCHIVE_LIGHT = Object.freeze(['id', 'kind', 'title', 'status', 'sourceSet', 'sourceId', 'archivedAt', 'archivedBy', 'reason', 'plan', 'mirror']);
/** What a list of test runs holds: a run without its events. */
export const TEST_LOG_LIGHT = Object.freeze(['id', 'build', 'title', 'lane', 'state', 'startedBy', 'startedAt', 'finishedAt', 'updatedAt', 'steps']);

/** The field at the top of every row that is kept free for its owner's user id. */
export const OWNER_FIELD = 'owner';
/** In a list, the mark of everything the whole row holds (`sumOf`): two rows with one mark hold the same. */
export const SUM_FIELD = 'sum';
/** The mark on a row that was read from the old Build Studio, and on a plan the mark of what was read. */
export const MIRROR_FIELD = 'mirror';
export const MIRROR_SUM_FIELD = 'mirrorSum';
/** On a plan read from the old one: the mark of the copy as it was kept, so a copy changed here since is told apart. */
export const MIRROR_AS_FIELD = 'mirrorAs';
/** What a row's mark never counts: where the row came from and whose it is, not what it holds. */
export const NOT_SUMMED = Object.freeze([MIRROR_FIELD, MIRROR_SUM_FIELD, MIRROR_AS_FIELD, SUM_FIELD, OWNER_FIELD]);

export type Row = Record<string, unknown>;

/* ================================================================== the settings */

export interface Knob { key: string; label: string; default: number; min: number; max: number; level: 'basic' | 'developer' | 'administrator' }

const PC = CONTRACT.pipelineControl;
const knob = (key: string, label: string, r: { default: number; min: number; max: number }, level: Knob['level']): Knob =>
  Object.freeze({ key, label, default: r.default, min: r.min, max: r.max, level });

/**
 * The numbers Brett sets. They are settings of the plugin: the shell stores them. Each one's default and range are
 * the contract's (`contract.ts` → pipelineControl), never a second list.
 */
export const KNOBS: readonly Knob[] = Object.freeze([
  knob('buildsAtOnce', 'Builds at once', PC.cap, 'basic'),
  knob('stepSlots', 'Step slots', PC.stepSlots, 'basic'),
  knob('queueLimit', 'Queue limit', PC.queueLimit, 'basic'),
  knob('stepMinutes', 'Minutes before a step is asked about', PC.stepCap, 'developer'),
  knob('loop.repeats', 'Loop check: same thing in a row', PC.loopCheck.repeats!, 'administrator'),
  knob('loop.errors', 'Loop check: same error', PC.loopCheck.errors!, 'administrator'),
  knob('loop.stallMinutes', 'Loop check: minutes with no progress', PC.loopCheck.stallMinutes!, 'administrator'),
]);

/** The settings of the plugin, as its manifest names them. */
export const SETTINGS = Object.freeze(KNOBS.map((k) => Object.freeze({ key: k.key, label: `${k.label} (${k.min} to ${k.max})`, type: 'number' as const, default: k.default, level: k.level })));

export const knobOf = (key: string): Knob | null => KNOBS.find((k) => k.key === key) ?? null;

/** A value asked for a knob as a whole number in its range; null when it is not one. Pure. */
export function knobValue(k: Knob, v: unknown): number | null {
  if (typeof v === 'boolean' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*-?\d+\s*$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= k.min && n <= k.max ? n : null;
}

/** A stored value as the knob reads it: a whole number inside its range (the nearest end when outside, the default when not a number). Pure. */
export function knobRead(k: Knob, v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return k.default;
  return Math.min(k.max, Math.max(k.min, Math.round(v)));
}

/* ================================================================== rows */

export const isObj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

/** The names of a document's parts (everything but the frame, the revision, the items and what is for one write only), sorted. Pure. */
export const partsOf = (doc: Row): string[] => Object.keys(doc).filter((k) => !NOT_PARTS.includes(k) && !k.startsWith('_') && doc[k] !== undefined).sort();

const ROW_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** A short, stable mark of a text (two FNV-1a passes): keeps two ids apart once they are cut or cleaned. Pure. */
export function mark(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (c + i), 0x811c9dc5) >>> 0;
  }
  return (a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')).slice(0, 12);
}

/**
 * The row an id is kept under. An id that is already a row name is used as it is; any other (dots, too long: the
 * old archive's ids) is cleaned and marked, so two ids never share a row. The row's data keeps the id itself. Pure.
 */
export function rowKey(id: string): string {
  const raw = String(id ?? '');
  if (ROW_RE.test(raw)) return raw;
  const clean = raw.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 48).replace(/-+$/, '');
  return `${clean || 'x'}-${mark(raw)}`;
}

export const partRow = (name: string): string => rowKey(`${PART_PREFIX}${name}`);

/** A value as text that is the same however its keys were ordered (Postgres keeps a row's keys in its own order). Pure. */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canon(x === undefined ? null : x)).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** The mark of everything a row holds, whatever the order of its keys: the same on both sides of a copy. Pure. */
export function sumOf(row: Row): string {
  const held: Row = {};
  for (const k of Object.keys(row)) if (!NOT_SUMMED.includes(k)) held[k] = row[k];
  return mark(canon(held));
}

/** A row with only the fields a list shows. Pure. */
export function light(row: Row, fields: readonly string[]): Row {
  const out: Row = {};
  for (const f of fields) if (f in row) out[f] = row[f];
  return out;
}

/** A row as its list keeps it: the fields a list shows, and the mark of the whole row. Pure. */
export const listed = (row: Row, fields: readonly string[]): Row => ({ ...light(row, fields), [SUM_FIELD]: sumOf(row) });

/** A row with its owner's user id on it (none given: the row as it is). Pure. */
export const withOwner = (row: Row, owner: string): Row => (owner ? { ...row, [OWNER_FIELD]: owner } : row);

/** A row without its owner's user id. Pure. */
export function withoutOwner(row: Row): Row {
  if (!(OWNER_FIELD in row)) return row;
  const { [OWNER_FIELD]: _whose, ...rest } = row;
  return rest;
}

/* ================================================================== the rows every table draws (build-studio-rows@1) */

/*
 * What the tables of Build Studio (Plans, Builds, the queue, the Pipeline page, a plan's page, a build's page) draw for
 * sub builds and for the splitter's pieces, as row data: no screen code. `screen/shared.ts` has the drawn parts that
 * turn it into page@1 rows.
 *
 *   build rows   `buildRows(items, opts)`: each build with its sub builds right under it (subbuilds.ts, read from
 *                `parentId` only), the fold line ("1 sub build, waiting for you"), the parent's status words
 *                ("Landed, 2 steps moved to a sub build", never just Landed) and the pieces line ("7 plan steps,
 *                25 pieces: 8 done, 6 running, 11 to go", or that it is being split). A search, filter or sort keeps
 *                the pair together: a hit on one shows the other, folded.
 *   step rows    `stepRows(it, opts)`: each plan step with its count ("2 of 3 pieces done"), ticked off when all are
 *                done, and its piece rows set in under it (pieces.ts): state, what it waits for, slot, model, minutes,
 *                how it ended; a piece that also does another plan step is named there, never counted; the "Getting
 *                ready" group on top. A step that moved to a sub build stays, greyed, with "Moved to the sub build",
 *                why it failed and the id a tap opens. Pieces come from the live build, or from `keptPieces` once it
 *                was stopped or has landed.
 *
 * Piece rows are read only and a kind of their own (`PIECE_ROW_KIND`, `readOnly: true`), never his own sub-steps
 * (`SUB_STEP_ROW_KIND`, which are not in these rows at all: a step row only says how many he wrote).
 */

export const ROWS_SCHEMA = 'build-studio-rows@1';
export const BUILD_ROW_KIND = 'build';
export const SUB_BUILD_ROW_KIND = 'sub-build';
export const STEP_ROW_KIND = 'plan-step';
export const GROUP_ROW_KIND = 'piece-group';
/*
 * pieces.ts's own kinds, written out: model.ts imports this file, and pieces.ts imports model.ts, so nothing of
 * pieces.ts (or subbuilds.ts) is read while this file loads, only when a function here runs (rows.test.ts checks the
 * two stay the same).
 */
export const PIECE_ROW_KIND = 'piece' as const;
export const SUB_STEP_ROW_KIND = 'sub-step' as const;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Item = M.Item;
type Doc = M.Doc;
const rowStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** A row id made from what it is about (never its place in a list), the same way the steps table makes its own. */
const rowSafe = (id: string) => String(id).replace(/[^A-Za-z0-9._-]+/g, '-');
const STATUS_LABEL: Record<string, string> = Object.fromEntries(CONTRACT.statuses.map((x) => [x.id, x.label]));
/** A status in the words the screen shows alone ("Landed"). */
export const statusLabelOf = (status: string): string => STATUS_LABEL[status] ?? status;

/** A build's pieces line, for its row, its page and the "How many pieces" answer. */
export interface PiecesLineData {
  /** "7 plan steps, 25 pieces: 8 done, 6 running, 11 to go"; "3 plan steps, being split into pieces"; … */
  line: string;
  splitting: boolean;
  running: boolean;
  /** the build is over and the pieces are read as they ended */
  over: boolean;
  source: P.PieceSource;
  totals: P.PieceTotals;
}

/** A build's pieces line. A screen passes the build, and the document when it has it (a running piece's slot). Pure. */
export function piecesLineOf(it: Item, doc?: Doc): PiecesLineData {
  const r = P.buildPieces(it, doc ? { doc } : {});
  return { line: r.line, splitting: r.splitting, running: r.running, over: r.over, source: r.source, totals: r.totals };
}

/** One build's row in Plans, Builds, the queue or the Pipeline page. */
export interface BuildRowData {
  kind: typeof BUILD_ROW_KIND | typeof SUB_BUILD_ROW_KIND;
  /** the build's id (the row's id: the same from one drawing to the next) */
  id: string;
  item: Item;
  /** set in under its build: 1; a build of its own: 0 */
  depth: 0 | 1;
  sub: boolean;
  /** the build it came from (a sub build), else null */
  parentId: string | null;
  /** a sub build whose parent is in the list is drawn joined to it; one whose parent is not there is not */
  joined: boolean;
  /** the last sub build under its build (the joining line ends here) */
  last: boolean;
  /** "Sub build" on a sub build's row, else "" */
  chip: string;
  /** it is a hit of the search or filter itself (true when nothing is searched) */
  hit: boolean;
  /** shown only because its partner is a hit: drawn folded */
  partner: boolean;
  /** its sub builds' ids, in the list's order (a build's own row) */
  subs: string[];
  /** "1 sub build, waiting for you"; "" when it has none */
  foldLine: string;
  /** its sub builds show under it */
  subsOpen: boolean;
  /** the status in the words the screen shows alone ("Landed") */
  statusLabel: string;
  /** what the row says instead: "Landed, 2 steps moved to a sub build"; the label when no step moved */
  statusWords: string;
  pieces: PiecesLineData;
}

export interface BuildRowsOptions {
  /** the document (what is kept about folding, and the step slots): `d.doc` on a screen */
  doc?: Doc;
  /** a search or filter: whether one build is a hit on its own (none = every build) */
  match?: (it: Item) => boolean;
  /** the list's sort (none = the list's order) */
  compare?: (a: Item, b: Item) => number;
}

/**
 * The rows of a list of builds or plans, each with its sub builds right under it. A screen passes the items of its
 * list (`d.doc.items`, or the ones of its section), the document, and its search / filter (`match`) and sort
 * (`compare`). Without a search, a build's sub builds are left out while it is folded (the fold line still names them).
 * With one, a hit on one of a pair shows the other too, marked `partner` (drawn folded), whatever the fold. Pure.
 */
export function buildRows(items: readonly Item[], opts: BuildRowsOptions = {}): BuildRowData[] {
  const doc: Record<string, any> = opts.doc ?? {};
  const all = items as unknown as SB.SubItem[];
  const searching = !!opts.match;
  const kept = searching ? SB.keepPairs(all, opts.match as (it: SB.SubItem) => boolean) : null;
  const shown = kept ? all.filter((it) => kept.some((k) => k.item.id === it.id)) : all;
  const hits = new Set(kept ? kept.filter((k) => k.hit).map((k) => k.item.id) : all.map((it) => it.id));
  const pairs = opts.compare ? SB.sortPairs(shown, opts.compare as (a: SB.SubItem, b: SB.SubItem) => number) : SB.pairRows(shown);
  const inList = new Set(shown.map((it) => it.id));
  const out: BuildRowData[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const r = pairs[i]!;
    const it = r.item as unknown as Item;
    const joined = !!r.parentId && inList.has(r.parentId);
    if (joined && !searching && !SB.subsOpen(doc, all, r.parentId!)) continue; // folded away under its build
    const next = pairs[i + 1];
    const label = statusLabelOf(rowStr(it.status));
    const subs = SB.subsOf(all, it.id).map((x) => x.id);
    out.push({
      kind: r.sub ? SUB_BUILD_ROW_KIND : BUILD_ROW_KIND, id: it.id, item: it, depth: r.depth, sub: r.sub, parentId: r.parentId, joined,
      last: joined && !(next && next.parentId === r.parentId), chip: r.sub ? SB.SUB_CHIP : '',
      hit: hits.has(it.id), partner: !hits.has(it.id), subs, foldLine: SB.foldLine(all, it.id), subsOpen: subs.length ? SB.subsOpen(doc, all, it.id) : false,
      statusLabel: label, statusWords: SB.parentStatusWords(r.item, label), pieces: piecesLineOf(it, opts.doc),
    });
  }
  return out;
}

/** One piece set in under a plan step (or "Getting ready"). Read only. */
export interface PieceRowData {
  kind: typeof PIECE_ROW_KIND;
  readOnly: true;
  /** the row's id: `piece-<plan step>-<piece>` */
  id: string;
  named: false;
  piece: string;
  /** the plan step it stands under, or P.GETTING_READY_ID */
  under: string;
  n: number;
  title: string;
  state: P.PieceState;
  stateLabel: string;
  /** "Waits for piece 2 (…)…"; "" when it waits for nothing */
  waits: string;
  slot: number;
  model: string;
  minutes: number;
  /** the numbers of the other plan steps it also does (it is named there) */
  alsoFor: number[];
  /** how it ended, once the build was stopped or has landed */
  ended: string;
}

/** A piece named under a plan step it also does: a mention, never counted there. Read only. */
export interface NamedRowData {
  kind: typeof PIECE_ROW_KIND;
  readOnly: true;
  /** the row's id: `named-<plan step>-<piece>` */
  id: string;
  named: true;
  piece: string;
  under: string;
  n: number;
  title: string;
  state: P.PieceState;
  stateLabel: string;
  /** the plan step it stands under (its number) */
  standsUnderN: number;
  words: string;
}

/** What a plan step's row (or the "Getting ready" row) says about its pieces. */
export interface PieceCount {
  /** "2 of 3 pieces done"; "" when none stand here */
  count: string;
  done: number;
  running: number;
  total: number;
  named: number;
  /** ticked off: all of its pieces are done */
  ticked: boolean;
  open: boolean;
  foldChosen: boolean;
}

/** A plan step's row, or the "Getting ready" row on top. */
export interface StepRowData {
  kind: typeof STEP_ROW_KIND | typeof GROUP_ROW_KIND;
  /** the plan step's id, or P.GETTING_READY_ID */
  id: string;
  /** its number, from 1; 0 for "Getting ready" */
  n: number;
  title: string;
  status: string;
  gettingReady: boolean;
  /** it moved to a sub build: drawn greyed, a tap opens the sub build; else null */
  moved: { label: string; why: string; opens: string } | null;
  greyed: boolean;
  /** how many sub-steps he wrote himself (they are never in these rows) */
  ownSubSteps: number;
  /** null when no piece stands or is named here */
  pieces: PieceCount | null;
  /** the rows set in under it while it is open (none while folded) */
  pieceRows: Array<PieceRowData | NamedRowData>;
}

/** A build's steps as the tables read them. */
export interface StepTable {
  $axf: typeof ROWS_SCHEMA;
  id: string;
  /** the build's pieces line */
  line: PiecesLineData;
  /** "Getting ready" first when the splitter made pieces by itself, then every plan step in the plan's order */
  rows: StepRowData[];
}

export interface StepRowsOptions {
  /** the document (a running piece's slot): `d.doc` on a screen */
  doc?: Doc;
  /** the fold choices a person made (`piecesFolds(d.live, it.id)` from screen/steps.ts) */
  folds?: P.FoldState;
}

function pieceRowOf(p: P.Piece, g: P.PieceGroup, planNo: Map<string, number>): PieceRowData {
  return {
    kind: PIECE_ROW_KIND, readOnly: true, id: `piece-${rowSafe(g.id)}-${rowSafe(p.id)}`, named: false, piece: p.id, under: g.id,
    n: p.n, title: p.title, state: p.state, stateLabel: p.stateLabel, waits: p.waits, slot: p.slot, model: p.model, minutes: p.minutes,
    alsoFor: p.alsoFor.map((x) => planNo.get(x) ?? 0).filter(Boolean), ended: p.ended ?? '',
  };
}
function namedRowOf(np: P.NamedPiece, g: P.PieceGroup): NamedRowData {
  return {
    kind: PIECE_ROW_KIND, readOnly: true, id: `named-${rowSafe(g.id)}-${rowSafe(np.id)}`, named: true, piece: np.id, under: g.id,
    n: np.n, title: np.title, state: np.state, stateLabel: np.stateLabel, standsUnderN: np.standsUnderN, words: np.words,
  };
}
function countOf(g: P.PieceGroup | undefined): PieceCount | null {
  if (!g || (!g.total && !g.named.length)) return null;
  return { count: g.count, done: g.done, running: g.running, total: g.total, named: g.named.length, ticked: g.ticked, open: g.open, foldChosen: g.foldChosen };
}

/**
 * A build's (or plan's) steps with the splitter's pieces set in under them. A screen passes the build (`it`), the
 * document and the fold choices a person made; it gets every plan step in order ("Getting ready" on top when there is
 * one), each with its count, its tick, its piece rows while open, and moved steps marked greyed. Pure.
 */
export function stepRows(it: Item, opts: StepRowsOptions = {}): StepTable {
  const r = P.buildPieces(it, { ...(opts.doc ? { doc: opts.doc } : {}), ...(opts.folds ? { folds: opts.folds } : {}) });
  const plan: Record<string, any>[] = (Array.isArray(it.steps) ? it.steps : []).filter(isObj);
  const planNo = new Map(plan.map((p, i) => [String(p.id), i + 1]));
  const byGroup = new Map(r.groups.map((g) => [g.id, g]));
  const under = (g: P.PieceGroup | undefined) => (g && g.open ? [...g.pieces.map((p) => pieceRowOf(p, g, planNo)), ...g.named.map((np) => namedRowOf(np, g))] : []);
  const rows: StepRowData[] = [];
  const ready = byGroup.get(P.GETTING_READY_ID);
  if (ready) {
    rows.push({
      kind: GROUP_ROW_KIND, id: P.GETTING_READY_ID, n: 0, title: P.GETTING_READY, status: ready.ticked ? 'done' : ready.running ? 'running' : 'todo',
      gettingReady: true, moved: null, greyed: false, ownSubSteps: 0, pieces: countOf(ready), pieceRows: under(ready),
    });
  }
  plan.forEach((st, i) => {
    const g = byGroup.get(String(st.id));
    const moved = SB.movedStepWords(st as SB.SubStep);
    const subs = Array.isArray(st.subSteps) ? st.subSteps.length : 0;
    rows.push({
      kind: STEP_ROW_KIND, id: String(st.id), n: i + 1, title: rowStr(st.title) || `Step ${i + 1}`, status: rowStr(st.status) || 'todo',
      gettingReady: false, moved, greyed: !!moved, ownSubSteps: subs, pieces: countOf(g), pieceRows: under(g),
    });
  });
  return { $axf: ROWS_SCHEMA, id: it.id, line: piecesLineOf(it, opts.doc), rows };
}

/** Whether a row is one of the splitter's pieces (read only; never one of his own sub-steps). */
export const isPieceRow = (row: unknown): row is PieceRowData | NamedRowData => isObj(row) && row.kind === PIECE_ROW_KIND && row.readOnly === true;
