/**
 * The splitter's pieces (build-studio-pieces@1): the build steps the splitter made from a plan, read as pieces under
 * the plan's own steps. Pure: no screen code, no I/O; `rows.ts`, the step tables, the screens and the voice commands
 * draw from what this returns.
 *
 * Where the pieces come from:
 *   - live:  `item.buildSteps` (the splitter's build steps as the store keeps them today; each `covers` the plan
 *            steps it does the work of). While a build runs these win.
 *   - kept:  `item.keptPieces` (the same pieces, each with `ended?: string`, how it ended) once a build was stopped
 *            or has landed, so they stay readable after the live ones are gone.
 *
 * How they stand:
 *   - A piece stands under the first plan step it covers (in the plan's order) and is counted there only. Under every
 *     other plan step it covers it is *named* (a mention that is never counted), so the build's total is right.
 *   - A piece the splitter made by itself (no covers, or covers naming no step of this plan) stands on top, under
 *     "Getting ready".
 *   - Every plan step has its count in the plan's words ("2 of 3 pieces done") and is ticked off when all of its
 *     pieces are done (a skipped piece counts as finished).
 *   - Every build has the line "7 plan steps, 25 pieces: 8 done, 6 running, 11 to go"; while it is being split the
 *     line says so, and the number is there the moment the split is done.
 *   - Open or folded per plan step: a choice he made is kept per build (`FoldState`); with none, they are open while
 *     the build runs and folded otherwise.
 *
 * Read only. Nothing here edits, moves or mixes pieces with the sub-steps he writes himself (`step.subSteps`): a piece
 * is `kind: 'piece'` and `readOnly: true`, a different kind than his sub-steps, so a table tells them apart.
 */
import * as M from './model';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

export const SCHEMA = 'build-studio-pieces@1';
/** What a piece is, for a table: never `sub-step` (his own sub-steps). */
export const PIECE_KIND = 'piece' as const;
/** The kind of his own sub-steps, as a table tells them apart. */
export const SUB_STEP_KIND = 'sub-step' as const;
/** The id and the title of the group the splitter's own pieces stand in. */
export const GETTING_READY_ID = 'getting-ready';
export const GETTING_READY = 'Getting ready';

/** Where a build's pieces were read from. */
export type PieceSource = 'live' | 'kept' | 'none';
/** The state of a piece (the contract's step states). */
export type PieceState = 'todo' | 'running' | 'done' | 'failed' | 'skipped';

/** What a piece waits for: another piece of the same build, not finished yet. */
export interface PieceWait { id: string; n: number; title: string }

/** One piece of a build, as a table reads it. */
export interface Piece {
  kind: typeof PIECE_KIND;
  readOnly: true;
  /** its id (the build step's id) */
  id: string;
  /** its place in the build's pieces, from 1 */
  n: number;
  title: string;
  state: PieceState;
  /** the state in words */
  stateLabel: string;
  /** the pieces it still waits for (its `after` that are not finished) */
  waitsFor: PieceWait[];
  /** why it waits, as the splitter said */
  waitWhy: string;
  /** what it waits for, in words: "" when it waits for nothing */
  waits: string;
  /** the step slot it runs in; 0 when it is not running in one */
  slot: number;
  /** the model it runs on */
  model: string;
  /** how long the splitter thought it takes, in minutes; 0 when not said */
  minutes: number;
  /** the plan steps it does the work of (ids), as the splitter said */
  covers: string[];
  /** the plan step it stands under (its first cover of this plan); GETTING_READY_ID for a piece of its own */
  under: string;
  /** the other plan steps it is named under (never counted there) */
  alsoFor: string[];
  /** how it ended, once the build was stopped or has landed; absent while it runs */
  ended?: string;
}

/** A piece named under a plan step it also covers: a mention only, never counted. */
export interface NamedPiece { id: string; n: number; title: string; state: PieceState; stateLabel: string; standsUnder: string; standsUnderN: number; counted: false; words: string }

/** A plan step with its pieces under it (or the "Getting ready" group). */
export interface PieceGroup {
  /** the plan step's id, or GETTING_READY_ID */
  id: string;
  /** the plan step's number, from 1; 0 for "Getting ready" */
  n: number;
  title: string;
  gettingReady: boolean;
  /** the pieces that stand here, counted here */
  pieces: Piece[];
  /** the pieces only named here (they stand under an earlier plan step) */
  named: NamedPiece[];
  done: number;
  running: number;
  total: number;
  /** "2 of 3 pieces done"; "" when it has no pieces of its own */
  count: string;
  /** ticked off: every one of its pieces is done (and it has some) */
  ticked: boolean;
  /** open (its pieces shown under it) or folded */
  open: boolean;
  /** whether he chose open or folded himself (else the default: open while the build runs) */
  foldChosen: boolean;
}

export interface PieceTotals { planSteps: number; pieces: number; done: number; running: number; toGo: number }

/** A build's pieces, read for its tables, its row, its page and the voice answer. */
export interface BuildPieces {
  $axf: typeof SCHEMA;
  id: string;
  source: PieceSource;
  /** the build is being split and has no pieces yet */
  splitting: boolean;
  /** the build runs (it is in the pipeline) */
  running: boolean;
  /** the build is over (landed, failed or stopped) and its pieces are read as they ended */
  over: boolean;
  /** "Getting ready" (first, when there is any), then every plan step in the plan's order */
  groups: PieceGroup[];
  /** every piece once, in the build's order */
  pieces: Piece[];
  totals: PieceTotals;
  /** "7 plan steps, 25 pieces: 8 done, 6 running, 11 to go" */
  line: string;
}

/** The fold choices, kept per build: { [build id]: { [plan step id or GETTING_READY_ID]: open } }. */
export type FoldState = Record<string, Record<string, boolean>>;

/** Extra things a read may be given. */
export interface PieceOptions {
  /** the store document: a running piece's slot is read from the step slots (`M.stepSlots`) */
  doc?: M.Doc;
  /** the fold choices he made */
  folds?: FoldState;
}

/* ------------------------------------------------------------------ small helpers */

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 600): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const ids = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && x.trim()).map((x: string) => x.trim()))];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const STATES: readonly PieceState[] = ['todo', 'running', 'done', 'failed', 'skipped'];
const STATE_LABEL: Record<PieceState, string> = { todo: 'To do', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped' };
const stateOf = (v: unknown): PieceState => (STATES.includes(v as PieceState) ? (v as PieceState) : 'todo');
/** finished: done, or skipped (nothing left to do for it) */
const finished = (s: PieceState) => s === 'done' || s === 'skipped';

/** The words for a piece's state. */
export const stateLabel = (s: string): string => STATE_LABEL[stateOf(s)];

/** The build is in the pipeline (its pieces are live). */
export const isRunning = (it: Rec): boolean => M.IN_PIPELINE.has(it?.status);

/** The build is being split and the splitter has not said what it made yet. */
export const isSplitting = (it: Rec): boolean => it?.status === 'splitting' && !M.designed(it);

/* ------------------------------------------------------------------ where the pieces come from */

/**
 * The pieces' source steps of a build: the live build steps while it runs (or whenever there are some and nothing
 * was kept), else the kept pieces of a build that was stopped or has landed. Pure.
 */
export function sourceOf(it: Rec): { source: PieceSource; steps: Rec[] } {
  const live: Rec[] = Array.isArray(it?.buildSteps) ? it.buildSteps.filter(isObj) : [];
  const kept: Rec[] = Array.isArray(it?.keptPieces) ? it.keptPieces.filter(isObj) : [];
  if (live.length && (isRunning(it) || !kept.length)) return { source: 'live', steps: live };
  if (kept.length) return { source: 'kept', steps: kept };
  return { source: 'none', steps: [] };
}

/** How a piece ended, in words, once its build is over: what the store kept, else read from its state. */
export function endedWords(st: Rec, it: Rec): string {
  const said = str(st.ended, 300);
  if (said) return said;
  const s = stateOf(st.status);
  if (s === 'done') return 'Done';
  if (s === 'skipped') return 'Skipped';
  if (s === 'failed') return 'Failed';
  if (it?.status === 'landed') return 'Not needed: the build landed';
  return s === 'running' ? 'Stopped while running' : 'Never started';
}

/* ------------------------------------------------------------------ the read */

/** The slot each running step of this build holds, from the step slots of the document. */
function slotsOf(doc: M.Doc | undefined, buildId: string): Map<string, number> {
  const out = new Map<string, number>();
  if (!doc || !Array.isArray(doc.items)) return out;
  for (const r of M.stepSlots(doc).slots as Rec[]) if (!r.empty && r.id === buildId) out.set(String(r.step), Number(r.slot) || 0);
  return out;
}

/** Whether a group is open: his choice for this build when he made one, else open while the build runs. */
export function isOpen(folds: FoldState | undefined, buildId: string, groupId: string, running: boolean): { open: boolean; chosen: boolean } {
  const mine = folds?.[buildId];
  if (mine && typeof mine[groupId] === 'boolean') return { open: mine[groupId]!, chosen: true };
  return { open: running, chosen: false };
}

/** The fold choices with one group of one build opened or folded (a new object; the old one is left as it was). */
export function setFold(folds: FoldState | undefined, buildId: string, groupId: string, open: boolean): FoldState {
  const all: FoldState = { ...(folds ?? {}) };
  all[buildId] = { ...(all[buildId] ?? {}), [groupId]: !!open };
  return all;
}

/** The fold choices with every group of one build back to the default (open while it runs). */
export function clearFolds(folds: FoldState | undefined, buildId: string): FoldState {
  const { [buildId]: _gone, ...rest } = folds ?? {};
  return rest;
}

/** "2 of 3 pieces done" (the plan's words); "" for a group with none. */
export function countWords(done: number, total: number): string {
  if (!total) return '';
  return `${done} of ${plural(total, 'piece')} done`;
}

/**
 * The build's line: "7 plan steps, 25 pieces: 8 done, 6 running, 11 to go". While it is being split it says so; a
 * plan not split (yet, or split the old way) says that it has no pieces.
 */
export function lineOf(t: PieceTotals, how: { splitting?: boolean; source?: PieceSource; status?: string } = {}): string {
  const head = plural(t.planSteps, 'plan step');
  if (t.pieces) return `${head}, ${plural(t.pieces, 'piece')}: ${t.done} done, ${t.running} running, ${t.toGo} to go`;
  if (how.splitting) return `${head}, being split into pieces`;
  if (how.status && M.NOT_STARTED.has(how.status)) return `${head}, not split into pieces yet`;
  return `${head}, no pieces`;
}

/** Read a build's pieces: every plan step with its pieces under it, the counts and the line. Pure. */
export function buildPieces(it: M.Item, opts: PieceOptions = {}): BuildPieces {
  const plan: Rec[] = (Array.isArray(it.steps) ? it.steps : []).filter(isObj);
  const planIds = plan.map((p) => String(p.id));
  const { source, steps } = sourceOf(it);
  const running = isRunning(it);
  const over = source === 'kept' || (!running && !M.NOT_STARTED.has(it.status));
  const slots = running ? slotsOf(opts.doc, it.id) : new Map<string, number>();
  const byId = new Map<string, { n: number; title: string; state: PieceState }>();
  steps.forEach((st, i) => byId.set(String(st.id ?? `piece-${i + 1}`), { n: i + 1, title: str(st.title, 300) || `Piece ${i + 1}`, state: stateOf(st.status) }));

  const pieces: Piece[] = steps.map((st, i) => {
    const id = String(st.id ?? `piece-${i + 1}`);
    const state = stateOf(st.status);
    const covers = ids(st.covers);
    // stand under the first plan step it covers, in the plan's order; the rest only name it
    const mine = planIds.filter((p) => covers.includes(p));
    const waitsFor: PieceWait[] = finished(state) ? [] : ids(st.after)
      .filter((a) => a !== id && byId.has(a) && !finished(byId.get(a)!.state))
      .map((a) => ({ id: a, n: byId.get(a)!.n, title: byId.get(a)!.title }));
    const waitWhy = str(st.waitWhy ?? st.why, 300);
    const waits = waitsFor.length ? `Waits for ${waitsFor.map((w) => `piece ${w.n} (${w.title})`).join(', ')}${waitWhy ? `: ${waitWhy}` : ''}` : '';
    const minutes = Math.trunc(Number(st.minutes));
    const slot = state === 'running' ? (slots.get(id) ?? (Number(st.slot) > 0 ? Math.trunc(Number(st.slot)) : 0)) : 0;
    return {
      kind: PIECE_KIND, readOnly: true, id, n: i + 1, title: byId.get(id)!.title, state, stateLabel: STATE_LABEL[state],
      waitsFor, waitWhy, waits, slot, model: M.stepModel(it, st).model, minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : 0,
      covers, under: mine[0] ?? GETTING_READY_ID, alsoFor: mine.slice(1),
      ...(over ? { ended: endedWords(st, it) } : {}),
    };
  });

  const group = (id: string, n: number, title: string, gettingReady: boolean): PieceGroup => {
    const own = pieces.filter((p) => p.under === id);
    const named: NamedPiece[] = gettingReady ? [] : pieces.filter((p) => p.alsoFor.includes(id)).map((p) => {
      const first = plan.findIndex((x) => String(x.id) === p.under);
      return { id: p.id, n: p.n, title: p.title, state: p.state, stateLabel: p.stateLabel, standsUnder: p.under, standsUnderN: first + 1, counted: false,
        words: `Piece ${p.n} (${p.title}) also does this; it stands under plan step ${first + 1}` };
    });
    const done = own.filter((p) => finished(p.state)).length;
    const f = isOpen(opts.folds, it.id, id, running);
    return {
      id, n, title, gettingReady, pieces: own, named, done, running: own.filter((p) => p.state === 'running').length, total: own.length,
      count: countWords(done, own.length), ticked: own.length > 0 && done === own.length, open: f.open, foldChosen: f.chosen,
    };
  };
  const groups: PieceGroup[] = [];
  if (pieces.some((p) => p.under === GETTING_READY_ID)) groups.push(group(GETTING_READY_ID, 0, GETTING_READY, true));
  plan.forEach((p, i) => groups.push(group(String(p.id), i + 1, str(p.title, 300) || `Step ${i + 1}`, false)));

  const done = pieces.filter((p) => finished(p.state)).length;
  const run = pieces.filter((p) => p.state === 'running').length;
  const totals: PieceTotals = { planSteps: plan.length, pieces: pieces.length, done, running: run, toGo: pieces.length - done - run };
  const splitting = isSplitting(it) && !pieces.length;
  return { $axf: SCHEMA, id: it.id, source, splitting, running, over, groups, pieces, totals, line: lineOf(totals, { splitting, source, status: it.status }) };
}

/** The build's line alone ("How many pieces", by voice and on axHub). Pure. */
export const piecesLine = (it: M.Item, opts: PieceOptions = {}): string => buildPieces(it, opts).line;

/** The pieces that stand under one plan step (or GETTING_READY_ID), and the ones named there. Pure. */
export function piecesUnder(it: M.Item, groupId: string, opts: PieceOptions = {}): PieceGroup | null {
  return buildPieces(it, opts).groups.find((g) => g.id === groupId) ?? null;
}

/** Whether a row a table holds is one of the splitter's pieces (never one of his own sub-steps). */
export const isPiece = (row: unknown): row is Piece => isObj(row) && row.kind === PIECE_KIND && row.readOnly === true;
